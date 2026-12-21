import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	formatImplementationConfidenceVerification,
	getImplementationConfidenceMarkerPrompt,
} from "../src/core/subagents/implementation.ts";
import { IMPLEMENTATION_DOC_ROOT, resolveImplementationArtifacts } from "../src/core/subagents/implementation-docs.ts";
import {
	diagnoseImplementationConfidenceCheckpoints,
	diagnoseImplementationConfidenceDelta,
	diagnoseImplementationPieceReport,
	evaluateImplementationConfidence,
	isImplementationHandoffAccepted,
} from "../src/core/subagents/implementation-piece.ts";
import {
	getImplementationGuidelines,
	getImplementationInstructions,
} from "../src/core/subagents/implementation-prompt.ts";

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

	test("refuses an implementation ledger sharing an inode with a workspace file", async () => {
		const artifacts = await resolveImplementationArtifacts(cwd, doc);
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers", "nested"), { recursive: true });
		writeFileSync(join(cwd, "source.ts"), "unrelated");
		linkSync(join(cwd, "source.ts"), artifacts.ledger.absolute);
		await expect(artifacts.ledger.read()).rejects.toThrow("hard links");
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

test.each([false, true])("worker write scope follows the approved piece (debugging: %s)", (debugging) => {
	const worker = getImplementationInstructions(debugging);
	expect(worker).not.toContain("Never write outside the repository");
	expect(worker).toContain("explicitly authorize edits in another repository or directory");
	expect(worker).toContain("A path mentioned for reference is not write permission");
	expect(worker).toContain("Keep the design read-only and the ledger in the launch repository");
	expect(worker).toContain("temporary files and directories outside the repository without separate approval");
	expect(worker).toContain("clean them up even on failure");
	expect(worker).toContain("change machine/user config, or mutate Git");
	expect(worker).toContain('using the literal label "current"');
	expect(worker).not.toContain("supplied run ID");
	expect(worker).toContain("Immediately before returning, inspect the ledger");
	expect(worker).toContain("Correct marker formatting only");
	expect(worker).toContain("Never add, remove, reorder, or change scores");
});

// #13: the native run ID is no longer a worker input.
test("launch guidance gives literal standalone marker examples and check-before-return instructions", () => {
	const prompt = getImplementationConfidenceMarkerPrompt();
	expect(prompt).not.toContain("run ID");
	const examples = prompt.split("\n").filter((line) => line.startsWith("<!-- implementationsubagent-confidence:"));
	expect(examples).toEqual([
		"<!-- implementationsubagent-confidence:current:initial:85% -->",
		"<!-- implementationsubagent-confidence:current:milestone-1:85% -->",
		"<!-- implementationsubagent-confidence:current:final:85% -->",
	]);
	expect(diagnoseImplementationConfidenceDelta(undefined, Buffer.from(examples.join("\n"))).ok).toBe(true);
	expect(prompt).toContain("Before returning, check this run's marker formatting and order");
	expect(prompt).toContain("never change scores, phases, or stop history");
});

describe("implementation debugging policy", () => {
	test("defaults to stopping for diagnosis and capping confidence on unexplained failure", () => {
		const parent = getImplementationGuidelines("medium");
		expect(parent).toEqual(getImplementationGuidelines("medium", false));
		expect(parent.join("\n")).toContain("must stop after the piece or when debugging is needed");

		const worker = getImplementationInstructions(false);
		expect(worker).toMatch(/Do not debug failures, .*or call debuggersubagent/);
		expect(worker).toContain("If diagnosis is needed, stop");
		expect(worker).toMatch(/ambiguity, unexplained failure, .*caps confidence at 79%/);
	});

	test("allows same-piece diagnosis only when the child has the debugger", () => {
		const parent = getImplementationGuidelines("medium", true).join("\n");
		expect(parent).toContain("If debuggersubagent is available to the child");
		expect(parent).toContain("diagnose, fix, and recheck in-scope failures in the same piece");
		expect(parent).toContain("Otherwise the child must stop when diagnosis is needed");
		expect(parent).not.toContain("or when debugging is needed");
		expect(parent).toContain("Advance only when handoffAccepted=true");
	});

	test("lets the worker investigate before applying the failure cap without relaxing the confidence gate", () => {
		const worker = getImplementationInstructions(true);
		expect(worker).not.toMatch(/Do not debug failures|If diagnosis is needed, stop/);
		expect(worker).not.toContain("ambiguity, unexplained failure,");
		expect(worker).toMatch(/A first failure alone does not cap confidence: 80–89% .*focused check is failing/);
		expect(worker).toMatch(/At the final checkpoint, .*80–89% means criteria and focused checks pass/);
		expect(worker).toContain("If debuggersubagent is unavailable, stop and return blocked");
		expect(worker).toContain("Log unexpected results and reassess confidence");
		expect(worker).toContain("Handle routine errors locally");
		expect(worker).toMatch(/substantial unexplained failure, call debuggersubagent .*scoped, sanitized evidence/);
		expect(worker).toContain("Never send diagnostic evidence to readsubagent");
		expect(worker).toContain("confirm the diagnosis yourself, fix only within the approved scope");
		expect(worker).toContain("rerun the original focused check, and continue the same piece");
		expect(worker).toMatch(/requires out-of-scope work, or cannot be verified, .*return blocked with evidence/);
		expect(worker).toMatch(/failure still unexplained after bounded investigation, .*caps confidence at 79%/);
		expect(worker).toContain("Below 80% at any checkpoint, stop immediately");
		expect(worker).toContain("Report the minimum score from this run");
	});
});

// #13: attribution comes from the leased worker's append, never from a model-supplied ID.
describe("native implementation confidence delta", () => {
	const initial = "<!-- implementationsubagent-confidence:current:initial:92% -->";
	const milestone = "<!-- implementationsubagent-confidence:current:milestone-1:83% -->";
	const final = "<!-- implementationsubagent-confidence:current:final:91% -->";
	const markers = [initial, milestone, final].join("\n");
	const foreign = "01956ea8-2b91-7cda-96b2-99c803cbea34";
	const labeled = markers.replaceAll("current", foreign);
	const ownerless = markers.replaceAll("current:", "");
	const low = milestone.replace("83%", "70%");
	const append = (before: string, added: string) =>
		diagnoseImplementationConfidenceDelta(Buffer.from(before), Buffer.from(before + added));

	test("reuses current across CRLF appends without inheriting checkpoints or a prior low", () => {
		const before = `${markers.replace("83%", "72%").replaceAll("\n", "\r\n")}\r\n`;
		const added = [`## Stage ${foreign}`, `Prose: ${initial}`, `> ${milestone}`, `  ${initial}`, `\t${final}`];
		const evidence = append(before, added.join("\r\n"));
		expect(evidence).toEqual({
			ok: true,
			checkpoints: [
				{ phase: "initial", score: 92 },
				{ phase: "final", score: 91 },
			],
		});
		expect(evaluateImplementationConfidence(91, evidence, "completed").confidenceGatePassed).toBe(true);
	});

	test.each([
		["a fresh UUIDv7", labeled],
		["a fresh non-UUID", markers.replaceAll("current", "new.run_2")],
		["an omitted label", ownerless],
		["an empty label", markers.replaceAll("current", "")],
	])("binds %s without rewriting bytes or relaxing the keyed helper", (_, added) => {
		const before = `${markers.replaceAll("current", "older")}\n## Heading mentions ${foreign}`;
		const text = `${before}\r\n${added}`;
		const after = Buffer.from(text);
		const evidence = diagnoseImplementationConfidenceDelta(Buffer.from(before), after);
		expect(evidence).toMatchObject({ ok: true, ownerCorrected: true });
		const result = evaluateImplementationConfidence(83, evidence, "completed");
		expect(result).toMatchObject({ confidenceGatePassed: true, confidenceCheckpointCount: 3 });
		expect(result.confidenceError).toBeUndefined();
		const visible = formatImplementationConfidenceVerification(result, 83, evidence.ok && evidence.ownerCorrected);
		expect(visible.join("\n")).toContain("Automatically bound");
		expect(visible.join("\n")).not.toContain(foreign);
		expect(after.toString("utf8")).toBe(text);
		expect(diagnoseImplementationConfidenceCheckpoints(text, "current")).toMatchObject({ ok: false });
	});

	test.each([
		["", markers],
		["prior text", `\n${markers}`],
		["prior text\r", `\n${markers}`],
		["prior text\n", markers],
		["prior text\r\n  ", labeled],
		["\uFEFF", labeled],
	])("accepts complete new lines after %j", (before, added) => {
		expect(append(before, added).ok).toBe(true);
	});

	test.each([
		["unchanged ledger", markers, ""],
		["prose-only append", markers, `\n## More\nProse: ${initial}`],
		["earlier initial", `${initial}\n`, final],
		["marker joined to prose", "existing text", `${initial}\n${final}`],
		["completed old fragment", initial.slice(0, -4), `${initial.slice(-4)}\n${final}`],
	])("never credits history for %s", (_, before, added) => {
		expect(append(before, added)).toMatchObject({ ok: false, code: "confidence-checkpoint-missing" });
	});

	test.each(["history\r\n  ", "\uFEFF"])("never skips low scores after indentation in %j", (history) => {
		const added = [initial.replace("92%", "70%"), initial, final].join("\r\n");
		expect(append(history, added)).toMatchObject({ ok: false, code: "confidence-checkpoint-duplicate" });
		expect(append(history, added.replace("70%", "70"))).toMatchObject({
			ok: false,
			code: "confidence-marker-malformed",
		});
	});

	test("requires byte-preserved history, including its original line endings", () => {
		const before = Buffer.from("keep\r\n");
		for (const after of [Buffer.from(`keep\n${markers}`), Buffer.from(labeled), undefined]) {
			expect(diagnoseImplementationConfidenceDelta(before, after)).toMatchObject({
				ok: false,
				code: "confidence-history-replaced",
			});
		}
	});

	test.each([
		["explicit replay", labeled, labeled, "confidence-owner-replayed"],
		["case variant replay", labeled, labeled.replaceAll(foreign, foreign.toUpperCase()), "confidence-owner-replayed"],
		["two explicit IDs", "", `${labeled}\n${final.replace("current", "other")}`, "confidence-owner-conflict"],
		["foreign low", "", `${markers}\n${low.replace("current", foreign)}`, "confidence-owner-conflict"],
		["mixed ownerless", "", `${initial}\n${final.replace("current:", "")}`, "confidence-owner-conflict"],
		["malformed extra", "", `${markers}\n${initial} extra`, "confidence-marker-malformed"],
		["malformed low", "", `${markers}\n${low.replace("<!-- ", "<!--")}`, "confidence-marker-malformed"],
		["bad separator", "", `${markers}\n${low.replace("confidence:", "confidence ")}`, "confidence-marker-malformed"],
		["split low", "", markers.replace(milestone, low.replace("<!-- ", "<!--\r\n  ")), "confidence-marker-malformed"],
		["extra hyphen", "", markers.replace(milestone, low.replace("<!--", "<!---")), "confidence-marker-malformed"],
		["invalid score", "", labeled.replace("83%", "101%"), "confidence-marker-malformed"],
		["duplicate", "", `${markers}\n${final}`, "confidence-checkpoint-duplicate"],
		["reordered", "", `${final}\n${initial}`, "confidence-checkpoint-sequence-invalid"],
		["gap", "", ownerless.replace("milestone-1", "milestone-2"), "confidence-checkpoint-sequence-invalid"],
		["continued after low", "", labeled.replace("92%", "74%"), "confidence-continued-after-low"],
		["recovered low", "", ownerless.replace("83%", "79%"), "confidence-continued-after-low"],
	])("rejects %s without echoing ledger data", (_, history, added, code) => {
		const result = evaluateImplementationConfidence(83, append(`${history}\n`, added), "completed");
		expect(result).toMatchObject({ confidenceGatePassed: false, confidenceErrorCode: code });
		expect(result.confidenceError).not.toContain(foreign);
	});

	// #13: any wrap in the reserved name still has to account for the low checkpoint.
	test("rejects a low score hidden by a line break anywhere in the reserved comment name", () => {
		for (let i = low.indexOf("implementation"); i <= low.indexOf(":current"); i++) {
			const wrapped = `${low.slice(0, i)}\r\n  ${low.slice(i)}`;
			expect(append("", markers.replace(milestone, wrapped))).toMatchObject({
				ok: false,
				code: "confidence-marker-malformed",
			});
		}
	});

	test("keeps minimum and threshold gates after rebinding", () => {
		expect(evaluateImplementationConfidence(91, append("", labeled), "completed")).toMatchObject({
			confidenceGatePassed: false,
			confidenceErrorCode: "confidence-minimum-mismatch",
			minimumObservedConfidence: 83,
		});
		const stopped = append("", ownerless.replace("91%", "79%"));
		expect(evaluateImplementationConfidence(79, stopped, "blocked")).toMatchObject({
			confidenceEvidenceValid: true,
			confidenceGatePassed: false,
			confidenceErrorCode: "confidence-below-threshold",
		});
	});
});

describe("implementation confidence evidence", () => {
	const runId = "fixture-run";
	const marker = (phase: string, score: number) =>
		`<!-- implementationsubagent-confidence:${runId}:${phase}:${score}% -->`;
	const evaluate = (lines: string[], confidence: number) => {
		const evidence = diagnoseImplementationConfidenceCheckpoints(lines.join("\n"), runId);
		return evaluateImplementationConfidence(confidence, evidence, "completed");
	};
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

	// #11: a run heading is not a checkpoint.
	test("counts only exact current-run markers in cumulative CRLF ledgers with nested run headings", () => {
		const ledger = [
			`# Previous run ${runId}-previous`,
			"<!-- implementationsubagent-confidence:fixture-run-previous:initial:70% -->",
			"<!-- implementationsubagent-confidence:fixture-run-previous:final:70% -->",
			`## Current run heading mentions ${runId} in prose`,
			`Prose mentions ${marker("initial", 90)} but is not a standalone marker.`,
			`> A quoted marker: ${marker("milestone-9", 90)}`,
			`  ${marker("initial", 92)}`,
			"### Nested checkpoint detail",
			`\t${marker("milestone-1", 87)}`,
			`\t${marker("final", 91)}`,
		].join("\r\n");
		const evidence = diagnoseImplementationConfidenceCheckpoints(ledger, runId);
		expect(evidence).toEqual({
			ok: true,
			checkpoints: [
				{ phase: "initial", score: 92 },
				{ phase: "milestone-1", score: 87 },
				{ phase: "final", score: 91 },
			],
		});
	});

	test.each([
		{
			label: "missing current evidence",
			lines: [
				`# Run ${runId} only appears in a heading`,
				"<!-- implementationsubagent-confidence:fixture-run-foreign:initial:90% -->",
				`Prose mentions ${runId}.`,
			],
			code: "confidence-checkpoint-missing",
		},
		{
			label: "malformed current marker alongside valid markers",
			lines: [
				marker("initial", 90),
				marker("final", 101),
				"<!-- implementationsubagent-confidence:other-run:final:90% -->",
			],
			code: "confidence-marker-malformed",
		},
		{
			label: "malformed low score must not be skipped",
			lines: [marker("initial", 90), marker("milestone-1", 70).replace("<!-- ", "<!--"), marker("final", 90)],
			code: "confidence-marker-malformed",
		},
		{
			label: "missing separator before the current run ID",
			lines: [
				marker("initial", 90),
				marker("milestone-1", 70).replace("confidence:", "confidence "),
				marker("final", 90),
			],
			code: "confidence-marker-malformed",
		},
		{
			label: "malformed current marker missing the run separator",
			lines: [
				marker("initial", 90),
				`<!-- implementationsubagent-confidence:${runId} final:90% -->`,
				marker("final", 90),
			],
			code: "confidence-marker-malformed",
		},
		{
			label: "duplicate checkpoint phase",
			lines: [marker("initial", 90), marker("initial", 90), marker("final", 90)],
			code: "confidence-checkpoint-duplicate",
		},
		{
			label: "nonsequential milestone",
			lines: [marker("initial", 90), marker("milestone-2", 90), marker("final", 90)],
			code: "confidence-checkpoint-sequence-invalid",
		},
		{
			label: "work after low confidence",
			lines: [marker("initial", 79), marker("milestone-1", 79), marker("final", 79)],
			code: "confidence-continued-after-low",
		},
		{
			label: "confidence recovery after low checkpoint",
			lines: [marker("initial", 90), marker("milestone-1", 79), marker("final", 81)],
			code: "confidence-continued-after-low",
		},
	])("fails closed with a useful current-run diagnostic for $label", ({ lines, code }) => {
		const evidence = diagnoseImplementationConfidenceCheckpoints(lines.join("\n"), runId);
		expect(evidence).toMatchObject({ ok: false, code });
		if (evidence.ok) throw new Error("expected invalid confidence evidence");
		expect(evidence.message).toMatch(/current-run|standalone|marker|checkpoint|Confidence/iu);
		expect(evidence.message).not.toContain(lines.join("\n"));
		expect(evaluate(lines, 90)).toMatchObject({
			confidenceGatePassed: false,
			confidenceEvidenceValid: false,
			confidenceErrorCode: code,
		});
	});

	test("reports a mismatched report minimum through the structured evaluation diagnostic", () => {
		const evaluation = evaluate([marker("initial", 92), marker("milestone-1", 87), marker("final", 91)], 91);
		expect(evaluation).toMatchObject({
			confidenceEvidenceValid: false,
			confidenceGatePassed: false,
			confidenceErrorCode: "confidence-minimum-mismatch",
			minimumObservedConfidence: 87,
		});
		expect(evaluation.confidenceError).toContain("Report confidence 91% does not match");
		const visible = formatImplementationConfidenceVerification(evaluation, 91);
		expect(visible).toContain(
			"- Confidence rejected [confidence-minimum-mismatch]: Report confidence 91% does not match the minimum current-run ledger confidence 87%.",
		);
		expect(visible.join("\n")).toContain("confidenceEvidenceValid=false; confidenceGatePassed=false");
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
		["## Status\nneeds-decomposition\n## Confidence\n85%\n20%", "confidence-value-format"],
		// #13: a malformed second score is still contradictory evidence.
		["## Status\ncompleted\n## Confidence\n85%\n70 %", "confidence-value-format"],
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
			diagnoseImplementationConfidenceCheckpoints([marker("initial", 79), marker("final", 79)].join("\n"), runId),
			parsed.report.status,
		);
		expect(evaluation).toMatchObject({
			confidenceEvidenceValid: true,
			confidenceGatePassed: false,
			confidenceErrorCode: "confidence-below-threshold",
			minimumObservedConfidence: 79,
		});
		expect(evaluation.confidenceError).toContain("below the required 80% threshold");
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
