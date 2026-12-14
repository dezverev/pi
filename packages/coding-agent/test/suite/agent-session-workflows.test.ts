import { mkdirSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai/compat";
import { expect, onTestFinished, test, vi } from "vitest";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import * as output from "../../src/core/output-guard.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import * as jsonl from "../../src/modes/rpc/jsonl.ts";
import { runRpcMode } from "../../src/modes/rpc/rpc-mode.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const command = "/fanout engine,global:budget -- private assignment";
const review = "/asset-review secret.glb | capture.png | reference.jpg -- owner brief";

async function fixture(maxConcurrentTasks: 1 | 2 = 2, backgroundExecution = false, excluded = false, wildcard = false) {
	const handler = vi.fn(async () => {});
	const inputs: Record<string, unknown>[] = [];
	const critics: Record<string, unknown>[] = [];
	const authorize = vi.fn((_input: Record<string, unknown>) => {});
	const run = await createHarness({
		models: [
			{ id: "parent", contextWindow: 50000 },
			{ id: "small", contextWindow: 50000 },
		],
		extensionFactories: [
			(pi) => {
				pi.registerCommand("closeout-audit", { handler });
				pi.on("input", async (event) => {
					if (event.text === "transform") return { action: "transform", text: command };
				});
				pi.on("tool_call", async (event) => {
					if (event.toolName === "custom_agent") {
						inputs.push(event.input);
						authorize(event.input);
					}
					if (event.toolName === "visual-critic") {
						critics.push(event.input);
						return { block: true, reason: "Stop before visual inference" };
					}
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const grant = new AbortController();
	for (const [role, alias] of [
		["boundary", "engine"],
		["budget", "perf"],
		["geometry", "asset"],
	]) {
		const dir = role === "boundary" ? join(cwd, ".zzpi", "agents") : join(cwd, "custom-agents");
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, `${role}.md`),
			`---\nname: ${role}\ndescription: Inspect ${role}\ncommand: ${alias}\ntools: ${wildcard ? '"*"' : "[read]"}\n---\nPrivate ${role}`,
		);
	}
	const { modelRuntime, resourceLoader } = run.session;
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		modelRuntime,
		resourceLoader,
		model: modelRuntime.getModel("faux", "parent")!,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "rpc",
		excludeTools: excluded ? ["custom_agent"] : [],
		authorizeCustomAgentProject: () => ({ signal: grant.signal, isTrusted: () => true }),
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: { customAgents: "global-and-project", backgroundExecution, maxConcurrentTasks },
		}),
	});
	const notify = vi.fn();
	await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
	const barrier = Promise.withResolvers<void>();
	onTestFinished(async () => {
		barrier.resolve();
		await session.shutdown();
	});
	const report = {
		status: "completed",
		summary: "private mechanical report",
		findings: [],
		evidence: ["measurement: height=10 m"],
		recommendations: [],
		unresolved: [] as string[],
	};
	const sends: string[] = [];
	const routes: string[] = [];
	const respond: FauxResponseStep = async (context, _options, _state, model) => {
		routes.push(model.id);
		sends.push(JSON.stringify(context));
		await barrier.promise;
		return fauxAssistantMessage(JSON.stringify(report));
	};
	run.setResponses([respond, respond, respond]);
	const settled: boolean[] = [];
	session.subscribe((event) => {
		if (event.type === "agent_settled") settled.push(event.aborted);
	});
	return { cwd, session, notify, grant, handler, inputs, critics, authorize, sends, barrier, report, settled, routes };
}

test.each([false, true])("fanout wildcard uses effective tools (shell: %s)", async (shell) => {
	const { session, sends, barrier } = await fixture(2, false, false, true);
	session.setActiveToolsByName(shell ? ["custom_agent", "read", "bash"] : ["custom_agent", "read"]);
	const result = session.prompt(command, { source: "rpc" });
	try {
		await vi.waitFor(() => expect(sends).toHaveLength(shell ? 1 : 2));
		expect(session.listSubagentTasks().filter((task) => task.state === "queued")).toHaveLength(shell ? 1 : 0);
	} finally {
		barrier.resolve();
		await result;
	}
	expect(sends).toHaveLength(2);
});

test.each([1, 2] as const)("private foreground workflow at concurrency %i", async (limit) => {
	const { session, inputs, sends, barrier, settled, notify, routes } = await fixture(limit);
	await session.prompt("/agents model global:budget faux/small");
	const preflightResult = vi.fn();
	const manualTaskReceipt = vi.fn(async () => {});
	expect(session.classifySubagentCommand(command)).toBe("workflow");
	expect(session.getCallableToolNames()).not.toContain("task_start");
	const result = session.prompt(command, { source: "rpc", preflightResult, manualTaskReceipt });
	await vi.waitFor(() => expect(sends).toHaveLength(limit));
	expect(preflightResult.mock.calls).toEqual([["started"]]);
	expect(session.isManualWorkflowRunning).toBe(true);
	expect(session.classifySubagentCommand("/tasks")).toBe("tasks");
	await expect(session.prompt(command)).rejects.toThrow(/busy/);
	expect(settled).toEqual([]);
	const tasks = session.listSubagentTasks();
	expect(tasks).toHaveLength(2);
	for (const { id, state } of tasks) expect(session.inspectSubagentTask(id)).toMatchObject({ state });
	expect(tasks.filter(({ state }) => state === "queued")).toHaveLength(2 - limit);
	barrier.resolve();
	await result;
	expect(sends).toHaveLength(2);
	expect(inputs).toEqual([
		{ agent: "project:boundary", task: "private assignment" },
		{ agent: "global:budget", task: "private assignment" },
	]);
	expect(routes).toEqual(["parent", "small"]);
	expect(settled).toEqual([false]);
	expect(session.isManualWorkflowRunning).toBe(false);
	expect(session.subagentTaskManager!.busy).toBe(false);
	expect(manualTaskReceipt).not.toHaveBeenCalled();
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("COMPLETE — 2/2"), "info");
	for (const { id } of tasks) expect(notify.mock.calls.at(-1)?.[0]).toContain(id);
	expect(session.messages).toEqual([]);
	const entries = session.sessionManager.getEntries();
	expect(entries.filter(({ type }) => type === "usage")).toHaveLength(2);
	expect(JSON.stringify(entries)).not.toMatch(/private|fanout/i);
});

test("RPC foreground task controls expire at settlement without background registration", async () => {
	const { session, barrier, sends, settled } = await fixture(1);
	const lines: Record<string, unknown>[] = [];
	const signals = ["SIGTERM", "SIGHUP"] as const;
	const before = new Set(signals.flatMap((signal) => process.listeners(signal)));
	const end = process.stdin.listeners("end");
	onTestFinished(() => {
		vi.restoreAllMocks();
		for (const signal of signals) {
			for (const listener of process.listeners(signal)) {
				if (!before.has(listener)) process.off(signal, listener);
			}
		}
		for (const listener of process.stdin.listeners("end") as (() => void)[]) {
			if (!end.includes(listener)) process.stdin.off("end", listener);
		}
	});
	vi.spyOn(output, "takeOverStdout").mockImplementation(() => {});
	vi.spyOn(output, "writeRawStdout").mockImplementation((line) => {
		lines.push(JSON.parse(line));
	});
	const input = vi.spyOn(jsonl, "attachJsonlLineReader").mockReturnValue(() => {});
	void runRpcMode({ session, setRebindSession: vi.fn() } as unknown as AgentSessionRuntime);
	await vi.waitFor(() => expect(input).toHaveBeenCalledOnce());
	const send = input.mock.calls[0][1];
	const request = async (id: string, type: string, fields = {}, success = true) => {
		send(JSON.stringify({ id, type, ...fields }));
		await vi.waitFor(() => expect(lines).toContainEqual(expect.objectContaining({ id, success })));
		return lines.find((line) => line.id === id)!;
	};
	await request("before", "list_subagent_tasks", {}, false);
	const listing = await request("listing", "get_commands");
	expect(JSON.stringify(listing)).not.toMatch(/fanout|asset-review/);
	expect(await request("run", "prompt", { message: command })).toMatchObject({ data: { disposition: "started" } });
	await vi.waitFor(() => expect(sends).toHaveLength(1));
	await request("busy", "prompt", { message: command }, false);
	const taskId = session.listSubagentTasks().find((task) => task.state === "queued")!.id;
	expect(JSON.stringify(await request("list", "list_subagent_tasks"))).toContain(taskId);
	expect(await request("inspect", "inspect_subagent_task", { taskId })).toMatchObject({ data: { id: taskId } });
	expect(await request("recover", "confirm_implementation_recovery", { taskId }, false)).toMatchObject({
		error: expect.stringContaining("not enabled"),
	});
	await request("cancel", "cancel_subagent_task", { taskId });
	expect(session.inspectSubagentTask(taskId)?.state).toBe("cancelled");
	expect(settled).toEqual([]);
	barrier.resolve();
	await vi.waitFor(() => expect(settled).toEqual([false]));
	await request("after", "list_subagent_tasks", {}, false);
	await request("expired", "cancel_subagent_task", { taskId }, false);
	await request("hidden", "inspect_subagent_task", { taskId }, false);
	expect(lines.filter(({ type }) => type === "agent_settled")).toHaveLength(1);
	expect(lines.filter(({ id }) => id === "run")).toHaveLength(1);
	expect(sends).toHaveLength(1);
	expect(session.classifySubagentCommand("/tasks")).toBeUndefined();
	expect(session.getCallableToolNames()).not.toContain("task_start");
});

test("individual queued cancellation leaves sibling alive and preserves unresolved checks", async () => {
	const { session, sends, barrier, report, notify } = await fixture(1, true);
	report.unresolved.push("missing budget measurement");
	const result = session.prompt(command);
	await vi.waitFor(() => expect(sends).toHaveLength(1));
	const queued = session.listSubagentTasks().find((task) => task.state === "queued")!;
	session.cancelSubagentTask(queued.id);
	barrier.resolve();
	await result;
	expect(sends).toHaveLength(1);
	const summary = notify.mock.calls.at(-1)?.[0];
	expect(summary).toContain("cancelled");
	expect(summary).toContain("Unresolved: missing budget measurement");
	expect(summary).toContain("PARTIAL / FAILED");
});

test.each([true, false])("mechanical report stays outside critic invocation, blocked=%s", async (blocked) => {
	const { session, cwd, barrier, report, sends, critics, notify } = await fixture();
	if (blocked) report.summary += " VERDICT: blocked";
	barrier.resolve();
	await session.prompt(review);
	expect(sends).toHaveLength(1);
	expect(sends[0]).toContain("secret.glb");
	const expected = {
		brief: "owner brief",
		captures: [join(cwd, "capture.png")],
		references: [join(cwd, "reference.jpg")],
	};
	expect(critics).toEqual(blocked ? [] : [expected]);
	expect(notify.mock.calls.at(-1)?.[0]).toContain(blocked ? "SKIPPED" : "target_denied");
});

test("only direct idle input with active bindings can dispatch", async () => {
	const { session, handler, sends, grant } = await fixture();
	await session.prompt("/closeout-audit private");
	expect(handler).toHaveBeenCalledOnce();
	await expect(session.steer(command)).rejects.toThrow(/Cannot queue/);
	await expect(session.followUp(command)).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { streamingBehavior: "followUp" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { expandPromptTemplates: false })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { source: "extension" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt("transform")).rejects.toThrow(/Cannot queue/);
	await expect(
		session.prompt(command, { images: [{ type: "image", mimeType: "image/png", data: "" }] }),
	).rejects.toThrow(/text only/);
	await expect(session.prompt("/fanout engine,unknown")).rejects.toThrow(/unavailable/);
	grant.abort();
	await expect(session.prompt(command)).rejects.toThrow(/unavailable/);
	expect(session.listSubagentTasks()).toEqual([]);
	expect(sends).toEqual([]);
	expect(session.messages).toEqual([]);
});

test("excluded custom tool stays unavailable", async () => {
	const { session, sends } = await fixture(1, false, true);
	await expect(session.prompt(command)).rejects.toThrow(/unavailable/);
	expect(sends).toEqual([]);
});

test("altered hook input has no authority", async () => {
	const { session, authorize, sends, notify, barrier } = await fixture();
	authorize.mockImplementation((input) => {
		input.task = "forged";
	});
	barrier.resolve();
	await session.prompt(command);
	expect(authorize).toHaveBeenCalledTimes(2);
	expect(sends).toEqual([]);
	expect(notify.mock.calls.at(-1)?.[0]).toContain("target_changed");
});

test("abort drains the group before releasing RPC ownership", async () => {
	const { session, barrier, settled, sends } = await fixture(1);
	const pending = session.prompt(command, { source: "rpc", preflightResult: vi.fn() });
	const rejected = expect(pending).rejects.toThrow(/abort/i);
	await vi.waitFor(() => expect(sends).toHaveLength(1));
	const drain = session.abort();
	barrier.resolve();
	await Promise.all([drain, rejected]);
	expect(settled).toEqual([true]);
	expect(session.subagentTaskManager!.busy).toBe(false);
	expect(session.isIdle).toBe(true);
	expect(sends).toHaveLength(1);
});

test("trust withdrawal inside authorization cannot redirect the project job", async () => {
	const { session, authorize, grant, barrier, sends, notify } = await fixture(1);
	authorize.mockImplementationOnce(() => grant.abort());
	barrier.resolve();
	await session.prompt(command);
	expect(sends).toHaveLength(1);
	expect(sends[0]).toContain("Private budget");
	expect(notify.mock.calls.at(-1)?.[0]).toContain("1/2 completed");
});

test("invalid second profile prevents the entire batch", async () => {
	const { session, cwd, sends, notify, barrier } = await fixture();
	await session.prompt("/agents thinking global:budget high");
	const dir = join(cwd, "custom-agent-profiles");
	writeFileSync(join(dir, readdirSync(dir)[0]), "{");
	barrier.resolve();
	await session.prompt(command);
	expect(sends).toEqual([]);
	expect(session.listSubagentTasks()).toEqual([]);
	expect(notify.mock.calls.at(-1)?.[0]).toContain("FAILED");
});
