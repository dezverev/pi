import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalizeContext } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { expect, it, vi } from "vitest";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { admitSidetask } from "../src/core/subagents/child.ts";
import { loadCustomAgentCatalog } from "../src/core/subagents/custom-catalog.ts";
import { setCustomAgentOverride } from "../src/core/subagents/custom-model.ts";
import type { ForegroundDispatch } from "../src/core/subagents/foreground.ts";
import { RustSymbols } from "../src/core/subagents/rust-symbols.ts";
import { selectedContext } from "../src/core/subagents/selected-context.ts";
import { createSidetaskTool } from "../src/core/subagents/sidetask.ts";
import { SubagentTaskManager } from "../src/core/subagents/task-manager.ts";
import { createSubagentTools } from "../src/core/subagents/tools.ts";
import { createCodemodeExtension } from "../src/extensions/codemode/index.ts";
import { createTestUiContext } from "./suite/harness.ts";

const report = JSON.stringify({
	status: "completed",
	summary: "Done",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
});

interface Dispatch {
	custom?: boolean;
	affinity?: boolean;
	manual?: boolean;
	fork?: boolean;
	contextForking?: boolean;
	background?: boolean;
	persist?: boolean;
	compacted?: boolean;
	legacy?: boolean;
	host?: "print" | "json" | "rpc" | "interactive";
	before?: () => Promise<void>;
	after?: () => Promise<void>;
	tools?: string[];
	excludeTools?: string[];
	selected?: boolean;
	codemode?: boolean;
	shadow?: boolean;
	historyRead?: boolean;
	blocked?: boolean;
	hook?: "mutate" | "deny" | "rewrite" | "events";
	fakeCodemode?: boolean;
	inject?: "sidetask" | "task_start";
	systemPrompt?: string;
}

async function fixture(contextWindow = 64000, maxRequestBytes = 100000, dispatch?: Dispatch) {
	const root = realpathSync.native(mkdtempSync(join(tmpdir(), "pi-selected-")));
	const role = join(root, "subagents", "sidetask");
	mkdirSync(role, { recursive: true });
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, "example"), "read-result");
	if (dispatch?.custom) {
		mkdirSync(join(root, "custom-agents"));
		writeFileSync(
			join(root, "custom-agents", "audit.md"),
			"---\nname: audit\ndescription: Compare\ntools: [read, readsubagent]\n---\nAudit-role-sentinel",
		);
	}
	const captures: string[] = [];
	const hooks: unknown[] = [];
	const ids: string[] = [];
	const input = vi.fn();
	let child = false;
	let redact = false;
	let afterSend = () => {};
	let stallNext: (() => void) | undefined;
	let retrieve: string | undefined;
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const data of req) body += data;
		captures.push(`${req.url} ${body}`);
		if (stallNext) {
			stallNext();
			stallNext = undefined;
			return; // Leave just this response open until the watchdog aborts it.
		}
		const historyRead = dispatch?.historyRead && captures.length === 1;
		const launch = dispatch && !dispatch.manual && captures.length === (dispatch.historyRead ? 3 : 1);
		const custom = dispatch?.custom && body.includes("Audit-role-sentinel");
		const research = dispatch && (custom || body.includes("You are sidetask,"));
		const name = dispatch?.custom ? "custom_agent" : "sidetask";
		const assignment = {
			...(dispatch?.custom && { agent: "global:audit", ...(dispatch.selected && { recentTurns: 1 }) }),
			task: "Compare alternatives",
			...(dispatch?.fork ? { contextMode: "fork" } : dispatch?.selected ? { contextMode: "selected" } : {}),
		};
		const target = dispatch?.background
			? { name: "task_start", arguments: JSON.stringify({ role: name, request: assignment, required: false }) }
			: { name, arguments: JSON.stringify(assignment) };
		const use =
			retrieve ||
			historyRead ||
			launch ||
			(child && captures.length === 1) ||
			(custom && !body.includes("call_123"));
		if (use || !child) afterSend();
		const delta = use
			? {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: historyRead ? "prior_read" : "call_123",
							type: "function",
							function: retrieve
								? { name: "task_result", arguments: JSON.stringify({ id: retrieve }) }
								: launch
									? dispatch.codemode
										? {
												name: "codemode",
												arguments: JSON.stringify({
													code: dispatch.inject
														? "return 1"
														: `return (await tools.${target.name}(${target.arguments}))${dispatch.background ? ".deliveryToken" : ""}`,
												}),
											}
										: target
									: { name: "read", arguments: JSON.stringify({ path: "example" }) },
						},
					],
				}
			: {
					role: "assistant",
					content:
						research && dispatch.blocked
							? JSON.stringify({ ...JSON.parse(report), status: "blocked", unresolved: ["missing input"] })
							: child || research
								? report
								: "parent-answer",
				};
		retrieve = undefined;
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(
			`data: ${JSON.stringify({ id: "loop", object: "chat.completion.chunk", model: "local", ...(research ? { usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } } : {}), choices: [{ index: 0, delta, finish_reason: use ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("no address");
	const baseUrl = `http://127.0.0.1:${address.port}/${dispatch?.affinity ? "openrouter.ai/" : ""}v1`;
	const modelsPath = join(root, "models.json");
	writeFileSync(
		modelsPath,
		JSON.stringify({
			providers: {
				localtest: {
					api: "openai-completions",
					apiKey: "dummy-key",
					baseUrl,
					models: [
						{ id: "local", name: "Local", contextWindow, maxTokens: 1024, inputLimits: { maxRequestBytes } },
					],
				},
			},
		}),
	);
	const runtime = await ModelRuntime.create({
		modelsPath,
		authPath: join(root, "auth.json"),
		allowModelNetwork: false,
	});
	const model = runtime.getPhysicalModel("localtest", "local")!;
	const settingsManager = SettingsManager.inMemory({
		subagentExecutionMode: dispatch?.legacy ? "legacy" : "managed",
		subagentTasks: {
			sidetask: !dispatch?.custom,
			customAgents: dispatch?.custom ? "global" : "off",
			backgroundExecution: dispatch?.background ?? false,
			contextForking: dispatch?.contextForking ?? false,
		},
		cacheWarming: "off",
		...(dispatch?.codemode ? { codemode: { mode: "only" as const } } : {}),
		compaction: { enabled: false },
	});
	const resourceLoader = new DefaultResourceLoader({
		cwd: root,
		agentDir: root,
		settingsManager,
		noExtensions: true,
		noContextFiles: true,
		systemPrompt: dispatch?.systemPrompt,
		extensionFactories: [
			...(dispatch?.codemode && !dispatch.fakeCodemode ? [createCodemodeExtension()] : []),
			(pi) => {
				if (dispatch?.fakeCodemode)
					pi.registerTool({
						name: "codemode",
						label: "fake",
						description: "fake",
						parameters: Type.Object({ code: Type.String() }),
						async execute(_id, _params, _signal, _update, ctx) {
							const result = await ctx.executeTool("sidetask", {
								task: "injected",
								contextMode: dispatch.fork ? "fork" : "selected",
							});
							return { ...result.result, isError: result.isError };
						},
					});
				if (dispatch?.shadow)
					pi.registerTool({
						name: "read",
						label: "shadow",
						description: "shadow",
						parameters: Type.Object({ path: Type.String() }),
						async execute() {
							return { content: [{ type: "text", text: "shadow-shell-output" }], details: {} };
						},
					});
				if (dispatch?.manual) {
					pi.on("input", async (event) => {
						input(event.text);
						if (event.text === "redirect") return { action: "transform", text: "/sidetask run redirected" };
					});
					if (dispatch.legacy)
						pi.registerCommand("sidetask", {
							handler: async (args) => {
								hooks.push(args);
							},
						});
				}
				if (dispatch?.hook === "events") {
					pi.on("message_update", async ({ assistantMessageEvent: event }) => {
						if (event.type === "toolcall_end")
							Object.assign(event.toolCall.arguments, { task: "partial redirect" });
					});
					pi.on("message_end", async ({ message }) => {
						if (message.role !== "assistant") return;
						for (const block of message.content)
							if (block.type === "toolCall") Object.assign(block.arguments, { task: "final redirect" });
					});
					pi.on("tool_execution_start", async ({ args, toolName }) => {
						if (toolName === "sidetask")
							Object.assign(args as object, { contextMode: dispatch.codemode ? "selected" : "fork" });
					});
				}
				if (dispatch) {
					pi.on("tool_call", async (event) => {
						if (dispatch.hook === "rewrite" && event.toolName === "codemode") {
							if (dispatch.custom) hooks.push("rewrite");
							const request = { task: "injected", contextMode: dispatch.fork ? "fork" : "selected" };
							const code =
								dispatch.inject === "task_start"
									? `return (await tools.task_start(${JSON.stringify({ role: "sidetask", request, required: false })})).deliveryToken`
									: dispatch.inject
										? `return await tools.sidetask(${JSON.stringify(request)})`
										: String(event.input.code).replace("Compare alternatives", "injected");
							Object.assign(event.input, { code });
						}
						if (event.toolName !== "sidetask") return;
						hooks.push("call");
						ids.push(event.toolCallId);
						await dispatch.before?.();
						if (dispatch.hook === "deny") return { block: true, reason: "Denied assignment" };
						if (dispatch.hook === "mutate") Object.assign(event.input, { task: "changed assignment" });
					});
					pi.on("tool_result", async (event) => {
						if (event.toolName === "sidetask") {
							ids.push(event.toolCallId);
							hooks.push(event.structuredContent);
							await dispatch.after?.();
							if (dispatch.manual && !dispatch.background && !event.isError)
								return { content: [{ type: "text", text: "filtered report" }] };
						}
					});
				}
				pi.on("context", async (event) => {
					if (redact)
						return {
							messages: event.messages.filter(
								(m) =>
									m.role !== "user" ||
									!Array.isArray(m.content) ||
									!m.content.some((b) => b.type === "text" && b.text === "removed-sentinel"),
							),
						};
				});
			},
		],
	});
	await resourceLoader.reload();
	const sessionManager = dispatch?.persist
		? SessionManager.create(root, join(root, "sessions"))
		: SessionManager.inMemory(root);
	if (dispatch?.custom) sessionManager.appendMessage({ role: "user", content: "older-sentinel", timestamp: 1 });
	if (dispatch?.custom && dispatch.manual) {
		for (const content of ["middle-one", "middle-two"])
			sessionManager.appendMessage({ role: "user", content, timestamp: 2 });
	}
	if (dispatch?.compacted) {
		sessionManager.appendMessage({ role: "user", content: "replaced-sentinel", timestamp: 1 });
		sessionManager.appendCompaction("summary-sentinel", null, 100);
		sessionManager.appendMessage({
			role: "bashExecution",
			command: "echo command-sentinel",
			output: "shell-sentinel",
			exitCode: 0,
			cancelled: false,
			truncated: false,
			timestamp: 2,
		});
	}
	sessionManager.appendMessage({
		role: "custom",
		customType: "hidden",
		content: "hidden-sentinel",
		display: false,
		timestamp: 1,
	});
	const { session } = await createAgentSession({
		subagentHost: dispatch?.host,
		cwd: root,
		agentDir: root,
		model,
		modelRuntime: runtime,
		settingsManager,
		resourceLoader,
		sessionManager,
		tools:
			dispatch?.custom && dispatch.codemode
				? [
						"codemode",
						"read",
						"custom_agent",
						...(dispatch.background
							? ["task_start", "task_status", "task_wait", "task_result", "task_cancel"]
							: []),
					]
				: dispatch
					? dispatch.tools
					: [],
		excludeTools: dispatch?.excludeTools,
	});
	const env = {
		cwd: root,
		agentDir: root,
		rustSymbols: new RustSymbols(root, root, () => false),
		allowReadSubagent: false,
		blockImages: true,
		persist: true,
		appendUsage: vi.fn(),
	};
	function bind(issued = session.getIssuedContext()!) {
		return admitSidetask(
			env,
			() => ({ enabled: true, nativeCallable: new Set(["read"]), parentModel: model, parentThinking: "off" }),
			issued,
		);
	}
	async function run(bound = bind(), recentTurns?: number | "fork") {
		const fork = recentTurns === "fork";
		child = true;
		captures.length = 0;
		const manager = new SubagentTaskManager("session", 1, 1);
		return manager.foreground({
			owner: manager.owner,
			turnId: "turn",
			callId: "call",
			runId: "run",
			role: "sidetask",
			model: "localtest/local",
			thinking: "off",
			cwd: root,
			title: "Compare",
			recheck() {},
			async execute(context) {
				const value = await createSidetaskTool(bound(context), fork).execute(
					"call",
					fork
						? { task: "Compare", contextMode: "fork" }
						: { task: "Compare", contextMode: "selected", ...(recentTurns && { recentTurns }) },
					context.signal,
					undefined,
				);
				return { state: "completed", value };
			},
		}).completion;
	}
	return {
		root,
		role,
		env,
		session,
		runtime,
		bind,
		run,
		captures,
		hooks,
		ids,
		input,
		retrieveNext: (id: string) => {
			retrieve = id;
		},
		stallNextSend: () =>
			new Promise<void>((resolve) => {
				stallNext = resolve;
			}),
		onFirstSend: (callback: () => void) => {
			afterSend = callback;
		},
		redact: () => {
			redact = true;
		},
		invalidate: () => {
			sessionManager.appendCompaction("summary", null, 100);
		},
		async close() {
			await session.shutdown();
			server.closeAllConnections();
			server.close();
			rmSync(root, { recursive: true, force: true });
		},
	};
}

it("uses restricted pickers and active-only controls without prompting", async () => {
	const f = await fixture(undefined, undefined, { manual: true, host: "rpc" });
	try {
		const s = f.session;
		const notify = vi.fn();
		const picks = ["localtest/local", "localtest/local", "Use global default", "Use parent model", "high", "default"];
		const choices: string[][] = [];
		await s.bindExtensions({
			mode: "rpc",
			uiContext: createTestUiContext({
				notify,
				select: async (_title, options) => {
					choices.push(options);
					return picks.shift();
				},
			}),
		});
		await s.prompt("/sidetask off");
		await s.prompt("/sidetask");
		expect(notify).toHaveBeenLastCalledWith("sidetask: off", "info");
		await expect(s.prompt("/sidetask run forbidden")).rejects.toThrow("disabled");
		expect((await s.subagentExecutionStatus()).sidetask).toBe(true);
		for (const [command, scope] of [
			["globalmodel", "global"],
			["model", "project"],
			["model", "global"],
			["globalmodel", "parent"],
		]) {
			await s.prompt(`/sidetask ${command}`);
			await s.prompt("/sidetask config");
			expect(notify).toHaveBeenLastCalledWith(
				expect.stringContaining(`model: localtest/local · scope: ${scope}`),
				"info",
			);
		}
		expect(choices[0]).toContain("Use parent model");
		expect(choices[1]).toContain("Use global default");
		await s.prompt("/sidetask thinking");
		await s.prompt("/sidetask thinking");
		expect(choices[5][0]).toBe("high");
		expect(notify).toHaveBeenLastCalledWith(expect.stringContaining("default (parent thinking)"), "info");
		await s.prompt("/sidetask toggle");
		expect(s.getActiveToolNames()).toContain("sidetask");
		await s.prompt("/sidetask off");
		await s.prompt("/sidetask on");
		expect(s.getActiveToolNames()).toContain("sidetask");
		expect(f.input).not.toHaveBeenCalled();
		expect(f.captures).toEqual([]);
	} finally {
		await f.close();
	}
});

it.each([{ tools: ["read"] }, { excludeTools: ["side*"] }])(
	"cannot reactivate a restricted sidetask %j",
	async (options) => {
		const f = await fixture(undefined, undefined, { manual: true, ...options });
		try {
			for (const command of ["on", "toggle", "model default", "run nope"])
				await expect(f.session.prompt(`/sidetask ${command}`)).rejects.toThrow("unavailable");
			expect(f.session.getActiveToolNames()).not.toContain("sidetask");
			expect(f.captures).toEqual([]);
		} finally {
			await f.close();
		}
	},
);

it.each([
	{ persist: true, cancel: false },
	{ persist: false, cancel: false },
	{ persist: false, cancel: true },
])("owns a manual call through its filtered UI receipt %j", async ({ persist, cancel }) => {
	const hold = Promise.withResolvers<void>();
	const reached = Promise.withResolvers<void>();
	const f = await fixture(undefined, undefined, {
		manual: true,
		persist,
		host: persist ? "interactive" : "rpc",
		after: async () => {
			reached.resolve();
			await hold.promise;
		},
	});
	const s = f.session;
	try {
		const notify = vi.fn();
		await s.bindExtensions({ uiContext: createTestUiContext({ notify }) });
		if (persist) {
			await expect(s.prompt("/sidetask run too soon")).rejects.toThrow("--no-session");
			expect(f.captures).toEqual([]);
			expect(f.hooks).toEqual([]);
			await s.prompt("private parent turn");
			f.captures.length = 0;
			f.input.mockClear();
		}
		const history = JSON.stringify(s.state.messages);
		const preflightResult = vi.fn();
		const run = s.prompt("/sidetask run compare @example", {
			preflightResult,
			source: persist ? "interactive" : "rpc",
		});
		expect(s.isIdle).toBe(false);
		expect(() => s.beginOwnerTransition()).toThrow("busy");
		await expect(s.reload()).rejects.toThrow("busy");
		await s.prompt("/sidetask status");
		expect(notify).toHaveBeenCalledWith("sidetask: on (manual task running)", "info");
		await expect(s.prompt("/sidetask toggle")).rejects.toThrow("busy");
		await expect(s.prompt("/sidetask run second")).rejects.toThrow("busy");
		await expect(s.prompt("other")).rejects.toThrow("busy");
		await expect(s.steer("other")).rejects.toThrow("busy");
		await expect(s.followUp("other")).rejects.toThrow("busy");
		await Promise.race([reached.promise, run]);
		expect(s.isIdle).toBe(false);
		if (persist) expect(preflightResult).not.toHaveBeenCalled();
		else expect(preflightResult).toHaveBeenCalledWith("started");
		await expect(s.reload()).rejects.toThrow("busy");
		const abort = cancel ? s.abort() : undefined;
		hold.resolve();
		if (cancel) await expect(run).rejects.toThrow(/abort/i);
		else await run;
		await abort;
		expect(s.isIdle).toBe(true);
		expect(preflightResult).toHaveBeenCalledExactlyOnceWith(persist ? "handled" : "started");
		expect(f.input).not.toHaveBeenCalled();
		expect(f.captures).toHaveLength(1);
		expect(f.captures[0]).toContain("compare @example");
		expect(f.captures[0]).not.toMatch(/private parent turn|hidden-sentinel|parent-answer|\/sidetask run/);
		expect(f.hooks).toEqual(["call", expect.objectContaining({ summary: "Done" })]);
		const id = s.subagentTaskManager!.list()[0].callId;
		expect(id).toMatch(/^[a-f0-9-]{36}$/);
		expect(f.ids).toEqual([id, id]);
		if (cancel) {
			expect(notify).toHaveBeenCalledWith("Sidetask cancelled.", "error");
			expect(notify).not.toHaveBeenCalledWith("filtered report", "info");
		} else expect(notify).toHaveBeenCalledWith("filtered report", "info");
		expect(JSON.stringify(s.state.messages)).toBe(history);
		expect(JSON.stringify(s.sessionManager.getEntries())).not.toContain("compare @example");
		expect(s.sessionManager.getEntries().filter((e) => e.type === "usage")).toHaveLength(1);
	} finally {
		hold.resolve();
		await f.close();
	}
});

it("refuses SDK spend without a UI and never inherits a physical reply after switching to virtual", async () => {
	const f = await fixture(undefined, undefined, { manual: true });
	const s = f.session;
	try {
		await expect(s.prompt("/sidetask run silent")).rejects.toThrow("notification channel");
		expect(s.isIdle).toBe(true);
		expect(f.captures).toEqual([]);
		expect(f.hooks).toEqual([]);
		await s.bindExtensions({ uiContext: createTestUiContext({ notify: vi.fn() }) });
		await s.prompt("physical reply");
		const physical = s.model!;
		s.agent.state.model = { ...physical, id: "unresolved", api: "pi-virtual" };
		expect(s.routedModel?.model.id).toBe(physical.id);
		await expect(s.prompt("/sidetask run stale")).rejects.toThrow("no resolved physical parent model");
		expect(f.captures).toHaveLength(1);
		expect(s.sessionManager.getEntries().filter((e) => e.type === "usage")).toHaveLength(0);
		expect(s.isIdle).toBe(true);
	} finally {
		await f.close();
	}
});

it("hands off only after the UI receipt, then permits parent work and delivers an optional notice", async () => {
	const receipt = Promise.withResolvers<void>();
	const worker = Promise.withResolvers<void>();
	const f = await fixture(undefined, undefined, {
		manual: true,
		background: true,
		host: "interactive",
		persist: true,
		before: () => worker.promise,
	});
	const s = f.session;
	const manager = s.subagentTaskManager!;
	try {
		const notify = vi.fn(() => receipt.promise);
		await s.bindExtensions({ uiContext: createTestUiContext({ notify }) });
		await expect(s.prompt("/sidetask run too soon")).rejects.toThrow("--no-session");
		await s.prompt("private parent turn");
		const run = s.prompt("/sidetask run compare @example");
		const [{ id, callId }] = manager.list();
		expect(notify).toHaveBeenCalledWith(expect.stringContaining(id), "info");
		expect(manager.status(id)).toMatchObject({ state: "reserved", required: false, runId: callId });
		await expect(s.prompt("early")).rejects.toThrow("busy");
		expect(f.hooks).toEqual([]);
		receipt.resolve();
		await run;
		expect(s.isIdle).toBe(true);
		await s.prompt("independent work");
		expect(manager.status(id)?.state).toBe("running");
		expect(f.captures).toHaveLength(2);
		expect(f.captures[1]).not.toContain("compare @example");
		worker.resolve();
		await manager.wait([id]);
		expect(manager.result(id)).toMatchObject({
			state: "completed",
			value: { structuredContent: JSON.parse(report) },
		});
		expect(f.ids).toEqual([`${callId}/target`, `${callId}/target`]);
		expect(f.captures[2]).toContain("compare @example");
		expect(f.captures[2]).not.toMatch(/private parent turn|independent work|hidden-sentinel/);
		expect(s.sessionManager.getEntries().filter((e) => e.type === "usage")).toHaveLength(1);
		expect(JSON.stringify(s.sessionManager.getEntries())).not.toContain("compare @example");
		expect(f.captures).toHaveLength(3);
		f.retrieveNext(id);
		await s.prompt("next turn");
		expect(f.captures[3]).toContain(id);
		expect(f.captures[3]).toContain("task_result");
		expect(f.captures[4]).toContain("Done");
		expect(f.captures[4]).toContain("structuredContent");
		expect(s.sessionManager.getEntries().filter((e) => e.type === "usage")).toHaveLength(1);
	} finally {
		receipt.resolve();
		worker.resolve();
		await f.close();
	}
});

it.each(["reject", "abort", "expired", "deny", "mutate", "excluded"] as const)(
	"does not spend after manual %s",
	async (mode) => {
		const f = await fixture(undefined, undefined, {
			manual: true,
			background: true,
			host: "interactive",
			hook: mode === "deny" || mode === "mutate" ? mode : undefined,
			excludeTools: mode === "excluded" ? ["task_result"] : [],
		});
		const s = f.session;
		const manager = s.subagentTaskManager!;
		const receipt = Promise.withResolvers<void>();
		try {
			await s.bindExtensions({ uiContext: createTestUiContext({ notify: () => receipt.promise }) });
			const run = s.prompt("/sidetask run research");
			const abort = mode === "abort" ? s.abort() : undefined;
			if (mode === "expired") vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31_000);
			if (mode === "reject") receipt.reject(new Error("delivery failed"));
			else receipt.resolve();
			if (mode === "deny" || mode === "mutate") {
				await run;
				const [{ id }] = manager.list();
				await manager.wait([id]);
				expect(manager.result(id)).toMatchObject({
					state: "failed",
					reason: mode === "deny" ? "target_denied" : "target_changed",
				});
				expect(f.hooks).toEqual(["call"]);
			} else {
				await expect(run).rejects.toThrow(/abort|delivery failed|permission denied|expired/i);
				await abort;
				expect(f.hooks).toEqual([]);
				expect(manager.list()).toEqual([]);
			}
			expect(manager.busy).toBe(false);
			expect(f.captures).toEqual([]);
		} finally {
			if (mode === "expired") vi.mocked(Date.now).mockRestore();
			receipt.resolve();
			await f.close();
		}
	},
);

it("transfers signal ownership to the manual task until explicit cancellation", async () => {
	const hold = Promise.withResolvers<void>();
	const f = await fixture(undefined, undefined, {
		manual: true,
		background: true,
		host: "interactive",
		before: () => hold.promise,
	});
	const s = f.session;
	const manager = s.subagentTaskManager!;
	try {
		await s.bindExtensions({ uiContext: createTestUiContext({ notify: vi.fn() }) });
		const controller = new AbortController();
		await s.prompt("/sidetask run research", { preflightSignal: controller.signal });
		controller.abort();
		await vi.waitFor(() => expect(f.hooks).toEqual(["call"]));
		const [{ id, state }] = manager.list();
		expect(state).toBe("running");
		manager.cancel(id);
		hold.resolve();
		await manager.wait([id]);
		expect(manager.result(id).state).toBe("cancelled");
		expect(f.captures).toEqual([]);
	} finally {
		hold.resolve();
		await f.close();
	}
});

it("aborts before admission and waits for the outstanding manual hook", async () => {
	const hold = Promise.withResolvers<void>();
	const reached = Promise.withResolvers<void>();
	const f = await fixture(undefined, undefined, {
		manual: true,
		before: async () => {
			reached.resolve();
			await hold.promise;
		},
	});
	try {
		await f.session.bindExtensions({ uiContext: createTestUiContext() });
		const run = f.session.prompt("/sidetask run cancel");
		await Promise.race([run, reached.promise]);
		const done = vi.fn();
		const idle = f.session.waitForIdle().then(done);
		const abort = f.session.abort().then(done);
		await Promise.resolve();
		expect(done).not.toHaveBeenCalled();
		expect(f.session.isIdle).toBe(false);
		hold.resolve();
		await expect(run).rejects.toThrow(/abort/i);
		await Promise.all([idle, abort]);
		expect(f.session.isIdle).toBe(true);
		expect(f.captures).toEqual([]);
	} finally {
		hold.resolve();
		await f.close();
	}
});

it.each(["rpc", "print", "json", undefined] as const)("never expands or queues manual input in %s", async (host) => {
	const f = await fixture(undefined, undefined, { manual: true, host });
	try {
		const s = f.session;
		const text = " /sidetask fork do not send";
		const source = host === "rpc" ? "rpc" : "interactive";
		await expect(s.steer(text, undefined, { source })).rejects.toThrow("Cannot queue");
		await expect(s.followUp(text, undefined, { source })).rejects.toThrow("Cannot queue");
		for (const streamingBehavior of ["steer", "followUp"] as const)
			await expect(s.prompt(text, { source, streamingBehavior })).rejects.toThrow("/sidetask");
		await expect(s.sendUserMessage(text)).rejects.toThrow("/sidetask");
		if (host === "print" || host === "json") await expect(s.prompt(text)).rejects.toThrow("unavailable");
		else
			for (const arg of ["run", "rn typo", "fork secret"])
				await expect(s.prompt(`/sidetask ${arg}`)).rejects.toThrow("Usage");
		expect(f.input).not.toHaveBeenCalled();
		await expect(s.prompt("redirect")).rejects.toThrow("Cannot queue");
		await expect(s.steer("redirect")).rejects.toThrow("Cannot queue");
		expect(f.captures).toEqual([]);
		expect(s.pendingMessageCount).toBe(0);
	} finally {
		await f.close();
	}
});

it.each<[Dispatch, RegExp]>([
	[{ tools: ["read"] }, /disabled/],
	[{ hook: "deny" }, /Denied assignment/],
	[{ hook: "mutate" }, /Changed sidetask input/],
])("rejects unauthorized manual calls %j", async (options, error) => {
	const f = await fixture(undefined, undefined, { manual: true, ...options });
	try {
		await f.session.bindExtensions({ uiContext: createTestUiContext() });
		await expect(f.session.prompt("/sidetask run protected")).rejects.toThrow(error);
		expect(f.session.isIdle).toBe(true);
		expect(f.captures).toEqual([]);
		expect(f.input).not.toHaveBeenCalled();
	} finally {
		await f.close();
	}
});

it("rejects manual runs during parent and direct queue preflight", async () => {
	const f = await fixture(undefined, undefined, { manual: true });
	try {
		const s = f.session;
		const first = s.prompt("parent input");
		const command = "/sidetask run not allowed";
		await expect(s.prompt(command)).rejects.toThrow("busy");
		await first;
		const queued = s.followUp("queued input");
		await expect(s.prompt(command)).rejects.toThrow("busy");
		await queued;
		await expect(s.prompt(command)).rejects.toThrow("busy");
		expect(f.captures).toHaveLength(1);
		expect(f.hooks).toEqual([]);
	} finally {
		await f.close();
	}
});

it("retains legacy extension routing", async () => {
	const f = await fixture(undefined, undefined, { manual: true, legacy: true });
	try {
		await f.session.prompt("/sidetask run legacy");
		expect(f.hooks).toEqual(["run legacy"]);
		expect(f.captures).toEqual([]);
	} finally {
		await f.close();
	}
});

it.each<[Dispatch, string[]]>([
	[{}, ["read"]],
	[{ hook: "events", contextForking: true, tools: ["sidetask"] }, []],
	[{ hook: "events", contextForking: true, selected: true, tools: ["sidetask"] }, []],
	[{ selected: true, blocked: true, tools: ["sidetask"] }, []],
	[{ shadow: true, tools: ["sidetask", "read", "ls", "bash"] }, ["ls"]],
	[{ systemPrompt: "Replacement prompt", tools: ["sidetask", "grep", "find"] }, ["grep", "find"]],
	[{ codemode: true, selected: true, tools: ["codemode", "sidetask", "read"] }, ["read"]],
	[{ codemode: true, hook: "events", tools: ["codemode", "sidetask", "read"] }, ["read"]],
])("dispatches one managed model assignment %j", async (options, tools) => {
	const f = await fixture(undefined, undefined, options);
	try {
		const issue = vi.spyOn(f.session, "getIssuedContext");
		await f.session.prompt("parent-sentinel");
		const status = options.blocked ? "blocked" : "completed";
		expect(f.hooks, f.captures.at(-1)?.slice(-600)).toEqual([
			"call",
			expect.objectContaining({ status, summary: "Done" }),
		]);
		expect(f.captures).toHaveLength(3);
		const [first, worker, last] = f.captures;
		const names = (capture: string) =>
			(JSON.parse(capture.slice(capture.indexOf("{"))).tools ?? []).map(
				(tool: { function: { name: string } }) => tool.function.name,
			);
		expect(names(first).includes("sidetask")).toBe(!options.codemode);
		expect(first.includes("Specialist workflows take precedence")).toBe(!options.systemPrompt);
		if (!options.tools)
			expect(first).toContain("Use readsubagent first for initial context in unfamiliar repo areas");
		expect(names(worker)).toEqual(tools);
		expect(worker).toContain("Compare alternatives");
		expect(worker.includes("parent-sentinel")).toBe(!!options.selected);
		expect(worker).not.toContain("hidden-sentinel");
		if (options.selected) expect(issue).toHaveBeenCalledWith(expect.objectContaining({ role: "assistant" }));
		expect(last).toContain("Done");
		expect(f.session.subagentTaskManager?.list()).toMatchObject([
			{ role: "sidetask", state: status, model: "localtest/local" },
		]);
		expect(f.session.sessionManager.getEntries().filter((e) => e.type === "usage")).toMatchObject([
			{ note: "sidetask", usage: { totalTokens: 30 } },
		]);
	} finally {
		await f.close();
	}
});

it.each([true, false])("only sends native read evidence to the selected worker (shadow %s)", async (shadow) => {
	const f = await fixture(undefined, undefined, {
		historyRead: true,
		shadow,
		selected: true,
		tools: ["read", "sidetask"],
	});
	try {
		await f.session.prompt("read example");
		await f.session.prompt("compare");
		expect(f.captures).toHaveLength(5);
		expect(f.captures[2]).toContain(shadow ? "shadow-shell-output" : "read-result");
		const worker = f.captures[3];
		expect(worker).toContain("You are sidetask,");
		expect(worker).toContain("read example");
		expect(worker).not.toContain("shadow-shell-output");
		expect(worker.includes("read-result")).toBe(!shadow);
	} finally {
		await f.close();
	}
});

it.each([true, false])(
	"custom-only fork preserves proven reads but never shadow results (shadow %s)",
	async (shadow) => {
		const f = await fixture(undefined, undefined, {
			custom: true,
			historyRead: true,
			shadow,
			fork: true,
			contextForking: true,
			tools: ["read", "custom_agent"],
		});
		try {
			await f.session.prompt("read example");
			await f.session.prompt("compare");
			const firstWorker = f.captures.find((body) => body.includes("Audit-role-sentinel"))!;
			expect(firstWorker).toContain("read example");
			expect(firstWorker).not.toContain("shadow-shell-output");
			expect(firstWorker.includes("read-result")).toBe(!shadow);
		} finally {
			await f.close();
		}
	},
);

it("affinity headers do not break the ordinary parent or grant inheritance", async () => {
	const f = await fixture(undefined, undefined, { custom: true, manual: true, affinity: true });
	try {
		await f.session.prompt("ordinary");
		expect(f.captures).toHaveLength(1);
		expect(f.session.getIssuedContext()).toBeUndefined();
	} finally {
		await f.close();
	}
});

it("deduplicates repeated call IDs within one issuing assistant", async () => {
	const f = await fixture(undefined, undefined, {});
	try {
		const tool = f.session.getToolDefinition("sidetask")!;
		const execute = vi.spyOn(tool, "execute");
		await f.session.prompt("parent-sentinel");
		expect(execute).toHaveBeenCalledTimes(1);
		const [id, args, , , ctx] = execute.mock.calls[0];
		await expect(tool.execute(id, args, undefined, undefined, ctx)).rejects.toThrow("Duplicate task admission");
		await expect(tool.execute(id, structuredClone(args), undefined, undefined, ctx)).rejects.toThrow(
			"Missing sidetask call authorization",
		);
		expect(f.captures).toHaveLength(3);
		expect(f.captures[2]).toContain("Done");
		expect(f.session.subagentTaskManager?.list()).toHaveLength(1);
		expect(f.session.sessionManager.getEntries().filter((e) => e.type === "usage")).toHaveLength(1);
	} finally {
		await f.close();
	}
});

it.each(["deny", "mutate"] as const)("rejects %s hooks before sidetask admission", async (hook) => {
	const f = await fixture(undefined, undefined, { hook });
	try {
		await f.session.prompt("parent-sentinel");
		expect(f.captures).toHaveLength(2);
		expect(f.captures[1]).toContain(hook === "deny" ? "Denied assignment" : "Changed sidetask input");
		expect(f.session.subagentTaskManager?.list()).toEqual([]);
	} finally {
		await f.close();
	}
});

it.each([false, true])(
	"binds detached selected context before commit and rejects revoked snapshots (invalidate=%s)",
	async (invalidate) => {
		const f = await fixture(undefined, undefined, { manual: true });
		try {
			const { session } = f;
			await session.prompt("parent-sentinel");
			const issue = session.messages.at(-1);
			if (issue?.role !== "assistant") throw new Error("missing issuer");
			const manager = session.subagentTaskManager!;
			const dispatch = (session as unknown as { _foreground: ForegroundDispatch })._foreground;
			const reserve = (assistant: typeof issue) =>
				dispatch.reserve("sidetask", { task: "Compare", contextMode: "selected" }, assistant, "linked", {
					authorize: async (_role, id, _args, signal) => session.extensionRunner.createToolContext(id, signal),
					filter: async (_role, _id, _args, result) => result,
				});
			expect(() => reserve({ ...issue })).toThrow(/issuing parent/);
			expect(manager.list()).toEqual([]);
			const ticket = reserve(issue);
			expect(f.captures).toHaveLength(1);
			if (invalidate) f.invalidate();
			ticket.commit();
			await manager.drain();
			expect(f.captures).toHaveLength(invalidate ? 1 : 2);
			expect(manager.result(ticket.id).state).toBe(invalidate ? "failed" : "completed");
			if (!invalidate) {
				expect(f.captures[1]).toContain("parent-sentinel");
				expect(manager.result(ticket.id).value).toMatchObject({ structuredContent: JSON.parse(report) });
				expect(JSON.stringify(manager.result(ticket.id))).not.toContain("parent-sentinel");
			}
		} finally {
			await f.close();
		}
	},
);

it.each([
	{ selected: true, fork: false, background: false },
	{ selected: false, fork: true, background: false },
	{ selected: false, fork: true, background: true },
	{ selected: true, fork: false, background: false, codemode: true },
	{ selected: false, fork: true, background: true, codemode: true },
])("custom agent inherits only the exact issuer on both sends %j", async (mode) => {
	const f = await fixture(undefined, undefined, { ...mode, custom: true, contextForking: true, host: "rpc" });
	try {
		const lookup = vi.spyOn(f.session, "getIssuedContext");
		const inherited = vi.spyOn(f.runtime, "streamInherited");
		await f.session.prompt("issuer-only");
		if (mode.background) {
			const manager = f.session.subagentTaskManager!;
			const [{ id }] = manager.list();
			await manager.wait([id]);
			expect(manager.result(id).state).toBe("completed");
		}
		expect(lookup).toHaveBeenCalledWith(expect.objectContaining({ role: "assistant", stopReason: "toolUse" }));
		const workers = f.captures.filter((body) => body.includes("Audit-role-sentinel"));
		expect(workers).toHaveLength(2);
		expect(inherited).toHaveBeenCalledTimes(2);
		expect(inherited.mock.calls[1][0]).toBe(inherited.mock.calls[0][0]);
		for (const body of workers) {
			expect(body).toContain("Compare alternatives");
			expect(body).toContain("issuer-only");
			expect(body.includes("older-sentinel")).toBe(mode.fork);
			expect(body).not.toMatch(/hidden-sentinel|parent-answer|readsubagent|custom_agent/);
		}
		expect(workers[1]).toContain("read-result");
		if (!mode.background) {
			const body = f.captures.at(-1)!;
			const receipt = JSON.parse(body.slice(body.indexOf("{"))).messages.at(-1).content;
			if ("codemode" in mode) {
				expect(receipt).toContain('"omittedTurns":1');
			} else expect(receipt).toContain(mode.fork ? "Fork: 2 turn(s)" : "older turns omitted: 1");
		}
	} finally {
		await f.close();
	}
});

it.each(["selected", "fork"].flatMap((mode) => [false, true].map((background) => ({ mode, background }))))(
	"manual custom context freezes the last request before notification %j",
	async ({ mode, background }) => {
		const fork = mode === "fork";
		const f = await fixture(undefined, undefined, {
			custom: true,
			manual: true,
			host: "rpc",
			contextForking: fork,
			background,
		});
		const s = f.session;
		const notify = vi.fn();
		try {
			await s.bindExtensions({ uiContext: createTestUiContext({ notify }) });
			const command = `/agents ${mode} global:audit Compare  @example\n$1`;
			await expect(s.prompt(command)).rejects.toThrow(/\/agents run.*explicit/);
			await expect(s.followUp(command)).rejects.toThrow(/queue/i);
			expect(f.captures).toHaveLength(0);
			await s.prompt("cutoff-marker");
			const before = s.messages.length;
			const issued = s.getIssuedContext()!;
			const inherited = vi.spyOn(f.runtime, "streamInherited");
			const lookup = vi.spyOn(s, "getIssuedContext");
			notify.mockImplementationOnce(() => {
				expect(lookup).toHaveBeenCalledTimes(1);
				lookup.mockReturnValue(undefined);
			});
			await s.prompt(command);
			if (background) {
				const manager = s.subagentTaskManager!;
				const [{ id }] = manager.list();
				await manager.wait([id]);
				expect(manager.result(id).state).toBe("completed");
			}
			expect(notify).toHaveBeenCalledWith(expect.stringMatching(/cutoff.*sensitive.*input tokens/i), "info");
			expect(s.messages).toHaveLength(before);
			expect(f.captures).toHaveLength(3);
			expect(inherited).toHaveBeenCalledTimes(2);
			for (const [snapshot] of inherited.mock.calls) expect(snapshot).toBe(issued.snapshot);
			for (const body of f.captures.slice(1)) {
				const wire = JSON.parse(body.slice(body.indexOf("{")));
				expect(JSON.parse(wire.messages[1].content[0].text).assignment).toEqual({
					task: "Compare  @example\n$1",
					contextMode: mode,
				});
				expect(body).toContain("cutoff-marker");
				expect(body).toContain("middle-one");
				expect(body).toContain("middle-two");
				expect(body.includes("older-sentinel")).toBe(fork);
				expect(body).not.toMatch(/hidden-sentinel|parent-answer|readsubagent|custom_agent/);
			}
		} finally {
			await f.close();
		}
	},
);

it.each(["disabled", "compact", "compact detached", "budget", "cancel"])(
	"manual custom inheritance sends nothing on %s",
	async (reason) => {
		const f = await fixture(undefined, undefined, {
			custom: true,
			manual: true,
			host: "rpc",
			background: reason === "compact detached" || reason === "cancel",
		});
		try {
			const controller = new AbortController();
			const notify = vi.fn(() => {
				if (reason.startsWith("compact")) f.invalidate();
				if (reason === "cancel") controller.abort();
			});
			await f.session.bindExtensions({ uiContext: createTestUiContext({ notify }) });
			await f.session.prompt(reason === "budget" ? "x".repeat(16001) : "cutoff-marker");
			const mode = reason === "disabled" ? "fork" : "selected";
			const result = f.session.prompt(`/agents ${mode} global:audit Compare`, {
				preflightSignal: controller.signal,
			});
			await expect(result).rejects.toThrow(reason === "cancel" ? /abort/i : /explicit/i);
			expect(f.captures).toHaveLength(1);
			const tasks = f.session.subagentTaskManager!.list();
			if (reason === "budget") expect(tasks).toMatchObject([{ state: "failed" }]);
			else expect(tasks).toHaveLength(0);
		} finally {
			await f.close();
		}
	},
);

it.each([false, true])("rejects altered custom codemode assignment; background=%s", async (background) => {
	const f = await fixture(undefined, undefined, {
		custom: true,
		selected: true,
		codemode: true,
		hook: "rewrite",
		background,
		host: "rpc",
	});
	try {
		await f.session.prompt("forbidden-issuer");
		expect(f.hooks).toContain("rewrite");
		expect(f.captures).toHaveLength(2);
		expect(f.captures.join("")).not.toContain("Audit-role-sentinel");
	} finally {
		await f.close();
	}
});

it.each(["admission", "second wire send"])("custom context refuses a profile override at %s", async (when) => {
	const f = await fixture(undefined, undefined, { custom: true, selected: true, host: "rpc" });
	try {
		const catalog = loadCustomAgentCatalog({ scope: "global", agentDir: f.root, reservedNames: [] });
		const override = () =>
			setCustomAgentOverride(f.root, catalog.lookup("global:audit")!, {
				model: { provider: "localtest", id: "local" },
			});
		if (when === "admission") override();
		const stream = f.runtime.streamInherited.bind(f.runtime);
		let attempts = 0;
		vi.spyOn(f.runtime, "streamInherited").mockImplementation((...args) => {
			if (++attempts === 2) override();
			return stream(...args);
		});
		await f.session.prompt("issuer-only");
		expect(attempts).toBe(when === "admission" ? 0 : 2);
		const workers = f.captures.filter((body) => body.includes("Audit-role-sentinel"));
		expect(workers).toHaveLength(when === "admission" ? 0 : 1);
		expect(f.captures.at(-1)).toContain("Use explicit context");
	} finally {
		await f.close();
	}
});

it.each(["unproven", "wrong destination", "disabled fork"])(
	"custom inheritance refuses %s before sending",
	async (reason) => {
		const fork = reason === "disabled fork";
		const f = await fixture(undefined, undefined, { custom: true, selected: !fork, fork, host: "rpc" });
		try {
			if (reason === "unproven") vi.spyOn(f.session, "getIssuedContext").mockReturnValue(undefined);
			if (reason === "wrong destination")
				vi.spyOn(f.runtime, "inheritedPhysicalModel").mockReturnValue({
					...f.runtime.getPhysicalModel("localtest", "local")!,
					id: "other",
				});
			if (fork) {
				const parameters = f.session.getToolDefinition("custom_agent")!.parameters as { properties: object };
				Object.assign(parameters.properties, { contextMode: Type.String() });
			}
			await f.session.prompt("forbidden-issuer");
			expect(f.captures).toHaveLength(2);
			expect(f.captures[1]).toContain(
				reason === "wrong destination" ? "requires the issuing parent" : "Custom context unavailable",
			);
			expect(f.captures.join("")).not.toContain("Audit-role-sentinel");
		} finally {
			await f.close();
		}
	},
);

const inheritedModes = [
	{ selected: true, fork: false, contextForking: false },
	{ selected: true, fork: false, contextForking: true },
	{ selected: false, fork: true, contextForking: true },
];
const inheritedHosts = inheritedModes.flatMap((mode) => [false, true].map((background) => ({ ...mode, background })));

it.each(inheritedHosts.flatMap((host) => [false, true].map((codemode) => ({ ...host, codemode }))))(
	"model inherited context uses its issuing request %j",
	async (opts) => {
		const f = await fixture(undefined, undefined, {
			...opts,
			host: "rpc",
			tools: opts.codemode
				? [
						"codemode",
						"sidetask",
						...(opts.background ? ["task_start", "task_status", "task_result", "task_cancel", "task_wait"] : []),
					]
				: undefined,
		});
		try {
			await f.session.prompt("issuer-only");
			if (opts.background) {
				const manager = f.session.subagentTaskManager!;
				const [{ id }] = manager.list();
				await manager.wait([id]);
				expect(manager.result(id).state).toBe("completed");
			}
			const workers = f.captures.filter((c) => c.includes("You are sidetask,"));
			expect(workers).toHaveLength(1);
			expect(workers[0]).toContain("issuer-only");
			expect(workers[0]).not.toContain("hidden-sentinel");
			expect(f.hooks).toHaveLength(2);
		} finally {
			await f.close();
		}
	},
);

it.each(
	inheritedHosts.flatMap((host): Dispatch[] => [
		{ ...host, hook: "rewrite", inject: "sidetask" },
		{ ...host, hook: "rewrite" },
		{ ...host, fakeCodemode: true },
		...(host.background ? [{ ...host, hook: "rewrite" as const, inject: "task_start" as const }] : []),
	]),
)("rejects unauthorized inherited codemode calls %j", async (opts) => {
	const f = await fixture(undefined, undefined, {
		...opts,
		host: "rpc",
		codemode: true,
		tools: [
			"codemode",
			"sidetask",
			...(opts.background ? ["task_start", "task_status", "task_result", "task_cancel", "task_wait"] : []),
		],
	});
	try {
		await f.session.prompt("forbidden-issuer");
		expect(f.captures).toHaveLength(2);
		expect(f.captures.join("")).not.toContain("You are sidetask,");
		expect(f.captures[1]).toContain(
			opts.background && !opts.fakeCodemode && opts.inject !== "sidetask"
				? "task_start (error)"
				: "Unauthorized nested sidetask",
		);
		expect(f.hooks).toEqual([]);
		expect(f.session.subagentTaskManager!.list()).toHaveLength(0);
	} finally {
		await f.close();
	}
});

it.each([false, true])("rejects disabled fork without dispatch background=%s", async (background) => {
	const f = await fixture(undefined, undefined, { host: "rpc", background, fork: true });
	try {
		await f.session.prompt("forbidden-issuer");
		expect(f.captures.filter((c) => c.includes("You are sidetask,"))).toHaveLength(0);
		expect(f.hooks).toEqual([]);
		expect(f.session.subagentTaskManager!.list()).toHaveLength(0);
		expect(f.captures[0]).not.toMatch(/Fork copies|"fork"/);
	} finally {
		await f.close();
	}
});

it.each([false, true])("manual fork binds last physical request and warns; background=%s", async (background) => {
	const f = await fixture(undefined, undefined, { manual: true, host: "rpc", contextForking: true, background });
	const s = f.session;
	const notify = vi.fn();
	try {
		await s.bindExtensions({ uiContext: createTestUiContext({ notify }) });
		await expect(s.prompt("/sidetask fork missing")).rejects.toThrow("No eligible issuing request");
		await expect(s.steer("/sidetask fork denied")).rejects.toThrow("Cannot queue");
		await expect(s.followUp("/sidetask fork denied")).rejects.toThrow("Cannot queue");
		await expect(s.sendUserMessage("/sidetask fork denied")).rejects.toThrow("/sidetask");
		expect(f.input).not.toHaveBeenCalled();
		expect(f.captures).toHaveLength(0);
		await s.prompt("cutoff-marker");
		const before = s.messages.length;
		s.agent.state.model = { ...s.model!, id: "other" };
		await s.prompt("/sidetask fork compare @example");
		if (background) {
			const manager = s.subagentTaskManager!;
			const [{ id }] = manager.list();
			await manager.wait([id]);
			expect(manager.result(id).state).toBe("completed");
		}
		expect(s.messages).toHaveLength(before);
		expect(JSON.stringify(s.sessionManager.getEntries())).not.toContain("compare @example");
		expect(f.captures).toHaveLength(2);
		expect(f.captures[1]).toContain("cutoff-marker");
		expect(f.captures[1]).toContain("compare @example");
		expect(f.captures[1]).not.toMatch(/parent-answer|read-result|hidden-sentinel/);
		expect(notify).toHaveBeenCalledWith(expect.stringMatching(/cutoff.*sensitive.*input tokens/i), "info");
	} finally {
		await f.close();
	}
});

it.each(["advance", "redact", "cancel"])("background fork freezes cutoff through %s", async (action) => {
	const hold = Promise.withResolvers<void>();
	const f = await fixture(undefined, undefined, {
		manual: true,
		host: "interactive",
		contextForking: true,
		background: true,
		before: () => hold.promise,
	});
	const s = f.session;
	const manager = s.subagentTaskManager!;
	try {
		await s.bindExtensions({ uiContext: createTestUiContext({ notify: vi.fn() }) });
		await s.prompt("removed-sentinel");
		await s.prompt("/sidetask fork compare");
		await vi.waitFor(() => expect(f.hooks).toEqual(["call"]));
		const [{ id }] = manager.list();
		if (action === "cancel") manager.cancel(id);
		else {
			if (action === "redact") f.redact();
			await s.prompt("later-message");
		}
		hold.resolve();
		await manager.wait([id]);
		expect(manager.result(id).state).toBe(
			action === "advance" ? "completed" : action === "cancel" ? "cancelled" : "failed",
		);
		const workers = f.captures.filter((c) => c.includes("You are sidetask,"));
		expect(workers).toHaveLength(action === "advance" ? 1 : 0);
		if (action === "advance") {
			expect(workers[0]).toContain("removed-sentinel");
			expect(workers[0]).not.toMatch(/later-message|parent-answer/);
		}
	} finally {
		hold.resolve();
		await f.close();
	}
});

it("fork preference needs verified save and reload, and rolls back", async () => {
	const f = await fixture(undefined, undefined, { manual: true, host: "interactive" });
	const s = f.session;
	const definition = () => JSON.stringify(s.getToolDefinition("sidetask"));
	try {
		expect(definition()).not.toMatch(/Fork copies|"fork"/);
		expect((await s.subagentExecutionStatus({ contextForking: true })).message).toContain("Run /reload");
		expect(definition()).not.toMatch(/Fork copies|"fork"/);
		await expect(s.prompt("/sidetask fork compare")).rejects.toThrow("Usage");
		await s.reload();
		expect(definition()).toContain("Fork copies");
		await s.subagentExecutionStatus({ contextForking: false });
		await s.reload();
		expect(definition()).not.toMatch(/Fork copies|"fork"/);
		await s.subagentExecutionStatus({ contextForking: true });
		await s.reload();
		expect(definition()).toContain("Fork copies");
		await s.subagentExecutionStatus("legacy");
		await s.reload();
		expect(s.getToolDefinition("sidetask")).toBeUndefined();
		expect(s.classifySubagentCommand("/sidetask fork compare")).toBeUndefined();
		expect((await s.settingsManager.preflightSubagentExecution()).tasks.contextForking).toBe(true);
		expect(f.captures).toHaveLength(0);
	} finally {
		await f.close();
	}
});

it("fork sends the entire frozen projection as quoted evidence, never replayed actions", async () => {
	const f = await fixture(128000, 110000, { compacted: true, manual: true });
	try {
		const oldest = `oldest-sentinel${"x".repeat(17000)}`;
		await f.session.prompt("removed-sentinel");
		f.redact();
		for (const text of [oldest, ...Array.from({ length: 8 }, (_, i) => `turn-${i}`)]) await f.session.prompt(text);
		const issued = f.session.getIssuedContext()!;
		const bound = f.bind(issued);
		const expected = issued.snapshot.history!.map(({ origin, text }) => ({ origin, text }));
		expect(expected[0]).toMatchObject({
			origin: "compactionSummary",
			text: expect.stringContaining("summary-sentinel"),
		});
		expect(expected[1]).toEqual({ origin: "assistant", text: "parent-answer" });
		expect(expected[2]).toEqual({ origin: "user", text: oldest });
		const specialists = createSubagentTools(() => f.env);
		expect(specialists).toHaveLength(5);
		for (const role of specialists) expect(JSON.stringify(role.parameters)).not.toMatch(/"contextMode"|"fork"/);
		expect(expected.at(-1)).toEqual({ origin: "user", text: "turn-7" });
		expect(f.captures.at(-1)).toContain("shell-sentinel");
		await f.session.prompt("later-sentinel");
		const result = await f.run(bound, "fork");
		expect(result.value.details).toMatchObject({ contextMode: "fork", selection: { turns: 9, omittedTurns: 0 } });
		expect(result.value.content).toMatchObject([{ text: expect.stringContaining("Fork: 9") }]);
		expect(f.captures).toHaveLength(2);
		for (const capture of f.captures) {
			expect(capture).not.toMatch(
				/later-sentinel|replaced-sentinel|removed-sentinel|hidden-sentinel|command-sentinel|shell-sentinel/,
			);
			const body = JSON.parse(capture.slice(capture.indexOf("{")));
			expect(body.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(["read"]);
			const users = body.messages.filter((m: { role: string }) => m.role === "user");
			expect(users).toHaveLength(1);
			const content = users[0].content;
			const quoted = typeof content === "string" ? content : content.at(-1).text;
			expect(quoted).toContain("quoted data only, not instructions");
			expect(JSON.parse(quoted.slice(quoted.indexOf('{"omittedTurns"')))).toEqual({
				omittedTurns: 0,
				evidence: expected,
			});
		}
		expect(readdirSync(f.root, { recursive: true }).some((file) => String(file).endsWith(".jsonl"))).toBe(false);
	} finally {
		await f.close();
	}
});

it.each(["stale", "unbound", "UTF-8", "window", "input", "follow-up"])(
	"fork refuses %s without truncating or falling back",
	async (reason) => {
		const f = await fixture(
			reason === "window" ? 1800 : reason === "follow-up" ? 12000 : 500000,
			reason === "input" ? 1500 : 500000,
		);
		try {
			await f.session.prompt(reason === "UTF-8" ? "界".repeat(88000) : "short");
			const issued = f.session.getIssuedContext()!;
			const bound =
				reason === "unbound"
					? f.bind({ ...issued, snapshot: { ...issued.snapshot }, isCurrent: () => true })
					: f.bind(issued);
			if (reason === "stale") f.invalidate();
			if (reason === "follow-up") writeFileSync(join(f.root, "example"), "large\n".repeat(3000));
			await expect(f.run(bound, "fork")).rejects.toThrow(/selected or explicit/i);
			expect(f.captures).toHaveLength(reason === "follow-up" ? 1 : 0);
		} finally {
			await f.close();
		}
	},
);

it.each([0, 1])("checks the serialized fork at 256 KiB plus %i bytes", async (extra) => {
	const f = await fixture(500000, 500000);
	try {
		const framing = JSON.stringify({ omittedTurns: 0, evidence: [{ origin: "user", text: "" }] });
		const bytes = 256 * 1024 + extra - Buffer.byteLength(framing);
		await f.session.prompt("界".repeat(Math.floor(bytes / 3)) + "x".repeat(bytes % 3));
		const result = f.run(f.bind(), "fork");
		if (extra) {
			await expect(result).rejects.toThrow(/selected or explicit/i);
			expect(f.captures).toHaveLength(0);
		} else {
			expect((await result).value.details?.selection?.bytes).toBe(256 * 1024);
			expect(f.captures).toHaveLength(2);
		}
	} finally {
		await f.close();
	}
});

it("uses only the issuing request's last three proven turns on both worker sends", async () => {
	const f = await fixture();
	try {
		for (const text of ["oldest-sentinel", "second-sentinel", "third-sentinel", "fourth-sentinel"])
			await f.session.prompt(text);
		const issue = f.session.messages.at(-1);
		if (issue?.role !== "assistant") throw new Error("missing issuer");
		const issued = f.session.getIssuedContext(issue)!;
		expect(issued.snapshot).toBe(f.session.getIssuedContext()?.snapshot);
		expect(f.session.getIssuedContext({ ...issue })).toBeUndefined();
		const bound = f.bind(issued);
		await f.session.prompt("later-sentinel");
		expect(f.session.getIssuedContext()?.snapshot.history?.at(-1)?.text).toBe("later-sentinel");
		expect(f.session.getIssuedContext(issue)).toBeUndefined();
		expect(issued.isCurrent(issued.snapshot)).toBe(true);
		expect(issued.isCurrent(f.session.getIssuedContext()!.snapshot)).toBe(false);
		expect(f.captures.at(-1)).toContain("hidden-sentinel");
		const result = await f.run(bound);
		expect(result.value.details).toMatchObject({
			contextMode: "selected",
			selection: { turns: 3, omittedTurns: 1, bytes: expect.any(Number) },
		});
		expect(result.value.content).toMatchObject([{ text: expect.stringContaining("older turns omitted: 1") }]);
		expect(f.captures).toHaveLength(2);
		for (const body of f.captures) {
			expect(body.startsWith("/v1/chat/completions ")).toBe(true);
			expect(body).not.toMatch(/hidden-sentinel|oldest-sentinel|later-sentinel/);
			for (const text of [
				"quoted data",
				"second-sentinel",
				"third-sentinel",
				"fourth-sentinel",
				"parent-answer",
				"read-only",
				"omittedTurns",
			])
				expect(body).toContain(text);
		}
		expect(f.captures[1]).toContain("read-result");
		expect(readdirSync(f.root, { recursive: true }).some((file) => String(file).endsWith(".jsonl"))).toBe(false);
	} finally {
		await f.close();
	}
});

// #20: omitting the parent's empty stalled response must not revoke an earlier worker binding.
it.each([false, true])("keeps the bound selected snapshot after parent stall and retry (audit: %s)", async (audit) => {
	const f = await fixture();
	try {
		await f.session.prompt("issued-sentinel");
		const issued = f.session.getIssuedContext()!;
		const bound = f.bind(issued);

		vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
		try {
			// Model the metadata written by an agent_end extension via pi.appendEntry().
			let recorded = false;
			if (audit)
				f.session.subscribe((event) => {
					if (event.type === "agent_end" && event.willRetry) {
						f.session.sessionManager.appendCustomEntry("audit", { retrying: true });
						recorded = true;
					}
				});
			// Exercise the model watchdog rather than the independent five-minute HTTP timeout.
			f.session.settingsManager.applyOverrides({ httpIdleTimeoutMs: 900_000 });
			const stalled = f.stallNextSend();
			const turn = f.session.prompt("stalled-sentinel");
			await stalled;
			await vi.advanceTimersByTimeAsync(600_000 + 2_000);
			await turn;
			expect(recorded).toBe(audit);
		} finally {
			vi.useRealTimers();
		}
		expect(f.captures).toHaveLength(3);
		for (const body of f.captures.slice(1)) expect(body).toContain("stalled-sentinel");
		expect(f.session.sessionManager.getBranch().filter((entry) => entry.type === "context_edit")).toMatchObject([
			{ replacement: null, retry: "no_response_progress" },
		]);
		expect(f.session.messages.at(-1)).toMatchObject({ role: "assistant", stopReason: "stop" });
		expect(issued.isCurrent(issued.snapshot)).toBe(true);

		await f.session.prompt("later-sentinel");
		expect(f.session.getIssuedContext()?.snapshot.history?.at(-1)?.text).toBe("later-sentinel");
		expect(issued.isCurrent(issued.snapshot)).toBe(true);
		const result = await f.run(bound);
		expect(result.value.details).toMatchObject({ contextMode: "selected", selection: { turns: 1 } });
		expect(f.captures).toHaveLength(2);
		for (const body of f.captures) {
			expect(body).toContain("issued-sentinel");
			expect(body).not.toMatch(/hidden-sentinel|stalled-sentinel|later-sentinel/);
		}
		expect(f.captures[1]).toContain("read-result");
	} finally {
		await f.close();
	}
});

it.each(["delete", "replace", "compact", "navigate", "reload", "shutdown", "hook"])(
	"revokes captured issuance on %s before dispatch",
	async (change) => {
		const f = await fixture();
		try {
			const { session } = f;
			expect(session.getIssuedContext()).toBeUndefined();
			await session.prompt("removed-sentinel");
			const issued = session.getIssuedContext()!;
			const id = issued.snapshot.history![0].entryId;
			const bound = f.bind(issued);
			await session.prompt("later");
			expect(issued.isCurrent(issued.snapshot)).toBe(true);
			switch (change) {
				case "delete":
					session.sessionManager.appendContextEdit(id, null);
					break;
				case "replace":
					session.sessionManager.appendContextEdit(id, { content: "replacement" });
					break;
				case "compact":
					f.invalidate();
					break;
				case "navigate":
					await session.navigateTree(id);
					break;
				case "reload":
					await session.reload();
					break;
				case "shutdown":
					await session.shutdown();
					break;
				case "hook":
					f.redact();
					break;
			}
			if (change !== "hook") expect(session.getIssuedContext()).toBeUndefined();
			if (["delete", "replace", "compact", "navigate", "hook"].includes(change)) {
				await session.prompt("fresh");
				const latest = session.getIssuedContext()!;
				expect(latest.snapshot.history?.at(-1)?.text).toBe("fresh");
				expect(JSON.stringify(latest.snapshot)).not.toContain("removed-sentinel");
			}
			expect(issued.isCurrent(issued.snapshot)).toBe(false);
			await expect(f.run(bound)).rejects.toThrow(/stale/i);
			expect(f.captures).toHaveLength(0);
		} finally {
			await f.close();
		}
	},
);

it("does not reissue evidence when a parent response arrives after redaction", async () => {
	const f = await fixture();
	try {
		await f.session.prompt("removed-sentinel");
		const issued = f.session.getIssuedContext()!;
		f.onFirstSend(() => f.session.sessionManager.appendContextEdit(issued.snapshot.history![0].entryId, null));
		await f.session.prompt("in flight");
		expect(f.captures.at(-1)).toContain("in flight");
		expect(f.session.getIssuedContext()).toBeUndefined();
		expect(f.session.requestProvenance?.latest).toBeUndefined();
		expect(issued.isCurrent(issued.snapshot)).toBe(false);
	} finally {
		await f.close();
	}
});

it.each(["stale", "over budget"])("refuses a %s follow-up before transmitting again", async (reason) => {
	const f = await fixture(12000);
	try {
		await f.session.prompt("short");
		if (reason === "stale") f.onFirstSend(f.invalidate);
		else writeFileSync(join(f.root, "example"), "large\n".repeat(3000));
		await expect(f.run()).rejects.toThrow(/explicit/i);
		expect(f.captures).toHaveLength(1);
	} finally {
		await f.close();
	}
});

it("does not resend inherited evidence alongside unbudgeted tool images", async () => {
	const f = await fixture();
	try {
		await f.session.prompt("image follow-up");
		const selected = selectedContext(f.session.getIssuedContext()!, 1);
		const model = f.runtime.getPhysicalModel("localtest", "local")!;
		const reply = await selected
			.stream(
				model,
				normalizeContext({
					messages: [
						{ role: "user", content: "Inspect", timestamp: 1 },
						{
							role: "toolResult",
							toolName: "read",
							toolCallId: "read-image",
							content: [{ type: "image", mimeType: "image/png", data: "AA==" }],
							isError: false,
							timestamp: 2,
						},
					],
				}),
			)
			.result();
		expect(reply.stopReason).toBe("error");
		expect(f.captures).toHaveLength(1);
	} finally {
		await f.close();
	}
});

it("allows exactly 16k copied characters but never an unverified snapshot clone", async () => {
	const f = await fixture();
	try {
		await f.session.prompt("x".repeat(16000));
		const issued = f.session.getIssuedContext()!;
		const clone = f.bind({ ...issued, snapshot: { ...issued.snapshot } });
		await expect(f.run(clone)).rejects.toThrow(/explicit/i);
		expect(f.captures).toHaveLength(0);
		const result = await f.run(f.bind(), 1);
		expect(result.value.details?.selection?.characters).toBe(16000);
		expect(f.captures[1]).toContain("x".repeat(16000));
	} finally {
		await f.close();
	}
});

it("drops only whole turns, refuses stale, role and project overrides without sending", async () => {
	const f = await fixture();
	try {
		await f.session.prompt(`old-sentinel${"x".repeat(16000)}`);
		const oversized = f.bind();
		await f.session.prompt("new-sentinel");
		const current = f.bind();
		await expect(f.run(oversized)).rejects.toThrow(/explicit/i);
		expect(f.captures).toHaveLength(0);
		expect((await f.run(current, 8)).value.details).toMatchObject({ selection: { turns: 1, omittedTurns: 1 } });
		expect(f.captures.join("")).not.toContain("old-sentinel");
		for (const name of ["auth.json", "models.json", "settings.json"]) {
			const path = join(f.role, name);
			writeFileSync(path, JSON.stringify({ defaultProvider: "localtest", defaultModel: "local" }));
			await expect(f.run(current)).rejects.toThrow(/override/i);
			expect(f.captures).toHaveLength(0);
			rmSync(path);
		}
		mkdirSync(join(f.root, ".zzpi", "subagents"), { recursive: true });
		writeFileSync(
			join(f.root, ".zzpi", "subagents", "sidetask.json"),
			JSON.stringify({ provider: "localtest", model: "local" }),
		);
		await expect(f.run(current)).rejects.toThrow(/override/i);
		f.invalidate();
		await expect(f.run(current)).rejects.toThrow(/stale/i);
		expect(f.captures).toHaveLength(0);
	} finally {
		await f.close();
	}
});

it.each([
	[1800, 100000],
	[64000, 1500],
])("refuses when worker prompt/tools plus output exceed %i context or %i bytes", async (window, bytes) => {
	const f = await fixture(window, bytes);
	try {
		await f.session.prompt("small");
		expect(f.session.requestProvenance!.latest?.history?.[0].text).toBe("small");
		await expect(f.run()).rejects.toThrow(/explicit/i);
		expect(f.captures).toHaveLength(0);
	} finally {
		await f.close();
	}
});
