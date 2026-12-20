import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentSession } from "../../src/core/agent-session.ts";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import type { TaskTools } from "../../src/core/subagents/task-tools.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createHarness, type Harness } from "./harness.ts";

let harness: Harness;
let session: AgentSession;
let controls: TaskTools;

beforeEach(async () => {
	harness = await createHarness({ models: [{ id: "parent" }, { id: "scout" }] });
	const cwd = harness.tempDir;
	const agentDir = join(cwd, "agent");
	const profile = join(agentDir, "subagents", "readsubagent");
	mkdirSync(join(cwd, ".git"), { recursive: true });
	mkdirSync(profile, { recursive: true });
	const model = harness.getModel();
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				[model.provider]: {
					baseUrl: model.baseUrl,
					api: harness.faux.api,
					apiKey: "faux-key",
					models: harness.models,
				},
			},
		}),
	);
	writeFileSync(
		join(profile, "settings.json"),
		JSON.stringify({ defaultProvider: model.provider, defaultModel: "scout" }),
	);
	const settingsManager = SettingsManager.inMemory({
		subagentExecutionMode: "managed",
		subagentTasks: { backgroundExecution: true },
	});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noExtensions: true,
		extensionFactories: [createCodemodeExtension({ mode: "on" })],
	});
	await resourceLoader.reload();
	({ session } = await createAgentSession({
		cwd,
		agentDir,
		model,
		modelRuntime: harness.session.modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "interactive",
		tools: ["readsubagent", "ls", "codemode", "task_start", "task_status", "task_wait", "task_result", "task_cancel"],
	}));
	controls = (session as unknown as { _taskTools: TaskTools })._taskTools;
});

afterEach(() => {
	session?.dispose();
	harness?.cleanup();
});

function turn(...calls: ReturnType<typeof fauxToolCall>[]) {
	return fauxAssistantMessage(calls, { stopReason: "toolUse" });
}

function scout() {
	return [
		turn(fauxToolCall("readsubagent", { question: "Locate config" })),
		fauxAssistantMessage("original scout report"),
	];
}

function lookup() {
	const [{ id }] = session.subagentTaskManager!.list();
	return turn(fauxToolCall("task_result", { id }));
}

test("a managed root sees the foreground diagnostic and can resume independent work", async () => {
	let observed = "";
	harness.setResponses([
		...scout(),
		turn(fauxToolCall("task_status", {})),
		lookup,
		(context) => {
			observed = JSON.stringify(context.messages.at(-1));
			return turn(fauxToolCall("ls", { path: "." }));
		},
		fauxAssistantMessage("finished"),
	]);
	await session.prompt("Find config");
	const [{ id, acknowledged }] = session.subagentTaskManager!.list();
	const results = session.messages.filter((message) => message.role === "toolResult");
	expect(results.map((message) => message.toolName)).toEqual(["readsubagent", "task_status", "task_result", "ls"]);
	expect(contentText(results[0].content)).toContain("original scout report");
	expect(JSON.parse(contentText(results[1].content)).tasks).toMatchObject([
		{ id, state: "completed", detached: false, resultAvailable: false },
	]);
	expect(results[2].isError).toBe(true);
	expect(observed).toMatch(/Foreground task .*original readsubagent tool response/);
	expect(observed).not.toMatch(/expired|deliveryToken|original scout report/);
	expect(results[3].isError).toBe(false);
	expect(JSON.stringify(session.messages.at(-1))).toContain("finished");
	expect(controls.notVerifiedReason).toBeUndefined();
	expect(controls.acknowledgmentCount).toBe(0);
	expect(controls.trackingEvidence).toBe(false);
	expect(acknowledged).toBe(false);
	expect(() => session.subagentTaskManager!.result(id)).toThrow();
});

test("acknowledging a detached report does not erase the same turn's foreground status", async () => {
	const manager = session.subagentTaskManager!;
	const prepare = session.agent.prepareNextTurnWithContext!;
	session.agent.prepareNextTurnWithContext = async (...args) => {
		await manager.drain();
		return prepare(...args);
	};
	harness.setResponses([
		...scout(),
		turn(fauxToolCall("task_start", { role: "readsubagent", request: { question: "Find the test" } })),
		fauxAssistantMessage("required worker report"),
		() => turn(fauxToolCall("task_result", { id: manager.list().find((task) => task.detached)!.id })),
		() => turn(fauxToolCall("task_status", { id: manager.list().find((task) => !task.detached)!.id })),
		() => turn(fauxToolCall("task_result", { id: manager.list().find((task) => !task.detached)!.id })),
		turn(fauxToolCall("ls", { path: "." })),
		fauxAssistantMessage("resumed after delivery"),
	]);
	await session.prompt("Find config and test");
	expect(controls.acknowledgmentCount).toBe(1);
	expect(manager.list().find((task) => task.detached)?.acknowledged).toBe(true);
	expect(controls.notVerifiedReason).toBeUndefined();
	expect(JSON.stringify(session.messages.at(-1))).toContain("resumed after delivery");
});

// #12: a guard explanation follows the diagnostic without extending polling or delivering a report.
test("does not extend polling for an earlier run's foreground task", async () => {
	harness.setResponses([...scout(), fauxAssistantMessage("first answer")]);
	await session.prompt("Find config");
	harness.setResponses([turn(fauxToolCall("task_status", {})), lookup, fauxAssistantMessage("Polling stopped.")]);
	await session.prompt("Inspect the last scout");
	expect(controls.notVerifiedReason).toBe("repeated_empty_task_controls");
	expect(JSON.stringify(session.messages.findLast((m) => m.role === "toolResult"))).toContain("Foreground task");
	expect(JSON.stringify(session.messages.at(-1))).toContain("Polling stopped.");
});

test("does not defer the stop with an outstanding required detached report", async () => {
	const manager = session.subagentTaskManager!;
	let requiredId = "";
	harness.setResponses([
		...scout(),
		async () => {
			const [{ id, runId }] = manager.list();
			const ticket = manager.reserve({
				owner: manager.owner,
				runId,
				turnId: "required-turn",
				callId: "required-call",
				role: "readsubagent",
				title: "required",
				model: "scout",
				thinking: "off",
				cwd: harness.tempDir,
				recheck() {},
				execute: async () => ({ state: "completed", value: "required report" }),
			});
			requiredId = ticket.id;
			ticket.commit();
			await manager.drain();
			return turn(fauxToolCall("task_status", { id }));
		},
		() => turn(fauxToolCall("task_result", { id: manager.list().find((task) => !task.detached)!.id })),
		fauxAssistantMessage("The required report is still outstanding."),
	]);
	await session.prompt("Find config");
	expect(controls.notVerifiedReason).toBe("repeated_empty_task_controls");
	expect(JSON.stringify(session.messages.findLast((m) => m.role === "toolResult"))).toContain("Foreground task");
	expect(JSON.stringify(session.messages.at(-1))).toContain("The required report is still outstanding.");
	expect(manager.status(requiredId)).toMatchObject({ required: true, acknowledged: false, state: "completed" });
	expect(controls.acknowledgmentCount).toBe(0);
});

test("does not extend polling for a nested foreground error", async () => {
	harness.setResponses([
		...scout(),
		turn(fauxToolCall("task_status", {})),
		() => {
			const [{ id }] = session.subagentTaskManager!.list();
			const code = `try { await tools.task_result({id:'${id}'}); } catch { return 'caught'; }`;
			return turn(fauxToolCall("codemode", { code }));
		},
		fauxAssistantMessage("Polling stopped."),
	]);
	await session.prompt("Find config");
	expect(controls.notVerifiedReason).toBe("repeated_empty_task_controls");
	expect(controls.lastBatch?.operations).toMatchObject([{ name: "task_result", ids: [expect.any(String)] }]);
});

test.each(["repeat", "after work", "mixed", "unknown", "wait"])("keeps the empty control limit: %s", async (kind) => {
	harness.setResponses([
		...scout(),
		() => {
			const [{ id }] = session.subagentTaskManager!.list();
			return turn(kind === "wait" ? fauxToolCall("task_wait", { ids: [id] }) : fauxToolCall("task_status", { id }));
		},
		() => {
			const [{ id }] = session.subagentTaskManager!.list();
			if (kind === "mixed") return turn(fauxToolCall("task_result", { id }), fauxToolCall("task_status", {}));
			if (kind === "unknown") return turn(fauxToolCall("task_result", { id: "unknown" }));
			return lookup();
		},
		...(kind === "after work" ? [turn(fauxToolCall("ls", {})), turn(fauxToolCall("task_status", {}))] : []),
		...(kind === "repeat" || kind === "after work" ? [lookup] : []),
		fauxAssistantMessage("Polling stopped."),
	]);
	await session.prompt("Find config");
	expect(controls.notVerifiedReason).toBe("repeated_empty_task_controls");
	expect(JSON.stringify(session.messages.at(-1))).toContain("Polling stopped.");
	const attempts = session.messages.filter(
		(message) => message.role === "toolResult" && message.toolName === "task_result",
	);
	expect(attempts).toHaveLength(kind === "repeat" || kind === "after work" ? 2 : 1);
	expect(controls.acknowledgmentCount).toBe(0);
});
