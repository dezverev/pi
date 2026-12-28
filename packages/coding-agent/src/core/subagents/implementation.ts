import { createHash, randomUUID } from "node:crypto";
import { type Static, Type } from "typebox";
import {
	formatChildProgress,
	renderSubagentCall,
	renderSubagentResult,
	type SubagentDisplayDetails,
} from "../../modes/interactive/components/subagent-tool-renderer.ts";
import { defineTool } from "../extensions/types.ts";
import { paired } from "../request-provenance.ts";
import type { SessionProjection } from "../session-manager.ts";
import { SETTINGS_DEFAULTS } from "../settings-defaults.ts";
import type { ImplementationGuidance } from "../settings-schema.ts";
import { evidenceOnlyGuard } from "./activity.ts";
import { type ChildEnvironment, type ChildResult, runChildAgent } from "./child.ts";
import { IMPLEMENTATION_DOC_ROOT, resolveImplementationArtifacts } from "./implementation-docs.ts";
import { implementationLedgerEvidence, LedgerPrefixError } from "./implementation-ledger.ts";
import {
	canReviewImplementationReportFormat,
	diagnoseImplementationPieceReport,
	evaluateImplementationConfidence,
	IMPLEMENTATION_CONFIDENCE_THRESHOLD,
	type ImplementationConfidenceEvaluation,
	type ImplementationConfidenceParseResult,
	isImplementationHandoffAccepted,
	normalizeImplementationPiece,
	requiresImplementationUserApproval,
} from "./implementation-piece.ts";
import { getImplementationGuidelines } from "./implementation-prompt.ts";
import { type SplitReason, splitGuidance } from "./implementation-split.ts";
import { limitReport } from "./report.ts";
import {
	type ImplementationLease,
	type LedgerPrefixMismatch,
	type ManagedImplementationRequest,
	projectedTaskResults,
	type TaskContext,
} from "./task-manager.ts";

const NAME = "implementationsubagent";
interface Reservation {
	token?: symbol;
	context?: TaskContext;
	running: boolean;
	managerHeld: boolean;
}

let active: Reservation | undefined;

function busy(): ImplementationPreflightError {
	return new ImplementationPreflightError(
		"busy",
		`${NAME} already has an active piece; review its handoff before starting another.`,
	);
}

/** Only the manager retains release authority. Dispatch gets a single-use token. */
export function reserveImplementation(): ImplementationLease | undefined {
	if (active) return undefined;
	const reservation: Reservation = { running: false, managerHeld: true };
	active = reservation;
	return {
		transfer(context) {
			if (active !== reservation || !reservation.managerHeld || reservation.context) throw busy();
			reservation.context = context;
			reservation.token = Symbol(NAME);
			return reservation.token;
		},
		release() {
			if (active !== reservation || !reservation.managerHeld) return;
			reservation.managerHeld = false;
			if (!reservation.running) active = undefined;
		},
	};
}

function startImplementation(managed?: { token: symbol }): Reservation {
	if (!managed) {
		if (active) throw busy();
		active = { running: true, managerHeld: false };
		return active;
	}
	const { token } = managed;
	if (
		!active?.context ||
		!active.token ||
		token !== active.token ||
		!active.managerHeld ||
		active.context.signal.aborted ||
		Date.now() >= active.context.deadline
	)
		throw busy();
	active.token = undefined;
	active.running = true;
	return active;
}

const handoffSchema = Type.Object({
	executionStatus: Type.Union([
		Type.Literal("completed"),
		Type.Literal("failed"),
		Type.Literal("aborted"),
		Type.Literal("timeout"),
		Type.Literal("loop_detected"),
	]),
	pieceStatus: Type.Optional(
		Type.Union([Type.Literal("completed"), Type.Literal("needs-decomposition"), Type.Literal("blocked")]),
	),
	confidence: Type.Optional(Type.Integer()),
	lowConfidenceReason: Type.Optional(Type.String()),
	clarificationsNeeded: Type.Optional(Type.String()),
	confidenceCheckpointCount: Type.Integer(),
	confidenceEvidenceValid: Type.Boolean(),
	confidenceGatePassed: Type.Boolean(),
	confidenceRunId: Type.String(),
	confidenceThreshold: Type.Integer(),
	confidenceError: Type.Optional(Type.String()),
	confidenceErrorCode: Type.Optional(Type.String()),
	minimumObservedConfidence: Type.Optional(Type.Integer()),
	documentPath: Type.String(),
	documentUnchanged: Type.Boolean(),
	documentError: Type.Optional(Type.String()),
	ledgerPath: Type.String(),
	ledgerUpdated: Type.Boolean(),
	ledgerError: Type.Optional(Type.String()),
	handoffAccepted: Type.Boolean(),
	splitReason: Type.Optional(Type.String()),
	splitGuidance: Type.Optional(Type.String()),
	userApprovalRequired: Type.Optional(Type.Boolean()),
	rejectedTaskId: Type.Optional(Type.String()),
	parseError: Type.Optional(Type.String()),
	parseErrorCode: Type.Optional(Type.String()),
	parseErrorKind: Type.Optional(Type.Union([Type.Literal("format"), Type.Literal("semantic")])),
});

export type ImplementationHandoff = Static<typeof handoffSchema>;

type ImplementationToolDetails = SubagentDisplayDetails & Pick<ChildResult, "modelResolutionFailure">;

export function getImplementationConfidenceMarkerPrompt(): string {
	return `Append exact standalone marker lines to the ledger with your actual scores. Use the literal label "current" for every checkpoint. Start on a new line and preserve all prior history. Valid examples are:
<!-- ${NAME}-confidence:current:initial:85% -->
<!-- ${NAME}-confidence:current:milestone-1:85% -->
<!-- ${NAME}-confidence:current:final:85% -->
Omit the milestone example when no milestone exists, and otherwise continue milestone-N sequentially. Report the minimum marked score. Before returning, check this run's marker formatting and order. Correct formatting only: never change scores, phases, or stop history merely to pass the confidence gate. Invalid, duplicated, out-of-order, continued-after-low, or mismatched markers reject the handoff.`;
}

export function formatImplementationConfidenceVerification(
	confidence: ImplementationConfidenceEvaluation,
	reportConfidence: number | undefined,
	ownerCorrected = false,
): readonly string[] {
	return [
		`- confidenceEvidenceValid=${confidence.confidenceEvidenceValid}; confidenceGatePassed=${confidence.confidenceGatePassed}; threshold ${IMPLEMENTATION_CONFIDENCE_THRESHOLD}%; report ${reportConfidence === undefined ? "invalid or missing" : `${reportConfidence}%`}; ledger minimum ${confidence.minimumObservedConfidence ?? "missing or invalid"}; ${confidence.confidenceCheckpointCount} valid checkpoint(s)`,
		...(ownerCorrected ? ["- Automatically bound the new confidence markers to this run."] : []),
		...(confidence.confidenceError
			? [`- Confidence rejected [${confidence.confidenceErrorCode}]: ${confidence.confidenceError}`]
			: []),
	];
}

export class ImplementationPreflightError extends Error {
	readonly reason: "busy" | "invalid" | "cancelled";
	readonly ledgerPrefixMismatch?: LedgerPrefixMismatch;

	constructor(reason: "busy" | "invalid" | "cancelled", message: string, ledgerPrefixMismatch?: LedgerPrefixMismatch) {
		super(message);
		this.reason = reason;
		this.ledgerPrefixMismatch = ledgerPrefixMismatch;
	}
}

const implementationParams = Type.Object(
	{
		implementationDoc: Type.String({
			description: `Repo-relative Markdown design document under ${IMPLEMENTATION_DOC_ROOT}, outside ledgers/.`,
		}),
		task: Type.String({
			minLength: 12,
			description: "One coherent outcome; never an entire feature or multiple stages.",
		}),
		context: Type.Optional(Type.String({ description: "Current-state context not already in the design document." })),
		relevantPaths: Type.Optional(
			Type.Array(Type.String(), { description: "Repo-relative paths likely needed for this piece." }),
		),
		acceptanceCriteria: Type.Array(Type.String({ minLength: 12 }), {
			minItems: 1,
			description: "Observable criteria specific to this piece.",
		}),
		focusedValidation: Type.Array(Type.String({ minLength: 8 }), {
			minItems: 1,
			description: "Focused checks or commands that verify this piece independently.",
		}),
	},
	{ additionalProperties: false },
);

function reviewedReport(
	projection: SessionProjection,
	prior: NonNullable<TaskContext["reviewedHandoff"]>,
): string | undefined {
	if (!prior.detached) {
		const result = projection.messages.findLast(
			(message) => message.role === "toolResult" && message.toolName === NAME && message.toolCallId === prior.callId,
		);
		if (result?.role !== "toolResult" || result.isError || result.content.length !== 1) return;
		if (!paired(projection.messages).has(result)) return;
		return result.content[0].type === "text" ? result.content[0].text : undefined;
	}
	// Re-read only the proven native task_result block, not a status, task_start receipt or copied ID.
	const { delivery } = prior;
	if (!delivery) return;
	const text = projectedTaskResults(projection)(delivery);
	if (!text) return;
	const { id, role, value } = JSON.parse(text);
	const report = value?.content?.[0];
	if (id === delivery.id && role === NAME && report?.type === "text" && typeof report.text === "string")
		return report.text;
}

export function createImplementationTool(
	environment: () => ChildEnvironment,
	guidance: ImplementationGuidance = SETTINGS_DEFAULTS.implementationGuidance,
	managed?: { token: symbol },
) {
	return defineTool<typeof implementationParams, ImplementationToolDetails>({
		name: NAME,
		label: "Implementation Subagent",
		description:
			"Delegate each eligible, already-designed implementation piece before editing it yourself. The child edits code and tests within scope and returns a report backed by focused validation, a persistent ledger, and confidence checkpoints.",
		promptSnippet:
			"Delegate one already-designed, independently vettable coding piece to a ledger-maintaining implementation worker",
		promptGuidelines: getImplementationGuidelines(guidance, environment().allowImplementationDebugging),
		outputSchema: handoffSchema,
		parameters: implementationParams,
		async execute(_id, params, signal, onUpdate, ctx) {
			const env = environment();
			const nested = managed ? undefined : env.taskContext?.reserveImplementation?.();
			if (!managed && env.taskContext && !nested) throw busy();
			const reservation = startImplementation(managed ?? nested);
			let accepted = false;
			try {
				let piece: ReturnType<typeof normalizeImplementationPiece>;
				try {
					piece = normalizeImplementationPiece(params.task, params.acceptanceCriteria, params.focusedValidation);
				} catch (error) {
					throw asImplementationPreflightError("invalid", error);
				}
				throwIfImplementationPreflightAborted(signal);
				let artifacts: Awaited<ReturnType<typeof resolveImplementationArtifacts>>;
				try {
					artifacts = await resolveImplementationArtifacts(env.cwd, params.implementationDoc, signal);
				} catch (error) {
					throw sanitizeArtifactResolveError(error, params.implementationDoc);
				}
				throwIfImplementationPreflightAborted(signal);
				const { document, ledger } = artifacts;
				const documentBefore = await readInitialArtifact(document.read, "implementation document", document.path);
				const retry = managed ? (params as ManagedImplementationRequest).retry : undefined;
				const prior = retry ? env.taskContext?.reviewedHandoff : undefined;
				const repair = prior?.repair;
				// Bind review to the exact design and ledger bytes and visible native report.
				// An absent ledger (null) differs from an empty file's digest. Never expose the digest to tools.
				const reviewDigest = (historyDigest: string | undefined, response: string) =>
					createHash("sha256")
						.update(
							JSON.stringify([
								document.absolute,
								documentBefore.toString("base64"),
								ledger.absolute,
								historyDigest ?? null,
								response,
							]),
						)
						.digest("hex");
				let reviewedResponse = "";
				const changed = () =>
					new ImplementationPreflightError(
						"invalid",
						`Reviewed design, ledger or ${prior?.detached ? "detached" : "foreground"} report changed or unavailable. Inspect the artifacts; retry only against the original design and intact report.`,
					);
				if (retry) {
					if (!prior) throw changed();
					const response = reviewedReport(ctx.sessionManager.buildSessionProjection(), prior);
					if (!response) throw changed();
					reviewedResponse = response;
					if (repair && reviewDigest(repair.prefix?.digest, reviewedResponse) !== prior.digest) throw changed();
				}
				// A restored prefix authenticates the history, not new evidence. Include every suffix byte in the baseline.
				const ledgerBefore = await readInitialArtifact(
					() => ledger.read(repair),
					"implementation ledger",
					ledger.path,
					signal,
					repair ? retry?.taskId : undefined,
				);
				throwIfImplementationPreflightAborted(signal);
				let rotatedRetry = false;
				if (prior && !repair && reviewDigest(ledgerBefore?.digest, reviewedResponse) !== prior.digest) {
					const previous = ledgerBefore?.rotationDigest;
					if (previous === undefined || reviewDigest(previous, reviewedResponse) !== prior.digest) throw changed();
					rotatedRetry = true;
				}
				const evidenceMode = repair ? "repair" : rotatedRetry ? "rotation" : prior?.evidenceOnly;
				const evidenceOnly = evidenceMode
					? evidenceOnlyGuard(env.cwd, ledger.absolute, piece.focusedValidation)
					: undefined;
				const confidenceRunId = randomUUID();
				const prompt = [
					`Read the complete implementation document (read-only): ${document.absolute}`,
					"Continue truncated design reads until complete. Use the on-disk files, not an embedded copy.",
					`Progress ledger: ${ledger.absolute}`,
					ledgerBefore === undefined
						? "Create it before editing implementation files."
						: `Read a small ledger in full. For a long ledger, inspect the latest section using native read starting at line offset ${Math.max(1, ledgerBefore.lineCount - 100)} and consult earlier entries as needed. Append this run's progress without discarding prior history or rotating the ledger.`,
					env.onDecomposition
						? `Check scope before running shell commands. For a scope-only split, use native reads and edit/write only the progress ledger. Use this start time for the ledger instead of calling the shell: ${new Date().toISOString()}.`
						: "",
					getImplementationConfidenceMarkerPrompt(),
					`Assigned piece:\n${piece.task}`,
					params.context ? `Parent context:\n${params.context}` : "",
					retry
						? `Reviewed retry of native rejected task ${retry.taskId}:\n${retry.review}\nThe parent attests that the revised request retains existing authority; preserve the original work and rejection evidence. For an evidence-only correction, inspect the completed edits and focused checks, then append fresh evidence without redoing the implementation.`
						: "",
					evidenceOnly
						? `Verified ledger ${evidenceMode}: this retry is evidence-only. The earlier handoff remains rejected. Preserve all implementation edits, ledger history and archives. Do not redo or modify the implementation. Use native read-only tools to inspect the work and edit/write only to append fresh checkpoints to the active ledger. Run only commands listed verbatim under Focused validation. For descriptive checks, the parent can supply results instead; do not invent shell commands.`
						: "",
					params.relevantPaths?.length ? `Relevant paths:\n- ${params.relevantPaths.join("\n- ")}` : "",
					`Acceptance criteria:\n- ${piece.acceptanceCriteria.join("\n- ")}`,
					`Focused validation:\n- ${piece.focusedValidation.join("\n- ")}`,
				]
					.filter(Boolean)
					.join("\n\n");
				// The design or proven call/result pair may change during the asynchronous ledger scan.
				if (prior) {
					const current = await readInitialArtifact(
						document.read,
						"implementation document",
						document.path,
						signal,
					);
					throwIfImplementationPreflightAborted(signal);
					if (
						!current.equals(documentBefore) ||
						reviewedReport(ctx.sessionManager.buildSessionProjection(), prior) !== reviewedResponse
					)
						throw changed();
				}
				const { text, ledgerOnly, ledgerOnlyFailure, ...details } = await runChildAgent(
					{ name: NAME, prompt, ledger: env.onDecomposition ? ledger : undefined, evidenceOnly },
					env,
					signal,
					(activity) =>
						onUpdate?.({
							content: [{ type: "text", text: formatChildProgress(activity) }],
							details: { ...activity, status: "running" },
						}),
				);
				const decision = details.status === "completed" ? diagnoseImplementationPieceReport(text) : undefined;
				const report = decision?.ok ? decision.report : undefined;
				const [documentAfter, ledgerAfter] = await Promise.all([
					readSnapshot(document.read, "Implementation document could not be read."),
					readSnapshot(() => ledger.read({ before: ledgerBefore }), "Ledger history could not be verified."),
				]);
				const documentUnchanged = documentAfter.content?.equals(documentBefore) ?? false;
				const evidence: ImplementationConfidenceParseResult = ledgerAfter.error
					? { ok: false, code: "confidence-history-unreadable", message: ledgerAfter.error }
					: implementationLedgerEvidence(ledgerBefore, ledgerAfter.content);
				const ledgerError =
					!evidence.ok && evidence.code === "confidence-history-replaced" ? evidence.message : ledgerAfter.error;
				const ledgerUpdated =
					ledgerError === undefined &&
					ledgerAfter.content !== undefined &&
					ledgerAfter.content.digest !== ledgerBefore?.digest;
				const confidence = evaluateImplementationConfidence(report?.confidence, evidence, report?.status);
				const state = {
					...confidence,
					executionStatus: details.status,
					...(report && { pieceStatus: report.status }),
					documentUnchanged,
					ledgerUpdated,
				};
				const userApprovalRequired = requiresImplementationUserApproval(text);
				if (userApprovalRequired) env.taskContext?.recordImplementationStop?.({ approval: true });
				const visibleReport = limitReport(text, 40_000);
				const violation = evidenceOnly?.failure();
				const handoffAccepted = !violation && !userApprovalRequired && isImplementationHandoffAccepted(state);
				let splitReason: SplitReason | undefined;
				if (env.onDecomposition && report?.status === "needs-decomposition") {
					if (userApprovalRequired) splitReason = "split_approval_required";
					else if (!documentUnchanged) splitReason = "split_design_changed";
					else if (ledgerError !== undefined) splitReason = "split_ledger_invalid";
					else if (ledgerOnlyFailure) splitReason = `split_${ledgerOnlyFailure}`;
					else if (!ledgerUpdated) splitReason = "split_ledger_invalid";
					else if (!confidence.confidenceEvidenceValid) splitReason = "split_invalid_evidence";
					else if (!ledgerOnly) splitReason = "split_missing_coverage";
					else splitReason = env.taskContext?.splitFailure?.() ?? "clean_decomposition";
					env.onDecomposition(splitReason);
				}
				const cleanDecomposition = splitReason === "clean_decomposition";
				// A clean split on a revised assignment must not clear review of earlier partial edits.
				const reviewable = decision?.ok
					? decision.report.status !== "needs-decomposition" || (retry && cleanDecomposition)
					: decision?.kind === "format" && canReviewImplementationReportFormat(text);
				// Review may correct missing bookkeeping, never substitute for acceptance or lost history.
				const rejectedTaskId =
					managed &&
					visibleReport === text &&
					text.trim().length > 0 &&
					!handoffAccepted &&
					details.status === "completed" &&
					reviewable &&
					documentUnchanged &&
					!userApprovalRequired
						? env.taskContext?.id
						: undefined;
				accepted = handoffAccepted;
				const parseError =
					decision && !decision.ok ? `[${decision.kind}:${decision.code}] ${decision.message}` : undefined;
				const handoff = {
					...state,
					handoffAccepted,
					...(splitReason && { splitReason, splitGuidance: splitGuidance(splitReason, !!retry) }),
					confidenceRunId,
					confidenceThreshold: IMPLEMENTATION_CONFIDENCE_THRESHOLD,
					documentPath: document.path,
					...(documentAfter.error && { documentError: documentAfter.error }),
					ledgerPath: ledger.path,
					...(userApprovalRequired && { userApprovalRequired: true }),
					...(rejectedTaskId && { rejectedTaskId }),
					...(ledgerError && { ledgerError }),
					...(report && { confidence: report.confidence }),
					...(report?.lowConfidenceReason && { lowConfidenceReason: report.lowConfidenceReason }),
					...(report?.clarificationsNeeded && { clarificationsNeeded: report.clarificationsNeeded }),
					...(parseError &&
						decision &&
						!decision.ok && { parseError, parseErrorCode: decision.code, parseErrorKind: decision.kind }),
				};
				const verification = [
					"## Handoff verification",
					`- handoffAccepted=${handoffAccepted}; executionStatus=${state.executionStatus}; pieceStatus=${report?.status ?? "missing or invalid"}`,
					...(violation ? [`- ${violation}`] : []),
					...(splitReason ? [`- [${splitReason}] ${handoff.splitGuidance}`] : []),
					...formatImplementationConfidenceVerification(
						state,
						report?.confidence,
						evidence.ok && evidence.ownerCorrected,
					),
					`- documentUnchanged=${documentUnchanged}: ${document.path}${documentAfter.error ? ` (${documentAfter.error})` : ""}`,
					`- ledgerUpdated=${ledgerUpdated}: ${ledger.path}${ledgerError ? ` (${ledgerError})` : ""}`,
					...(rejectedTaskId
						? [
								`- Reviewed retry target: native task ${rejectedTaskId}. Review this report, diff, ledger and validation. If resolved under existing authority, continue this turn with a revised assignment for the same design and retry { taskId, review, existingAuthority: true }.`,
							]
						: []),
					...(rejectedTaskId && ledgerError
						? [
								"- Restore the exact pre-worker ledger prefix, including line endings and archive links. Preserve the rejected work. The retry must be evidence-only; all restored bytes are prior history.",
							]
						: []),
					...(rejectedTaskId && !ledgerError && evidenceMode
						? [
								"- Further retries remain evidence-only. Preserve the implementation and append fresh checkpoints.",
							]
						: []),
					...(rejectedTaskId && !ledgerError && !evidenceMode && (!report || report.status === "completed")
						? [
								"- If only the ledger or report format needs correction, request a bounded evidence-only follow-up: verify the edits and checks, preserve the source and append fresh evidence.",
							]
						: []),
					...(userApprovalRequired
						? [
								"- A user decision is explicitly required; do not use reviewed retry in this run. Resolve approval in a fresh user prompt.",
							]
						: []),
					...(parseError ? [`- Report rejected: ${parseError}`] : []),
				].join("\n");
				const response = `${visibleReport}\n\n${verification}`;
				if (rejectedTaskId)
					env.taskContext?.recordImplementationStop?.({
						digest: reviewDigest(ledgerError ? ledgerBefore?.digest : ledgerAfter.content?.digest, response),
						responseSha256: createHash("sha256").update(response).digest("hex"),
						evidenceOnly: evidenceMode,
						...(ledgerError && { repair: { prefix: ledgerBefore } }),
					});
				return {
					content: [{ type: "text", text: response }],
					isError: details.status !== "completed" || (!report && !rejectedTaskId),
					structuredContent: handoff,
					details: {
						...details,
						...handoff,
						status: details.status === "completed" && !handoffAccepted ? ("blocked" as const) : details.status,
					},
				};
			} finally {
				nested?.finish(accepted);
				reservation.running = false;
				if (!reservation.managerHeld) active = undefined;
			}
		},
		renderCall: (args, theme) =>
			renderSubagentCall(NAME, args?.implementationDoc ?? "implementation document", args?.task, theme),
		renderResult: (result, options, theme, context) => renderSubagentResult(NAME, result, options, theme, context),
	});
}

function throwIfImplementationPreflightAborted(signal?: AbortSignal): void {
	if (signal?.aborted)
		throw new ImplementationPreflightError("cancelled", "Implementation cancelled before worker dispatch");
}

function asImplementationPreflightError(reason: "busy" | "invalid", error: unknown): ImplementationPreflightError {
	if (error instanceof ImplementationPreflightError) return error;
	return new ImplementationPreflightError(reason, error instanceof Error ? error.message : String(error));
}

function sanitizeArtifactResolveError(error: unknown, input: string): ImplementationPreflightError {
	if (error instanceof ImplementationPreflightError) return error;
	const code =
		typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
			? error.code
			: undefined;
	if (!code) return asImplementationPreflightError("invalid", error);
	return new ImplementationPreflightError(
		"invalid",
		code === "ENOENT"
			? `implementation artifact not found: ${input}`
			: `implementation artifact could not be accessed: ${input}`,
	);
}

async function readInitialArtifact<T>(
	read: () => Promise<T>,
	label: "implementation document" | "implementation ledger",
	path: string,
	signal?: AbortSignal,
	repairTaskId?: string,
): Promise<T> {
	try {
		return await read();
	} catch (error) {
		throwIfImplementationPreflightAborted(signal);
		if (error instanceof ImplementationPreflightError) throw error;
		const code =
			typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
				? error.code
				: undefined;
		const message = error instanceof Error ? error.message : String(error);
		const mismatch = error instanceof LedgerPrefixError ? error.mismatch : undefined;
		const isKnownValidationError =
			message.startsWith(`${label} must `) ||
			message.startsWith(`${label} exceeds `) ||
			message === `${label} path changed during the run` ||
			message === "implementation ledger archive digest mismatch" ||
			message === "implementation ledger archive link changed" ||
			message === "implementation ledger changed during read" ||
			!!mismatch;
		if (repairTaskId) {
			const detail = !code && isKnownValidationError ? message : "implementation ledger could not be verified";
			throw new ImplementationPreflightError(
				"invalid",
				`${detail}. Restore the exact pre-worker ledger prefix and archives, then retry task ${repairTaskId} this turn.`,
				mismatch,
			);
		}
		if (!code && isKnownValidationError) throw asImplementationPreflightError("invalid", error);
		throw new ImplementationPreflightError(
			"invalid",
			code === "ENOENT" ? `${label} not found: ${path}` : `${label} could not be read: ${path}`,
		);
	}
}

async function readSnapshot<T>(read: () => Promise<T>, error: string): Promise<{ content?: T; error?: string }> {
	try {
		return { content: await read() };
	} catch {
		return { error };
	}
}
