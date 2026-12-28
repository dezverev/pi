import { link, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { evidenceOnlyGuard, ledgerOnlyTrace } from "../src/core/subagents/activity.ts";
import { createEditTool } from "../src/core/tools/edit.ts";
import { mutationGuard, mutationObserver } from "../src/core/tools/file-mutation-queue.ts";
import { createWriteTool } from "../src/core/tools/write.ts";

let cwd: string;
const path = "log book.md";
const toolCallId = "native-1";

beforeEach(async () => {
	cwd = await realpath(await mkdtemp(join(tmpdir(), "ledger-trace-")));
});
afterEach(async () => {
	await rm(cwd, { recursive: true, force: true });
});

function running(toolName: string, requested = path, native = true) {
	const absolute = join(cwd, path);
	const trace = ledgerOnlyTrace(cwd, { path, absolute }, () => native, "observed");
	const args = { path: requested };
	const block = fauxToolCall(toolName, args, { id: toolCallId });
	trace.record({ type: "message_end", message: fauxAssistantMessage([block]) });
	trace.record({ type: "tool_execution_start", toolName, toolCallId, args });
	return {
		...trace,
		absolute,
		end(isError = false) {
			trace.record({
				type: "tool_execution_end",
				toolName,
				toolCallId,
				isError,
				durationMs: 1,
				result: { content: [], details: { selectedPath: path } },
			});
			return trace.failure();
		},
	};
}

// #19: an authorized shell call ends split eligibility, not the recovery worker's mutation guard.
describe("evidence-only corrections", () => {
	it("allows a fallback ledger edit but stops the same spelling from editing a real sibling", async () => {
		const requested = "log\u00a0book.md";
		const absolute = join(cwd, path);
		await writeFile(absolute, "before");
		const guard = evidenceOnlyGuard(cwd, absolute, ["echo check"]);
		const args = { path: requested, edits: [{ oldText: "before", newText: "after" }] };
		const edit = () =>
			mutationObserver.run(guard.observeMutation, () => createEditTool(cwd).execute(toolCallId, args));
		guard.beforeTool("powershell", { command: "echo check" }, () => true);
		guard.beforeTool("edit", args, () => true);
		await edit();
		expect(await readFile(absolute, "utf8")).toBe("after");
		expect(guard.failure()).toBeUndefined();
		guard.beforeTool("edit", args, () => true);
		await writeFile(join(cwd, requested), "before");
		await expect(edit()).rejects.toThrow("only the active ledger");
		expect(await readFile(join(cwd, requested), "utf8")).toBe("before");
		expect(guard.failure()).toContain("only the active ledger");
		expect(() => guard.beforeTool("edit", args, () => true)).toThrow("only the active ledger");
	});

	it("stops a write after the pinned directory redirects", async () => {
		const directory = join(cwd, "ledgers");
		await mkdir(directory);
		const absolute = join(directory, path);
		const guard = evidenceOnlyGuard(cwd, absolute, []);
		const args = { path: absolute, content: "changed" };
		guard.beforeTool("write", args, () => true);
		await rm(directory, { recursive: true });
		await symlink(cwd, directory, "junction");
		await writeFile(join(cwd, path), "source");
		await expect(
			mutationObserver.run(guard.observeMutation, () => createWriteTool(cwd).execute(toolCallId, args)),
		).rejects.toThrow("only the active ledger");
		expect(await readFile(join(cwd, path), "utf8")).toBe("source");
		expect(guard.failure()).toContain("only the active ledger");
	});

	it.each(["powershell", "readsubagent", "codemode", "read"])("denies an unassigned or overridden %s", (name) => {
		const guard = evidenceOnlyGuard(cwd, join(cwd, path), ["echo check"]);
		expect(() => guard.beforeTool(name, { command: "echo check " }, () => name !== "read")).toThrow(
			"Evidence-only correction denied",
		);
		expect(guard.failure()).toContain("Evidence-only correction denied");
	});
});

// #15: the local executor, not the requested spelling or returned details, identifies the destination.
describe("observed ledger trace", () => {
	it("accepts a native fallback edit only when it actually selects the ledger", async () => {
		const requested = "log\u00a0book.md";
		const edits = [{ oldText: "before", newText: "after" }];
		await writeFile(join(cwd, path), "before");
		for (const sibling of [false, true]) {
			if (sibling) await writeFile(join(cwd, requested), "before");
			const trace = running("edit", requested);
			await mutationObserver.run(trace.observeMutation, () =>
				createEditTool(cwd).execute(toolCallId, { path: requested, edits }),
			);
			expect(await readFile(join(cwd, sibling ? requested : path), "utf8")).toBe("after");
			expect(trace.end()).toBe(sibling ? "non_ledger_mutation" : undefined);
			expect(trace.verified()).toBe(!sibling);
		}
	});

	// #15: distinguish case-insensitive aliases from distinct names on case-sensitive volumes.
	it("verifies a case variant against the actual ledger rather than folding the path", async () => {
		const requested = path.toUpperCase();
		const trace = running("write", requested);
		await writeFile(trace.absolute, "ledger");
		await mutationObserver.run(trace.observeMutation, () =>
			createWriteTool(cwd).execute(toolCallId, { path: requested, content: "changed" }),
		);
		const sameFile = (await readFile(trace.absolute, "utf8")) === "changed";
		expect(trace.end()).toBe(sameFile ? undefined : "non_ledger_mutation");
	});

	it("observes creation independently of the guard and rejects an unrelated write with the same ID", async () => {
		let checks = 0;
		const write = createWriteTool(cwd);
		const created = running("write");
		const other = running("write");
		await mutationGuard.run(
			() => checks++,
			() =>
				Promise.all([
					mutationObserver.run(created.observeMutation, () => write.execute(toolCallId, { path, content: "ok" })),
					mutationObserver.run(other.observeMutation, () =>
						write.execute(toolCallId, { path: "other", content: "not ok" }),
					),
				]),
		);
		expect(checks).toBe(4);
		expect(created.end()).toBeUndefined();
		expect(other.end()).toBe("non_ledger_mutation");
	});

	it("checks identity for an alternate directory spelling and rejects multiple links", async () => {
		const alias = join(cwd, "alias");
		await symlink(cwd, alias, "junction");
		await writeFile(join(cwd, path), "before");
		for (const multiple of [false, true]) {
			const trace = running("write");
			if (multiple) await link(trace.absolute, join(cwd, "other"));
			trace.observeMutation(toolCallId, "write", join(alias, path));
			expect(trace.end()).toBe(multiple ? "non_ledger_mutation" : undefined);
		}
	});

	it("rechecks a redirected workspace instead of trusting the original spelling", async () => {
		const alias = join(cwd, "workspace");
		const other = join(cwd, "other");
		await mkdir(other);
		await symlink(cwd, alias, "junction");
		await writeFile(join(cwd, path), "ledger");
		const absolute = await realpath(join(alias, path));
		const trace = ledgerOnlyTrace(alias, { path, absolute }, () => true, "observed");
		await rm(alias);
		await symlink(other, alias, "junction");
		for (const [id, destination] of [
			["pinned", absolute],
			["other", join(alias, path)],
		]) {
			const args = { path: destination, content: "changed" };
			const message = fauxAssistantMessage([fauxToolCall("write", args, { id })]);
			trace.record({ type: "message_end", message });
			trace.record({ type: "tool_execution_start", toolName: "write", toolCallId: id, args });
			const result = await mutationObserver.run(trace.observeMutation, () =>
				createWriteTool(alias).execute(id, args),
			);
			trace.record({
				type: "tool_execution_end",
				toolName: "write",
				toolCallId: id,
				result,
				durationMs: 1,
				isError: false,
			});
		}
		expect(trace.failure()).toBe("non_ledger_mutation");
	});

	it("does not attest custom operations or trust returned details", async () => {
		const trace = running("write");
		const write = createWriteTool(cwd, { operations: { mkdir: async () => {}, writeFile: async () => {} } });
		await mutationObserver.run(trace.observeMutation, () => write.execute(toolCallId, { path, content: "x" }));
		expect(trace.end()).toBe("missing_proof");
	});

	it.each(["foreign", "duplicate", "wrong tool"])("rejects %s evidence", (kind) => {
		const trace = running("write");
		trace.observeMutation(
			kind === "foreign" ? "other" : toolCallId,
			kind === "wrong tool" ? "edit" : "write",
			trace.absolute,
		);
		trace.observeMutation(toolCallId, "write", trace.absolute);
		expect(trace.end()).toBe("missing_proof");
	});

	it("keeps the first failure and requires successful, complete calls", () => {
		expect(running("write").end(true)).toBe("failed_call");
		expect(running("write").failure()).toBe("incomplete_events");
		expect(running("read").end()).toBe("missing_ledger_mutation");
		expect(running("readsubagent").end()).toBe("missing_scout_verification");
		expect(running("bash").end(true)).toBe("shell");
		expect(running("edit", path, false).end(true)).toBe("unverified_tool");
	});
});
