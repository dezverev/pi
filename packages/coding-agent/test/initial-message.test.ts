import { describe, expect, test } from "vitest";
import { type Args, parseArgs } from "../src/cli/args.ts";
import { buildInitialMessage, prepareInitialMessage } from "../src/cli/initial-message.ts";
import { AgentSession } from "../src/core/agent-session.ts";

describe("prepareInitialMessage", () => {
	function session(mode = "managed", sidetask = true): Pick<AgentSession, "classifySubagentCommand"> {
		return Object.create(AgentSession.prototype, {
			isManualWorkflowRunning: { value: false },
			effectiveSubagentExecution: { value: { mode, tasks: { sidetask, customAgents: "off" } } },
		});
	}

	const command = "  /sidetask\trun private assignment";
	const file = "@test/initial-message.test.ts";
	test.each([[], ["-p"], ["--mode", "json"]].map((flags) => ({ flags })))(
		"rejects composed manual commands before host dispatch: $flags",
		async ({ flags }) => {
			for (const input of [
				{ args: [command], stdin: "piped" },
				{ args: [file, command] },
				{ args: [command, file], stdin: "piped" },
			]) {
				const parsed = parseArgs([...flags, ...input.args, "later"]);
				expect(await prepareInitialMessage(session(), parsed, input.stdin)).toEqual({
					error: "Manual /sidetask cannot be combined with piped stdin or @files.",
				});
				expect(parsed.messages).toEqual([command, "later"]);
			}
		},
	);

	test("rejects workflows before reading files or composing startup input", async () => {
		const host: Pick<AgentSession, "classifySubagentCommand"> = {
			classifySubagentCommand: (text) => (/^\/fanout\b/u.test(text) ? "workflow" : undefined),
		};
		for (const [args, stdin] of [
			[["/fanout engine"], undefined],
			[["@missing", "/fanout engine"], "prefix"],
			[[], "/fanout engine"],
			[["out engine"], "/fan"],
		] as const) {
			const parsed = parseArgs([...args]);
			const messages = [...parsed.messages];
			expect(await prepareInitialMessage(host, parsed, stdin)).toEqual({
				error: expect.stringContaining("startup"),
			});
			expect(parsed.messages).toEqual(messages);
		}
	});

	test.each(["/learning", "/session-wrap", "/learning\u2122", "/session-wrap\u2139\ufe0f"])(
		"retains private stdin reservation before concatenating %s",
		async (stdin) => {
			const parsed = parseArgs(["capture sentinel"]);
			expect(await prepareInitialMessage(session("legacy"), parsed, stdin)).toEqual({
				error: expect.stringContaining("startup"),
			});
			expect(parsed.messages).toEqual(["capture sentinel"]);
		},
	);

	test("leaves unprefixed commands intact for native and extension dispatch", async () => {
		for (const host of [session(), session("legacy"), session("managed", false)]) {
			expect(await prepareInitialMessage(host, parseArgs([command]))).toEqual({ initialMessage: command });
		}
	});

	test("preserves normal composition for legacy, disabled and unrelated inputs", async () => {
		for (const [host, message] of [
			[session("legacy"), command],
			[session("managed", false), command],
			[session(), "/sidetasks example"],
		] as const) {
			const parsed = parseArgs([file, message, "later"]);
			const result = await prepareInitialMessage(host, parsed, "stdin");
			expect(result).toMatchObject({ initialMessage: expect.stringContaining("stdin<file name=") });
			expect(result).toMatchObject({ initialMessage: expect.stringContaining(`</file>\n${message}`) });
			expect(parsed.messages).toEqual(["later"]);
		}
	});
});

function createArgs(messages: string[] = []): Args {
	return {
		messages: [...messages],
		fileArgs: [],
		unknownFlags: new Map(),
		diagnostics: [],
	};
}

describe("buildInitialMessage", () => {
	test("merges piped stdin with the first CLI message into one prompt", () => {
		const parsed = createArgs(["Summarize the text given"]);
		const result = buildInitialMessage({
			parsed,
			stdinContent: "README contents\n",
		});

		expect(result.initialMessage).toBe("README contents\nSummarize the text given");
		expect(parsed.messages).toEqual([]);
	});

	test("uses stdin as the initial prompt when no CLI message is present", () => {
		const parsed = createArgs();
		const result = buildInitialMessage({
			parsed,
			stdinContent: "README contents",
		});

		expect(result.initialMessage).toBe("README contents");
		expect(parsed.messages).toEqual([]);
	});

	test("combines stdin, file text, and first CLI message in one prompt", () => {
		const parsed = createArgs(["Explain it", "Second message"]);
		const result = buildInitialMessage({
			parsed,
			stdinContent: "stdin\n",
			fileText: "file\n",
		});

		expect(result.initialMessage).toBe("stdin\nfile\nExplain it");
		expect(parsed.messages).toEqual(["Second message"]);
	});
});
