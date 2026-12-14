import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ManualJob, ManualOutcome } from "../src/core/subagents/manual-group.ts";
import { runSessionWrap } from "../src/core/subagents/workflows.ts";

const notes = "Draft saved. Review pending.";
const receipt = "reviewer: completed, acknowledged";
const report = {
	status: "completed" as const,
	summary: "Draft is available",
	findings: ["Review still pending"],
	recommendations: ["Request review"],
	evidence: ["Draft saved."],
	unresolved: ["Who reviews?"],
};
const done: ManualOutcome = {
	id: "one",
	durationMs: 2,
	state: "blocked",
	reason: "custom_agent_unresolved",
	text: "Draft is available",
	report,
};
const other: ManualOutcome = {
	id: "two",
	durationMs: 2,
	state: "completed",
	text: "Draft is available",
	report: { ...report, unresolved: [] },
};
const batch = vi.fn(async (_jobs: readonly ManualJob[]): Promise<readonly ManualOutcome[]> => [done, other]);
let cwd: string;
let retro: string;
let handoff: string;
let controller: AbortController;
function wrap(options: Partial<Parameters<typeof runSessionWrap>[0]> = {}) {
	return runSessionWrap({
		cwd,
		slug: "2-drafts",
		notes,
		signal: controller.signal,
		lookup: (role) => `project:${role}`,
		runBatch: batch,
		...options,
	});
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date("2026-01-01T23:30:00-03:00"));
	cwd = realpathSync(mkdtempSync(join(tmpdir(), "wrap-")));
	retro = join(cwd, "docs/architecture/retrospectives/2026-01-02-2-drafts.md");
	handoff = join(cwd, "docs/handoffs/2026-01-02-2-drafts.md");
	controller = new AbortController();
	batch.mockClear();
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(cwd, { recursive: true, force: true });
});

it("publishes separate private advisory files from explicit notes and preserves open checks", async () => {
	const result = await wrap();
	expect(result.ok).toBe(true);
	expect(result.text).toContain("Unresolved (advisory): Who reviews?");
	expect(result.text).toContain("Retrospective (advisory): Draft is available");
	expect(result.text).toContain("Exact next steps: Request review");
	expect(batch).toHaveBeenCalledExactlyOnceWith([
		{ agent: "project:retro", task: expect.stringContaining(notes), outputPath: retro, requireReadOnly: true },
		{ agent: "project:handoff", task: expect.stringContaining(notes), outputPath: handoff, requireReadOnly: true },
	]);
	const first = readFileSync(retro, "utf8");
	const second = readFileSync(handoff, "utf8");
	for (const field of ["What worked", "Failures", "Prevention", "Who reviews?", "Advisory", "    Draft saved.\n"]) {
		expect(first).toContain(field);
	}
	for (const field of ["Current state", "Artifacts", "Exact next steps", "outstanding checks", "Unknown", notes]) {
		expect(second).toContain(field);
	}
	expect(second).not.toContain("Who reviews?");
	if (process.platform !== "win32") expect(statSync(retro).mode & 0o777).toBe(0o600);
	expect(readdirSync(dirname(retro))).toHaveLength(1);
});

it("accepts receipts alone and bounds literal assignments at the notes limit", async () => {
	const receiptOnly = { ...other, report: { ...report, recommendations: ["Invented release"], evidence: [receipt] } };
	batch.mockResolvedValueOnce([receiptOnly, receiptOnly]);
	const result = await wrap({ notes: "", receipts: [receipt] });
	expect(result.ok).toBe(true);
	expect(result.text).not.toContain("Invented release");
	const body = readFileSync(handoff, "utf8");
	expect(body).toContain(receipt);
	expect(body).toContain("Project results are unknown");
	expect(body).not.toMatch(/Draft is available|Review still pending|Who reviews|Invented release/);
	await wrap({ slug: "a".repeat(64), notes: notes.padEnd(12_000, "x"), receipts: [receipt] });
	for (const job of batch.mock.calls[1][0]) {
		if (!("task" in job)) throw new Error("Unexpected critic");
		expect(job.task).toContain(`${notes.padEnd(12_000, "x")}\n\n${receipt}`);
		expect(job.task.length).toBeLessThanOrEqual(16_000);
	}
});

it("never treats an unacknowledged receipt as acknowledgment", async () => {
	batch.mockResolvedValueOnce([{ ...other, report: { ...report, evidence: ["acknowledged"] } }]);
	const result = await wrap({ notes: "", receipts: ["role=custom_agent; delivery=unacknowledged"] });
	expect(result.text).toContain("unsupported evidence");
	expect(existsSync(retro)).toBe(false);
});

it("refuses missing or excessive material, invalid names and unavailable bindings before dispatch", async () => {
	for (const slug of ["", "-a", "a-", "A", "a--b", "../a", "a".repeat(65)])
		await expect(wrap({ slug })).rejects.toThrow();
	await expect(wrap({ notes: " ", receipts: [""] })).rejects.toThrow(/notes/);
	await expect(wrap({ notes: "x".repeat(12_001) })).rejects.toThrow();
	await expect(wrap({ receipts: ["x".repeat(513)] })).rejects.toThrow();
	await expect(wrap({ lookup: () => undefined })).rejects.toThrow();
	await expect(wrap({ lookup: () => "project:same" })).rejects.toThrow();
	controller.abort();
	await expect(wrap()).rejects.toThrow();
	expect(batch).not.toHaveBeenCalled();
	expect(readdirSync(cwd)).toEqual([]);
});

it("does not promote blocked, filtered, missing, thin or fabricated advisories", async () => {
	const failures: ManualOutcome[] = [
		{ ...done, report: { ...report, status: "blocked" } },
		{ ...done, state: "failed", reason: "report_truncated" },
		{ ...done, state: "failed", reason: "verification_filtered" },
		{ ...done, state: "cancelled" },
		{ ...other, report: undefined },
		{ ...other, text: "" },
		{ ...other, report: { ...report, findings: [] } },
		...[[], [" "], ["invented"], ["Draft saved.", "invented"]].map((evidence) => ({
			...other,
			report: { ...report, evidence },
		})),
	];
	for (const failure of failures) {
		batch.mockResolvedValueOnce([failure]);
		const result = await wrap();
		expect(result.ok).toBe(false);
		expect(result.text).toContain("0/2 created");
		expect(result.text).toContain("missing outcome");
	}
	batch.mockRejectedValueOnce(new Error("unavailable"));
	expect((await wrap()).ok).toBe(false);
	expect(readdirSync(cwd)).toEqual([]);
});

it("retries only a missing sibling, never counts existing files as new", async () => {
	batch.mockResolvedValueOnce([done]);
	expect((await wrap()).text).toContain("Failed: docs/handoffs/2026-01-02-2-drafts.md");
	const original = readFileSync(retro);
	expect(existsSync(handoff)).toBe(false);
	const retry = await wrap();
	expect(retry.ok).toBe(false);
	expect(retry.text).toContain("Existing (not replaced): docs/architecture/retrospectives/");
	expect(batch.mock.calls[1][0]).toEqual([expect.objectContaining({ outputPath: handoff })]);
	expect(readFileSync(retro)).toEqual(original);
	expect((await wrap()).text).toContain("0/2 created");
	expect(batch).toHaveBeenCalledTimes(2);
});

it("refuses linked or non-directory ancestors and linked destinations before launch", async () => {
	mkdirSync(dirname(handoff), { recursive: true });
	symlinkSync(join(cwd, "absent"), handoff);
	await expect(wrap()).rejects.toThrow(/Unsafe/);
	symlinkSync(dirname(handoff), join(cwd, "docs/architecture"), "dir");
	await expect(wrap()).rejects.toThrow(/directory/);
	mkdirSync(join(cwd, "nested"));
	writeFileSync(join(cwd, "nested/docs"), "file");
	await expect(wrap({ cwd: join(cwd, "nested") })).rejects.toThrow(/directory/);
	expect(batch).not.toHaveBeenCalled();
});

it("preserves racing files and refuses newly linked ancestors at publication", async () => {
	batch.mockImplementationOnce(async () => {
		mkdirSync(dirname(retro), { recursive: true });
		writeFileSync(retro, "winner");
		symlinkSync(cwd, dirname(handoff), "dir");
		return [done, other];
	});
	expect((await wrap()).text).toContain("0/2 created");
	expect(readFileSync(retro, "utf8")).toBe("winner");
	expect(readdirSync(cwd)).toEqual(["docs"]);
});

it("reports a publication collision independently and keeps full open checks in the sibling", async () => {
	const unresolved = ["a".repeat(2000), "second check"];
	batch.mockImplementationOnce(async () => {
		mkdirSync(dirname(handoff), { recursive: true });
		writeFileSync(handoff, "winner");
		return [{ ...done, report: { ...report, unresolved } }, other];
	});
	const result = await wrap();
	expect(result.ok).toBe(false);
	expect(result.text).toContain("1/2 created");
	expect(result.text).toContain("full list in file");
	expect(result.text).toContain("exclusive publication refused");
	expect(readFileSync(handoff, "utf8")).toBe("winner");
	expect(readFileSync(retro, "utf8")).toContain("second check");
});

it("never publishes after cancellation", async () => {
	batch.mockImplementationOnce(async () => {
		controller.abort();
		return [done, other];
	});
	expect((await wrap()).text).toContain("cancelled");
	expect(readdirSync(cwd)).toEqual([]);
});
