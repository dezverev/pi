import type { Component } from "@earendil-works/pi-tui";
import type { AgentSession, AgentSessionEvent } from "../../../core/agent-session.ts";
import { describeResponseStop, managedStopGuidance } from "../../../core/response-watchdog.ts";
import { taskText } from "./task-browser.ts";

/** A sibling of the replaceable spinner/idle rows. Never writes session messages. */
export class TaskActivity implements Component {
	private readonly session: () => AgentSession;
	private readonly refresh: (notice?: string) => void;
	private readonly warn: (message: string) => void;
	private owner?: string;
	private timer?: ReturnType<typeof setTimeout>;
	private readonly finished = new Map<string, number>();
	private active = 0;
	private ready = 0;

	constructor(session: () => AgentSession, refresh: (notice?: string) => void, warn: (message: string) => void) {
		this.session = session;
		this.refresh = refresh;
		this.warn = warn;
	}

	private current() {
		const session = this.session();
		if (session.subagentHost !== "interactive") return;
		const config = session.effectiveSubagentExecution;
		if (config.mode === "managed" && config.tasks.backgroundExecution) return session.subagentTaskManager;
		return undefined;
	}

	reset(): void {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.owner = undefined;
		this.finished.clear();
		this.active = this.ready = 0;
	}

	handle(event: AgentSessionEvent): void {
		if (event.type === "task_state" && event.responseStop && !event.detached) {
			const session = this.session();
			if (session.subagentHost === "interactive" && session.subagentTaskManager?.owner.namespace === event.owner)
				this.warn(
					taskText(
						`${event.responseStop.role}: ${describeResponseStop(event.responseStop)} ${managedStopGuidance(event.responseStop.role)}`,
					),
				);
			return;
		}
		const manager = this.current();
		if (!manager) return;
		const owner = manager.owner.namespace;
		if (event.type === "task_state" && (!event.detached || event.owner !== owner)) return;
		if (this.owner !== owner) {
			this.reset();
			this.owner = owner;
		}
		if (event.type === "task_state" && event.responseStop) {
			this.warn(
				taskText(
					`${event.responseStop.role} in task ${event.id}: ${describeResponseStop(event.responseStop)} Open /tasks to inspect or cancel. ${managedStopGuidance(event.responseStop.role)}`,
				),
			);
		}
		if (event.type === "task_run_outcome" && event.implementationBlock)
			this.warn(taskText(`Implementation blocked at launch: ${event.implementationBlock} · /tasks`));
		if (event.type === "task_run_outcome" && event.outcome !== "verified") {
			const reasons = [...event.reasons];
			const stop = event.guardStop;
			if (stop) {
				const controls = stop.operations.map(({ name, count }) => `${name} × ${count}`).join(", ");
				const source = event.outcome === "aborted" ? "system stop followed by abort" : "system stop";
				reasons.splice(
					1,
					0,
					`${source}: ${controls}${stop.truncated ? " (truncated)" : ""}, ${stop.committedLaunchCount} launches committed, ${stop.outstandingRequiredCount} required tasks pending`,
				);
			}
			const reason = reasons.join("; ").slice(0, 512);
			this.warn(taskText(`Task run ${event.outcome}${reason ? `: ${reason}` : ""} · /tasks`));
		}
		if (
			event.type === "task_state" &&
			["completed", "blocked", "failed", "cancelled", "launch_failed"].includes(event.state)
		) {
			this.finished.set(event.state, (this.finished.get(event.state) ?? 0) + 1);
		}
		// Acknowledgment can change ready counts without another worker event.
		if (this.timer) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			if (this.current() !== manager) {
				this.reset();
				return;
			}
			let active = 0;
			let ready = 0;
			for (const task of manager.listForInspection()) {
				if (!task.detached) continue;
				if (task.endedAt === undefined) active++;
				else if (!task.acknowledged) ready++;
			}
			if (!this.finished.size && active === this.active && ready === this.ready) return;
			this.active = active;
			this.ready = ready;
			const summary = [...this.finished].map(([state, count]) => `${count} ${state}`).join(", ");
			this.finished.clear();
			this.refresh(summary ? `Background tasks: ${summary} · /tasks` : undefined);
		}, 150);
	}

	invalidate(): void {}

	render(width: number): string[] {
		if (this.owner && this.current()?.owner.namespace !== this.owner) this.reset();
		if ((!this.active && !this.ready) || width < 1) return [];
		const counts = `${this.active} active · ${this.ready} ready`;
		const line =
			width >= counts.length + 9
				? `/tasks · ${counts}`
				: width >= counts.length
					? counts
					: `${this.active}A ${this.ready}R`.slice(0, width);
		return [line];
	}
}
