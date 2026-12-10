import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { IMPLEMENTATION_DOC_ROOT, resolveImplementationArtifacts } from "../src/core/subagents/implementation-docs.ts";
import {
	diagnoseImplementationPieceReport,
	evaluateImplementationConfidence,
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
		expect(
			diagnoseImplementationPieceReport(
				"## Status\nblocked\n\n## Confidence\n79%\n\n## Low-confidence reason\nValidation is not available.\n\n## Clarifications needed\nNone at this time.",
			),
		).toMatchObject({ ok: false, kind: "semantic", code: "clarifications-not-actionable" });
	});
});
