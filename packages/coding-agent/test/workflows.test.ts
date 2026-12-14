import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { ManualJob, ManualOutcome } from "../src/core/subagents/manual-group.ts";
import { planWorkflow, runWorkflow } from "../src/core/subagents/workflows.ts";

const agents = new Map([
	["a", "global:first"],
	["b", "project:second"],
	["project:a", "project:a"],
	["global:b", "global:b"],
	["perf", "project:profile"],
	["engine", "global:boundary"],
	["asset", "project:mechanical"],
]);
const lookup = (name: string) => agents.get(name);
const cwd = resolve(tmpdir(), "synthetic-workspace");
const advisory = {
	status: "completed" as const,
	summary: "mechanical details",
	findings: [],
	evidence: ["measurement: width=3 m"],
	recommendations: [],
	unresolved: [],
};
const first: ManualOutcome = {
	id: "j1",
	durationMs: 17,
	state: "completed",
	report: advisory,
	text: "secret preflight",
};
function visual(blind: boolean, verdict: "pass" | "fail"): ManualOutcome {
	return {
		id: "j2",
		durationMs: 41,
		state: "completed",
		text: "review text",
		report: {
			blind,
			images: [],
			review: {
				verdict,
				views: [],
				receipts: [],
				strengths: [],
				improvements: [],
				mean: 7,
				primary: 7,
				fatalCount: 0,
				failedChecks: [],
				passScore: 7,
				primaryPassScore: 7,
			},
		},
	};
}

describe("fanout", () => {
	const plan = (args: string) => planWorkflow("fanout", args, cwd, lookup);
	it("keeps shared text literal even when it includes distinct assignment syntax", () => {
		const task = "@file:  $1\n;; b: do -- not expand";
		expect(plan(`project:a, b global:b -- ${task}`).jobs).toEqual([
			{ agent: "project:a", task },
			{ agent: "project:second", task },
			{ agent: "global:b", task },
		]);
		expect(plan("project:a b").jobs[0].task).toContain("standard audit");
		expect(plan("perf -- check").jobs[0].cargoGpu).toBe(true);
	});
	it("preserves qualified IDs, repeated roles and per-job punctuation", () => {
		expect(plan("project:a: first -- A:B ;; b: $@  two ;; b:third").jobs).toEqual([
			{ agent: "project:a", task: "first -- A:B" },
			{ agent: "project:second", task: "$@  two" },
			{ agent: "project:second", task: "third" },
		]);
	});
	it("fails closed before execution for invalid, unavailable, redirected and oversized jobs", () => {
		expect(plan(Array(16).fill("a").join(",")).jobs).toHaveLength(16);
		for (const input of [
			"",
			"-- text",
			"a,,b",
			"a unknown",
			"a: ok ;; b:",
			"a: one ;; project:a",
			"a: one ;;",
			Array(17).fill("a").join(" "),
			Array(17).fill("a: one").join(";;"),
			`a -- ${"x".repeat(16001)}`,
		])
			expect(() => plan(input)).toThrow();
		expect(() => planWorkflow("fanout", "project:a", cwd, () => "global:a")).toThrow();
	});
	it("keeps every outcome visible despite failures, cancellation and long reports", async () => {
		const result = await runWorkflow(plan("a,b,a"), async () => [
			{ ...first, text: `${"x".repeat(15_000)}late finding` },
			{ ...first, id: "j2", state: "failed", reason: "transport", report: { ...advisory, unresolved: ["budget"] } },
			{ ...first, id: "j3", state: "cancelled", reason: "abort" },
		]);
		expect(result.ok).toBe(false);
		expect(result.text).toContain("PARTIAL / FAILED — 1/3");
		expect(result.text).toContain("[j1] 17ms — completed");
		expect(result.text).toContain("[j2] 17ms — failed");
		expect(result.text).toContain("Reason: transport");
		expect(result.text).toContain("Unresolved: budget");
		expect(result.text).toContain("[j3] 17ms — cancelled");
		expect(result.text).toContain("late finding");
		expect(result.text).not.toContain("[truncated]");
	});
});

it("closeout audits boundaries and perf, conditionally adds assets and never follows links", () => {
	const root = mkdtempSync(join(tmpdir(), "workflow-"));
	try {
		const plan = (scope: string) => planWorkflow("closeout-audit", scope, root, lookup).jobs;
		const jobs = plan("branch");
		expect(jobs).toEqual([
			{ agent: "global:boundary", task: expect.stringMatching(/boundary.*cross-project.*branch/) },
			{ agent: "project:profile", task: expect.stringMatching(/matched.*budget.*branch/), cargoGpu: true },
		]);
		expect(plan("--with-assets")[2].agent).toBe("project:mechanical");
		const assets = join(root, "assets");
		const other = join(root, "other");
		mkdirSync(other);
		writeFileSync(join(other, "file.glb"), "");
		symlinkSync(other, assets, "dir");
		expect(plan("")).toHaveLength(2);
		rmSync(assets);
		mkdirSync(join(assets, "models"), { recursive: true });
		symlinkSync(other, join(assets, "linked"), "dir");
		expect(plan("not--with-assets")).toHaveLength(2);
		writeFileSync(join(assets, "models", "found.GLB"), "");
		expect(plan("")[2].task).toMatch(/numerical.*bounds.*rig.*collision/);
	} finally {
		rmSync(root, { force: true, recursive: true });
	}
});

describe("asset-review", () => {
	const args = "slug.glb | one.PNG, sub/two.jpeg | ref.jpg -- owner  $1 -- brief | here";
	const plan = planWorkflow("asset-review", args, cwd, lookup);
	it("validates the owner fields before preparing the first call", () => {
		for (const input of [
			"a | p.png -- brief",
			"a | p.gif | q.png -- brief",
			"a | p.png | -- brief",
			"a | p.png | q.png --",
			`a | p.png | ${Array(13).fill("q.jpg").join(",")} -- brief`,
			`a | p.png | q.png -- ${"x".repeat(3001)}`,
		])
			expect(() => planWorkflow("asset-review", input, cwd, lookup)).toThrow();
	});
	it("sends only the separately sealed owner fields and reports both jobs", async () => {
		const run = vi
			.fn<(jobs: readonly ManualJob[]) => Promise<ManualOutcome[]>>()
			.mockResolvedValueOnce([first])
			.mockResolvedValueOnce([visual(true, "pass")]);
		const result = await runWorkflow(plan, run);
		expect(run.mock.calls).toEqual([
			[
				[
					{
						agent: "project:mechanical",
						requireReadOnly: true,
						task: expect.stringMatching(/bounds.*budget.*measurement: width=3 m.*slug.glb/),
					},
				],
			],
			[
				[
					{
						brief: "owner  $1 -- brief | here",
						captures: [join(cwd, "one.PNG"), join(cwd, "sub/two.jpeg")],
						references: [join(cwd, "ref.jpg")],
					},
				],
			],
		]);
		expect(result.ok).toBe(true);
		expect(result.text).toContain("COMPLETE — 2/2");
		expect(result.text).toContain("secret preflight");
		expect(result.text).toContain("visual-critic [j2] 41ms");
	});
	it("skips the critic for blocked, unresolved or unavailable evidence", async () => {
		const cases: ManualOutcome[] = [
			{ ...first, state: "blocked" },
			{ ...first, report: { ...advisory, status: "blocked" } },
			{ ...first, report: { ...advisory, unresolved: ["rig"] } },
			{ ...first, report: { ...advisory, evidence: [] } },
			...[
				"",
				"no measurements available",
				"asset3.glb",
				"measurement: 3",
				"measurement: width=1e999 m",
				"measurement: x=NaN",
				"measurement: x=3 m unavailable",
			].map((item) => ({
				...first,
				report: { ...advisory, evidence: [item] },
			})),
			{ ...first, report: { ...advisory, findings: ["VERDICT: blocked"] } },
			{ ...first, report: undefined },
			{ ...first, text: "" },
			{ ...first, text: "summary\n Verdict: BLOCKED" },
		];
		for (const outcome of cases) {
			const run = vi.fn(async () => [outcome]);
			const result = await runWorkflow(plan, run);
			expect(run).toHaveBeenCalledTimes(1);
			expect(result.ok).toBe(false);
			expect(result.text).toContain("visual-critic: SKIPPED");
		}
	});
	it("cannot pass on a missing, non-blind, incomplete or failed critic", async () => {
		const incomplete: ManualOutcome = {
			...first,
			report: { blind: true, images: [], review: { verdict: "incomplete", missingEvidence: ["view"] } },
		};
		for (const critic of [visual(false, "pass"), visual(true, "fail"), incomplete, undefined]) {
			const result = await runWorkflow(plan, async ([job]) => {
				if ("agent" in job) return [first];
				if (!critic) throw new Error("unavailable");
				return [critic];
			});
			expect(result.ok).toBe(false);
			expect(result.text).toContain("PARTIAL / FAILED — 1/2");
			expect(result.text).toContain("secret preflight");
		}
	});
});
