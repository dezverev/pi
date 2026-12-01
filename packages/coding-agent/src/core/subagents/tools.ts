import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import {
	formatChildProgress,
	renderSubagentCall,
	renderSubagentResult,
	type SubagentDisplayDetails,
} from "../../modes/interactive/components/subagent-tool-renderer.ts";
import { defineTool } from "../extensions/types.ts";
import type { ToolDef } from "../tools/index.ts";
import { type ChildEnvironment, type ChildResult, runChildAgent } from "./child.ts";
import { formatVettingReport, limitReport } from "./report.ts";
import { prepareVisualReview, VISUAL_CRITIC_PROMPT, visualReviewSchema } from "./visual-critic.ts";

const SCOUT_PROMPT = `You are a read-only codebase scout and read planner. Inspect the requested repository-relative paths and nearby supporting files. Answer focused factual questions about ordinary code, config, docs, and how-to material. Start with a short subsystem map or answer, candidate files, symbol/search/line anchors, the smallest exact ranges the parent should read, areas to skip, and explicit uncertainty. Cite repository-relative paths and lines. Keep snippets short; never dump whole files or raw tool output. Ask for a narrower question if the scope is too broad.

Source orientation is allowed at the start of a debugging task. A question about which files define a subsystem or how its normal call path is organized is factual; answer it even if the parent mentions a bug. Refuse requests to diagnose a failure, identify a bug or regression, explain unexpected runtime behavior, investigate a flaky test or incident, or gather root-cause evidence. Do not inspect or suggest diagnostic evidence such as logs, stack traces, crash reports, core dumps, test failures, traces, profiles, runtime captures, or diagnostic screenshots. The parent or debugger must inspect those directly. Questions about the implementation or policy of diagnostic handling are factual unless they ask you to diagnose a concrete problem.

Do not edit or write files, mutate Git or remote state, make implementation plans or design recommendations, review code, assess correctness or type safety, or decide whether code should be accepted.`;

const VET_PROMPT = `You are a read-only adversarial reviewer. Independently inspect evidence for the assigned lens. You may ask readsubagent for narrow factual anchors about ordinary code, but verify the underlying evidence yourself and do not delegate findings, severity, or verdicts. Prioritize material correctness, data-loss, security and regression issues over cosmetic nitpicks; do not compress away material evidence.

Only run read-only commands scoped to explicit paths. Do not write or edit, install dependencies, launch unbounded GUI processes, create toolchains, change config, or mutate Git or PR state. Report unavailable checks as verification gaps. Do not implement fixes.`;

const VETTING_LENSES = [
	{
		label: "Research / grounding",
		focus: "Verify factual claims against supplied artifacts, current APIs, schemas, docs and executable evidence. Find unsupported assertions, stale references, invented capabilities, and test claims not grounded in the workspace.",
	},
	{
		label: "Feasibility against the live tree",
		focus: "Verify that design or implementation works against the actual repository. Check resolved paths, call paths, dependencies, wiring, migrations, error paths and executable verification. Flag environmental assumptions as gaps rather than claims.",
	},
	{
		label: "Consistency / severity",
		focus: "Compare goals, requirements, design, implementation, tests and acceptance criteria. Identify contradictions, missing behavior and invariants that do not hold. Calibrate severity and separate blockers, major findings, minor issues and open questions.",
	},
];

const SCOPE = {
	path: Type.Optional(Type.String({ description: "Single repository-relative path to inspect." })),
	paths: Type.Optional(Type.Array(Type.String(), { description: "Repository-relative paths in order of relevance." })),
	symbols: Type.Optional(Type.Array(Type.String(), { description: "Specific symbols to look up." })),
	searchTerms: Type.Optional(Type.Array(Type.String(), { description: "Focused search terms or patterns." })),
	output: Type.Optional(Type.String({ description: "Desired report shape." })),
	cwd: Type.Optional(
		Type.String({ description: "Optional child working directory, relative to the parent by default." }),
	),
};

export function createSubagentTools(environment: () => ChildEnvironment): ToolDef[] {
	return [
		defineTool({
			name: "readsubagent",
			label: "Read Subagent",
			description:
				"Use first to map unfamiliar code or plan focused reads, including source orientation before debugging. Ask for factual file, symbol, and line anchors, not diagnosis, review, correctness judgments, or implementation plans.",
			promptSnippet: "Get a factual read plan and cited anchors before exploring unfamiliar code",
			promptGuidelines: [
				"Use readsubagent first for initial context in unfamiliar repo areas, including at the start of a debugging task. Before broad parent reads or searches, ask a narrow source question such as 'Which files and symbols own this state and where are the normal update paths?' Request the smallest exact ranges to read next and what can be skipped.",
				"Give readsubagent a bounded question with known paths, symbols, search terms, and the desired output. Ask a narrower follow-up if the answer is vague. Do not read large files in chunks just to learn their layout. Read directly for exact text, quotes, edit ranges, images, correctness checks, or final verification. A one-shot listing or search is fine when it has a clear next action.",
				"Keep diagnosis, bug and regression judgments, flaky-test or incident investigation, diagnostic evidence, edits, and Git mutations with the parent or debugger. Never give readsubagent logs, stack traces, test failure output, or runtime captures. Finding where ordinary code lives is not diagnosing why it failed.",
			],
			parameters: Type.Object({
				question: Type.String({
					minLength: 1,
					description: "A bounded source orientation or factual question, not a diagnosis request.",
				}),
				...SCOPE,
				lineRanges: Type.Optional(
					Type.Array(Type.String({ description: "File and lines, e.g. src/main.ts:10-50." })),
				),
				maxReportChars: Type.Optional(
					Type.Integer({ minimum: 1, description: "Parent-visible report cap (at most 16,000)." }),
				),
			}),
			async execute(_id, { question, cwd, maxReportChars, ...scope }, signal, onUpdate) {
				const run = await runChildAgent(
					{
						name: "readsubagent",
						cwd,
						instructions: SCOUT_PROMPT,
						prompt: `Question:\n${question}\n\nScope and output preferences: ${JSON.stringify(scope)}\n\nGive the shortest useful answer with repository-relative paths and lines; omit raw tool dumps.`,
					},
					environment(),
					signal,
					(activity) => onUpdate?.(textResult(formatChildProgress(activity), { ...activity, status: "running" })),
				);
				return reportResult(run, Math.min(16_000, maxReportChars ?? 16_000));
			},
			renderCall: (args, theme) =>
				renderSubagentCall("readsubagent", pathScope(args, "no path"), args?.question, theme),
			renderResult: (result, options, theme, context) =>
				renderSubagentResult("readsubagent", result, options, theme, context),
		}),
		defineTool({
			name: "vettingagents",
			label: "Vetting Agents",
			description:
				"Run three independent adversarial lenses over a high-value doc, plan, implementation, diff or code target: grounding, live-tree feasibility, and consistency/severity.",
			promptSnippet: "Verify a high-value plan or completed change through three independent review lenses",
			promptGuidelines: [
				"Use vettingagents for adversarial verification of high-value docs, plans, implementation results, diffs, and code review targets before relying on them. Run one full pass on a completed consequential milestone, or on a genuinely complex plan before implementing it. Skip routine edits; do at most one narrow blocker-only follow-up after substantial fixes.",
				"Give vettingagents the artifact paths, claims to verify, relevant symbols or search terms, and known concerns. Use the blockers and major findings to decide what must be fixed before relying on the result. Vetting is read-only: never delegate edits, Git mutations, or implementation to it.",
				"Leave maxReportChars unset by default (100,000 combined) to preserve evidence. Use findings, not the absence of a failed lens's report, when judging readiness.",
				"When a smaller implementation worker missed a subtle logic, visual, or surgical defect, fix it directly in the stronger parent. Re-delegate large mechanical work with explicit evidence and scope.",
			],
			parameters: Type.Object({
				task: Type.String({ minLength: 1, description: "Target and the claims or behavior to verify." }),
				...SCOPE,
				criteria: Type.Optional(
					Type.Array(Type.String({ description: "Acceptance criteria, risks or invariants to verify." })),
				),
				maxReportChars: Type.Optional(
					Type.Integer({ minimum: 1, description: "Combined report cap; omit for the full 100,000 characters." }),
				),
			}),
			async execute(_id, { task, cwd, maxReportChars, ...scope }, signal, onUpdate) {
				const env = environment();
				const progress: NonNullable<SubagentDisplayDetails["lenses"]> = VETTING_LENSES.map(({ label }) => ({
					label,
					status: "running",
				}));
				const lenses = await Promise.all(
					VETTING_LENSES.map(async ({ label, focus }, index) => {
						const run = await runChildAgent(
							{
								name: "vettingagents",
								cwd,
								instructions: VET_PROMPT,
								prompt: `Assigned lens: ${label}\n${focus}\n\nVetting task:\n${task}\n\nScope and criteria: ${JSON.stringify(scope)}\n\nReport using Markdown sections: ## Verdict, ## Blockers, ## Major findings, ## Minor findings, ## Verification gaps. Cite file:line and concrete evidence for every finding.`,
							},
							env,
							signal,
							(activity) => {
								progress[index] = { ...activity, label, status: "running" };
								onUpdate?.(textResult(`${label}: ${formatChildProgress(activity)}`, { lenses: [...progress] }));
							},
						);
						const { text, ...details } = run;
						progress[index] = { ...details, label };
						onUpdate?.(textResult(`${label}: ${run.status.replaceAll("_", " ")}`, { lenses: [...progress] }));
						return { ...details, label, text };
					}),
				);
				const text = formatVettingReport(lenses, Math.min(100_000, maxReportChars ?? 100_000));
				return {
					...textResult(text, { lenses: lenses.map(({ text: _text, ...details }) => details) }),
					isError: lenses.some((lens) => lens.status !== "completed"),
				};
			},
			renderCall: (args, theme) =>
				renderSubagentCall("vettingagents", pathScope(args, "doc/plan"), args?.task, theme),
			renderResult: (result, options, theme, context) =>
				renderSubagentResult("vettingagents", result, options, theme, context),
		}),
		defineTool({
			name: "visual-critic",
			label: "Visual Critic",
			description:
				"Independently review rendered captures against positive references using a fresh vision agent. Include only the owner's brief and images, primary view first. For motion include a frame strip. No source, prior scores, logs, or author notes.",
			promptSnippet: "Review captures cold against visual references without exposing the parent conversation",
			promptGuidelines: [
				"When the project's visual gate requires independent review, capture the real rendered output and call visual-critic before presenting the change as verified. Supply the owner's visual brief, rendered captures with the deliverable first, and positive references. Use the mech rubric for mech or hero 3D assets where the project requires it. Do not send code, logs, past verdicts, or author notes.",
				"A completed visual-critic call is not a visual pass. Check the result against the project's visual gate, including the primary view, the overall score, and fatal defects. Missing evidence or a failed gate is not approval.",
			],
			parameters: visualReviewSchema,
			async execute(_id, params, signal, onUpdate) {
				const env = environment();
				if (env.blockImages) throw new Error("Images are blocked by Pi settings; no visual review was performed.");
				const { prompt, images, evidence } = await prepareVisualReview(params, env.cwd, signal);
				onUpdate?.(textResult(`Visual critic: reviewing ${images.length} images`));
				const run = await runChildAgent(
					{ name: "visual-critic", instructions: VISUAL_CRITIC_PROMPT, prompt, images },
					env,
					signal,
					(activity) => onUpdate?.(textResult(formatChildProgress(activity), { ...activity, status: "running" })),
				);
				const report = reportResult(run, 16_000);
				if (run.status !== "completed") return report;
				const qualification = run.isolated
					? ""
					: "Custom reviewer with additional tools or context; do not count this as a blind review.\n\n";
				return {
					...report,
					content: textResult(
						`${qualification}${report.content[0].text}\n\nImage inputs:\n${evidence.map(({ label, path }) => `- ${label}: ${JSON.stringify(path)}`).join("\n")}`,
					).content,
					details: { ...report.details, images: evidence },
				};
			},
			renderCall: (args, theme) =>
				renderSubagentCall(
					"visual-critic",
					`${args?.captures?.length ?? 0} captures · ${args?.references?.length ?? 0} references`,
					args?.brief,
					theme,
				),
			renderResult: (result, options, theme, context) =>
				renderSubagentResult("visual-critic", result, options, theme, context),
		}),
	];
}

function pathScope(args: { path?: string; paths?: string[] } | undefined, fallback: string): string {
	return args?.path || (args?.paths?.length ? `${args.paths.length} paths` : fallback);
}

function textResult<T = undefined>(text: string, details?: T) {
	return { content: [{ type: "text" as const, text }], details };
}

function reportResult({ text, ...details }: ChildResult, limit: number) {
	const output = details.status === "completed" ? text : `${details.status}: ${text}`;
	return {
		...textResult(limitReport(output, limit)),
		isError: details.status !== "completed",
		details,
	} satisfies AgentToolResult<unknown>;
}
