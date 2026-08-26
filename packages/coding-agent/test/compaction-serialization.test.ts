import type { Message } from "@earendil-works/pi-ai";
import { describe, expect, it } from "vitest";
import { serializeConversation } from "../src/core/compaction/utils.ts";

describe("serializeConversation", () => {
	it("should truncate long tool results", () => {
		const longContent = "x".repeat(5000);
		const messages: Message[] = [
			{
				role: "toolResult",
				toolCallId: "tc1",
				toolName: "read",
				content: [{ type: "text", text: longContent }],
				isError: false,
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).toContain("[Tool result]:");
		expect(result).toContain("[... 4700 more characters truncated]");
		expect(result).not.toContain("x".repeat(301));
		expect(result).toContain("x".repeat(300));
	});

	it("should not truncate short tool results", () => {
		const shortContent = "x".repeat(200);
		const messages: Message[] = [
			{
				role: "toolResult",
				toolCallId: "tc1",
				toolName: "read",
				content: [{ type: "text", text: shortContent }],
				isError: false,
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).toBe(`[Tool result]: ${shortContent}`);
		expect(result).not.toContain("truncated");
	});

	it("should bound thinking blocks and tool-call arguments", () => {
		const messages: Message[] = [
			{
				role: "assistant",
				content: [
					{ type: "thinking", thinking: "t".repeat(1000) },
					{ type: "toolCall", id: "tc1", name: "write", arguments: { content: "a".repeat(1000) } },
				],
				api: "anthropic",
				provider: "anthropic",
				model: "test",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).toContain("t".repeat(200));
		expect(result).not.toContain("t".repeat(201));
		expect(result).toContain("a".repeat(290));
		expect(result).not.toContain("a".repeat(301));
	});

	it("should cap aggregate assistant and tool excerpts", () => {
		const messages: Message[] = Array.from({ length: 1000 }, (_, index) => ({
			role: "toolResult" as const,
			toolCallId: `tc${index}`,
			toolName: "read",
			content: [{ type: "text" as const, text: "x".repeat(5000) }],
			isError: false,
			timestamp: index,
		}));

		const result = serializeConversation(messages);

		expect(result).toContain("additional assistant/tool excerpts omitted after 100000 characters");
		expect(result.length).toBeLessThan(101_000);
	});

	it("should not truncate assistant or user messages", () => {
		const longText = "y".repeat(5000);
		const messages: Message[] = [
			{
				role: "user",
				content: [{ type: "text", text: longText }],
				timestamp: Date.now(),
			},
			{
				role: "assistant",
				content: [{ type: "text", text: longText }],
				api: "anthropic",
				provider: "anthropic",
				model: "test",
				usage: {
					input: 0,
					output: 0,
					cacheRead: 0,
					cacheWrite: 0,
					totalTokens: 0,
					cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
				},
				stopReason: "stop",
				timestamp: Date.now(),
			},
		];

		const result = serializeConversation(messages);

		expect(result).not.toContain("truncated");
		expect(result).toContain(longText);
	});
});
