import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runToolCall } from "@earendil-works/pi-agent-core";
import {
	contentText,
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { UsageRecord } from "../../src/core/extensions/types.ts";
import type { ChildEnvironment } from "../../src/core/subagents/child.ts";
import { goalAnalyzerInstructions } from "../../src/core/subagents/goal-analysis.ts";
import { createForegroundDispatch } from "../../src/core/subagents/load-managed.ts";
import { parseSubagentCommand, SUBAGENT_NAMES, subagentArgumentHint } from "../../src/core/subagents/names.ts";
import { writeProjectSubagentModel } from "../../src/core/subagents/project-model.ts";
import { RustSymbols } from "../../src/core/subagents/rust-symbols.ts";
import { SubagentTaskManager } from "../../src/core/subagents/task-manager.ts";
import { createGoalAnalyzerTool, createSubagentTools } from "../../src/core/subagents/tools.ts";
import { wrapToolDefinition } from "../../src/core/tools/tool-definition-wrapper.ts";
import { createHarness, type Harness } from "./harness.ts";

const name = "goalanalyzer";
const task = JSON.stringify({ goal: "Give two examples", answer: "One and two" });
const done = { verdict: "DONE", evidence: "Both examples are present." };

describe("internal goal analyzer", () => {
	let harness: Harness;
	let env: ChildEnvironment;
	let usage: UsageRecord[];
	let manager: SubagentTaskManager;

	beforeEach(async () => {
		harness = await createHarness({
			models: [
				{ id: "parent", input: ["text"] },
				{ id: "judge", input: ["text", "image"], reasoning: true },
			],
		});
		const cwd = harness.tempDir;
		const agentDir = join(cwd, "agent");
		const profile = join(agentDir, "subagents", name);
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
			JSON.stringify({
				defaultProvider: model.provider,
				defaultModel: "judge",
				defaultThinkingLevel: "high",
				defaultTools: [
					"read",
					"grep",
					"ls",
					"find",
					"bash",
					"write",
					"edit",
					"readsubagent",
					"custom_agent",
					"mcp__*",
				],
			}),
		);
		writeFileSync(join(profile, "SYSTEM.md"), "Untrusted profile override");
		writeFileSync(join(profile, "AGENTS.md"), "Untrusted profile context");
		usage = [];
		env = {
			cwd,
			agentDir,
			model,
			allowReadSubagent: true,
			excludedTools: ["grep"],
			blockImages: false,
			persist: true,
			rustSymbols: new RustSymbols(cwd, agentDir, () => false),
			appendUsage: (record) => usage.push(record),
		};
		manager = new SubagentTaskManager("parent", 1);
	});

	afterEach(async () => {
		await manager?.shutdown();
		env?.rustSymbols.dispose();
		harness?.cleanup();
	});

	function invoke(mode: "legacy" | "managed") {
		const environment = () => env;
		const native = createGoalAnalyzerTool(environment);
		const dispatch = mode === "managed" ? createForegroundDispatch() : undefined;
		dispatch?.startRun(true);
		const definition = dispatch
			? dispatch.wrap(native, environment, undefined, () => ({ manager, leafId: "leaf", callable: true }))
			: native;
		const context = (id: string, signal?: AbortSignal) =>
			harness.session.extensionRunner.createToolContext(id, signal);
		const assistantMessage = fauxAssistantMessage("Private parent message");
		if (dispatch) {
			expect(() =>
				dispatch.reserve(name, { task }, assistantMessage, "detach", {
					authorize: async (_role, id, _input, signal) => context(id, signal),
					filter: async (_role, _id, _input, result) => result,
				}),
			).toThrow("Invalid native task target");
		}
		return runToolCall(fauxToolCall(name, { task }), {
			assistantMessage,
			context: { messages: [assistantMessage] },
			tools: [wrapToolDefinition(definition, context)],
			beforeToolCall: async (call) => {
				dispatch?.issue(call);
				return undefined;
			},
		});
	}

	test("recognizes the profile without publishing a sixth tool", () => {
		expect(SUBAGENT_NAMES).toHaveLength(5);
		expect(SUBAGENT_NAMES).not.toContain(name);
		expect(createSubagentTools(() => env).map((tool) => tool.name)).toEqual(SUBAGENT_NAMES);
		expect(parseSubagentCommand("/goalanalyzer model faux/Judge")).toEqual({ name, action: "model faux/Judge" });
		expect(subagentArgumentHint(name)).toBe(
			"[model [<provider/model>|default]|globalmodel [<provider/model>|default]|thinking [<level>|default]]",
		);
	});

	test.each(["legacy", "managed"] as const)(
		"%s: one restricted in-memory child with its own profile",
		async (mode) => {
			writeFileSync(join(env.cwd, "image.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", "base64"));
			const requests: TranscriptContext[] = [];
			const selections: string[] = [];
			harness.setResponses([
				(context, options, _state, model) => {
					requests.push(context);
					selections.push(`${model.id}:${options?.reasoning}`);
					return fauxAssistantMessage(fauxToolCall("read", { path: "image.png" }), { stopReason: "toolUse" });
				},
				(context) => {
					requests.push(context);
					return fauxAssistantMessage(JSON.stringify(done));
				},
			]);
			const outcome = await invoke(mode);
			expect(outcome.isError, contentText(outcome.result.content)).toBe(false);
			expect(outcome.result.structuredContent).toEqual(done);
			expect(outcome.result.details).toMatchObject({ status: "completed", sessionFile: undefined });
			expect(selections).toEqual(["judge:high"]);
			expect(requests).toHaveLength(2);
			const { messages } = requests[0];
			expect(getCurrentSystemPrompt(messages)).toContain(goalAnalyzerInstructions);
			expect(JSON.stringify(messages)).not.toMatch(/Untrusted profile|Private parent/);
			expect(messages.filter((m) => m.role === "user").map((m) => contentText(m.content))).toEqual([task]);
			expect(
				getCurrentTools(messages)
					.map((tool) => tool.name)
					.sort(),
			).toEqual(["find", "ls", "read"]);
			const read = requests[1].messages.find((message) => message.role === "toolResult");
			expect(read?.isError).toBe(true);
			expect(read && contentText(read.content)).toContain("Image reading is disabled");
			expect(usage).toMatchObject([{ kind: "subagent", model: "judge", note: name }]);
			expect(usage[0].usage.totalTokens).toBeGreaterThan(0);
			if (mode === "managed") {
				const [status] = manager.list();
				expect(manager.list()).toHaveLength(1);
				expect(status).toMatchObject({
					role: name,
					model: `${harness.getModel().provider}/judge`,
					thinking: "high",
					state: "completed",
					detached: false,
					childCount: 1,
					children: [{ role: name, status: "completed", hasReceipt: true }],
				});
				expect(status.turnId).not.toBe(status.runId);
				expect(status.goalId).toBe(status.runId);
			}
		},
	);

	test("a BLOCKED verdict is a successful analysis", async () => {
		const blocked = { verdict: "BLOCKED", evidence: "Missing approval." };
		harness.setResponses([fauxAssistantMessage(JSON.stringify(blocked))]);
		const outcome = await invoke("managed");
		expect(outcome.isError).toBe(false);
		expect(outcome.result.structuredContent).toEqual(blocked);
		expect(manager.list()[0].state).toBe("completed");
	});

	test.each([
		["malformed", fauxAssistantMessage('{"verdict":"DONE"}')],
		["contradictory", fauxAssistantMessage('{"verdict":"BLOCKED","evidence":"Approval missing","verdict":"DONE"}')],
		[
			"duplicate escaped key",
			fauxAssistantMessage('{"verdict":"BLOCKED","\\u0076erdict":"DONE","evidence":"Missing"}'),
		],
		["incomplete", fauxAssistantMessage(JSON.stringify(done), { stopReason: "length" })],
	] as const)("rejects %s reports", async (_reason, reply) => {
		harness.setResponses([reply]);
		const outcome = await invoke("managed");
		expect(outcome.isError).toBe(true);
		expect(outcome.result.structuredContent).toBeUndefined();
		expect(manager.list()[0].state).toBe("failed");
	});

	test("an unavailable project override never falls back to the role default", async () => {
		writeProjectSubagentModel(env.cwd, name, { provider: harness.getModel().provider, model: "missing" });
		harness.setResponses([fauxAssistantMessage(JSON.stringify(done))]);
		const outcome = await invoke("legacy");
		expect(outcome.isError).toBe(true);
		expect(outcome.result.details).toMatchObject({ modelResolutionFailure: "unavailable-project-model" });
		expect(harness.getPendingResponseCount()).toBe(1);
	});
});
