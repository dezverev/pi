import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-ai";
import {
	Container,
	resetCapabilitiesCache,
	type SettingsList,
	setCapabilities,
	setKeybindings,
} from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { AgentSessionEvent, RolePreferenceChoice } from "../src/core/agent-session.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import {
	type SettingsCallbacks,
	type SettingsConfig,
	SettingsSelectorComponent,
} from "../src/modes/interactive/components/settings-selector.ts";
import { SelectSubmenu } from "../src/modes/interactive/components/settings-submenu.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

describe("SettingsSelectorComponent", () => {
	let harness: Harness | undefined;
	beforeAll(() => {
		initTheme("dark");
		setKeybindings(new KeybindingsManager());
	});

	afterEach(() => {
		harness?.cleanup();
		harness = undefined;
	});

	it("searches scoped role actions and restores the editor before dispatching only the selected picker", async () => {
		harness = await createHarness();
		const { session, settingsManager } = harness;
		const editor = new Container();
		const editorContainer = new Container();
		const setFocus = vi.fn();
		const showError = vi.fn();
		const choose = vi.fn(async () => {
			expect(setFocus).toHaveBeenLastCalledWith(editor);
			expect(editorContainer.children).toEqual([editor]);
		});
		const projectId = `project:${"a".repeat(41)}-review`;
		const choices: RolePreferenceChoice[] = [
			{ kind: "native", name: "readsubagent", action: "model", choose },
			{ kind: "native", name: "readsubagent", action: "globalmodel", choose },
			{ kind: "native", name: "readsubagent", action: "thinking", choose },
			{ kind: "custom", id: "global:review", action: "model", choose },
			{ kind: "custom", id: projectId, action: "thinking", choose },
		];
		const listRoles = vi.spyOn(session, "listRolePreferences").mockReturnValue(choices);
		const prompt = vi.spyOn(session, "prompt");
		const controls = InteractiveMode.prototype as unknown as {
			showSettingsSelector(): Promise<void>;
			showSelector: unknown;
			disposeActiveSelector: unknown;
		};
		const mode = {
			session,
			settingsManager,
			editor,
			editorContainer,
			ui: { setFocus, requestRender: vi.fn(), mode: "inline" },
			themeController: { getThemeSelection: () => "dark", getTerminalTheme: () => undefined },
			showError,
			showSelector: controls.showSelector,
			disposeActiveSelector: controls.disposeActiveSelector,
		};
		const open = async (query: string) => {
			await controls.showSettingsSelector.call(mode);
			const list = setFocus.mock.lastCall![0] as SettingsList;
			for (const char of query) list.handleInput(char);
			return list;
		};
		const label = "Agent models and thinking";
		const list = await open(label);
		list.handleInput("\r");
		const rendered = stripAnsi(list.render(120).join("\n"));
		const searches = [
			"readsubagent Project model",
			"readsubagent Global role model",
			"readsubagent Role thinking",
			"global:review Custom model",
			`${projectId} Custom thinking`,
		];
		for (const search of searches) expect(rendered.replace(/ +/g, " ")).toContain(search);
		for (const width of [40, 70]) {
			const compact = stripAnsi(list.render(width).join("\n")).replace(/ +/g, " ");
			for (const search of searches.slice(0, 4)) expect(compact).toContain(search);
			expect(compact).toMatch(/project:.* Custom thinking/);
		}
		list.handleInput("\x1b");
		expect(setFocus).toHaveBeenLastCalledWith(list);
		expect(stripAnsi(list.render(120).join("\n"))).toContain("choose…");
		list.handleInput("\x1b");
		expect(setFocus).toHaveBeenLastCalledWith(editor);
		expect(choose).not.toHaveBeenCalled();

		for (const [index, query] of searches.entries()) {
			const picker = await open(`${label}\r${query}`);
			picker.handleInput("\r");
			expect(choose.mock.contexts[index]).toBe(choices[index]);
			await choose.mock.results[index].value;
		}
		expect(choose).toHaveBeenCalledTimes(5);
		expect(showError).not.toHaveBeenCalled();
		choose.mockRejectedValueOnce(new Error("stale selection"));
		await open(`${label}\r\r`);
		expect(showError).toHaveBeenCalledWith(expect.stringContaining("stale selection"));
		const stale = await open(`${label}\r`);
		listRoles.mockImplementationOnce(() => {
			throw new Error("unavailable");
		});
		const rust = await open("Rust");
		stale.handleInput("\r");
		expect(setFocus).toHaveBeenLastCalledWith(rust);
		expect(stripAnsi(rust.render(120).join("\n"))).toContain("/readsubagent rust on|off|status");
		rust.handleInput("\r");
		rust.handleInput("\x1b");
		expect(choose).toHaveBeenCalledTimes(6);
		expect(prompt).not.toHaveBeenCalled();
	});

	it("toggles link targets in already rendered chat and resolves paths against the session cwd", async () => {
		harness = await createHarness();
		const { session, sessionManager, settingsManager, tempDir } = harness;
		vi.spyOn(sessionManager, "getCwd").mockReturnValue(tempDir);
		const file = join(tempDir, "my notes.md");
		writeFileSync(file, "");
		sessionManager.appendMessage({
			role: "user",
			content: "[Notes](my%20notes.md:12:4) and [Missing](missing.md)",
			timestamp: Date.now(),
		});
		setCapabilities({ images: null, trueColor: true, hyperlinks: true });
		onTestFinished(resetCapabilitiesCache);
		const chatContainer = new Container();
		const setFocus = vi.fn();
		const pendingTools = new Map();
		const mode = Object.assign(Object.create(InteractiveMode.prototype), {
			isInitialized: true,
			footer: { invalidate: vi.fn() },
			programStatus: { handleEvent: vi.fn() },
			getRegisteredToolDefinition: () => undefined,
			runtimeHost: { session },
			chatContainer,
			pendingTools,
			getMarkdownTransformers: () => [],
			editorContainer: new Container(),
			ui: { setFocus, requestRender: vi.fn(), mode: "inline" },
			themeController: { getThemeSelection: () => "dark", getTerminalTheme: () => undefined },
		}) as {
			rebuildChatFromMessages(): void;
			showSettingsSelector(): Promise<void>;
			handleEvent(event: AgentSessionEvent): Promise<void>;
		};
		const render = () => chatContainer.render(120).join("\n");
		mode.rebuildChatFromMessages();
		expect(render()).toContain(`\x1b]8;;${pathToFileURL(file).href}\x1b\\`);
		expect(stripAnsi(render()).trim()).toBe("Notes and Missing (missing.md)");

		await mode.showSettingsSelector();
		const list = setFocus.mock.lastCall![0] as SettingsList;
		for (const character of "Show link URLs") list.handleInput(character);
		expect(stripAnsi(list.render(120).join("\n"))).toMatch(/Show link URLs\s+false/);
		list.handleInput("\r");
		expect(settingsManager.getShowLinkUrls()).toBe(true);
		expect(stripAnsi(render()).trim()).toBe("Notes (my%20notes.md:12:4) and Missing (missing.md)");
		list.handleInput("\r");
		expect(settingsManager.getShowLinkUrls()).toBe(false);
		expect(stripAnsi(render()).trim()).toBe("Notes and Missing (missing.md)");

		const call = fauxToolCall("read", { path: "notes.md" });
		const message = fauxAssistantMessage([fauxText("Live [link](https://pi.dev)"), call]);
		await mode.handleEvent({ type: "message_start", message });
		await mode.handleEvent({
			type: "message_update",
			message,
			assistantMessageEvent: { type: "start", partial: message },
		});
		const tool = pendingTools.get(call.id);
		expect(tool).toBeDefined();
		expect(stripAnsi(render())).not.toContain("Live link (https://pi.dev)");
		list.handleInput("\r");
		expect(stripAnsi(render())).toContain("Live link (https://pi.dev)");
		expect(pendingTools.get(call.id)).toBe(tool);
		const final = fauxAssistantMessage([fauxText("Live [link](https://pi.dev) finished"), call], {
			stopReason: "toolUse",
		});
		await mode.handleEvent({ type: "message_end", message: final });
		expect(stripAnsi(render())).toContain("Live link (https://pi.dev) finished");
		list.handleInput("\r");

		setCapabilities({ images: null, trueColor: true, hyperlinks: false });
		mode.rebuildChatFromMessages();
		expect(render()).not.toContain("\x1b]8;;");
		expect(stripAnsi(render()).trim()).toBe("Notes (my%20notes.md:12:4) and Missing (missing.md)");
	});

	it("cycles through fullscreen settings", () => {
		const onExitOutputChange = vi.fn();
		const onScrollbarChange = vi.fn();
		const onCopyOnSelectChange = vi.fn();
		const onWheelScrollLinesChange = vi.fn();
		const config = {
			fullscreenExitOutput: "transcript",
			fullscreenScrollbar: "auto",
			fullscreenCopyOnSelect: true,
			fullscreenWheelScrollLines: 7,
			warnings: {},
			defaultModel: "not set",
			availableDefaultModels: [],
			availableThinkingLevels: [],
			modelThinkingLevels: {},
			availableThemes: [],
		} as unknown as SettingsConfig;
		const callbacks = {
			onFullscreenExitOutputChange: onExitOutputChange,
			onFullscreenScrollbarChange: onScrollbarChange,
			onFullscreenCopyOnSelectChange: onCopyOnSelectChange,
			onFullscreenWheelScrollLinesChange: onWheelScrollLinesChange,
		} as unknown as SettingsCallbacks;

		const cycle = (label: string, count: number) => {
			const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();
			for (const character of label) list.handleInput(character);
			for (let i = 0; i < count; i++) list.handleInput("\r");
		};

		cycle("Fullscreen exit output", 2);
		expect(onExitOutputChange.mock.calls.flat()).toEqual(["resume-hint", "transcript"]);
		cycle("Fullscreen scrollbar", 3);
		expect(onScrollbarChange.mock.calls.flat()).toEqual(["always", "hidden", "auto"]);
		cycle("Fullscreen copy on select", 2);
		expect(onCopyOnSelectChange.mock.calls.flat()).toEqual([false, true]);
		// #9758: custom values from settings.json stay in the cycle.
		cycle("Fullscreen wheel scrolling", 3);
		expect(onWheelScrollLinesChange.mock.calls.flat()).toEqual([10, "auto", 1]);
	});

	it("changes each subagent loading setting independently", () => {
		const onUseReadSubagentChange = vi.fn();
		const onUseVettingAgentsChange = vi.fn();
		const onUseImplementationSubagentChange = vi.fn();
		const config = {
			useReadSubagent: true,
			useVettingAgents: false,
			useImplementationSubagent: true,
			availableDefaultModels: [],
		} as unknown as SettingsConfig;
		const callbacks = {
			onUseReadSubagentChange,
			onUseVettingAgentsChange,
			onUseImplementationSubagentChange,
		} as unknown as SettingsCallbacks;
		for (const label of ["Use readsubagent", "vettingagents", "Use implementationsubagent"]) {
			const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();
			for (const character of label) list.handleInput(character);
			list.handleInput("\r");
		}
		expect(onUseReadSubagentChange.mock.calls).toEqual([[false]]);
		expect(onUseVettingAgentsChange.mock.calls).toEqual([[true]]);
		expect(onUseImplementationSubagentChange.mock.calls).toEqual([[false]]);
	});

	it.each(["legacy", "managed"] as const)(
		"shows only applicable %s controls and keeps verified values on failure",
		async (mode) => {
			harness = await createHarness();
			const execution = {
				...(await harness.session.subagentExecutionStatus()),
				effectiveMode: mode,
				mode,
				maxConcurrentTasks: mode === "managed" ? 16 : undefined,
				sidetask: mode === "managed" ? false : undefined,
				backgroundExecution: mode === "managed" ? false : undefined,
				contextForking: mode === "managed" ? false : undefined,
				customAgents: mode === "managed" ? ("global" as const) : undefined,
			};
			const config = {
				subagentExecution: execution,
				availableDefaultModels: [],
				implementationGuidance: "medium",
				steeringMode: "one-at-a-time",
				followUpMode: "one-at-a-time",
				transport: "auto",
			} as unknown as SettingsConfig;
			const onSubagentExecutionChange = vi
				.fn<SettingsCallbacks["onSubagentExecutionChange"]>()
				.mockResolvedValueOnce(undefined)
				.mockResolvedValueOnce({ ...execution, maxConcurrentTasks: 1 })
				.mockResolvedValueOnce({ ...execution, sidetask: true })
				.mockResolvedValueOnce({ ...execution, backgroundExecution: true })
				.mockResolvedValueOnce({ ...execution, contextForking: true });
			const list = new SettingsSelectorComponent(config, {
				onSubagentExecutionChange,
				requestRender: vi.fn(),
			} as unknown as SettingsCallbacks).getSettingsList();
			list.selectItem("subagent-execution-mode");
			const render = () => stripAnsi(list.render(120).join("\n"));
			expect(render()).toContain("Subagent execution mode");
			expect(render()).toContain(`Effective mode: ${mode}. Saved mode: ${mode}. Use /reload after changes.`);
			expect(render().includes("Background subagent tasks")).toBe(mode === "managed");
			expect(render().includes("Use sidetask")).toBe(mode === "managed");
			expect(render().includes("Custom agents")).toBe(mode === "managed");
			expect(render().includes("Subagent context forking")).toBe(mode === "managed");
			list.selectItem("max-concurrent-tasks");
			expect(render().includes("Max concurrent subagent tasks")).toBe(mode === "managed");
			list.selectItem("subagent-execution-mode");
			list.handleInput("\r");
			await Promise.resolve();
			expect(onSubagentExecutionChange).toHaveBeenCalledWith(mode === "legacy" ? "managed" : "legacy");
			expect(render()).toContain(mode);
			if (mode === "managed") {
				list.selectItem("max-concurrent-tasks");
				list.handleInput("\r");
				await Promise.resolve();
				expect(onSubagentExecutionChange).toHaveBeenLastCalledWith(1);
				expect(render()).toMatch(/Max concurrent subagent tasks\s+1\b/);
				list.selectItem("use-sidetask");
				list.handleInput("\r");
				await Promise.resolve();
				expect(onSubagentExecutionChange).toHaveBeenLastCalledWith(true);
				expect(render()).toMatch(/Use sidetask\s+true/);
				list.selectItem("background-execution");
				list.handleInput("\r");
				await Promise.resolve();
				expect(onSubagentExecutionChange).toHaveBeenLastCalledWith({ backgroundExecution: true });
				expect(render()).toMatch(/Background subagent tasks\s+true/);
				list.selectItem("context-forking");
				list.handleInput("\r");
				await Promise.resolve();
				expect(onSubagentExecutionChange).toHaveBeenLastCalledWith({ contextForking: true });
				expect(render()).toMatch(/Subagent context forking\s+true/);
				expect(render()).toContain("Copies potentially sensitive text and costs input tokens.");
				list.selectItem("custom-agents");
				expect(render()).toMatch(/Custom agents\s+global\b/);
				const checkNotice = () => {
					const notice = render().replace(/\s+/g, " ");
					expect(notice).toContain("trusted project");
					expect(notice).toContain("read or change files outside the project");
					expect(notice).toContain("run commands with your permissions");
				};
				checkNotice();
				onSubagentExecutionChange.mockResolvedValueOnce(undefined);
				list.handleInput("\r");
				expect(render()).not.toContain("global-and-project");
				await Promise.resolve();
				expect(render()).not.toContain("global-and-project");
				for (const customAgents of ["global-and-project", "off", "global"] as const) {
					onSubagentExecutionChange.mockResolvedValueOnce({ ...execution, customAgents });
					list.handleInput("\r");
					await Promise.resolve();
					expect(onSubagentExecutionChange).toHaveBeenLastCalledWith({ customAgents });
					expect(render()).toMatch(new RegExp(`Custom agents\\s+${customAgents}\\b`));
					checkNotice();
				}
			}
		},
	);

	it.each(["legacy", "managed"] as const)("searches and saves independent features in %s", async (mode) => {
		harness = await createHarness();
		const { session } = harness;
		await session.subagentExecutionStatus(mode);
		await session.reload();
		const initial = await session.subagentExecutionStatus();
		const features = [
			["Native session wrap", "nativeWrap", ["custom roles", "Provider calls", "project files"]],
			[
				"Automatic session wrap",
				"wrapAfterVerifiedTasks",
				["background execution", "verified delivery of required tasks", "without dialogue", "provider calls"],
			],
			["Learning: observe checks", "observeLearning", ["in memory only"]],
			["Learning: reflect after recheck", "reflectAfterRecheck", ["Requires Learning: observe checks"]],
			["Learning: capture lessons", "captureLessons", ["review", ".zzpi/learning", "/trust", "/learning grant"]],
			[
				"Learning: recall lessons",
				"recallLessons",
				["approved matches", "verified account", "/learning disclose", "input tokens"],
			],
		] as const;
		for (const [label, key, notices] of features) {
			const onSubagentExecutionChange = vi.fn<SettingsCallbacks["onSubagentExecutionChange"]>((change) =>
				session.subagentExecutionStatus(change),
			);
			const requestRender = vi.fn();
			const onCancel = vi.fn();
			const list = new SettingsSelectorComponent(
				{ subagentExecution: initial, availableDefaultModels: [] } as unknown as SettingsConfig,
				{ onSubagentExecutionChange, requestRender, onCancel } as unknown as SettingsCallbacks,
			).getSettingsList();
			for (const character of label) list.handleInput(character);
			const render = () => stripAnsi(list.render(90).join(" ")).replace(/\s+/g, " ");
			expect(render()).toContain(`${label} false`);
			expect(render()).toContain("Requires managed mode");
			for (const notice of notices) expect(render()).toContain(notice);
			expect(onSubagentExecutionChange).not.toHaveBeenCalled();
			for (const enabled of [true, false]) {
				list.handleInput("\r");
				expect(render()).toContain(`${label} ${!enabled}`);
				await onSubagentExecutionChange.mock.results.at(-1)?.value;
				expect(requestRender).toHaveBeenCalledTimes(enabled ? 1 : 2);
				expect(render()).toContain(`${label} ${enabled}`);
				expect(render()).toContain(
					`Effective: ${mode === "managed" ? "false" : "inactive (legacy)"}. Saved: ${enabled}`,
				);
				expect(render()).toContain(
					mode === "managed" && enabled ? "Run /reload to apply" : "Use /reload after changes",
				);
				expect(await session.subagentExecutionStatus()).toMatchObject({
					...initial.effectiveFlags,
					[key]: enabled,
				});
			}
			expect(onSubagentExecutionChange.mock.calls).toEqual([[{ [key]: true }], [{ [key]: false }]]);
			list.handleInput("\x1b");
			expect(onCancel).toHaveBeenCalledOnce();
		}
	});

	it("rolls back concurrent cycles and failed saves, then refreshes all rows from readback", async () => {
		harness = await createHarness();
		const initial = await harness.session.subagentExecutionStatus();
		const requestRender = vi.fn();
		const onSubagentExecutionChange = vi
			.fn<SettingsCallbacks["onSubagentExecutionChange"]>()
			.mockRejectedValueOnce(new Error("write failed"))
			.mockResolvedValueOnce(undefined)
			.mockResolvedValueOnce({ ...initial, nativeWrap: true, captureLessons: true });
		const list = new SettingsSelectorComponent(
			{ subagentExecution: initial, availableDefaultModels: [] } as unknown as SettingsConfig,
			{ onSubagentExecutionChange, requestRender } as unknown as SettingsCallbacks,
		).getSettingsList();
		const render = () => stripAnsi(list.render(120).join(" ")).replace(/\s+/g, " ");
		for (let attempt = 1; attempt <= 3; attempt++) {
			list.selectItem("native-wrap");
			list.handleInput("\r");
			list.selectItem("capture-lessons");
			list.handleInput("\r");
			expect(render()).toContain("Learning: capture lessons false");
			expect(render()).toContain("Native session wrap false");
			expect(onSubagentExecutionChange).toHaveBeenCalledTimes(attempt);
			await Promise.resolve();
			expect(requestRender).toHaveBeenCalledTimes(attempt);
			expect(render()).toContain(`Learning: capture lessons ${attempt === 3}`);
			expect(render()).toContain(`Native session wrap ${attempt === 3}`);
		}
	});

	it("cycles through all implementation guidance levels", () => {
		const onImplementationGuidanceChange = vi.fn();
		const config = {
			implementationGuidance: "low",
			availableDefaultModels: [],
		} as unknown as SettingsConfig;
		const callbacks = { onImplementationGuidanceChange } as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();
		list.selectItem("implementation-guidance");

		for (let i = 0; i < 3; i++) list.handleInput("\r");

		expect(onImplementationGuidanceChange.mock.calls.flat()).toEqual(["medium", "high", "low"]);
	});

	it.each(["legacy", "managed"] as const)("saves specialist load switches independently in %s", async (mode) => {
		harness = await createHarness({ settings: { useVisualCritic: false } });
		const { session, settingsManager: settings } = harness;
		await session.subagentExecutionStatus(mode);
		await session.reload();
		const active = session.getActiveToolNames();
		const before = settings.getGlobalSettings();
		const config = {
			subagentExecution: await session.subagentExecutionStatus(),
			useDebuggerSubagent: settings.getUseDebuggerSubagent(),
			useVisualCritic: settings.getUseVisualCritic(),
			allowImplementationDebugging: settings.getAllowImplementationDebugging(),
			availableDefaultModels: [],
		} as unknown as SettingsConfig;
		const callbacks = {
			onUseDebuggerSubagentChange: (enabled: boolean) => settings.setUseDebuggerSubagent(enabled),
			onUseVisualCriticChange: (enabled: boolean) => settings.setUseVisualCritic(enabled),
			onAllowImplementationDebuggingChange: (enabled: boolean) => settings.setAllowImplementationDebugging(enabled),
		} as unknown as SettingsCallbacks;
		const search = (query: string, label: string) => {
			const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();
			for (const character of query) list.handleInput(character);
			const rendered = stripAnsi(list.render(120).join("\n"));
			expect(rendered).toContain(label);
			expect(rendered).toContain("/reload");
			return list;
		};
		const debuggerList = search("debuggersubagent", "Use debuggersubagent");
		const criticList = search("visual-critic", "Use visual-critic");
		expect(settings.getGlobalSettings()).toEqual(before);
		debuggerList.handleInput("\r");
		expect(settings.getGlobalSettings()).toEqual({ ...before, useDebuggerSubagent: false });
		criticList.handleInput("\r");
		expect(settings.getGlobalSettings()).toEqual({ ...before, useDebuggerSubagent: false, useVisualCritic: true });
		expect(session.getActiveToolNames()).toEqual(active);
	});

	it.each([false, true])("toggles implementation debugging from %s and shows the reload hint", (enabled) => {
		const onAllowImplementationDebuggingChange = vi.fn();
		const config = {
			allowImplementationDebugging: enabled,
			availableDefaultModels: [],
		} as unknown as SettingsConfig;
		const callbacks = { onAllowImplementationDebuggingChange } as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();
		for (const character of "debug") list.handleInput(character);

		const rendered = stripAnsi(list.render(120).join("\n"));
		expect(rendered).toContain("Use debuggersubagent");
		expect(rendered).toContain("Allow implementation agent to debug");
		list.selectItem("allow-implementation-debugging");
		expect(stripAnsi(list.render(120).join("\n"))).toContain("/reload");
		list.handleInput("\r");
		expect(onAllowImplementationDebuggingChange.mock.calls).toEqual([[!enabled]]);
	});

	it("cycles through share destinations", () => {
		const onSessionShareDestinationChange = vi.fn();
		const config = {
			sessionShareDestination: "auto",
			warnings: {},
			defaultModel: "not set",
			availableDefaultModels: [],
			availableThinkingLevels: [],
			modelThinkingLevels: {},
			availableThemes: [],
		} as unknown as SettingsConfig;
		const callbacks = {
			onSessionShareDestinationChange,
		} as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();
		list.selectItem("share-destination");

		for (let i = 0; i < 3; i++) list.handleInput("\r");

		expect(onSessionShareDestinationChange.mock.calls.flat()).toEqual(["gist", "radius", "auto"]);
	});

	it("keeps the configured fixed theme marked while browsing", () => {
		const config = {
			defaultModel: "not set",
			availableDefaultModels: [],
			modelThinkingLevels: {},
			currentTheme: "dark",
			terminalTheme: "dark",
			availableThemes: ["system", "dark", "light"],
			warnings: {},
		} as unknown as SettingsConfig;
		const callbacks = { onThemePreview: vi.fn(), onCancel: () => {} } as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();

		list.selectItem("theme");
		list.handleInput("\r");
		let output = stripAnsi(list.render(120).join("\n"));
		expect(output).toMatch(
			/ {4}system +Theme created from your terminal's colors\n {4}automatic +Use separate themes/,
		);
		expect(output).toContain("→ ✓ dark");

		list.handleInput("\x1b[B");
		output = stripAnsi(list.render(120).join("\n"));
		expect(output).toContain("  ✓ dark");
		expect(output).toContain("→   light");
	});

	it("keeps a configured automatic theme marked while browsing", () => {
		const config = {
			defaultModel: "not set",
			availableDefaultModels: [],
			modelThinkingLevels: {},
			currentTheme: "light/dark",
			terminalTheme: "dark",
			availableThemes: ["dark", "light", "other"],
			warnings: {},
		} as unknown as SettingsConfig;
		const callbacks = { onThemePreview: vi.fn(), onCancel: () => {} } as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();

		list.selectItem("theme");
		list.handleInput("\r");
		list.handleInput("\r");
		let output = stripAnsi(list.render(120).join("\n"));
		expect(output).toContain("→ ✓ light");

		list.handleInput("\x1b[B");
		output = stripAnsi(list.render(120).join("\n"));
		expect(output).toContain("  ✓ light");
		expect(output).toContain("→   other");
	});

	it("keeps the configured per-model thinking level marked while browsing", async () => {
		harness = await createHarness({
			models: [{ id: "thinking-model", reasoning: true }],
		});
		const model = harness.getModel("thinking-model")!;
		const modelKey = `${model.provider}/${model.id}`;
		const config = {
			defaultModel: modelKey,
			availableDefaultModels: [model],
			thinkingLevel: "high",
			modelThinkingLevels: { [modelKey]: "medium" },
		} as unknown as SettingsConfig;
		const callbacks = { onCancel: () => {} } as unknown as SettingsCallbacks;
		const list = new SettingsSelectorComponent(config, callbacks).getSettingsList();

		list.selectItem("model-thinking");
		list.handleInput("\r");
		list.handleInput("\r");

		let output = stripAnsi(list.render(120).join("\n"));
		expect(output).toContain("→ ✓ medium");
		expect(output).toContain("    (clear override)");

		list.handleInput("\x1b[B");
		output = stripAnsi(list.render(120).join("\n"));
		expect(output).toContain("  ✓ medium");
		expect(output).toContain("→   high");
	});

	it("pages a searchable submenu with selection page keys (#7629)", () => {
		const onSelect = vi.fn();
		const submenu = new SelectSubmenu(
			"Theme",
			"",
			Array.from({ length: 20 }, (_, index) => ({ value: `theme-${index}`, label: `theme-${index}` })),
			"theme-0",
			onSelect,
			() => {},
			undefined,
			{ searchable: true },
		);

		submenu.handleInput("\x1b[6~"); // PageDown
		submenu.handleInput("\r");

		expect(onSelect).toHaveBeenCalledWith("theme-10");
	});
});
