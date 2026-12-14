import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai/compat";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const notes = "Checked the cold restart";
const command = `/session-wrap sprint ${notes}`;

async function fixture(options: { missing?: boolean; mutable?: boolean; interactive?: boolean; saved?: boolean } = {}) {
	const inputs: Record<string, unknown>[] = [];
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			(pi) => {
				pi.on("tool_call", async (event) => {
					if (event.toolName === "custom_agent") inputs.push(event.input);
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	for (const [name, command] of [
		["reviewer", "retro"],
		["writer", "handoff"],
	] as const) {
		if (options.missing && command === "handoff") continue;
		const dir = command === "retro" ? join(cwd, ".zzpi", "agents") : join(cwd, "custom-agents");
		mkdirSync(dir, { recursive: true });
		const tools = options.mutable && command === "handoff" ? "[write]" : "[read]";
		writeFileSync(
			join(dir, `${name}.md`),
			`---\nname: ${name}\ndescription: Inspect ${name}\ncommand: ${command}\ntools: ${tools}\n---\nPrivate ${name}`,
		);
	}
	const { modelRuntime, resourceLoader } = run.session;
	const barrier = Promise.withResolvers<void>();
	const trust = new AbortController();
	const start = async () => {
		const mode = options.interactive ? "interactive" : "rpc";
		const { session } = await createAgentSession({
			cwd,
			agentDir: cwd,
			modelRuntime,
			resourceLoader,
			model: modelRuntime.getModel("faux", "parent")!,
			sessionManager: options.saved
				? SessionManager.create(cwd, join(cwd, "sessions"))
				: SessionManager.inMemory(cwd),
			subagentHost: mode,
			authorizeCustomAgentProject: () => ({ signal: trust.signal, isTrusted: () => true }),
			settingsManager: SettingsManager.inMemory({
				subagentExecutionMode: "managed",
				subagentTasks: { customAgents: "global-and-project", maxConcurrentTasks: 2, backgroundExecution: false },
			}),
		});
		const notify = vi.fn();
		await session.bindExtensions({
			mode: options.interactive ? "tui" : "rpc",
			uiContext: createTestUiContext({ notify }),
		});
		onTestFinished(async () => {
			barrier.resolve();
			await session.shutdown();
		});
		const events: string[] = [];
		session.subscribe((event) => {
			if (event.type === "agent_settled" || event.type === "task_run_outcome") events.push(event.type);
		});
		return { session, notify, events };
	};
	const sends: string[] = [];
	const reply =
		(evidence = notes): FauxResponseStep =>
		async (context) => {
			sends.push(JSON.stringify(context));
			await barrier.promise;
			return fauxAssistantMessage(
				JSON.stringify({
					status: "completed",
					summary: "Restart analysis",
					findings: ["State inspected"],
					recommendations: ["Repeat after changes"],
					unresolved: ["Check offline mode"],
					evidence: [evidence],
				}),
			);
		};
	const retro = join(cwd, "docs/architecture/retrospectives");
	const handoff = join(cwd, "docs/handoffs");
	return { ...(await start()), cwd, start, trust, inputs, barrier, sends, reply, run, retro, handoff };
}

function artifact(dir: string) {
	const files = readdirSync(dir);
	expect(files).toEqual([expect.stringMatching(/^\d{4}-\d{2}-\d{2}-sprint\.md$/u)]);
	return readFileSync(join(dir, files[0]), "utf8");
}

test("RPC wraps once without parent dialogue, usage loss or recursive evidence", async () => {
	const { session, inputs, sends, reply, barrier, run, events, notify, retro, handoff } = await fixture();
	run.setResponses([reply(), reply()]);
	const preflightResult = vi.fn();
	const pending = session.prompt(command, { source: "rpc", preflightResult });
	await vi.waitFor(() => expect(sends).toHaveLength(2));
	expect(events).toEqual([]);
	expect(preflightResult.mock.calls).toEqual([["started"]]);
	barrier.resolve();
	await pending;
	expect(inputs).toEqual(
		["project:reviewer", "global:writer"].map((agent) => ({ agent, task: expect.stringContaining(notes) })),
	);
	expect(events).toEqual(["agent_settled"]);
	expect(session.messages).toEqual([]);
	const entries = session.sessionManager.getEntries();
	expect(entries.filter(({ type }) => type === "usage")).toHaveLength(2);
	expect(JSON.stringify(entries)).not.toContain(notes);
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("2/2 created"), "info");
	const before = artifact(retro);
	expect(before).toContain(notes);
	expect(artifact(handoff)).toContain("Check offline mode");
	expect(artifact(handoff)).not.toBe(before);
	await session.prompt("/session-wrap second");
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("Supply session-wrap notes"), "error");
	await session.reload();
	await session.prompt(command);
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("0/2 created"), "error");
	expect(artifact(retro)).toBe(before);
	expect(sends).toHaveLength(2);
});

test("manual publication rechecks a finished project role while its sibling drains", async () => {
	const f = await fixture();
	f.run.setResponses([
		async () =>
			fauxAssistantMessage(
				JSON.stringify({
					status: "completed",
					summary: "Restart",
					findings: ["Observed"],
					evidence: [notes],
					recommendations: ["Recheck"],
					unresolved: [],
				}),
			),
		f.reply(),
	]);
	const pending = f.session.prompt(command);
	await vi.waitFor(() =>
		expect(f.session.listSubagentTasks()).toContainEqual(
			expect.objectContaining({ agent: "project:reviewer", state: "completed" }),
		),
	);
	f.trust.abort();
	f.barrier.resolve();
	await pending;
	expect(f.notify).toHaveBeenLastCalledWith(expect.stringContaining("no longer current"), "error");
	expect(existsSync(f.retro) || existsSync(f.handoff)).toBe(false);
});

test("interactive partial publication and fresh host retry only missing output", async () => {
	const { session, start, reply, barrier, run, inputs, notify, retro, handoff } = await fixture({ interactive: true });
	barrier.resolve();
	run.setResponses([reply(), reply("unsupported")]);
	await session.prompt(command);
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("1/2 created"), "error");
	const before = artifact(retro);
	expect(existsSync(handoff)).toBe(false);
	await session.shutdown();
	const next = await start();
	run.setResponses([reply()]);
	await next.session.prompt(command);
	expect(next.notify).toHaveBeenLastCalledWith(expect.stringContaining("Existing (not replaced)"), "error");
	expect(inputs.map(({ agent }) => agent)).toEqual(["project:reviewer", "global:writer", "global:writer"]);
	expect(artifact(retro)).toBe(before);
	expect(artifact(handoff)).toContain(notes);
});

test.each([{ missing: true }, { mutable: true }, {}])("visible RPC refusal %j", async (options) => {
	const { session, inputs, events, notify } = await fixture(options);
	const preflightResult = vi.fn();
	await session.prompt(Object.keys(options).length ? command : "/session-wrap sprint", {
		source: "rpc",
		preflightResult,
	});
	expect(preflightResult.mock.calls).toEqual([["started"]]);
	expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("/session-wrap:"), "error");
	expect(events).toEqual(["agent_settled"]);
	expect(inputs).toEqual([]);
});

test("no queue or extension invocation; abort drains both workers without publication", async () => {
	const { session, sends, reply, run, events, barrier, retro, handoff } = await fixture();
	await expect(session.steer(command)).rejects.toThrow(/Cannot queue/);
	await expect(session.followUp(command)).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { source: "extension" })).rejects.toThrow(/Cannot queue/);
	run.setResponses([reply(), reply()]);
	const pending = session.prompt(command, { source: "rpc", preflightResult: vi.fn() });
	const rejected = expect(pending).rejects.toThrow(/abort/i);
	await vi.waitFor(() => expect(sends).toHaveLength(2));
	const drain = session.abort();
	barrier.resolve();
	await Promise.all([drain, rejected]);
	expect(events).toEqual(["agent_settled"]);
	expect(session.subagentTaskManager!.busy).toBe(false);
	expect([retro, handoff].some((path) => existsSync(path))).toBe(false);
});

test("empty persisted session still requires a message before paid usage", async () => {
	const { session, inputs } = await fixture({ saved: true });
	await expect(session.prompt(command)).rejects.toThrow(/usage can be saved/);
	expect(inputs).toEqual([]);
});

test("delivery alone cannot replace inspection after lost implementation results", async () => {
	const { session, cwd, inputs } = await fixture();
	const manager = session.subagentTaskManager!;
	const ticket = manager.reserve({
		owner: manager.owner,
		turnId: "turn",
		callId: "call",
		runId: "run",
		role: "implementationsubagent",
		model: "model",
		thinking: "low",
		cwd,
		title: "lost report",
		recheck() {},
		async execute() {
			return { state: "failed", reportLost: true, value: null };
		},
	});
	ticket.commit();
	await vi.waitFor(() => expect(manager.busy).toBe(false));
	manager.acknowledge(ticket.id);
	await expect(session.prompt(command)).rejects.toThrow(/Inspect failed implementation/);
	expect(manager.status(ticket.id)?.artifactsInspected).toBeUndefined();
	expect(inputs).toEqual([]);
});

test("live and undelivered work blocks even supplied notes; receipt-only wrap excludes private fields", async () => {
	const { session, cwd, inputs, run, reply, barrier, handoff } = await fixture();
	const manager = session.subagentTaskManager!;
	const ticket = manager.reserve({
		owner: manager.owner,
		turnId: "private-turn",
		callId: "private-call",
		runId: "private-run",
		role: "readsubagent",
		model: "private-model",
		thinking: "low",
		cwd,
		title: "private-title",
		recheck() {},
		async execute() {
			return { state: "completed", value: "private-output" };
		},
	});
	await expect(session.prompt(command)).rejects.toThrow(/busy/);
	ticket.commit();
	await vi.waitFor(() => expect(manager.busy).toBe(false));
	await expect(session.prompt(command)).rejects.toThrow(/delivery outstanding/);
	expect(manager.status(ticket.id)?.acknowledged).toBe(false);
	manager.acknowledge(ticket.id);
	barrier.resolve();
	run.setResponses([reply("role=readsubagent"), reply("role=readsubagent")]);
	await session.prompt("/session-wrap sprint");
	expect(inputs).toHaveLength(2);
	for (const { task } of inputs) {
		expect(task).toContain("role=readsubagent; state=completed; required=true; delivery=acknowledged");
		expect(task).not.toContain("private-");
		expect(task).not.toContain(ticket.id);
	}
	expect(artifact(handoff)).not.toContain("private-");
});
