import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSessionFromServices, createAgentSessionServices } from "../../src/core/agent-session-services.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createHarness } from "./harness.ts";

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
	expect(pending.message).toMatch(/effective managed .*custom agents off\), saved managed .*custom agents global\)/);
	expect(pending.message).toContain("Run /reload or restart to apply");
	expect(await session.subagentExecutionStatus()).toEqual(pending);
	expect(session.listCustomAgents().summaries).toEqual([]);
	await session.reload();
	expect(session.listCustomAgents().summaries).toEqual([{ id: "global:audit", description: "Audit" }]);
	expect((await session.subagentExecutionStatus()).message).toContain("No /reload required");
	const disabled = await session.subagentExecutionStatus({ customAgents: "off" });
	expect(disabled.message).toMatch(/effective managed .*custom agents global\), saved managed .*custom agents off\)/);
	await session.reload();
	expect(session.listCustomAgents().summaries).toEqual([]);
	expect(await session.subagentExecutionStatus()).toEqual(initial);
});
