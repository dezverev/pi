import { randomUUID } from "node:crypto";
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
	diagnoseImplementationPieceReport,
	evaluateImplementationConfidence,
	IMPLEMENTATION_CONFIDENCE_THRESHOLD,
	isImplementationHandoffAccepted,
	normalizeImplementationPiece,
	parseImplementationConfidenceCheckpoints,
} from "./implementation-piece.ts";
import { getImplementationGuidelines } from "./implementation-prompt.ts";
import { limitReport } from "./report.ts";
import type { ImplementationLease, TaskContext } from "./task-manager.ts";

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
	minimumObservedConfidence: Type.Optional(Type.Integer()),
	documentPath: Type.String(),
	documentUnchanged: Type.Boolean(),
	documentError: Type.Optional(Type.String()),
	ledgerPath: Type.String(),
	ledgerUpdated: Type.Boolean(),
	ledgerError: Type.Optional(Type.String()),
	handoffAccepted: Type.Boolean(),
	parseError: Type.Optional(Type.String()),
	parseErrorCode: Type.Optional(Type.String()),
	parseErrorKind: Type.Optional(Type.Union([Type.Literal("format"), Type.Literal("semantic")])),
});

export type ImplementationHandoff = Static<typeof handoffSchema>;

type ImplementationToolDetails = SubagentDisplayDetails & Pick<ChildResult, "modelResolutionFailure">;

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
		async execute(_id, params, signal, onUpdate) {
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
				const confidenceRunId = randomUUID();
				const prompt = [
					`Read the complete implementation document (read-only): ${document.absolute}`,
					`Progress ledger: ${ledger.absolute}\n${ledgerBefore === undefined ? "Create it before editing implementation files." : "Read it completely and append this run's progress without discarding prior history."}`,
					"If a read is truncated, continue reading until the full file has been read. Use the on-disk files, not an embedded copy.",
					`In the ledger include these exact marker shapes with your actual scores. Do not repeat the run ID elsewhere in the ledger:\n<!-- ${NAME}-confidence:${confidenceRunId}:initial:85% -->\n<!-- ${NAME}-confidence:${confidenceRunId}:milestone-1:85% --> (continue sequentially for each milestone)\n<!-- ${NAME}-confidence:${confidenceRunId}:final:85% -->\nReport the minimum marked score. Invalid or mismatched markers reject the handoff.`,
					`Assigned piece:\n${piece.task}`,
					params.context ? `Parent context:\n${params.context}` : "",
					params.relevantPaths?.length ? `Relevant paths:\n- ${params.relevantPaths.join("\n- ")}` : "",
					`Acceptance criteria:\n- ${piece.acceptanceCriteria.join("\n- ")}`,
					`Focused validation:\n- ${piece.focusedValidation.join("\n- ")}`,
				]
					.filter(Boolean)
					.join("\n\n");
				const { text, ledgerOnly, ...details } = await runChildAgent(
					{ name: NAME, prompt, ledger: env.onCleanDecomposition ? ledger : undefined },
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
				const ledgerUpdated =
					ledgerAfter.content !== undefined && (!ledgerBefore || !ledgerAfter.content.equals(ledgerBefore));
				const confidence = evaluateImplementationConfidence(
					report?.confidence,
					ledgerAfter.content &&
						parseImplementationConfidenceCheckpoints(ledgerAfter.content.toString("utf8"), confidenceRunId),
					report?.status,
				);
				const state = {
					...confidence,
					executionStatus: details.status,
					...(report && { pieceStatus: report.status }),
					documentUnchanged,
					ledgerUpdated,
				};
				const handoffAccepted = isImplementationHandoffAccepted(state);
				accepted = handoffAccepted;
				if (
					ledgerOnly &&
					report?.status === "needs-decomposition" &&
					confidence.confidenceEvidenceValid &&
					documentUnchanged &&
					ledgerUpdated
				)
					env.onCleanDecomposition?.();
				const parseError =
					decision && !decision.ok ? `[${decision.kind}:${decision.code}] ${decision.message}` : undefined;
				const handoff = {
					...state,
					handoffAccepted,
					confidenceRunId,
					confidenceThreshold: IMPLEMENTATION_CONFIDENCE_THRESHOLD,
					documentPath: document.path,
					...(documentAfter.error && { documentError: documentAfter.error }),
					ledgerPath: ledger.path,
					...(ledgerAfter.error && { ledgerError: ledgerAfter.error }),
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
					`- confidenceEvidenceValid=${state.confidenceEvidenceValid}; confidenceGatePassed=${state.confidenceGatePassed}; threshold ${IMPLEMENTATION_CONFIDENCE_THRESHOLD}%; report ${report ? `${report.confidence}%` : "invalid or missing"}; ledger minimum ${state.minimumObservedConfidence ?? "missing or invalid"}; ${state.confidenceCheckpointCount} valid checkpoint(s)`,
					`- documentUnchanged=${documentUnchanged}: ${document.path}${documentAfter.error ? ` (${documentAfter.error})` : ""}`,
					`- ledgerUpdated=${ledgerUpdated}: ${ledger.path}${ledgerAfter.error ? ` (${ledgerAfter.error})` : ""}`,
					...(parseError ? [`- Report rejected: ${parseError}`] : []),
				].join("\n");
				return {
					content: [{ type: "text", text: `${limitReport(text, 40_000)}\n\n${verification}` }],
					isError: details.status !== "completed" || !report,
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
