import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentTool, AgentTurnContext, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { type DeliveryWatch, type OuterProof, paired } from "../request-provenance.ts";
import type { SessionProjection } from "../session-manager.ts";
import type { ToolDef } from "../tools/index.ts";
import { validateCustomAgent } from "./custom-agent.ts";
import type { Assistant, DetachedHooks } from "./detached.ts";
import type { CustomStartScript, ForegroundDispatch } from "./foreground.ts";
import type { ManualIssueFactory, ManualJob, ManualOutcome } from "./manual-group.ts";
import { SUBAGENT_NAMES } from "./names.ts";
import {
	ImplementationAdmissionError,
	type ManagedImplementationRequest,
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
	terminalStatus?: string;
	retryTaskId?: string;
	block?: { text: string; deliveryToken: string };
	filtered?: boolean;
	checkCustomCommit?(projected: unknown): void;
	exportContent?: Projection["content"];
	requiredLaunchDigest?: string;
}
interface Delivery extends OuterProof {
	id: string;
	runId: string;
	callId: string;
	assistantEntryId: string;
	toolName: string;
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
	private readonly failedFilters = new WeakMap<object, TaskOperation[]>();
	private readonly scriptEvidence = new WeakMap<object, Set<string>>();
	private readonly issues = new WeakMap<
		object,
		{ key: object; operation: Operation; original: unknown; call: Call["toolCall"]; script?: CustomStartScript }
	>();
	private run?: string;
	private launches = 0;
	// Retention can evict acknowledged reports before the parent run finishes.
	private readonly required = new Map<
		string,
		{ reminded: boolean; terminal?: Pick<TaskStatus, "state" | "reason"> }
	>();
	/** Latest task batch only. Delivery candidates do not acknowledge reports. */
	lastBatch?: TaskBatchSummary;
	private pending: Delivery[] = [];
	private pendingRequest?: object;
	private readonly visible = new Map<string, Delivery>();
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
		this.goalRequests.clear();
		this.controlEntries.clear();
		this.run = runId;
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
			if (status?.state !== "completed")
				reasons.push(`${id}: ${status?.state ?? "unavailable"}${status?.reason ? ` (${status.reason})` : ""}`);
			if (!this.visible.has(id)) reasons.push(`${id}: ${item.terminal ? "evidence_removed" : "unacknowledged"}`);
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
		if (independentEvidence) return;
		// Keep only counts for the fixed native control names across this poll window.
		for (const { name } of summary.operations) this.pollCounts.set(name, (this.pollCounts.get(name) ?? 0) + 1);
		this.pollLaunches += summary.launched.length;
		this.pollTruncated ||= summary.truncated;
		if (
			!this.attemptedDelivery &&
			summary.deliveries.some((d) => this.host.manager.status(d.id)?.acknowledged === false)
		) {
			this.attemptedDelivery = true;
			this.empty = true;
			return "defer";
		}
		// Distinct required starts can share the launch window. They never reset a charged
		// poll or prove delivery. A status/wait is the first opportunity to park.
		const launch = summary.launched.length > 0 && summary.operations.every((op) => op.name === "task_start");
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
		if (this.empty && refusedTaskId) {
			if (
				!this.refusalDiagnosticUsed &&
				direct?.terminalStatus &&
				direct.ids[0] === refusedTaskId &&
				!this.needsDeliveryControls
			) {
				this.refusalDiagnosticUsed = true;
				this.refusedTaskId = refusedTaskId;
				return "defer";
			}
			// Only the matching committed revision can replace the charge with a normal launch window.
			if (launch && direct?.retryTaskId === refusedTaskId && summary.launched[0] === direct.ids[0])
				this.empty = false;
		}
		if (this.empty) return this.stop();
		if (launch) {
			const digests = summary.requiredLaunchDigests;
			const independent =
				!summary.truncated &&
				!summary.mixed &&
				new Set(digests).size === summary.operations.length &&
				!digests.some((digest) => this.requiredLaunchWindow.has(digest));
			if (this.launchOnly && (this.launchOnly !== "required" || !independent)) return this.stop();
			if (!summary.truncated && summary.launched.length === summary.operations.length) {
				// Bounded by the 32 reservations per run, including rollbacks.
				for (const digest of digests) this.requiredLaunchWindow.add(digest);
				this.launchOnly = independent ? "required" : "other";
				return "defer";
			}
		}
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
			if (!request || d.runId !== this.run) continue;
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

	/** Recheck the active branch after edits, even when settlement needs no further request. */
	project(projection: SessionProjection) {
		if (!this.trackingEvidence) return;
		const entries = new Map(projection.entries.map((entry) => [entry.sourceEntry.id, entry.messages[0]]));
		const calls = paired(projection.messages);
		const survives = (d: Delivery) => {
			const result = entries.get(d.entryId);
			const assistant = entries.get(d.assistantEntryId);
			if (
				!assistant ||
				result?.role !== "toolResult" ||
				result.isError ||
				result.toolName !== d.toolName ||
				result.toolCallId !== d.toolCallId ||
				calls.get(result) !== assistant
			)
				return false;
			const block = result.content[d.block];
			return block?.type === "text" && createHash("sha256").update(block.text).digest("hex") === d.sha256;
		};
		this.pending = this.pending.filter(survives);
		for (const [id, evidence] of this.visible) if (!survives(evidence)) this.visible.delete(id);
	}

	/** Re-project through routing/compaction, but never replay candidates on a different request. */
	watch(projection: SessionProjection, request: object): DeliveryWatch | undefined {
		if (this.pendingRequest && this.pendingRequest !== request) this.pending = [];
		this.project(projection);
		if (!this.trackingEvidence) return;
		this.pendingRequest = request;
		const previous = [...this.visible.values()];
		const { manager } = this.host;
		return {
			targets: [...previous, ...this.pending],
			observe: (proofs, successful) => {
				if (this.pendingRequest !== request) return;
				const candidates = this.pending;
				this.pending = [];
				this.pendingRequest = undefined;
				const byEntry = new Map(proofs.map((p) => [p.entryId, p]));
				const proven = (d: Delivery) => {
					const p = byEntry.get(d.entryId);
					return p?.sha256 === d.sha256 && p.block === d.block && p.toolCallId === d.toolCallId;
				};
				for (const d of previous)
					if (!proven(d) || (!this.required.has(d.id) && !manager.status(d.id))) this.visible.delete(d.id);
				if (!successful) return;
				for (const d of candidates) {
					const status = manager.status(d.id);
					if (!status || this.host.currentRun() !== d.runId || !proven(d)) continue;
					const item = this.required.get(d.id);
					if (item) item.terminal = { state: status.state, reason: status.reason };
					if (!status.acknowledged) {
						manager.acknowledge(d.id);
						this.progress++;
					}
					this.visible.set(d.id, d);
				}
			},
		};
	}

	readonly guidance =
		"Use task_start only for independent work. Specialist routing takes precedence: keep initial orientation with the scout, diagnosis with the debugger and review with the assigned reviewers. Only non-gating research may be optional. Do not poll in loops; use task_wait or await notices. Consume each required detached task_result before finishing. Retrieve it directly after a terminal notice, retrieval reminder or resultAvailable: true. Foreground reports return in the original role response, not task_result. Use task_cancel for unwanted work; cancellation does not undo edits or satisfy a requirement. During implementation avoid conflicting writes, Git mutations and dependent steps. Review the handoff, diff, ledger and validation before advancing; delivery is not acceptance.";

	eligibleRoles(candidate: ReadonlySet<string>) {
		return directRoles.filter((role) => this.host.callableNative(role, candidate));
	}

	launcher(tool: AgentTool, roles: string[]): AgentTool {
		return {
			...tool,
			description: `${tool.description} Eligible roles: ${roles.join(", ")}.`,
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

	private requireDelivery(outer: BatchCall) {
		if (!this.host.canDeliver(outer.assistant)) throw new Error("Required tasks need an auditable delivery path");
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
			if (required) this.requireDelivery(outer);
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
					else if (error.rejectedTaskId && !("retry" in request)) {
						operation.refusedTaskId = error.rejectedTaskId;
						operation.nativeError = error.message;
					}
				}
				throw error;
			}
			if (role === "implementationsubagent") {
				this.nestedImplementationBlock = undefined;
				operation.retryTaskId = (request as ManagedImplementationRequest).retry?.taskId;
			}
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
			return response(
				{
					id,
					role: current.role,
					agent: visibleAgent(current, visible),
					required: current.required,
					...manager.result(id),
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
		if (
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
		this.pending = [];
		this.pendingRequest = undefined;
		const entries = new Map(projection?.entries.map((entry) => [entry.sourceEntry.id, entry.messages]));
		const assistant = assistantEntryId ? entries.get(assistantEntryId)?.[0] : undefined;
		for (const [outerId, key] of batch) {
			const outer = this.calls.get(key);
			const operations = outer?.operations.values() ?? this.failedFilters.get(key) ?? [];
			for (const { name, callId, ids } of operations) {
				if (summary.operations.length >= 64) {
					summary.truncated = true;
					break;
				}
				summary.operations.push({ name, callId, ids: [...ids], outerId });
			}
			if (!outer?.operations.size || this.scriptEvidence.has(key)) summary.mixed = true;
			if (!outer || outer.operations.size) this.scriptEvidence.delete(key);
			if (!outer) continue;
			// Failed turns have no projection. Bind the error to the sole executed native call,
			// never to a tool name, script preview or error text alone.
			const operation = outer.operations.get(outerId);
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
				(((operation.statusIds || operation.retryTaskId) &&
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
				this.directPoll = { summary, operation };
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
				this.rollback(key);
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
				if (name === "task_result") {
					if (summary.deliveries.length >= 32) {
						summary.truncated = true;
						continue;
					}
					const block = result.content.findIndex((part) => part.type === "text" && part.text === text);
					const delivery = Object.freeze({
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
	}

	filterFailed(key: object) {
		// Revoke execution immediately but keep attempted controls visible to the poll guard.
		if (this.calls.has(key)) this.failedFilters.set(key, this.operations(key));
		this.rollback(key);
	}

	rollback(key: object) {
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
			if (op.ticket && current.required) this.requireDelivery(outer);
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
			this.rollback(key);
		}
	}
}
