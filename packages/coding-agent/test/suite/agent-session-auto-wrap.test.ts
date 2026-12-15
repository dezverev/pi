import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const receipt = "role=custom_agent; state=completed; required=true; delivery=acknowledged";
const report = {
	status: "completed",
	summary: "private worker report",
	findings: ["Delivery recorded"],
	recommendations: ["Review results"],
	unresolved: [],
	evidence: [],
};

async function fixture(mode = "normal", nativeWrap = false) {
	const run = await createHarness({ models: [{ id: "parent", contextWindow: 50000 }] });
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const dir = join(cwd, "custom-agents");
	mkdirSync(dir);
	for (const name of ["audit", "retro", "handoff"]) {
		if (mode === "missing" && name === "retro") continue;
		writeFileSync(
			join(dir, `${name}.md`),
			`---\nname: ${name}\ndescription: Inspect sample\ncommand: ${name}\ntools: []\n---\nWorker marker ${name}`,
		);
	}
	const { modelRuntime, resourceLoader } = run.session;
	const barrier = Promise.withResolvers<void>();
	const wraps: string[] = [];
	const events: string[] = [];
	const retro = join(cwd, "docs/architecture/retrospectives");
	const handoff = join(cwd, "docs/handoffs");
	const manager = SessionManager.inMemory(cwd);
	const notify = vi.fn();
	const start = async () => {
		const { session } = await createAgentSession({
			cwd,
			agentDir: cwd,
			modelRuntime,
			resourceLoader,
			model: modelRuntime.getModel("faux", "parent")!,
			sessionManager: manager,
			subagentHost: "rpc",
			authorizeCustomAgentProject: () => ({ signal: new AbortController().signal, isTrusted: () => true }),
			settingsManager: SettingsManager.inMemory({
				subagentExecutionMode: "managed",
				subagentTasks: {
					backgroundExecution: true,
					customAgents: "global",
					maxConcurrentTasks: 2,
					...(nativeWrap ? { nativeWrap } : {}),
					...(mode === "default" ? {} : { wrapAfterVerifiedTasks: true }),
				},
			}),
		});
		onTestFinished(async () => {
			barrier.resolve();
			await session.shutdown();
		});
		await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
		session.subscribe((event) => {
			if (event.type === "task_run_outcome") events.push(event.outcome);
			if (event.type === "agent_settled") events.push(event.aborted ? "aborted" : "settled");
		});
		return session;
	};
	const session = await start();
	const tasks = session.subagentTaskManager!;
	let turns = 0;
	const respond = async (context: TranscriptContext) => {
		const text = JSON.stringify(context.messages);
		if (text.includes("Worker marker audit"))
			return fauxAssistantMessage(mode === "failed" ? "invalid report" : JSON.stringify(report));
		if (text.includes("Worker marker")) {
			wraps.push(text);
			await barrier.promise;
			const evidence = mode === "partial" && text.includes("Worker marker retro") ? "unsupported" : receipt;
			return fauxAssistantMessage(JSON.stringify({ ...report, summary: "Wrap assessment", evidence: [evidence] }));
		}
		turns++;
		if (turns % 3 === 1 && mode !== "ordinary") {
			const request = { agent: "global:audit", task: "private assignment" };
			return fauxAssistantMessage([fauxToolCall("task_start", { role: "custom_agent", request, required: true })], {
				stopReason: "toolUse",
			});
		}
		if (turns % 3 === 2 && mode !== "ignored") {
			await tasks.drain();
			const { id } = tasks.list().find((task) => task.detached && !task.acknowledged)!;
			return fauxAssistantMessage([fauxToolCall("task_result", { id })], { stopReason: "toolUse" });
		}
		return fauxAssistantMessage(mode === "empty" ? " " : "private final answer");
	};
	// Two runs, each with three parent requests, one audit and two wrap workers.
	run.setResponses(Array.from({ length: 12 }, () => respond));
	const prompt = () =>
		session.prompt("private parent input", { source: "rpc", expandPromptTemplates: mode !== "replay" });
	return { run, session, tasks, start, prompt, events, notify, barrier, wraps, retro, handoff, cwd };
}

test("native verified and manual receipt wraps use no model calls or wrap workers", async () => {
	const f = await fixture("normal", true);
	f.barrier.resolve();
	await f.prompt();
	expect(f.events).toEqual(["verified", "settled"]);
	expect(f.notify).toHaveBeenLastCalledWith(expect.stringContaining("2/2 created"), "info");
	await f.session.prompt("/session-wrap local");
	expect(f.run.getPendingResponseCount()).toBe(8);
	expect(f.wraps).toEqual([]);
	expect(f.tasks.list()).toHaveLength(1);
	for (const dir of [f.retro, f.handoff]) {
		const files = readdirSync(dir);
		expect(files).toHaveLength(2);
		for (const file of files) {
			const text = readFileSync(join(dir, file), "utf8");
			expect(text).toContain(receipt);
			expect(text).not.toContain("private ");
		}
	}
});

test("verified delivery owns a single private wrap before settlement; restart and reload cannot replay it", async () => {
	const f = await fixture();
	const { session, events, tasks, barrier, wraps, notify } = f;
	const settled = vi.fn();
	session.subscribe((event) => {
		if (event.type === "agent_settled") settled(existsSync(f.retro) && existsSync(f.handoff));
	});
	const pending = f.prompt();
	await vi.waitFor(() => expect(wraps).toHaveLength(2));
	expect(events).toEqual(["verified"]);
	expect(session.isIdle).toBe(false);
	expect(session.isManualWorkflowRunning).toBe(true);
	await expect(session.prompt("/session-wrap duplicate notes")).rejects.toThrow(/busy/);
	const required = tasks.list().find((task) => task.detached)!;
	expect(required).toMatchObject({ required: true, acknowledged: true, state: "completed" });
	const hash = createHash("sha256").update(required.runId).digest("hex").slice(0, 16);
	barrier.resolve();
	await pending;
	expect(events).toEqual(["verified", "settled"]);
	expect(settled.mock.calls).toEqual([[true]]);
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("2/2 created"), "info");
	for (const dir of [f.retro, f.handoff]) {
		const files = readdirSync(dir);
		expect(files).toEqual([expect.stringMatching(new RegExp(`^\\d{4}-\\d{2}-\\d{2}-tasks-${hash}\\.md$`))]);
		const output = readFileSync(join(dir, files[0]), "utf8");
		expect(output).toContain(receipt);
		for (const value of [output, ...wraps]) {
			expect(value).not.toContain("private ");
			expect(value).not.toContain(required.runId);
			expect(value).not.toContain(required.id);
		}
	}
	expect(session.messages.filter((message) => message.role === "user")).toHaveLength(1);
	expect(JSON.stringify(session.messages)).not.toContain("Wrap assessment");
	expect(session.sessionManager.getEntries().filter(({ type }) => type === "usage")).toHaveLength(3);
	await session.reload();
	await session.shutdown();
	await f.start();
	expect(wraps).toHaveLength(2);
	expect(events).toEqual(["verified", "settled"]);
});

test.each(["ordinary", "default", "ignored"])("native auto-wrap skips %s", async (mode) => {
	const f = await fixture(mode, true);
	f.barrier.resolve();
	await f.prompt();
	expect(f.events).toEqual([mode === "ignored" ? "not_verified" : "verified", "settled"]);
	if (mode === "ignored") await expect(f.session.prompt("/session-wrap retry notes")).rejects.toThrow(/outstanding/);
	expect(existsSync(join(f.cwd, "docs"))).toBe(false);
	expect(f.wraps).toEqual([]);
});

test("a later generation has its own slug and only its own receipt", async () => {
	const f = await fixture();
	f.barrier.resolve();
	await f.prompt();
	await f.prompt();
	expect(f.events).toEqual(["verified", "settled", "verified", "settled"]);
	expect(f.wraps).toHaveLength(4);
	for (const wrap of f.wraps) expect(wrap.split(receipt)).toHaveLength(2);
	expect(readdirSync(f.handoff)).toHaveLength(2);
});

test("abort synchronously at the outcome prevents admission", async () => {
	const f = await fixture();
	let drain: Promise<void> | undefined;
	f.session.subscribe((event) => {
		if (event.type === "task_run_outcome") drain = f.session.abort();
	});
	f.barrier.resolve();
	await f.prompt();
	await drain;
	expect(f.events).toEqual(["verified", "aborted"]);
	expect(f.wraps).toEqual([]);
});

test("a changed queue after admission prevents stale publication", async () => {
	const f = await fixture();
	const pending = f.prompt();
	await vi.waitFor(() => expect(f.wraps).toHaveLength(2));
	f.session.agent.followUp({ role: "user", content: "new input", timestamp: Date.now() });
	f.barrier.resolve();
	await pending;
	expect(f.events).toEqual(["verified", "settled"]);
	expect(f.notify).toHaveBeenLastCalledWith(expect.stringContaining("/session-wrap"), "warning");
	expect(existsSync(join(f.cwd, "docs"))).toBe(false);
	f.session.clearQueue();
});

test.each(["abort", "shutdown"] as const)("%s drains wrap workers and preserves verification", async (action) => {
	const f = await fixture();
	const pending = f.prompt();
	await vi.waitFor(() => expect(f.wraps).toHaveLength(2));
	const drain = f.session[action]();
	f.barrier.resolve();
	await Promise.all([pending, drain]);
	expect(f.events).toEqual(["verified", "aborted"]);
	expect(f.tasks.busy).toBe(false);
	expect(f.session.isIdle).toBe(true);
	expect(existsSync(join(f.cwd, "docs"))).toBe(false);
});

test.each(["default", "ordinary", "replay", "ignored", "failed", "empty", "missing"])("no wrap: %s", async (mode) => {
	const f = await fixture(mode);
	f.barrier.resolve();
	await f.prompt();
	expect(f.events).toEqual([["ignored", "failed", "empty"].includes(mode) ? "not_verified" : "verified", "settled"]);
	expect(f.wraps).toEqual([]);
	if (mode === "ignored") expect(f.tasks.list()[0].acknowledged).toBe(false);
	if (mode === "missing") expect(f.notify).toHaveBeenCalledWith(expect.stringContaining("/session-wrap"), "warning");
	expect(existsSync(join(f.cwd, "docs"))).toBe(false);
});

test("partial wrap reports failure without changing parent delivery", async () => {
	const f = await fixture("partial");
	f.barrier.resolve();
	await f.prompt();
	expect(f.notify).toHaveBeenLastCalledWith(expect.stringContaining("1/2 created"), "error");
	expect(f.events).toEqual(["verified", "settled"]);
	expect(existsSync(f.retro)).toBe(false);
	expect(readdirSync(f.handoff)).toHaveLength(1);
});

test.each(["queue", "live"])("%s at outcome skips visibly without cancelling other work", async (mode) => {
	const f = await fixture();
	const { session, tasks, barrier } = f;
	let id: string | undefined;
	session.subscribe((event) => {
		if (event.type !== "task_run_outcome") return;
		if (mode === "queue") {
			void session.followUp("another request");
			return;
		}
		const ticket = tasks.reserve(
			{
				owner: tasks.owner,
				turnId: "turn",
				callId: "other",
				runId: "unrelated",
				role: "readsubagent",
				cwd: f.cwd,
				model: "model",
				thinking: "low",
				title: "other",
				recheck() {},
				async execute() {
					await barrier.promise;
					return { state: "completed", value: "optional" };
				},
			},
			false,
		);
		id = ticket.id;
		ticket.commit();
	});
	await f.prompt();
	expect(f.events).toEqual(["verified", "settled"]);
	expect(f.notify).toHaveBeenCalledWith(expect.stringContaining("/session-wrap"), "warning");
	expect(f.wraps).toEqual([]);
	if (mode === "queue") expect(session.clearQueue().followUp).toEqual(["another request"]);
	else {
		expect(tasks.busy).toBe(true);
		barrier.resolve();
		await tasks.drain();
		expect(tasks.status(id!)?.state).toBe("completed");
	}
});
