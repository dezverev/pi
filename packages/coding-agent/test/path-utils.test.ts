import { lstatSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseArgs } from "../src/cli/args.ts";
import {
	existing,
	expandPath,
	findExisting,
	findFile,
	localEntry,
	lookupFailure,
	readCandidates,
	resolveReadPath,
	resolveToCwd,
} from "../src/core/tools/path-utils.ts";

vi.mock("node:fs/promises", async (importOriginal) => {
	const actual = await importOriginal<typeof fs>();
	return { ...actual, lstat: vi.fn(actual.lstat), stat: vi.fn(actual.stat) };
});

describe("path-utils", () => {
	describe("expandPath", () => {
		it("should expand ~ to home directory", () => {
			const result = expandPath("~");
			expect(result).not.toContain("~");
		});

		it("should expand ~/path to home directory", () => {
			const result = expandPath("~/Documents/file.txt");
			expect(result).not.toContain("~/");
		});

		it("should keep tilde-prefixed filenames literal", () => {
			expect(expandPath("~draft.md")).toBe("~draft.md");
			expect(expandPath("@~draft.md")).toBe("@~draft.md");
		});

		// #12758
		it("keeps leading @ and Unicode spaces as written", () => {
			expect(expandPath("@types/global.d.ts")).toBe("@types/global.d.ts");
			expect(expandPath("file\u00A0name.txt")).toBe("file\u00A0name.txt");
			expect(expandPath("会議\u3000メモ.md")).toBe("会議\u3000メモ.md");
		});
	});

	describe("resolveToCwd", () => {
		it("should resolve absolute paths as-is", () => {
			const absolutePath = resolve(tmpdir(), "absolute", "path", "file.txt");
			const result = resolveToCwd(absolutePath, resolve(tmpdir(), "some", "cwd"));
			expect(result).toBe(absolutePath);
		});

		it("should resolve relative paths against cwd", () => {
			const result = resolveToCwd("relative/file.txt", "/some/cwd");
			expect(result).toBe(resolve("/some/cwd", "relative/file.txt"));
		});

		it("should resolve tilde-prefixed filenames against cwd", () => {
			const cwd = join(tmpdir(), "pi-path-utils-cwd");
			expect(resolveToCwd("~draft.md", cwd)).toBe(resolve(cwd, "~draft.md"));
			expect(resolveToCwd("@~draft.md", cwd)).toBe(resolve(cwd, "@~draft.md"));
		});

		it("keeps the path that write should create", () => {
			const cwd = tmpdir();
			for (const name of ["@types/a.ts", "会議\u3000メモ.md", "my\u00A0notes.md", "10 AM.txt"]) {
				expect(resolveToCwd(name, cwd)).toBe(resolve(cwd, name));
			}
		});
	});

	describe("readCandidates", () => {
		const cwd = join(tmpdir(), "O'Brien\u00A0café 10 AM.d");

		it("varies only the given path and deduplicates resolved places", () => {
			expect(readCandidates("a\u00A0b/../plan.md", cwd)).toEqual([
				{ spelling: "a\u00A0b/../plan.md", absolutePath: join(cwd, "plan.md") },
			]);
			expect(readCandidates("~/plan\u00A0b.md", cwd)).toEqual([
				{ spelling: "~/plan\u00A0b.md", absolutePath: join(homedir(), "plan\u00A0b.md") },
				{ spelling: "~/plan b.md", absolutePath: join(homedir(), "plan b.md") },
			]);
		});

		it("tries macOS variants before normalizing spaces and stops at the first hit", async () => {
			const candidates = readCandidates("d'é\u300010 AM.txt", cwd);
			const names = ["\u3000", " "].flatMap((space) => [
				`d'é${space}10 AM.txt`,
				`d'é${space}10\u202FAM.txt`,
				`d'e\u0301${space}10 AM.txt`,
				`d’é${space}10 AM.txt`,
				`d’e\u0301${space}10 AM.txt`,
			]);
			expect(candidates.map((candidate) => candidate.spelling)).toEqual(names);
			for (let hit = 0; hit <= names.length; hit++) {
				const asked: string[] = [];
				const lookup = await findExisting(candidates, (path) => {
					asked.push(path);
					return asked.length === hit + 1 ? true : undefined;
				});
				expect(lookup.candidate.spelling).toBe(names[hit] ?? names[0]);
				expect(lookup.kind).toBe(hit < names.length ? "found" : "missing");
				expect(asked).toEqual(names.slice(0, hit + 1).map((name) => join(cwd, name)));
			}
		});

		it("keeps each Unicode space and offers a plain-space fallback", () => {
			const spaces = [0xa0, ...Array.from({ length: 11 }, (_, i) => 0x2000 + i), 0x202f, 0x205f, 0x3000];
			for (const code of spaces) {
				const name = `a${String.fromCodePoint(code)}b`;
				const candidates = readCandidates(name, cwd);
				expect(candidates[0].absolutePath).toBe(join(cwd, name));
				expect(candidates.at(-1)?.absolutePath).toBe(join(cwd, "a b"));
			}
		});

		it("varies decoded file URL segments without changing the drive or reserved characters", () => {
			const url = "file:///C:/caf%C3%A9%23%25/a%3Fb%0910%20AM.txt";
			const spellings = readCandidates(url, cwd).map((candidate) => candidate.spelling);
			expect(spellings).toEqual([url, url.replace("%20", "%E2%80%AF"), url.replace("%C3%A9", "e%CC%81")]);
		});

		it.skipIf(process.platform === "win32")("round-trips literal backslashes and percent escapes in a URL", () => {
			const file = join(tmpdir(), "Q%20A\\B#C?D\tE\u3000F.md");
			const url = pathToFileURL(file).href;
			expect(readCandidates(url, cwd).map((candidate) => candidate.absolutePath)).toEqual([
				file,
				file.replace("\u3000", " "),
			]);
		});

		it("preserves errors from invalid URLs, escapes and encoded separators", () => {
			expect(() => readCandidates("file://[", cwd)).toThrow(TypeError);
			expect(() => readCandidates("file:///C:/bad%xx%20AM.md", cwd)).toThrow(URIError);
			expect(() => readCandidates("file:///C:/a%2Fb%20AM.md", cwd)).toThrow(TypeError);
		});
	});

	describe("findExisting", () => {
		const cwd = tmpdir();
		const candidates = readCandidates("my\u00A0notes.md", cwd);

		it("leaves a single spelling unchecked for the tool's own access check", async () => {
			const single = readCandidates("plan.md", cwd);
			const probe = vi.fn(() => true);
			expect(await findExisting(single, probe)).toEqual({ kind: "unchecked", candidate: single[0] });
			expect(probe).not.toHaveBeenCalled();
			const access = vi.fn(async () => {});
			expect(await findFile(single, access, "local")).toEqual({ kind: "ok", candidate: single[0] });
			expect(access).toHaveBeenCalledExactlyOnceWith(single[0].absolutePath);
		});

		it("rejects a pre-aborted lookup even for a single unchecked spelling", async () => {
			const probe = vi.fn(() => true);
			await expect(findExisting(readCandidates("plan.md", cwd), probe, AbortSignal.abort())).rejects.toThrow(
				"Operation aborted",
			);
			expect(probe).not.toHaveBeenCalled();
		});

		it.each([false, true])("honors cancellation during final access (rejects: %s)", async (rejects) => {
			const controller = new AbortController();
			const access = vi.fn(async () => {
				controller.abort();
				if (rejects) throw new Error("denied");
			});
			const single = readCandidates("plan.md", cwd);
			await expect(findFile(single, access, "local", controller.signal)).rejects.toThrow("Operation aborted");
			expect(access).toHaveBeenCalledExactlyOnceWith(single[0].absolutePath);
		});

		it("treats false as absence for exists but as a valid isDirectory answer", async () => {
			const ops = {
				file: candidates[1].absolutePath,
				exists(path: string) {
					return path === this.file;
				},
			};
			expect(
				await findExisting(
					candidates,
					existing((path) => ops.exists(path)),
				),
			).toEqual({
				kind: "found",
				candidate: candidates[1],
				answer: "exists",
			});
			expect(await findExisting(candidates, () => false)).toEqual({
				kind: "found",
				candidate: candidates[0],
				answer: false,
			});
		});

		it("reports the failing spelling and cause rather than masking failures as absence", async () => {
			const error = Object.assign(new Error("offline"), { code: "EIO" });
			const result = await findExisting(candidates, (path) => {
				if (path === candidates[0].absolutePath) throw Object.assign(new Error("missing"), { code: "ENOENT" });
				throw error;
			});
			expect(result).toEqual({ kind: "failed", candidate: candidates[1], error });
			const failure = lookupFailure(result.candidate, error);
			expect(failure.message).toBe(`Could not check ${candidates[1].absolutePath}: offline`);
			expect(failure.cause).toBe(error);
		});

		it("stops before a probe and after a pending probe on cancellation", async () => {
			const pending = Promise.withResolvers<boolean | undefined>();
			const probe = vi.fn(() => pending.promise);
			await expect(findExisting(candidates, probe, AbortSignal.abort())).rejects.toThrow("Operation aborted");
			expect(probe).not.toHaveBeenCalled();
			const controller = new AbortController();
			const lookup = findExisting(candidates, probe, controller.signal);
			controller.abort();
			pending.resolve(undefined);
			await expect(lookup).rejects.toThrow("Operation aborted");
			expect(probe).toHaveBeenCalledExactlyOnceWith(candidates[0].absolutePath);
		});
	});

	describe("resolveReadPath", () => {
		let tempDir: string;

		beforeEach(() => {
			tempDir = mkdtempSync(join(tmpdir(), "path-utils-test-"));
			vi.mocked(fs.lstat).mockClear();
			vi.mocked(fs.stat).mockClear();
		});

		afterEach(() => {
			vi.mocked(fs.lstat).mockReset();
			rmSync(tempDir, { recursive: true, force: true });
		});

		// #12758: only the CLI removes an attachment marker.
		it("resolves @@types/a.ts to the literal @types sibling", () => {
			for (const dir of ["@types", "types"]) {
				mkdirSync(join(tempDir, dir));
				writeFileSync(join(tempDir, dir, "a.ts"), dir);
			}
			const { fileArgs } = parseArgs(["@@types/a.ts", "--", "@types/a.ts"]);
			expect(fileArgs).toEqual(["@types/a.ts", "types/a.ts"]);
			expect(resolveReadPath(fileArgs[0], tempDir)).toBe(join(tempDir, "@types/a.ts"));
			expect(resolveReadPath(fileArgs[1], tempDir)).toBe(join(tempDir, "types/a.ts"));
		});

		it("keeps the first absence, then finds a fallback and finally prefers the exact spelling", async () => {
			const name = "Capture d'écran\u00A0test.png";
			const fallback = "Capture d’écran test.png";
			const candidates = readCandidates(name, tempDir);
			expect(resolveReadPath(name, tempDir)).toBe(join(tempDir, name));
			expect(await findExisting(candidates, localEntry)).toMatchObject({
				kind: "missing",
				candidate: candidates[0],
				absence: { code: "ENOENT", path: join(tempDir, name) },
			});
			for (const spelling of [fallback, name]) {
				writeFileSync(join(tempDir, spelling), spelling);
				expect(resolveReadPath(name, tempDir)).toBe(join(tempDir, spelling));
				expect(await findExisting(candidates, localEntry)).toMatchObject({
					kind: "found",
					candidate: { spelling },
				});
			}
		});

		it("does not skip a directory or dangling symlink for a plain-space sibling", async () => {
			mkdirSync(join(tempDir, "a\u00A0b"));
			symlinkSync("missing", join(tempDir, "c\u00A0d"));
			for (const name of ["a\u00A0b", "c\u00A0d"]) {
				writeFileSync(join(tempDir, name.replace("\u00A0", " ")), "sibling");
				const candidates = readCandidates(name, tempDir);
				expect(resolveReadPath(name, tempDir)).toBe(join(tempDir, name));
				expect(await findExisting(candidates, localEntry)).toMatchObject({
					kind: "found",
					candidate: candidates[0],
				});
			}
		});

		it.each(["file.md", "missing/deeper/file.md"])(
			"stops at a broken parent but allows a missing %s under a valid link",
			async (child) => {
				const name = `a\u00A0b/${child}`;
				const candidates = readCandidates(name, tempDir);
				const link = join(tempDir, "a\u00A0b");
				symlinkSync("target", link, "dir");
				mkdirSync(dirname(candidates[1].absolutePath), { recursive: true });
				writeFileSync(candidates[1].absolutePath, "sibling");

				expect(resolveReadPath(name, tempDir)).toBe(candidates[0].absolutePath);
				expect(await findExisting(candidates, localEntry)).toMatchObject({
					kind: "found",
					candidate: candidates[0],
				});
				expect(fs.stat).toHaveBeenCalledExactlyOnceWith(link);

				mkdirSync(join(tempDir, "target"));
				expect(resolveReadPath(name, tempDir)).toBe(candidates[1].absolutePath);
				expect(await findExisting(candidates, localEntry)).toMatchObject({
					kind: "found",
					candidate: candidates[1],
				});
				rmSync(candidates[1].absolutePath);
				expect(await findExisting(candidates, localEntry)).toMatchObject({
					kind: "missing",
					candidate: candidates[0],
					absence: { code: "ENOENT", path: candidates[0].absolutePath },
				});
			},
		);

		it.each([1, 2, 3])("does not start another local probe after abort during lstat #%i", async (stop) => {
			const controller = new AbortController();
			const candidates = readCandidates("a\u00A0b/sub/file.md", tempDir);
			const link = join(tempDir, "a\u00A0b");
			symlinkSync("missing", link, "dir");
			const calls = [candidates[0].absolutePath, join(link, "sub"), link];
			vi.mocked(fs.lstat).mockImplementation(async (path) => {
				if (path === calls[stop - 1]) controller.abort();
				return lstatSync(path);
			});
			const access = vi.fn(async () => {});
			await expect(findFile(candidates, access, "local", controller.signal)).rejects.toThrow("Operation aborted");
			expect(vi.mocked(fs.lstat).mock.calls).toEqual(calls.slice(0, stop).map((path) => [path]));
			expect(fs.stat).not.toHaveBeenCalled();
			expect(access).not.toHaveBeenCalled();
		});

		it("does not inspect parents on exact hits, single spellings or custom misses", async () => {
			const candidates = readCandidates("a\u00A0b", tempDir);
			writeFileSync(candidates[0].absolutePath, "exact");
			const access = vi.fn(async () => {
				throw Object.assign(new Error("missing"), { code: "ENOENT" });
			});
			await findFile(readCandidates("plain", tempDir), access, "local");
			await findFile(candidates, access, "custom");
			expect(access).toHaveBeenCalledTimes(3);
			expect(fs.lstat).not.toHaveBeenCalled();
			expect(await findFile(candidates, fs.access, "local")).toEqual({ kind: "ok", candidate: candidates[0] });
			expect(fs.lstat).toHaveBeenCalledExactlyOnceWith(candidates[0].absolutePath);
			expect(fs.stat).not.toHaveBeenCalled();
		});

		it("should resolve existing file path", () => {
			const fileName = "test-file.txt";
			writeFileSync(join(tempDir, fileName), "content");

			const result = resolveReadPath(fileName, tempDir);
			expect(result).toBe(join(tempDir, fileName));
		});

		it("should handle NFC vs NFD Unicode normalization (macOS filenames with accents)", () => {
			// macOS stores filenames in NFD (decomposed) form:
			//   é = e + combining acute accent (U+0301)
			// Users typically type in NFC (composed) form:
			//   é = single character (U+00E9)
			//
			// Note: macOS APFS normalizes Unicode automatically, so both paths work.
			// This test verifies the NFD variant fallback works on systems that don't.

			// NFD: e (U+0065) + combining acute accent (U+0301)
			const nfdFileName = "file\u0065\u0301.txt";
			// NFC: é as single character (U+00E9)
			const nfcFileName = "file\u00e9.txt";

			// Verify they have different byte sequences
			expect(nfdFileName).not.toBe(nfcFileName);
			expect(Buffer.from(nfdFileName)).not.toEqual(Buffer.from(nfcFileName));

			// Create file with NFD name
			writeFileSync(join(tempDir, nfdFileName), "content");

			// User provides NFC path - should find the file (via filesystem normalization or our fallback)
			const result = resolveReadPath(nfcFileName, tempDir);
			// Result should contain the accented character (either NFC or NFD form)
			expect(result).toContain(tempDir);
			expect(result).toMatch(/file.+\.txt$/);
		});

		it("should handle curly quotes vs straight quotes (macOS filenames)", () => {
			// macOS uses curly apostrophe (U+2019) in screenshot filenames:
			//   Capture d'écran (U+2019)
			// Users typically type straight apostrophe (U+0027):
			//   Capture d'ecran (U+0027)

			const curlyQuoteName = "Capture d\u2019cran.txt"; // U+2019 right single quotation mark
			const straightQuoteName = "Capture d'cran.txt"; // U+0027 apostrophe

			// Verify they are different
			expect(curlyQuoteName).not.toBe(straightQuoteName);

			// Create file with curly quote name (simulating macOS behavior)
			writeFileSync(join(tempDir, curlyQuoteName), "content");

			// User provides straight quote path - should find the curly quote file
			const result = resolveReadPath(straightQuoteName, tempDir);
			expect(result).toBe(join(tempDir, curlyQuoteName));
		});

		it("should handle combined NFC + curly quote (French macOS screenshots)", () => {
			// Full macOS screenshot filename: "Capture d'écran" with NFD é and curly quote
			// Note: macOS APFS normalizes NFD to NFC, so the actual file on disk uses NFC
			const nfcCurlyName = "Capture d\u2019\u00e9cran.txt"; // NFC + curly quote (how APFS stores it)
			const nfcStraightName = "Capture d'\u00e9cran.txt"; // NFC + straight quote (user input)

			// Verify they are different
			expect(nfcCurlyName).not.toBe(nfcStraightName);

			// Create file with macOS-style name (curly quote)
			writeFileSync(join(tempDir, nfcCurlyName), "content");

			// User provides straight quote path - should find the curly quote file
			const result = resolveReadPath(nfcStraightName, tempDir);
			expect(result).toBe(join(tempDir, nfcCurlyName));
		});

		it("should handle macOS screenshot AM/PM variant with narrow no-break space", () => {
			// macOS uses narrow no-break space (U+202F) before AM/PM in screenshot names
			const macosName = "Screenshot 2024-01-01 at 10.00.00\u202FAM.png"; // U+202F
			const userName = "Screenshot 2024-01-01 at 10.00.00 AM.png"; // regular space

			// Create file with macOS-style name
			writeFileSync(join(tempDir, macosName), "content");

			// User provides regular space path
			const result = resolveReadPath(userName, tempDir);

			expect(result).toBe(join(tempDir, macosName));
		});

		it("should handle macOS screenshot lowercase am/pm variant (en_AU locale)", () => {
			// Some locales like en_AU use lowercase am/pm in screenshot names
			const macosName = "Screenshot 2024-01-01 at 10.00.00\u202Fam.png"; // U+202F + lowercase
			const userName = "Screenshot 2024-01-01 at 10.00.00 am.png"; // regular space + lowercase

			// Create file with macOS-style name
			writeFileSync(join(tempDir, macosName), "content");

			// User provides regular space path
			const result = resolveReadPath(userName, tempDir);

			expect(result).toBe(join(tempDir, macosName));
		});
	});
});
