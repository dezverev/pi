#!/usr/bin/env node
/**
 * Prepare a standalone release in an isolated clone with origin's push URL
 * pointed at a temporary review remote. Review and public push are manual.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { buildPinnedPackages, smokeHostRelease } from "./local-release.mjs";
import { execNpmSync } from "./npm-command.mjs";
import { findPackageDirectories } from "./package-workspaces.mjs";
import { getPublicWorkspacePackages } from "./release-packages.mjs";

const RELEASE_TARGET = process.argv[2];
const BUMP_TYPES = new Set(["major", "minor", "patch"]);
const SEMVER_RE = /^\d+\.\d+\.\d+$/;

if (!RELEASE_TARGET || (!BUMP_TYPES.has(RELEASE_TARGET) && !SEMVER_RE.test(RELEASE_TARGET))) {
	console.error("Usage: node scripts/release.mjs <major|minor|patch|x.y.z>");
	process.exit(1);
}

function git(...args) {
	console.log(`$ git ${args.join(" ")}`);
	execFileSync("git", args, { stdio: "inherit" });
}

function assertCleanWorktree() {
	const status = execFileSync("git", ["status", "--porcelain"], { encoding: "utf8" });
	if (status.trim()) throw new Error(`Uncommitted changes detected. Commit or stash first.\n${status}`);
}

function reviewDestination() {
	const urls = execFileSync("git", ["remote", "get-url", "--push", "--all", "origin"], { encoding: "utf8" }).trimEnd().split(/\r?\n/);
	const [path] = urls;
	if (urls.length !== 1 || !isAbsolute(path) || !existsSync(path) ||
		execFileSync("git", ["-C", path, "rev-parse", "--is-bare-repository"], { encoding: "utf8" }).trim() !== "true") {
		throw new Error("Set origin's sole push URL to the absolute path of a local bare review repository.");
	}
	return path;
}

function getVersion() {
	const pkg = JSON.parse(readFileSync("packages/ai/package.json", "utf-8"));
	return pkg.version;
}

function compareVersions(a, b) {
	const aParts = a.split(".").map(Number);
	const bParts = b.split(".").map(Number);

	for (let i = 0; i < 3; i++) {
		const diff = (aParts[i] || 0) - (bParts[i] || 0);
		if (diff !== 0) {
			return diff;
		}
	}

	return 0;
}

function removeStaleWorkspaceLockEntries() {
	const workspaceVersions = new Map(getPublicWorkspacePackages().map((pkg) => [pkg.name, pkg.version]));
	const lockPath = "package-lock.json";
	const lock = JSON.parse(readFileSync(lockPath, "utf8"));
	let removed = 0;

	for (const [path, pkg] of Object.entries(lock.packages)) {
		if (!path.startsWith("packages/") || pkg.link === true) {
			continue;
		}
		for (const [name, version] of workspaceVersions) {
			if (path.endsWith(`/node_modules/${name}`) && pkg.version !== version) {
				delete lock.packages[path];
				removed++;
				break;
			}
		}
	}

	if (removed > 0) {
		writeFileSync(lockPath, `${JSON.stringify(lock, null, "\t")}\n`);
		console.log(`Removed ${removed} stale workspace package lock ${removed === 1 ? "entry" : "entries"}.`);
	}
	return removed;
}

function bumpOrSetVersion(target) {
	if (BUMP_TYPES.has(target)) {
		execNpmSync(["run", `version:${target}`], { stdio: "inherit" });
	} else {
		const currentVersion = getVersion();
		if (compareVersions(target, currentVersion) <= 0) {
			throw new Error(`Explicit version ${target} must be greater than current version ${currentVersion}.`);
		}
		execNpmSync(["version", target, "--workspace", "packages", "--no-git-tag-version", "--no-workspaces-update"], { stdio: "inherit" });
		execFileSync(process.execPath, ["scripts/sync-versions.js"], { stdio: "inherit" });
	}

	// version:* already syncs pins and refreshes the lock. Repeat that refresh
	// only if npm left stale nested workspace versions that we had to remove.
	const removed = removeStaleWorkspaceLockEntries();
	if (removed > 0 || !BUMP_TYPES.has(target)) {
		execNpmSync(["install", "--package-lock-only", "--ignore-scripts"], { stdio: "inherit" });
	}
	execNpmSync(["ci", "--ignore-scripts"], { stdio: "inherit" });
	return getVersion();
}

function updateChangelogsForRelease(version) {
	const date = new Date().toISOString().split("T")[0];
	const changelogs = [];
	for (const directory of findPackageDirectories()) {
		const path = join(directory, "CHANGELOG.md");
		if (!existsSync(path)) continue;
		changelogs.push(path);
		const content = readFileSync(path, "utf8");
		if (!content.includes("## [Unreleased]")) {
			console.log(`  Skipping ${path}: no [Unreleased] section`);
			continue;
		}
		writeFileSync(path, content.replace("## [Unreleased]", `## [${version}] - ${date}`));
	}
	return changelogs;
}

function addUnreleasedSections(changelogs) {
	// Only the generated changelog follow-up can skip CI. Do not sweep other
	// changes into it, even if a release commit hook left the tree dirty.
	assertCleanWorktree();
	for (const path of changelogs) {
		const content = readFileSync(path, "utf8");
		writeFileSync(path, content.replace(/^(# Changelog\n\n)/, "$1## [Unreleased]\n\n"));
	}
	git("commit", "-m", "Add [Unreleased] section for next cycle [skip ci]", "--only", "--", ...changelogs);
}

assertCleanWorktree();
const review = reviewDestination();
if (execFileSync("git", ["branch", "--show-current"], { encoding: "utf8" }).trim() !== "main") {
	throw new Error("Prepare the release on main in an isolated clone.");
}
const version = bumpOrSetVersion(RELEASE_TARGET);
console.log(`Preparing release v${version}...`);
const changelogs = updateChangelogsForRelease(version);

buildPinnedPackages();
execNpmSync(["run", "check"], { stdio: "inherit" });
// Only set with explicit user approval. Checks and the standalone smoke still run.
if (process.env.PI_RELEASE_SKIP_TESTS === "1") {
	console.log("Skipping ./test.sh (PI_RELEASE_SKIP_TESTS=1)");
} else {
	execFileSync("./test.sh", { stdio: "inherit" });
}
smokeHostRelease(version);

const changed = execFileSync("git", ["ls-files", "-m", "-o", "-d", "--exclude-standard", "-z"], { encoding: "utf8" });
const paths = [...new Set(changed.split("\0").filter(Boolean))];
if (paths.length) git("add", "--", ...paths);
git("commit", "-m", `Release v${version}`);
git("tag", `v${version}`);
if (changelogs.length) addUnreleasedSections(changelogs);

console.log("Pushing to the review remote...");
if (reviewDestination() !== review) throw new Error("Review destination changed during preparation.");
git("push", "--atomic", "origin", "refs/heads/main", `refs/tags/v${version}`);
console.log(`Review v${version} and run the host binary's model and interactive tmux checks before any public push.`);
