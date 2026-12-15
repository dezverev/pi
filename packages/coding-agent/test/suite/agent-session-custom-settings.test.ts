import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSessionFromServices, createAgentSessionServices } from "../../src/core/agent-session-services.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createHarness } from "./harness.ts";

test("automatic wrap changes only on successful global settings reload", async () => {
	const run = await createHarness();
	onTestFinished(run.cleanup);
	const { session, settingsManager } = run;
	const initial = session.effectiveSubagentExecution;
	expect(initial.tasks).not.toHaveProperty("wrapAfterVerifiedTasks");
	await settingsManager.saveSubagentExecution({
		subagentExecutionMode: "managed",
		subagentTasks: { wrapAfterVerifiedTasks: true },
	});
	expect(session.effectiveSubagentExecution).toBe(initial);
	const preflight = vi.spyOn(settingsManager, "preflightSubagentExecution");
	preflight.mockRejectedValueOnce(new Error("invalid"));
	await expect(session.reload()).rejects.toThrow("invalid");
	preflight.mockRestore();
	expect(session.effectiveSubagentExecution).toBe(initial);
	await session.reload();
	expect(session.effectiveSubagentExecution.tasks.wrapAfterVerifiedTasks).toBe(true);
	await settingsManager.saveSubagentExecution({ subagentTasks: { wrapAfterVerifiedTasks: false } });
	expect(session.effectiveSubagentExecution.tasks.wrapAfterVerifiedTasks).toBe(true);
	expect((await session.subagentExecutionStatus()).message).toMatch(
		/effective .*automatic wrap on.*saved .*automatic wrap off.*Run \/reload/,
	);
	await session.reload();
	expect(session.effectiveSubagentExecution.tasks.wrapAfterVerifiedTasks).toBe(false);
});

test("custom discovery saves independently and takes effect only on reload", async () => {
	const run = await createHarness();
	onTestFinished(run.cleanup);
	const { tempDir: cwd, settingsManager } = run;
	const agentDir = join(cwd, "profile");
	const dir = join(agentDir, "custom-agents");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "audit.md"), "---\nname: audit\ndescription: Audit\n---\nCheck evidence");
	const services = await createAgentSessionServices({
		cwd,
		agentDir,
		settingsManager,
		modelRuntime: run.session.modelRuntime,
		resourceLoaderOptions: { noExtensions: true, noContextFiles: true },
	});
	const { session } = await createAgentSessionFromServices({
		services,
		sessionManager: SessionManager.inMemory(cwd),
		model: run.getModel(),
	});
	onTestFinished(() => session.shutdown());
	expect((await session.subagentExecutionStatus()).customAgents).toBeUndefined();
	expect((await session.subagentExecutionStatus("managed")).customAgents).toBeUndefined();
	await session.reload();
	const initial = await session.subagentExecutionStatus();
	expect(initial.customAgents).toBe("off");
	expect(initial.message).not.toContain("custom agents");
	const save = vi.spyOn(settingsManager, "saveSubagentExecution").mockRejectedValueOnce(new Error("write failed"));
	await expect(session.subagentExecutionStatus({ customAgents: "global" })).rejects.toThrow("write failed");
	expect(await session.subagentExecutionStatus()).toEqual(initial);
	save.mockRestore();
	const pending = await session.subagentExecutionStatus({ customAgents: "global" });
	expect(pending).toMatchObject({ customAgents: "global", sidetask: false, backgroundExecution: false });
	expect(pending.message).toMatch(
		/effective managed .*custom agents off, wrap route off\), saved managed .*custom agents global, wrap route custom\)/,
	);
	expect(pending.message).toContain("Run /reload or restart to apply");
	expect(await session.subagentExecutionStatus()).toEqual(pending);
	expect(session.listCustomAgents().summaries).toEqual([]);
	await session.reload();
	expect(session.listCustomAgents().summaries).toEqual([{ id: "global:audit", description: "Audit" }]);
	expect((await session.subagentExecutionStatus()).message).toContain("No /reload required");
	const disabled = await session.subagentExecutionStatus({ customAgents: "off" });
	expect(disabled.message).toMatch(
		/effective managed .*custom agents global, wrap route custom\), saved managed .*custom agents off, wrap route off\)/,
	);
	await session.reload();
	expect(session.listCustomAgents().summaries).toEqual([]);
	expect(await session.subagentExecutionStatus()).toEqual(initial);
});
