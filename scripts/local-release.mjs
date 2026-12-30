#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { execNpmSync } from "./npm-command.mjs";
import { getPublicWorkspacePackages } from "./release-packages.mjs";

function printUsage() {
	console.log(`Usage: node scripts/local-release.mjs [options]

Build and smoke-test the host standalone from pinned model data.
Each run creates a private release directory containing bun/ and the archive.

Options:
  --out <dir>   Output parent outside the repository (default: ${tmpdir()})
  --force       Reuse an existing output parent without deleting previous files
  --help        Show this help
`);
}

function contains(parent, child) {
	const path = relative(parent, child);
	return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}

function createOutputDirectory(out, force) {
	const root = realpathSync.native(process.cwd());
	const parent = resolve(out ?? tmpdir());
	// Resolve existing ancestors first so even a symlink followed by a new
	// subdirectory cannot redirect the host build into the checkout.
	let ancestor = parent;
	while (!existsSync(ancestor)) {
		if (dirname(ancestor) === ancestor) throw new Error(`Cannot resolve output directory: ${parent}`);
		ancestor = dirname(ancestor);
	}
	const target = join(realpathSync.native(ancestor), relative(ancestor, parent));
	if (contains(root, target) || (out !== undefined && contains(target, root))) {
		throw new Error(`Output must be outside the repository and not its ancestor: ${parent}`);
	}
	if (out !== undefined && ancestor === parent) {
		if (!lstatSync(parent).isDirectory()) throw new Error(`Expected an output directory, not a file or symlink: ${parent}`);
		if (!force) throw new Error(`Output directory already exists. Use --force to reuse it: ${parent}`);
	}
	mkdirSync(target, { recursive: true, mode: 0o700 });
	return mkdtempSync(join(target, "zzpi-release-"));
}

export function buildPinnedPackages() {
	execFileSync(process.execPath, ["scripts/hydrate-pinned-model-catalog.mjs"], { stdio: "inherit" });
	// The workspace-wide clean also deletes saved eval reports and sessions.
	for (const { directory } of getPublicWorkspacePackages()) {
		rmSync(join(directory, "dist"), { recursive: true, force: true });
	}
	// The AI workspace's offline build also validates the hydrated model data.
	execNpmSync(["run", "build:offline"], { stdio: "inherit" });
}

export function smokeHostRelease(version, output = createOutputDirectory()) {
	const os = process.platform === "win32" ? "windows" : process.platform;
	const platform = `${os}-${process.arch}`;
	const windows = os === "windows";
	const archive = `pi-${platform}.${windows ? "zip" : "tar.gz"}`;
	const binary = join(output, "bun", windows ? "zzpi.exe" : "zzpi");
	// build-binaries.sh removes its --out before compiling. Never pass it a
	// caller-supplied directory. It extracts the archive back into <platform>.
	const build = mkdtempSync(join(output, "build-"));
	const bashOutput = windows ? execFileSync("cygpath", ["-u", build], { encoding: "utf8" }).trim() : build;
	console.log(`Host release directory: ${output}`);
	execFileSync("bash", [
		"./scripts/build-binaries.sh", "--skip-install", "--skip-build", "--offline-model-data",
		"--platform", platform, "--out", bashOutput,
	], { stdio: "inherit" });
	renameSync(join(build, platform), join(output, "bun"));
	renameSync(join(build, archive), join(output, archive));
	rmSync(build, { recursive: true });

	const cwd = mkdtempSync(join(output, "smoke-"));
	const env = { ...process.env, PI_OFFLINE: "1", PI_CODING_AGENT_DIR: cwd, TMPDIR: cwd, TMP: cwd, TEMP: cwd };
	try {
		delete env.PI_PACKAGE_DIR;
		const actual = execFileSync(binary, ["--version"], { cwd, env, encoding: "utf8" }).trim();
		if (actual !== version) throw new Error(`Expected zzpi ${version}, got ${actual}`);
		const help = execFileSync(binary, ["--help"], { cwd, env, encoding: "utf8" });
		if (!help.includes("Usage:")) throw new Error("Missing usage in zzpi --help");
		execFileSync(process.execPath, [resolve("scripts/smoke-test-codemode-binary.mjs"), binary], { cwd, env, stdio: "inherit" });
	} finally {
		rmSync(cwd, { recursive: true, force: true });
	}
	console.log(`Verified zzpi ${version}: ${binary}\nArchive: ${join(output, archive)}`);
}

if (import.meta.main) {
	const { values } = parseArgs({
		options: { force: { type: "boolean" }, help: { type: "boolean" }, out: { type: "string" } },
	});
	if (values.help) {
		printUsage();
		process.exit(0);
	}
	const root = JSON.parse(readFileSync("package.json", "utf8"));
	if (root.name !== "pi-monorepo") throw new Error("Run this script from the repository root");
	const { version } = JSON.parse(readFileSync("packages/coding-agent/package.json", "utf8"));
	const output = createOutputDirectory(values.out, values.force);
	buildPinnedPackages();
	smokeHostRelease(version, output);
}
