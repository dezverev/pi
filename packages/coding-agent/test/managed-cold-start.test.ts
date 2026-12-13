import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { it } from "vitest";

it("starts the legacy SDK without either managed module, then loads both only on opt-in", () => {
	// Install before even linking the SDK. Vitest module mocks wouldn't cover native require(ESM).
	const preload = `
		import { registerHooks } from "node:module";
		globalThis.managedLoads = [];
		registerHooks({
			load(url, context, next) {
				if (/\\/subagents\\/(foreground|task-manager)\\.ts$/.test(url)) {
					managedLoads.push(url.split("/").pop());
					if (!globalThis.enabled) throw new Error("Managed module unavailable: " + url);
				}
				return next(url, context);
			}
		});`;
	const probe = `
		import assert from "node:assert/strict";
		import { createAgentSession, SessionManager, SettingsManager } from "./src/index.ts";
		const cwd = process.argv[1];
		const settingsManager = SettingsManager.inMemory();
		const { session } = await createAgentSession({cwd, agentDir: cwd, settingsManager, sessionManager: SessionManager.inMemory(cwd)});
		assert.equal(session.subagentTaskManager, undefined);
		assert.deepEqual(managedLoads, []);
		await settingsManager.saveSubagentExecution({subagentExecutionMode: "managed"});
		globalThis.enabled = true;
		await session.reload();
		assert.ok(session.subagentTaskManager);
		assert.deepEqual(managedLoads.sort(), ["foreground.ts", "task-manager.ts"]);
		await session.shutdown();`;
	const dir = mkdtempSync(join(process.cwd(), ".cold-start-"));
	try {
		execFileSync(
			process.execPath,
			["--import", `data:text/javascript,${encodeURIComponent(preload)}`, "--input-type=module", "-e", probe, dir],
			{ stdio: "pipe" },
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}, 15000);
