// `npm run check` formats the working copy. Only files staged whole before it ran may be staged whole afterwards.
// Usage: node scripts/pre-commit-stage.mjs record|restage <hook-private state file>
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	closeSync,
	copyFileSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	openSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, normalize, sep } from "node:path";
import { fileURLToPath } from "node:url";

const BIOME_CHECK = fileURLToPath(new URL("./biome-check.mjs", import.meta.url));

const [command, state] = process.argv.slice(2);
if (!state) throw new Error("Missing hook state file");
if (command === "record") record();
else if (command === "restage") restage();
else throw new Error(`usage: pre-commit-stage.mjs record|restage (got ${command})`);

function record() {
	const unstaged = new Set(gitNames(["diff", "--name-only", "-z", "--no-renames"]));
	const whole = [];
	const partial = [];
	const notWhole = [];
	for (const entry of stagedEntries()) {
		const present = isFile(entry.path);
		if (present && !unstaged.has(entry.path)) whole.push(entry.path);
		else {
			if (present) partial.push({ path: entry.path, hash: hashOf(entry.path) });
			// Even a missing working copy can have staged text that the regular check won't see.
			if (entry.mode === "100644" || entry.mode === "100755") notWhole.push(entry);
		}
	}
	const unformatted = unformattedEntries(notWhole);
	for (const { path } of unformatted) {
		console.error(`The staged text of ${path} is not formatted (Biome would change it). Stage its formatting and retry.`);
	}
	if (unformatted.length > 0) process.exit(1);
	writeFileSync(state, JSON.stringify({ whole, partial }));
}

function restage() {
	const { whole, partial } = JSON.parse(readFileSync(state, "utf8"));
	// Check every partial file before staging anything, including the formatted whole files.
	const changed = partial.filter(({ path, hash }) => !isFile(path) || hashOf(path) !== hash);
	for (const { path } of changed) {
		console.error(`The check changed ${path}, which is only partly staged. Stage its formatting yourself and retry.`);
	}
	if (changed.length > 0) process.exit(1);
	const present = whole.filter(isFile);
	if (present.length === 0) return;
	execFileSync("git", ["--literal-pathspecs", "add", "--pathspec-from-file=-", "--pathspec-file-nul"], {
		input: present.map((path) => `${path}\0`).join(""),
		stdio: ["pipe", "inherit", "inherit"],
	});
}

function stagedEntries() {
	// --raw -z without renames gives a header and one literal path per change. Never re-add a staged deletion.
	const fields = gitNames(["diff", "--cached", "--raw", "--no-abbrev", "-z", "--no-renames", "--diff-filter=d"]);
	const entries = [];
	for (let i = 0; i < fields.length; i += 2) {
		const [, mode, , blob] = fields[i].split(" ");
		entries.push({ path: fields[i + 1], mode, blob });
	}
	return entries;
}

function gitNames(args) {
	return execFileSync("git", args, { encoding: "utf8", maxBuffer: Infinity, stdio: ["ignore", "pipe", "inherit"] })
		.split("\0")
		.filter(Boolean);
}

function hashOf(path) {
	return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function isFile(path) {
	return lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

// Run the root formatter on staged blobs at their original paths, away from the working copy. Biome's stdin
// output can change Unicode characters, and piping large blobs through execFileSync can exceed its buffer.
function unformattedEntries(entries) {
	if (entries.length === 0) return [];
	const root = mkdtempSync(join(tmpdir(), "pi-pre-commit-biome-"));
	try {
		const config = JSON.parse(readFileSync("biome.json", "utf8"));
		const settings = new Set(["biome.json", ...(config.plugins ?? []).map(normalize)]);
		for (const path of settings) {
			if (isAbsolute(path) || path === ".." || path.startsWith(`..${sep}`)) {
				throw new Error(`Expected a repository-relative Biome configuration path: ${path}`);
			}
			if (path === "biome.json") continue;
			const file = join(root, path);
			mkdirSync(dirname(file), { recursive: true });
			copyFileSync(path, file);
		}
		const files = [];
		for (const entry of entries) {
			if (settings.has(normalize(entry.path))) continue;
			const file = join(root, entry.path);
			mkdirSync(dirname(file), { recursive: true });
			const fd = openSync(file, "w");
			try {
				execFileSync("git", ["cat-file", "blob", entry.blob], { stdio: ["ignore", fd, "inherit"] });
			} finally {
				closeSync(fd);
			}
			// Native Biome skips files over 1 MiB by default. Raise only the temporary check's limit.
			config.files ??= {};
			config.files.maxSize = Math.max(config.files.maxSize ?? 1024 * 1024, lstatSync(file).size + 1);
			files.push({ entry, file, hash: hashOf(file) });
		}
		if (files.length === 0) return [];
		writeFileSync(join(root, "biome.json"), JSON.stringify(config));
		// The WASM fallback discovers files with git ls-files. Point it at just the temporary tree and an empty index.
		const gitDir = execFileSync("git", ["rev-parse", "--absolute-git-dir"], { encoding: "utf8" }).trim();
		const result = spawnSync(process.execPath, [BIOME_CHECK, "--write"], {
			cwd: root,
			env: { ...process.env, GIT_DIR: gitDir, GIT_WORK_TREE: root, GIT_INDEX_FILE: join(root, ".git-index") },
			stdio: "ignore",
		});
		if (result.error) throw result.error;
		if (result.signal !== null) throw new Error(`biome-check.mjs ended by ${result.signal}`);
		// Lint diagnostics belong to the normal check. Here only changes the formatter would make count.
		return files.filter(({ file, hash }) => hashOf(file) !== hash).map(({ entry }) => entry);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}
