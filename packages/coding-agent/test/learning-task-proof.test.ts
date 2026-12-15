import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createCustomAgentProjectAuthorizer, ProjectTrustStore } from "../src/core/trust-manager.ts";
import { createTestUiContext } from "./suite/harness.ts";

const advice = "Check decoded bounds";
const marker = "Untrusted advisory data";
const question = "Review asset scale for the amber sculpture";
const summary = "Both candidates have identical dimensions";
const answer = "The comparison found no difference in scale between the two candidates.";
const report = JSON.stringify({
	status: "completed",
	summary,
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
});

it.each(["selected", "fork"])("isolates recall through required %s task delivery", async (contextMode) => {
	for (const name of ["OPENAI_CUSTOM_HEADERS", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "OPENAI_API_KEY"])
		vi.stubEnv(name, undefined);
	onTestFinished(() => {
		vi.unstubAllEnvs();
	});
	const base = realpathSync(mkdtempSync(join(tmpdir(), "learning-task-")));
	onTestFinished(() => rmSync(base, { recursive: true, force: true }));
	const cwd = join(base, "checkout");
	mkdirSync(join(cwd, ".git"), { recursive: true });
	const agentDir = join(base, "profile");
	mkdirSync(agentDir, { mode: 0o700 });
	new ProjectTrustStore(agentDir).set(cwd, true);
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({
			subagentExecutionMode: "managed",
			subagentTasks: {
				captureLessons: true,
				recallLessons: true,
				sidetask: true,
				backgroundExecution: true,
				contextForking: contextMode === "fork",
			},
			cacheWarming: "off",
		}),
	);

	const modelId = contextMode === "selected" ? "qwen2.5-coder:7b" : "test/local";
	const bodies: string[] = [];
	let taskId: string | undefined;
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const chunk of req) body += chunk;
		bodies.push(body);
		const child = body.includes("You are sidetask,");
		const call = child
			? undefined
			: bodies.length === 1
				? {
						name: "task_start",
						args: { role: "sidetask", request: { task: "Compare candidates", contextMode }, required: true },
					}
				: bodies.length === 3
					? { name: "task_result", args: { id: taskId } }
					: undefined;
		const delta = call
			? {
					role: "assistant",
					tool_calls: [
						{
							index: 0,
							id: `call_${call.name}`,
							type: "function",
							function: { name: call.name, arguments: JSON.stringify(call.args) },
						},
					],
				}
			: { role: "assistant", content: child ? report : answer };
		const data = {
			id: `loop_${bodies.length}`,
			object: "chat.completion.chunk",
			model: modelId,
			usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 },
			choices: [{ index: 0, delta, finish_reason: call ? "tool_calls" : "stop" }],
		};
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	onTestFinished(async () => {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	});
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing loopback address");
	const modelsPath = join(agentDir, "models.json");
	writeFileSync(
		modelsPath,
		JSON.stringify({
			providers: {
				localtest: {
					api: "openai-completions",
					apiKey: "synthetic-loopback-only",
					baseUrl: `http://127.0.0.1:${address.port}/v1`,
					models: [{ id: modelId, name: "Local", contextWindow: 64000, maxTokens: 1024 }],
				},
			},
		}),
	);
	const runtime = await ModelRuntime.create({
		modelsPath,
		authPath: join(agentDir, "auth.json"),
		allowModelNetwork: false,
	});
	const settingsManager = SettingsManager.create(cwd, agentDir);
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
	});
	await resourceLoader.reload();
	const sessionManager = SessionManager.create(cwd, join(agentDir, "sessions"));
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		settingsManager,
		resourceLoader,
		modelRuntime: runtime,
		model: runtime.getPhysicalModel("localtest", modelId)!,
		sessionManager,
		subagentHost: "rpc",
		authorizeCustomAgentProject: createCustomAgentProjectAuthorizer({
			trustStore: new ProjectTrustStore(agentDir),
			cwd,
		}),
	});
	onTestFinished(() => session.shutdown());
	const notices: string[] = [];
	await session.bindExtensions({
		mode: "rpc",
		uiContext: createTestUiContext({
			notify: (message) => {
				notices.push(message);
			},
		}),
	});
	const prompt = (text: string) => session.prompt(text, { source: "rpc" });
	await prompt("/learning grant");
	await prompt(`/learning capture asset scale | Export bounds differed | ${advice} | Cause uncertain`);
	const id = notices.at(-1)?.match(/p-[a-f0-9]{16}/)?.[0];
	expect(id).toBeDefined();
	await prompt(`/learning accept ${id}`);
	await prompt("/learning disclose");
	expect(notices.at(-1)).toContain(`localtest/${modelId}`);
	expect(bodies).toEqual([]);
	expect(session.messages).toEqual([]);

	const events: string[] = [];
	const manager = session.subagentTaskManager!;
	const acknowledgments: boolean[] = [];
	session.subscribe((event) => {
		if (event.type === "task_run_outcome") {
			acknowledgments.push(!!manager.list()[0]?.acknowledged);
			events.push(event.outcome);
		}
		if (event.type === "agent_settled") events.push(event.aborted ? "aborted" : "settled");
	});
	const prepare = session.agent.prepareNextTurnWithContext!;
	const snapshots: string[] = [];
	notices.length = 0;
	// Hold the next parent turn until the real detached worker has completed.
	session.agent.prepareNextTurnWithContext = async (...args) => {
		await manager.drain();
		const [task] = manager.list();
		taskId = task?.id;
		if (task) acknowledgments.push(!!task.acknowledged);
		snapshots.push(JSON.stringify(session.requestProvenance?.latest));
		return prepare(...args);
	};
	await prompt(question);
	expect(events).toEqual(["verified", "settled"]);
	expect(manager.list()).toMatchObject([{ id: taskId, detached: true, required: true, acknowledged: true }]);
	// Fetching the result alone does not acknowledge it; delivery needs the final request proof.
	expect(acknowledgments).toEqual([false, false, true]);
	expect(notices.filter((text) => text.includes(`Inspect: /learning show ${id}`))).toHaveLength(1);
	expect(bodies).toHaveLength(4);
	const [root, child, retrieve, final] = bodies;
	expect(root).toContain(question);
	expect(JSON.parse(root).messages.at(-2)).toMatchObject({
		role: "assistant",
		content: expect.stringContaining(marker),
	});
	expect(root.split(marker)).toHaveLength(2);
	expect(root.split(advice)).toHaveLength(2);
	expect(child).toContain("You are sidetask,");
	expect(child).toContain(question);
	expect(child).toContain("Compare candidates");
	expect(retrieve).toContain("call_task_start");
	expect(retrieve).toContain(taskId!);
	expect(final).toContain("call_task_result");
	expect(final).toContain(summary);
	expect(JSON.stringify(session.messages.at(-1))).toContain(answer);
	expect(snapshots[0]).toContain(question);
	for (const text of [
		child,
		retrieve,
		final,
		...snapshots,
		JSON.stringify(session.requestProvenance?.latest),
		JSON.stringify(session.messages),
		JSON.stringify(sessionManager.getEntries()),
	]) {
		expect(text).not.toContain(marker);
		expect(text).not.toContain(advice);
		expect(text).not.toContain(id!);
	}
});
