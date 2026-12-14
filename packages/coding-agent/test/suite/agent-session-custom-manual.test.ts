import { mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools, type TranscriptContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const command = "/agents run global:audit Inspect\n@literal";
const report = {
	status: "completed",
	summary: "Verified advisory answer",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
};

async function fixture(mode: "rpc" | "sdk" | "background" | "persist" | "disabled" = "rpc") {
	const inputs: { id: string; input: Record<string, unknown> }[] = [];
	const hooks = {
		call: async (_input: Record<string, unknown>) => {},
		result: async () => {},
		signal: undefined as AbortSignal | undefined,
	};
	const run = await createHarness({
		models: [
			{ id: "parent", contextWindow: 50000 },
			{ id: "other", contextWindow: 50000 },
		],
		extensionFactories: [
			(pi) => {
				pi.registerVirtualModel({
					provider: "router",
					id: "auto",
					name: "Auto",
					thinkingLevels: ["low", "high"],
					contextWindow: 50000,
					route: (_request, ctx) => ({ model: ctx.modelRegistry.find("faux", "parent")!, thinkingLevel: "off" }),
				});
				pi.on("tool_call", async (event, ctx) => {
					if (event.toolName !== "custom_agent") return;
					hooks.signal = ctx.signal;
					inputs.push({ input: event.input, id: event.toolCallId });
					await hooks.call(event.input);
				});
				pi.on("tool_result", async (event, ctx) => {
					if (event.toolName !== "custom_agent") return;
					hooks.signal = ctx.signal;
					await hooks.result();
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	for (const dir of [join(cwd, "custom-agents"), join(cwd, ".zzpi", "agents")]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, "audit.md"),
			"---\nname: audit\ndescription: Audit\ntools: [read, grep]\n---\nPrivate role",
		);
	}
	const grant = new AbortController();
	const isTrusted = vi.fn(() => true);
	const modelRuntime = run.session.modelRuntime;
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		modelRuntime,
		model: modelRuntime.getModel("faux", "parent")!,
		resourceLoader: run.session.resourceLoader,
		sessionManager:
			mode === "persist" ? SessionManager.create(cwd, join(cwd, "sessions")) : SessionManager.inMemory(cwd),
		subagentHost: mode === "sdk" ? "sdk" : "rpc",
		excludeTools: mode === "disabled" ? ["custom_agent"] : [],
		authorizeCustomAgentProject: () => ({ signal: grant.signal, isTrusted }),
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: {
				customAgents: "global-and-project",
				sidetask: false,
				backgroundExecution: mode === "background",
			},
		}),
	});
	onTestFinished(() => session.shutdown());
	const notify = vi.fn();
	const bind = () => session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
	const sends: TranscriptContext[] = [];
	run.setResponses([
		(context) => {
			sends.push(context);
			return fauxAssistantMessage(JSON.stringify(report));
		},
	]);
	return { session, bind, sends, notify, grant, isTrusted, inputs, hooks, cwd, run };
}

test.each(["rpc", "persist"] as const)(
	"%s foreground report and one receipt without parent inference",
	async (mode) => {
		const { session, bind, sends, notify, inputs } = await fixture(mode);
		await bind();
		if (mode === "persist") {
			await expect(session.prompt(command)).rejects.toThrow(/--no-session/);
			session.sessionManager.appendMessage({ role: "user", content: "Private history", timestamp: Date.now() });
		}
		const tool = session.agent.state.tools.find((t) => t.name === "custom_agent")!;
		const preflightResult = vi.fn();
		const settled = vi.fn();
		session.subscribe((event) => {
			if (event.type === "agent_settled") settled(event.aborted);
		});
		await session.prompt(command, mode === "rpc" ? { source: "rpc", preflightResult } : { preflightResult });
		expect(preflightResult.mock.calls).toEqual([[mode === "rpc" ? "started" : "handled"]]);
		expect(settled.mock.calls).toEqual(mode === "rpc" ? [[false]] : []);
		expect(notify.mock.calls).toEqual([[expect.stringContaining(report.summary), "info"]]);
		expect(inputs).toHaveLength(1);
		expect(inputs[0].input).toEqual({ agent: "global:audit", task: "Inspect\n@literal" });
		await expect(tool.execute(inputs[0].id, inputs[0].input)).rejects.toThrow(/authorization/);
		expect(sends).toHaveLength(1);
		expect(JSON.stringify(sends)).toContain("Private role");
		expect(JSON.stringify(sends)).toContain("@literal");
		expect(JSON.stringify(sends)).not.toMatch(/Private history|\/agents run/);
		expect(getCurrentTools(sends[0].messages).map((t) => t.name)).toEqual(["read"]);
		expect(session.messages).toEqual([]);
		const entries = session.sessionManager.getEntries();
		expect(entries.filter((e) => e.type === "usage")).toHaveLength(1);
		expect(JSON.stringify(entries)).not.toMatch(/@literal|\/agents run/);
		expect(session.isIdle).toBe(true);
	},
);

test("pins the physical override and native tool ceiling before mutable hooks", async () => {
	const { session, bind, sends, hooks } = await fixture();
	await bind();
	await session.prompt("/agents model global:audit faux/other");
	session.setActiveToolsByName(["custom_agent"]);
	hooks.call = async () => {
		session.setActiveToolsByName(["custom_agent", "read"]);
	};
	const spy = vi.spyOn(session.modelRuntime.getProvider("faux")!, "streamSimple");
	onTestFinished(() => spy.mockRestore());
	await session.prompt(command);
	expect(spy).toHaveBeenCalledOnce();
	expect(spy.mock.calls[0][0]).toMatchObject({ id: "other" });
	expect(getCurrentTools(sends[0].messages)).toEqual([]);
});

test.each(["call", "result"] as const)("abort owns cleanup through %s hook and RPC settlement", async (phase) => {
	const { session, bind, sends, hooks, notify } = await fixture();
	await bind();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	hooks[phase] = () => {
		started.resolve();
		return release.promise;
	};
	const preflightResult = vi.fn();
	const pending = session.prompt(command, { source: "rpc", preflightResult });
	await Promise.race([started.promise, pending]);
	expect(preflightResult).toHaveBeenCalledWith("started");
	await expect(session.prompt(command)).rejects.toThrow(/busy/);
	await expect(session.prompt("parent")).rejects.toThrow(/busy/);
	const drain = session.abort();
	expect(session.isIdle).toBe(false);
	release.resolve();
	await expect(pending).rejects.toThrow(/abort/i);
	await drain;
	expect(session.isIdle).toBe(true);
	expect(notify.mock.calls).toEqual([["Custom agent cancelled.", "error"]]);
	const charged = phase === "result" ? 1 : 0;
	expect(sends).toHaveLength(charged);
	expect(session.sessionManager.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(charged);
});

test.each(["call", "result", "poll", "global"] as const)("grant withdrawal during %s hook", async (phase) => {
	const { session, bind, sends, hooks, notify, grant, isTrusted } = await fixture();
	await bind();
	const started = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	hooks[phase === "call" ? "call" : "result"] = () => {
		started.resolve();
		return release.promise;
	};
	const global = phase === "global";
	const pending = session.prompt(global ? command : command.replace("global:", "project:"), {
		source: "rpc",
		preflightResult: vi.fn(),
	});
	await Promise.race([started.promise, pending]);
	try {
		expect(hooks.signal?.aborted).toBe(false);
		if (phase === "poll") isTrusted.mockReturnValue(false);
		else grant.abort();
		expect(hooks.signal?.aborted).toBe(!global && phase !== "poll");
		expect(session.isIdle).toBe(false);
	} finally {
		release.resolve();
	}
	if (global) await pending;
	else await expect(pending).rejects.toThrow();
	expect(session.isIdle).toBe(true);
	expect(notify.mock.calls).toEqual(
		global ? [[expect.stringContaining(report.summary), "info"]] : [["Custom agent cancelled.", "error"]],
	);
	const charged = phase === "call" ? 0 : 1;
	expect(sends).toHaveLength(charged);
	expect(session.sessionManager.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(charged);
});

test("a project report revoked during filtering never reaches the parent", async () => {
	const { session, bind, run, hooks, isTrusted } = await fixture();
	const parent: TranscriptContext[] = [];
	await bind();
	hooks.result = async () => {
		await Promise.resolve();
		isTrusted.mockReturnValue(false);
	};
	run.setResponses([
		fauxAssistantMessage(fauxToolCall("custom_agent", { agent: "project:audit", task: "inspect" }), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage(JSON.stringify(report)),
		(context) => {
			parent.push(context);
			return fauxAssistantMessage("done");
		},
	]);
	await session.prompt("delegate");
	expect(parent).toHaveLength(1);
	expect(JSON.stringify(parent[0].messages)).not.toContain(report.summary);
	expect(session.messages.filter((m) => m.role === "toolResult")).toMatchObject([{ isError: true }]);
	expect(JSON.stringify(session.messages)).not.toContain(report.summary);
	expect(session.sessionManager.getEntries().filter((entry) => entry.type === "usage")).toHaveLength(1);
});

test("withdrawal during notice collection redacts earlier project identities in the same batch", async () => {
	const { session, bind, run, isTrusted } = await fixture("background");
	await bind();
	const manager = session.subagentTaskManager!;
	run.setResponses([fauxAssistantMessage(JSON.stringify(report)), fauxAssistantMessage(JSON.stringify(report))]);
	for (let index = 0; index < 2; index++) {
		await session.prompt(command.replace("global:", "project:"));
		await manager.drain();
	}
	const tasks = manager.list();
	expect(tasks).toHaveLength(2);
	isTrusted.mockReturnValueOnce(true).mockReturnValue(false);
	run.setResponses([fauxAssistantMessage("done")]);
	await session.prompt("next");
	const notice = session.messages.find((m) => m.role === "custom" && m.customType === "subagent_task_notice");
	expect(notice?.role).toBe("custom");
	if (notice?.role !== "custom") throw new Error("Missing notices");
	for (const task of tasks) expect(notice.content).toContain(task.id);
	expect(notice.content).not.toContain("project:audit");
});

test("retained task controls do not publish a revoked project identity to the model", async () => {
	const { session, bind, run, grant } = await fixture("background");
	await bind();
	const manager = session.subagentTaskManager!;
	await session.prompt(command.replace("global:", "project:"));
	await manager.drain();
	const [task] = manager.list();
	expect(task.agent).toBe("project:audit");
	grant.abort();
	const id = task.id;
	const sent: TranscriptContext[] = [];
	run.setResponses([
		fauxAssistantMessage(
			[
				fauxToolCall("task_status", {}),
				fauxToolCall("task_status", { id }),
				fauxToolCall("task_wait", { ids: [id] }),
				fauxToolCall("task_cancel", { id }),
				fauxToolCall("task_result", { id }),
			],
			{ stopReason: "toolUse" },
		),
		(context) => {
			sent.push(context);
			return fauxAssistantMessage("done");
		},
	]);
	await session.prompt("collect reports");
	const results = session.messages.filter((message) => message.role === "toolResult");
	expect(results).toHaveLength(5);
	for (const item of results) {
		expect(item.isError).toBe(false);
		expect(JSON.stringify(item.content)).toContain(id);
		expect(JSON.stringify(item.content)).not.toContain("project:audit");
	}
	expect(JSON.stringify(sent)).toContain(report.summary);
	expect(JSON.stringify(sent)).not.toContain("project:audit");
});

test("pending optional notice retains retrieval but not a withdrawn project identity", async () => {
	const { session, bind, run, isTrusted } = await fixture("background");
	await bind();
	const manager = session.subagentTaskManager!;
	await session.prompt(command.replace("global:", "project:"));
	await manager.drain();
	const [task] = manager.list();
	expect(task).toMatchObject({ state: "completed", agent: "project:audit" });
	isTrusted.mockReturnValue(false);
	run.setResponses([fauxAssistantMessage("done")]);
	await session.prompt("next");
	const notices = session.messages.flatMap((message) =>
		message.role === "custom" && message.customType === "subagent_task_notice"
			? JSON.parse(String(message.content))
			: [],
	);
	expect(notices).toEqual([
		{ id: task.id, role: "custom_agent", required: false, status: "completed", retrieval: "task_result" },
	]);
	expect(manager.status(task.id)).toMatchObject({ state: "completed", acknowledged: false });
});

test.each(["task", "agent", "contextMode", "withdraw", "disable", "profile", "provider"])(
	"denies changed %s at hook",
	async (change) => {
		const { session, bind, sends, grant, hooks, inputs, cwd } = await fixture();
		await bind();
		const tool = session.agent.state.tools.find((t) => t.name === "custom_agent")!;
		if (change === "profile") await session.prompt("/agents thinking project:audit high");
		hooks.call = async (input) => {
			if (change === "withdraw") grant.abort();
			else if (change === "disable") session.setActiveToolsByName(["read"]);
			else if (change === "profile") {
				const dir = join(cwd, "custom-agent-profiles");
				const path = join(dir, readdirSync(dir)[0]);
				writeFileSync(path, readFileSync(path, "utf8").replace('"high"', '"low"'));
			} else if (change === "provider") {
				const provider = session.modelRuntime.getProvider("faux")!;
				const spy = vi.spyOn(provider, "streamSimple");
				onTestFinished(() => spy.mockRestore());
			} else input[change] = change === "agent" ? "global:audit" : change === "task" ? "changed" : "fork";
		};
		await expect(session.prompt(command.replace("global:", "project:"))).rejects.toThrow();
		expect(inputs).toHaveLength(1);
		await expect(tool.execute(inputs[0].id, inputs[0].input)).rejects.toThrow(
			change === "disable" ? /Stale or unavailable/ : /authorization/,
		);
		expect(sends).toEqual([]);
		expect(session.isIdle).toBe(true);
	},
);

test.each(["sdk", "disabled", "background"] as const)("%s refuses unavailable tools without fallback", async (mode) => {
	const { session, bind, sends, inputs, notify } = await fixture(mode);
	await bind();
	if (mode === "background") session.setActiveToolsByName(["custom_agent"]);
	await expect(session.prompt(command)).rejects.toThrow(/unavailable/);
	expect(sends).toEqual([]);
	expect(inputs).toEqual([]);
	expect(notify).not.toHaveBeenCalled();
});

test.each(["ui", "rpc"])("%s receipt gates one optional, independently bound worker", async (channel) => {
	const { session, bind, sends, inputs, notify, hooks } = await fixture("background");
	await bind();
	const manager = session.subagentTaskManager!;
	await session.prompt("/agents model global:audit faux/other");
	notify.mockClear();
	const tools = session.getActiveToolNames();
	session.setActiveToolsByName(tools.filter((name) => name !== "read"));
	const spy = vi.spyOn(session.modelRuntime.getProvider("faux")!, "streamSimple");
	onTestFinished(() => spy.mockRestore());
	const result = vi.fn(async () => {});
	hooks.result = result;
	const received = Promise.withResolvers<string>();
	const release = Promise.withResolvers<void>();
	const receipt = vi.fn(async (id: string) => {
		received.resolve(id);
		await release.promise;
	});
	const preflightResult = vi.fn();
	if (channel === "ui") notify.mockImplementation((text: string) => receipt(text.split(" ").at(-1)!));
	const pending = session.prompt(command, {
		preflightResult,
		...(channel === "rpc" ? { source: "rpc" as const, manualTaskReceipt: receipt } : {}),
	});
	const id = await Promise.race([received.promise, pending]);
	try {
		expect(manager.list()).toMatchObject([
			{ id, role: "custom_agent", agent: "global:audit", required: false, detached: true, state: "reserved" },
		]);
		expect(inputs).toEqual([]);
		expect(sends).toEqual([]);
		expect(result).not.toHaveBeenCalled();
		expect(preflightResult).not.toHaveBeenCalled();
		session.setActiveToolsByName(tools);
	} finally {
		release.resolve();
	}
	await pending;
	await manager.drain();
	expect(receipt).toHaveBeenCalledOnce();
	expect(notify.mock.calls).toEqual(channel === "ui" ? [[`Optional global:audit reserved: ${id}`, "info"]] : []);
	expect(preflightResult.mock.calls).toEqual(channel === "ui" ? [["handled"]] : []);
	expect(manager.list()).toMatchObject([{ id, state: "completed", childCount: 1 }]);
	const [task] = manager.list();
	expect(task.runId).toBe(task.callId);
	expect(task.goalId).toBeUndefined();
	expect(inputs[0].id).toBe(`${task.callId}/target`);
	expect(inputs).toMatchObject([{ input: { agent: "global:audit", task: "Inspect\n@literal" } }]);
	expect(result).toHaveBeenCalledOnce();
	expect(spy).toHaveBeenCalledOnce();
	expect(spy.mock.calls[0][0]).toMatchObject({ id: "other" });
	expect(getCurrentTools(sends[0].messages)).toEqual([]);
	expect(JSON.stringify(sends)).toContain("Private role");
	expect(session.messages).toEqual([]);
	const entries = session.sessionManager.getEntries();
	expect(entries.filter((entry) => entry.type === "usage")).toHaveLength(1);
	expect(JSON.stringify(entries)).not.toMatch(/@literal|\/agents run/);
});

test("a detached hook cannot change the acknowledged assignment", async () => {
	const { session, bind, sends, hooks, inputs } = await fixture("background");
	await bind();
	hooks.call = async (input) => {
		input.agent = "project:audit";
	};
	await session.prompt(command);
	await session.subagentTaskManager!.drain();
	expect(session.subagentTaskManager!.list()).toMatchObject([{ agent: "global:audit", state: "failed" }]);
	expect(inputs).toHaveLength(1);
	expect(sends).toEqual([]);
});

test.each(["notify", "transport", "abort", "cancel", "withdraw", "trust", "controls", "profile"])(
	"rolls back before target hooks on %s during manual receipt",
	async (failure) => {
		const { session, bind, sends, grant, isTrusted, inputs, notify, cwd } = await fixture("background");
		await bind();
		const manager = session.subagentTaskManager!;
		const controller = new AbortController();
		if (failure === "profile") await session.prompt("/agents thinking project:audit high");
		if (failure === "notify") notify.mockRejectedValueOnce(new Error("notification failed"));
		const receipt = vi.fn(async (id: string) => {
			await Promise.resolve();
			if (failure === "transport") throw new Error("transport failed");
			if (failure === "abort") controller.abort();
			if (failure === "cancel") manager.cancel(id);
			if (failure === "withdraw") grant.abort();
			if (failure === "trust") isTrusted.mockReturnValue(false);
			if (failure === "controls") session.setActiveToolsByName(["custom_agent"]);
			if (failure === "profile") {
				const dir = join(cwd, "custom-agent-profiles");
				const path = join(dir, readdirSync(dir)[0]);
				writeFileSync(path, readFileSync(path, "utf8").replace('"high"', '"low"'));
			}
		});
		await expect(
			session.prompt(command.replace("global:", "project:"), {
				preflightSignal: controller.signal,
				manualTaskReceipt: failure === "notify" ? undefined : receipt,
			}),
		).rejects.toThrow();
		expect(failure === "notify" ? notify : receipt).toHaveBeenCalledOnce();
		expect(manager.list()).toEqual([]);
		expect(session.isIdle).toBe(true);
		expect(inputs).toEqual([]);
		expect(sends).toEqual([]);
		expect(session.sessionManager.getEntries().filter((entry) => entry.type === "usage")).toEqual([]);
	},
);

test("rejects unsupported input and never uses the last physical answer for a virtual selection", async () => {
	const { session, bind, sends, inputs, run } = await fixture();
	await expect(session.prompt(command)).rejects.toThrow(/channel/);
	await bind();
	await expect(
		session.prompt(command, { images: [{ type: "image", mimeType: "image/png", data: "" }] }),
	).rejects.toThrow(/text only/);
	await expect(session.prompt(command, { source: "extension" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { streamingBehavior: "steer" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command.replace("global:", ""))).rejects.toThrow(/unavailable/);
	expect(sends).toEqual([]);
	await session.setModel(session.modelRuntime.getModel("router", "auto")!);
	run.setResponses([fauxAssistantMessage("prior answer"), fauxAssistantMessage("unexpected")]);
	await session.prompt("history");
	expect(session.routedModel?.model.id).toBe("parent");
	await expect(session.prompt(command)).rejects.toThrow(/physical model/);
	expect(run.getPendingResponseCount()).toBe(1);
	expect(inputs).toEqual([]);
});
