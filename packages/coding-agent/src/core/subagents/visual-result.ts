import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { readReviewJson, reviewInstructions, reviewText } from "./review-json.ts";

const DEFAULT_PASS_SCORE = 7.5;
const DEFAULT_FATAL_CAP = 6.5;
const FATAL_KIND_PATTERN = /^[a-z0-9][a-z0-9_-]{0,47}$/u;

export interface VisualFatalCapInput {
	kind: string;
	cap: number;
}

export interface VisualRubricInput {
	name?: string;
	instructions?: string;
	passScore?: number;
	primaryPassScore?: number;
	fatalCap?: number;
	fatalCaps?: readonly VisualFatalCapInput[];
	rejectedReferences?: readonly string[];
}

export interface ResolvedVisualRubric {
	name?: string;
	instructions?: string;
	passScore: number;
	primaryPassScore: number;
	fatalCap: number;
	fatalCaps: Readonly<Record<string, number>>;
}

export function resolveVisualRubric(rubric: VisualRubricInput = {}): ResolvedVisualRubric {
	if (rubric.name !== undefined && /\p{Cc}/u.test(rubric.name))
		throw new Error("Visual rubric name must not contain control characters.");
	const name = resolveOptionalText(rubric.name, "name");
	const instructions = resolveOptionalText(rubric.instructions, "instructions");
	const passScore = resolveScore(rubric.passScore, DEFAULT_PASS_SCORE, "passScore");
	const primaryPassScore = resolveScore(rubric.primaryPassScore, passScore, "primaryPassScore");
	const fatalCap = resolveScore(rubric.fatalCap, DEFAULT_FATAL_CAP, "fatalCap");
	const entries = rubric.fatalCaps ?? [];
	if (entries.length > 12) throw new Error("Visual rubric fatalCaps must contain at most 12 entries.");
	const fatalCaps: Record<string, number> = {};
	for (const { kind, cap } of entries) {
		if (!FATAL_KIND_PATTERN.test(kind)) throw new Error(`Invalid visual rubric fatal kind: ${JSON.stringify(kind)}.`);
		if (kind === "other") throw new Error('Visual rubric fatalCaps must not define the reserved kind "other".');
		if (kind in fatalCaps) throw new Error(`Duplicate visual rubric fatal kind: ${JSON.stringify(kind)}.`);
		fatalCaps[kind] = resolveScore(cap, 0, `fatalCaps.${kind}`);
	}
	return {
		...(name ? { name } : {}),
		...(instructions ? { instructions } : {}),
		passScore,
		primaryPassScore,
		fatalCap,
		fatalCaps,
	};
}

function resolveOptionalText(value: string | undefined, field: string): string | undefined {
	if (value === undefined) return undefined;
	const trimmed = value.trim();
	if (!trimmed) throw new Error(`Visual rubric ${field} must not be blank.`);
	return trimmed;
}

function resolveScore(value: number | undefined, fallback: number, field: string): number {
	const score = value ?? fallback;
	if (!Number.isFinite(score) || score < 0 || score > 10)
		throw new Error(`Visual rubric ${field} must be a finite number from 0 to 10.`);
	return roundScore(score);
}

const missing = Type.Array(reviewText, { minItems: 1 });
const incomplete = Type.Object(
	{ verdict: Type.Literal("incomplete"), missingEvidence: missing },
	{ additionalProperties: false },
);

type VisualFatalDefect = { kind: string; region: string; defect: string };
type VisualView = { label: string; score: number; observation: string; fatalDefects: VisualFatalDefect[] };
type CompleteVisualReport = {
	views: VisualView[];
	receipts: { label: string; observation: string }[];
	improvements: string[];
	strengths: string[];
	missingEvidence: string[];
};

function visualViewSchema(rubric: ResolvedVisualRubric) {
	return Type.Object({
		label: reviewText,
		score: Type.Number({ minimum: 0, maximum: 10 }),
		observation: reviewText,
		fatalDefects: Type.Array(
			Type.Object({
				kind: Type.Union([
					Type.Literal("other"),
					...Object.keys(rubric.fatalCaps).map((kind) => Type.Literal(kind)),
				]),
				region: reviewText,
				defect: reviewText,
			}),
		),
	});
}

function visualCompleteSchema(rubric: ResolvedVisualRubric) {
	return Type.Object(
		{
			views: Type.Array(visualViewSchema(rubric)),
			receipts: Type.Array(Type.Object({ label: reviewText, observation: reviewText })),
			improvements: Type.Array(reviewText),
			strengths: Type.Array(reviewText),
			missingEvidence: Type.Array(reviewText),
		},
		{ additionalProperties: false },
	);
}

export function visualAnswerSchema(rubric: ResolvedVisualRubric = resolveVisualRubric()) {
	return Type.Union([incomplete, visualCompleteSchema(rubric)]);
}

export function visualInstructions(rubric: ResolvedVisualRubric = resolveVisualRubric()): string {
	return `${reviewInstructions(visualAnswerSchema(rubric))} If any evidence is unavailable, return only verdict: "incomplete" and missingEvidence. Otherwise set missingEvidence to [] and give one labeled view per candidate and one distinctive receipt per positive reference and rejected reference that is attached. Copy each attachment label as given; put any descriptive title in the observation, not the label. Give a one-line visual read for each candidate. Cite the candidate, screen region and (on a strip) frame number for each defect or improvement. Rank the 3–5 most important improvements and name 2–4 concrete strengths where supported by the pixels. Do not invent findings to fill a quota. Pi computes all caps, the mean and the verdict.`;
}

const outputView = Type.Object({
	label: reviewText,
	score: Type.Number({ minimum: 0, maximum: 10 }),
	observation: reviewText,
	fatalDefects: Type.Array(Type.Object({ kind: Type.String(), region: reviewText, defect: reviewText })),
});
const outputObservations = {
	views: Type.Array(outputView),
	receipts: Type.Array(Type.Object({ label: reviewText, observation: reviewText })),
	improvements: Type.Array(reviewText),
	strengths: Type.Array(reviewText),
};
const visualVerdict = Type.Union([
	incomplete,
	Type.Object(
		{
			...outputObservations,
			verdict: Type.Union([Type.Literal("pass"), Type.Literal("fail")]),
			mean: Type.Number(),
			primary: Type.Number(),
			fatalCount: Type.Integer(),
			failedChecks: Type.Array(reviewText),
			passScore: Type.Number({ minimum: 0, maximum: 10 }),
			primaryPassScore: Type.Number({ minimum: 0, maximum: 10 }),
			rubricName: Type.Optional(reviewText),
		},
		{ additionalProperties: false },
	),
]);

export const visualOutput = Type.Object({
	blind: Type.Boolean(),
	images: Type.Array(Type.Object({ label: reviewText, path: reviewText })),
	review: visualVerdict,
});
type Verdict = Static<typeof visualVerdict>;
type Incomplete = Static<typeof incomplete>;

export interface RejectedVisualReply {
	reply: string;
	reason: string;
}

export function incompleteVisual(...missingEvidence: string[]): Incomplete {
	return { verdict: "incomplete", missingEvidence };
}

export function evaluateVisual(
	text: string,
	evidence: readonly { label: string }[],
	input: VisualRubricInput | ResolvedVisualRubric = {},
): { review: Verdict; rejectedReply?: RejectedVisualReply } {
	const rubric = isResolvedVisualRubric(input) ? input : resolveVisualRubric(input);
	let value: unknown;
	try {
		value = readReviewJson(text);
	} catch (error) {
		return {
			review: incompleteVisual("Invalid review JSON."),
			rejectedReply: { reply: text, reason: String(error) },
		};
	}
	const review = scoreVisual(value, evidence, rubric);
	return review.verdict === "incomplete"
		? { review, rejectedReply: { reply: text, reason: review.missingEvidence.join("; ") } }
		: { review };
}

function scoreVisual(report: unknown, evidence: readonly { label: string }[], rubric: ResolvedVisualRubric): Verdict {
	if (report !== null && typeof report === "object" && "verdict" in report && report.verdict === "incomplete") {
		if (!Value.Check(incomplete, report))
			return incompleteVisual(...Value.Errors(incomplete, report).map(formatSchemaError));
		return incompleteVisual(...report.missingEvidence);
	}
	const schema = visualCompleteSchema(rubric);
	if (!Value.Check(schema, report)) return incompleteVisual(...Value.Errors(schema, report).map(formatSchemaError));
	const complete = report as CompleteVisualReport;
	if (complete.missingEvidence.length) return incompleteVisual(...complete.missingEvidence);
	const candidates = evidence.filter((e) => e.label.startsWith("Candidate "));
	if (!candidates.length) return incompleteVisual("No candidate images.");
	const views = matchImageLabels(complete.views, candidates, "assessment");
	if ("verdict" in views) return views;
	const receipts = matchImageLabels(
		complete.receipts,
		evidence.filter((e) => !e.label.startsWith("Candidate ")),
		"receipt",
	);
	if ("verdict" in receipts) return receipts;
	const scored = views.map((view) => {
		let score = view.score;
		for (const { kind } of view.fatalDefects) score = Math.min(score, rubric.fatalCaps[kind] ?? rubric.fatalCap);
		return { ...view, score };
	});
	const mean = roundScore(scored.reduce((sum, view) => sum + view.score, 0) / scored.length);
	const primary = scored[0].score;
	const fatalCount = scored.reduce((sum, view) => sum + view.fatalDefects.length, 0);
	const failedChecks: string[] = [];
	if (mean < rubric.passScore) failedChecks.push(`Mean below ${formatScore(rubric.passScore)}.`);
	if (primary < rubric.primaryPassScore) failedChecks.push(`Primary below ${formatScore(rubric.primaryPassScore)}.`);
	if (fatalCount) failedChecks.push("Fatal defects present.");
	return {
		verdict: failedChecks.length ? "fail" : "pass",
		failedChecks,
		views: scored,
		receipts,
		improvements: complete.improvements,
		strengths: complete.strengths,
		mean,
		primary,
		fatalCount,
		passScore: rubric.passScore,
		primaryPassScore: rubric.primaryPassScore,
		...(rubric.name ? { rubricName: rubric.name } : {}),
	};
}

function formatSchemaError(error: { instancePath: string; message: string }): string {
	return `${error.instancePath || "/"}: ${error.message}`;
}

function matchImageLabels<T extends { label: string }>(
	entries: readonly T[],
	expected: readonly { label: string }[],
	kind: "assessment" | "receipt",
): T[] | Incomplete {
	const byLabel = new Map<string, T>();
	for (const entry of entries) {
		const label = entry.label.trim().split(/\s+[-–—]\s+/u, 1)[0];
		if (!expected.some((image) => image.label === label))
			return incompleteVisual(`Unexpected ${kind} label: ${JSON.stringify(entry.label)}.`);
		if (byLabel.has(label)) return incompleteVisual(`Duplicate ${kind} for ${label}.`);
		byLabel.set(label, { ...entry, label });
	}
	const missing = expected.filter(({ label }) => !byLabel.has(label));
	if (missing.length) return incompleteVisual(...missing.map(({ label }) => `Missing ${kind} for ${label}.`));
	return expected.map(({ label }) => byLabel.get(label)!);
}

export function formatScore(score: number): string {
	return String(roundScore(score));
}

function roundScore(score: number): number {
	return Number(score.toFixed(10));
}

function isResolvedVisualRubric(value: VisualRubricInput | ResolvedVisualRubric): value is ResolvedVisualRubric {
	return (
		"passScore" in value &&
		value.passScore !== undefined &&
		"primaryPassScore" in value &&
		value.primaryPassScore !== undefined &&
		"fatalCap" in value &&
		value.fatalCap !== undefined &&
		value.fatalCaps !== undefined &&
		!Array.isArray(value.fatalCaps)
	);
}

export function renderVisual(review: Verdict): string {
	if (review.verdict === "incomplete") return `INCOMPLETE: ${review.missingEvidence.join("; ")}`;
	const name = review.rubricName ? ` (${review.rubricName})` : "";
	const thresholds =
		review.passScore === review.primaryPassScore
			? `mean ${review.mean.toFixed(2)} / 10 (pass >= ${formatScore(review.passScore)}) · primary ${formatScore(review.primary)}`
			: `mean ${review.mean.toFixed(2)} / 10 (pass >= ${formatScore(review.passScore)}) · primary ${formatScore(review.primary)} (pass >= ${formatScore(review.primaryPassScore)})`;
	return [
		`${review.verdict.toUpperCase()}${name} · ${thresholds} · fatal defects ${review.fatalCount}`,
		...(review.failedChecks.length ? [`Failed checks: ${review.failedChecks.join(" ")}`] : []),
		"\n| View | Score (/10) | Status | One-line read |",
		"| --- | ---: | --- | --- |",
		...review.views.map((view) => {
			const threshold = view.label === "Candidate 1" ? review.primaryPassScore : review.passScore;
			const status = view.score >= threshold ? "PASS" : view.score >= threshold - 0.5 ? "BORDERLINE" : "FAIL";
			return `| ${view.label} | ${view.score} | ${status} | ${view.observation.replaceAll("|", "\\|").replace(/\s*\n\s*/gu, " ")} |`;
		}),
		"\nFatal defects:",
		...(review.fatalCount
			? review.views.flatMap((view) =>
					view.fatalDefects.map(
						(defect) =>
							`- ${view.label}${defect.kind === "other" ? "" : ` [${defect.kind}]`}, ${defect.region}: ${defect.defect}`,
					),
				)
			: ["None"]),
		"\nRanked improvements:",
		...(review.improvements.length
			? review.improvements.map((text, index) => `${index + 1}. ${text.replace(/^\d+[.)]\s+/u, "")}`)
			: ["None"]),
		"\nStrengths to preserve:",
		...(review.strengths.length ? review.strengths.map((strength) => `- ${strength}`) : ["None"]),
		"\nReference observations:",
		...review.receipts.map((receipt) => `- ${receipt.label}: ${receipt.observation}`),
	].join("\n");
}
