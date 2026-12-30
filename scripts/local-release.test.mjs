import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
	copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, parse } from "node:path";
import test from "node:test";

const host = `${process.platform}-${process.arch}`;
const stale = "packages/coding-agent/node_modules/@test/ai";

function fixture(t) {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "zzpi-local-test-")));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const repo = join(root, "checkout");
	const bin = join(root, "bin");
	const log = join(root, "commands");
	mkdirSync(bin);
	mkdirSync(join(repo, "scripts"), { recursive: true });
	for (const name of ["release.mjs", "local-release.mjs", "npm-command.mjs", "package-workspaces.mjs", "release-packages.mjs", "sync-versions.js"]) {
		copyFileSync(new URL(name, import.meta.url), join(repo, "scripts", name));
	}
	const write = (name, data) => writeFileSync(join(repo, name), JSON.stringify(data));
	write("package.json", { name: "pi-monorepo", type: "module" });
	write("package-lock.json", { packages: {} });
	mkdirSync(join(repo, "packages/evals/.eval"), { recursive: true });
	write("packages/evals/.eval/report.json", { keep: true });
	write("packages/evals/package.json", { name: "evals", private: true });
	mkdirSync(join(repo, "packages/ai/dist"), { recursive: true });
	write("packages/ai/dist/stale.json", {});
	mkdirSync(join(repo, "packages/ai"), { recursive: true });
	mkdirSync(join(repo, "packages/coding-agent"));
	write("packages/ai/package.json", { name: "@test/ai", version: "1.2.3" });
	write("packages/coding-agent/package.json", { name: "@dezverev/zzpi", version: "1.2.3", dependencies: { "@test/ai": "1.2.3" } });
	writeFileSync(join(repo, "packages/ai/CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n### Fixed\n\n- Example\n");

	// No real Git, npm, Bun or provider on the fixture's PATH. The version
	// command simulates npm's workspace bump but runs the real pin synchronizer.
	symlinkSync(process.execPath, join(bin, "node"));
	function stub(path, body) {
		writeFileSync(path, `#!/usr/bin/env node
import fs from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
const args = process.argv.slice(2);
const env = process.env;
const record = command => fs.appendFileSync(env.LOG, command + "\\n");
${body}\n`, { mode: 0o755 });
	}
	stub(join(bin, "git"), `
record("git " + args.join(" "));
if (args[0] === "remote") console.log(env.PUSH_URL ?? env.TMPDIR);
if (args[0] === "-C") console.log(env.BARE ?? "true");
if (args[0] === "branch") console.log(env.BRANCH ?? "main");
if (args[0] === "status" && (env.DIRTY || (env.DIRTY_AFTER_TAG && fs.readFileSync(env.LOG, "utf8").includes("git tag")))) console.log(" M unrelated.txt");
if (args[0] === "ls-files") process.stdout.write("packages/ai/package.json\\0packages/ai/CHANGELOG.md\\0");`);
	stub(join(bin, "npm"), `
record("npm " + args.join(" "));
const patch = args[1] === "version:patch";
if (patch || args[0] === "version") {
	for (const dir of ["ai", "coding-agent"]) {
		const file = join("packages", dir, "package.json");
		const pkg = JSON.parse(fs.readFileSync(file));
		pkg.version = patch ? "1.2.4" : args[1];
		fs.writeFileSync(file, JSON.stringify(pkg));
	}
	if (patch) execFileSync(process.execPath, ["scripts/sync-versions.js"]);
}`);
	stub(join(repo, "scripts/hydrate-pinned-model-catalog.mjs"), `record("hydrate");`);
	writeFileSync(join(repo, "test.sh"), '#!/bin/sh\necho test >> "$LOG"\n', { mode: 0o755 });
	stub(join(bin, "bash"), `
const output = args.pop();
record("bash " + args.join(" "));
const platform = args.at(-2);
fs.mkdirSync(join(output, platform), { recursive: true });
fs.writeFileSync(join(output, "pi-" + platform + ".tar.gz"), "archive");
fs.copyFileSync(join(env.PATH, "cli"), join(output, platform, "zzpi"));`);
	stub(join(bin, "cli"), `
if (env.PI_PACKAGE_DIR) throw new Error("smoke inherited PI_PACKAGE_DIR");
record(args[0] + " " + process.cwd());
if (args[0] === "--version") console.log(env.VERSION);
if (args[0] === "--help") console.log(env.BAD_HELP ? "" : "Usage: zzpi");`);
	stub(join(repo, "scripts/smoke-test-codemode-binary.mjs"), `
record("codemode " + process.cwd() + " " + args[0]);
if (env.FAIL_SMOKE) process.exit(1);`);

	function run(script, args, env = {}) {
		writeFileSync(log, "");
		const result = spawnSync(process.execPath, [`scripts/${script}.mjs`, ...args], {
			cwd: repo,
			encoding: "utf8",
			env: { PATH: bin, LOG: log, TMPDIR: root, PI_PACKAGE_DIR: repo, VERSION: script === "release" ? "1.2.4" : "1.2.3", ...env },
		});
		return { ...result, commands: readFileSync(log, "utf8").split("\n").filter(Boolean) };
	}
	return { root, repo, run, write };
}

const build = ["hydrate", "npm run build:offline"];
const remoteCheck = (root) => ["git remote get-url --push --all origin", `git -C ${root} rev-parse --is-bare-repository`];
const preflight = (root) => ["git status --porcelain", ...remoteCheck(root), "git branch --show-current"];
function verifyHost(result, parent) {
	assert.equal(result.status, 0, result.stderr);
	const output = result.stdout.match(/Host release directory: (.+)/)[1];
	assert.equal(dirname(output), parent);
	assert.equal(statSync(output).mode & 0o077, 0);
	const binary = join(output, "bun/zzpi");
	const archive = join(output, `pi-${host}.tar.gz`);
	for (const path of [binary, archive]) {
		assert.ok(existsSync(path));
		assert.ok(result.stdout.includes(path));
	}
	const cwd = result.commands.find((command) => command.startsWith("--version ")).slice("--version ".length);
	assert.equal(dirname(cwd), output);
	return [
		`bash ./scripts/build-binaries.sh --skip-install --skip-build --offline-model-data --platform ${host} --out`,
		`--version ${cwd}`, `--help ${cwd}`, `codemode ${cwd} ${binary}`,
	];
}

test("post-bump pinned build, checks, tests and outside smoke precede review commits and pushes", (t) => {
	const { root, repo, run } = fixture(t);
	const previous = join(repo, "packages/coding-agent/CHANGELOG.md");
	writeFileSync(previous, "# Changelog\n\n## [1.2.3] - 2026-01-01\n");
	const result = run("release", ["patch"]);
	assert.deepEqual(result.commands, [
		...preflight(root), "npm run version:patch", "npm ci --ignore-scripts", ...build, "npm run check", "test",
		...verifyHost(result, root),
		"git ls-files -m -o -d --exclude-standard -z", "git add -- packages/ai/package.json packages/ai/CHANGELOG.md",
		"git commit -m Release v1.2.4", "git tag v1.2.4", "git status --porcelain",
		"git commit -m Add [Unreleased] section for next cycle [skip ci] --only -- packages/ai/CHANGELOG.md packages/coding-agent/CHANGELOG.md",
		...remoteCheck(root), "git push --atomic origin refs/heads/main refs/tags/v1.2.4",
	]);
	assert.equal(readFileSync(previous, "utf8"), "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n");
	assert.match(readFileSync(join(repo, "packages/ai/CHANGELOG.md"), "utf8"), /## \[Unreleased\]\n\n## \[1\.2\.4\] - \d{4}-\d\d-\d\d/);
});

test("explicit version syncs pins and repairs stale lock once; approved skip only omits test.sh", (t) => {
	const { root, repo, run, write } = fixture(t);
	write("package-lock.json", { packages: { [stale]: { version: "1.2.3" }, "node_modules/@test/ai": { link: true } } });
	const result = run("release", ["2.0.0"], { VERSION: "2.0.0", PI_RELEASE_SKIP_TESTS: "1" });
	const smoke = verifyHost(result, root);
	assert.deepEqual(result.commands.slice(0, result.commands.indexOf(smoke.at(-1)) + 1), [
		...preflight(root), "npm version 2.0.0 --workspace packages --no-git-tag-version --no-workspaces-update",
		"npm install --package-lock-only --ignore-scripts", "npm ci --ignore-scripts", ...build, "npm run check", ...smoke,
	]);
	assert.deepEqual(JSON.parse(readFileSync(join(repo, "package-lock.json"))).packages, { "node_modules/@test/ai": { link: true } });
	assert.equal(JSON.parse(readFileSync(join(repo, "packages/coding-agent/package.json"))).dependencies["@test/ai"], "2.0.0");
});

test("stale bump lock triggers repair and post-tag changes block the skip-CI commit", (t) => {
	const { root, run, write } = fixture(t);
	write("package-lock.json", { packages: { [stale]: { version: "1.2.3" } } });
	const result = run("release", ["patch"], { DIRTY_AFTER_TAG: "1" });
	assert.notEqual(result.status, 0);
	assert.match(result.stderr, /Uncommitted changes detected/);
	assert.deepEqual(result.commands.slice(preflight(root).length, preflight(root).length + 3), ["npm run version:patch", "npm install --package-lock-only --ignore-scripts", "npm ci --ignore-scripts"]);
	assert.deepEqual(result.commands.slice(-3), ["git commit -m Release v1.2.4", "git tag v1.2.4", "git status --porcelain"]);
});

test("unsafe push destinations, dirty checkout, wrong branch and non-increasing version stop before bump", (t) => {
	const { root, run } = fixture(t);
	for (const env of [
		{ PUSH_URL: "https://github.com/test/example.git" }, { PUSH_URL: `${root}\n${root}` }, { BARE: "false" },
		{ DIRTY: "1" }, { BRANCH: "other" },
	]) {
		const result = run("release", ["patch"], env);
		assert.notEqual(result.status, 0);
		assert.ok(result.commands.every((command) => preflight(root).includes(command)));
	}
	const result = run("release", ["1.2.3"]);
	assert.notEqual(result.status, 0);
	assert.deepEqual(result.commands, preflight(root));
});

for (const [flag, lastCommand] of [["VERSION", "--version"], ["BAD_HELP", "--help"], ["FAIL_SMOKE", "codemode"]]) {
	test(`${lastCommand} failure blocks commits, tags and pushes`, (t) => {
		const { root, run } = fixture(t);
		const result = run("release", ["patch"], { [flag]: "bad" });
		assert.notEqual(result.status, 0);
		assert.ok(result.commands.at(-1).startsWith(`${lastCommand} `), result.stderr);
		assert.deepEqual(result.commands.filter((command) => command.startsWith("git ")), preflight(root));
	});
}

test("independent release builds once; --force reuses the parent without deleting anything", (t) => {
	const { root, run, repo } = fixture(t);
	const out = join(root, "custom output");
	const first = run("local-release", ["--out", out]);
	assert.deepEqual(first.commands, [...build, ...verifyHost(first, out)]);
	assert.equal(existsSync(join(repo, "packages/ai/dist/stale.json")), false);
	assert.equal(existsSync(join(repo, "packages/evals/.eval/report.json")), true);
	writeFileSync(join(out, "unrelated"), "keep");
	const refused = run("local-release", ["--out", out]);
	assert.notEqual(refused.status, 0);
	assert.deepEqual(refused.commands, []);
	const next = run("local-release", ["--force", "--out", out]);
	assert.deepEqual(next.commands, [...build, ...verifyHost(next, out)]);
	assert.notEqual(first.stdout, next.stdout);
	verifyHost(first, out);
	assert.equal(readFileSync(join(out, "unrelated"), "utf8"), "keep");
});

test("unsafe output, including symlink aliases and checkout TMPDIR, fails before hydration", (t) => {
	const { root, repo, run } = fixture(t);
	const alias = join(root, "alias");
	symlinkSync(repo, alias);
	const unsafe = [repo, root, parse(repo).root, join(repo, "new"), alias, join(alias, "new")];
	const caseAlias = join(root, "CHECKOUT");
	if (existsSync(caseAlias)) unsafe.push(join(caseAlias, "new"));
	for (const path of unsafe) {
		const result = run("local-release", ["--out", path, "--force"]);
		assert.notEqual(result.status, 0);
		assert.match(result.stderr, /outside the repository/);
		assert.deepEqual(result.commands, []);
	}
	assert.equal(existsSync(join(repo, "new")), false);
	const result = run("local-release", [], { TMPDIR: repo });
	assert.notEqual(result.status, 0);
	assert.deepEqual(result.commands, []);
});
