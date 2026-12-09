import {
	getKeybindings,
	setKeybindings,
	Text,
	TuiAltScreen,
	TuiMainScreen,
	visibleWidth,
} from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { playPiLogo3d } from "../src/modes/interactive/components/easter-egg-3d.lazy.ts";
import { EasterEgg3dAnimation } from "../src/modes/interactive/components/easter-egg-3d.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const originalKeybindings = getKeybindings();
let animation: EasterEgg3dAnimation | undefined;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["performance", "setInterval", "clearInterval"] });
	initTheme("dark");
	setKeybindings(new KeybindingsManager({ "tui.select.cancel": "ctrl+g" }));
});

afterEach(() => {
	animation?.close();
	animation?.close();
	animation = undefined;
	setKeybindings(originalKeybindings);
	vi.clearAllTimers();
	vi.restoreAllMocks();
	vi.useRealTimers();
});

describe("Pi-logo animation after novelty command removal", () => {
	it("still loads, renders, and returns focus through the header's lazy entry point", async () => {
		const ui = new TuiAltScreen(new VirtualTerminal(80, 24));
		const editor = new Text("editor", 0, 0);
		ui.addChild(editor);
		ui.setFocus(editor);
		vi.spyOn(ui, "queryTerminalColors").mockResolvedValue({});
		vi.spyOn(ui, "getScreenLines").mockReturnValue(["     Keep this transcript", "", "More content"]);
		const showOverlay = vi.spyOn(ui, "showOverlay");

		playPiLogo3d(ui, 1, 0);
		await vi.dynamicImportSettled();

		expect(showOverlay).toHaveBeenCalledOnce();
		expect(ui.hasOverlay()).toBe(true);
		expect(ui.getFocusedComponent()).toBeInstanceOf(EasterEgg3dAnimation);
		animation = ui.getFocusedComponent() as EasterEgg3dAnimation;
		const initialFrame = animation.render(80);
		expect(initialFrame.join("\n")).toContain("Keep this transcript");

		let frame = initialFrame;
		for (let i = 0; i < 12; i++) {
			vi.advanceTimersByTime(250);
			frame = animation.render(80);
		}
		expect(frame).toHaveLength(24);
		expect(frame.every((line) => visibleWidth(line) === 80)).toBe(true);
		expect(frame).not.toEqual(initialFrame);
		expect(frame.join("\n")).toContain("to return");

		animation.handleInput("\x07");
		expect(ui.hasOverlay()).toBe(true);
		animation.handleInput("\x07");
		expect(ui.hasOverlay()).toBe(false);
		expect(ui.getFocusedComponent()).toBe(editor);
		expect(ui.children).toContain(editor);
	});

	it("does not replace an existing overlay", async () => {
		const ui = new TuiAltScreen(new VirtualTerminal());
		const existing = new Text("existing dialog", 0, 0);
		const handle = ui.showOverlay(existing);
		const colors = vi.spyOn(ui, "queryTerminalColors").mockResolvedValue({});
		const showOverlay = vi.spyOn(ui, "showOverlay");
		try {
			playPiLogo3d(ui, 1, 0);
			await vi.dynamicImportSettled();
			expect(showOverlay).not.toHaveBeenCalled();
			expect(colors).not.toHaveBeenCalled();
			expect(ui.getFocusedComponent()).toBe(existing);
		} finally {
			handle.hide();
		}
	});

	it("does not start in regular scrollback mode", async () => {
		const ui = new TuiMainScreen(new VirtualTerminal());
		const colors = vi.spyOn(ui, "queryTerminalColors").mockResolvedValue({});
		playPiLogo3d(ui, 1, 0);
		await vi.dynamicImportSettled();
		expect(ui.hasOverlay()).toBe(false);
		expect(colors).not.toHaveBeenCalled();
	});
});
