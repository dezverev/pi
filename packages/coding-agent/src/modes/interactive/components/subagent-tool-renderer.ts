import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import type { ToolRenderContext, ToolRenderResultOptions } from "../../../core/extensions/types.ts";
import type { ChildActivity, ChildUsage } from "../../../core/subagents/activity.ts";
import type { ChildResult } from "../../../core/subagents/child.ts";
import type { SubagentName } from "../../../core/subagents/names.ts";
import type { RejectedVisualReply } from "../../../core/subagents/visual-result.ts";
import { createUsageTotals } from "../../../core/usage-totals.ts";
import { getMarkdownTheme, type Theme } from "../theme/theme.ts";

type ChildDisplayDetails = Partial<ChildActivity & Pick<ChildResult, "durationMs" | "stopReason">> & {
	status?: ChildResult["status"] | "running" | "blocked";
	reviewStatus?: "incomplete" | "invalid_report";
};

export interface SubagentDisplayDetails extends ChildDisplayDetails {
	lenses?: (ChildDisplayDetails & { label: string })[];
	rejectedReply?: RejectedVisualReply;
}

/** Compact call preview, following the original zz-lib layout. */
export function renderSubagentCall(
	name: SubagentName | "sidetask",
	scope: string,
	task: string | undefined,
	theme: Theme,
): Text {
	const question = task?.replace(/[\s\p{Cc}]+/gu, " ").trim();
	const preview = question && question.length > 120 ? `${question.slice(0, 119)}…` : question;
	return new Text(
		[theme.fg("toolTitle", theme.bold(name)), theme.fg("accent", scope), preview && theme.fg("dim", preview)]
			.filter(Boolean)
			.join(" "),
		0,
		0,
	);
}

/** Report child turns, calls, and output size in live updates. */
export function formatChildProgress(activity: ChildActivity): string {
	const { usage, toolCalls, latestOutputChars } = activity;
	const running = toolCalls.filter(({ status }) => status === "running").map(({ name }) => name);
	return `${usage.turns} turn(s), ${toolCalls.length} tool call(s), ${latestOutputChars} output chars${running.length ? ` · running ${running.join(", ")}` : ""}`;
}

/** Render an activity card from either a live update or saved transcript details. */
export function renderSubagentResult(
	name: SubagentName | "sidetask",
	result: AgentToolResult<SubagentDisplayDetails>,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: Pick<ToolRenderContext, "isError" | "keyHint">,
): Container {
	const card = new Container();
	const details = result.details;
	const status = options.isPartial
		? "running"
		: (details?.reviewStatus ?? details?.status ?? (context.isError ? "failed" : "completed"));
	card.addChild(statusLine(name, status, details, theme));
	const body = result.content
		.flatMap((part) => (part.type === "text" ? [part.text] : []))
		.join("\n")
		.trim();
	if (options.isPartial) {
		if (body) card.addChild(new Text(theme.fg("muted", body), 0, 0));
	} else {
		const report = body || "(no report)";
		const short = !options.expanded && report.length > 4_000;
		const preview = short
			? `${report.slice(0, 2600)}\n\n[… ${report.length - 3880} characters omitted …]\n\n${report.slice(-1280)}`
			: report;
		card.addChild(new Spacer(1));
		card.addChild(new Markdown(preview, 0, 0, getMarkdownTheme()));
		if (short) card.addChild(new Text(context.keyHint("app.tools.expand", `to expand ${name} report`), 0, 0));
		const rejected = details?.rejectedReply;
		if (rejected) {
			const diagnostics = options.expanded
				? `Validation reason: ${JSON.stringify(rejected.reason)}\nRaw reply: ${JSON.stringify(rejected.reply)}`
				: `Critic reply rejected (${context.keyHint("app.tools.expand", "to see why")})`;
			card.addChild(new Spacer(1));
			card.addChild(new Text(theme.fg("dim", diagnostics), 0, 0));
		}
	}
	if (details?.lenses?.length) {
		for (const lens of details.lenses) {
			card.addChild(new Spacer(1));
			card.addChild(statusLine(lens.label, lens.reviewStatus ?? lens.status ?? status, lens, theme));
			addActivity(card, lens, options, theme, context);
		}
		if (!options.isPartial) {
			const total = sumLensUsage(details.lenses);
			if (total) card.addChild(new Text(theme.fg("dim", `tokens (all lenses): ${formatUsage(total)}`), 0, 0));
		}
	} else if (details) {
		addActivity(card, details, options, theme, context);
	}
	return card;
}

/** Local task inspection uses the same expanded history, without synthesizing a tool result. */
export function renderTaskWorker(label: string, details: ChildDisplayDetails, theme: Theme): Container {
	const card = new Container();
	card.addChild(statusLine(label, details.status ?? "running", details, theme));
	addActivity(card, details, { expanded: true, isPartial: details.status === "running" }, theme, {
		keyHint: () => "",
	});
	return card;
}

function statusLine(
	label: string,
	status: NonNullable<ChildDisplayDetails["status"] | ChildDisplayDetails["reviewStatus"]>,
	details: ChildDisplayDetails | undefined,
	theme: Theme,
): Text {
	const indicator =
		status === "completed"
			? theme.fg("success", "✓")
			: status === "running"
				? theme.fg("warning", "⏳")
				: theme.fg(status === "timeout" ? "warning" : "error", "✗");
	const title = theme.fg("toolTitle", theme.bold(label));
	const duration = details?.durationMs;
	const elapsed =
		duration === undefined
			? undefined
			: duration < 1000
				? `${Math.round(duration)}ms`
				: `${(duration / 1000).toFixed(1)}s`;
	const stop = status !== "completed" && details?.stopReason && `stop: ${details.stopReason}`;
	const info = theme.fg(
		"muted",
		[status.replaceAll("_", " "), details?.model, elapsed, stop].filter(Boolean).join(" · "),
	);
	return new Text(`${indicator} ${title} ${info}`, 0, 0);
}

function addActivity(
	card: Container,
	details: ChildDisplayDetails,
	options: ToolRenderResultOptions,
	theme: Theme,
	context: Pick<ToolRenderContext, "keyHint">,
): void {
	const calls = details.toolCalls ?? [];
	if (calls.length > 0) {
		const heading = options.expanded
			? "Stored tool-call history (not included in model-visible response):"
			: `Stored tool-call history: ${calls.length} call${calls.length === 1 ? "" : "s"} (${context.keyHint("app.tools.expand", "to expand")})`;
		card.addChild(new Text(theme.fg("muted", heading), 0, 0));
		if (options.expanded) {
			const lines = calls.slice(0, 30).map((call, index) => {
				const args = JSON.stringify(call.args);
				const preview = args && args.length > 180 ? `${args.slice(0, 180)}…` : args;
				return `- ${index + 1}. ${call.name} (${call.isError ? "failed" : (call.status ?? "done")})${preview ? `: ${preview}` : ""}`;
			});
			if (calls.length > lines.length) lines.push(`- … ${calls.length - lines.length} more tool call(s)`);
			card.addChild(new Text(theme.fg("dim", lines.join("\n")), 0, 0));
		}
	}
	if (details.usage) card.addChild(new Text(theme.fg("dim", `tokens: ${formatUsage(details.usage)}`), 0, 0));
}

function sumLensUsage(lenses: ChildDisplayDetails[]): ChildUsage | undefined {
	const total: ChildUsage = {
		...createUsageTotals(),
		turns: 0,
		lastContextTokens: 0,
		estimatedInput: 0,
		estimatedOutput: 0,
	};
	let hasUsage = false;
	for (const { usage } of lenses) {
		if (!usage) continue;
		hasUsage = true;
		for (const key of [
			"input",
			"output",
			"cacheRead",
			"cacheWrite",
			"cost",
			"turns",
			"estimatedInput",
			"estimatedOutput",
		] as const) {
			total[key] += usage[key];
		}
	}
	return hasUsage ? total : undefined;
}

function formatUsage(usage: ChildUsage): string {
	const count = (n: number) => n.toLocaleString("en-US");
	const reported = [
		usage.input && `input ${count(usage.input)}`,
		usage.output && `output ${count(usage.output)}`,
		usage.cacheRead && `cache read ${count(usage.cacheRead)}`,
		usage.cacheWrite && `cache write ${count(usage.cacheWrite)}`,
		usage.lastContextTokens && `last ctx ${count(usage.lastContextTokens)}`,
		usage.cost && `$${usage.cost.toFixed(4)}`,
	].filter(Boolean);
	const estimated = usage.estimatedInput + usage.estimatedOutput;
	return [
		`${usage.turns} turn${usage.turns === 1 ? "" : "s"}`,
		reported.length ? `reported ${reported.join(", ")}` : "reported tokens unavailable",
		estimated &&
			`captured exchange estimate ~${count(estimated)} (input ~${count(usage.estimatedInput)}, output ~${count(usage.estimatedOutput)})`,
	]
		.filter(Boolean)
		.join("; ");
}
