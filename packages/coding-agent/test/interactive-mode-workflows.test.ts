import { type AutocompleteProvider, TuiMainScreen } from "@earendil-works/pi-tui";
import { expect, onTestFinished, test, vi } from "vitest";
import { defaultEditorTheme } from "../../tui/test/test-themes.ts";
import { VirtualTerminal } from "../../tui/test/virtual-terminal.ts";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import { CustomEditor } from "../src/modes/interactive/components/custom-editor.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { createHarness, createTestUiContext } from "./suite/harness.ts";

const command = "/fanout engine,perf -- compare";
const controls = InteractiveMode.prototype as unknown as {
	createBaseAutocompleteProvider(): AutocompleteProvider;
	setupAutocompleteProvider(): void;
	setupEditorSubmitHandler(): void;
	submitWorkflow(text: string): Promise<void>;
	rejectBusySubmission(text: string): boolean;
	openTasks(text: string): void;
	handleFollowUp(): Promise<void>;
	submitInitialInput(text: string): Promise<void>;
	submitPendingInput(text: string): Promise<void>;
	restoreQueuedMessagesToEditor(): number;
	flushCompactionQueue(options: { willRetry: boolean }): Promise<void>;
};

function setup() {
	let draft = command;
	const session = {
		isStreaming: false,
		isCompacting: false,
		isBashRunning: false,
		isManualWorkflowRunning: false,
		isManualSidetaskRunning: false,
		effectiveSubagentExecution: { mode: "managed", tasks: { backgroundExecution: false, nativeWrap: true } },
		prompt: vi.fn(async (_text: string) => {}),
		cancelSubagentTask: vi.fn((id: string) => ({ id, state: "cancelled" })),
		classifySubagentCommand(text: string): string | undefined {
			if (this.isManualWorkflowRunning && text.startsWith("/tasks")) return "tasks";
			if (/^\s*\/(fanout|asset-review|session-wrap)(?:\s|$)/u.test(text)) return "workflow";
		},
		promptTemplates: [{ name: "closeout-audit", description: "owner" }],
		extensionRunner: { getCommand: () => undefined, getRegisteredCommands: () => [] },
	};
	const context = {
		session,
		settingsManager: { getEnableSkillCommands: () => false },
		skillCommands: new Map<string, string>(),
		sessionManager: { getCwd: () => process.cwd() },
		prefixAutocompleteDescription: (text: string) => text,
		defaultEditor: {} as { onSubmit: (text: string) => Promise<void> },
		editor: {
			getText: () => draft,
			setText: (text: string) => {
				draft = text;
			},
			addToHistory: vi.fn(),
		},
		showError: vi.fn(),
		showStatus: vi.fn(),
		showExtensionCustom: vi.fn(async () => {}),
		pendingUserInputs: [] as string[],
		compactionQueuedMessages: [] as { text: string; mode: string }[],
		updatePendingMessagesDisplay: vi.fn(),
		setupAutocompleteProvider: vi.fn(() => session.isManualWorkflowRunning),
		submitWorkflow: controls.submitWorkflow,
		rejectBusySubmission: controls.rejectBusySubmission,
		openTasks: controls.openTasks,
	};
	controls.setupEditorSubmitHandler.call(context);
	return context;
}

test("completion hints defer to current owners", async () => {
	const provider = controls.createBaseAutocompleteProvider.call(setup());
	const result = await provider.getSuggestions(["/"], 0, 1, { signal: new AbortController().signal });
	const items = result!.items;
	expect(items.map(({ value }) => value)).toEqual(
		expect.arrayContaining(["fanout", "asset-review", "session-wrap", "learning"]),
	);
	expect(items.find(({ value }) => value === "session-wrap")?.description).toContain("native");
	expect(items.filter(({ value }) => value === "closeout-audit")).toEqual([
		expect.objectContaining({ description: "owner" }),
	]);
});

test.each(["Enter", "followUp"])("%s runs directly only when idle and retains refused drafts", async (key) => {
	const ctx = setup();
	const submit = () => (key === "Enter" ? ctx.defaultEditor.onSubmit(command) : controls.handleFollowUp.call(ctx));
	for (const state of ["isStreaming", "isCompacting", "isBashRunning", "isManualSidetaskRunning"] as const) {
		ctx.session[state] = true;
		await submit();
		expect(ctx.editor.getText()).toBe(command);
		ctx.session[state] = false;
	}
	expect(ctx.session.prompt).not.toHaveBeenCalled();
	ctx.session.prompt.mockRejectedValueOnce(new Error("Session busy"));
	await submit();
	expect(ctx.editor.getText()).toBe(command);
	await submit();
	expect(ctx.editor.getText()).toBe("");
	expect(ctx.session.prompt.mock.calls).toEqual([[command], [command]]);
	expect(ctx.pendingUserInputs).toEqual([]);
	expect(ctx.compactionQueuedMessages).toEqual([]);
	expect(ctx.editor.addToHistory).not.toHaveBeenCalled();
});

test.each([true, false])("startup and replay cannot start workflows (retry %s)", async (willRetry) => {
	const ctx = setup();
	await controls.submitInitialInput.call(ctx, "/session-wrap sprint notes");
	await controls.submitPendingInput.call(ctx, command);
	await controls.flushCompactionQueue.call(ctx, { willRetry });
	expect(ctx.session.prompt).not.toHaveBeenCalled();
	expect(ctx.showError).toHaveBeenCalledTimes(3);
	expect(ctx.compactionQueuedMessages).toEqual([{ text: command, mode: "steer" }]);
});

test("private arguments never reach autocomplete wrappers, even on explicit Tab", async () => {
	const editor = new CustomEditor(
		new TuiMainScreen(new VirtualTerminal()),
		defaultEditorTheme,
		new KeybindingsManager(),
	);
	const lookup = vi.fn(async () => null);
	const trigger = vi.fn(() => true);
	const apply = vi.fn();
	const ctx = {
		...setup(),
		editor,
		defaultEditor: editor,
		createBaseAutocompleteProvider: controls.createBaseAutocompleteProvider,
		autocompleteProviderWrappers: [
			() => ({ getSuggestions: lookup, shouldTriggerFileCompletion: trigger, applyCompletion: apply }),
		],
		autocompleteProvider: undefined as AutocompleteProvider | undefined,
	};
	controls.setupAutocompleteProvider.call(ctx);
	for (const char of "/learning capture asset scale | @last") editor.handleInput(char);
	const lines = [editor.getText()];
	const provider = ctx.autocompleteProvider!;
	const col = lines[0].length;
	expect(
		await provider.getSuggestions(lines, 0, col, { signal: new AbortController().signal, force: true }),
	).toBeNull();
	expect(provider.shouldTriggerFileCompletion?.(lines, 0, col)).toBe(false);
	provider.applyCompletion(lines, 0, col, { value: "test", label: "test" }, "@");
	expect(JSON.stringify(lookup.mock.calls)).not.toContain("asset scale");
	expect(JSON.stringify(trigger.mock.calls)).not.toContain("asset scale");
	expect(apply).not.toHaveBeenCalled();
	await provider.getSuggestions(["ordinary"], 0, 8, { signal: new AbortController().signal });
	expect(lookup).toHaveBeenCalled();
});

test.each([false, true])("private drafts cannot be undone after submission (busy: %s)", async (busy) => {
	const keybindings = new KeybindingsManager();
	const editor = new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, keybindings);
	const ctx = { ...setup(), keybindings, defaultEditor: editor, editor };
	controls.setupEditorSubmitHandler.call(ctx);
	ctx.session.isStreaming = busy;
	const undo = "\x1b[45;5u"; // Ctrl+-
	editor.setText("ordinary");
	editor.setText("");
	editor.handleInput(undo);
	expect(editor.getText()).toBe("ordinary");
	for (const key of ["Enter", "followUp"]) {
		editor.setText("/learning capture sentinel");
		editor.insertTextAtCursor(" notes");
		if (key === "Enter") editor.handleInput("\r");
		else await controls.handleFollowUp.call(ctx);
		expect(editor.getText()).toBe("");
		editor.handleInput(undo);
		expect(editor.getText()).toBe("");
	}
	expect(ctx.session.prompt).toHaveBeenCalledTimes(busy ? 0 : 2);
	expect(ctx.showError).toHaveBeenCalledTimes(busy ? 2 : 0);
});

test("private submissions never enter built-in history, owners, replay or diagnostics", async () => {
	const handler = vi.fn(async () => {});
	const input = vi.fn(async () => {});
	const run = await createHarness({
		extensionFactories: [
			(pi) => {
				pi.registerCommand("learning", { handler });
				pi.registerCommand("session-wrap", { handler });
				pi.on("input", input);
			},
		],
	});
	onTestFinished(run.cleanup);
	const { session } = run;
	await session.bindExtensions({ mode: "tui", uiContext: createTestUiContext() });
	const keybindings = new KeybindingsManager();
	const editor = new CustomEditor(new TuiMainScreen(new VirtualTerminal()), defaultEditorTheme, keybindings);
	const history = vi.spyOn(editor, "addToHistory");
	const prompt = vi.spyOn(session, "prompt");
	const ctx = { ...setup(), keybindings, session, defaultEditor: editor, editor };
	controls.setupEditorSubmitHandler.call(ctx);
	editor.setText(" /session-wrap sprint sentinel");
	editor.handleInput("\r");
	expect(prompt).not.toHaveBeenCalled();
	for (const text of [
		"/session-wrap sprint sentinel",
		"/learning capture sentinel",
		"\u200b/learning:sentinel",
		"/SESSION-WRAP\u2060sentinel",
	]) {
		editor.setText(text);
		editor.handleInput("\r");
		await vi.waitFor(() => expect(editor.getText()).toBe(""));
		editor.setText(text);
		await controls.handleFollowUp.call(ctx);
		expect(editor.getText()).toBe("");
		await controls.submitInitialInput.call(ctx, text);
		await controls.submitPendingInput.call(ctx, text);
		ctx.compactionQueuedMessages.push({ text, mode: "steer" });
		await controls.flushCompactionQueue.call(ctx, { willRetry: true });
	}
	expect(prompt).toHaveBeenCalledTimes(8);
	editor.setText("/learning capture sentinel");
	expect(controls.restoreQueuedMessagesToEditor.call(ctx)).toBe(0);
	expect(editor.getText()).toBe("/learning capture sentinel");
	expect(ctx.compactionQueuedMessages).toEqual([]);
	expect(ctx.pendingUserInputs).toEqual([]);
	expect(history).not.toHaveBeenCalled();
	expect(input).not.toHaveBeenCalled();
	expect(handler).not.toHaveBeenCalled();
	expect(session.messages).toEqual([]);
	expect(JSON.stringify(ctx.showError.mock.calls)).not.toContain("sentinel");
});

test("active foreground group exposes local task inspection and cancellation without background tools", async () => {
	const ctx = setup();
	const barrier = Promise.withResolvers<void>();
	ctx.session.prompt.mockImplementationOnce(async () => {
		ctx.session.isStreaming = true;
		ctx.session.isManualWorkflowRunning = true;
		ctx.session.isManualSidetaskRunning = true;
		await barrier.promise;
		ctx.session.isStreaming = false;
		ctx.session.isManualWorkflowRunning = false;
		ctx.session.isManualSidetaskRunning = false;
	});
	const run = ctx.defaultEditor.onSubmit(command);
	await ctx.defaultEditor.onSubmit("/tasks job");
	await ctx.defaultEditor.onSubmit("/tasks cancel job");
	await ctx.defaultEditor.onSubmit("later");
	barrier.resolve();
	await run;
	expect(ctx.editor.getText()).toBe("later");
	expect(ctx.session.prompt).toHaveBeenCalledExactlyOnceWith(command);
	expect(ctx.showExtensionCustom).toHaveBeenCalledOnce();
	expect(ctx.session.cancelSubagentTask).toHaveBeenCalledExactlyOnceWith("job");
	expect(ctx.setupAutocompleteProvider.mock.results.map(({ value }) => value)).toEqual([true, false]);
});
