import { createHash } from "node:crypto";
import type { AfterToolCallContext, AgentMessage, AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, Message, ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { isDiscardedIdleResponse, responseStopFor } from "./response-watchdog.ts";
import type { SessionProjection } from "./session-manager.ts";
import { subagentName } from "./subagents/names.ts";

interface Position {
	readonly entryId: string;
	readonly block: number;
}
export interface OuterResultPosition extends Position {
	readonly toolCallId: string;
	/** #23: an exact foreground wrapper must retain the host's nested execution record. */
	readonly nestedDigest?: string;
}
export interface ProvenText extends Position {
	readonly origin: "user" | "assistant" | "toolResult" | "compactionSummary";
	readonly text: string;
}
export type OuterProof = OuterResultPosition & { readonly sha256: string };
export type DeliveryFailure = "provenance_unavailable" | "response_unsuccessful";
export interface DeliveryWatch {
	readonly targets: readonly OuterResultPosition[];
	observe(
		proofs: readonly OuterProof[],
		successful: boolean,
		retryCandidate?: AssistantMessage,
		failure?: DeliveryFailure,
	): void;
}
export interface RequestSnapshot {
	readonly history?: readonly ProvenText[];
	readonly proofs: readonly OuterProof[];
}

// Require the entire consecutive batch, both before hooks and at send. A result with a
// reused ID or a changed tool name cannot borrow another call's permission.
export function paired(messages: readonly AgentMessage[]): Map<AgentMessage, AssistantMessage> {
	const seen = new Set<string>();
	const returned = new Set<string>();
	const ambiguous = new Set<string>();
	for (const message of messages) {
		if (message.role === "toolResult") {
			if (returned.has(message.toolCallId)) ambiguous.add(message.toolCallId);
			returned.add(message.toolCallId);
		}
		if (message.role !== "assistant") continue;
		for (const block of message.content) {
			if (block.type !== "toolCall") continue;
			if (seen.has(block.id)) ambiguous.add(block.id);
			seen.add(block.id);
		}
	}
	const results = new Map<AgentMessage, AssistantMessage>();
	for (const [index, message] of messages.entries()) {
		if (message.role !== "assistant" || message.stopReason !== "toolUse") continue;
		const calls = message.content.filter((block) => block.type === "toolCall");
		const batch = messages.slice(index + 1, index + 1 + calls.length);
		if (messages[index + calls.length + 1]?.role === "toolResult") continue;
		if (
			calls.every((call, i) => {
				const result = batch[i];
				return (
					call.id &&
					!ambiguous.has(call.id) &&
					result?.role === "toolResult" &&
					result.toolCallId === call.id &&
					result.toolName === call.name
				);
			})
		)
			for (const result of batch) results.set(result, message);
	}
	return results;
}

interface ProjectedResult extends OuterProof {
	readonly batchDigest: string;
	readonly assistantEntryId: string;
	readonly toolName: string;
}

export interface TaskDelivery extends ProjectedResult {
	readonly id: string;
	readonly runId: string;
	readonly callId: string;
}

export interface NestedImplementation {
	responseSha256?: string;
	delivery?: ProjectedResult & { readonly nestedDigest: string };
}

export interface ForegroundReview {
	callId: string;
	readonly responseSha256: string;
	nested?: NestedImplementation;
	direct?: Pick<ProjectedResult, "entryId" | "assistantEntryId" | "batchDigest">;
}

/** Validate the same pinned batch at send, automatic compaction and both retry preflights. */
export function projectedForegroundReport(projection: SessionProjection, review: ForegroundReview) {
	const target = review.nested
		? review.nested.delivery
		: review.direct && {
				...review.direct,
				toolName: "implementationsubagent",
				toolCallId: review.callId,
				block: 0,
				sha256: review.responseSha256,
			};
	if (!target || target.sha256 !== review.responseSha256) return;
	if (!review.nested) {
		const message = projection.entries.find((e) => e.sourceEntry.id === target.entryId)?.messages[0];
		if (message?.role !== "toolResult" || message.content.length !== 1) return;
	}
	const text = projectedTaskResults(projection)(target);
	if (text !== undefined) return { target, text };
}

// #23: bind the whole native record (including its display omission flag), header and report.
// Only the trusted recorder can establish this digest, before any transcript interception.
export function wrapperDigest(message: ToolResultMessage) {
	if (message.nestedCalls) return callDigest([message.nestedCalls, message.content]);
}

/** A proven result survives only with its original assistant, call pairing and exact block. */
export function projectedTaskResults(projection: SessionProjection) {
	const entries = new Map(projection.entries.map((entry) => [entry.sourceEntry.id, entry.messages[0]]));
	const calls = paired(projection.messages);
	return (delivery: ProjectedResult): string | undefined => {
		const result = entries.get(delivery.entryId);
		const assistant = entries.get(delivery.assistantEntryId);
		if (
			assistant?.role !== "assistant" ||
			result?.role !== "toolResult" ||
			result.isError ||
			result.toolName !== delivery.toolName ||
			result.toolCallId !== delivery.toolCallId ||
			(delivery.nestedDigest !== undefined && wrapperDigest(result) !== delivery.nestedDigest) ||
			calls.get(result) !== assistant ||
			callDigest(assistant.content.filter((b) => b.type === "toolCall")) !== delivery.batchDigest
		)
			return;
		const block = result.content[delivery.block];
		if (block?.type === "text" && createHash("sha256").update(block.text).digest("hex") === delivery.sha256)
			return block.text;
	};
}

interface NativeCall {
	id: string;
	name: string;
	assistantId: string;
}

/** Session-local only. Never infer execution authority from replayed names or the current registry. */
export class NativeResultOrigins {
	private readonly executions = new WeakMap<object, { id: string; name: string; args: unknown }>();
	private readonly pending = new WeakMap<object, NativeCall>();
	private readonly entries = new WeakMap<object, NativeCall>();

	track(tool: AgentTool) {
		const { name, execute } = tool;
		if (!["read", "grep", "find", "ls", "edit", "write"].includes(name) && !subagentName(name)) return;
		tool.execute = async (id, args, ...rest) => {
			const result = await execute.call(tool, id, args, ...rest);
			this.executions.set(result, { id, name, args });
			return result;
		};
	}

	// Agent-core carries this exact content array into message_end, even for hook overrides.
	bind<T>({ result, args, toolCall }: AfterToolCallContext, assistantId: string, content: T[]) {
		const call = this.executions.get(result);
		this.executions.delete(result);
		if (!call || call.args !== args || call.id !== toolCall.id || call.name !== toolCall.name) return;
		const unique = [...content];
		this.pending.set(unique, { id: call.id, name: call.name, assistantId });
		return unique;
	}

	persist(content: object, entry: object) {
		const call = this.pending.get(content);
		this.pending.delete(content);
		if (call) this.entries.set(entry, call);
	}

	matches(entry: object, assistantId: string, id: string, name: string) {
		const call = this.entries.get(entry);
		return call?.assistantId === assistantId && call.id === id && call.name === name;
	}
}

export function callDigest(calls: readonly object[]): string {
	return createHash("sha256").update(JSON.stringify(calls)).digest("hex");
}

interface Origin {
	entryId: string;
	role: AgentMessage["role"];
	history: boolean;
	tool?: { id: string; name: string; assistant: Origin; error: boolean };
	batch?: { calls: readonly object[]; digest: string };
	positions?: WeakMap<object, number>;
	scalar?: boolean;
}

/** Single-use side table. No message decorations, text matching or transcript replay. */
class ProjectionTrace {
	private readonly origins = new WeakMap<object, Origin>();
	private readonly results = new WeakMap<object, Origin | null>();
	private readonly controls = new Map<string, Origin>();
	private readonly input: WeakRef<AgentMessage[]>;
	private output?: WeakRef<Message[]>;
	private valid = true;
	private readonly history: boolean;
	private readonly targets: Map<string, OuterResultPosition>;
	readonly delivery?: DeliveryWatch;

	constructor(
		projection: SessionProjection,
		history: boolean,
		targets: readonly OuterResultPosition[],
		native?: NativeResultOrigins,
		delivery?: DeliveryWatch,
	) {
		this.history = history;
		this.delivery = delivery;
		this.targets = new Map(targets.map((target) => [target.entryId, target]));
		this.input = new WeakRef(projection.messages);
		const pairs = paired(projection.messages);
		const ids = new Set<string>();
		const lastDialogue = projection.messages.findLastIndex((m) => m.role === "assistant" || m.role === "user");
		const currentBatch = new Set(projection.messages.slice(lastDialogue + 1));
		for (const { sourceEntry, messages } of projection.entries) {
			const { id: entryId, type } = sourceEntry;
			if (ids.has(entryId)) this.valid = false;
			ids.add(entryId);
			for (const message of messages) {
				if (this.origins.has(message)) this.valid = false;
				const origin: Origin = { entryId, role: message.role, history: false };
				this.origins.set(message, origin);
				if (type === "compaction" && message.role === "compactionSummary") origin.history = history;
				if (type !== "message") continue;
				if (
					message.role === "user" ||
					(message.role === "assistant" &&
						message.stopReason === "stop" &&
						!message.content.some((b) => b.type === "toolCall"))
				)
					origin.history = history;
				if (message.role === "toolResult") {
					const call = pairs.get(message);
					const assistant = call && this.origins.get(call);
					if (!assistant) continue;
					origin.tool = { id: message.toolCallId, name: message.toolName, assistant, error: message.isError };
					if (message.isError) continue;
					origin.history =
						history &&
						!currentBatch.has(message) &&
						!message.nestedCalls &&
						native?.matches(sourceEntry, assistant.entryId, message.toolCallId, message.toolName) === true;
				}
			}
		}
	}

	failed = () => {
		this.valid = false;
	};

	// Called synchronously on the runner's one structuredClone, before the first handler.
	cloned = (messages: AgentMessage[]) => {
		const input = this.input.deref();
		if (!input || input.length !== messages.length) return this.failed();
		let assistant: AssistantMessage | undefined;
		for (const [index, message] of messages.entries()) {
			const origin = this.origins.get(input[index]);
			if (!origin || message.role !== origin.role) return this.failed();
			this.origins.delete(input[index]);
			this.origins.set(message, origin);
			if (message.role === "assistant") assistant = message;
			const target = origin.tool && this.targets.has(origin.entryId);
			if (message.role === "toolResult") {
				// Recognize prior task wrappers, but never require their old text or use it as proof.
				const control =
					message.toolName === "task_result" ||
					(message.toolName === "codemode" &&
						(target || message.nestedCalls?.calls.some((c) => c.name.startsWith("task_"))));
				if (control && origin.tool) this.controls.set(origin.tool.id, origin);
				this.results.set(
					message.content,
					control && origin.tool && !this.results.has(message.content) ? origin : null,
				);
				if (target && assistant && origin.tool && !origin.tool.assistant.batch) {
					// An in-place edit can change a call or remove a sibling pair without breaking paired().
					const calls = assistant.content.filter((b) => b.type === "toolCall");
					origin.tool.assistant.batch = { calls, digest: callDigest(calls) };
				}
			}
			if (!origin.history && !target) continue;
			if (message.role === "compactionSummary") origin.scalar = true;
			else if (message.role === "user" || message.role === "assistant" || message.role === "toolResult") {
				if (typeof message.content === "string") origin.scalar = true;
				else {
					origin.positions = new WeakMap();
					for (const [i, block] of message.content.entries())
						if (block.type === "text") {
							if (origin.positions.has(block)) return this.failed();
							origin.positions.set(block, i);
						}
				}
			}
		}
	};

	matches(messages: AgentMessage[]) {
		return this.input.deref() === messages;
	}

	converted(input: AgentMessage[], output: Message[]) {
		const seen = new Set<Origin>();
		const contents = new Set<object>();
		let pairs: ReturnType<typeof paired> | undefined;
		let i = 0;
		for (const message of input) {
			let origin = this.origins.get(message);
			if (message.role === "toolResult") {
				const receipt = this.results.get(message.content);
				if (receipt) {
					if (contents.has(message.content)) return this.failed();
					contents.add(message.content);
				}
				// An immutable redaction has neither original wrapper nor content. Skip
				// this result without granting any origin, proof or history to its replacement.
				if (!origin && receipt === undefined) {
					const source = this.controls.get(message.toolCallId);
					if (
						source?.tool &&
						source.tool.name === message.toolName &&
						!seen.has(source) &&
						message.content.every((block) => !source.positions?.has(block))
					) {
						pairs ??= paired(input);
						const assistant = pairs.get(message);
						if (!assistant || this.origins.get(assistant) !== source.tool.assistant || output[i] !== message)
							return this.failed();
						seen.add(source);
						i++;
						continue;
					}
				}
				if (!origin && receipt) {
					const tool = receipt.tool;
					if (
						!tool ||
						message.isError !== tool.error ||
						message.toolCallId !== tool.id ||
						message.toolName !== tool.name
					)
						return this.failed();
					pairs ??= paired(input);
					const assistant = pairs.get(message);
					if (!assistant || this.origins.get(assistant) !== tool.assistant) return this.failed();
					origin = receipt;
					origin.history = false;
				}
			}
			if (message.role === "system" && !origin) {
				i++;
				continue;
			}
			if (!origin || seen.has(origin) || origin.role !== message.role) return this.failed();
			seen.add(origin);
			// Check before image filtering: the filter alone may introduce text blocks.
			if (
				(origin.history || origin.positions) &&
				(message.role === "user" || message.role === "assistant" || message.role === "toolResult")
			) {
				if (typeof message.content === "string") {
					if (!origin.scalar) return this.failed();
				} else if (message.content.some((block) => block.type === "text" && !origin.positions?.has(block))) {
					// A replaced report cannot prove delivery, but does not invalidate a separate intact receipt.
					if (origin.history) return this.failed();
					origin.positions = undefined;
				}
			}
			if (message.role === "bashExecution" && message.excludeFromContext) continue;
			const converted = output[i++];
			if (!converted) return this.failed();
			this.origins.set(converted, origin);
		}
		if (i !== output.length || this.output) return this.failed();
		this.output = new WeakRef(output);
	}

	finish(messages: Message[]): RequestSnapshot | undefined {
		if (!this.valid || this.output?.deref() !== messages) return;
		const history: ProvenText[] | undefined = this.history ? [] : undefined;
		const proofs: OuterProof[] = [];
		const pairs = paired(messages);
		for (const message of messages) {
			const origin = this.origins.get(message);
			if (!origin || (!origin.history && !origin.positions)) continue;
			const { entryId, role } = origin;
			if (role !== "user" && role !== "assistant" && role !== "toolResult" && role !== "compactionSummary") continue;
			if (message.role !== (role === "compactionSummary" ? "user" : role)) return;
			if (message.role === "toolResult") {
				const call = pairs.get(message);
				const nestedDigest = this.targets.get(entryId)?.nestedDigest;
				if (
					(nestedDigest !== undefined && wrapperDigest(message) !== nestedDigest) ||
					!call ||
					!origin.tool ||
					this.origins.get(call) !== origin.tool.assistant ||
					origin.tool.error ||
					message.isError ||
					message.toolCallId !== origin.tool.id ||
					message.toolName !== origin.tool.name
				)
					continue;
				const batch = origin.tool.assistant.batch;
				if (batch) {
					const calls = call.content.filter((b) => b.type === "toolCall");
					if (
						calls.length !== batch.calls.length ||
						calls.some((b, i) => b !== batch.calls[i]) ||
						callDigest(calls) !== batch.digest
					)
						continue;
				}
			}
			if (
				message.role === "assistant" &&
				(message.stopReason !== "stop" || message.content.some((b) => b.type === "toolCall"))
			)
				return;
			if (typeof message.content === "string") {
				if (!origin.scalar || !origin.history) return;
				history?.push(Object.freeze({ entryId, block: 0, origin: role, text: message.content }));
				continue;
			}
			const used = new Set<number>();
			for (const part of message.content) {
				if (part.type !== "text") continue;
				const block = role === "compactionSummary" ? 0 : origin.positions?.get(part);
				// Synthetic image placeholders have no input text identity.
				if (block === undefined) continue;
				if (used.has(block) || typeof part.text !== "string") return;
				used.add(block);
				if (origin.history) history?.push(Object.freeze({ entryId, block, origin: role, text: part.text }));
				const target = this.targets.get(entryId);
				if (
					target?.block === block &&
					origin.tool?.id === target.toolCallId &&
					!message.content.some((other) => other !== part && other.type === "text" && other.text === part.text)
				) {
					proofs.push(
						Object.freeze({
							entryId,
							block,
							toolCallId: target.toolCallId,
							sha256: createHash("sha256").update(part.text).digest("hex"),
						}),
					);
				}
			}
		}
		return Object.freeze({ history: history && Object.freeze(history), proofs: Object.freeze(proofs) });
	}
}

// Compare only proven request blocks, never replay parent history. A later context
// hook can redact a prior block without appending a persistent context edit.
function prefixDigest(history: readonly ProvenText[], length: number) {
	const hash = createHash("sha256");
	for (let i = 0; i < length; i++) hash.update(JSON.stringify(history[i]));
	return hash.digest("hex");
}

// #23: only AgentSession can select the exact failed response for immediate retry.
// Retaining a candidate until that decision does not acknowledge it or initiate a retry.
function canRetryDelivery(message: AssistantMessage) {
	if (responseStopFor(message)) return isDiscardedIdleResponse(message);
	return message.stopReason === "error" || message.stopReason === "length";
}

/** One lookup cutoff; separately captured evidence lives only as long as its caller. */
export class RequestProvenance {
	private readonly history: boolean;
	private readonly background: boolean;
	private targets: OuterResultPosition[] = [];
	private active?: ProjectionTrace;
	private issued?: WeakRef<AssistantMessage>;
	private auditable?: () => boolean;
	private snapshot?: RequestSnapshot;
	private current = new WeakSet<RequestSnapshot>();
	private prefix?: { length: number; digest: string };

	constructor(tasks: {
		sidetask: boolean;
		backgroundExecution: boolean;
		customAgents?: "off" | "global" | "global-and-project";
	}) {
		this.history = tasks.sidetask || (tasks.customAgents !== undefined && tasks.customAgents !== "off");
		this.background = tasks.backgroundExecution;
	}

	watchOuterResults(targets: readonly OuterResultPosition[]) {
		if (this.background)
			this.targets = targets.slice(0, 64).map(({ entryId, block, toolCallId }) => ({ entryId, block, toolCallId }));
	}
	isCurrent(snapshot: RequestSnapshot) {
		return this.current.has(snapshot);
	}
	invalidate(projectionChanged = false, reason: DeliveryFailure = "provenance_unavailable") {
		if (!projectionChanged) this.active?.delivery?.observe([], false, undefined, reason);
		this.current = new WeakSet();
		this.prefix = undefined;
		this.clearCutoff();
	}
	private clearCutoff() {
		this.active = undefined;
		this.issued = undefined;
		this.auditable = undefined;
		this.snapshot = undefined;
	}
	begin(projection: SessionProjection, native?: NativeResultOrigins, delivery?: DeliveryWatch) {
		this.clearCutoff();
		// A reviewed foreground rejection also needs a send proof in a foreground-only session.
		// #23: required proofs can outlive retained tasks. Never truncate newer receipts behind them.
		const targets = delivery?.targets ?? this.targets;
		// The first required launch needs an audited issuer before there are results to watch.
		if (this.history || this.background || delivery)
			this.active = new ProjectionTrace(projection, this.history, targets, native, delivery);
		this.targets = [];
	}
	transform(messages: AgentMessage[]) {
		if (!this.active?.matches(messages)) this.invalidate();
		return this.active;
	}
	converted(input: AgentMessage[], output: Message[]) {
		this.active?.converted(input, output);
	}
	prepareSend(auditable: () => boolean) {
		const trace = this.active;
		if (!trace) return;
		return {
			send: (messages: Message[]) => {
				if (this.active !== trace) return;
				const snapshot = trace.finish(messages);
				const history = snapshot?.history;
				if (this.history && !history) {
					this.invalidate();
					return;
				}
				if (history) {
					const prior = this.prefix;
					if (prior && (history.length < prior.length || prefixDigest(history, prior.length) !== prior.digest))
						this.current = new WeakSet();
					this.prefix = { length: history.length, digest: prefixDigest(history, history.length) };
				}
				this.snapshot = snapshot;
				return snapshot;
			},
			failed: () => {
				if (this.active === trace) this.invalidate();
			},
			interrupted: () => {
				if (this.active === trace)
					this.invalidate(false, this.snapshot ? "response_unsuccessful" : "provenance_unavailable");
			},
			bind: (message: AssistantMessage) => {
				if (this.active !== trace) return;
				if (!this.snapshot) return this.invalidate();
				this.active = undefined;
				const successful = message.stopReason === "stop" || message.stopReason === "toolUse";
				trace.delivery?.observe(
					this.snapshot.proofs,
					successful,
					canRetryDelivery(message) ? message : undefined,
					successful ? undefined : "response_unsuccessful",
				);
				if (!successful) return this.clearCutoff();
				this.issued = new WeakRef(message);
				this.auditable = auditable;
				this.current.add(this.snapshot);
			},
		};
	}
	canDeliver(message: AssistantMessage) {
		return this.issued?.deref() === message && this.auditable?.() === true;
	}
	forIssue(message: AssistantMessage) {
		return this.issued?.deref() === message ? this.snapshot : undefined;
	}
	get latest() {
		return this.issued?.deref() ? this.snapshot : undefined;
	}
}
