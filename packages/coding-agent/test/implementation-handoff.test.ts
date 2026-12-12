import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { IMPLEMENTATION_DOC_ROOT, resolveImplementationArtifacts } from "../src/core/subagents/implementation-docs.ts";
import {
	diagnoseImplementationPieceReport,
	evaluateImplementationConfidence,
	isImplementationHandoffAccepted,
	parseImplementationConfidenceCheckpoints,
} from "../src/core/subagents/implementation-piece.ts";

describe("implementation artifact paths", () => {
	let temp: string;
	let cwd: string;
	const doc = `${IMPLEMENTATION_DOC_ROOT}/nested/design.md`;
	const ledger = `${IMPLEMENTATION_DOC_ROOT}/ledgers/nested/design.ledger.md`;
	beforeEach(() => {
		temp = mkdtempSync(join(tmpdir(), "pi-implementation-"));
		cwd = join(temp, "repo");
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "nested"), { recursive: true });
		writeFileSync(join(cwd, doc), "Approved design");
	});
	afterEach(() => rmSync(temp, { recursive: true, force: true }));

	test("derives a missing ledger beside the matching nested path and retains byte snapshots", async () => {
		const artifacts = await resolveImplementationArtifacts(cwd, doc);
		expect(artifacts.document.path).toBe(doc);
		expect((await artifacts.document.read())?.toString()).toBe("Approved design");
		expect(artifacts.ledger.path).toBe(ledger);
		await expect(artifacts.ledger.read()).resolves.toBeUndefined();
	});

	test("rejects absolute, non-Markdown, out-of-tree, and ledger paths", async () => {
		for (const invalid of [join(cwd, doc), `${IMPLEMENTATION_DOC_ROOT}/design.txt`, "../other.md", ledger]) {
			await expect(resolveImplementationArtifacts(cwd, invalid)).rejects.toThrow("repo-relative Markdown");
		}
	});

	test("rejects escapes at launch and refuses to read a ledger redirected mid-run", async () => {
		const outside = join(temp, "outside");
		mkdirSync(outside);
		writeFileSync(join(outside, "design.md"), "Outside design");
		symlinkSync(outside, join(cwd, IMPLEMENTATION_DOC_ROOT, "redirect"), "junction");
		await expect(
			resolveImplementationArtifacts(cwd, `${IMPLEMENTATION_DOC_ROOT}/redirect/design.md`),
		).rejects.toThrow("resolves outside");
		const artifacts = await resolveImplementationArtifacts(cwd, doc);
		symlinkSync(outside, join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers"), "junction");
		await expect(artifacts.ledger.read()).rejects.toThrow("ledger path changed");
		await expect(resolveImplementationArtifacts(cwd, doc)).rejects.toThrow("must not redirect");
	});

	test("does not derive a ledger in an unrelated directory within the workspace", async () => {
		const unrelated = join(cwd, "src");
		mkdirSync(unrelated);
		symlinkSync(unrelated, join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers"), "junction");
		await expect(resolveImplementationArtifacts(cwd, doc)).rejects.toThrow("must not redirect");
	});
});

describe("implementation confidence evidence", () => {
	const runId = "fixture-run";
	const marker = (phase: string, score: number) =>
		`<!-- implementationsubagent-confidence:${runId}:${phase}:${score}% -->`;
	const evaluate = (lines: string[], confidence: number) =>
		evaluateImplementationConfidence(
			confidence,
			parseImplementationConfidenceCheckpoints(lines.join("\n"), runId),
			"completed",
		);
	const blockedReport = (clarification: string | undefined) => {
		const prefix =
			"## Status\nblocked\n\n## Confidence\n79%\n\n## Low-confidence reason\nValidation is not available.";
		return clarification === undefined ? prefix : `${prefix}\n\n## Clarifications needed\n${clarification}`;
	};

	test("uses the lowest phased checkpoint, not the final score", () => {
		const ledger = [marker("initial", 95), marker("milestone-1", 80), marker("final", 94)];
		expect(evaluate(ledger, 94).confidenceEvidenceValid).toBe(false);
		expect(evaluate(ledger, 80)).toMatchObject({
			minimumObservedConfidence: 80,
			confidenceGatePassed: true,
			confidenceCheckpointCount: 3,
		});
	});

	test.each([
		[marker("final", 90)],
		[marker("initial", 90), marker("milestone-2", 90), marker("final", 90)],
		[marker("initial", 79), marker("milestone-1", 81), marker("final", 90)],
		[marker("initial", 90), marker("final", 90), `Additional mention of ${runId}`],
		[marker("initial", 90), marker("final", 101)],
	])("fails closed on malformed, incomplete, or continued-after-low-confidence ledger %j", (...lines) => {
		expect(evaluate(lines, 90).confidenceEvidenceValid).toBe(false);
	});

	test("diagnoses report semantics separately from Markdown formatting", () => {
		expect(diagnoseImplementationPieceReport("## Status\ncompleted\n\n## Confidence\n79%")).toMatchObject({
			ok: false,
			kind: "semantic",
			code: "completed-below-threshold",
		});
		expect(diagnoseImplementationPieceReport("## Status\ncompleted\n\n## confidence\n90%")).toMatchObject({
			ok: false,
			kind: "format",
			code: "confidence-heading-format",
		});
	});

	test("accepts blank lines between required headings and values", () => {
		expect(
			diagnoseImplementationPieceReport("## Status\n\ncompleted\n\n## Confidence\n \t\n\n85%\n\n## Summary\nDone."),
		).toEqual({ ok: true, report: { confidence: 85, status: "completed" } });
	});

	test.each([
		["## Status\n\n## Confidence\n85%", "status-value-invalid"],
		["## Status\n\nDone\ncompleted\n## Confidence\n85%", "status-value-invalid"],
		["## Status\n\ncompleted\nextra\n## Confidence\n85%", "status-extra-content"],
		["## Status\n\ncompleted\n## Summary\nDone.\n## Confidence\n85%", "confidence-not-after-status"],
		["## Status\n\ncompleted\n## Confidence\n\n## Summary\n85%", "confidence-value-format"],
	])("rejects malformed required blocks despite blank lines: %j", (report, code) => {
		expect(diagnoseImplementationPieceReport(report)).toMatchObject({ ok: false, kind: "format", code });
	});

	test.each(["85", "85%"])("accepts the bounded confidence value %s followed by plain summary prose", (value) => {
		expect(
			diagnoseImplementationPieceReport(
				`## Status\ncompleted\n\n## Confidence\n${value}\nImplementation is complete and the focused checks passed.`,
			),
		).toEqual({ ok: true, report: { confidence: 85, status: "completed" } });
	});

	test.each(["00", "085%", "+85", "-1", "85.0", "101", "101%", "85 %", "85%%", "85 percent", "85% note"])(
		"rejects the ambiguous or out-of-range confidence value %j",
		(value) => {
			expect(diagnoseImplementationPieceReport(`## Status\ncompleted\n\n## Confidence\n${value}`)).toMatchObject({
				ok: false,
				kind: "format",
				code: "confidence-value-format",
			});
		},
	);

	test("accepts a Markdown heading after the confidence value", () => {
		expect(
			diagnoseImplementationPieceReport("## Status\ncompleted\n\n## Confidence\n85%\n\n## Changes\nParser updated."),
		).toEqual({ ok: true, report: { confidence: 85, status: "completed" } });
	});

	test("preserves unique reserved confidence heading validation after prose", () => {
		expect(
			diagnoseImplementationPieceReport(
				"## Status\ncompleted\n\n## Confidence\n85\nSummary prose.\n\n## Confidence\n86%",
			),
		).toMatchObject({ ok: false, kind: "format", code: "confidence-heading-duplicate" });
	});

	test("rejects low-confidence sections after prose in a completed report", () => {
		expect(
			diagnoseImplementationPieceReport(
				"## Status\ncompleted\n\n## Confidence\n85\nSummary prose.\n\n## Clarifications needed\nUse X.",
			),
		).toMatchObject({ ok: false, kind: "semantic", code: "completed-has-low-confidence-sections" });
	});

	test.each([
		["", "low-confidence-reason-missing"],
		["\n## Low-confidence reason\n", "low-confidence-reason-empty"],
	])("still requires a non-empty low-confidence reason (%s)", (reason, code) => {
		expect(
			diagnoseImplementationPieceReport(
				`## Status\nblocked\n\n## Confidence\n79%\n${reason}\n## Clarifications needed\nUse X.`,
			),
		).toMatchObject({ ok: false, kind: "semantic", code });
	});

	test.each([
		"Please classify the retained failure as test input or product behavior, then authorize the applicable correction.",
		"Use X.",
		"Unknown. Please inspect the failed test before retrying.",
	])(
		"accepts a substantive clarification without requiring question punctuation or listed action verbs",
		(clarification) => {
			expect(diagnoseImplementationPieceReport(blockedReport(clarification))).toMatchObject({
				ok: true,
				report: { clarificationsNeeded: clarification, confidence: 79, status: "blocked" },
			});
		},
	);

	test.each([
		[undefined, "clarifications-missing"],
		["", "clarifications-empty"],
		["...", "clarifications-not-substantive"],
		["N/A", "clarifications-not-substantive"],
		["TBD", "clarifications-not-substantive"],
		["None at this time.", "clarifications-not-substantive"],
		["None for now.", "clarifications-not-substantive"],
		["No clarification is needed.", "clarifications-not-substantive"],
		["None. No clarification required.", "clarifications-not-substantive"],
		["- N/A\n- TBD", "clarifications-not-substantive"],
		["- [x] N/A\n- [ ] TBD", "clarifications-not-substantive"],
		["1. None at this time.\n2. No clarifications needed.", "clarifications-not-substantive"],
		["N/A\n\n## Summary\nThe focused check did not run.", "clarifications-not-substantive"],
	])("rejects a missing or non-substantive clarification %j", (clarification, code) => {
		expect(diagnoseImplementationPieceReport(blockedReport(clarification))).toMatchObject({
			ok: false,
			kind: "semantic",
			code,
		});
	});

	test("rejects duplicate clarification sections", () => {
		expect(
			diagnoseImplementationPieceReport(`${blockedReport("Use X.")}\n\n## Clarifications needed\nUse Y.`),
		).toMatchObject({ ok: false, kind: "format", code: "clarifications-duplicate" });
	});

	test("does not accept a valid 79 percent blocked report even with matching evidence", () => {
		const parsed = diagnoseImplementationPieceReport(blockedReport("Use X."));
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) throw new Error("expected the blocked report to parse");
		const evaluation = evaluateImplementationConfidence(
			parsed.report.confidence,
			parseImplementationConfidenceCheckpoints([marker("initial", 79), marker("final", 79)].join("\n"), runId),
			parsed.report.status,
		);
		expect(evaluation).toMatchObject({
			confidenceEvidenceValid: true,
			confidenceGatePassed: false,
			minimumObservedConfidence: 79,
		});
		expect(
			isImplementationHandoffAccepted({
				confidenceEvidenceValid: evaluation.confidenceEvidenceValid,
				confidenceGatePassed: evaluation.confidenceGatePassed,
				documentUnchanged: true,
				executionStatus: "completed",
				ledgerUpdated: true,
				pieceStatus: parsed.report.status,
			}),
		).toBe(false);
	});
});
