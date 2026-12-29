import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_HTTP_IDLE_TIMEOUT_MS } from "../src/core/http-dispatcher.ts";
import { type Settings, SettingsManager } from "../src/core/settings-manager.ts";
import { SUBAGENT_NAMES } from "../src/core/subagents/names.ts";
import { createHarness } from "./suite/harness.ts";

describe("SettingsManager", () => {
	const testDir = join(process.cwd(), "test-settings-tmp");
	const agentDir = join(testDir, "agent");
	const projectDir = join(testDir, "project");

	beforeEach(() => {
		// Clean up and create fresh directories
		if (existsSync(testDir)) {
			rmSync(testDir, { recursive: true });
		}
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(join(projectDir, ".pi"), { recursive: true });
	});

	afterEach(() => {
		if (existsSync(testDir)) {
			rmSync(testDir, { recursive: true });
		}
	});

	describe("preserves externally added settings", () => {
		it("should preserve enabledModels when changing thinking level", async () => {
			// Create initial settings file
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(
				settingsPath,
				JSON.stringify({
					theme: "dark",
					defaultModel: "claude-sonnet",
				}),
			);

			// Create SettingsManager (simulates pi starting up)
			const manager = SettingsManager.create(projectDir, agentDir);

			// Simulate user editing settings.json externally to add enabledModels
			const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			currentSettings.enabledModels = ["claude-opus-4-5", "gpt-5.2-codex"];
			writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

			// User changes thinking level via Shift+Tab
			manager.setDefaultThinkingLevel("high");
			await manager.flush();

			// Verify enabledModels is preserved
			const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			expect(savedSettings.enabledModels).toEqual(["claude-opus-4-5", "gpt-5.2-codex"]);
			expect(savedSettings.defaultThinkingLevel).toBe("high");
			expect(savedSettings.theme).toBe("dark");
			expect(savedSettings.defaultModel).toBe("claude-sonnet");
		});

		it("should preserve custom settings when changing theme", async () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(
				settingsPath,
				JSON.stringify({
					defaultModel: "claude-sonnet",
				}),
			);

			const manager = SettingsManager.create(projectDir, agentDir);

			// User adds custom settings externally
			const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			currentSettings.shellPath = "/bin/zsh";
			currentSettings.extensions = ["/path/to/extension.ts"];
			writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

			// User changes theme
			manager.setTheme("light");
			await manager.flush();

			// Verify all settings preserved
			const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			expect(savedSettings.shellPath).toBe("/bin/zsh");
			expect(savedSettings.extensions).toEqual(["/path/to/extension.ts"]);
			expect(savedSettings.theme).toBe("light");
		});

		it("should let in-memory changes override file changes for same key", async () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(
				settingsPath,
				JSON.stringify({
					theme: "dark",
				}),
			);

			const manager = SettingsManager.create(projectDir, agentDir);

			// User externally sets thinking level to "low"
			const currentSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			currentSettings.defaultThinkingLevel = "low";
			writeFileSync(settingsPath, JSON.stringify(currentSettings, null, 2));

			// But then changes it via UI to "high"
			manager.setDefaultThinkingLevel("high");
			await manager.flush();

			// In-memory change should win
			const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			expect(savedSettings.defaultThinkingLevel).toBe("high");
		});
	});

	describe("deviceId", () => {
		it("creates one global device ID and reuses it in later processes", async () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ deviceId: "project-device" }));
			const first = SettingsManager.create(projectDir, agentDir);

			const deviceId = first.getOrCreateDeviceId();
			await first.flush();

			expect(deviceId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
			expect(first.getOrCreateDeviceId()).toBe(deviceId);
			expect(SettingsManager.create(projectDir, agentDir).getOrCreateDeviceId()).toBe(deviceId);
			expect(JSON.parse(readFileSync(settingsPath, "utf-8"))).toEqual({ theme: "dark", deviceId });
		});
	});

	describe("packages migration", () => {
		it("should keep local-only extensions in extensions array", () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(
				settingsPath,
				JSON.stringify({
					extensions: ["/local/ext.ts", "./relative/ext.ts"],
				}),
			);

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getPackages()).toEqual([]);
			expect(manager.getExtensionPaths()).toEqual(["/local/ext.ts", "./relative/ext.ts"]);
		});

		it("should handle packages with filtering objects", () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(
				settingsPath,
				JSON.stringify({
					packages: [
						"npm:simple-pkg",
						{
							source: "npm:shitty-extensions",
							extensions: ["extensions/oracle.ts"],
							skills: [],
						},
					],
				}),
			);

			const manager = SettingsManager.create(projectDir, agentDir);

			const packages = manager.getPackages();
			expect(packages).toHaveLength(2);
			expect(packages[0]).toBe("npm:simple-pkg");
			expect(packages[1]).toEqual({
				source: "npm:shitty-extensions",
				extensions: ["extensions/oracle.ts"],
				skills: [],
			});
		});
	});

	describe("reload", () => {
		it("should reload global settings from disk", async () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(
				settingsPath,
				JSON.stringify({
					theme: "dark",
					extensions: ["/before.ts"],
				}),
			);

			const manager = SettingsManager.create(projectDir, agentDir);

			writeFileSync(
				settingsPath,
				JSON.stringify({
					theme: "light",
					extensions: ["/after.ts"],
					defaultModel: "claude-sonnet",
				}),
			);

			await manager.reload();

			expect(manager.getTheme()).toBe("light");
			expect(manager.getExtensionPaths()).toEqual(["/after.ts"]);
			expect(manager.getDefaultModel()).toBe("claude-sonnet");
		});

		it("should keep previous settings and report the file path when the file is invalid", async () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			writeFileSync(settingsPath, "{ invalid json");
			await manager.reload();

			expect(manager.getTheme()).toBe("dark");
			expect(manager.drainErrors()).toMatchObject([{ scope: "global", path: settingsPath }]);
		});
	});

	describe("theme setting", () => {
		it("stores slash-separated automatic theme settings separately from fixed theme names", async () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ theme: "light/dark" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getTheme()).toBeUndefined();
			expect(manager.getThemeSetting()).toBe("light/dark");

			manager.setTheme("solarized-light/tokyo-night");
			await manager.flush();

			const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			expect(savedSettings.theme).toBe("solarized-light/tokyo-night");
		});
	});

	describe("error tracking", () => {
		it("should collect and clear load errors via drainErrors", () => {
			const globalSettingsPath = join(agentDir, "settings.json");
			const projectSettingsPath = join(projectDir, ".pi", "settings.json");
			writeFileSync(globalSettingsPath, "{ invalid global json");
			writeFileSync(projectSettingsPath, "{ invalid project json");

			const manager = SettingsManager.create(projectDir, agentDir);
			const errors = manager.drainErrors();

			expect(errors).toHaveLength(2);
			expect(errors).toMatchObject([
				{ scope: "global", path: globalSettingsPath },
				{ scope: "project", path: projectSettingsPath },
			]);
			expect(manager.drainErrors()).toEqual([]);
		});
	});

	describe("project trust", () => {
		it("should skip project settings when project is not trusted", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "global" }));
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ theme: "project" }));

			const manager = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });

			expect(manager.isProjectTrusted()).toBe(false);
			expect(manager.getTheme()).toBe("global");
			expect(manager.getProjectSettings()).toEqual({});
		});

		it("should reload project settings after trust changes to true", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "global" }));
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ theme: "project" }));
			const manager = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });

			manager.setProjectTrusted(true);

			expect(manager.isProjectTrusted()).toBe(true);
			expect(manager.getTheme()).toBe("project");
		});

		it("should fail project settings writes when project is not trusted", async () => {
			const projectSettingsPath = join(projectDir, ".pi", "settings.json");
			writeFileSync(projectSettingsPath, JSON.stringify({ packages: ["npm:existing"] }));
			const manager = SettingsManager.create(projectDir, agentDir, { projectTrusted: false });

			expect(() => manager.setProjectPackages(["npm:new"])).toThrow(
				"Project is not trusted; refusing to write project settings",
			);
			await manager.flush();

			expect(manager.getProjectSettings()).toEqual({});
			expect(JSON.parse(readFileSync(projectSettingsPath, "utf-8"))).toEqual({ packages: ["npm:existing"] });
		});

		it("should read default project trust from global settings only", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "always" }));
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ defaultProjectTrust: "never" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getDefaultProjectTrust()).toBe("always");
		});

		it("should default invalid project trust settings to ask", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultProjectTrust: "sometimes" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getDefaultProjectTrust()).toBe("ask");
		});
	});

	describe("project settings directory creation", () => {
		it("should not create .pi folder when only reading project settings", () => {
			// Create agent dir with global settings, but NO .pi folder in project
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

			// Delete the .pi folder that beforeEach created
			rmSync(join(projectDir, ".pi"), { recursive: true });

			// Create SettingsManager (reads both global and project settings)
			const manager = SettingsManager.create(projectDir, agentDir);

			// .pi folder should NOT have been created just from reading
			expect(existsSync(join(projectDir, ".pi"))).toBe(false);

			// Settings should still be loaded from global
			expect(manager.getTheme()).toBe("dark");
		});

		it("should create .pi folder when writing project settings", async () => {
			// Create agent dir with global settings, but NO .pi folder in project
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

			// Delete the .pi folder that beforeEach created
			rmSync(join(projectDir, ".pi"), { recursive: true });

			const manager = SettingsManager.create(projectDir, agentDir);

			// .pi folder should NOT exist yet
			expect(existsSync(join(projectDir, ".pi"))).toBe(false);

			// Write a project-specific setting
			manager.setProjectPackages([{ source: "npm:test-pkg" }]);
			await manager.flush();

			// Now .pi folder should exist
			expect(existsSync(join(projectDir, ".pi"))).toBe(true);

			// And settings file should be created
			expect(existsSync(join(projectDir, ".pi", "settings.json"))).toBe(true);
		});
	});

	describe("terminal capability overrides", () => {
		it("maps explicit values and omits auto values", () => {
			const getOverrides = (terminal: NonNullable<Settings["terminal"]>) =>
				SettingsManager.inMemory({ terminal }).getTerminalCapabilityOverrides();

			expect(getOverrides({ images: false, trueColor: false, hyperlinks: false })).toEqual({
				images: null,
				trueColor: false,
				hyperlinks: false,
			});
			expect(getOverrides({ images: "kitty", trueColor: true, hyperlinks: true })).toEqual({
				images: "kitty",
				trueColor: true,
				hyperlinks: true,
			});
			expect(getOverrides({ images: "auto", trueColor: "auto", hyperlinks: "auto" })).toEqual({});
		});
	});

	describe("retry settings", () => {
		it("defaults and overrides agent retry delay cap", () => {
			expect(SettingsManager.inMemory().getRetrySettings()).toEqual({
				enabled: true,
				maxRetries: 3,
				baseDelayMs: 2000,
				maxAgentDelayMs: 60000,
			});
			expect(
				SettingsManager.inMemory({
					retry: { enabled: true, maxRetries: 10, baseDelayMs: 500, maxAgentDelayMs: 5000 },
				}).getRetrySettings(),
			).toEqual({ enabled: true, maxRetries: 10, baseDelayMs: 500, maxAgentDelayMs: 5000 });
		});
	});

	describe("httpIdleTimeoutMs", () => {
		it("should default to 5 minutes", () => {
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getHttpIdleTimeoutMs()).toBe(DEFAULT_HTTP_IDLE_TIMEOUT_MS);
		});

		it("should use merged global and project settings", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ httpIdleTimeoutMs: 300000 }));
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ httpIdleTimeoutMs: 0 }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getHttpIdleTimeoutMs()).toBe(0);
		});

		it("should reject invalid timeout values", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ httpIdleTimeoutMs: -1 }));
			const manager = SettingsManager.create(projectDir, agentDir);

			expect(() => manager.getHttpIdleTimeoutMs()).toThrow("Invalid httpIdleTimeoutMs setting");
		});
	});

	describe("subagent execution authority", () => {
		const path = join(agentDir, "settings.json");
		const defaults = {
			mode: "legacy",
			tasks: {
				sidetask: false,
				backgroundExecution: false,
				maxConcurrentTasks: 3,
				contextForking: false,
				customAgents: "off",
			},
		};
		const optIns = {
			nativeWrap: true,
			observeLearning: true,
			reflectAfterRecheck: true,
			captureLessons: true,
			recallLessons: true,
		};
		const managed = {
			subagentExecutionMode: "managed",
			subagentTasks: {
				sidetask: true,
				backgroundExecution: true,
				maxConcurrentTasks: 16,
				contextForking: true,
				wrapAfterVerifiedTasks: true,
				...optIns,
				customAgents: "global-and-project",
			},
		} as const;

		it("ignores trusted project and override preferences without writing defaults during upgrades", async () => {
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify(managed));
			const manager = SettingsManager.create(projectDir, agentDir, { projectTrusted: true });
			expect(manager.getProjectSettings()).toEqual(managed);
			manager.applyOverrides(managed);
			expect(manager.getSettings()).toEqual({});
			expect(manager.startupSubagentExecution).toEqual(defaults);
			expect(await manager.preflightSubagentExecution()).toEqual(defaults);
			expect(manager.drainErrors()).toEqual([]);
			expect(existsSync(path)).toBe(false);
			manager.setLastChangelogVersion("1.0.0");
			await manager.flush();
			expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ lastChangelogVersion: "1.0.0" });
		});

		it("freezes startup and fresh candidates independently and preserves dormant and external values", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);
			const pending = manager.saveSubagentExecution(managed);
			const candidate = await manager.preflightSubagentExecution();
			expect(candidate).toEqual({ mode: "managed", tasks: managed.subagentTasks });
			expect(await pending).toEqual(candidate);
			for (const snapshot of [manager.startupSubagentExecution, candidate]) {
				expect(Object.isFrozen(snapshot)).toBe(true);
				expect(Object.isFrozen(snapshot.tasks)).toBe(true);
			}
			writeFileSync(path, JSON.stringify({ ...managed, theme: "dark" }));
			await manager.saveSubagentExecution({ subagentTasks: { maxConcurrentTasks: 1 } });
			await manager.saveSubagentExecution({ subagentExecutionMode: "legacy" });
			const tasks = { ...managed.subagentTasks, maxConcurrentTasks: 1 };
			expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
				theme: "dark",
				subagentExecutionMode: "legacy",
				subagentTasks: tasks,
			});
			await manager.reload();
			expect(manager.startupSubagentExecution).toEqual(defaults);
			expect(candidate.tasks.maxConcurrentTasks).toBe(16);
			expect(SettingsManager.create(projectDir, agentDir).startupSubagentExecution).toEqual({
				mode: "legacy",
				tasks,
			});
			writeFileSync(path, JSON.stringify({ subagentExecutionMode: "managed" }));
			expect(await manager.preflightSubagentExecution()).toEqual({ ...defaults, mode: "managed" });
			expect(manager.getGlobalSettings().subagentExecutionMode).toBe("legacy");
		});

		it("reports saved native opt-ins separately from the running custom route until reload", async () => {
			const run = await createHarness({
				settings: { subagentExecutionMode: "managed", subagentTasks: { customAgents: "global" } },
			});
			try {
				await run.settingsManager.saveSubagentExecution({ subagentTasks: optIns });
				const { message } = await run.session.subagentExecutionStatus();
				const [effective, saved] = message.split(", saved ");
				expect(effective).toContain("wrap route custom");
				expect(saved).toContain("wrap route native");
				for (const key of Object.keys(optIns)) {
					expect(effective).toContain(`${key} off`);
					expect(saved).toContain(`${key} on`);
				}
				expect(message).toContain("Run /reload");
				await run.session.reload();
				const applied = await run.session.subagentExecutionStatus();
				expect(applied.message).toContain("wrap route native");
				expect(applied.message).toContain("No /reload required");
			} finally {
				run.cleanup();
			}
		});

		it("saves custom scope independently of execution mode and all other task preferences", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);
			const tasks = { ...defaults.tasks, customAgents: "global" };
			const patch = { subagentTasks: { customAgents: "global" } } as const;
			expect(await manager.saveSubagentExecution(patch)).toEqual({ mode: "legacy", tasks });
			expect(JSON.parse(readFileSync(path, "utf8"))).toEqual(patch);
			const expected = { mode: "managed", tasks };
			expect(await manager.saveSubagentExecution({ subagentExecutionMode: "managed" })).toEqual(expected);
			expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ ...patch, subagentExecutionMode: "managed" });
			const cold = SettingsManager.create(projectDir, agentDir);
			cold.applyOverrides(managed);
			expect(cold.getSettings().subagentTasks).toEqual(patch.subagentTasks);
			expect(cold.startupSubagentExecution).toEqual(expected);
			expect(await manager.preflightSubagentExecution()).toEqual(expected);
			expect(manager.startupSubagentExecution).toEqual(defaults);
			await manager.saveSubagentExecution({ subagentTasks: { customAgents: "off" } });
			expect(await cold.preflightSubagentExecution()).toEqual({ ...defaults, mode: "managed" });
			expect(cold.startupSubagentExecution).toEqual(expected);
		});

		const invalidScopes = [true, false, null, 1, {}, ["global"], "project", "GLOBAL", "global "];

		it("rejects invalid custom scope patches before writing", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);
			for (const customAgents of invalidScopes) {
				// @ts-expect-error Simulate invalid runtime input from an untyped caller.
				await expect(manager.saveSubagentExecution({ subagentTasks: { customAgents } })).rejects.toThrow(
					"Invalid subagentTasks.customAgents",
				);
			}
			expect(existsSync(path)).toBe(false);
		});

		it("diagnoses invalid cold settings and never reuses cached values on failed preflight", async () => {
			writeFileSync(path, JSON.stringify(managed));
			const live = SettingsManager.create(projectDir, agentDir);
			const invalidTasks = [
				null,
				[],
				true,
				{ sidetask: 1 },
				{ backgroundExecution: "yes" },
				{ contextForking: null },
				{ wrapAfterVerifiedTasks: "true" },
				{ wrapAfterVerifiedTasks: "false" },
				{ wrapAfterVerifiedTasks: 1 },
				{ wrapAfterVerifiedTasks: null },
				...Object.keys(optIns).flatMap((key) => ["true", "false", 1, null, {}].map((value) => ({ [key]: value }))),
				...invalidScopes.map((customAgents) => ({ customAgents })),
				{ unknown: true },
				...[0, 17, 1.5, "3", null].map((maxConcurrentTasks) => ({ maxConcurrentTasks })),
			];
			for (const content of [
				"",
				"{",
				"null",
				"[]",
				"true",
				'{"subagentExecutionMode":"auto"}',
				'{"subagentExecutionMode":null}',
				...invalidTasks.map((subagentTasks) => JSON.stringify({ ...managed, subagentTasks })),
			]) {
				writeFileSync(path, content);
				const cold = SettingsManager.create(projectDir, agentDir);
				expect(cold.startupSubagentExecution).toEqual(defaults);
				expect(cold.drainErrors()).toEqual([{ scope: "global", path, error: expect.any(Error) }]);
				await expect(live.preflightSubagentExecution()).rejects.toThrow(/global subagent settings/);
				expect(live.startupSubagentExecution.mode).toBe("managed");
			}
		});

		it("rejects unreadable storage, thrown writes and silently dropped writes including explicit defaults", async () => {
			let failure = "read";
			const manager = SettingsManager.fromStorage({
				withLock(scope, fn) {
					if (scope === "global" && failure === "read") throw new Error("unreadable");
					if (fn(undefined) !== undefined && failure === "write") throw new Error("write failed");
				},
			});
			expect(manager.startupSubagentExecution).toEqual(defaults);
			await expect(manager.preflightSubagentExecution()).rejects.toThrow(/global subagent settings/);
			failure = "write";
			await expect(manager.saveSubagentExecution(managed)).rejects.toThrow("write failed");
			failure = "drop";
			await expect(manager.saveSubagentExecution({ subagentExecutionMode: "legacy" })).rejects.toThrow(/verified/);
			await expect(manager.saveSubagentExecution({ subagentTasks: { customAgents: "off" } })).rejects.toThrow(
				/verified/,
			);
			expect(manager.getGlobalSettings()).toEqual({});
			expect(manager.drainErrors()).toHaveLength(5);
		});
	});

	describe("implementationGuidance", () => {
		it("defaults to medium and ignores project settings", () => {
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ implementationGuidance: "high" }));
			expect(SettingsManager.create(projectDir, agentDir).getImplementationGuidance()).toBe("medium");

			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ implementationGuidance: "low" }));
			expect(SettingsManager.create(projectDir, agentDir).getImplementationGuidance()).toBe("low");
		});

		it("falls back to medium for invalid raw global values", () => {
			for (const invalid of ["maximum", 1, true, null, {}]) {
				writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ implementationGuidance: invalid }));
				expect(SettingsManager.create(projectDir, agentDir).getImplementationGuidance()).toBe("medium");
			}
		});

		it("persists every valid level globally for a fresh manager", async () => {
			for (const guidance of ["low", "medium", "high"] as const) {
				const manager = SettingsManager.create(projectDir, agentDir);
				manager.setImplementationGuidance(guidance);
				await manager.flush();

				expect(SettingsManager.create(projectDir, agentDir).getImplementationGuidance()).toBe(guidance);
				expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))).toEqual({
					implementationGuidance: guidance,
				});
			}
		});
	});

	describe("allowImplementationDebugging", () => {
		const globalPath = join(agentDir, "settings.json");
		const projectPath = join(projectDir, ".pi", "settings.json");

		it("defaults to false and ignores project settings on startup and reload", async () => {
			expect(SettingsManager.inMemory().getAllowImplementationDebugging()).toBe(false);
			writeFileSync(projectPath, JSON.stringify({ allowImplementationDebugging: true }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getAllowImplementationDebugging()).toBe(false);

			writeFileSync(projectPath, JSON.stringify({ allowImplementationDebugging: false }));
			writeFileSync(globalPath, JSON.stringify({ allowImplementationDebugging: true }));
			await manager.reload();
			expect(manager.getAllowImplementationDebugging()).toBe(true);
		});

		it("rejects malformed global opt-ins", () => {
			for (const invalid of ["true", "false", 1, null, {}, [true]]) {
				writeFileSync(globalPath, JSON.stringify({ allowImplementationDebugging: invalid }));
				expect(SettingsManager.create(projectDir, agentDir).getAllowImplementationDebugging()).toBe(false);
			}
		});

		it("persists both boolean values only in the agent directory", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);
			for (const enabled of [true, false]) {
				manager.setAllowImplementationDebugging(enabled);
				expect(manager.getAllowImplementationDebugging()).toBe(enabled);
				await manager.flush();

				expect(JSON.parse(readFileSync(globalPath, "utf8"))).toEqual({ allowImplementationDebugging: enabled });
				expect(existsSync(projectPath)).toBe(false);
				expect(SettingsManager.create(projectDir, agentDir).getAllowImplementationDebugging()).toBe(enabled);
			}
		});
	});

	describe("cacheWarming", () => {
		it("defaults to idle and ignores project settings", () => {
			expect(SettingsManager.create(projectDir, agentDir).getCacheWarmingMode()).toBe("idle");

			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ cacheWarming: "streaming" }));
			expect(SettingsManager.create(projectDir, agentDir).getCacheWarmingMode()).toBe("idle");

			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ cacheWarming: "streaming" }));
			expect(SettingsManager.create(projectDir, agentDir).getCacheWarmingMode()).toBe("streaming");

			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ cacheWarming: "bogus" }));
			expect(SettingsManager.create(projectDir, agentDir).getCacheWarmingMode()).toBe("idle");
		});

		it("persists the mode globally", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);
			manager.setCacheWarmingMode("off");
			await manager.flush();

			expect(SettingsManager.create(projectDir, agentDir).getCacheWarmingMode()).toBe("off");
			expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8"))).toEqual({ cacheWarming: "off" });
		});
	});

	describe("externalEditor", () => {
		const originalVisual = process.env.VISUAL;
		const originalEditor = process.env.EDITOR;
		const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");

		function setEditorEnv(visual?: string, editor?: string): void {
			if (visual === undefined) delete process.env.VISUAL;
			else process.env.VISUAL = visual;
			if (editor === undefined) delete process.env.EDITOR;
			else process.env.EDITOR = editor;
		}

		afterEach(() => {
			setEditorEnv(originalVisual, originalEditor);
			if (originalPlatform) {
				Object.defineProperty(process, "platform", originalPlatform);
			}
		});

		it("should resolve editor commands by precedence", () => {
			setEditorEnv("vim", "nano");
			expect(SettingsManager.inMemory({ externalEditor: "code --wait" }).getExternalEditorCommand()).toBe(
				"code --wait",
			);
			expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("vim");

			setEditorEnv(undefined, "emacs");
			expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("emacs");
		});

		it("should fall back to platform defaults", () => {
			setEditorEnv();
			Object.defineProperty(process, "platform", { value: "win32" });
			expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("notepad");

			Object.defineProperty(process, "platform", { value: "darwin" });
			expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("nano");

			Object.defineProperty(process, "platform", { value: "linux" });
			expect(SettingsManager.inMemory().getExternalEditorCommand()).toBe("nano");
		});
	});

	describe("TUI mode", () => {
		it("defaults to fullscreen and persists regular mode", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getTuiMode()).toBe("fullscreen");

			manager.setTuiMode("regular");
			await manager.flush();

			expect(manager.getTuiMode()).toBe("regular");
			const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
			expect(savedSettings.tuiMode).toBe("regular");
		});

		it("falls back to fullscreen for unsupported values", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ tuiMode: "other" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getTuiMode()).toBe("fullscreen");
		});

		it("does not recognize the old uiMode setting", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ uiMode: "regular" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getTuiMode()).toBe("fullscreen");
		});
	});

	it("validates and persists fullscreen settings", async () => {
		const manager = SettingsManager.create(projectDir, agentDir);
		expect(manager.getFullscreenExitOutput()).toBe("transcript");
		expect(manager.getFullscreenScrollbar()).toBe("auto");
		expect(manager.getFullscreenCopyOnSelect()).toBe(true);

		manager.setFullscreenExitOutput("resume-hint");
		manager.setFullscreenScrollbar("hidden");
		manager.setFullscreenCopyOnSelect(false);
		await manager.flush();
		const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
		expect(savedSettings.fullscreenExitOutput).toBe("resume-hint");
		expect(savedSettings.fullscreenScrollbar).toBe("hidden");
		expect(savedSettings.fullscreenCopyOnSelect).toBe(false);

		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({ fullscreenExitOutput: "nothing", fullscreenScrollbar: "sometimes" }),
		);
		const reloadedManager = SettingsManager.create(projectDir, agentDir);
		expect(reloadedManager.getFullscreenExitOutput()).toBe("transcript");
		expect(reloadedManager.getFullscreenScrollbar()).toBe("auto");
		expect(reloadedManager.getFullscreenCopyOnSelect()).toBe(true);
	});

	// #9758: wheel scrolling defaults to auto, persists line counts, and ignores invalid values.
	it("persists fullscreen wheel scroll lines", async () => {
		const manager = SettingsManager.create(projectDir, agentDir);
		expect(manager.getFullscreenWheelScrollLines()).toBe("auto");

		manager.setFullscreenWheelScrollLines(3);
		await manager.flush();
		expect(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8")).fullscreenWheelScrollLines).toBe(3);

		for (const [value, expected] of [
			[7.9, 7],
			[0, 1],
			[1000, 100],
			["fast", "auto"],
			[null, "auto"],
		] as const) {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ fullscreenWheelScrollLines: value }));
			expect(SettingsManager.create(projectDir, agentDir).getFullscreenWheelScrollLines()).toBe(expected);
		}
	});

	describe("outputPad", () => {
		it("should default to 1 and persist binary values", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getOutputPad()).toBe(1);

			manager.setOutputPad(0);
			await manager.flush();

			expect(manager.getOutputPad()).toBe(0);
			const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
			expect(savedSettings.outputPad).toBe(0);
		});

		it("should treat unsupported outputPad values as default padding", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ outputPad: 2 }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getOutputPad()).toBe(1);
		});
	});

	it("defaults markdown.showLinkUrls to off and persists changes without replacing sibling settings", async () => {
		const markdown = { codeBlockIndent: "    ", mermaid: "final" };
		const path = join(agentDir, "settings.json");
		writeFileSync(path, JSON.stringify({ markdown, useVisualCritic: false }));
		const manager = SettingsManager.create(projectDir, agentDir);
		expect(manager.getShowLinkUrls()).toBe(false);

		for (const showLinkUrls of [true, false]) {
			manager.setShowLinkUrls(showLinkUrls);
			await manager.flush();
			expect(SettingsManager.create(projectDir, agentDir).getShowLinkUrls()).toBe(showLinkUrls);
			expect(JSON.parse(readFileSync(path, "utf-8"))).toEqual({
				markdown: { ...markdown, showLinkUrls },
				useVisualCritic: false,
			});
		}
	});

	describe("markdown.mermaid", () => {
		it("defaults to streaming and persists rendering modes", async () => {
			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getMermaidRenderingMode()).toBe("streaming");

			manager.setMermaidRenderingMode("final");
			await manager.flush();

			expect(manager.getMermaidRenderingMode()).toBe("final");
			const savedSettings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf-8"));
			expect(savedSettings.markdown.mermaid).toBe("final");
		});

		it("falls back to streaming for unsupported values", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ markdown: { mermaid: "sometimes" } }));

			expect(SettingsManager.create(projectDir, agentDir).getMermaidRenderingMode()).toBe("streaming");
		});
	});

	describe("shellCommandPrefix", () => {
		it("should load shellCommandPrefix from settings", () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ shellCommandPrefix: "shopt -s expand_aliases" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getShellCommandPrefix()).toBe("shopt -s expand_aliases");
		});

		it("should return undefined when shellCommandPrefix is not set", () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ theme: "dark" }));

			const manager = SettingsManager.create(projectDir, agentDir);

			expect(manager.getShellCommandPrefix()).toBeUndefined();
		});

		it("should preserve shellCommandPrefix when saving unrelated settings", async () => {
			const settingsPath = join(agentDir, "settings.json");
			writeFileSync(settingsPath, JSON.stringify({ shellCommandPrefix: "shopt -s expand_aliases" }));

			const manager = SettingsManager.create(projectDir, agentDir);
			manager.setTheme("light");
			await manager.flush();

			const savedSettings = JSON.parse(readFileSync(settingsPath, "utf-8"));
			expect(savedSettings.shellCommandPrefix).toBe("shopt -s expand_aliases");
			expect(savedSettings.theme).toBe("light");
		});
	});

	describe("defaultTools", () => {
		it("loads global defaults and lets project settings replace them", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ defaultTools: ["read", "bash"] }));

			expect(SettingsManager.create(projectDir, agentDir).getDefaultTools()).toEqual(["read", "bash"]);

			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ defaultTools: ["grep"] }));

			expect(SettingsManager.create(projectDir, agentDir).getDefaultTools()).toEqual(["grep"]);
		});

		it("preserves an empty tool list", () => {
			expect(SettingsManager.inMemory({ defaultTools: [] }).getDefaultTools()).toEqual([]);
			expect(SettingsManager.inMemory().getDefaultTools()).toBeUndefined();
		});

		it("applies +name and -name to the default selection", () => {
			expect(SettingsManager.inMemory({ defaultTools: ["+codemode", "-write"] }).getDefaultTools()).toEqual([
				"read",
				"bash",
				"edit",
				...SUBAGENT_NAMES,
				"codemode",
			]);
			expect(SettingsManager.inMemory({ defaultTools: ["read", "+grep", "+read"] }).getDefaultTools()).toEqual([
				"read",
				"grep",
			]);
		});

		it("layers project modifiers on top of the global selection", () => {
			writeFileSync(
				join(agentDir, "settings.json"),
				JSON.stringify({ defaultTools: ["read", "bash", "+codemode"] }),
			);
			writeFileSync(
				join(projectDir, ".pi", "settings.json"),
				JSON.stringify({ defaultTools: ["-codemode", "+tool_search"] }),
			);

			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getDefaultTools()).toEqual(["read", "bash", "tool_search"]);

			manager.applyOverrides({ defaultTools: ["+codemode"] });
			expect(manager.getDefaultTools()).toEqual(["read", "bash", "tool_search", "codemode"]);
		});

		it("applies project modifiers to the built-in defaults without a global setting", () => {
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ defaultTools: ["+codemode"] }));

			expect(SettingsManager.create(projectDir, agentDir).getDefaultTools()).toEqual([
				"read",
				"bash",
				"edit",
				"write",
				...SUBAGENT_NAMES,
				"codemode",
			]);
		});
	});

	describe("getSessionDir", () => {
		it("should return undefined when not set", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getSessionDir()).toBeUndefined();
		});

		it("should return global sessionDir", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: "/tmp/sessions" }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getSessionDir()).toBe("/tmp/sessions");
		});

		it("should return project sessionDir, overriding global", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: "/global/sessions" }));
			writeFileSync(join(projectDir, ".pi", "settings.json"), JSON.stringify({ sessionDir: "./sessions" }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getSessionDir()).toBe("./sessions");
		});

		it("should expand ~ in sessionDir", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ sessionDir: "~/sessions" }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getSessionDir()).toBe(join(homedir(), "sessions"));
		});
	});

	describe("getShellPath", () => {
		it("should return undefined when not set", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ theme: "dark" }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getShellPath()).toBeUndefined();
		});

		it("should return an absolute shellPath unchanged", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ shellPath: "/bin/zsh" }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getShellPath()).toBe("/bin/zsh");
		});

		it("should expand ~ in shellPath", () => {
			writeFileSync(
				join(agentDir, "settings.json"),
				JSON.stringify({ shellPath: "~/.local/bin/agent-shell-sandbox" }),
			);
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getShellPath()).toBe(join(homedir(), ".local/bin/agent-shell-sandbox"));
		});

		it("should expand a bare ~ in shellPath", () => {
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ shellPath: "~" }));
			const manager = SettingsManager.create(projectDir, agentDir);
			expect(manager.getShellPath()).toBe(homedir());
		});
	});
});
