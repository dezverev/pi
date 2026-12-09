import { describe, expect, test } from "vitest";
import { evaluateVisual, renderVisual } from "../src/core/subagents/visual-result.ts";

const evidence = ["Candidate 1", "Candidate 2", "Positive reference 1"].map((label) => ({ label }));
const report = {
	views: [2, 1].map((i) => ({ label: `Candidate ${i}`, score: 7.5, observation: "Readable", fatalDefects: [] })),
	receipts: [{ label: "Positive reference 1", observation: "Two-column layout" }],
	improvements: [],
	strengths: ["Contrast"],
	missingEvidence: [],
};
function evaluate(changes: object) {
	return evaluateVisual(JSON.stringify({ ...report, ...changes }), evidence, "general").review;
}

describe("visual gate", () => {
	test.each(["scrap", "resculpt"])("cannot pass a mech marked %s even with high scores", (gutCheck) => {
		const receipts = [
			...report.receipts,
			...[1, 2].map((i) => ({ label: `Rejected floor ${i}, image 1`, observation: "Broken silhouette" })),
		];
		expect(
			evaluateVisual(
				JSON.stringify({ ...report, gutCheck, receipts }),
				[...evidence.slice(0, 2), ...receipts],
				"mech",
			).review.verdict,
		).toBe("fail");
	});
	test.each([
		{ primary: 7.5, auxiliary: 7.5, verdict: "pass", failedChecks: [] },
		{ primary: 7.8, auxiliary: 8, verdict: "pass", failedChecks: [] },
		{ primary: 7.5, auxiliary: 7.49, verdict: "fail", failedChecks: ["Mean below 7.5."] },
		{ primary: 7.4, auxiliary: 9, verdict: "fail", failedChecks: ["Primary below 7.5."] },
	])("primary $primary and auxiliary $auxiliary: $verdict", ({ primary, auxiliary, verdict, failedChecks }) => {
		const views = [
			{ ...report.views[0], score: auxiliary },
			{ ...report.views[1], score: primary },
		];
		expect(evaluate({ views })).toMatchObject({ verdict, failedChecks, primary, mean: (primary + auxiliary) / 2 });
	});
	test("keeps a titled low score as a complete FAIL in attachment order", () => {
		const result = evaluate({
			views: [
				{ ...report.views[0], label: "Candidate 2 – Red", score: 7.1 },
				{ ...report.views[1], label: "Candidate 1 — Blue", score: 2 },
			],
			receipts: [{ ...report.receipts[0], label: "Positive reference 1 - Target" }],
		});
		expect(result).toMatchObject({
			verdict: "fail",
			primary: 2,
			mean: 4.55,
			receipts: [{ label: "Positive reference 1" }],
		});
		const text = renderVisual(result);
		expect(text).toContain("| Candidate 1 | 2 | FAIL |");
		expect(text).toContain("| Candidate 2 | 7.1 | BORDERLINE |");
	});
	test.each([
		["Candidate 2 — Another view", "Duplicate assessment for Candidate 2."],
		["Candidate 10 — Blue AI", 'Unexpected assessment label: "Candidate 10 — Blue AI".'],
		["Blue AI", 'Unexpected assessment label: "Blue AI".'],
	])("does not guess a match for %s", (label, reason) => {
		expect(evaluate({ views: [report.views[0], { ...report.views[1], label }] })).toEqual({
			verdict: "incomplete",
			missingEvidence: [reason],
		});
	});
	test("names the invalid score field and the violated constraint", () => {
		expect(evaluate({ views: [{ ...report.views[0], score: 11 }, report.views[1]] })).toEqual({
			verdict: "incomplete",
			missingEvidence: ["/views/0/score: must be <= 10"],
		});
	});
	test.each([
		"PASS",
		"{}",
		JSON.stringify({ ...report, views: report.views.slice(1) }),
		JSON.stringify({ ...report, views: [report.views[1], report.views[1]] }),
		JSON.stringify({ ...report, receipts: [] }),
		JSON.stringify({ ...report, receipts: [...report.receipts, ...report.receipts] }),
		JSON.stringify({ ...report, missingEvidence: ["Reference not visible"] }),
		JSON.stringify({ ...report, views: [{ ...report.views[0], score: 11 }, report.views[1]] }),
	])("withholds scores on incomplete or invalid evidence %#", (text) => {
		const { review, rejectedReply } = evaluateVisual(text, evidence, "general");
		expect(review.verdict).toBe("incomplete");
		expect(review).not.toHaveProperty("mean");
		expect(rejectedReply).toEqual({ reply: text, reason: expect.any(String) });
		if (text === "PASS") expect(renderVisual(review)).not.toContain(text);
	});
	test.each([
		["general", "other", 6.5],
		["mech", "form_or_pose", 3],
		["mech", "silhouette_or_proportions", 4],
	] as const)("applies the %s cap for %s", (rubric, kind, cap) => {
		const receipts = [
			...report.receipts,
			...[1, 2].map((i) => ({ label: `Rejected floor ${i}, image 1`, observation: "Broken form" })),
		];
		const input = {
			...report,
			receipts,
			gutCheck: "scrap",
			views: [
				report.views[0],
				{ ...report.views[1], score: 10, fatalDefects: [{ kind, region: "left arm", defect: "Detached" }] },
			],
		};
		expect(
			evaluateVisual(JSON.stringify(input), [...evidence.slice(0, 2), ...receipts], rubric).review,
		).toMatchObject({
			verdict: "fail",
			fatalCount: 1,
			primary: cap,
			views: [{ label: "Candidate 1", score: cap }, { label: "Candidate 2" }],
		});
	});
});
