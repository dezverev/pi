import { describe, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

type SubmitContext = {
	defaultEditor: { onSubmit?: (text: string) => void };
	editor: {
		addToHistory?: (text: string) => void;
		setText: (text: string) => void;
	};
	session: {
		isCompacting: boolean;
		isStreaming: boolean;
		isBashRunning: boolean;
		prompt: (text: string, options?: unknown) => Promise<void>;
	};
	flushPendingBashComponents: () => void;
	onInputCallback?: (text: string) => void;
	pendingUserInputs: string[];
};

type InputContext = {
	onInputCallback?: (text: string) => void;
	pendingUserInputs: string[];
};

type StartupSubmitContext = {
	editor: { setText: (text: string) => void };
	showStatus: (message: string) => void;
};

type InteractiveModePrivate = {
	handleStartupSubmit(this: StartupSubmitContext, text: string): void;
	setupEditorSubmitHandler(this: SubmitContext): void;
	getUserInput(this: InputContext): Promise<string>;
};

const interactiveModePrototype = InteractiveMode.prototype as unknown as InteractiveModePrivate;

const controls = InteractiveMode.prototype as unknown as {
	rejectBusySubmission(text: string): boolean;
	handleFollowUp(this: SubmitContext): Promise<void>;
};

function createSubmitContext(): SubmitContext {
	return {
		defaultEditor: {},
		editor: {
			addToHistory: vi.fn(),
			setText: vi.fn(),
		},
		session: {
			isCompacting: false,
			isStreaming: false,
			isBashRunning: false,
			prompt: vi.fn(async () => {}),
		},
		flushPendingBashComponents: vi.fn(),
		pendingUserInputs: [],
	};
}

describe("InteractiveMode startup input", () => {
	it("opens task commands locally even when streaming, compacting or manually busy", async () => {
		const context = Object.assign(createSubmitContext(), { openTasks: vi.fn() });
		Object.assign(context.session, {
			isStreaming: true,
			isCompacting: true,
			isManualSidetaskRunning: true,
			classifySubagentCommand: () => "tasks",
		});
		Object.assign(context.editor, { getText: () => "/tasks cancel id" });
		interactiveModePrototype.setupEditorSubmitHandler.call(context);
		await context.defaultEditor.onSubmit?.(" /tasks id ");
		await controls.handleFollowUp.call(context);
		expect(context.openTasks.mock.calls).toEqual([["/tasks id"], ["/tasks cancel id"]]);
		expect(context.session.prompt).not.toHaveBeenCalled();
		expect(context.editor.addToHistory).not.toHaveBeenCalled();
		expect(context.pendingUserInputs).toEqual([]);
	});
	it("submits status directly instead of steering a manual task", async () => {
		const context = Object.assign(createSubmitContext(), {
			showError: vi.fn(),
			rejectBusySubmission: controls.rejectBusySubmission,
		});
		Object.assign(context.session, {
			isStreaming: true,
			isManualSidetaskRunning: true,
			classifySubagentCommand: () => "sidetask",
		});
		interactiveModePrototype.setupEditorSubmitHandler.call(context);
		await context.defaultEditor.onSubmit?.("/sidetask status");
		await context.defaultEditor.onSubmit?.("/sidetask off");
		expect(context.session.prompt).toHaveBeenCalledExactlyOnceWith("/sidetask status");
		expect(context.showError).toHaveBeenCalledOnce();
	});
	it("refuses both compaction queue paths before history or expansion", async () => {
		const context = Object.assign(createSubmitContext(), {
			showError: vi.fn(),
			rejectBusySubmission: controls.rejectBusySubmission,
		});
		Object.assign(context.session, { isCompacting: true, classifySubagentCommand: () => "sidetask" });
		Object.assign(context.editor, { getText: () => "/sidetask run task" });
		interactiveModePrototype.setupEditorSubmitHandler.call(context);
		await context.defaultEditor.onSubmit?.("/sidetask run task");
		await controls.handleFollowUp.call(context);
		expect(context.showError).toHaveBeenCalledTimes(2);
		expect(context.session.prompt).not.toHaveBeenCalled();
		expect(context.editor.addToHistory).not.toHaveBeenCalled();
	});
	it("restores a prompt submitted while managed-tool setup is running", () => {
		const context: StartupSubmitContext = {
			editor: { setText: vi.fn() },
			showStatus: vi.fn(),
		};

		interactiveModePrototype.handleStartupSubmit.call(context, "early prompt");

		expect(context.editor.setText).toHaveBeenCalledWith("early prompt");
		expect(context.showStatus).toHaveBeenCalledWith("Startup is still in progress");
	});

	it("queues a normal prompt submitted before the input callback is installed", async () => {
		const context = createSubmitContext();
		interactiveModePrototype.setupEditorSubmitHandler.call(context);

		await context.defaultEditor.onSubmit?.(" early prompt ");

		expect(context.pendingUserInputs).toEqual(["early prompt"]);
		expect(context.flushPendingBashComponents).toHaveBeenCalledTimes(1);
		expect(context.editor.addToHistory).toHaveBeenCalledWith("early prompt");
	});

	it("returns queued startup input before installing a new input callback", async () => {
		const context: InputContext = {
			pendingUserInputs: ["queued prompt"],
		};

		await expect(interactiveModePrototype.getUserInput.call(context)).resolves.toBe("queued prompt");
		expect(context.onInputCallback).toBeUndefined();
		expect(context.pendingUserInputs).toEqual([]);
	});
});
