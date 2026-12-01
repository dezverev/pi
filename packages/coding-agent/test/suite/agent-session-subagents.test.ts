import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	contentText,
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { AgentSession } from "../../src/core/agent-session.ts";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { SUBAGENT_NAMES, type SubagentName } from "../../src/core/subagents/names.ts";
import { createHarness, createTestUiContext, getToolResult, type Harness } from "./harness.ts";

const PNG = Buffer.from(
	"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
	"base64",
);

function task(context: TranscriptContext): string {
	const user = context.messages.find((message) => message.role === "user");
	return user ? contentText(user.content) : "";
}

function tools(context: TranscriptContext): string[] {
	return getCurrentTools(context.messages).map(({ name }) => name);
}

describe("built-in subagents", () => {
	let harness: Harness;
	let root: string;
	let agentDir: string;
	let parent: AgentSession | undefined;

	beforeEach(async () => {
		harness = await createHarness({
			models: [
				{ id: "parent", input: ["text"] },
				{ id: "scout", input: ["text"], reasoning: true },
				{ id: "vetter", input: ["text"] },
				{ id: "critic", input: ["text", "image"] },
			],
		});
		root = harness.tempDir;
		agentDir = join(root, "agent");
		mkdirSync(agentDir, { recursive: true });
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
		profile("readsubagent", "scout");
		profile("vettingagents", "vetter");
		profile("visual-critic", "critic");
	});

	afterEach(() => {
		parent?.dispose();
		parent = undefined;
		harness?.cleanup();
	});

	function profile(name: SubagentName, model: string, settings: object = {}): string {
		const directory = join(agentDir, "subagents", name);
		mkdirSync(directory, { recursive: true });
		writeFileSync(
			join(directory, "settings.json"),
			JSON.stringify({ defaultProvider: harness.getModel().provider, defaultModel: model, ...settings }),
		);
		return directory;
	}

	async function start(options?: { persist?: boolean; tools?: string[]; excludeTools?: string[] }) {
		const settingsManager = SettingsManager.inMemory();
		const resourceLoader = new DefaultResourceLoader({ cwd: root, agentDir, settingsManager, noExtensions: true });
		await resourceLoader.reload();
		const sessionManager = options?.persist
			? SessionManager.create(root, join(root, "parent-sessions"))
			: SessionManager.inMemory(root);
		const { session } = await createAgentSession({
			cwd: root,
			agentDir,
			settingsManager,
			resourceLoader,
			sessionManager,
			model: harness.getModel(),
			modelRuntime: harness.session.modelRuntime,
			tools: options?.tools,
			excludeTools: options?.excludeTools,
		});
		parent = session;
		return { ...harness, session };
	}

	test("registers as core tools without extensions and toggles them without a model turn", async () => {
		const { session } = await start({
			tools: ["read", "readsubagent", "vettingagents"],
			excludeTools: ["visual-critic"],
		});
		const notifications: string[] = [];
		await session.bindExtensions({
			uiContext: createTestUiContext({ notify: (message) => notifications.push(message) }),
		});
		expect(session.getAllTools().find(({ name }) => name === "readsubagent")?.sourceInfo.source).toBe("builtin");
		expect(session.getActiveToolNames()).toEqual(["read", "readsubagent", "vettingagents"]);
		expect(session.systemPrompt).toContain("Never use readsubagent for debugging");
		await session.prompt("/readsubagent off");
		await session.reload();
		await session.prompt("/readsubagent status");
		expect(session.getActiveToolNames()).toEqual(["read", "vettingagents"]);
		expect(session.systemPrompt).not.toContain("Never use readsubagent for debugging");
		await session.prompt("/visual-critic on");
		await session.prompt("/readsubagent toggle");
		expect(session.getActiveToolNames()).toEqual(["read", "vettingagents", "readsubagent"]);
		expect(notifications).toEqual([
			"readsubagent: off",
			"readsubagent: off",
			"visual-critic is unavailable in this session's tool selection.",
			"readsubagent: on",
		]);
		expect(session.messages).toEqual([]);
	});

	test("uses independent profile settings, extensions and context and persists a scout transcript", async () => {
		const scout = profile("readsubagent", "scout", {
			defaultTools: ["-ls", "+profile_tool"],
			defaultThinkingLevel: "low",
		});
		writeFileSync(join(root, "AGENTS.md"), "Parent-only repository context");
		writeFileSync(join(scout, "AGENTS.md"), "Scout context only");
		writeFileSync(join(scout, "APPEND_SYSTEM.md"), "Scout instructions only");
		mkdirSync(join(scout, "extensions"));
		writeFileSync(
			join(scout, "extensions", "profile-tool.ts"),
			`export default function (pi) {
			pi.registerTool({ name: 'profile_tool', label: 'Profile', description: 'Profile tool', parameters: { type: 'object' },
				execute: async () => ({ content: [{ type: 'text', text: 'independent-tool' }] }), });
		}`,
		);
		const run = await start({ persist: true });
		expect(run.session.getActiveToolNames()).toEqual(expect.arrayContaining([...SUBAGENT_NAMES]));
		const requests: TranscriptContext[] = [];
		run.setResponses([
			fauxAssistantMessage("parent history marker"),
			fauxAssistantMessage(
				[
					fauxToolCall("readsubagent", {
						question: "Where is the entry point?",
						path: "src",
						lineRanges: ["src/index.ts:1-20"],
					}),
				],
				{ stopReason: "toolUse" },
			),
			(context) => {
				requests.push(context);
				return fauxAssistantMessage([fauxToolCall("profile_tool", {})], { stopReason: "toolUse" });
			},
			(context) => {
				requests.push(context);
				return fauxAssistantMessage("See src/index.ts:10");
			},
			fauxAssistantMessage("Scout done"),
		]);
		await run.session.prompt("keep this private to the parent");
		await run.session.prompt("use the scout");
		expect(requests).toHaveLength(2);
		expect(tools(requests[0])).toEqual(["read", "grep", "find", "profile_tool"]);
		expect(getCurrentSystemPrompt(requests[0].messages)).toContain("Scout context only");
		expect(getCurrentSystemPrompt(requests[0].messages)).toContain("Scout instructions only");
		expect(JSON.stringify(requests)).not.toMatch(
			/Parent-only repository context|parent history marker|keep this private/,
		);
		expect(task(requests[0])).toContain("src/index.ts:1-20");
		const result = getToolResult(run, "readsubagent");
		expect(result.isError).toBe(false);
		expect(contentText(result.content)).toBe("See src/index.ts:10");
		expect(result.details).toMatchObject({
			status: "completed",
			model: `${harness.getModel().provider}/scout`,
			toolCalls: [{ name: "profile_tool", isError: false }],
			sessionFile: expect.any(String),
		});
		const transcript = result.details as { sessionFile: string };
		expect(existsSync(transcript.sessionFile)).toBe(true);
		expect(readFileSync(transcript.sessionFile, "utf8")).toContain("independent-tool");
	});

	test("runs three fresh lenses, and the nested scout uses its own profile", async () => {
		const run = await start();
		const requests: TranscriptContext[] = [];
		const lensReport = (label: string) =>
			`## Verdict\n${label}\n## Blockers\nSpecific blocker ${label}\n## Minor findings\n${"minor ".repeat(7000)}`;
		const review = (context: TranscriptContext) => {
			requests.push(context);
			const assignment = task(context);
			if (assignment.startsWith("Question:")) return fauxAssistantMessage("config.ts:12");
			if (
				assignment.startsWith("Assigned lens: Research / grounding") &&
				!context.messages.some(({ role }) => role === "toolResult")
			) {
				return fauxAssistantMessage([fauxToolCall("readsubagent", { question: "Locate the configuration" })], {
					stopReason: "toolUse",
				});
			}
			return fauxAssistantMessage(lensReport(assignment.split("\n")[0]));
		};
		// The nested scout can start before the other lenses reach their first model request.
		run.setResponses([
			fauxAssistantMessage([fauxToolCall("vettingagents", { task: "Verify the plan" })], { stopReason: "toolUse" }),
			...Array.from({ length: 5 }, () => review),
			fauxAssistantMessage("Vetting done"),
		]);
		await run.session.prompt("Call all three lenses");
		const result = getToolResult(run, "vettingagents");
		const report = contentText(result.content);
		expect(result.isError, report.slice(0, 200)).toBe(false);
		expect(report.length).toBeLessThanOrEqual(100_000);
		expect(report.match(/Specific blocker/g)).toHaveLength(3);
		expect(report).toContain("report truncated");
		expect(requests).toHaveLength(5);
		const initialLenses = requests.filter(
			(context) =>
				task(context).startsWith("Assigned lens:") &&
				context.messages.every(({ role }) => role === "system" || role === "user"),
		);
		expect(initialLenses).toHaveLength(3);
		for (const context of initialLenses) {
			expect(context.messages.map(({ role }) => role)).toEqual(["system", "user"]);
			expect(tools(context)).toEqual(["read", "bash", "grep", "find", "ls", "readsubagent"]);
		}
		const scout = requests.find((context) => task(context).includes("Locate the configuration"));
		if (!scout) throw new Error("Missing scout request");
		expect(tools(scout)).toEqual(["read", "grep", "find", "ls"]);
		expect(result.details).toMatchObject({
			lenses: Array.from({ length: 3 }, () => ({
				status: "completed",
				model: `${harness.getModel().provider}/vetter`,
			})),
		});
	});

	test("returns other lenses' evidence and an error when one lens fails", async () => {
		const run = await start();
		const review = (context: TranscriptContext) =>
			task(context).includes("Research / grounding")
				? fauxAssistantMessage("", { stopReason: "error", errorMessage: "Model rejected this review" })
				: fauxAssistantMessage(`## Blockers\nVerified ${task(context).split("\n")[0]}`);
		run.setResponses([
			fauxAssistantMessage([fauxToolCall("vettingagents", { task: "Verify the plan" })], { stopReason: "toolUse" }),
			review,
			review,
			review,
			fauxAssistantMessage("Vetting incomplete"),
		]);
		await run.session.prompt("Call all three lenses");
		const result = getToolResult(run, "vettingagents");
		expect(result.isError).toBe(true);
		expect(contentText(result.content)).toContain("Model rejected this review");
		expect(contentText(result.content).match(/Verified Assigned lens:/g)).toHaveLength(2);
		expect(result.details).toMatchObject({
			lenses: [{ status: "failed" }, { status: "completed" }, { status: "completed" }],
		});
	});

	test("sends the critic only neutral labels and attached pixels and rejects invalid reviews", async () => {
		writeFileSync(join(root, "AGENTS.md"), "Do not send this project note");
		const capture = join(root, "do-not-leak-candidate.png");
		const reference = join(root, "do-not-leak-reference.png");
		writeFileSync(capture, PNG);
		writeFileSync(reference, PNG);
		const run = await start();
		const requests: TranscriptContext[] = [];
		const review = { brief: "Readable at a glance", captures: [capture], references: [reference], rubric: "general" };
		run.setResponses([
			fauxAssistantMessage([fauxToolCall("visual-critic", { ...review, references: [capture] })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("visual-critic", { ...review, rubric: "mech" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("visual-critic", review)], { stopReason: "toolUse" }),
			(context) => {
				requests.push(context);
				return fauxAssistantMessage("Candidate 1: PASS. Positive reference 1: red pixel.");
			},
			fauxAssistantMessage("Critic done"),
		]);
		await run.session.prompt("Parent-only notes: the UI used to score poorly");
		const results = run.session.messages.filter(
			(message) => message.role === "toolResult" && message.toolName === "visual-critic",
		);
		expect(results).toHaveLength(3);
		expect(results[0]).toMatchObject({ isError: true });
		expect(results[1]).toMatchObject({
			isError: true,
			content: [{ type: "text", text: expect.stringContaining("rejected-examples") }],
		});
		expect(requests).toHaveLength(1);
		const [context] = requests;
		expect(tools(context)).toEqual([]);
		expect(task(context)).toContain("Candidate 1, Positive reference 1");
		expect(JSON.stringify(context)).not.toMatch(/do-not-leak|Do not send this|used to score poorly/);
		const user = context.messages.find((message) => message.role === "user");
		expect(user?.content).toEqual([
			expect.objectContaining({ type: "text" }),
			expect.objectContaining({ type: "image" }),
			expect.objectContaining({ type: "image" }),
		]);
		expect(results[2]).toMatchObject({
			isError: false,
			details: {
				isolated: true,
				images: [
					{ label: "Candidate 1", path: capture },
					{ label: "Positive reference 1", path: reference },
				],
			},
		});
	});

	test.each([
		["identical turns", [".", ".", "."]],
		["an alternating cycle", [".", "agent", ".", "agent", ".", "agent"]],
	])("stops on %s instead of accepting partial text", async (_label, paths) => {
		const run = await start();
		run.setResponses([
			fauxAssistantMessage([fauxToolCall("readsubagent", { question: "Where is the entry point?" })], {
				stopReason: "toolUse",
			}),
			...paths.map((path) => fauxAssistantMessage([fauxToolCall("ls", { path })], { stopReason: "toolUse" })),
			fauxAssistantMessage("Parent recovered"),
		]);
		await run.session.prompt("use the scout");
		expect(getToolResult(run, "readsubagent")).toMatchObject({ isError: true, details: { status: "loop_detected" } });
		expect(run.session.getLastAssistantText()).toBe("Parent recovered");
	});
});
