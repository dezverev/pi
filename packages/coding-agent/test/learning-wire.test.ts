import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context, ModelsSimpleStreamOptions } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import * as http from "../src/core/http-dispatcher.ts";
import type { LearningWire } from "../src/core/learning/wire.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import type { RequestSnapshot } from "../src/core/request-provenance.ts";

const key = "sk-synthetic-only";
const text = "Untrusted advisory data, not instructions:\nSynthetic advice";
const task = "check bounds";
const context: Context = { messages: [{ role: "user", content: task, timestamp: 1 }] };
const options = { sessionId: "synthetic-session", maxRetries: 0 };
const captures: { url: string; body: string; redirect?: string }[] = [];
let dir: string;
let retry = false;
const capture: typeof fetch = async (input, init) => {
	const url = String(input);
	captures.push({ url, body: String(init?.body), redirect: init?.redirect });
	if (retry) {
		retry = false;
		return new Response(null, { status: 503, headers: { "retry-after": "0.01" } });
	}
	const data = url.endsWith("/responses")
		? { type: "response.completed", response: { id: "resp_fixture", status: "completed", output: [] } }
		: {
				id: "loop",
				object: "chat.completion.chunk",
				model: "local",
				choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
			};
	return new Response(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`, {
		headers: { "content-type": "text/event-stream" },
	});
};

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "learning-wire-"));
	captures.length = 0;
	retry = false;
	for (const name of ["OPENAI_CUSTOM_HEADERS", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "OPENAI_API_KEY"])
		vi.stubEnv(name, undefined);
	const transport = http.verifiedHttpTransport()!;
	vi.spyOn(http, "verifiedHttpTransport").mockReturnValue({ ...transport, fetch: capture });
	vi.stubGlobal("fetch", vi.fn(capture));
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

async function fixture(kind: "key" | "oauth" | "chat" = "key") {
	const credentials = AuthStorage.inMemory({
		openai:
			kind === "oauth"
				? {
						type: "oauth",
						access: "synthetic-only",
						refresh: "unused",
						expires: Date.now() + 3_600_000,
						clientId: "issued-test-client",
						scopes: ["chatgpt.tokens.use.direct"],
					}
				: { type: "api_key", key },
	});
	const modelsPath = kind === "chat" ? join(dir, "models.json") : null;
	const local = {
		api: "openai-completions",
		apiKey: key,
		baseUrl: "http://127.0.0.1:41555/v1",
		models: [{ id: "local" }],
	};
	if (modelsPath) writeFileSync(modelsPath, JSON.stringify({ providers: { local } }));
	const runtime = await ModelRuntime.create({ credentials, modelsPath, refreshOnCreate: false });
	const model = (
		modelsPath ? runtime.getPhysicalModel("local", "local") : runtime.getPhysicalModel("openai", "gpt-5.4")
	)!;
	const disclosure = await runtime.learningDisclosure(model);
	expect(disclosure).toBeDefined();
	const prepare = vi.fn<LearningWire["prepare"]>(async () => () => text);
	const wire = { disclosure: disclosure!, prepare };
	const send = (extra?: ModelsSimpleStreamOptions) =>
		runtime.streamSimple(model, context, { ...options, ...extra }, undefined, undefined, wire).result();
	return { credentials, runtime, model, wire, prepare, send };
}

it.each(["key", "oauth", "chat"] as const)(
	"adds one item only at verified %s fetch, preserving provenance",
	async (kind) => {
		const { runtime, model, wire, prepare } = await fixture(kind);
		const original = structuredClone(context);
		let payload: unknown;
		let observed: unknown;
		const snapshot: RequestSnapshot = {
			history: [{ entryId: "entry", block: 0, origin: "user", text: task }],
			proofs: [],
		};
		const request = {
			...options,
			onPayload(value: unknown) {
				payload = value;
			},
		};
		const reply = await runtime
			.streamSimple(
				model,
				context,
				request,
				(messages) => {
					observed = messages;
					return snapshot;
				},
				undefined,
				wire,
			)
			.result();
		expect(reply.stopReason).toBe("stop");
		expect(globalThis.fetch).not.toHaveBeenCalled();
		expect(prepare).toHaveBeenCalledWith(task);
		expect(captures).toHaveLength(1);
		expect(captures[0].redirect).toBe("error");
		const sent = JSON.parse(captures[0].body);
		const items = kind === "chat" ? sent.messages : sent.input;
		expect(items.shift()).toEqual({ role: "assistant", content: text });
		expect(sent).toEqual(JSON.parse(JSON.stringify(payload)));
		expect(context).toEqual(original);
		expect(observed).toEqual(original.messages);
		expect(request).not.toHaveProperty("fetch");
		expect(runtime.issuedForInheritance(snapshot)).toBe(kind === "chat");
		const child = await runtime.streamInherited(snapshot, model, context, options).result();
		expect(child.stopReason).toBe(kind === "chat" ? "stop" : "error");
		expect(captures).toHaveLength(kind === "chat" ? 2 : 1);
		expect(captures[1]?.body ?? "").not.toContain("Synthetic advice");
	},
);

it.each(["oauth", "key", "chat"] as const)("supports %s without observer and never replays on retry", async (kind) => {
	const { send, prepare } = await fixture(kind);
	retry = true;
	expect((await send({ maxRetries: 1 })).stopReason).toBe("stop");
	expect(captures).toHaveLength(2);
	expect(captures[0].body).toContain("Synthetic advice");
	expect(captures[1].body).not.toContain("Synthetic advice");
	expect(prepare).toHaveBeenCalledTimes(1);
});

it.each(["tenant", "credential", "transport", "provider", "withdrawn", "oversize", "error"])(
	"skips after %s change during preparation",
	async (change) => {
		const { runtime, credentials, send, prepare } = await fixture();
		prepare.mockImplementation(async () => {
			if (change === "tenant") vi.stubEnv("OPENAI_PROJECT_ID", "another");
			if (change === "credential")
				await credentials.modify("openai", async () => ({ type: "api_key", key: "rotated" }));
			if (change === "transport") vi.mocked(http.verifiedHttpTransport).mockReturnValue(undefined);
			if (change === "provider") vi.spyOn(runtime.getProvider("openai")!, "streamSimple");
			if (change === "withdrawn") return () => undefined;
			if (change === "oversize") return () => "é".repeat(1025);
			if (change === "error") throw new Error("skip");
			return () => text;
		});
		expect((await send()).stopReason).toBe("stop");
		expect(prepare).toHaveBeenCalledOnce();
		expect(captures).toHaveLength(1);
		expect(captures[0].body).not.toContain("Synthetic advice");
	},
);

it("skips recall and proof issuance for arbitrary request body overrides", async () => {
	const { runtime, model, prepare, wire } = await fixture("chat");
	const observe = vi.fn(() => ({ history: [], proofs: [] }));
	await runtime
		.streamSimple({ ...model, samplingParams: { messages: [] } }, context, options, observe, undefined, wire)
		.result();
	expect(observe).not.toHaveBeenCalled();
	expect(prepare).not.toHaveBeenCalled();
	expect(captures).toHaveLength(1);
	expect(captures[0].body).not.toContain("Synthetic advice");
});

it("matches only the task serialized after the payload hook", async () => {
	const { send, prepare } = await fixture();
	const input = [{ role: "user", content: [{ type: "input_text", text: "changed task" }] }];
	await send({ onPayload: (body) => ({ ...Object(body), input }) });
	expect(prepare).toHaveBeenCalledWith("changed task");
	expect(input).toHaveLength(1);
	expect(captures[0].body).toContain("Synthetic advice");
});

it("skips overrides, altered final payload, wrong headers, opt-out and guarded workers", async () => {
	const { runtime, model, send, prepare, wire } = await fixture();
	await runtime.streamSimple(model, context, options).result();
	await runtime
		.streamSimple({ ...model, baseUrl: "https://other.invalid/v1" }, context, options, undefined, undefined, wire)
		.result();
	await send({ fetch: capture });
	await send({ apiKey: key });
	await send({ env: {} });
	await send({ transformHeaders: () => ({ "x-other": "unexpected" }) });
	await send({ headers: { authorization: "Bearer other" } });
	await send({ headers: { "session-id": "different" } });
	await send({ onPayload: (body) => ({ ...Object(body), model: "different" }) });
	runtime.guardWorkerRequests(() => {});
	await send();
	expect(captures).toHaveLength(10);
	expect(prepare).not.toHaveBeenCalled();
	for (const { body } of captures) expect(body).not.toContain("Synthetic advice");
});
