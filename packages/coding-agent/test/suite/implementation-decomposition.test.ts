import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	contentText,
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxToolCall,
	getSystemMessageText,
} from "@earendil-works/pi-ai";
import { expect, onTestFinished, test } from "vitest";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { ledgerOnlyTrace } from "../../src/core/subagents/activity.ts";
import { IMPLEMENTATION_DOC_ROOT } from "../../src/core/subagents/implementation-docs.ts";
import { SubagentTaskManager, type TaskContext } from "../../src/core/subagents/task-manager.ts";
import type { TaskTools } from "../../src/core/subagents/task-tools.ts";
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
	redact?: "task_start" | "task_status" | "context" | typeof role,
	goal = false,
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
			(pi) => {
				if (!redact) return;
				if (redact === "context") {
					pi.on("context", ({ messages }) => {
						for (const message of messages) {
							if (
								message.role === "toolResult" &&
								message.toolName === role &&
								message.content[0]?.type === "text"
							)
								message.content[0].text = "Withheld report";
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

// #15: surface unsafe splits on the original handoff, not just on the next admission.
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
			if (reason) {
				const status = session.messages
					.filter((m) => m.role === "toolResult")
					.find((m) => m.toolName === "task_status");
				const guidance = expect.stringContaining("fresh user prompt");
				expect(results[0].details).toMatchObject({ splitReason: reason, splitGuidance: guidance });
				expect(results[0].details).not.toHaveProperty("rejectedTaskId");
				expect(jobs[0].reason).toBe(reason);
				const snapshot = JSON.parse(contentText(status!.content));
				expect(snapshot).toMatchObject({ id: jobs[0].id, reason, splitGuidance: guidance });
				for (const result of results)
					expect(contentText(result.content)).toContain(`[${reason}] ${snapshot.splitGuidance}`);
				expect(results[1].isError).toBe(true);
			}
			if (scenario === "batch scout") {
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
		expect(first.details).not.toHaveProperty("rejectedTaskId");
		if (mode !== "intact") {
			expect(first.details).toMatchObject({
				handoffAccepted: false,
				confidenceErrorCode: `confidence-history-${mode}`,
				ledgerError: expect.any(String),
			});
			return;
		}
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

function requestCorrection(taskId: string) {
	return call(role, {
		...request,
		task: "Verify the existing export header, append fresh evidence and return a corrected report. Do not edit source.",
		retry: {
			taskId,
			review: "Reviewed the report, ledger, diff and checks. The header is correct; only evidence needs correction.",
			existingAuthority: true,
		},
	});
}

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

// #13: missing bookkeeping cannot hide an approval stop, ambiguous report, failed worker or lost history.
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
	"deleted",
	"replaced",
	"snapshot error",
])("does not offer bookkeeping recovery for %s", async (failure) => {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	try {
		const session = await recoverySession(harness);
		const path = join(harness.tempDir, ledger);
		mkdirSync(join(harness.tempDir, IMPLEMENTATION_DOC_ROOT, "ledgers"));
		if (failure === "deleted" || failure === "replaced") writeFileSync(path, "Previous work");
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
				if (failure === "deleted") unlinkSync(path);
				if (failure === "replaced") writeFileSync(path, "Replacement");
				if (failure === "snapshot error") mkdirSync(path);
				return fauxAssistantMessage(verifiedHeader);
			},
			() => requestCorrection(session.subagentTaskManager!.list()[0].id),
			fauxAssistantMessage("stopped"),
		]);
		await session.prompt("Review the fixture but do not bypass a genuine stop.");
		const [first, denied] = session.messages.filter((m) => m.role === "toolResult");
		expect(first.details).toMatchObject({ handoffAccepted: false });
		expect(first.details).not.toHaveProperty("rejectedTaskId");
		expect(first.isError).toBe(!["deleted", "replaced", "snapshot error"].includes(failure));
		if (failure === "semantic") expect(first.details).toMatchObject({ parseErrorKind: "semantic" });
		if (failure === "approval") {
			expect(first.details).toMatchObject({ userApprovalRequired: true, parseErrorKind: "format" });
			expect(contentText(denied.content)).toContain("explicitly requires a user decision");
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
		const inspect = ["repeated status", "denied retry", "rolled-back retry"].includes(scenario);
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
							scenario === "repeated status"
								? call("task_status", { id })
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
		const count = inspect || scenario === "mixed" ? 3 : 2;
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
