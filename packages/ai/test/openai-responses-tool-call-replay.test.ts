import { describe, expect, it } from "vitest";
import { convertResponsesMessages } from "../src/api/openai-responses-shared.ts";
import { getModel, normalizeContext } from "../src/compat.ts";
import type { AssistantMessage, ToolResultMessage, Usage } from "../src/types.ts";

const model = getModel("openai-codex", "gpt-6.1-sol");
const usage: Usage = {
	input: 0,
	output: 0,
	cacheRead: 0,
	cacheWrite: 0,
	totalTokens: 0,
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function toolResult(toolCallId: string, toolName: string, isError: boolean): ToolResultMessage {
	return {
		role: "toolResult",
		toolCallId,
		toolName,
		content: [{ type: "text", text: isError ? "File not found" : "ok" }],
		isError,
		timestamp: Date.now(),
	};
}

function replayCalls(stopReason: AssistantMessage["stopReason"], sourceModel = model.id) {
	const assistant: AssistantMessage = {
		role: "assistant",
		content: [
			{ type: "toolCall", id: "call_1|fc_1", name: "read", namespace: "files", arguments: { path: "calc.py" } },
			{ type: "toolCall", id: "call_2|ctc_2", name: "codemode", namespace: "code", arguments: { code: "text(1)" } },
		],
		api: model.api,
		provider: model.provider,
		model: sourceModel,
		usage,
		stopReason,
		timestamp: Date.now(),
	};
	const context = normalizeContext({
		messages: [assistant, toolResult("call_1|fc_1", "read", true), toolResult("call_2|ctc_2", "codemode", false)],
	});
	const input = convertResponsesMessages(model, context, new Set([model.provider]), {
		grammarToolInputProperties: new Map([["codemode", "code"]]),
	});
	return input.filter((item) => item.type === "function_call" || item.type === "custom_tool_call");
}

describe("OpenAI Responses tool call replay", () => {
	const functionCall = {
		type: "function_call",
		id: "fc_1",
		call_id: "call_1",
		name: "read",
		namespace: "files",
		arguments: '{"path":"calc.py"}',
	};
	const customCall = {
		type: "custom_tool_call",
		id: "ctc_2",
		call_id: "call_2",
		name: "codemode",
		namespace: "code",
		input: "text(1)",
	};

	// #12367: missing call status changes the prefix before later reasoning on a full replay after reconnect.
	it.each(["toolUse", "stop"] as const)("replays completed calls after %s even if execution failed", (stopReason) => {
		expect(replayCalls(stopReason)).toStrictEqual([
			{ ...functionCall, status: "completed" },
			{ ...customCall, status: "completed" },
		]);
	});

	it("omits status on both call types when the turn hit the output limit", () => {
		expect(replayCalls("length")).toStrictEqual([functionCall, customCall]);
	});

	it("drops item IDs and namespaces but keeps completed status across models", () => {
		const calls = replayCalls("toolUse", "other-model");
		expect(calls).toHaveLength(2);
		for (const call of calls) {
			expect(call.id).toBeUndefined();
			expect(call).not.toHaveProperty("namespace");
			expect(call).toHaveProperty("status", "completed");
		}
	});
});
