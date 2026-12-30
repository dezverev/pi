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

function controlledResponse() {
	const source = createAssistantMessageEventStream();
	const stop = vi.fn();
	const waiting = vi.fn<(value: boolean) => void>();
	const parent = new AbortController();
	const start = vi.fn((_signal: AbortSignal, _observe: (data: unknown) => void) => source);
	const response = watchModelResponse(harness.getModel(), parent.signal, start, stop, waiting);
	const [transport, observe] = start.mock.calls[0];
	return { source, stop, waiting, parent, response, transport, observe };
}

// #20
test.each(["silent", "junk trickle"])("warns then bounds a %s stream without a terminal event", async (mode) => {
	const { source, stop, waiting, parent, response, transport } = controlledResponse();
	const partial = fauxAssistantMessage(fauxToolCall("bash", { command: "partial" }));
	for (let minute = 0; minute < 10; minute++) {
		if (mode !== "silent") source.push({ type: "toolcall_delta", contentIndex: 0, delta: " ?", partial });
		await vi.advanceTimersByTimeAsync(59_999);
		expect(waiting).toHaveBeenCalledTimes(minute < 3 ? 0 : 1);
		expect(stop).not.toHaveBeenCalled();
		expect(transport.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		if (minute === 2) expect(waiting).toHaveBeenCalledExactlyOnceWith(true);
	}
	expect(waiting.mock.calls).toEqual([[true], [false]]);
	expect(transport.aborted).toBe(true);
	expect(parent.signal.aborted).toBe(false);
	expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: "no_response_progress", elapsedMs: 600_000 });
	source.push({ type: "done", reason: "toolUse", message: partial });
	await expect(response.result()).resolves.toMatchObject({
		stopReason: "error",
		content: [],
		durationMs: 600_000,
		errorMessage: expect.stringContaining("no model progress for 10 minutes"),
	});
});

// #20
test("a repeated long text chunk cannot postpone either deadline, even if the notice listener fails", async () => {
	const { source, stop, waiting, response } = controlledResponse();
	const delta = "repeated junk longer than the short-period window";
	const partial = fauxAssistantMessage(delta);
	waiting.mockImplementation(() => {
		throw new Error("observer failed");
	});
	await vi.advanceTimersByTimeAsync(179_999);
	source.push({ type: "text_delta", contentIndex: 0, partial, delta });
	await vi.advanceTimersByTimeAsync(179_999);
	expect(waiting).not.toHaveBeenCalled();
	source.push({ type: "text_delta", contentIndex: 0, partial, delta });
	await vi.advanceTimersByTimeAsync(1);
	expect(waiting).toHaveBeenCalledExactlyOnceWith(true);
	source.push({ type: "text_delta", contentIndex: 0, partial, delta });
	await vi.advanceTimersByTimeAsync(419_999);
	expect(stop).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: "no_response_progress", elapsedMs: 779_999 });
	expect(waiting.mock.calls).toEqual([[true], [false]]);
	await expect(response.result()).resolves.toMatchObject({ stopReason: "error" });
});

// #20: a provider can emit line breaks separately from repeated text.
test("repeated long lines with separate newlines cannot postpone the watchdog", async () => {
	const { source, waiting, stop, response } = controlledResponse();
	const line = "abcdefghijklmnopq";
	const partial = fauxAssistantMessage(line);
	for (let minute = 0; minute < 10; minute++) {
		for (const delta of [line, "\n"]) source.push({ type: "text_delta", contentIndex: 0, partial, delta });
		await vi.advanceTimersByTimeAsync(60_000);
		if (minute === 2) expect(waiting).toHaveBeenCalledExactlyOnceWith(true);
	}
	expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: "no_response_progress", elapsedMs: 600_000 });
	await expect(response.result()).resolves.toMatchObject({ stopReason: "error" });
});

// #20
test("thinking, text and tool progress each clear and re-arm the notice", async () => {
	const { source, stop, waiting, response } = controlledResponse();
	const toolCall = fauxToolCall("read", { path: "file" });
	const partial = fauxAssistantMessage([{ type: "thinking", thinking: "" }, { type: "text", text: "" }, toolCall]);
	const events = [
		{ type: "thinking_start", contentIndex: 0, partial },
		{ type: "thinking_delta", contentIndex: 0, partial, delta: "Plan" },
		{ type: "thinking_end", contentIndex: 0, partial, content: "Plan" },
		{ type: "text_delta", contentIndex: 1, partial, delta: "Reading" },
		{ type: "toolcall_delta", contentIndex: 2, partial, delta: '{"path":' },
		{ type: "toolcall_end", contentIndex: 2, partial, toolCall },
	] as const;
	for (const [index, event] of events.entries()) {
		await vi.advanceTimersByTimeAsync(179_999);
		expect(waiting).toHaveBeenCalledTimes(index * 2);
		await vi.advanceTimersByTimeAsync(1);
		expect(waiting).toHaveBeenLastCalledWith(true);
		source.push(event);
		await vi.advanceTimersByTimeAsync(0);
		expect(waiting).toHaveBeenLastCalledWith(false);
	}
	await vi.advanceTimersByTimeAsync(599_999);
	expect(waiting).toHaveBeenLastCalledWith(true);
	source.push({ type: "done", reason: "toolUse", message: partial });
	expect(await response.result()).toBe(partial);
	expect(waiting).toHaveBeenLastCalledWith(false);
	expect(stop).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

// #20
test("hosted tools and reasoning signatures can progress without normalized deltas", async () => {
	const { source, stop, waiting, response, observe } = controlledResponse();
	const web = { id: "ws_1", type: "web_search_call" };
	const events = [
		{ type: "response.output_item.added", output_index: 0, item: { ...web, status: "in_progress" } },
		{ type: "response.web_search_call.searching", item_id: web.id, output_index: 0 },
		{ type: "response.output_item.done", output_index: 0, item: { ...web, status: "completed" } },
		{ type: "response.file_search_call.in_progress", item_id: "fs_1", output_index: 1 },
		{ type: "response.file_search_call.completed", item_id: "fs_1", output_index: 1 },
		{ type: "response.code_interpreter_call_code.delta", item_id: "ci_1", output_index: 2, delta: "print(1)" },
		{ type: "response.code_interpreter_call.interpreting", item_id: "ci_1", output_index: 2 },
		{ type: "response.code_interpreter_call.completed", item_id: "ci_1", output_index: 2 },
		{ type: "response.web_search_call.searching", item_id: "ws_2", output_index: 3 },
		{
			type: "content_block_start",
			index: 4,
			content_block: { type: "server_tool_use", id: "srv_1", name: "web_search", input: {} },
		},
		{
			type: "content_block_start",
			index: 5,
			content_block: { type: "web_search_tool_result", tool_use_id: "srv_1", content: [] },
		},
		{ type: "content_block_delta", index: 6, delta: { type: "signature_delta", signature: "signed" } },
	];
	for (const event of events) {
		await vi.advanceTimersByTimeAsync(599_999);
		expect(waiting).toHaveBeenLastCalledWith(true);
		observe(event);
		expect(waiting).toHaveBeenLastCalledWith(false);
	}
	const message = fauxAssistantMessage("Done");
	source.push({ type: "done", reason: "stop", message });
	expect(await response.result()).toBe(message);
	observe({ type: "response.web_search_call.completed", item_id: "ws_2", output_index: 3 });
	expect(stop).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
});

// #20
test("heartbeats, malformed events and repeated transitions cannot keep a response alive", async () => {
	const { source, observe, response, waiting, stop } = controlledResponse();
	const partial = fauxAssistantMessage([{ type: "thinking", thinking: "" }]);
	for (let sequence = 0; sequence < 10; sequence++) {
		observe(null);
		observe({ type: "ping" });
		observe({ type: "response.in_progress", sequence_number: sequence });
		observe({ type: "response.web_search_call.searching", item_id: sequence });
		observe({ type: "response.output_item.done", item: { type: "other", id: String(sequence) } });
		observe({ type: "content_block_delta", index: sequence, delta: { type: "signature_delta", signature: " " } });
		observe({
			type: "content_block_start",
			content_block: { type: "unknown_tool_result", tool_use_id: String(sequence) },
		});
		observe({
			type: "response.output_item.done",
			item: { type: "web_search_call", id: "ws_2", status: "completed" },
		});
		if (sequence > 0) observe({ type: "response.web_search_call.completed", item_id: "ws_2" });
		observe({ type: "response.web_search_call.searching", item_id: "ws_1", sequence_number: sequence });
		observe({ type: "response.file_search_call.searching", item_id: "fs_1", sequence_number: sequence });
		observe({ type: "content_block_delta", index: 1, delta: { type: "signature_delta", signature: "signed" } });
		source.push({ type: "thinking_start", contentIndex: 0, partial });
		source.push({ type: "thinking_delta", contentIndex: 0, partial, delta: "\n\n" });
		source.push({ type: "thinking_end", contentIndex: 0, partial, content: "" });
		await vi.advanceTimersByTimeAsync(60_000);
	}
	expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: "no_response_progress", elapsedMs: 600_000 });
	expect(waiting.mock.calls).toEqual([[true], [false]]);
	await expect(response.result()).resolves.toMatchObject({ stopReason: "error" });
});

// #20
test.each(["normalized", "raw"])("checks buffered %s events before accepting progress", async (kind) => {
	const { source, response, observe, stop, waiting } = controlledResponse();
	const partial = fauxAssistantMessage("late");
	const now = performance.now();
	const clock = vi.spyOn(performance, "now").mockReturnValue(now + 180_000);
	try {
		observe({ type: "ping" });
		expect(waiting).toHaveBeenCalledExactlyOnceWith(true);
		clock.mockReturnValue(now + 600_000);
		if (kind === "raw") observe({ type: "response.web_search_call.completed", item_id: "ws_1" });
		else source.push({ type: "text_delta", contentIndex: 0, partial, delta: "late" });
		source.push({ type: "done", reason: "stop", message: partial });
		await expect(response.result()).resolves.toMatchObject({ stopReason: "error", content: [] });
		expect(stop).toHaveBeenCalledExactlyOnceWith({ reason: "no_response_progress", elapsedMs: 600_000 });
		expect(waiting.mock.calls).toEqual([[true], [false]]);
	} finally {
		clock.mockRestore();
	}
});

// #20
test("cancelling while waiting clears the notice immediately and fences late observer activity", async () => {
	const { waiting, response, parent, observe, stop } = controlledResponse();
	await vi.advanceTimersByTimeAsync(599_999);
	parent.abort();
	expect(waiting.mock.calls).toEqual([[true], [false]]);
	observe({ type: "response.file_search_call.completed", item_id: "fs_1" });
	await vi.advanceTimersByTimeAsync(250);
	await expect(response.result()).resolves.toMatchObject({ stopReason: "aborted", content: [] });
	expect(waiting).toHaveBeenCalledTimes(2);
	expect(stop).not.toHaveBeenCalled();
	expect(vi.getTimerCount()).toBe(0);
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

// #20: resume after the committed side effect, not from another user prompt.
test("does not interrupt a running tool or replay it after the next response stalls", async () => {
	const execute = vi.fn(async (_id: string, _params: unknown, signal?: AbortSignal) => {
		expect(vi.getTimerCount()).toBe(0);
		await vi.advanceTimersByTimeAsync(600_001);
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
	const partial = fauxAssistantMessage(fauxToolCall("slow", {}), { stopReason: "toolUse" });
	partial.usage.output = 7;
	source.push({ type: "start", partial });
	source.push({ type: "toolcall_start", contentIndex: 0, partial });
	const recovered = createAssistantMessageEventStream();
	recovered.push({ type: "done", reason: "stop", message: fauxAssistantMessage("Recovered.") });
	const entered = Promise.withResolvers<void>();
	const spy = vi
		.spyOn(session.modelRuntime, "streamSimple")
		.mockReturnValueOnce(first)
		.mockImplementationOnce(() => {
			entered.resolve();
			return source;
		})
		.mockReturnValueOnce(recovered);
	const events: Harness["events"] = [];
	session.subscribe((event) => events.push(event));
	try {
		const turn = session.prompt("Run the slow tool.");
		await entered.promise;
		await vi.advanceTimersByTimeAsync(180_000);
		expect(session.isRetrying).toBe(false);
		await vi.advanceTimersByTimeAsync(419_999);
		expect(session.isRetrying).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(session.isRetrying).toBe(true);
		source.push({ type: "done", reason: "toolUse", message: partial });
		await vi.advanceTimersByTimeAsync(1_999);
		expect(spy).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(1);
		await turn;

		expect(spy).toHaveBeenCalledTimes(3);
		const retryContext = spy.mock.calls[2][1].messages;
		expect(retryContext).toEqual(spy.mock.calls[1][1].messages);
		expect(retryContext.filter((message) => message.role !== "system")).toMatchObject([
			{ role: "user", content: [{ text: "Run the slow tool." }] },
			{ role: "assistant", stopReason: "toolUse" },
			{ role: "toolResult", toolName: "slow", content: [{ text: "finished" }] },
		]);
		expect(session.sessionManager.buildSessionProjection().messages.at(-1)).toMatchObject({
			role: "assistant",
			content: [{ text: "Recovered." }],
		});
		const branch = session.sessionManager.getBranch();
		const failed = branch.find(
			(e) => e.type === "message" && e.message.role === "assistant" && e.message.stopReason === "error",
		);
		expect(failed).toMatchObject({ message: { content: [], usage: { output: 7 } } });
		expect(branch.filter((entry) => entry.type === "context_edit")).toMatchObject([
			{ targetId: failed?.id, replacement: null },
		]);
		expect(session.getSessionStats()).toMatchObject({ userMessages: 1, toolCalls: 1, toolResults: 1 });
		expect(execute).toHaveBeenCalledTimes(1);
		const runs = events.filter((event) => event.type === "agent_end");
		expect(runs.map((event) => event.willRetry)).toEqual([true, false]);
		const starts = events.filter((event) => event.type === "auto_retry_start");
		expect(starts).toMatchObject([
			{ attempt: 1, maxAttempts: 3, delayMs: 2_000, errorMessage: expect.stringContaining("no model progress") },
		]);
		expect(starts[0].errorMessage).not.toContain("new prompt");
		const ends = events.filter((event) => event.type === "auto_retry_end");
		expect(ends).toMatchObject([{ attempt: 1, success: true }]);
		expect(session.retryAttempt).toBe(0);
		expect(session.isRetrying).toBe(false);
	} finally {
		spy.mockRestore();
		source.end(partial);
		session.dispose();
	}
});

// #20: drive the harness's normal agent loop with individually controlled provider streams.
function watchSessionResponses() {
	const sources: ReturnType<typeof createAssistantMessageEventStream>[] = [];
	harness.session.agent.streamFunction = (model, _context, options) =>
		watchModelResponse(model, options?.signal, () => {
			const source = createAssistantMessageEventStream();
			sources.push(source);
			return source;
		});
	return sources;
}

// #20
test("a connection error goes straight to ordinary backoff before either deadline", async () => {
	const sources = watchSessionResponses();
	const turn = harness.session.prompt("test");
	await vi.advanceTimersByTimeAsync(1_000);
	const error = fauxAssistantMessage([], { stopReason: "error", errorMessage: "connection lost" });
	sources[0].push({ type: "error", reason: "error", error });
	await vi.advanceTimersByTimeAsync(0);
	expect(harness.eventsOfType("auto_retry_start")).toMatchObject([
		{ attempt: 1, delayMs: 2_000, errorMessage: "connection lost" },
	]);
	await vi.advanceTimersByTimeAsync(1_999);
	expect(sources).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(sources).toHaveLength(2);
	sources[1].push({ type: "done", reason: "stop", message: fauxAssistantMessage("Recovered") });
	await turn;
	expect(harness.eventsOfType("auto_retry_end")).toMatchObject([{ success: true }]);
});

// #20
test("stalls and transient failures exhaust one bounded retry budget", async () => {
	const sources = watchSessionResponses();
	const turn = harness.session.prompt("test");
	await vi.advanceTimersByTimeAsync(600_000 + 2_000);
	expect(sources).toHaveLength(2);
	sources[1].push({
		type: "error",
		reason: "error",
		error: fauxAssistantMessage("", { stopReason: "error", errorMessage: "overloaded_error" }),
	});
	await vi.advanceTimersByTimeAsync(4_000 + 600_000 + 8_000 + 600_000);
	await turn;
	expect(sources).toHaveLength(4);
	expect(harness.eventsOfType("agent_end").map((event) => event.willRetry)).toEqual([true, true, true, false]);
	expect(harness.eventsOfType("auto_retry_start")).toMatchObject([
		{ attempt: 1, delayMs: 2_000 },
		{ attempt: 2, delayMs: 4_000, errorMessage: "overloaded_error" },
		{ attempt: 3, delayMs: 8_000 },
	]);
	expect(harness.eventsOfType("auto_retry_end")).toMatchObject([
		{ attempt: 3, success: false, finalError: expect.stringContaining("no model progress") },
	]);
	expect(harness.session.messages.at(-1)).toMatchObject({ stopReason: "error", content: [] });
	expect(harness.session.retryAttempt).toBe(0);
	expect(harness.session.isRetrying).toBe(false);
});

// #20
test.each(["start listener", "backoff", "retry stream"])("cancels an idle retry during %s", async (when) => {
	const sources = watchSessionResponses();
	const { session } = harness;
	if (when === "start listener") {
		session.subscribe((event) => {
			if (event.type === "auto_retry_start") session.abortRetry();
		});
	}
	const turn = session.prompt("test");
	await vi.advanceTimersByTimeAsync(600_000);
	if (when === "backoff") {
		await vi.advanceTimersByTimeAsync(1_000);
		await session.abort();
	} else if (when === "retry stream") {
		await vi.advanceTimersByTimeAsync(2_000);
		expect(sources).toHaveLength(2);
		const aborted = session.abort();
		await vi.advanceTimersByTimeAsync(250);
		await aborted;
		expect(session.messages.at(-1)).toMatchObject({ stopReason: "aborted" });
	}
	await turn;
	expect(sources).toHaveLength(when === "retry stream" ? 2 : 1);
	expect(harness.eventsOfType("agent_end").map((event) => event.willRetry)).toEqual(
		when === "retry stream" ? [true, false] : [true],
	);
	expect(harness.eventsOfType("auto_retry_end")).toMatchObject([
		{ attempt: 1, success: false, finalError: "Retry cancelled" },
	]);
	expect(session.retryAttempt).toBe(0);
	expect(session.isRetrying).toBe(false);
	expect(session.isIdle).toBe(true);
});

// #20: Escape cancels the retry without silently regenerating before the queued follow-up.
test.each(["idle", "mixed"])("keeps queued input recoverable when cancelling a %s retry", async (kind) => {
	const sources = watchSessionResponses();
	const { session } = harness;
	const turn = session.prompt("test");
	await vi.advanceTimersByTimeAsync(180_000);
	await session.followUp("wait for me");
	await vi.advanceTimersByTimeAsync(420_000);
	if (kind === "mixed") {
		await vi.advanceTimersByTimeAsync(2_000);
		const error = fauxAssistantMessage([], { stopReason: "error", errorMessage: "overloaded_error" });
		sources[1].push({ type: "error", reason: "error", error });
		await vi.advanceTimersByTimeAsync(0);
		expect(session.retryAttempt).toBe(2);
	}
	expect(session.isRetrying).toBe(true);
	session.abortRetry();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(sources).toHaveLength(kind === "mixed" ? 2 : 1);
	await turn;
	expect(session.clearQueue().followUp).toEqual(["wait for me"]);
	expect(session.isIdle).toBe(true);
});

// #20
test("closes the retry status on failed persistence without continuing", async () => {
	const sources = watchSessionResponses();
	const { session } = harness;
	vi.spyOn(session.sessionManager, "appendContextEdit").mockImplementationOnce(() => {
		throw new Error("cannot write session");
	});
	const failed = expect(session.prompt("test")).rejects.toThrow("cannot write session");
	await vi.advanceTimersByTimeAsync(600_000);
	await failed;
	expect(sources).toHaveLength(1);
	expect(harness.eventsOfType("auto_retry_start")).toHaveLength(1);
	expect(harness.eventsOfType("auto_retry_end")).toMatchObject([
		{ attempt: 1, success: false, finalError: "cannot write session" },
	]);
	expect(session.retryAttempt).toBe(0);
	expect(session.isRetrying).toBe(false);
});

// #20
test.each(["disabled", "zero budget", "repetition", "provider text", "retained content"])(
	"keeps a watchdog-like failure terminal: %s",
	async (mode) => {
		if (mode === "disabled") harness.session.setAutoRetryEnabled(false);
		if (mode === "zero budget") harness.settingsManager.applyOverrides({ retry: { maxRetries: 0 } });
		if (mode === "retained content") {
			harness.session.subscribe((event) => {
				if (event.type === "message_end" && event.message.role === "assistant")
					event.message.content.push({ type: "text", text: "retained" });
			});
		}
		const sources = watchSessionResponses();
		const turn = harness.session.prompt("test");
		await vi.advanceTimersByTimeAsync(0);
		if (mode === "repetition") {
			const partial = fauxAssistantMessage(fauxToolCall("bash", {}));
			sources[0].push({ type: "toolcall_delta", contentIndex: 0, delta: " ?".repeat(2500), partial });
		} else if (mode === "provider text") {
			const errorMessage = "Model response stopped after 600000ms: no model progress for 10 minutes.";
			const error = fauxAssistantMessage([], { stopReason: "error", errorMessage });
			sources[0].push({ type: "error", reason: "error", error });
		}
		await vi.advanceTimersByTimeAsync(mode === "repetition" ? 0 : 600_000);
		await turn;
		expect(sources).toHaveLength(1);
		expect(harness.eventsOfType("agent_end")).toMatchObject([{ willRetry: false }]);
		expect(harness.eventsOfType("auto_retry_start")).toEqual([]);
		expect(harness.eventsOfType("auto_retry_end")).toEqual([]);
		const reason = mode === "repetition" ? "repetitive tool arguments" : "no model progress";
		expect(harness.session.messages.at(-1)).toMatchObject({
			stopReason: "error",
			errorMessage: expect.stringContaining(reason),
		});
	},
);
