import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentTool, AgentTurnContext, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import {
	callDigest,
	type TaskDelivery as Delivery,
	type DeliveryWatch,
	projectedTaskResults,
} from "../request-provenance.ts";
import type { SessionProjection } from "../session-manager.ts";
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
interface Operation extends TaskOperation {
	ticket?: Ticket;
	statusIds?: string[];
	nativeError?: string;
	refusedTaskId?: string;
	deliveryTaskId?: string;
	firstRetrieval?: boolean;
	terminalStatus?: string;
	block?: { text: string; deliveryToken: string };
	filtered?: boolean;
	checkCustomCommit?(projected: unknown): void;
	exportContent?: Projection["content"];
	requiredLaunchDigest?: string;
}
export interface TaskBatchSummary {
	assistantEntryId?: string;
	disposition: "success" | "failed" | "terminated" | "aborted" | "length" | "end";
	operations: (TaskOperation & { outerId: string })[];
	truncated: boolean;
	launched: string[];
	requiredLaunchDigests: string[];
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

/** One per generation. The host owns outer-call keys, never the script or model. */
export class TaskTools {
	readonly definitions: ToolDef[];
	private readonly host: TaskToolHost;
	private readonly calls = new WeakMap<object, BatchCall>();
	private readonly failedFilters = new WeakMap<object, BatchCall>();
	private readonly scriptEvidence = new WeakMap<object, Set<string>>();
	private readonly issues = new WeakMap<
		object,
		{ key: object; operation: Operation; original: unknown; call: Call["toolCall"]; script?: CustomStartScript }
	>();
	private run?: string;
	private resolvedImplementations?: ReadonlySet<string>;
	private launches = 0;
	// Retention can evict acknowledged reports before the parent run finishes.
	private readonly required = new Map<
		string,
		{
			reminded: boolean;
			terminal?: Pick<TaskStatus, "state" | "reason">;
			deliveryDiagnosticUsed?: boolean;
			deliveryRetryUsed?: boolean;
		}
	>();
	/** Latest task batch only. Delivery candidates do not acknowledge reports. */
	lastBatch?: TaskBatchSummary;
	private pending: Delivery[] = [];
	private pendingRequest?: object;
	private readonly visible = new Map<string, Delivery>();
	// Preserve the first surviving proof per task plus two full batches of alternate entry positions.
	private readonly rereads = new Map<string, Delivery>();
	private progress = 0;
	private seenProgress = 0;
	private empty = false;
	private diagnosticUsed = false;
	private refusalDiagnosticUsed = false;
	private refusedTaskId?: string;
	private previousStatus?: string[];
	private directPoll?: { summary: TaskBatchSummary; operation: Operation };
	private launchOnly?: "required" | "other";
	private nestedImplementationBlock?: string;
	private readonly requiredLaunchWindow = new Set<string>();
	private readonly pollCounts = new Map<Name, number>();
	private pollLaunches = 0;
	private pollTruncated = false;
	private guardStop?: GuardStop;
	private attemptedDelivery = false;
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
		this.launches = 0;
		this.diagnosticUsed = false;
		this.refusalDiagnosticUsed = false;
		this.required.clear();
		this.notVerifiedReason = undefined;
		this.usedControls = false;
		this.evidence.clear();
		this.guardStop = undefined;
		this.nestedImplementationBlock = undefined;
		this.resetPolls();
	}

	resetPolls() {
		this.seenProgress = this.acknowledgmentCount;
		this.empty = false;
		this.refusedTaskId = undefined;
		this.pollCounts.clear();
		this.pollLaunches = 0;
		this.pollTruncated = false;
		this.previousStatus = undefined;
		this.directPoll = undefined;
		this.launchOnly = undefined;
		this.requiredLaunchWindow.clear();
		this.attemptedDelivery = false;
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
			!this.allReportsVisible ||
			this.host.manager
				.list()
				.some((task) => task.runId === this.run && task.detached && task.required && !task.acknowledged)
		);
	}

	get allReportsVisible() {
		return [...this.required.keys()].every((id) => this.visible.has(id));
	}

	/** At most one continuation for each outstanding group. A later launch
	 * cannot buy another reminder for an ignored or redacted report. */
	takeReminder() {
		const missing = [...this.required].filter(([id]) => !this.visible.has(id));
		if (missing.some(([, item]) => item.reminded || item.terminal)) return [];
		return missing.map(([id, item]) => {
			item.reminded = true;
			return id;
		});
	}

	outcome(aborted: boolean, answer: boolean) {
		const reasons: string[] = [];
		if (this.notVerifiedReason) reasons.push(this.notVerifiedReason);
		for (const [id, item] of this.required) {
			const status = item.terminal ?? this.host.manager.status(id);
			// Only native review-chain members (rejections and prefix refusals) can be replaced, never delivery.
			const visible = this.visible.has(id);
			const replaced = visible && this.resolvedImplementations?.has(id);
			if (status?.state !== "completed" && !replaced)
				reasons.push(`${id}: ${status?.state ?? "unavailable"}${status?.reason ? ` (${status.reason})` : ""}`);
			if (!visible) reasons.push(`${id}: ${item.terminal ? "evidence_removed" : "unacknowledged"}`);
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

	/** Record real native work, not the script's self-reported output or timings. */
	recordScriptWork(key: object, name: string, result: Projection) {
		if (result.isError || Object.hasOwn(schemas, name) || !this.host.callableNative(name)) return;
		if (!result.content.some((block) => block.type === "image" || block.text?.trim())) return;
		const hashes = this.scriptEvidence.get(key) ?? new Set<string>();
		if (hashes.size < 32) hashes.add(goalDigest([name, result.content]));
		this.scriptEvidence.set(key, hashes);
	}

	/** Only independently committed non-control results count. A mixed script cannot
	 * vouch for its own output, and a fresh call ID does not make old text new. */
	independentEvidence(
		turn: AgentTurnContext,
		batch: ReadonlyMap<string, object> | undefined,
		entryIds: WeakMap<object, string>,
		projection: SessionProjection,
	) {
		const entries = new Map(projection.entries.map((entry) => [entry.sourceEntry.id, entry.messages[0]]));
		let fresh = false;
		for (const result of turn.toolResults) {
			const key = batch?.get(result.toolCallId);
			if (
				(key && !this.scriptEvidence.has(key)) ||
				result.isError ||
				!result.content.some((c) => c.type === "image" || c.text.trim())
			)
				continue;
			const id = entryIds.get(result);
			const projected = id && entries.get(id);
			if (
				!projected ||
				projected.role !== "toolResult" ||
				projected.isError ||
				projected.toolCallId !== result.toolCallId ||
				projected.toolName !== result.toolName ||
				!isDeepStrictEqual(projected.content, result.content)
			)
				continue;
			if (key) {
				for (const hash of this.scriptEvidence.get(key) ?? []) {
					if (!this.evidence.has(hash)) fresh = true;
					this.evidence.add(hash);
				}
				continue;
			}
			const hash = createHash("sha256")
				.update(JSON.stringify([result.toolName, result.content]))
				.digest("hex");
			if (!this.evidence.has(hash)) {
				this.evidence.add(hash);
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

	/** A new export gets one chance to reach the provider, never credit before proof. */
	poll(summary: TaskBatchSummary | undefined, independentEvidence: boolean): "stop" | "defer" | undefined {
		// A delivery acknowledgment resets prior polls, not the status issued by the acknowledging turn.
		const direct = this.directPoll && this.directPoll.summary === summary ? this.directPoll.operation : undefined;
		if (independentEvidence || this.seenProgress !== this.acknowledgmentCount) this.resetPolls();
		const previousStatus = this.previousStatus;
		const refusedTaskId = this.refusedTaskId;
		this.previousStatus = undefined;
		this.refusedTaskId = undefined;
		this.directPoll = undefined;
		if (!summary?.operations.length) return;
		this.usedControls = true;
		// A mixed batch or a rolled-back sibling must not make a committed launch look new next time.
		const priorLaunches = this.requiredLaunchWindow.size;
		for (const digest of summary.requiredLaunchDigests) this.requiredLaunchWindow.add(digest);
		if (independentEvidence) return;
		// Keep only counts for the fixed native control names across this poll window.
		for (const { name } of summary.operations) this.pollCounts.set(name, (this.pollCounts.get(name) ?? 0) + 1);
		this.pollLaunches += summary.launched.length;
		this.pollTruncated ||= summary.truncated;
		// #22: a dropped first receipt spends the normal delivery chance. Neither
		// the diagnostic nor a fresh committed retry counts as progress.
		const recovery = this.takeDeliveryRecovery(summary, direct);
		if (recovery === "diagnostic") {
			this.empty = true;
			return "defer";
		}
		if (
			recovery === "retry" ||
			(!this.attemptedDelivery &&
				(recovery === "dropped" ||
					summary.deliveries.some((d) => this.host.manager.status(d.id)?.acknowledged === false)))
		) {
			this.attemptedDelivery = true;
			this.empty = true;
			return "defer";
		}
		const waitedForReport =
			summary.disposition === "success" &&
			summary.operations.some(
				(op) => op.name === "task_wait" && op.ids.some((id) => this.required.has(id) && !this.visible.has(id)),
			);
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
		// #12: one direct terminal lookup may explain a refusal. It is not progress or delivery.
		if (
			this.empty &&
			refusedTaskId &&
			!this.refusalDiagnosticUsed &&
			direct?.terminalStatus &&
			!direct.deliveryTaskId &&
			direct.ids[0] === refusedTaskId &&
			!this.needsDeliveryControls
		) {
			this.refusalDiagnosticUsed = true;
			return "defer";
		}
		// #19: a distinct committed required launch clears the empty poll, not the
		// duplicate window or the need to prove delivery.
		if (summary.launched.length && summary.operations.every((op) => op.name === "task_start")) {
			const independent =
				!summary.truncated &&
				!summary.mixed &&
				this.requiredLaunchWindow.size - priorLaunches === summary.operations.length;
			if (this.launchOnly === "other" || ((this.launchOnly || this.empty) && !independent)) return this.stop();
			if (!summary.truncated && summary.launched.length === summary.operations.length) {
				this.empty = false;
				this.launchOnly = independent ? "required" : "other";
				return "defer";
			}
		}
		if (this.empty) return this.stop();
		if (this.launchOnly && !this.liveRequired.length && !waitedForReport) return this.stop();
		if (direct?.refusedTaskId && !this.launchOnly && !this.needsDeliveryControls)
			this.refusedTaskId = direct.refusedTaskId;
		this.previousStatus = direct?.statusIds;
		this.empty = true;
		return "defer";
	}

	get shouldPark() {
		return this.empty && !this.attemptedDelivery;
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
		const reports = new Map<
			string,
			{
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
		>();
		for (const d of this.visible.values()) {
			const request = this.goalRequests.get(d.id);
			if (!request || d.runId !== this.run || this.resolvedImplementations?.has(d.id)) continue;
			const result = projection.entries.find((entry) => entry.sourceEntry.id === d.entryId)?.messages[0];
			const block = result?.role === "toolResult" && result.content[d.block];
			if (!block || block.type !== "text") continue;
			const { role, agent, state, reason, value } = JSON.parse(block.text);
			const text = value?.content?.map((part: { text: string }) => part.text).join("\n");
			const { status, handoffAccepted, blind, complete } = value?.gates ?? {};
			const gate =
				role === "custom_agent"
					? { role, agent, state, advisory: true }
					: { role, state, status, handoffAccepted, blind, complete };
			const structured = value?.structuredContent;
			if (role === "implementationsubagent" && structured) delete structured.confidenceRunId;
			reports.set(d.entryId, {
				gate,
				hasReport: Boolean(text?.trim()) && state !== "cancelled",
				signature: goalDigest([request, gate, reason, value?.content, structured]),
				visual: role === "visual-critic" ? text : undefined,
			});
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
				this.visible.set(other.id, other);
				this.rereads.delete(entryId);
			}
		}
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

	/** Re-project within one request or its immediate retry of the exact discarded response. */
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
			observe: (proofs, successful, stalled, failure) => {
				if (this.pendingRequest !== request) return;
				const candidates = this.pending;
				const byEntry = new Map(proofs.map((p) => [p.entryId, p]));
				const proven = (d: Delivery) => {
					const p = byEntry.get(d.entryId);
					return p?.sha256 === d.sha256 && p.block === d.block && p.toolCallId === d.toolCallId;
				};
				// Keep only candidates, never the send proof. The retry must prove delivery again.
				this.pending = !successful && stalled ? candidates.filter(proven) : [];
				this.pendingRequest = this.pending.length ? stalled : undefined;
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
		this.calls.set(key, { assistant, runId, nested, outerId, operations: new Map() });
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
			if (this.launches >= 32) throw new Error("Task launch limit reached");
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
					else if (!("retry" in request) && (error.rejectedTaskId || error.undeliveredTaskId)) {
						operation.refusedTaskId = error.rejectedTaskId;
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
			this.launches++;
			operation.ticket = ticket;
			if (required) operation.requiredLaunchDigest = goalDigest([role, request]);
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
			return response({
				tasks: tasks.map((task) => status(task, visible)),
				pending: tasks.filter((t) => t.endedAt === undefined).map((t) => t.id),
			});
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
			return response({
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
			return response(status(manager.status(id) ?? { ...current, state: "cancelled" }, visible));
		}
		operation.statusIds = [id];
		const result = response(status(current, visible));
		if (current.deliveryIssue && current.role === "implementationsubagent" && current.runId === outer.runId) {
			operation.deliveryTaskId = id;
			operation.terminalStatus = result.content[0].text;
		} else if (
			id === this.refusedTaskId &&
			current.runId === outer.runId &&
			current.role === "implementationsubagent" &&
			!current.detached &&
			current.endedAt !== undefined
		)
			operation.terminalStatus = result.content[0].text;
		return result;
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
		outer.selected = op;
		return { type: "text" as const, text: op.block.text };
	}

	/** A custom launch must retain the sole native export, including through outer result hooks. */
	captureExport(key: object, content: Projection["content"]) {
		const op = this.calls.get(key)?.selected;
		if (op?.checkCustomCommit) op.exportContent = structuredClone(content);
	}

	/** Bind the post-message_end result before any boundary edit can replace it. */
	persist(key: object, entryId: string, message: ToolResultMessage) {
		const outer = this.calls.get(key);
		const op = outer?.selected;
		if (outer?.operations.size) this.controlEntries.add(entryId);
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
			requiredLaunchDigests: [],
			deliveries: [],
		};
		if (turn.toolResults.length !== batch.size) summary.mixed = true;
		this.lastBatch = summary;
		this.directPoll = undefined;
		const attempted = new Set(this.pending.map((d) => d.id));
		this.pending = [];
		this.pendingRequest = undefined;
		const entries = new Map(projection?.entries.map((entry) => [entry.sourceEntry.id, entry.messages]));
		const assistant = assistantEntryId ? entries.get(assistantEntryId)?.[0] : undefined;
		for (const [outerId, key] of batch) {
			const failed = this.failedFilters.get(key);
			this.failedFilters.delete(key);
			const outer = this.calls.get(key) ?? failed;
			for (const { name, callId, ids, deliveryTaskId } of outer?.operations.values() ?? []) {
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
			if (!outer || outer.operations.size) this.scriptEvidence.delete(key);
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
					(operation.statusIds &&
						disposition === "success" &&
						!message.isError &&
						(!operation.terminalStatus || intact(message, operation.terminalStatus))) ||
					(operation.nativeError &&
						disposition === "failed" &&
						message.isError &&
						message.content.length === 1 &&
						message.content[0].type === "text" &&
						message.content[0].text === operation.nativeError))
			)
				this.directPoll = { summary, operation: retrieved ? { ...operation, block: undefined } : operation };
			if (failed) continue;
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
				result.toolName !== (outer.nested ? "codemode" : outer.selected?.name) ||
				assistant?.role !== "assistant" ||
				assistant.content.filter((block) => block.type === "toolCall" && block.id === outerId).length !== 1 ||
				!assistant.content.some(
					(block) => block.type === "toolCall" && block.id === outerId && block.name === result.toolName,
				)
			) {
				this.release(key);
				continue;
			}
			try {
				const projected = assistant.content.find((block) => block.type === "toolCall" && block.id === outerId);
				const { name, id, runId, callId, text, requiredLaunchDigest } = this.commit(
					key,
					outerId,
					result,
					projected?.type === "toolCall" ? projected.arguments : undefined,
				);
				if (name === "task_start") {
					summary.launched.push(id);
					if (requiredLaunchDigest) summary.requiredLaunchDigests.push(requiredLaunchDigest);
				}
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
			const requiredLaunchDigest = op.ticket && current.required ? op.requiredLaunchDigest : undefined;
			op.ticket = undefined;
			return {
				id,
				outerId,
				callId: op.callId,
				runId: outer.runId,
				name: op.name,
				requiredLaunchDigest,
				...op.block,
			};
		} finally {
			this.release(key);
		}
	}
}
