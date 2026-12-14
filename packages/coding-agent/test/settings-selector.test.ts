import { setKeybindings } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import {
	type SettingsCallbacks,
	type SettingsConfig,
	SettingsSelectorComponent,
} from "../src/modes/interactive/components/settings-selector.ts";
import { SelectSubmenu } from "../src/modes/interactive/components/settings-submenu.ts";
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
		for (const label of ["Use readsubagent", "Use vettingsubagents", "Use implementationsubagent"]) {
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
			const execution = {
				mode,
				maxConcurrentTasks: mode === "managed" ? 16 : undefined,
				sidetask: mode === "managed" ? false : undefined,
				backgroundExecution: mode === "managed" ? false : undefined,
				contextForking: mode === "managed" ? false : undefined,
				customAgents: mode === "managed" ? ("global" as const) : undefined,
				message: "Saved; run /reload",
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
				.mockResolvedValueOnce({ ...execution, maxConcurrentTasks: 1, message: "Saved limit 1" })
				.mockResolvedValueOnce({ ...execution, sidetask: true, message: "Saved sidetask" })
				.mockResolvedValueOnce({ ...execution, backgroundExecution: true, message: "Saved background" })
				.mockResolvedValueOnce({ ...execution, contextForking: true, message: "Saved fork" });
			const list = new SettingsSelectorComponent(config, {
				onSubagentExecutionChange,
			} as unknown as SettingsCallbacks).getSettingsList();
			list.selectItem("subagent-execution-mode");
			const render = () => stripAnsi(list.render(120).join("\n"));
			expect(render()).toContain("Subagent execution mode");
			expect(render()).toContain("Saved; run /reload");
			expect(render().includes("Background subagent tasks")).toBe(mode === "managed");
			expect(render().includes("Use sidetask")).toBe(mode === "managed");
			expect(render().includes("Custom agents")).toBe(mode === "managed");
			expect(render().includes("Sidetask context forking")).toBe(mode === "managed");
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
				expect(render()).toContain("Saved limit 1");
				list.selectItem("use-sidetask");
				list.handleInput("\r");
				await Promise.resolve();
				expect(onSubagentExecutionChange).toHaveBeenLastCalledWith(true);
				expect(render()).toContain("Saved sidetask");
				list.selectItem("background-execution");
				list.handleInput("\r");
				await Promise.resolve();
				expect(onSubagentExecutionChange).toHaveBeenLastCalledWith({ backgroundExecution: true });
				expect(render()).toContain("Saved background");
				list.selectItem("context-forking");
				list.handleInput("\r");
				await Promise.resolve();
				expect(onSubagentExecutionChange).toHaveBeenLastCalledWith({ contextForking: true });
				expect(render()).toContain("Saved fork");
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
		expect(rendered).toContain("Allow implementation agent to debug");
		expect(rendered).toContain("/reload");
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
