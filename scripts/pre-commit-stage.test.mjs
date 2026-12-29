import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const FORMATTED = "export const a = 1;\n";
const UNFORMATTED = "export  const a = 1;\n";

// Run the real hook, guard, helper and root formatter in an isolated repo. The fixture's check ends with a
// stand-in browser smoke script that can fail after formatting, just like the root command.
function repo(t) {
	const dir = mkdtempSync(join(tmpdir(), "pi-pre-commit-"));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const env = { PATH: process.env.PATH, HOME: dir, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: "1" };
	const git = (...args) => execFileSync("git", args, { cwd: dir, env, encoding: "utf8", maxBuffer: Infinity });
	const write = (path, text) => writeFileSync(join(dir, path), text);
	const read = (path) => readFileSync(join(dir, path), "utf8");
	git("init", "--quiet");
	git("config", "user.name", "Test");
	git("config", "user.email", "test@example.com");
	write("README.md", "readme\n");
	write("CONTRIBUTING.md", "contributing\n");
	git("add", "README.md", "CONTRIBUTING.md");
	git("commit", "--quiet", "-m", "base");
	mkdirSync(join(dir, "hooks"));
	copyFileSync(new URL("../.husky/pre-commit", import.meta.url), join(dir, "hooks/pre-commit"));
	mkdirSync(join(dir, "scripts/biome"), { recursive: true });
	for (const name of ["pre-commit-stage.mjs", "check-lockfile-commit.mjs", "biome-check.mjs"]) {
		write(`scripts/${name}`, `import ${JSON.stringify(new URL(name, import.meta.url).href)};\n`);
	}
	const plugin = "./scripts/biome/model-type-comparison.grit";
	copyFileSync(new URL(`../${plugin}`, import.meta.url), join(dir, plugin));
	write("biome.json", JSON.stringify({ files: { includes: ["**/*.ts"] }, plugins: [plugin] }));
	write("baseline.ts", FORMATTED);
	write(
		"smoke.mjs",
		[
			'import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";',
			'appendFileSync("smoke-runs", "run\\n");',
			'if (existsSync("make-on-check")) writeFileSync(readFileSync("make-on-check", "utf8"), "made by the check\\n");',
			'process.exit(existsSync("red") ? 1 : 0);',
		].join("\n"),
	);
	write(
		"package.json",
		JSON.stringify({
			scripts: {
				check: "node scripts/biome-check.mjs --write && npm run check:browser-smoke",
				"check:browser-smoke": "node smoke.mjs",
			},
		}),
	);
	git("config", "core.hooksPath", "hooks");
	const commit = () => spawnSync("git", ["commit", "--quiet", "-m", "change"], { cwd: dir, env, encoding: "utf8" });
	const committed = () => {
		const result = commit();
		assert.equal(result.status, 0, result.stdout + result.stderr);
	};
	return {
		dir,
		env,
		git,
		write,
		read,
		commit,
		committed,
		head: (path) => git("show", `HEAD:${path}`),
		headFiles: () => git("ls-tree", "-r", "--name-only", "-z", "HEAD").split("\0").filter(Boolean),
	};
}

test("the lockfile guard stops the hook before formatting", (t) => {
	const { dir, git, write, read, commit } = repo(t);
	write("package-lock.json", "{}\n");
	write("a.ts", UNFORMATTED);
	git("add", "package-lock.json", "a.ts");
	const result = commit();
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /package-lock.json is staged/);
	assert.equal(read("a.ts"), UNFORMATTED);
	assert.ok(!existsSync(join(dir, "smoke-runs")));
});

test("a failing smoke check still restages whole formatted files before the next try", (t) => {
	const { dir, git, write, read, commit, committed, head } = repo(t);
	write("a.ts", UNFORMATTED);
	write("red", "");
	git("add", "a.ts");
	assert.notEqual(commit().status, 0);
	assert.equal(read("smoke-runs"), "run\n");
	assert.equal(git("show", ":a.ts"), FORMATTED);
	rmSync(join(dir, "red"));
	committed();
	assert.equal(head("a.ts"), FORMATTED);
	assert.equal(read("smoke-runs"), "run\nrun\n");
});

test("a partly staged file the check changed stops the commit, staging nothing", (t) => {
	const { git, write, read, commit } = repo(t);
	write("whole.ts", UNFORMATTED);
	write("partial file.ts", FORMATTED);
	git("add", "whole.ts", "partial file.ts");
	write("partial file.ts", `${FORMATTED}export  const b = 2;\n`);
	const result = commit();
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /The check changed partial file\.ts, which is only partly staged/);
	assert.equal(git("show", ":partial file.ts"), FORMATTED);
	assert.equal(git("show", ":whole.ts"), UNFORMATTED);
	assert.equal(read("partial file.ts"), `${FORMATTED}export const b = 2;\n`);
});

test("unformatted staged text stops every try even with a formatted working copy", (t) => {
	const { git, write, commit, committed, head } = repo(t);
	write("partial file.ts", UNFORMATTED);
	git("add", "partial file.ts");
	write("partial file.ts", `${FORMATTED}export const b = 2;\n`);
	assert.notEqual(commit().status, 0);
	const second = commit();
	assert.notEqual(second.status, 0);
	assert.match(second.stderr, /The staged text of partial file\.ts is not formatted/);
	git("add", "partial file.ts");
	committed();
	assert.equal(head("partial file.ts"), `${FORMATTED}export const b = 2;\n`);
});

test("a renamed file with a space in its name is staged as one path, not as the words of it", (t) => {
	const { git, write, committed, head, headFiles } = repo(t);
	git("mv", "README.md", "my notes.ts");
	write("my notes.ts", UNFORMATTED);
	git("add", "my notes.ts");
	write("my", "untracked\n");
	write("notes.ts", UNFORMATTED);
	committed();
	assert.equal(head("my notes.ts"), FORMATTED);
	assert.deepEqual(headFiles().sort(), ["CONTRIBUTING.md", "my notes.ts"]);
});

test("a staged deletion is never added back", (t) => {
	const { git, read, committed, headFiles } = repo(t);
	git("rm", "--cached", "--quiet", "CONTRIBUTING.md");
	committed();
	assert.ok(!headFiles().includes("CONTRIBUTING.md"));
	assert.equal(read("CONTRIBUTING.md"), "contributing\n");
});

test("a path is staged literally: [ab].ts stages no a.ts", (t) => {
	const { git, write, committed, head, headFiles } = repo(t);
	write("[ab].ts", UNFORMATTED);
	git("add", "--", "[ab].ts");
	write("a.ts", UNFORMATTED);
	committed();
	assert.equal(head("[ab].ts"), FORMATTED);
	assert.ok(!headFiles().includes("a.ts"));
});

test("a path starting with a dash is staged as a path, not an option", (t) => {
	const { git, write, committed, head } = repo(t);
	write("-notes.ts", UNFORMATTED);
	git("add", "--", "-notes.ts");
	committed();
	assert.equal(head("-notes.ts"), FORMATTED);
});

test("a staged file missing from the working copy is not staged again when the check makes it", (t) => {
	const { dir, git, write, read, committed, head } = repo(t);
	write("gone.ts", FORMATTED);
	git("add", "gone.ts");
	rmSync(join(dir, "gone.ts"));
	write("make-on-check", "gone.ts");
	committed();
	assert.equal(head("gone.ts"), FORMATTED);
	assert.equal(read("gone.ts"), "made by the check\n");
});

test("the staged text of a staged file missing from the working copy is checked", (t) => {
	const { dir, git, write, commit } = repo(t);
	write("gone.ts", UNFORMATTED);
	git("add", "gone.ts");
	rmSync(join(dir, "gone.ts"));
	const result = commit();
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /The staged text of gone\.ts is not formatted/);
});

test("interleaved staging checks keep the partial and whole decisions of each index", (t) => {
	const { dir, env, git, write } = repo(t);
	const run = (index, cmd, ...args) => execFileSync(cmd, args, {
		cwd: dir, encoding: "utf8", env: { ...env, GIT_INDEX_FILE: join(dir, ".git", index) },
	});
	const stage = (index, command) => run(index, process.execPath, "scripts/pre-commit-stage.mjs", command, `.git/${index}.state`);
	write("a.ts", FORMATTED);
	git("add", "a.ts");
	write("a.ts", `${FORMATTED}export const b = 2;\n`);
	run("other", "git", "read-tree", "HEAD");
	run("other", "git", "add", "a.ts");
	stage("index", "record");
	stage("other", "record");
	stage("index", "restage");
	stage("other", "restage");
	assert.equal(git("show", ":a.ts"), FORMATTED);
	assert.equal(run("other", "git", "show", ":a.ts"), `${FORMATTED}export const b = 2;\n`);
});

test("staged text over 1 MB is checked without swallowing an unstaged edit", (t) => {
	const { dir, git, write, read, commit, committed, head } = repo(t);
	copyFileSync(new URL("../biome.json", import.meta.url), join(dir, "biome.json"));
	mkdirSync(join(dir, "packages/tui/src"), { recursive: true });
	const file = "packages/tui/src/big.ts";
	write("packages/tui/src/baseline.ts", FORMATTED);
	const big = `export const a =\n\t"${"x".repeat(1024 * 1024)}";\n`;
	write(file, `${big}export  const b = 2;\n`);
	git("add", file);
	write(file, big);
	const result = commit();
	assert.notEqual(result.status, 0);
	assert.ok(result.stderr.includes(`The staged text of ${file} is not formatted`), result.stderr);
	git("add", file);
	write(file, `${big}export const b = 2;\n`);
	committed();
	assert.equal(head(file), big);
	assert.equal(read(file), `${big}export const b = 2;\n`);
});

test("the staged text of a partly staged file is formatted as the check formats it: a ✖ stays a ✖", (t) => {
	const { git, write, committed, head } = repo(t);
	const signs = 'export const signs = "✖ ⚠ ℹ ✔";\n';
	write("signs.ts", signs);
	git("add", "signs.ts");
	write("signs.ts", `${signs}export const b = 2;\n`);
	committed();
	assert.equal(head("signs.ts"), signs);
});
