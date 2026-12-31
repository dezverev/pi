import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	contentText,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
	getSystemMessageText,
} from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { expect, onTestFinished, test, vi } from "vitest";
import type { ExtensionFactory } from "../../src/core/extensions/types.ts";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { ledgerOnlyTrace } from "../../src/core/subagents/activity.ts";
import { IMPLEMENTATION_DOC_ROOT } from "../../src/core/subagents/implementation-docs.ts";
import * as implementationLedger from "../../src/core/subagents/implementation-ledger.ts";
import { SubagentTaskManager, statusSplitGuidance, type TaskContext } from "../../src/core/subagents/task-manager.ts";
import type { TaskTools } from "../../src/core/subagents/task-tools.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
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

async function recoverySession(
	harness: Awaited<ReturnType<typeof createHarness>>,
	taskControls = false,
	redact?: "task_start" | "task_status" | "task_result" | "context" | "after delivery" | typeof role,
	goal = false,
	wrapper?: ExtensionFactory,
	codemode = false,
) {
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
	writeFileSync(
		join(profile, "settings.json"),
		JSON.stringify({ defaultProvider: model.provider, defaultModel: model.id }),
	);
	if (goal) {
		const analyzer = join(agentDir, "subagents", "goalanalyzer");
		mkdirSync(analyzer);
		writeFileSync(join(analyzer, "settings.json"), readFileSync(join(profile, "settings.json")));
	}
	const settingsManager = SettingsManager.inMemory({
		subagentExecutionMode: "managed",
		subagentTasks: { backgroundExecution: taskControls },
	});
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noExtensions: true,
		extensionFactories: [
			...(codemode ? [createCodemodeExtension()] : []),
			...(wrapper ? [wrapper] : []),
			(pi) => {
				if (!redact) return;
				if (redact === "context" || redact === "after delivery") {
					pi.on("context", ({ messages }) => {
						if (
							redact === "after delivery" &&
							!messages.some((m) => m.role === "toolResult" && m.toolName === "read")
						)
							return;
						for (const message of messages) {
							if (
								message.role === "toolResult" &&
								message.toolName === (redact === "context" ? role : "task_result") &&
								message.content[0]?.type === "text"
							) {
								message.content[0].text = "Withheld report";
								// Leave later deliveries intact, including a successful replacement.
								if (redact === "after delivery") break;
							}
						}
						return { messages };
					});
					return;
				}
				pi.on("tool_result", (event) => {
					if (event.toolName === redact && !event.isError) return { content: [] };
				});
			},
		],
	});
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
			...(codemode ? ["codemode"] : wrapper ? ["wrapper"] : []),
			...(goal ? ["goalanalyzer"] : []),
			...(taskControls ? ["task_start", "task_status", "task_wait", "task_result", "task_cancel"] : []),
		],
	});
	onTestFinished(() => session.dispose());
	return session;
}

function confidenceLedger(ctx: Parameters<FauxResponseFactory>[0], final: number) {
	const user = ctx.messages.findLast((message) => message.role === "user");
	const content = user ? contentText(user.content) : "";
	const markers = content.match(/<!-- implementationsubagent-confidence:[\w-]+:(?:initial|final):\d+% -->/g) ?? [];
	return markers.map((marker) => marker.replace(/final:\d+%/, `final:${final}%`)).join("\n");
}

// #15: the parent inspects a scope stop, then explicitly assigns K1 without replaying K.
test.each(["exact", "fallback"])("/goal continues a managed split after an %s ledger edit", async (spelling) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness, false, undefined, true);
		const implementationDoc = `${IMPLEMENTATION_DOC_ROOT}/export plan.md`;
		const path = `${IMPLEMENTATION_DOC_ROOT}/ledgers/export plan.ledger.md`;
		const editPath = spelling === "exact" ? path : path.replace(" ", "\u00a0");
		writeFileSync(join(harness.tempDir, implementationDoc), "Approved export plan");
		const assign = (task: string) => call(role, { ...request, implementationDoc, task });
		const completed = fauxAssistantMessage("## Status\ncompleted\n## Confidence\n85%");
		let history = "";
		const append = (ctx: Parameters<FauxResponseFactory>[0]) => {
			history += `${history ? "\n" : ""}${confidenceLedger(ctx, 85)}`;
			return call("write", { path, content: history });
		};
		let inspected = "";
		let workerPrompt = "";
		harness.setResponses([
			assign("I: Define the export header"),
			append,
			completed,
			assign("J: Check header requirements"),
			append,
			completed,
			assign(`K: ${request.task}`),
			call("read", { path: implementationDoc }),
			call("read", { path }),
			(ctx) => {
				const prior = history;
				history += `\n${confidenceLedger(ctx, 79).replace(":initial:85%", ":initial:79%")}`;
				return call("edit", { path: editPath, edits: [{ oldText: prior, newText: history }] });
			},
			fauxAssistantMessage(report),
			call("read", { path }),
			(ctx) => {
				const last = ctx.messages.at(-1);
				if (last?.role === "toolResult" && last.toolName === "read") inspected = contentText(last.content);
				return assign("K1: Write only the empty export fixture");
			},
			(ctx) => {
				const user = ctx.messages.findLast((m) => m.role === "user");
				workerPrompt = user ? contentText(user.content) : "";
				return call("write", { path: "export.csv", content: "header\n" });
			},
			call("read", { path: "export.csv" }),
			append,
			completed,
			fauxAssistantMessage("Fixture ready."),
			fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "Fixture header verified." })),
		]);
		await session.prompt("/goal Prepare the header and implement the export fixture.");
		const results = session.messages.filter((m) => m.role === "toolResult").filter((m) => m.toolName === role);
		const accepted = { isError: false, details: { handoffAccepted: true, status: "completed" } };
		expect(results).toMatchObject([
			accepted,
			accepted,
			{
				isError: false,
				details: {
					handoffAccepted: false,
					pieceStatus: "needs-decomposition",
					confidenceEvidenceValid: true,
					confidenceCheckpointCount: 2,
					minimumObservedConfidence: 79,
					splitReason: "clean_decomposition",
					splitGuidance: expect.stringContaining("submit a smaller piece separately"),
				},
			},
			accepted,
		]);
		expect(contentText(results[2].content)).toContain("do not replay");
		expect(inspected).toContain(":initial:79%");
		expect(inspected).toContain(":final:79%");
		expect(workerPrompt).toContain("K1: Write only the empty export fixture");
		expect(workerPrompt).not.toContain(`K: ${request.task}`);
		expect(readFileSync(join(harness.tempDir, path), "utf8")).toBe(history);
		expect(readFileSync(join(harness.tempDir, "export.csv"), "utf8")).toBe("header\n");
		const jobs = session.subagentTaskManager!.list();
		const { runId, goalId } = jobs[0];
		expect(runId).toBeTruthy();
		expect(goalId).toBeTruthy();
		const worker = { role, runId, goalId, detached: false, state: "completed" };
		expect(jobs).toMatchObject([
			worker,
			worker,
			{ ...worker, state: "blocked", reason: "clean_decomposition" },
			worker,
			{ role: "goalanalyzer", goalId, state: "completed" },
		]);
	} finally {
		harness.cleanup();
	}
});

// #17: check the delivered instructions separately from the scripted worker's handoff and retry.
test.each(["suggestion", "user prohibition"])("/goal reviews a pinned dependency: %s", async (scenario) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness, false, undefined, true);
		const prohibited = scenario === "user prohibition";
		const scope = prohibited
			? "The user forbids manifest changes."
			: "Edit the game and workspace manifests as needed. Add serde_json if needed.";
		const piece = {
			implementationDoc: request.implementationDoc,
			task: "Implement the production draw with the pinned renderer.",
			context: `${scope} The renderer trait requires types from its pinned profiling dependency, which it does not re-export.`,
			acceptanceCriteria: ["The draw implements the renderer trait"],
			focusedValidation: ["Build and render offscreen"],
		};
		const reason = "The trait requires a direct profiling dependency and the lockfile edit is not in scope.";
		const question = prohibited
			? "Ask the user to lift the manifest restriction.\n## User approval required\nAllow the game manifest change?"
			: "Confirm the direct profiling dependency and corresponding Cargo.lock edit.";
		const blocked = `## Status\nblocked\n## Confidence\n79%\n## Low-confidence reason\n${reason}\n## Clarifications needed\n${question}`;
		const revisedScope = "Add the already pinned profiling crate directly and update the Cargo.lock edge.";
		const assignments: string[] = [];
		let instructions = "";
		let history = reason;
		const checkpoint =
			(score: number): FauxResponseFactory =>
			(ctx) => {
				instructions ||= ctx.messages
					.filter((m) => m.role === "system")
					.map(getSystemMessageText)
					.join("\n");
				const user = ctx.messages.findLast((m) => m.role === "user");
				assignments.push(user ? contentText(user.content) : "");
				history += `\n${confidenceLedger(ctx, score)}`;
				return call("write", { path: ledger, content: history });
			};
		harness.setResponses([
			call(role, piece),
			checkpoint(79),
			fauxAssistantMessage(blocked),
			call("read", { path: ledger }),
			// A parent's assertion of existing authority must fail for the explicit prohibition.
			() =>
				call(role, {
					...piece,
					context: revisedScope,
					retry: {
						taskId: session.subagentTaskManager!.list()[0].id,
						review:
							"Checked the report, ledger-only diff, trait and lockfile. The type requires the existing pinned version.",
						existingAuthority: true,
					},
				}),
			...(prohibited
				? []
				: [
						checkpoint(85),
						fauxAssistantMessage(
							"## Status\ncompleted\n## Confidence\n85%\n## Summary\nBuild and offscreen draw passed.",
						),
					]),
			fauxAssistantMessage(prohibited ? "May I edit the game manifest?" : "Draw verified."),
			fauxAssistantMessage(
				JSON.stringify(
					prohibited
						? { verdict: "BLOCKED", evidence: "Manifest edits forbidden." }
						: { verdict: "DONE", evidence: "Offscreen draw passed." },
				),
			),
		]);
		await session.prompt(`/goal Implement the production draw autonomously. ${scope}`);
		expect(session.systemPrompt).toContain("Distinguish user restrictions from limits you set for the worker");
		expect(assignments[0]).toContain(piece.context);
		expect(instructions).toContain("Examples and recommendations are not exclusive lists");
		expect(instructions).toContain(
			"already pinned transitive dependency, you may declare it directly at the same version",
		);
		expect(instructions).toContain("update the corresponding lockfile entry when those edits are in scope");
		expect(instructions).toContain("Other dependency changes require explicit approval in the piece");
		expect(instructions).not.toContain("A manifest or lockfile change counts as a dependency change");
		expect(instructions).toContain("ask the parent under ## Clarifications needed without the approval heading");
		expect(instructions).toContain("Reserve this heading for decisions the parent cannot make");
		expect(instructions).toContain("explicit user prohibition on manifest changes");
		expect(instructions).toContain("unauthorized external destination");
		const [first, retry] = session.messages.filter((m) => m.role === "toolResult").filter((m) => m.toolName === role);
		expect(first.details).toMatchObject({
			handoffAccepted: false,
			pieceStatus: "blocked",
			confidenceEvidenceValid: true,
			minimumObservedConfidence: 79,
		});
		const jobs = session.subagentTaskManager!.list();
		if (prohibited) {
			expect(first.details).toMatchObject({ userApprovalRequired: true });
			expect(first.details).not.toHaveProperty("rejectedTaskId");
			expect(retry.isError).toBe(true);
			expect(contentText(retry.content)).toContain("explicitly requires a user decision");
			expect(jobs.filter((job) => job.role === role)).toHaveLength(1);
			return;
		}
		expect(first.details).not.toHaveProperty("userApprovalRequired");
		expect(first.details).toMatchObject({ rejectedTaskId: jobs[0].id });
		expect(assignments[1]).toContain(revisedScope);
		expect(assignments[1]).toContain(`Reviewed retry of native rejected task ${jobs[0].id}`);
		expect(retry.details).toMatchObject({
			handoffAccepted: true,
			confidenceCheckpointCount: 2,
			minimumObservedConfidence: 85,
		});
		const { runId, goalId } = jobs[0];
		expect(goalId).toBeTruthy();
		expect(jobs).toMatchObject([
			{ role, state: "blocked", reason: "handoff_rejected" },
			{ role, runId, goalId, state: "completed" },
			{ role: "goalanalyzer", goalId, state: "completed" },
		]);
	} finally {
		harness.cleanup();
	}
});

// #15, #19: surface unsafe splits for inspection without forcing a new prompt for corrected work.
const unsafeSplits = new Map([
	["mixed", "split_non_ledger_mutation"],
	["shell", "split_shell"],
	["startup scout", "split_missing_scout_verification"],
	["changed design", "split_design_changed"],
	["approval", "split_approval_required"],
	["mismatch", "split_invalid_evidence"],
]);
const scenarios = [
	"changed design",
	"approval",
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
		const reason = unsafeSplits.get(scenario);
		const inspect = scenario === "batch scout" || !!reason;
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
			const canReassign = scenario !== "approval" && scenario !== "blocked";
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
				() => {
					if (scenario === "changed design") writeFileSync(join(cwd, request.implementationDoc), "Changed");
					if (scenario === "approval")
						return fauxAssistantMessage(`${reply}\n## User approval required\nApprove an external destination.`);
					return fauxAssistantMessage(scenario === "malformed" ? "needs-decomposition" : reply);
				},
				call("read", { path: ledger }),
				...(reason ? [() => call("task_status", { id: session.subagentTaskManager!.list()[0].id })] : []),
				...(scenario === "batch scout"
					? [call("task_status", {}), () => call("task_result", { id: session.subagentTaskManager!.list()[0].id })]
					: []),
				call(role, { ...request, task: "Write only the empty export fixture" }),
				...(canReassign ? [fauxAssistantMessage("second worker reached")] : []),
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
			if (reason) {
				const status = session.messages
					.filter((m) => m.role === "toolResult")
					.find((m) => m.toolName === "task_status");
				const guidance = expect.stringContaining(canReassign ? "omit retry" : "fresh user prompt");
				expect(results[0].details).toMatchObject({ splitReason: reason, splitGuidance: guidance });
				expect(results[0].details).not.toHaveProperty("rejectedTaskId");
				expect(jobs[0].reason).toBe(reason);
				const snapshot = JSON.parse(contentText(status!.content));
				expect(snapshot).toMatchObject({ id: jobs[0].id, reason, splitGuidance: guidance });
				expect(contentText(results[0].content)).toContain(`[${reason}] ${snapshot.splitGuidance}`);
				if (!canReassign) {
					expect(contentText(results[1].content)).toContain(`[${reason}] ${snapshot.splitGuidance}`);
					expect(results[1].isError).toBe(true);
				}
			}
			if (scenario === "batch scout") {
				const diagnostic = session.messages.find((m) => m.role === "toolResult" && m.toolName === "task_result");
				expect(JSON.stringify(diagnostic)).toContain("original implementationsubagent tool response");
			}
			expect(jobs[0].state).toBe(scenario === "malformed" ? "failed" : "blocked");
			expect(contentText(results[1].content)).toContain(canReassign ? "second worker reached" : "busy or fenced");
			expect(jobs).toHaveLength(canReassign ? 2 : 1);
			if (canReassign) expect(jobs[1]).toMatchObject({ runId: jobs[0].runId, childCount: 1 });
			if (scout) {
				expect(jobs[0].childCount).toBe(2);
				expect(jobs[0].children[1]).toMatchObject({
					role: "readsubagent",
					parentId: jobs[0].children[0].id,
					status: scenario === "empty scout" ? "failed" : "completed",
					progress: { errors: scenario === "failed scout" ? 1 : 0 },
				});
			}
			if (clean) expect(jobs[0].reason).toBe("clean_decomposition");
			else expect(jobs[0].reason).not.toBe("clean_decomposition");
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
		const [original] = manager.list();
		expect(original.state).not.toBe("completed");
		expect(statusSplitGuidance(original)).not.toEqual(expect.stringContaining("Clean scope split"));
		expect(() =>
			manager.foreground({
				...job,
				callId: "unsupported",
				implementation: {
					...request,
					retry: { taskId: original.id, review: "Inspected the incomplete assignment.", existingAuthority: true },
				},
			}),
		).toThrow(/omit retry/i);
		const next = manager.foreground({
			...job,
			callId: "second",
			implementation: { ...request, task: "Write only the fixture" },
			execute: async () => ({ state: "completed", value: null }),
		});
		await next.completion;
		expect(manager.status(original.id)).toEqual(original);
	},
);

// #11, #13: two workers use unrelated UUIDs after the first piece on the same cumulative ledger.
test("binds fresh checkpoint sequences without retry or a new prompt and continues to the next piece", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		let history = "";
		const pieces = [
			{ score: 91, count: 7 },
			{ score: 85, count: 7, label: "019c2a77-2526-7100-972b-4d2665acc018" },
			{ score: 89, count: 5, label: "019c2a78-3571-748a-942f-bd789fc853db" },
			{ score: 94, count: 5 },
		];
		const responses = pieces.flatMap(({ score, count, label }, i) => [
			call(role, { ...request, task: `Implement export stage ${i + 1}` }),
			(ctx: Parameters<FauxResponseFactory>[0]) => {
				const id = label ?? /confidence:([\w-]+):initial/.exec(confidenceLedger(ctx, score))![1];
				const prior = history;
				history += `## Stage ${i + 1} (run ${id})\r\n`;
				const milestones = Array.from({ length: count - 2 }, (_, j) => `milestone-${j + 1}`);
				for (const phase of ["initial", ...milestones, "final"]) {
					history += `### ${phase} checkpoint\r\n<!-- implementationsubagent-confidence:${id}:${phase}:${score}% -->\r\n`;
				}
				if (i === 1) return call("edit", { path: ledger, edits: [{ oldText: prior, newText: history }] });
				return call("write", { path: ledger, content: history });
			},
			fauxAssistantMessage(`## Status\ncompleted\n## Confidence\n${score}%`),
		]);
		harness.setResponses([...responses, fauxAssistantMessage("done")]);
		await session.prompt("Implement each stage separately.");
		const results = session.messages.filter((m) => m.role === "toolResult").filter((m) => m.toolName === role);
		expect(results).toHaveLength(pieces.length);
		for (const [i, { score, count, label }] of pieces.entries()) {
			const result = results[i];
			expect(result.isError).toBe(false);
			expect(result.details).toMatchObject({
				handoffAccepted: true,
				confidenceCheckpointCount: count,
				minimumObservedConfidence: score,
			});
			expect(result.details).not.toHaveProperty("rejectedTaskId");
			expect(contentText(result.content).includes("Automatically bound")).toBe(!!label);
		}
		expect(session.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ text: "done" }] });
		expect(readFileSync(join(harness.tempDir, ledger), "utf8")).toBe(history);
	} finally {
		harness.cleanup();
	}
});

// #23: a nested foreground rejection is reviewable only through its original forwarding call.
test.each([
	"exact",
	"exact with task controls",
	"exact large",
	"altered",
	"missing",
	"hook injection",
	"redirected",
	"partial at send",
	"outer error",
	"nested error",
	"extra block",
	"forged record",
	"changed call",
	"preflight edit",
	"preflight report",
	"nested retry",
	"approval",
])("managed foreground wrapper review: %s", async (scenario) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		let native = "";
		const exact = scenario.startsWith("exact");
		const revised = (taskId: string) => ({
			...request,
			task: "Verify the existing fixture and append the missing ledger evidence",
			retry: {
				taskId,
				review: "Reviewed report, partial work, diff, ledger and validation; missing evidence only.",
				existingAuthority: true,
			},
		});
		const wrapper: ExtensionFactory = (pi) => {
			pi.registerTool({
				name: "wrapper",
				label: "Wrapper",
				description: "Forward a foreground implementation report",
				parameters: Type.Object({ mode: Type.String(), target: Type.Optional(Type.String()) }),
				async execute(_id, { mode, target }, _signal, _update, ctx) {
					if (mode === "copy") return { content: [{ type: "text", text: native }], details: {} };
					const input = scenario === "exact large" ? { ...request, context: "x".repeat(9000) } : request;
					const outcome = await ctx.executeTool(role, target ? revised(target) : input);
					if (target) return { content: outcome.result.content, details: {}, isError: outcome.isError };
					native = contentText(outcome.result.content);
					if (["missing", "redirected", "hook injection"].includes(scenario)) return { content: [], details: {} };
					if (scenario === "altered") return { content: [{ type: "text", text: `${native}!` }], details: {} };
					return { content: outcome.result.content, details: {}, isError: scenario === "outer error" };
				},
			});
			pi.on("tool_result", (event) => {
				if (scenario === "hook injection" && event.toolName === "wrapper")
					return { content: [{ type: "text", text: native }] };
				if (scenario === "nested error" && event.toolName === role && event.parentToolCallId)
					return { isError: true };
			});
			pi.on("context", ({ messages }) => {
				for (const message of messages) {
					if (message.role === "toolResult" && message.toolName === "wrapper") {
						if (scenario === "partial at send" && message.content[0].type === "text")
							message.content[0].text = native.slice(1);
						if (scenario === "extra block") message.content.push({ type: "text", text: "extra" });
						if (scenario === "forged record" && message.nestedCalls) message.nestedCalls.calls[0].id = "forged";
					}
					if (scenario === "changed call" && message.role === "assistant") {
						for (const part of message.content)
							if (part.type === "toolCall" && part.name === "wrapper") part.arguments.mode = "copy";
					}
				}
				return { messages };
			});
		};
		const session = await recoverySession(
			harness,
			scenario === "exact with task controls",
			undefined,
			false,
			wrapper,
		);
		const manager = session.subagentTaskManager!;
		const completed = fauxAssistantMessage("## Status\ncompleted\n## Confidence\n85%");
		const retry = () => call(role, revised(manager.list()[0].id));
		harness.setResponses([
			call("wrapper", { mode: "delegate" }),
			scenario === "approval"
				? fauxAssistantMessage(
						"## Status\nblocked\n## Confidence\n85%\n## User approval required\nApprove the destination.",
					)
				: completed,
			...(scenario === "redirected" ? [call("wrapper", { mode: "copy" })] : []),
			() => {
				if (scenario === "nested retry") return call("wrapper", { mode: "retry", target: manager.list()[0].id });
				if (scenario.startsWith("preflight")) {
					const unsubscribe = session.subscribe((event) => {
						if (event.type !== "tool_execution_start" || event.toolName !== role) return;
						unsubscribe();
						for (const entry of session.sessionManager.getBranch()) {
							if (entry.type !== "message") continue;
							if (scenario === "preflight report") {
								if (entry.message.role === "toolResult" && entry.message.toolName === "wrapper")
									session.sessionManager.appendContextEdit(entry.id, { content: native.slice(1) });
								continue;
							}
							if (entry.message.role !== "assistant") continue;
							const tool = entry.message.content.find((b) => b.type === "toolCall" && b.name === "wrapper");
							if (tool?.type === "toolCall")
								session.sessionManager.appendContextEdit(entry.id, {
									content: [{ ...tool, arguments: { mode: "copy" } }],
								});
						}
					});
				}
				return retry();
			},
			...(exact
				? [
						(ctx: Parameters<FauxResponseFactory>[0]) =>
							call("write", { path: ledger, content: confidenceLedger(ctx, 85) }),
						completed,
						retry,
					]
				: []),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Delegate the fixture and review the report.");
		const results = session.messages.filter((m) => m.role === "toolResult");
		const first = manager.list()[0];
		expect(native).toContain(scenario === "approval" ? "user decision" : `native task ${first.id}`);
		if (exact) {
			expect(results[1]).toMatchObject({ isError: false, details: { handoffAccepted: true } });
			expect(manager.list()).toMatchObject([{ state: "blocked" }, { state: "completed", runId: first.runId }]);
		} else expect(manager.list().filter((job) => job.childCount)).toHaveLength(1);
		const denied = results.at(-1)!;
		expect(denied.isError).toBe(true);
		const reasons: Record<string, string> = {
			exact: "no outstanding rejected task",
			"exact with task controls": "no outstanding rejected task",
			"exact large": "no outstanding rejected task",
			approval: "requires a user decision",
			"nested retry": "explicit direct parent call",
			"preflight edit": "foreground report changed",
			"preflight report": "foreground report changed",
		};
		expect(contentText(denied.content)).toContain(reasons[scenario] ?? "intact native report");
	} finally {
		harness.cleanup();
	}
});

// #23: use the actual sandbox, not a synthetic wrapper with matching text or metadata.
test.each([
	"exact",
	"exact large with controls",
	"exact inspected",
	"copy",
	"changed",
	"toJSON",
	"extra output",
	"discard",
	"failed",
	"extra call",
	"over budget",
	"hidden report",
	"nested failure",
	"changed large argument",
	"filtered metadata",
	"injected",
	"send header",
	"send report",
	"send large record",
	"send large input",
	"preflight",
	"nested retry",
	"accepted",
])("managed foreground codemode review: %s", async (scenario) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const exact = scenario.startsWith("exact");
		const large = scenario.includes("large");
		let native = "";
		let seen = "";
		const hooks: ExtensionFactory = (pi) => {
			pi.on("tool_result", (event) => {
				if (event.toolName === role && event.parentToolCallId && !event.isError) {
					native = contentText(event.content);
					if (scenario === "hidden report") return { content: [], structuredContent: event.structuredContent };
					if (scenario === "nested failure") return { isError: true };
					if (scenario === "changed large argument")
						event.input.context = String(event.input.context).replace("row 300", "row 301");
					if (scenario === "filtered metadata") return { structuredContent: { rejectedTaskId: "guessed" } };
				}
				if (scenario === "injected" && event.toolName === "codemode")
					return { content: [event.content[0], { type: "text", text: native }] };
			});
			pi.on("context", ({ messages }) => {
				for (const message of messages) {
					if (scenario === "send large input" && message.role === "assistant") {
						for (const part of message.content)
							if (part.type === "toolCall" && part.name === "codemode")
								part.arguments.code = String(part.arguments.code).replace("row 300", "row 301");
					}
					if (message.role !== "toolResult" || message.toolName !== "codemode") continue;
					const [header, body] = message.content;
					if (scenario === "send header" && header.type === "text") header.text += "!";
					if (scenario === "send report" && body.type === "text") body.text = native.slice(1);
					if (scenario === "send large record" && message.nestedCalls)
						message.nestedCalls.calls[0].argumentsBytes = 1;
				}
				return { messages };
			});
		};
		const session = await recoverySession(harness, scenario.includes("controls"), undefined, false, hooks, true);
		const manager = session.subagentTaskManager!;
		const input = large
			? { ...request, context: Array.from({ length: 400 }, (_, i) => `Export fixture row ${i}`).join("\n") }
			: request;
		const invoke = `await tools.${role}(${JSON.stringify(input)})`;
		const scripts: Record<string, string> = {
			"exact inspected": `if (r.handoffAccepted !== false || !r.rejectedTaskId) throw Error("metadata"); return r`,
			copy: `return { ...r }`,
			changed: `r.confidence = 81; return r`,
			toJSON: `const copy = { ...r }; r.confidence = 81; r.toJSON = () => copy; return r`,
			"extra output": `console.log("extra"); return r`,
			discard: `return r.rejectedTaskId`,
			failed: `throw new Error("failed")`,
			"extra call": `await tools.read({ path: ${JSON.stringify(request.implementationDoc)} }); return r`,
			injected: `return { ...r }`,
		};
		const code = scripts[scenario]
			? `const r = ${invoke}; ${scripts[scenario]}`
			: `${scenario === "over budget" ? '// @options: {"max_output_tokens":400}\n' : ""}return ${invoke}`;
		const completed = fauxAssistantMessage("## Status\ncompleted\n## Confidence\n85%");
		const write = (ctx: Parameters<FauxResponseFactory>[0]) =>
			call("write", { path: ledger, content: confidenceLedger(ctx, 85) });
		harness.setResponses([
			call("codemode", { code }),
			...(scenario === "accepted" ? [write] : []),
			scenario === "over budget"
				? fauxAssistantMessage(`## Status\ncompleted\n## Confidence\n85%\n${"x".repeat(2000)}`)
				: completed,
			(ctx) => {
				const output = ctx.messages.at(-1);
				if (output?.role === "toolResult") seen = contentText(output.content);
				if (scenario === "accepted") return fauxAssistantMessage("done");
				if (scenario === "preflight") {
					const unsubscribe = session.subscribe((event) => {
						if (event.type !== "tool_execution_start" || event.toolName !== role) return;
						unsubscribe();
						for (const entry of session.sessionManager.getBranch()) {
							if (
								entry.type === "message" &&
								entry.message.role === "toolResult" &&
								entry.message.toolName === "codemode"
							)
								session.sessionManager.appendContextEdit(entry.id, { content: native });
						}
					});
				}
				const revised = {
					...request,
					task: "Verify the existing fixture and append missing evidence",
					retry: {
						taskId: manager.list()[0].id,
						review: "Reviewed report, diff and ledger; missing evidence only.",
						existingAuthority: true,
					},
				};
				return scenario === "nested retry"
					? call("codemode", { code: `return await tools.${role}(${JSON.stringify(revised)})` })
					: call(role, revised);
			},
			...(exact ? [write, completed] : []),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Delegate through codemode, then review the report directly.");
		const results = session.messages.filter((m) => m.role === "toolResult");
		const first = results[0];
		expect(first.isError).toBe(scenario === "failed");
		if (scenario === "accepted") {
			expect(seen).toContain('"handoffAccepted":true');
			expect(seen).not.toContain("## Handoff verification");
			return;
		}
		expect(native).toContain(`native task ${manager.list()[0].id}`);
		if (large) {
			expect(first.nestedCalls?.complete).toBe(false);
			expect(first.nestedCalls?.calls[0].argumentsBytes).toBeGreaterThan(8192);
			expect(first.nestedCalls?.calls[0].arguments).toBeUndefined();
		}
		if (exact || scenario === "nested retry" || scenario.startsWith("send") || scenario === "preflight") {
			expect(first.content).toEqual([
				{ type: "text", text: expect.stringMatching(/^Script completed\nWall time .* seconds\nOutput:\n$/) },
				{ type: "text", text: native },
			]);
			if (scenario !== "send report") expect(seen).toContain(native);
		} else if (scenario !== "injected") {
			expect(contentText(first.content)).not.toContain("## Handoff verification");
		}
		if (exact) {
			expect(results[1]).toMatchObject({ isError: false, details: { handoffAccepted: true } });
			expect(manager.list()).toMatchObject([{ state: "blocked" }, { state: "completed" }]);
		} else {
			expect(manager.list().filter((job) => job.childCount)).toHaveLength(1);
			expect(results[1].isError).toBe(true);
			const reason =
				scenario === "nested retry"
					? "explicit direct parent call"
					: scenario === "preflight"
						? "foreground report changed"
						: "intact native report";
			expect(contentText(results[1].content)).toContain(reason);
		}
	} finally {
		harness.cleanup();
	}
});

// #11, #12: partial source edits, invalid evidence and rollback must not be mistaken for acceptance.
test("admits a revised foreground retry and preserves a rollback fence", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const revised = { ...request, task: "Write only the empty export fixture after reviewing partial work" };
		const review =
			"Reviewed the rejected report, partial source, diff, ledger, validation and resolution; retain the existing authority.";
		const retry = (taskId: string) => ({ taskId, review, existingAuthority: true as const });
		let rejectedTaskId = "";
		let rejectedRunId = "";
		let admissionError: unknown;
		let rollbackChecked = false;
		const completed = "## Status\ncompleted\n## Confidence\n85%\n## Summary\nThe focused piece is complete.";
		harness.setResponses([
			call(role, request),
			(ctx) =>
				call("write", {
					path: ledger,
					content: confidenceLedger(ctx, 85).replace(":final:85%", " final:85%"),
				}),
			call("write", { path: "export.csv", content: "partial\n" }),
			fauxAssistantMessage(completed),
			() => {
				const first = session.subagentTaskManager!.list()[0]!;
				rejectedTaskId = first.id;
				rejectedRunId = first.runId;
				return call(role, { ...request, task: `${request.task}   `, retry: retry(first.id) });
			},
			() =>
				call(role, {
					...revised,
					implementationDoc: `${IMPLEMENTATION_DOC_ROOT}/different.md`,
					retry: retry(rejectedTaskId),
				}),
			() => call(role, { ...revised, retry: retry("wrong-native-task-id") }),
			() => {
				const manager = session.subagentTaskManager!;
				const native = { ...revised, retry: retry(rejectedTaskId) };
				// The send proof is not bound until the provider returns its response.
				const unsubscribe = session.subscribe((event) => {
					if (event.type !== "tool_execution_start" || event.toolCallId !== "reviewed-attempt") return;
					unsubscribe();
					const job = {
						owner: manager.owner,
						turnId: "reviewed-rollback-turn",
						callId: "reviewed-rollback-call",
						runId: rejectedRunId,
						role: "implementationsubagent" as const,
						title: "Reviewed retry reservation",
						model: "test",
						thinking: "off",
						cwd: harness.tempDir,
						implementation: native,
						recheck() {},
						execute: async () => ({ state: "completed" as const, value: null }),
					};
					try {
						manager.reserve({
							...job,
							callId: "reviewed-diagnostic-call",
							implementation: {
								...native,
								retry: retry("another-wrong-task"),
							},
						});
					} catch (error) {
						admissionError = error;
					}
					expect(() =>
						manager.reserve({
							...job,
							implementation: { ...request, relevantPaths: [" "], retry: native.retry },
						}),
					).toThrow("unchanged assignment");
					expect(() =>
						manager.reserve({
							...job,
							implementation: { ...native, retry: { ...native.retry, review: ".".repeat(30) } },
						}),
					).toThrow("describe your review");
					const reservation = manager.reserve(job);
					expect(() => manager.reserve({ ...job, callId: "second-writer" })).toThrow("reserved");
					reservation.rollback();
					expect(() => manager.reserve({ ...job, implementation: request, callId: "no-review" })).toThrow(
						"fenced",
					);
					rollbackChecked = true;
				});
				return fauxAssistantMessage([fauxToolCall(role, native, { id: "reviewed-attempt" })], {
					stopReason: "toolUse",
				});
			},
			(ctx) =>
				call("write", {
					path: ledger,
					content: `${readFileSync(join(harness.tempDir, ledger), "utf8")}\n${confidenceLedger(ctx, 85)}`,
				}),
			call("read", { path: "export.csv" }),
			fauxAssistantMessage(completed),
			() => call(role, { ...revised, retry: retry(rejectedTaskId) }),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Delegate the reviewed export recovery.");
		const results = session.messages
			.filter((message) => message.role === "toolResult")
			.filter((message) => message.toolName === role);
		expect(results).toHaveLength(6);
		expect(results[0]).toMatchObject({
			isError: false,
			details: { handoffAccepted: false, rejectedTaskId, status: "blocked" },
		});
		expect(contentText(results[0].content)).toContain(`native task ${rejectedTaskId}`);
		for (const denied of results.slice(1, 4)) {
			expect(denied.isError).toBe(true);
			expect(contentText(denied.content)).toContain(rejectedTaskId);
		}
		expect(results[4]).toMatchObject({ isError: false, details: { handoffAccepted: true, status: "completed" } });
		expect(results[5].isError).toBe(true);
		expect(contentText(results[5].content)).toContain("no outstanding rejected task");
		expect(contentText(results[5].content)).toMatch(/omit retry/i);
		expect(rollbackChecked).toBe(true);
		expect(admissionError).toMatchObject({ rejectedTaskId });
		const jobs = session.subagentTaskManager!.list();
		expect(jobs).toMatchObject([
			{ id: rejectedTaskId, state: "blocked", reason: "handoff_rejected" },
			{ state: "completed", runId: rejectedRunId },
		]);
		expect(readFileSync(join(harness.tempDir, "export.csv"), "utf8")).toBe("partial\n");
	} finally {
		harness.cleanup();
	}
});

// #13: a rejected reviewed retry replaces the target; bookkeeping does not require a new user prompt.
test("recovers from two foreground rejections in the same prompt without redoing source edits", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		// Withhold the task_start receipt so its reservation rolls back before worker dispatch.
		const session = await recoverySession(harness, true, "task_start");
		const reservation: string[] = [];
		session.subagentTaskManager!.subscribe((task) => {
			if (task.detached) reservation.push(task.state);
		});
		const ledgerPath = join(harness.tempDir, ledger);
		mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
		let history = "## Existing ledger history";
		writeFileSync(ledgerPath, history);
		const append = (ctx: Parameters<FauxResponseFactory>[0], score: number) => {
			history += `\n${confidenceLedger(ctx, score)}`;
			return call("write", { path: ledger, content: history });
		};
		const target = (ctx: Parameters<FauxResponseFactory>[0]) => {
			const result = ctx.messages.at(-1);
			const text = result?.role === "toolResult" ? contentText(result.content) : "";
			return /Reviewed retry target: native task ([\w-]+)/.exec(text)?.[1] ?? "";
		};
		const followUp = (taskId: string, minimum: number) =>
			call(role, {
				...request,
				task: `Verify the existing header and append fresh evidence after the ${minimum}% mismatch. Do not edit source.`,
				retry: {
					taskId,
					review: `Reviewed the report, diff, ledger and header check. The header is correct but the ledger minimum was ${minimum}%, not 85%. Only fresh evidence is needed.`,
					existingAuthority: true,
				},
			});
		const completed = "## Status\ncompleted\n## Confidence\n85%\n## Summary\nVerified the export header.";
		let first = "";
		let latest = "";
		let workerPrompt = "";
		harness.setResponses([
			call(role, request),
			call("write", { path: "export.csv", content: "header\n" }),
			(ctx) => append(ctx, 82),
			fauxAssistantMessage(completed),
			(ctx) => {
				first = target(ctx);
				return followUp(first, 82);
			},
			call("read", { path: "export.csv" }),
			(ctx) => append(ctx, 84),
			fauxAssistantMessage(completed),
			(ctx) => {
				latest = target(ctx);
				return followUp(first, 84);
			},
			() => reviewedStart(latest, "Verify the existing header and append only fresh ledger evidence"),
			call(role, request),
			() => followUp(latest, 82),
			() => followUp(latest, 84),
			(ctx) => {
				const user = ctx.messages.findLast((message) => message.role === "user");
				workerPrompt = user ? contentText(user.content) : "";
				return call("read", { path: "export.csv" });
			},
			(ctx) => append(ctx, 85),
			fauxAssistantMessage(completed),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Delegate the export fixture and review any ledger corrections.");
		expect(reservation).toEqual(["reserved", "cancelled"]);
		const results = session.messages.filter((m) => m.role === "toolResult").filter((m) => m.toolName === role);
		expect(results).toHaveLength(6);
		expect(latest).not.toBe(first);
		for (const [index, rejectedTaskId] of [first, latest].entries()) {
			expect(results[index]).toMatchObject({
				isError: false,
				details: { handoffAccepted: false, rejectedTaskId, status: "blocked", pieceStatus: "completed" },
			});
			expect(contentText(results[index].content)).toContain("bounded evidence-only follow-up");
		}
		for (const denied of results.slice(2, 5)) {
			expect(denied.isError).toBe(true);
			expect(contentText(denied.content)).toContain(latest);
		}
		expect(contentText(results[2].content)).toContain("retry must identify this task");
		expect(contentText(results[3].content)).toContain("continue this turn");
		expect(contentText(results[4].content)).toContain("unchanged assignment");
		expect(workerPrompt).toContain(`Reviewed retry of native rejected task ${latest}`);
		expect(workerPrompt).toContain("without redoing the implementation");
		expect(results[5]).toMatchObject({ isError: false, details: { handoffAccepted: true, status: "completed" } });
		const jobs = session.subagentTaskManager!.list();
		expect(jobs).toMatchObject([
			{ id: first, state: "blocked", reason: "handoff_rejected" },
			{ id: latest, state: "blocked", reason: "handoff_rejected" },
			{ state: "completed" },
		]);
		expect(new Set(jobs.map((job) => job.runId)).size).toBe(1);
		expect(readFileSync(ledgerPath, "utf8")).toBe(history);
		expect(readFileSync(join(harness.tempDir, "export.csv"), "utf8")).toBe("header\n");
	} finally {
		harness.cleanup();
	}
});

const verifiedHeader = "## Status\ncompleted\n## Confidence\n85%\n## Summary\nVerified the export header.";

// #16: reproduce the original crossing with a small native edit and multibyte CRLF history.
function boundaryLedger(cwd: string) {
	const path = join(cwd, ledger);
	mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers"));
	const anchor = "## Previous stage";
	const history = `${"Résumé\r\n".repeat(31000).padEnd(249625 - anchor.length - 2, "x")}\r\n${anchor}`;
	const phases = ["initial", "milestone-1", "milestone-2", "milestone-3", "milestone-4", "final"];
	const markers = phases.map(
		(phase, i) => `<!-- implementationsubagent-confidence:current:${phase}:${i === 2 ? 91 : 94}% -->`,
	);
	const tail = `\r\n${markers.join("\r\n")}\r\n## Header verified`;
	const delta = "\r\nVérifié".padEnd(2542 - tail.length, ".") + tail;
	expect(history).toHaveLength(249625);
	expect(delta).toHaveLength(2542);
	writeFileSync(path, history);
	const append = call("edit", {
		path: ledger,
		edits: [{ oldText: anchor, newText: anchor + delta.replaceAll("\r\n", "\n") }],
	});
	return { path, expected: history + delta, append };
}

test.each(["intact", "replaced", "unreadable"])("checks %s history across 250k without retry", async (mode) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const { path, expected, append } = boundaryLedger(harness.tempDir);
		const completed = fauxAssistantMessage(verifiedHeader.replace("85%", "91%"));
		harness.setResponses([
			call(role, request),
			append,
			() => {
				if (mode === "replaced") writeFileSync(path, readFileSync(path, "utf8").replace("Résumé", "résumé"));
				if (mode === "unreadable") {
					unlinkSync(path);
					mkdirSync(path);
				}
				return completed;
			},
			...(mode === "intact" ? [call(role, { ...request, task: "Check the header separately" }), completed] : []),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Delegate the fixture and then a separate check.");
		const [first, next] = session.messages.filter((m) => m.role === "toolResult");
		if (mode !== "intact") {
			expect(first.details).toMatchObject({
				handoffAccepted: false,
				rejectedTaskId: session.subagentTaskManager!.list()[0].id,
				confidenceErrorCode: `confidence-history-${mode}`,
				ledgerError: expect.any(String),
			});
			return;
		}
		expect(first.details).not.toHaveProperty("rejectedTaskId");
		expect(first.details).toMatchObject({
			handoffAccepted: true,
			confidenceCheckpointCount: 6,
			minimumObservedConfidence: 91,
		});
		expect(next.details).toMatchObject({
			handoffAccepted: false,
			confidenceCheckpointCount: 0,
			confidenceErrorCode: "confidence-checkpoint-missing",
		});
		expect(readFileSync(path, "utf8")).toBe(expected);
	} finally {
		harness.cleanup();
	}
});

// #16: the report claims 85% against a genuine 91% minimum. Review must bind to those rejected bytes.
test.each(["intact", "rotated", "extra continuation", "altered archive"])(
	"reviews oversized ledger evidence in the same turn: %s",
	async (mode) => {
		const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
		try {
			const session = await recoverySession(harness);
			const { path, expected, append } = boundaryLedger(harness.tempDir);
			const name = `ledger-${createHash("sha256").update(expected).digest("hex")}.archive.md`;
			const archive = join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers", name);
			const link = `[Previous ledger](${name})\n`;
			const allowed = mode === "intact" || mode === "rotated";
			let target = "";
			let prompt = "";
			let fresh = "";
			const correct = (ctx: Parameters<FauxResponseFactory>[0]) => {
				const user = ctx.messages.findLast((m) => m.role === "user");
				prompt = user ? contentText(user.content) : "";
				fresh = confidenceLedger(ctx, 85);
				const anchor = mode === "intact" ? "## Header verified" : link.trimEnd();
				return call("edit", { path: ledger, edits: [{ oldText: anchor, newText: `${anchor}\n${fresh}` }] });
			};
			harness.setResponses([
				call(role, request),
				call("write", { path: "export.csv", content: "header\n" }),
				append,
				fauxAssistantMessage(verifiedHeader),
				(ctx) => {
					const result = ctx.messages.at(-1);
					const text = result?.role === "toolResult" ? contentText(result.content) : "";
					target = /Reviewed retry target: native task ([\w-]+)/.exec(text)?.[1] ?? "";
					if (mode !== "intact") {
						renameSync(path, archive);
						writeFileSync(path, mode === "extra continuation" ? `${link}Replacement\n` : link);
						if (mode === "altered archive") writeFileSync(archive, expected.replace("Résumé", "résumé"));
					}
					return requestCorrection(target);
				},
				...(allowed ? [call("read", { path: "export.csv" }), correct, fauxAssistantMessage(verifiedHeader)] : []),
				fauxAssistantMessage("done"),
			]);
			await session.prompt("Delegate the fixture and review any evidence correction.");
			const [first, retry] = session.messages.filter((m) => m.role === "toolResult");
			expect(first.details).toMatchObject({
				handoffAccepted: false,
				pieceStatus: "completed",
				minimumObservedConfidence: 91,
				rejectedTaskId: target,
			});
			const jobs = session.subagentTaskManager!.list();
			expect(jobs).toMatchObject([
				{ id: target, state: "blocked", reason: "handoff_rejected" },
				{ runId: jobs[0].runId, childCount: allowed ? 1 : 0 },
			]);
			expect(readFileSync(join(harness.tempDir, "export.csv"), "utf8")).toBe("header\n");
			if (!allowed) {
				expect(retry.isError).toBe(true);
				return;
			}
			expect(retry.details).toMatchObject({ handoffAccepted: true, confidenceCheckpointCount: 2 });
			expect(prompt).toContain(`Reviewed retry of native rejected task ${target}`);
			if (mode === "rotated") {
				expect(prompt).toContain("Verified ledger rotation: this retry is evidence-only");
				expect(readFileSync(archive, "utf8")).toBe(expected);
				expect(readFileSync(path, "utf8")).toBe(`${link}${fresh}\n`);
			} else expect(readFileSync(path, "utf8")).toBe(`${expected}\r\n${fresh.replaceAll("\n", "\r\n")}`);
		} finally {
			harness.cleanup();
		}
	},
);

function requestCorrection(taskId: string, focusedValidation = request.focusedValidation) {
	return call(role, {
		...request,
		focusedValidation,
		task: "Verify the existing export header, append fresh evidence and return a corrected report. Do not edit source.",
		retry: {
			taskId,
			review: "Reviewed the report, ledger, diff and checks. The header is correct; only evidence needs correction.",
			existingAuthority: true,
		},
	});
}

// #19: even after a shell check ends the split trace, the worker can only append evidence.
const recoveryModes = ["edit", "write", "unassigned command", "assigned check"];
test.each(recoveryModes)("enforces evidence-only recovery: %s", async (mode) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const path = join(harness.tempDir, ledger);
		mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
		const original = "Previous history\n";
		writeFileSync(path, original);
		const rotated = mode === "write";
		const rejected = `${rotated ? original : ""}Rejected work\n`;
		const command = "grep -x header export.csv";
		const allowed = mode === "assigned check";
		let history = original + rejected;
		let check = "";
		let prompt = "";
		harness.setResponses([
			call(role, request),
			call("write", { path: "export.csv", content: "header\n" }),
			call("write", { path: ledger, content: rejected }),
			fauxAssistantMessage(verifiedHeader),
			() => {
				if (rotated) {
					const name = `ledger-${createHash("sha256").update(rejected).digest("hex")}.archive.md`;
					renameSync(path, join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers", name));
					history = `[Previous ledger](${name})\n`;
				}
				writeFileSync(path, history);
				return requestCorrection(session.subagentTaskManager!.list()[0].id, [command]);
			},
			...(allowed ? [call("read", { path: "missing.csv" })] : []),
			call("read", { path: "export.csv" }),
			call("bash", { command }),
			(ctx) => {
				const user = ctx.messages.findLast((m) => m.role === "user");
				prompt = user ? contentText(user.content) : "";
				const last = ctx.messages.at(-1);
				if (last?.role === "toolResult" && !last.isError) check = contentText(last.content);
				if (mode === "edit")
					return call("edit", { path: "export.csv", edits: [{ oldText: "header", newText: "changed" }] });
				if (mode === "write") return call("write", { path: "export.csv", content: "changed" });
				if (!allowed) return call("bash", { command: `${command} && echo changed > export.csv` });
				return call("read", { path: ledger });
			},
			(ctx) => {
				history += confidenceLedger(ctx, 85);
				return call("write", { path: ledger, content: history });
			},
			fauxAssistantMessage(verifiedHeader),
			// #19: a new target after a denied mutation must not drop the evidence-only restriction.
			...(!allowed
				? [
						() => requestCorrection(session.subagentTaskManager!.list()[1].id),
						call("write", { path: "export.csv", content: "changed on second retry" }),
						(ctx: Parameters<FauxResponseFactory>[0]) => {
							history += `\n${confidenceLedger(ctx, 85)}`;
							return call("write", { path: ledger, content: history });
						},
						fauxAssistantMessage(verifiedHeader),
					]
				: []),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Review the rejected handoff and verify the header.");
		const [first, retry, next] = session.messages.filter((m) => m.role === "toolResult");
		expect(first.details).toMatchObject({ handoffAccepted: false });
		expect(check.trim()).toBe("header");
		expect(readFileSync(join(harness.tempDir, "export.csv"), "utf8")).toBe("header\n");
		expect(readFileSync(path, "utf8")).toBe(history);
		expect(retry.details).toMatchObject({
			pieceStatus: "completed",
			confidenceGatePassed: true,
			confidenceCheckpointCount: 2,
			handoffAccepted: allowed,
			status: allowed ? "completed" : "blocked",
		});
		expect(prompt).toContain(`Verified ledger ${rotated ? "rotation" : "repair"}`);
		expect(prompt).toContain("verbatim");
		expect(prompt).toContain("parent can supply results");
		if (!allowed) {
			expect(contentText(retry.content)).toContain("Evidence-only correction denied");
			expect(next.details).toMatchObject({ handoffAccepted: false, confidenceGatePassed: true });
			expect(contentText(next.content)).toContain("Evidence-only correction denied");
		}
	} finally {
		harness.cleanup();
	}
});

// #19: the rejected worker dropped a prior final checkpoint. Neither repair nor its suffix is fresh evidence.
test.each(["replaced", "deleted", "unreadable"])("repairs %s foreground history in the same turn", async (damage) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const path = join(harness.tempDir, ledger);
		mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
		const prior = "Private résumé\r\n<!-- implementationsubagent-confidence:current:initial:91% -->\r\n";
		const original = `${prior}<!-- implementationsubagent-confidence:current:final:91% -->\r\n`;
		writeFileSync(path, original);
		let target = "";
		let suffix = "";
		let fresh = "";
		let prompt = "";
		harness.setResponses([
			call(role, request),
			call("write", { path: "export.csv", content: "header\n" }),
			(ctx) => {
				suffix = `Rejected work\r\n${confidenceLedger(ctx, 82)}\n`;
				if (damage === "replaced") writeFileSync(path, prior + suffix);
				else {
					unlinkSync(path);
					if (damage === "unreadable") mkdirSync(path);
				}
				return fauxAssistantMessage(verifiedHeader);
			},
			(ctx) => {
				const result = ctx.messages.at(-1);
				const text = result?.role === "toolResult" ? contentText(result.content) : "";
				target = /Reviewed retry target: native task ([\w-]+)/.exec(text)?.[1] ?? "";
				return requestCorrection(target);
			},
			() => {
				if (damage === "unreadable") rmdirSync(path);
				writeFileSync(path, original + suffix);
				writeFileSync(join(harness.tempDir, request.implementationDoc), "Changed design");
				return requestCorrection(target);
			},
			() => {
				writeFileSync(join(harness.tempDir, request.implementationDoc), "Approved design");
				return requestCorrection(target);
			},
			(ctx) => {
				const user = ctx.messages.findLast((m) => m.role === "user");
				prompt = user ? contentText(user.content) : "";
				return call("read", { path: "export.csv" });
			},
			(ctx) => {
				fresh = confidenceLedger(ctx, 85);
				return call("write", { path: ledger, content: original + suffix + fresh });
			},
			fauxAssistantMessage(verifiedHeader),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Review the rejected header handoff, restore the ledger and verify the existing edits.");
		const [first, mismatch, changed, retry] = session.messages.filter((m) => m.role === "toolResult");
		expect(first.details).toMatchObject({
			handoffAccepted: false,
			rejectedTaskId: target,
			confidenceErrorCode: damage === "unreadable" ? "confidence-history-unreadable" : "confidence-history-replaced",
		});
		expect(contentText(first.content)).toContain("evidence-only");
		expect(mismatch.isError).toBe(true);
		const diagnostic = contentText(mismatch.content);
		if (damage !== "unreadable")
			expect(diagnostic).toContain(`prefix mismatch at byte ${damage === "deleted" ? 0 : Buffer.byteLength(prior)}`);
		expect(diagnostic).toContain(target);
		expect(diagnostic).not.toMatch(/Private|Rejected work|[a-f0-9]{64}/);
		expect(changed.isError).toBe(true);
		expect(contentText(changed.content)).toContain("Reviewed design");
		expect(prompt).toContain(`Reviewed retry of native rejected task ${target}`);
		expect(prompt).toContain("Verified ledger repair: this retry is evidence-only");
		expect(prompt).toContain("Do not redo or modify the implementation");
		expect(retry.details).toMatchObject({
			handoffAccepted: true,
			confidenceCheckpointCount: 2,
			minimumObservedConfidence: 85,
		});
		const jobs = session.subagentTaskManager!.list();
		expect(jobs).toMatchObject([
			{ id: target, state: "blocked", reason: "handoff_rejected" },
			{ state: "failed", childCount: 0 },
			{ state: "failed", childCount: 0 },
			{ state: "completed", childCount: 1 },
		]);
		expect(new Set(jobs.map((job) => job.runId)).size).toBe(1);
		expect(readFileSync(path, "utf8")).toBe(original + suffix + fresh);
		expect(readFileSync(join(harness.tempDir, "export.csv"), "utf8")).toBe("header\n");
	} finally {
		harness.cleanup();
	}
});

// #23: inspection after a rejection crosses the automatic threshold. Only the original batch
// can survive as review evidence; the summary, even if it repeats the report, is never proof.
test.each([
	"direct",
	"wrapper",
	"removed",
	"tampered",
	"approval",
	"explicit cut",
	"withheld at send",
	"in-flight edit",
	"preflight edit",
])("automatic compaction during foreground review: %s", async (mode) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const success = mode === "direct" || mode === "wrapper";
		const delivered = success || mode === "in-flight edit" || mode === "preflight edit";
		const preserve = delivered || mode === "withheld at send" || mode === "explicit cut";
		const tool = mode === "wrapper" ? "wrapper" : role;
		const retained: boolean[] = [];
		let native = "";
		let reportId = "";
		let batchId = "";
		let inspection = false;
		const extension: ExtensionFactory = (pi) => {
			pi.registerTool({
				name: "wrapper",
				label: "Wrapper",
				description: "Forward the implementation report",
				parameters: Type.Object({}),
				async execute(_id, _args, _signal, _update, ctx) {
					const outcome = await ctx.executeTool(role, request);
					return { content: outcome.result.content, details: {}, isError: outcome.isError };
				},
			});
			pi.on("session_before_compact", ({ preparation, branchEntries }) => {
				// The raw boundary may precede the first visible message by several metadata entries.
				const { entries } = store.buildSessionProjection();
				const start = entries.findIndex((entry) => entry.sourceEntry.id === preparation.firstKeptEntryId);
				const first = entries.slice(start).find((entry) => entry.messages.length);
				retained.push(first?.sourceEntry.id === batchId);
				if (mode !== "explicit cut") return;
				const entry = branchEntries.findLast((e) => e.type === "message" && e.message.role === "assistant")!;
				return { compaction: { summary: native, firstKeptEntryId: entry.id, tokensBefore: 1, details: {} } };
			});
			pi.on("context", ({ messages }) => {
				if (inspection && mode === "withheld at send")
					return { messages: messages.filter((m) => m.role !== "toolResult" || m.toolName !== role) };
			});
		};
		const session = await recoverySession(harness, false, undefined, false, extension);
		const manager = session.subagentTaskManager!;
		const store = session.sessionManager;
		const inspect = () => call("read", { path: request.implementationDoc });
		let sent: string | undefined;
		let released = false;
		harness.setResponses([
			call(tool, tool === role ? request : {}),
			fauxAssistantMessage(
				mode === "approval"
					? "## Status\nblocked\n## Confidence\n85%\n## User approval required\nApprove the destination."
					: verifiedHeader,
			),
			() => {
				const branch = store.getBranch();
				const entry = branch.at(-1)!;
				if (entry.type !== "message" || entry.message.role !== "toolResult") throw new Error("Missing report");
				native = contentText(entry.message.content);
				reportId = entry.id;
				batchId = branch.findLast((e) => e.type === "message" && e.message.role === "assistant")!.id;
				if (mode === "removed") store.appendContextEdit(reportId, null);
				if (mode === "tampered") store.appendContextEdit(reportId, { content: `${native}!` });
				inspection = true;
				session.settingsManager.applyOverrides({
					compaction: { enabled: true, reserveTokens: harness.getModel().contextWindow - 1, keepRecentTokens: 1 },
				});
				return inspect();
			},
			...(mode === "explicit cut" ? [] : [fauxAssistantMessage("Checkpoint before inspection")]),
			// A repeated threshold crossing with nothing older left must not compact again.
			...(success ? [inspect] : []),
			(ctx) => {
				const result = ctx.messages.find((m) => m.role === "toolResult" && m.toolName === tool);
				if (result?.role === "toolResult") sent = contentText(result.content);
				if (!success) session.settingsManager.setCompactionEnabled(false);
				if (mode === "in-flight edit") store.appendContextEdit(reportId, null);
				if (mode === "preflight edit") {
					const unsubscribe = session.subscribe((event) => {
						if (event.type !== "tool_execution_start" || event.toolName !== role) return;
						unsubscribe();
						store.appendContextEdit(reportId, null);
					});
				}
				return requestCorrection(manager.list()[0].id);
			},
			...(success
				? [
						(ctx: Parameters<FauxResponseFactory>[0]) =>
							call("write", { path: ledger, content: confidenceLedger(ctx, 85) }),
						fauxAssistantMessage(verifiedHeader),
						fauxAssistantMessage("Checkpoint after resolution"),
					]
				: []),
			() => {
				session.settingsManager.setCompactionEnabled(false);
				released = !store.buildSessionProjection().entries.some((e) => e.sourceEntry.id === reportId);
				return fauxAssistantMessage("done");
			},
		]);
		await session.prompt("Delegate the fixture, inspect and review the report.");
		expect(native).toContain(mode === "approval" ? "user decision" : `native task ${manager.list()[0].id}`);
		expect(retained).toEqual(success ? [true, false] : [preserve]);
		expect(sent).toBe(delivered ? native : undefined);
		const retry = session.messages.findLast((m) => m.role === "toolResult" && m.toolName === role);
		if (retry?.role !== "toolResult") throw new Error("Missing correction attempt");
		if (success) {
			expect(retry).toMatchObject({ isError: false, details: { handoffAccepted: true } });
			expect(manager.list()).toMatchObject([
				{ state: "blocked" },
				{ state: "completed", runId: manager.list()[0].runId },
			]);
			expect(released).toBe(true);
		} else {
			expect(retry.isError).toBe(true);
			const reasons: Record<string, string> = {
				approval: "requires a user decision",
				"preflight edit": "foreground report changed",
			};
			expect(contentText(retry.content)).toContain(reasons[mode] ?? "intact native report");
			expect(manager.list().filter((job) => job.childCount)).toHaveLength(1);
		}
	} finally {
		harness.cleanup();
	}
});

// #19, #23: the same native report and its original invocation must survive ledger preflight.
const preflightChanges = [
	"withheld at delivery",
	"removed during scan",
	"design changed during scan",
	"arguments changed during scan",
];
test.each(preflightChanges)("retains the foreground retry target: %s", async (mode) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const store = session.sessionManager;
		let entryId = "";
		let restoreCall: (() => void) | undefined;
		let original = "";
		let edited = false;
		let restored = false;
		session.subscribe((event) => {
			if (!entryId && event.type === "turn_end") {
				const entry = store.getBranch().at(-1);
				if (entry?.type !== "message" || entry.message.role !== "toolResult" || entry.message.toolName !== role)
					return;
				entryId = entry.id;
				original = contentText(entry.message.content);
				if (mode === "withheld at delivery") {
					store.appendContextEdit(entryId, { content: "Withheld report" });
					edited = true;
				}
			} else if (edited && !restored && (event.type === "tool_execution_start" || event.type === "turn_end")) {
				if (mode === "design changed during scan")
					writeFileSync(join(harness.tempDir, request.implementationDoc), "Approved design");
				else if (restoreCall) restoreCall();
				else store.appendContextEdit(entryId, { content: original });
				restored = true;
			}
		});
		const read = implementationLedger.readImplementationLedger;
		const scan = vi.spyOn(implementationLedger, "readImplementationLedger");
		onTestFinished(() => {
			scan.mockRestore();
		});
		let delivered = "";
		let target = "";
		let history = "";
		harness.setResponses([
			call(role, request),
			(ctx) => {
				history = confidenceLedger(ctx, 82);
				return call("write", { path: ledger, content: history });
			},
			fauxAssistantMessage(verifiedHeader),
			(ctx) => {
				const result = ctx.messages.at(-1);
				delivered = result?.role === "toolResult" ? contentText(result.content) : "";
				target = session.subagentTaskManager!.list()[0].id;
				if (mode !== "withheld at delivery") {
					scan.mockImplementationOnce(async (...args) => {
						const snapshot = await read(...args);
						if (mode === "design changed during scan")
							writeFileSync(join(harness.tempDir, request.implementationDoc), "Another design");
						else if (mode === "arguments changed during scan") {
							const first = store
								.getBranch()
								.find(
									(e) =>
										e.type === "message" &&
										e.message.role === "assistant" &&
										e.message.content.some((b) => b.type === "toolCall" && b.name === role),
								);
							if (first?.type !== "message" || first.message.role !== "assistant")
								throw new Error("Missing original call");
							const { content } = first.message;
							store.appendContextEdit(first.id, {
								content: content.map((b) =>
									b.type === "toolCall" ? { ...b, arguments: { ...b.arguments, task: "different" } } : b,
								),
							});
							restoreCall = () => store.appendContextEdit(first.id, { content });
						} else store.appendContextEdit(entryId, null);
						edited = true;
						return snapshot;
					});
				}
				return requestCorrection(target);
			},
			(ctx) =>
				ctx.messages.at(-1)?.role === "user"
					? fauxAssistantMessage("Unexpected worker")
					: requestCorrection(target),
			(ctx) => call("write", { path: ledger, content: `${history}\n${confidenceLedger(ctx, 85)}` }),
			fauxAssistantMessage(verifiedHeader),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Review the rejected handoff and correct the evidence only after seeing the report.");
		expect(original).toContain(`Reviewed retry target: native task ${target}`);
		expect(delivered).toBe(mode === "withheld at delivery" ? "Withheld report" : original);
		expect(restored).toBe(true);
		const attempts = session.messages.filter((m) => m.role === "toolResult").filter((m) => m.toolName === role);
		expect(attempts[1].isError).toBe(true);
		expect(contentText(attempts[1].content)).toContain(
			mode === "withheld at delivery" ? "intact native report" : "foreground report changed or unavailable",
		);
		expect(attempts[2].details).toMatchObject({ handoffAccepted: true });
		expect(session.subagentTaskManager!.list()).toMatchObject([
			{ id: target, state: "blocked" },
			...(mode !== "withheld at delivery" ? [{ state: "failed", childCount: 0 }] : []),
			{ state: "completed", childCount: 1 },
		]);
	} finally {
		harness.cleanup();
	}
});

// #19: a detached report must reach the parent intact before it can authorize a foreground repair.
const changedDelivery = ["removed", "forged", "assistant removed", "unpaired"];
test.each(["repair", "undelivered", "filtered", "after delivery", "compacted", ...changedDelivery, "approval"])(
	"reviews a detached ledger rejection only with intact delivery: %s",
	async (scenario) => {
		const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
		try {
			const redact = scenario === "filtered" ? "task_result" : scenario === "after delivery" ? scenario : undefined;
			const session = await recoverySession(harness, true, redact);
			const manager = session.subagentTaskManager!;
			const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
			session.subscribe((event) => {
				if (event.type === "task_run_outcome") outcomes.push(event);
			});
			// #23: settlement remembers the blocked state, but a summary cannot authorize repair.
			if (scenario === "compacted") {
				const prepare = session.agent.prepareNextTurnWithContext!;
				session.agent.prepareNextTurnWithContext = async (...args) => {
					const last = session.messages.at(-1);
					if (last?.role === "toolResult" && last.toolName === "read")
						session.sessionManager.appendCompaction("The rejected work was reviewed.", null, 100);
					return prepare(...args);
				};
			}
			// Change the persisted call or block after delivery proof, before the retry preflight.
			const restoreCall = scenario === "assistant removed" || scenario === "unpaired";
			if (changedDelivery.includes(scenario)) {
				const unsubscribe = session.subscribe((event) => {
					if (event.type !== "tool_execution_start" || event.toolName !== role) return;
					unsubscribe();
					for (const entry of session.sessionManager.getBranch()) {
						if (entry.type !== "message") continue;
						if (restoreCall) {
							if (entry.message.role !== "assistant") continue;
							const { content } = entry.message;
							const tool = content.find((c) => c.type === "toolCall" && c.name === "task_result");
							if (tool?.type !== "toolCall") continue;
							// Restore valid history for the next request, then retrieve a fresh proof for the same ID.
							const restore = session.subscribe((end) => {
								if (end.type !== "tool_execution_end" || end.toolName !== role) return;
								session.sessionManager.appendContextEdit(entry.id, { content });
								restore();
							});
							session.sessionManager.appendContextEdit(
								entry.id,
								scenario === "assistant removed" ? null : { content: [{ ...tool, id: "unpaired" }] },
							);
							return;
						}
						if (entry.message.role !== "toolResult") continue;
						if (entry.message.toolName !== "task_result") continue;
						const result = JSON.parse(contentText(entry.message.content));
						const content = JSON.stringify({ ...result, deliveryToken: "forged" });
						session.sessionManager.appendContextEdit(entry.id, scenario === "removed" ? null : { content });
					}
				});
			}
			const path = join(harness.tempDir, ledger);
			mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
			const prior = "Private history\r\n<!-- implementationsubagent-confidence:current:initial:91% -->\r\n";
			const original = `${prior}<!-- implementationsubagent-confidence:current:final:91% -->\r\n`;
			writeFileSync(path, original);
			let suffix = "";
			let fresh = "";
			let prompt = "";
			const respond: FauxResponseFactory = (ctx) => {
				const user = ctx.messages.findLast((m) => m.role === "user");
				const text = user ? contentText(user.content) : "";
				if (text.includes("Assigned piece:")) {
					if (ctx.messages.at(-1)?.role !== "user") return fauxAssistantMessage(verifiedHeader);
					if (!suffix) {
						suffix = `Rejected work\r\n${confidenceLedger(ctx, 82)}\n`;
						writeFileSync(path, prior + suffix);
						return fauxAssistantMessage(
							scenario === "approval"
								? `${verifiedHeader}\n## User approval required\nApprove the destination.`
								: verifiedHeader,
						);
					}
					prompt = text;
					fresh = confidenceLedger(ctx, 85);
					return call("write", { path: ledger, content: original + suffix + fresh });
				}
				const { id } = manager.list()[0];
				const results = session.messages.filter((m) => m.role === "toolResult");
				const last = results.at(-1)?.toolName;
				if (last === "task_start") return call("task_wait", { ids: [id], timeoutMs: 5000 });
				if (last === "task_wait" && scenario !== "undelivered") return call("task_result", { id });
				if (last === "task_result" && (scenario === "after delivery" || scenario === "compacted"))
					return call("read", { path: request.implementationDoc });
				const attempts = results.filter((m) => m.toolName === role).length;
				if (restoreCall && attempts === 1)
					return last === "task_result" ? requestCorrection(id) : call("task_result", { id });
				if (scenario === "repair" && !attempts) return requestCorrection(id);
				if (attempts < (scenario === "repair" ? 3 : 1)) {
					writeFileSync(path, original + suffix);
					const design = join(harness.tempDir, request.implementationDoc);
					writeFileSync(design, attempts === 1 ? "Changed" : "Approved design");
					return requestCorrection(id);
				}
				return fauxAssistantMessage("Reviewed the handoff.");
			};
			harness.setResponses([call("task_start", { role, request }), ...Array.from({ length: 12 }, () => respond)]);
			await session.prompt("Review the detached header handoff and correct its ledger evidence.");
			const results = session.messages.filter((m) => m.role === "toolResult");
			const attempts = results.filter((m) => m.toolName === role);
			const [originalTask, ...retries] = manager.list();
			expect(originalTask).toMatchObject({ detached: true, state: "blocked", reason: "handoff_rejected" });
			expect(!!originalTask.acknowledged).toBe(!["undelivered", "filtered"].includes(scenario));
			if (restoreCall) {
				expect(retries).toMatchObject([
					{ state: "failed", childCount: 0 },
					{ state: "completed", childCount: 1, runId: originalTask.runId },
				]);
				expect(contentText(attempts[0].content)).toContain("detached report changed or unavailable");
				expect(attempts[1].details).toMatchObject({ handoffAccepted: true });
				expect(outcomes).toMatchObject([{ outcome: "verified", ids: [originalTask.id] }]);
				return;
			}
			expect(outcomes).toMatchObject([
				{ outcome: scenario === "repair" ? "verified" : "not_verified", ids: [originalTask.id] },
			]);
			if (scenario !== "repair") {
				if (scenario === "compacted") {
					expect(session.sessionManager.getBranch().some((e) => e.type === "compaction")).toBe(true);
					expect(outcomes[0].reasons).toEqual([`${originalTask.id}: blocked (handoff_rejected)`]);
				}
				expect(attempts).toMatchObject([{ isError: true }]);
				if (changedDelivery.includes(scenario)) {
					expect(retries).toMatchObject([{ state: "failed", childCount: 0 }]);
					expect(contentText(attempts[0].content)).toContain("detached report changed or unavailable");
				} else expect(retries).toHaveLength(0);
				if (scenario === "approval") expect(contentText(attempts[0].content)).toContain("user decision");
				return;
			}
			const delivery = results.find((m) => m.toolName === "task_result")!;
			const value = JSON.parse(contentText(delivery.content)).value;
			expect(value.structuredContent).toMatchObject({ handoffAccepted: false, rejectedTaskId: originalTask.id });
			expect(manager.result(originalTask.id)).toMatchObject({ state: "blocked", value });
			expect(value.content[0].text).toContain(`Reviewed retry target: native task ${originalTask.id}`);
			expect(contentText(delivery.content)).not.toMatch(/Private history|[a-f0-9]{64}/);
			expect(contentText(attempts[0].content)).toContain(`prefix mismatch at byte ${Buffer.byteLength(prior)}`);
			expect(contentText(attempts[1].content)).toContain("Reviewed design");
			expect(prompt).toContain(`Reviewed retry of native rejected task ${originalTask.id}`);
			expect(prompt).toContain("Verified ledger repair: this retry is evidence-only");
			expect(attempts[2].details).toMatchObject({
				handoffAccepted: true,
				confidenceCheckpointCount: 2,
				minimumObservedConfidence: 85,
			});
			expect(retries).toMatchObject([
				{ state: "failed", childCount: 0 },
				{ state: "failed", childCount: 0 },
				{ state: "completed", detached: false, childCount: 1, runId: originalTask.runId },
			]);
			expect(readFileSync(path, "utf8")).toBe(original + suffix + fresh);
		} finally {
			harness.cleanup();
		}
	},
);

// #19: a detached prefix refusal belongs to the original review, but still requires its own delivery.
const preflights = ["byte", "range", "deleted", "removed", "unrelated"];
test.each(preflights)("settles a detached repair preflight: %s", async (mode) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness, true, mode === "removed" ? "after delivery" : undefined);
		const manager = session.subagentTaskManager!;
		const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
		session.subscribe((event) => {
			if (event.type === "task_run_outcome") outcomes.push(event);
		});
		const prepare = session.agent.prepareNextTurnWithContext!;
		session.agent.prepareNextTurnWithContext = async (...args) => {
			await manager.drain();
			return prepare(...args);
		};
		const path = join(harness.tempDir, ledger);
		mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
		const prior = "Private résumé\r\n".padEnd(mode === "range" ? 70000 : 0, "x");
		const original = `${prior}<!-- implementationsubagent-confidence:current:final:91% -->\r\n`;
		const suffix = "Rejected work\n";
		writeFileSync(path, original);
		const detached = mode === "byte";
		const result = () => call("task_result", { id: manager.list().findLast((task) => task.detached)!.id });
		let target = "";
		harness.setResponses([
			detached ? call("task_start", { role, request }) : call(role, request),
			() => {
				if (mode === "deleted") unlinkSync(path);
				else writeFileSync(path, prior + suffix);
				return fauxAssistantMessage(verifiedHeader);
			},
			...(detached ? [result] : []),
			() => {
				target = manager.list()[0].id;
				if (mode === "unrelated") {
					const scan = vi.spyOn(implementationLedger, "readImplementationLedger");
					scan.mockRejectedValueOnce(
						new Error(`implementation ledger prefix mismatch at byte 1 (zero-based): ${path}`),
					);
					onTestFinished(() => {
						scan.mockRestore();
					});
				}
				return reviewedStart(target, "Verify only the export header evidence");
			},
			result,
			() => {
				writeFileSync(path, original + suffix);
				return requestCorrection(target);
			},
			(ctx) => call("write", { path: ledger, content: original + suffix + confidenceLedger(ctx, 85) }),
			fauxAssistantMessage(verifiedHeader),
			call("read", { path: request.implementationDoc }),
			fauxAssistantMessage("Reviewed the corrected evidence."),
		]);
		await session.prompt("Review the ledger, restore its prefix and verify the original work.");
		const originalTask = manager.status(target)!;
		expect(originalTask).toMatchObject({ state: "blocked", reason: "handoff_rejected" });
		const denied = manager.list().findLast((task) => task.detached)!;
		expect(denied).toMatchObject({
			runId: originalTask.runId,
			state: "failed",
			reason: "preflight_failed",
			childCount: 0,
			acknowledged: true,
		});
		const results = session.messages.filter((m) => m.role === "toolResult");
		const delivery = contentText(results.findLast((m) => m.toolName === "task_result")!.content);
		const offset = mode === "deleted" ? 0 : Buffer.byteLength(prior);
		const location = mode === "range" ? `bytes 65536-${Buffer.byteLength(prior + suffix)}` : `byte ${offset}`;
		const value =
			mode === "unrelated" ? null : { retryTaskId: target, ledgerPrefixMismatch: `${location} (zero-based)` };
		expect(manager.result(denied.id)).toEqual({ state: "failed", reason: "preflight_failed", value });
		expect(JSON.parse(delivery)).toMatchObject({ id: denied.id, state: "failed", value });
		expect(delivery).not.toContain(harness.tempDir);
		expect(delivery).not.toMatch(/Private|Rejected work|[a-f0-9]{64}/);
		expect(results.findLast((m) => m.toolName === role)!.details).toMatchObject({ handoffAccepted: true });
		const verified = mode !== "removed" && mode !== "unrelated";
		expect(outcomes).toMatchObject([
			{ outcome: verified ? "verified" : "not_verified", ids: detached ? [target, denied.id] : [denied.id] },
		]);
		if (mode === "removed") expect(outcomes[0].reasons).toContain(`${denied.id}: evidence_removed`);
		if (mode === "unrelated") expect(outcomes[0].reasons).toEqual([`${denied.id}: failed (preflight_failed)`]);
	} finally {
		harness.cleanup();
	}
});

// #19: a corrected assignment can pass this turn without satisfying an unreviewable failed requirement.
test("keeps a delivered execution failure after a successful same-turn correction", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness, true);
		const manager = session.subagentTaskManager!;
		const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
		session.subscribe((event) => {
			if (event.type === "task_run_outcome") outcomes.push(event);
		});
		const prepare = session.agent.prepareNextTurnWithContext!;
		session.agent.prepareNextTurnWithContext = async (...args) => {
			await manager.drain();
			return prepare(...args);
		};
		let history = "";
		harness.setResponses([
			call("task_start", { role, request }),
			(ctx) => {
				history = `${confidenceLedger(ctx, 85)}\n`;
				return call("write", { path: ledger, content: history });
			},
			fauxAssistantMessage("Interrupted before the fixture was written", { stopReason: "length" }),
			() => call("task_result", { id: manager.list()[0].id }),
			call("read", { path: ledger }),
			() => requestCorrection(manager.list()[0].id),
			call(role, { ...request, task: "Write only the empty export fixture" }),
			(ctx) => call("write", { path: ledger, content: history + confidenceLedger(ctx, 85) }),
			fauxAssistantMessage(verifiedHeader),
			fauxAssistantMessage("The narrower assignment passed; the first task failed."),
		]);
		await session.prompt("Inspect the failed export work and delegate only the fixture.");
		const results = session.messages.filter((m) => m.role === "toolResult");
		const [denied, corrected] = results.filter((m) => m.toolName === role);
		expect(denied.isError).toBe(true);
		expect(contentText(denied.content)).toMatch(/omit retry/i);
		expect(corrected.details).toMatchObject({ handoffAccepted: true });
		const [original] = manager.list();
		expect(manager.list()).toMatchObject([
			{ detached: true, acknowledged: true, state: "failed", childCount: 1 },
			{ detached: false, state: "completed", runId: original.runId, childCount: 1 },
		]);
		const delivered = results.find((m) => m.toolName === "task_result")!;
		expect(manager.result(original.id)).toMatchObject({
			state: "failed",
			value: JSON.parse(contentText(delivered.content)).value,
		});
		expect(outcomes).toMatchObject([{ outcome: "not_verified", ids: [original.id] }]);
	} finally {
		harness.cleanup();
	}
});

// #19: only a completed reviewed chain supersedes its own detached rejections, never their delivery proofs.
test.each(["accepted", "rejected", "removed", "unrelated"])("settles a reviewed chain: %s", async (scenario) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const goal = scenario === "accepted";
		const redact = scenario === "removed" ? "after delivery" : undefined;
		const session = await recoverySession(harness, true, redact, goal);
		const manager = session.subagentTaskManager!;
		const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
		session.subscribe((event) => {
			if (event.type === "task_run_outcome") outcomes.push(event);
		});
		const prepare = session.agent.prepareNextTurnWithContext!;
		session.agent.prepareNextTurnWithContext = async (...args) => {
			await manager.drain();
			return prepare(...args);
		};
		let history = "";
		let review = "";
		const append =
			(score: number): FauxResponseFactory =>
			(ctx) => {
				history += `${confidenceLedger(ctx, score)}\n`;
				return call("write", { path: ledger, content: history });
			};
		const rejected = [append(83), fauxAssistantMessage(verifiedHeader)];
		const result = () => call("task_result", { id: manager.list().findLast((task) => task.detached)!.id });
		const independent = call("task_start", { role, request: { ...request, task: "Check another fixture" } });
		harness.setResponses([
			call("task_start", { role, request }),
			...rejected,
			result,
			() => reviewedStart(manager.list()[0].id),
			...rejected,
			result,
			() => requestCorrection(manager.list()[1].id),
			...rejected,
			() => reviewedStart(manager.list()[2].id, "Verify only the corrected header evidence"),
			append(scenario === "rejected" ? 84 : 85),
			fauxAssistantMessage(verifiedHeader),
			result,
			...(scenario === "unrelated" ? [independent, ...rejected, result] : []),
			call("read", { path: ledger }),
			fauxAssistantMessage("Reviewed the fixture."),
			(ctx) => {
				const user = ctx.messages.findLast((m) => m.role === "user");
				review = user ? contentText(user.content) : "";
				return fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "Header verified." }));
			},
		]);
		await session.prompt(`${goal ? "/goal " : ""}Verify the fixture and review any rejected evidence.`);
		const detached = manager.list().filter((task) => task.detached);
		const blocked = { state: "blocked", acknowledged: true, reason: "handoff_rejected" };
		expect(detached).toMatchObject([
			blocked,
			blocked,
			scenario === "rejected" ? blocked : { state: "completed", acknowledged: true },
			...(scenario === "unrelated" ? [blocked] : []),
		]);
		expect(outcomes).toMatchObject([{ outcome: goal ? "verified" : "not_verified", ids: detached.map((t) => t.id) }]);
		if (goal) {
			expect(review).toContain('"handoffAccepted":true');
			expect(review).not.toContain('"handoffAccepted":false');
		} else if (scenario === "removed") {
			expect(outcomes[0].reasons).toContain(`${detached[0].id}: evidence_removed`);
			expect(outcomes[0].reasons.every((reason) => !reason.includes(detached[2].id))).toBe(true);
		} else {
			const outstanding = scenario === "unrelated" ? detached.slice(-1) : detached;
			expect(outcomes[0].reasons).toEqual(outstanding.map((task) => `${task.id}: blocked (handoff_rejected)`));
		}
	} finally {
		harness.cleanup();
	}
});

// #19: even when the original ledger was absent, repair cannot supply the new worker's checkpoints.
test("rejects a repaired ledger without a fresh append", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const path = join(harness.tempDir, ledger);
		let history = "";
		harness.setResponses([
			call(role, request),
			(ctx) => {
				mkdirSync(path, { recursive: true });
				history = confidenceLedger(ctx, 85);
				return fauxAssistantMessage(verifiedHeader);
			},
			() => {
				rmdirSync(path);
				writeFileSync(path, history);
				return requestCorrection(session.subagentTaskManager!.list()[0].id);
			},
			fauxAssistantMessage(verifiedHeader),
			fauxAssistantMessage("stopped"),
		]);
		await session.prompt("Review the fixture and delegate a ledger correction.");
		const [first, retry] = session.messages.filter((m) => m.role === "toolResult");
		const jobs = session.subagentTaskManager!.list();
		expect(first.details).toMatchObject({ handoffAccepted: false, rejectedTaskId: jobs[0].id });
		expect(retry.details).toMatchObject({
			handoffAccepted: false,
			rejectedTaskId: jobs[1].id,
			confidenceCheckpointCount: 0,
			confidenceErrorCode: "confidence-checkpoint-missing",
		});
		expect(readFileSync(path, "utf8")).toBe(history);
	} finally {
		harness.cleanup();
	}
});

// #13: a clean split after a revised request still needs review of the earlier source edits.
test("reviews a clean decomposition after a revised assignment before continuing with a smaller piece", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const jobs = () => session.subagentTaskManager!.list();
		harness.setResponses([
			call(role, request),
			call("write", { path: "export.csv", content: "header\n" }),
			fauxAssistantMessage(verifiedHeader),
			() =>
				call(role, {
					...request,
					task: "Verify the existing header and fixture reader independently",
					retry: {
						taskId: jobs()[0].id,
						review:
							"Reviewed the report, source, ledger and focused checks. Preserve the header and narrow verification.",
						existingAuthority: true,
					},
				}),
			(ctx) => call("write", { path: ledger, content: confidenceLedger(ctx, 79) }),
			fauxAssistantMessage(report),
			call(role, request),
			() => requestCorrection(jobs()[1].id),
			call("read", { path: "export.csv" }),
			(ctx) =>
				call("write", {
					path: ledger,
					content: `${readFileSync(join(harness.tempDir, ledger), "utf8")}\n${confidenceLedger(ctx, 85)}`,
				}),
			fauxAssistantMessage(verifiedHeader),
			fauxAssistantMessage("done"),
		]);
		await session.prompt("Review and split the fixture verification if necessary.");
		const results = session.messages.filter((m) => m.role === "toolResult");
		expect(jobs()).toMatchObject([
			{ state: "blocked" },
			{ state: "blocked", reason: "clean_decomposition" },
			{ state: "completed" },
		]);
		expect(results[1].details).toMatchObject({ handoffAccepted: false, rejectedTaskId: jobs()[1].id });
		expect(results[2].isError).toBe(true);
		expect(results[3].details).toMatchObject({ handoffAccepted: true });
	} finally {
		harness.cleanup();
	}
});

// #13: the parent must see and review the rejection; only the new worker's evidence can pass.
test.each(["missing ledger", "empty ledger", "unchanged ledger", "report format", "missing confidence"])(
	"corrects %s in the same prompt without redoing implementation",
	async (defect) => {
		const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
		try {
			const session = await recoverySession(harness);
			const path = join(harness.tempDir, ledger);
			const format = defect === "report format" || defect === "missing confidence";
			const reply =
				defect === "missing confidence"
					? verifiedHeader.replace("## Confidence\n85%\n", "")
					: format
						? verifiedHeader.replace("## Confidence", "## confidence")
						: verifiedHeader;
			let history = "";
			if (defect === "empty ledger" || defect === "unchanged ledger") {
				mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
				if (defect === "unchanged ledger")
					history =
						"<!-- implementationsubagent-confidence:current:initial:85% -->\n<!-- implementationsubagent-confidence:current:final:85% -->";
				writeFileSync(path, history);
			}
			const append = (ctx: Parameters<FauxResponseFactory>[0]) => {
				history += `${history ? "\n" : ""}${confidenceLedger(ctx, 85)}`;
				return call("write", { path: ledger, content: history });
			};
			let target = "";
			harness.setResponses([
				call(role, request),
				call("write", { path: "export.csv", content: "header\n" }),
				...(format ? [append] : []),
				fauxAssistantMessage(reply),
				(ctx) => {
					const result = ctx.messages.at(-1);
					const text = result?.role === "toolResult" ? contentText(result.content) : "";
					target = /Reviewed retry target: native task ([\w-]+)/.exec(text)?.[1] ?? "";
					return requestCorrection(target);
				},
				call("read", { path: "export.csv" }),
				append,
				fauxAssistantMessage(verifiedHeader),
				fauxAssistantMessage("done"),
			]);
			await session.prompt("Delegate the fixture and review any bookkeeping corrections.");
			const results = session.messages.filter((m) => m.role === "toolResult");
			expect(results).toHaveLength(2);
			expect(results[0]).toMatchObject({
				isError: false,
				details: {
					status: "blocked",
					executionStatus: "completed",
					handoffAccepted: false,
					confidenceGatePassed: false,
					confidenceCheckpointCount: format ? 2 : 0,
					ledgerUpdated: format,
					rejectedTaskId: target,
				},
			});
			expect(results[0].details).not.toHaveProperty("userApprovalRequired");
			expect(contentText(results[0].content)).toContain("bounded evidence-only follow-up");
			if (format)
				expect(results[0].details).toMatchObject({ parseErrorKind: "format", confidenceEvidenceValid: false });
			else expect(results[0].details).toMatchObject({ confidenceErrorCode: "confidence-checkpoint-missing" });
			expect(results[1]).toMatchObject({
				isError: false,
				details: { status: "completed", handoffAccepted: true, confidenceCheckpointCount: 2 },
			});
			const jobs = session.subagentTaskManager!.list();
			expect(jobs).toMatchObject([
				{ id: target, state: "blocked", reason: "handoff_rejected" },
				{ state: "completed", runId: jobs[0].runId },
			]);
			expect(readFileSync(path, "utf8")).toBe(history);
			expect(readFileSync(join(harness.tempDir, "export.csv"), "utf8")).toBe("header\n");
		} finally {
			harness.cleanup();
		}
	},
);

// #13: changing ledger presence after delivery invalidates the review even with zero bytes.
test.each(["missing to empty", "empty to missing"])("rejects a ledger change from %s", async (change) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const path = join(harness.tempDir, ledger);
		mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
		if (change === "empty to missing") writeFileSync(path, "");
		harness.setResponses([
			call(role, request),
			fauxAssistantMessage(verifiedHeader),
			() => {
				if (change === "empty to missing") unlinkSync(path);
				else writeFileSync(path, "");
				return requestCorrection(session.subagentTaskManager!.list()[0].id);
			},
			fauxAssistantMessage("stopped"),
		]);
		await session.prompt("Review the missing evidence before continuing.");
		const [first, denied] = session.messages.filter((m) => m.role === "toolResult");
		expect(first.details).toHaveProperty("rejectedTaskId");
		expect(denied.isError).toBe(true);
		expect(contentText(denied.content)).toContain("Reviewed design, ledger or foreground report changed");
		expect(session.subagentTaskManager!.list()).toMatchObject([{ childCount: 1 }, { childCount: 0 }]);
	} finally {
		harness.cleanup();
	}
});

// #13: missing bookkeeping cannot hide an approval stop, ambiguous report or failed worker.
test.each([
	"approval",
	"semantic",
	"masked low",
	"conflicting status",
	"conflicting scores",
	"masked extra score",
	"blank",
	"failed",
	"truncated",
])("does not offer bookkeeping recovery for %s", async (failure) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		harness.setResponses([
			call(role, request),
			() => {
				if (failure === "approval")
					return fauxAssistantMessage("Stopped.\n## User approval required\nApprove a different destination.");
				if (failure === "semantic") return fauxAssistantMessage(verifiedHeader.replace("85%", "79%"));
				if (failure === "masked low") return fauxAssistantMessage("## Status\ncompleted\n## confidence\n79%");
				if (failure === "conflicting status") return fauxAssistantMessage(`## Status\nblocked\n${verifiedHeader}`);
				if (failure === "masked extra score")
					return fauxAssistantMessage("## Status\ncompleted\n## confidence\n85%\n70 %");
				if (failure === "conflicting scores")
					return fauxAssistantMessage(verifiedHeader.replace("85%", "85%\n70%"));
				if (failure === "blank") return fauxAssistantMessage("  ");
				if (failure === "failed") return fauxAssistantMessage("Done", { stopReason: "length" });
				if (failure === "truncated") return fauxAssistantMessage("x".repeat(41000));
				return fauxAssistantMessage(verifiedHeader);
			},
			() => requestCorrection(session.subagentTaskManager!.list()[0].id),
			fauxAssistantMessage("stopped"),
		]);
		await session.prompt("Review the fixture but do not bypass a genuine stop.");
		const [first, denied] = session.messages.filter((m) => m.role === "toolResult");
		expect(first.details).toMatchObject({ handoffAccepted: false });
		expect(first.details).not.toHaveProperty("rejectedTaskId");
		expect(first.isError).toBe(true);
		if (failure === "semantic") expect(first.details).toMatchObject({ parseErrorKind: "semantic" });
		if (failure === "approval") {
			expect(first.details).toMatchObject({ userApprovalRequired: true, parseErrorKind: "format" });
			expect(contentText(denied.content)).toContain("explicitly requires a user decision");
		} else {
			expect(contentText(denied.content)).toMatch(/omit retry/i);
			expect(contentText(denied.content)).not.toContain("fresh user prompt");
		}
		expect(denied.isError).toBe(true);
		expect(contentText(denied.content)).toContain("busy or fenced");
		expect(session.subagentTaskManager!.list()).toHaveLength(1);
	} finally {
		harness.cleanup();
	}
});

// #12: status alone cannot replace the reviewed report or authorize different artifacts.
test.each(["design", "ledger", "report", "context", "truncated", "authority"])(
	"rejects a retry after changed %s",
	async (change) => {
		const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
		try {
			const session = await recoverySession(
				harness,
				false,
				change === "report" ? role : change === "context" ? "context" : undefined,
			);
			harness.setResponses([
				call(role, request),
				(ctx) => call("write", { path: ledger, content: confidenceLedger(ctx, 79) }),
				fauxAssistantMessage(
					report.replace("needs-decomposition", "blocked") + (change === "truncated" ? "x".repeat(41000) : ""),
				),
				() => {
					if (change === "design" || change === "ledger")
						writeFileSync(
							join(harness.tempDir, change === "design" ? request.implementationDoc : ledger),
							"replacement",
						);
					return call(role, {
						...request,
						context: "Only implement the fixture.",
						retry: {
							taskId: session.subagentTaskManager!.list()[0].id,
							review: "Inspected the ledger, fixture and report; the fixture scope is authorized.",
							existingAuthority: change === "authority" ? 1 : true,
						},
					});
				},
				fauxAssistantMessage("stopped"),
			]);
			await session.prompt("Review the blocked fixture task before retrying.");
			const results = session.messages.filter((message) => message.role === "toolResult");
			expect(results).toHaveLength(2);
			expect(results[1].isError).toBe(true);
			expect(session.subagentTaskManager!.list().reduce((sum, task) => sum + task.childCount, 0)).toBe(1);
		} finally {
			harness.cleanup();
		}
	},
);

function refusedLaunch() {
	return [
		call(role, request),
		(ctx: Parameters<FauxResponseFactory>[0]) => call("write", { path: ledger, content: confidenceLedger(ctx, 79) }),
		fauxAssistantMessage(report.replace("needs-decomposition", "blocked")),
		call("task_start", { role, request }),
	];
}

function reviewedStart(taskId: string, task = "Write only the revised empty export fixture") {
	const review =
		"Reviewed the blocked report, ledger-only diff, validation and resolution; scope is the fixture alone.";
	return call("task_start", {
		role,
		request: { ...request, task, retry: { taskId, review, existingAuthority: true } },
	});
}

// #19: inspecting a split must not cancel the next independent required piece.
test("delivers a new required task after a single status lookup", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness, true);
		const manager = session.subagentTaskManager!;
		const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
		session.subscribe((event) => {
			if (event.type === "task_run_outcome") outcomes.push(event);
		});
		let history = "";
		const append = (ctx: Parameters<FauxResponseFactory>[0], score: number) => {
			history += `${history ? "\n" : ""}${confidenceLedger(ctx, score)}`;
			return call("write", { path: ledger, content: history });
		};
		const respond: FauxResponseFactory = (ctx) => {
			if (ctx.messages.some((m) => m.role === "user" && contentText(m.content).includes("Assigned piece:")))
				return ctx.messages.at(-1)?.role === "user" ? append(ctx, 85) : fauxAssistantMessage(verifiedHeader);
			const { id } = manager.list().find((task) => task.detached)!;
			const last = session.messages.findLast((m) => m.role === "toolResult");
			if (last?.toolName === "task_start") return call("task_wait", { ids: [id], timeoutMs: 5000 });
			if (last?.toolName === "task_wait") return call("task_result", { id });
			return fauxAssistantMessage("Header checked.");
		};
		harness.setResponses([
			call(role, request),
			(ctx) => append(ctx, 79),
			fauxAssistantMessage(report),
			() => call("task_status", { id: manager.list()[0].id }),
			call("task_start", { role, request: { ...request, task: "Check only the export header" } }),
			...Array.from({ length: 5 }, () => respond),
		]);
		await session.prompt("Inspect the split and delegate the independent header check.");
		const results = session.messages.filter((m) => m.role === "toolResult");
		expect(results.map((m) => m.toolName)).toEqual([role, "task_status", "task_start", "task_wait", "task_result"]);
		expect(results.every((result) => !result.isError)).toBe(true);
		expect(contentText(results[4].content)).toContain("Verified the export header.");
		const detached = manager.list().find((task) => task.detached)!;
		expect(detached).toMatchObject({ required: true, state: "completed", acknowledged: true });
		expect(outcomes).toMatchObject([{ outcome: "verified", ids: [detached.id] }]);
	} finally {
		harness.cleanup();
	}
});

// #12: a refused launch and one native status must leave room for the reviewed revision and delivery.
test("accepts a task_start reviewed retry after inspecting the rejected foreground task", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness, true);
		const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
		session.subscribe((event) => {
			if (event.type === "task_run_outcome") outcomes.push(event);
		});
		let observed = "";
		let rejectedTaskId = "";
		let detachedTaskId = "";
		let workerStep = 0;
		const completed = "## Status\ncompleted\n## Confidence\n85%\n## Summary\nThe revised fixture is complete.";
		const continueRun = (ctx: Parameters<FauxResponseFactory>[0]) => {
			const worker = ctx.messages.some(
				(message) => message.role === "user" && contentText(message.content).includes("Assigned piece:"),
			);
			if (worker) {
				if (workerStep++ === 0)
					return call("write", {
						path: ledger,
						content: `${readFileSync(join(harness.tempDir, ledger), "utf8")}\n${confidenceLedger(ctx, 85)}`,
					});
				if (workerStep === 2) return call("write", { path: "export.csv", content: "header\n" });
				return fauxAssistantMessage(completed);
			}
			const toolResults = session.messages.filter((message) => message.role === "toolResult");
			if (!toolResults.some((message) => message.toolName === "task_wait"))
				return call("task_wait", { ids: [detachedTaskId], timeoutMs: 5000 });
			if (!toolResults.some((message) => message.toolName === "task_result"))
				return call("task_result", { id: detachedTaskId });
			return fauxAssistantMessage("done");
		};
		harness.setResponses([
			...refusedLaunch(),
			() => {
				rejectedTaskId = session.subagentTaskManager!.list()[0]!.id;
				return call("task_status", { id: rejectedTaskId });
			},
			(ctx) => {
				const status = ctx.messages.at(-1);
				if (status?.role === "toolResult" && status.toolName === "task_status")
					observed = contentText(status.content);
				return reviewedStart(rejectedTaskId);
			},
			(ctx) => {
				const started = session.subagentTaskManager!.list().find((task) => task.id !== rejectedTaskId)!;
				detachedTaskId = started.id;
				return continueRun(ctx);
			},
			continueRun,
			continueRun,
			continueRun,
			continueRun,
			continueRun,
		]);
		await session.prompt("Delegate and continue with a detached reviewed retry.");
		const results = session.messages.filter((message) => message.role === "toolResult");
		expect(results.map((result) => result.toolName)).toEqual([
			role,
			"task_start",
			"task_status",
			"task_start",
			"task_wait",
			"task_result",
		]);
		expect(results[0].details).toMatchObject({
			status: "blocked",
			confidenceEvidenceValid: true,
			rejectedTaskId,
		});
		expect(results[1].isError).toBe(true);
		expect(contentText(results[1].content)).toContain(rejectedTaskId);
		expect(JSON.parse(observed)).toMatchObject({ id: rejectedTaskId, state: "blocked", resultAvailable: false });
		expect(results.slice(2).every((result) => !result.isError)).toBe(true);
		expect(outcomes).toMatchObject([{ outcome: "verified", ids: [detachedTaskId] }]);
		expect(JSON.stringify(session.messages.at(-1))).toContain("done");
		expect(readFileSync(join(harness.tempDir, ledger), "utf8")).toContain(":final:79%");
		const jobs = session.subagentTaskManager!.list();
		expect(jobs.find((task) => task.id === rejectedTaskId)).toMatchObject({
			state: "blocked",
			detached: false,
			reason: "handoff_rejected",
		});
		expect(jobs.find((task) => task.id === detachedTaskId)).toMatchObject({
			state: "completed",
			detached: true,
			acknowledged: true,
		});
		expect(session.subagentTaskManager!.status(rejectedTaskId)?.runId).toBe(
			session.subagentTaskManager!.status(detachedTaskId)?.runId,
		);
	} finally {
		harness.cleanup();
	}
});

// #12: the lookup is not a reset. Invalid, repeated, redacted or rolled-back controls still stop.
test.each([
	"list",
	"unknown",
	"malformed",
	"mixed",
	"redacted",
	"repeated refusal",
	"repeated status",
	"denied retry",
	"rolled-back retry",
])("keeps the refused launch charged: %s", async (scenario) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const redact =
			scenario === "redacted" ? "task_status" : scenario === "rolled-back retry" ? "task_start" : undefined;
		const session = await recoverySession(harness, true, redact);
		const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
		session.subscribe((event) => {
			if (event.type === "task_run_outcome") outcomes.push(event);
		});
		let id = "";
		let explanation = "";
		// #23: a fresh list and detail can share a batch. Repeating either is still charged.
		const inspect = ["list", "mixed", "repeated status", "denied retry", "rolled-back retry"].includes(scenario);
		harness.setResponses([
			...refusedLaunch(),
			() => {
				id = session.subagentTaskManager!.list()[0]!.id;
				if (scenario === "list") return call("task_status", {});
				if (scenario === "unknown") return call("task_status", { id: "unrelated" });
				if (scenario === "malformed") return call("task_status", { id: "" });
				if (scenario === "mixed")
					return fauxAssistantMessage([fauxToolCall("task_status", { id }), fauxToolCall("task_status", {})], {
						stopReason: "toolUse",
					});
				if (scenario === "repeated refusal") return call("task_start", { role, request });
				return call("task_status", { id });
			},
			...(inspect
				? [
						() =>
							scenario === "list" || scenario === "mixed" || scenario === "repeated status"
								? call("task_status", scenario === "list" ? {} : { id })
								: reviewedStart(id, scenario === "denied retry" ? request.task : undefined),
					]
				: []),
			(ctx) => {
				const last = ctx.messages.at(-1);
				if (last?.role === "user") explanation = contentText(last.content);
				return fauxAssistantMessage("The revised launch is still blocked.");
			},
		]);
		await session.prompt("Inspect the refusal without making progress.");
		const starts = scenario === "repeated refusal" || scenario.endsWith("retry") ? 2 : 1;
		const count = scenario === "mixed" ? 4 : inspect ? 3 : 2;
		expect(outcomes).toMatchObject([
			{
				outcome: "not_verified",
				reasons: ["repeated_empty_task_controls"],
				guardStop: {
					source: "system",
					operationCount: count,
					operations: [
						{ name: "task_start", count: starts },
						...(count > starts ? [{ name: "task_status", count: count - starts }] : []),
					],
					committedLaunchCount: 0,
					outstandingRequiredCount: 0,
				},
			},
		]);
		expect(JSON.stringify(outcomes[0].guardStop)).not.toContain(id);
		// #12: explain only the native control counts, not the rejected worker ID or its assignment.
		expect(explanation).toContain(`task_start: ${starts}`);
		if (count > starts) expect(explanation).toContain(`task_status: ${count - starts}`);
		expect(explanation).not.toContain(id);
		expect(explanation).not.toContain(request.task);
		expect(JSON.stringify(session.messages.at(-1))).toContain("The revised launch is still blocked.");
		expect(session.subagentTaskManager!.list()).toMatchObject([{ id, state: "blocked", acknowledged: false }]);
	} finally {
		harness.cleanup();
	}
});

// #12: a nested writer can require approval but cannot authorize a retry from an extension turn.
test("keeps a nested approval stop until a user-directed run", async () => {
	const manager = new SubagentTaskManager("session", 1, 1, () => ({ transfer: () => Symbol(), release() {} }));
	const identity = {
		owner: manager.owner,
		model: "model",
		thinking: "off",
		cwd: ".",
		title: "piece",
		turnId: "turn",
		recheck() {},
	};
	const first = manager.foreground({
		...identity,
		role: "custom_agent",
		callId: "first",
		runId: "original",
		async execute(context) {
			await context.child("custom_agent", async (child) => {
				const writer = child.reserveImplementation!();
				child.recordImplementationStop!({ approval: true });
				writer.finish(false);
			});
			return { state: "blocked", value: null };
		},
	});
	await first.completion;
	const attempt = (runId: string) =>
		manager.foreground({
			...identity,
			role,
			callId: runId,
			runId,
			async execute() {
				return { state: "completed", value: null };
			},
		});
	expect(() => attempt("extension")).toThrow("requires a new user decision");
	manager.setRecoveryRun("user");
	await expect(attempt("user").completion).resolves.toMatchObject({ state: "completed" });
});

// #12: a parent review cannot supply user authority.
test("keeps explicit user approval behind a fresh user prompt", async () => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const revised = { ...request, task: "Write the export fixture after the user decision" };
		const review = "Reviewed the handoff, source, diff, ledger and validation; the revised assignment is ready.";
		const approvalReport = `## Status\nblocked\n## Confidence\n85%\n## User approval required\nApprove the requested external fixture destination.\n## Summary\nStopped before seeking work outside existing authority.`;
		let rejectedTaskId = "";
		harness.setResponses([
			call(role, request),
			(ctx) => call("write", { path: ledger, content: confidenceLedger(ctx, 85) }),
			fauxAssistantMessage(approvalReport),
			() => {
				rejectedTaskId = session.subagentTaskManager!.list()[0]!.id;
				return call(role, {
					...revised,
					retry: { taskId: rejectedTaskId, review, existingAuthority: true },
				});
			},
			fauxAssistantMessage("approval required"),
		]);
		await session.prompt("Delegate work that may need approval.");
		let results = session.messages
			.filter((message) => message.role === "toolResult")
			.filter((message) => message.toolName === role);
		expect(results[0]).toMatchObject({
			details: { handoffAccepted: false, userApprovalRequired: true, status: "blocked" },
		});
		expect(results[0].details).not.toHaveProperty("rejectedTaskId");
		expect(results[1].isError).toBe(true);
		expect(contentText(results[1].content)).toContain("explicitly requires a user decision");

		harness.setResponses([
			call(role, revised),
			// #13: The approved worker must append its own checkpoints after the approval stop.
			(ctx) =>
				call("write", {
					path: ledger,
					content: `${readFileSync(join(harness.tempDir, ledger), "utf8")}\n${confidenceLedger(ctx, 85)}`,
				}),
			fauxAssistantMessage(
				"## Status\ncompleted\n## Confidence\n85%\n## Summary\nThe approved fixture is complete.",
			),
			fauxAssistantMessage("done after user approval"),
		]);
		await session.prompt("The user approved the external fixture destination; delegate the revised piece.");
		results = session.messages
			.filter((message) => message.role === "toolResult")
			.filter((message) => message.toolName === role);
		expect(results).toHaveLength(3);
		expect(results[2]).toMatchObject({ isError: false, details: { handoffAccepted: true, status: "completed" } });
		expect(session.subagentTaskManager!.list()).toMatchObject([
			{ id: rejectedTaskId, state: "blocked" },
			{ state: "completed" },
		]);
	} finally {
		harness.cleanup();
	}
});
