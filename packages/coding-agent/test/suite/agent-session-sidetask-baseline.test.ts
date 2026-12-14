import {
	fauxAssistantMessage,
	getCurrentSystemPrompt,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { expect, onTestFinished, test } from "vitest";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { createHarness } from "./harness.ts";

test("managed sidetask adds independent judgment without displacing specialists", async () => {
	const run = await createHarness({
		settings: { subagentExecutionMode: "managed", subagentTasks: { sidetask: true } },
	});
	onTestFinished(run.cleanup);
	const { tempDir: cwd, settingsManager } = run;
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir: cwd,
		settingsManager,
		noExtensions: true,
		noContextFiles: true,
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		model: run.getModel(),
		modelRuntime: run.session.modelRuntime,
	});
	try {
		const requests: TranscriptContext[] = [];
		run.setResponses(
			["Ready", "Done"].map((reply) => (request: TranscriptContext) => {
				requests.push(request);
				return fauxAssistantMessage(reply);
			}),
		);
		await session.prompt("Compare the options");
		await session.prompt("Explain the trade-offs");
		expect(requests).toHaveLength(2);
		for (const { messages } of requests) {
			const prompt = getCurrentSystemPrompt(messages);
			expect(prompt).toContain("Use sidetask only for independent read-only judgment");
			expect(prompt).toContain("Specialist workflows take precedence");
			expect(prompt).toContain("Prefer explicit context");
			const tools = getCurrentTools(messages);
			expect(tools.map(({ name }) => name)).toEqual([
				"read",
				"bash",
				"edit",
				"write",
				"readsubagent",
				"vettingagents",
				"implementationsubagent",
				"debuggersubagent",
				"visual-critic",
				"sidetask",
			]);
			expect(tools.at(-1)).toMatchObject({
				description: expect.stringContaining("Default explicit attaches no history or files"),
				parameters: {
					required: ["task"],
					properties: { contextMode: expect.anything(), recentTurns: expect.anything() },
				},
			});
		}
	} finally {
		await session.shutdown();
	}
});
