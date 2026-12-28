import { lstatSync, realpathSync } from "node:fs";
import { basename, dirname, join, parse, resolve } from "node:path";
import { contentText } from "@earendil-works/pi-ai";
import type { AgentSessionEvent } from "../agent-session.ts";
import { estimateTokens } from "../compaction/index.ts";
import type { AppendUsageHandler, UsageRecord } from "../extensions/index.ts";
import type { SessionEntry } from "../session-manager.ts";
import { readCandidates, resolveToCwd } from "../tools/path-utils.ts";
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
	observed?: true;
}

export type LedgerTraceFailure =
	| "unverified_tool"
	| "shell"
	| "non_ledger_mutation"
	| "missing_proof"
	| "failed_call"
	| "missing_scout_verification"
	| "incomplete_events"
	| "missing_ledger_mutation"
	| "external_startup";

type TracePolicy = { ledgerTarget: (path: string) => boolean; observed: boolean } | { defaultBatching: () => boolean };

function sameLedgerFile(path: string, pinned: string, verifyParent = false): boolean {
	try {
		if (verifyParent && realpathSync.native(dirname(pinned)) !== dirname(pinned)) return false;
		// Do not equate Windows alternate streams with the file that owns them.
		if (process.platform === "win32" && path.slice(parse(path).root.length).includes(":")) return false;
		const target = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		// Native write creates the parent before observing the first ledger creation.
		if (!target) return join(realpathSync.native(dirname(path)), basename(path)) === pinned;
		if (!target.isFile() || target.nlink !== 1n) return false;
		if (path === pinned) return true;
		const ledger = lstatSync(pinned, { bigint: true });
		return (
			ledger.isFile() &&
			ledger.nlink === 1n &&
			target.ino !== 0n &&
			target.ino === ledger.ino &&
			target.dev === ledger.dev
		);
	} catch {
		return false;
	}
}

/** Unlike split evidence, this boundary must stay active after shell calls and routine tool errors. */
export function evidenceOnlyGuard(cwd: string, ledger: string, commands: readonly string[]) {
	let violation: string | undefined;
	function deny(reason: string): never {
		const message = `Evidence-only correction denied: ${reason}`;
		violation ??= message;
		throw new Error(message);
	}
	const ledgerOnly = "edit and write may target only the active ledger.";
	const tools = ["read", "grep", "find", "ls", "edit", "write", "bash", "powershell"];
	return {
		tools,
		failure: () => violation,
		beforeTool(name: string, args: unknown, native: (name: string) => boolean) {
			if (!tools.includes(name) || !native(name)) deny("only the assigned native tools are allowed.");
			if (name === "bash" || name === "powershell") {
				if (!commands.includes((args as { command: string }).command))
					deny("shell commands must match an assigned focused validation command verbatim.");
			} else if (name === "write" || name === "edit") {
				// Catch even failed edits and prevent write from creating unrelated directories.
				const { path } = args as { path: string };
				const candidates =
					name === "edit" ? readCandidates(path, cwd) : [{ absolutePath: resolveToCwd(path, cwd) }];
				for (const { absolutePath } of candidates) {
					if (absolutePath === ledger || sameLedgerFile(absolutePath, ledger)) return;
					// An existing sibling takes precedence over a fallback spelling of the ledger.
					if (lstatSync(absolutePath, { throwIfNoEntry: false })) break;
				}
				deny(ledgerOnly);
			}
		},
		// Check the executor's actual destination again, after lookup and queueing, before the write.
		observeMutation(_id: string, _name: "write" | "edit", absolutePath: string) {
			if (!sameLedgerFile(absolutePath, ledger, true)) deny(ledgerOnly);
		},
	};
}

/** The caller checks the default scout profile and exact model-disabled builtin executor identity. */
export function scoutTrace(native: (name: string) => boolean, defaultBatching: () => boolean) {
	const { record, verified } = executionTrace(native, { defaultBatching });
	return { record, verified };
}

export function ledgerOnlyTrace(
	cwd: string,
	ledger: { path: string; absolute: string },
	native: (name: string) => boolean,
	mode: "events" | "observed" = "events",
) {
	// Only event fixtures lack a live executor. Never trust the original cwd alias as mutation proof.
	const targets = new Set([ledger.absolute, resolve(cwd, ledger.path)]);
	return executionTrace(native, {
		observed: mode === "observed",
		ledgerTarget: (path) =>
			mode === "observed" ? sameLedgerFile(path, ledger.absolute) : targets.has(resolveToCwd(path, cwd)),
	});
}

/** Private execution evidence, never reconstructed from mutable or bounded display history. */
function executionTrace(native: (name: string) => boolean, policy: TracePolicy) {
	const calls = new Map<string, TracedCall>();
	const children = new Set<string>();
	let firstFailure: LedgerTraceFailure | undefined;
	let wrote = false;
	function fail(reason: LedgerTraceFailure) {
		firstFailure ??= reason;
	}
	function failure(): LedgerTraceFailure | undefined {
		if (firstFailure) return firstFailure;
		if ([...calls.values()].some((call) => call.phase !== "done")) return "incomplete_events";
		if ("ledgerTarget" in policy) return wrote ? undefined : "missing_ledger_mutation";
		return calls.size ? undefined : "incomplete_events";
	}
	return {
		failure,
		observeMutation(id: string, name: "write" | "edit", absolutePath: string) {
			if (firstFailure) return;
			const call = calls.get(id);
			if (
				!("observed" in policy && policy.observed) ||
				call?.phase !== "running" ||
				call.name !== name ||
				call.observed
			)
				return fail("missing_proof");
			if (!policy.ledgerTarget(absolutePath)) return fail("non_ledger_mutation");
			call.observed = true;
		},
		record(event: AgentSessionEvent) {
			if (firstFailure) return;
			if (event.type === "message_end" && event.message.role === "assistant") {
				for (const block of event.message.content) {
					if (block.type !== "toolCall") continue;
					if (!block.id?.trim() || calls.has(block.id)) return fail("incomplete_events");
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
			if (!trusted) return fail("unverified_tool");
			if (!id?.trim()) return fail("incomplete_events");
			// Nested calls have no assistant issuance. Only a live top-level batch can issue them.
			if (parent !== undefined) {
				const batch = calls.get(parent);
				if (!read || batch?.name !== "codemode" || batch.phase !== "running" || batch.parent !== undefined) {
					return fail("incomplete_events");
				}
				if (event.type === "tool_execution_start" && !calls.has(id)) {
					calls.set(id, { name, phase: "issued", parent, reads: 0 });
					batch.reads++;
				}
			}
			const call = calls.get(id);
			if (!call || call.name !== name || call.parent !== parent) return fail("incomplete_events");
			if (event.type !== "tool_execution_start") {
				if (call.phase !== "running") return fail("incomplete_events");
				if (event.type === "tool_execution_update") return;
				if (event.isError !== false) return fail("failed_call");
				if (
					event.durationMs === undefined ||
					!Number.isFinite(event.durationMs) ||
					event.durationMs < 0 ||
					(name === "codemode" && !call.reads)
				)
					return fail("incomplete_events");
				if (name === "readsubagent" && !call.childId) return fail("missing_scout_verification");
				if ((name === "write" || name === "edit") && "observed" in policy && policy.observed && !call.observed)
					return fail("missing_proof");
				call.phase = "done";
				return;
			}
			if (call.phase !== "issued") return fail("incomplete_events");
			call.phase = "running";
			if (read || name === "codemode") return;
			if (name === "bash" || name === "powershell") return fail("shell");
			if (!("ledgerTarget" in policy)) return fail("unverified_tool");
			if (name === "write" || name === "edit") {
				const args: unknown = event.args;
				if (
					!args ||
					typeof args !== "object" ||
					!("path" in args) ||
					typeof args.path !== "string" ||
					(!policy.observed && !policy.ledgerTarget(args.path))
				)
					return fail("non_ledger_mutation");
				wrote = true;
			} else if (name !== "readsubagent") fail("unverified_tool");
		},
		/** Called only by the trusted host after successful child verification and cleanup. */
		attestScout(toolCallId: string, childId: string): boolean {
			const call = calls.get(toolCallId);
			if (
				firstFailure ||
				call?.name !== "readsubagent" ||
				call.phase !== "running" ||
				call.childId !== undefined ||
				!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(childId) ||
				children.has(childId)
			) {
				fail("missing_scout_verification");
				return false;
			}
			children.add(childId);
			call.childId = childId;
			return true;
		},
		verified() {
			return !failure();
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
