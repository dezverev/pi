import { createAssistantMessageEventStream, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { watchModelResponse } from "../../src/core/response-watchdog.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createHarness, type Harness } from "./harness.ts";

// #18: only model generations have a watchdog, not waits or tool execution.
let harness: Harness;
beforeEach(async () => {
	harness = await createHarness();
	vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
});
afterEach(() => {
	vi.useRealTimers();
	harness.cleanup();
});

test.each(["silent", "junk trickle"])("bounds a %s stream even without a provider terminal event", async (mode) => {
	const source = createAssistantMessageEventStream();
	const stop = vi.fn();
	const parent = new AbortController();
	let transport: AbortSignal | undefined;
	const response = watchModelResponse(
		harness.getModel(),
		parent.signal,
		(signal) => {
			transport = signal;
			return source;
		},
		stop,
	);
	const partial = fauxAssistantMessage(fauxToolCall("bash", { command: "partial" }));
	if (mode !== "silent") {
		source.push({ type: "start", partial });
		source.push({ type: "toolcall_delta", contentIndex: 0, delta: " ?", partial });
	}
	for (let i = 0; i < 3; i++) {
		await vi.advanceTimersByTimeAsync(59_999);
		if (mode !== "silent") source.push({ type: "toolcall_delta", contentIndex: 0, delta: " ?", partial });
	}
	expect(stop).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(3);
	expect(transport?.aborted).toBe(true);
	expect(parent.signal.aborted).toBe(false);
	expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: "no_response_progress", elapsedMs: 180_000 });
	source.push({ type: "done", reason: "toolUse", message: partial });
	await expect(response.result()).resolves.toMatchObject({ stopReason: "error", content: [], durationMs: 180_000 });
});

test.each(["before start", "silent", "late tool"])(
	"cancellation wins over an uncooperative provider: %s",
	async (when) => {
		const parent = new AbortController();
		const source = createAssistantMessageEventStream();
		const start = vi.fn(() => source);
		const stop = vi.fn();
		if (when === "before start") parent.abort();
		const response = watchModelResponse(harness.getModel(), parent.signal, start, stop);
		parent.abort();
		if (when === "late tool")
			source.push({
				type: "done",
				reason: "toolUse",
				message: fauxAssistantMessage(fauxToolCall("bash", { command: "late" })),
			});
		await vi.advanceTimersByTimeAsync(250);
		await expect(response.result()).resolves.toMatchObject({ stopReason: "aborted", content: [] });
		expect(stop).not.toHaveBeenCalled();
		expect(start).toHaveBeenCalledTimes(when === "before start" ? 0 : 1);
		expect(vi.getTimerCount()).toBe(0);
	},
);

test("checks authoritative command arguments and discards earlier calls in the same batch", async () => {
	const source = createAssistantMessageEventStream();
	const response = watchModelResponse(harness.getModel(), undefined, () => source);
	const call = fauxToolCall("bash", { command: " ?".repeat(1800) });
	const partial = fauxAssistantMessage([fauxToolCall("read", { path: "earlier" }), call], { stopReason: "toolUse" });
	partial.responseModel = "actual-model";
	source.push({ type: "start", partial });
	source.push({ type: "toolcall_start", contentIndex: 1, partial });
	source.push({ type: "toolcall_delta", contentIndex: 1, partial, delta: " ?".repeat(500) });
	call.arguments.command = `echo${" ?".repeat(2300)}\n`;
	source.push({ type: "toolcall_end", contentIndex: 1, partial, toolCall: call });
	source.push({ type: "done", message: partial, reason: "toolUse" });
	await expect(response.result()).resolves.toMatchObject({
		stopReason: "error",
		content: [],
		responseModel: "actual-model",
	});
});

test("does not let a buffered stream close an edit after its repetition grace expires", async () => {
	const source = createAssistantMessageEventStream();
	const response = watchModelResponse(harness.getModel(), undefined, () => source);
	const call = fauxToolCall("edit", { path: "file" });
	const partial = fauxAssistantMessage(call, { stopReason: "toolUse" });
	source.push({ type: "start", partial });
	source.push({ type: "toolcall_delta", contentIndex: 0, partial, delta: " ?".repeat(2500) });
	await vi.advanceTimersByTimeAsync(0);
	const clock = vi.spyOn(performance, "now").mockReturnValue(performance.now() + 550);
	try {
		source.push({ type: "toolcall_delta", contentIndex: 0, partial, delta: '"}]}' });
		source.push({ type: "done", reason: "toolUse", message: partial });
		await expect(response.result()).resolves.toMatchObject({ stopReason: "error", content: [] });
	} finally {
		clock.mockRestore();
	}
});

test.each(["whole", "chunked"])("accepts %s edits containing repetitive fixtures", async (mode) => {
	const source = createAssistantMessageEventStream();
	const response = watchModelResponse(harness.getModel(), undefined, () => source);
	const data = "row,0\n".repeat(2000);
	const call = fauxToolCall("edit", { path: "x.csv", edits: [{ oldText: "old", newText: data }] });
	const partial = fauxAssistantMessage(call, { stopReason: "toolUse" });
	source.push({ type: "start", partial });
	const json = JSON.stringify(call.arguments);
	const size = mode === "whole" ? json.length : 800;
	for (let i = 0; i < json.length; i += size)
		source.push({ type: "toolcall_delta", contentIndex: 0, partial, delta: json.slice(i, i + size) });
	source.push({ type: "toolcall_end", contentIndex: 0, partial, toolCall: call });
	source.push({ type: "done", reason: "toolUse", message: partial });
	expect(await response.result()).toBe(partial);
	expect(vi.getTimerCount()).toBe(0);
});

test("a large progressing edit and interleaved independent arguments can take longer than the idle limit", async () => {
	const source = createAssistantMessageEventStream();
	const stop = vi.fn();
	const response = watchModelResponse(harness.getModel(), undefined, () => source, stop);
	const text = Array.from({ length: 8000 }, (_, i) => `const row${i} = ${i};\n`).join("");
	const partial = fauxAssistantMessage(
		[
			fauxToolCall("edit", { path: "rows.ts", edits: [{ oldText: "old", newText: text }] }),
			fauxToolCall("read", { path: "file" }),
		],
		{ stopReason: "toolUse" },
	);
	source.push({ type: "start", partial });
	for (const contentIndex of [0, 1])
		source.push({ type: "toolcall_delta", contentIndex, delta: "-".repeat(2200), partial });
	for (let i = 0; i < text.length; i += 50_000) {
		await vi.advanceTimersByTimeAsync(120_000);
		source.push({ type: "toolcall_delta", contentIndex: 0, delta: text.slice(i, i + 50_000), partial });
	}
	source.push({ type: "done", reason: "toolUse", message: partial });
	expect(await response.result()).toBe(partial);
	await vi.advanceTimersByTimeAsync(600_000);
	expect(stop).not.toHaveBeenCalled();
});

test("does not interrupt a running tool or replay it after the next response stalls", async () => {
	const execute = vi.fn(async (_id: string, _params: unknown, signal?: AbortSignal) => {
		await vi.advanceTimersByTimeAsync(600_000);
		expect(signal?.aborted).toBe(false);
		return { content: [{ type: "text" as const, text: "finished" }], details: {} };
	});
	const { session } = await createAgentSession({
		cwd: harness.tempDir,
		agentDir: harness.tempDir,
		model: harness.getModel(),
		modelRuntime: harness.session.modelRuntime,
		settingsManager: harness.settingsManager,
		sessionManager: SessionManager.inMemory(harness.tempDir),
		customTools: [{ name: "slow", label: "Slow", description: "Slow", parameters: Type.Object({}), execute }],
	});
	const source = createAssistantMessageEventStream();
	const first = createAssistantMessageEventStream();
	first.push({
		type: "done",
		reason: "toolUse",
		message: fauxAssistantMessage(fauxToolCall("slow", {}), { stopReason: "toolUse" }),
	});
	const entered = Promise.withResolvers<void>();
	const spy = vi
		.spyOn(session.modelRuntime, "streamSimple")
		.mockReturnValueOnce(first)
		.mockImplementationOnce(() => {
			entered.resolve();
			return source;
		});
	try {
		const turn = session.prompt("Run the slow tool.");
		await entered.promise;
		await vi.advanceTimersByTimeAsync(180_000);
		await turn;
		expect(session.messages.at(-1)).toMatchObject({
			role: "assistant",
			stopReason: "error",
			errorMessage: expect.stringContaining("no model progress"),
		});
		expect(spy).toHaveBeenCalledTimes(2);
		vi.useRealTimers();
		harness.setResponses([fauxAssistantMessage("Recovered.")]);
		await session.prompt("Continue without repeating prior work.");
		expect(session.messages.at(-1)).toMatchObject({ role: "assistant", content: [{ text: "Recovered." }] });
		expect(execute).toHaveBeenCalledTimes(1);
	} finally {
		spy.mockRestore();
		source.end(fauxAssistantMessage("late"));
		session.dispose();
	}
});
