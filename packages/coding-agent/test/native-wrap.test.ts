import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { Context } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runNativeWrap } from "../src/core/subagents/session-wrap.ts";

const notes = "# Failed [check](url)\r\n<script>fixed bounds</script>\nCheck passed";
const receipt = "role=custom_agent; state=completed; required=false; delivery=unacknowledged";
const report = {
	Successes: [3],
	Failures: [1],
	"Wasted effort": [],
	Checks: [1, 3],
	Decisions: [],
	Artifacts: [],
	"Next steps": [],
	Prevention: ["# [Check bounds](url)"],
	Continuation: ["<b>Inspect output</b>"],
};
const reflect = vi.fn<(context: Context) => Promise<string>>();
let cwd: string;
let retro: string;
let handoff: string;
let controller: AbortController;

beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "native-wrap-"));
	const file = `${new Date().toISOString().slice(0, 10)}-parser-fix.md`;
	retro = join(cwd, "docs/architecture/retrospectives", file);
	handoff = join(cwd, "docs/handoffs", file);
	controller = new AbortController();
	reflect.mockReset().mockResolvedValue(JSON.stringify(report));
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

function wrap(options: Partial<Parameters<typeof runNativeWrap>[0]> = {}) {
	return runNativeWrap({
		cwd,
		slug: "parser-fix",
		notes,
		signal: controller.signal,
		canPublish: () => true,
		reflect,
		...options,
	});
}

it("sends only numbered notes once and separates literal observations from advice in both files", async () => {
	const result = await wrap();
	expect(result.ok).toBe(true);
	expect(result.text).toContain("Created: docs/architecture/retrospectives/");
	expect(result.text).toContain("Created: docs/handoffs/");
	expect(result.text).not.toMatch(/bounds|Inspect output/);
	expect(reflect).toHaveBeenCalledTimes(1);
	const context = reflect.mock.calls[0][0];
	expect(context).toEqual({
		messages: [{ role: "user", content: expect.any(String), timestamp: expect.any(Number) }],
	});
	const prompt = String(context.messages[0].content);
	expect(prompt).toContain("1. # Failed [check](url)\n2. <script>fixed bounds</script>\n3. Check passed");
	expect(prompt).not.toContain(cwd);
	expect(prompt).not.toContain("parser-fix");
	const first = readFileSync(retro, "utf8");
	const second = readFileSync(handoff, "utf8");
	for (const body of [first, second]) {
		expect(body).toContain("    1. # Failed [check](url)\n    2. <script>fixed bounds</script>\n    3. Check passed");
		expect(body).toContain("interpretation only, not verified");
		expect(body).toContain("Checks: 1, 3");
		expect(body).toContain("Wasted effort: Unknown");
		expect(body).toContain("advisory suggestions, not evidence");
	}
	expect(first).toContain("    # [Check bounds](url)");
	expect(second).toContain("    <b>Inspect output</b>");
	expect((await wrap()).text).toContain("0/2 created");
	expect(reflect).toHaveBeenCalledTimes(1);
});

it("keeps receipts local and reports no project outcomes", async () => {
	expect((await wrap({ notes: "", receipts: Array(32).fill(receipt) })).ok).toBe(true);
	expect(reflect).not.toHaveBeenCalled();
	for (const path of [retro, handoff]) {
		const body = readFileSync(path, "utf8");
		expect(body).toContain(`    32. ${receipt}`);
		expect(body).toContain("Project results unknown");
		expect(body).toContain("Successes: Unknown");
		expect(body).toContain("Next steps: Unknown");
	}
});

it("rejects unsafe, mixed, empty or excessive inputs before reflection", async () => {
	for (const options of [
		{ slug: "../unsafe" },
		{ slug: "x".repeat(65) },
		{ notes: " \n" },
		{ notes: "a\0b" },
		{ notes: "a".repeat(12_001) },
		{ receipts: [receipt] },
		{ notes: "", receipts: Array(33).fill(receipt) },
		{ notes: "", receipts: [`${receipt}; project passed`] },
	]) {
		await expect(wrap(options)).rejects.toThrow();
	}
	symlinkSync(cwd, join(cwd, "docs"), "junction");
	await expect(wrap()).rejects.toThrow(/Unsafe/);
	expect(reflect).not.toHaveBeenCalled();
});

it("rejects invented claims with unrelated evidence, malformed references and unbounded responses", async () => {
	for (const response of [
		"not JSON",
		JSON.stringify({ ...report, summary: "Released", evidence: ["Check passed"] }),
		JSON.stringify({ ...report, Successes: [{ claim: "Released", line: 3 }] }),
		JSON.stringify({ ...report, Successes: [4] }),
		JSON.stringify({ ...report, Successes: [1, 1] }),
		JSON.stringify({ ...report, Successes: [], Failures: [], Checks: [] }),
		JSON.stringify({ ...report, Continuation: ["try\n# injected"] }),
		JSON.stringify({ ...report, Prevention: ["x".repeat(321)] }),
		JSON.stringify(report).padEnd(16_385),
	]) {
		reflect.mockResolvedValueOnce(response);
		await expect(wrap()).rejects.toThrow(/Invalid native wrap/);
	}
	expect(existsSync(join(cwd, "docs"))).toBe(false);
});

it("preserves a concurrent winner and retries only a missing sibling after partial publication", async () => {
	reflect.mockImplementationOnce(async () => {
		mkdirSync(dirname(handoff), { recursive: true });
		writeFileSync(handoff, "winner", { flag: "wx" });
		return JSON.stringify(report);
	});
	expect((await wrap()).text).toContain("1/2 created");
	expect(readFileSync(handoff, "utf8")).toBe("winner");
	const original = readFileSync(retro, "utf8");
	rmSync(handoff);
	const retry = await wrap({ notes: notes.replace("bounds", "dimensions") });
	expect(retry.text).toContain("Existing (not replaced): docs/architecture/retrospectives/");
	expect(readFileSync(retro, "utf8")).toBe(original);
	expect(readFileSync(handoff, "utf8")).toContain("dimensions");
	expect(reflect).toHaveBeenCalledTimes(2);
});

it("checks authorization before dispatch, after reflection and between publications", async () => {
	await expect(wrap({ canPublish: () => false })).rejects.toThrow(/no longer current/);
	expect(reflect).not.toHaveBeenCalled();
	let active = true;
	reflect.mockImplementationOnce(async () => {
		active = false;
		return JSON.stringify(report);
	});
	await expect(wrap({ canPublish: () => active })).rejects.toThrow(/no longer current/);
	expect(existsSync(join(cwd, "docs"))).toBe(false);
	const partial = await wrap({ canPublish: () => !existsSync(retro) });
	expect(partial.ok).toBe(false);
	expect(existsSync(retro)).toBe(true);
	expect(existsSync(handoff)).toBe(false);
});

it("does not publish if cancelled while awaiting reflection", async () => {
	reflect.mockImplementationOnce(async () => {
		controller.abort();
		return JSON.stringify(report);
	});
	await expect(wrap()).rejects.toMatchObject({ name: "AbortError" });
	await expect(wrap()).rejects.toMatchObject({ name: "AbortError" });
	expect(reflect).toHaveBeenCalledTimes(1);
	expect(existsSync(join(cwd, "docs"))).toBe(false);
});
