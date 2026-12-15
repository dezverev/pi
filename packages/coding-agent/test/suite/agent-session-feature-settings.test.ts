import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { CONFIG_DIR_NAME } from "../../src/config.ts";
import { createAgentSessionFromServices, createAgentSessionServices } from "../../src/core/agent-session-services.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness } from "./harness.ts";

const disabled = {
	nativeWrap: false,
	wrapAfterVerifiedTasks: false,
	observeLearning: false,
	reflectAfterRecheck: false,
	captureLessons: false,
	recallLessons: false,
};

const changes = [
	{ wrapAfterVerifiedTasks: true },
	{ reflectAfterRecheck: true },
	{ recallLessons: true },
	{ captureLessons: true },
	{ observeLearning: true },
	{ nativeWrap: true },
] as const;

test("legacy preconfiguration saves only the selected global flag and ignores project preferences", async () => {
	const run = await createHarness();
	onTestFinished(run.cleanup);
	const cwd = run.tempDir;
	const agentDir = join(cwd, "profile");
	const globalPath = join(agentDir, "settings.json");
	const projectDir = join(cwd, CONFIG_DIR_NAME);
	mkdirSync(projectDir, { recursive: true });
	const projectPath = join(projectDir, "settings.json");
	const project = JSON.stringify({ subagentExecutionMode: "managed", subagentTasks: { nativeWrap: true } });
	writeFileSync(projectPath, project);
	const services = await createAgentSessionServices({
		cwd,
		agentDir,
		settingsManager: SettingsManager.create(cwd, agentDir),
		modelRuntime: run.session.modelRuntime,
		resourceLoaderOptions: { noExtensions: true, noContextFiles: true },
	});
	const { session } = await createAgentSessionFromServices({
		services,
		sessionManager: SessionManager.inMemory(cwd),
		model: run.getModel(),
	});
	onTestFinished(() => session.shutdown());
	const initial = session.effectiveSubagentExecution;
	for (const key of Object.keys(disabled)) expect(initial.tasks).not.toHaveProperty(key);
	expect(await session.subagentExecutionStatus()).toMatchObject({
		...disabled,
		mode: "legacy",
		effectiveMode: "legacy",
		effectiveFlags: disabled,
		reloadRequired: false,
	});
	expect(existsSync(globalPath)).toBe(false);
	let saved: Partial<typeof disabled> = {};
	for (const change of changes) {
		saved = { ...saved, ...change };
		const status = await session.subagentExecutionStatus(change);
		expect(status).toMatchObject({ ...disabled, ...saved, mode: "legacy", effectiveFlags: disabled });
		expect(status.sidetask).toBeUndefined();
		expect(status.customAgents).toBeUndefined();
		expect(await session.subagentExecutionStatus()).toEqual(status);
		expect(session.effectiveSubagentExecution).toBe(initial);
		expect(JSON.parse(readFileSync(globalPath, "utf8"))).toEqual({ subagentTasks: saved });
	}
	expect(readFileSync(projectPath, "utf8")).toBe(project);
	expect(await session.subagentExecutionStatus("managed")).toMatchObject({
		effectiveMode: "legacy",
		reloadRequired: true,
	});
	await session.reload();
	expect(await session.subagentExecutionStatus()).toMatchObject({
		...saved,
		effectiveMode: "managed",
		effectiveFlags: saved,
		reloadRequired: false,
	});
});

test("managed feature saves preserve earlier actions, reject failures and wait for reload", async () => {
	const run = await createHarness();
	onTestFinished(run.cleanup);
	const { session, settingsManager } = run;
	await session.subagentExecutionStatus("managed");
	await session.reload();
	const initial = await session.subagentExecutionStatus();
	expect(initial).toMatchObject({ ...disabled, effectiveFlags: disabled, reloadRequired: false });
	const save = vi.spyOn(settingsManager, "saveSubagentExecution").mockRejectedValueOnce(new Error("write failed"));
	await expect(session.subagentExecutionStatus({ observeLearning: true })).rejects.toThrow("write failed");
	save.mockRestore();
	expect(await session.subagentExecutionStatus()).toEqual(initial);
	await session.subagentExecutionStatus(3);
	await session.subagentExecutionStatus(true);
	await session.subagentExecutionStatus({ backgroundExecution: true });
	await session.subagentExecutionStatus({ contextForking: true });
	await session.subagentExecutionStatus({ customAgents: "global" });
	const earlier = {
		maxConcurrentTasks: 3,
		sidetask: true,
		backgroundExecution: true,
		contextForking: true,
		customAgents: "global",
	};
	await session.reload();
	const saved = { ...disabled };
	for (const change of changes) {
		Object.assign(saved, change);
		expect(await session.subagentExecutionStatus(change)).toMatchObject({
			...earlier,
			...saved,
			effectiveFlags: disabled,
			reloadRequired: true,
		});
	}
	await session.reload();
	expect(await session.subagentExecutionStatus()).toMatchObject({
		...earlier,
		effectiveFlags: saved,
		reloadRequired: false,
	});
	expect(await session.subagentExecutionStatus({ observeLearning: false })).toMatchObject({
		...saved,
		observeLearning: false,
		effectiveFlags: saved,
		reloadRequired: true,
	});
});
