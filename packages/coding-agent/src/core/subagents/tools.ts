import type { AgentToolResult } from "@earendil-works/pi-agent-core";
import { Type } from "typebox";
import { defineTool } from "../extensions/types.ts";
import type { ToolDef } from "../tools/index.ts";
import { type ChildEnvironment, type ChildResult, runChildAgent } from "./child.ts";
import { formatVettingReport, limitReport } from "./report.ts";
import { prepareVisualReview, VISUAL_CRITIC_PROMPT, visualReviewSchema } from "./visual-critic.ts";

const SCOUT_PROMPT = `You are a read-only, non-debug codebase scout. Give a short subsystem map, candidate files, symbol and line anchors, the smallest focused read list, and explicit uncertainty. You may answer focused factual questions about ordinary code, config, and documentation. Do not modify files or make implementation plans, design recommendations, code-review judgments, correctness assessments, or accept/reject decisions.

Refuse debugging, failure diagnosis, regression or flaky-test investigation, incident response, and unexpected-runtime investigation. Do not inspect logs, stack traces, crash reports, core dumps, test failures, traces, profiles, runtime captures or diagnostic screenshots, or scout a debug path or suggest diagnostic evidence. The parent or debugger handles that work directly. Questions about the code, configuration, documentation, or policy of debugging or diagnostic handling are allowed if they are not about diagnosing a concrete problem. Cite repository-relative paths and lines. Avoid whole files and raw tool dumps.`;

const VET_PROMPT = `You are a read-only adversarial reviewer. Independently inspect evidence for the assigned lens. You may use readsubagent for narrow, non-debug factual anchors, but verify the underlying evidence yourself and do not delegate findings, severity, or verdicts. Prioritize material correctness, data-loss, security and regression issues over cosmetic nitpicks; do not compress away material evidence.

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
				"Scout unfamiliar repo areas, plan focused reads, or answer a narrow factual question about ordinary code, config or docs. Not for debugging, diagnosis, review, correctness judgments, or implementation plans.",
			promptSnippet: "Scout unfamiliar code and return cited anchors or a focused non-debug read plan",
			promptGuidelines: [
				"Prefer readsubagent for bounded non-debug discovery. Give the exact question, relevant paths, symbols, and desired output. Read directly when you need exact text, final verification, or correctness evidence.",
				"Never use readsubagent for debugging, regressions, flaky tests, incidents or diagnostic evidence. Keep those reads in the parent or debugger.",
			],
			parameters: Type.Object({
				question: Type.String({ minLength: 1, description: "Non-debug scouting or factual question." }),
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
					(text) => onUpdate?.(textResult(text)),
				);
				return reportResult(run, Math.min(16_000, maxReportChars ?? 16_000));
			},
		}),
		defineTool({
			name: "vettingagents",
			label: "Vetting Agents",
			description:
				"Run three independent adversarial lenses over a high-value doc, plan, implementation, diff or code target: grounding, live-tree feasibility, and consistency/severity.",
			promptSnippet: "Verify a high-value plan or completed change through three independent review lenses",
			promptGuidelines: [
				"Use one full vettingagents pass on a completed milestone and at most one narrow blocker-only follow-up if significant fixes need it. Consider upfront vetting only for genuinely complex plans. Do not run repeated nitpick rounds.",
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
				const lenses = await Promise.all(
					VETTING_LENSES.map(async ({ label, focus }) => ({
						label,
						...(await runChildAgent(
							{
								name: "vettingagents",
								cwd,
								instructions: VET_PROMPT,
								prompt: `Assigned lens: ${label}\n${focus}\n\nVetting task:\n${task}\n\nScope and criteria: ${JSON.stringify(scope)}\n\nReport using Markdown sections: ## Verdict, ## Blockers, ## Major findings, ## Minor findings, ## Verification gaps. Cite file:line and concrete evidence for every finding.`,
							},
							env,
							signal,
							(text) => onUpdate?.(textResult(`${label}: ${text}`)),
						)),
					})),
				);
				const text = formatVettingReport(lenses, Math.min(100_000, maxReportChars ?? 100_000));
				return {
					...textResult(text),
					isError: lenses.some((lens) => lens.status !== "completed"),
					details: { lenses: lenses.map(({ text: _text, ...details }) => details) },
				};
			},
		}),
		defineTool({
			name: "visual-critic",
			label: "Visual Critic",
			description:
				"Independently review rendered captures against positive references using a fresh vision agent. Include only the owner's brief and images, primary view first. For motion include a frame strip. No source, prior scores, logs, or author notes.",
			promptSnippet: "Review captures cold against visual references without exposing the parent conversation",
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
		}),
	];
}

function textResult(text: string) {
	return { content: [{ type: "text" as const, text }], details: undefined };
}

function reportResult({ text, ...details }: ChildResult, limit: number) {
	const output = details.status === "completed" ? text : `${details.status}: ${text}`;
	return {
		...textResult(limitReport(output, limit)),
		isError: details.status !== "completed",
		details,
	} satisfies AgentToolResult<unknown>;
}
