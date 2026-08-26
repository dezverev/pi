import {
	type Context,
	createAssistantMessageEventStream,
	fauxAssistantMessage,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "../harness.ts";

describe("issue #1 tool-heavy compaction summaries", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) {
			harnesses.pop()?.cleanup();
		}
	});

	it("compacts a large tool-heavy session with bounded excerpts and configured transport", async () => {
		const harness = await createHarness({
			settings: { compaction: { keepRecentTokens: 1 }, transport: "sse" },
		});
		harnesses.push(harness);

		harness.sessionManager.appendMessage({ role: "user", content: "inspect the project", timestamp: 1 });
		for (let index = 0; index < 400; index++) {
			const assistant = fauxAssistantMessage("", { timestamp: index * 2 + 2 });
			assistant.content = [
				{ type: "thinking", thinking: "reasoning ".repeat(500) },
				{
					type: "toolCall",
					id: `call-${index}`,
					name: "read",
					arguments: { path: `src/file-${index}.ts`, metadata: "argument ".repeat(500) },
				},
			];
			harness.sessionManager.appendMessage(assistant);
			harness.sessionManager.appendMessage({
				role: "toolResult",
				toolCallId: `call-${index}`,
				toolName: "read",
				content: [{ type: "text", text: "result ".repeat(1000) }],
				isError: false,
				timestamp: index * 2 + 3,
			});
		}
		harness.sessionManager.appendMessage({ role: "user", content: "continue", timestamp: 1000 });
		harness.sessionManager.appendMessage(fauxAssistantMessage("recent response", { timestamp: 1001 }));
		harness.session.agent.state.messages = harness.sessionManager.buildSessionContext().messages;

		const requestContexts: Context[] = [];
		const requestOptions: SimpleStreamOptions[] = [];
		harness.session.agent.streamFunction = (model, context, options) => {
			requestContexts.push(context);
			requestOptions.push(options ?? {});
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				stream.push({
					type: "done",
					reason: "stop",
					message: {
						...fauxAssistantMessage("bounded summary"),
						api: model.api,
						provider: model.provider,
						model: model.id,
					},
				});
			});
			return stream;
		};

		const result = await harness.session.compact();
		const serializedRequests = requestContexts.map((context) => JSON.stringify(context));

		expect(result.summary).toContain("bounded summary");
		expect(requestOptions.every((options) => options.transport === "sse")).toBe(true);
		expect(
			serializedRequests.some((request) =>
				request.includes("additional assistant/tool excerpts omitted after 100000 characters"),
			),
		).toBe(true);
		expect(Math.max(...serializedRequests.map((request) => request.length))).toBeLessThan(120_000);
	});
});
