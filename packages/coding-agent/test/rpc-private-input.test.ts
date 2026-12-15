import { expect, onTestFinished, test, vi } from "vitest";
import type { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import * as output from "../src/core/output-guard.ts";
import * as jsonl from "../src/modes/rpc/jsonl.ts";
import { runRpcMode } from "../src/modes/rpc/rpc-mode.ts";
import { createHarness } from "./suite/harness.ts";

test("RPC refuses private prompts and queues without echoing arguments or invoking command owners", async () => {
	const handler = vi.fn(async () => {});
	const inputHook = vi.fn(async () => {});
	const run = await createHarness({
		extensionFactories: [
			(pi) => {
				pi.registerCommand("learning", { handler });
				pi.registerCommand("session-wrap", { handler });
				pi.on("input", inputHook);
			},
		],
	});
	onTestFinished(run.cleanup);
	const lines: Record<string, unknown>[] = [];
	const signals = ["SIGTERM", "SIGHUP"] as const;
	const before = new Set(signals.flatMap((signal) => process.listeners(signal)));
	const end = process.stdin.listeners("end");
	onTestFinished(() => {
		vi.restoreAllMocks();
		for (const signal of signals) {
			for (const listener of process.listeners(signal)) {
				if (!before.has(listener)) process.off(signal, listener);
			}
		}
		for (const listener of process.stdin.listeners("end") as (() => void)[]) {
			if (!end.includes(listener)) process.stdin.off("end", listener);
		}
	});
	vi.spyOn(output, "takeOverStdout").mockImplementation(() => {});
	vi.spyOn(output, "writeRawStdout").mockImplementation((line) => {
		lines.push(JSON.parse(line));
	});
	const input = vi.spyOn(jsonl, "attachJsonlLineReader").mockReturnValue(() => {});
	const { session } = run;
	void runRpcMode({ session, setRebindSession: vi.fn() } as unknown as AgentSessionRuntime);
	await vi.waitFor(() => expect(input).toHaveBeenCalledOnce());
	const send = input.mock.calls[0][1];
	send(JSON.stringify({ id: "owners", type: "get_commands" }));
	await vi.waitFor(() => expect(lines).toContainEqual(expect.objectContaining({ id: "owners", success: true })));
	expect(JSON.stringify(lines)).not.toMatch(/learning|session-wrap/);
	send("/learning sentinel");
	let count = 1;
	for (const message of [
		"/learning\u2122 capture sentinel",
		"/session-wrap\u2139\ufe0f day sentinel",
		"/learning capture sentinel",
		"/session-wrap sprint sentinel",
		"\u200b/LEARNING:sentinel",
		"/session-wrap\u2060sentinel",
	]) {
		for (const type of ["prompt", "steer", "follow_up"]) {
			send(JSON.stringify({ id: String(++count), type, message }));
		}
	}
	await vi.waitFor(() => expect(lines.filter((line) => line.success === false)).toHaveLength(count));
	expect(JSON.stringify(lines)).not.toContain("sentinel");
	expect(handler).not.toHaveBeenCalled();
	expect(inputHook).not.toHaveBeenCalled();
	expect(session.messages).toEqual([]);
	expect(session.clearQueue()).toEqual({ steering: [], followUp: [] });
});
