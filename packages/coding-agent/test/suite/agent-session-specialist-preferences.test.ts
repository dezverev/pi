import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools } from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { expect, onTestFinished, test, vi } from "vitest";
import { CONFIG_DIR_NAME } from "../../src/config.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { IMPLEMENTATION_DOC_ROOT } from "../../src/core/subagents/implementation-docs.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const bothModes = test.each(["legacy", "managed"] as const);

async function fixture(mode: "legacy" | "managed", excluded = false) {
	const critic = vi.fn();
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			(pi) => {
				pi.on("tool_call", async (event) => {
					if (event.toolName === "visual-critic") {
						critic(event.input);
						return { block: true, reason: "Stop before inference" };
					}
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const agentDir = join(cwd, "agent");
	const globalPath = join(agentDir, "settings.json");
	const projectPath = join(cwd, CONFIG_DIR_NAME, "settings.json");
	mkdirSync(join(cwd, ".git"), { recursive: true });
	mkdirSync(join(cwd, CONFIG_DIR_NAME), { recursive: true });
	mkdirSync(join(agentDir, "custom-agents"), { recursive: true });
	writeFileSync(
		join(agentDir, "custom-agents", "geometry.md"),
		"---\nname: geometry\ndescription: Inspect geometry\ncommand: asset\ntools: [read]\n---\nInspect geometry",
	);
	writeFileSync(projectPath, JSON.stringify({ useDebuggerSubagent: false, useVisualCritic: false }));
	writeFileSync(
		globalPath,
		JSON.stringify({
			subagentExecutionMode: mode,
			subagentTasks: { backgroundExecution: true, customAgents: "global" },
			allowImplementationDebugging: true,
			...(excluded && { useVisualCritic: false, useDebuggerSubagent: false }),
		}),
	);
	const settings = SettingsManager.create(cwd, agentDir);
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		settingsManager: settings,
		sessionManager: SessionManager.inMemory(cwd),
		modelRuntime: run.session.modelRuntime,
		resourceLoader: run.session.resourceLoader,
		model: run.session.modelRuntime.getModel("faux", "parent")!,
		subagentHost: "rpc",
		excludeTools: excluded ? ["debugger*", "visual-critic"] : [],
	});
	onTestFinished(() => session.shutdown());
	const notify = vi.fn();
	await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
	// Reload resets provider registrations, including the harness transport.
	const reloadTransport = async () => {
		await session.reload();
		const transport = registerFauxProvider({ api: run.faux.api, models: run.models });
		onTestFinished(transport.unregister);
		return transport;
	};
	return { run, session, settings, cwd, agentDir, globalPath, projectPath, notify, critic, reloadTransport };
}

bothModes("%s reloads global specialist preferences independently of project settings", async (mode) => {
	const { session, settings, projectPath, globalPath, notify } = await fixture(mode);
	const check = (debuggerEnabled: boolean, criticEnabled: boolean) => {
		for (const [name, enabled] of [
			["debuggersubagent", debuggerEnabled],
			["visual-critic", criticEnabled],
		] as const) {
			expect(session.getAllTools().some((tool) => tool.name === name)).toBe(enabled);
			expect(session.getCallableToolNames().includes(name)).toBe(enabled);
		}
	};
	expect(session.effectiveSubagentExecution.mode).toBe(mode);
	expect(settings.getSettings().useVisualCritic).toBe(false);
	check(true, true);
	const project = JSON.stringify({ useDebuggerSubagent: true, useVisualCritic: true });
	writeFileSync(projectPath, project);
	settings.setUseDebuggerSubagent(false);
	check(true, true);
	await session.reload();
	check(false, true);
	await session.prompt("/debuggersubagent on");
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("debuggersubagent is disabled"), "warning");
	settings.setUseVisualCritic(false);
	check(false, true);
	await session.reload();
	check(false, false);
	expect(JSON.parse(readFileSync(globalPath, "utf8"))).toMatchObject({
		useDebuggerSubagent: false,
		useVisualCritic: false,
		allowImplementationDebugging: true,
	});
	settings.setUseDebuggerSubagent(true);
	await session.reload();
	check(true, false);
	settings.setUseVisualCritic(true);
	await session.reload();
	check(true, true);
	expect(readFileSync(projectPath, "utf8")).toBe(project);
	expect(session.messages).toEqual([]);
});

bothModes("%s refuses unloaded specialist commands in both queues after reload", async (mode) => {
	const { session, settings, reloadTransport } = await fixture(mode);
	settings.setUseDebuggerSubagent(false);
	settings.setUseVisualCritic(false);
	const transport = await reloadTransport();
	for (const name of ["debuggersubagent", "visual-critic"]) {
		expect(session.getToolDefinition(name)).toBeUndefined();
		const command = `/${name} on`;
		const error = `Subagent command "/${name}" cannot be queued`;
		await expect(session.steer(command)).rejects.toThrow(error);
		await expect(session.followUp(command)).rejects.toThrow(error);
	}
	expect(session.getSteeringMessages()).toEqual([]);
	expect(session.getFollowUpMessages()).toEqual([]);
	expect(session.messages).toEqual([]);
	expect(transport.state.callCount).toBe(0);
});

bothModes("%s re-enabling unloaded specialists respects explicit exclusions", async (mode) => {
	const { session, settings } = await fixture(mode, true);
	settings.setUseDebuggerSubagent(true);
	settings.setUseVisualCritic(true);
	await session.reload();
	for (const name of ["debuggersubagent", "visual-critic"]) {
		expect(session.getToolDefinition(name)).toBeUndefined();
		expect(session.getCallableToolNames()).not.toContain(name);
	}
});

bothModes("%s global debugger veto reaches worker tools only after reload, unlike session off", async (mode) => {
	const { run, session, settings, cwd, agentDir, reloadTransport } = await fixture(mode);
	const model = run.getModel();
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				[model.provider]: { baseUrl: model.baseUrl, api: run.faux.api, apiKey: "faux-key", models: run.models },
			},
		}),
	);
	const profile = join(agentDir, "subagents", "implementationsubagent");
	mkdirSync(profile, { recursive: true });
	writeFileSync(
		join(profile, "settings.json"),
		JSON.stringify({ defaultProvider: model.provider, defaultModel: model.id, defaultTools: ["+debuggersubagent"] }),
	);
	mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT), { recursive: true });
	const implementationDoc = `${IMPLEMENTATION_DOC_ROOT}/sample.md`;
	writeFileSync(join(cwd, implementationDoc), "Approved design");
	const tools: string[][] = [];
	const delegate = async (transport = run.faux) => {
		transport.setResponses([
			fauxAssistantMessage(
				[
					fauxToolCall("implementationsubagent", {
						implementationDoc,
						task: "Write the sample fixture",
						acceptanceCriteria: ["The sample has a header"],
						focusedValidation: ["Check the header"],
					}),
				],
				{ stopReason: "toolUse" },
			),
			(context) => {
				tools.push(getCurrentTools(context.messages).map(({ name }) => name));
				return fauxAssistantMessage("## Status\nblocked\n\n## Confidence\n85%");
			},
			fauxAssistantMessage("Parent handles the handoff"),
		]);
		await session.prompt("Delegate the sample");
	};
	await session.prompt("/debuggersubagent off");
	settings.setUseDebuggerSubagent(false);
	await delegate();
	await delegate(await reloadTransport());
	expect(tools).toHaveLength(2);
	expect(tools[0]).toContain("debuggersubagent");
	expect(tools[1]).not.toContain("debuggersubagent");
	expect(settings.getAllowImplementationDebugging()).toBe(true);
});

test("managed asset review cannot dispatch an unloaded critic; reloading restores authorization hooks", async () => {
	const { session, settings, cwd, critic, notify, reloadTransport } = await fixture("managed");
	const review = "/asset-review sample.glb | capture.png | reference.jpg -- owner brief";
	const report = fauxAssistantMessage(
		JSON.stringify({
			status: "completed",
			summary: "Mechanical report",
			findings: [],
			evidence: ["measurement: height=10 m"],
			recommendations: [],
			unresolved: [],
		}),
	);
	const reviewAfterReload = async () => {
		notify.mockClear();
		(await reloadTransport()).setResponses([report]);
		await session.prompt(review);
		const summary = notify.mock.calls.at(-1)?.[0];
		expect(summary).toContain("1/2 completed");
		expect(summary).toContain("measurement: height=10 m");
		return summary;
	};
	settings.setUseVisualCritic(false);
	expect(await reviewAfterReload()).toContain("visual-critic: FAILED");
	expect(critic).not.toHaveBeenCalled();
	settings.setUseVisualCritic(true);
	expect(await reviewAfterReload()).toContain("target_denied");
	expect(critic).toHaveBeenCalledOnce();
	expect(critic).toHaveBeenCalledWith({
		brief: "owner brief",
		captures: [join(cwd, "capture.png")],
		references: [join(cwd, "reference.jpg")],
	});
});
