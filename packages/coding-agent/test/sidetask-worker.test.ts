import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	contentText,
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { admitSidetask } from "../src/core/subagents/child.ts";
import { RustSymbols } from "../src/core/subagents/rust-symbols.ts";
import { createSidetaskTool } from "../src/core/subagents/sidetask.ts";
import { SubagentTaskManager, type TaskContext } from "../src/core/subagents/task-manager.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

let harness: Harness;
let cwd: string;
let role: string;
let agentDir: string;
let manager: SubagentTaskManager;
let enabled: boolean;
let nativeCallable: Set<string>;
const receipt = vi.fn();
const update = vi.fn();
const report = JSON.stringify({
	status: "completed",
	summary: "Choose JSON",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
});
const answer = () => fauxAssistantMessage(report);
const ask = (path: string) => fauxAssistantMessage([fauxToolCall("read", { path })], { stopReason: "toolUse" });
function settings(value: object) {
	writeFileSync(join(role, "settings.json"), JSON.stringify(value));
}
function admit(taskContext?: TaskContext) {
	return admitSidetask(
		{
			taskContext,
			cwd,
			agentDir,
			rustSymbols: new RustSymbols(cwd, agentDir, () => false),
			allowReadSubagent: true,
			blockImages: false,
			persist: true,
			appendUsage: receipt,
		},
		() => ({ enabled, nativeCallable, parentModel: harness.getModel(), parentThinking: "high" }),
	);
}
function start(bind = admit(), beforeBind?: (context: TaskContext) => void) {
	return manager.foreground({
		owner: manager.owner,
		turnId: "turn",
		callId: "call",
		runId: "run",
		role: "sidetask",
		model: bind.model,
		thinking: bind.thinking,
		cwd,
		title: "Compare",
		recheck() {},
		async execute(context) {
			beforeBind?.(context);
			const result = await createSidetaskTool(bind(context)).execute(
				"call",
				{ task: "@private Compare" },
				context.signal,
				update,
			);
			return { state: "completed", value: result };
		},
	}).completion;
}

beforeEach(async () => {
	harness = await createHarness({
		models: [{ id: "parent", reasoning: true, input: ["text", "image"] }, { id: "other" }],
	});
	cwd = harness.tempDir;
	mkdirSync(join(cwd, ".git"));
	agentDir = join(cwd, "agent");
	role = join(agentDir, "subagents", "sidetask");
	mkdirSync(role, { recursive: true });
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				faux: {
					baseUrl: harness.getModel().baseUrl,
					api: harness.faux.api,
					apiKey: "faux-key",
					models: harness.models,
				},
			},
		}),
	);
	manager = new SubagentTaskManager("session", 1, 1);
	enabled = true;
	nativeCallable = new Set([
		"read",
		"grep",
		"find",
		"ls",
		"bash",
		"write",
		"codemode",
		"sidetask",
		"readsubagent",
		"task_start",
		"mcp__fixture",
	]);
	receipt.mockReset();
	update.mockReset();
});
afterEach(() => {
	vi.restoreAllMocks();
	harness.cleanup();
});

test("real worker keeps fixed constraints, only native text tools, inherited effort and a single in-memory receipt", async () => {
	const persistent = vi.spyOn(SessionManager, "create");
	const discovery = vi.spyOn(DefaultResourceLoader.prototype, "reload");
	const timer = vi.spyOn(AbortSignal, "timeout");
	settings({
		defaultTools: ["*"],
		packages: ["./missing"],
		extensions: ["./missing.ts"],
		skills: ["./missing"],
		images: { blockImages: false },
	});
	writeFileSync(join(role, "SYSTEM.md"), "Custom role");
	writeFileSync(join(role, "APPEND_SYSTEM.md"), "Custom appendix");
	writeFileSync(join(cwd, "AGENTS.md"), "project sentinel");
	writeFileSync(join(cwd, "private"), "secret sentinel");
	writeFileSync(join(role, "mcp.json"), "not valid");
	writeFileSync(
		join(cwd, "photo.png"),
		Buffer.from(
			"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
			"base64",
		),
	);
	const sent: TranscriptContext[] = [];
	const selected: string[] = [];
	harness.setResponses([
		(context, options, _index, model) => {
			sent.push(context);
			selected.push(`${model.provider}/${model.id}:${options?.reasoning}`);
			return ask("photo.png");
		},
		(context) => {
			sent.push(context);
			return answer();
		},
	]);
	const { value: result } = await start();
	expect(result).toMatchObject({ details: { status: "completed", model: "faux/parent", sessionFile: undefined } });
	expect(selected).toEqual(["faux/parent:high"]);
	for (const { messages } of sent) {
		expect(
			getCurrentTools(messages)
				.map((t) => t.name)
				.sort(),
		).toEqual(["find", "grep", "ls", "read"]);
		const prompt = getCurrentSystemPrompt(messages);
		expect(prompt).toContain("Custom role");
		expect(prompt).toContain("Custom appendix");
		expect(prompt).toContain("Never run commands");
		expect(JSON.stringify(messages)).not.toMatch(/project sentinel|secret sentinel|iVBOR|"type":"image"/);
	}
	const user = sent[0].messages.find((m) => m.role === "user");
	expect(user && contentText(user.content)).toBe(
		JSON.stringify({ task: "@private Compare", contextMode: "explicit" }),
	);
	expect(JSON.stringify(sent[1].messages)).toContain("Image reading is disabled");
	expect(discovery).not.toHaveBeenCalled();
	expect(persistent).not.toHaveBeenCalled();
	expect(readdirSync(cwd, { recursive: true })).not.toContainEqual(expect.stringMatching(/\.jsonl$/));
	expect(receipt).toHaveBeenCalledTimes(1);
	expect(receipt).toHaveBeenCalledWith(expect.objectContaining({ note: "sidetask", model: "parent" }));
	expect(update).toHaveBeenCalled();
	expect(manager.list()).toMatchObject([
		{ state: "completed", activeChildren: 0, children: [{ hasReceipt: true, progress: { turns: 2, calls: 1 } }] },
	]);
	expect(timer.mock.calls.some(([ms]) => ms > 1790000 && ms <= 1800000)).toBe(true);
});

test.each(["admission", "dispatch"])("honors role wildcard removals at %s", async (phase) => {
	const restricted = ["*", "-read"];
	settings({ defaultTools: phase === "admission" ? restricted : ["*"] });
	const bind = admit();
	settings({ defaultTools: phase === "dispatch" ? restricted : ["*"] });
	const calls: string[][] = [];
	harness.setResponses([
		(context) => {
			calls.push(getCurrentTools(context.messages).map((t) => t.name));
			return answer();
		},
	]);
	await start(bind);
	expect(calls).toEqual([["grep", "find", "ls"]]);
});

test.each([{ expected: ["read"] }, { expected: [] }])(
	"intersects both native callable and role selections twice: $expected",
	async ({ expected }) => {
		settings({ defaultTools: ["grep", "find", "read", "bash"] });
		nativeCallable.delete("grep");
		const bind = admit();
		settings({ defaultTools: ["ls", "grep", "read", "bash"] });
		nativeCallable.add("grep");
		if (!expected.length) nativeCallable.delete("read"); // host reports replacement, not native identity
		const calls: string[][] = [];
		harness.setResponses([
			(context) => {
				calls.push(getCurrentTools(context.messages).map((t) => t.name));
				return answer();
			},
		]);
		await start(bind);
		expect(calls).toEqual([expected]);
	},
);

test.each(["disabled", "drift", "unavailable"])("denies %s before a provider request", async (reason) => {
	const send = vi.fn(answer);
	harness.setResponses([send]);
	enabled = false;
	expect(admit).toThrow(/disabled/);
	enabled = true;
	if (reason === "unavailable") settings({ defaultProvider: "faux", defaultModel: "missing" });
	const bind = admit();
	if (reason === "disabled") enabled = false;
	if (reason === "drift") settings({ defaultProvider: "faux", defaultModel: "other" });
	await expect(start(bind)).rejects.toThrow(/disabled|changed after admission|unavailable/);
	expect(send).not.toHaveBeenCalled();
	expect(receipt).not.toHaveBeenCalled();
	expect(manager.list()).toMatchObject([{ state: "failed", activeChildren: 0 }]);
});

test("loop guard stops repeated tool turns and still transfers usage", async () => {
	const step = vi.fn(() => ask("private"));
	harness.setResponses([step, step, step, step]);
	await expect(start()).rejects.toThrow(/loop_detected/);
	expect(step).toHaveBeenCalledTimes(3);
	expect(receipt).toHaveBeenCalledTimes(1);
	expect(manager.list()).toMatchObject([{ state: "failed", activeChildren: 0, children: [{ hasReceipt: true }] }]);
});

test("a worker can't delegate or call excluded tools even if the provider asks", async () => {
	const names = ["bash", "edit", "write", "codemode", "task_start", "sidetask", "readsubagent", "mcp__fixture"];
	const denied: string[] = [];
	harness.setResponses([
		fauxAssistantMessage(
			names.map((name) => fauxToolCall(name, {})),
			{ stopReason: "toolUse" },
		),
		(context) => {
			for (const message of context.messages) {
				if (message.role === "toolResult" && message.isError) denied.push(message.toolName);
			}
			return answer();
		},
	]);
	const bind = admit();
	expect(bind.model).toBe(`${harness.getModel().provider}/parent`);
	expect(bind.thinking).toBe("high");
	await start(bind, (context) => {
		expect(() => admit(context)).toThrow(/Nested/);
	});
	expect(denied.sort()).toEqual(names.sort());
	expect(manager.list()).toMatchObject([{ childCount: 1, activeChildren: 0 }]);
});

test("execution deadline during setup releases the child without sending", async () => {
	const timeout = new AbortController();
	vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(timeout.signal);
	update.mockImplementationOnce(() => timeout.abort());
	const send = vi.fn(answer);
	harness.setResponses([send]);
	await expect(start()).rejects.toThrow(/timeout: Child deadline exceeded/);
	expect(send).not.toHaveBeenCalled();
	expect(manager.list()).toMatchObject([{ state: "failed", activeChildren: 0 }]);
});

test("accounting failure is sticky after a completed request", async () => {
	receipt.mockImplementation(() => {
		throw new Error("append");
	});
	harness.setResponses([answer()]);
	await expect(start()).rejects.toThrow(/accounting incomplete/);
	expect(receipt).toHaveBeenCalledTimes(1);
	expect(manager.list()).toMatchObject([{ state: "failed", accountingIncomplete: true, activeChildren: 0 }]);
});
