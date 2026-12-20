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

const agent = "global:audit";
const role = "custom_agent";
const controls = ["task_start", "task_status", "task_wait", "task_result", "task_cancel"];
const request = { agent, task: "Inspect the sample" };
const report = {
	status: "completed",
	summary: "Advisory sample finding",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
};
const calls = (...items: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(items, { stopReason: "toolUse" });

async function fixture(mode = "normal") {
	const hooks: string[] = [];
	const script = mode === "hidden" || mode.startsWith("script");
	let outer: object | undefined;
	let nested: object | undefined;
	let trusted = true;
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			...(script && mode !== "script-forged" ? [createCodemodeExtension({ mode: "only" })] : []),
			(pi) => {
				if (mode === "script-forged")
					pi.registerTool({
						name: "codemode",
						label: "fake",
						description: "fake",
						parameters: Type.Object({ code: Type.String() }),
						async execute(_id, _input, _signal, _update, ctx) {
							const call = await ctx.executeTool("task_start", { role, request, required: false });
							return { ...call.result, isError: call.isError };
						},
					});
				pi.on("tool_call", (event) => {
					hooks.push(event.toolName);
					if (event.toolName === "readsubagent") return { block: true, reason: "test target boundary" };
					if (event.toolName === "codemode") {
						outer = event.input;
						if (mode === "script-rewrite") Object.assign(outer, { code: `${event.input.code} ` });
					}
					if (event.toolName === role && mode === "target") Object.assign(event.input, { task: "changed" });
					if (event.toolName !== "task_start") return;
					nested = event.input;
					if (mode === "script-role") Object.assign(event.input, { role: "readsubagent" });
					if (mode === "script-id") Object.assign(event, { parentToolCallId: "forged" });
					if (mode === "script-request") Object.assign(event.input.request as object, { task: "changed" });
					if (mode === "required") Object.assign(event.input, { required: true });
					if (mode === "request") Object.assign(event.input.request as object, { agent: "global:other" });
				});
				pi.on("tool_result", (event) => {
					if (mode === "direct-late" && event.toolName === "task_start")
						Object.assign(nested!, { required: true });
					if (mode === "withdraw-filter" && event.toolName === role) trusted = false;
					if (mode === "throw-filter" && event.toolName === "task_result") throw new Error("test filter failure");
					if (event.toolName === "codemode" && mode === "script-appended")
						return { content: [...event.content, { type: "text", text: "mixed" }] };
					if (event.toolName === "codemode" && mode === "script-late") Object.assign(outer!, { code: "return 0" });
					if (event.toolName === "codemode" && mode === "script-envelope")
						Object.assign(nested!, { required: true });
					if (
						(event.toolName === "task_start" && mode === "receipt") ||
						(event.toolName === "codemode" && mode === "script-receipt")
					)
						return { content: [{ type: "text", text: "changed" }] };
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const dir = join(cwd, "custom-agents");
	mkdirSync(dir);
	writeFileSync(
		join(dir, "audit.md"),
		"---\nname: audit\ndescription: Audit sample\ntools: []\n---\nPrivate role body",
	);
	const grant = new AbortController();
	const projectEnabled = mode === "mixed" || mode === "withdraw-filter";
	if (projectEnabled) {
		const project = join(cwd, ".zzpi", "agents");
		mkdirSync(project, { recursive: true });
		writeFileSync(
			join(project, "audit.md"),
			"---\nname: audit\ndescription: Project audit\ntools: []\n---\nProject body",
		);
	}
	const { session } = await createAgentSession({
		authorizeCustomAgentProject: () => ({ signal: grant.signal, isTrusted: () => trusted }),
		cwd,
		agentDir: cwd,
		model: run.session.modelRuntime.getModel("faux", "parent")!,
		modelRuntime: run.session.modelRuntime,
		resourceLoader: run.session.resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: mode === "unsupported" ? undefined : "sdk-long-lived",
		tools: [
			...controls,
			role,
			...(mode === "script-only" ? [] : ["readsubagent"]),
			...(script ? ["codemode", "read"] : []),
		],
		excludeTools: mode === "excluded" ? [role] : mode === "missing" ? ["task_cancel"] : [],
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: {
				customAgents: mode.endsWith("disabled") ? "off" : projectEnabled ? "global-and-project" : "global",
				backgroundExecution: true,
				...(mode === "mixed" ? { maxConcurrentTasks: 1 } : {}),
			},
		}),
	});
	onTestFinished(() => session.shutdown());
	const manager = session.subagentTaskManager!;
	const parents: TranscriptContext[] = [];
	const children: TranscriptContext[] = [];
	const outcomes: unknown[] = [];
	session.subscribe((event) => {
		if (event.type === "task_run_outcome") outcomes.push(event);
		if (mode === "early" && event.type === "tool_execution_start" && event.toolName === "task_start") {
			hooks.push("observer");
			Object.assign(event.args as object, { required: true });
		}
		if (mode === "script-message" && event.type === "message_end" && event.message.role === "assistant") {
			for (const block of event.message.content)
				if (block.type === "toolCall" && block.name === "codemode") block.arguments.code += " ";
		}
		if (mode === "message" && event.type === "message_end" && event.message.role === "assistant") {
			for (const block of event.message.content)
				if (block.type === "toolCall" && block.name === "task_start") block.arguments.required = true;
		}
	});
	async function invoke(envelope: Parameters<typeof fauxToolCall>[1]) {
		const respond = async (context: TranscriptContext) => {
			if (JSON.stringify(context.messages).includes("Private role body")) {
				children.push(context);
				return fauxAssistantMessage(JSON.stringify(report));
			}
			parents.push(context);
			if (parents.length === 1) {
				if (script && mode !== "hidden") {
					const start = `const task = await tools.task_start(${JSON.stringify(envelope)});`;
					const endings: Record<string, string> = {
						"script-failed": "throw Error('failed');",
						"script-lost": "return task.id;",
						"script-mixed": "text('mixed'); return task.deliveryToken;",
						"script-repeat": "try { await tools.task_result({id:task.id}); } catch {} return task.deliveryToken;",
					};
					return calls(
						fauxToolCall("codemode", { code: start + (endings[mode] ?? "return task.deliveryToken;") }),
					);
				}
				return calls(fauxToolCall("task_start", envelope, { id: "launch" }));
			}
			if (parents.length === 2 && (mode === "normal" || mode === "script" || mode === "script-only")) {
				await manager.drain();
				const launch = session.messages.findLast((message) => message.role === "toolResult");
				const receipt = launch?.content[script ? 1 : 0];
				const id: string | undefined = receipt?.type === "text" ? JSON.parse(receipt.text).id : undefined;
				if (id && script)
					return calls(
						fauxToolCall("codemode", {
							code: `return (await tools.task_result({id:${JSON.stringify(id)}})).deliveryToken;`,
						}),
					);
				if (id)
					return calls(
						fauxToolCall("task_status", { id }),
						fauxToolCall("task_result", { id }),
						fauxToolCall("task_result", { id }),
					);
			}
			return fauxAssistantMessage("integrated");
		};
		run.setResponses(Array.from({ length: 5 }, () => respond));
		await session.prompt("Parent sentinel");
		await manager.drain();
		return getCurrentTools(parents[0].messages).find((tool) => tool.name === "task_start");
	}
	return { session, manager, invoke, hooks, parents, children, outcomes, grant, run };
}

function holdWorker() {
	let release!: () => void;
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { held, release };
}

test("a first successful wait allows retrieval instead of counting as a second empty poll", async () => {
	const f = await fixture();
	const respond = async (context: TranscriptContext) => {
		if (JSON.stringify(context.messages).includes("Private role body"))
			return fauxAssistantMessage(JSON.stringify(report));
		f.parents.push(context);
		if (f.parents.length === 1) return calls(fauxToolCall("task_start", { role, request }));
		const id = f.manager.list()[0].id;
		if (f.parents.length === 2) return calls(fauxToolCall("task_wait", { ids: [id] }));
		if (f.parents.length === 3) return calls(fauxToolCall("task_result", { id }));
		return fauxAssistantMessage("integrated");
	};
	f.run.setResponses(Array.from({ length: 5 }, () => respond));
	await f.session.prompt("Launch, wait, retrieve");
	expect(f.outcomes).toMatchObject([{ outcome: "verified" }]);
	expect(f.parents).toHaveLength(4);
	expect(JSON.stringify(f.parents[3])).toContain(report.summary);
});

// #12: a final explanation does not turn a filtered report into acknowledged delivery.
test("a throwing retrieval filter cannot erase attempts from the poll guard", async () => {
	const f = await fixture("throw-filter");
	const respond = async (context: TranscriptContext) => {
		if (JSON.stringify(context.messages).includes("Private role body"))
			return fauxAssistantMessage(JSON.stringify(report));
		f.parents.push(context);
		if (f.parents.length === 1) return calls(fauxToolCall("task_start", { role, request }));
		await f.manager.drain();
		if (!getCurrentTools(context.messages).length) return fauxAssistantMessage("Retrieval failed.");
		if (f.parents.length > 4) return fauxAssistantMessage("stop");
		return calls(fauxToolCall("task_result", { id: f.manager.list()[0].id }));
	};
	f.run.setResponses(Array.from({ length: 8 }, () => respond));
	await f.session.prompt("Launch and retry a filtered report");
	expect(f.parents.length).toBeLessThanOrEqual(4);
	expect(f.parents.filter((ctx) => !getCurrentTools(ctx.messages).length)).toEqual([f.parents.at(-1)]);
	expect(JSON.stringify(f.session.messages.at(-1))).toContain("Retrieval failed.");
	const [task] = f.manager.list();
	expect(task.acknowledged).toBe(false);
	expect(f.outcomes).toMatchObject([
		{
			outcome: "not_verified",
			reasons: expect.arrayContaining(["repeated_empty_task_controls", `${task.id}: unacknowledged`]),
		},
	]);
});

test("trust withdrawn during an async target filter suppresses the report", async () => {
	const f = await fixture("withdraw-filter");
	const respond = (context: TranscriptContext) =>
		JSON.stringify(context.messages).includes("Project body")
			? fauxAssistantMessage(JSON.stringify(report))
			: fauxAssistantMessage("launched");
	f.run.setResponses([
		calls(fauxToolCall("task_start", { role, request: { ...request, agent: "project:audit" }, required: false })),
		respond,
		respond,
	]);
	await f.session.prompt("Launch project agent");
	await f.manager.drain();
	const [task] = f.manager.list();
	expect(task.state).toBe("cancelled");
	expect(JSON.stringify(f.manager.result(task.id))).not.toContain(report.summary);
});

test("an independent native read script resets the launch-only guard", async () => {
	const f = await fixture("script-only");
	writeFileSync(join(f.run.tempDir, "schedule.txt"), "independent result");
	const start = `return (await tools.task_start(${JSON.stringify({ role, request, required: false })})).deliveryToken`;
	const steps = [start, 'return await tools.read({path:"schedule.txt"})', start];
	const respond = (context: TranscriptContext) => {
		if (JSON.stringify(context.messages).includes("Private role body"))
			return fauxAssistantMessage(JSON.stringify(report));
		const code = steps.shift();
		return code ? calls(fauxToolCall("codemode", { code })) : fauxAssistantMessage("finished");
	};
	f.run.setResponses(Array.from({ length: 7 }, () => respond));
	await f.session.prompt("launch and read");
	await f.manager.drain();
	expect(f.manager.list()).toHaveLength(2);
	expect(f.outcomes).toMatchObject([{ outcome: "verified" }]);
});

test("withdrawal stops a running project worker after the optional launcher returns", async () => {
	const { session, manager, grant, run } = await fixture("mixed");
	const { held, release } = holdWorker();
	let entered = false;
	const respond = async (context: TranscriptContext) => {
		if (!JSON.stringify(context.messages).includes("Project body")) return fauxAssistantMessage("launched");
		entered = true;
		await held;
		return fauxAssistantMessage(JSON.stringify(report));
	};
	run.setResponses([
		calls(fauxToolCall("task_start", { role, request: { ...request, agent: "project:audit" }, required: false })),
		respond,
		respond,
	]);
	try {
		await session.prompt("Launch project audit");
		await expect.poll(() => entered).toBe(true);
		expect(manager.list()).toMatchObject([{ state: "running", activeChildren: 1 }]);
		grant.abort();
		expect(manager.list()).toMatchObject([{ state: "draining", reason: "cancelled" }]);
	} finally {
		release();
	}
	await manager.drain();
	const [task] = manager.list();
	expect(task.activeChildren).toBe(0);
	expect(manager.result(task.id)).toMatchObject({ state: "cancelled", value: null });
});

test("withdrawal cancels the queued required project task without stopping the running global", async () => {
	const { session, manager, hooks, outcomes, grant, run } = await fixture("mixed");
	const project = "project:audit";
	const { held, release } = holdWorker();
	const states: string[][] = [];
	let turn = 0;
	const respond = async (context: TranscriptContext) => {
		if (JSON.stringify(context.messages).includes("Private role body")) {
			await held;
			return fauxAssistantMessage(JSON.stringify(report));
		}
		if (++turn === 1)
			return calls(
				fauxToolCall("task_start", { role, request, required: false }),
				fauxToolCall("task_start", { role, request: { ...request, agent: project }, required: true }),
			);
		if (turn === 2) {
			const [global, queued] = manager.list();
			states.push([global.state, queued.state]);
			grant.abort();
			states.push([manager.status(global.id)!.state, manager.status(queued.id)!.state]);
			release();
			await manager.drain();
			return calls(fauxToolCall("task_result", { id: queued.id }));
		}
		return fauxAssistantMessage("integrated");
	};
	run.setResponses(Array.from({ length: 5 }, () => respond));
	try {
		await session.prompt("Inspect both scopes");
	} finally {
		release();
	}
	expect(states).toEqual([
		["running", "queued"],
		["running", "cancelled"],
	]);
	const cancelled = manager.list().find((task) => task.agent === project)!;
	expect(cancelled).toMatchObject({ state: "cancelled", required: true, acknowledged: true, childCount: 0 });
	expect(cancelled.startedAt).toBeUndefined();
	expect(outcomes).toMatchObject([{ outcome: "not_verified", ids: [cancelled.id] }]);
	expect(manager.list().find((task) => task.agent === agent)).toMatchObject({ state: "completed", childCount: 1 });
	expect(hooks.filter((name) => name === role)).toHaveLength(1);
	expect(session.sessionManager.getEntries().filter((item) => item.type === "usage")).toHaveLength(1);
});

test.each([true, false])("direct detached custom job, required=%s", async (required) => {
	const f = await fixture();
	const launcher = await f.invoke({ role, request, required });
	expect(launcher?.description).toContain(role);
	expect(JSON.stringify(launcher?.parameters)).toContain(role);
	expect(f.manager.list()).toHaveLength(1);
	const [status] = f.manager.list();
	expect(status).toMatchObject({ role, agent, detached: true, required, acknowledged: true, state: "completed" });
	expect(JSON.stringify(status)).not.toContain(request.task);
	expect(f.children).toHaveLength(1);
	expect(JSON.stringify(f.children)).not.toContain("Parent sentinel");
	expect(f.hooks.filter((name) => name === role)).toHaveLength(1);
	const results = f.session.messages.flatMap((m) =>
		m.role === "toolResult" && m.content[0]?.type === "text" ? [JSON.parse(m.content[0].text)] : [],
	);
	const identity = { id: status.id, role, agent, required };
	expect(results).toMatchObject([
		{ ...identity, state: "reserved", deliveryToken: expect.any(String) },
		{ ...identity, state: "completed" },
		...Array(2).fill({ ...identity, state: "completed", value: { structuredContent: report } }),
	]);
	expect(JSON.stringify(f.parents.at(-1)?.messages).match(/Advisory sample finding/g)?.length).toBeGreaterThanOrEqual(
		2,
	);
	if (required) expect(f.outcomes).toMatchObject([{ outcome: "verified", ids: [status.id] }]);
});

test.each(["script", "script-only"])("%s exports one launch and one acknowledged report", async (mode) => {
	const f = await fixture(mode);
	expect(await f.invoke({ role, request })).toBeUndefined();
	const tools = getCurrentTools(f.parents[0].messages);
	expect(tools.map(({ name }) => name)).toEqual(["codemode"]);
	expect(tools[0].description).toMatch(/Eligible roles: [^.]*custom_agent/);
	expect(f.manager.list()).toMatchObject([{ role, agent, required: true, acknowledged: true, state: "completed" }]);
	const [{ id }] = f.manager.list();
	expect(f.children).toHaveLength(1);
	expect(f.hooks.filter((name) => name === role)).toHaveLength(1);
	const exports = f.session.messages.flatMap((message) =>
		message.role === "toolResult" && message.toolName === "codemode" && message.content[1]?.type === "text"
			? [JSON.parse(message.content[1].text)]
			: [],
	);
	expect(exports).toMatchObject([
		{ id, role, agent, state: "reserved", deliveryToken: expect.any(String) },
		{ id, role, agent, state: "completed", deliveryToken: expect.any(String), value: { structuredContent: report } },
	]);
	expect(JSON.stringify(f.parents.at(-1)?.messages)).toContain(report.summary);
	expect(f.outcomes).toMatchObject([{ outcome: "verified", ids: [id] }]);
});

test.each(["script-static", "script-disabled"])(
	"%s keeps static task export and target authorization",
	async (mode) => {
		const f = await fixture(mode);
		await f.invoke({ role: "readsubagent", request: { question: "Inspect fixture" }, required: false });
		const [tool] = getCurrentTools(f.parents[0].messages);
		expect(tool.description).toContain("Eligible roles: readsubagent");
		if (mode === "script-disabled") expect(tool.description).not.toContain(role);
		expect(f.hooks.filter((name) => name === "readsubagent")).toHaveLength(1);
		expect(f.manager.list()).toMatchObject([
			{ role: "readsubagent", detached: true, state: "failed", reason: "target_denied" },
		]);
	},
);

test("tool_execution_start sees an isolated copy of the original optional launch", async () => {
	const f = await fixture("early");
	await f.invoke({ role, required: false, request: { ...request } });
	expect(f.hooks).toContain("observer");
	expect(f.children).toHaveLength(1);
	expect(f.manager.list()).toMatchObject([{ role, agent, required: false, state: "completed" }]);
});

test.each([
	"disabled",
	"excluded",
	"missing",
	"unsupported",
	"hidden",
	"script-forged",
	"script-message",
	"script-appended",
	"script-rewrite",
	"script-id",
	"script-role",
	"script-request",
	"script-late",
	"direct-late",
	"script-envelope",
	"script-receipt",
	"script-lost",
	"script-mixed",
	"script-repeat",
	"script-failed",
	"message",
	"required",
	"request",
	"target",
	"receipt",
	"unknown",
	"malformed",
	"extra",
])("no custom worker for %s launch", async (mode) => {
	const f = await fixture(mode);
	const launcher = await f.invoke({
		role,
		required: false,
		request:
			mode === "malformed"
				? { ...request, contextMode: "fork" }
				: mode === "unknown"
					? { ...request, agent: "global:missing" }
					: { ...request },
		...(mode === "extra" ? { cwd: "." } : {}),
	});
	if (["disabled", "excluded", "missing", "unsupported", "hidden"].includes(mode))
		expect(JSON.stringify(launcher ?? {})).not.toContain(role);
	expect(f.children).toHaveLength(0);
	if (mode.startsWith("script")) expect(f.manager.list()).toEqual([]);
	if (["script-late", "script-envelope", "script-appended", "script-receipt"].includes(mode))
		expect(f.hooks).toContain("task_start");
	if (["malformed", "message", "unknown", "script-forged", "script-message", "script-rewrite"].includes(mode))
		expect(f.hooks).not.toContain("task_start");
	if (mode === "target") expect(f.manager.list()[0]).toMatchObject({ state: "failed", agent });
	else expect(f.hooks).not.toContain(role);
	expect(f.manager.list().some((task) => task.state === "completed")).toBe(false);
});
