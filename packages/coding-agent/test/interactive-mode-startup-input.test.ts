import type { ImageContent } from "@earendil-works/pi-ai";
import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { describe, expect, it, vi } from "vitest";
import { BUILTIN_SLASH_COMMANDS } from "../src/core/slash-commands.ts";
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
	createBaseAutocompleteProvider(): AutocompleteProvider;
	submitAgentsCommand(text: string): Promise<void>;
	submitStreamingInput(text: string, behavior: "steer" | "followUp"): Promise<void>;
	submitInitialInput(text: string, images?: ImageContent[]): Promise<void>;
	submitPendingInput(text: string): Promise<void>;
	isExtensionCommand(text: string): boolean;
	queueCompactionMessage(text: string, mode: "steer" | "followUp"): void;
	flushCompactionQueue(options?: { willRetry?: boolean }): Promise<void>;
	rejectBusySubmission(text: string): boolean;
	handleFollowUp(this: SubmitContext): Promise<void>;
	handleCompactContextCommand(text: string): void;
	handleCompactCommand(customInstructions?: string): Promise<void>;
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

describe("InteractiveMode /agents", () => {
	const run = "/agents run global:reader @file";

	function setup(enabled = true) {
		const context = Object.assign(createSubmitContext(), {
			showError: vi.fn(),
			submitAgentsCommand: controls.submitAgentsCommand,
			submitStreamingInput: controls.submitStreamingInput,
			updatePendingMessagesDisplay: vi.fn(),
			ui: { requestRender: vi.fn() },
			compactionQueuedMessages: [] as { text: string; mode: "steer" | "followUp" }[],
			rejectBusySubmission: controls.rejectBusySubmission,
			isExtensionCommand: vi.fn((_text: string) => true),
			queueCompactionMessage: vi.fn(),
		});
		Object.assign(context.session, {
			classifySubagentCommand: (text: string) => (enabled && /^\/agents(?:\s|$)/u.test(text) ? "agents" : undefined),
		});
		interactiveModePrototype.setupEditorSubmitHandler.call(context);
		return context;
	}

	it("rebuilds one native declaration with argument help and restores dormant commands", async () => {
		let enabled = false;
		const context = {
			session: {
				classifySubagentCommand: (text: string) => (enabled && text === "/agents" ? "agents" : undefined),
				getCustomAgentShortcuts: () => [],
				promptTemplates: [{ name: "agents", description: "template" }],
				extensionRunner: {
					getCommand: () => undefined,
					getRegisteredCommands: () => [{ name: "alias", invocationName: "agents", description: "extension" }],
				},
			},
			prefixAutocompleteDescription: (description: string) => description,
			settingsManager: { getEnableSkillCommands: () => false },
			skillCommands: new Map<string, string>(),
			sessionManager: { getCwd: () => process.cwd() },
			fdPath: null,
		};
		const suggestions = async () => {
			const provider = controls.createBaseAutocompleteProvider.call(context);
			const result = await provider.getSuggestions(["/agents"], 0, 7, { signal: new AbortController().signal });
			return result?.items.filter((item) => item.value === "agents").map((item) => item.description);
		};
		expect(await suggestions()).toEqual(["template", "extension"]);
		enabled = true;
		expect(await suggestions()).toEqual([expect.stringMatching(/show .*run .*model .*thinking .*reset /)]);
		enabled = false;
		expect(await suggestions()).toEqual(["template", "extension"]);
	});

	it.each(["Enter", "followUp"])("dispatches directly and never queues via %s", async (key) => {
		const context = setup();
		const submit = async (text: string) => {
			Object.assign(context.editor, { getText: () => ` ${text} ` });
			if (key === "Enter") await context.defaultEditor.onSubmit?.(` ${text} `);
			else await controls.handleFollowUp.call(context);
		};
		await submit(run);
		expect(context.session.prompt).toHaveBeenCalledExactlyOnceWith(run);
		for (const state of ["isCompacting", "isStreaming", "isBashRunning"] as const) {
			context.session[state] = true;
			await submit(run);
			await submit("/agents reset global:reader");
			context.session[state] = false;
		}
		Object.assign(context.session, { isManualSidetaskRunning: true, isStreaming: true });
		await submit(run);
		await submit("/sidetask status");
		await submit("/agents");
		await submit("/agents show global:reader");
		expect(context.showError).toHaveBeenCalledTimes(8);
		expect(vi.mocked(context.session.prompt).mock.calls).toEqual([
			[run],
			["/agents"],
			["/agents show global:reader"],
		]);
		expect(context.editor.addToHistory).not.toHaveBeenCalled();
		expect(context.isExtensionCommand).not.toHaveBeenCalled();
		expect(context.queueCompactionMessage).not.toHaveBeenCalled();
		expect(context.pendingUserInputs).toEqual([]);
	});

	it.each(["steer", "followUp"])("handles rejected %s expansion and accepts the next input", async (behavior) => {
		const context = setup();
		context.session.isStreaming = true;
		vi.mocked(context.session.prompt).mockRejectedValueOnce(new Error("Cannot queue or expand /agents"));
		for (const text of ["/alias", "ordinary"]) {
			Object.assign(context.editor, { getText: () => text });
			if (behavior === "steer") await context.defaultEditor.onSubmit?.(text);
			else await controls.handleFollowUp.call(context);
		}
		expect(context.showError).toHaveBeenCalledExactlyOnceWith("Cannot queue or expand /agents");
		expect(context.session.prompt).toHaveBeenCalledWith("/alias", { streamingBehavior: behavior });
		expect(context.session.prompt).toHaveBeenCalledWith("ordinary", { streamingBehavior: behavior });
		expect(context.editor.addToHistory).toHaveBeenCalledWith("/alias");
		expect(context.pendingUserInputs).toEqual([]);
	});

	it("keeps stale pending and compaction input available for dequeue instead of executing it", async () => {
		const context = setup();
		context.compactionQueuedMessages.push({ text: "ordinary", mode: "followUp" });
		await controls.submitPendingInput.call(context, run);
		for (const willRetry of [true, false]) await controls.flushCompactionQueue.call(context, { willRetry });
		expect(context.session.prompt).not.toHaveBeenCalled();
		expect(context.showError).toHaveBeenCalledWith(expect.stringContaining("Dequeue"));
		expect(context.compactionQueuedMessages).toEqual([
			{ text: "ordinary", mode: "followUp" },
			{ text: run, mode: "steer" },
		]);
	});

	it.each([true, false])("stops at a newly native command during compaction drain (retry %s)", async (willRetry) => {
		const context = setup(false);
		const clearQueue = vi.fn();
		Object.assign(context.session, { clearQueue });
		context.isExtensionCommand.mockImplementation((text: string) => text === "/refresh");
		vi.mocked(context.session.prompt).mockImplementationOnce(async () => {
			Object.assign(context.session, {
				classifySubagentCommand: (text: string) => (text === run ? "agents" : undefined),
			});
		});
		context.compactionQueuedMessages.push(
			{ text: "/refresh", mode: "steer" },
			{ text: run, mode: "steer" },
			{ text: "later", mode: "followUp" },
		);
		await controls.flushCompactionQueue.call(context, { willRetry });
		expect(context.session.prompt).toHaveBeenCalledExactlyOnceWith("/refresh");
		expect(clearQueue).not.toHaveBeenCalled();
		expect(context.compactionQueuedMessages).toEqual([
			{ text: run, mode: "steer" },
			{ text: "later", mode: "followUp" },
		]);
	});

	it("surfaces session conflicts without fallback and keeps disabled extension routing", async () => {
		const native = setup();
		vi.mocked(native.session.prompt).mockRejectedValueOnce(new Error("/agents conflicts"));
		await native.defaultEditor.onSubmit?.(run);
		expect(native.showError).toHaveBeenCalledWith("/agents conflicts");
		expect(native.session.prompt).toHaveBeenCalledOnce();
		expect(native.pendingUserInputs).toEqual([]);
		const dormant = setup(false);
		dormant.session.isCompacting = true;
		await dormant.defaultEditor.onSubmit?.(run);
		expect(dormant.isExtensionCommand).toHaveBeenCalledWith(run);
		expect(dormant.session.prompt).toHaveBeenCalledExactlyOnceWith(run);
		expect(dormant.editor.addToHistory).toHaveBeenCalledWith(run);
	});
});

describe("InteractiveMode /compactcontext", () => {
	function setup() {
		const context = Object.assign(createSubmitContext(), {
			handleCompactContextCommand: controls.handleCompactContextCommand,
			handleCompactCommand: controls.handleCompactCommand,
			rejectBusySubmission: controls.rejectBusySubmission,
			clearStatusIndicator: vi.fn(),
			footer: { invalidate: vi.fn() },
			settingsManager: { getCompactionReserveTokens: () => 16384 },
			showStatus: vi.fn(),
			showWarning: vi.fn(),
			showError: vi.fn(),
		});
		const session = Object.assign(context.session, {
			classifySubagentCommand: () => undefined,
			model: { api: "faux", contextWindow: 272000 },
			autoCompactionEnabled: true,
			setCompactContext: vi.fn(),
			compact: vi.fn(),
		});
		interactiveModePrototype.setupEditorSubmitHandler.call(context);
		return { context, session };
	}

	it("registers the built-in command with its argument hint", () => {
		expect(BUILTIN_SLASH_COMMANDS.filter(({ name }) => name === "compactcontext")).toMatchObject([
			{ argumentHint: "<tokens|default>" },
		]);
	});

	it("handles valid and malformed startup commands locally", async () => {
		const { context, session } = setup();
		await controls.submitInitialInput.call(context, "  /compactcontext 500000  ");
		await controls.submitInitialInput.call(context, "/compactcontext default");
		await controls.submitInitialInput.call(context, "/compactcontext 1 2");
		expect(session.setCompactContext.mock.calls).toEqual([[500000], [undefined]]);
		expect(context.showError).toHaveBeenCalledExactlyOnceWith("Usage: /compactcontext <tokens|default>");
		expect(session.prompt).not.toHaveBeenCalled();
		expect(session.compact).not.toHaveBeenCalled();
	});

	it("forwards unrelated startup input with its original whitespace and images", async () => {
		const { context, session } = setup();
		const text = "  /compactcontextual example  ";
		const images: ImageContent[] = [{ type: "image", mimeType: "image/png", data: "AA==" }];
		await controls.submitInitialInput.call(context, text, images);
		expect(session.prompt).toHaveBeenCalledExactlyOnceWith(text, { images });
		expect(session.setCompactContext).not.toHaveBeenCalled();
	});

	it("sets and resets the trigger locally, warning only for longer context", async () => {
		const { context, session } = setup();
		await context.defaultEditor.onSubmit?.("/compactcontext 500000");
		expect(context.showStatus).toHaveBeenCalledWith(expect.stringContaining("500000 tokens"));
		expect(context.showWarning).toHaveBeenCalledWith(expect.stringMatching(/charge more.*reject.*limits/i));
		await context.defaultEditor.onSubmit?.("/compactcontext 255616");
		await context.defaultEditor.onSubmit?.("/compactcontext default");
		expect(session.setCompactContext.mock.calls).toEqual([[500000], [255616], [undefined]]);
		expect(context.showStatus).toHaveBeenLastCalledWith(expect.stringContaining("default"));
		expect(context.showWarning).toHaveBeenCalledOnce();
		expect(session.compact).not.toHaveBeenCalled();
		expect(session.prompt).not.toHaveBeenCalled();
		expect(context.pendingUserInputs).toEqual([]);
	});

	it("reports disabled auto-compaction and keeps busy follow-ups local", async () => {
		const { context, session } = setup();
		session.autoCompactionEnabled = false;
		session.isStreaming = true;
		Object.assign(context.editor, { getText: () => "/compactcontext\t500000" });
		await controls.handleFollowUp.call(context);
		expect(session.setCompactContext).toHaveBeenCalledExactlyOnceWith(500000);
		expect(context.showStatus).toHaveBeenCalledWith(expect.stringMatching(/500000.*disabled/));
		expect(session.prompt).not.toHaveBeenCalled();
		expect(session.compact).not.toHaveBeenCalled();
	});

	it.each(["", "0", "-1", "1.5", "1e3", "0xff", "9007199254740992", "1 2", "default extra", "Default"])(
		"shows usage without changing or forwarding invalid input: %s",
		async (argument) => {
			const { context, session } = setup();
			await context.defaultEditor.onSubmit?.(`/compactcontext ${argument}`);
			expect(context.showError).toHaveBeenCalledExactlyOnceWith("Usage: /compactcontext <tokens|default>");
			expect(session.setCompactContext).not.toHaveBeenCalled();
			expect(session.compact).not.toHaveBeenCalled();
			expect(session.prompt).not.toHaveBeenCalled();
			expect(context.pendingUserInputs).toEqual([]);
		},
	);

	it("surfaces setter errors without confirming or forwarding the command", async () => {
		const { context, session } = setup();
		session.setCompactContext.mockImplementationOnce(() => {
			throw new Error("Unsafe with reserve.");
		});
		await context.defaultEditor.onSubmit?.(`/compactcontext ${Number.MAX_SAFE_INTEGER}`);
		expect(context.showError).toHaveBeenCalledWith(expect.stringMatching(/Unsafe with reserve.*Usage:/));
		Object.assign(session, { model: undefined });
		session.setCompactContext.mockImplementationOnce(() => {
			throw new Error("No model selected.");
		});
		await context.defaultEditor.onSubmit?.("/compactcontext 500000");
		expect(context.showError).toHaveBeenLastCalledWith("No model selected.");
		expect(context.showStatus).not.toHaveBeenCalled();
		expect(context.showWarning).not.toHaveBeenCalled();
		expect(session.prompt).not.toHaveBeenCalled();
		expect(session.compact).not.toHaveBeenCalled();
		expect(context.pendingUserInputs).toEqual([]);
	});

	it("keeps manual compaction and its instructions separate", async () => {
		const { context, session } = setup();
		await context.defaultEditor.onSubmit?.("/compact");
		await context.defaultEditor.onSubmit?.("/compact keep the plan");
		expect(session.compact.mock.calls).toEqual([[undefined], ["keep the plan"]]);
		expect(session.setCompactContext).not.toHaveBeenCalled();
	});
});

describe("InteractiveMode goal controls during compaction", () => {
	function setup() {
		const context = Object.assign(createSubmitContext(), {
			isExtensionCommand: controls.isExtensionCommand,
			rejectBusySubmission: controls.rejectBusySubmission,
			queueCompactionMessage: controls.queueCompactionMessage,
			compactionQueuedMessages: [] as { text: string; mode: "steer" | "followUp" }[],
			updatePendingMessagesDisplay: vi.fn(),
			showStatus: vi.fn(),
			showError: vi.fn(),
		});
		const session = Object.assign(context.session, {
			isCompacting: true,
			classifySubagentCommand: () => undefined,
			extensionRunner: { getCommand: () => undefined },
			steer: vi.fn(),
			followUp: vi.fn(),
			clearQueue: vi.fn(),
		});
		interactiveModePrototype.setupEditorSubmitHandler.call(context);
		return { context, session };
	}

	it.each(["Enter", "Alt+Enter"])("dispatches only exact local controls immediately via %s", async (key) => {
		const { context, session } = setup();
		const local = [
			"/goalanalyzer",
			"/goalanalyzer model",
			"/goalanalyzer globalmodel reset",
			"/goalanalyzer\tthinking high",
			"/goal",
			"/goal off",
		];
		const queued = ["/goalanalyzer-extra model", "/goalanalyzers", "/goal build the app"];
		for (const text of [...local, ...queued]) {
			Object.assign(context.editor, { getText: () => text });
			if (key === "Enter") await context.defaultEditor.onSubmit?.(text);
			else await controls.handleFollowUp.call(context);
		}
		expect(vi.mocked(session.prompt).mock.calls).toEqual(local.map((text) => [text]));
		expect(context.compactionQueuedMessages).toEqual(
			queued.map((text) => ({ text, mode: key === "Enter" ? "steer" : "followUp" })),
		);
		expect(session.steer).not.toHaveBeenCalled();
		expect(session.followUp).not.toHaveBeenCalled();
	});

	it("dispatches previously queued analyzer controls without losing later steering on retry", async () => {
		const { context, session } = setup();
		context.compactionQueuedMessages.push({ text: "/goalanalyzer model", mode: "steer" });
		await context.defaultEditor.onSubmit?.("/goalanalyzer thinking high");
		await context.defaultEditor.onSubmit?.("continue here");
		expect(session.prompt).toHaveBeenCalledExactlyOnceWith("/goalanalyzer thinking high");

		session.isCompacting = false;
		await controls.flushCompactionQueue.call(context, { willRetry: true });
		expect(session.prompt).toHaveBeenCalledTimes(2);
		expect(session.prompt).toHaveBeenLastCalledWith("/goalanalyzer model");
		expect(session.steer).toHaveBeenCalledExactlyOnceWith("continue here");
		expect(session.followUp).not.toHaveBeenCalled();
		expect(session.clearQueue).not.toHaveBeenCalled();
		expect(context.compactionQueuedMessages).toEqual([]);
	});
});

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
