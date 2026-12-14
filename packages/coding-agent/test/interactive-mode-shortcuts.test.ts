import type { AutocompleteProvider } from "@earendil-works/pi-tui";
import { expect, test, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

const controls = InteractiveMode.prototype as unknown as {
	createBaseAutocompleteProvider(): AutocompleteProvider;
	setupEditorSubmitHandler(): void;
	submitAgentsCommand(text: string): Promise<void>;
	rejectStaleShortcut(text: string): boolean;
	handleFollowUp(): Promise<void>;
	submitInitialInput(text: string): Promise<void>;
	submitPendingInput(text: string): Promise<void>;
	flushCompactionQueue(options: { willRetry: boolean }): Promise<void>;
};
const command = "/perf-audit Compare A and B";
const binding = { name: "perf-audit", id: "project:performance", description: "Compare performance" };

function setup() {
	const session = {
		isStreaming: false,
		isCompacting: false,
		isBashRunning: false,
		prompt: vi.fn(async (_text: string) => {}),
		getCustomAgentShortcuts: vi.fn(() => [binding]),
		classifySubagentCommand: vi.fn((text: string) =>
			/^\s*\/(agents|perf-audit)(?:\s|$)/u.test(text) ? "agents" : undefined,
		),
		promptTemplates: [],
		extensionRunner: { getCommand: () => undefined, getRegisteredCommands: () => [] },
	};
	const context = {
		session,
		settingsManager: { getEnableSkillCommands: () => false },
		skillCommands: new Map<string, string>(),
		sessionManager: { getCwd: () => process.cwd() },
		fdPath: null,
		defaultEditor: {} as { onSubmit: (text: string) => Promise<void> },
		editor: { setText: vi.fn(), addToHistory: vi.fn(), getText: () => command },
		showError: vi.fn(),
		pendingUserInputs: [] as string[],
		compactionQueuedMessages: [] as { text: string; mode: string }[],
		updatePendingMessagesDisplay: vi.fn(),
		isExtensionCommand: () => true,
		submitAgentsCommand: controls.submitAgentsCommand,
		rejectStaleShortcut: controls.rejectStaleShortcut,
	};
	controls.setupEditorSubmitHandler.call(context);
	return context;
}

async function menu(context: ReturnType<typeof setup>) {
	const provider = controls.createBaseAutocompleteProvider.call(context);
	const prefix = "/perf-a";
	const suggestions = () =>
		provider.getSuggestions([prefix], 0, prefix.length, { signal: new AbortController().signal });
	const item = (await suggestions())!.items.find(({ value }) => value === binding.name)!;
	expect(item.description).toContain(binding.id);
	return {
		suggestions,
		select: () => provider.applyCompletion([prefix], 0, prefix.length, item, prefix).lines[0],
	};
}

for (const key of ["Enter", "followUp"]) {
	const submit = (context: ReturnType<typeof setup>) =>
		key === "Enter" ? context.defaultEditor.onSubmit(command) : controls.handleFollowUp.call(context);

	test(`${key} submits a completed shortcut directly only when idle`, async () => {
		const context = setup();
		expect((await menu(context)).select()).toBe("/perf-audit ");
		await submit(context);
		for (const state of ["isStreaming", "isCompacting", "isBashRunning"] as const) {
			context.session[state] = true;
			await submit(context);
			context.session[state] = false;
		}
		expect(context.session.prompt).toHaveBeenCalledExactlyOnceWith(command);
		expect(context.showError).toHaveBeenCalledTimes(3);
		expect(context.editor.setText).toHaveBeenLastCalledWith(command);
		expect(context.pendingUserInputs).toEqual([]);
		expect(context.editor.addToHistory).not.toHaveBeenCalled();
	});

	test.each(["revoked", "owner", "rebound", "reload"])(`${key} blocks a stale %s selection`, async (change) => {
		const context = setup();
		const completion = await menu(context);
		if (change !== "revoked") completion.select();
		if (change === "reload") controls.createBaseAutocompleteProvider.call(context);
		else {
			context.session.getCustomAgentShortcuts.mockReturnValue(
				change === "rebound" ? [{ ...binding, id: "global:other" }] : [],
			);
			if (change === "owner") context.session.classifySubagentCommand.mockReturnValue(undefined);
			expect(await completion.suggestions()).toBeNull();
		}
		if (change === "revoked") completion.select();
		await submit(context);
		expect(context.showError).toHaveBeenCalledWith(expect.stringContaining("Stale"));
		expect(context.editor.setText).toHaveBeenLastCalledWith(command);
		expect(context.session.prompt).not.toHaveBeenCalled();
		expect(context.pendingUserInputs).toEqual([]);
	});
}

test("startup and pending input cannot launch a shortcut; explicit /agents remains available", async () => {
	const context = setup();
	await controls.submitInitialInput.call(context, command);
	await controls.submitPendingInput.call(context, command);
	expect(context.session.prompt).not.toHaveBeenCalled();
	expect(context.showError).toHaveBeenCalledTimes(2);
	expect(context.compactionQueuedMessages).toEqual([{ text: command, mode: "steer" }]);
	await controls.submitInitialInput.call(context, "/agents");
	expect(context.session.prompt).toHaveBeenCalledOnce();
});

test.each([true, false])("rechecks shortcut activation mid-drain (retry %s)", async (willRetry) => {
	const context = setup();
	const queued = { text: ` ${command}`, mode: "followUp" };
	context.compactionQueuedMessages.push({ text: "/refresh", mode: "steer" }, queued);
	const classify = context.session.classifySubagentCommand.getMockImplementation()!;
	context.session.classifySubagentCommand.mockReturnValue(undefined);
	context.session.prompt.mockImplementationOnce(async () => {
		context.session.classifySubagentCommand.mockImplementation(classify);
	});
	await controls.flushCompactionQueue.call(context, { willRetry });
	expect(context.session.prompt).toHaveBeenCalledExactlyOnceWith("/refresh");
	expect(context.compactionQueuedMessages).toEqual([queued]);
	expect(context.showError).toHaveBeenCalledWith(expect.stringContaining("Dequeue"));
});
