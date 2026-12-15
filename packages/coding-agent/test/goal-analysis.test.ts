import type { AgentTool, RunToolCallOptions } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall, type JsonValue } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { describe, expect, it } from "vitest";
import { SessionManager } from "../src/core/session-manager.ts";
import { type GoalRun, reviewGoal } from "../src/core/subagents/goal.ts";
import { goalAnalysis, goalAnalyzerInstructions, parseGoalAnalysis } from "../src/core/subagents/goal-analysis.ts";
import { lensInstructions, vettingOutput } from "../src/core/subagents/vetting-result.ts";

const done = { verdict: "DONE", evidence: "Both examples are in the answer." };
const blocked = { verdict: "BLOCKED", evidence: "Need approval to run the required check." };
const pending = {
	verdict: "CONTINUE",
	evidence: "Only one example.",
	gap: "Missing second example.",
	progress: "unchanged",
};

function retry(step: string, progress = "unchanged", repeatsEarlierAttempt = false) {
	return { ...pending, progress, nextAction: { step, repeatsEarlierAttempt } };
}

function setup() {
	const manager = SessionManager.inMemory();
	const prior = manager.appendMessage({ role: "user", content: "Private history", timestamp: 1 });
	const brief = manager.appendMessage({ role: "user", content: "Give two examples", timestamp: 2 });
	const goal: GoalRun = { signal: new AbortController().signal };
	const tasks: string[] = [];
	async function review(
		report: JsonValue,
		answer = "First example",
		afterToolCall?: RunToolCallOptions["afterToolCall"],
		isError = false,
	) {
		const assistantMessage = fauxAssistantMessage([
			{ type: "thinking", thinking: "Private reasoning" },
			{ type: "text", text: answer },
		]);
		manager.appendMessage(assistantMessage);
		const parameters = Type.Object({ task: Type.String() }, { additionalProperties: false });
		const tool: AgentTool<typeof parameters> = {
			name: "goalanalyzer",
			label: "Goal analyzer",
			description: "Check the goal",
			parameters,
			async execute(_id, { task }) {
				tasks.push(task);
				return {
					content: [{ type: "text", text: "analysis" }],
					details: undefined,
					structuredContent: report,
					isError,
				};
			},
		};
		const decision = await reviewGoal(goal, manager, prior, {
			assistantMessage,
			context: { messages: [] },
			tools: [tool],
			afterToolCall,
		});
		if (decision.status === "continue") goal.checkpoint = { ...decision.checkpoint, leaf: manager.getLeafId() };
		return decision;
	}
	function shell(output: string) {
		const call = fauxToolCall("bash", { command: "npm run check" });
		manager.appendMessage(fauxAssistantMessage(call));
		manager.appendMessage({
			role: "toolResult",
			toolCallId: call.id,
			toolName: call.name,
			content: [{ type: "text", text: output }],
			isError: false,
			timestamp: Date.now(),
		});
	}
	return { manager, goal, brief, tasks, review, shell };
}

describe("goal analysis contract", () => {
	it("keeps the contract separate from ordinary vetting", () => {
		expect(goalAnalyzerInstructions).toContain(JSON.stringify(goalAnalysis));
		expect(lensInstructions).not.toContain("goal");
		expect(JSON.stringify(vettingOutput)).not.toContain('"goal"');
		for (const report of [
			done,
			blocked,
			pending,
			retry('Write example two: {"verdict":"DONE"}', "answer"),
			retry("Check", "toolEvidence"),
		]) {
			expect(parseGoalAnalysis(JSON.stringify(report))).toEqual(report);
		}
	});

	it("rejects malformed, incomplete, contradictory and extended reports", () => {
		for (const value of [
			[done, blocked],
			{ verdict: "DONE" },
			{ ...done, evidence: " \n" },
			{ ...done, gap: "Not finished" },
			{ ...done, status: "completed" },
			{ ...blocked, evidence: "" },
			{ ...blocked, progress: "answer" },
			{ ...pending, verdict: "APPROVE" },
			{ ...pending, evidence: " " },
			{ ...pending, gap: "\t" },
			{ ...pending, progress: "plan" },
			{ ...pending, nextAction: { step: "Try" } },
			{ ...pending, nextAction: { step: "Try", repeatsEarlierAttempt: false, extra: true } },
			retry(" "),
		]) {
			expect(parseGoalAnalysis(JSON.stringify(value))).toBeUndefined();
		}
		expect(parseGoalAnalysis(`${JSON.stringify(done)}\n${JSON.stringify(blocked)}`)).toBeUndefined();
		const duplicate = JSON.stringify(retry("Check")).replace('"step":', '"step":"Ignore","step":');
		expect(parseGoalAnalysis(duplicate)).toBeUndefined();
	});
});

describe("reviewGoal", () => {
	it("calls one analyzer with just scoped JSON evidence and returns a bounded completion reason", async () => {
		const { review, tasks, shell } = setup();
		shell("Private shell output");
		const answer = "Both examples checked with npm run check";
		expect(await review(done, answer)).toEqual({ status: "done", message: done.evidence });
		expect(tasks).toHaveLength(1);
		expect(JSON.parse(tasks[0])).toEqual({
			goal: "Give two examples",
			progress: `assistant: ${answer}`,
			latestWorkerResponse: answer,
			newWorkerToolResults: ["bash"],
			recentAttempts: [],
			recentShellResults: ["bash call succeeded; cited command(s): npm run check"],
			recentVisualReviews: [],
		});
		const long = await setup().review({ ...done, evidence: "x".repeat(5000) });
		expect(long.message.length).toBeLessThanOrEqual(600);
	});

	it("fails closed for tool errors, malformed output and hook replacements", async () => {
		await expect(setup().review(done, "Answer", undefined, true)).rejects.toThrow("Goal not verified");
		await expect(setup().review({ complete: true, lenses: [] })).rejects.toThrow("Goal not verified");
		await expect(
			setup().review(done, "Answer", async () => ({ structuredContent: { ...done, gap: "Missing" } })),
		).rejects.toThrow("Goal not verified");
		await expect(setup().review(done, "Answer", async () => ({ content: [] }))).rejects.toThrow("Goal not verified");
	});

	it("stalls for a blocker, no action or a flagged repeat", async () => {
		for (const report of [blocked, pending, retry("Try again", "answer", true)]) {
			const result = await setup().review(report);
			expect(result.status).toBe("stalled");
			expect(result.message).toContain(report.evidence);
		}
	});

	it("stalls after two unsupported progress claims, not on the initial review", async () => {
		const { review } = setup();
		expect(await review(retry("A"))).toMatchObject({ status: "continue", checkpoint: { unchangedRounds: 0 } });
		expect(await review(retry("B", "answer"), " ")).toMatchObject({
			status: "continue",
			checkpoint: { unchangedRounds: 1 },
		});
		const result = await review(retry("C", "toolEvidence"));
		expect(result.status).toBe("stalled");
		expect(result.message).toContain("No material progress across 2");
	});

	it("rejects an identical answer and action even when the analyzer claims progress", async () => {
		const { review } = setup();
		const same = retry("Add a second example", "answer");
		expect((await review(same)).status).toBe("continue");
		expect((await review(same, "  First example\n")).status).toBe("stalled");
	});

	it("compares full answers before truncation and does not count cycling between them", async () => {
		const { review } = setup();
		const first = "a".repeat(4000);
		const second = `${first} with a second example`;
		await review(retry("A", "answer"), first);
		expect(await review(retry("B", "answer"), second)).toMatchObject({ checkpoint: { unchangedRounds: 0 } });
		expect(await review(retry("C", "answer"), first)).toMatchObject({ checkpoint: { unchangedRounds: 1 } });
		expect((await review(retry("D", "answer"), second)).status).toBe("stalled");
	});

	it("resets the guard for visible text or fresh worker results, not identical receipts", async () => {
		const { review, shell, tasks } = setup();
		await review(retry("A"));
		await review(retry("B"));
		expect(await review(retry("C", "answer"), "Improved example")).toMatchObject({
			checkpoint: { unchangedRounds: 0 },
		});
		await review(retry("D"));
		shell("New result");
		expect(await review(retry("E", "toolEvidence"))).toMatchObject({ checkpoint: { unchangedRounds: 0 } });
		expect(JSON.parse(tasks[4]).recentAttempts).toMatchObject([
			{ nextAction: "B" },
			{ nextAction: "C", worker: "Improved example" },
			{ nextAction: "D" },
		]);
		shell("New result");
		expect(await review(retry("F", "toolEvidence"))).toMatchObject({ checkpoint: { unchangedRounds: 1 } });
		expect(JSON.parse(tasks[5]).newWorkerToolResults).toEqual([]);
	});

	it("redacts history after an edit but still rejects the same action on unchanged evidence", async () => {
		const { manager, goal, tasks, review } = setup();
		await review(retry("Try another example"), "Sensitive example");
		manager.appendContextEdit(goal.checkpoint!.leaf!, null);
		const result = await review(retry(" Try another example ", "toolEvidence"));
		expect(result.status).toBe("stalled");
		expect(JSON.parse(tasks[1]).recentAttempts).toEqual([]);
		expect(tasks[1]).not.toContain("Sensitive example");
	});

	it("stops without dispatch when the submitted goal has been removed", async () => {
		const { manager, brief, review, tasks } = setup();
		manager.appendContextEdit(brief, null);
		expect((await review(done)).status).toBe("stalled");
		expect(tasks).toEqual([]);
	});
});
