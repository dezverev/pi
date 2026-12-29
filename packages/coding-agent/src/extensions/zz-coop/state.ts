import { randomBytes, randomUUID } from "node:crypto";

export const LIMITS = Object.freeze({
	members: 16,
	jobs: 128,
	reports: 64,
	hostname: 64,
	description: 500,
	prompt: 8000,
	result: 16000,
	report: 4000,
	heartbeatMs: 20_000,
});

export type JobStatus = "queued" | "running" | "rejected" | "completed" | "failed" | "cancelled";

export interface Outcome {
	status: "completed" | "failed" | "cancelled";
	result: string;
}

export interface JobActivity {
	phase: "waiting" | "model" | "tool";
	turns: number;
	toolCalls: number;
	activeTools: number;
	events: number;
	lastTool?: string;
}

export interface ProgressUpdate {
	jobId: string;
	activity: JobActivity;
}

export function initialActivity(): JobActivity {
	return { phase: "waiting", turns: 0, toolCalls: 0, activeTools: 0, events: 0 };
}

export const TOOL_IDENTIFIER = /^[A-Za-z0-9_.-]{1,64}$/;

function counter(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function validActivity(value: unknown): value is JobActivity {
	if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
	const { phase, turns, toolCalls, activeTools, events, lastTool } = value as Record<string, unknown>;
	if (!counter(turns) || !counter(toolCalls) || !counter(activeTools) || !counter(events)) return false;
	if (lastTool !== undefined && (!toolCalls || typeof lastTool !== "string" || !TOOL_IDENTIFIER.test(lastTool)))
		return false;
	if (phase === "waiting") return turns === 0 && toolCalls === 0 && activeTools === 0 && events === 0;
	if (!events || activeTools > toolCalls) return false;
	return phase === (activeTools > 0 ? "tool" : "model");
}

export interface Job {
	id: string;
	memberId: string;
	memberName: string;
	prompt: string;
	status: JobStatus;
	requestedAt: number;
	updatedAt: number;
	result?: string;
	progress?: JobActivity & { lastActivityAt: number };
}

export interface WorkerView {
	id: string;
	name: string;
	description: string;
	joinedAt: number;
	lastSeen: number;
	online: boolean;
}

export interface Snapshot {
	members: WorkerView[];
	jobs: Job[];
	reports: Array<{ text: string; at: number }>;
}

interface WorkerRecord extends Omit<WorkerView, "online"> {
	token: string;
}

const CONTROL_CHARACTERS = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g;
const MACHINE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const IDENTIFIER_MAX = 128;

export class CoopError extends Error {
	readonly status: number;

	constructor(status: number, message: string) {
		super(message);
		this.name = "CoopError";
		this.status = status;
	}
}

export class CoopState {
	private readonly clock: () => number;
	private readonly workers = new Map<string, WorkerRecord>();
	private readonly workersByToken = new Map<string, WorkerRecord>();
	private readonly jobs = new Map<string, Job>();
	private readonly reportHistory: Array<{ text: string; at: number }> = [];

	constructor(clock: () => number = Date.now) {
		this.clock = clock;
	}

	join(hostname: string, description: string): { id: string; name: string; token: string } {
		if (this.workers.size >= LIMITS.members) {
			throw new CoopError(409, "worker roster is full");
		}
		const cleanHostname = this.hostname(hostname);
		const cleanDescription = this.text("description", description, LIMITS.description);
		const at = this.now();
		const id = randomUUID();
		const token = randomBytes(32).toString("hex");
		const worker: WorkerRecord = {
			id,
			name: this.uniqueName(cleanHostname),
			description: cleanDescription,
			joinedAt: at,
			lastSeen: at,
			token,
		};
		this.workers.set(id, worker);
		this.workersByToken.set(token, worker);
		return { id, name: worker.name, token };
	}

	snapshot(): Snapshot {
		const now = this.now();
		return {
			members: [...this.workers.values()].map((worker) => this.workerView(worker, now)),
			jobs: [...this.jobs.values()].map((job) => this.copyJob(job)),
			reports: this.reportHistory.map((report) => ({ ...report })),
		};
	}

	assertWorker(token: string): void {
		this.authenticate(token);
	}

	poll(token: string, progress?: unknown): { jobs: Job[]; reports: Array<{ text: string; at: number }> } {
		const worker = this.authenticate(token);
		const at = this.now();
		if (progress !== undefined) {
			if (typeof progress !== "object" || progress === null || Array.isArray(progress)) {
				throw new CoopError(400, "progress is invalid");
			}
			const { jobId, activity } = progress as Partial<ProgressUpdate>;
			if (typeof jobId !== "string" || !validActivity(activity)) throw new CoopError(400, "progress is invalid");
			const job = this.ownedJob(worker, jobId);
			if (job.status !== "running" || !job.progress) throw new CoopError(409, "job is not running");
			job.updatedAt = Math.max(job.updatedAt, at);
			if (activity.events > job.progress.events) {
				const { phase, turns, toolCalls, activeTools, events, lastTool } = activity;
				job.progress = { phase, turns, toolCalls, activeTools, events, lastActivityAt: job.updatedAt };
				if (lastTool !== undefined) job.progress.lastTool = lastTool;
			}
		}
		worker.lastSeen = at;
		return {
			jobs: [...this.jobs.values()]
				.filter((job) => job.memberId === worker.id && (job.status === "queued" || job.status === "running"))
				.map((job) => this.copyJob(job)),
			reports: this.reportHistory.map((report) => ({ ...report })),
		};
	}

	leave(token: string): void {
		const worker = this.authenticate(token);
		const at = this.now();
		for (const job of this.jobs.values()) {
			if (job.memberId === worker.id && (job.status === "queued" || job.status === "running")) {
				job.status = "cancelled";
				job.result = undefined;
				delete job.progress;
				job.updatedAt = at;
			}
		}
		this.workersByToken.delete(worker.token);
		this.workers.delete(worker.id);
	}

	delegate(memberId: string, prompt: string): Job {
		const cleanMemberId = this.identifier("member id", memberId);
		const cleanPrompt = this.text("prompt", prompt, LIMITS.prompt).trim();
		const worker = this.workers.get(cleanMemberId);
		if (!worker) throw new CoopError(404, "worker not found");
		const at = this.now();
		if (!this.online(worker, at)) throw new CoopError(409, "worker is offline");
		if (this.jobs.size >= LIMITS.jobs) throw new CoopError(409, "job capacity is full");
		const job: Job = {
			id: randomUUID(),
			memberId: worker.id,
			memberName: worker.name,
			prompt: cleanPrompt,
			status: "queued",
			requestedAt: at,
			updatedAt: at,
		};
		this.jobs.set(job.id, job);
		return this.copyJob(job);
	}

	getJob(jobId: string): Job {
		const job = this.jobs.get(this.identifier("job id", jobId));
		if (!job) throw new CoopError(404, "job not found");
		return this.copyJob(job);
	}

	publish(text: string): { text: string; at: number } {
		const report = { text: this.text("report", text, LIMITS.report), at: this.now() };
		this.reportHistory.push(report);
		if (this.reportHistory.length > LIMITS.reports) this.reportHistory.shift();
		return { ...report };
	}

	cancel(jobId: string): Job {
		const job = this.getStoredJob(jobId);
		if (job.status === "cancelled") return this.copyJob(job);
		if (job.status !== "queued") throw new CoopError(409, "only queued jobs can be cancelled");
		job.status = "cancelled";
		job.updatedAt = this.now();
		return this.copyJob(job);
	}

	start(token: string, jobId: string): Job {
		const worker = this.authenticate(token);
		const job = this.ownedJob(worker, jobId);
		if (job.status === "running") return this.copyJob(job);
		if (job.status !== "queued") throw new CoopError(409, "job cannot be started");
		for (const other of this.jobs.values()) {
			if (other.memberId === worker.id && other.id !== job.id && other.status === "running") {
				throw new CoopError(409, "worker already has a running job");
			}
		}
		job.status = "running";
		job.updatedAt = this.now();
		job.progress = { ...initialActivity(), lastActivityAt: job.updatedAt };
		return this.copyJob(job);
	}

	reject(token: string, jobId: string): Job {
		const worker = this.authenticate(token);
		const job = this.ownedJob(worker, jobId);
		if (job.status === "rejected") return this.copyJob(job);
		if (job.status !== "queued") throw new CoopError(409, "only queued jobs can be rejected");
		job.status = "rejected";
		job.updatedAt = this.now();
		return this.copyJob(job);
	}

	finish(token: string, jobId: string, outcome: Outcome): Job {
		const worker = this.authenticate(token);
		const job = this.ownedJob(worker, jobId);
		const cleanOutcome = this.outcome(outcome);
		if (job.status === cleanOutcome.status) {
			if (job.result === cleanOutcome.result) return this.copyJob(job);
			throw new CoopError(409, "terminal job retry differs from its result");
		}
		if (job.status !== "running") throw new CoopError(409, "only running jobs can finish");
		job.status = cleanOutcome.status;
		delete job.progress;
		job.result = cleanOutcome.result;
		job.updatedAt = this.now();
		return this.copyJob(job);
	}

	private authenticate(token: string): WorkerRecord {
		if (typeof token !== "string" || token.length !== 64) {
			throw new CoopError(401, "invalid worker credential");
		}
		const worker = this.workersByToken.get(token);
		if (!worker) throw new CoopError(401, "invalid worker credential");
		return worker;
	}

	private ownedJob(worker: WorkerRecord, jobId: string): Job {
		const job = this.getStoredJob(jobId);
		if (job.memberId !== worker.id) throw new CoopError(404, "job not found");
		return job;
	}

	private getStoredJob(jobId: string): Job {
		const job = this.jobs.get(this.identifier("job id", jobId));
		if (!job) throw new CoopError(404, "job not found");
		return job;
	}

	private uniqueName(hostname: string): string {
		const names = new Set([...this.workers.values()].map((worker) => worker.name.toLowerCase()));
		if (!names.has(hostname.toLowerCase())) return hostname;
		for (let suffix = 2; ; suffix += 1) {
			const tail = `-${suffix}`;
			const candidate = `${hostname.slice(0, LIMITS.hostname - tail.length)}${tail}`;
			if (!names.has(candidate.toLowerCase())) return candidate;
		}
	}

	private hostname(value: unknown): string {
		if (typeof value !== "string") throw new CoopError(400, "hostname must be a string");
		if (value.length === 0 || value.length > LIMITS.hostname || !MACHINE_NAME.test(value)) {
			throw new CoopError(400, "hostname is invalid");
		}
		return value;
	}

	private identifier(label: string, value: unknown): string {
		if (typeof value !== "string" || value.length === 0 || value.length > IDENTIFIER_MAX) {
			throw new CoopError(400, `${label} is invalid`);
		}
		return value;
	}

	private text(label: string, value: unknown, maximum: number): string {
		if (typeof value !== "string") throw new CoopError(400, `${label} must be a string`);
		const sanitized = value.replace(CONTROL_CHARACTERS, " ");
		if (!sanitized.trim() || sanitized.length > maximum) {
			throw new CoopError(400, `${label} length is invalid`);
		}
		return sanitized;
	}

	private outcome(value: unknown): Outcome {
		if (typeof value !== "object" || value === null) throw new CoopError(400, "outcome is invalid");
		const candidate = value as { status?: unknown; result?: unknown };
		if (candidate.status !== "completed" && candidate.status !== "failed" && candidate.status !== "cancelled") {
			throw new CoopError(400, "outcome status is invalid");
		}
		return {
			status: candidate.status,
			result: this.text("result", candidate.result, LIMITS.result),
		};
	}

	private online(worker: WorkerRecord, now: number): boolean {
		return now - worker.lastSeen <= LIMITS.heartbeatMs;
	}

	private workerView(worker: WorkerRecord, now: number): WorkerView {
		return {
			id: worker.id,
			name: worker.name,
			description: worker.description,
			joinedAt: worker.joinedAt,
			lastSeen: worker.lastSeen,
			online: this.online(worker, now),
		};
	}

	private copyJob(job: Job): Job {
		return job.progress ? { ...job, progress: { ...job.progress } } : { ...job };
	}

	private now(): number {
		return Number(this.clock());
	}
}
