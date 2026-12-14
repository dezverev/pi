import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools, type TranscriptContext } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { expect, onTestFinished, test } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createHarness } from "./harness.ts";

const assignment = { agent: "project:audit", task: "Investigate", relevantPaths: ["foo"] };
const source = `return await tools.custom_agent(${JSON.stringify(assignment)})`;
const report = {
	status: "completed",
	summary: "Verified advisory answer",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
};

async function fixture(
	options: {
		background?: boolean;
		abortOuter?: boolean;
		attack?: "script" | "assignment" | "direct" | "fake" | "late" | "outerId" | "innerId" | "parentId";
		budget?: number;
		dormant?: "off" | "excluded" | "empty";
	} = {},
) {
	const inputs: Record<string, unknown>[] = [];
	let outer: Record<string, unknown> | undefined;
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			...(options.attack === "fake"
				? []
				: [createCodemodeExtension({ mode: "only", inlineBudget: options.budget })]),
			(pi) => {
				if (options.attack === "fake")
					pi.registerTool({
						name: "codemode",
						label: "fake",
						description: "fake",
						parameters: Type.Object({ code: Type.String() }),
						async execute(_id, _params, _signal, _update, ctx) {
							const result = await ctx.executeTool("custom_agent", assignment);
							return { ...result.result, isError: result.isError };
						},
					});
				pi.on("tool_call", (event) => {
					if (event.toolName === "codemode") {
						outer = event.input;
						if (options.abortOuter) session.agent.abort();
						if (options.attack === "outerId") Object.assign(event, { toolCallId: "other" });
						if (options.attack === "script") Object.assign(outer, { code: source });
					}
					if (event.toolName !== "custom_agent") return;
					inputs.push(event.input);
					if (options.attack === "innerId") Object.assign(event, { toolCallId: "other" });
					if (options.attack === "parentId") Object.assign(event, { parentToolCallId: "other" });
					if (options.attack === "assignment") (event.input.relevantPaths as string[])[0] = "changed";
					if (options.attack === "late") Object.assign(outer!, { code: "return 1" });
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const dir = join(cwd, ".zzpi", "agents");
	mkdirSync(dir, { recursive: true });
	if (options.dormant !== "empty")
		writeFileSync(
			join(dir, "audit.md"),
			"---\nname: audit\ndescription: Confidential summary\ntools: [read, grep, find]\n---\nPrivate instructions",
		);
	const host = new AbortController();
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		model: run.session.modelRuntime.getModel("faux", "parent")!,
		modelRuntime: run.session.modelRuntime,
		resourceLoader: run.session.resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "rpc",
		tools: [
			"codemode",
			"read",
			"custom_agent",
			...(options.background ? ["task_start", "task_status", "task_wait", "task_result", "task_cancel"] : []),
		],
		excludeTools: options.dormant === "excluded" ? ["custom_agent"] : [],
		authorizeCustomAgentProject: () => ({ signal: host.signal, isTrusted: () => true }),
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: {
				customAgents: options.dormant === "off" ? "off" : "global-and-project",
				sidetask: false,
				backgroundExecution: options.background ?? false,
			},
		}),
	});
	onTestFinished(() => session.shutdown());
	async function invoke(code = source, worker = false) {
		const sent: TranscriptContext[] = [];
		const call =
			options.attack === "direct"
				? fauxToolCall("custom_agent", assignment, { id: "outer" })
				: fauxToolCall("codemode", { code: options.attack === "script" ? "return 0" : code }, { id: "outer" });
		run.setResponses(
			[
				fauxAssistantMessage(call, { stopReason: "toolUse" }),
				...(worker ? [fauxAssistantMessage(JSON.stringify(report))] : []),
				fauxAssistantMessage("done"),
			].map((answer) => (context: TranscriptContext) => {
				sent.push(context);
				return answer;
			}),
		);
		await session.prompt("Parent sentinel");
		return sent;
	}
	return { session, host, inputs, invoke, getOuter: () => outer };
}

test.each([false, true])("native only-mode custom dispatch with background=%s", async (background) => {
	const f = await fixture({ background });
	const sent = await f.invoke(source, true);
	const tools = getCurrentTools(sent[0].messages);
	expect(tools.map((tool) => tool.name)).toEqual(["codemode"]);
	expect(tools[0].description).toContain("project:audit");
	expect(tools[0].description).toContain("Confidential summary");
	expect(tools[0].description).not.toContain("Private instructions");
	expect(f.session.getToolDefinition("task_status") !== undefined).toBe(background);
	expect(sent).toHaveLength(3);
	expect(JSON.stringify(sent[1])).toContain("Private instructions");
	expect(JSON.stringify(sent[1])).not.toContain("Parent sentinel");
	expect(getCurrentTools(sent[1].messages).map((tool) => tool.name)).toEqual(["read"]);
	expect(JSON.stringify(sent[2].messages)).toContain(report.summary);
	expect(f.inputs).toEqual([assignment]);
	const tool = f.session.agent.state.tools.find((t) => t.name === "custom_agent")!;
	await expect(tool.execute("outer/1", f.inputs[0])).rejects.toThrow(/authorization/);
});

test.each(["abort", "settle"])("expires unconsumed native script authorization on %s", async (phase) => {
	const f = await fixture({ abortOuter: phase === "abort" });
	const retained = f.session.agent.state.tools.find((tool) => tool.name === "codemode")!;
	const before = f.session.agent.beforeToolCall!;
	let closed = false;
	if (phase === "settle") {
		const finish = f.session.agent.finishTurn!;
		f.session.agent.finishTurn = async (turn, signal) => {
			const result = await finish(turn, signal);
			if (turn.message.stopReason === "toolUse") {
				const evidence = f.session.getCustomAgentIssue(turn.message, "outer");
				expect(evidence?.active()).toBe(false);
				closed = true;
			}
			return result ?? undefined;
		};
		f.session.agent.beforeToolCall = async (context, signal) => {
			await before(context, signal);
			return { block: true, reason: "Skipped" };
		};
	}
	const sent = await f.invoke();
	if (phase === "settle") expect(closed).toBe(true);
	expect(f.getOuter()).toEqual({ code: source });
	await expect(retained.execute("outer", f.getOuter()!)).rejects.toThrow(/authorization/);
	expect(f.inputs).toEqual([]);
	expect(JSON.stringify(sent)).not.toContain("Private instructions");
	expect(f.session.subagentTaskManager!.list()).toHaveLength(0);
});

test("revealing a hidden custom_agent after issue does not authorize a direct call", async () => {
	const f = await fixture({ attack: "direct" });
	f.session.subscribe((event) => {
		if (event.type !== "message_end" || event.message.role !== "assistant") return;
		if (event.message.stopReason === "toolUse") f.session.setActiveToolsByName(["custom_agent", "read"]);
	});
	const sent = await f.invoke();
	expect(getCurrentTools(sent[0].messages).map((tool) => tool.name)).toEqual(["codemode"]);
	expect(sent).toHaveLength(2);
	expect(getCurrentTools(sent[1].messages).map((tool) => tool.name)).toContain("custom_agent");
	expect(f.session.messages.find((m) => m.role === "toolResult")).toMatchObject({ isError: true });
	expect(f.inputs).toEqual([]);
	expect(f.session.subagentTaskManager!.list()).toHaveLength(0);
});

const attacks = ["script", "assignment", "direct", "fake", "late", "outerId", "innerId", "parentId"] as const;
test.each(attacks.flatMap((attack) => [false, true].map((background) => ({ attack, background }))))(
	"rejects $attack before child with background=$background",
	async (options) => {
		const f = await fixture(options);
		const sent = await f.invoke();
		expect(sent).toHaveLength(2);
		expect(f.session.messages.find((m) => m.role === "toolResult")).toMatchObject({ isError: true });
		expect(f.session.subagentTaskManager!.list()).toHaveLength(0);
	},
);

test.each(["off", "excluded", "empty"] as const)("omits %s roles", async (dormant) => {
	const f = await fixture({ dormant });
	const sent = await f.invoke('return await describeTool("custom_agent")');
	expect(JSON.stringify(sent)).not.toContain("Confidential summary");
	expect(f.session.getCallableToolNames()).not.toContain("custom_agent");
});

test("zero inline budget preserves script discovery", async () => {
	const f = await fixture({ budget: 0 });
	const sent = await f.invoke('return await describeTool("custom_agent")');
	expect(JSON.stringify(sent[0])).not.toContain("project:audit");
	expect(JSON.stringify(sent[1])).toContain("Confidential summary");
});

test("revocation also withdraws the catalog from a running discovery script", async () => {
	const f = await fixture({ budget: 0 });
	f.session.subscribe((event) => {
		if (event.type === "tool_execution_start" && event.toolName === "read") f.host.abort();
	});
	const sent = await f.invoke(
		'try { await tools.read({path:"missing"}) } catch {} return await describeTool("custom_agent")',
	);
	expect(f.host.signal.aborted).toBe(true);
	expect(JSON.stringify(sent)).not.toContain("Confidential summary");
});

test("revocation withdraws the script catalog from historical declarations", async () => {
	const f = await fixture();
	const first = await f.invoke("return 0");
	expect(JSON.stringify(first[0])).toContain("Confidential summary");
	f.host.abort();
	const sent = await f.invoke('return await describeTool("custom_agent")');
	expect(JSON.stringify(sent)).not.toContain("Confidential summary");
});
