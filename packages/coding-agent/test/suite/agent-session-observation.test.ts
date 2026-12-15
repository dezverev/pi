import { mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type ToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { expect, onTestFinished, test } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { builtInExtensions } from "../../src/extensions/index.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

async function fixture(mode = "direct", automatic = false) {
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			...(mode === "tui" ? builtInExtensions : []),
			(pi) => {
				if (mode === "context") pi.on("context", () => ({ messages: [] }));
				if (mode === "redact-end")
					pi.on("tool_execution_end", (event) => {
						event.result.content = [];
					});
				if (mode === "redact-start")
					pi.on("message_start", ({ message }) => {
						if (message.role === "toolResult") message.content = [];
					});
				if (mode === "redact") pi.on("tool_result", () => ({ content: [{ type: "text", text: "hidden" }] }));
				if (mode === "transform") pi.on("input", () => ({ action: "transform", text: "edited" }));
				if (mode === "blocked") pi.on("tool_call", () => ({ block: true, reason: "blocked" }));
				if (mode === "override" || mode === "nested")
					pi.registerTool({
						name: mode === "nested" ? "outer" : "write",
						label: "Synthetic",
						description: "Synthetic",
						parameters: Type.Object({}),
						async execute(_id, _args, _signal, _update, ctx) {
							if (mode === "nested") await ctx.executeTool("write", { path: "nested.txt", content: "nested" });
							return { content: [{ type: "text", text: "success" }], details: {} };
						},
					});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = join(realpathSync(run.tempDir), "project");
	mkdirSync(join(cwd, ".git"), { recursive: true });
	const { modelRuntime, resourceLoader } = run.session;
	const trust = new AbortController();
	const { session } = await createAgentSession({
		cwd,
		agentDir: run.tempDir,
		modelRuntime,
		resourceLoader,
		model: modelRuntime.getModel("faux", "parent")!,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: mode === "short" ? "print" : mode === "tui" ? "interactive" : "rpc",
		authorizeCustomAgentProject: () => ({ signal: trust.signal, isTrusted: () => mode !== "denied" }),
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: mode === "legacy" ? "legacy" : "managed",
			subagentTasks: {
				observeLearning: mode !== "off",
				reflectAfterRecheck: automatic,
				backgroundExecution: mode === "background" || mode === "broken",
			},
			shellCommandPrefix: mode === "prefix" ? "exit 0" : undefined,
		}),
	});
	onTestFinished(() => session.shutdown());
	const notifications: string[] = [];
	if (automatic || mode === "direct" || mode === "tui") {
		await session.bindExtensions({
			mode: mode === "tui" ? "tui" : "rpc",
			uiContext: createTestUiContext({
				notify(message) {
					notifications.push(message);
					if (mode === "broken") throw new Error("unavailable");
				},
			}),
		});
	}
	const events: string[] = [];
	session.subscribe((event) => {
		if (event.type === "agent_settled") events.push(event.type);
		if (event.type === "task_run_outcome") events.push(event.outcome);
	});
	return { run, session, cwd, trust, events, notifications };
}

function call(name: string, args: ToolCall["arguments"]) {
	return fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
}
const write = () => call("write", { path: "private.txt", content: "private value" });
const check = () => call("bash", { command: "npm run check" });
const done = () => fauxAssistantMessage("done");

function installCheck(cwd: string) {
	writeFileSync(
		join(cwd, "package.json"),
		JSON.stringify({ scripts: { check: `node -e "process.exit(require('fs').existsSync('private.txt') ? 0 : 1)"` } }),
	);
}

test("direct RPC run retains only native facts and one matched retry until the next run", async () => {
	const { run, cwd, session, events, notifications } = await fixture();
	installCheck(cwd);
	run.setResponses([check(), write(), check(), done(), fauxAssistantMessage("npm run check failed then passed")]);
	await session.prompt("private task", { source: "rpc" });
	expect(events).toEqual(["agent_settled"]);
	expect(readdirSync(cwd).sort()).toEqual([".git", "package.json", "private.txt"]);
	const summary = session.getLastLearningSummary();
	expect(summary).toEqual({
		completed: true,
		observations: [
			{ category: "check", outcome: "failure" },
			{ category: "write", outcome: "success" },
			{ category: "check", outcome: "success" },
		],
		omitted: 0,
		match: {
			category: "check",
			keywords: ["npm", "check"],
			occurrence: expect.any(String),
			observation: expect.stringContaining("Cause unknown"),
		},
	});
	expect(JSON.stringify(summary)).not.toMatch(/private|npm run check/u);
	summary!.observations[0].outcome = "success";
	expect(session.getLastLearningSummary()?.observations[0].outcome).toBe("failure");
	expect(notifications).toEqual([]);
	const history = JSON.stringify(session.sessionManager.getEntries());
	const dispositions: string[] = [];
	await session.prompt("/learning reflect", { source: "rpc", preflightResult: (result) => dispositions.push(result) });
	expect(dispositions).toEqual(["handled"]);
	expect(notifications).toHaveLength(1);
	expect(notifications[0]).toContain("check: failure → write: success → check: success");
	expect(notifications[0]).toMatch(/Cause unknown\.[\s\S]*Next:/u);
	expect(notifications[0]).not.toMatch(/private|npm run check/u);
	expect(JSON.stringify(session.sessionManager.getEntries())).toBe(history);
	expect(session.getLastLearningSummary()?.completed).toBe(true);
	expect(events).toEqual(["agent_settled"]);
	await session.prompt("again");
	expect(session.getLastLearningSummary()).toBeUndefined();
});

test.each(["tui", "background", "broken", "off"])("matched automatic reflection: %s", async (mode) => {
	const { run, cwd, session, events, notifications } = await fixture(mode, true);
	installCheck(cwd);
	run.setResponses([check(), write(), check(), mode === "background" ? fauxAssistantMessage(" ") : done()]);
	await session.prompt("attempt");
	if (mode === "background") {
		expect(events).toEqual(["verified", "agent_settled"]);
		expect(notifications).toEqual([expect.stringContaining("reflection skipped")]);
		return;
	}
	expect(events).toEqual(mode === "broken" ? ["verified", "agent_settled"] : ["agent_settled"]);
	expect(notifications).toEqual(mode === "off" ? [] : [expect.stringContaining("same check then passed")]);
	if (mode === "tui") {
		await session.prompt("/learning reflect");
		expect(notifications).toEqual([notifications[0], notifications[0]]);
		expect(JSON.stringify(session.messages)).not.toMatch(/Local reflection|\/learning/u);
		expect(events).toEqual(["agent_settled"]);
	}
});

test("failed edit and successful edit survive an incomplete answer without changing settlement", async () => {
	const { run, session, events } = await fixture("background");
	const edit = () => call("edit", { path: "private.txt", edits: [{ oldText: "private", newText: "changed" }] });
	run.setResponses([edit(), write(), edit(), fauxAssistantMessage(" ")]);
	await session.prompt("attempt");
	expect(session.getLastLearningSummary()).toEqual({
		completed: false,
		observations: [
			{ category: "edit", outcome: "failure" },
			{ category: "write", outcome: "success" },
			{ category: "edit", outcome: "success" },
		],
		omitted: 0,
	});
	expect(events).toEqual(["verified", "agent_settled"]);
});

test("native timeout does not establish failure and unrelated commands are omitted", async () => {
	const { run, session, cwd, notifications } = await fixture("direct", true);
	writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { check: "sleep 1" } }));
	run.setResponses([
		call("bash", { command: "npm run check", timeout: 0.01 }),
		call("bash", { command: "true" }),
		done(),
	]);
	await session.prompt("attempt");
	expect(session.getLastLearningSummary()).toEqual({
		completed: true,
		observations: [{ category: "check", outcome: "timeout" }],
		omitted: 1,
	});
	expect(notifications).toEqual([]);
	await session.prompt("/learning reflect");
	expect(notifications).toEqual([expect.stringContaining("Omitted: 1")]);
});

test.each([
	"off",
	"legacy",
	"short",
	"denied",
	"extension",
	"transform",
	"context",
	"replace-context",
	"redact",
	"redact-end",
	"redact-start",
	"blocked",
	"override",
	"nested",
	"prefix",
])("no evidence from %s", async (mode) => {
	const { run, session, cwd } = await fixture(mode);
	if (mode === "replace-context") session.agent.transformContext = async () => [];
	let action = write();
	if (mode === "nested") action = call("outer", {});
	if (mode === "override") action = call("write", {});
	if (mode === "prefix") action = check();
	run.setResponses([action, done()]);
	await session.prompt("attempt", { source: mode === "extension" ? "extension" : "rpc" });
	if (mode === "off") expect(readFileSync(join(cwd, "private.txt"), "utf8")).toBe("private value");
	if (mode === "nested") expect(readFileSync(join(cwd, "nested.txt"), "utf8")).toBe("nested");
	expect(session.getLastLearningSummary()).toBeUndefined();
});

test.each(["trust", "settings", "checkout", "edit", "compact", "move", "reload", "shutdown", "queue"])(
	"withdraw last observation on %s",
	async (reason) => {
		const { run, session, cwd, trust } = await fixture();
		run.setResponses([write(), done()]);
		await session.prompt("attempt");
		expect(session.getLastLearningSummary()?.completed).toBe(true);
		const first = session.sessionManager
			.getBranch()
			.find((entry) => entry.type === "message" && entry.message.role === "user")!;
		if (reason === "trust") trust.abort();
		if (reason === "settings") {
			session.settingsManager.setProjectTrusted(false);
			session.settingsManager.setProjectTrusted(true);
		}
		if (reason === "checkout") renameSync(join(cwd, ".git"), join(cwd, "old"));
		if (reason === "edit") session.sessionManager.appendContextEdit(first.id, null);
		if (reason === "compact") session.sessionManager.appendCompaction("summary", first.id, 100);
		if (reason === "move") await session.navigateTree(first.id);
		if (reason === "reload") await session.reload();
		if (reason === "shutdown") await session.shutdown();
		if (reason === "queue") {
			await session.followUp("later");
			await expect(session.prompt("/learning reflect")).rejects.toThrow(/Session busy/);
			session.clearQueue();
		}
		expect(session.getLastLearningSummary()).toBeUndefined();
	},
);

test.each(["abort", "steer", "trust"])("discard live evidence on %s", async (reason) => {
	const { run, session, trust } = await fixture();
	run.setResponses([write(), done(), done()]);
	let interrupt: Promise<unknown> | undefined;
	session.subscribe((event) => {
		if (event.type !== "tool_execution_end") return;
		if (reason === "trust") interrupt = Promise.resolve(trust.abort());
		else interrupt = reason === "abort" ? session.abort() : session.steer("new");
	});
	await session.prompt("attempt");
	expect(interrupt).toBeDefined();
	await interrupt;
	expect(session.getLastLearningSummary()).toBeUndefined();
});
