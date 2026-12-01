import { type Static, Type } from "typebox";
import { limitReport } from "./report.ts";
import { parseReview, reviewInstructions, reviewText } from "./review-json.ts";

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
const answer = Type.Union([
	incomplete,
	Type.Object({ ...observations, missingEvidence: Type.Array(reviewText) }, { additionalProperties: false }),
]);

export const visualInstructions = `${reviewInstructions(answer)} If any evidence is unavailable, return only verdict: "incomplete" and missingEvidence. Otherwise set missingEvidence to [] and give one labeled view per candidate and one distinctive receipt per positive reference and rejected floor image. Include the exact region of every fatal defect, ranked improvements and strengths to preserve. Include gutCheck for the mech rubric. Pi computes all caps, the mean and the verdict.`;

const visualVerdict = Type.Union([
	incomplete,
	Type.Object({
		...observations,
		verdict: Type.Union([Type.Literal("pass"), Type.Literal("fail")]),
		mean: Type.Number(),
		primary: Type.Number(),
		fatalCount: Type.Integer(),
	}),
]);

export const visualOutput = Type.Object({
	blind: Type.Boolean(),
	images: Type.Array(Type.Object({ label: reviewText, path: reviewText })),
	review: visualVerdict,
});
type Verdict = Static<typeof visualVerdict>;

export function incompleteVisual(...missingEvidence: string[]): Verdict {
	return { verdict: "incomplete", missingEvidence };
}

export function evaluateVisual(
	text: string,
	evidence: readonly { label: string }[],
	rubric: "general" | "mech",
): Verdict {
	const report = parseReview(answer, text);
	if (!report)
		return incompleteVisual(
			`Critic did not return a valid structured review. Unvalidated output:\n${limitReport(text, 4000)}`,
		);
	if (report.missingEvidence.length) return incompleteVisual(...report.missingEvidence);
	if (!("views" in report)) return incompleteVisual("Missing candidate assessments.");
	const views = new Map(report.views.map((v) => [v.label, v]));
	const receipts = new Map(report.receipts.map((r) => [r.label, r]));
	const candidates = evidence.filter((e) => e.label.startsWith("Candidate "));
	const references = evidence.filter((e) => !e.label.startsWith("Candidate "));
	const absent = [
		...candidates.filter((e) => !views.has(e.label)),
		...references.filter((e) => !receipts.has(e.label)),
	].map((e) => e.label);
	if (absent.length) return incompleteVisual(...absent);
	if (!candidates.length || candidates.length !== report.views.length || references.length !== report.receipts.length)
		return incompleteVisual("Unexpected or duplicate image labels.");
	if (rubric === "mech" && !report.gutCheck) return incompleteVisual("Missing mech gut check.");
	const scored = candidates.map(({ label }) => {
		// Every requested label was accounted for above; the first candidate is the deliverable, regardless of response order.
		const v = views.get(label)!;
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
	const pass =
		(rubric !== "mech" || report.gutCheck === "polish to ship") &&
		mean >= 7.5 &&
		primary >= 7.5 &&
		scored.every((v) => primary >= v.score) &&
		fatalCount === 0;
	return {
		verdict: pass ? "pass" : "fail",
		views: scored,
		receipts: report.receipts,
		improvements: report.improvements,
		strengths: report.strengths,
		...(report.gutCheck ? { gutCheck: report.gutCheck } : {}),
		mean,
		primary,
		fatalCount,
	};
}

export function renderVisual(review: Verdict): string {
	if (review.verdict === "incomplete") return `INCOMPLETE: ${review.missingEvidence.join("; ")}`;
	return [
		`${review.verdict.toUpperCase()} · mean ${review.mean} · primary ${review.primary} · fatal defects ${review.fatalCount}`,
		...(review.gutCheck ? [`Gut check: ${review.gutCheck}`] : []),
		...review.views.flatMap((v) => [
			`- ${v.label}: ${v.score} — ${v.observation}`,
			...v.fatalDefects.map((f) => `  - Fatal (${f.region}): ${f.defect}`),
		]),
		...review.receipts.map((r) => `- ${r.label}: ${r.observation}`),
		`Ranked improvements: ${review.improvements.join("; ") || "None"}`,
		`Strengths to preserve: ${review.strengths.join("; ") || "None"}`,
	].join("\n");
}
