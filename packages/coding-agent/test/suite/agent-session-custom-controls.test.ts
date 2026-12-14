import fs, { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import { runPrintMode } from "../../src/modes/print-mode.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

async function fixture(
	mode: "managed" | "legacy" | "off" | "disabled" | "collision" | "print" | "json" | "actions" = "managed",
) {
	const handler = vi.fn(async () => {});
	const input = vi.fn();
	const run = await createHarness({
		models: [
			{ id: "parent", contextWindow: 50000 },
			{ id: "other", contextWindow: 50000 },
		],
		extensionFactories: [
			(pi) => {
				if (["legacy", "off", "collision"].includes(mode)) pi.registerCommand("agents", { handler });
				pi.on("input", async (event) => {
					await input(event.text);
					if (event.text === "transform") return { action: "transform", text: "/agents" };
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const global = join(cwd, "custom-agents");
	const project = join(cwd, ".zzpi", "agents");
	for (const dir of [global, project]) {
		mkdirSync(dir, { recursive: true });
		const label = dir === global ? "Global" : "Project";
		const tools = dir === global ? "[read, grep]" : "[]";
		writeFileSync(
			join(dir, "audit.md"),
			`---\nname: audit\ndescription: ${label}\u202e note\ntools: ${tools}\n---\n${label} private\n\x1b[31m@file\u202e`,
		);
	}
	if (mode === "actions") {
		for (const [name, policy] of Object.entries({
			author: `commands: ['printf "a, b"', 'npm run check']`,
			denied: "commands: []",
			open: "",
		})) {
			writeFileSync(
				join(global, `${name}.md`),
				`---\nname: ${name}\ndescription: Action role\ntools: "*"\n${policy}\n---\nPerform assigned work.`,
			);
		}
	}
	const grant = new AbortController();
	const open = () =>
		createAgentSession({
			cwd,
			agentDir: cwd,
			model: run.session.modelRuntime.getModel("faux", "parent")!,
			modelRuntime: run.session.modelRuntime,
			resourceLoader: run.session.resourceLoader,
			sessionManager: SessionManager.create(cwd, join(cwd, "sessions")),
			subagentHost: mode === "print" || mode === "json" ? mode : "sdk",
			tools: mode === "actions" ? ["read", "bash", "write", "grep", "custom_agent"] : ["read", "grep"],
			excludeTools: ["read"],
			authorizeCustomAgentProject: () => ({ signal: grant.signal, isTrusted: () => true }),
			settingsManager: SettingsManager.inMemory({
				subagentExecutionMode: mode === "legacy" ? "legacy" : "managed",
				subagentTasks: {
					customAgents: mode === "off" || mode === "disabled" ? "off" : "global-and-project",
					sidetask: false,
				},
			}),
		});
	const { session } = await open();
	onTestFinished(() => session.shutdown());
	const notify = vi.fn();
	const select = vi
		.fn<(title: string, choices: string[], opts?: { signal?: AbortSignal }) => Promise<string | undefined>>()
		.mockResolvedValue(undefined);
	const bind = () => session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify, select }) });
	run.setResponses([fauxAssistantMessage("unexpected")]);
	const entries = session.sessionManager.getEntries();
	function unchanged() {
		expect(run.getPendingResponseCount()).toBe(1);
		expect(session.pendingMessageCount).toBe(0);
		expect(session.state.messages).toEqual([]);
		expect(session.sessionManager.getEntries()).toEqual(entries);
	}
	const profiles = join(cwd, "custom-agent-profiles");
	return { cwd, session, grant, project, profiles, handler, input, notify, select, bind, unchanged, open, run };
}

test("list and show use frozen authorized definitions and effective native permissions locally", async () => {
	const f = await fixture();
	await f.bind();
	writeFileSync(join(f.project, "audit.md"), "Replacement");
	const handled = vi.fn();
	await f.session.prompt(" /agents ", { preflightResult: handled });
	expect(handled).toHaveBeenCalledWith("handled");
	const list = f.notify.mock.calls[0][0];
	expect(list).toContain("global:audit: Global");
	expect(list).toContain("project:audit: Project");
	expect(list).toContain("Model: faux/parent (parent); thinking: off (parent)");
	expect(list).toContain("Allowed tools: grep");
	expect(list).toContain("Allowed tools: none");
	expect(list).toContain("outside the workspace");
	expect(list).not.toMatch(/private|Replacement|\u202e|@file|Allowed tools: read/);
	await f.session.prompt("/agents show project:audit");
	const show = f.notify.mock.calls[1][0];
	expect(show).toContain("Project private");
	expect(show).toContain("context explicit");
	expect(show).not.toMatch(/Global|Replacement|\u202e/);
	expect(show).not.toContain("\x1b");
	f.grant.abort();
	await expect(f.session.prompt("/agents show project:audit")).rejects.toThrow(/unavailable/);
	await f.session.prompt("/agents");
	expect(f.notify.mock.calls[2][0]).not.toContain("Project");
	await f.session.prompt("/agents show global:audit");
	expect(f.notify.mock.calls[3][0]).toContain("Global private");
	expect(f.input).not.toHaveBeenCalled();
	expect(existsSync(f.profiles)).toBe(false);
	f.unchanged();
});

test("show resolves wildcard against native exclusions and distinguishes direct shell policies", async () => {
	const f = await fixture("actions");
	await f.bind();
	for (const [name, policy] of Object.entries({
		author: `exact ${JSON.stringify(['printf "a, b"', "npm run check"])}`,
		denied: "deny all",
		open: "unrestricted",
	})) {
		await f.session.prompt(`/agents show global:${name}`);
		const show = f.notify.mock.lastCall![0];
		expect(show).toContain("No sandbox");
		expect(show).toContain("run commands with your privileges");
		expect(show).toContain("Allowed tools: bash, write, grep\n");
		expect(show).toContain(`Direct shell commands: ${policy}\n`);
		expect(show).toContain("tools: *");
	}
	await f.session.prompt("/agents show global:audit");
	expect(f.notify.mock.lastCall![0]).toContain("Direct shell commands (no shell tool enabled): unrestricted");
	f.unchanged();
});

test("direct RPC edits preserve independent overrides and definitions across same-stem sources", async () => {
	const f = await fixture();
	await f.bind();
	const file = join(f.project, "audit.md");
	const before = readFileSync(file);
	const edit = async (args: string, route: string) => {
		await f.session.prompt(`/agents ${args}`);
		expect(f.notify).toHaveBeenLastCalledWith(expect.stringContaining(route), "info");
	};
	await edit("model project:audit faux/other", "faux/other (global); thinking: off (parent)");
	await edit("thinking project:audit high", "faux/other (global); thinking: off (global, clamped from high)");
	await edit("show global:audit", "faux/parent (parent); thinking: off (parent)");
	await edit("model project:audit default", "faux/parent (parent); thinking: off (global, clamped from high)");
	await edit("model global:audit faux/other", "faux/other (global)");
	await edit("thinking project:audit default", "faux/parent (parent); thinking: off (parent)");
	await edit("thinking global:audit low", "clamped from low");
	await edit("reset global:audit", "faux/parent (parent); thinking: off (parent)");
	const profiles = readdirSync(f.profiles);
	expect(profiles).toHaveLength(2);
	for (const name of profiles) {
		expect(Object.keys(JSON.parse(readFileSync(join(f.profiles, name), "utf8")))).toEqual(["key", "digest"]);
	}
	expect(readFileSync(file)).toEqual(before);
	expect(f.select).not.toHaveBeenCalled();
	f.unchanged();
});

test("model and effort pickers require explicit choices and preserve saved data on failed publication", async () => {
	const f = await fixture();
	await f.bind();
	await f.session.prompt("/agents model global:audit");
	await f.session.prompt("/agents thinking global:audit");
	expect(existsSync(f.profiles)).toBe(false);
	expect(f.notify).not.toHaveBeenCalled();
	f.select.mockImplementation(async (_title, choices) =>
		choices.find((item) => item === "faux/other" || item === "high"),
	);
	await f.session.prompt("/agents model global:audit");
	await f.session.prompt("/agents thinking global:audit");
	expect(f.notify).toHaveBeenLastCalledWith(
		expect.stringContaining("faux/other (global); thinking: off (global, clamped from high)"),
		"info",
	);
	const [name] = readdirSync(f.profiles);
	const path = join(f.profiles, name);
	const before = readFileSync(path);
	vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
		throw new Error("failed");
	});
	await expect(f.session.prompt("/agents model global:audit default")).rejects.toThrow(/profile/);
	expect(readFileSync(path)).toEqual(before);
	expect(readdirSync(f.profiles)).toEqual([name]);
	f.select.mockResolvedValue("default");
	await f.session.prompt("/agents model global:audit");
	await f.session.prompt("/agents thinking global:audit");
	expect(Object.keys(JSON.parse(readFileSync(path, "utf8")))).toEqual(["key", "digest"]);
	f.unchanged();
});

test("unknown and malformed override inputs cannot write or submit", async () => {
	const f = await fixture();
	await f.bind();
	for (const args of [
		"model",
		"model audit faux/other",
		"model global:audit other",
		"model global:audit faux/missing",
		"thinking project:audit auto",
		"reset project:audit extra",
		"reset global:other",
	]) {
		await expect(f.session.prompt(`/agents ${args}`)).rejects.toThrow(/Usage|unavailable|Unknown/);
	}
	f.select.mockResolvedValue("forged");
	await expect(f.session.prompt("/agents model global:audit")).rejects.toThrow(/unavailable/);
	await expect(f.session.prompt("/agents thinking global:audit")).rejects.toThrow(/Unknown/);
	expect(existsSync(f.profiles)).toBe(false);
	f.unchanged();
});

test("model picker cannot save a withdrawn physical option or supersede a newer reset", async () => {
	const f = await fixture();
	await f.bind();
	const { session } = f;
	const pick = Promise.withResolvers<string>();
	f.select.mockReturnValue(pick.promise);
	const pending = session.prompt("/agents model global:audit");
	const physical = vi.spyOn(session.modelRuntime, "getPhysicalModel").mockReturnValue(undefined);
	pick.resolve("faux/other");
	await expect(pending).rejects.toThrow(/unavailable/);
	await expect(session.prompt("/agents model global:audit faux/other")).rejects.toThrow(/unavailable/);
	physical.mockRestore();
	const stale = session.prompt("/agents model global:audit");
	await session.prompt("/agents reset global:audit");
	await expect(stale).rejects.toThrow(/Stale/);
	expect(existsSync(f.profiles)).toBe(false);
	f.unchanged();
});

test.each(["thinking", "model"])("session abort invalidates a pending %s picker without preflight", async (field) => {
	const f = await fixture();
	await f.bind();
	const pick = Promise.withResolvers<string>();
	f.select.mockReturnValue(pick.promise);
	const pending = f.session.prompt(`/agents ${field} global:audit`);
	const signal = f.select.mock.calls[0][2]?.signal;
	await f.session.abort();
	pick.resolve(field === "thinking" ? "high" : "faux/other");
	await expect(pending).rejects.toThrow(/Stale|aborted/i);
	expect(signal?.aborted).toBe(true);
	expect(f.notify).not.toHaveBeenCalled();
	expect(existsSync(f.profiles)).toBe(false);
	await f.session.prompt(`/agents ${field} global:audit`);
	expect(f.notify).toHaveBeenCalledOnce();
	f.unchanged();
});

test("a concurrent edit to a different source does not invalidate the picker", async () => {
	const f = await fixture();
	await f.bind();
	const { session: other } = await f.open();
	onTestFinished(() => other.shutdown());
	await other.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	const pick = Promise.withResolvers<string>();
	f.select.mockReturnValue(pick.promise);
	const pending = f.session.prompt("/agents model project:audit");
	await other.prompt("/agents thinking global:audit high");
	pick.resolve("faux/other");
	await pending;
	expect(f.notify).toHaveBeenCalledWith(expect.stringContaining("faux/other (global)"), "info");
	expect(readdirSync(f.profiles)).toHaveLength(2);
});

test.each(["create", "replace", "reset", "create-reset", "digest"])(
	"pending picker respects another session's %s",
	async (action) => {
		const f = await fixture();
		await f.bind();
		if (action === "digest") fs.appendFileSync(join(f.project, "audit.md"), " changed");
		const { session: other } = await f.open();
		onTestFinished(() => other.shutdown());
		await other.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
		if (action !== "create" && action !== "create-reset") await other.prompt("/agents thinking project:audit low");
		const pick = Promise.withResolvers<string>();
		f.select.mockReturnValue(pick.promise);
		const pending = f.session.prompt("/agents thinking project:audit");
		expect(f.select).toHaveBeenCalledOnce();
		await other.prompt(action === "reset" ? "/agents reset project:audit" : "/agents thinking project:audit high");
		if (action === "create-reset") await other.prompt("/agents reset project:audit");
		const snapshot = () => readdirSync(f.profiles).map((name) => readFileSync(join(f.profiles, name), "utf8"));
		const before = snapshot();
		expect(before).toHaveLength(1);
		const reset = action === "reset" || action === "create-reset";
		if (reset) expect(Object.keys(JSON.parse(before[0]))).toEqual(["key", "digest"]);
		pick.resolve(reset ? "low" : "default");
		await expect(pending).rejects.toThrow(/profile/i);
		expect(snapshot()).toEqual(before);
		expect(f.notify).not.toHaveBeenCalled();
		f.unchanged();
	},
);

test.each(["withdraw", "branch", "reload", "busy", "abort"])(
	"%s while picking prevents publication",
	async (action) => {
		const f = await fixture();
		await f.bind();
		const { session } = f;
		const controller = new AbortController();
		const pick = Promise.withResolvers<string>();
		f.select.mockReturnValue(pick.promise);
		const pending = session.prompt("/agents thinking project:audit", { preflightSignal: controller.signal });
		expect(f.select).toHaveBeenCalledOnce();
		if (action === "withdraw") f.grant.abort();
		if (action === "branch") {
			const target = session.sessionManager.appendCustomEntry("target", {});
			session.sessionManager.appendCustomEntry("leaf", {});
			await session.navigateTree(target);
		}
		if (action === "reload") await session.reload();
		if (action === "busy") vi.spyOn(session, "isIdle", "get").mockReturnValue(false);
		if (action === "abort") controller.abort();
		pick.resolve("high");
		await expect(pending).rejects.toThrow(/unavailable|Stale|busy|aborted/i);
		expect(existsSync(f.profiles)).toBe(false);
		expect(f.notify).not.toHaveBeenCalled();
		if (action !== "branch" && action !== "reload") f.unchanged();
	},
);

test.each(["steer", "followUp"] as const)("activation veto preserves %s queue until dequeue", async (behavior) => {
	const f = await fixture("disabled");
	await f.bind();
	const { session } = f;
	const command = " /agents\trun global:audit private";
	await session[behavior](command);
	await session.steer("/agents-extra");
	await session.followUp("ordinary");
	await session.reload();
	await session.subagentExecutionStatus({ customAgents: "global" });
	const beforeTeardown = vi.fn();
	await expect(session.reload({ beforeTeardown })).rejects.toThrow(/Dequeue.*\/agents/);
	expect(beforeTeardown).not.toHaveBeenCalled();
	expect(session.classifySubagentCommand(command)).toBeUndefined();
	expect(session.clearQueue()).toEqual({
		steering: behavior === "steer" ? [command, "/agents-extra"] : ["/agents-extra"],
		followUp: behavior === "followUp" ? [command, "ordinary"] : ["ordinary"],
	});
	f.unchanged();
	// A synchronous dequeue from the queue notification must clear the underlying agent too.
	const unsubscribe = session.subscribe((event) => {
		if (event.type === "queue_update" && session.pendingMessageCount) session.clearQueue();
	});
	await session[behavior](command);
	unsubscribe();
	expect(session.agent.hasQueuedMessages()).toBe(false);
	await session.steer("/agents-extra");
	await session.followUp("ordinary");
	await session.reload();
	expect(session.classifySubagentCommand(command)).toBe("agents");
	expect(session.clearQueue()).toEqual({ steering: ["/agents-extra"], followUp: ["ordinary"] });
	const sends: string[] = [];
	// Reload resets dynamically registered API providers.
	const transport = registerFauxProvider({ api: f.run.faux.api, models: f.run.models });
	onTestFinished(() => transport.unregister());
	transport.setResponses([
		(context) => {
			sends.push(JSON.stringify(context.messages));
			return fauxAssistantMessage("done");
		},
	]);
	await session.prompt("safe");
	expect(sends).toEqual([expect.stringContaining("safe")]);
	expect(sends[0]).not.toContain("run global:audit private");
});

test("activation waits for a pending queue transformation and checks the expanded text", async () => {
	const f = await fixture("disabled");
	await f.bind();
	await f.session.subagentExecutionStatus({ customAgents: "global" });
	const held = Promise.withResolvers<void>();
	f.input.mockReturnValueOnce(held.promise);
	const pending = f.session.followUp("transform");
	try {
		await expect(f.session.reload()).rejects.toThrow(/Wait for queued input/);
	} finally {
		held.resolve();
		await pending;
	}
	await expect(f.session.reload()).rejects.toThrow(/Dequeue/);
	expect(f.session.clearQueue().followUp).toEqual(["/agents"]);
	f.unchanged();
	await f.session.reload();
	expect(f.session.classifySubagentCommand("/agents")).toBe("agents");
});

test("no channel, malformed, queued, extension and expanded controls never submit", async () => {
	const f = await fixture();
	const { session } = f;
	await expect(session.prompt("/agents")).rejects.toThrow(/UI channel/);
	await f.bind();
	for (const action of ["show audit", "show global:other", "show global:audit extra", "run global:audit"]) {
		await expect(session.prompt(`/agents ${action}`)).rejects.toThrow(/Usage|unavailable/);
	}
	await expect(session.steer(" /agents")).rejects.toThrow(/Cannot queue/);
	await expect(session.followUp("/agents show global:audit")).rejects.toThrow(/Cannot queue/);
	await expect(session.sendUserMessage("/agents", { expandPromptTemplates: true })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt("/agents", { streamingBehavior: "steer" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt("/agents", { expandPromptTemplates: false })).rejects.toThrow(/Cannot queue/);
	await expect(
		session.prompt("/agents", { images: [{ type: "image", mimeType: "image/png", data: "" }] }),
	).rejects.toThrow(/text only/);
	expect(f.input).not.toHaveBeenCalled();
	await expect(session.prompt("transform")).rejects.toThrow(/Cannot queue/);
	const filePath = join(f.cwd, "alias.md");
	const sourceInfo = createSyntheticSourceInfo(filePath, { source: "local", scope: "user", baseDir: f.cwd });
	const template = { name: "alias", description: "", content: "/agents", sourceInfo, filePath };
	const templates = vi.spyOn(session, "promptTemplates", "get").mockReturnValue([template]);
	await expect(session.prompt("/alias")).rejects.toThrow(/Cannot queue/);
	const streaming = vi.spyOn(session, "isStreaming", "get").mockReturnValue(true);
	for (const streamingBehavior of ["steer", "followUp"] as const) {
		for (const text of ["transform", "/alias"]) {
			await expect(session.prompt(text, { streamingBehavior })).rejects.toThrow(/Cannot queue or expand \/agents/);
		}
	}
	streaming.mockRestore();
	templates.mockReturnValue([{ ...template, name: "agents" }]);
	await expect(session.prompt("/agents")).rejects.toThrow(/conflicts/);
	expect(f.notify).not.toHaveBeenCalled();
	f.unchanged();
});

test.each(["legacy", "off", "collision"] as const)("%s extension ownership", async (mode) => {
	const f = await fixture(mode);
	await f.bind();
	expect(f.session.classifySubagentCommand("/agents-extra")).toBeUndefined();
	if (mode === "collision") {
		await expect(f.session.prompt("/agents")).rejects.toThrow(/conflicts/);
		expect(f.handler).not.toHaveBeenCalled();
	} else {
		await f.session.prompt("/agents");
		expect(f.handler).toHaveBeenCalledOnce();
	}
	f.unchanged();
});

test.each(["print", "json"] as const)("%s refuses the entire batch before the first prompt", async (mode) => {
	const f = await fixture(mode);
	await f.bind();
	await expect(f.session.prompt("/agents")).rejects.toThrow(/UI channel/);
	const { modelRuntime, settingsManager, resourceLoader } = f.session;
	const services = { cwd: f.cwd, agentDir: f.cwd, modelRuntime, settingsManager, resourceLoader, diagnostics: [] };
	const runtime = new AgentSessionRuntime(f.session, services, async () => {
		throw new Error("Unexpected replacement");
	});
	const error = vi.spyOn(console, "error").mockImplementation(() => {});
	const result = await runPrintMode(runtime, {
		mode: mode === "print" ? "text" : "json",
		initialMessage: "first",
		messages: ["/agents show project:audit"],
	});
	expect(result).toBe(1);
	expect(error).toHaveBeenCalledWith("Manual /agents is unavailable in print and JSON modes.");
	expect(f.input).not.toHaveBeenCalled();
	f.unchanged();
});
