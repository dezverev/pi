import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

const report = JSON.stringify({
	status: "completed",
	summary: "Done",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
});

async function fixture(contextWindow = 64000, maxRequestBytes = 100000) {
	const root = mkdtempSync(join(tmpdir(), "pi-selected-"));
	const role = join(root, "subagents", "sidetask");
	mkdirSync(role, { recursive: true });
	mkdirSync(join(root, ".git"));
	writeFileSync(join(root, "example"), "read-result");
	const captures: string[] = [];
	let child = false;
	let valid = true;
	let afterSend = () => {};
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const data of req) body += data;
		captures.push(`${req.url} ${body}`);
		const use = child && captures.length === 1;
		if (use) afterSend();
		const delta = use
			? {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: "call_123",
							type: "function",
							function: { name: "read", arguments: JSON.stringify({ path: "example" }) },
						},
					],
				}
			: { role: "assistant", content: child ? report : "parent-answer" };
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(
			`data: ${JSON.stringify({ id: "loop", object: "chat.completion.chunk", model: "local", choices: [{ index: 0, delta, finish_reason: use ? "tool_calls" : "stop" }] })}\n\ndata: [DONE]\n\n`,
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
		compaction: { enabled: false },
	});
	const resourceLoader = new DefaultResourceLoader({ cwd: root, agentDir: root, settingsManager, noExtensions: true });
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
		tools: [],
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
	function bind(snapshot = session.requestProvenance!.latest!) {
		return admitSidetask(
			env,
			() => ({ enabled: true, nativeCallable: new Set(["read"]), parentModel: model, parentThinking: "off" }),
			{ snapshot, runtime, isCurrent: (candidate) => valid && candidate === snapshot },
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
		onFirstSend: (callback: () => void) => {
			afterSend = callback;
		},
		invalidate: () => {
			valid = false;
		},
		async close() {
			await session.shutdown();
			server.closeAllConnections();
			server.close();
			rmSync(root, { recursive: true, force: true });
		},
	};
}

it("uses only the issuing request's last three proven turns on both worker sends", async () => {
	const f = await fixture();
	try {
		for (const text of ["oldest-sentinel", "second-sentinel", "third-sentinel", "fourth-sentinel"])
			await f.session.prompt(text);
		const bound = f.bind();
		await f.session.prompt("later-sentinel");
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
		const clone = f.bind({ ...f.session.requestProvenance!.latest! });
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
