import { type Static, Type } from "typebox";
import type { ChildResult } from "./child.ts";
import { limitReport } from "./report.ts";
import { parseReview, reviewInstructions, reviewText } from "./review-json.ts";

const lensReview = Type.Object({
	verdict: reviewText,
	findings: Type.Array(
		Type.Object({
			severity: Type.Union([Type.Literal("blocker"), Type.Literal("major"), Type.Literal("minor")]),
			citation: reviewText,
			evidence: reviewText,
		}),
	),
	verificationGaps: Type.Array(reviewText),
	goal: Type.Optional(
		Type.Object({
			progress: Type.Union([Type.Literal("answer"), Type.Literal("toolEvidence"), Type.Literal("unchanged")]),
			evidence: reviewText,
			nextAction: Type.Optional(Type.Object({ step: reviewText, repeatsEarlierAttempt: Type.Boolean() })),
		}),
	),
});

export const lensInstructions = `${reviewInstructions(lensReview)} Cite file:line and concrete evidence for every finding. Use empty arrays when there are no findings or gaps. Omit the optional goal field unless reviewing an automatic goal.`;

const lensResult = Type.Union([
	Type.Object({ label: reviewText, status: Type.Literal("completed"), review: lensReview }),
	Type.Object({
		label: reviewText,
		status: Type.Union([
			Type.Literal("invalid_report"),
			Type.Literal("failed"),
			Type.Literal("aborted"),
			Type.Literal("timeout"),
			Type.Literal("loop_detected"),
		]),
		reason: reviewText,
	}),
]);

export const vettingOutput = Type.Object({ complete: Type.Boolean(), lenses: Type.Array(lensResult) });

export function collectLens(label: string, run: ChildResult): Static<typeof lensResult> {
	if (run.status !== "completed")
		return { label, status: run.status, reason: run.text.trim() || `Lens ${run.status}.` };
	const review = parseReview(lensReview, run.text);
	return review
		? { label, status: "completed", review }
		: {
				label,
				status: "invalid_report",
				reason: `Lens did not return a valid structured review. Unvalidated output:\n${limitReport(run.text, 32_767)}`,
			};
}

export function renderLens(result: Static<typeof lensResult>): string {
	if (result.status !== "completed") return result.reason;
	const { verdict, findings, verificationGaps } = result.review;
	const sections = [`## Verdict\n${verdict}`];
	for (const [severity, title] of [
		["blocker", "Blockers"],
		["major", "Major findings"],
		["minor", "Minor findings"],
	] as const) {
		const items = findings.filter((f) => f.severity === severity).map((f) => `- ${f.citation}: ${f.evidence}`);
		sections.push(`## ${title}\n${items.join("\n") || "None"}`);
	}
	sections.push(`## Verification gaps\n${verificationGaps.map((g) => `- ${g}`).join("\n") || "None"}`);
	return sections.join("\n\n");
}
