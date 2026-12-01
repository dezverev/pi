import { describe, expect, test } from "vitest";
import { evaluateVisual } from "../src/core/subagents/visual-result.ts";

const evidence = ["Candidate 1", "Candidate 2", "Positive reference 1"].map((label) => ({ label }));
const report = {
	views: [2, 1].map((i) => ({ label: `Candidate ${i}`, score: 7.5, observation: "Readable", fatalDefects: [] })),
	receipts: [{ label: "Positive reference 1", observation: "Two-column layout" }],
	improvements: [],
	strengths: ["Contrast"],
	missingEvidence: [],
};
function evaluate(changes: object) {
	return evaluateVisual(JSON.stringify({ ...report, ...changes }), evidence, "general");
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
			).verdict,
		).toBe("fail");
	});
	test("passes at the boundary, but a stronger auxiliary view or low mean fails", () => {
		expect(evaluate({})).toMatchObject({ verdict: "pass", primary: 7.5, mean: 7.5 });
		for (const score of [7.49, 8])
			expect(evaluate({ views: [{ ...report.views[0], score }, report.views[1]] })).toMatchObject({
				verdict: "fail",
				primary: 7.5,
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
		const result = evaluateVisual(text, evidence, "general");
		expect(result.verdict).toBe("incomplete");
		expect(result).not.toHaveProperty("mean");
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
		expect(evaluateVisual(JSON.stringify(input), [...evidence.slice(0, 2), ...receipts], rubric)).toMatchObject({
			verdict: "fail",
			fatalCount: 1,
			primary: cap,
			views: [{ label: "Candidate 1", score: cap }, { label: "Candidate 2" }],
		});
	});
});
