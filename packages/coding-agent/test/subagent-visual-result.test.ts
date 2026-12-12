import { makeStrictJsonSchema } from "@earendil-works/pi-ai/api/constrained-sampling";
import { describe, expect, test } from "vitest";
import { visualReviewSchema } from "../src/core/subagents/visual-critic.ts";
import { evaluateVisual, renderVisual, resolveVisualRubric } from "../src/core/subagents/visual-result.ts";

const evidence = ["Candidate 1", "Candidate 2", "Positive reference 1"].map((label) => ({ label }));
const report = {
	views: [2, 1].map((index) => ({
		label: `Candidate ${index}`,
		score: 7.5,
		observation: "Readable",
		fatalDefects: [],
	})),
	receipts: [{ label: "Positive reference 1", observation: "Two-column layout" }],
	improvements: [],
	strengths: ["Contrast"],
	missingEvidence: [],
};

function evaluate(changes: object, rubric: Parameters<typeof evaluateVisual>[2] = {}) {
	return evaluateVisual(JSON.stringify({ ...report, ...changes }), evidence, rubric).review;
}

describe("visual rubric", () => {
	test("tool schema is compatible with strict JSON Schema conversion", () => {
		expect(() => makeStrictJsonSchema(visualReviewSchema)).not.toThrow();
	});

	test("uses the default general rubric", () => {
		expect(evaluate({})).toMatchObject({
			verdict: "pass",
			mean: 7.5,
			primary: 7.5,
			fatalCount: 0,
			passScore: 7.5,
			primaryPassScore: 7.5,
			failedChecks: [],
		});
	});

	test.each([
		{ passScore: 6.5, score: 6.5, verdict: "pass", failedChecks: [] },
		{ passScore: 6.5, score: 6.49, verdict: "fail", failedChecks: ["Mean below 6.5.", "Primary below 6.5."] },
		{ passScore: 8, score: 8, verdict: "pass", failedChecks: [] },
		{ passScore: 8, score: 7.99, verdict: "fail", failedChecks: ["Mean below 8.", "Primary below 8."] },
	])("uses custom passScore $passScore", ({ passScore, score, verdict, failedChecks }) => {
		const views = report.views.map((view) => ({ ...view, score }));
		expect(evaluate({ views }, { passScore })).toMatchObject({ verdict, passScore, failedChecks });
	});

	test("enforces a separate primaryPassScore and renders both thresholds", () => {
		const result = evaluate(
			{
				views: [
					{ ...report.views[0], score: 7.3 },
					{ ...report.views[1], score: 7.8 },
				],
			},
			{ name: "interface", passScore: 7.5, primaryPassScore: 8 },
		);
		expect(result).toMatchObject({
			verdict: "fail",
			mean: 7.55,
			primary: 7.8,
			failedChecks: ["Primary below 8."],
			passScore: 7.5,
			primaryPassScore: 8,
			rubricName: "interface",
		});
		const text = renderVisual(result);
		expect(text).toContain("FAIL (interface) · mean 7.55 / 10 (pass >= 7.5) · primary 7.8 (pass >= 8)");
		expect(text).toContain("| Candidate 1 | 7.8 | BORDERLINE |");
	});

	test("passes exact decimal mean boundaries without floating-point rejection", () => {
		const threeViews = [1, 2, 3].map((index) => ({
			label: `Candidate ${index}`,
			score: 7.6,
			observation: "Readable",
			fatalDefects: [],
		}));
		const threeEvidence = ["Candidate 1", "Candidate 2", "Candidate 3", "Positive reference 1"].map((label) => ({
			label,
		}));
		expect(
			evaluateVisual(JSON.stringify({ ...report, views: threeViews }), threeEvidence, { passScore: 7.6 }).review,
		).toMatchObject({ verdict: "pass", mean: 7.6, primary: 7.6, failedChecks: [] });

		expect(
			evaluate(
				{
					views: [
						{ ...report.views[0], score: 9.7 },
						{ ...report.views[1], score: 5.7 },
					],
				},
				{ passScore: 7.7, primaryPassScore: 5.7 },
			),
		).toMatchObject({ verdict: "pass", mean: 7.7, primary: 5.7, failedChecks: [] });
	});

	test.each([
		{ rubric: {}, kind: "other", cap: 6.5 },
		{ rubric: { fatalCap: 5 }, kind: "other", cap: 5 },
		{ rubric: { fatalCaps: [{ kind: "detached", cap: 3.5 }] }, kind: "detached", cap: 3.5 },
	] as const)("applies the resolved cap for $kind", ({ rubric, kind, cap }) => {
		const result = evaluate(
			{
				views: [
					report.views[0],
					{
						...report.views[1],
						score: 10,
						fatalDefects: [{ kind, region: "left edge", defect: "Broken attachment" }],
					},
				],
			},
			rubric,
		);
		expect(result).toMatchObject({
			verdict: "fail",
			fatalCount: 1,
			primary: cap,
			views: [
				{ label: "Candidate 1", score: cap },
				{ label: "Candidate 2", score: 7.5 },
			],
		});
		if (kind !== "other") expect(renderVisual(result)).toContain("Candidate 1 [detached]");
	});

	test("rejects an unregistered fatal defect kind", () => {
		const views = [
			report.views[0],
			{
				...report.views[1],
				fatalDefects: [{ kind: "clipping", region: "top", defect: "Cut off" }],
			},
		];
		const { review, rejectedReply } = evaluateVisual(JSON.stringify({ ...report, views }), evidence);
		expect(review.verdict).toBe("incomplete");
		if (review.verdict !== "incomplete") throw new Error("Expected an incomplete review");
		expect(review.missingEvidence.join(" ")).toContain("/views/1/fatalDefects/0/kind");
		expect(rejectedReply?.reason).toContain("/views/1/fatalDefects/0/kind");
	});

	test.each([
		[{ fatalCaps: [{ kind: "other", cap: 2 }] }, "reserved kind"],
		[{ fatalCaps: [{ kind: "Bad Kind", cap: 2 }] }, "Invalid visual rubric fatal kind"],
		[
			{
				fatalCaps: [
					{ kind: "clipping", cap: 3 },
					{ kind: "clipping", cap: 4 },
				],
			},
			"Duplicate visual rubric fatal kind",
		],
		[{ fatalCaps: Array.from({ length: 13 }, (_, index) => ({ kind: `kind-${index}`, cap: 2 })) }, "at most 12"],
		[{ passScore: Number.NaN }, "passScore"],
		[{ name: "blank\nname" }, "control characters"],
		[{ name: "\ntrimmed\n" }, "control characters"],
		[{ instructions: "   " }, "must not be blank"],
	] as const)("rejects an invalid rubric %#", (rubric, message) => {
		expect(() => resolveVisualRubric(rubric)).toThrow(message);
	});
});

describe("visual evidence", () => {
	test("keeps titled reports as complete and orders them by attachment", () => {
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

	test("requires a receipt for every attached non-candidate image", () => {
		const extendedEvidence = [...evidence, { label: "Rejected reference 1" }];
		const result = evaluateVisual(JSON.stringify(report), extendedEvidence).review;
		expect(result).toEqual({
			verdict: "incomplete",
			missingEvidence: ["Missing receipt for Rejected reference 1."],
		});
	});

	test("names the invalid score field and violated constraint", () => {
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
		const { review, rejectedReply } = evaluateVisual(text, evidence);
		expect(review.verdict).toBe("incomplete");
		expect(review).not.toHaveProperty("mean");
		expect(rejectedReply).toEqual({ reply: text, reason: expect.any(String) });
		if (text === "PASS") expect(renderVisual(review)).not.toContain(text);
	});
});
