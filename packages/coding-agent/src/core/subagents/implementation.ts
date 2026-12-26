import { createHash, randomUUID } from "node:crypto";
import { type Static, Type } from "typebox";
import {
	formatChildProgress,
	renderSubagentCall,
	renderSubagentResult,
	type SubagentDisplayDetails,
} from "../../modes/interactive/components/subagent-tool-renderer.ts";
import { defineTool } from "../extensions/types.ts";
import { SETTINGS_DEFAULTS } from "../settings-defaults.ts";
import type { ImplementationGuidance } from "../settings-schema.ts";
import { type ChildEnvironment, type ChildResult, runChildAgent } from "./child.ts";
import { IMPLEMENTATION_DOC_ROOT, resolveImplementationArtifacts } from "./implementation-docs.ts";
import {
	canReviewImplementationReportFormat,
	diagnoseImplementationConfidenceDelta,
	diagnoseImplementationPieceReport,
	evaluateImplementationConfidence,
	IMPLEMENTATION_CONFIDENCE_THRESHOLD,
	type ImplementationConfidenceEvaluation,
	isImplementationHandoffAccepted,
	normalizeImplementationPiece,
	requiresImplementationUserApproval,
} from "./implementation-piece.ts";
import { getImplementationGuidelines } from "./implementation-prompt.ts";
import { type SplitReason, splitGuidance } from "./implementation-split.ts";
import { limitReport } from "./report.ts";
import type { ImplementationLease, ManagedImplementationRequest, TaskContext } from "./task-manager.ts";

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

	constructor(reason: "busy" | "invalid" | "cancelled", message: string) {
		super(message);
		this.reason = reason;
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
					artifacts = await resolveImplementationArtifacts(env.cwd, params.implementationDoc);
				} catch (error) {
					throw sanitizeArtifactResolveError(error, params.implementationDoc);
				}
				throwIfImplementationPreflightAborted(signal);
				const { document, ledger } = artifacts;
				const documentBefore = await readInitialArtifact(document.read, "implementation document", document.path);
				const ledgerBefore = await readInitialArtifact(ledger.read, "implementation ledger", ledger.path);
				throwIfImplementationPreflightAborted(signal);
				const retry = managed ? (params as ManagedImplementationRequest).retry : undefined;
				// Bind review to the exact design and ledger bytes and visible foreground report.
				// An absent ledger (null) differs from an empty file (""). Never expose the digest to tools.
				const reviewDigest = (history: Buffer | undefined, response: string) =>
					createHash("sha256")
						.update(
							JSON.stringify([
								document.absolute,
								documentBefore?.toString("base64"),
								ledger.absolute,
								history?.toString("base64") ?? null,
								response,
							]),
						)
						.digest("hex");
				if (retry) {
					const prior = env.taskContext?.reviewedHandoff;
					const result = ctx.sessionManager
						.buildSessionProjection()
						.messages.findLast(
							(message) =>
								message.role === "toolResult" &&
								message.toolName === NAME &&
								message.toolCallId === prior?.callId,
						);
					if (
						!prior ||
						result?.role !== "toolResult" ||
						result.isError ||
						result.content.length !== 1 ||
						result.content[0].type !== "text" ||
						reviewDigest(ledgerBefore, result.content[0].text) !== prior.digest
					)
						throw new ImplementationPreflightError(
							"invalid",
							"Reviewed design, ledger or foreground report changed or unavailable. Inspect artifacts and ask the user how to proceed.",
						);
				}
				const confidenceRunId = randomUUID();
				const prompt = [
					`Read the complete implementation document (read-only): ${document.absolute}`,
					`Progress ledger: ${ledger.absolute}\n${ledgerBefore === undefined ? "Create it before editing implementation files." : "Read it completely and append this run's progress without discarding prior history."}`,
					"If a read is truncated, continue reading until the full file has been read. Use the on-disk files, not an embedded copy.",
					env.onDecomposition
						? `Check scope before running shell commands. For a scope-only split, use native reads and edit/write only the progress ledger. Use this start time for the ledger instead of calling the shell: ${new Date().toISOString()}.`
						: "",
					getImplementationConfidenceMarkerPrompt(),
					`Assigned piece:\n${piece.task}`,
					params.context ? `Parent context:\n${params.context}` : "",
					retry
						? `Reviewed retry of native rejected task ${retry.taskId}:\n${retry.review}\nThe parent attests that the revised request retains existing authority; preserve the original work and rejection evidence. For an evidence-only correction, inspect the completed edits and focused checks, then append fresh evidence without redoing the implementation.`
						: "",
					params.relevantPaths?.length ? `Relevant paths:\n- ${params.relevantPaths.join("\n- ")}` : "",
					`Acceptance criteria:\n- ${piece.acceptanceCriteria.join("\n- ")}`,
					`Focused validation:\n- ${piece.focusedValidation.join("\n- ")}`,
				]
					.filter(Boolean)
					.join("\n\n");
				const { text, ledgerOnly, ledgerOnlyFailure, ...details } = await runChildAgent(
					{ name: NAME, prompt, ledger: env.onDecomposition ? ledger : undefined },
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
					readSnapshot(document.read),
					readSnapshot(ledger.read),
				]);
				const documentUnchanged =
					documentBefore !== undefined && (documentAfter.content?.equals(documentBefore) ?? false);
				const evidence = diagnoseImplementationConfidenceDelta(ledgerBefore, ledgerAfter.content);
				const historyLost = !evidence.ok && evidence.code === "confidence-history-replaced";
				const ledgerUpdated =
					!historyLost &&
					ledgerAfter.content !== undefined &&
					(!ledgerBefore || !ledgerAfter.content.equals(ledgerBefore));
				const ledgerError = ledgerAfter.error ?? (historyLost ? evidence.message : undefined);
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
				const handoffAccepted = !userApprovalRequired && isImplementationHandoffAccepted(state);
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
					env.onDecomposition &&
					visibleReport === text &&
					text.trim().length > 0 &&
					!handoffAccepted &&
					details.status === "completed" &&
					reviewable &&
					documentUnchanged &&
					ledgerError === undefined &&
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
					...(rejectedTaskId && (!report || report.status === "completed")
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
					env.taskContext?.recordImplementationStop?.({ digest: reviewDigest(ledgerAfter.content, response) });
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

async function readInitialArtifact(
	read: () => Promise<Buffer | undefined>,
	label: "implementation document" | "implementation ledger",
	path: string,
): Promise<Buffer | undefined> {
	try {
		return await read();
	} catch (error) {
		if (error instanceof ImplementationPreflightError) throw error;
		const code =
			typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
				? error.code
				: undefined;
		const message = error instanceof Error ? error.message : String(error);
		const isKnownValidationError =
			message.startsWith(`${label} must `) ||
			message.startsWith(`${label} exceeds `) ||
			message === `${label} path changed during the run`;
		if (!code && isKnownValidationError) throw asImplementationPreflightError("invalid", error);
		throw new ImplementationPreflightError(
			"invalid",
			code === "ENOENT" ? `${label} not found: ${path}` : `${label} could not be read: ${path}`,
		);
	}
}

async function readSnapshot(read: () => Promise<Buffer | undefined>): Promise<{ content?: Buffer; error?: string }> {
	try {
		return { content: await read() };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	}
}
