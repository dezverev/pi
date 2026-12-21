import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFindTool } from "../src/core/tools/find.ts";
import { createGrepTool } from "../src/core/tools/grep.ts";
import { createLsTool } from "../src/core/tools/ls.ts";
import * as pathUtils from "../src/core/tools/path-utils.ts";

const literal = "@会議\u3000資料";
const plain = "@会議 資料";
let cwd: string;

beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "pi-search-paths-"));
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(cwd, { recursive: true, force: true });
});

function folder(path: string, file = "hit.txt") {
	mkdirSync(join(cwd, path), { recursive: true });
	writeFileSync(join(cwd, path, file), "needle\n");
}

function customOperations(check: (path: string) => boolean) {
	return {
		check: vi.fn(check),
		exists(path: string) {
			return this.check(path);
		},
		isDirectory(path: string) {
			if (!this.check(path)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
			return true;
		},
		stat: vi.fn((path: string) => ({ isDirectory: () => !path.endsWith(".txt") })),
		readdir: vi.fn(() => ["hit.txt"]),
		glob: vi.fn((_pattern: string, root: string) => [join(root, "hit.txt")]),
	};
}

for (const name of ["ls", "grep", "find"] as const) {
	describe(`${name} search paths`, () => {
		function search(path: string, operations?: ReturnType<typeof customOperations>, signal?: AbortSignal) {
			const options = { operations };
			if (name === "ls") return createLsTool(cwd, options).execute(name, { path }, signal);
			if (name === "find") return createFindTool(cwd, options).execute(name, { path, pattern: "*.txt" }, signal);
			return createGrepTool(cwd, options).execute(name, { path, pattern: "needle" }, signal);
		}
		const hit = [{ type: "text", text: name === "grep" ? "hit.txt:1: needle" : "hit.txt" }];

		it("prefers the literal @ and Unicode spaces over all siblings", async () => {
			folder(literal);
			for (const other of [plain, literal.slice(1), plain.slice(1)]) folder(other, "wrong.txt");
			const probe = vi.spyOn(pathUtils, "localEntry");
			expect((await search(literal)).content).toEqual(hit);
			expect(probe).toHaveBeenCalledExactlyOnceWith(join(cwd, literal), undefined);
		});

		it("skips local probes for one spelling and only normalizes a missing spelling", async () => {
			folder(plain);
			const probe = vi.spyOn(pathUtils, "localEntry");
			expect((await search(plain)).content).toEqual(hit);
			expect(probe).not.toHaveBeenCalled();
			const nbsp = plain.replace(" ", "\u00A0");
			expect((await search(nbsp)).content).toEqual(hit);
			expect(probe.mock.calls.map(([path]) => path)).toEqual([join(cwd, nbsp), join(cwd, plain)]);
		});

		it("finds a screenshot variant through a file URL without losing reserved characters", async () => {
			folder("@#1% 10.00\u202FAM.png");
			const url = pathToFileURL(join(cwd, "@#1% 10.00 AM.png")).href;
			expect((await search(url)).content).toEqual(hit);
		});

		it("does not bypass a dangling symlink", async () => {
			symlinkSync("missing", join(cwd, literal), "dir");
			folder(plain);
			await expect(search(literal)).rejects.toThrow(literal);
		});

		it("does not bypass a file in place of an ancestor", async () => {
			writeFileSync(join(cwd, literal), "file");
			folder(join(plain, "sub"));
			await expect(search(join(literal, "sub"))).rejects.toThrow("ENOTDIR");
		});

		it.runIf(process.platform !== "win32" && process.getuid?.() !== 0)(
			"does not bypass a denied ancestor",
			async () => {
				mkdirSync(join(cwd, literal));
				folder(join(plain, "sub"));
				chmodSync(join(cwd, literal), 0);
				try {
					await expect(search(join(literal, "sub"))).rejects.toThrow("EACCES");
				} finally {
					chmodSync(join(cwd, literal), 0o700);
				}
			},
		);

		it.each([
			{ path: plain, selected: plain },
			{ path: literal, selected: literal },
			{ path: literal, selected: plain },
		])("binds custom probes and checks each spelling once: $path to $selected", async ({ path, selected }) => {
			// Only grep runs a local search. The local literal must not override the custom probe's answer.
			if (name === "grep") {
				folder(selected);
				if (path !== selected) folder(path, "wrong.txt");
			}
			const target = join(cwd, selected);
			const ops = customOperations((candidate) => candidate === target);
			expect((await search(path, ops)).content).toEqual(hit);
			expect(ops.check.mock.calls).toEqual(path === selected ? [[target]] : [[join(cwd, path)], [target]]);
			if (name === "ls") {
				expect(ops.readdir).toHaveBeenCalledExactlyOnceWith(target);
				expect(ops.stat.mock.calls).toEqual([[target], [join(target, "hit.txt")]]);
			}
			if (name === "find") expect(ops.glob).toHaveBeenCalledExactlyOnceWith("*.txt", target, expect.anything());
		});

		it("reports the original spelling after all probes miss", async () => {
			const ops = customOperations(() => false);
			await expect(search(literal, ops)).rejects.toThrow(`Path not found: ${join(cwd, literal)}`);
			expect(ops.check.mock.calls).toEqual([[join(cwd, literal)], [join(cwd, plain)]]);
			expect(ops.stat).not.toHaveBeenCalled();
			expect(ops.glob).not.toHaveBeenCalled();
		});

		it.each([literal, plain])("stops at and reports a failed custom probe of %s", async (failed) => {
			const target = join(cwd, failed);
			const ops = customOperations((path) => {
				if (path === target) throw Object.assign(new Error("disk offline"), { code: "EIO" });
				throw Object.assign(new Error("missing"), { code: "ENOENT" });
			});
			await expect(search(literal, ops)).rejects.toThrow(`Could not check ${target}: disk offline`);
			expect(ops.check.mock.calls).toEqual(failed === literal ? [[target]] : [[join(cwd, literal)], [target]]);
			expect(ops.stat).not.toHaveBeenCalled();
			expect(ops.glob).not.toHaveBeenCalled();
		});

		it("asks nothing after an immediate abort on a single spelling", async () => {
			const controller = new AbortController();
			const ops = customOperations(() => true);
			const running = search(plain, ops, controller.signal);
			controller.abort();
			await expect(running).rejects.toThrow("Operation aborted");
			await setImmediate();
			expect(ops.check).not.toHaveBeenCalled();
		});

		it.each([literal, plain])("does not continue after a custom probe aborts for %s", async (path) => {
			const controller = new AbortController();
			const ops = customOperations(() => {
				controller.abort();
				return path === plain;
			});
			await expect(search(path, ops, controller.signal)).rejects.toThrow("Operation aborted");
			await setImmediate();
			expect(ops.check).toHaveBeenCalledExactlyOnceWith(join(cwd, path));
			expect(ops.stat).not.toHaveBeenCalled();
			expect(ops.glob).not.toHaveBeenCalled();
		});
	});
}

it("grep treats a custom false answer as a file, not a missing directory", async () => {
	writeFileSync(join(cwd, literal), "needle\n");
	writeFileSync(join(cwd, plain), "needle wrong\n");
	const isDirectory = vi.fn(() => false);
	const grep = createGrepTool(cwd, { operations: { isDirectory } });
	const result = await grep.execute("grep", { path: literal, pattern: "needle" });
	expect(result.content).toEqual([{ type: "text", text: `${literal}:1: needle` }]);
	expect(isDirectory).toHaveBeenCalledExactlyOnceWith(join(cwd, literal));
});

const listingSteps = ["stat", "isDirectory", "readdir", "first entry", "entry isDirectory"];
it.each(listingSteps)("ls requests nothing more after abort during %s", async (step) => {
	const controller = new AbortController();
	const calls: string[] = [];
	function record(call: string) {
		calls.push(call);
		if (call === step) controller.abort();
	}
	const ls = createLsTool(cwd, {
		operations: {
			exists: () => true,
			stat(path) {
				record(path === cwd ? "stat" : basename(path));
				return {
					isDirectory() {
						record(path === cwd ? "isDirectory" : "entry isDirectory");
						return path === cwd;
					},
				};
			},
			readdir() {
				record("readdir");
				return ["first entry", "second entry"];
			},
		},
	});
	await expect(ls.execute("ls", {}, controller.signal)).rejects.toThrow("Operation aborted");
	await setImmediate();
	expect(calls).toEqual(listingSteps.slice(0, listingSteps.indexOf(step) + 1));
});
