import { stripVTControlCharacters } from "node:util";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import type { Component, Terminal, TUI, WheelScrollLines } from "@earendil-works/pi-tui";
import { Container, getKeybindings, isViewportTUI, ScrollView, setKeybindings, Text } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import type { AgentSessionEvent } from "../src/core/agent-session.ts";
import type { ExtensionUIContext } from "../src/core/extensions/types.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { describeResponseStop, responseStopFor, watchModelResponse } from "../src/core/response-watchdog.ts";
import type { SessionEntry } from "../src/core/session-manager.ts";
import type { FullscreenExitOutput, TuiMode } from "../src/core/settings-manager.ts";
import {
	BranchSummaryStatusIndicator,
	CompactionStatusIndicator,
	RetryStatusIndicator,
	type StatusIndicator,
	type StatusIndicatorKind,
	WorkingStatusIndicator,
} from "../src/modes/interactive/components/status-indicator.ts";
import {
	createInteractiveTui,
	createInteractiveTuiReference,
	InteractiveMode,
} from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

const clipboardMocks = vi.hoisted(() => ({
	copyToClipboard: vi.fn<(text: string) => Promise<void>>(),
	readClipboardFilePaths: vi.fn<() => Promise<string[] | null>>(),
	readClipboardText: vi.fn<() => Promise<string | null>>(),
}));

vi.mock("../src/utils/clipboard.ts", () => clipboardMocks);

class RecordingTerminal extends VirtualTerminal implements Terminal {
	readonly writes: string[] = [];
	startCount = 0;
	stopCount = 0;

	override start(onInput: (data: string) => void, onResize: () => void): void {
		this.startCount += 1;
		super.start(onInput, onResize);
	}

	override write(data: string): void {
		this.writes.push(data);
		super.write(data);
	}

	override stop(): void {
		this.stopCount += 1;
		super.stop();
	}
}

describe("createInteractiveTui", () => {
	it("selects the alternate-screen renderer only when requested", async () => {
		const mainTerminal = new RecordingTerminal();
		const mainTui = createInteractiveTui({
			tuiMode: "regular",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal: mainTerminal,
		});
		expect(mainTui.mode).toBe("regular");
		expect(isViewportTUI(mainTui)).toBe(false);
		mainTui.start();
		await mainTerminal.waitForRender();
		expect(mainTerminal.writes.some((write) => write.includes("\x1b[?1049h"))).toBe(false);
		mainTui.stop();

		const altTerminal = new RecordingTerminal();
		const altTui = createInteractiveTui({
			tuiMode: "fullscreen",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal: altTerminal,
		});
		expect(altTui.mode).toBe("fullscreen");
		expect(isViewportTUI(altTui)).toBe(true);
		altTui.start();
		await altTerminal.waitForRender();
		expect(altTerminal.writes.some((write) => write.includes("\x1b[?1049h"))).toBe(true);
		altTui.stop();
	});

	it("shows the configured jump-to-bottom shortcut while scrolled up", async () => {
		initTheme("dark");
		const previousKeybindings = getKeybindings();
		setKeybindings(new KeybindingsManager({ "tui.altScreen.bottom": "ctrl+j" }));
		const terminal = new RecordingTerminal(50, 4);
		const ui = createInteractiveTui({
			tuiMode: "fullscreen",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal,
		});
		ui.setLayoutRoot(
			new ScrollView(new Text(Array.from({ length: 8 }, (_, index) => `line ${index + 1}`).join("\n"), 0, 0), {
				follow: "end",
				primary: true,
			}),
		);
		ui.start();
		try {
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<64;1;1M");
			await terminal.waitForRender();
			expect(terminal.getViewport()[3]).toContain("↓ Jump to latest message · Ctrl+J");
		} finally {
			ui.stop();
			setKeybindings(previousKeybindings);
		}
	});

	it("replaces the renderer and restores the previous screen for resume-hint exits", async () => {
		const terminal = new RecordingTerminal(40, 8);
		const renderer = createInteractiveTui({
			tuiMode: "regular",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal,
		});
		let stableUi: TUI;
		const invalidatedModes: TuiMode[] = [];
		const component: Component & { focused: boolean } = {
			focused: false,
			render: () => ["content"],
			invalidate: () => invalidatedModes.push(stableUi.mode),
		};
		renderer.addChild(component);
		renderer.setFocus(component);

		type SwitchContext = {
			runtimeHost: {
				session: {
					settingsManager: {
						getFullscreenCopyOnSelect: () => boolean;
						getFullscreenWheelScrollLines: () => WheelScrollLines;
					};
				};
			};
			renderer: ReturnType<typeof createInteractiveTui>;
			ui: TUI;
			fullscreenLayoutRoot: Component;
			options: { tuiMode?: TuiMode };
			themeController: { rebindTui: () => void };
			extensionTerminalInputSubscriptions: Set<never>;
		};
		const context = Object.assign(Object.create(InteractiveMode.prototype), {
			runtimeHost: {
				session: {
					settingsManager: { getFullscreenCopyOnSelect: () => true, getFullscreenWheelScrollLines: () => "auto" },
				},
			},
			renderer,
			ui: undefined as unknown as TUI,
			fullscreenLayoutRoot: component,
			options: { tuiMode: "regular" as TuiMode },
			themeController: { rebindTui: () => {} },
			extensionTerminalInputSubscriptions: new Set<never>(),
		}) as SwitchContext;
		stableUi = createInteractiveTuiReference(() => context.renderer);
		context.ui = stableUi;
		const { stopInteractiveTui, switchTuiMode } = InteractiveMode.prototype as unknown as {
			stopInteractiveTui(this: SwitchContext, fullscreenExitOutput: FullscreenExitOutput): void;
			switchTuiMode(this: SwitchContext, mode: TuiMode, restoreProgress?: boolean): boolean;
		};

		renderer.start();
		await terminal.waitForRender();
		expect(switchTuiMode.call(context, "fullscreen", false)).toBe(true);
		await terminal.waitForRender();

		expect(stableUi.mode).toBe("fullscreen");
		expect(context.renderer.children).toEqual([component]);
		expect(context.renderer.getFocusedComponent()).toBe(component);
		expect(component.focused).toBe(true);
		expect(invalidatedModes).toEqual(["fullscreen"]);
		expect([terminal.startCount, terminal.stopCount]).toEqual([2, 1]);

		stopInteractiveTui.call(context, "resume-hint");

		expect(stableUi.mode).toBe("fullscreen");
		expect([terminal.startCount, terminal.stopCount]).toEqual([2, 2]);
	});
});

describe("InteractiveMode right-click paste", () => {
	it("feeds clipboard text to the focused component as a bracketed paste", async () => {
		clipboardMocks.readClipboardText.mockResolvedValue("clipboard text");
		const handleInput = vi.fn<(data: string) => void>();
		const target = { render: () => [], invalidate: () => {}, handleInput } satisfies Component;
		const requestRender = vi.fn();
		const context = {
			renderer: { getFocusedComponent: () => target },
			ui: { requestRender },
		};
		const prototype = InteractiveMode.prototype as unknown as {
			handleRightClickPaste(this: typeof context): Promise<void>;
		};

		await prototype.handleRightClickPaste.call(context);

		expect(handleInput).toHaveBeenCalledWith("\x1b[200~clipboard text\x1b[201~");
		expect(requestRender).toHaveBeenCalledOnce();
	});
});

type CopyCommandContext = {
	session: { getLastAssistantText: () => string | undefined };
	ui: ReturnType<typeof createInteractiveTui>;
	showStatus: (message: string) => void;
	showError: (message: string) => void;
};

type CopyCommandOptions = { flashConfirmation?: boolean; preferSelection?: boolean };

type CopyCommandPrototype = {
	handleCopyCommand(this: CopyCommandContext, options?: CopyCommandOptions): Promise<void>;
};

const copyCommandPrototype = InteractiveMode.prototype as unknown as CopyCommandPrototype;

describe("InteractiveMode copy confirmation", () => {
	beforeEach(() => {
		clipboardMocks.copyToClipboard.mockReset();
		clipboardMocks.copyToClipboard.mockResolvedValue(undefined);
	});

	it("copies an active fullscreen selection when copy-on-select is disabled", async () => {
		const terminal = new RecordingTerminal(40, 4);
		const ui = createInteractiveTui({
			tuiMode: "fullscreen",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal,
			fullscreenCopyOnSelect: false,
		});
		const getLastAssistantText = vi.fn(() => "assistant response");
		const showStatus = vi.fn();
		const showError = vi.fn();
		const context: CopyCommandContext = {
			session: { getLastAssistantText },
			ui,
			showStatus,
			showError,
		};
		ui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));

		ui.start();
		try {
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<32;4;2M");
			terminal.sendInput("\x1b[<0;4;2m");
			await terminal.waitForRender();
			clipboardMocks.copyToClipboard.mockClear();

			await copyCommandPrototype.handleCopyCommand.call(context, { flashConfirmation: true, preferSelection: true });
			await terminal.waitForRender();

			expect(clipboardMocks.copyToClipboard).toHaveBeenCalledOnce();
			expect(clipboardMocks.copyToClipboard).toHaveBeenCalledWith("alpha\nbeta");
			expect(getLastAssistantText).not.toHaveBeenCalled();
			expect(showStatus).not.toHaveBeenCalled();
			expect(showError).not.toHaveBeenCalled();
			expect(terminal.getViewport().some((line) => line.includes("Copied!"))).toBe(true);
		} finally {
			ui.stop();
		}
	});

	it("copies the last assistant message with an active fullscreen selection when copy-on-select is enabled", async () => {
		const terminal = new RecordingTerminal(40, 4);
		const ui = createInteractiveTui({
			tuiMode: "fullscreen",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal,
		});
		const getLastAssistantText = vi.fn(() => "assistant response");
		const showStatus = vi.fn();
		const showError = vi.fn();
		const context: CopyCommandContext = {
			session: { getLastAssistantText },
			ui,
			showStatus,
			showError,
		};
		ui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));

		ui.start();
		try {
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<32;4;2M");
			terminal.sendInput("\x1b[<0;4;2m");
			await terminal.waitForRender();
			clipboardMocks.copyToClipboard.mockClear();

			await copyCommandPrototype.handleCopyCommand.call(context, { flashConfirmation: true, preferSelection: true });
			await terminal.waitForRender();

			expect(clipboardMocks.copyToClipboard).toHaveBeenCalledOnce();
			expect(clipboardMocks.copyToClipboard).toHaveBeenCalledWith("assistant response");
			expect(getLastAssistantText).toHaveBeenCalledOnce();
			expect(showStatus).not.toHaveBeenCalled();
			expect(showError).not.toHaveBeenCalled();
			expect(terminal.getViewport().some((line) => line.includes("Copied!"))).toBe(true);
		} finally {
			ui.stop();
		}
	});

	it("flashes Copied! for the copy shortcut in fullscreen mode", async () => {
		const terminal = new RecordingTerminal(40, 4);
		const ui = createInteractiveTui({
			tuiMode: "fullscreen",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal,
		});
		const showStatus = vi.fn();
		const showError = vi.fn();
		const context: CopyCommandContext = {
			session: { getLastAssistantText: () => "assistant response" },
			ui,
			showStatus,
			showError,
		};

		ui.start();
		try {
			await terminal.waitForRender();
			await copyCommandPrototype.handleCopyCommand.call(context, { flashConfirmation: true, preferSelection: true });
			await terminal.waitForRender();

			expect(clipboardMocks.copyToClipboard).toHaveBeenCalledWith("assistant response");
			expect(showStatus).not.toHaveBeenCalled();
			expect(showError).not.toHaveBeenCalled();
			expect(terminal.getViewport().some((line) => line.includes("Copied!"))).toBe(true);
		} finally {
			ui.stop();
		}
	});

	it("keeps the status-line confirmation for the copy shortcut in regular mode", async () => {
		const ui = createInteractiveTui({
			tuiMode: "regular",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal: new RecordingTerminal(),
		});
		const showStatus = vi.fn();
		const showError = vi.fn();
		const context: CopyCommandContext = {
			session: { getLastAssistantText: () => "assistant response" },
			ui,
			showStatus,
			showError,
		};

		await copyCommandPrototype.handleCopyCommand.call(context, { flashConfirmation: true, preferSelection: true });

		expect(showStatus).toHaveBeenCalledWith("Copied last agent message to clipboard");
		expect(showError).not.toHaveBeenCalled();
	});
});

type RenderSessionEntriesContext = {
	renderer: ReturnType<typeof createInteractiveTui>;
	renderSessionItems: (items: unknown[]) => void;
};

describe("InteractiveMode transcript rebuild", () => {
	it("drops the fullscreen selection when session entries are re-rendered", async () => {
		// Regression test for #9311: selection coordinates survived session switches.
		const terminal = new RecordingTerminal(40, 4);
		const ui = createInteractiveTui({
			tuiMode: "fullscreen",
			showHardwareCursor: false,
			logDirectory: "/tmp",
			terminal,
			fullscreenCopyOnSelect: false,
		});
		ui.addChild(new Text("alpha\nbeta\ngamma\ndelta", 0, 0));
		const context: RenderSessionEntriesContext = { renderer: ui, renderSessionItems: vi.fn() };
		const { renderSessionEntries } = InteractiveMode.prototype as unknown as {
			renderSessionEntries(this: RenderSessionEntriesContext, entries: unknown[]): void;
		};

		ui.start();
		try {
			await terminal.waitForRender();
			terminal.sendInput("\x1b[<0;1;1M");
			terminal.sendInput("\x1b[<32;4;2M");
			terminal.sendInput("\x1b[<0;4;2m");
			await terminal.waitForRender();
			expect(ui.hasActiveSelection()).toBe(true);

			renderSessionEntries.call(context, []);

			expect(ui.hasActiveSelection()).toBe(false);
		} finally {
			ui.stop();
		}
	});
});

describe("InteractiveMode live retries", () => {
	const failure: AssistantMessage = {
		role: "assistant",
		content: [],
		api: "openai-responses",
		provider: "openai",
		model: "test",
		timestamp: 1,
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "error",
		errorMessage: "Connection error.",
	};

	const base = { parentId: null, timestamp: new Date(1).toISOString() };
	function entry(id: string, message: AssistantMessage): SessionEntry {
		return { ...base, type: "message", id, message };
	}
	function omit(targetId: string): SessionEntry {
		return { ...base, type: "context_edit", id: `omit-${targetId}`, targetId, replacement: null };
	}

	function liveTranscript(workingVisible = false) {
		initTheme("dark");
		const chat = new Container();
		const status = new Container();
		const editor = { onEscape: () => {}, setWorkingStatusIndicator: vi.fn() };
		const session = {
			isStreaming: true,
			retryAttempt: 0,
			abortRetry: vi.fn(),
			sessionManager: { getCwd: () => process.cwd() },
			settingsManager: {
				getShowImages: () => false,
				getImageWidthCells: () => 80,
				getShowTerminalProgress: () => false,
				getShowCacheMissNotices: () => false,
				getCodeBlockIndent: () => "  ",
				getShowLinkUrls: () => false,
			},
		};
		const pendingTools = new Map<string, { updateResult: (result: unknown) => void }>();
		const mode = Object.assign(Object.create(InteractiveMode.prototype), {
			isInitialized: true,
			workingVisible,
			defaultWorkingMessage: "Working",
			runtimeHost: { session },
			chatContainer: chat,
			statusContainer: status,
			defaultEditor: editor,
			editor,
			options: { tuiMode: "regular" },
			ui: { requestRender: vi.fn(), getClearOnShrink: () => false },
			footer: { invalidate: vi.fn() },
			programStatus: { handleEvent: vi.fn() },
			getMarkdownTransformers: () => [],
			pendingTools,
			pendingBashComponents: [],
			getRegisteredToolDefinition: () => undefined,
		}) as {
			handleEvent(event: AgentSessionEvent): Promise<void>;
			createExtensionUIContext(): ExtensionUIContext;
			clearStatusIndicator(): void;
			renderSessionEntries(entries: SessionEntry[]): void;
		};
		const rebuild = (...entries: SessionEntry[]) => {
			chat.clear();
			mode.renderSessionEntries(entries);
			chat.invalidate();
		};
		onTestFinished(() => mode.clearStatusIndicator());
		const send = (event: AgentSessionEvent) => mode.handleEvent(event);
		const transcript = () => stripVTControlCharacters(chat.render(120).join("\n"));
		const fail = async (message = failure, willRetry = true) => {
			await send({ type: "message_start", message });
			expect(transcript()).not.toMatch(/Error:|\/bug/);
			await send({ type: "message_update", message, assistantMessageEvent: { type: "start", partial: message } });
			expect(transcript()).not.toMatch(/Error:|\/bug/);
			await send({ type: "message_end", message });
			chat.invalidate();
			expect(transcript()).not.toMatch(/Error:|\/bug/);
			await send({ type: "agent_end", messages: [message], willRetry });
		};
		const retry = async (errorMessage = "Connection error.") => {
			session.retryAttempt = 1;
			await send({ type: "auto_retry_start", attempt: 1, maxAttempts: 1, delayMs: 3000, errorMessage });
			return status.render(120).join("\n");
		};
		return { mode, send, fail, retry, chat, status, transcript, editor, session, pendingTools, rebuild };
	}

	// #20: a soft wait is part of the existing working label, not a retry or transcript row.
	it("clears temporary waits without losing extension updates or changing Escape", async () => {
		const { mode, send, status, transcript, editor } = liveTranscript(true);
		const ui = mode.createExtensionUIContext();
		const originalEscape = editor.onEscape;
		const label = () => stripVTControlCharacters(status.render(120).join("\n"));
		await send({ type: "turn_start" });
		const indicator = status.children[0];
		expect(label()).toContain("Working");
		await send({ type: "response_waiting", waiting: true });
		expect(label()).toContain("Still waiting for model progress (3 min)");
		expect(transcript()).toBe("");
		expect(editor.onEscape).toBe(originalEscape);
		await send({ type: "response_waiting", waiting: false });
		expect(label()).toContain("Working");
		expect(label()).not.toContain("Still waiting");

		ui.setWorkingMessage("Searching");
		await send({ type: "response_waiting", waiting: true });
		expect(label()).toMatch(/Searching.*Still waiting/);
		ui.setWorkingMessage("Reading results");
		expect(label()).toMatch(/Reading results.*Still waiting/);
		await send({ type: "response_waiting", waiting: false });
		expect(label()).toContain("Reading results");
		expect(label()).not.toContain("Still waiting");
		expect(status.children[0]).toBe(indicator);
		await send({ type: "response_waiting", waiting: true });
		await send({ type: "agent_end", messages: [], willRetry: false });
		expect(status.children).toHaveLength(0);
		await send({ type: "turn_start" });
		expect(label()).toContain("Reading results");
		expect(label()).not.toContain("Still waiting");
	});

	// #20: wait notifications must not show a hidden indicator or take over retry controls.
	it("leaves hidden working status and the retry countdown alone", async () => {
		const { mode, send, status, editor, retry } = liveTranscript();
		const ui = mode.createExtensionUIContext();
		ui.setWorkingVisible(false);
		await send({ type: "turn_start" });
		await send({ type: "response_waiting", waiting: true });
		expect(status.children).toHaveLength(0);
		ui.setWorkingVisible(true);
		expect(status.render(120).join("\n")).toContain("Still waiting");
		await send({ type: "agent_end", messages: [], willRetry: true });
		await retry();
		const retryEscape = editor.onEscape;
		const indicator = status.children[0];
		await send({ type: "response_waiting", waiting: true });
		await send({ type: "response_waiting", waiting: false });
		expect(status.children[0]).toBe(indicator);
		expect(status.render(120).join("\n")).toContain("Retrying");
		expect(editor.onEscape).toBe(retryEscape);
	});

	it("restores raw partial text but only the last failure on exhaustion", () => {
		const { rebuild, transcript } = liveTranscript();
		const partial = entry("first", { ...failure, content: [{ type: "text", text: "partial" }] });
		rebuild(partial, omit("first"), entry("second", failure), omit("second"));
		expect(transcript().trim()).toBe("partial");
		rebuild(partial, omit("first"), entry("second", failure), omit("second"), entry("last", { ...failure }));
		expect(transcript()).toContain("partial");
		expect(transcript().match(/Error: Connection error\./g)).toHaveLength(1);
	});

	// #20: a persisted idle omission remains recognizable without the live watchdog identity.
	it("hides only discarded idle attempts when restoring the transcript", () => {
		const { rebuild, transcript } = liveTranscript();
		const stalled = { ...failure, errorMessage: "Model response stopped: no model progress for 10 minutes." };
		const discarded: SessionEntry = {
			...base,
			type: "context_edit",
			id: "retry",
			targetId: "idle",
			replacement: null,
			retry: "no_response_progress",
		};
		rebuild(entry("idle", stalled), discarded, entry("ok", fauxAssistantMessage("Recovered")));
		expect(transcript()).toContain("Recovered");
		expect(transcript()).not.toContain("Model response stopped");
		rebuild(entry("idle", stalled), discarded, entry("last", { ...stalled }));
		expect(transcript().match(/Model response stopped/g)).toHaveLength(1);
		rebuild(entry("idle", stalled), omit("idle"));
		expect(transcript()).toContain("Model response stopped");
	});

	it("ignores unrelated edits and honors the latest replacement without projecting its content", () => {
		const { rebuild, transcript } = liveTranscript();
		rebuild(
			entry("raw", { ...failure, content: [{ type: "text", text: "original" }] }),
			omit("raw"),
			{ ...base, type: "context_edit", id: "restore", targetId: "raw", replacement: { content: "edited" } },
			entry("fatal", { ...failure, errorMessage: "Invalid credentials" }),
			omit("fatal"),
			entry("tool", { ...failure, content: [{ type: "toolCall", id: "tool", name: "read", arguments: {} }] }),
			omit("tool"),
		);
		expect(transcript()).toContain("original");
		expect(transcript()).not.toContain("edited");
		expect(transcript()).toContain("Error: Invalid credentials");
		expect(transcript().match(/Connection error\./g)).toHaveLength(2);
	});

	it.each([true, false])("keeps the visible failure pending across rebuild (retry: %s)", async (willRetry) => {
		const { send, rebuild, transcript, retry, chat } = liveTranscript();
		await send({ type: "message_start", message: failure });
		await send({ type: "message_end", message: failure });
		const component = chat.children[0];
		rebuild(entry("pending", failure));
		expect(chat.children[0]).toBe(component);
		expect(transcript()).not.toContain("Error:");
		await send({ type: "agent_end", messages: [failure], willRetry });
		if (willRetry) {
			await retry();
			expect(chat.children).toHaveLength(0);
		} else {
			expect(transcript()).toContain("Error: Connection error.");
		}
	});

	it("reports both terminal failures when a second assistant starts before agent_end", async () => {
		const { send, transcript } = liveTranscript();
		const second = { ...failure, errorMessage: "Invalid credentials" };
		for (const message of [failure, second]) {
			await send({ type: "message_start", message });
			await send({ type: "message_end", message });
		}
		expect(transcript()).toContain("Error: Connection error.");
		expect(transcript()).not.toContain("Invalid credentials");
		await send({ type: "agent_end", messages: [failure, second], willRetry: false });
		expect(transcript()).toContain("Error: Invalid credentials");
		expect(transcript().match(/Error:/g)).toHaveLength(2);
	});

	it.each(["Retry cancelled", "Other failure"])("keeps a permanent error alongside %s", async (finalError) => {
		const { send, fail, retry, transcript } = liveTranscript();
		await fail();
		await retry();
		await send({ type: "agent_start" });
		await fail({ ...failure, errorMessage: "Invalid credentials" }, false);
		await send({ type: "auto_retry_end", success: false, attempt: 1, finalError });
		await send({ type: "agent_settled", aborted: true });
		expect(transcript()).toContain("Error: Invalid credentials");
		expect(transcript()).toContain(`Retry failed after 1 attempts: ${finalError}`);
		expect(transcript().match(/Error:/g)).toHaveLength(2);
	});

	// #20: a stalled generation can leave tool previews that never reached execution.
	it.each(["recover", "cancel", "untagged"])("handles stalled tool previews on %s", async (outcome) => {
		vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
		onTestFinished(() => {
			vi.useRealTimers();
		});
		const { send, retry, transcript, editor, session, status, pendingTools } = liveTranscript();
		const originalEscape = editor.onEscape;
		await send({ type: "tool_execution_start", toolCallId: "prior", toolName: "save", args: {} });
		await send({
			type: "tool_execution_end",
			toolCallId: "prior",
			toolName: "save",
			result: { content: [{ type: "text", text: "saved once" }] },
			isError: false,
		});
		const before = transcript();
		expect(before).toContain("saved once");

		const source = createAssistantMessageEventStream();
		const response = watchModelResponse(fauxProvider().getModel(), undefined, () => source);
		const partial = fauxAssistantMessage([fauxToolCall("previewA", {}), fauxToolCall("previewB", {})]);
		const start = { type: "start", partial } as const;
		source.push(start);
		await send({ type: "message_start", message: partial });
		await send({ type: "message_update", message: partial, assistantMessageEvent: start });
		expect(transcript()).toMatch(/previewA[\s\S]*previewB/);
		await vi.advanceTimersByTimeAsync(600_000);
		const stopped = await response.result();
		// An identical provider error without the watchdog identity must still fail the rows.
		const message = outcome === "untagged" ? { ...stopped } : stopped;
		await send({ type: "message_end", message });
		expect(pendingTools.size).toBe(0);
		if (outcome === "untagged") {
			expect(transcript()).toMatch(/previewA[\s\S]*Model response stopped[\s\S]*previewB/);
			return;
		}
		expect(transcript()).toBe(before);
		await send({ type: "agent_end", messages: [message], willRetry: true });
		const stop = responseStopFor(stopped);
		if (!stop) throw new Error("Missing watchdog stop");
		const countdown = await retry(describeResponseStop(stop));
		expect(countdown).toMatch(/Retrying \(1\/1\) in 3s.*to cancel/);
		expect(countdown).not.toMatch(/Error:|new prompt/);
		vi.advanceTimersByTime(1000);
		expect(status.render(120).join("\n")).toContain("in 2s");
		expect(transcript()).toBe(before);
		if (outcome === "cancel") {
			editor.onEscape();
			expect(session.abortRetry).toHaveBeenCalledOnce();
			await send({ type: "auto_retry_end", success: false, attempt: 1, finalError: "Retry cancelled" });
			expect(transcript()).toContain("Retry cancelled");
		} else {
			await send({ type: "agent_start" });
			await send({ type: "turn_start" });
			const success = fauxAssistantMessage("recovered");
			await send({ type: "message_start", message: success });
			await send({ type: "message_end", message: success });
			await send({ type: "auto_retry_end", success: true, attempt: 1 });
			expect(transcript()).toMatch(/saved once[\s\S]*recovered/);
			expect(transcript()).not.toContain("Error:");
		}
		expect(editor.onEscape).toBe(originalEscape);
		expect(status.render(120)).toEqual([]);
		expect(transcript()).not.toMatch(/preview|new prompt|Model response stopped/);
	});

	it("keeps partial text but never flashes or restores a recovered failure", async () => {
		const { send, fail, retry, chat, status, transcript } = liveTranscript();
		const message: AssistantMessage = { ...failure, content: [{ type: "text", text: "partial" }] };
		await fail(Object.freeze(message));
		expect(transcript()).toContain("partial");
		expect(transcript()).not.toContain("Error:");
		expect(await retry()).toMatch(/Connection interrupted.*Retrying \(1\/1\) in 3s.*to cancel/);
		chat.invalidate();
		expect(transcript()).not.toMatch(/Error:|Connection error/);
		await send({ type: "agent_start" });
		await send({ type: "turn_start" });
		const success: AssistantMessage = {
			...failure,
			stopReason: "stop",
			errorMessage: undefined,
			content: [{ type: "text", text: "recovered" }],
		};
		await send({ type: "message_start", message: success });
		await send({ type: "message_end", message: success });
		await send({ type: "auto_retry_end", success: true, attempt: 1 });
		await send({ type: "agent_end", messages: [success], willRetry: false });
		await send({ type: "agent_settled", aborted: false });
		chat.invalidate();
		expect(transcript()).toMatch(/partial[\s\S]*recovered/);
		expect(transcript()).not.toMatch(/Error:|Connection error|\/bug/);
		expect(status.render(120)).toEqual([]);
	});

	it("shows only the final retry failure on exhaustion", async () => {
		const { send, fail, retry, chat, transcript } = liveTranscript();
		await fail();
		await retry();
		expect(chat.children).toHaveLength(0);
		await send({ type: "agent_start" });
		await fail(failure, false);
		expect(transcript()).toBe("");
		await send({ type: "auto_retry_end", success: false, attempt: 1, finalError: failure.errorMessage });
		await send({ type: "agent_settled", aborted: false });
		chat.invalidate();
		expect(transcript().trim()).toBe("Error: Retry failed after 1 attempts: Connection error.");
	});

	it.each(["Connection error.", "Invalid credentials"])("shows a non-retried %s once", async (errorMessage) => {
		const { send, fail, transcript } = liveTranscript();
		await fail({ ...failure, errorMessage }, false);
		expect(transcript()).toContain(`Error: ${errorMessage}`);
		await send({ type: "agent_settled", aborted: false });
		expect(transcript().match(/Error:/g)).toHaveLength(1);
	});

	it("still reports aborts immediately", async () => {
		const { send, transcript } = liveTranscript();
		const message: AssistantMessage = { ...failure, stopReason: "aborted", errorMessage: undefined };
		await send({ type: "message_start", message });
		await send({ type: "message_end", message });
		expect(transcript()).toContain("Operation aborted");
	});

	it("leaves tool call failures with the tool renderer", async () => {
		const { send, pendingTools, transcript } = liveTranscript();
		const updateResult = vi.fn();
		pendingTools.set("tool", { updateResult });
		const message: AssistantMessage = {
			...failure,
			content: [{ type: "toolCall", id: "tool", name: "read", arguments: {} }],
		};
		await send({ type: "message_start", message });
		await send({ type: "message_end", message });
		expect(updateResult).toHaveBeenCalledWith({
			content: [{ type: "text", text: "Connection error." }],
			isError: true,
		});
		await send({ type: "agent_settled", aborted: false });
		expect(transcript()).not.toContain("Error:");
	});

	it("flushes an announced retry that never starts", async () => {
		const { send, fail, transcript } = liveTranscript();
		await fail();
		await send({ type: "agent_settled", aborted: false });
		expect(transcript()).toContain("Error: Connection error.");
	});

	it("keeps unrelated retries generic and reports cancellation", async () => {
		const { send, fail, retry, transcript, editor, session } = liveTranscript();
		const originalEscape = editor.onEscape;
		await fail({ ...failure, errorMessage: "Rate limited" });
		expect(await retry("Rate limited")).not.toContain("Connection interrupted");
		editor.onEscape();
		expect(session.abortRetry).toHaveBeenCalledOnce();
		await send({ type: "auto_retry_end", success: false, attempt: 1, finalError: "Retry cancelled" });
		await send({ type: "agent_settled", aborted: true });
		expect(editor.onEscape).toBe(originalEscape);
		expect(transcript()).toContain("Retry cancelled");
		expect(transcript()).not.toContain("Rate limited");
	});
});

type StatusEditor = {
	embedWorkingStatus: boolean;
	setWorkingStatusIndicator: (indicator: StatusIndicator | undefined) => void;
};

type ClearStatusContext = {
	activeStatusIndicator: { kind: StatusIndicatorKind; dispose: () => void } | undefined;
	activeWorkingIndicatorEmbedded: boolean;
	statusContainer: Container;
	defaultEditor: StatusEditor;
	editor: Partial<StatusEditor>;
	options: { tuiMode?: TuiMode };
	ui: { getClearOnShrink: () => boolean };
	idleStatus: Component;
	setEditorWorkingStatusIndicator(indicator: StatusIndicator | undefined): boolean;
};

type InteractiveModePrototype = {
	showStatusIndicator(this: ClearStatusContext, indicator: StatusIndicator): void;
	clearStatusIndicator(this: ClearStatusContext, kind?: StatusIndicatorKind): void;
	setEditorWorkingStatusIndicator(this: ClearStatusContext, indicator: StatusIndicator | undefined): boolean;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrototype;

describe("clear-on-shrink status spacing", () => {
	it.each([true, false])("routes every status through the editor opt-in (%s)", (embedWorkingStatus) => {
		initTheme("dark");
		const tui = { requestRender: vi.fn() } as unknown as TUI;
		const editor: StatusEditor = { embedWorkingStatus, setWorkingStatusIndicator: vi.fn() };
		const context: ClearStatusContext = {
			activeStatusIndicator: undefined,
			activeWorkingIndicatorEmbedded: false,
			statusContainer: new Container(),
			defaultEditor: { embedWorkingStatus: true, setWorkingStatusIndicator: vi.fn() },
			editor,
			options: { tuiMode: "regular" },
			ui: { getClearOnShrink: () => true },
			idleStatus: new Text("", 0, 0),
			setEditorWorkingStatusIndicator: interactiveModePrototype.setEditorWorkingStatusIndicator,
		};
		const indicators = [
			new WorkingStatusIndicator(tui, "Working"),
			new CompactionStatusIndicator(tui, "manual"),
			new CompactionStatusIndicator(tui, "threshold"),
			new CompactionStatusIndicator(tui, "overflow"),
			new BranchSummaryStatusIndicator(tui),
			new RetryStatusIndicator(tui, 1, 3, 1000),
		];
		try {
			for (const indicator of indicators) {
				interactiveModePrototype.showStatusIndicator.call(context, indicator);
				expect(context.activeStatusIndicator).toBe(indicator);
				expect(context.activeWorkingIndicatorEmbedded).toBe(embedWorkingStatus);
				if (embedWorkingStatus) {
					expect(editor.setWorkingStatusIndicator).toHaveBeenLastCalledWith(indicator);
					expect(context.statusContainer.children).toHaveLength(0);
				} else {
					expect(context.statusContainer.children).toEqual([indicator]);
				}
			}
		} finally {
			for (const indicator of indicators) indicator.dispose();
		}
	});

	it.each<StatusIndicatorKind>(["working", "compaction", "branchSummary", "retry"])(
		"does not reserve separate status height for an embedded %s indicator",
		(kind) => {
			const dispose = vi.fn();
			const editor: StatusEditor = { embedWorkingStatus: true, setWorkingStatusIndicator: vi.fn() };
			const context: ClearStatusContext = {
				activeStatusIndicator: { kind, dispose },
				activeWorkingIndicatorEmbedded: true,
				statusContainer: new Container(),
				defaultEditor: editor,
				editor,
				options: { tuiMode: "regular" },
				ui: { getClearOnShrink: () => true },
				idleStatus: new Text("", 0, 0),
				setEditorWorkingStatusIndicator: interactiveModePrototype.setEditorWorkingStatusIndicator,
			};

			interactiveModePrototype.clearStatusIndicator.call(context);

			expect(dispose).toHaveBeenCalledOnce();
			expect(editor.setWorkingStatusIndicator).toHaveBeenCalledWith(undefined);
			expect(context.statusContainer.children).toHaveLength(0);
		},
	);

	it("uses the standalone row for a custom editor that has not opted in", () => {
		for (const [tuiMode, expectedChildren] of [
			["regular", 1],
			["fullscreen", 0],
		] as const) {
			const defaultEditor: StatusEditor = { embedWorkingStatus: true, setWorkingStatusIndicator: vi.fn() };
			const customEditor = { embedWorkingStatus: false, setWorkingStatusIndicator: vi.fn() };
			const context: ClearStatusContext = {
				activeStatusIndicator: { kind: "working", dispose: vi.fn() },
				activeWorkingIndicatorEmbedded: false,
				statusContainer: new Container(),
				defaultEditor,
				editor: customEditor,
				options: { tuiMode },
				ui: { getClearOnShrink: () => true },
				idleStatus: new Text("", 0, 0),
				setEditorWorkingStatusIndicator: interactiveModePrototype.setEditorWorkingStatusIndicator,
			};

			interactiveModePrototype.clearStatusIndicator.call(context);

			expect(defaultEditor.setWorkingStatusIndicator).toHaveBeenCalledWith(undefined);
			expect(customEditor.setWorkingStatusIndicator).not.toHaveBeenCalled();
			expect(context.statusContainer.children).toHaveLength(expectedChildren);
		}
	});
});
