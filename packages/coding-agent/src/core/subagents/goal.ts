import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { type AgentToolCallOutcome, type RunToolCallOptions, runToolCall } from "@earendil-works/pi-agent-core";
import { contentText } from "@earendil-works/pi-ai";
import { Value } from "typebox/value";
import {
	type ContextEditEntry,
	projectContextEntry,
	type SessionEntry,
	type SessionManager,
} from "../session-manager.ts";
import { goalAnalysis } from "./goal-analysis.ts";
import { limitReport } from "./report.ts";
import type { TaskTools } from "./task-tools.ts";

export interface GoalRun {
	signal: AbortSignal;
	checkpoint?: GoalCheckpoint;
}

interface GoalAttempt {
	responseId?: string;
	newToolResults: string[];
	assessment: string;
	nextAction: string;
}

interface GoalCheckpoint {
	leaf: string | null;
	attempts: GoalAttempt[];
	seenResults: Set<string>;
	visibleReports?: Set<string>;
	unchangedRounds: number;
}

type GoalDecision =
	| { status: "done"; message: string }
	| { status: "continue"; message: string; checkpoint: Omit<GoalCheckpoint, "leaf"> }
	| { status: "stalled"; message: string };

const MAX_UNCHANGED_ROUNDS = 2;
export const goalCommand = /^\/goal(?:\s|$)/u;

/** Only the original host notification can signal a terminal decision to print mode. */
export const terminalGoalReviews = new WeakSet<object>();

/** Snapshot the brief once so edits to the document cannot move the finish line. */
export function readGoal(argument: string, cwd: string): string {
	if (!argument.startsWith("@")) return argument;
	const path = argument.slice(1).trim();
	if (!path) throw new Error("Usage: /goal @path/to/design.md");
	const file = resolve(cwd, path);
	const stat = statSync(file);
	if (!stat.isFile() || stat.size > 256 * 1024)
		throw new Error("Goal document must be a text file of at most 256 KiB.");
	const text = readFileSync(file, "utf8").trim();
	if (!text || text.includes("\0")) throw new Error("Goal document must contain text.");
	return `${path}:\n\n${text}`;
}

/** Keep receipts across compaction, but never resurrect the original content of a context-edited entry. */
function goalEvidence(entries: SessionEntry[], edited: Set<string>, visibleText: string, tasks?: GoalTasks) {
	const commands = new Map<string, string[]>();
	const critics = new Set<string>();
	const shellResults: string[] = [];
	const visualReviews: string[] = [];
	const gates: GoalTasks["reports"] = new Map();
	for (const entry of entries) {
		if (entry.type !== "message" || edited.has(entry.id)) continue;
		const message = entry.message;
		if (message.role === "assistant") {
			for (const call of message.content) {
				if (call.type !== "toolCall") continue;
				if (call.name === "visual-critic") critics.add(call.id);
				if (call.name !== "bash" && call.name !== "powershell") continue;
				const command = call.arguments.command;
				if (typeof command !== "string") continue;
				// Share only commands already named in the goal or visible progress. Never copy arbitrary
				// shell arguments or stdout into independent reviewer profiles. Recognize a named step in
				// a simple && chain, but don't guess how quoted or conditional shell code was evaluated.
				const steps = command.split(/\s*&&\s*/u);
				const candidates = steps.every((step) => /^[\w./:-]+(?:[ \t]+[\w./:-]+)*$/u.test(step)) ? steps : [command];
				const cited = candidates.filter((step) => step && visibleText.includes(step));
				if (cited.length) commands.set(call.id, cited);
			}
		} else if (message.role === "toolResult") {
			const cited = commands.get(message.toolCallId);
			if (cited)
				shellResults.push(
					`${message.toolName} call ${message.isError ? "failed" : "succeeded"}; cited command(s): ${limitReport(cited.join(" && "), 512)}`,
				);
			const background = tasks?.reports.get(entry.id);
			if (background) {
				if (gates.has(background.signature)) continue;
				gates.set(background.signature, background);
			}
			const report =
				background?.visual ??
				(message.toolName === "visual-critic" && critics.has(message.toolCallId)
					? contentText(message.content)
					: undefined);
			if (report !== undefined) {
				const index = report.lastIndexOf("\n\nImage inputs:\n");
				visualReviews.push(
					index < 0
						? limitReport(report, 1200)
						: `${limitReport(report.slice(0, index), 1200)}${limitReport(report.slice(index), 2400)}`,
				);
			}
		}
	}
	return {
		recentShellResults: shellResults.slice(-12),
		recentVisualReviews: visualReviews.slice(-3),
		...(gates.size ? { backgroundWorkerGates: [...gates.values()].map((item) => item.gate) } : {}),
	};
}

/** Count fresh tool outcomes, not tool activity, model text, or reviewer calls. Keep raw arguments/output local. */
function newWorkerResults(
	entries: SessionEntry[],
	edited: Set<string>,
	previousResults?: Set<string>,
	tasks?: GoalTasks,
) {
	const calls = new Map<string, string>();
	const seenResults = new Set(previousResults);
	const newToolResults = new Set<string>();
	for (const entry of entries) {
		if (entry.type !== "message" || edited.has(entry.id)) continue;
		const message = entry.message;
		if (message.role === "assistant") {
			for (const call of message.content) {
				if (call.type === "toolCall") calls.set(call.id, JSON.stringify(call.arguments));
			}
		} else if (message.role === "toolResult") {
			const background = tasks?.reports.get(entry.id);
			if (background?.hasReport && !seenResults.has(background.signature)) {
				seenResults.add(background.signature);
				const { role, state, agent, advisory } = background.gate;
				const label = advisory ? `${role}${agent ? ` ${agent}` : ""} (advisory)` : role;
				newToolResults.add(state === "completed" ? label : `${label} (${state})`);
			}
			if (tasks?.controls.has(entry.id) || tasks?.names.has(message.toolName)) continue;
			const args = calls.get(message.toolCallId);
			if (args === undefined) continue;
			const hash = createHash("sha256").update(JSON.stringify([message.toolName, args, message.isError]));
			for (const block of message.content) {
				const data = block.type === "text" ? block.text : block.data;
				hash.update(`${block.type}:${data.length}:`).update(data);
			}
			const signature = hash.digest("hex");
			if (seenResults.has(signature)) continue;
			seenResults.add(signature);
			let label = message.toolName;
			if (label === "custom_agent") {
				// Only the scoped ID from the returned report, never the assignment or activity history.
				const details = message.details;
				const agent = details && typeof details === "object" && "agent" in details && details.agent;
				const scoped = typeof agent === "string" && /^(global|project):[a-z][a-z0-9-]{0,47}$/.test(agent);
				label = `custom_agent${scoped ? ` ${agent}` : ""} (advisory)`;
			}
			newToolResults.add(`${label}${message.isError ? " (failed)" : ""}`);
		}
	}
	return { seenResults, newToolResults: [...newToolResults] };
}

type GoalTasks = ReturnType<TaskTools["goalEvidence"]>;

export async function reviewGoal(
	goal: GoalRun,
	manager: SessionManager,
	priorLeaf: string | null,
	options: RunToolCallOptions,
	taskTools?: TaskTools,
): Promise<GoalDecision> {
	// Only projected text from this goal, never prior conversation, thinking or image data.
	const branch = manager.getBranch();
	const entries = branch.slice(branch.findIndex((entry) => entry.id === priorLeaf) + 1);
	const previous = goal.checkpoint;
	const boundary = entries.findIndex((entry) => entry.id === previous?.leaf) + 1;
	const recent = entries.slice(boundary);
	const priorIds = new Set(entries.slice(0, boundary).map((entry) => entry.id));
	const edits = new Map<string, ContextEditEntry>();
	for (const entry of entries) {
		if (entry.type === "context_edit") edits.set(entry.targetId, entry);
	}
	const edited = new Set(edits.keys());
	const goalEntry = entries.find((entry) => entry.type === "message" && entry.message.role === "user");
	// Keep the submitted brief across compaction, but honor an explicit replacement or removal.
	const instruction = goalEntry ? projectContextEntry(goalEntry, edits.get(goalEntry.id))[0] : undefined;
	const brief = instruction?.role === "user" ? contentText(instruction.content).trim() : "";
	if (!brief) {
		return {
			status: "stalled",
			message: "Goal not verified: the goal instruction is no longer available. Automatic continuation stopped.",
		};
	}
	// Prior assessments can quote evidence. Do not reuse them after a context edit to that history.
	const projection = manager.buildSessionProjection();
	const tasks = taskTools?.goalEvidence(projection);
	const visibleReports = tasks && new Set([...tasks.reports.values()].map((item) => item.signature));
	const removed = previous?.visibleReports && [...previous.visibleReports].some((key) => !visibleReports?.has(key));
	const attempts =
		removed || recent.some((entry) => entry.type === "context_edit" && priorIds.has(entry.targetId))
			? []
			: (previous?.attempts ?? []);
	const responseId = recent.findLast((entry) => entry.type === "message" && entry.message.role === "assistant")?.id;
	const scope = new Set(entries.map((entry) => entry.id));
	const terminalCalls = new Set(
		options.assistantMessage.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])),
	);
	const progress: string[] = [];
	const answers = new Map<string, string>();
	const wantedAnswers = new Set([responseId, ...attempts.map((attempt) => attempt.responseId)]);
	let answerSignature: string | undefined;
	let stoppedOnToolError = false;
	for (const entry of projection.entries) {
		const id = entry.sourceEntry.id;
		if (!scope.has(id)) continue;
		for (const message of entry.messages) {
			if (message.role === "toolResult" && terminalCalls.has(message.toolCallId)) {
				stoppedOnToolError ||= message.isError;
				if (message.toolName !== "custom_agent" && !tasks?.controls.has(id) && !tasks?.names.has(message.toolName))
					progress.push(`${message.toolName}: ${contentText(message.content)}`);
			} else if (message.role === "assistant" || message.role === "user") {
				const text = contentText(message.content);
				if (text && id !== goalEntry?.id) progress.push(`${message.role}: ${text}`);
				if (message.role === "assistant" && wantedAnswers.has(id)) {
					// Compare full visible answers across retries without retaining their text after redaction.
					if (id === responseId && text.trim())
						answerSignature = `answer:${createHash("sha256").update(text.trim()).digest("hex")}`;
					answers.set(id, limitReport(text, 3000));
				}
			}
		}
	}
	if (stoppedOnToolError)
		throw new Error(
			"Goal not verified: the worker stopped on a failed or blocked tool. Inspect the result before continuing.",
		);
	const excerpt = limitReport(progress.join("\n\n"), 32000);
	const { seenResults, newToolResults } = newWorkerResults(recent, edited, previous?.seenResults, tasks);
	const hasNewAnswer = answerSignature !== undefined && !seenResults.has(answerSignature);
	if (answerSignature) seenResults.add(answerSignature);
	const task = JSON.stringify({
		goal: brief,
		progress: excerpt,
		latestWorkerResponse: responseId ? (answers.get(responseId) ?? "") : "",
		newWorkerToolResults: newToolResults,
		recentAttempts: attempts.map(({ responseId, ...attempt }) => ({
			...attempt,
			worker: responseId ? answers.get(responseId) : undefined,
		})),
		...goalEvidence(entries, edited, `${brief}\n${excerpt}`, tasks),
	});
	const outcome = await runToolCall(
		{ type: "toolCall", id: `goal-${crypto.randomUUID()}`, name: "goalanalyzer", arguments: { task } },
		options,
	);
	const decision = evaluateGoalReview(outcome, previous, attempts, {
		responseId,
		seenResults,
		newToolResults,
		hasNewAnswer,
	});
	if (decision.status === "continue") decision.checkpoint.visibleReports = visibleReports;
	return decision;
}

function evaluateGoalReview(
	{ result, isError }: AgentToolCallOutcome,
	previous: GoalCheckpoint | undefined,
	attempts: GoalAttempt[],
	current: Pick<GoalCheckpoint, "seenResults"> &
		Pick<GoalAttempt, "responseId" | "newToolResults"> & { hasNewAnswer: boolean },
): GoalDecision {
	const report = result.structuredContent;
	if (isError || result.isError || !Value.Check(goalAnalysis, report)) {
		throw new Error(
			`Goal not verified: invalid or failed goal analysis. ${limitReport(contentText(result.content), 1500)}`,
		);
	}
	const evidence = limitReport(report.evidence.trim(), 600);
	if (report.verdict === "DONE") return { status: "done", message: evidence };
	if (report.verdict === "BLOCKED") {
		return {
			status: "stalled",
			message: `Goal blocked, not verified: ${evidence} Automatic continuation stopped.`,
		};
	}

	// The initial review is not a retry. Only locally supported progress resets the guard.
	const progressed =
		(report.progress === "answer" && current.hasNewAnswer) ||
		(report.progress === "toolEvidence" && current.newToolResults.length > 0);
	const unchangedRounds = previous && !progressed ? previous.unchangedRounds + 1 : 0;
	const nextAction = report.nextAction && limitReport(report.nextAction.step.trim(), 1200);
	// Compare against the local checkpoint even if the projected history was redacted.
	const repeated =
		report.nextAction?.repeatsEarlierAttempt ||
		(!progressed && previous?.attempts.some((attempt) => attempt.nextAction === nextAction));
	const assessment = `${report.progress}: ${evidence}`;
	const feedback = `${assessment}\n\nUnresolved requirement: ${limitReport(report.gap.trim(), 600)}`;
	if (unchangedRounds >= MAX_UNCHANGED_ROUNDS || !nextAction || repeated) {
		const reason =
			unchangedRounds >= MAX_UNCHANGED_ROUNDS
				? `No material progress across ${unchangedRounds} automatic attempts.`
				: "The analyzer found no useful authorized action to take next.";
		return {
			status: "stalled",
			message: `Goal stalled, not verified: ${reason} Automatic continuation stopped.\n\n${feedback}`,
		};
	}
	return {
		status: "continue",
		message: `Continue toward the original goal, not toward another status report. Do the next action now and verify its effect, within the user's scope and permissions.\n\n${unchangedRounds ? "No material progress in the last attempt. Change tactics; do not repeat it.\n\n" : ""}Next action: ${nextAction}\n\nReview of the last attempt:\n${feedback}\n\nBefore stopping, state the material change and new evidence, or why there was no progress. Do not recheck unchanged evidence, bypass permissions, or pretend unverified work is ready.`,
		checkpoint: {
			seenResults: current.seenResults,
			unchangedRounds,
			attempts: [
				...attempts,
				{ responseId: current.responseId, newToolResults: current.newToolResults, assessment, nextAction },
			].slice(-3),
		},
	};
}
