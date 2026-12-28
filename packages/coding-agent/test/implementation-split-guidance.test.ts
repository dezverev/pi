import { expect, test } from "vitest";
import type { Assistant } from "../src/core/subagents/detached.ts";
import { splitGuidance } from "../src/core/subagents/implementation-split.ts";
import { SubagentTaskManager, statusSplitGuidance, type TaskRequest } from "../src/core/subagents/task-manager.ts";
import { TaskTools } from "../src/core/subagents/task-tools.ts";
import type { ToolDef } from "../src/core/tools/index.ts";

// #15: clean scope changes are not acceptance or authority to replay an earlier rejection.
test("distinguishes an initial clean split from a split during reviewed retry", () => {
	const initial = splitGuidance("clean_decomposition");
	expect(initial).toContain("not accepted work");
	expect(initial).toContain("Narrowing this assignment is not advancing past it");
	expect(initial).toContain("smaller piece separately in this run without retry metadata");
	const revised = splitGuidance("clean_decomposition", true);
	expect(revised).toContain("requires reviewed retry targeting this task");
	expect(revised).not.toContain("without retry metadata");
	expect(revised).not.toContain("fresh user prompt");
});

// #15: final host evidence must override an earlier clean result in both status and admission.
test.each(["split_approval_required", "split_report_lost", "split_missing_scout_verification"] as const)(
	"distinguishes inspection from approval or report loss after %s",
	async (reason) => {
		const manager = new SubagentTaskManager("session", 0, 1, () => ({ transfer: () => Symbol(), release() {} }));
		const request: TaskRequest<null> = {
			owner: manager.owner,
			turnId: "turn",
			callId: "first",
			runId: "run",
			role: "implementationsubagent",
			model: "selected",
			cwd: "/private",
			title: "split",
			thinking: "low",
			recheck() {},
			async execute(context) {
				await context.child("implementationsubagent", async (worker) => {
					if (reason === "split_missing_scout_verification") await worker.child("readsubagent", async () => {});
					worker.finishChild(false, { incomplete: false }, "completed");
				});
				if (reason === "split_approval_required") context.recordImplementationStop?.({ approval: true });
				return {
					state: "blocked",
					reason: "clean_decomposition",
					reportLost: reason === "split_report_lost" || undefined,
					value: null,
				};
			},
		};
		const job = manager.foreground(request);
		expect((await job.completion).reason).toBe(reason);
		expect(statusSplitGuidance(manager.status(job.id)!)).toBe(splitGuidance(reason));
		const next = () => manager.foreground({ ...request, callId: "next", title: "Narrower piece" });
		if (reason === "split_missing_scout_verification") {
			expect(splitGuidance(reason)).toContain("omit retry");
			await next().completion;
		} else {
			expect(splitGuidance(reason)).toContain("fresh user prompt");
			expect(next).toThrow(`[${reason}] ${splitGuidance(reason)}`);
		}
	},
);

// #15, #19: only native reasons reach task_status, not public result fields.
test.each([
	["split_non_ledger_mutation", "other than the ledger"],
	["split_external_startup", "External startup"],
	["split_invalid_evidence", "Confidence evidence"],
	["split_design_changed", "design changed"],
	["split_ledger_invalid", "cumulative ledger"],
	["split_approval_required", "Ask the user for approval"],
] as const)("explains %s at status and admission", async (reason, cause) => {
	const manager = new SubagentTaskManager("session", 0, 1, () => ({ transfer: () => Symbol(), release() {} }));
	const request: TaskRequest<unknown> = {
		owner: manager.owner,
		turnId: "turn",
		callId: "first",
		runId: "run",
		role: "implementationsubagent",
		model: "selected",
		cwd: "/private",
		title: "private",
		thinking: "low",
		recheck() {},
		async execute(context) {
			if (reason === "split_approval_required") context.recordImplementationStop?.({ approval: true });
			return { state: "blocked", reason, value: { splitReason: "clean_decomposition" } };
		},
	};
	const job = manager.foreground(request);
	await job.completion;
	const ctx = {} as Parameters<ToolDef["execute"]>[4];
	const tools = new TaskTools({
		manager,
		currentRun: () => "run",
		canDeliver: () => true,
		callableNative: () => true,
		hooks: { authorize: async () => ctx, filter: async (_role, _id, _input, result) => result },
		dispatch: {
			reserve() {
				throw new Error("unexpected reservation");
			},
		},
	});
	const key = {};
	const assistantMessage = {} as Assistant;
	const args = { id: job.id };
	const toolCall = { type: "toolCall" as const, name: "task_status", id: "lookup", arguments: args };
	tools.open(key, assistantMessage, toolCall.id);
	tools.issue(key, { assistantMessage, toolCall, args });
	const status = tools.definitions.find((tool) => tool.name === toolCall.name)!;
	const result = await status.execute(toolCall.id, args, undefined, undefined, ctx);
	const guidance = splitGuidance(reason);
	expect(guidance).toContain(cause);
	expect(guidance).toContain("No reviewed retry or evidence-only follow-up");
	expect(result.structuredContent).toMatchObject({ reason, splitGuidance: guidance });
	const next = () => manager.foreground({ ...request, callId: "next", title: "Corrected piece" });
	if (reason === "split_approval_required") {
		expect(guidance).toContain("fresh user prompt");
		expect(next).toThrow(`[${reason}] ${guidance}`);
	} else {
		expect(guidance).not.toContain("fresh user prompt");
		expect(guidance).toMatch(/Inspect.*diff.*ledger.*existing authority.*omit retry/);
		await next().completion;
		expect(manager.status(job.id)).toMatchObject({ state: "blocked", reason });
	}
});
