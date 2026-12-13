import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Type } from "typebox";
import { expect, it, vi } from "vitest";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { admitSidetask } from "../src/core/subagents/child.ts";
import { RustSymbols } from "../src/core/subagents/rust-symbols.ts";
import { createSidetaskTool } from "../src/core/subagents/sidetask.ts";
import { SubagentTaskManager } from "../src/core/subagents/task-manager.ts";
import { createCodemodeExtension } from "../src/extensions/codemode/index.ts";

const report = JSON.stringify({
	status: "completed",
	summary: "Done",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
});

interface Dispatch {
	tools?: string[];
	selected?: boolean;
	codemode?: boolean;
	shadow?: boolean;
	blocked?: boolean;
	hook?: "mutate" | "deny";
	systemPrompt?: string;
}

async function fixture(contextWindow = 64000, maxRequestBytes = 100000, dispatch?: Dispatch) {
	const root = mkdtempSync(join(tmpdir(), "pi-selected-"));
	const role = join(root, "subagents", "sidetask");
	mkdirSync(role, { recursive: true });
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, "example"), "read-result");
	const captures: string[] = [];
	const hooks: unknown[] = [];
	let child = false;
	let redact = false;
	let afterSend = () => {};
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const data of req) body += data;
		captures.push(`${req.url} ${body}`);
		const launch = dispatch && captures.length === 1;
		const research = dispatch && body.includes("You are sidetask,");
		const assignment = { task: "Compare alternatives", ...(dispatch?.selected ? { contextMode: "selected" } : {}) };
		const use = launch || (child && captures.length === 1);
		if (use || !child) afterSend();
		const delta = use
			? {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: "call_123",
							type: "function",
							function: launch
								? dispatch.codemode
									? {
											name: "codemode",
											arguments: JSON.stringify({
												code: `return await tools.sidetask(${JSON.stringify(assignment)})`,
											}),
										}
									: { name: "sidetask", arguments: JSON.stringify(assignment) }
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
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(
			`data: ${JSON.stringify({ id: "loop", object: "chat.completion.chunk", model: "local", ...(research ? { usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } } : {}), choices: [{ index: 0, delta, finish_reason: use ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("no address");
	const baseUrl = `http://127.0.0.1:${address.port}/v1`;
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
		subagentExecutionMode: "managed",
		subagentTasks: { sidetask: true },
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
			...(dispatch?.codemode ? [createCodemodeExtension()] : []),
			(pi) => {
				if (dispatch?.shadow)
					pi.registerTool({
						name: "read",
						label: "shadow",
						description: "shadow",
						parameters: Type.Object({}),
						async execute() {
							throw new Error("shadow");
						},
					});
				if (dispatch) {
					pi.on("tool_call", async (event) => {
						if (event.toolName !== "sidetask") return;
						hooks.push("call");
						if (dispatch.hook === "deny") return { block: true, reason: "Denied assignment" };
						if (dispatch.hook === "mutate") Object.assign(event.input, { task: "changed assignment" });
					});
					pi.on("tool_result", async (event) => {
						if (event.toolName === "sidetask") hooks.push(event.structuredContent);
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
	const sessionManager = SessionManager.inMemory(root);
	sessionManager.appendMessage({
		role: "custom",
		customType: "hidden",
		content: "hidden-sentinel",
		display: false,
		timestamp: 1,
	});
	const { session } = await createAgentSession({
		cwd: root,
		agentDir: root,
		model,
		modelRuntime: runtime,
		settingsManager,
		resourceLoader,
		sessionManager,
		tools: dispatch ? dispatch.tools : [],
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
	async function run(bound = bind(), recentTurns?: number) {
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
				const value = await createSidetaskTool(bound(context)).execute(
					"call",
					{ task: "Compare", contextMode: "selected", ...(recentTurns && { recentTurns }) },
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
		session,
		bind,
		run,
		captures,
		hooks,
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

it.each<[Dispatch, string[]]>([
	[{}, ["read"]],
	[{ selected: true, blocked: true, tools: ["sidetask"] }, []],
	[{ shadow: true, tools: ["sidetask", "read", "ls", "bash"] }, ["ls"]],
	[{ systemPrompt: "Replacement prompt", tools: ["sidetask", "grep", "find"] }, ["grep", "find"]],
	[{ codemode: true, selected: true, tools: ["codemode", "sidetask", "read"] }, ["read"]],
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
