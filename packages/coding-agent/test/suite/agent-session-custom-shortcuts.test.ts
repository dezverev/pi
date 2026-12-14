import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, type TranscriptContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import type { AgentSessionRuntime } from "../../src/core/agent-session-runtime.ts";
import * as output from "../../src/core/output-guard.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createSyntheticSourceInfo } from "../../src/core/source-info.ts";
import * as jsonl from "../../src/modes/rpc/jsonl.ts";
import { runRpcMode } from "../../src/modes/rpc/rpc-mode.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

async function fixture(mode: "foreground" | "background" | "excluded" | "off" = "foreground") {
	const handler = vi.fn(async () => {});
	const inputs: Record<string, unknown>[] = [];
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			(pi) => {
				pi.registerCommand("owned", { handler });
				pi.on("input", async (event) => {
					if (event.text === "transform") return { action: "transform", text: "/perf-audit expanded" };
				});
				pi.on("tool_call", async (event) => {
					if (event.toolName === "custom_agent") inputs.push(event.input);
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const global = join(cwd, "custom-agents");
	const project = join(cwd, ".zzpi", "agents");
	function role(dir: string, name: string, command: string) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, `${name}.md`),
			`---\nname: ${name}\ndescription: ${name}\u202e note\ncommand: ${command}\ntools: [read]\n---\nPrivate ${name}`,
		);
	}
	role(project, "performance", "perf-audit");
	role(global, "reviewer", "both");
	role(project, "local-reviewer", "both");
	role(global, "external", "owned");
	role(global, "workflow", "fanout");
	role(global, "builtin", "reload");
	role(global, "tool-only", "read");
	role(global, "task-tool", "task-start");
	const grant = new AbortController();
	const modelRuntime = run.session.modelRuntime;
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		modelRuntime,
		model: modelRuntime.getModel("faux", "parent")!,
		resourceLoader: run.session.resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "rpc",
		excludeTools: mode === "excluded" ? ["custom_agent"] : [],
		authorizeCustomAgentProject: () => ({ signal: grant.signal, isTrusted: () => true }),
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: {
				customAgents: mode === "off" ? "off" : "global-and-project",
				sidetask: false,
				backgroundExecution: mode === "background",
			},
		}),
	});
	onTestFinished(() => session.shutdown());
	const notify = vi.fn();
	await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
	const sends: TranscriptContext[] = [];
	run.setResponses([
		(context) => {
			sends.push(context);
			return fauxAssistantMessage(
				JSON.stringify({
					status: "completed",
					summary: "Verified answer",
					findings: [],
					evidence: [],
					recommendations: [],
					unresolved: [],
				}),
			);
		},
	]);
	const replace = () => role(project, "performance", "new-name");
	return { session, grant, inputs, sends, handler, notify, cwd, replace };
}

const task = "Compare A and B\n@literal /agents run global:reviewer no";
const command = `/perf-audit ${task}`;

test.each(["foreground", "background"] as const)("%s RPC dispatch is literal and child-only", async (mode) => {
	const { session, inputs, sends, notify } = await fixture(mode);
	expect(session.classifySubagentCommand(command)).toBe("agents");
	expect(session.classifySubagentCommand("/perf-audit-more task")).toBeUndefined();
	expect(session.getCustomAgentShortcuts()).toEqual([
		{ name: "perf-audit", id: "project:performance", description: "performance  note" },
	]);
	const receipt = vi.fn(async (id: string) => {
		expect(session.subagentTaskManager!.list()).toMatchObject([
			{ id, state: "reserved", agent: "project:performance" },
		]);
		expect(inputs).toEqual([]);
		expect(sends).toEqual([]);
	});
	await session.prompt(command, { source: "rpc", manualTaskReceipt: receipt });
	if (mode === "background") {
		expect(receipt).toHaveBeenCalledOnce();
		await session.subagentTaskManager!.drain();
	} else {
		expect(receipt).not.toHaveBeenCalled();
		expect(notify).toHaveBeenCalledWith("Custom agent: completed\n\nVerified answer", "info");
	}
	expect(inputs).toEqual([{ agent: "project:performance", task }]);
	expect(sends).toHaveLength(1);
	expect(JSON.stringify(sends)).toContain("Private performance");
	expect(JSON.stringify(sends)).not.toMatch(/perf-audit|Private reviewer/);
	expect(session.messages).toEqual([]);
	const entries = session.sessionManager.getEntries();
	expect(entries.filter((entry) => entry.type === "usage")).toHaveLength(1);
	expect(JSON.stringify(entries)).not.toMatch(/perf-audit|@literal|Private performance/);
});

test("RPC sends one handled receipt then a custom-agent notification on launch failure", async () => {
	const { session } = await fixture("background");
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
	void runRpcMode({ session, setRebindSession: vi.fn() } as unknown as AgentSessionRuntime);
	await vi.waitFor(() => expect(input).toHaveBeenCalledOnce());
	const send = input.mock.calls[0][1];
	send(JSON.stringify({ id: "list", type: "get_commands" }));
	await vi.waitFor(() => expect(lines).toContainEqual(expect.objectContaining({ id: "list", success: true })));
	const listing = JSON.stringify(lines.find(({ id }) => id === "list"));
	expect(listing).toContain("owned");
	expect(listing).not.toContain("perf-audit");
	send(JSON.stringify({ id: "invalid", type: "prompt", message: "/perf-audit" }));
	await vi.waitFor(() => expect(lines).toContainEqual(expect.objectContaining({ id: "invalid", success: false })));
	vi.spyOn(session, "prompt").mockImplementationOnce(async (_text, options) => {
		await options?.manualTaskReceipt?.("task-1");
		vi.spyOn(session, "classifySubagentCommand").mockReturnValue(undefined);
		throw new Error("launch failed");
	});
	send(JSON.stringify({ id: "run", type: "prompt", message: command }));
	await vi.waitFor(() =>
		expect(lines).toContainEqual(
			expect.objectContaining({
				method: "notify",
				notifyType: "error",
				message: "Custom agent task-1 was not launched.",
			}),
		),
	);
	expect(lines.filter(({ id }) => id === "run")).toEqual([
		{
			id: "run",
			type: "response",
			command: "prompt",
			success: true,
			data: { disposition: "handled", taskId: "task-1" },
		},
	]);
});

test("reserved and duplicate claims are local, registered owners and qualified IDs still work", async () => {
	const { session, notify, handler, sends, inputs } = await fixture();
	await session.prompt("/agents");
	const listing = notify.mock.calls[0][0];
	expect(listing).toContain("Shortcut: /perf-audit");
	expect(listing).toContain("duplicate shortcut /both");
	for (const name of ["reload", "owned", "fanout"]) expect(listing).toContain(`reserved shortcut /${name}`);
	expect(listing).not.toMatch(/Private|\u202e/);
	await session.prompt("/agents show global:reviewer");
	expect(notify.mock.calls[1][0]).toContain("duplicate shortcut /both");
	expect(session.classifySubagentCommand("/reload")).toBeUndefined();
	await session.prompt("/owned test");
	expect(handler).toHaveBeenCalledOnce();
	await expect(session.prompt("/both test")).rejects.toThrow(/Ambiguous/);
	for (const alias of ["fanout", "read", "task-start", "reload"]) {
		await expect(session.prompt(`/${alias} private`, { source: "rpc" })).rejects.toThrow(/unavailable/);
		await expect(session.followUp(`/${alias} private`)).rejects.toThrow(/unavailable|Cannot queue/);
	}
	expect(sends).toEqual([]);
	await session.prompt("/agents run global:reviewer ok");
	expect(inputs).toEqual([{ agent: "global:reviewer", task: "ok" }]);
});

test("withdrawal before first use cannot forward an alias or unshadow the global role", async () => {
	const { session, grant, sends, notify } = await fixture();
	grant.abort();
	expect(session.getCustomAgentShortcuts()).toEqual([]);
	await expect(session.prompt(command)).rejects.toThrow(/unavailable/);
	await expect(session.prompt("/both task")).rejects.toThrow(/Ambiguous/);
	await session.prompt("/agents");
	expect(notify.mock.calls[0][0]).not.toMatch(/project:|performance|perf-audit/);
	expect(sends).toEqual([]);
	expect(session.messages).toEqual([]);
});

test("queue, expansion, extension and non-text inputs cannot invoke shortcuts", async () => {
	const { session, sends, cwd } = await fixture();
	await expect(session.prompt("/perf-audit")).rejects.toThrow(/Usage/);
	await expect(session.steer(command)).rejects.toThrow(/Cannot queue/);
	await expect(session.followUp(command)).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { streamingBehavior: "steer" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { source: "extension" })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(command, { expandPromptTemplates: false })).rejects.toThrow(/Cannot queue/);
	await expect(
		session.prompt(command, { images: [{ type: "image", mimeType: "image/png", data: "" }] }),
	).rejects.toThrow(/text only/);
	await expect(session.prompt("transform")).rejects.toThrow(/Cannot queue/);
	const filePath = join(cwd, "alias.md");
	const sourceInfo = createSyntheticSourceInfo(filePath, { source: "local", scope: "user", baseDir: cwd });
	const template = { name: "alias", description: "", content: command, sourceInfo, filePath };
	const templates = vi.spyOn(session, "promptTemplates", "get").mockReturnValue([template]);
	onTestFinished(() => templates.mockRestore());
	await expect(session.prompt("/alias")).rejects.toThrow(/Cannot queue/);
	templates.mockReturnValue([{ ...template, name: "Perf-Audit" }]);
	await expect(session.prompt(command)).rejects.toThrow(/unavailable/);
	templates.mockReturnValue([{ ...template, name: "perf-audit", content: "template owner" }]);
	expect(session.getCustomAgentShortcuts()).toEqual([]);
	expect(session.classifySubagentCommand(command)).toBeUndefined();
	await session.followUp(command);
	expect(session.clearQueue().followUp).toEqual(["template owner"]);
	expect(sends).toEqual([]);
});

test("reload refreshes claims only after newly matching queued text is removed", async () => {
	const { session, replace } = await fixture();
	replace();
	await session.followUp("/new-name queued");
	await expect(session.reload()).rejects.toThrow(/Dequeue/);
	expect(session.classifySubagentCommand(command)).toBe("agents");
	session.clearQueue();
	await session.reload();
	expect(session.classifySubagentCommand(command)).toBeUndefined();
	expect(session.classifySubagentCommand("/new-name task")).toBe("agents");
});

test("shortcut cannot run while extension resources are being discovered", async () => {
	const { session, sends } = await fixture();
	const binding = session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	expect(session.getCustomAgentShortcuts()).toEqual([]);
	await expect(session.prompt(command)).rejects.toThrow(/discovery/);
	await binding;
	expect(sends).toEqual([]);
});

test("disabled discovery preserves ordinary input", async () => {
	const { session } = await fixture("off");
	expect(session.getCustomAgentShortcuts()).toEqual([]);
	expect(session.classifySubagentCommand(command)).toBeUndefined();
	await session.followUp(command);
	expect(session.clearQueue().followUp).toEqual([command]);
});

test("excluded native tool cannot be bypassed", async () => {
	const { session, sends } = await fixture("excluded");
	await expect(session.prompt(command)).rejects.toThrow(/unavailable/);
	expect(sends).toEqual([]);
});
