import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createHarness, createTestUiContext } from "./suite/harness.ts";

const command = "/asset-review private.glb | capture.png | reference.png -- owner brief";
const capture = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";
const reference = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function fixture(profile = "isolated", tools = "[read]") {
	const run = await createHarness({
		models: [
			{ id: "parent", contextWindow: 50000 },
			{ id: "critic", input: ["text", "image"], contextWindow: 50000 },
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	const dir = join(cwd, "subagents", "visual-critic");
	mkdirSync(dir, { recursive: true });
	mkdirSync(join(cwd, "custom-agents"));
	writeFileSync(
		join(cwd, "custom-agents", "geometry.md"),
		`---\nname: geometry\ndescription: Inspect geometry\ncommand: asset\ntools: ${tools}\n---\nPrivate geometry`,
	);
	const { provider, baseUrl } = run.getModel();
	writeFileSync(
		join(cwd, "models.json"),
		JSON.stringify({
			providers: { [provider]: { baseUrl, api: run.faux.api, apiKey: "faux-key", models: run.models } },
		}),
	);
	writeFileSync(
		join(dir, "settings.json"),
		JSON.stringify({
			defaultProvider: provider,
			defaultModel: "critic",
			defaultTools: profile === "tools" ? ["read"] : [],
		}),
	);
	if (profile.endsWith(".md")) writeFileSync(join(dir, profile), "Private profile context");
	const captures = [join(cwd, "capture.png")];
	const references = [join(cwd, "reference.png")];
	writeFileSync(captures[0], Buffer.from(capture, "base64"));
	writeFileSync(references[0], Buffer.from(reference, "base64"));
	const { modelRuntime, resourceLoader } = run.session;
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		modelRuntime,
		resourceLoader,
		model: modelRuntime.getModel(provider, "parent")!,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "rpc",
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: { customAgents: "global-and-project" },
		}),
	});
	onTestFinished(async () => {
		await session.shutdown();
	});
	const notify = vi.fn();
	await session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ notify }) });
	const report = {
		status: "completed",
		summary: "private mechanical report",
		findings: [],
		evidence: ["measurement: width=3 m"],
		recommendations: [],
		unresolved: [] as string[],
	};
	const requests: TranscriptContext[] = [];
	const view = { label: "Candidate 1", score: 9, observation: "Red pixel", fatalDefects: [] };
	const critic = (context: TranscriptContext) => {
		requests.push(context);
		return fauxAssistantMessage(
			JSON.stringify({
				views: [view],
				receipts: [{ label: "Positive reference 1", observation: "Dark pixel" }],
				improvements: [],
				strengths: ["Visible"],
				missingEvidence: [],
			}),
		);
	};
	run.setResponses([
		(context) => {
			requests.push(context);
			return fauxAssistantMessage(JSON.stringify(report));
		},
		critic,
	]);
	return { run, session, notify, requests, report, view, critic, captures, references };
}

const unsafeTools = ["[edit]", "[write]", "[bash]", "[readsubagent]", '"*"'];
test.each(unsafeTools)("rejects asset tools %s before admission", async (tools) => {
	const { session, requests, notify } = await fixture("isolated", tools);
	await session.prompt(command);
	expect(session.listSubagentTasks()).toEqual([]);
	expect(requests).toEqual([]);
	expect(notify.mock.calls.at(-1)?.[0]).toContain("SKIPPED");
});

const extraContext = ["tools", "AGENTS.md", "SYSTEM.md", "APPEND_SYSTEM.md"];
test.each(extraContext)("refuses %s before critic inference", async (profile) => {
	const { session, requests, notify } = await fixture(profile);
	await session.prompt(command);
	expect(requests).toHaveLength(1);
	expect(JSON.stringify(requests[0])).toContain("private.glb");
	expect(notify.mock.calls.at(-1)?.[0]).toContain("requires an isolated critic profile");
});

test("direct managed critic can still use additional tools without claiming blindness", async () => {
	const { session, run, critic, captures, references, requests } = await fixture("tools");
	const call = fauxToolCall("visual-critic", { brief: "owner brief", captures, references });
	run.setResponses([fauxAssistantMessage([call], { stopReason: "toolUse" }), critic, fauxAssistantMessage("Done")]);
	await session.prompt("Direct review");
	expect(requests).toHaveLength(1);
	expect(session.messages.find((message) => message.role === "toolResult")).toMatchObject({
		isError: false,
		details: { isolated: false },
	});
});

test.each([9, 1])("isolated critic receives only owner evidence and gates score %i", async (score) => {
	const { session, view, requests, notify } = await fixture();
	view.score = score;
	await session.prompt(command);
	expect(requests).toHaveLength(2);
	expect(requests[1].messages).toMatchObject([
		{ role: "system", sections: { preamble: expect.stringContaining("strictly blind") } },
		{
			role: "user",
			content: [
				{ type: "text", text: expect.stringContaining("owner brief") },
				{ type: "image", data: capture },
				{ type: "image", data: reference },
			],
		},
	]);
	expect(JSON.stringify(requests[1])).not.toMatch(/pi-suite-|private|geometry|width=3|capture\.png|reference\.png/i);
	expect(notify.mock.calls.at(-1)?.[0]).toContain(score === 9 ? "COMPLETE — 2/2" : "PARTIAL / FAILED — 1/2");
});

test.each(["no measurements available", "", "VERDICT: blocked"])("skips critic on %s", async (item) => {
	const { report, session, requests, notify } = await fixture();
	if (item === "VERDICT: blocked") report.summary = item;
	else report.evidence = item ? [item] : [];
	await session.prompt(command);
	expect(requests).toHaveLength(1);
	expect(notify.mock.calls.at(-1)?.[0]).toContain("SKIPPED");
});
