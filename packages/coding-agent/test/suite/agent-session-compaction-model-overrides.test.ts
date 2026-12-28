import { type FauxResponseStep, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { clampMaxTokensToContext } from "@earendil-works/pi-ai/api/simple-options";
import type { Model } from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionBeforeCompactEvent } from "../../src/core/extensions/index.ts";
import { createHarness, type Harness } from "./harness.ts";

function seedHistory(harness: Harness, totalTokens = 650, oldTextLength = 400): string {
	const model = harness.session.model!;
	let recentUserId = "";
	for (const label of ["old", "recent"]) {
		recentUserId = harness.sessionManager.appendMessage({
			role: "user",
			content: [{ type: "text", text: label.padEnd(label === "old" ? oldTextLength : 400, "x") }],
			timestamp: Date.now() - 2000,
		});
		const assistant = fauxAssistantMessage(label.padEnd(400, "y"), { timestamp: Date.now() - 1000 });
		harness.sessionManager.appendMessage({
			...assistant,
			api: model.api,
			provider: model.provider,
			model: model.id,
			usage: { ...assistant.usage, input: totalTokens, totalTokens },
		});
	}
	harness.session.agent.state.messages = harness.sessionManager.buildSessionContext().messages;
	return recentUserId;
}

// Regression coverage for #8133.
describe("AgentSession compaction model overrides", () => {
	const harnesses: Harness[] = [];
	afterEach(() => {
		vi.restoreAllMocks();
		while (harnesses.length) harnesses.pop()?.cleanup();
	});

	it.each(["manual", "pre-prompt", "post-run", "overflow"] as const)(
		"uses model token settings for %s compaction and extension preparation",
		async (path) => {
			const preparations: SessionBeforeCompactEvent[] = [];
			const harness = await createHarness({
				models: [{ id: "faux-1", contextWindow: 4000 }],
				tools: [],
				settings: {
					compaction: {
						enabled: path !== "manual",
						reserveTokens: 10,
						keepRecentTokens: 20000,
						modelOverrides: { "faux/faux-1": { reserveTokens: 2000, keepRecentTokens: 150 } },
					},
				},
				extensionFactories: [
					(pi) => {
						pi.on("session_before_compact", (event) => {
							preparations.push(event);
							return {
								compaction: {
									summary: "compacted history",
									firstKeptEntryId: event.preparation.firstKeptEntryId,
									tokensBefore: event.preparation.tokensBefore,
								},
							};
						});
					},
				],
			});
			harnesses.push(harness);
			const recentUserId = seedHistory(harness, path === "pre-prompt" ? 2500 : 650);

			if (path === "manual") {
				await harness.session.compact();
			} else {
				harness.setResponses(
					path === "overflow"
						? [
								fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long" }),
								fauxAssistantMessage("recovered"),
							]
						: [fauxAssistantMessage(path === "post-run" ? "z".repeat(8000) : "done")],
				);
				await harness.session.prompt("continue");
			}

			expect(preparations).toHaveLength(1);
			expect(preparations[0]?.preparation.settings).toEqual({
				enabled: path !== "manual",
				reserveTokens: 2000,
				keepRecentTokens: 150,
			});
			expect(preparations[0]?.reason).toBe(
				path === "manual" ? "manual" : path === "overflow" ? "overflow" : "threshold",
			);
			if (path === "manual" || path === "pre-prompt") {
				expect(preparations[0]?.preparation.firstKeptEntryId).toBe(recentUserId);
			}
			expect(harness.eventsOfType("compaction_end")).toHaveLength(1);
			expect(harness.eventsOfType("compaction_end")[0]).toMatchObject({
				aborted: false,
				willRetry: path === "overflow",
				result: { summary: "compacted history" },
			});
			expect(harness.getPendingResponseCount()).toBe(0);
		},
	);

	it("uses the newly selected model without changing ordinary settings", async () => {
		const harness = await createHarness({
			models: [
				{ id: "small", contextWindow: 4000 },
				{ id: "big", contextWindow: 10000 },
			],
			tools: [],
			settings: {
				compaction: {
					reserveTokens: 10,
					modelOverrides: { "faux/big": { reserveTokens: 8000, keepRecentTokens: 150 } },
				},
			},
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", (event) => ({
						compaction: {
							summary: "big model summary",
							firstKeptEntryId: event.preparation.firstKeptEntryId,
							tokensBefore: event.preparation.tokensBefore,
						},
					}));
				},
			],
		});
		harnesses.push(harness);
		seedHistory(harness, 2500);
		harness.setResponses([fauxAssistantMessage("small response"), fauxAssistantMessage("big response")]);
		await harness.session.prompt("continue on small");
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
		// Retain usage from the small model: the next check must use the active big model's policy.
		seedHistory(harness, 2500);
		await harness.session.setModel(harness.getModel("big")!);
		await harness.session.prompt("continue on big");
		expect(harness.eventsOfType("compaction_end")).toHaveLength(1);
		expect(harness.eventsOfType("compaction_end")[0]?.result?.summary).toBe("big model summary");
		expect(harness.settingsManager.getCompactionReserveTokens()).toBe(10);
		await harness.session.setModel(harness.getModel("small")!);
		expect(harness.settingsManager.getCompactionReserveTokens(harness.session.model)).toBe(10);
	});

	it("keeps validated triggers local to a session and selection, and resets only the current one", async () => {
		const harness = await createHarness({
			models: [{ id: "first" }, { id: "second" }],
			settings: { compaction: { reserveTokens: 0, modelOverrides: { "faux/first": { reserveTokens: 50 } } } },
		});
		harnesses.push(harness);
		const { session, settingsManager, sessionManager } = harness;
		const settings = structuredClone(settingsManager.getCompactionSettings(session.model));
		const leaf = sessionManager.getLeafId();
		expect(session.compactContext).toBeUndefined();
		session.setCompactContext(500_000);
		for (const value of [0, -1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER - 49]) {
			expect(() => session.setCompactContext(value)).toThrow(/positive integer/);
			expect(session.compactContext).toBe(500_000);
		}
		const selection = vi.spyOn(session, "model", "get").mockReturnValue(undefined);
		expect(session.compactContext).toBeUndefined();
		expect(() => session.setCompactContext(1)).toThrow(/No model selected/);
		expect(() => session.setCompactContext(undefined)).toThrow(/No model selected/);
		selection.mockRestore();
		expect(settingsManager.getCompactionSettings(session.model)).toEqual(settings);
		expect(sessionManager.getLeafId()).toBe(leaf);
		await session.setModel(harness.getModel("second")!);
		expect(session.compactContext).toBeUndefined();
		expect(session.getContextUsage()?.contextWindow).toBe(session.model!.contextWindow);
		session.setCompactContext(1);
		await session.setModel({ ...harness.getModel() });
		expect(session.compactContext).toBe(500_000);
		const other = await createHarness({ models: [{ id: "first" }] });
		harnesses.push(other);
		expect(other.session.compactContext).toBeUndefined();
		session.setCompactContext(undefined);
		expect(session.compactContext).toBeUndefined();
		expect(session.getContextUsage()?.contextWindow).toBe(session.model!.contextWindow);
		await session.setModel(harness.getModel("second")!);
		expect(session.compactContext).toBe(1);
	});

	it("accepts successful usage through 500k on a 272k model, then compacts with the raised budget", async () => {
		let totalTokens = 500_000;
		const harness = await createHarness({
			models: [{ id: "short", contextWindow: 272_000 }],
			tools: [],
			settings: {
				compaction: {
					keepRecentTokens: 150,
					reserveTokens: 10,
					modelOverrides: { "faux/short": { reserveTokens: 16_384 } },
				},
			},
			extensionFactories: [
				(pi) => {
					pi.on("message_end", ({ message }) => {
						if (message.role !== "assistant") return;
						const usage = { ...message.usage, input: totalTokens - 1, output: 1, totalTokens };
						return { message: { ...message, usage } };
					});
				},
			],
		});
		harnesses.push(harness);
		const { session } = harness;
		const selected = session.model!;
		seedHistory(harness, 320_000);
		session.setCompactContext(500_000);
		const requests: Model<string>[] = [];
		const reply: FauxResponseStep = (_context, _options, _state, model) => {
			requests.push(model);
			return fauxAssistantMessage("ok");
		};
		harness.setResponses([reply, reply, reply]);
		await session.prompt("continue");
		expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
		expect(session.getContextUsage()).toMatchObject({ tokens: 500_000, contextWindow: 516_384 });
		totalTokens++;
		await session.prompt("x".repeat(800));
		expect(harness.eventsOfType("compaction_end")).toMatchObject([
			{ reason: "threshold", willRetry: false, result: { tokensBefore: 500_001, summary: "ok" } },
		]);
		expect(requests).toHaveLength(3);
		for (const request of requests) expect(request).toEqual({ ...selected, contextWindow: 516_384 });
		expect(session.model).toBe(selected);
		expect(selected.contextWindow).toBe(272_000);
		expect(session.modelRuntime.getPhysicalModel("faux", "short")?.contextWindow).toBe(272_000);
	});

	const summaryModes = [
		"raised",
		"lowered",
		"reset",
		"reset in hook",
		"reset while disabled",
		"reset at physical limit",
	];
	it.each(summaryModes)("sizes the auto-summary when %s", async (mode) => {
		const harness = await createHarness({
			models: [{ id: "short", contextWindow: 272_000, maxTokens: 32_768 }],
			tools: [],
			settings: { compaction: { keepRecentTokens: 150, reserveTokens: 2000 } },
			extensionFactories: [
				(pi) => {
					pi.on("session_before_compact", async () => {
						if (mode === "reset in hook") session.setCompactContext(undefined);
					});
				},
			],
		});
		harnesses.push(harness);
		const { session } = harness;
		session.setCompactContext(500_000);
		if (mode === "raised" || mode === "reset in hook") seedHistory(harness, 500_001, 1_820_000);
		else {
			if (mode === "reset at physical limit") seedHistory(harness, 272_000, 952_000);
			else seedHistory(harness, 350_000, 1_225_000);
			if (mode === "reset while disabled") session.setAutoCompactionEnabled(false);
			session.setCompactContext(mode === "lowered" ? 300_000 : undefined);
			if (mode === "reset while disabled") session.setAutoCompactionEnabled(true);
		}
		const stream = vi.fn(session.agent.streamFunction);
		session.agent.streamFunction = stream;
		harness.setResponses([fauxAssistantMessage("summary"), fauxAssistantMessage("answer")]);
		await session.prompt("continue");
		expect(harness.eventsOfType("compaction_end")).toMatchObject([{ result: { summary: "summary" } }]);
		expect(stream).toHaveBeenCalledTimes(2);
		const [[model, context, options], [normal]] = stream.mock.calls;
		const maxTokens = options?.maxTokens ?? model.maxTokens;
		expect(model.maxTokens).toBe(32_768);
		expect(model.contextWindow).toBeGreaterThanOrEqual(502_000);
		// The same serialized transcript would leave no output room on the ordinary request window.
		expect(clampMaxTokensToContext(normal, context, maxTokens)).toBe(1);
		expect(clampMaxTokensToContext(model, context, maxTokens)).toBeGreaterThanOrEqual(16_384);
		const expectedWindow = mode === "raised" ? 502_000 : mode === "lowered" ? 302_000 : 272_000;
		expect(normal.contextWindow).toBe(expectedWindow);
		expect(session.getContextUsage()?.contextWindow).toBe(expectedWindow);
	});

	it("retains the summary allowance after a failure and consumes it only on success", async () => {
		const harness = await createHarness({
			models: [{ id: "short", contextWindow: 272_000 }],
			settings: { compaction: { keepRecentTokens: 150 }, retry: { enabled: false } },
		});
		harnesses.push(harness);
		const { session } = harness;
		seedHistory(harness, 350_000, 1_225_000);
		session.setCompactContext(500_000);
		session.setCompactContext(undefined);
		expect(session.getContextUsage()?.contextWindow).toBe(272_000);
		const windows: number[] = [];
		const summarize: FauxResponseStep = (_context, _options, _state, model) => {
			windows.push(model.contextWindow);
			return windows.length === 1
				? fauxAssistantMessage("", { stopReason: "error", errorMessage: "summary failed" })
				: fauxAssistantMessage("summary");
		};
		harness.setResponses([summarize, summarize, summarize]);
		await expect(session.compact()).rejects.toThrow(/summary failed/);
		await session.compact();
		seedHistory(harness);
		await session.compact();
		expect(windows).toEqual([516_384, 516_384, 272_000]);
	});

	it.each(["early", "reset", "disabled"])("keeps the physical request window when %s", async (mode) => {
		const harness = await createHarness({
			models: [{ id: "short", contextWindow: 272_000 }],
			tools: [],
			settings: { compaction: { enabled: mode !== "disabled", keepRecentTokens: 150 } },
		});
		harnesses.push(harness);
		const { session } = harness;
		const selected = session.model!;
		seedHistory(harness, mode === "early" ? 10_001 : 255_617);
		session.setCompactContext(mode === "early" ? 10_000 : 500_000);
		if (mode === "reset") session.setCompactContext(undefined);
		const stream = vi.fn(session.agent.streamFunction);
		session.agent.streamFunction = stream;
		harness.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two")]);
		await session.prompt("x".repeat(800));
		if (mode === "disabled") {
			expect(harness.eventsOfType("compaction_start")).toHaveLength(0);
			expect(session.compactContext).toBe(500_000);
			await session.compact("focus");
		}
		expect(harness.eventsOfType("compaction_end")).toMatchObject([
			{
				reason: mode === "disabled" ? "manual" : "threshold",
				result: { summary: mode === "disabled" ? "two" : "one" },
			},
		]);
		expect(session.getContextUsage()?.contextWindow).toBe(272_000);
		expect(stream).toHaveBeenCalledTimes(2);
		expect(stream.mock.calls[mode === "disabled" ? 0 : 1][0]).toBe(selected);
		for (const [model] of stream.mock.calls) expect(model.contextWindow).toBe(272_000);
	});

	it.each(["error", "length"] as const)("still recovers a provider %s with a raised trigger", async (stopReason) => {
		const harness = await createHarness({ tools: [], settings: { compaction: { keepRecentTokens: 150 } } });
		harnesses.push(harness);
		seedHistory(harness);
		harness.session.setCompactContext(500_000);
		harness.setResponses([
			fauxAssistantMessage("", {
				stopReason,
				errorMessage: stopReason === "error" ? "prompt is too long" : undefined,
			}),
			fauxAssistantMessage("history"),
			fauxAssistantMessage("turn prefix"),
			fauxAssistantMessage("recovered"),
		]);
		await harness.session.prompt("continue");
		expect(harness.eventsOfType("compaction_end")).toMatchObject([
			{ reason: "overflow", willRetry: true, result: { summary: expect.stringContaining("turn prefix") } },
		]);
		expect(harness.session.getLastAssistantText()).toBe("recovered");
		expect(harness.faux.state.callCount).toBe(4);
	});

	it("captures the model and raised budget before awaiting summarization auth", async () => {
		const harness = await createHarness({
			models: [{ id: "first" }, { id: "second" }],
			settings: {
				compaction: {
					modelOverrides: {
						"faux/first": { reserveTokens: 2000, keepRecentTokens: 150 },
						"faux/second": { reserveTokens: 4000, keepRecentTokens: 20000 },
					},
				},
			},
		});
		harnesses.push(harness);
		// Below the base window, resetting would not itself grant a transition allowance.
		seedHistory(harness, 120_000, 420_000);
		harness.session.setCompactContext(500_000);
		const getAuth = harness.session.modelRuntime.getAuth.bind(harness.session.modelRuntime);
		vi.spyOn(harness.session.modelRuntime, "getAuth").mockImplementation(async (model, ...args) => {
			harness.session.setCompactContext(undefined);
			harness.session.agent.state.model = harness.getModel("second")!;
			return getAuth(model, ...args);
		});
		const requests: string[] = [];
		harness.setResponses([
			(_context, _options, _state, model) => {
				requests.push(`${model.id}:${model.contextWindow}`);
				return fauxAssistantMessage("summary");
			},
		]);
		await harness.session.compact();
		expect(requests).toEqual(["first:502000"]);
	});
});
