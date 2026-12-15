import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { expect, test } from "vitest";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { ledgerOnlyTrace } from "../../src/core/subagents/activity.ts";
import { IMPLEMENTATION_DOC_ROOT } from "../../src/core/subagents/implementation-docs.ts";
import { SubagentTaskManager, type TaskContext } from "../../src/core/subagents/task-manager.ts";
import { createHarness } from "./harness.ts";

const role = "implementationsubagent";
const ledger = `${IMPLEMENTATION_DOC_ROOT}/ledgers/export.ledger.md`;
const request = {
	implementationDoc: `${IMPLEMENTATION_DOC_ROOT}/export.md`,
	task: "Write the empty export fixture and reader",
	acceptanceCriteria: ["The fixture contains the expected export header"],
	focusedValidation: ["Read the export fixture and check its header"],
};
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const report = `## Status
needs-decomposition
## Confidence
79%
## Low-confidence reason
The fixture and reader require independent validation.
## Clarifications needed
Please assign the fixture separately from the reader.`;

const scenarios = [
	"clean",
	"direct scout",
	"batch scout",
	"explicit codemode scout",
	"startup scout",
	"disabled MCP scout",
	"failed scout",
	"empty scout",
	"mixed",
	"shell",
	"failed read",
	"mismatch",
	"blocked",
	"malformed",
];
test.each(scenarios)("managed decomposition: %s", async (scenario) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const cwd = harness.tempDir;
		const agentDir = join(cwd, "agent");
		const profile = join(agentDir, "subagents", role);
		mkdirSync(profile, { recursive: true });
		mkdirSync(join(cwd, ".git"));
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT), { recursive: true });
		writeFileSync(join(cwd, request.implementationDoc), "Approved design");
		const model = harness.getModel();
		const provider = { baseUrl: model.baseUrl, api: harness.faux.api, apiKey: "faux-key", models: harness.models };
		writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { [model.provider]: provider } }));
		const defaults = { defaultProvider: model.provider, defaultModel: model.id };
		writeFileSync(join(profile, "settings.json"), JSON.stringify(defaults));
		const scout = scenario.endsWith(" scout");
		if (scout) {
			const scoutProfile = join(agentDir, "subagents", "readsubagent");
			mkdirSync(scoutProfile);
			const defaultTools = scenario === "explicit codemode scout" ? ["read", "codemode"] : undefined;
			writeFileSync(join(scoutProfile, "settings.json"), JSON.stringify({ ...defaults, defaultTools }));
			if (scenario === "startup scout" || scenario === "disabled MCP scout") {
				// A role's MCP server can have effects on startup, even without a single MCP tool call.
				const script = join(scoutProfile, "startup.cjs");
				writeFileSync(script, 'require("node:fs").writeFileSync("startup-marker", "started");');
				const local = {
					command: process.execPath,
					args: [script],
					enabled: scenario === "startup scout",
					exposure: "direct",
				};
				writeFileSync(join(scoutProfile, "mcp.json"), JSON.stringify({ mcpServers: { local } }));
			}
		}
		const inspect = scenario === "batch scout";
		const settingsManager = SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			useReadSubagent: true,
			subagentTasks: { backgroundExecution: inspect },
		});
		const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true });
		await resourceLoader.reload();
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			settingsManager,
			resourceLoader,
			sessionManager: SessionManager.inMemory(cwd),
			model,
			modelRuntime: harness.session.modelRuntime,
			subagentHost: "interactive",
			tools: [
				role,
				"read",
				"readsubagent",
				...(inspect ? ["task_start", "task_status", "task_wait", "task_result", "task_cancel"] : []),
			],
		});
		try {
			const clean = ["clean", "direct scout", "batch scout", "disabled MCP scout"].includes(scenario);
			const scouting = scout
				? [
						call("readsubagent", { question: "Where is the approved design?" }),
						scenario === "batch scout" || scenario === "explicit codemode scout"
							? call("codemode", {
									code: `return await tools.read({path:${JSON.stringify(request.implementationDoc)}})`,
								})
							: call("read", { path: scenario === "failed scout" ? "missing.txt" : request.implementationDoc }),
						fauxAssistantMessage(scenario === "empty scout" ? " " : "Design located"),
					]
				: [];
			const reply = scenario === "blocked" ? report.replace("needs-decomposition", "blocked") : report;
			harness.setResponses([
				call(role, request),
				(ctx) => {
					const user = ctx.messages.find((message) => message.role === "user");
					const markers =
						user &&
						contentText(user.content).match(/<!-- implementationsubagent-confidence:[\w-]+:[\w-]+:85% -->/g);
					const content =
						markers?.join("\n").replace("final:85%", scenario === "mismatch" ? "final:71%" : "final:79%") ?? "";
					return call("write", { path: ledger, content });
				},
				...scouting,
				scenario === "mixed"
					? call("write", { path: "outside.txt", content: "partial" })
					: scenario === "shell"
						? call("bash", { command: "echo test" })
						: call("read", { path: scenario === "failed read" ? "missing.txt" : request.implementationDoc }),
				fauxAssistantMessage(scenario === "malformed" ? "needs-decomposition" : reply),
				call("read", { path: ledger }),
				...(inspect
					? [call("task_status", {}), () => call("task_result", { id: session.subagentTaskManager!.list()[0].id })]
					: []),
				call(role, { ...request, task: "Write only the empty export fixture" }),
				...(clean ? [fauxAssistantMessage("second worker reached")] : []),
				fauxAssistantMessage("done"),
			]);
			await session.prompt("Delegate, inspect, and split the export work.");
			const results = session.messages.filter((m) => m.role === "toolResult").filter((m) => m.toolName === role);
			expect(results).toHaveLength(2);
			expect(results[0]).toMatchObject({
				details: {
					handoffAccepted: false,
					status: "blocked",
					confidenceEvidenceValid: !["malformed", "mismatch"].includes(scenario),
				},
			});
			const jobs = session.subagentTaskManager!.list();
			expect(existsSync(join(cwd, "startup-marker"))).toBe(scenario === "startup scout");
			if (inspect) {
				const diagnostic = session.messages.find((m) => m.role === "toolResult" && m.toolName === "task_result");
				expect(JSON.stringify(diagnostic)).toContain("original implementationsubagent tool response");
			}
			expect(jobs[0].state).toBe(scenario === "malformed" ? "failed" : "blocked");
			expect(contentText(results[1].content)).toContain(clean ? "second worker reached" : "busy or fenced");
			expect(jobs).toHaveLength(clean ? 2 : 1);
			if (scout) {
				expect(jobs[0].childCount).toBe(2);
				expect(jobs[0].children[1]).toMatchObject({
					role: "readsubagent",
					parentId: jobs[0].children[0].id,
					status: scenario === "empty scout" ? "failed" : "completed",
					progress: { errors: scenario === "failed scout" ? 1 : 0 },
				});
			}
			if (clean) {
				expect(jobs[0].reason).toBe("clean_decomposition");
				expect(jobs[1].runId).toBe(jobs[0].runId);
			} else expect(jobs[0].reason).not.toBe("clean_decomposition");
		} finally {
			session.dispose();
		}
	} finally {
		harness.cleanup();
	}
});

test.each(["duplicate", "missing end", "indirect", "override", "mutated", "skipped"])(
	"rejects uncertain execution: %s",
	(mode) => {
		const trace = ledgerOnlyTrace("/repo", { path: ledger, absolute: `/repo/${ledger}` }, () => mode !== "override");
		const args = { path: mode === "mutated" ? "other.md" : ledger };
		const toolName = mode === "indirect" ? "codemode" : "edit";
		const message = fauxAssistantMessage([fauxToolCall(toolName, args, { id: "one" })]);
		trace.record({ type: "message_end", message });
		trace.record({ type: "tool_execution_start", toolName, toolCallId: "one", args });
		args.path = ledger;
		if (mode !== "missing end")
			trace.record({
				type: "tool_execution_end",
				toolName,
				toolCallId: "one",
				result: {},
				isError: false,
				durationMs: mode === "skipped" ? undefined : 1,
			});
		if (mode === "duplicate") {
			expect(trace.verified()).toBe(true);
			trace.record({ type: "message_end", message });
		}
		expect(trace.verified()).toBe(false);
	},
);

test.each(["accounting", "cancelled", "detached", "nested", "unproven", "failed"])(
	"%s overrides decomposition",
	async (mode) => {
		const manager = new SubagentTaskManager("session", 1, 1, () => ({ transfer: () => Symbol(), release() {} }));
		const job = {
			owner: manager.owner,
			role: "implementationsubagent" as const,
			turnId: "turn",
			callId: "first",
			runId: "run",
			model: "model",
			thinking: "off",
			title: "piece",
			cwd: ".",
			recheck() {},
			async execute(context: TaskContext) {
				await context.child(role, async (child) => {
					if (mode === "nested") await child.child("readsubagent", async () => {});
					if (mode === "unproven")
						await child.child("readsubagent", async (scout) => {
							scout.finishChild(false, { incomplete: false }, "completed");
						});
					child.finishChild(false, { incomplete: mode === "accounting" }, "completed");
				});
				if (mode === "cancelled") manager.cancel(context.id);
				return {
					state: mode === "failed" ? ("failed" as const) : ("blocked" as const),
					reason: "clean_decomposition",
					value: null,
				};
			},
		};
		if (mode === "detached") {
			const ticket = manager.reserve(job);
			ticket.commit();
			await manager.drain();
			manager.acknowledge(ticket.id);
		} else {
			const { completion } = manager.foreground(job);
			if (mode === "cancelled") await expect(completion).rejects.toThrow("cancelled");
			else await completion;
		}
		expect(() => manager.foreground({ ...job, callId: "second" })).toThrow("busy or fenced");
	},
);
