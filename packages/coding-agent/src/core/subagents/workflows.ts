import { lstatSync, opendirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ManualJob, ManualOutcome } from "./manual-group.ts";

export { runNativeWrap, runSessionWrap } from "./session-wrap.ts";

export type WorkflowCommand = "fanout" | "closeout-audit" | "asset-review";
type Assignment = Extract<ManualJob, { agent: string }>;
type Critic = Exclude<ManualJob, Assignment>;
export interface WorkflowPlan {
	readonly command: WorkflowCommand;
	readonly jobs: readonly Assignment[];
	readonly critic?: Critic;
}

type ResolveAgent = (name: string) => string | undefined;
type RunBatch = (jobs: readonly ManualJob[]) => Promise<readonly ManualOutcome[]>;

function hasGlb(cwd: string): boolean {
	const root = join(cwd, "assets");
	const pending = [root];
	let remaining = 4096;
	while (pending.length) {
		const path = pending.pop()!;
		if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
		const dir = opendirSync(path);
		try {
			for (let entry = dir.readSync(); entry; entry = dir.readSync()) {
				if (--remaining < 0) throw new Error("Asset scan limit exceeded; specify --with-assets");
				if (entry.isFile() && /\.glb$/i.test(entry.name)) return true;
				if (entry.isDirectory()) pending.push(join(path, entry.name));
			}
		} finally {
			dir.closeSync();
		}
	}
	return false;
}

function images(cwd: string, list: string): readonly string[] {
	const paths = list.split(",", 13).map((path) => path.trim());
	if (paths.length > 12 || paths.some((path) => !/\.(?:png|jpe?g)$/i.test(path))) {
		throw new Error("Expected 1–12 PNG/JPEG paths per list");
	}
	return Object.freeze(paths.map((path) => resolve(cwd, path)));
}

/** Resolve the entire first batch and seal the independent critic input before dispatch. */
export function planWorkflow(command: WorkflowCommand, args: string, cwd: string, lookup: ResolveAgent): WorkflowPlan {
	if (args.length > 260_000 || args.includes("\0")) throw new Error("Invalid workflow input");
	const input = args.trim();
	const jobs: Assignment[] = [];
	let critic: Critic | undefined;
	function add(name: string, task: string) {
		if (jobs.length >= 16 || !task || task.length > 16_000) {
			throw new Error("Expected 1–16 jobs with nonempty bounded tasks");
		}
		const agent = lookup(name);
		if (!agent || (name.includes(":") && agent !== name)) throw new Error("Workflow agent unavailable");
		const exclusive = name === "perf" || name === "auto";
		jobs.push(
			Object.freeze({
				agent,
				task,
				...(exclusive && { cargoGpu: true }),
				...(command === "asset-review" && { requireReadOnly: true }),
			}),
		);
	}

	const dash = input.search(/(?:^|\s)--(?=\s|$)/);
	const head = dash < 0 ? input : input.slice(0, dash).trimEnd();
	const tail = dash < 0 ? "" : input.slice(input.indexOf("--", dash) + 2).trim();
	switch (command) {
		case "fanout": {
			// A qualified ID's first colon is not the assignment separator.
			const assignment = /^((?:(?:project|global):|(?!(?:project|global):\S))[a-z][a-z0-9-]*)\s*:/;
			if (assignment.test(head)) {
				for (const segment of input.split(";;", 17)) {
					const part = segment.trim();
					const match = assignment.exec(part);
					if (!match) throw new Error("Expected agent: task");
					add(match[1], part.slice(match[0].length).trim());
				}
			} else {
				if (!head || /^,|,\s*,|,$/.test(head)) throw new Error("Expected fanout agent list");
				for (const name of head.split(/[,\s]+/, 17)) {
					add(name, tail || "Run your standard audit/workflow for the current workspace.");
				}
			}
			break;
		}
		case "closeout-audit": {
			const scope = input || "current workspace / branch close-out";
			add("engine", `Run an independent boundary audit and cross-project proposal correlation for: ${scope}`);
			add("perf", `Run a matched performance and budget audit (GPU/CPU/asset/disk as applicable) for: ${scope}`);
			if (/(?:^|\s)--with-assets(?:\s|$)/.test(input) || hasGlb(cwd)) {
				add("asset", `Run numerical GLB bounds, rig, scene and collision preflight across assets/ for: ${scope}`);
			}
			break;
		}
		case "asset-review": {
			const fields = head.split("|", 4).map((field) => field.trim());
			if (fields.length !== 3 || !fields[0] || !tail || tail.length > 3000) {
				throw new Error("Expected asset | captures | positive references -- owner brief");
			}
			critic = Object.freeze({ brief: tail, captures: images(cwd, fields[1]), references: images(cwd, fields[2]) });
			add(
				"asset",
				`Inspect mechanical bounds and budget. Include an actual measurement as a separate evidence item ` +
					`in the format "measurement: width=3 m" (name, finite number, optional unit). ` +
					`Report VERDICT: blocked on defects. Asset: ${fields[0]}`,
			);
			break;
		}
	}
	return Object.freeze({ command, jobs: Object.freeze(jobs), critic });
}

function failure(job: ManualJob, outcome: ManualOutcome, preflight: boolean): string | undefined {
	const { state, report, text } = outcome;
	if (state !== "completed") return state;
	if (!report || !text.trim()) return "unavailable evidence";
	if (!("agent" in job)) {
		if (!("blind" in report) || report.blind !== true) return "not blind";
		return report.review.verdict === "pass" ? undefined : `visual verdict: ${report.review.verdict}`;
	}
	if (!("status" in report) || report.status !== "completed") return "blocked or unavailable advisory";
	if (report.unresolved.length) return "unresolved advisory";
	if (preflight) {
		const measurement =
			/^measurement:\s*[a-z][\w.-]*\s*=\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?)(?:\s+[a-z%][\w²³/%.-]*)?$/i;
		if (!report.evidence.some((item) => Number.isFinite(Number(measurement.exec(item.trim())?.[1]))))
			return "unavailable evidence";
		const fields = [text, report.summary, ...report.findings, ...report.evidence, ...report.recommendations];
		if (fields.some((value) => /\bverdict\s*:\s*blocked\b/i.test(value))) return "blocked verdict";
	}
	return undefined;
}

/** The adapter returns outcomes in admission order, independently of completion order. */
export async function runWorkflow(plan: WorkflowPlan, runBatch: RunBatch): Promise<{ ok: boolean; text: string }> {
	const lines: string[] = [];
	const total = plan.jobs.length + (plan.critic ? 1 : 0);
	let completed = 0;
	async function batch(jobs: readonly ManualJob[]) {
		let outcomes: readonly ManualOutcome[];
		try {
			outcomes = await runBatch(jobs);
		} catch {
			// Admission can fail before IDs exist. Preserve any earlier stage's outcomes.
			outcomes = [];
		}
		for (const [index, job] of jobs.entries()) {
			const name = "agent" in job ? job.agent : "visual-critic";
			const outcome = outcomes[index];
			if (!outcome) {
				lines.push(`${name}: FAILED — batch or outcome unavailable`);
				continue;
			}
			const { id, durationMs, state, report, reason, text } = outcome;
			const issue = failure(job, outcome, plan.command === "asset-review");
			if (!issue) completed++;
			lines.push(`${name} [${id}] ${durationMs}ms — ${state}${issue ? ` (FAILED: ${issue})` : ""}`);
			if (reason) lines.push(`Reason: ${reason}`);
			if (report) {
				const unresolved =
					"status" in report
						? report.unresolved
						: report.review.verdict === "incomplete"
							? report.review.missingEvidence
							: report.review.failedChecks;
				if (unresolved.length) lines.push(`Unresolved: ${unresolved.join("; ")}`);
			}
			// Manual groups have no transcript or detached report. Deliver all authorized evidence.
			if (reason === "report_truncated" && report) lines.push(JSON.stringify(report));
			else if (text) lines.push(text);
		}
	}
	await batch(plan.jobs);
	if (plan.critic) {
		if (completed === plan.jobs.length) await batch([plan.critic]);
		else lines.push("visual-critic: SKIPPED — preflight did not clear");
	}
	const ok = completed === total;
	const label = ok ? "COMPLETE" : "PARTIAL / FAILED";
	return { ok, text: [`/${plan.command}: ${label} — ${completed}/${total} completed`, ...lines].join("\n") };
}
