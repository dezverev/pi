import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRuntime } from "../src/core/model-runtime.ts";
import type { ChildEnvironment } from "../src/core/subagents/child.ts";
import type { CustomAgentGeneration } from "../src/core/subagents/custom-generation.ts";
import type { Assistant, CustomIssue, DetachedHooks } from "../src/core/subagents/detached.ts";
import { ForegroundDispatch, SubagentTaskManager, TaskTools } from "../src/core/subagents/foreground.ts";
import type { ForegroundServices } from "../src/core/subagents/load-managed.ts";
import type { ManualIssueFactory, ManualJob } from "../src/core/subagents/manual-group.ts";
import { visualReviewSchema } from "../src/core/subagents/visual-critic.ts";
import type { ToolDef } from "../src/core/tools/index.ts";

let cwd: string;
beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "manual-group-"));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

const read = { agent: "global:reader", task: "literal" };
const critic = { brief: "owner", captures: ["/a.png"], references: ["/b.png"] };
const issue: ManualIssueFactory = (id, assignment) => {
	const call: CustomIssue["call"] = { type: "toolCall", id, name: "custom_agent", arguments: { ...assignment } };
	return {
		assistant: { role: "assistant", content: [call] } as Assistant,
		issue: {
			call,
			route: { thinkingLevel: "off", model: { id: "fixture", provider: "fake" } } as CustomIssue["route"],
			active: () => true,
			committing: () => false,
			allows: () => true,
			permissions: {
				direct: true,
				nativeCallable: [
					"custom_agent",
					"read",
					"implementationsubagent",
					"visual-critic",
					"task_start",
					"codemode",
				],
			},
		},
	};
};

function fixture(limit = 3) {
	const manager = new SubagentTaskManager("fixture", 1, limit);
	const controller = new AbortController();
	const nativeCallable = new Set([
		"custom_agent",
		"read",
		"implementationsubagent",
		"visual-critic",
		"task_start",
		"codemode",
	]);
	const entries = ["reader", "shell", "writer"].map((name, i) => ({
		id: `global:${name}`,
		description: name,
		definition: { tools: [["read"], ["bash"], ["write"]][i] },
	}));
	const generation = {
		summaries: entries,
		lookup: (id: string) => entries.find((entry) => entry.id === id),
	} as unknown as CustomAgentGeneration;
	const visual = {
		name: "visual-critic",
		label: "Critic",
		parameters: visualReviewSchema,
		execute: vi.fn(async () => ({
			content: [{ type: "text", text: "pass" }],
			details: { status: "completed" },
			structuredContent: {
				blind: true,
				images: [],
				review: {
					verdict: "pass",
					views: [],
					receipts: [],
					improvements: [],
					strengths: [],
					mean: 9,
					primary: 9,
					fatalCount: 0,
					failedChecks: [],
					passScore: 8,
					primaryPassScore: 8,
				},
			},
		})),
	};
	const ceilings: string[][] = [];
	const worker = vi.fn(async ({ prompt }: { prompt: string }) => {
		const { task } = JSON.parse(prompt);
		if (task === "error") throw new Error("secret");
		return {
			status: "completed",
			text: JSON.stringify({
				status: task === "blocked" ? "blocked" : "completed",
				summary: task,
				findings: task === "long" ? Array(20).fill("x".repeat(1900)) : [],
				evidence: [],
				recommendations: [],
				unresolved: ["blocked", "open"].includes(task) ? ["missing"] : [],
			}),
		};
	});
	const dispatch = new ForegroundDispatch({
		admitCustomAgent: (
			_env: unknown,
			binding: { entry: { id: string }; authority(): { nativeCallable: Set<string> } },
		) => {
			ceilings.push([...binding.authority().nativeCallable]);
			const resources =
				binding.entry.id === "global:reader"
					? {}
					: { cargoGpu: binding.entry.id === "global:shell", writes: "workspace" };
			return Object.assign(() => worker, { model: "test", thinking: "off", resources, recheck() {} });
		},
		specialistName: () => "visual-critic",
		createSubagentSettings: () => ({
			getModelThinkingLevel: () => "off",
			getAllModelThinkingLevels: () => ({}),
			getSettings: () => ({}),
			getBlockImages: () => false,
		}),
		readProjectSubagentModel: () => ({ provider: "fake", model: "mock" }),
		profileFile: () => join(cwd, "missing"),
		createSubagentTools: () => [visual],
	} as unknown as ForegroundServices);
	const env = () => ({ cwd, agentDir: cwd }) as ChildEnvironment;
	const current = () => ({ manager, nativeCallable, leafId: null, callable: true });
	dispatch.customAgent(
		env,
		generation,
		{} as ModelRuntime,
		() => {
			throw new Error("ambient issuer");
		},
		current,
		() => undefined,
		true,
	);
	dispatch.wrap(visual as unknown as ToolDef, env, undefined, current);
	const hooks: DetachedHooks = {
		authorize: async () => ({}) as Awaited<ReturnType<DetachedHooks["authorize"]>>,
		filter: async (_role, _id, _input, result) => result,
	};
	const tools = new TaskTools({
		manager,
		dispatch,
		hooks,
		currentRun: () => undefined,
		canDeliver: () => false,
		callableNative: (role) => nativeCallable.has(role),
	});
	const progress = vi.fn();
	const run = (jobs: ManualJob[], factory = issue) => tools.runManualGroup(jobs, controller.signal, factory, progress);
	return { manager, controller, nativeCallable, hooks, worker, visual, ceilings, run, progress, tools };
}

it("preflights the whole group and rejects stale, altered or inherited authority", async () => {
	const { run, nativeCallable, manager, hooks } = fixture();
	const authorize = vi.spyOn(hooks, "authorize");
	for (const jobs of [
		[],
		Array<ManualJob>(17).fill(read),
		[read, { ...read, agent: "global:missing" }],
		[read, { ...critic, references: [] }],
		[read, { ...read, contextMode: "selected" }],
		[read, { agent: "global:writer", task: "write", outputPath: "out" }],
	]) {
		await expect(run(jobs)).rejects.toThrow();
	}
	await expect(run([read], (id, job) => issue(id, { ...job, task: "changed" }))).rejects.toThrow();
	await expect(run([read], (id, job) => issue(`${id}-wrong`, job))).rejects.toThrow();
	await expect(
		run([read], (id, job) => {
			const grant = issue(id, job);
			return { ...grant, issue: { ...grant.issue, permissions: { direct: true, nativeCallable: [] } } };
		}),
	).rejects.toThrow();
	nativeCallable.delete("visual-critic");
	await expect(run([read, critic])).rejects.toThrow();
	expect(authorize).not.toHaveBeenCalled();
	expect(manager.list()).toEqual([]);
});

it("orders independent outcomes, restricts the custom ceiling and leaves delivery alone", async () => {
	const { run, manager, worker, ceilings, progress, tools } = fixture();
	const ticket = manager.reserve(
		{
			owner: manager.owner,
			runId: "model",
			turnId: "turn",
			callId: "call",
			role: "sidetask",
			cwd,
			model: "fixture",
			thinking: "off",
			title: "separate",
			recheck() {},
			execute: async () => ({ state: "completed", value: "outstanding" }),
		},
		true,
	);
	ticket.commit();
	await manager.wait([ticket.id], "all", 5000);
	const result = await run(["error", "open", "blocked", "long", "literal"].map((task) => ({ ...read, task })));
	expect(result.map((item) => item.state)).toEqual(["failed", "blocked", "blocked", "failed", "completed"]);
	expect(result[0].text).toBe("");
	expect(result[1].report).toMatchObject({ unresolved: ["missing"] });
	expect(result[3].reason).toBe("report_truncated");
	expect(result[4].text).toContain("literal");
	expect(worker.mock.calls[4][0].prompt).toBe('{"task":"literal","contextMode":"explicit"}');
	expect(ceilings).toEqual(Array(5).fill(["custom_agent", "read"]));
	expect(
		new Set(
			manager
				.list()
				.filter((task) => !task.detached)
				.map((task) => task.callId),
		).size,
	).toBe(5);
	expect(manager.status(ticket.id)).toMatchObject({ required: true, acknowledged: false });
	for (const item of result) {
		expect(manager.status(item.id)).toMatchObject({ state: item.state, detached: false });
		expect(item.durationMs).toBeGreaterThanOrEqual(0);
	}
	expect(progress).toHaveBeenCalled();
	expect(tools.acknowledgmentCount).toBe(0);
	expect(manager.busy).toBe(false);
});

it("claims workspace for shell and writes, shared cargo and precise output for readers", async () => {
	const { manager, run } = fixture();
	const group = vi.spyOn(manager, "foregroundGroup");
	await run([
		{ ...read, agent: "global:shell", cargoGpu: false },
		{ ...read, agent: "global:writer" },
		{ ...read, cargoGpu: true, outputPath: "out" },
	]);
	expect(group.mock.calls[0][0].map((req) => req.resources)).toEqual([
		{ cargoGpu: true, writes: "workspace" },
		{ writes: "workspace" },
		{ cargoGpu: true, writes: ["out"] },
	]);
});

it("refuses hook rewrites and does not trust a replaced report", async () => {
	const { hooks, worker, run, visual } = fixture();
	const original = hooks.authorize;
	hooks.authorize = async (...args) => {
		if (args[0] === "custom_agent") Object.assign(args[2], { task: "changed" });
		return original(...args);
	};
	hooks.filter = async (_role, _id, _input, result) => ({ ...result, structuredContent: { blind: true } });
	const results = await run([read, critic]);
	expect(worker).not.toHaveBeenCalled();
	expect(visual.execute).toHaveBeenCalledOnce();
	expect(results.map((r) => r.reason)).toEqual(["target_changed", "verification_filtered"]);
	expect(results[1].report).toBeUndefined();
});

it("rechecks live authority after the hook, independently of a denied sibling", async () => {
	const { hooks, worker, run, nativeCallable } = fixture();
	const original = hooks.authorize;
	hooks.authorize = async (...args) => {
		if (args[0] === "visual-critic") throw new Error("denied");
		nativeCallable.delete("custom_agent");
		return original(...args);
	};
	const results = await run([read, critic]);
	expect(results.map((r) => r.reason)).toEqual(["recheck_failed", "target_denied"]);
	expect(worker).not.toHaveBeenCalled();
});

it("requires an intact blind pass with only owner input", async () => {
	const { run, visual, hooks } = fixture();
	const authorize = vi.spyOn(hooks, "authorize");
	const sample = await visual.execute();
	visual.execute.mockResolvedValueOnce({
		...sample,
		structuredContent: { ...sample.structuredContent, blind: false },
	});
	visual.execute.mockResolvedValueOnce({
		...sample,
		structuredContent: {
			...sample.structuredContent,
			review: { ...sample.structuredContent.review, verdict: "fail" },
		},
	});
	const results = await run([critic, critic, critic]);
	expect(results.map((r) => r.state)).toEqual(["blocked", "blocked", "completed"]);
	expect(authorize.mock.calls.map((call) => call[2])).toEqual([critic, critic, critic]);
});

it("drains an active sibling and settles queued cancellation without leaking exceptions", async () => {
	const { run, worker, controller, manager } = fixture(1);
	const wait = Promise.withResolvers<void>();
	worker.mockImplementationOnce(async () => {
		await wait.promise;
		throw new Error("secret");
	});
	const done = run([read, read]);
	await vi.waitFor(() => expect(worker).toHaveBeenCalledOnce());
	controller.abort();
	expect(manager.busy).toBe(true);
	wait.resolve();
	expect((await done).map((r) => r.state)).toEqual(["cancelled", "cancelled"]);
	expect(manager.busy).toBe(false);
});
