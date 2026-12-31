import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import * as output from "../../src/core/output-guard.ts";
import { AgentSessionRuntime, createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { runPrintMode } from "../../src/modes/print-mode.ts";
import { createHarness, type HarnessOptions } from "./harness.ts";

afterEach(() => vi.restoreAllMocks());

// #23: drive the real prompt, goal review and compaction paths, including projection edits.
async function fixture(options: HarnessOptions = {}) {
	const run = await createHarness(options);
	onTestFinished(run.cleanup);
	const cwd = run.tempDir;
	const model = run.getModel();
	writeFileSync(
		join(cwd, "models.json"),
		JSON.stringify({
			providers: {
				[model.provider]: { baseUrl: model.baseUrl, api: run.faux.api, apiKey: "faux-key", models: run.models },
			},
		}),
	);
	const { modelRuntime, resourceLoader, settingsManager } = run.session;
	const services = { cwd, agentDir: cwd, modelRuntime, resourceLoader, settingsManager, diagnostics: [] };
	const create = (sessionManager: SessionManager) =>
		createAgentSession({ ...services, sessionManager, model, subagentHost: "print" });
	const { session } = await create(SessionManager.inMemory(cwd));
	const runtime = new AgentSessionRuntime(session, services, async ({ sessionManager }) => ({
		...(await create(sessionManager)),
		services,
		diagnostics: [],
	}));
	const stdout = vi.spyOn(output, "writeRawStdout").mockImplementation(() => {});
	const stderr = vi.spyOn(console, "error").mockImplementation(() => {});
	return { run, runtime, stdout, stderr };
}

const blocked = { verdict: "BLOCKED", evidence: "Private blocker" };
const stalled = { verdict: "CONTINUE", progress: "unchanged", evidence: "Private evidence", gap: "Private gap" };

test.each([blocked, stalled])("reports a terminal $verdict review without quoting evidence", async (review) => {
	const { run, runtime, stdout, stderr } = await fixture();
	run.setResponses([fauxAssistantMessage("Private draft"), fauxAssistantMessage(JSON.stringify(review))]);
	expect(await runPrintMode(runtime, { mode: "text", initialMessage: "/goal Check this" })).toBe(1);
	expect(runtime.session.messages.at(-1)).toMatchObject({ role: "custom", customType: "goal-review" });
	expect(stdout).not.toHaveBeenCalled();
	expect(stderr.mock.calls).toEqual([[expect.stringMatching(/goal blocked or stalled.*retry/i)]]);
	expect(JSON.stringify(stderr.mock.calls)).not.toContain("Private");
});

test("prints only the verified answer after a goal continuation", async () => {
	const { run, runtime, stdout, stderr } = await fixture();
	const nextAction = { step: "Add the second example", repeatsEarlierAttempt: false };
	run.setResponses([
		fauxAssistantMessage("One"),
		fauxAssistantMessage(JSON.stringify({ ...stalled, nextAction })),
		fauxAssistantMessage("One and two"),
		fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "Two examples" })),
	]);
	expect(await runPrintMode(runtime, { mode: "text", messages: ["/goal Give two examples"] })).toBe(0);
	expect(stdout.mock.calls).toEqual([["One and two\n"]]);
	expect(stderr).not.toHaveBeenCalled();
});

const failures = [
	["truncated", fauxAssistantMessage("Private partial", { stopReason: "length" })],
	["overflow", fauxAssistantMessage("", { stopReason: "error", errorMessage: "prompt is too long: Private" })],
] as const;

test.each(failures)("reports %s even without enough history to compact", async (kind, failure) => {
	const { run, runtime, stdout, stderr } = await fixture();
	run.setResponses([failure, fauxAssistantMessage("Unexpected retry")]);
	expect(await runPrintMode(runtime, { mode: "text", initialMessage: "Hello" })).toBe(1);
	expect(run.faux.state.callCount).toBe(1);
	expect(runtime.session.messages.at(-1)?.role).toBe("user");
	expect(runtime.session.messages.some((message) => message.role === "assistant")).toBe(false);
	expect(stdout).not.toHaveBeenCalled();
	expect(stderr.mock.calls).toEqual([[expect.stringMatching(new RegExp(`${kind}.*recovery failed`, "i"))]]);
	expect(JSON.stringify(stderr.mock.calls)).not.toContain("Private");
});

test.each(failures)("prints a successful retry after a %s response", async (_kind, failure) => {
	const { run, runtime, stdout, stderr } = await fixture({
		settings: { compaction: { keepRecentTokens: 1 } },
		extensionFactories: [
			(pi) => {
				pi.on("session_before_compact", async ({ preparation }) => ({
					compaction: {
						summary: "Earlier context",
						firstKeptEntryId: preparation.firstKeptEntryId,
						tokensBefore: preparation.tokensBefore,
						details: {},
					},
				}));
			},
		],
	});
	run.setResponses([failure, fauxAssistantMessage("Recovered")]);
	expect(await runPrintMode(runtime, { mode: "text", initialMessage: "Hello".repeat(200) })).toBe(0);
	expect(run.faux.state.callCount).toBe(2);
	expect(stdout.mock.calls).toEqual([["Recovered\n"]]);
	expect(stderr).not.toHaveBeenCalled();
});

test("does not treat silent commands or extension messages after a completed goal as failures", async () => {
	const { run, runtime, stdout, stderr } = await fixture({
		extensionFactories: [
			(pi) => {
				pi.registerCommand("note", {
					handler: async () => {
						pi.sendMessage({ customType: "goal-review", content: "Goal blocked, not verified", display: true });
					},
				});
			},
		],
	});
	run.setResponses([
		fauxAssistantMessage("Done"),
		fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "OK" })),
	]);
	expect(await runPrintMode(runtime, { mode: "text", messages: ["/goal Check", "/goal off", "/note"] })).toBe(0);
	expect(runtime.session.messages.at(-1)).toMatchObject({ role: "custom", customType: "goal-review" });
	expect(stdout).not.toHaveBeenCalled();
	expect(stderr).not.toHaveBeenCalled();
});

// #23: custom messages are not the goal owner's terminal decision, even during settlement.
test("a goal-review extension notification cannot turn DONE into failure", async () => {
	const { run, runtime, stderr } = await fixture({
		extensionFactories: [
			(pi) => {
				pi.on("agent_settled", () => {
					pi.sendMessage(
						{ customType: "goal-review", content: "Extension message", display: true },
						{ triggerTurn: false },
					);
				});
			},
		],
	});
	run.setResponses([
		fauxAssistantMessage("Done"),
		fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "OK" })),
	]);
	expect(await runPrintMode(runtime, { mode: "text", initialMessage: "/goal Verify" })).toBe(0);
	expect(runtime.session.messages.at(-1)).toMatchObject({ role: "custom", customType: "goal-review" });
	expect(stderr).not.toHaveBeenCalled();
});

test("a normal answer that mentions a stalled goal is still an answer", async () => {
	const { run, runtime, stdout, stderr } = await fixture();
	run.setResponses([fauxAssistantMessage("Goal stalled, not verified.")]);
	expect(await runPrintMode(runtime, { mode: "text", initialMessage: "Quote the status" })).toBe(0);
	expect(stdout.mock.calls).toEqual([["Goal stalled, not verified.\n"]]);
	expect(stderr).not.toHaveBeenCalled();
});

test("drops the previous session's failure on rebind", async () => {
	const { run, runtime, stdout, stderr } = await fixture({
		extensionFactories: [
			(pi) => {
				pi.registerCommand("replace", {
					handler: async (_args, ctx) => {
						await ctx.newSession();
					},
				});
			},
		],
	});
	const original = runtime.session;
	run.setResponses([failures[0][1]]);
	expect(await runPrintMode(runtime, { mode: "text", initialMessage: "Hello", messages: ["/replace"] })).toBe(0);
	expect(runtime.session).not.toBe(original);
	expect(stdout).not.toHaveBeenCalled();
	expect(stderr).not.toHaveBeenCalled();
});

test("keeps the JSON event stream and status on omitted length", async () => {
	const { run, runtime, stdout, stderr } = await fixture();
	run.setResponses([failures[0][1]]);
	expect(await runPrintMode(runtime, { mode: "json", initialMessage: "Hello" })).toBe(0);
	const events = stdout.mock.calls.map(([line]) => JSON.parse(line));
	expect(events).toContainEqual(expect.objectContaining({ type: "agent_settled" }));
	expect(stderr).not.toHaveBeenCalled();
});
