import { type Component, type TUI, truncateToWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { AgentSession } from "../../../core/agent-session.ts";
import type { KeybindingsManager } from "../../../core/keybindings.ts";
import type { TaskInspection, TaskSummary } from "../../../core/subagents/task-manager.ts";
import type { Theme } from "../theme/theme.ts";
import { keyDisplayText } from "./keybinding-hints.ts";
import { renderTaskWorker } from "./subagent-tool-renderer.ts";

export function taskText(text: string): string {
	return text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ");
}

function describe(task: TaskSummary): string {
	const workers = task.children.filter((child) => child.parentId === task.id);
	const usage = workers.length ? workers.map((child) => child.progress) : [task.progress];
	const cost = usage.some((p) => p?.cost === undefined)
		? "unknown"
		: `$${usage.reduce((n, p) => n + (p?.cost ?? 0), 0).toFixed(4)}`;
	const calls = task.children.length
		? task.children.reduce((n, c) => n + (c.progress?.calls ?? 0), 0)
		: (task.progress?.calls ?? 0);
	const elapsed = Math.max(0, (task.endedAt ?? Date.now()) - task.createdAt);
	const model = workers.find((c) => c.progress?.model)?.progress?.model ?? task.progress?.model ?? task.model;
	return [
		`${task.role}${task.agent ? ` ${task.agent}` : ""} · ${task.state} · ${task.title}`,
		`${task.id} · ${model} · ${(elapsed / 1000).toFixed(1)}s · ${calls} calls · cost ${cost}`,
	]
		.map(taskText)
		.join("\n");
}

function reportText(session: AgentSession, task: TaskInspection): string {
	if (!task.detached) return "See the foreground tool result or manual command report";
	const result = session.subagentTaskManager?.result(task.id);
	const value = result?.value as { content?: { type: string; text: string }[] } | null;
	const body =
		value?.content
			?.filter((p) => p.type === "text")
			.map((p) => p.text)
			.join("\n") || "No report available";
	const text = [body, ...(result?.evidencePaths ?? [])].join("\n");
	const preview = text.length > 32000 ? `${text.slice(0, 24000)}\n[… report truncated …]\n${text.slice(-8000)}` : text;
	// Plain text only: even sanitized Markdown could generate new terminal links or images.
	return preview.split("\n").map(taskText).join("\n");
}

function action(task: TaskInspection) {
	if (task.endedAt === undefined && task.state !== "draining") return "cancel";
	if (
		(task.role === "implementationsubagent" || task.role === "custom_agent") &&
		(task.state === "failed" || task.state === "cancelled") &&
		task.reportLost &&
		!task.artifactsInspected
	)
		return "recover";
	return undefined;
}

export class TaskBrowser implements Component {
	private readonly session: AgentSession;
	private readonly ui: Pick<TUI, "requestRender" | "terminal">;
	private readonly colors: Theme;
	private readonly keys: KeybindingsManager;
	private readonly close: () => void;
	private timer?: ReturnType<typeof setInterval>;
	private disposed = false;
	private selected?: string;
	private detail?: string;
	private pending?: ReturnType<typeof action>;
	private feedback = "";
	private offset = 0;
	private cached?: { width: number; lines: string[]; active: boolean; next: ReturnType<typeof action> };
	private dirty = false;
	private confirmationVisible = false;
	private unsubscribe?: () => void;

	constructor(
		session: AgentSession,
		ui: Pick<TUI, "requestRender" | "terminal">,
		colors: Theme,
		keys: KeybindingsManager,
		close: () => void,
		id?: string,
	) {
		this.session = session;
		this.ui = ui;
		this.colors = colors;
		this.keys = keys;
		this.close = close;
		this.detail = this.selected = id;
	}

	dispose(): void {
		this.disposed = true;
		clearInterval(this.timer);
		this.unsubscribe?.();
		this.invalidate();
	}

	invalidate(): void {
		this.cached = undefined;
	}

	handleInput(data: string): void {
		if (this.disposed) return;
		const keys = this.keys;
		try {
			if (keys.matches(data, "tui.select.cancel")) {
				if (this.pending) this.pending = undefined;
				else if (this.detail) {
					this.detail = undefined;
					this.feedback = "";
					this.offset = 0;
				} else {
					this.close();
					return;
				}
			} else if (keys.matches(data, "tui.select.confirm")) {
				if (!this.detail) {
					this.detail = this.selected;
					this.offset = 0;
				} else {
					const task = this.session.inspectSubagentTask(this.detail);
					const next = task && action(task);
					if (this.pending && next === this.pending && this.confirmationVisible) {
						this.pending = undefined;
						if (next === "cancel") {
							const result = this.session.cancelSubagentTask(this.detail);
							this.feedback = `Cancellation: ${result.state}`;
						} else {
							this.session.confirmImplementationRecovery(this.detail, {
								failureAcknowledged: true,
								artifactsInspected: true,
							});
							this.feedback = "Inspection confirmed. Start a new user run for recovery; handoff not accepted.";
						}
					} else {
						this.pending = next;
						this.confirmationVisible = false;
					}
				}
			} else if (!this.pending) {
				const page = Math.max(1, this.ui.terminal.rows - 6);
				const step = keys.matches(data, "tui.select.down")
					? 1
					: keys.matches(data, "tui.select.up")
						? -1
						: keys.matches(data, "tui.select.pageDown")
							? page
							: keys.matches(data, "tui.select.pageUp")
								? -page
								: 0;
				if (!step) return;
				if (this.detail) this.offset += step;
				else {
					const tasks = this.session.listSubagentTasks();
					const index = tasks.findIndex((t) => t.id === this.selected);
					this.selected = tasks[Math.max(0, Math.min(tasks.length - 1, index + step))]?.id;
				}
			}
		} catch (error) {
			this.feedback = taskText(String(error));
		}
		if (!this.detail || !this.offset || this.feedback) this.invalidate();
		this.ui.requestRender();
	}

	private content(width: number) {
		const wrap = (text: string) => wrapTextWithAnsi(text, width);
		const tasks = this.session.listSubagentTasks();
		const active = tasks.some((t) => (!this.detail || this.detail === t.id) && t.endedAt === undefined);
		let next: ReturnType<typeof action>;
		const lines: string[] = [];
		if (!this.detail) {
			if (!tasks.some((t) => t.id === this.selected)) this.selected = tasks[0]?.id;
			if (!tasks.length) lines.push(...wrap("No tasks"));
			for (const task of tasks) {
				const selected = task.id === this.selected;
				if (selected) this.offset = lines.length;
				lines.push(...wrap(`${selected ? ">" : " "} ${describe(task)}`));
			}
		} else {
			const task = this.session.inspectSubagentTask(this.detail);
			const summary = tasks.find((t) => t.id === this.detail);
			if (!task || !summary) lines.push(...wrap("Task expired or unavailable"));
			else {
				next = action(task);
				lines.push(...wrap(describe(summary)));
				for (const warning of [
					task.reason,
					task.possiblePartialEdits && "Possible partial edits",
					task.accountingIncomplete && "Accounting incomplete",
					task.omitted && "Activity omitted",
				])
					if (warning) lines.push(...wrap(taskText(warning)));
				if (task.endedAt !== undefined) lines.push(...wrap(reportText(this.session, task)));
				for (const child of task.children) {
					const toolCalls = child.toolCalls.slice(-30);
					const omitted = child.omittedCalls + child.toolCalls.length - toolCalls.length;
					if (omitted) lines.push(...wrap(`${omitted} earlier calls omitted`));
					lines.push(
						...renderTaskWorker(child.label ?? child.role, { ...child, toolCalls }, this.colors).render(width),
					);
				}
			}
		}
		return { width, lines, active, next } as const;
	}

	render(width: number): string[] {
		if (this.disposed || width < 1) return [];
		const rows = Math.max(1, this.ui.terminal.rows - 2);
		const clip = (line: string) => truncateToWidth(line, width, "…");
		try {
			if (!this.timer) {
				this.unsubscribe = this.session.subagentTaskManager?.subscribe(() => {
					this.dirty = true;
				});
				this.timer = setInterval(() => {
					if (this.disposed || (!this.dirty && !this.cached?.active)) return;
					this.dirty = false;
					this.invalidate();
					this.ui.requestRender();
				}, 500);
			}
			if (this.cached?.width !== width) this.cached = this.content(width);
			const { lines, next } = this.cached;
			if (this.pending !== next) this.pending = undefined;
			const confirm = keyDisplayText("tui.select.confirm");
			const back = keyDisplayText("tui.select.cancel");
			const hint = !this.detail ? "inspect" : next;
			const footer =
				this.pending === "recover"
					? "Confirm: I acknowledge failure and inspected the artifacts. Recovery only."
					: this.pending
						? "Confirm cancellation? Edits are not rolled back."
						: this.feedback;
			const bottom = [
				...(footer ? wrapTextWithAnsi(footer, width) : []),
				[
					this.pending ? `${confirm} confirm` : hint && `${confirm} ${hint}`,
					`${back} back`,
					!this.pending &&
						`${keyDisplayText("tui.select.up")}/${keyDisplayText("tui.select.down")} ${this.detail ? "scroll" : "select"}`,
				]
					.filter(Boolean)
					.join(" · "),
			];
			this.confirmationVisible = !!this.pending && rows >= bottom.length + 2;
			if (this.pending && !this.confirmationVisible) return [clip("Enlarge terminal to confirm")];
			const height = Math.max(1, rows - bottom.length - 1);
			this.offset = Math.max(0, Math.min(this.offset, lines.length - height));
			return [
				this.colors.fg(
					"accent",
					`Tasks · ${this.offset + 1}–${Math.min(lines.length, this.offset + height)}/${lines.length}`,
				),
				...lines.slice(this.offset, this.offset + height),
				...bottom,
			]
				.slice(0, rows)
				.map(clip);
		} catch (error) {
			return [clip(taskText(String(error)))];
		}
	}
}
