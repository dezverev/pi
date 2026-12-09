import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import { readReviewJson, reviewInstructions, reviewText } from "./review-json.ts";

const missing = Type.Array(reviewText, { minItems: 1 });
const incomplete = Type.Object(
	{ verdict: Type.Literal("incomplete"), missingEvidence: missing },
	{ additionalProperties: false },
);
const view = Type.Object({
	label: reviewText,
	score: Type.Number({ minimum: 0, maximum: 10 }),
	observation: reviewText,
	fatalDefects: Type.Array(
		Type.Object({
			kind: Type.Union([
				Type.Literal("form_or_pose"),
				Type.Literal("silhouette_or_proportions"),
				Type.Literal("other"),
			]),
			region: reviewText,
			defect: reviewText,
		}),
	),
});
const observations = {
	views: Type.Array(view),
	receipts: Type.Array(Type.Object({ label: reviewText, observation: reviewText })),
	improvements: Type.Array(reviewText),
	strengths: Type.Array(reviewText),
	gutCheck: Type.Optional(
		Type.Union([Type.Literal("scrap"), Type.Literal("resculpt"), Type.Literal("polish to ship")]),
	),
};
const complete = Type.Object(
	{ ...observations, missingEvidence: Type.Array(reviewText) },
	{ additionalProperties: false },
);
const answer = Type.Union([incomplete, complete]);

export const visualInstructions = `${reviewInstructions(answer)} If any evidence is unavailable, return only verdict: "incomplete" and missingEvidence. Otherwise set missingEvidence to [] and give one labeled view per candidate and one distinctive receipt per positive reference and rejected floor image. Copy each attachment label as given; put any descriptive title in the observation, not the label. Give a one-line visual read for each candidate. Cite the candidate, screen region and (on a strip) frame number for each defect or improvement. Rank the 3–5 most important improvements and name 2–4 concrete strengths where supported by the pixels. Do not invent findings to fill a quota. Include gutCheck for the mech rubric. Pi computes all caps, the mean and the verdict.`;

const visualVerdict = Type.Union([
	incomplete,
	Type.Object({
		...observations,
		verdict: Type.Union([Type.Literal("pass"), Type.Literal("fail")]),
		mean: Type.Number(),
		primary: Type.Number(),
		fatalCount: Type.Integer(),
		failedChecks: Type.Array(reviewText),
	}),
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
	rubric: "general" | "mech",
): { review: Verdict; rejectedReply?: RejectedVisualReply } {
	let value: unknown;
	try {
		value = readReviewJson(text);
	} catch (error) {
		// JSON.parse may quote the raw reply in its error; keep that diagnostic in tool details.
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

function scoreVisual(report: unknown, evidence: readonly { label: string }[], rubric: "general" | "mech"): Verdict {
	// Pick the declared reply shape so errors point to the offending field, not both branches of a union.
	const schema =
		report !== null && typeof report === "object" && "verdict" in report && report.verdict === "incomplete"
			? incomplete
			: complete;
	if (!Value.Check(schema, report)) {
		return incompleteVisual(...Value.Errors(schema, report).map((e) => `${e.instancePath || "/"}: ${e.message}`));
	}
	if ("verdict" in report || report.missingEvidence.length) return incompleteVisual(...report.missingEvidence);
	const candidates = evidence.filter((e) => e.label.startsWith("Candidate "));
	if (!candidates.length) return incompleteVisual("No candidate images.");
	const views = matchImageLabels(report.views, candidates, "assessment");
	if ("verdict" in views) return views;
	const receipts = matchImageLabels(
		report.receipts,
		evidence.filter((e) => !e.label.startsWith("Candidate ")),
		"receipt",
	);
	if ("verdict" in receipts) return receipts;
	if (rubric === "mech" && !report.gutCheck) return incompleteVisual("Missing mech gut check.");
	const scored = views.map((v) => {
		let score = v.score;
		for (const { kind } of v.fatalDefects) {
			const cap =
				rubric === "mech" && kind === "form_or_pose"
					? 3
					: rubric === "mech" && kind === "silhouette_or_proportions"
						? 4
						: 6.5;
			score = Math.min(score, cap);
		}
		return { ...v, score };
	});
	const mean = scored.reduce((sum, v) => sum + v.score, 0) / scored.length;
	const primary = scored[0].score;
	const fatalCount = scored.reduce((sum, v) => sum + v.fatalDefects.length, 0);
	const failedChecks: string[] = [];
	if (mean < 7.5) failedChecks.push("Mean below 7.5.");
	if (primary < 7.5) failedChecks.push("Primary below 7.5.");
	if (fatalCount) failedChecks.push("Fatal defects present.");
	if (rubric === "mech" && report.gutCheck !== "polish to ship")
		failedChecks.push(`Mech gut check: ${report.gutCheck}.`);
	return {
		verdict: failedChecks.length ? "fail" : "pass",
		failedChecks,
		views: scored,
		receipts,
		improvements: report.improvements,
		strengths: report.strengths,
		...(rubric === "mech" ? { gutCheck: report.gutCheck } : {}),
		mean,
		primary,
		fatalCount,
	};
}

function matchImageLabels<T extends { label: string }>(
	entries: readonly T[],
	expected: readonly { label: string }[],
	kind: "assessment" | "receipt",
): T[] | Incomplete {
	const byLabel = new Map<string, T>();
	for (const entry of entries) {
		// The attachment ID must match in full. Only a title after a spaced dash is commentary.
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

export function renderVisual(review: Verdict): string {
	if (review.verdict === "incomplete") return `INCOMPLETE: ${review.missingEvidence.join("; ")}`;
	return [
		`${review.verdict.toUpperCase()} · mean ${review.mean.toFixed(2)} / 10 · primary ${review.primary} · fatal defects ${review.fatalCount}`,
		...(review.failedChecks.length ? [`Failed checks: ${review.failedChecks.join(" ")}`] : []),
		...(review.gutCheck ? [`Gut check: ${review.gutCheck}`] : []),
		"\n| View | Score (/10) | Status | One-line read |",
		"| --- | ---: | --- | --- |",
		...review.views.map(
			(v) =>
				`| ${v.label} | ${v.score} | ${v.score >= 7.5 ? "PASS" : v.score >= 7 ? "BORDERLINE" : "FAIL"} | ${v.observation.replaceAll("|", "\\|").replace(/\s*\n\s*/gu, " ")} |`,
		),
		"\nFatal defects:",
		...(review.fatalCount
			? review.views.flatMap((v) => v.fatalDefects.map((f) => `- ${v.label}, ${f.region}: ${f.defect}`))
			: ["None"]),
		"\nRanked improvements:",
		...(review.improvements.length
			? review.improvements.map((s, i) => `${i + 1}. ${s.replace(/^\d+[.)]\s+/u, "")}`)
			: ["None"]),
		"\nStrengths to preserve:",
		...(review.strengths.length ? review.strengths.map((s) => `- ${s}`) : ["None"]),
		"\nReference observations:",
		...review.receipts.map((r) => `- ${r.label}: ${r.observation}`),
	].join("\n");
}
