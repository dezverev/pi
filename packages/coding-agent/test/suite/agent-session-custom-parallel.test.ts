import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type AssistantMessage,
	fauxAssistantMessage,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import type { FauxResponseStep } from "@earendil-works/pi-ai/compat";
import { expect, onTestFinished, test, vi } from "vitest";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createHarness } from "./harness.ts";

const role = "custom_agent";
const report = {
	status: "completed",
	summary: "Frame costs are dominated by layout",
	findings: [],
	evidence: [],
	recommendations: [],
	unresolved: [],
};
const calls = (...items: ReturnType<typeof fauxToolCall>[]) => fauxAssistantMessage(items, { stopReason: "toolUse" });

function job(name: string, required = false, tools: string[] | "*" = []) {
	const request = { agent: `global:${name}`, task: "Investigate private assignment" };
	return {
		name,
		tools,
		request,
		body: `Private assignment for ${name}`,
		launch: fauxToolCall("task_start", { role, request, required }, { id: name }),
		entered: Promise.withResolvers<void>(),
		release: Promise.withResolvers<void>(),
	};
}

async function until(...events: Promise<void>[]) {
	const guard = Promise.withResolvers<never>();
	const timer = setTimeout(() => guard.reject(new Error("Missing expected provider request")), 3000);
	try {
		await Promise.race([Promise.all(events), guard.promise]);
	} finally {
		clearTimeout(timer);
	}
}

async function fixture(maxConcurrentTasks: 1 | 2, ...jobs: ReturnType<typeof job>[]) {
	let turn = 0;
	const reviews: string[] = [];
	const run = await createHarness({
		models: [
			{ id: "large", contextWindow: 50000 },
			{ id: "small", contextWindow: 50000 },
		],
		extensionFactories: [
			(pi) => {
				pi.on("tool_call", async (event) => {
					if (event.toolName === "goalanalyzer") reviews.push(String(event.input.task));
				});
				pi.registerVirtualModel({
					provider: "router",
					id: "auto",
					name: "Auto",
					contextWindow: 50000,
					route(_request, ctx) {
						const model = ctx.modelRegistry.find("faux", turn++ % 2 === 0 ? "large" : "small")!;
						return { model, thinkingLevel: "off" };
					},
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	writeFileSync(join(cwd, "schedule.txt"), "Release scheduled for Monday");
	const dir = join(cwd, "custom-agents");
	mkdirSync(dir);
	for (const { name, body, tools } of jobs) {
		writeFileSync(
			join(dir, `${name}.md`),
			`---\nname: ${name}\ndescription: Inspect ${name}\ntools: ${JSON.stringify(tools)}\n---\n${body}`,
		);
	}
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		model: run.session.modelRuntime.getModel("faux", "large")!,
		modelRuntime: run.session.modelRuntime,
		resourceLoader: run.session.resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "sdk-long-lived",
		tools: [
			role,
			"read",
			"bash",
			"write",
			"vettingagents",
			"goalanalyzer",
			"task_start",
			"task_status",
			"task_wait",
			"task_result",
			"task_cancel",
		],
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: { customAgents: "global", backgroundExecution: true, maxConcurrentTasks },
		}),
	});
	onTestFinished(() => session.shutdown());
	const manager = session.subagentTaskManager!;
	const outcomes: unknown[] = [];
	session.subscribe((event) => {
		if (event.type === "task_run_outcome") outcomes.push(event);
	});
	const parents: TranscriptContext[] = [];
	const starts: string[] = [];
	const requests: string[] = [];
	let goal = false;
	function prompt(...steps: (AssistantMessage | Promise<AssistantMessage>)[]) {
		const respond: FauxResponseStep = async (context, _options, _state, model) => {
			if (reviews.length)
				return fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "Both audits integrated." }));
			const messages = JSON.stringify(context.messages);
			const worker = jobs.find(({ body }) => messages.includes(body));
			requests.push(`${worker?.name ?? "parent"}:${model.id}`);
			if (worker) {
				starts.push(worker.name);
				worker.entered.resolve();
				await worker.release.promise;
				return fauxAssistantMessage(JSON.stringify(report));
			}
			parents.push(context);
			return steps[parents.length - 1] ?? fauxAssistantMessage("integrated");
		};
		run.setResponses(Array.from({ length: steps.length + jobs.length + 5 }, () => respond));
		return session.prompt(`${goal ? "/goal " : ""}Run independent audits`);
	}
	function review(...steps: Parameters<typeof prompt>) {
		const { baseUrl } = run.getModel();
		const faux = { baseUrl, api: run.faux.api, apiKey: "faux-key", models: run.models };
		writeFileSync(join(cwd, "models.json"), JSON.stringify({ providers: { faux } }));
		const profile = join(cwd, "subagents", "goalanalyzer");
		mkdirSync(profile, { recursive: true });
		writeFileSync(join(profile, "settings.json"), JSON.stringify({ defaultProvider: "faux", defaultModel: "large" }));
		goal = true;
		return prompt(...steps);
	}
	function charges() {
		const entries = session.sessionManager.getEntries().filter((entry) => entry.type === "usage");
		for (const entry of entries) {
			expect(entry).toMatchObject({ kind: "subagent", note: role, provider: "faux" });
			expect(entry.usage.totalTokens).toBeGreaterThan(0);
		}
		return entries.map((entry) => entry.model);
	}
	return {
		session,
		manager,
		parents,
		starts,
		requests,
		outcomes,
		prompt,
		review,
		reviews,
		charges,
		provider: run.faux.state,
	};
}

test.each(["foreground", "background"])("goal distinguishes identical advisory reports: %s", async (mode) => {
	const jobs = [job("layout"), job("assets")];
	const f = await fixture(2, ...jobs);
	for (const worker of jobs) worker.release.resolve();
	if (mode === "foreground") {
		await f.review(calls(...jobs.map(({ request }) => fauxToolCall(role, request))));
	} else {
		const results = Promise.withResolvers<AssistantMessage>();
		const pending = f.review(calls(...jobs.map(({ launch }) => launch)), results.promise);
		await until(...jobs.map(({ entered }) => entered.promise));
		await f.manager.drain();
		const tasks = f.session.listSubagentTasks();
		results.resolve(calls(...[...tasks, tasks[0]].map(({ id }) => fauxToolCall("task_result", { id }))));
		await pending;
		const deliveries = f.session.messages.filter((m) => m.role === "toolResult" && m.toolName === "task_result");
		expect(deliveries).toHaveLength(3);
		for (const task of tasks) expect(f.manager.status(task.id)?.acknowledged).toBe(true);
	}
	expect(f.reviews).toHaveLength(1);
	expect(f.provider.callCount).toBe(f.parents.length + jobs.length + 1);
	const review = f.reviews[0];
	expect(review).not.toMatch(/Private assignment|private assignment|Frame costs|deliveryToken/);
	const evidence = JSON.parse(review);
	expect(evidence.newWorkerToolResults.sort()).toEqual([
		"custom_agent global:assets (advisory)",
		"custom_agent global:layout (advisory)",
	]);
	if (mode === "background") {
		expect(evidence.backgroundWorkerGates).toHaveLength(2);
		for (const { name } of jobs)
			expect(evidence.backgroundWorkerGates).toContainEqual({
				role,
				agent: `global:${name}`,
				state: "completed",
				advisory: true,
			});
	} else expect(evidence.backgroundWorkerGates).toBeUndefined();
});

test.each(["bash", "write", "vettingagents"])("detached shell blocks foreground %s until drain", async (tool) => {
	const shell = job("builder", false, ["bash"]);
	const other = job("checker", false, [tool]);
	const f = await fixture(2, shell, other);
	const reserve = vi.spyOn(f.manager, "reserve");
	const queued = Promise.withResolvers<void>();
	const unsubscribe = f.manager.subscribe((task) => {
		if (task.agent === other.request.agent && task.state === "queued") queued.resolve();
	});
	const pending = f.prompt(calls(shell.launch), calls(fauxToolCall(role, other.request)));
	try {
		await until(shell.entered.promise, queued.promise);
		expect(reserve.mock.calls[0][0].resources).toEqual({ cargoGpu: true, writes: "workspace" });
		expect(f.manager.list().find((task) => task.agent === other.request.agent)?.state).toBe("queued");
		expect(f.starts).toEqual([shell.name]);
	} finally {
		unsubscribe();
		shell.release.resolve();
		other.release.resolve();
		await pending;
	}
	expect(f.starts).toEqual([shell.name, other.name]);
	expect(f.manager.busy).toBe(false);
});

test("wildcards limited to parent reads run concurrently", async () => {
	const jobs = [job("layout", false, "*"), job("assets", false, "*")];
	const f = await fixture(2, ...jobs);
	f.session.setActiveToolsByName([
		role,
		"read",
		"task_start",
		"task_status",
		"task_wait",
		"task_result",
		"task_cancel",
	]);
	const pending = f.prompt(calls(...jobs.map(({ launch }) => launch)));
	try {
		await until(...jobs.map(({ entered }) => entered.promise));
		expect(f.manager.list().filter((task) => task.state === "running")).toHaveLength(2);
	} finally {
		for (const worker of jobs) worker.release.resolve();
		await pending;
		await f.manager.drain();
	}
});

test("two active audits overlap a parent read; only the required report settles the run", async () => {
	const performance = job("performance-auditor", true);
	const assets = job("asset-auditor");
	const f = await fixture(2, performance, assets);
	const { session, manager } = f;
	const results = Promise.withResolvers<AssistantMessage>();
	const read = Promise.withResolvers<void>();
	const states: unknown[] = [];
	session.subscribe((event) => {
		if (event.type === "task_state") states.push(event);
		if (event.type === "tool_execution_end" && event.toolName === "read") read.resolve();
	});
	const pending = f.prompt(
		calls(performance.launch, assets.launch),
		Promise.all([performance.entered.promise, assets.entered.promise]).then(() =>
			calls(fauxToolCall("read", { path: "schedule.txt" }, { id: "schedule" })),
		),
		results.promise,
	);
	try {
		await until(read.promise);
		const count = f.provider.callCount;
		const tasks = session.listSubagentTasks();
		expect(tasks).toHaveLength(2);
		const required = tasks.find((task) => task.required)!;
		const optional = tasks.find((task) => !task.required)!;
		const pairs = [
			[required, performance],
			[optional, assets],
		] as const;
		for (const [task, worker] of pairs) {
			const identity = { role, agent: `global:${worker.name}`, id: task.id };
			expect(task).toMatchObject(identity);
			expect(states).toContainEqual(expect.objectContaining(identity));
			const detail = session.inspectSubagentTask(task.id);
			expect(detail).toMatchObject({ ...identity, state: "running", activeChildren: 1 });
			expect(JSON.stringify([states, task, detail])).not.toMatch(/assignment|schedule.txt|Run independent/);
		}
		expect(f.provider.callCount).toBe(count);
		expect(session.cancelSubagentTask(optional.id).state).toBe("draining");
		assets.release.resolve();
		expect(session.inspectSubagentTask(required.id)?.state).toBe("running");
		performance.release.resolve();
		await manager.drain();
		expect(manager.result(optional.id)).toMatchObject({ state: "cancelled", value: null });
		expect(manager.status(required.id)).toMatchObject({ state: "completed", acknowledged: false });
		expect(f.outcomes).toEqual([]);
		const id = required.id;
		results.resolve(
			calls(
				fauxToolCall("task_result", { id }, { id: "first" }),
				fauxToolCall("task_result", { id }, { id: "again" }),
			),
		);
		await pending;
		const notices = session.messages.flatMap((message) =>
			message.role === "custom" && message.customType === "subagent_task_notice"
				? JSON.parse(String(message.content))
				: [],
		);
		for (const [task, worker] of pairs) {
			expect(notices).toContainEqual({
				id: task.id,
				role,
				agent: `global:${worker.name}`,
				required: task.required,
				status: task.required ? "completed" : "cancelled",
				retrieval: "task_result",
			});
		}
		expect(f.provider.callCount).toBe(6);
		expect(f.parents).toHaveLength(4);
		expect(JSON.stringify(f.parents[2].messages)).toContain("Release scheduled for Monday");
		const delivered = f.parents[3].messages.filter((message) => message.role === "toolResult");
		expect(delivered.map((message) => message.toolCallId)).toEqual([
			performance.name,
			assets.name,
			"schedule",
			"first",
			"again",
		]);
		for (const message of delivered.slice(-2)) {
			const original = session.messages.find((m) => m.role === "toolResult" && m.toolCallId === message.toolCallId);
			expect(original).toMatchObject({ content: message.content });
			const block = message.content[0];
			const result = block.type === "text" && JSON.parse(block.text);
			expect(result).toMatchObject({ id, state: "completed" });
			expect(result.value.structuredContent).toEqual(report);
		}
		expect(manager.status(id)?.acknowledged).toBe(true);
		expect(f.outcomes).toMatchObject([{ outcome: "verified", ids: [id] }]);
		expect(f.starts.sort()).toEqual([assets.name, performance.name]);
		expect(f.charges()).toEqual(["large", "large"]);
	} finally {
		performance.entered.resolve();
		assets.entered.resolve();
		performance.release.resolve();
		assets.release.resolve();
		results.resolve(fauxAssistantMessage("stop"));
		await pending;
	}
});

test("limit one dispatches queued audits in FIFO order on their own issuing routes", async () => {
	const a = job("audit-a");
	const b = job("audit-b");
	const c = job("audit-c");
	const f = await fixture(1, a, b, c);
	await f.session.setModel(f.session.modelRuntime.getModel("router", "auto")!);
	try {
		// Break up controls-only turns so the empty-poll guard doesn't end the run after B.
		const read = fauxToolCall("read", { path: "schedule.txt" }, { id: "schedule" });
		await f.prompt(calls(a.launch), calls(b.launch, read), calls(c.launch));
		await until(a.entered.promise);
		expect(f.starts).toEqual([a.name]);
		expect(f.manager.list()).toMatchObject([
			{ agent: "global:audit-a", state: "running" },
			{ agent: "global:audit-b", state: "queued" },
			{ agent: "global:audit-c", state: "queued" },
		]);
		a.release.resolve();
		await until(b.entered.promise);
		expect(f.starts).toEqual([a.name, b.name]);
		b.release.resolve();
		await until(c.entered.promise);
		expect(f.starts).toEqual([a.name, b.name, c.name]);
	} finally {
		for (const worker of [a, b, c]) worker.release.resolve();
		await f.manager.drain();
	}
	expect(f.manager.list().map((task) => task.state)).toEqual(["completed", "completed", "completed"]);
	const parents = f.requests.filter((item) => item.startsWith("parent:"));
	const workers = f.requests.filter((item) => !item.startsWith("parent:"));
	expect(parents).toEqual(["parent:large", "parent:small", "parent:large", "parent:small"]);
	expect(workers).toEqual(["audit-a:large", "audit-b:small", "audit-c:large"]);
	expect(f.provider.callCount).toBe(7);
	expect(f.charges()).toEqual(["large", "small", "large"]);
});
