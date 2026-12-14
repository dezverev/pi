import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import type { ExtensionUIContext } from "../src/core/extensions/index.ts";
import * as output from "../src/core/output-guard.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import * as jsonl from "../src/modes/rpc/jsonl.ts";
import { runRpcMode } from "../src/modes/rpc/rpc-mode.ts";
import { createHarness } from "./suite/harness.ts";

afterEach(() => {
	vi.restoreAllMocks();
});

async function fixture(subagentHost: "rpc" | "interactive") {
	const run = await createHarness({ models: [{ id: "parent", contextWindow: 50000 }] });
	onTestFinished(run.cleanup);
	const cwd = run.tempDir;
	const { modelRuntime, resourceLoader } = run.session;
	const create = async (sessionManager: SessionManager) => {
		const services = {
			cwd,
			agentDir: cwd,
			modelRuntime,
			resourceLoader,
			settingsManager: SettingsManager.inMemory({
				subagentExecutionMode: "managed",
				subagentTasks: { backgroundExecution: true },
			}),
			diagnostics: [],
		};
		const result = await createAgentSession({
			...services,
			sessionManager,
			subagentHost,
			model: modelRuntime.getModel("faux", "parent")!,
		});
		return { ...result, services, diagnostics: [] };
	};
	const { session, services } = await create(SessionManager.inMemory(cwd));
	const runtime = new AgentSessionRuntime(session, services, ({ sessionManager }) => create(sessionManager));
	onTestFinished(() => runtime.dispose());
	const manager = session.subagentTaskManager!;
	const reserve = async (lost: boolean) => {
		const ticket = manager.reserve({
			owner: manager.owner,
			turnId: "turn",
			callId: lost ? "lost" : "other",
			runId: "run",
			role: lost ? "implementationsubagent" : "readsubagent",
			model: "model",
			thinking: "low",
			cwd,
			title: "report",
			recheck() {},
			async execute() {
				return lost ? { state: "failed", reportLost: true, value: null } : { state: "completed", value: null };
			},
		});
		ticket.commit();
		await manager.drain();
		if (lost) manager.acknowledge(ticket.id);
		return ticket.id;
	};
	return { session, runtime, reserve, lost: await reserve(true) };
}

test.each(["replace", "reload"])("%s keeps acknowledged loss until explicit recovery", async (action) => {
	const { session, runtime, lost } = await fixture("rpc");
	const beforeTeardown = vi.fn();
	const transition = () => (action === "reload" ? session.reload({ beforeTeardown }) : runtime.newSession());
	await expect(transition()).rejects.toThrow(/confirm recovery/);
	expect(beforeTeardown).not.toHaveBeenCalled();
	expect(runtime.session).toBe(session);
	expect(session.subagentTaskManager!.status(lost)).toMatchObject({ acknowledged: true, reportLost: true });
	session.confirmImplementationRecovery(lost, { failureAcknowledged: true, artifactsInspected: true });
	await transition();
	if (action === "replace") expect(runtime.session).not.toBe(session);
	else expect(beforeTeardown).toHaveBeenCalledOnce();
});

test("RPC EOF flushes only the discard warning from disposal", async () => {
	const { runtime, lost, reserve } = await fixture("rpc");
	const other = await reserve(false);
	const signals = ["SIGTERM", "SIGHUP"] as const;
	const before = new Set(signals.flatMap((signal) => process.listeners(signal)));
	const end = process.stdin.listeners("end");
	onTestFinished(() => {
		for (const signal of signals) {
			for (const listener of process.listeners(signal)) {
				if (!before.has(listener)) process.off(signal, listener);
			}
		}
		for (const listener of process.stdin.listeners("end") as (() => void)[]) {
			if (!end.includes(listener)) process.stdin.off("end", listener);
		}
	});
	const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
	vi.spyOn(process.stdin, "pause").mockImplementation(() => process.stdin);
	vi.spyOn(output, "takeOverStdout").mockImplementation(() => {});
	const write = vi.spyOn(output, "writeRawStdout").mockImplementation(() => {});
	const flush = vi.spyOn(output, "flushRawStdout").mockResolvedValue(undefined);
	const input = vi.spyOn(jsonl, "attachJsonlLineReader").mockReturnValue(() => {});
	void runRpcMode(runtime);
	await vi.waitFor(() => expect(input).toHaveBeenCalledOnce());
	write.mockClear();
	const eof = process.stdin.listeners("end").find((listener) => !end.includes(listener))!;
	eof();
	eof();
	await vi.waitFor(() => expect(exit).toHaveBeenCalledOnce());
	expect(write).toHaveBeenCalledOnce();
	expect(JSON.parse(write.mock.calls[0][0])).toMatchObject({ type: "task_reports_discarding", ids: [lost, other] });
	expect(write).toHaveBeenCalledBefore(flush);
	expect(flush).toHaveBeenCalledBefore(exit);
});

test.each([true, false])("TUI exit cancels open dialogs and warns after stopping (signal=%s)", async (fromSignal) => {
	initTheme("dark");
	const { session, runtime } = await fixture("interactive");
	const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
	const write = vi.spyOn(process.stderr, "write").mockReturnValue(true);
	const stop = vi.fn();
	const showExtensionNotify = vi.fn();
	const mode = Object.assign(Object.create(InteractiveMode.prototype), {
		runtimeHost: runtime,
		themeController: { disableAutoSync: vi.fn() },
		ui: { terminal: { drainInput: vi.fn() } },
		stop,
		setExtensionStatus: vi.fn(),
		showExtensionNotify,
		extensionDialogs: [],
		disposeActiveSelector: vi.fn(),
		showTopExtensionDialog: vi.fn(),
	}) as { shutdown(options?: { fromSignal: boolean }): Promise<void>; createExtensionUIContext(): ExtensionUIContext };
	const uiContext = mode.createExtensionUIContext();
	await session.bindExtensions({ mode: "tui", uiContext });
	const waiting = uiContext.confirm("Before closing", "Continue?");
	const pending = mode.shutdown({ fromSignal });
	await Promise.all([
		pending,
		mode.shutdown(),
		expect(waiting).resolves.toBe(false),
		expect(uiContext.confirm("Closing", "Continue?")).resolves.toBe(false),
	]);
	expect(stop).toHaveBeenCalledOnce();
	expect(stop).toHaveBeenCalledBefore(write);
	expect(write).toHaveBeenCalledOnce();
	expect(write).toHaveBeenCalledWith(expect.stringMatching(/^Warning: Discarding 1 .*Lost implementation report/));
	expect(showExtensionNotify).not.toHaveBeenCalled();
	expect(exit).toHaveBeenCalledOnce();
});

test("a deferred extension shutdown runs after manual settlement without agent_settled", async () => {
	const done = Promise.withResolvers<void>();
	const shutdown = vi.fn();
	const mode = Object.assign(Object.create(InteractiveMode.prototype), {
		runtimeHost: {
			session: {
				prompt: () => done.promise,
				isManualWorkflowRunning: true,
				effectiveSubagentExecution: { tasks: { backgroundExecution: true } },
			},
		},
		editor: { setText: vi.fn() },
		shutdown,
	}) as { submitWorkflow(text: string): Promise<void>; shutdownRequested: boolean };
	const pending = mode.submitWorkflow("/fanout first,second");
	mode.shutdownRequested = true;
	expect(shutdown).not.toHaveBeenCalled();
	done.resolve();
	await pending;
	expect(shutdown).toHaveBeenCalledOnce();
});
