import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lessonStorageLimit } from "../src/core/learning/storage-codec.ts";
import { projectPaths, readPrivateFile } from "../src/core/learning/storage-paths.ts";

let root: string;

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "lesson-paths-")));
});

afterEach(() => {
	vi.unstubAllEnvs();
	fs.rmSync(root, { recursive: true, force: true });
});

function git(...args: string[]): string {
	const options = ["--no-optional-locks", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];
	return execFileSync("git", [...options, ...args], {
		cwd: root,
		env: {
			PATH: process.env.PATH,
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_NO_LAZY_FETCH: "1",
			GIT_ALLOW_PROTOCOL: "",
		},
		encoding: "utf8",
	});
}

describe("project lesson paths", () => {
	it("inspects without creating and preserves safe shared directories and user files", () => {
		expect(projectPaths(root).leafId).toBeUndefined();
		expect(fs.readdirSync(root)).toEqual([]);
		const parent = join(root, ".zzpi");
		fs.mkdirSync(parent);
		fs.chmodSync(parent, 0o755);
		const files = [join(root, ".gitignore"), join(parent, "agents"), join(parent, "subagents")];
		for (const path of files) fs.writeFileSync(path, "original");
		const before = projectPaths(root);
		expect(fs.existsSync(before.leaf)).toBe(false);
		const paths = projectPaths(root, "prepare");
		expect(paths.parentId).toBe(before.parentId);
		expect(fs.statSync(parent).mode & 0o777).toBe(0o755);
		for (const path of files) expect(fs.readFileSync(path, "utf8")).toBe("original");
		expect(fs.statSync(paths.leaf).mode & 0o777).toBe(0o700);
		expect(fs.readdirSync(paths.leaf)).toEqual([".gitignore"]);
		const ignore = join(paths.leaf, ".gitignore");
		expect(readPrivateFile(ignore)).toEqual({ text: "*\n", stamp: paths.ignoreStamp });
		fs.writeFileSync(paths.barrier, "held", { mode: 0o600 });
		expect(projectPaths(root)).toEqual(paths);
		expect(projectPaths(root, "prepare")).toEqual(paths);
		fs.renameSync(ignore, `${ignore}.old`);
		fs.writeFileSync(ignore, "*\n", { mode: 0o600 });
		expect(projectPaths(root).ignoreStamp).not.toBe(paths.ignoreStamp);
		fs.renameSync(paths.leaf, `${paths.leaf}.old`);
		expect(projectPaths(root, "prepare").leafId).not.toBe(paths.leafId);
	});

	it("never repairs absent protection over content or replaces incorrect protection", () => {
		const { leaf, content } = projectPaths(root, "prepare");
		const ignore = join(leaf, ".gitignore");
		fs.unlinkSync(ignore);
		fs.writeFileSync(content, "existing", { mode: 0o600 });
		expect(() => projectPaths(root)).toThrow();
		expect(() => projectPaths(root, "prepare")).toThrow();
		expect(fs.existsSync(ignore)).toBe(false);
		fs.unlinkSync(content);
		for (const wrong of ["*", "*\r\n", "\uFEFF*\n", "*\n!lessons.json\n"]) {
			fs.writeFileSync(ignore, wrong, { mode: 0o600 });
			expect(() => projectPaths(root)).toThrow();
			expect(() => projectPaths(root, "prepare")).toThrow();
			expect(fs.readFileSync(ignore, "utf8")).toBe(wrong);
		}
	});

	it.each(["", ".zzpi", ".zzpi/learning", ".zzpi/learning/.gitignore", ".zzpi/learning/lessons.json"])(
		"rejects unsafe permissions and links: %s",
		(relative) => {
			const { content } = projectPaths(root, "prepare");
			fs.writeFileSync(content, "x", { mode: 0o600 });
			const path = join(root, relative);
			const mode = fs.statSync(path).mode & 0o777;
			fs.chmodSync(path, mode === 0o600 ? 0o640 : relative.endsWith("learning") ? 0o750 : 0o770);
			expect(() => projectPaths(root)).toThrow();
			fs.chmodSync(path, mode);
			if (mode === 0o600) {
				fs.linkSync(path, `${path}.link`);
				expect(() => projectPaths(root)).toThrow();
				fs.unlinkSync(`${path}.link`);
			}
			if (!relative) {
				fs.symlinkSync(root, join(root, "alias"));
				expect(() => projectPaths(join(root, "alias"))).toThrow();
				return;
			}
			fs.renameSync(path, `${path}.original`);
			fs.symlinkSync(`${path}.original`, path);
			expect(() => projectPaths(root, "prepare")).toThrow();
		},
	);

	it("bounds optional snapshots, rejects invalid UTF-8 and pins equal-byte replacements", () => {
		const { content } = projectPaths(root, "prepare");
		expect(readPrivateFile(content)).toStrictEqual({ text: undefined, stamp: undefined });
		fs.writeFileSync(content, Buffer.alloc(lessonStorageLimit), { mode: 0o600 });
		expect(readPrivateFile(content).text?.length).toBe(lessonStorageLimit);
		fs.appendFileSync(content, "x");
		expect(() => readPrivateFile(content)).toThrow();
		fs.writeFileSync(content, Buffer.from([0xff]));
		expect(() => readPrivateFile(content)).toThrow();
		fs.writeFileSync(content, "same");
		const before = readPrivateFile(content);
		fs.renameSync(content, `${content}.old`);
		fs.writeFileSync(content, "same", { mode: 0o600 });
		expect(readPrivateFile(content).stamp).not.toBe(before.stamp);
	});
});

describe("project lesson Git boundary", () => {
	it("allows only an empty synthetic directory or determinate Git marker", () => {
		const marker = join(root, ".git");
		fs.mkdirSync(marker);
		expect(projectPaths(root).leafId).toBeUndefined();
		fs.writeFileSync(join(marker, "index"), "broken");
		vi.stubEnv("GIT_INDEX_FILE", join(root, "absent"));
		expect(() => projectPaths(root)).toThrow();
		expect(() => projectPaths(root, "prepare")).toThrow();
		fs.renameSync(marker, join(root, "other"));
		fs.symlinkSync("other", marker);
		expect(() => projectPaths(root)).toThrow();
		fs.unlinkSync(marker);
		fs.writeFileSync(marker, "not a gitfile");
		expect(() => projectPaths(root)).toThrow();
		expect(fs.existsSync(join(root, ".zzpi"))).toBe(false);
	});

	it("does not let a synthetic marker hide a tracked but missing target in the enclosing index", () => {
		git("init", "-q", "--template=");
		const nested = join(root, "nested");
		const leaf = join(nested, ".zzpi", "learning");
		fs.mkdirSync(leaf, { recursive: true });
		fs.writeFileSync(join(leaf, "lessons.json"), "fixture");
		git("add", "-f", "--", "nested/.zzpi/learning/lessons.json");
		fs.rmSync(join(nested, ".zzpi"), { recursive: true });
		fs.mkdirSync(join(nested, ".git"));
		expect(() => projectPaths(nested, "prepare")).toThrow("Unsafe lesson storage");
		expect(fs.existsSync(leaf)).toBe(false);
	});

	it("rejects a gitfile redirect to an unrelated Git directory", () => {
		git("init", "-q", "--template=");
		const redirected = join(root, "redirected");
		fs.mkdirSync(redirected);
		fs.writeFileSync(join(redirected, ".git"), `gitdir: ${join(root, ".git")}\n`);
		expect(() => projectPaths(redirected)).toThrow();
	});

	it("ignores prose and refuses indexed namespace entries even when absent and env redirected", () => {
		git("init", "-q", "--template=");
		const { content, leaf } = projectPaths(root, "prepare");
		expect(git("check-ignore", "--", ".zzpi/learning/lessons.json").trim()).toBe(".zzpi/learning/lessons.json");
		expect(fs.existsSync(content)).toBe(false);
		const dummy = join(leaf, "dummy");
		fs.writeFileSync(dummy, "fixture");
		git("add", "-f", "--", ".zzpi/learning/dummy");
		expect(() => projectPaths(root)).toThrow();
		fs.rmSync(join(root, ".zzpi"), { recursive: true });
		vi.stubEnv("GIT_INDEX_FILE", join(root, "empty-index"));
		expect(() => projectPaths(root)).toThrow("Unsafe lesson storage");
		vi.stubEnv("GIT_DIR", join(root, "unrelated"));
		vi.stubEnv("GIT_WORK_TREE", join(root, "elsewhere"));
		expect(() => projectPaths(root, "prepare")).toThrow("Unsafe lesson storage");
		expect(fs.existsSync(join(root, ".zzpi"))).toBe(false);
	});
});
