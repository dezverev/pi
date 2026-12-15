import { describe, expect, it } from "vitest";
import { LearningObservationRun, type LearningOutcome } from "../src/core/learning/observation.ts";

function check(run: LearningObservationRun, outcome: LearningOutcome, command = "npm run check"): void {
	run.begin({ tool: "bash", command })(outcome);
}

function recheck(run: LearningObservationRun, command = "npm run check"): void {
	check(run, "failure", command);
	run.begin({ tool: "edit" })("success");
	check(run, "success", command);
}

describe("one-run learning observations", () => {
	it.each([
		["npm run check", "npm", "check"],
		["npm test", "npm", "test"],
		["npm run test", "npm", "test"],
		["cargo check", "cargo", "check"],
		["cargo test", "cargo", "test"],
	])("retains only host facts for %s", (command, family, category) => {
		const run = new LearningObservationRun();
		check(run, "failure", command);
		run.begin({ tool: "edit" })("failure");
		check(run, "failure", command);
		run.begin({ tool: "write" })("success");
		check(run, "success", command);
		const snapshot = run.summary();
		expect(snapshot).toEqual({
			observations: [
				{ category, outcome: "failure" },
				{ category: "edit", outcome: "failure" },
				{ category, outcome: "failure" },
				{ category: "write", outcome: "success" },
				{ category, outcome: "success" },
			],
			omitted: 0,
			match: {
				category,
				keywords: [family, category],
				observation: `A ${category} failed. A file mutation succeeded. The same ${category} then passed. Cause unknown.`,
				occurrence: expect.stringMatching(/^[a-f0-9-]{36}$/),
			},
		});
		expect(JSON.stringify(snapshot)).not.toContain(command);
		expect(JSON.stringify(run)).toBe("{}");
		expect(run.summary()).toEqual(snapshot);
		recheck(run, command);
		expect(run.summary().match?.occurrence).not.toEqual(snapshot.match?.occurrence);
		const other = new LearningObservationRun();
		recheck(other, command);
		expect(other.summary().match?.occurrence).not.toEqual(snapshot.match?.occurrence);
	});

	it("omits composition, arguments and unknown commands without retaining input", () => {
		for (const suffix of [
			" && secret",
			";secret",
			" | secret",
			"\n",
			"\nsecret",
			" >file",
			" $(secret)",
			" /tmp/key",
		]) {
			const run = new LearningObservationRun();
			recheck(run, `npm test${suffix}`);
			check(run, "unknown", "private text");
			expect(run.summary()).toEqual({ observations: [{ category: "edit", outcome: "success" }], omitted: 3 });
		}
	});

	it.each(["timeout", "unknown", "success"] as const)("does not treat %s as failure", (outcome) => {
		const run = new LearningObservationRun();
		check(run, outcome);
		run.begin({ tool: "edit" })("success");
		check(run, "success");
		expect(run.summary().observations[0]).toEqual({ category: "check", outcome });
		expect(run.summary().match).toBeUndefined();
	});

	it.each(["failure", "timeout", "unknown"] as const)("rejects a mutation ending in %s", (outcome) => {
		const run = new LearningObservationRun();
		check(run, "failure");
		const finish = run.begin({ tool: "write" });
		finish(outcome);
		finish("success");
		check(run, "success");
		expect(run.summary().match).toBeUndefined();
	});

	it("cannot upgrade a timed-out retry with a duplicate success", () => {
		const run = new LearningObservationRun();
		check(run, "failure");
		run.begin({ tool: "edit" })("success");
		const retry = run.begin({ tool: "bash", command: "npm run check" });
		retry("timeout");
		retry("success");
		expect(run.summary().match).toBeUndefined();
		expect(run.summary().observations).toHaveLength(3);
	});

	it("requires a successful intervening mutation and ignores duplicate completions", () => {
		const run = new LearningObservationRun();
		run.begin({ tool: "edit" })("success");
		check(run, "failure");
		const edit = run.begin({ tool: "edit" });
		edit("failure");
		const retry = run.begin({ tool: "bash", command: "npm run check" });
		edit("success");
		retry("timeout");
		retry("success");
		check(run, "success");
		expect(run.summary().observations.map((entry) => entry.outcome)).toEqual([
			"success",
			"failure",
			"failure",
			"timeout",
			"success",
		]);
		expect(run.summary().match).toBeUndefined();
	});

	it.each(["npm run test", "cargo test", "npm test; echo done"])("breaks the sequence on %s", (command) => {
		const run = new LearningObservationRun();
		check(run, "failure", "npm test");
		run.begin({ tool: "edit" })("success");
		check(run, "success", command);
		expect(run.summary().match).toBeUndefined();
		check(run, "success", "npm test");
		expect(run.summary().match).toBeUndefined();
	});

	it("suppresses overlapping operations regardless of completion order or earlier matches", () => {
		const run = new LearningObservationRun();
		recheck(run);
		const first = run.begin({ tool: "edit" });
		expect(run.summary().match).toBeUndefined();
		const second = run.begin({ tool: "bash", command: "ignored" });
		second("success");
		first("success");
		recheck(run);
		expect(run.summary().match).toBeUndefined();
		expect(run.summary().omitted).toBe(5);
	});

	it("clears evidence permanently on invalidation, including outstanding callbacks", () => {
		const run = new LearningObservationRun();
		recheck(run);
		const finish = run.begin({ tool: "write" });
		run.invalidate();
		finish("success");
		recheck(run);
		expect(run.summary()).toEqual({ observations: [], omitted: 0 });
	});

	it("accepts exactly 32 observations then suppresses matches and counts overflow", () => {
		const run = new LearningObservationRun();
		for (let i = 0; i < 29; i++) check(run, "unknown");
		recheck(run);
		expect(run.summary().match).toBeDefined();
		recheck(run);
		expect(run.summary().observations).toHaveLength(32);
		expect(run.summary().omitted).toBe(3);
		expect(run.summary().match).toBeUndefined();
	});
});
