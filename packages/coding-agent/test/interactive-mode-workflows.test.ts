import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { expect, test, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

const command = "/fanout engine,perf -- compare";
const controls = InteractiveMode.prototype as unknown as {
	createBaseAutocompleteProvider(): AutocompleteProvider;
	setupEditorSubmitHandler(): void;
	submitWorkflow(text: string): Promise<void>;
	rejectBusySubmission(text: string): boolean;
	openTasks(text: string): void;
	handleFollowUp(): Promise<void>;
	submitInitialInput(text: string): Promise<void>;
	submitPendingInput(text: string): Promise<void>;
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
		effectiveSubagentExecution: { tasks: { backgroundExecution: false } },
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
	expect(items.map(({ value }) => value)).toEqual(expect.arrayContaining(["fanout", "asset-review", "session-wrap"]));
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
