import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const notes = "Parser check failed. Corrected bounds. Parser check passed.";
const reflection = JSON.stringify({
	Successes: [1],
	Failures: [1],
	"Wasted effort": [],
	Checks: [1],
	Decisions: [],
	Artifacts: [],
	"Next steps": [],
	Prevention: [],
	Continuation: ["Repeat parser check"],
});

async function fixture(seed = true) {
	const run = await createHarness({ models: [{ id: "parent", contextWindow: 50000 }] });
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	mkdirSync(join(cwd, ".git"), { recursive: true });
	const { modelRuntime, resourceLoader } = run.session;
	const trust = new AbortController();
	const sessionManager = SessionManager.create(cwd, join(cwd, "sessions"));
	if (seed) sessionManager.appendMessage({ role: "user", content: "private seed", timestamp: Date.now() });
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		modelRuntime,
		resourceLoader,
		model: modelRuntime.getModel("faux", "parent")!,
		sessionManager,
		subagentHost: "rpc",
		authorizeCustomAgentProject: () => ({ signal: trust.signal, isTrusted: () => true }),
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: { nativeWrap: true, backgroundExecution: false },
		}),
	});
	onTestFinished(async () => {
		await session.shutdown();
	});
	const notify = vi.fn();
	await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
	const events: string[] = [];
	session.subscribe((event) => {
		if (event.type === "agent_settled") events.push(event.aborted ? "aborted" : "settled");
	});
	const prompt = () =>
		session.prompt(`/session-wrap parser-fix ${notes}`, {
			source: "rpc",
			preflightResult: (state) => events.push(state),
		});
	return { run, cwd, trust, session, notify, events, prompt, modelRuntime };
}

test("managed RPC native wrap without custom roles or background tasks", async () => {
	const { run, cwd, session, notify, events, prompt } = await fixture();
	const dialogue = structuredClone(session.messages);
	const requests: unknown[] = [];
	run.setResponses([
		async (context, options, _state, model) => {
			requests.push({ context, options, id: model.id });
			return fauxAssistantMessage(reflection);
		},
		fauxAssistantMessage("unused"),
	]);
	await prompt();
	expect(notify).toHaveBeenCalledWith(expect.stringContaining("2/2 created"), "info");
	expect(events).toEqual(["started", "settled"]);
	expect(requests).toMatchObject([
		{
			id: "parent",
			context: { messages: [{ role: "user", content: expect.stringContaining(notes) }] },
			options: { maxRetries: 0, timeoutMs: 90000, maxTokens: 2048 },
		},
	]);
	expect(requests[0]).not.toHaveProperty("context.tools");
	expect(JSON.stringify(requests)).not.toContain("private seed");
	await prompt();
	expect(run.getPendingResponseCount()).toBe(1);
	expect(session.messages).toEqual(dialogue);
	const entries = session.sessionManager.getEntries();
	expect(entries.filter(({ type }) => type === "usage")).toMatchObject([
		{ kind: "session-wrap", provider: "faux", model: "parent" },
	]);
	expect(JSON.stringify([entries, notify.mock.calls])).not.toContain(notes);
	for (const path of ["docs/architecture/retrospectives", "docs/handoffs"]) {
		const dir = join(cwd, path);
		const files = readdirSync(dir);
		expect(files).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}-parser-fix\.md$/u)]);
		expect(readFileSync(join(dir, files[0]), "utf8")).toContain(notes);
		expect(notify.mock.calls[0][0]).toContain(`${path}/${files[0]}`);
	}
});

test("saved sessions require a conversation before usage", async () => {
	const { prompt, events } = await fixture(false);
	await expect(prompt()).rejects.toThrow(/conversation message/);
	expect(events).toEqual([]);
});

test("invalid response records usage without exposing model text", async () => {
	const { run, prompt, notify, session, cwd } = await fixture();
	run.setResponses([fauxAssistantMessage(notes)]);
	await prompt();
	expect(session.sessionManager.getEntries().filter(({ type }) => type === "usage")).toHaveLength(1);
	expect(notify).toHaveBeenCalledWith(expect.not.stringContaining(notes), "error");
	expect(existsSync(join(cwd, "docs"))).toBe(false);
});

test.each(["trust", "route", "owner"])("changed %s during auth prevents sending notes", async (change) => {
	const { run, prompt, trust, modelRuntime, cwd, session } = await fixture();
	const auth = modelRuntime.getAuth.bind(modelRuntime);
	vi.spyOn(modelRuntime, "getAuth").mockImplementationOnce(async (...args) => {
		const result = await auth(...args);
		if (change === "trust") trust.abort();
		if (change === "route" && result)
			return { ...result, auth: { ...result.auth, baseUrl: "https://changed.invalid" } };
		if (change === "owner") {
			vi.spyOn(session, "promptTemplates", "get").mockReturnValue([
				{
					name: "session-wrap",
					description: "conflict",
					content: "conflict",
					filePath: cwd,
					sourceInfo: { path: cwd, source: "local", scope: "user", origin: "top-level" },
				},
			]);
		}
		return result;
	});
	run.setResponses([fauxAssistantMessage(reflection)]);
	await prompt();
	expect(modelRuntime.getAuth).toHaveBeenCalledOnce();
	expect(session.sessionManager.getEntries().filter(({ type }) => type === "usage")).toEqual([]);
	expect(run.getPendingResponseCount()).toBe(1);
	expect(existsSync(join(cwd, "docs"))).toBe(false);
});

test.each(["abort", "settings"])("exclusive dispatch drains on %s without publishing", async (action) => {
	const { run, prompt, session, events, cwd } = await fixture();
	const gate = Promise.withResolvers<void>();
	const entered = Promise.withResolvers<void>();
	run.setResponses([
		async () => {
			entered.resolve();
			await gate.promise;
			return fauxAssistantMessage(reflection);
		},
	]);
	const pending = prompt();
	await Promise.race([entered.promise, pending]);
	try {
		await expect(prompt()).rejects.toThrow(/busy/);
		if (action === "settings") session.settingsManager.setProjectTrusted(false);
	} finally {
		const drain = action === "abort" ? session.abort() : undefined;
		gate.resolve();
		if (drain) await expect(pending).rejects.toThrow();
		else await pending;
		await drain;
	}
	expect(events).toEqual(["started", action === "abort" ? "aborted" : "settled"]);
	expect(session.isIdle).toBe(true);
	expect(existsSync(join(cwd, "docs"))).toBe(false);
});
