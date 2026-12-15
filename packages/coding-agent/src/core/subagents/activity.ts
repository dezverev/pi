import { resolve } from "node:path";
import { contentText } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "../agent-session.ts";
import { estimateTokens } from "../compaction/index.ts";
import type { AppendUsageHandler, UsageRecord } from "../extensions/index.ts";
import type { SessionEntry } from "../session-manager.ts";
import { resolveToCwd } from "../tools/path-utils.ts";
import { addUsageToTotals, combineUsage, createUsageTotals, getEntryUsage, type UsageTotals } from "../usage-totals.ts";
import type { SubagentProfileName } from "./names.ts";

export interface ChildToolCall {
	id: string;
	name: string;
	args: unknown;
	status: "running" | "done";
	isError: boolean;
}

export interface ChildUsage extends UsageTotals {
	turns: number;
	lastContextTokens: number;
	estimatedInput: number;
	estimatedOutput: number;
}

export interface ChildActivity {
	model?: string;
	toolCalls: ChildToolCall[];
	usage: ChildUsage;
	latestOutputChars: number;
}

/** Pass the child's incurred usage to its immediate parent without adding it to model context. */
export function recordChildUsage(
	entries: SessionEntry[],
	name: SubagentProfileName | "custom_agent",
	appendUsage: AppendUsageHandler,
	managed?: { totals?: UsageTotals; incomplete: boolean },
): void {
	const totals = new Map<string, UsageRecord>();
	for (const entry of entries) {
		const recorded = getEntryUsage(entry);
		if (!recorded) continue;
		if (managed) {
			managed.totals ??= createUsageTotals();
			addUsageToTotals(managed.totals, recorded.usage);
		}
		if (recorded.usage.totalTokens === 0 && recorded.usage.cost.total === 0) continue;
		const { provider, usage } = recorded;
		// Tools and summaries can report usage without identifying a model.
		const origin =
			provider === undefined
				? { provider: "subagent", model: "tools-and-summaries" }
				: { provider, model: recorded.model };
		const note = entry.type === "usage" && entry.kind === "subagent" ? entry.note : name;
		// Each nested receipt is already grouped by its originating worker. Keep siblings independent.
		const child = managed && entry.type === "usage" && entry.kind === "subagent" ? entry.id : undefined;
		const key = JSON.stringify([child, origin.provider, origin.model, note]);
		const previous = totals.get(key);
		if (previous) previous.usage = combineUsage(previous.usage, usage);
		else totals.set(key, { kind: "subagent", ...origin, usage, note });
	}
	for (const record of totals.values()) {
		try {
			appendUsage(record);
		} catch (error) {
			if (!managed) throw error;
			managed.incomplete = true; // May already have committed. Never retry.
		}
	}
}

interface TracedCall {
	name: string;
	phase: "issued" | "running" | "done";
	parent?: string;
	reads: number;
	childId?: string;
}

type TracePolicy = { ledgerTarget: (path: string) => boolean } | { defaultBatching: () => boolean };

/** The caller checks the default scout profile and exact model-disabled builtin executor identity. */
export function scoutTrace(native: (name: string) => boolean, defaultBatching: () => boolean) {
	const { record, verified } = executionTrace(native, { defaultBatching });
	return { record, verified };
}

export function ledgerOnlyTrace(
	cwd: string,
	ledger: { path: string; absolute: string },
	native: (name: string) => boolean,
) {
	// The artifact reader rechecks both spellings; the worker cwd itself may be an alias.
	const targets = new Set([ledger.absolute, resolve(cwd, ledger.path)]);
	return executionTrace(native, { ledgerTarget: (path) => targets.has(resolveToCwd(path, cwd)) });
}

/** Private execution evidence, never reconstructed from mutable or bounded display history. */
function executionTrace(native: (name: string) => boolean, policy: TracePolicy) {
	const calls = new Map<string, TracedCall>();
	const children = new Set<string>();
	let valid = true;
	let wrote = false;
	return {
		record(event: AgentSessionEvent) {
			if (!valid) return;
			if (event.type === "message_end" && event.message.role === "assistant") {
				for (const block of event.message.content) {
					if (block.type !== "toolCall") continue;
					if (!block.id?.trim() || calls.has(block.id)) valid = false;
					calls.set(block.id, { name: block.name, phase: "issued", reads: 0 });
				}
				return;
			}
			if (
				event.type !== "tool_execution_start" &&
				event.type !== "tool_execution_update" &&
				event.type !== "tool_execution_end"
			)
				return;
			const { toolCallId: id, toolName: name, parentToolCallId: parent } = event;
			const read = ["read", "grep", "find", "ls"].includes(name);
			const trusted = name === "codemode" ? "defaultBatching" in policy && policy.defaultBatching() : native(name);
			if (!trusted || !id?.trim()) {
				valid = false;
				return;
			}
			// Nested calls have no assistant issuance. Only a live top-level batch can issue them.
			if (parent !== undefined) {
				const batch = calls.get(parent);
				if (!read || batch?.name !== "codemode" || batch.phase !== "running" || batch.parent !== undefined) {
					valid = false;
					return;
				}
				if (event.type === "tool_execution_start" && !calls.has(id)) {
					calls.set(id, { name, phase: "issued", parent, reads: 0 });
					batch.reads++;
				}
			}
			const call = calls.get(id);
			if (!call || call.name !== name || call.parent !== parent) {
				valid = false;
				return;
			}
			if (event.type === "tool_execution_update") {
				valid = call.phase === "running";
				return;
			}
			if (event.type === "tool_execution_end") {
				valid =
					call.phase === "running" &&
					event.isError === false &&
					event.durationMs !== undefined &&
					Number.isFinite(event.durationMs) &&
					event.durationMs >= 0 &&
					(name !== "codemode" || call.reads > 0) &&
					(name !== "readsubagent" || call.childId !== undefined);
				call.phase = "done";
				return;
			}
			valid = call.phase === "issued";
			call.phase = "running";
			if (read || name === "codemode") return;
			if (!("ledgerTarget" in policy)) {
				valid = false;
				return;
			}
			if (name === "write" || name === "edit") {
				const args: unknown = event.args;
				if (
					!args ||
					typeof args !== "object" ||
					!("path" in args) ||
					typeof args.path !== "string" ||
					!policy.ledgerTarget(args.path)
				)
					valid = false;
				wrote = true;
			} else if (name !== "readsubagent") valid = false;
		},
		/** Called only by the trusted host after successful child verification and cleanup. */
		attestScout(toolCallId: string, childId: string): boolean {
			const call = calls.get(toolCallId);
			if (
				!valid ||
				call?.name !== "readsubagent" ||
				call.phase !== "running" ||
				call.childId !== undefined ||
				!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(childId) ||
				children.has(childId)
			) {
				valid = false;
				return false;
			}
			children.add(childId);
			call.childId = childId;
			return true;
		},
		verified() {
			const evidence = "ledgerTarget" in policy ? wrote : calls.size > 0;
			return valid && evidence && [...calls.values()].every((call) => call.phase === "done");
		},
	};
}

/** Tracks child activity for progress and saved tool details, separately from the model-visible report. */
export function createChildActivity() {
	const calls = new Map<string, ChildToolCall>();
	const usage: ChildUsage = {
		...createUsageTotals(),
		turns: 0,
		lastContextTokens: 0,
		estimatedInput: 0,
		estimatedOutput: 0,
	};
	let model: string | undefined;
	let latestOutputChars = 0;

	return {
		selectModel(reference: string) {
			model = reference;
		},
		record(event: AgentSessionEvent): boolean {
			switch (event.type) {
				case "tool_execution_start":
					calls.set(event.toolCallId, {
						id: event.toolCallId,
						name: event.toolName,
						args: event.args,
						status: "running",
						isError: false,
					});
					return true;
				case "tool_execution_end": {
					const call = calls.get(event.toolCallId);
					if (!call) return false;
					calls.set(event.toolCallId, { ...call, status: "done", isError: event.isError });
					return true;
				}
				case "message_end": {
					const message = event.message;
					if (message.role === "assistant") {
						usage.turns++;
						usage.lastContextTokens = message.usage.totalTokens;
						addUsageToTotals(usage, message.usage);
						usage.estimatedOutput += estimateTokens(message);
						model = `${message.provider}/${message.responseModel ?? message.model}`;
						latestOutputChars = contentText(message.content, "").trim().length;
						return true;
					}
					if (message.role === "user" || message.role === "toolResult")
						usage.estimatedInput += estimateTokens(message);
					if (message.role === "toolResult" && message.usage) addUsageToTotals(usage, message.usage);
					return false;
				}
				case "entry_appended":
					if (event.entry.type === "usage") addUsageToTotals(usage, event.entry.usage);
					return false;
				default:
					return false;
			}
		},
		snapshot(): ChildActivity {
			return { model, toolCalls: [...calls.values()], usage: { ...usage }, latestOutputChars };
		},
	};
}
