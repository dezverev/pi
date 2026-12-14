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

/** Private execution evidence, never reconstructed from mutable or bounded display history. */
export function ledgerOnlyTrace(
	cwd: string,
	ledger: { path: string; absolute: string },
	native: (name: string) => boolean,
) {
	// The artifact reader rechecks both spellings; the worker cwd itself may be an alias.
	const targets = new Set([ledger.absolute, resolve(cwd, ledger.path)]);
	const calls = new Map<string, { name: string; phase: "issued" | "running" | "done" }>();
	let valid = true;
	let wrote = false;
	return {
		record(event: AgentSessionEvent) {
			if (!valid) return;
			if (event.type === "message_end" && event.message.role === "assistant") {
				for (const block of event.message.content) {
					if (block.type !== "toolCall") continue;
					if (!block.id || calls.has(block.id)) valid = false;
					calls.set(block.id, { name: block.name, phase: "issued" });
				}
				return;
			}
			if (event.type !== "tool_execution_start" && event.type !== "tool_execution_end") return;
			const call = calls.get(event.toolCallId);
			const name = event.toolName;
			if (!call || call.name !== name || !native(name)) {
				valid = false;
				return;
			}
			if (event.type === "tool_execution_end") {
				valid = call.phase === "running" && event.isError === false && event.durationMs !== undefined;
				call.phase = "done";
				return;
			}
			valid = call.phase === "issued";
			call.phase = "running";
			if (name === "write" || name === "edit") {
				const args: unknown = event.args;
				if (
					!args ||
					typeof args !== "object" ||
					!("path" in args) ||
					typeof args.path !== "string" ||
					!targets.has(resolveToCwd(args.path, cwd))
				)
					valid = false;
				wrote = true;
			} else if (!["read", "grep", "find", "ls"].includes(name)) valid = false;
		},
		verified() {
			return valid && wrote && [...calls.values()].every((call) => call.phase === "done");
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
