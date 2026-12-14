import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools, type TranscriptContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const command = "printf allowed > checked";
const report = {
	status: "completed",
	summary: "Wrote draft and ran check",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
};

test.each(["foreground", "background"])("manual %s wildcard worker respects action limits", async (mode) => {
	const run = await createHarness({ models: [{ id: "parent", contextWindow: 50000 }] });
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const dir = join(cwd, "custom-agents");
	mkdirSync(dir, { recursive: true });
	writeFileSync(
		join(dir, "author.md"),
		`---\nname: author\ndescription: Write drafts\ntools: "*"\ncommands: ["${command}"]\n---\nWrite and check drafts.`,
	);
	const { modelRuntime, resourceLoader } = run.session;
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		modelRuntime,
		model: modelRuntime.getModel("faux", "parent")!,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "rpc",
		excludeTools: ["edit"],
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: { customAgents: "global", backgroundExecution: mode === "background" },
		}),
	});
	onTestFinished(() => session.shutdown());
	const notify = vi.fn();
	await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
	const sends: TranscriptContext[] = [];
	const responses = [
		fauxAssistantMessage(fauxToolCall("write", { path: "draft", content: "first" }), { stopReason: "toolUse" }),
		fauxAssistantMessage(fauxToolCall("bash", { command }), { stopReason: "toolUse" }),
		fauxAssistantMessage(fauxToolCall("bash", { command: `${command}; touch denied` }), { stopReason: "toolUse" }),
		fauxAssistantMessage(fauxToolCall("edit", { path: "draft", edits: [{ oldText: "first", newText: "changed" }] }), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage(JSON.stringify(report)),
	];
	run.setResponses(
		responses.map((response) => (context: TranscriptContext) => {
			sends.push(context);
			return response;
		}),
	);
	const receipt = vi.fn(async (_id: string) => {});
	await session.prompt("/agents run global:author Write and check a draft", {
		source: "rpc",
		manualTaskReceipt: receipt,
	});
	if (mode === "background") {
		const manager = session.subagentTaskManager!;
		await manager.drain();
		expect(receipt).toHaveBeenCalledOnce();
		expect(manager.list()).toMatchObject([
			{ id: receipt.mock.calls[0][0], agent: "global:author", required: false, detached: true, state: "completed" },
		]);
	} else {
		expect(receipt).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith(expect.stringContaining(report.summary), "info");
	}
	expect(sends).toHaveLength(responses.length);
	for (const { messages } of sends) {
		const tools = getCurrentTools(messages).map((tool) => tool.name);
		expect(tools).toEqual(expect.arrayContaining(["write", "bash"]));
		for (const name of ["edit", "custom_agent", "task_start"]) expect(tools).not.toContain(name);
	}
	const errors = sends.at(-1)!.messages.flatMap((m) => (m.role === "toolResult" && m.isError ? [m.toolName] : []));
	expect(errors).toEqual(["bash", "edit"]);
	expect(readFileSync(join(cwd, "draft"), "utf8")).toBe("first");
	expect(readFileSync(join(cwd, "checked"), "utf8")).toBe("allowed");
	expect(existsSync(join(cwd, "denied"))).toBe(false);
});
