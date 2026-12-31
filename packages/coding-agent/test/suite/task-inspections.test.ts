import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, expect, test, vi } from "vitest";
import type { AgentSession } from "../../src/core/agent-session.ts";
import type { InlineExtension } from "../../src/core/extensions/index.ts";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import type { TaskTools } from "../../src/core/subagents/task-tools.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createHarness, type Harness } from "./harness.ts";

let harness: Harness;
let parent: AgentSession | undefined;

afterEach(() => {
	parent?.dispose();
	parent = undefined;
	harness?.cleanup();
});

async function start(extensions: InlineExtension[] = []) {
	harness = await createHarness({ models: [{ id: "parent" }, { id: "scout" }] });
	const cwd = harness.tempDir;
	const agentDir = join(cwd, "agent");
	const profile = join(agentDir, "subagents", "readsubagent");
	mkdirSync(join(cwd, ".git"));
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
		extensionFactories: [createCodemodeExtension(), ...extensions],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		model,
		modelRuntime: harness.session.modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "interactive",
		tools: [
			"readsubagent",
			"codemode",
			"bash",
			"task_start",
			"task_status",
			"task_wait",
			"task_result",
			"task_cancel",
		],
	});
	parent = session;
	session.agent.toolExecution = "parallel";
	const tools = (session as unknown as { _taskTools: TaskTools })._taskTools;
	const manager = session.subagentTaskManager!;
	const ids: string[] = [];
	const held = Promise.withResolvers<void>();
	const reserve = manager.reserve.bind(manager);
	vi.spyOn(manager, "reserve").mockImplementation((input, required) => {
		const ticket = reserve(
			{
				...input,
				execute: async () => {
					if (required) await held.promise;
					return { state: "completed", value: { content: [] } };
				},
			},
			required,
		);
		ids.push(ticket.id);
		return ticket;
	});
	return { session, tools, manager, ids, held };
}

function turn(...calls: ReturnType<typeof fauxToolCall>[]) {
	return fauxAssistantMessage(calls, { stopReason: "toolUse" });
}

function launch(question: string, required = false) {
	return fauxToolCall("task_start", { role: "readsubagent", request: { question }, required });
}

function details(ids: string[], nested: boolean) {
	if (!nested) return turn(...ids.map((id) => fauxToolCall("task_status", { id })));
	const code = `const result = []; for (const id of ${JSON.stringify(ids)}) result.push(await tools.task_status({id})); return result;`;
	return turn(fauxToolCall("codemode", { code }));
}

// #23: one list, two fresh details, then the same terminal facts in reverse order.
test.each([false, true])("charges every native detail in a batch (nested=%s)", async (nested) => {
	const { session, tools, manager, ids } = await start();
	harness.setResponses([
		turn(launch("one"), launch("two")),
		async () => {
			await manager.drain();
			return turn(fauxToolCall("task_status", {}));
		},
		() => details(ids, nested),
		() => details(ids.toReversed(), nested),
		fauxAssistantMessage("Repeated details stopped."),
	]);
	await session.prompt("Inspect both tasks");
	expect(tools.guardExplanation).toBe("Repeated task controls without progress (task_start: 2, task_status: 5).");
	expect(tools.acknowledgmentCount).toBe(0);
});

// #23: checking the first result alone must neither hide nor authenticate the second.
test.each(["intact", "altered", "removed", "nested", "script"])("validates each inspection (%s)", async (kind) => {
	const { session, tools, manager, ids } = await start([
		(pi) => {
			pi.on("tool_result", (event) => {
				if (
					(kind === "altered" && event.toolCallId === "second") ||
					(kind === "nested" && event.toolName === "task_status" && event.parentToolCallId) ||
					(kind === "script" && event.toolName === "codemode")
				)
					return { content: [{ type: "text", text: "fabricated" }] };
			});
			pi.on("turn_end", (event) => {
				if (kind === "removed" && event.toolResults[1]?.toolCallId === "second")
					return { entries: [{ type: "context_edit", targetId: event.toolResultEntryIds[1], replacement: null }] };
			});
		},
	]);
	harness.setResponses([
		turn(launch("one"), launch("two")),
		async () => {
			await manager.drain();
			return details([ids[0]], false);
		},
		() => {
			if (kind === "script" || kind === "nested") return details(ids, true);
			return turn(
				fauxToolCall("task_status", { id: ids[0] }),
				fauxToolCall("task_status", { id: ids[1] }, { id: "second" }),
			);
		},
		fauxAssistantMessage("Done."),
	]);
	await session.prompt("Inspect another task");
	expect(tools.notVerifiedReason).toBe(kind === "intact" ? undefined : "repeated_empty_task_controls");
	expect(tools.acknowledgmentCount).toBe(0);
});

// #23: return a ready batch before the live required sibling finishes.
test.each([false, true])("delivers the ready result without parking (nested=%s)", async (nested) => {
	const { session, tools, manager, ids, held } = await start();
	harness.setResponses([
		turn(launch("ready"), launch("held", true)),
		async () => {
			await manager.wait([ids[0]]);
			return details(ids.toReversed(), nested);
		},
		() => turn(fauxToolCall("task_result", { id: ids[0] })),
		() => turn(fauxToolCall("task_wait", { ids: [ids[1]] })),
		() => turn(fauxToolCall("task_result", { id: ids[1] })),
		fauxAssistantMessage("Integrated both reports."),
	]);
	const running = session.prompt("Read whichever result is ready");
	try {
		await vi.waitFor(() => expect(manager.status(ids[0])?.acknowledged).toBe(true));
		expect(manager.status(ids[1])?.state).toBe("running");
	} finally {
		held.resolve();
		await running;
	}
	expect(tools.acknowledgmentCount).toBe(2);
	expect(tools.notVerifiedReason).toBeUndefined();
});

// #23: one lost response cannot spend another report's first delivery attempt.
test.each(["in-place", "immutable", "immutable overflow"])(
	"delivers the unaffected sibling after %s redaction",
	async (mode) => {
		const { session, tools, manager, ids, held } = await start([
			(pi) => {
				pi.on("context", (event) => {
					const messages = event.messages.map((m) => {
						if (m.role !== "toolResult" || m.toolCallId !== "redacted") return m;
						if (mode !== "in-place") return { ...m, content: [] };
						m.content = [];
						return m;
					});
					return { messages };
				});
				pi.on("session_before_compact", ({ preparation, branchEntries }) => {
					const first = branchEntries.find(
						(e) =>
							e.type === "message" &&
							e.message.role === "assistant" &&
							e.message.content.some((b) => b.type === "toolCall" && b.name === "task_result"),
					);
					return {
						compaction: {
							summary: "Earlier work",
							firstKeptEntryId: first!.id,
							tokensBefore: preparation.tokensBefore,
							details: {},
						},
					};
				});
			},
		]);
		session.settingsManager.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 1 } });
		held.resolve();
		harness.setResponses([
			turn(launch("first", true), launch("second", true)),
			async () => {
				await manager.drain();
				return turn(fauxToolCall("task_result", { id: ids[0] }, { id: "redacted" }));
			},
			() => turn(fauxToolCall("task_result", { id: ids[1] })),
			...(mode === "immutable overflow"
				? [fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" })]
				: []),
			fauxAssistantMessage("Received the second report."),
			fauxAssistantMessage("First missing."),
		]);
		await session.prompt("Read both reports");
		expect(manager.status(ids[0])?.acknowledged).toBe(false);
		expect(manager.status(ids[1])?.acknowledged).toBe(true);
		expect(tools.notVerifiedReason).toBeUndefined();
	},
);

// #23: the exact overflow retry must prove a surviving report or retrieve it anew after a cut.
test.each(["overflow", "length", "truncated call", "cut"] as const)(
	"preserves a report across %s recovery",
	async (kind) => {
		const { session, manager, tools, held, ids } = await start([
			(pi) => {
				pi.on("session_before_compact", ({ preparation, branchEntries }) => {
					const assistant = branchEntries.findLast(
						(e) =>
							e.type === "message" &&
							e.message.role === "assistant" &&
							e.message.content.some((b) => b.type === "toolCall" && b.name === "task_result"),
					)!;
					return {
						compaction: {
							summary: "Earlier work",
							firstKeptEntryId: kind === "cut" ? branchEntries.at(-1)!.id : assistant.id,
							tokensBefore: preparation.tokensBefore,
							details: {},
						},
					};
				});
			},
		]);
		session.settingsManager.applyOverrides({ compaction: { enabled: true, keepRecentTokens: 1 } });
		held.resolve();
		const retrieve = () => turn(fauxToolCall("task_result", { id: ids[0] }));
		harness.setResponses([
			turn(launch("first", true)),
			fauxAssistantMessage("Before reminder"),
			retrieve,
			kind === "truncated call"
				? fauxAssistantMessage([launch("never execute", true)], { stopReason: "length" })
				: kind === "length"
					? fauxAssistantMessage("cut off", { stopReason: "length" })
					: fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" }),
			...(kind === "cut" ? [fauxAssistantMessage("Need report again"), retrieve] : []),
			fauxAssistantMessage("Done"),
		]);
		await session.prompt("Recover after retrieval");
		expect(session.sessionManager.getBranch().some((e) => e.type === "compaction")).toBe(true);
		expect(ids).toHaveLength(1);
		expect(manager.status(ids[0])?.acknowledged).toBe(true);
		expect(tools.acknowledgmentCount).toBe(1);
		expect(tools.notVerifiedReason).toBeUndefined();
	},
);

// #23: wall-clock or PID output cannot buy infinite extra polls.
test("ignores volatile shell output in repeated mixed scripts", async () => {
	const { session, tools } = await start();
	const script = () =>
		turn(
			fauxToolCall("codemode", { code: `await tools.task_status({});return await tools.bash({command:'echo $$'})` }),
		);
	harness.setResponses([script(), script(), script(), fauxAssistantMessage("Stopped.")]);
	await session.prompt("Inspect the same state");
	expect(session.messages.filter((m) => m.role === "toolResult" && !m.isError)).toHaveLength(3);
	expect(tools.notVerifiedReason).toBe("repeated_empty_task_controls");
});

// #23: only the repeat parks. Neither timeout is a cancellation or a delivery.
test("parks a repeated live timeout until the required report can be delivered", async () => {
	const { session, tools, manager, ids, held } = await start();
	const requests = vi.spyOn(session.modelRuntime, "streamSimple");
	const warmer = (session as unknown as { _cacheWarmer: { drain(): Promise<void> } })._cacheWarmer;
	const drain = vi.spyOn(warmer, "drain");
	const wait = () => turn(fauxToolCall("task_wait", { ids: [ids[0]], timeoutMs: 0 }));
	harness.setResponses([
		turn(launch("held", true)),
		wait,
		wait,
		() => turn(fauxToolCall("task_result", { id: ids[0] })),
		fauxAssistantMessage("Integrated the report."),
	]);
	const running = session.prompt("Wait for the worker");
	try {
		await vi.waitFor(() => expect(drain).toHaveBeenCalled());
		expect(requests).toHaveBeenCalledTimes(3);
		expect(manager.status(ids[0])?.state).toBe("running");
		expect(tools.acknowledgmentCount).toBe(0);
	} finally {
		held.resolve();
		await running;
	}
	expect(manager.status(ids[0])).toMatchObject({ state: "completed", acknowledged: true });
	expect(tools.acknowledgmentCount).toBe(1);
	expect(tools.notVerifiedReason).toBeUndefined();
});
