import type { SettingItem } from "@earendil-works/pi-tui";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { SubagentExecutionChange } from "../../../core/settings-manager.ts";

export type ExecutionStatus = Awaited<ReturnType<AgentSession["subagentExecutionStatus"]>>;

type ExecutionRow = {
	id: string;
	label: string;
	key: Exclude<keyof ExecutionStatus, "message" | "effectiveFlags" | "effectiveMode" | "reloadRequired">;
	values?: string[];
	notice?: string;
	change: (value: string) => SubagentExecutionChange;
};

const rows: ExecutionRow[] = [
	{
		id: "subagent-execution-mode",
		label: "Subagent execution mode",
		key: "mode",
		values: ["legacy", "managed"],
		change: (value) => value as ExecutionStatus["mode"],
	},
	{
		id: "custom-agents",
		label: "Custom agents",
		key: "customAgents",
		values: ["off", "global", "global-and-project"],
		notice:
			"Project agents require a trusted project. Selected tools can read or change files outside the project and run commands with your permissions.",
		change: (value) => ({ customAgents: value as NonNullable<ExecutionStatus["customAgents"]> }),
	},
	{
		id: "use-sidetask",
		label: "Use sidetask",
		key: "sidetask",
		change: (value) => value === "true",
	},
	{
		id: "context-forking",
		label: "Subagent context forking",
		key: "contextForking",
		notice: "Copies potentially sensitive text and costs input tokens.",
		change: (value) => ({ contextForking: value === "true" }),
	},
	{
		id: "background-execution",
		label: "Background subagent tasks",
		key: "backgroundExecution",
		change: (value) => ({ backgroundExecution: value === "true" }),
	},
	{
		id: "max-concurrent-tasks",
		label: "Max concurrent subagent tasks",
		key: "maxConcurrentTasks",
		values: Array.from({ length: 16 }, (_, i) => String(i + 1)),
		notice: "Top-level calls per session.",
		change: Number,
	},
	{
		id: "native-wrap",
		label: "Native session wrap",
		key: "nativeWrap",
		notice:
			"Prefer native /session-wrap over custom roles in a trusted project. Writes project files. Provider calls for notes may cost money; receipts stay local.",
		change: (value) => ({ nativeWrap: value === "true" }),
	},
	{
		id: "wrap-after-verified-tasks",
		label: "Automatic session wrap",
		key: "wrapAfterVerifiedTasks",
		notice:
			"Requires a wrap route and background execution. After verified delivery of required tasks, writes project files without dialogue. Custom roles may incur two provider calls.",
		change: (value) => ({ wrapAfterVerifiedTasks: value === "true" }),
	},
	{
		id: "observe-learning",
		label: "Learning: observe checks",
		key: "observeLearning",
		notice: "Track check results in memory only. No lessons saved by this setting.",
		change: (value) => ({ observeLearning: value === "true" }),
	},
	{
		id: "reflect-after-recheck",
		label: "Learning: reflect after recheck",
		key: "reflectAfterRecheck",
		notice: "Requires Learning: observe checks. Reflect in memory after a successful recheck.",
		change: (value) => ({ reflectAfterRecheck: value === "true" }),
	},
	{
		id: "capture-lessons",
		label: "Learning: capture lessons",
		key: "captureLessons",
		notice:
			"Save lessons for review in .zzpi/learning only after /trust and /learning grant in a saved session. Does not grant consent.",
		change: (value) => ({ captureLessons: value === "true" }),
	},
	{
		id: "recall-lessons",
		label: "Learning: recall lessons",
		key: "recallLessons",
		notice:
			"Send approved matches to a verified account only after /trust, /learning grant and /learning disclose. Costs input tokens.",
		change: (value) => ({ recallLessons: value === "true" }),
	},
];

function describe(row: ExecutionRow, status: ExecutionStatus): string {
	const notice = row.notice ? `${row.notice} ` : "";
	const hint = status.reloadRequired ? "Run /reload to apply." : "Use /reload after changes.";
	if (Object.hasOwn(status.effectiveFlags, row.key)) {
		const flag = status.effectiveFlags[row.key as keyof ExecutionStatus["effectiveFlags"]];
		const effective = status.effectiveMode === "legacy" ? "inactive (legacy)" : flag;
		return `${notice}Requires managed mode. Effective: ${effective}. Saved: ${status[row.key]} (${status.mode}). ${hint}`;
	}
	return `${notice}Effective mode: ${status.effectiveMode}. Saved mode: ${status.mode}. ${hint}`;
}

export function executionSettings(
	initial: ExecutionStatus | undefined,
	save: (change: SubagentExecutionChange) => Promise<ExecutionStatus | undefined>,
	requestRender: () => void,
) {
	const entries = new Map<string, { row: ExecutionRow; item: SettingItem }>();
	if (initial) {
		for (const row of rows) {
			if (initial[row.key] === undefined) continue;
			const item = {
				id: row.id,
				label: row.label,
				values: row.values ?? ["false", "true"],
				currentValue: String(initial[row.key]),
				description: describe(row, initial),
			};
			entries.set(row.id, { row, item });
		}
	}
	let verified = initial;
	let pending = false;
	async function commit(change: SubagentExecutionChange) {
		pending = true;
		try {
			const saved = await save(change);
			if (!saved) return;
			verified = saved;
			for (const { row, item } of entries.values()) {
				item.currentValue = String(saved[row.key]);
				item.description = describe(row, saved);
			}
		} catch {
			// The host reports save errors. Keep displaying the last verified snapshot.
		} finally {
			pending = false;
			requestRender();
		}
	}
	return {
		items: Array.from(entries.values(), ({ item }) => item),
		change(id: string, value: string) {
			const entry = entries.get(id);
			if (!entry || !verified) return false;
			// Undo optimistic cycling even when another row is saving.
			entry.item.currentValue = String(verified[entry.row.key]);
			if (!pending) void commit(entry.row.change(value));
			return true;
		},
	};
}
