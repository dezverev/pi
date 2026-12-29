import { fauxAssistantMessage, type Usage } from "@earendil-works/pi-ai";
import { Container } from "@earendil-works/pi-tui";
import { describe, expect, test, vi } from "vitest";
import type { AgentSessionEvent } from "../src/core/agent-session.ts";
import type { CompactionEntry, SessionEntry } from "../src/core/session-manager.ts";
import { CompactedHistoryNoticeComponent } from "../src/modes/interactive/components/compacted-history-notice.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { getMarkdownTheme, initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

describe("InteractiveMode compaction events", () => {
	test("uses the cache miss notice setting for compaction and branch summary costs", () => {
		const usage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.065, total: 0.125 },
		};
		const addCompactionCostNotice = Reflect.get(InteractiveMode.prototype, "addCompactionCostNotice") as (
			this: { chatContainer: Container; settingsManager: { getShowCacheMissNotices(): boolean } },
			notice: {
				type: "compaction_cost";
				kind: "compaction" | "branch_summary";
				usage: Usage;
			},
		) => void;

		initTheme("dark");
		const enabled = {
			chatContainer: new Container(),
			settingsManager: { getShowCacheMissNotices: () => true },
		};
		addCompactionCostNotice.call(enabled, { type: "compaction_cost", kind: "compaction", usage });
		addCompactionCostNotice.call(enabled, {
			type: "compaction_cost",
			kind: "branch_summary",
			usage,
		});
		const output = stripAnsi(enabled.chatContainer.render(120).join("\n"));
		expect(output).toContain("Compaction: 100 tokens billed (~$0.13)");
		expect(output).toContain("Branch summary: 100 tokens billed (~$0.13)");

		const disabled = {
			chatContainer: new Container(),
			settingsManager: { getShowCacheMissNotices: () => false },
		};
		addCompactionCostNotice.call(disabled, { type: "compaction_cost", kind: "compaction", usage });
		expect(disabled.chatContainer.children).toHaveLength(0);
	});

	test("renders each compaction cost after its summary", () => {
		const currentUsage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.04, total: 0.1 },
		};
		const previousUsage: Usage = {
			input: 1,
			output: 2,
			cacheRead: 3,
			cacheWrite: 4,
			totalTokens: 10,
			cost: { input: 0.001, output: 0.002, cacheRead: 0.003, cacheWrite: 0.004, total: 0.01 },
		};
		const entries: SessionEntry[] = [
			{
				type: "compaction",
				id: "current",
				parentId: "previous",
				timestamp: "2025-01-02T00:00:00Z",
				summary: "current summary",
				firstKeptEntryId: "kept",
				tokensBefore: 200,
				usage: currentUsage,
			},
			{
				type: "compaction",
				id: "previous",
				parentId: null,
				timestamp: "2025-01-01T00:00:00Z",
				summary: "previous summary",
				firstKeptEntryId: "kept",
				tokensBefore: 100,
				usage: previousUsage,
			},
		];
		const fakeThis = { renderSessionItems: vi.fn() };
		const renderSessionEntries = Reflect.get(InteractiveMode.prototype, "renderSessionEntries") as (
			this: typeof fakeThis,
			entries: SessionEntry[],
		) => void;

		renderSessionEntries.call(fakeThis, entries);

		expect(fakeThis.renderSessionItems).toHaveBeenCalledWith(
			[
				expect.objectContaining({ role: "compactionSummary", summary: "current summary" }),
				{ type: "compaction_cost", kind: "compaction", usage: currentUsage },
				expect.objectContaining({ role: "compactionSummary", summary: "previous summary" }),
				{ type: "compaction_cost", kind: "compaction", usage: previousUsage },
			],
			expect.any(Map),
			{},
		);
		const [items, messageMeta] = fakeThis.renderSessionItems.mock.calls[0] as [
			unknown[],
			Map<unknown, { id: string; timestamp: string; suppressError: boolean }>,
		];
		expect(messageMeta.get(items[0])).toEqual({
			id: "current",
			timestamp: "2025-01-02T00:00:00Z",
			suppressError: false,
		});
		expect(messageMeta.get(items[2])).toEqual({
			id: "previous",
			timestamp: "2025-01-01T00:00:00Z",
			suppressError: false,
		});
	});

	test("renders retained entries and appends the latest summary cost at the bottom", async () => {
		const usage: Usage = {
			input: 10,
			output: 20,
			cacheRead: 30,
			cacheWrite: 40,
			totalTokens: 100,
			cost: { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.065, total: 0.125 },
		};
		const latestCompaction: SessionEntry = {
			type: "compaction",
			id: "latest",
			parentId: "previous",
			timestamp: "2025-01-02T00:00:00Z",
			summary: "summary",
			firstKeptEntryId: "kept",
			tokensBefore: 123,
			usage,
		};
		const previousCompaction: SessionEntry = {
			type: "compaction",
			id: "previous",
			parentId: null,
			timestamp: "2025-01-01T00:00:00Z",
			summary: "previous summary",
			firstKeptEntryId: "kept",
			tokensBefore: 100,
			usage,
		};
		const fakeThis = {
			isInitialized: true,
			footer: { invalidate: vi.fn() },
			programStatus: { handleEvent: vi.fn() },
			autoCompactionEscapeHandler: undefined as (() => void) | undefined,
			autoCompactionLoader: undefined,
			defaultEditor: {},
			statusContainer: { clear: vi.fn() },
			chatContainer: { clear: vi.fn() },
			sessionManager: { buildContextEntries: vi.fn().mockReturnValue([latestCompaction, previousCompaction]) },
			renderKeptEntriesBelowNotice: vi.fn(),
			addMessageToChat: vi.fn(),
			addCompactionCostNotice: vi.fn(),
			showError: vi.fn(),
			showStatus: vi.fn(),
			clearStatusIndicator: vi.fn(),
			flushCompactionQueue: vi.fn().mockResolvedValue(undefined),
			settingsManager: { getShowTerminalProgress: () => false },
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};

		const handleEvent = Reflect.get(InteractiveMode.prototype, "handleEvent") as (
			this: typeof fakeThis,
			event: {
				type: "compaction_end";
				reason: "manual" | "threshold" | "overflow";
				result: { tokensBefore: number; summary: string; usage?: Usage } | undefined;
				aborted: boolean;
				willRetry: boolean;
				errorMessage?: string;
			},
		) => Promise<void>;

		await handleEvent.call(fakeThis, {
			type: "compaction_end",
			reason: "manual",
			result: {
				tokensBefore: 123,
				summary: "summary",
				usage,
			},
			aborted: false,
			willRetry: false,
		});

		expect(fakeThis.chatContainer.clear).toHaveBeenCalledTimes(1);
		expect(fakeThis.renderKeptEntriesBelowNotice).toHaveBeenCalledWith([previousCompaction], 123);
		expect(fakeThis.addMessageToChat).toHaveBeenCalledTimes(1);
		expect(fakeThis.addMessageToChat).toHaveBeenCalledWith(
			expect.objectContaining({
				role: "compactionSummary",
				tokensBefore: 123,
				summary: "summary",
			}),
		);
		expect(fakeThis.addCompactionCostNotice).toHaveBeenCalledWith({
			type: "compaction_cost",
			kind: "compaction",
			usage,
		});
		expect(fakeThis.flushCompactionQueue).toHaveBeenCalledWith({ willRetry: false });
	});

	// Regression for #13381: only live redraws put the summary below the retained messages.
	describe("compacted history notice", () => {
		const kept = {
			type: "message",
			id: "kept",
			parentId: null,
			timestamp: "2025-01-01T00:00:00Z",
			message: { role: "user", content: "Retained question", timestamp: 0 },
		} satisfies SessionEntry;
		const compaction: CompactionEntry = {
			type: "compaction",
			id: "latest",
			parentId: kept.id,
			timestamp: "2025-01-02T00:00:00Z",
			summary: "Earlier work",
			firstKeptEntryId: kept.id,
			tokensBefore: 987_637,
			usage: {
				input: 10,
				output: 20,
				cacheRead: 30,
				cacheWrite: 40,
				totalTokens: 100,
				cost: { input: 0.01, output: 0.02, cacheRead: 0.03, cacheWrite: 0.065, total: 0.125 },
			},
		};
		const completed = {
			type: "compaction_end",
			reason: "manual",
			result: compaction,
			aborted: false,
			willRetry: false,
		} satisfies AgentSessionEvent;

		function createChat(retained: SessionEntry[], after: SessionEntry[] = []) {
			initTheme("dark");
			const chatContainer = new Container();
			const sessionManager = {
				buildContextEntries: () => [compaction, ...retained, ...after],
				getBranch: () => [...retained, compaction, ...after],
				getEntries: () => [...retained, compaction, ...after],
			};
			const settingsManager = {
				getShowTerminalProgress: () => false,
				getShowCacheMissNotices: () => true,
				isProjectTrusted: () => true,
			};
			// Exercise the real event and transcript renderers without starting a terminal.
			const mode = Object.assign(
				Object.create(InteractiveMode.prototype) as {
					handleEvent(event: AgentSessionEvent): Promise<void>;
					renderInitialMessages(): void;
					rebuildChatFromMessages(): void;
				},
				{
					isInitialized: true,
					runtimeHost: { session: { sessionManager, settingsManager } },
					chatContainer,
					outputPad: 3,
					toolOutputExpanded: true,
					pendingTools: new Map(),
					entriesRenderedByBoundaryCompaction: new Set<string>(),
					getMarkdownThemeWithSettings: getMarkdownTheme,
					getMarkdownTransformers: () => [],
					clearStatusIndicator: vi.fn(),
					flushCompactionQueue: vi.fn(),
					updateEditorBorderColor: vi.fn(),
					editor: { addToHistory: vi.fn() },
					footer: { invalidate: vi.fn() },
					programStatus: { handleEvent: vi.fn() },
					ui: { requestRender: vi.fn() },
				},
			);
			const output = () => stripAnsi(chatContainer.render(200).join("\n"));
			return { mode, output };
		}

		test("shows the padded notice before retained messages and keeps the summary and cost below", async () => {
			const { mode, output } = createChat([kept]);
			await mode.handleEvent(completed);
			const text = output();
			expect(text).toMatch(/^ {3}\[earlier messages compacted\]/m);
			expect(text).toContain(
				`Earlier messages are summarized below. Context before compaction: ${compaction.tokensBefore.toLocaleString()} tokens. /tree shows the full history.`,
			);
			expect(text).toMatch(/\/tree.*Retained question.*\[compaction\].*Earlier work.*100 tokens billed/s);
			const notice = mode.chatContainer.children.find((child) => child instanceof CompactedHistoryNoticeComponent);
			notice?.setOutputPad(0);
			expect(output()).toMatch(/^\[earlier messages compacted\]/m);
		});

		test("marks only retained history at a turn boundary, not entries appended afterwards", async () => {
			const after: SessionEntry = {
				...kept,
				id: "after",
				parentId: compaction.id,
				message: { role: "user", content: "Next question", timestamp: 1 },
			};
			for (const retained of [[kept], []]) {
				const { mode, output } = createChat(retained, [after]);
				await mode.handleEvent({ type: "entry_appended", entry: compaction });
				const text = output();
				expect(text.match(/\[earlier messages compacted\]/g) ?? []).toHaveLength(retained.length);
				if (retained.length) expect(text).toMatch(/\/tree.*Retained question.*\[compaction\]/s);
				expect(text).toMatch(/\[compaction\].*100 tokens billed.*Next question/s);
				expect(mode.entriesRenderedByBoundaryCompaction.has(after.id)).toBe(true);
			}
		});

		test("does not mark an empty assistant or post-compaction messages as retained history", async () => {
			const empty: SessionEntry = { ...kept, message: fauxAssistantMessage([]) };
			const after: SessionEntry = { ...kept, id: "after", parentId: compaction.id };
			const { mode, output } = createChat([empty], [after]);
			await mode.handleEvent(completed);
			expect(output()).not.toContain("[earlier messages compacted]");
			expect(output()).toMatch(/\[compaction\].*100 tokens billed.*Retained question/s);
		});

		test("leaves only the summary and cost when no retained entries are visible", async () => {
			const edit: SessionEntry = {
				type: "context_edit",
				id: "edit",
				parentId: kept.id,
				timestamp: kept.timestamp,
				targetId: kept.id,
				replacement: null,
			};
			for (const retained of [[], [edit]]) {
				const { mode, output } = createChat(retained);
				await mode.handleEvent(completed);
				expect(output().trim()).toMatch(/^\[compaction\].*Earlier work.*100 tokens billed/s);
				expect(mode.chatContainer.children).toHaveLength(4); // Two blocks with one spacer each.
			}
		});

		test("starts with the summary on reopen and rebuild, without a second notice", async () => {
			const { mode, output } = createChat([kept]);
			mode.renderInitialMessages();
			expect(output().trim()).toMatch(/^\[compaction\].*100 tokens billed.*Retained question/s);
			expect(output()).not.toContain("[earlier messages compacted]");
			expect(mode.editor.addToHistory).toHaveBeenCalledWith("Retained question");
			await mode.handleEvent(completed);
			mode.rebuildChatFromMessages();
			expect(output().trim()).toMatch(/^\[compaction\].*100 tokens billed.*Retained question/s);
			expect(output()).not.toContain("[earlier messages compacted]");
			expect(mode.editor.addToHistory).toHaveBeenCalledOnce();
		});

		test("keeps the existing transcript and flushes the queue on cancellation", async () => {
			const { mode, output } = createChat([kept]);
			mode.renderInitialMessages();
			const original = output();
			await mode.handleEvent({ ...completed, result: undefined, aborted: true });
			expect(output()).toContain(original);
			expect(output()).toContain("Compaction cancelled");
			expect(output()).not.toContain("[earlier messages compacted]");
			expect(mode.flushCompactionQueue).toHaveBeenCalledWith({ willRetry: false });
		});
	});

	test("updates the working state when the same agent run resumes after compaction", async () => {
		const fakeThis = {
			isInitialized: true,
			footer: { invalidate: vi.fn() },
			programStatus: { handleEvent: vi.fn() },
			activeStatusIndicator: undefined,
			workingVisible: true,
			showWorkingStatusIndicator: vi.fn(),
			clearStatusIndicator: vi.fn(),
			settingsManager: { getShowTerminalProgress: () => true },
			ui: { requestRender: vi.fn(), terminal: { setProgress: vi.fn() } },
		};
		const handleEvent = Reflect.get(InteractiveMode.prototype, "handleEvent") as (
			this: typeof fakeThis,
			event: { type: "turn_start" },
		) => Promise<void>;

		await handleEvent.call(fakeThis, { type: "turn_start" });

		expect(fakeThis.ui.terminal.setProgress).toHaveBeenCalledWith(true);
		expect(fakeThis.showWorkingStatusIndicator).toHaveBeenCalledTimes(1);
		expect(fakeThis.clearStatusIndicator).not.toHaveBeenCalled();
		expect(fakeThis.ui.requestRender).toHaveBeenCalledTimes(1);

		fakeThis.workingVisible = false;
		await handleEvent.call(fakeThis, { type: "turn_start" });

		expect(fakeThis.showWorkingStatusIndicator).toHaveBeenCalledTimes(1);
		expect(fakeThis.clearStatusIndicator).toHaveBeenCalledTimes(1);
		expect(fakeThis.ui.requestRender).toHaveBeenCalledTimes(2);
	});

	// Regression test for #9340.
	test("routes interactive response aborts through AgentSession", () => {
		const abort = vi.fn(async () => {});
		const ui = {
			editor: { getText: () => "" },
			clearAllQueues: () => ({ steering: [], followUp: [] }),
			updatePendingMessagesDisplay: vi.fn(),
			session: { abort },
		};
		const restoreQueuedMessagesToEditor = Reflect.get(InteractiveMode.prototype, "restoreQueuedMessagesToEditor") as (
			this: typeof ui,
			options?: { abort?: boolean },
		) => number;

		restoreQueuedMessagesToEditor.call(ui, { abort: true });

		expect(abort).toHaveBeenCalledOnce();
	});

	test("preserves steering behavior when flushing into an active agent run", async () => {
		const fakeThis = {
			compactionQueuedMessages: [{ text: "change direction", mode: "steer" as const }],
			session: {
				clearQueue: vi.fn(),
				prompt: vi.fn().mockResolvedValue(undefined),
				steer: vi.fn().mockResolvedValue(undefined),
				followUp: vi.fn().mockResolvedValue(undefined),
			},
			isExtensionCommand: vi.fn().mockReturnValue(false),
			updatePendingMessagesDisplay: vi.fn(),
			showError: vi.fn(),
		};

		const flushCompactionQueue = Reflect.get(InteractiveMode.prototype, "flushCompactionQueue") as (
			this: typeof fakeThis,
			options?: { willRetry?: boolean },
		) => Promise<void>;

		await flushCompactionQueue.call(fakeThis, { willRetry: false });

		expect(fakeThis.session.prompt).toHaveBeenCalledWith("change direction", { streamingBehavior: "steer" });
		expect(fakeThis.compactionQueuedMessages).toEqual([]);
		expect(fakeThis.showError).not.toHaveBeenCalled();
	});
});
