import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@earendil-works/pi-agent-core";
import { getModel } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../src/core/agent-session.ts";
import { createAgentSessionFromServices, createAgentSessionServices } from "../src/core/agent-session-services.ts";
import type { ToolDefinition } from "../src/core/extensions/types.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { type CreateAgentSessionOptions, createAgentSession, type InlineExtension } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { DEFAULT_TOOL_NAMES, SettingsManager, type SubagentExecutionSnapshot } from "../src/core/settings-manager.ts";
import { SUBAGENT_NAMES } from "../src/core/subagents/names.ts";

const BUILTINS = ["bash", "edit", "find", "grep", "ls", "powershell", "read", "write", ...SUBAGENT_NAMES].sort();

type ToolOptions = Pick<CreateAgentSessionOptions, "tools" | "excludeTools" | "noTools" | "customTools">;

describe("defaultTools setting", () => {
	let tempDir: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `pi-default-tools-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		if (tempDir && existsSync(tempDir)) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	async function createSession(
		defaultTools: string[],
		options: ToolOptions = {},
		extensionFactories: InlineExtension[] = [],
	) {
		const settingsManager = SettingsManager.inMemory({ defaultTools });
		const resourceLoader = new DefaultResourceLoader({
			cwd: tempDir,
			agentDir,
			settingsManager,
			extensionFactories,
		});
		await resourceLoader.reload();

		return (
			await createAgentSession({
				cwd: tempDir,
				agentDir,
				model: getModel("anthropic", "claude-sonnet-4-5")!,
				settingsManager,
				sessionManager: SessionManager.inMemory(tempDir),
				resourceLoader,
				...options,
			})
		).session;
	}

	it("uses the configured list as the initial built-in selection", async () => {
		const session = await createSession(["grep", "find"]);

		expect(
			session
				.getAllTools()
				.map((tool) => tool.name)
				.sort(),
		).toEqual(BUILTINS);
		expect(session.getActiveToolNames()).toEqual(["grep", "find"]);
		expect(session.systemPrompt).toContain("- grep:");
		expect(session.systemPrompt).not.toContain("- read:");
		session.dispose();
	});

	it("can select powershell instead of bash", async () => {
		const session = await createSession(["read", "powershell", "edit", "write"]);

		expect(session.getActiveToolNames()).toEqual(["read", "powershell", "edit", "write"]);
		expect(session.systemPrompt).toContain("- powershell: Execute PowerShell commands");
		expect(session.systemPrompt).not.toContain("- bash:");
		session.dispose();
	});

	it("activates an inactive extension tool with +name", async () => {
		const session = await createSession(["+inactive_tool", "-write"], {}, [
			(pi) => {
				pi.registerTool({
					name: "inactive_tool",
					label: "Inactive Tool",
					description: "Extension tool registered inactive",
					parameters: Type.Object({}),
					execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
					defaultActive: false,
				});
			},
		]);

		expect(session.getActiveToolNames().sort()).toEqual(
			["bash", "edit", "inactive_tool", "read", ...SUBAGENT_NAMES].sort(),
		);
		session.dispose();
	});

	it("keeps extension and SDK custom tools enabled", async () => {
		const session = await createSession(
			["grep"],
			{
				customTools: [
					{
						name: "sdk_tool",
						label: "SDK Tool",
						description: "SDK custom tool",
						parameters: Type.Object({}),
						execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
					},
				],
			},
			[
				(pi) => {
					pi.registerTool({
						name: "static_tool",
						label: "Static Tool",
						description: "Statically registered extension tool",
						parameters: Type.Object({}),
						execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
					});
					pi.on("session_start", () => {
						pi.registerTool({
							name: "dynamic_tool",
							label: "Dynamic Tool",
							description: "Dynamically registered extension tool",
							parameters: Type.Object({}),
							execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
						});
					});
				},
			],
		);
		await session.bindExtensions({});

		expect(session.getActiveToolNames().sort()).toEqual(["dynamic_tool", "grep", "sdk_tool", "static_tool"]);
		expect(session.getAllTools().map((tool) => tool.name)).toEqual(
			expect.arrayContaining(["read", "dynamic_tool", "sdk_tool", "static_tool"]),
		);
		session.dispose();
	});

	it("preserves explicit tool option precedence", async () => {
		const allowlistedSession = await createSession(["grep"], { tools: ["read"] });
		expect(allowlistedSession.getActiveToolNames()).toEqual(["read"]);
		allowlistedSession.dispose();

		const excludedSession = await createSession(["read", "grep"], { excludeTools: ["read"] });
		expect(excludedSession.getActiveToolNames()).toEqual(["grep"]);
		excludedSession.dispose();

		const toolLessSession = await createSession(["read"], { noTools: "all" });
		expect(toolLessSession.getAllTools()).toEqual([]);
		expect(toolLessSession.getActiveToolNames()).toEqual([]);
		toolLessSession.dispose();
	});

	it("applies +name and -name tool options to the default selection", async () => {
		const inactiveTool: InlineExtension = (pi) => {
			pi.registerTool({
				name: "inactive_tool",
				label: "Inactive Tool",
				description: "Extension tool registered inactive",
				parameters: Type.Object({}),
				execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
				defaultActive: false,
			});
			pi.registerTool({
				name: "active_tool",
				label: "Active Tool",
				description: "Extension tool registered active",
				parameters: Type.Object({}),
				execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
			});
		};

		const session = await createSession(["+grep"], { tools: ["+inactive_tool", "-write"] }, [inactiveTool]);
		expect(session.getActiveToolNames().sort()).toEqual(
			["active_tool", "bash", "edit", "grep", "inactive_tool", "read", ...SUBAGENT_NAMES].sort(),
		);
		session.dispose();

		const toolLess = await createSession(["read"], { noTools: "all", tools: ["+inactive_tool"] }, [inactiveTool]);
		expect(toolLess.getActiveToolNames()).toEqual(["inactive_tool"]);
		toolLess.dispose();
	});

	it("rejects invalid tool modifier options", async () => {
		await expect(createSession([], { tools: ["read", "+grep"] })).rejects.toThrow(
			"Invalid tools option: tool names cannot be mixed with +name or -name entries",
		);
		await expect(createSession([], { tools: ["-gr*"] })).rejects.toThrow(
			"Invalid tools option: +name and -name entries take exact tool names, not patterns: -gr*",
		);
	});

	describe("reload", () => {
		const inactiveTool: InlineExtension = (pi) => {
			pi.registerTool({
				name: "inactive_tool",
				label: "Inactive Tool",
				description: "Extension tool registered inactive",
				parameters: Type.Object({}),
				execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
				defaultActive: false,
			});
		};

		const writeSettings = (settings: object) =>
			writeFileSync(join(agentDir, "settings.json"), JSON.stringify(settings));

		async function createFileSession(options: ToolOptions = {}) {
			const settingsManager = SettingsManager.create(tempDir, agentDir);
			const resourceLoader = new DefaultResourceLoader({
				cwd: tempDir,
				agentDir,
				settingsManager,
				extensionFactories: [inactiveTool],
			});
			await resourceLoader.reload();
			return (
				await createAgentSession({
					cwd: tempDir,
					agentDir,
					model: getModel("anthropic", "claude-sonnet-4-5")!,
					settingsManager,
					sessionManager: SessionManager.inMemory(tempDir),
					resourceLoader,
					...options,
				})
			).session;
		}

		// #10245
		it("activates only tools newly added to defaultTools", async () => {
			const session = await createFileSession();
			expect(session.getActiveToolNames()).toEqual(DEFAULT_TOOL_NAMES);
			session.setActiveToolsByName(["read", "edit", "write"]);

			writeSettings({ defaultTools: ["+inactive_tool", "+grep"] });
			await session.reload();
			// bash was disabled during the session and is not newly added, so it stays off.
			expect(session.getActiveToolNames().sort()).toEqual(["edit", "grep", "inactive_tool", "read", "write"]);

			// Removing tools from the setting does not disable them.
			writeSettings({ defaultTools: ["-read"] });
			await session.reload();
			expect(session.getActiveToolNames().sort()).toEqual(["edit", "grep", "inactive_tool", "read", "write"]);
			session.dispose();
		});

		it("keeps tools removed by -name tool options removed on reload", async () => {
			writeSettings({ defaultTools: ["read"] });
			const session = await createFileSession({ tools: ["-bash", "+grep"] });
			expect(session.getActiveToolNames()).toEqual(["read", "grep"]);

			writeSettings({ defaultTools: ["read", "bash", "inactive_tool"] });
			await session.reload();
			expect(session.getActiveToolNames().sort()).toEqual(["grep", "inactive_tool", "read"]);
			session.dispose();
		});

		it("keeps explicit tool options on reload", async () => {
			const allowlisted = await createFileSession({ tools: ["read"] });
			writeSettings({ defaultTools: ["+grep"] });
			await allowlisted.reload();
			expect(allowlisted.getActiveToolNames()).toEqual(["read"]);
			allowlisted.dispose();

			writeSettings({});
			const builtinless = await createFileSession({ noTools: "builtin" });
			writeSettings({ defaultTools: ["+grep"] });
			await builtinless.reload();
			expect(builtinless.getActiveToolNames()).toEqual([]);
			builtinless.dispose();

			writeSettings({});
			const excluded = await createFileSession({ excludeTools: ["grep"] });
			writeSettings({ defaultTools: ["+grep", "+inactive_tool"] });
			await excluded.reload();
			expect(excluded.getActiveToolNames().sort()).toEqual([...DEFAULT_TOOL_NAMES, "inactive_tool"].sort());
			excluded.dispose();
		});
	});

	// #10785
	describe("resume", () => {
		const extensionTools: InlineExtension = (pi) => {
			pi.registerTool({
				name: "inactive_tool",
				label: "Inactive Tool",
				description: "Extension tool registered inactive",
				parameters: Type.Object({}),
				execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
				defaultActive: false,
			});
			pi.registerTool({
				name: "active_tool",
				label: "Active Tool",
				description: "Extension tool registered active",
				parameters: Type.Object({}),
				execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
			});
		};

		const toolReferences = (names: string[]) =>
			names.map((name) => ({ name, description: name, parameters: Type.Object({}) }));

		/** Append a system message that adds and removes tools, as a run records loadout changes. */
		function recordLoadoutChange(sessionManager: SessionManager, added: string[], removed: string[] = []): string {
			return sessionManager.appendMessage({
				role: "system",
				content: "",
				...(added.length > 0 ? { toolsAdded: toolReferences(added) } : {}),
				...(removed.length > 0 ? { toolsRemoved: toolReferences(removed) } : {}),
				timestamp: Date.now(),
			});
		}

		/** A session whose transcript records the loadout `toolNames`, as a run records it. */
		function createRecordedSession(toolNames: string[]): SessionManager {
			const sessionManager = SessionManager.inMemory(tempDir);
			recordLoadoutChange(sessionManager, toolNames);
			return sessionManager;
		}

		/** A session that recorded `read`, `grep`, and `inactive_tool`, and deactivated `active_tool`. */
		function createChangedSession(): SessionManager {
			const sessionManager = createRecordedSession(["read", "grep", "active_tool"]);
			recordLoadoutChange(sessionManager, ["inactive_tool"], ["active_tool"]);
			return sessionManager;
		}

		async function resume(sessionManager: SessionManager, options: ToolOptions = {}) {
			const settingsManager = SettingsManager.inMemory();
			const resourceLoader = new DefaultResourceLoader({
				cwd: tempDir,
				agentDir,
				settingsManager,
				extensionFactories: [extensionTools],
			});
			await resourceLoader.reload();
			return (
				await createAgentSession({
					cwd: tempDir,
					agentDir,
					model: getModel("anthropic", "claude-sonnet-4-5")!,
					settingsManager,
					sessionManager,
					resourceLoader,
					...options,
				})
			).session;
		}

		describe("native task loadout", () => {
			const tool = (name: string, description: string): ToolDefinition => ({
				name,
				description,
				label: name,
				parameters: Type.Object({}),
				execute: vi.fn(async () => ({ content: [], details: {} })),
			});
			const settings = (defaultTools?: string[]) =>
				SettingsManager.inMemory({
					subagentExecutionMode: "managed",
					subagentTasks: { sidetask: true },
					defaultTools,
				});
			beforeEach(() => {
				const prototype = AgentSession.prototype as unknown as {
					_createManagedToolDefinitions(candidate: SubagentExecutionSnapshot): ToolDefinition[];
				};
				const real = prototype._createManagedToolDefinitions;
				vi.spyOn(prototype, "_createManagedToolDefinitions").mockImplementation(function (
					this: typeof prototype,
					...args
				) {
					return [
						...real.apply(this, args),
						...(args[0].tasks.backgroundExecution
							? [tool("task_start", "native"), tool("task_result", "native")]
							: []),
					];
				});
			});
			afterEach(() => {
				vi.restoreAllMocks();
			});

			async function start(sessionManager: SessionManager, settingsManager = settings(), options: ToolOptions = {}) {
				let register!: (definition: ToolDefinition) => void;
				const resourceLoader = new DefaultResourceLoader({
					cwd: tempDir,
					agentDir,
					settingsManager,
					extensionFactories: [
						(pi) => {
							register = (definition) => pi.registerTool(definition);
						},
					],
				});
				await resourceLoader.reload();
				const { session } = await createAgentSession({
					cwd: tempDir,
					agentDir,
					settingsManager,
					sessionManager,
					resourceLoader,
					...options,
					model: getModel("anthropic", "claude-sonnet-4-5")!,
				});
				const errors: string[] = [];
				await session.bindExtensions({ onError: ({ error }) => errors.push(error) });
				return { session, errors, late: (name: string) => register(tool(name, "extension")) };
			}

			it.each<[string[] | undefined, ToolOptions, boolean]>([
				[undefined, {}, true],
				[["-sidetask"], {}, false],
				[["read"], {}, false],
				[["-sidetask"], { tools: ["+sidetask"] }, true],
				[undefined, { tools: ["-sidetask"] }, false],
				[undefined, { tools: ["read"] }, false],
				[undefined, { tools: ["sidetask"] }, true],
				[undefined, { excludeTools: ["side*"] }, false],
				[undefined, { noTools: "all" }, false],
				[undefined, { noTools: "builtin" }, false],
			])("resolves defaults %j then CLI restrictions %j", async (defaults, options, expected) => {
				const { session } = await start(createRecordedSession(["read"]), settings(defaults), options);
				expect(session.getCallableToolNames().includes("sidetask")).toBe(expected);
				expect(session.systemPrompt.includes("Specialist workflows take precedence")).toBe(expected);
				await session.reload();
				expect(session.getCallableToolNames().includes("sidetask")).toBe(expected);
				await session.shutdown();
			});

			it("keeps native off under an explicit allowlist until re-enabled", async () => {
				const manager = createRecordedSession(["read"]);
				const options = { tools: ["sidetask"] };
				const { session, late } = await start(manager, settings(), options);
				expect(session.getCallableToolNames()).toEqual(["sidetask"]);
				await session.prompt("/sidetask off");
				late("refresh_tool");
				expect(session.getCallableToolNames()).toEqual([]);
				await session.reload();
				expect(session.getCallableToolNames()).toEqual([]);
				await session.shutdown();
				const resumed = await start(manager, settings(), options);
				expect(resumed.session.getCallableToolNames()).toEqual([]);
				await resumed.session.prompt("/sidetask on");
				expect(resumed.session.getCallableToolNames()).toEqual(["sidetask"]);
				await resumed.session.shutdown();
			});

			it("keeps CLI removals out of the sidetask ceiling on branch navigation", async () => {
				const manager = createRecordedSession(["read", "grep"]);
				const target = manager.appendMessage({ role: "user", content: "target", timestamp: Date.now() });
				recordLoadoutChange(manager, [], ["grep"]);
				const { session } = await start(manager, settings(), { tools: ["-read"] });
				expect(session.getCallableToolNames()).toEqual(["sidetask"]);
				await session.navigateTree(target, { summarize: false });
				expect(session.getCallableToolNames().sort()).toEqual(["grep", "sidetask"]);
				await session.shutdown();
			});

			it.each([true, false])("preserves unrelated branch selection semantics (managed: %s)", async (managed) => {
				const manager = createRecordedSession(["read", "grep"]);
				const target = manager.appendMessage({ role: "user", content: "target", timestamp: Date.now() });
				recordLoadoutChange(manager, [], ["grep"]);
				const { session } = await start(manager, managed ? settings() : SettingsManager.inMemory(), {
					tools: ["-read", "+read", "-grep", "+ls"],
				});
				await session.navigateTree(target, { summarize: false });
				expect(session.getCallableToolNames().sort()).toEqual(managed ? ["read", "sidetask"] : ["grep", "read"]);
				await session.shutdown();
			});

			it("does not augment a custom base in an opted-in root", async () => {
				const services = await createAgentSessionServices({ cwd: tempDir, agentDir, settingsManager: settings() });
				const session = new AgentSession({
					...services,
					agent: new Agent({
						streamFn: () => {
							throw new Error("Unexpected request");
						},
					}),
					cwd: tempDir,
					sessionManager: SessionManager.inMemory(tempDir),
					baseToolsOverride: {
						custom: {
							name: "custom",
							label: "Custom",
							description: "Only custom",
							parameters: Type.Object({}),
							async execute() {
								return { content: [], details: {} };
							},
						},
					},
				});
				try {
					expect(session.subagentTaskManager).toBeDefined();
					expect(session.getCallableToolNames()).toEqual(["custom"]);
					expect(session.getToolDefinition("sidetask")).toBeUndefined();
					expect(session.systemPrompt).not.toContain("Specialist workflows take precedence");
				} finally {
					await session.shutdown();
				}
			});

			it("keeps explicit native changes across resume, reload and tree navigation", async () => {
				const manager = createRecordedSession(["read", "grep"]);
				const first = await start(manager);
				first.session.setActiveToolsByName(["read", "grep"]);
				const target = manager.appendMessage({ role: "user", content: "off", timestamp: Date.now() });
				await first.session.reload();
				expect(first.session.getActiveToolNames()).toEqual(["read", "grep"]);
				first.session.setActiveToolsByName(["read", "grep", "sidetask"]);
				await first.session.shutdown();
				const { session } = await start(manager, settings(["read"]));
				expect(session.getActiveToolNames()).toContain("sidetask");
				await session.navigateTree(target, { summarize: false });
				expect(session.getActiveToolNames()).toEqual(["read", "grep"]);
				await session.shutdown();
				const last = await start(manager);
				expect(last.session.getActiveToolNames()).not.toContain("sidetask");
				await last.session.shutdown();
			});

			it.each([true, false])(
				"restores a prior extension independently of native off (registered before switch: %s)",
				async (registered) => {
					const manager = createRecordedSession(["read", "sidetask", "unrelated"]);
					const prefs = SettingsManager.inMemory();
					const { session, late } = await start(manager, prefs);
					if (registered) late("sidetask");
					expect(session.getActiveToolNames().includes("sidetask")).toBe(registered);
					await prefs.saveSubagentExecution({
						subagentExecutionMode: "managed",
						subagentTasks: { sidetask: true },
					});
					await session.reload();
					expect(session.getToolDefinition("sidetask")?.description).toContain(
						"Assign independent read-only analysis",
					);
					session.setActiveToolsByName(["read"]);
					recordLoadoutChange(manager, [], ["sidetask"]);
					await prefs.saveSubagentExecution({ subagentExecutionMode: "legacy" });
					await session.reload();
					late("sidetask");
					expect(session.getToolDefinition("sidetask")?.description).toBe("extension");
					expect(session.getActiveToolNames()).toContain("sidetask");
					await session.shutdown();
				},
			);

			it("strips stale native declarations and pending names on rollback and resume", async () => {
				const manager = createRecordedSession(["read", "unrelated"]);
				const prefs = settings();
				const first = await start(manager, prefs);
				recordLoadoutChange(manager, ["sidetask"]);
				await prefs.saveSubagentExecution({ subagentTasks: { sidetask: false } });
				await first.session.reload();
				first.late("sidetask");
				expect(first.session.getActiveToolNames()).toEqual(["read"]);
				await first.session.shutdown();
				const { session, late } = await start(manager, SettingsManager.inMemory());
				late("sidetask");
				late("unrelated");
				expect(session.getActiveToolNames()).toEqual(["read", "unrelated"]);
				await session.shutdown();
			});

			it("does not treat unmarked names as opt-in or native removals", async () => {
				const manager = createRecordedSession(["sidetask"]);
				const legacy = await start(manager, SettingsManager.inMemory());
				expect(legacy.session.getToolDefinition("sidetask")).toBeUndefined();
				await legacy.session.shutdown();
				recordLoadoutChange(manager, [], ["sidetask"]);
				const { session } = await start(manager);
				expect(session.getActiveToolNames()).toContain("sidetask");
				await session.shutdown();
			});

			it("keeps hidden native declarations callable but removes them from indirect catalogs on collision", async () => {
				let catalog: string[] = [];
				const { session, late } = await start(createRecordedSession(["read"]), settings(), {
					customTools: [
						{
							...tool("codemode", "only"),
							prepareLoadout: ({ callable }) => {
								catalog = callable.map((item) => item.name);
								return { hiddenDeclarations: ["sidetask"] };
							},
						},
					],
				});
				expect(catalog).toContain("sidetask");
				expect(session.getCallableToolNames()).toContain("sidetask");
				late("sidetask");
				expect(catalog).not.toContain("sidetask");
				await session.shutdown();
			});

			it("diagnoses a startup collision when the host binds and keeps native defaults separate", async () => {
				const prefs = settings();
				const { session, errors } = await start(createRecordedSession(["read"]), prefs, {
					customTools: [tool("sidetask", "extension")],
				});
				expect(errors.join()).toMatch(/collision.*sidetask/);
				expect(session.getToolDefinition("sidetask")).toBeUndefined();
				await prefs.saveSubagentExecution({ subagentExecutionMode: "legacy" });
				await session.reload();
				expect(session.getToolDefinition("sidetask")?.description).toBe("extension");
				expect(session.getActiveToolNames()).not.toContain("sidetask");
				await session.shutdown();
			});

			it("fails closed on early and late collisions only for enabled features", async () => {
				const prefs = settings();
				const { session, errors, late } = await start(createRecordedSession(["read"]), prefs, {
					customTools: [tool("task_result", "extension")],
				});
				expect(session.getCallableToolNames()).toContain("task_result");
				const retained = session.getToolDefinition("sidetask")!;
				late("sidetask");
				expect(errors.join()).toMatch(/collision.*sidetask/);
				expect(session.getToolDefinition("sidetask")).toBeUndefined();
				session.setActiveToolsByName(["read", "sidetask"]);
				expect(session.getCallableToolNames()).not.toContain("sidetask");
				await expect(retained.execute("call", {}, undefined, undefined, {} as never)).rejects.toThrow(
					/unavailable/,
				);
				await prefs.saveSubagentExecution({ subagentTasks: { backgroundExecution: true } });
				await session.reload();
				expect(errors.join()).toMatch(/collision.*task_result/);
				expect(session.getToolDefinition("task_result")).toBeUndefined();
				expect(session.getToolDefinition("task_start")).toBeUndefined();
				expect(session.getCallableToolNames()).toContain("sidetask");
				await session.shutdown();
			});
		});

		it("restores the loadout the transcript records", async () => {
			const session = await resume(createChangedSession());
			expect(session.getActiveToolNames().sort()).toEqual(["grep", "inactive_tool", "read"]);
			session.dispose();
		});

		// #11062
		it("activates extension tools the transcript never added or removed", async () => {
			// Built-in tools and tools registered inactive stay inactive.
			const session = await resume(createRecordedSession(["read", "grep"]));
			expect(session.getActiveToolNames().sort()).toEqual(["active_tool", "grep", "read"]);
			session.dispose();
		});

		it("keeps tools removed before a compaction inactive", async () => {
			const sessionManager = createChangedSession();
			const kept = sessionManager.appendMessage({ role: "user", content: "hi", timestamp: Date.now() });
			sessionManager.appendCompaction("summary", kept, 1000);
			const session = await resume(sessionManager);
			expect(session.getActiveToolNames().sort()).toEqual(["grep", "inactive_tool", "read"]);
			session.dispose();
		});

		// #11075
		it("restores the target branch's loadout on tree navigation", async () => {
			// The target branch never mentions active_tool, so it is active there. It removed grep.
			const sessionManager = createRecordedSession(["read", "grep"]);
			recordLoadoutChange(sessionManager, [], ["grep"]);
			const target = sessionManager.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
			recordLoadoutChange(sessionManager, ["grep"], ["active_tool"]);
			const session = await resume(sessionManager);
			expect(session.getActiveToolNames().sort()).toEqual(["grep", "read"]);

			await session.navigateTree(target, { summarize: false });
			expect(session.getActiveToolNames().sort()).toEqual(["active_tool", "read"]);
			session.dispose();
		});

		it("keeps registered tools outside the tools allowlist inactive on tree navigation", async () => {
			// An allowlist without mcp__ entries keeps MCP tools registered but inactive.
			const sessionManager = createRecordedSession(["read"]);
			const target = sessionManager.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
			const session = await resume(sessionManager, {
				tools: ["read"],
				customTools: [
					{
						name: "mcp__server__lookup",
						label: "Lookup",
						description: "MCP tool",
						parameters: Type.Object({}),
						execute: async () => ({ content: [{ type: "text", text: "ok" }], details: {} }),
					},
				],
			});
			expect(session.getActiveToolNames()).toEqual(["read"]);

			await session.navigateTree(target, { summarize: false });
			expect(session.getActiveToolNames()).toEqual(["read"]);
			session.dispose();
		});

		it("does not restore excluded tools", async () => {
			const session = await resume(createChangedSession(), {
				excludeTools: ["inactive_tool"],
			});
			expect(session.getActiveToolNames().sort()).toEqual(["grep", "read"]);
			session.dispose();
		});

		it("uses explicit tool options instead of the recorded loadout", async () => {
			const allowlisted = await resume(createChangedSession(), { tools: ["read", "write"] });
			expect(allowlisted.getActiveToolNames()).toEqual(["read", "write"]);
			allowlisted.dispose();

			const builtinless = await resume(createChangedSession(), { noTools: "builtin" });
			expect(builtinless.getActiveToolNames()).toEqual(["active_tool"]);
			builtinless.dispose();
		});

		it("applies +name and -name tool options to the recorded loadout", async () => {
			const session = await resume(createChangedSession(), {
				tools: ["-grep", "+write"],
			});
			expect(session.getActiveToolNames().sort()).toEqual(["inactive_tool", "read", "write"]);
			session.dispose();
		});

		it("uses the default tools when the transcript records no loadout", async () => {
			const sessionManager = SessionManager.inMemory(tempDir);
			sessionManager.appendMessage({ role: "user", content: "hi", timestamp: Date.now() });
			const session = await resume(sessionManager);
			expect(session.getActiveToolNames().sort()).toEqual([...DEFAULT_TOOL_NAMES, "active_tool"].sort());
			session.dispose();
		});
	});

	it("applies through service-based session creation", async () => {
		const settingsManager = SettingsManager.inMemory({ defaultTools: ["ls"] });
		const services = await createAgentSessionServices({ cwd: tempDir, agentDir, settingsManager });
		const { session } = await createAgentSessionFromServices({
			services,
			sessionManager: SessionManager.inMemory(tempDir),
			model: getModel("anthropic", "claude-sonnet-4-5")!,
		});

		expect(
			session
				.getAllTools()
				.map((tool) => tool.name)
				.sort(),
		).toEqual(BUILTINS);
		expect(session.getActiveToolNames()).toEqual(["ls"]);
		session.dispose();
	});
});
