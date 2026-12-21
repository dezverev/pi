import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEditTool } from "../src/core/tools/edit.ts";
import { computeEditsDiff } from "../src/core/tools/edit-diff.ts";

const edits = [{ oldText: "before", newText: "after" }];
const written = "meeting\u3000notes.md";
const plain = "meeting notes.md";
let dir: string;

beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "pi-edit-paths-"));
	return () => rm(dir, { recursive: true, force: true });
});

async function expectEdit(path: string, shown: string) {
	const preview = await computeEditsDiff(path, edits, dir);
	expect(preview).toStrictEqual({
		diff: expect.any(String),
		firstChangedLine: 1,
		...(shown === path ? {} : { selectedPath: shown }),
	});
	const result = await createEditTool(dir).execute("edit", { path, edits });
	expect(result.content).toEqual([{ type: "text", text: `Successfully replaced 1 block(s) in ${shown}.` }]);
	expect(result.details).toStrictEqual({ ...preview, patch: expect.stringContaining(`--- ${shown}\n+++ ${shown}\n`) });
}

async function expectFailure(path: string, message: string) {
	const preview = await computeEditsDiff(path, edits, dir);
	expect(preview).toEqual({ error: expect.stringContaining(message) });
	await expect(createEditTool(dir).execute("edit", { path, edits })).rejects.toThrow(message);
}

describe("edit and local preview", () => {
	it.each([
		["@types/a.ts", "types/a.ts"],
		["会議\u3000メモ.md", "会議 メモ.md"],
		["my\u00A0notes.md", "my notes.md"],
		["10 AM.txt", "10\u202FAM.txt"],
	])("prefer %s over its sibling %s", async (path, sibling) => {
		for (const name of [path, sibling]) await mkdir(dirname(join(dir, name)), { recursive: true });
		await writeFile(join(dir, path), "before: chosen");
		await writeFile(join(dir, sibling), "before: sibling");
		await expectEdit(path, path);
		expect(await readFile(join(dir, path), "utf8")).toBe("after: chosen");
		expect(await readFile(join(dir, sibling), "utf8")).toBe("before: sibling");
	});

	it.each([
		[written, plain],
		["Screenshot 10.00 AM.txt", "Screenshot 10.00\u202FAM.txt"],
		["O'Brien.md", "O\u2019Brien.md"],
	])("find missing %s as %s and preserve the BOM and mixed newlines", async (path, target) => {
		await writeFile(join(dir, target), "\uFEFFbefore\r\nkept\n");
		await expectEdit(path, target);
		expect(await readFile(join(dir, target), "utf8")).toBe("\uFEFFafter\r\nkept\n");
		await expect(readFile(join(dir, path))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it("reports the original spelling when all variants miss, without dropping @", async () => {
		await writeFile(join(dir, plain), "before");
		await expectFailure(`@${written}`, `Could not edit file: @${written}. Error code: ENOENT.`);
		expect(await readFile(join(dir, plain), "utf8")).toBe("before");
	});

	it("never varies the working directory", async () => {
		const cwd = join(dir, "O'Brien");
		const other = join(dir, "O\u2019Brien");
		await mkdir(cwd);
		await mkdir(other);
		await writeFile(join(other, "plan.md"), "before");
		await expect(createEditTool(cwd).execute("edit", { path: "plan.md", edits })).rejects.toThrow("ENOENT");
		expect(await readFile(join(other, "plan.md"), "utf8")).toBe("before");
	});

	it("reports the selected spelling when matching fails on a fallback", async () => {
		await writeFile(join(dir, plain), "not a match");
		await expectFailure(written, `Could not find the exact text in ${plain}.`);
		expect(await readFile(join(dir, plain), "utf8")).toBe("not a match");
	});

	it("reports the selected spelling when access fails on a fallback", async () => {
		await symlink("missing", join(dir, "10\u202FAM.txt"));
		await expectFailure("10 AM.txt", "Could not edit file: 10\u202FAM.txt. Error code: ENOENT.");
	});

	it("does not bypass a dangling link to edit its sibling", async () => {
		await writeFile(join(dir, plain), "before");
		await symlink("missing", join(dir, written));
		await expectFailure(written, `Could not edit file: ${written}. Error code: ENOENT.`);
		expect(await readFile(join(dir, plain), "utf8")).toBe("before");
	});

	it("leaves the alternate file untouched until the intermediate directory link is valid", async () => {
		const path = "my\u00A0docs/sub/file.md";
		const alternate = "my docs/sub/file.md";
		await symlink("target", join(dir, "my\u00A0docs"), "dir");
		await mkdir(dirname(join(dir, alternate)), { recursive: true });
		await writeFile(join(dir, alternate), "before");

		await expectFailure(path, `Could not edit file: ${path}. Error code: ENOENT.`);
		expect(await readFile(join(dir, alternate), "utf8")).toBe("before");

		await mkdir(join(dir, "target"));
		await expectEdit(path, alternate);
		expect(await readFile(join(dir, alternate), "utf8")).toBe("after");
	});

	it("does not bypass a directory to edit its sibling", async () => {
		await writeFile(join(dir, plain), "before");
		await mkdir(join(dir, written));
		expect(await computeEditsDiff(written, edits, dir)).toHaveProperty("error");
		await expect(createEditTool(dir).execute("edit", { path: written, edits })).rejects.toThrow();
		expect(await readFile(join(dir, plain), "utf8")).toBe("before");
	});

	it.skipIf(process.getuid?.() === 0 || process.platform === "win32")("does not bypass a read-only file", async () => {
		await writeFile(join(dir, plain), "before");
		await writeFile(join(dir, written), "before");
		await chmod(join(dir, written), 0o444);
		await expect(createEditTool(dir).execute("edit", { path: written, edits })).rejects.toThrow(
			`Could not edit file: ${written}. Error code: EACCES.`,
		);
		expect(await readFile(join(dir, plain), "utf8")).toBe("before");
	});

	it("does not treat a non-directory ancestor as a missing path", async () => {
		await writeFile(join(dir, written), "file");
		await mkdir(join(dir, plain));
		await writeFile(join(dir, plain, "file.md"), "before");
		await expectFailure(`${written}/file.md`, `Could not edit file: ${written}/file.md. Error code: ENOTDIR.`);
		expect(await readFile(join(dir, plain, "file.md"), "utf8")).toBe("before");
	});

	it("ignores a link loop and an overlong name when they are unused alternatives", async () => {
		await symlink(plain, join(dir, plain));
		for (const path of [written, `${"a".repeat(250)} AM.x`]) {
			await writeFile(join(dir, path), "before");
			await expectEdit(path, path);
			expect(await readFile(join(dir, path), "utf8")).toBe("after");
		}
	});

	for (const [given, wrong] of [
		["Q%20A\u3000B.md", "Q A\u3000B.md"],
		["Q\\A\u3000B.md", "Q/A\u3000B.md"],
		["Q\tA\u3000B.md", "QA\u3000B.md"],
		["Q#A\u3000B.md", "Q/A\u3000B.md"],
	]) {
		it.skipIf(process.platform === "win32")(`preserves URL escapes for ${JSON.stringify(given)}`, async () => {
			const target = join(dir, given.replace("\u3000", " "));
			const sibling = join(dir, wrong);
			await mkdir(dirname(sibling), { recursive: true });
			await writeFile(target, "before: chosen");
			await writeFile(sibling, "before: sibling");
			await expectEdit(pathToFileURL(join(dir, given)).href, pathToFileURL(target).href);
			expect(await readFile(target, "utf8")).toBe("after: chosen");
			expect(await readFile(sibling, "utf8")).toBe("before: sibling");
		});
	}

	it.each(["100%.md", "100%\u3000done.md"])("edits %s through its own file URL", async (name) => {
		const file = join(dir, name);
		await writeFile(file, "before");
		const url = pathToFileURL(file).href;
		await expectEdit(url, url);
		expect(await readFile(file, "utf8")).toBe("after");
	});
});

describe("edit with custom operations", () => {
	it.each([
		["a.txt", "a.txt"],
		[written, plain],
	])("asks the store as a method once per spelling of %s", async (path, found) => {
		await writeFile(join(dir, path), "local");
		const target = join(dir, found);
		const operations = {
			asked: [] as string[],
			async access(candidate: string) {
				this.asked.push(candidate);
				if (candidate !== target) throw Object.assign(new Error("missing"), { code: "ENOENT" });
			},
			readFile: vi.fn(async () => Buffer.from("before")),
			writeFile: vi.fn(async () => {}),
		};
		const result = await createEditTool(dir, { operations }).execute("edit", { path, edits });
		expect(operations.asked).toEqual(path === found ? [target] : [join(dir, path), target]);
		expect(operations.readFile).toHaveBeenCalledExactlyOnceWith(target);
		expect(operations.writeFile).toHaveBeenCalledExactlyOnceWith(target, "after");
		expect(result.details).toMatchObject({ patch: expect.stringContaining(`--- ${found}\n+++ ${found}\n`) });
		expect(await readFile(join(dir, path), "utf8")).toBe("local");
	});

	it.each(["ENOTDIR", "EACCES", "EIO", undefined])("stops on a non-absence error (%s)", async (code) => {
		const failed = code === "EIO" ? plain : written;
		const operations = {
			access: vi.fn(async (path: string) => {
				if (path !== join(dir, failed)) throw Object.assign(new Error("missing"), { code: "ENOENT" });
				throw code ? Object.assign(new Error("failed"), { code }) : new Error("disk offline");
			}),
			readFile: vi.fn(async () => Buffer.from("before")),
			writeFile: vi.fn(async () => {}),
		};
		const reason = code ? `Error code: ${code}` : "Error: disk offline";
		await expect(createEditTool(dir, { operations }).execute("edit", { path: written, edits })).rejects.toThrow(
			`Could not edit file: ${failed}. ${reason}.`,
		);
		expect(operations.access).toHaveBeenCalledTimes(failed === plain ? 2 : 1);
		expect(operations.readFile).not.toHaveBeenCalled();
		expect(operations.writeFile).not.toHaveBeenCalled();
	});

	it.each([
		["before lookup", 0, 0],
		["during a miss", 1, 0],
		["on success", 2, 0],
		["after read", 2, 1],
	] as const)("stops if aborted %s", async (when, probes, reads) => {
		const controller = new AbortController();
		if (when === "before lookup") controller.abort();
		const operations = {
			access: vi.fn(async (path: string) => {
				if (path === join(dir, written)) {
					if (when === "during a miss") controller.abort();
					throw Object.assign(new Error("missing"), { code: "ENOENT" });
				}
				if (when === "on success") controller.abort();
			}),
			readFile: vi.fn(async () => {
				controller.abort();
				return Buffer.from("before");
			}),
			writeFile: vi.fn(async () => {}),
		};
		const tool = createEditTool(dir, { operations });
		const edit = tool.execute("edit", { path: written, edits }, controller.signal);
		await expect(edit).rejects.toThrow("Operation aborted");
		expect(operations.access).toHaveBeenCalledTimes(probes);
		expect(operations.readFile).toHaveBeenCalledTimes(reads);
		expect(operations.writeFile).not.toHaveBeenCalled();
	});
});
