import { afterEach, assert, describe, expect, it, vi } from "vitest";
import { stream } from "../src/api/openai-responses.ts";
import type { Model } from "../src/types.ts";
import { normalizeContext } from "../src/utils/transcript.ts";

const model: Model<"openai-responses"> = {
	id: "gpt-5-mini",
	name: "GPT-5 Mini",
	api: "openai-responses",
	provider: "openai",
	baseUrl: "https://private.invalid/v1",
	reasoning: true,
	input: ["text"],
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 400000,
	maxTokens: 128000,
};
const context = normalizeContext({
	messages: [{ role: "user", content: [{ type: "text", text: "private prompt" }], timestamp: 0 }],
});
const options = { apiKey: "sk-private", maxRetries: 0, env: { PI_OPENAI_TRANSPORT_DIAGNOSTICS: "1" } };

function completed() {
	const event = { type: "response.completed", response: { id: "private-id", status: "completed", output: [] } };
	return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { "content-type": "text/event-stream" } });
}

afterEach(() => {
	vi.unstubAllEnvs();
	vi.unstubAllGlobals();
});

describe("OpenAI Responses transport diagnostics", () => {
	it("requires opt-in and the openai provider", async () => {
		vi.stubEnv("PI_OPENAI_TRANSPORT_DIAGNOSTICS", undefined);
		const fetch = vi.fn(async () => completed());
		const off = await stream(model, context, { apiKey: options.apiKey, fetch }).result();
		const other = await stream({ ...model, provider: "openrouter" }, context, { ...options, fetch }).result();
		expect(fetch).toHaveBeenCalledTimes(2);
		for (const result of [off, other]) {
			expect(result.stopReason).toBe("stop");
			expect(result.diagnostics).toBeUndefined();
		}
	});

	it("does not record an attempt when the payload hook fails", async () => {
		const fetch = vi.fn(async () => completed());
		const result = await stream(model, context, {
			...options,
			fetch,
			onPayload() {
				throw new Error("private");
			},
		}).result();
		expect(result.stopReason).toBe("error");
		expect(fetch).not.toHaveBeenCalled();
		expect(result.diagnostics).toBeUndefined();
	});

	it("counts the final SDK body once and retains only timing, runtime, size and status", async () => {
		const toJSON = vi.fn(() => "private 中文");
		const onResponse = vi.fn();
		const fetch = vi.fn(async (_input: unknown, _init?: RequestInit) => completed());
		vi.stubGlobal("fetch", fetch);
		const before = Date.now();
		const result = await stream(model, context, {
			...options,
			onPayload: (payload) => ({ ...(payload as object), instructions: { toJSON } }),
			onResponse,
		}).result();
		expect(result.stopReason).toBe("stop");
		expect(onResponse).toHaveBeenCalledOnce();
		expect(fetch).toHaveBeenCalledOnce();
		expect(toJSON).toHaveBeenCalledOnce();
		const init = fetch.mock.calls[0][1];
		const body = init?.body as string;
		expect(body).toContain("private 中文");
		expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-private");
		expect(result.diagnostics).toStrictEqual([
			{
				type: "openai_transport",
				timestamp: expect.any(Number),
				details: {
					attempt: 1,
					runtime: process.versions.bun ? "bun" : "node",
					runtimeVersion: process.versions.bun ?? process.versions.node,
					requestBytes: new TextEncoder().encode(body).length,
					elapsedMs: expect.any(Number),
					outcome: "headers",
					status: 200,
				},
			},
		]);
		const diagnostic = result.diagnostics?.[0];
		assert.isDefined(diagnostic);
		expect(diagnostic.timestamp).toBeGreaterThanOrEqual(before);
		expect(diagnostic.timestamp).toBeLessThanOrEqual(Date.now());
		expect(Number.isInteger(diagnostic.details?.elapsedMs)).toBe(true);
		expect(diagnostic.details?.elapsedMs).toBeGreaterThanOrEqual(0);
	});

	it("records HTTP errors and subsequent provider retries separately", async () => {
		const fetch = vi
			.fn(async () => completed())
			.mockResolvedValueOnce(new Response("private error", { status: 503, headers: { "retry-after-ms": "1" } }));
		const result = await stream(model, context, { ...options, maxRetries: 1, fetch }).result();
		expect(result.stopReason).toBe("stop");
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(result.diagnostics).toMatchObject([
			{ details: { attempt: 1, outcome: "headers", status: 503 } },
			{ details: { attempt: 2, outcome: "headers", status: 200 } },
		]);
	});

	it.each([
		{ error: { code: "EPROTO" }, code: "EPROTO" },
		{ error: new Error("private", { cause: { code: "ECONNRESET" } }), code: "ECONNRESET" },
		{
			error: new TypeError("fetch failed", { cause: { code: "ERR_SSL_WRONG_VERSION_NUMBER" } }),
			code: "ERR_SSL_WRONG_VERSION_NUMBER",
		},
		{ error: { code: "ERR_SSL_private", message: "private" }, code: undefined },
		{
			error: Object.defineProperty(new Error("private"), "code", {
				get() {
					throw new Error("private");
				},
			}),
			code: undefined,
		},
	])("keeps only safe failure metadata (case %#)", async ({ error, code }) => {
		const fetch = vi.fn(async () => {
			throw error;
		});
		const result = await stream(model, context, { ...options, fetch }).result();
		expect(fetch).toHaveBeenCalledOnce();
		expect(result.stopReason).toBe("error");
		expect(result.diagnostics).toMatchObject([
			{ type: "openai_transport", details: { attempt: 1, outcome: "failed", requestBytes: expect.any(Number) } },
		]);
		const diagnostic = result.diagnostics?.[0];
		assert.isDefined(diagnostic);
		expect(diagnostic.details?.code).toBe(code);
		expect(diagnostic.details).not.toHaveProperty("status");
		expect(diagnostic).not.toHaveProperty("error");
		expect(JSON.stringify(diagnostic)).not.toContain("private");
	});

	it("recognizes AbortError without a caller signal", async () => {
		const result = await stream(model, context, {
			...options,
			fetch: async () => {
				throw new DOMException("private", "AbortError");
			},
		}).result();
		expect(result.diagnostics).toMatchObject([{ details: { outcome: "aborted" } }]);
	});

	it("recognizes cancellation by signal even for a generic rejection", async () => {
		const controller = new AbortController();
		const result = await stream(model, context, {
			...options,
			signal: controller.signal,
			fetch: async () => {
				controller.abort();
				throw new Error("cancelled");
			},
		}).result();
		expect(result.stopReason).toBe("aborted");
		expect(result.diagnostics).toMatchObject([{ details: { outcome: "aborted" } }]);
	});

	it("keeps headers when the stream ends prematurely", async () => {
		const result = await stream(model, context, { ...options, fetch: async () => new Response("") }).result();
		expect(result.stopReason).toBe("error");
		expect(result.errorMessage).toContain("before a terminal response event");
		expect(result.diagnostics).toMatchObject([{ details: { outcome: "headers", status: 200 } }]);
	});
});
