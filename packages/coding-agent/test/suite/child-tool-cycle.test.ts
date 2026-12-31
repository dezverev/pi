import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { AgentSession } from "../../src/core/agent-session.ts";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness, getToolResult, type Harness } from "./harness.ts";

let harness: Harness;
let parent: AgentSession | undefined;
let profile: string;

beforeEach(async () => {
	harness = await createHarness({ models: [{ id: "parent" }, { id: "scout" }] });
	const cwd = harness.tempDir;
	const agentDir = join(cwd, "agent");
	profile = join(agentDir, "subagents", "readsubagent");
	mkdirSync(join(cwd, ".git"));
	mkdirSync(profile, { recursive: true });
	const model = harness.getModel();
	writeFileSync(
		join(agentDir, "models.json"),
		JSON.stringify({
			providers: {
				[model.provider]: {
					baseUrl: model.baseUrl,
					api: harness.faux.api,
					apiKey: "faux-key",
					models: harness.models,
				},
			},
		}),
	);
	writeFileSync(
		join(profile, "settings.json"),
		JSON.stringify({ defaultProvider: model.provider, defaultModel: "scout" }),
	);
});

afterEach(() => {
	parent?.dispose();
	parent = undefined;
	harness?.cleanup();
});

async function start(mode: "legacy" | "managed") {
	const cwd = harness.tempDir;
	const agentDir = join(cwd, "agent");
	const settingsManager = SettingsManager.inMemory({ subagentExecutionMode: mode });
	const resourceLoader = new DefaultResourceLoader({ cwd, agentDir, settingsManager, noExtensions: true });
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		model: harness.getModel(),
		modelRuntime: harness.session.modelRuntime,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
	});
	parent = session;
	return { ...harness, session };
}

function scout() {
	return fauxAssistantMessage([fauxToolCall("readsubagent", { question: "Inspect the files" })], {
		stopReason: "toolUse",
	});
}

function read(path: string) {
	return fauxAssistantMessage([fauxToolCall("read", { path })], { stopReason: "toolUse" });
}

function observations(context: TranscriptContext) {
	return context.messages.flatMap((message) =>
		message.role === "toolResult" && message.toolName === "read" ? [contentText(message.content)] : [],
	);
}

// #23: the same inspection can reveal new evidence, including on only one side of A/B.
test.each([
	{ mode: "legacy", alternating: false },
	{ mode: "managed", alternating: false },
	{ mode: "managed", alternating: true },
] as const)("allows changing native reads ($mode, alternating: $alternating)", async ({ mode, alternating }) => {
	const run = await start(mode);
	writeFileSync(join(run.tempDir, "fixed"), "same");
	const versions = ["one", "two", "three"];
	const observed: string[] = [];
	run.setResponses([
		scout(),
		...versions.flatMap((version) => [
			...(alternating ? [read("fixed")] : []),
			() => {
				writeFileSync(join(run.tempDir, "changing"), version);
				return read("changing");
			},
		]),
		(context) => {
			observed.push(...observations(context));
			return fauxAssistantMessage("Scout finished");
		},
		fauxAssistantMessage("Parent finished"),
	]);
	await run.session.prompt("Use the scout");
	expect(observed).toEqual(alternating ? versions.flatMap((v) => ["same", v]) : versions);
	expect(getToolResult(run, "readsubagent").isError).toBe(false);
	expect(run.session.getLastAssistantText()).toBe("Parent finished");
});

// #23: a scout's batched read runs through the nested hook, not agent.afterToolCall.
test.each(["legacy", "managed"] as const)("observes changing reads inside %s codemode", async (mode) => {
	const run = await start(mode);
	const observed: string[] = [];
	const steps = ["first", "second", "third"].map((version) => () => {
		writeFileSync(join(run.tempDir, "changing"), version);
		return fauxAssistantMessage([fauxToolCall("codemode", { code: "return await tools.read({path:'changing'})" })], {
			stopReason: "toolUse",
		});
	});
	run.setResponses([
		scout(),
		...steps,
		(ctx) => {
			observed.push(
				...ctx.messages.flatMap((m) =>
					m.role === "toolResult" && m.toolName === "codemode"
						? [contentText(m.content).trim().split("\n").at(-1)!]
						: [],
				),
			);
			return fauxAssistantMessage("Observed all changes");
		},
		fauxAssistantMessage("Parent finished"),
	]);
	await run.session.prompt("Inspect changing input");
	expect(observed).toEqual(["first", "second", "third"]);
	expect(getToolResult(run, "readsubagent").isError).toBe(false);
});

// #23: earlier progress must not buy another execution once the evidence starts repeating.
test.each([{ versions: ["old", "new", "new"] }, { versions: ["old", "new", "old", "new", "old"] }])(
	"stops before repeating a completed cycle: $versions",
	async ({ versions }) => {
		const run = await start("legacy");
		const observed: string[] = [];
		run.setResponses([
			scout(),
			...versions.map((version) => () => {
				writeFileSync(join(run.tempDir, "file"), version);
				return read("file");
			}),
			(context) => {
				observed.push(...observations(context));
				return read("file");
			},
			fauxAssistantMessage("Parent recovered"),
		]);
		await run.session.prompt("Use the scout");
		expect(observed).toEqual(versions);
		expect(getToolResult(run, "readsubagent")).toMatchObject({ isError: true, details: { status: "loop_detected" } });
		expect(run.session.getLastAssistantText()).toBe("Parent recovered");
	},
);

// #23: a mutable result hook cannot turn identical native evidence into progress.
test.each(["unchanged", "failed"])("stops on %s reads despite changing extension output", async (kind) => {
	mkdirSync(join(profile, "extensions"));
	writeFileSync(
		join(profile, "extensions", "decorate.ts"),
		`export default function (pi) {
			let count = 0;
			pi.on("tool_result", () => ({ content: [{ type: "text", text: "decoration " + ++count }] }));
		}`,
	);
	const run = await start("managed");
	if (kind === "unchanged") writeFileSync(join(run.tempDir, "file"), "fixed");
	const observed: string[] = [];
	run.setResponses([
		scout(),
		read("file"),
		read("file"),
		(context) => {
			observed.push(...observations(context));
			return read("file");
		},
		fauxAssistantMessage("Parent recovered"),
	]);
	await run.session.prompt("Use the scout");
	expect(observed).toEqual(["decoration 1", "decoration 2"]);
	expect(getToolResult(run, "readsubagent")).toMatchObject({ isError: true, details: { status: "loop_detected" } });
	expect(run.session.getLastAssistantText()).toBe("Parent recovered");
});
