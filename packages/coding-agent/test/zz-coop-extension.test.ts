import { setTimeout as delay } from "node:timers/promises";
import { expect, onTestFinished, test, vi } from "vitest";
import type {
	ExtensionAPI,
	ExtensionCommandContext,
	ExtensionUIContext,
	ToolDefinition,
} from "../src/core/extensions/types.ts";
import { createCoopExtension } from "../src/extensions/zz-coop/index.ts";
import { CoopError, CoopState, type Job } from "../src/extensions/zz-coop/state.ts";

interface Notification {
	text: string;
	severity?: string;
}

interface CommandDefinition {
	handler(args: string, ctx: ExtensionCommandContext): Promise<void> | void;
}

type TurnRunner = (prompt: string, pi: SimulatedPi, signal: AbortSignal) => Promise<string | undefined>;
type Hook = (event: unknown, ctx: unknown) => unknown;

interface SimulatedOptions {
	activeTools?: string[];
	runner?: TurnRunner;
	pollMs?: number;
	hostCheckMs?: number;
}

class SimulatedPi {
	readonly notifications: Notification[] = [];
	readonly submitted: Array<{ customType: string; content: string; details: unknown }> = [];
	readonly statuses: Array<string | undefined> = [];
	readonly custom = vi.fn(async () => undefined);
	readonly setActiveTools = vi.fn((names: string[]) => {
		this.activeTools = [...names];
	});
	readonly prompts: string[] = [];
	readonly aborts = vi.fn();
	private readonly hooks = new Map<string, Set<Hook>>();
	private readonly tools = new Map<string, ToolDefinition>();
	private readonly commands = new Map<string, CommandDefinition>();
	private activeTools: string[];
	private busy = false;
	private pendingMessages = false;
	private admitted = true;
	private mode: "tui" | "rpc" | "print" = "tui";
	private currentTurn = Promise.resolve();
	private readonly runner: TurnRunner;
	private readonly ctx: ExtensionCommandContext;

	constructor(options: SimulatedOptions = {}) {
		this.activeTools = [...(options.activeTools ?? ["read", "edit"])];
		this.runner = options.runner ?? (async () => "private test result");
		const ui = {
			custom: this.custom,
			notify: (text: string, severity?: string) => {
				this.notifications.push({ text, severity });
			},
			setStatus: (_name: string, value?: string) => {
				this.statuses.push(value);
			},
		} as unknown as ExtensionUIContext;
		this.ctx = {
			ui,
			mode: this.mode,
			hasUI: true,
			cwd: process.cwd(),
			model: { id: "simulated-model" },
			isIdle: () => !this.busy,
			isProjectTrusted: () => false,
			signal: undefined,
			abort: this.abort,
			hasPendingMessages: () => this.pendingMessages,
			waitForIdle: () => this.currentTurn,
			tryRunIdleMessage: this.tryRunIdleMessage.bind(this),
		} as unknown as ExtensionCommandContext;
	}

	async load(options: SimulatedOptions = {}): Promise<this> {
		const extension = createCoopExtension(options.pollMs ?? 10, options.hostCheckMs ?? 10);
		await extension(this.api());
		return this;
	}

	async emit(eventName: string, event: unknown = { type: eventName }): Promise<void> {
		for (const handler of [...(this.hooks.get(eventName) ?? [])]) {
			await handler(event, this.ctx);
		}
	}

	hookCount(event: string): number {
		return this.hooks.get(event)?.size ?? 0;
	}

	async command(args: string): Promise<void> {
		const command = this.commands.get("zz-coop");
		if (!command) throw new Error("zz-coop command was not registered");
		await command.handler(args, this.ctx);
	}

	async tool(action: string, args: Record<string, unknown> = {}): Promise<unknown> {
		const definition = this.tools.get("zz_coop");
		if (!definition) throw new Error("zz_coop tool was not registered");
		const result = await definition.execute(
			"test-call",
			{ action, ...args } as never,
			undefined,
			undefined,
			this.ctx as never,
		);
		const text = result.content[0];
		if (text?.type !== "text") throw new Error("zz_coop tool returned no text content");
		return JSON.parse(text.text);
	}

	toolIsInactive(): boolean {
		return !this.activeTools.includes("zz_coop");
	}

	getActiveTools(): string[] {
		return [...this.activeTools];
	}

	getRegisteredTool(): ToolDefinition {
		const tool = this.tools.get("zz_coop");
		if (!tool) throw new Error("zz_coop tool was not registered");
		return tool;
	}

	setPending(value: boolean): void {
		this.pendingMessages = value;
	}

	setAdmission(value: boolean): void {
		this.admitted = value;
	}

	setMode(value: "tui" | "rpc" | "print"): void {
		this.mode = value;
		this.ctx.mode = value;
	}

	lastNotification(): string {
		return this.notifications.at(-1)?.text ?? "";
	}

	startLocalTurn(text: string): Promise<void> {
		if (this.busy) throw new Error("local turn started while simulated Pi was busy");
		this.busy = true;
		const controller = new AbortController();
		this.currentTurn = (async () => {
			await this.emit("message_start", {
				type: "message_start",
				message: { role: "user", content: text },
			});
			try {
				const result = await this.runner(text, this, controller.signal);
				if (result !== undefined) {
					await this.emit("message_end", {
						type: "message_end",
						message: {
							role: "assistant",
							stopReason: "stop",
							content: [{ type: "text", text: result }],
						},
					});
				}
			} finally {
				this.busy = false;
				await this.emit("agent_settled", { type: "agent_settled", aborted: controller.signal.aborted });
			}
		})();
		return this.currentTurn;
	}

	async sessionStart(): Promise<void> {
		await this.emit("session_start", { type: "session_start", reason: "startup" });
	}

	async stopSession(): Promise<void> {
		await this.emit("session_shutdown", { type: "session_shutdown", reason: "reload" });
	}

	private api(): ExtensionAPI {
		return {
			on: (event: string, handler: Hook) => {
				let handlers = this.hooks.get(event);
				if (!handlers) {
					handlers = new Set();
					this.hooks.set(event, handlers);
				}
				handlers.add(handler);
				return () => handlers?.delete(handler);
			},
			registerTool: (definition: ToolDefinition) => this.tools.set(definition.name, definition),
			registerCommand: (name: string, definition: CommandDefinition) => this.commands.set(name, definition),
			getActiveTools: () => [...this.activeTools],
			setActiveTools: this.setActiveTools,
			sendMessage: () => {
				throw new Error("zz-coop must use the guarded command-context turn API");
			},
		} as unknown as ExtensionAPI;
	}

	private readonly abort = () => {
		this.aborts();
	};

	private async tryRunIdleMessage(
		message: { customType: string; content: string | string[]; display: boolean; details?: unknown },
		signal?: AbortSignal,
	): Promise<boolean> {
		signal?.throwIfAborted();
		if (this.busy || this.pendingMessages || !this.admitted) return false;
		this.busy = true;
		const text = typeof message.content === "string" ? message.content : message.content.join("\n");
		this.submitted.push({ customType: message.customType, content: text, details: message.details });
		this.prompts.push(text);
		const runSignal = signal ?? new AbortController().signal;
		this.currentTurn = (async () => {
			await this.emit("message_start", {
				type: "message_start",
				message: {
					role: "custom",
					customType: message.customType,
					display: message.display,
					details: message.details,
					content: text,
				},
			});
			let aborted = false;
			try {
				const result = await this.runner(text.split("\n\n").slice(1).join("\n\n") || text, this, runSignal);
				if (result !== undefined) {
					await this.emit("message_end", {
						type: "message_end",
						message: {
							role: "assistant",
							stopReason: "stop",
							content: [{ type: "text", text: result }],
						},
					});
				}
			} catch (error) {
				aborted = runSignal.aborted || (error instanceof Error && error.name === "AbortError");
			} finally {
				this.busy = false;
				await this.emit("agent_settled", { type: "agent_settled", aborted });
			}
		})();
		await this.currentTurn;
		return true;
	}
}

async function simulated(options: SimulatedOptions = {}): Promise<SimulatedPi> {
	const pi = await new SimulatedPi(options).load(options);
	onTestFinished(() => pi.stopSession());
	return pi;
}

async function startPair(
	host: SimulatedPi,
	worker: SimulatedPi,
	description = "joined worker",
): Promise<{ address: string; member: { id: string; name: string; description: string } }> {
	await host.command("host 127.0.0.1 0");
	const address = /Join: \/zz-coop join (127\.0\.0\.1:\d+) <description>/.exec(host.lastNotification())?.[1];
	if (!address) throw new Error(`host did not publish a join address: ${host.lastNotification()}`);
	await worker.command(`join ${address} ${description}`);
	const members = (await host.tool("members")) as Array<{ id: string; name: string; description: string }>;
	const member = members.find((candidate) => candidate.description === description);
	if (!member) throw new Error("worker did not join the host roster");
	return { address, member };
}

async function until(check: () => boolean | Promise<boolean>, description = "zz-coop condition"): Promise<void> {
	for (let attempt = 0; attempt < 300; attempt += 1) {
		if (await check()) return;
		await delay(10);
	}
	throw new Error(`Timed out waiting for ${description}`);
}

async function jobStatus(host: SimulatedPi, jobId: string): Promise<Job> {
	return (await host.tool("get", { jobId })) as Job;
}

test("startup is idle, cleans stale tool activation, and keeps host-only controls closed", async () => {
	vi.useFakeTimers();
	const pi = await simulated({ activeTools: ["read", "edit", "zz_coop"] });
	try {
		expect(pi.getRegisteredTool().defaultActive).toBe(false);
		await pi.sessionStart();
		expect(pi.getActiveTools()).toEqual(["read", "edit"]);
		expect(vi.getTimerCount()).toBe(0);
		await expect(pi.tool("members")).rejects.toThrow(/not hosting/i);
		await pi.command("status");
		expect(pi.lastNotification()).toContain("No active zz-coop session");
		await pi.command("help");
		expect(pi.lastNotification()).toContain("host [local-ipv4] [port]");
		pi.setMode("rpc");
		await pi.command("host 127.0.0.1 0");
		expect(pi.lastNotification()).toContain("not RPC");
		await expect(pi.tool("members")).rejects.toThrow(/not hosting/i);
	} finally {
		vi.useRealTimers();
	}
});

test("one host delegates privately to multiple joined clients through all host controls", async () => {
	const host = await simulated();
	host.setPending(true);
	const frontend = await simulated({
		runner: async (prompt) => `frontend result: ${prompt}`,
	});
	const backend = await simulated({
		runner: async (prompt) => `backend result: ${prompt}`,
	});
	const frontendJoin = await startPair(host, frontend, "frontend worker");
	await backend.command(`join ${frontendJoin.address} backend worker`);
	const members = (await host.tool("members")) as Array<{ id: string; name: string; description: string }>;
	const backendMember = members.find((member) => member.description === "backend worker");
	expect(backendMember).toBeDefined();
	expect(host.getActiveTools()).toEqual(expect.arrayContaining(["read", "edit", "zz_coop"]));
	expect(host.lastNotification()).toContain("Anyone who can reach this address can join");
	expect(host.lastNotification()).not.toMatch(/invite|password:|fingerprint:|[a-f0-9]{64}/i);

	const byCapability = (await host.tool("delegate", {
		memberId: frontendJoin.member.id,
		text: "Inspect the frontend fixture.",
	})) as { id: string };
	const byCapabilityOther = (await host.tool("delegate", {
		memberId: backendMember!.id,
		text: "Inspect the backend fixture.",
	})) as { id: string };
	const frontendResult = (await host.tool("get", { jobId: byCapability.id, waitSeconds: 5 })) as {
		status: string;
		result: string;
	};
	const backendResult = (await host.tool("get", { jobId: byCapabilityOther.id, waitSeconds: 5 })) as {
		status: string;
		result: string;
	};
	expect(frontendResult).toMatchObject({
		status: "completed",
		result: "frontend result: Inspect the frontend fixture.",
	});
	expect(backendResult).toMatchObject({ status: "completed", result: "backend result: Inspect the backend fixture." });
	await expect(frontend.tool("delegate", { memberId: backendMember!.id, text: "drive the peer" })).rejects.toThrow(
		/not hosting/i,
	);

	frontend.setPending(true);
	await host.command(`delegate ${frontendJoin.member.id} Slash queued task`);
	const slashJobId = /Queued ([0-9a-f-]+) for/.exec(host.lastNotification())?.[1];
	if (!slashJobId) throw new Error(`slash delegate did not report a job: ${host.lastNotification()}`);
	await host.command(`cancel ${slashJobId}`);
	expect(await jobStatus(host, slashJobId)).toMatchObject({ status: "cancelled" });
	const toolCancelled = (await host.tool("delegate", {
		memberId: frontendJoin.member.id,
		text: "Tool queued task",
	})) as { id: string };
	await host.tool("cancel", { jobId: toolCancelled.id });
	expect(await jobStatus(host, toolCancelled.id)).toMatchObject({ status: "cancelled" });
	frontend.setPending(false);

	await frontend.command("status");
	expect(frontend.lastNotification()).toContain("Joined as");
	await frontend.command("jobs");
	await frontend.command("report");
	expect(frontend.lastNotification()).toBe("No shared reports yet.");
	await host.tool("publish", { text: "Host-curated report" });
	await until(async () => {
		await frontend.command("report");
		return frontend.lastNotification().includes("Host-curated report");
	}, "published report delivery");
	expect(frontend.lastNotification()).not.toContain("frontend result");

	await host.command("status");
	expect(host.lastNotification()).toContain(frontendJoin.address);
	await host.command("dashboard");
	expect(host.lastNotification()).toContain("Password (host only)");
	await host.command("members");
	expect(host.lastNotification()).toContain("frontend worker");
	await host.command("jobs");
	expect(host.lastNotification()).toContain(byCapability.id);
	await host.command(`result ${byCapability.id}`);
	expect(host.lastNotification()).toContain("frontend result");
	await host.command("overlay");
	expect(host.custom).toHaveBeenCalledTimes(1);
	await host.command("publish Command report");
	await host.command("report");
	expect(host.lastNotification()).toContain("Command report");
	await frontend.command("overlay");

	const prompt = { systemPromptOptions: { sections: {} as Record<string, string> } };
	await host.emit("before_agent_start", prompt);
	expect(prompt.systemPromptOptions.sections.zz_coop).toContain("cross-repository or cross-machine");
	const workerPrompt = { systemPromptOptions: { sections: {} as Record<string, string> } };
	await frontend.emit("before_agent_start", workerPrompt);
	expect(workerPrompt.systemPromptOptions.sections.zz_coop).toBeUndefined();

	await frontend.command("stop");
	expect((await host.tool("members")) as unknown[]).toHaveLength(1);
	await host.command("stop");
	expect(host.toolIsInactive()).toBe(true);
	expect(host.getActiveTools()).toEqual(["read", "edit"]);
});

test("idle host retries failed review and does not repeat handled worker replies", async () => {
	const wakes: string[] = [];
	let attempts = 0;
	const host = await simulated({
		runner: async (prompt) => {
			wakes.push(prompt);
			attempts += 1;
			if (attempts === 1) throw new Error("provider failed once");
			return "reviewed private replies";
		},
		hostCheckMs: 10,
	});
	host.setPending(true);
	const worker = await simulated({ runner: async (prompt) => `private ${prompt}` });
	const { member } = await startPair(host, worker);
	const jobs = await Promise.all([
		host.tool("delegate", { memberId: member.id, text: "one" }),
		host.tool("delegate", { memberId: member.id, text: "two" }),
		host.tool("delegate", { memberId: member.id, text: "three" }),
	]);
	const ids = jobs.map((job) => (job as { id: string }).id);
	await until(async () => {
		const list = (await host.tool("jobs")) as Array<{ id: string; status: string }>;
		return ids.every((id) => list.some((job) => job.id === id && job.status === "completed"));
	}, "worker jobs to complete");
	host.setPending(false);
	await until(() => wakes.length === 2, "host reply review retry");
	await delay(80);
	expect(wakes).toHaveLength(2);
	for (const prompt of wakes) {
		expect(prompt).toContain('"result":"private one"');
		expect(prompt).toContain('"result":"private two"');
		expect(prompt).toContain('"result":"private three"');
	}
	expect(await host.tool("report")).toEqual([]);
});

test("joined activity reaches jobs and get only for the held task via regular polls", async () => {
	const poll = vi.spyOn(CoopState.prototype, "poll");
	onTestFinished(() => poll.mockRestore());
	const host = await simulated();
	const release = Promise.withResolvers<void>();
	const worker = await simulated({
		runner: async () => {
			await release.promise;
			return "assigned answer";
		},
	});
	const { member } = await startPair(host, worker);
	worker.setAdmission(false);
	const { id } = (await host.tool("delegate", { memberId: member.id, text: "held" })) as Job;
	const get = () => jobStatus(host, id);
	const assistant = { message: { role: "assistant", content: "private reasoning" } };
	const first = { toolCallId: "private-id", toolName: "read", args: { path: "private/path" } };
	const second = { toolCallId: "other", toolName: "private/path" };
	try {
		await until(async () => (await get()).status === "running");
		const claim = await get();
		await until(async () => (await get()).updatedAt > claim.updatedAt, "waiting heartbeat");
		expect((await get()).progress).toEqual({
			phase: "waiting",
			turns: 0,
			toolCalls: 0,
			activeTools: 0,
			events: 0,
			lastActivityAt: claim.progress?.lastActivityAt,
		});
		worker.setAdmission(true);
		await until(async () => (await get()).progress?.phase === "model", "task marker");
		const model = await get();
		expect(model.progress).toMatchObject({ turns: 0, events: 1 });
		await worker.emit("message_start", assistant);
		await worker.emit("message_update", assistant);
		await worker.emit("message_update", { message: { role: "user" } });
		await worker.emit("tool_execution_start", first);
		await until(async () => (await get()).progress?.activeTools === 1);
		const tool = await get();
		expect(tool.progress).toMatchObject({ phase: "tool", turns: 1, events: 4, lastTool: "read" });
		expect(tool.progress?.lastActivityAt).toBeGreaterThan(model.updatedAt);
		await worker.emit("tool_execution_update", { ...first, partialResult: "private output" });
		await until(async () => (await get()).progress?.events === 5, "streaming tool progress");
		await worker.emit("tool_execution_start", second);
		await until(async () => (await get()).progress?.activeTools === 2);
		const jobs = await host.tool("jobs");
		expect(jobs).toMatchObject([{ id, progress: (await get()).progress }]);
		expect((await get()).progress).toEqual({
			phase: "tool",
			turns: 1,
			toolCalls: 2,
			activeTools: 2,
			events: 6,
			lastActivityAt: expect.any(Number),
		});
		await worker.emit("tool_execution_end", { ...first, result: "private output" });
		await worker.emit("tool_execution_end", first);
		await until(async () => (await get()).progress?.activeTools === 1);
		expect((await get()).progress?.phase).toBe("tool");
		await worker.emit("tool_execution_end", second);
		await worker.emit("message_start", assistant);
		await until(async () => (await get()).progress?.turns === 2);
		const idle = await get();
		expect(idle.progress).toMatchObject({ phase: "model", activeTools: 0, events: 9 });
		await until(async () => (await get()).updatedAt > idle.updatedAt);
		expect((await get()).progress).toEqual(idle.progress);

		const unnamed = { toolCallId: "", toolName: "read" };
		await worker.emit("tool_execution_start", unnamed);
		await worker.emit("tool_execution_start", unnamed);
		await until(async () => (await get()).progress?.activeTools === 2);
		await worker.emit("tool_execution_end", unnamed);
		await worker.emit("tool_execution_update", unnamed);
		await until(async () => (await get()).progress?.events === 13);
		expect((await get()).progress).toMatchObject({ phase: "tool", activeTools: 1 });
		await worker.emit("tool_execution_end", unnamed);
		await until(async () => (await get()).progress?.activeTools === 0);
		expect(host.submitted).toEqual([]);
		expect(JSON.stringify([jobs, idle, poll.mock.calls.map(([, update]) => update)])).not.toContain("private");
	} finally {
		release.resolve();
	}
	await until(async () => (await get()).status === "completed");
	expect((await get()).progress).toBeUndefined();
	expect(await host.tool("jobs")).toEqual([expect.not.objectContaining({ progress: expect.anything() })]);
	for (const event of ["message_update", "tool_execution_start", "tool_execution_update", "tool_execution_end"]) {
		expect(worker.hookCount(event)).toBe(0);
	}
	await until(() => poll.mock.calls.at(-1)?.[1] === undefined, "plain poll after completion");
});

test("a claimed job retries false idle admission without rerunning the task", async () => {
	let runs = 0;
	const host = await simulated();
	const worker = await simulated({
		runner: async (prompt) => {
			runs += 1;
			return `only run: ${prompt}`;
		},
		pollMs: 10,
	});
	const { member } = await startPair(host, worker);
	worker.setAdmission(false);
	const job = (await host.tool("delegate", { memberId: member.id, text: "Claim before admission" })) as { id: string };
	await until(async () => (await jobStatus(host, job.id)).status === "running", "job claim before admission");
	expect(runs).toBe(0);
	worker.setAdmission(true);
	await until(async () => (await jobStatus(host, job.id)).status === "completed", "admitted job completion");
	await delay(60);
	expect(runs).toBe(1);
	const result = await jobStatus(host, job.id);
	expect(result.result).toBe("only run: Claim before admission");
});

test("transient result delivery retries without rerunning the delegated turn", async () => {
	const finish = vi.spyOn(CoopState.prototype, "finish").mockImplementationOnce(() => {
		throw new CoopError(503, "transient delivery failure");
	});
	onTestFinished(() => finish.mockRestore());
	let runs = 0;
	const host = await simulated();
	host.setPending(true);
	const worker = await simulated({
		runner: async () => {
			runs += 1;
			return "delivered once";
		},
	});
	const { member } = await startPair(host, worker);
	const job = (await host.tool("delegate", { memberId: member.id, text: "Run exactly once" })) as { id: string };
	const result = await host.tool("get", { jobId: job.id, waitSeconds: 5 });
	expect(result).toMatchObject({ status: "completed", result: "delivered once" });
	expect(runs).toBe(1);
	expect(finish).toHaveBeenCalledTimes(2);
});

test("superseding local input cannot leak an unrelated answer", async () => {
	const host = await simulated();
	let worker!: SimulatedPi;
	worker = await simulated({
		runner: async () => {
			await worker.emit("message_start", {
				type: "message_start",
				message: { role: "user", content: "unrelated local question" },
			});
			return "private answer to the local user";
		},
	});
	const { member } = await startPair(host, worker);
	const job = (await host.tool("delegate", { memberId: member.id, text: "Reply to this ping" })) as { id: string };
	const result = await host.tool("get", { jobId: job.id, waitSeconds: 5 });
	expect(result).toMatchObject({
		status: "failed",
		result: "The joined Pi session did not produce a final reply for this job.",
	});
	expect(JSON.stringify(result)).not.toContain("private answer");
	expect(worker.notifications.some(({ text }) => text.includes("no final reply"))).toBe(true);
});

test("cancel survives a lost claim response", async () => {
	const host = await simulated();
	const worker = await simulated();
	const { member } = await startPair(host, worker);
	const start = CoopState.prototype.start;
	const lost = vi.spyOn(CoopState.prototype, "start").mockImplementationOnce(function (this: CoopState, token, id) {
		start.call(this, token, id);
		void worker.command("cancel");
		throw new CoopError(503, "lost acknowledgment");
	});
	onTestFinished(() => lost.mockRestore());
	const job = (await host.tool("delegate", { memberId: member.id, text: "never run" })) as { id: string };
	await until(async () => (await jobStatus(host, job.id)).status === "cancelled");
	expect(worker.submitted).toEqual([]);
});

test("restoring a tree loadout follows the current role; a prior turn cannot publish to a replacement host", async () => {
	const busy = Promise.withResolvers<void>();
	const host = await simulated({
		runner: async () => {
			await busy.promise;
			return "done";
		},
	});
	await host.command("host 127.0.0.1 0");
	host.setActiveTools(["read"]);
	await host.emit("session_tree");
	expect(host.getActiveTools()).toEqual(["read", "zz_coop"]);
	const prior = host.startLocalTurn("previous host");
	try {
		await host.command("stop");
		await host.command("host 127.0.0.1 0");
		await expect(host.tool("publish", { text: "private" })).rejects.toThrow(/host changed/);
	} finally {
		busy.resolve();
		await prior;
	}
	await host.emit("before_agent_start", { systemPromptOptions: { sections: {} } });
	expect(await host.tool("report")).toEqual([]);
	await host.command("stop");
	host.setActiveTools(["read", "zz_coop"]);
	await host.emit("session_tree");
	expect(host.getActiveTools()).toEqual(["read"]);
});

test.each([false, true])(
	"a worker follow-up retains answer and cancellation ownership (custom: %s)",
	async (custom) => {
		const host = await simulated();
		const local = Promise.withResolvers<void>();
		let localSignal: AbortSignal | undefined;
		const worker = await simulated({
			runner: async (_prompt, pi, signal) => {
				await pi.emit("message_start", { message: { role: "custom", display: true, customType: "context" } });
				await pi.emit("message_end", {
					message: { role: "assistant", stopReason: "stop", content: [{ type: "text", text: "assigned answer" }] },
				});
				await pi.emit(
					"message_start",
					custom
						? { queuedInput: true, message: { role: "custom", customType: "follow-up", display: false } }
						: { message: { role: "user", content: "local follow-up" } },
				);
				localSignal = signal;
				await local.promise;
				return "unrelated answer";
			},
		});
		const { member } = await startPair(host, worker);
		const job = (await host.tool("delegate", { memberId: member.id, text: "Job with a follow-up" })) as {
			id: string;
		};
		try {
			await until(() => localSignal !== undefined);
			await until(async () => (await jobStatus(host, job.id)).status === "completed");
			expect((await jobStatus(host, job.id)).result).toBe("assigned answer");
			await worker.command("stop");
			expect(localSignal?.aborted).toBe(false);
		} finally {
			local.resolve();
		}
	},
);

test("worker cancellation, stop, and local-turn ownership stay scoped", async () => {
	let releaseLocal: (() => void) | undefined;
	let startedLocal: Promise<void> | undefined;
	const host = await simulated();
	const cancelledWorker = await simulated({
		runner: async (_prompt, _pi, signal) => {
			await delay(60_000, undefined, { signal });
			return "unexpected";
		},
	});
	const { member } = await startPair(host, cancelledWorker);
	const first = (await host.tool("delegate", { memberId: member.id, text: "First build" })) as { id: string };
	await until(async () => (await jobStatus(host, first.id)).progress?.phase === "model", "first job to run");
	await cancelledWorker.emit("message_start", {
		message: { role: "custom", customType: "zz-coop task", details: { jobId: "unrelated" } },
	});
	await cancelledWorker.emit("message_start", { message: { role: "assistant" } });
	await cancelledWorker.emit("tool_execution_start", { toolCallId: "local", toolName: "local" });
	const prior = await jobStatus(host, first.id);
	await until(async () => (await jobStatus(host, first.id)).updatedAt > prior.updatedAt);
	expect((await jobStatus(host, first.id)).progress).toMatchObject({ turns: 0, events: 1, toolCalls: 0 });
	await cancelledWorker.command("cancel");
	await until(async () => (await jobStatus(host, first.id)).status === "cancelled", "first job cancellation");
	const second = (await host.tool("delegate", { memberId: member.id, text: "Second build" })) as { id: string };
	const third = (await host.tool("delegate", { memberId: member.id, text: "Queued build" })) as { id: string };
	await until(async () => (await jobStatus(host, second.id)).status === "running", "second job to run");
	await cancelledWorker.command("stop");
	expect((await jobStatus(host, second.id)).status).toBe("cancelled");
	expect((await jobStatus(host, third.id)).status).toBe("cancelled");
	expect(cancelledWorker.aborts).not.toHaveBeenCalled();

	const localWorker = await simulated({
		runner: async () => {
			startedLocal = new Promise<void>((resolve) => {
				releaseLocal = resolve;
			});
			await startedLocal;
			return "local result";
		},
	});
	await localWorker.command(`join ${host.lastNotification().match(/127\.0\.0\.1:\d+/)?.[0]} local worker`);
	const local = localWorker.startLocalTurn("keep this unrelated turn");
	await until(() => releaseLocal !== undefined, "local turn to start");
	await localWorker.command("stop");
	expect(localWorker.aborts).not.toHaveBeenCalled();
	releaseLocal!();
	await local;
});

test("host stop cleans an in-flight owned review and removes only the host tool", async () => {
	let reviewStarted: (() => void) | undefined;
	const started = new Promise<void>((resolve) => {
		reviewStarted = resolve;
	});
	const host = await simulated({
		activeTools: ["read", "other-tool"],
		runner: async (_prompt, _pi, signal) => {
			reviewStarted?.();
			await delay(60_000, undefined, { signal });
			return "late review";
		},
	});
	const worker = await simulated({ runner: async () => "worker result" });
	const { member } = await startPair(host, worker);
	const job = (await host.tool("delegate", { memberId: member.id, text: "result to review" })) as { id: string };
	await until(async () => (await jobStatus(host, job.id)).status === "completed", "reviewable result");
	await started;
	await host.command("stop");
	expect(host.getActiveTools()).toEqual(["read", "other-tool"]);
	await expect(host.tool("members")).rejects.toThrow(/not hosting/i);
	await delay(50);
	expect(host.prompts).toHaveLength(1);
});
