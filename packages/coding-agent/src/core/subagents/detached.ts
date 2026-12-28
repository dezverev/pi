import { isDeepStrictEqual } from "node:util";
import type { BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import { Value } from "typebox/value";
import type { ToolDef } from "../tools/index.ts";
import { validateCustomAgent } from "./custom-agent.ts";
import type { CustomIssuerSession } from "./custom-issuer.ts";
import type { ImplementationPreflightError } from "./implementation.ts";
import { type NormalizedImplementationPiece, normalizeImplementationPiece } from "./implementation-piece.ts";
import { validateSidetask } from "./sidetask.ts";
import type { SubagentTaskManager, TaskContext, TaskRequest, TaskResult } from "./task-manager.ts";

export type Assistant = BeforeToolCallContext["assistantMessage"];
type Execution = Parameters<ToolDef["execute"]>;
type Result = Awaited<ReturnType<ToolDef["execute"]>>;
export type CustomIssue = NonNullable<ReturnType<CustomIssuerSession["lookup"]>>;
export type NativeTarget = {
	tool: ToolDef;
	contextForking?: boolean;
	preflightError?: typeof ImplementationPreflightError;
	prepare(
		callId: string,
		input: object,
		turnId: string,
		assistant?: Assistant,
		detached?: boolean,
		customIssue?: CustomIssue,
		group?: boolean,
	): {
		manager: SubagentTaskManager;
		request: Omit<TaskRequest<Result>, "execute" | "recheck"> & { recheck(): void };
		execute(
			context: TaskContext,
			token: symbol | undefined,
			ctx: Execution[4],
			update?: Execution[3],
		): Promise<TaskResult<Result>>;
	};
};

export interface DetachedHooks {
	/** Throw on denial. Supply a fresh context for the linked target, never the launcher's. */
	authorize(role: string, callId: string, input: object, signal: AbortSignal): Promise<Execution[4]>;
	filter(role: string, callId: string, input: object, result: Result, signal: AbortSignal): Promise<Result>;
}

function freezeInput(input: object) {
	Object.freeze(input);
	for (const value of Object.values(input))
		if (value && typeof value === "object" && !Object.isFrozen(value)) freezeInput(value);
}

// No native details (including transcripts) cross the retention boundary. A filter
// may withhold evidence but cannot replace it with a different passing report.
function canonicalResult(native: TaskResult<Result>, filtered: Result, group: boolean) {
	const { state, reason, value } = native;
	const content = filtered.content.flatMap((block) =>
		block.type === "text" && typeof block.text === "string" ? [{ type: "text", text: block.text }] : [],
	);
	const intact =
		isDeepStrictEqual(content, value.content) &&
		isDeepStrictEqual(filtered.structuredContent, value.structuredContent);
	const truncated =
		group &&
		(value.details?.truncated === true || content.some(({ text }) => text.includes("[… report truncated …]")));
	const failed = !intact || truncated || filtered.isError || value.isError;
	const details = value.details;
	const structured = value.structuredContent;
	const gates = {
		status: details?.status,
		handoffAccepted: details?.handoffAccepted,
		blind: structured && typeof structured === "object" && "blind" in structured ? structured.blind : undefined,
		complete:
			structured && typeof structured === "object" && "complete" in structured ? structured.complete : undefined,
	};
	return {
		state: failed ? "failed" : state,
		reportLost: intact ? undefined : true,
		reason:
			reason ??
			(!intact
				? "verification_filtered"
				: truncated
					? "report_truncated"
					: filtered.isError
						? "filter_error"
						: undefined),
		value: { content, isError: Boolean(failed), gates, structuredContent: intact ? structured : undefined },
		evidencePaths: intact && details?.documentPath ? [details.documentPath, details.ledgerPath] : undefined,
	} satisfies TaskResult<unknown>;
}

type LinkedValue = ReturnType<typeof canonicalResult>["value"] | null;

export function linkedTarget(
	{ tool, prepare, contextForking, preflightError }: NativeTarget,
	args: unknown,
	assistant: Assistant | undefined,
	turnId: string,
	callId: string,
	{ authorize, filter }: DetachedHooks,
	signal?: AbortSignal,
	customIssue?: CustomIssue,
	checkGroup?: () => void,
) {
	const role = tool.name;
	const input = structuredClone(args);
	function validate(value: unknown): asserts value is object {
		if (
			!Value.Check(tool.parameters, value) ||
			!value ||
			typeof value !== "object" ||
			Object.keys(value).some((key) => !Object.hasOwn(tool.parameters.properties, key))
		)
			throw new Error(`Invalid ${role} input`);
		if (role === "custom_agent") validateCustomAgent(value);
		if (role === "sidetask") validateSidetask(value, contextForking);
		if (role === "implementationsubagent") {
			const { task, acceptanceCriteria, focusedValidation } = value as NormalizedImplementationPiece;
			normalizeImplementationPiece(task, acceptanceCriteria, focusedValidation);
		}
	}
	validate(input);
	freezeInput(input);
	let prepared: ReturnType<NativeTarget["prepare"]>;
	try {
		prepared = prepare(callId, input, turnId, assistant, true, customIssue, !!checkGroup);
	} catch {
		throw new Error("preflight_failed: check callable role, profile and issuing parent context");
	}
	const { manager, request, execute } = prepared;
	return {
		manager,
		request: {
			...request,
			signal,
			execute: async (context, token): Promise<TaskResult<LinkedValue>> => {
				const candidate = structuredClone(input);
				let ctx: Execution[4];
				try {
					ctx = await authorize(role, callId, candidate, context.signal);
					validate(candidate);
				} catch {
					return { state: "failed", reason: "target_denied", value: null, beforeEffects: true };
				}
				if (!ctx || !isDeepStrictEqual(candidate, input))
					return { state: "failed", reason: "target_changed", value: null, beforeEffects: true };
				try {
					checkGroup?.();
					request.recheck();
					context.signal.throwIfAborted();
					if (Date.now() >= context.deadline) throw new Error("Task deadline exceeded");
				} catch {
					return { state: "failed", reason: "recheck_failed", value: null, beforeEffects: true };
				}
				let native: TaskResult<Result>;
				try {
					native = await execute(context, token, ctx);
				} catch (error) {
					if (preflightError && error instanceof preflightError)
						return {
							state: "failed",
							reason: error.reason === "cancelled" ? "preflight_cancelled" : "preflight_failed",
							ledgerPrefixMismatch: error.ledgerPrefixMismatch,
							value: null,
							beforeEffects: true,
						};
					// No result filter has authorized worker exception text for retention.
					return { state: "failed", reason: "target_exception", value: null, reportLost: true };
				}
				try {
					const filtered = await filter(
						role,
						callId,
						structuredClone(input),
						structuredClone(native.value),
						context.signal,
					);
					// Filtering may await an extension while the host withdraws project trust.
					if (request.revocationSignal) request.recheck();
					checkGroup?.();
					return canonicalResult(native, filtered, !!checkGroup);
				} catch {
					// A failed filter grants no permission to retain its input or error.
					return canonicalResult(native, { content: [], details: undefined, isError: true }, !!checkGroup);
				}
			},
		} satisfies TaskRequest<LinkedValue>,
	};
}

export function reserveTarget(
	target: NativeTarget,
	args: unknown,
	assistant: Assistant | undefined,
	turnId: string,
	callId: string,
	hooks: DetachedHooks,
	required: boolean,
	signal?: AbortSignal,
	customIssue?: CustomIssue,
	checkManualCommit?: () => void,
) {
	const { manager, request } = linkedTarget(target, args, assistant, turnId, callId, hooks, signal, customIssue);
	const ticket = manager.reserve(
		checkManualCommit ? { ...request, runId: turnId, goalId: undefined } : request,
		required,
	);
	if (!checkManualCommit) return ticket;
	return {
		...ticket,
		commit() {
			request.recheck();
			checkManualCommit();
			ticket.commit();
		},
	};
}
