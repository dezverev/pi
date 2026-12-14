import assert from "node:assert/strict";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { convertToLlm } from "../src/core/messages.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { RequestProvenance } from "../src/core/request-provenance.ts";
import { SessionManager } from "../src/core/session-manager.ts";

// The adapter infers ChatGPT sign-in from token shape, not the resolved credential type.
// A serialized limit is evidence about this parent request only, never inheritance authority.
export const cases = [
	{ kind: "api_key", prefix: true, budget: 512, serialized: 512 },
	{ kind: "oauth", prefix: false, budget: 512, serialized: undefined },
	{ kind: "api_key", prefix: false, budget: 512, serialized: undefined },
	{ kind: "oauth", prefix: true, budget: 512, serialized: 512 },
	{ kind: "api_key", prefix: true, budget: 1, serialized: 16 },
	{ kind: "api_key", prefix: true, budget: 512, serialized: undefined, unsupported: true },
] as const;

function parentResponse() {
	const item = {
		type: "message",
		id: "msg_fixture",
		role: "assistant",
		content: [{ type: "output_text", text: "parent reply", annotations: [] }],
	};
	const events = [
		{ type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
		{ type: "response.output_item.done", output_index: 0, item },
		{ type: "response.completed", response: { id: "resp_fixture", status: "completed", output: [item] } },
	];
	return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
		headers: { "content-type": "text/event-stream" },
	});
}

export async function exerciseResponses(testCase: (typeof cases)[number]) {
	const { kind, prefix, budget, serialized } = testCase;
	const token = prefix ? "sk-synthetic-only" : "synthetic-only";
	const credentials = AuthStorage.inMemory({
		openai:
			kind === "oauth"
				? { type: kind, access: token, refresh: "unused", expires: Date.now() + 3_600_000 }
				: { type: kind, key: token },
	});
	const original = globalThis.fetch;
	let attempts = 0;
	let wire: Record<string, unknown> | undefined;
	// Passing options.fetch would bypass ModelRuntime's beforeSend observer.
	globalThis.fetch = async (input, init) => {
		attempts++;
		assert.equal(attempts, 1);
		assert.ok(String(input) === "https://api.openai.com/v1/responses");
		assert.equal(init?.method, "POST");
		const headers = new Headers(init?.headers);
		assert.ok(headers.get("authorization") === `Bearer ${token}`);
		assert.equal(headers.has("chatgpt-account-id"), false);
		assert.ok(typeof init?.body === "string");
		wire = JSON.parse(init.body);
		return parentResponse();
	};
	try {
		const runtime = await ModelRuntime.create({ credentials, modelsPath: null, allowModelNetwork: false });
		const stock = runtime.getPhysicalModel("openai", "gpt-5.4");
		assert.ok(stock);
		assert.equal(stock.api, "openai-responses");
		const model = "unsupported" in testCase ? { ...stock, compat: { supportsMaxOutputTokens: false } } : stock;
		const resolution = await runtime.getAuth(model);
		assert.equal(runtime.isUsingOAuth("openai"), kind === "oauth");
		assert.equal(resolution?.source, kind === "oauth" ? "OAuth" : "stored credential");
		assert.ok(resolution?.auth.apiKey === token);

		const session = SessionManager.inMemory();
		session.appendMessage({ role: "user", content: "parent evidence", timestamp: 1 });
		const projection = session.buildSessionProjection();
		const trace = new RequestProvenance({ sidetask: true, backgroundExecution: false });
		trace.begin(projection);
		const input = structuredClone(projection.messages);
		trace.transform(projection.messages)?.cloned(input);
		const messages = convertToLlm(input);
		trace.converted(input, messages);
		const issue = trace.prepareSend(() => true);
		assert.ok(issue);
		let trusted = false;
		const options = { maxTokens: budget, maxRetries: 0 };
		const reply = await runtime
			.streamSimple(model, { messages }, options, (sent, request, dispatch) => {
				trusted = runtime.isTrustedTextDispatch(dispatch);
				assert.ok(request.apiKey === token);
				return issue.send(sent);
			})
			.result();
		assert.equal(reply.stopReason, "stop");
		assert.ok(reply.content.some((part) => part.type === "text" && part.text === "parent reply"));
		assert.equal(trusted, true);
		assert.equal(attempts, 1);
		assert.ok(wire);
		assert.equal(wire.model, stock.id);
		assert.ok(JSON.stringify(wire.input).includes("parent evidence"));
		assert.equal(Object.hasOwn(wire, "max_output_tokens"), serialized !== undefined);
		assert.equal(wire.max_output_tokens, serialized);
		assert.equal(Object.hasOwn(wire, "max_tokens"), false);
		assert.equal(Object.hasOwn(wire, "max_completion_tokens"), false);

		issue.bind(reply);
		const snapshot = trace.forIssue(reply);
		assert.ok(snapshot);
		assert.ok(snapshot.history);
		assert.equal(snapshot.history[0].text, "parent evidence");
		assert.equal(runtime.issuedForInheritance(snapshot), false);
		assert.equal(runtime.inheritedPhysicalModel(snapshot), undefined);
		const content = `child:${snapshot.history[0].text}`;
		const child = await runtime
			.streamInherited(snapshot, model, { messages: [{ role: "user", content, timestamp: 2 }] }, options)
			.result();
		assert.equal(attempts, 1);
		assert.equal(child.stopReason, "error");
		assert.ok(child.errorMessage?.includes("use explicit context instead"));
	} finally {
		globalThis.fetch = original;
	}
}

if (import.meta.main) {
	for (const testCase of cases) {
		await exerciseResponses(testCase);
		console.log("parent answered; inheritance refused without send", testCase);
	}
}
