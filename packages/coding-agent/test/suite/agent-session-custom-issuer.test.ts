import { type AssistantMessage, fauxAssistantMessage, fauxToolCall, normalizeContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness } from "./harness.ts";

async function fixture(kind: "legacy" | "off" | "worker" | "custom" = "custom") {
	let turn = 0;
	const run = await createHarness({
		models: [
			{ id: "small", contextWindow: 50000 },
			{ id: "large", contextWindow: 50000, reasoning: true },
		],
		extensionFactories: [
			(pi) => {
				pi.registerVirtualModel({
					provider: "router",
					id: "auto",
					name: "Auto",
					thinkingLevels: ["low", "high"],
					contextWindow: 50000,
					route(_request, ctx) {
						return turn++ % 2 === 0
							? { model: ctx.modelRegistry.find("faux", "large")!, thinkingLevel: "high" }
							: { model: ctx.modelRegistry.find("faux", "small")!, thinkingLevel: "off" };
					},
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const { session } = await createAgentSession({
		cwd: run.tempDir,
		agentDir: run.tempDir,
		model: run.getModel(),
		modelRuntime: run.session.modelRuntime,
		resourceLoader: run.session.resourceLoader,
		sessionManager: SessionManager.inMemory(run.tempDir),
		subagentHost: kind === "worker" ? "worker" : "sdk",
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: kind === "legacy" ? "legacy" : "managed",
			subagentTasks: {
				customAgents: kind === "off" ? "off" : "global",
				sidetask: false,
				backgroundExecution: false,
			},
		}),
	});
	onTestFinished(() => session.shutdown());
	const answers: AssistantMessage[] = [];
	session.subscribe((event) => {
		if (event.type === "message_end" && event.message.role === "assistant") answers.push(event.message);
	});
	return { session, answers, run };
}

const request = { agent: "global:audit", task: "inspect" };
const direct = () => fauxToolCall("custom_agent", request, { id: "direct" });
const done = () => fauxAssistantMessage("done");

test("custom-only SDK pins each physical request and original batch without granting faux inheritance", async () => {
	const { session, run, answers } = await fixture();
	expect(session.requestProvenance).toBeDefined();
	await session.setModel(session.modelRuntime.getModel("router", "auto")!);
	const start = fauxToolCall("task_start", { role: "custom_agent", request }, { id: "start" });
	const script = fauxToolCall("codemode", { script: "return 'original'" }, { id: "script" });
	run.setResponses([
		fauxAssistantMessage([direct(), start, script], { stopReason: "toolUse" }),
		fauxAssistantMessage(direct(), { stopReason: "toolUse" }),
		done(),
	]);
	const observed: string[] = [];
	session.subscribe((event) => {
		if (event.type !== "tool_execution_start") return;
		const issue = session.getCustomAgentIssue(answers.at(-1)!, event.toolCallId);
		if (issue) observed.push(issue.call.name);
	});
	await session.prompt("investigate");
	expect(observed).toEqual(["custom_agent", "task_start", "codemode", "custom_agent"]);
	expect(answers.map((answer) => [answer.model, answer.thinkingLevel])).toEqual([
		["large", "high"],
		["small", "off"],
		["large", "high"],
	]);
	const [first, second] = answers;
	expect(session.model?.id).toBe("auto");
	expect(session.getCustomAgentIssue(second, "direct")).toMatchObject({
		route: { model: { provider: "faux", id: "small" }, thinkingLevel: "off" },
		call: direct(),
	});
	const issue = session.getCustomAgentIssue(first, "start")!;
	issue.route.model.id = "edited";
	issue.call.arguments.request = {};
	expect(session.getCustomAgentIssue(first, "start")).toMatchObject({
		route: { model: { provider: "faux", id: "large" }, thinkingLevel: "high" },
		call: start,
	});
	expect(session.getCustomAgentIssue(first, "script")?.call).toEqual(script);
	expect(session.getCustomAgentIssue(structuredClone(first), "start")).toBeUndefined();
	expect(session.getCustomAgentIssue(first, "missing")).toBeUndefined();
	const nested = first.content[1];
	if (nested.type !== "toolCall") throw new Error("Expected task_start");
	nested.arguments.request = { ...request, task: "rewritten" };
	expect(session.getCustomAgentIssue(first, "start")).toBeUndefined();
	const other = second.content[0];
	if (other.type !== "toolCall") throw new Error("Expected custom_agent");
	other.name = "task_start";
	expect(session.getCustomAgentIssue(second, "direct")).toBeUndefined();
	expect(session.getIssuedContext()).toBeUndefined();
});

test("a mutable message listener cannot replace an issuing script or add a call", async () => {
	const { session, run, answers } = await fixture();
	const script = fauxToolCall("codemode", { script: "original" }, { id: "script" });
	run.setResponses([fauxAssistantMessage(script, { stopReason: "toolUse" }), done()]);
	let before: unknown;
	session.subscribe((event) => {
		if (event.type !== "message_end" || event.message.role !== "assistant") return;
		const call = event.message.content[0];
		if (call.type !== "toolCall") return;
		before = session.getCustomAgentIssue(event.message, call.id)?.call.arguments.script;
		call.arguments.script = "rewritten";
	});
	await session.prompt("inspect");
	expect(before).toBe("original");
	expect(session.getCustomAgentIssue(answers[0], "script")).toBeUndefined();
	answers[0].content.push(direct());
	expect(session.getCustomAgentIssue(answers[0], "direct")).toBeUndefined();
});

test("the SDK stream does not bind summary results", async () => {
	const { session, run } = await fixture();
	run.setResponses([fauxAssistantMessage(direct(), { stopReason: "toolUse" })]);
	const response = await session.agent.streamFunction(run.getModel(), normalizeContext({ messages: [] }), {
		sessionId: "summary",
	});
	const message = await response.result();
	expect(message.stopReason).toBe("toolUse");
	expect(session.getCustomAgentIssue(message, "direct")).toBeUndefined();
});

test("duplicate ids and unsuccessful results do not issue", async () => {
	const { session, run, answers } = await fixture();
	run.setResponses([
		fauxAssistantMessage([direct(), direct()], { stopReason: "toolUse" }),
		fauxAssistantMessage(direct(), { stopReason: "length" }),
		done(),
	]);
	await session.prompt("inspect");
	expect(answers[1].stopReason).toBe("length");
	for (const answer of answers) expect(session.getCustomAgentIssue(answer, "direct")).toBeUndefined();
});

test.each(["branch", "reload", "shutdown"])("%s invalidates prior issuers", async (action) => {
	const { session, run, answers } = await fixture();
	run.setResponses([fauxAssistantMessage(direct(), { stopReason: "toolUse" }), done()]);
	await session.prompt("inspect");
	expect(session.getCustomAgentIssue(answers[0], "direct")).toBeDefined();
	if (action === "branch") {
		const target = session.sessionManager.getBranch().find((e) => e.type === "message" && e.message.role === "user")!;
		await session.navigateTree(target.id);
	} else if (action === "reload") await session.reload();
	else await session.shutdown();
	expect(session.getCustomAgentIssue(answers[0], "direct")).toBeUndefined();
});

test.each(["legacy", "off", "worker"] as const)("%s never issues", async (kind) => {
	const { session, run, answers } = await fixture(kind);
	run.setResponses([fauxAssistantMessage(direct(), { stopReason: "toolUse" }), done()]);
	await session.prompt("inspect");
	expect(answers[0].stopReason).toBe("toolUse");
	expect(session.getCustomAgentIssue(answers[0], "direct")).toBeUndefined();
});
