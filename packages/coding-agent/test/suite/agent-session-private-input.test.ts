import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import { convertToLlm } from "../../src/core/messages.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { runPrintMode } from "../../src/modes/print-mode.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const wrap = "/session-wrap sprint sentinel";
const learning = "/learning capture sentinel";

async function fixture(owner: "extension" | "template" | "native" | "off" | "legacy") {
	const handler = vi.fn(async () => {});
	const seen: string[] = [];
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			(pi) => {
				if (owner === "extension") pi.registerCommand("session-wrap", { handler });
				if (owner !== "template") pi.registerCommand("learning", { handler });
				pi.on("input", async ({ text }) => {
					seen.push(text);
					if (text === "transform") return { action: "transform", text: wrap };
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	if (owner === "native") {
		const dir = join(cwd, "custom-agents");
		mkdirSync(dir, { recursive: true });
		for (const name of ["retro", "handoff"]) {
			writeFileSync(
				join(dir, `${name}.md`),
				`---\nname: ${name}\ndescription: Inspect ${name}\ncommand: ${name}\ntools: [read]\n---\nInspect`,
			);
		}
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
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: owner === "legacy" ? "legacy" : "managed",
			subagentTasks: { customAgents: owner === "off" ? "off" : "global", nativeWrap: owner === "native" },
		}),
	});
	onTestFinished(async () => session.shutdown());
	await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	const templates = owner === "template" ? ["session-wrap", "learning", "alias"] : ["alias"];
	vi.spyOn(session, "promptTemplates", "get").mockReturnValue(
		templates.map((name) => ({
			name,
			description: name,
			content: learning,
			filePath: cwd,
			sourceInfo: { path: cwd, source: "local", scope: "user" as const, origin: "top-level" as const },
		})),
	);
	return { session, seen, handler };
}

test.each(["extension", "template", "native", "off", "legacy"] as const)("private reservation: %s", async (owner) => {
	const { session, seen, handler } = await fixture(owner);
	const reason = owner === "native" ? /Native/ : owner === "off" || owner === "legacy" ? /disabled/ : /conflicts/;
	await expect(session.prompt(wrap)).rejects.toThrow(reason);
	if (owner === "native") {
		expect(session.getCustomAgentShortcuts().map(({ name }) => name)).toEqual(
			expect.arrayContaining(["retro", "handoff"]),
		);
		expect(session.listSubagentTasks()).toEqual([]);
	}
	await expect(session.prompt("/learning grant")).rejects.toThrow(owner === "legacy" ? /managed/ : /conflicts/);
	const reflect = "/learning reflect";
	await expect(session.prompt(reflect)).rejects.toThrow(owner === "legacy" ? /managed/ : /conflicts/);
	await expect(session.prompt(reflect, { source: "extension" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(reflect, { streamingBehavior: "followUp" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(reflect, { expandPromptTemplates: false })).rejects.toThrow(/Cannot queue/);
	await expect(
		session.prompt(reflect, { images: [{ type: "image", data: "", mimeType: "image/png" }] }),
	).rejects.toThrow(/text only/);
	await expect(session.steer(reflect)).rejects.toThrow(/Cannot queue/);
	await expect(session.followUp(reflect)).rejects.toThrow(/Cannot queue/);
	for (const text of [
		learning,
		"/learning grant sentinel",
		"/learning  grant",
		"/learning grant\n",
		` ${reflect}`,
		`${reflect} sentinel`,
		"/learning  reflect",
		"/Learning reflect",
		` ${wrap}`,
		"/SESSION-WRAP sprint sentinel",
		"/learning:sentinel",
		"/learning\u200bsecret sentinel",
		"\u0000/learning sentinel",
		"\x1b[31m/session-wrap sprint sentinel",
		"/session-wrap\tsprint sentinel",
		"/session\u2060-wrap sprint sentinel",
		"/session-wrap!sentinel",
	]) {
		expect(session.classifySubagentCommand(text)).toBe("workflow");
		await expect(session.prompt(text)).rejects.toThrow(/Private command/);
		await expect(session.steer(text)).rejects.toThrow(/Cannot queue/);
		await expect(session.followUp(text)).rejects.toThrow(/Cannot queue/);
	}
	expect(session.classifySubagentCommand("/learningcurve")).toBeUndefined();
	await expect(session.prompt(wrap, { streamingBehavior: "steer" })).rejects.toThrow(/Cannot queue/);
	await expect(session.sendUserMessage(wrap)).rejects.toThrow(/Cannot queue/);
	expect(seen).toEqual([]);
	await expect(session.prompt("transform")).rejects.toThrow(/Cannot queue/);
	await expect(session.followUp("/alias")).rejects.toThrow(/Cannot queue/);
	expect(seen).toEqual(["transform", "/alias"]);
	expect(handler).not.toHaveBeenCalled();
	expect(session.messages).toEqual([]);
	expect(session.clearQueue()).toEqual({ steering: [], followUp: [] });
	expect(JSON.stringify(session.sessionManager.getEntries())).not.toContain("sentinel");
});

test("private commands in historical user entries or replacements are not replayed", async () => {
	const run = await createHarness();
	onTestFinished(run.cleanup);
	const manager = SessionManager.inMemory(run.tempDir);
	const user = { role: "user", content: wrap, timestamp: 1 } as const;
	manager.appendMessage(user);
	const target = manager.appendMessage({ ...user, content: "safe" });
	manager.appendContextEdit(target, { content: [{ type: "text", text: learning }] });
	expect(JSON.stringify(manager.getEntries())).toContain("sentinel");
	expect(manager.buildSessionProjection().messages).toEqual([]);
	expect(convertToLlm([user])).toEqual([]);
	const { session } = await createAgentSession({
		cwd: run.tempDir,
		agentDir: run.tempDir,
		sessionManager: manager,
		settingsManager: SettingsManager.inMemory(),
		modelRuntime: run.session.modelRuntime,
		resourceLoader: run.session.resourceLoader,
		model: run.getModel(),
	});
	onTestFinished(() => session.shutdown());
	let request = "";
	run.setResponses([
		(context) => {
			request = JSON.stringify(context.messages);
			return fauxAssistantMessage("ok");
		},
	]);
	await session.prompt("next request");
	expect(request).toContain("next request");
	expect(request).not.toContain("sentinel");
});

test.each(["json", "text"] as const)("%s refuses the batch before processing earlier prompts", async (mode) => {
	const { session, seen } = await fixture("off");
	const errors = vi.spyOn(console, "error").mockImplementation(() => {});
	onTestFinished(() => {
		errors.mockRestore();
	});
	const runtime = { session, setRebindSession: vi.fn(), dispose: vi.fn() } as unknown as AgentSessionRuntime;
	expect(await runPrintMode(runtime, { mode, initialMessage: "first", messages: [learning] })).toBe(1);
	expect(seen).toEqual([]);
	expect(JSON.stringify(errors.mock.calls)).not.toContain("sentinel");
});
