import { createHash, randomUUID } from "node:crypto";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import {
	callDigest,
	type DeliveryFailure,
	type DeliveryWatch,
	type ForegroundReview,
	type NestedImplementation,
	projectedForegroundReport,
	type TaskDelivery,
} from "../request-provenance.ts";
import type { ResponseStop } from "../response-watchdog.ts";
import type { SessionProjection } from "../session-manager.ts";
import type { UsageTotals } from "../usage-totals.ts";
import type { ChildToolCall, ChildUsage } from "./activity.ts";
import type { LedgerSnapshot } from "./implementation-ledger.ts";
import { isSplitFailure, type SplitFailure, type SplitReason, splitGuidance } from "./implementation-split.ts";
import type { SubagentName } from "./names.ts";
import { claims, conflicts, type TaskResources } from "./task-resources.ts";
import type { Lens } from "./vetting-lenses.ts";

export type { SplitReason } from "./implementation-split.ts";

type Role = SubagentName | "sidetask" | "custom_agent";
type Terminal = "completed" | "blocked" | "failed" | "cancelled";
type State = "reserved" | "queued" | "running" | "draining" | Terminal;
const implementation = "implementationsubagent";
const minute = 60_000;
const slots = 32;

type DeliveryIssue = DeliveryFailure | "candidate_dropped" | "proof_mismatch";
export const deliveryGuidance: Readonly<Record<DeliveryIssue, string>> = {
	candidate_dropped:
		"The task_result receipt did not survive the batch, projection or request change. Retrieve it directly in a separate successful batch and keep it intact.",
	provenance_unavailable:
		"Request provenance is unavailable. Check the provider, dispatch and context hooks; restore an auditable request path before retrying. Repeated retrieval alone cannot fix this.",
	proof_mismatch:
		"The successful request lacked matching task_result proof. Check context hooks for removed or altered calls and reports; restore the intact native result before retrying.",
	response_unsuccessful:
		"The response was unsuccessful or interrupted. After recovery, retrieve task_result directly and allow a successful stop or toolUse response.",
};

/** Host-owned diagnostics only. Never include worker input, reports or exception text. */
export class ImplementationAdmissionError extends Error {
	readonly rejectedTaskId?: string;
	readonly undeliveredTaskId?: string;

	constructor(message: string, rejectedTaskId?: string, undeliveredTaskId?: string) {
		super(message);
		this.rejectedTaskId = rejectedTaskId;
		this.undeliveredTaskId = undeliveredTaskId;
	}
}

export interface ImplementationRetry {
	readonly taskId: string;
	readonly review: string;
	readonly existingAuthority: true;
}

export interface ManagedImplementationRequest {
	readonly implementationDoc: string;
	readonly task: string;
	readonly context?: string;
	readonly relevantPaths?: readonly string[];
	readonly acceptanceCriteria: readonly string[];
	readonly focusedValidation: readonly string[];
	readonly retry?: ImplementationRetry;
}

export interface TaskOwner {
	readonly namespace: string;
	readonly sessionId: string;
	readonly epoch: number;
}

/** Only display-safe labels and identifiers here. Private validated input stays in the execution closure. */
export interface TaskIdentity {
	owner: TaskOwner;
	turnId: string;
	callId: string;
	runId: string;
	goalId?: string;
	leafId?: string;
	role: Role;
	agent?: string;
	title: string;
	model: string;
	thinking: string;
	cwd: string;
}

export interface TaskProgress {
	model?: string;
	calls?: number;
	turns?: number;
	latestOutputChars?: number;
	lastContextTokens?: number;
	estimatedInput?: number;
	estimatedOutput?: number;
	input?: number;
	output?: number;
	cacheRead?: number;
	cacheWrite?: number;
	cost?: number;
	errors?: number;
}

interface Child {
	label?: Lens;
	status?: "completed" | "failed" | "aborted" | "timeout" | "loop_detected";
	id: string;
	parentId: string;
	role: Role;
	startedAt: number;
	endedAt?: number;
	failed?: boolean;
	hasReceipt?: boolean;
	progress?: TaskProgress;
}

export interface TaskStatus extends Omit<TaskIdentity, "cwd"> {
	id: string;
	label: string;
	state: State;
	sequence: number;
	detached: boolean;
	required: boolean;
	acknowledged: boolean;
	deliveryIssue?: DeliveryIssue;
	reportLost?: true;
	artifactsInspected?: true;
	launchFailed?: true;
	createdAt: number;
	queuedAt?: number;
	startedAt?: number;
	endedAt?: number;
	reason?: string;
	responseStop?: ResponseStop & { workerId: string; role: Role; sequence: number };
	reviewedSplit?: true;
	possiblePartialEdits?: boolean;
	accountingIncomplete?: boolean;
	progress?: TaskProgress;
	childCount: number;
	activeChildren: number;
	children: Child[];
	omitted?: boolean;
}

function foregroundSplit(status: TaskStatus): SplitReason | undefined {
	if (status.role !== implementation || status.detached || status.state !== "blocked") return;
	const { reason } = status;
	if (reason === "clean_decomposition" || isSplitFailure(reason)) return reason;
}

export function statusSplitGuidance(status: TaskStatus): string | undefined {
	const reason = foregroundSplit(status);
	if (reason) return splitGuidance(reason, status.reviewedSplit);
}

type Preview = { childId: string; index: number; call: ChildToolCall };
const safeTools = new Set(["read", "grep", "find", "ls", "bash", "edit", "write", "readsubagent", "debuggersubagent"]);

function displayModel(model: string): string {
	return /^[\w./:+-]{1,256}$/.test(model) && !model.includes("://") ? model : "unknown";
}

/** No invocation identifiers, owner, goal, input or canonical report in host views. */
function summary(s: TaskStatus) {
	const {
		id,
		label,
		role,
		state,
		sequence,
		detached,
		required,
		acknowledged,
		reportLost,
		artifactsInspected,
		createdAt,
		queuedAt,
		startedAt,
		endedAt,
		reason,
		possiblePartialEdits,
		accountingIncomplete,
		progress,
		childCount,
		activeChildren,
		omitted,
		children,
	} = s;
	return {
		id,
		label,
		role,
		...(s.agent && { agent: s.agent }),
		state,
		sequence,
		detached,
		required,
		acknowledged,
		reportLost,
		artifactsInspected,
		createdAt,
		queuedAt,
		startedAt,
		endedAt,
		reason,
		...(s.responseStop && { responseStop: s.responseStop }),
		possiblePartialEdits,
		accountingIncomplete,
		progress,
		childCount,
		activeChildren,
		omitted,
		children,
		model: displayModel(s.model),
		title: s.title.replace(/[\p{Cc}\p{Cf}]/gu, " "),
	};
}

export type TaskSummary = ReturnType<typeof summary>;

function inspectChild(child: Child, history: Preview[]) {
	const { progress, ...worker } = child;
	const toolCalls = history.filter((p) => p.childId === child.id).map((p) => p.call);
	const {
		model,
		latestOutputChars,
		calls,
		errors,
		input,
		output,
		cacheRead,
		cacheWrite,
		cost,
		turns,
		lastContextTokens,
		estimatedInput,
		estimatedOutput,
	} = progress ?? {};
	// Inclusive usage: sum only workers whose parentId is the root, not their descendants.
	const usage: ChildUsage | undefined =
		cost === undefined
			? undefined
			: {
					input: input ?? 0,
					output: output ?? 0,
					cacheRead: cacheRead ?? 0,
					cacheWrite: cacheWrite ?? 0,
					cost,
					turns: turns ?? 0,
					lastContextTokens: lastContextTokens ?? 0,
					estimatedInput: estimatedInput ?? 0,
					estimatedOutput: estimatedOutput ?? 0,
				};
	return {
		...worker,
		model,
		latestOutputChars,
		calls,
		errors,
		toolCalls,
		usage,
		status:
			worker.status ??
			(worker.endedAt === undefined
				? ("running" as const)
				: worker.failed
					? ("failed" as const)
					: ("completed" as const)),
		durationMs: (worker.endedAt ?? Date.now()) - worker.startedAt,
		omittedCalls: Math.max(0, (calls ?? 0) - toolCalls.length),
	};
}

export type TaskInspection = Omit<TaskSummary, "children"> & { children: ReturnType<typeof inspectChild>[] };

interface ImplementationReview {
	readonly digest: string;
	readonly responseSha256: string;
	/** A rejected evidence-only worker cannot grant broader authority to its replacement. */
	readonly evidenceOnly?: "repair" | "rotation";
	/** Present only for damaged history. Preserve the snapshot identity, even for an absent original ledger. */
	readonly repair?: { readonly prefix: LedgerSnapshot | undefined };
}

type ReviewedHandoff = ImplementationReview &
	(({ detached: false } & ForegroundReview) | { detached: true; delivery?: TaskDelivery });

export interface TaskContext {
	readonly id: string;
	readonly signal: AbortSignal;
	readonly deadline: number;
	/** Private evidence binding for direct, managed implementations only. */
	readonly reviewedHandoff?: ReviewedHandoff;
	recordImplementationStop?(stop: { approval: true } | ImplementationReview): void;
	splitFailure?(): SplitFailure | undefined;
	/** Revalidate an enclosing worker's authority on descendant requests. */
	checkAncestor?: () => void;
	selectProfile?(model: string, thinking: string): void;
	responseStopped?(stop: ResponseStop): void;
	/** Nested implementation shares this task's slot, not an unmanaged process reservation. */
	reserveImplementation?(): { token: symbol; finish(accepted: boolean): void };
	update(progress: TaskProgress, calls?: readonly ChildToolCall[]): void;
	drainChildren(): Promise<void>;
	finishChild(
		failed: boolean,
		receipts: { totals?: UsageTotals; incomplete: boolean },
		status?: Child["status"],
		attestedScout?: boolean,
	): void;
	child<T>(role: Role, work: (context: TaskContext) => Promise<T>, label?: Lens): Promise<T>;
}

export interface LedgerPrefixMismatch {
	readonly start: number;
	readonly end: number;
}

/** Adapter supplies the final native verdict after hooks, validation and cleanup. */
export interface TaskResult<T> {
	/** Linked target was refused before native execution. Never expose this internal flag. */
	beforeEffects?: true;
	/** Native repair preflight only. Publish offsets only after binding the original review. */
	ledgerPrefixMismatch?: LedgerPrefixMismatch;
	state: "completed" | "blocked" | "failed";
	/** Foreground adapters may keep a native failure as evidence when stop wins. */
	retainFailureOnStop?: boolean;
	/** The native report was irreversibly withheld, not just a failed verdict. */
	reportLost?: true;
	value: T;
	reason?: string;
	evidencePaths?: string[];
}

function accepted(item: unknown): boolean {
	return !!item && typeof item === "object" && "handoffAccepted" in item && item.handoffAccepted === true;
}

function positiveHandoff(value: unknown): boolean {
	return (
		!!value &&
		typeof value === "object" &&
		(accepted(value) ||
			("gates" in value && accepted(value.gates)) ||
			("structuredContent" in value && accepted(value.structuredContent)))
	);
}

export interface ImplementationLease {
	transfer(context: TaskContext): symbol;
	release(): void;
}

export interface TaskRequest<T> extends TaskIdentity {
	resources?: TaskResources;
	signal?: AbortSignal;
	/** Unlike the launcher signal, authority must remain valid through descendant cleanup. */
	revocationSignal?: AbortSignal;
	/** Private native request identity used only for managed reviewed-retry admission. */
	implementation?: ManagedImplementationRequest;
	nestedImplementation?: NestedImplementation;
	/** Resolve ambiguous worker defaults on admission when dispatch must wait. */
	bindQueuedProfile?(signal: AbortSignal): Promise<{ model: string; thinking: string }>;
	/** Compare the frozen binding with current permissions/profile; throw on drift. */
	recheck(binding: Readonly<TaskIdentity>, context: TaskContext): void | Promise<void>;
	execute(context: TaskContext, implementationToken?: symbol): Promise<TaskResult<T>>;
}

type TaskCompletion<T> = Omit<TaskResult<T>, "state"> & { state: Terminal };

interface Live {
	key: string;
	grouped: boolean;
	resources: TaskResources;
	status: TaskStatus;
	controller: AbortController;
	bindQueuedProfile?: TaskRequest<unknown>["bindQueuedProfile"];
	binding?: Promise<void>;
	lease?: ImplementationLease;
	implementation?: ManagedImplementationRequest;
	nestedImplementation?: NestedImplementation;
	rejection?: ImplementationReview;
	reviewedRequirements?: readonly string[];
	approvalRequired?: boolean;
	rejectedHandoff?: boolean;
	// Private worker association survives eviction from the bounded display history.
	implementationWorker?: Child;
	verifiedScouts: number;
	executing?: true;
	timer?: ReturnType<typeof setTimeout>;
	expires: number;
	unlink?: () => void;
	revocation?: { signal: AbortSignal; unlink(): void };
	start(): Promise<TaskResult<unknown>>;
	resolve?: (result: TaskCompletion<unknown>) => void;
	reject?: (error: unknown) => void;
	stop?: "timeout" | "cancelled";
}

/** Use the same host evidence in the handoff and after the last child drains. */
function splitFailure(job: Live): SplitFailure | undefined {
	const { status, implementationWorker: worker } = job;
	if (job.approvalRequired) return "split_approval_required";
	if (status.activeChildren || worker?.parentId !== status.id || worker.failed || worker.status !== "completed")
		return "split_worker_incomplete";
	if (status.childCount !== 1 + job.verifiedScouts) return "split_missing_scout_verification";
}

interface Retained {
	status: TaskStatus;
	json: string;
	acceptedImplementation?: boolean;
}

interface RejectedImplementation {
	readonly taskId: string;
	readonly splitFailure?: "split_approval_required" | "split_report_lost";
	readonly reportLost?: true;
	readonly review?: ReviewedHandoff & {
		design: string;
		assignment: string;
		visible: boolean;
		detachedRequirements: readonly string[];
	};
	readonly userApprovalRequired: boolean;
}

function bytes(value: unknown): number {
	return Buffer.byteLength(JSON.stringify(value));
}

function progress(input: TaskProgress): TaskProgress {
	const value: TaskProgress = {};
	if (input.model !== undefined) value.model = displayModel(input.model);
	for (const key of [
		"calls",
		"turns",
		"latestOutputChars",
		"lastContextTokens",
		"estimatedInput",
		"estimatedOutput",
		"input",
		"output",
		"cacheRead",
		"cacheWrite",
		"cost",
		"errors",
	] as const) {
		if (Number.isFinite(input[key])) value[key] = input[key];
	}
	return value;
}

function canonical(result: unknown): string | undefined {
	try {
		const json = JSON.stringify(result, (_, value) => {
			if (
				typeof value === "function" ||
				typeof value === "symbol" ||
				(typeof value === "number" && !Number.isFinite(value))
			) {
				throw new Error("Invalid canonical result");
			}
			return value;
		});
		return Buffer.byteLength(json) <= 960 * 1024 ? json : undefined;
	} catch {
		return undefined;
	}
}

/** One immutable generation. Replace rather than retarget after an owner transition. */
export class SubagentTaskManager {
	readonly owner: TaskOwner;
	private readonly live = new Map<string, Live>();
	private readonly results = new Map<string, Retained>();
	private readonly recent = new Map<string, TaskStatus>();
	private readonly issued = new Set<string>();
	// A single writer can leave at most one unresolved fence per run, even after status eviction.
	private readonly rejectedTasks = new Map<string, RejectedImplementation>();
	private settlement?: { runId: string; resolved: Set<string>; active: boolean };
	private readonly nestedImplementations = new WeakSet<TaskStatus>();
	private recoveryRun?: string;
	private approvalTask?: string;
	// Inspection permits user-directed recovery only, even after the envelope is evicted.
	private inspectedLossTask?: string;
	private readonly queue: Live[] = [];
	private readonly observers = new Set<(event: TaskStatus) => void>();
	private readonly wake = new Set<() => void>();
	private sequence = 0;
	private serial = 0;
	private fenced = false;
	private closed = false;
	private admitting = false;
	private readonly limit: number;
	private readonly reserveImplementation?: () => ImplementationLease | undefined;

	constructor(
		sessionId: string,
		epoch: number,
		limit = 3,
		reserveImplementation?: () => ImplementationLease | undefined,
	) {
		if (!Number.isInteger(limit) || limit < 1 || limit > 16) throw new Error("Invalid task limit");
		this.limit = limit;
		this.reserveImplementation = reserveImplementation;
		this.owner = Object.freeze({ namespace: randomUUID(), sessionId, epoch });
	}

	get busy(): boolean {
		return this.admitting || this.live.size > 0;
	}

	/** The host holds this across preflight. On success invalidate the old generation. */
	fence(): (invalidate?: boolean) => void {
		if (this.busy || this.closed || this.fenced)
			throw new Error("Task owner busy. Wait for tasks to finish or cancel them and await drain before switching.");
		this.fenced = true;
		let held = true;
		return (invalidate = false) => {
			if (!held) return;
			held = false;
			this.fenced = false;
			if (invalidate) this.close();
		};
	}

	subscribe(observer: (event: TaskStatus) => void): () => void {
		this.observers.add(observer);
		return () => this.observers.delete(observer);
	}

	// Separate from status so subscribers, waits and model controls never receive call history.
	private readonly previews = new WeakMap<TaskStatus, Preview[]>();

	private publish(status: TaskStatus): void {
		status.sequence = ++this.sequence;
		const history = this.previews.get(status) ?? [];
		// Reserve expansion fields for every descendant and late acknowledgment/recovery flags.
		const base = () => bytes(status) + 256 + 320 * status.children.length;
		let size = base() + bytes(history);
		while (size > 64 * 1024 && history.length) {
			size -= bytes(history.shift());
			status.omitted = true;
		}
		while (size > 64 * 1024 && status.children.length) {
			const finished = status.children.findIndex((c) => c.endedAt !== undefined && c.parentId !== status.id);
			const oldest = finished < 0 ? status.children.findIndex((c) => c.endedAt !== undefined) : finished;
			status.children.splice(Math.max(0, oldest), 1);
			size = base() + 2;
			status.omitted = true;
		}
		if (!this.observers.size) return;
		const snapshot = structuredClone(status);
		const listeners = [...this.observers];
		queueMicrotask(() => {
			for (const listener of listeners) {
				if (!this.observers.has(listener)) continue;
				try {
					void Promise.resolve(listener(structuredClone(snapshot))).catch(() => {});
				} catch {
					// Observers never participate in execution or accounting.
				}
			}
		});
	}

	private lookup(id: string): TaskStatus | undefined {
		return this.live.get(id)?.status ?? this.results.get(id)?.status ?? this.recent.get(id);
	}

	status(id: string): TaskStatus | undefined {
		return structuredClone(this.lookup(id));
	}

	list(): TaskStatus[] {
		return structuredClone(
			[...this.live.values()]
				.map(({ status }) => status)
				.concat(
					[...this.results.values()].map(({ status }) => status),
					[...this.recent.values()],
				),
		);
	}

	listForInspection(): TaskSummary[] {
		return this.closed ? [] : this.list().map(summary);
	}

	inspect(id: string): TaskInspection | undefined {
		const status = this.lookup(id);
		if (this.closed || !status) return undefined;
		const history = this.previews.get(status) ?? [];
		return structuredClone({
			...summary(status),
			children: status.children.map((child) => inspectChild(child, history)),
		});
	}

	result(id: string): Omit<TaskResult<unknown>, "state"> & { state: Terminal } {
		const entry = this.results.get(id);
		if (!entry) throw new Error(this.live.has(id) ? "Task not ready" : "Task expired or unavailable");
		return JSON.parse(entry.json);
	}

	/** Trusted host only. This is neither delivery nor acceptance; retain the failed result. */
	confirmImplementationInspection(id: string): void {
		const status = this.results.get(id)?.status;
		if (
			this.closed ||
			this.fenced ||
			!status ||
			(status.role !== implementation && !this.nestedImplementations.has(status)) ||
			(status.state !== "failed" && status.state !== "cancelled") ||
			!status.reportLost
		)
			throw new Error("Irrecoverable failed implementation required");
		if (status.artifactsInspected) return;
		this.inspectedLossTask = id;
		status.artifactsInspected = true;
	}

	/** Final settlement follows recovery teardown. Rotate only when the next parent run starts. */
	beginImplementationSettlement(runId: string): ReadonlySet<string> {
		if (this.settlement?.active) this.endImplementationRepairs();
		this.settlement = { runId, resolved: new Set(), active: true };
		return this.settlement.resolved;
	}

	/** Only a fresh, user-originated parent prompt may use an inspection exception. */
	setRecoveryRun(runId: string | undefined): void {
		this.recoveryRun = runId;
		if (runId) this.approvalTask = undefined;
		else this.endImplementationRepairs();
	}

	private endImplementationRepairs(): void {
		if (this.settlement) this.settlement.active = false;
		// Goal teardown can race cleanup between recording the stop and retaining the rejection.
		for (const job of this.live.values()) {
			if (job.rejection?.repair) job.rejection = undefined;
		}
		for (const [id, rejection] of this.rejectedTasks) {
			if (rejection.review?.repair) this.rejectedTasks.set(id, { ...rejection, review: undefined });
		}
	}

	/** Only the native gates of a retained successful detached implementation permit poll recovery. */
	deliveryRecovery(id: string, runId: string | undefined): DeliveryIssue | undefined {
		const entry = this.results.get(id);
		if (!entry?.acceptedImplementation || entry.status.runId !== runId || entry.status.acknowledged) return;
		return entry.status.deliveryIssue;
	}

	/** Only the latest failed delivery of a retained, unacknowledged report matters. */
	recordDeliveryIssue(id: string, issue: DeliveryIssue): void {
		const status = this.results.get(id)?.status;
		if (status && !status.acknowledged) status.deliveryIssue = issue;
	}

	/** Trusted delivery layer only; retrieval by itself never releases a fence. */
	acknowledge(id: string): void {
		const entry = this.results.get(id);
		if (!entry) throw new Error("Terminal detached task required");
		entry.status.acknowledged = true;
		delete entry.status.deliveryIssue;
	}

	foreground<T>(request: TaskRequest<T>): { id: string; completion: Promise<TaskCompletion<T>> } {
		const job = this.admit(request, false, true);
		const handle = this.handle<T>(job);
		this.enqueue(job);
		return handle;
	}

	foregroundGroup<T>(requests: readonly TaskRequest<T>[]) {
		if (!requests.length || requests.length > 16) throw new Error("Expected 1..16 foreground tasks");
		const jobs: Live[] = [];
		try {
			for (const request of requests) jobs.push(this.admit(request, false, true, true));
			this.checkQueue(jobs);
		} catch (error) {
			// No leases, timers, events or execution until the entire batch is admitted.
			for (const job of jobs) {
				job.unlink?.();
				job.revocation?.unlink();
				this.live.delete(job.status.id);
				this.issued.delete(job.key);
			}
			throw error;
		}
		const handles = jobs.map((job) => this.handle<T>(job));
		this.enqueue(...jobs);
		return handles;
	}

	private handle<T>(job: Live) {
		const completion = new Promise<TaskCompletion<T>>((resolve, reject) => {
			job.resolve = (result) => resolve(result as TaskCompletion<T>);
			job.reject = reject;
		});
		return { id: job.status.id, completion };
	}

	private prepareBinding(job: Live, bind: NonNullable<Live["bindQueuedProfile"]>): () => void {
		// Install every drain promise before a binder can synchronously cancel or unblock a sibling.
		const binding = Promise.withResolvers<void>();
		job.binding = binding.promise;
		void job.binding.catch(() => {});
		const run = async () => {
			if (job.stop) return;
			const { model, thinking } = await bind(job.controller.signal);
			if (job.stop) return;
			job.status.model = displayModel(model);
			job.status.thinking = thinking.slice(0, 32);
			this.publish(job.status);
		};
		return () => binding.resolve(run());
	}

	reserve<T>(request: TaskRequest<T>, required = true) {
		const job = this.admit(request, true, required);
		const { id } = job.status;
		this.arm(job, 30_000, () => this.rollback(job));
		this.publish(job.status);
		return this.reservation(id);
	}

	private reservation(id: string) {
		return {
			id,
			commit: () => {
				const job = this.live.get(id);
				if (job?.status.state !== "reserved") throw new Error("Reservation unavailable");
				if (Date.now() >= job.expires || this.closed || job.revocation?.signal.aborted) {
					this.rollback(job);
					throw new Error("Reservation expired");
				}
				try {
					if (!job.lease) this.checkQueue([job]);
				} catch (error) {
					this.rollback(job);
					throw error;
				}
				job.unlink?.();
				job.unlink = undefined;
				this.enqueue(job);
			},
			rollback: () => {
				const job = this.live.get(id);
				if (job) this.rollback(job);
			},
		};
	}

	private get free(): number {
		return (
			this.limit -
			[...this.live.values()].filter(({ status, lease }) => lease || status.startedAt !== undefined).length
		);
	}

	private implementationAssignment(request: ManagedImplementationRequest): string {
		const list = (items: readonly string[] = []) =>
			items
				.map((item) => item.trim())
				.filter(Boolean)
				.join("\n- ");
		return createHash("sha256")
			.update(
				JSON.stringify([
					request.task.trim(),
					request.context?.trim() || "",
					list(request.relevantPaths),
					list(request.acceptanceCriteria),
					list(request.focusedValidation),
				]),
			)
			.digest("hex");
	}

	private rejectImplementation(status: TaskStatus, job: Live, result: TaskResult<unknown>): void {
		const request = job.implementation;
		// A refused preflight never started a worker. Leave the original review and prefix intact.
		if (request?.retry && !status.childCount && !job.approvalRequired) return;
		const worker = job.implementationWorker;
		const eligible =
			request &&
			status.state === "blocked" &&
			(status.reason === "handoff_rejected" ||
				(status.reason === "clean_decomposition" &&
					request.retry &&
					status.childCount === 1 + job.verifiedScouts)) &&
			status.activeChildren === 0 &&
			worker?.parentId === status.id &&
			worker.status === "completed" &&
			!worker.failed &&
			!result.reportLost &&
			!status.reportLost &&
			!job.approvalRequired &&
			job.rejection;
		const split = foregroundSplit(status);
		const splitFailure = split === "split_approval_required" || split === "split_report_lost" ? split : undefined;
		if (job.approvalRequired) this.approvalTask = status.id;
		// Routine failures stay failed in history. Delivery and writer cleanup are enforced separately.
		if (!eligible && !job.approvalRequired && !status.reportLost && !splitFailure) return;
		// #23: only a reviewable native rejection can authorize forwarding a script return.
		if (eligible && job.nestedImplementation) job.nestedImplementation.responseSha256 = eligible.responseSha256;
		this.rejectedTasks.set(status.runId, {
			taskId: status.id,
			splitFailure,
			reportLost: status.reportLost,
			review:
				eligible && request
					? {
							design: request.implementationDoc,
							assignment: this.implementationAssignment(request),
							detachedRequirements: status.detached
								? [...(job.reviewedRequirements ?? []), status.id]
								: (job.reviewedRequirements ?? []),
							...eligible,
							...(status.detached
								? { detached: true as const }
								: { detached: false as const, callId: status.callId, nested: job.nestedImplementation }),
							visible: false,
						}
					: undefined,
			userApprovalRequired: !!job.approvalRequired,
		});
	}

	/** Trusted TaskTools proof only. Acknowledgment on an earlier request is not enough. */
	observeImplementationDelivery(delivery: TaskDelivery): void {
		const rejection = this.rejectedTasks.get(delivery.runId);
		if (rejection?.taskId !== delivery.id || !rejection.review?.detached) return;
		rejection.review.delivery = delivery;
		rejection.review.visible = true;
	}

	// #23: pin only the original direct batch, never a later copy with the same call ID.
	persistForegroundImplementation(
		runId: string,
		callId: string,
		entryId: string,
		assistantEntryId: string,
		assistant: AssistantMessage,
	): void {
		const review = this.rejectedTasks.get(runId)?.review;
		if (!review || review.detached || review.nested || review.direct || review.callId !== callId) return;
		review.direct = {
			entryId,
			assistantEntryId,
			batchDigest: callDigest(assistant.content.filter((block) => block.type === "toolCall")),
		};
	}

	/** #23: retention is not visibility. The next request must still prove the native result. */
	foregroundReviewStart(runId: string, projection: SessionProjection): number {
		const review = this.rejectedTasks.get(runId)?.review;
		if (!review || review.detached) return -1;
		const target = projectedForegroundReport(projection, review)?.target;
		if (!target) return -1;
		const original = (id: string) =>
			projection.entries.findIndex(
				({ sourceEntry, messages }) =>
					sourceEntry.id === id && sourceEntry.type === "message" && sourceEntry.message === messages[0],
			);
		return original(target.entryId) < 0 ? -1 : original(target.assistantEntryId);
	}

	/** A persisted report alone cannot establish that the parent saw it after context hooks. */
	watchImplementationReview(
		runId: string,
		projection: SessionProjection,
		delivery?: DeliveryWatch,
	): DeliveryWatch | undefined {
		const review = this.rejectedTasks.get(runId)?.review;
		if (!review) return delivery;
		review.visible = false;
		// Only task_result delivery can re-establish visibility for a detached worker.
		if (review.detached) return delivery;
		const target = projectedForegroundReport(projection, review)?.target;
		if (!target) return delivery;
		// A replacement projected before this request must not authorize a later restoration.
		const { responseSha256 } = review;
		return {
			targets: [...(delivery?.targets ?? []), target],
			observe(proofs, successful, retryCandidate, failure) {
				delivery?.observe(proofs, successful, retryCandidate, failure);
				review.visible =
					successful &&
					proofs.some(
						(proof) =>
							proof.entryId === target.entryId &&
							proof.toolCallId === target.toolCallId &&
							proof.block === target.block &&
							proof.sha256 === responseSha256,
					);
			},
		};
	}

	private implementationActions(runId: string, reviewedRetryFor?: string) {
		const actions: string[] = [];
		const writer = [...this.live.values()].find((other) => other.lease)?.status;
		if (writer) {
			const outcome = writer.detached ? "call task_result for it" : "use its foreground response";
			if (writer.state === "draining")
				actions.push(`Task ${writer.id} is draining; wait for cleanup to finish, then ${outcome} before retrying.`);
			else if (writer.state === "running")
				actions.push(
					`Task ${writer.id} is running; wait for it to finish and drain, then ${outcome} before retrying.`,
				);
			else
				actions.push(
					`Task ${writer.id} is ${writer.state}; wait for its reservation to commit or roll back before retrying.`,
				);
		}
		const retained = [...this.results.values()]
			.map(({ status: prior }) => prior)
			.filter((prior) => prior.role === implementation || this.nestedImplementations.has(prior));
		const lost = retained.find((prior) => prior.reportLost && !prior.artifactsInspected);
		if (lost)
			actions.push(
				`Task ${lost.id} is ${lost.state} with a lost report; inspect workspace files, diff and ledger, confirm failure and artifact inspection in idle /tasks, then start a fresh user prompt.`,
			);
		const delivery = retained.find((prior) => !prior.reportLost && !prior.acknowledged);
		if (delivery) {
			const action = delivery.deliveryIssue
				? deliveryGuidance[delivery.deliveryIssue]
				: "call task_result for it and confirm successful delivery before retrying.";
			actions.push(`Task ${delivery.id} is ${delivery.state} with an undelivered report; ${action}`);
		}
		const rejected = this.rejectedTasks.get(runId);
		if (rejected && rejected.taskId !== reviewedRetryFor) {
			const rejectedState = this.lookup(rejected.taskId)?.state;
			const prefix = `Task ${rejected.taskId}${rejectedState ? ` is ${rejectedState} and` : ""} rejected this run;`;
			if (rejected.userApprovalRequired && rejected.splitFailure !== "split_approval_required")
				actions.push(`${prefix} it explicitly requires a user decision. Ask the user and start a fresh prompt.`);
			else if (rejected.splitFailure)
				actions.push(`${prefix} [${rejected.splitFailure}] ${splitGuidance(rejected.splitFailure)}`);
			else if (rejected.reportLost)
				actions.push(`${prefix} review possible partial work after report loss and start a fresh user prompt.`);
			else if (rejected.review?.visible)
				actions.push(
					`${prefix} review its report, possible partial work, diff, ledger and validation. If resolved under existing authority, continue this turn with a revised same-design request using retry taskId ${rejected.taskId}, substantive review and existingAuthority true.`,
				);
			else
				actions.push(
					`${prefix} reviewed retry requires the intact native report in context. Restore its visibility before retrying.`,
				);
		}
		if (this.approvalTask && rejected?.taskId !== this.approvalTask)
			actions.push(
				`Task ${this.approvalTask} requires a new user decision. Ask for approval in a fresh user prompt.`,
			);
		if (this.inspectedLossTask && this.recoveryRun !== runId)
			actions.push(
				`Recovery after the inspected loss in task ${this.inspectedLossTask} is user-only; start a fresh user prompt, then retry.`,
			);
		return { actions, undeliveredTaskId: delivery?.id };
	}

	private reviewedRetry(request: Pick<TaskRequest<unknown>, "implementation" | "runId">): string | undefined {
		const admission = request.implementation;
		if (!admission?.retry) return;
		const rejection = this.rejectedTasks.get(request.runId);
		if (!rejection?.review?.visible) return;
		const { taskId, review } = rejection;
		let problem: string | undefined;
		if (admission.retry.taskId !== taskId || review.design !== admission.implementationDoc)
			problem = "retry must identify this task and use the same design";
		else if (review.assignment === this.implementationAssignment(admission))
			problem = "unchanged assignment; revise the task, context, paths, criteria or checks";
		else if (admission.retry.review.trim().length < 24 || !/\p{L}{2}/u.test(admission.retry.review))
			problem = "describe your review and resolution under existing user authority";
		if (problem)
			throw new ImplementationAdmissionError(`Implementation busy or fenced: task ${taskId}: ${problem}.`, taskId);
		return taskId;
	}

	private checkImplementation(request: Pick<TaskRequest<unknown>, "implementation" | "runId">, required: boolean) {
		if (!required) throw new Error("Implementation must be required");
		const reviewedRetryFor = this.reviewedRetry(request);
		const { actions, undeliveredTaskId } = this.implementationActions(request.runId, reviewedRetryFor);
		if (request.implementation?.retry && !this.rejectedTasks.has(request.runId))
			actions.push(
				"There is no outstanding rejected task eligible for review in this run. Inspect the report, diff and ledger, preserve partial work and omit retry metadata for a corrected assignment under existing authority.",
			);
		if (actions.length)
			throw new ImplementationAdmissionError(
				`Implementation busy or fenced: ${actions.join(" ")}`,
				this.rejectedTasks.get(request.runId)?.taskId,
				undeliveredTaskId,
			);
	}

	private implementationCapacityError(job: Live): Error {
		const full = this.free <= 0;
		const active = [...this.live.values()].find(
			(other) => other.status.startedAt !== undefined && (full || conflicts(job.resources, other.resources)),
		)?.status;
		const queued = this.queue.find((other) => conflicts(job.resources, other.resources)) ?? this.queue[0];
		const blocking = active ?? queued?.status;
		const cause = blocking ? `task ${blocking.id} is ${blocking.state}` : "no slot is available";
		const action = blocking?.state === "draining" ? "wait for cleanup" : "wait for active tasks to finish and drain";
		return new ImplementationAdmissionError(`Implementation busy or fenced: ${cause}; ${action}, then retry.`);
	}

	private admit<T>(request: TaskRequest<T>, detached: boolean, required: boolean, grouped = false): Live {
		if (this.admitting || this.closed || this.fenced || request.owner !== this.owner)
			throw new Error("Inactive task owner");
		const { signal, revocationSignal } = request;
		if (signal?.aborted || revocationSignal?.aborted) throw new Error("Task cancelled");
		const { owner, turnId, callId, runId, goalId, leafId, role, model, thinking, cwd } = request;
		if (!turnId || !callId || !runId) throw new Error("Missing task identity");
		const key = createHash("sha256")
			.update(JSON.stringify([turnId, callId]))
			.digest("hex");
		if (this.issued.has(key)) throw new Error("Duplicate task admission");
		if (role === implementation) {
			if (grouped) throw new Error("Implementation not allowed in foreground groups");
			this.checkImplementation(request, required);
		}
		if (this.live.size >= this.limit + slots) {
			if (role === implementation)
				throw new ImplementationAdmissionError("Task queue full; wait for tasks to drain, then retry.");
			throw new Error("Task queue full");
		}
		const retained = [...this.results.values()];
		let evict: Retained | undefined;
		if (detached && retained.length + [...this.live.values()].filter((job) => job.status.detached).length >= slots) {
			evict = retained.find(
				({ status }) =>
					!status.required || (status.acknowledged && (!status.reportLost || status.artifactsInspected)),
			);
			if (!evict && role === implementation)
				throw new ImplementationAdmissionError(
					"Task retention full; wait for pending tasks, then retrieve outstanding reports with task_result before retrying.",
				);
			if (!evict) throw new Error("Task retention full");
		}
		const id = randomUUID();
		const status: TaskStatus = {
			owner,
			turnId,
			callId,
			runId,
			goalId,
			leafId,
			role,
			...(role === "custom_agent" && request.agent ? { agent: request.agent.slice(0, 56) } : {}),
			model: displayModel(model),
			thinking,
			title: request.title.slice(0, 120),
			id,
			label: `T${++this.serial}`,
			state: "reserved",
			sequence: 0,
			detached,
			required,
			acknowledged: false,
			createdAt: Date.now(),
			childCount: 0,
			activeChildren: 0,
			children: [],
		};
		if (bytes(status) > 32 * 1024) throw new Error("Task metadata too large");
		const binding = Object.freeze({
			owner,
			turnId,
			callId,
			runId,
			goalId,
			leafId,
			role,
			model,
			thinking,
			cwd,
			title: status.title,
			agent: status.agent,
		});
		const { execute, recheck } = request;
		const job: Live = {
			key,
			grouped,
			verifiedScouts: 0,
			resources: claims(cwd, request.resources),
			status,
			controller: new AbortController(),
			bindQueuedProfile: request.bindQueuedProfile,
			implementation: role === implementation ? request.implementation : undefined,
			nestedImplementation: request.nestedImplementation,
			expires: 0,
			start: () =>
				this.scope(job, id, async (context) => {
					if (job.binding) await job.binding;
					await recheck(binding, context);
					if (Date.now() >= job.expires) this.stop(job, "timeout");
					context.signal.throwIfAborted();
					const token = job.lease?.transfer(context);
					job.executing = true;
					return execute(context, token);
				}),
		};
		if (role === implementation) {
			if (this.free <= 0 || this.queue.length || this.blocked(job)) throw this.implementationCapacityError(job);
			this.admitting = true;
			try {
				job.lease = this.reserveImplementation?.();
			} catch (error) {
				if (!detached) throw error;
				throw new Error("implementation_reservation_failed");
			} finally {
				this.admitting = false;
			}
			if (!job.lease)
				throw new ImplementationAdmissionError(
					"Implementation busy: wait for the active writer reservation to drain, then retry.",
				);
			if (signal?.aborted || revocationSignal?.aborted || this.closed) {
				try {
					job.lease.release();
				} catch (error) {
					if (!detached) throw error;
					throw new Error("cleanup_failed");
				}
				throw new Error("Task cancelled");
			}
		} else if (!grouped) this.checkQueue([job]);
		if (evict) this.results.delete(evict.status.id);
		this.issued.add(key);
		this.live.set(id, job);
		if (signal) {
			const abort = () => this.cancel(id);
			signal.addEventListener("abort", abort, { once: true });
			job.unlink = () => signal.removeEventListener("abort", abort);
		}
		if (revocationSignal) {
			const revoke = () => this.stop(job, "cancelled");
			revocationSignal.addEventListener("abort", revoke, { once: true });
			job.revocation = {
				signal: revocationSignal,
				unlink: () => revocationSignal.removeEventListener("abort", revoke),
			};
		}
		return job;
	}

	private arm(job: Live, duration: number, action: () => void): void {
		clearTimeout(job.timer);
		job.expires = Date.now() + duration;
		job.timer = setTimeout(action, duration);
	}

	private rollback(job: Live): void {
		if (job.status.state !== "reserved" || !this.live.has(job.status.id)) return;
		clearTimeout(job.timer);
		job.unlink?.();
		job.revocation?.unlink();
		job.status.state = "cancelled";
		job.status.launchFailed = true;
		job.status.endedAt = Date.now();
		try {
			job.lease?.release();
		} catch {
			job.status.reason = "cleanup_failed";
		} finally {
			this.publish(job.status);
			this.live.delete(job.status.id);
			this.pump();
		}
	}

	// Idle slots only count for jobs that can actually dispatch. Include earlier batch
	// members in conflict order, whether they will be running or waiting.
	private checkQueue(jobs: readonly Live[]): void {
		if (this.queue.length + jobs.length <= slots) return;
		const earlier = [...this.queue];
		let free = this.free;
		let waiting = earlier.length;
		for (const job of jobs) {
			if (free > 0 && !this.blocked(job, earlier.length, earlier)) free--;
			else if (++waiting > slots) throw new Error("Task queue full");
			earlier.push(job);
		}
	}

	// Keep active claims through cleanup, and never pass an older conflicting waiter.
	private blocked(job: Live, index = this.queue.length, earlier = this.queue): boolean {
		for (const other of this.live.values()) {
			if ((other.lease || other.status.startedAt !== undefined) && conflicts(job.resources, other.resources))
				return true;
		}
		for (let i = 0; i < index; i++) {
			if (conflicts(job.resources, earlier[i].resources)) return true;
		}
		return false;
	}

	private enqueue(...jobs: Live[]): void {
		if (jobs[0].lease) {
			this.dispatch(jobs[0]);
			return;
		}
		let free = this.free;
		const bindings: (() => void)[] = [];
		for (const job of jobs) {
			if (free > 0 && !this.blocked(job)) free--;
			else if (job.bindQueuedProfile) bindings.push(this.prepareBinding(job, job.bindQueuedProfile));
			job.status.state = "queued";
			job.status.queuedAt = Date.now();
			this.queue.push(job);
			this.arm(job, 5 * minute, () => this.stop(job, "timeout"));
			this.publish(job.status);
		}
		for (const bind of bindings) bind();
		this.pump();
	}

	private pump(): void {
		while (!this.closed && this.queue.length && this.free > 0) {
			const index = this.queue.findIndex((job, i) => !this.blocked(job, i));
			if (index < 0) break;
			const [next] = this.queue.splice(index, 1);
			if (next.revocation?.signal.aborted) this.stop(next, "cancelled");
			else if (Date.now() >= next.expires) this.stop(next, "timeout");
			else this.dispatch(next);
		}
		for (const notify of [...this.wake]) notify();
	}

	private dispatch(job: Live): void {
		const { status } = job;
		status.startedAt = Date.now();
		status.state = "running";
		const minutes = status.role === implementation ? 45 : status.role === "visual-critic" ? 5 : 30;
		this.arm(job, minutes * minute, () => this.stop(job, "timeout"));
		this.publish(status);
		void this.run(job);
	}

	private async scope<T>(
		job: Live,
		id: string,
		work: (context: TaskContext) => Promise<T>,
		child?: Child,
		checkAncestor?: () => void,
	): Promise<T> {
		const {
			status,
			controller: { signal },
		} = job;
		const children = new Set<Promise<void>>();
		let open = true;
		let verifiedScout = false;
		const context: TaskContext = {
			id,
			signal,
			deadline: job.expires,
			checkAncestor,
			reviewedHandoff:
				!child && job.implementation?.retry ? this.rejectedTasks.get(status.runId)?.review : undefined,
			splitFailure: child ? undefined : () => splitFailure(job),
			recordImplementationStop: (stop) => {
				if (!open || !job.lease) return;
				// Nested workers may require approval but cannot grant a reviewable retry.
				if ("approval" in stop) job.approvalRequired = true;
				else if (!child && job.implementation) {
					// Only detached work can outlive its parent. Foreground-only hosts have no settlement.
					const run = this.settlement;
					if (stop.repair && status.detached && (!run?.active || run.runId !== status.runId)) return;
					job.rejection = stop;
				}
			},
			reserveImplementation: () => {
				if (!open || signal.aborted || this.closed || job.grouped || child?.role !== "custom_agent")
					throw new Error("Task scope closed");
				this.checkImplementation(status, status.required);
				const lease = this.reserveImplementation?.();
				if (!lease)
					throw new Error("Implementation busy: wait for the active writer reservation to drain, then retry.");
				// As for a direct implementation, hold the lease through final cleanup and delivery to the caller.
				job.lease = lease;
				this.nestedImplementations.add(status);
				return {
					token: lease.transfer(context),
					finish: (accepted) => {
						if (!accepted) job.rejectedHandoff = true;
					},
				};
			},
			async drainChildren() {
				while (children.size) await Promise.all(children);
			},
			finishChild: (failed, { totals, incomplete }, outcome, attestedScout) => {
				if (!open || !child) return;
				verifiedScout =
					attestedScout === true &&
					child.role === "readsubagent" &&
					child.parentId === job.implementationWorker?.id &&
					totals !== undefined;
				child.status = incomplete ? "failed" : outcome;
				child.hasReceipt = totals !== undefined;
				// Replace (never add to) live estimates with inclusive receipts, including shutdown.
				if (totals) child.progress = progress({ ...child.progress, ...totals });
				if (failed || incomplete) child.failed = true;
				if (incomplete) status.accountingIncomplete = true;
			},
			responseStopped: (stop) => {
				if (!open || signal.aborted) return;
				// Publish each interruption once, even for parallel reviewers or a nested scout.
				status.responseStop = {
					...stop,
					workerId: id,
					role: child?.role ?? status.role,
					sequence: this.sequence + 1,
				};
				this.publish(status);
			},
			selectProfile: (model, thinking) => {
				if (!open || signal.aborted || child) return;
				status.model = displayModel(model);
				status.thinking = thinking.slice(0, 32);
				this.publish(status);
			},
			update: (input, calls) => {
				if (!open || signal.aborted) return;
				if (child && calls && status.children.includes(child)) {
					const history = this.previews.get(status) ?? [];
					this.previews.set(status, history);
					// Activity snapshots are cumulative in insertion order. Never resurrect evicted calls.
					for (const item of history) {
						if (item.childId !== child.id) continue;
						const call = calls[item.index];
						if (!call) continue;
						item.call.status = call.status === "running" ? "running" : "done";
						item.call.isError = call.isError === true;
					}
					// Even the shortest serialized preview exceeds 64 bytes. Bound scratch space too.
					const first = child.progress?.calls ?? 0;
					if (calls.length - first > 1024) status.omitted = true;
					for (let index = Math.max(first, calls.length - 1024); index < calls.length; index++) {
						const { name, status, isError } = calls[index];
						history.push({
							childId: child.id,
							index,
							call: {
								id: String(index + 1),
								name: safeTools.has(name) ? name : "tool",
								args: undefined,
								status: status === "running" ? "running" : "done",
								isError: isError === true,
							},
						});
					}
					input = { ...input, calls: calls.length };
				}
				(child ?? status).progress = progress(input);
				this.publish(status);
			},
			child: (role, worker, label) => {
				if (job.grouped && role === implementation)
					throw new Error("Implementation not allowed in foreground groups");
				if (!open || signal.aborted) throw new Error("Task scope closed");
				const node: Child = { id: randomUUID(), parentId: id, role, label, startedAt: Date.now() };
				if (!child && role === implementation && status.role === implementation) {
					// The sole writer lease spans preflight. Consume the review only at actual worker dispatch.
					if (job.implementation?.retry) {
						job.reviewedRequirements = this.rejectedTasks.get(status.runId)?.review?.detachedRequirements;
						this.rejectedTasks.delete(status.runId);
					}
					job.implementationWorker ??= node;
				}
				status.children.push(node);
				status.childCount++;
				status.activeChildren++;
				this.publish(status);
				const outcome = this.scope(job, node.id, worker, node, context.checkAncestor);
				const tracked = outcome
					.then(
						() => {},
						() => {
							node.failed = true;
						},
					)
					.then(() => {
						children.delete(tracked);
						node.endedAt = Date.now();
						status.activeChildren--;
						this.publish(status);
					});
				children.add(tracked);
				return outcome;
			},
		};
		try {
			const value = await work(context);
			if (verifiedScout && child?.status === "completed" && !child.failed && !signal.aborted) job.verifiedScouts++;
			return value;
		} finally {
			open = false;
			await Promise.all(children);
		}
	}

	private async run(job: Live): Promise<void> {
		let result: TaskResult<unknown>;
		let thrown: { error: unknown } | undefined;
		try {
			result = await job.start();
		} catch (error) {
			thrown = { error };
			result = {
				state: "failed",
				// No linked result filter has permitted exception text. Foreground rejects with the original error.
				reason: job.executing ? "target_exception" : "preflight_failed",
				value: null,
				reportLost: job.executing,
			};
		}
		this.finish(job, result, thrown);
	}

	private finish(job: Live, result: TaskResult<unknown>, thrown?: { error: unknown }): void {
		const { status } = job;
		clearTimeout(job.timer);
		job.unlink?.();
		job.revocation?.unlink();
		// A late report may still contain affirmative text and structured fields after revocation.
		if (job.revocation?.signal.aborted) result = { state: "failed", value: null };
		if (!job.stop && Date.now() >= job.expires) job.stop = "timeout";
		status.endedAt = Date.now();
		const possibleEffects = !!job.executing && !result.beforeEffects;
		if (job.rejectedHandoff && result.state === "completed") {
			result = { state: "failed", reason: "handoff_rejected", value: null, reportLost: true };
			thrown = { error: new Error("Nested implementation handoff rejected; inspect artifacts before retrying") };
		}
		try {
			job.lease?.release();
		} catch (error) {
			thrown = { error };
			result = { state: "failed", reason: "cleanup_failed", value: null, reportLost: possibleEffects || undefined };
		}
		try {
			if (status.accountingIncomplete) {
				result = { ...result, state: "failed", reason: "accounting_incomplete" };
				if (thrown) thrown = { error: new Error("accounting incomplete", { cause: thrown.error }) };
			}
			status.state = job.stop === "cancelled" ? "cancelled" : job.stop ? "failed" : result.state;
			// Only reason codes belong in status events; explanations stay in the canonical result.
			const code = result.reason && /^[a-zA-Z0-9_-]{1,64}$/.test(result.reason) ? result.reason : undefined;
			status.reason =
				job.stop === "timeout" && status.startedAt === undefined ? "queue_timeout" : (job.stop ?? code);
			if (status.detached) {
				const { reportLost, beforeEffects, ledgerPrefixMismatch, ...report } = result;
				const rejected = ledgerPrefixMismatch && this.rejectedTasks.get(status.runId);
				if (
					ledgerPrefixMismatch &&
					!reportLost &&
					beforeEffects &&
					!status.childCount &&
					status.state === "failed" &&
					status.reason === "preflight_failed" &&
					this.settlement?.runId === status.runId &&
					rejected?.review?.repair &&
					rejected.taskId === job.implementation?.retry?.taskId
				) {
					const { start, end } = ledgerPrefixMismatch;
					const location = start === end ? `byte ${start}` : `bytes ${start}-${end}`;
					report.value = { retryTaskId: rejected.taskId, ledgerPrefixMismatch: `${location} (zero-based)` };
					// Leave the target intact. Like the rejection, this attempt still needs task_result delivery.
					rejected.review.detachedRequirements = [...rejected.review.detachedRequirements, status.id];
				}
				const includesImplementation = status.role === implementation || this.nestedImplementations.has(status);
				if (includesImplementation && reportLost && status.state !== "cancelled") status.state = "failed";
				let json = canonical(
					job.stop || status.state !== report.state
						? { ...report, state: status.state, reason: status.reason }
						: report,
				);
				if (includesImplementation && (!json || reportLost)) status.reportLost = true;
				// A late native success includes affirmative verification in both text and structured fields.
				// Never retain that report as evidence of a failed or cancelled implementation.
				if (
					json &&
					status.role === implementation &&
					status.state !== "completed" &&
					positiveHandoff(report.value)
				) {
					status.reportLost = true;
					json = JSON.stringify({ state: status.state, reason: status.reason, value: { handoffAccepted: false } });
				}
				if (!json) {
					status.state = "failed";
					status.reason = "result_too_large";
					json = JSON.stringify({
						state: status.state,
						reason: status.reason,
						value: {
							nativeState: result.state,
							handoffAccepted: false,
							reason: result.reason?.slice(0, 256),
							evidencePaths: result.evidencePaths?.slice(0, 32).map((path) => path.slice(0, 512)),
						},
					});
				}
				const value = report.value;
				const acceptedImplementation =
					status.role === implementation &&
					status.required &&
					status.state === "completed" &&
					!status.reportLost &&
					!!value &&
					typeof value === "object" &&
					"gates" in value &&
					accepted(value.gates);
				this.results.set(status.id, { status, json, acceptedImplementation });
			} else {
				// Foreground preflight exceptions also reach run(), but no worker report existed to lose.
				if (result.reportLost && (job.implementationWorker || this.nestedImplementations.has(status)))
					status.reportLost = true;
				this.recent.set(status.id, status);
				if (this.recent.size > slots) this.recent.delete(this.recent.keys().next().value!);
			}
			if (this.nestedImplementations.has(status) && status.state !== "completed") {
				status.possiblePartialEdits = true;
				this.rejectImplementation(status, job, result);
			}
			if (status.role === implementation && status.state !== "completed") {
				status.possiblePartialEdits = status.detached ? possibleEffects : status.startedAt !== undefined;
				// A clean split during a reviewed retry still needs a bound review of the earlier work.
				if (foregroundSplit(status) === "clean_decomposition") {
					const failure = splitFailure(job) ?? (result.reportLost ? "split_report_lost" : undefined);
					if (failure) {
						status.reason = failure;
						result = { ...result, reason: failure };
					} else if (job.implementation?.retry) status.reviewedSplit = true;
				}
				if (foregroundSplit(status) !== "clean_decomposition" || status.reviewedSplit)
					this.rejectImplementation(status, job, result);
			}
			// Resolve only the consumed review chain, never rewrite the rejected reports or their statuses.
			if (
				job.reviewedRequirements?.length &&
				this.settlement?.runId === status.runId &&
				status.state === "completed" &&
				job.implementationWorker?.status === "completed" &&
				!job.implementationWorker.failed &&
				!job.approvalRequired &&
				!result.reportLost &&
				positiveHandoff(result.value)
			) {
				for (const id of job.reviewedRequirements) this.settlement.resolved.add(id);
			}
			this.publish(status);
			if (job.stop && !thrown && result.state === "failed" && result.retainFailureOnStop)
				job.resolve?.({ ...result, state: status.state, reason: status.reason });
			else if (job.stop)
				job.reject?.(
					new Error(status.accountingIncomplete ? `${status.reason}: accounting incomplete` : status.reason),
				);
			else if (thrown) job.reject?.(thrown.error);
			else job.resolve?.(result);
		} finally {
			this.live.delete(status.id);
			this.pump();
		}
	}

	private stop(job: Live, reason: "timeout" | "cancelled"): void {
		if (job.stop || job.status.endedAt !== undefined || !this.live.has(job.status.id)) return;
		if (job.status.state === "reserved") {
			this.rollback(job);
			return;
		}
		job.stop = reason;
		clearTimeout(job.timer);
		if (job.status.state === "queued") {
			const index = this.queue.indexOf(job);
			if (index >= 0) this.queue.splice(index, 1);
			const finish = () => this.finish(job, { state: "failed", value: null });
			if (job.binding) {
				job.status.state = "draining";
				this.publish(job.status);
				job.controller.abort(new Error(reason));
				void job.binding.then(finish, finish);
				this.pump();
			} else finish();
		} else {
			job.status.state = "draining";
			job.status.reason = reason;
			this.publish(job.status);
			job.controller.abort(new Error(reason));
		}
	}

	cancel(id: string): void {
		const job = this.live.get(id);
		if (job) this.stop(job, "cancelled");
		else if (!this.lookup(id)) throw new Error("Task unavailable");
	}

	cancelRun(runId: string): void {
		for (const job of [...this.live.values()]) {
			if (job.status.runId === runId) this.stop(job, "cancelled");
		}
	}

	wait(ids: string[], mode: "any" | "all" = "all", timeout = 30_000, signal?: AbortSignal): Promise<TaskStatus[]> {
		if (
			!ids.length ||
			ids.length > 16 ||
			new Set(ids).size !== ids.length ||
			!Number.isFinite(timeout) ||
			timeout < 0 ||
			timeout > 120_000
		) {
			throw new Error("Invalid task wait");
		}
		const statuses = ids.map((id) => {
			const status = this.lookup(id);
			if (!status) throw new Error("Task unavailable");
			if (status.state === "reserved") throw new Error("Task not committed");
			return status;
		});
		return new Promise((resolve) => {
			const settle = () => {
				clearTimeout(timer);
				this.wake.delete(check);
				signal?.removeEventListener("abort", settle);
				resolve(structuredClone(statuses));
			};
			const check = () => {
				const done = (status: TaskStatus) => status.endedAt !== undefined;
				if (signal?.aborted || (mode === "any" ? statuses.some(done) : statuses.every(done))) settle();
			};
			const timer = setTimeout(settle, timeout);
			this.wake.add(check);
			signal?.addEventListener("abort", settle, { once: true });
			check();
		});
	}

	/** Exceptional parent exit must not wait on other runs or independent optional work. */
	cancelAndDrainRun(runId: string, includeOptional: boolean): Promise<void> {
		const selected = [...this.live.values()].filter(
			({ status }) => status.runId === runId && status.detached && (includeOptional || status.required),
		);
		for (const job of selected) this.stop(job, "cancelled");
		return this.untilIdle(() => selected.some((job) => this.live.has(job.status.id)));
	}

	drain(): Promise<void> {
		return this.untilIdle(() => this.busy);
	}

	private untilIdle(busy: () => boolean): Promise<void> {
		return new Promise((resolve) => {
			const check = () => {
				if (busy()) return;
				this.wake.delete(check);
				resolve();
			};
			this.wake.add(check);
			check();
		});
	}

	private close(): void {
		this.closed = true;
		this.results.clear();
		this.recent.clear();
		this.observers.clear();
		this.issued.clear();
		this.rejectedTasks.clear();
	}

	async shutdown(beforeDiscard?: () => void): Promise<void> {
		this.closed = true;
		for (const job of [...this.live.values()]) this.stop(job, "cancelled");
		await this.drain();
		try {
			beforeDiscard?.();
		} finally {
			this.close();
		}
	}
}
