import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type {
	AfterToolCallContext,
	AgentTool,
	AgentTurnContext,
	BeforeToolCallContext,
} from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import {
	callDigest,
	type TaskDelivery as Delivery,
	type DeliveryWatch,
	projectedTaskResults,
} from "../request-provenance.ts";
import {
	buildSessionProjection,
	type ContextEditEntry,
	type SessionManager,
	type SessionProjection,
} from "../session-manager.ts";
import type { ToolDef } from "../tools/index.ts";
import { validateCustomAgent } from "./custom-agent.ts";
import type { Assistant, DetachedHooks } from "./detached.ts";
import type { CustomStartScript, ForegroundDispatch } from "./foreground.ts";
import type { ManualIssueFactory, ManualJob, ManualOutcome } from "./manual-group.ts";
import { SUBAGENT_NAMES } from "./names.ts";
import {
	deliveryGuidance,
	ImplementationAdmissionError,
	type SubagentTaskManager,
	statusSplitGuidance,
	type TaskStatus,
} from "./task-manager.ts";
import { isFileObservation } from "./tool-progress.ts";

const strict = { additionalProperties: false };
const id = Type.String({ minLength: 1, maxLength: 256, pattern: "\\S" });
const single = Type.Object({ id }, strict);
const directRoles = [...SUBAGENT_NAMES, "sidetask", "custom_agent"];
const schemas = {
	task_start: Type.Object(
		{
			role: Type.Union(directRoles.map((name) => Type.Literal(name))),
			request: Type.Object({}, { additionalProperties: true, description: "Exact native role arguments" }),
			required: Type.Optional(Type.Boolean()),
		},
		strict,
	),
	task_status: Type.Object({ id: Type.Optional(id) }, strict),
	task_wait: Type.Object(
		{
			ids: Type.Array(id, { minItems: 1, maxItems: 16, uniqueItems: true }),
			mode: Type.Optional(Type.Union([Type.Literal("any"), Type.Literal("all")])),
			timeoutMs: Type.Optional(Type.Integer({ minimum: 0, maximum: 120_000 })),
		},
		strict,
	),
	task_result: single,
	task_cancel: single,
};
type Name = keyof typeof schemas;
type Call = Pick<BeforeToolCallContext, "toolCall" | "args" | "assistantMessage">;
type Ticket = ReturnType<ForegroundDispatch["reserve"]>;
type Projection = { content: readonly { type: string; text?: string }[]; isError?: boolean };

export interface TaskToolHost {
	manager: SubagentTaskManager;
	dispatch: Pick<ForegroundDispatch, "reserve"> &
		Partial<
			Pick<
				ForegroundDispatch,
				"reserveManualSidetask" | "reserveManualCustom" | "checkCustomStart" | "prepareManualJob"
			>
		>;
	directCustomStart?(): boolean;
	projectAgentsVisible?(): boolean;
	hooks: DetachedHooks;
	/** Undefined outside an authorized long-lived parent run. */
	currentRun(): string | undefined;
	canDeliver(assistant: Assistant): boolean;
	/** Resolve by native registration identity AND current callable selection, never by name alone. */
	callableNative(name: string, candidate?: ReadonlySet<string>): boolean;
}

export interface TaskOperation {
	name: Name;
	callId: string;
	ids: readonly string[];
}
interface Inspection {
	kind: string;
	tasks: { id: string; state: TaskStatus["state"]; ended: boolean }[];
	wait: boolean;
	args: unknown;
	contentDigest: string;
}
interface Operation extends TaskOperation {
	ticket?: Ticket;
	statusIds?: string[];
	inspection?: Inspection;
	nativeError?: string;
	deliveryTaskId?: string;
	firstRetrieval?: boolean;
	block?: { text: string; deliveryToken: string };
	filtered?: boolean;
	checkCustomCommit?(projected: unknown): void;
	exportContent?: Projection["content"];
	duplicateLaunch?: "first" | "repeat";
}
export interface TaskBatchSummary {
	assistantEntryId?: string;
	disposition: "success" | "failed" | "terminated" | "aborted" | "length" | "end";
	operations: (TaskOperation & { outerId: string })[];
	truncated: boolean;
	launched: string[];
	duplicateLaunch?: Operation["duplicateLaunch"];
	mixed?: boolean;
	deliveries: Delivery[];
}

interface GuardStop {
	source: "system";
	operationCount: number;
	operations: { name: Name; count: number }[];
	committedLaunchCount: number;
	outstandingRequiredCount: number;
	truncated?: true;
}

interface BatchCall {
	deliveryBatchDigest?: string;
	scriptCallDigest?: string;
	scriptResultDigest?: string;
	persisted?: { entryId: string; message: ToolResultMessage };
	assistant: Assistant;
	runId: string;
	nested: boolean;
	outerId: string;
	operations: Map<string, Operation>;
	candidate?: Operation | false;
	selected?: Operation;
}

function validateCustomStart(value: object) {
	for (const key of Reflect.ownKeys(value)) {
		const field = Object.getOwnPropertyDescriptor(value, key);
		if (!Object.hasOwn(schemas.task_start.properties, key) || !field?.enumerable || !("value" in field))
			throw new Error("Invalid custom task envelope");
	}
	validateCustomAgent(Object.getOwnPropertyDescriptor(value, "request")?.value);
}

function visibleAgent(s: TaskStatus, projectVisible: boolean) {
	return s.agent?.startsWith("project:") && !projectVisible ? undefined : s.agent;
}

function status(s: TaskStatus, projectVisible: boolean) {
	const {
		id,
		role,
		state,
		model,
		progress,
		childCount,
		activeChildren,
		required,
		reason,
		possiblePartialEdits,
		accountingIncomplete,
	} = s;
	return {
		id,
		role,
		agent: visibleAgent(s, projectVisible),
		detached: s.detached,
		resultAvailable: s.detached && s.endedAt !== undefined,
		acknowledged: s.detached ? s.acknowledged : undefined,
		deliveryIssue: s.deliveryIssue,
		deliveryGuidance: s.deliveryIssue && deliveryGuidance[s.deliveryIssue],
		state,
		required,
		elapsedMs: Math.max(0, (s.endedAt ?? Date.now()) - s.createdAt),
		model,
		progress,
		childCount,
		activeChildren,
		reason,
		splitGuidance: statusSplitGuidance(s),
		possiblePartialEdits,
		accountingIncomplete,
	};
}

function response(data: Record<string, unknown>, operation?: Operation) {
	const deliveryToken = operation && randomUUID();
	const text = JSON.stringify({ ...data, deliveryToken });
	if (operation && deliveryToken) operation.block = { deliveryToken, text };
	return { content: [{ type: "text" as const, text }], structuredContent: JSON.parse(text), details: undefined };
}

function intact(result: Projection | undefined, text: string) {
	return (
		result &&
		!result.isError &&
		result.content.filter((block) => block.type === "text" && block.text === text).length === 1
	);
}

function goalDigest(value: unknown) {
	const json = JSON.stringify(value, (_, item) =>
		item && typeof item === "object" && !Array.isArray(item)
			? Object.fromEntries(
					Object.keys(item)
						.sort()
						.map((key) => [key, item[key]]),
				)
			: item,
	);
	return createHash("sha256").update(json).digest("hex");
}

// #23: bind the actual response separately from the stable native facts. Neither
// elapsed time, progress counters nor varying the timeout makes an inspection new.
function inspectTasks(
	op: Operation,
	args: unknown,
	tasks: TaskStatus[],
	data: Record<string, unknown>,
	mode?: "any" | "all",
) {
	const result = response(data);
	op.inspection = {
		kind: op.name === "task_status" && !op.ids.length ? "list" : (mode ?? op.name),
		tasks: tasks.map(({ id, state, endedAt }) => ({ id, state, ended: endedAt !== undefined })),
		wait: op.name === "task_wait",
		args,
		contentDigest: goalDigest(result.content),
	};
	return result;
}

interface GoalReport {
	signature: string;
	hasReport: boolean;
	visual?: string;
	gate: {
		role: string;
		agent?: string;
		advisory?: boolean;
		state: string;
		status?: string;
		handoffAccepted?: boolean;
		blind?: boolean;
		complete?: boolean;
	};
}

function goalReport(request: string, block: string, compacted = false): GoalReport {
	const { role, agent, state, reason, value } = JSON.parse(block);
	const { status, handoffAccepted, blind, complete } = value?.gates ?? {};
	const gate =
		role === "custom_agent"
			? { role, agent, state, advisory: true }
			: { role, state, status, handoffAccepted, blind, complete };
	const structured = value?.structuredContent;
	if (role === "implementationsubagent" && structured) delete structured.confidenceRunId;
	// #23: a compacted gate is not a fresh tool result or a source of visual report text.
	const text = compacted ? undefined : value?.content?.map((part: { text: string }) => part.text).join("\n");
	return {
		gate,
		hasReport: Boolean(text?.trim()) && state !== "cancelled",
		signature: goalDigest([request, gate, reason, value?.content, structured]),
		visual: role === "visual-critic" ? text : undefined,
	};
}

/** One per generation. The host owns outer-call keys, never the script or model. */
export class TaskTools {
	readonly definitions: ToolDef[];
	private readonly host: TaskToolHost;
	private readonly calls = new WeakMap<object, BatchCall>();
	private readonly failedFilters = new WeakMap<object, BatchCall>();
	private scriptEvidence = new WeakMap<object, Set<string>>();
	private completedWork = new WeakMap<object, Map<string, string>>();
	private readonly issues = new WeakMap<
		object,
		{ key: object; operation: Operation; original: unknown; call: Call["toolCall"]; script?: CustomStartScript }
	>();
	private run?: string;
	private resolvedImplementations?: ReadonlySet<string>;
	// Retention can evict acknowledged reports before the parent run finishes.
	private readonly required = new Map<
		string,
		{
			reminded: boolean;
			terminal?: Pick<TaskStatus, "state" | "reason">;
			deliveryDiagnosticUsed?: boolean;
			deliveryRetryUsed?: boolean;
			compactionRetry?: boolean;
		}
	>();
	/** Latest task batch only. Delivery candidates do not acknowledge reports. */
	lastBatch?: TaskBatchSummary;
	private pending: Delivery[] = [];
	private pendingRequest?: object;
	private readonly visible = new Map<string, Delivery>();
	// #23: settlement only. Never include these in a delivery watch or authorize a reviewed retry.
	private readonly compacted = new Map<
		string,
		Pick<Delivery, "entryId" | "assistantEntryId"> & { goal?: GoalReport }
	>();
	// Preserve the first surviving proof per task plus two full batches of alternate entry positions.
	private readonly rereads = new Map<string, Delivery>();
	private progress = 0;
	private seenProgress = 0;
	private empty = false;
	private diagnosticUsed = false;
	private readonly inspections = new Map<string, Set<string>>();
	private ready = false;
	private previousStatus?: string[];
	private settledPoll?: { summary: TaskBatchSummary; direct?: Operation; inspections?: Inspection[] };
	private nestedImplementationBlock?: string;
	private readonly launchWindow = new Map<string, { id: string; diagnosed: boolean }>();
	private readonly pollCounts = new Map<Name, number>();
	private pollLaunches = 0;
	private pollTruncated = false;
	private guardStop?: GuardStop;
	private readonly attemptedDeliveries = new Set<string>();
	private usedControls = false;
	private readonly evidence = new Set<string>();
	/** Sticky until a fresh parent run, including across retries and agent.continue(). */
	notVerifiedReason?: string;

	private readonly goalRequests = new Map<string, string>();
	private readonly controlEntries = new Set<string>();

	beginRun(runId: string) {
		if (this.run !== runId) this.dropPending();
		this.goalRequests.clear();
		this.controlEntries.clear();
		this.run = runId;
		this.resolvedImplementations = this.host.manager.beginImplementationSettlement(runId);
		this.lastBatch = undefined;
		this.diagnosticUsed = false;
		this.required.clear();
		this.compacted.clear();
		this.notVerifiedReason = undefined;
		this.usedControls = false;
		this.evidence.clear();
		this.guardStop = undefined;
		this.nestedImplementationBlock = undefined;
		this.resetPolls();
	}

	resetPolls(launched: readonly string[] = []) {
		this.seenProgress = this.acknowledgmentCount;
		this.empty = false;
		this.inspections.clear();
		this.ready = false;
		this.pollCounts.clear();
		this.pollLaunches = 0;
		this.pollTruncated = false;
		this.previousStatus = undefined;
		this.settledPoll = undefined;
		// Independent work resets earlier launches, not its own committed siblings.
		for (const [digest, { id }] of this.launchWindow) if (!launched.includes(id)) this.launchWindow.delete(digest);
		this.attemptedDeliveries.clear();
	}

	get guarded() {
		return this.usedControls;
	}

	get hasRequirements() {
		return this.required.size > 0;
	}

	/** A reservation can already be visible to synchronous observers before commit. */
	get needsDeliveryControls() {
		return (
			!this.allReportsDelivered ||
			this.host.manager
				.list()
				.some((task) => task.runId === this.run && task.detached && task.required && !task.acknowledged)
		);
	}

	private delivered(id: string) {
		return this.visible.has(id) || this.compacted.has(id);
	}

	get allReportsDelivered() {
		return [...this.required.keys()].every((id) => this.delivered(id));
	}

	/** #23: charge each requirement separately. An ignored or redacted report
	 * neither buys another reminder nor suppresses another task's retrieval. */
	takeReminder() {
		const missing: string[] = [];
		for (const [id, item] of this.required) {
			if (item.reminded || item.terminal || this.host.manager.status(id)?.endedAt === undefined) continue;
			item.reminded = true;
			missing.push(id);
		}
		return missing;
	}

	outcome(aborted: boolean, answer: boolean) {
		const reasons: string[] = [];
		if (this.notVerifiedReason) reasons.push(this.notVerifiedReason);
		for (const [id, item] of this.required) {
			const status = item.terminal ?? this.host.manager.status(id);
			// Only native review-chain members (rejections and prefix refusals) can be replaced, never delivery.
			const delivered = this.delivered(id);
			const replaced = delivered && this.resolvedImplementations?.has(id);
			if (status?.state !== "completed" && !replaced)
				reasons.push(`${id}: ${status?.state ?? "unavailable"}${status?.reason ? ` (${status.reason})` : ""}`);
			if (!delivered) reasons.push(`${id}: ${item.terminal ? "evidence_removed" : "unacknowledged"}`);
		}
		if (this.hasRequirements && !answer) reasons.push("missing_final_answer");
		const outcome: "aborted" | "not_verified" | "verified" = aborted
			? "aborted"
			: reasons.length
				? "not_verified"
				: "verified";
		return {
			type: "task_run_outcome" as const,
			runId: this.run!,
			outcome,
			ids: [...this.required.keys()],
			reasons,
			...(this.nestedImplementationBlock && { implementationBlock: this.nestedImplementationBlock }),
			// A user abort during cleanup can change the final outcome, not who initiated the stop.
			...(this.notVerifiedReason === "repeated_empty_task_controls" && { guardStop: this.guardStop }),
		};
	}

	get liveRequired() {
		return this.host.manager
			.list()
			.filter(
				(t) =>
					t.runId === this.run && t.detached && t.required && t.endedAt === undefined && t.state !== "reserved",
			);
	}

	// #23: bind the actual input and successful execution before mutable result hooks.
	// A script's outer hash checks integrity only; only native calls inside it earn credit.
	captureWork({ assistantMessage, toolCall, args, result, isError }: AfterToolCallContext, script?: object) {
		const { name, id } = toolCall;
		if (
			isError ||
			Object.hasOwn(schemas, name) ||
			(!this.guarded &&
				!assistantMessage.content.some(
					(b) => b.type === "toolCall" && (b.name === "codemode" || Object.hasOwn(schemas, b.name)),
				)) ||
			(name !== "codemode" && !this.host.callableNative(name)) ||
			(script && this.calls.get(script)?.assistant !== assistantMessage) ||
			!isDeepStrictEqual(toolCall.arguments, args) ||
			!result.content.some((block) => block.type === "image" || block.text.trim())
		)
			return;
		const hash = goalDigest([name, args, result.content]);
		// Verify all output, but don't let timers, process IDs or shell noise renew identical actions.
		return (filtered: Projection) => {
			if (filtered.isError || goalDigest([name, args, filtered.content]) !== hash) return;
			if (script) {
				const hashes = this.scriptEvidence.get(script) ?? new Set<string>();
				if (hashes.size < 32) hashes.add(isFileObservation(name) ? hash : goalDigest([name, args]));
				this.scriptEvidence.set(script, hashes);
			} else {
				const calls = this.completedWork.get(assistantMessage) ?? new Map<string, string>();
				calls.set(id, hash);
				this.completedWork.set(assistantMessage, calls);
			}
		};
	}

	/** Only independently committed non-control results count. A mixed script cannot
	 * vouch for its own output, and a fresh call ID does not make old text new. */
	independentEvidence(
		turn: AgentTurnContext,
		batch: ReadonlyMap<string, object> | undefined,
		entryIds: WeakMap<object, string>,
		projection: SessionProjection,
	) {
		const completed = this.completedWork.get(turn.message);
		const assistantId = entryIds.get(turn.message);
		if (!completed || !assistantId || this.host.currentRun() !== this.run) return false;
		const entries = new Map(projection.entries.map((entry) => [entry.sourceEntry.id, entry.messages[0]]));
		const assistant = entries.get(assistantId);
		if (assistant?.role !== "assistant") return false;
		let fresh = false;
		for (const result of turn.toolResults) {
			const key = batch?.get(result.toolCallId);
			const hash = completed.get(result.toolCallId);
			if (!hash || result.isError || (result.toolName === "codemode" && !key)) continue;
			const calls = assistant.content.filter((block) => block.type === "toolCall" && block.id === result.toolCallId);
			const call = calls[0];
			if (calls.length !== 1 || call.type !== "toolCall" || call.name !== result.toolName) continue;
			const id = entryIds.get(result);
			const projected = id && entries.get(id);
			if (
				!projected ||
				projected.role !== "toolResult" ||
				projected.isError ||
				projected.toolCallId !== result.toolCallId ||
				projected.toolName !== result.toolName ||
				!isDeepStrictEqual(projected.content, result.content) ||
				goalDigest([call.name, call.arguments, projected.content]) !== hash
			)
				continue;
			const observation = isFileObservation(call.name) ? hash : goalDigest([call.name, call.arguments]);
			for (const digest of key ? (this.scriptEvidence.get(key) ?? []) : [observation]) {
				if (this.evidence.has(digest)) continue;
				// Keep a bounded history, not a cumulative work budget.
				if (this.evidence.size >= 512) this.evidence.delete(this.evidence.values().next().value!);
				this.evidence.add(digest);
				fresh = true;
			}
		}
		return fresh;
	}

	get guardExplanation(): string | undefined {
		if (this.notVerifiedReason !== "repeated_empty_task_controls" || !this.guardStop) return undefined;
		const controls = this.guardStop.operations.map(({ name, count }) => `${name}: ${count}`).join(", ");
		return `Repeated task controls without progress (${controls}${this.guardStop.truncated ? ", truncated" : ""}).`;
	}

	private stop(): "stop" {
		const operations = [...this.pollCounts].map(([name, count]) => ({ name, count }));
		this.guardStop = {
			source: "system",
			operationCount: operations.reduce((total, op) => total + op.count, 0),
			operations,
			committedLaunchCount: this.pollLaunches,
			outstandingRequiredCount: this.liveRequired.length,
			...(this.pollTruncated ? { truncated: true as const } : {}),
		};
		return "stop";
	}

	// Recovery is charged to this requirement, not the window cleared by resetPolls.
	private takeDeliveryRecovery(summary: TaskBatchSummary, direct?: Operation) {
		if (!direct?.deliveryTaskId || summary.mixed || summary.truncated) return;
		const item = this.required.get(direct.deliveryTaskId);
		const issue = this.host.manager.deliveryRecovery(direct.deliveryTaskId, this.run);
		if (!item || !issue) return;
		if (direct.name === "task_status" || direct.name === "task_start") {
			if (item.deliveryDiagnosticUsed) return;
			item.deliveryDiagnosticUsed = true;
			return "diagnostic";
		}
		if (direct.name !== "task_result") return;
		if (direct.firstRetrieval && issue === "candidate_dropped") return "dropped";
		if (item.deliveryRetryUsed || summary.deliveries[0]?.id !== direct.deliveryTaskId) return;
		item.deliveryRetryUsed = true;
		return "retry";
	}

	// #23: each retained task has finitely many native states and control kinds.
	// Charge every fact in a batch, not permutations of the same wait groups.
	private rememberInspections(batch: Inspection[]) {
		const retained = new Map(this.host.manager.list().map((task) => [task.id, task]));
		for (const id of this.inspections.keys()) if (id && !retained.has(id)) this.inspections.delete(id);
		let fresh = false;
		let waiting = false;
		let liveTarget = false;
		let settledSinceInspection = false;
		let ready = batch.length > 1;
		for (const { kind, tasks, wait } of batch) {
			const terminal = tasks.some((task) => task.ended);
			ready ||= wait || terminal;
			if (!tasks.length && !this.inspections.has("")) {
				// An empty list has no ID; task handles are never empty.
				this.inspections.set("", new Set());
				fresh = true;
			}
			for (const { id, state, ended } of tasks) {
				const current = retained.get(id);
				if (!current || state === "reserved") continue;
				const seen = this.inspections.get(id) ?? new Set<string>();
				const fact = `${kind}:${state}`;
				if (!seen.has(fact)) {
					seen.add(fact);
					this.inspections.set(id, seen);
					fresh = true;
				}
				if (ended) continue;
				settledSinceInspection ||= current.endedAt !== undefined;
				if (!this.required.has(id)) continue;
				liveTarget = true;
				// A wait-any with a match did not time out.
				waiting ||= wait && !(kind === "any" && terminal);
			}
		}
		// The requested task may have settled between native execution and poll.
		// Never sleep on some other live worker in that case.
		this.ready = settledSinceInspection || !liveTarget || (fresh && ready);
		return fresh || waiting;
	}

	/** A new export gets one chance to reach the provider, never credit before proof. */
	poll(summary: TaskBatchSummary | undefined, independentEvidence: boolean): "stop" | "defer" | undefined {
		// Drop turn-local bindings even for hidden, failed or unprojected turns.
		this.completedWork = new WeakMap();
		this.scriptEvidence = new WeakMap();
		// A delivery acknowledgment resets prior polls, not the status issued by the acknowledging turn.
		const settled = this.settledPoll?.summary === summary ? this.settledPoll : undefined;
		const direct = settled?.direct;
		if (independentEvidence || this.seenProgress !== this.acknowledgmentCount) this.resetPolls(summary?.launched);
		const previousStatus = this.previousStatus;
		this.previousStatus = undefined;
		this.ready = false;
		this.settledPoll = undefined;
		if (!summary?.operations.length) return;
		this.usedControls = true;
		// #23: a compacted candidate gets one fresh committed export, even after a reminder.
		// Spend the existing per-task retry even if independent work also clears the poll.
		let compactionRetry = false;
		for (const { id } of summary.deliveries) {
			const item = this.required.get(id);
			if (!item?.compactionRetry) continue;
			item.compactionRetry = false;
			item.reminded = true;
			item.deliveryRetryUsed = true;
			compactionRetry = true;
		}
		if (independentEvidence) return;
		// Keep only counts for the fixed native control names across this poll window.
		for (const { name } of summary.operations) this.pollCounts.set(name, (this.pollCounts.get(name) ?? 0) + 1);
		this.pollLaunches += summary.launched.length;
		this.pollTruncated ||= summary.truncated;
		// #22: a dropped first receipt spends the normal delivery chance. Neither
		// the diagnostic nor a fresh committed retry counts as progress.
		const recovery = this.takeDeliveryRecovery(summary, direct);
		if (recovery === "diagnostic") {
			this.ready = true;
			this.empty = true;
			return "defer";
		}
		// One failed export must not consume a sibling's first delivery opportunity.
		let exporting = compactionRetry || recovery === "retry";
		const attempts = summary.deliveries.map((d) => d.id);
		if (recovery === "dropped" && direct?.deliveryTaskId) attempts.push(direct.deliveryTaskId);
		for (const id of attempts) {
			if (this.attemptedDeliveries.has(id)) continue;
			if (!this.compacted.has(id) && this.host.manager.status(id)?.acknowledged !== false) continue;
			this.attemptedDeliveries.add(id);
			exporting = true;
		}
		if (exporting) {
			this.ready = true;
			this.empty = true;
			return "defer";
		}
		// #23: a fresh inspection returns to the model; an unchanged timed-out
		// required wait parks instead of spinning or cancelling productive work.
		const inspections = settled?.inspections?.filter(
			({ tasks }) => !this.attemptedDeliveries.size || tasks.some((t) => !this.attemptedDeliveries.has(t.id)),
		);
		const continuing = inspections && this.rememberInspections(inspections);
		// Let the model see one native diagnostic. Leave the empty poll charged, even across retries.
		if (
			this.empty &&
			!this.diagnosticUsed &&
			direct?.name === "task_result" &&
			direct.nativeError &&
			previousStatus?.includes(direct.ids[0]) &&
			!this.needsDeliveryControls
		) {
			this.diagnosticUsed = true;
			return "defer";
		}
		// #23: only distinct starts can commit. Give the parent one diagnostic per
		// original without parking behind it, even after an intervening inspection.
		if (summary.launched.length) {
			this.empty = false;
			return "defer";
		}
		if (summary.duplicateLaunch === "repeat") return this.stop();
		if (summary.duplicateLaunch) this.ready = true;
		else if (continuing) this.previousStatus = direct?.statusIds;
		else if (inspections || this.empty) return this.stop();
		this.empty = true;
		return "defer";
	}

	get shouldPark() {
		// A first explicit wait already waited, including an any-match or a timeout.
		return this.empty && !this.ready;
	}

	/** Monotonic first exposures, independent of repeated reads and subsequent redaction. */
	get acknowledgmentCount() {
		return this.progress;
	}

	verificationEvidence(id: string) {
		return this.visible.get(id);
	}

	/** Read only the exact acknowledged block, never manager details or a script preview. */
	goalEvidence(projection: SessionProjection) {
		this.project(projection);
		const reports = new Map<string, GoalReport>();
		for (const [id, receipt] of this.compacted) {
			if (receipt.goal && !this.resolvedImplementations?.has(id)) reports.set(receipt.entryId, receipt.goal);
		}
		for (const d of this.visible.values()) {
			const request = this.goalRequests.get(d.id);
			if (!request || d.runId !== this.run || this.resolvedImplementations?.has(d.id)) continue;
			const result = projection.entries.find((entry) => entry.sourceEntry.id === d.entryId)?.messages[0];
			const block = result?.role === "toolResult" && result.content[d.block];
			if (!block || block.type !== "text") continue;
			reports.set(d.entryId, goalReport(request, block.text));
		}
		return { reports, controls: this.controlEntries, names: new Set(this.definitions.map((tool) => tool.name)) };
	}

	get trackingEvidence() {
		return this.visible.size > 0 || this.pending.length > 0;
	}

	private recordDropped(ids: Iterable<string>) {
		// Multiple retrievals can be in flight for one task. A surviving sibling can still deliver it.
		for (const id of ids)
			if (!this.pending.some((d) => d.id === id)) this.host.manager.recordDeliveryIssue(id, "candidate_dropped");
	}

	private dropPending() {
		const candidates = this.pending;
		this.pending = [];
		this.pendingRequest = undefined;
		this.recordDropped(candidates.map((d) => d.id));
	}

	private retainVisible(survives: (d: Delivery) => boolean) {
		for (const [id, evidence] of this.visible) if (!survives(evidence)) this.visible.delete(id);
		for (const [entryId, other] of this.rereads) {
			if (!survives(other)) this.rereads.delete(entryId);
			else if (!this.visible.has(other.id)) {
				this.compacted.delete(other.id);
				this.visible.set(other.id, other);
				this.rereads.delete(entryId);
			}
		}
	}

	/** #23: only the compaction append boundary can retire a proven pair. Recheck
	 * the pre-cut projection, not the summary, manager acknowledgment or raw history. */
	projectionChanged(store: SessionManager, edit?: ContextEditEntry) {
		if (edit) {
			for (const [id, receipt] of this.compacted) {
				if (edit.targetId === receipt.entryId || edit.targetId === receipt.assistantEntryId)
					this.compacted.delete(id);
			}
		}
		const leaf = edit ? undefined : store.getLeafEntry();
		if (!edit && leaf?.type !== "compaction") this.compacted.clear();
		if (!this.trackingEvidence && (edit || !this.compacted.size)) return;
		const projection = store.buildSessionProjection();
		if (leaf?.type === "compaction" && this.hasRequirements) {
			const kept = new Set(projection.entries.map(({ sourceEntry }) => sourceEntry.id));
			// A later, wider cut cannot reinstate an old pair as live evidence.
			for (const [id, d] of this.compacted) {
				if (kept.has(d.assistantEntryId) || kept.has(d.entryId)) this.compacted.delete(id);
			}
			if (!this.trackingEvidence) return;
			const before = projectedTaskResults(buildSessionProjection(store.getEntries(), leaf.parentId));
			for (const [id, d] of this.visible) {
				if (!this.required.get(id)?.terminal || kept.has(d.assistantEntryId) || kept.has(d.entryId)) continue;
				const block = before(d);
				if (!block) continue;
				const request = this.goalRequests.get(id);
				this.compacted.set(id, {
					entryId: d.entryId,
					assistantEntryId: d.assistantEntryId,
					goal: request ? goalReport(request, block, true) : undefined,
				});
			}
			for (const d of this.pending) {
				const item = this.required.get(d.id);
				if (!item || item.terminal || item.deliveryRetryUsed || kept.has(d.assistantEntryId) || !before(d))
					continue;
				item.compactionRetry = true;
				item.reminded = false;
			}
		}
		this.project(projection);
	}

	/** Recheck the active branch after edits, even when settlement needs no further request. */
	project(projection: SessionProjection) {
		if (!this.trackingEvidence) return;
		const projected = projectedTaskResults(projection);
		const survives = (d: Delivery) => projected(d) !== undefined;
		const candidates = this.pending;
		this.pending = candidates.filter(survives);
		if (candidates.length !== this.pending.length) this.recordDropped(candidates.map((d) => d.id));
		this.retainVisible(survives);
	}

	/** Re-project within one request or its immediate automatic retry of the exact failed response. */
	watch(projection: SessionProjection, request: object, failed?: Assistant): DeliveryWatch | undefined {
		if (
			this.notVerifiedReason === "repeated_empty_task_controls" ||
			(this.pendingRequest && this.pendingRequest !== request && this.pendingRequest !== failed)
		)
			this.dropPending();
		this.project(projection);
		this.pendingRequest = this.trackingEvidence ? request : undefined;
		if (!this.pendingRequest) return;
		const previous = [...this.visible.values(), ...this.rereads.values()];
		const { manager } = this.host;
		return {
			targets: [...previous, ...this.pending],
			observe: (proofs, successful, retryCandidate, failure) => {
				if (this.pendingRequest !== request) return;
				const candidates = this.pending;
				const byEntry = new Map(proofs.map((p) => [p.entryId, p]));
				const proven = (d: Delivery) => {
					const p = byEntry.get(d.entryId);
					return p?.sha256 === d.sha256 && p.block === d.block && p.toolCallId === d.toolCallId;
				};
				// #23: each failed send narrows the candidates and replaces the retry identity.
				// Never carry a send proof: the successful request must prove delivery again.
				this.pending = !successful && retryCandidate ? candidates.filter(proven) : [];
				this.pendingRequest = this.pending.length ? retryCandidate : undefined;
				this.retainVisible((d) => proven(d) && (this.required.has(d.id) || !!manager.status(d.id)));
				for (const d of candidates) {
					if (!successful) {
						manager.recordDeliveryIssue(d.id, failure ?? "provenance_unavailable");
						continue;
					}
					if (this.host.currentRun() !== d.runId) {
						manager.recordDeliveryIssue(d.id, "candidate_dropped");
						continue;
					}
					if (!proven(d)) {
						manager.recordDeliveryIssue(d.id, "proof_mismatch");
						continue;
					}
					const status = manager.status(d.id);
					if (!status) continue;
					const item = this.required.get(d.id);
					if (item) item.terminal = { state: status.state, reason: status.reason };
					if (!status.acknowledged) {
						manager.acknowledge(d.id);
						this.progress++;
					}
					this.compacted.delete(d.id);
					if (!this.visible.has(d.id)) this.visible.set(d.id, d);
					else {
						this.rereads.set(d.entryId, d);
						if (this.rereads.size > 64) this.rereads.delete(this.rereads.keys().next().value!);
					}
				}
				if (!successful) return;
				// Includes earlier deliveries only if the same block survived this request's context hooks.
				for (const d of this.visible.values())
					if (d.runId === this.host.currentRun()) manager.observeImplementationDelivery(d);
			},
		};
	}

	readonly guidance =
		"Use task_start only for independent work. For immediate overlap, send task_start calls in a launch-only batch before foreground work. Specialist routing takes precedence: keep initial orientation with the scout, diagnosis with the debugger and review with the assigned reviewers. Only non-gating research may be optional. Do not poll in loops; use task_wait or await notices. Consume each required detached task_result before finishing. Retrieve it directly after a terminal notice, retrieval reminder or resultAvailable: true. Availability is not acknowledgment; delivery is acknowledged automatically. Follow deliveryGuidance if present instead of polling. Foreground reports return in the original role response, not task_result. Use task_cancel for unwanted work; cancellation does not undo edits or satisfy a requirement. During implementation avoid conflicting writes, Git mutations and dependent steps. Review the handoff, diff, ledger and validation before advancing; delivery is not acceptance.";

	eligibleRoles(candidate: ReadonlySet<string>) {
		return directRoles.filter((role) => this.host.callableNative(role, candidate));
	}

	launcher(tool: AgentTool, roles: string[]): AgentTool {
		return {
			...tool,
			deferInParallel: true,
			description: `${tool.description} For immediate overlap, use a launch-only batch; direct starts wait for other parallel tools. Eligible roles: ${roles.join(", ")}.`,
			parameters: Type.Object(
				{ ...schemas.task_start.properties, role: Type.Union(roles.map((role) => Type.Literal(role))) },
				strict,
			),
		};
	}

	constructor(host: TaskToolHost) {
		this.host = host;
		const descriptions = {
			task_start:
				"Reserve a native task. Required by default; only independent research may be optional. Launch follows batch commit.",
			task_status: "Inspect one or list active and recent tasks without reports.",
			task_wait: "Wait for any or all (default) tasks, 30000 ms by default. Timeout does not cancel work.",
			task_result:
				"Read a terminal detached report (including failures) after a completion notice, reminder or resultAvailable: true. Foreground calls return their own reports.",
			task_cancel: "Request cooperative cancellation of one task, not rollback of edits.",
		};
		this.definitions = (Object.keys(schemas) as Name[]).map((name) => ({
			name,
			label: name,
			description: descriptions[name],
			parameters: schemas[name],
			prepareLoadout:
				name !== "task_start"
					? undefined
					: ({ callable }) => {
							const candidate = new Set(callable.map((tool) => tool.name));
							const roles = this.eligibleRoles(candidate);
							if (
								!roles.length ||
								Object.keys(schemas).some((control) => !host.callableNative(control, candidate))
							)
								return { hiddenDeclarations: [name] };
							return {};
						},
			execute: (callId, args, signal) => this.execute(name, callId, args, signal),
		}));
	}

	/** Script-only schema and instructions, using the candidate loadout rather than the previous turn. */
	catalog(tools: AgentTool[], native: (name: string) => boolean): AgentTool[] {
		const names = new Set(tools.filter(({ name }) => native(name)).map(({ name }) => name));
		const roles = directRoles.filter((role) => names.has(role));
		return tools.flatMap((tool): AgentTool[] => {
			const { name } = tool;
			if (!names.has(name) || (name !== "task_start" && name !== "task_result")) return [tool];
			const start = name === "task_start";
			if (start && (!roles.length || !Object.keys(schemas).every((control) => names.has(control)))) return [];
			const example = start ? "{role, request}" : "{id}";
			const declaration = start ? this.launcher(tool, roles) : tool;
			return [
				{
					...declaration,
					description: `${declaration.description} In codemode use only: return (await tools.${name}(${example})).deliveryToken; No other output. Printing or storing the token does not export it.`,
					outputSchema: Type.Object({
						id,
						role: Type.String(),
						state: Type.String(),
						required: Type.Boolean(),
						deliveryToken: Type.Unknown(),
						...(start ? {} : { value: Type.Optional(Type.Unknown()) }),
					}),
				},
			];
		});
	}

	/** Open nested mode only for a host-supported codemode export boundary. */
	open(key: object, assistant: Assistant, outerId: string, nested = false) {
		const runId = this.host.currentRun();
		if (!runId || this.calls.has(key)) throw new Error("Unauthorized task boundary");
		if (this.run !== runId) this.beginRun(runId);
		const scriptCallDigest = nested
			? callDigest(assistant.content.filter((block) => block.type === "toolCall" && block.id === outerId))
			: undefined;
		this.calls.set(key, { assistant, runId, nested, outerId, operations: new Map(), scriptCallDigest });
	}

	/** Record an attempt; only validated calls may bind inputs before mutable tool_call hooks. */
	issue(key: object, context: Call | Omit<Call, "args">, script?: CustomStartScript) {
		const { toolCall, assistantMessage } = context;
		const outer = this.calls.get(key);
		const { name, id: callId } = toolCall;
		if (
			!outer ||
			assistantMessage !== outer.assistant ||
			!Object.hasOwn(schemas, name) ||
			(!outer.nested && outer.outerId !== callId) ||
			outer.operations.has(callId)
		)
			throw new Error("Invalid task call");
		// Boundary edits can precede finish(). Bind the issued batch before any result hooks.
		if (name === "task_result")
			outer.deliveryBatchDigest = callDigest(assistantMessage.content.filter((b) => b.type === "toolCall"));
		const operation: Operation = { name: name as Name, callId, ids: [] };
		if (!("args" in context)) {
			outer.operations.set(callId, operation);
			return;
		}
		const { args } = context;
		if (!args || typeof args !== "object" || this.issues.has(args)) throw new Error("Invalid task call");
		if (outer.nested && (name === "task_start" || name === "task_result")) {
			if (outer.candidate !== undefined) {
				outer.candidate = false;
				outer.selected = undefined;
				throw new Error("Only one task export per script");
			}
			outer.candidate = operation;
		}
		outer.operations.set(callId, operation);
		const original = structuredClone(toolCall.arguments);
		if (!isDeepStrictEqual(original, args) || !Value.Check(schemas[operation.name], original))
			throw new Error("Invalid task arguments");
		const role = name === "task_start" ? (original as Static<typeof schemas.task_start>).role : undefined;
		this.authorize(outer, operation.name, role);
		if (role === "custom_agent") {
			if (
				!this.host.dispatch.checkCustomStart ||
				(outer.nested ? !script || script.id !== outer.outerId : script || !this.host.directCustomStart?.())
			)
				throw new Error("Unauthorized custom task launcher");
			validateCustomStart(toolCall.arguments);
			validateCustomStart(args);
			this.host.dispatch.checkCustomStart(assistantMessage, callId, original, script);
		}
		this.issues.set(args, { key, operation, original, call: toolCall, script });
	}

	private canLaunch(role: string) {
		return (
			this.host.callableNative(role) && Object.keys(schemas).every((control) => this.host.callableNative(control))
		);
	}

	async runManualGroup(
		jobs: readonly ManualJob[],
		signal: AbortSignal,
		issue: ManualIssueFactory,
		progress?: (status: TaskStatus) => void,
	): Promise<ManualOutcome[]> {
		const { manager, dispatch, hooks } = this.host;
		if (!dispatch.prepareManualJob || !jobs.length || jobs.length > 16) throw new Error("Invalid manual group");
		signal.throwIfAborted();
		const runId = randomUUID();
		const requests = structuredClone(jobs).map((job) => {
			const prepared = dispatch.prepareManualJob!(job, runId, signal, issue, hooks, (role) =>
				this.host.callableNative(role),
			);
			if (prepared.manager !== manager) throw new Error("Stale manual target");
			return prepared.request;
		});
		for (const request of requests) request.recheck();
		signal.throwIfAborted();
		const unsubscribe = manager.subscribe((event) => {
			if (event.runId === runId) progress?.(event);
		});
		try {
			const handles = manager.foregroundGroup(requests);
			return await Promise.all(
				handles.map(async ({ id, completion }): Promise<ManualOutcome> => {
					const result = await completion.catch(() => undefined);
					const status = manager.status(id);
					const durationMs = status ? Math.max(0, (status.endedAt ?? Date.now()) - status.createdAt) : 0;
					if (result) return { id, durationMs, state: result.state, reason: result.reason, ...result.value };
					return {
						id,
						durationMs,
						text: "",
						reason: status?.reason ?? "task_failed",
						state: status?.state === "cancelled" ? "cancelled" : "failed",
					};
				}),
			);
		} finally {
			unsubscribe();
		}
	}

	reserveManualCustom(assistant: Assistant, id: string, signal: AbortSignal) {
		const { dispatch, hooks } = this.host;
		const available = () => this.canLaunch("custom_agent");
		if (!dispatch.reserveManualCustom || !available()) throw new Error("Background task controls unavailable.");
		return dispatch.reserveManualCustom(assistant, id, hooks, signal, available);
	}

	reserveManualSidetask(task: string, id: string, signal: AbortSignal, contextMode: "explicit" | "fork") {
		const { dispatch, hooks } = this.host;
		if (!dispatch.reserveManualSidetask || !this.canLaunch("sidetask")) throw new Error("Task permission denied");
		return dispatch.reserveManualSidetask(task, id, hooks, signal, contextMode);
	}

	private requireDelivery(outer: BatchCall, role: string, operation?: Operation) {
		if (this.host.canDeliver(outer.assistant)) return;
		const message = `Required tasks need an auditable delivery path. ${deliveryGuidance.provenance_unavailable}`;
		if (role === "implementationsubagent") {
			if (outer.nested) this.nestedImplementationBlock = message;
			else if (operation) {
				operation.deliveryTaskId = [...this.required.keys()].find((id) =>
					this.host.manager.deliveryRecovery(id, this.run),
				);
				if (operation.deliveryTaskId) operation.nativeError = message;
			}
		}
		throw new Error(message);
	}

	private authorize(outer: BatchCall, name: Name, role?: string) {
		if (this.host.currentRun() !== outer.runId || !this.host.callableNative(name) || (role && !this.canLaunch(role)))
			throw new Error("Task permission denied");
	}

	private async execute(name: Name, callId: string, args: unknown, signal?: AbortSignal) {
		if (!args || typeof args !== "object") throw new Error("Invalid task arguments");
		const issue = this.issues.get(args);
		this.issues.delete(args);
		const outer = issue && this.calls.get(issue.key);
		if (
			!issue ||
			!outer ||
			outer.operations.get(callId) !== issue.operation ||
			issue.operation.callId !== callId ||
			issue.operation.name !== name ||
			(outer.nested && (name === "task_start" || name === "task_result") && outer.candidate !== issue.operation) ||
			issue.call.id !== callId ||
			issue.call.name !== name ||
			!isDeepStrictEqual(issue.original, issue.call.arguments) ||
			!isDeepStrictEqual(issue.original, args)
		)
			throw new Error("Unauthorized or changed task call");
		const { original, operation } = issue;
		const { manager, dispatch, hooks } = this.host;
		signal?.throwIfAborted();
		this.authorize(outer, name);
		if (name === "task_start") {
			const envelope = original as Static<typeof schemas.task_start>;
			const { role, request, required = true } = envelope;
			this.authorize(outer, name, role);
			if (required) this.requireDelivery(outer, role, operation);
			if (!required && role === "implementationsubagent") throw new Error("Implementation must be required");
			if (outer.nested && role === "implementationsubagent" && "retry" in request)
				throw new Error("Reviewed retry requires a direct parent call");
			if (role === "custom_agent") {
				if (!outer.nested && !this.host.directCustomStart?.()) throw new Error("Custom launcher unavailable");
				validateCustomStart(issue.call.arguments);
				validateCustomStart(args);
				const { script, call } = issue;
				operation.checkCustomCommit = (projected) => {
					validateCustomStart(call.arguments);
					validateCustomStart(args);
					const issuer = dispatch.checkCustomStart?.(outer.assistant, callId, envelope, script, true);
					if (
						!issuer ||
						!isDeepStrictEqual(issuer.call.arguments, projected) ||
						call.name !== name ||
						call.id !== callId ||
						!isDeepStrictEqual(original, call.arguments) ||
						!isDeepStrictEqual(original, args)
					)
						throw new Error("Changed custom task authorization");
				};
			}
			// #23: delivery may have been proven by the request issuing this very call.
			if (this.seenProgress !== this.acknowledgmentCount) this.resetPolls();
			// Include provisional siblings. Rollback and retention eviction remove their
			// manager entries, so the index is bounded by actual task capacity.
			for (const [key, { id }] of this.launchWindow) if (!manager.status(id)) this.launchWindow.delete(key);
			const digest = goalDigest([role, request]);
			const prior = this.launchWindow.get(digest);
			const existing = prior && manager.status(prior.id);
			if (prior && existing?.runId === outer.runId) {
				operation.duplicateLaunch = prior.diagnosed ? "repeat" : "first";
				prior.diagnosed = true;
				operation.ids = [existing.id];
				return response(
					{
						id: existing.id,
						role,
						state: "duplicate",
						required: existing.required,
						message: "No new task started. Use task_wait or task_result for the original task.",
					},
					outer.nested ? operation : undefined,
				);
			}
			// #23: admission depends on available manager capacity, not prior launches in this run.
			let ticket: Ticket;
			try {
				ticket = dispatch.reserve(
					role,
					request,
					outer.assistant,
					callId,
					hooks,
					required,
					signal,
					envelope,
					issue.script,
				);
			} catch (error) {
				// Codemode redacts nested task errors. Preserve only trusted admission diagnostics.
				if (role === "implementationsubagent" && error instanceof ImplementationAdmissionError) {
					if (outer.nested) this.nestedImplementationBlock = error.message;
					else if (!("retry" in request) && error.undeliveredTaskId) {
						operation.deliveryTaskId = error.undeliveredTaskId;
						operation.nativeError = error.message;
					}
				}
				throw error;
			}
			if (role === "implementationsubagent") this.nestedImplementationBlock = undefined;
			const current = manager.status(ticket.id);
			if (
				!current ||
				current.runId !== outer.runId ||
				current.role !== role ||
				current.state !== "reserved" ||
				current.required !== required
			) {
				ticket.rollback();
				throw new Error("Invalid task reservation");
			}
			operation.ticket = ticket;
			this.launchWindow.set(digest, { id: ticket.id, diagnosed: false });
			if (current.goalId === outer.runId) this.goalRequests.set(ticket.id, goalDigest(request));
			operation.ids = [ticket.id];
			return response({ id: ticket.id, role, agent: current.agent, state: "reserved", required }, operation);
		}
		if (name === "task_wait") {
			const { ids, mode, timeoutMs } = original as Static<typeof schemas.task_wait>;
			operation.ids = ids;
			const tasks = await manager.wait(ids, mode, timeoutMs, signal);
			signal?.throwIfAborted();
			this.authorize(outer, name);
			const visible = this.host.projectAgentsVisible?.() === true;
			return inspectTasks(
				operation,
				original,
				tasks,
				{
					tasks: tasks.map((task) => status(task, visible)),
					pending: tasks.filter((t) => t.endedAt === undefined).map((t) => t.id),
				},
				ids.length > 1 ? (mode ?? "all") : undefined,
			);
		}
		const { id } = original as Static<typeof single>;
		if (!id) {
			const tasks = manager
				.list()
				.sort(
					(a, b) => Number(a.endedAt !== undefined) - Number(b.endedAt !== undefined) || b.createdAt - a.createdAt,
				);
			const visible = this.host.projectAgentsVisible?.() === true;
			const shown = tasks.slice(0, 32);
			operation.statusIds = shown.map((task) => task.id);
			return inspectTasks(operation, original, shown, {
				tasks: shown.map((task) => status(task, visible)),
				...(this.nestedImplementationBlock && { implementationBlock: this.nestedImplementationBlock }),
				omitted: Math.max(0, tasks.length - 32),
			});
		}
		operation.ids = [id];
		const current = manager.status(id);
		if (!current) throw new Error("Task expired or unavailable. Handles from an ended runtime cannot be resumed.");
		// Retained reports remain retrievable by opaque ID, not a fresh discovery channel.
		const visible = this.host.projectAgentsVisible?.() === true;
		if (name === "task_result") {
			if (!current.detached) {
				const error = `Foreground task ${id} has no retained report. Use the original ${current.role} tool response instead of task_result.`;
				if (current.runId === outer.runId && current.endedAt !== undefined) operation.nativeError = error;
				throw new Error(error);
			}
			const report = manager.result(id);
			operation.deliveryTaskId = id;
			operation.firstRetrieval = !current.deliveryIssue;
			return response(
				{
					id,
					role: current.role,
					agent: visibleAgent(current, visible),
					required: current.required,
					...report,
				},
				operation,
			);
		}
		if (name === "task_cancel") {
			manager.cancel(id);
			const cancelled: TaskStatus = manager.status(id) ?? { ...current, state: "cancelled" };
			return inspectTasks(operation, original, [cancelled], status(cancelled, visible));
		}
		operation.statusIds = [id];
		if (current.deliveryIssue && current.role === "implementationsubagent" && current.runId === outer.runId)
			operation.deliveryTaskId = id;
		return inspectTasks(operation, original, [current], status(current, visible));
	}

	operations(key: object): TaskOperation[] {
		return Array.from(this.calls.get(key)?.operations.values() ?? [], ({ name, callId, ids }) => ({
			name,
			callId,
			ids: [...ids],
		}));
	}

	/** Final post-hook result, including the effective error flag. */
	after(key: object, callId: string, result: Projection) {
		const outer = this.calls.get(key);
		const op = outer?.operations.get(callId);
		if (op?.inspection) {
			op.filtered =
				op.filtered === undefined && !result.isError && goalDigest(result.content) === op.inspection.contentDigest;
			return;
		}
		if (!outer || !op?.block) return;
		if (
			op.filtered !== undefined ||
			!intact(result, op.block.text) ||
			(op.checkCustomCommit && result.content.length !== 1)
		) {
			op.filtered = false;
			op.ticket?.rollback();
			return;
		}
		op.filtered = true;
		if (!outer.nested) {
			outer.selected = op;
			if (op.checkCustomCommit) op.exportContent = structuredClone(result.content);
		}
	}

	/** Only expose a copy of an intact, post-hook receipt to this script. */
	scriptValue(key: object, callId: string): unknown {
		const outer = this.calls.get(key);
		const op = outer?.operations.get(callId);
		if (!outer?.nested || !op?.filtered || !op.block) throw new Error("Task result unavailable");
		return JSON.parse(op.block.text);
	}

	/** Only pass the sole successful, untruncated script return value here. */
	exportToken(key: object, value: unknown, maxChars = Infinity) {
		const outer = this.calls.get(key);
		if (!outer?.nested || outer.selected || typeof value !== "string") return;
		const op = outer.candidate;
		if (!op || !op.filtered || op.block?.deliveryToken !== value) return;
		if (op.block.text.length > maxChars) throw new Error("Task export exceeds the script output budget");
		// A script may export the diagnostic, never commit it as a launch receipt.
		if (!op.duplicateLaunch) outer.selected = op;
		return { type: "text" as const, text: op.block.text };
	}

	/** A custom launch must retain the sole native export, including through outer result hooks. */
	captureExport(key: object, content: Projection["content"]) {
		const outer = this.calls.get(key);
		if (!outer) return;
		if (outer.operations.size && outer.candidate === undefined) outer.scriptResultDigest = goalDigest(content);
		if (outer.selected?.checkCustomCommit) outer.selected.exportContent = structuredClone(content);
	}

	/** Bind the post-message_end result before any boundary edit can replace it. */
	persist(key: object, entryId: string, message: ToolResultMessage) {
		const outer = this.calls.get(key);
		const op = outer?.selected;
		if (outer?.operations.size) this.controlEntries.add(entryId);
		// Never let an inspection bypass the separate receipt checks below.
		if (
			outer &&
			!op &&
			outer.candidate === undefined &&
			[...outer.operations.values()].some((item) => item.inspection)
		)
			outer.persisted = { entryId, message };
		if (
			outer &&
			op?.block &&
			message.toolCallId === outer.outerId &&
			message.toolName === (outer.nested ? "codemode" : op.name) &&
			intact(message, op.block.text) &&
			(!op.checkCustomCommit || isDeepStrictEqual(message.content, op.exportContent))
		) {
			outer.persisted = { entryId, message };
		}
	}

	finish(
		batch: ReadonlyMap<string, object>,
		turn: AgentTurnContext,
		assistantEntryId: string | undefined,
		disposition: TaskBatchSummary["disposition"],
		projection?: SessionProjection,
	) {
		const summary: TaskBatchSummary = {
			assistantEntryId,
			disposition,
			operations: [],
			truncated: false,
			launched: [],
			deliveries: [],
		};
		if (turn.toolResults.length !== batch.size) summary.mixed = true;
		this.lastBatch = summary;
		this.settledPoll = undefined;
		const attempted = new Set(this.pending.map((d) => d.id));
		this.pending = [];
		this.pendingRequest = undefined;
		const entries = new Map(projection?.entries.map((entry) => [entry.sourceEntry.id, entry.messages]));
		const assistant = assistantEntryId ? entries.get(assistantEntryId)?.[0] : undefined;
		for (const [outerId, key] of batch) {
			const failed = this.failedFilters.get(key);
			this.failedFilters.delete(key);
			const outer = this.calls.get(key) ?? failed;
			for (const { name, callId, ids, deliveryTaskId, duplicateLaunch } of outer?.operations.values() ?? []) {
				if (duplicateLaunch && summary.duplicateLaunch !== "first") summary.duplicateLaunch = duplicateLaunch;
				if (name === "task_result" && deliveryTaskId) attempted.add(deliveryTaskId);
				if (summary.operations.length >= 64) {
					summary.truncated = true;
					break;
				}
				summary.operations.push({ name, callId, ids: [...ids], outerId });
			}
			const operation = outer?.operations.get(outerId);
			const retrieved = operation?.name === "task_result" && operation.deliveryTaskId;
			if (!outer?.operations.size || this.scriptEvidence.has(key) || (failed && !retrieved)) summary.mixed = true;
			if (!outer || failed || disposition !== "success") this.scriptEvidence.delete(key);
			if (!outer) continue;
			// Failed turns have no projection. Bind the error to the sole executed native call,
			// never to a tool name, script preview or error text alone.
			const message = turn.toolResults[0];
			if (
				operation &&
				!outer.nested &&
				outer.runId === this.run &&
				this.host.currentRun() === this.run &&
				batch.size === 1 &&
				outer.operations.size === 1 &&
				assistantEntryId &&
				outer.assistant.content.filter((block) => block.type === "toolCall").length === 1 &&
				turn.toolResults.length === 1 &&
				message.toolCallId === outerId &&
				message.toolName === operation.name &&
				((retrieved && (disposition === "success" || disposition === "failed")) ||
					(operation.nativeError &&
						disposition === "failed" &&
						message.isError &&
						message.content.length === 1 &&
						message.content[0].type === "text" &&
						message.content[0].text === operation.nativeError))
			)
				this.settledPoll = { summary, direct: retrieved ? { ...operation, block: undefined } : operation };
			if (failed) continue;
			const sole = outer.operations.size === 1 ? outer.operations.values().next().value : undefined;
			const persisted = outer.persisted;
			const result = persisted && entries.get(persisted.entryId)?.[0];
			if (
				disposition !== "success" ||
				!assistantEntryId ||
				!persisted ||
				!turn.toolResults.includes(persisted.message) ||
				turn.toolResults.filter((message) => message.toolCallId === outerId).length !== 1 ||
				result?.role !== "toolResult" ||
				result.toolCallId !== outerId ||
				result.toolName !== (outer.nested ? "codemode" : (outer.selected ?? sole)?.name) ||
				assistant?.role !== "assistant" ||
				assistant.content.filter((block) => block.type === "toolCall" && block.id === outerId).length !== 1 ||
				!assistant.content.some(
					(block) => block.type === "toolCall" && block.id === outerId && block.name === result.toolName,
				)
			) {
				this.release(key);
				continue;
			}
			const projected = assistant.content.find((block) => block.type === "toolCall" && block.id === outerId);
			if (!outer.selected) {
				// #23: validate the persisted result for this outer call, not the first
				// result in the turn. Scripts contribute only checked native snapshots.
				this.release(key);
				const original = persisted.message;
				if (
					outer.assistant !== turn.message ||
					outer.runId !== this.run ||
					this.host.currentRun() !== this.run ||
					projected?.type !== "toolCall" ||
					original.isError ||
					result.isError ||
					original.toolCallId !== outerId ||
					original.toolName !== result.toolName ||
					!isDeepStrictEqual(original.content, result.content) ||
					(outer.nested &&
						(callDigest([projected]) !== outer.scriptCallDigest ||
							goalDigest(result.content) !== outer.scriptResultDigest))
				)
					continue;
				for (const op of outer.operations.values()) {
					const inspection = op.inspection;
					if (!op.filtered || !inspection) continue;
					if (
						!outer.nested &&
						(!isDeepStrictEqual(projected.arguments, inspection.args) ||
							goalDigest(result.content) !== inspection.contentDigest)
					)
						continue;
					this.settledPoll ??= { summary };
					this.settledPoll.inspections ??= [];
					this.settledPoll.inspections.push(inspection);
					if (
						!outer.nested &&
						batch.size === 1 &&
						!summary.mixed &&
						assistant.content.filter((block) => block.type === "toolCall").length === 1
					)
						this.settledPoll.direct = sole;
				}
				continue;
			}
			try {
				const { name, id, runId, callId, text } = this.commit(
					key,
					outerId,
					result,
					projected?.type === "toolCall" ? projected.arguments : undefined,
				);
				if (name === "task_start") summary.launched.push(id);
				if (name === "task_result" && outer.deliveryBatchDigest) {
					if (summary.deliveries.length >= 32) {
						summary.truncated = true;
						continue;
					}
					const block = result.content.findIndex((part) => part.type === "text" && part.text === text);
					const delivery = Object.freeze({
						batchDigest: outer.deliveryBatchDigest,
						assistantEntryId,
						toolName: result.toolName,
						id,
						runId,
						callId,
						toolCallId: outerId,
						entryId: persisted.entryId,
						block,
						sha256: createHash("sha256").update(text).digest("hex"),
					});
					summary.deliveries.push(delivery);
					this.pending.push(delivery);
				}
			} catch {
				// commit releases expired, revoked or edited receipts in its finally block.
			}
		}
		this.recordDropped(attempted);
	}

	filterFailed(key: object) {
		// Preserve poll accounting, not execution authority, report content or tokens.
		const outer = this.calls.get(key);
		if (!outer) return;
		const { assistant, runId, outerId, nested } = outer;
		const operations = new Map<string, Operation>();
		for (const { name, callId, ids, firstRetrieval, deliveryTaskId } of outer.operations.values())
			operations.set(callId, { name, callId, ids, firstRetrieval, deliveryTaskId });
		this.failedFilters.set(key, { assistant, runId, outerId, nested, operations });
		this.release(key);
	}

	rollback(key: object) {
		this.scriptEvidence.delete(key);
		const outer = this.calls.get(key) ?? this.failedFilters.get(key);
		for (const op of outer?.operations.values() ?? [])
			if (op.name === "task_result" && op.deliveryTaskId) this.recordDropped([op.deliveryTaskId]);
		this.failedFilters.delete(key);
		this.release(key);
	}

	private release(key: object) {
		const outer = this.calls.get(key);
		this.calls.delete(key);
		if (outer) for (const op of outer.operations.values()) op.ticket?.rollback();
	}

	/** Host calls only after successful nonterminating batch persistence and projection.
	 * Returned correlation is NOT delivery acknowledgment. */
	commit(key: object, outerId: string, result: Projection, projected?: unknown) {
		const outer = this.calls.get(key);
		const op = outer?.selected;
		try {
			if (!outer || outer.outerId !== outerId || !op?.filtered || !op.block || !intact(result, op.block.text))
				throw new Error("Missing or altered task receipt");
			const id = op.ids[0];
			const current = this.host.manager.status(id);
			if (!current) throw new Error("Task unavailable");
			this.authorize(outer, op.name, op.ticket ? current.role : undefined);
			if (op.ticket && current.required) this.requireDelivery(outer, current.role);
			if (op.checkCustomCommit) {
				if (!isDeepStrictEqual(result.content, op.exportContent)) throw new Error("Altered custom task export");
				op.checkCustomCommit(projected);
			}
			op.ticket?.commit();
			if (op.ticket && current.required && outer.runId === this.run) this.required.set(id, { reminded: false });
			op.ticket = undefined;
			return {
				id,
				outerId,
				callId: op.callId,
				runId: outer.runId,
				name: op.name,
				...op.block,
			};
		} finally {
			this.release(key);
		}
	}
}
