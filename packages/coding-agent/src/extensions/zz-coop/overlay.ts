import { type Component, type TUI, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { ExtensionContext, ExtensionUIContext } from "../../core/extensions/types.ts";
import type { Theme } from "../../modes/interactive/theme/theme.ts";
import type { Snapshot } from "./state.ts";

export type CoopOverlayView =
	| { kind: "host"; address: string; snapshot: Snapshot }
	| { kind: "worker"; host: string; online: boolean; task?: string }
	| undefined;

type CustomOptions = NonNullable<Parameters<ExtensionUIContext["custom"]>[1]>;

const COOP_OVERLAY_OPTIONS = {
	overlay: true,
	overlayOptions: {
		anchor: "top-right",
		width: "36%",
		minWidth: 36,
		maxHeight: "90%",
		margin: { top: 1, right: 1, bottom: 1 },
		visible: (termWidth: number, termHeight: number) => termWidth >= 72 && termHeight >= 6,
		nonCapturing: true,
	},
} satisfies CustomOptions;

function normalized(value: string): string {
	return value.replace(/\s+/gu, " ").trim();
}

function activeJobLabel(jobs: Snapshot["jobs"]): string {
	const active = jobs
		.filter((job) => job.status === "queued" || job.status === "running")
		.sort((left, right) => {
			if (left.status !== right.status) return left.status === "running" ? -1 : 1;
			return right.updatedAt - left.updatedAt;
		})[0];
	if (!active) return "Idle";
	return `${active.status === "running" ? "Running" : "Queued"}: ${normalized(active.prompt)}`;
}

/** Render from host receipt times, never worker clocks or heartbeat times. */
export function coopOverlayRows(view: CoopOverlayView): string[] {
	if (!view) return ["No active co-op session."];
	if (view.kind === "worker") {
		return [
			`Host: ${view.host}`,
			`Connection: ${view.online ? "Online" : "Offline"}`,
			...(view.task ? [`Current task:`, normalized(view.task)] : ["Current task: Idle"]),
		];
	}

	const rows = [`Hosting: ${view.address}`];
	if (view.snapshot.members.length === 0) rows.push("No joiners connected.");
	for (const member of view.snapshot.members) {
		const ownJobs = view.snapshot.jobs.filter((job) => job.memberId === member.id);
		rows.push(
			"",
			member.name,
			`  Connection: ${member.online ? "Online" : "Offline"}`,
			`  Active job: ${activeJobLabel(ownJobs)}`,
		);

		const replyTimes = ownJobs
			.filter((job) => job.result !== undefined)
			.map((job) => job.updatedAt)
			.sort((left, right) => right - left)
			.slice(0, 3);
		if (replyTimes.length === 0) {
			rows.push("  No replies yet");
			continue;
		}
		rows.push("  Latest replies (UTC):");
		for (const at of replyTimes) {
			rows.push(`  ${new Date(at).toISOString().slice(0, 19).replace("T", " ")}`);
		}
	}
	return rows;
}

class CoopOverlayComponent implements Component {
	private readonly tui: TUI;
	private readonly theme: Theme;
	private readonly rows: () => string[];
	private readonly onDisposed: () => void;

	constructor(tui: TUI, theme: Theme, rows: () => string[], onDisposed: () => void) {
		this.tui = tui;
		this.theme = theme;
		this.rows = rows;
		this.onDisposed = onDisposed;
	}

	render(width: number): string[] {
		if (width <= 0) return [];
		const plainTitle = "╭─ zz-coop ";
		if (width < visibleWidth(plainTitle) + 2) return [truncateToWidth("zz-coop", width, "")];

		const border = (value: string) => this.theme.fg("borderMuted", value);
		const innerWidth = width - 4;
		const top = border(`${plainTitle}${"─".repeat(width - visibleWidth(plainTitle) - 1)}╮`);
		const body = this.rows().flatMap((row) =>
			wrapTextWithAnsi(row || " ", innerWidth).map(
				(line) => `${border("│")} ${truncateToWidth(line, innerWidth, "…", true)} ${border("│")}`,
			),
		);
		const bottom = border(`╰${"─".repeat(width - 2)}╯`);
		return [top, ...body, bottom];
	}

	invalidate(): void {
		this.tui.requestRender();
	}

	dispose(): void {
		this.onDisposed();
	}
}

type OverlayCreation = {
	rows: string[];
	tui?: TUI;
	done?: () => void;
	doneCalled: boolean;
	disposed: boolean;
	timer?: ReturnType<typeof setInterval>;
};

/** Create an independently toggled, passive right-side status overlay. */
export function createCoopOverlay(view: () => CoopOverlayView) {
	let current: OverlayCreation | undefined;

	const clearTimer = (creation: OverlayCreation) => {
		if (!creation.timer) return;
		clearInterval(creation.timer);
		creation.timer = undefined;
	};

	const complete = (creation: OverlayCreation) => {
		clearTimer(creation);
		if (!creation.done || creation.doneCalled) return;
		creation.doneCalled = true;
		creation.done();
	};

	const release = (creation: OverlayCreation) => {
		clearTimer(creation);
		if (current === creation) current = undefined;
	};

	const disposed = (creation: OverlayCreation) => {
		if (creation.disposed) return;
		creation.disposed = true;
		release(creation);
		queueMicrotask(() => complete(creation));
	};

	const refreshCreation = (creation: OverlayCreation) => {
		if (current !== creation || creation.disposed) return;
		const next = coopOverlayRows(view());
		if (next.length === creation.rows.length && next.every((line, index) => line === creation.rows[index])) return;
		creation.rows = next;
		creation.tui?.requestRender();
	};

	const hide = () => {
		if (!current) return;
		const creation = current;
		release(creation);
		complete(creation);
	};

	const refresh = () => {
		if (current) refreshCreation(current);
	};

	const toggle = (ctx: ExtensionContext) => {
		if (current) {
			hide();
			return;
		}

		const creation: OverlayCreation = {
			rows: coopOverlayRows(view()),
			doneCalled: false,
			disposed: false,
		};
		current = creation;

		try {
			const result = ctx.ui.custom<void>((tui, theme, _keybindings, done) => {
				creation.tui = tui;
				creation.done = done;
				const component = new CoopOverlayComponent(
					tui,
					theme,
					() => creation.rows,
					() => disposed(creation),
				);
				if (current !== creation) {
					complete(creation);
					return component;
				}
				creation.timer = setInterval(() => refreshCreation(creation), 1_000);
				creation.timer.unref?.();
				return component;
			}, COOP_OVERLAY_OPTIONS);
			void Promise.resolve(result).then(
				() => release(creation),
				() => release(creation),
			);
		} catch {
			release(creation);
		}
	};

	return { toggle, hide, refresh };
}
