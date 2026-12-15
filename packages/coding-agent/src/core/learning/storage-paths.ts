import { execFileSync } from "node:child_process";
import fs, { type BigIntStats } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { lessonStorageLimit } from "./storage-codec.ts";

function requireSafe(ok: unknown): asserts ok {
	if (!ok) throw new Error("Unsafe lesson storage.");
}

export function identity(stat: BigIntStats): string {
	return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

export function inspect(path: string) {
	return fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
}

export function owner(stat: BigIntStats): boolean {
	return process.getuid !== undefined && stat.uid === BigInt(process.getuid());
}

export function privateFile(stat: BigIntStats): string {
	requireSafe(stat.isFile() && owner(stat) && stat.nlink === 1n && (stat.mode & 0o7777n) === 0o600n);
	requireSafe(stat.size <= BigInt(lessonStorageLimit));
	return `${identity(stat)}:${stat.ctimeNs}:${stat.size}`;
}

/** Call only after checking the parent directories. Preserve BOMs for exact byte comparisons. */
export function readPrivateFile(path: string) {
	const file = inspect(path);
	if (!file) return { text: undefined, stamp: undefined };
	const stamp = privateFile(file);
	const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
	try {
		requireSafe(privateFile(fs.fstatSync(fd, { bigint: true })) === stamp);
		const bytes = Buffer.alloc(Number(file.size));
		requireSafe(fs.readSync(fd, bytes) === bytes.length);
		requireSafe(privateFile(fs.fstatSync(fd, { bigint: true })) === stamp);
		requireSafe(privateFile(fs.lstatSync(path, { bigint: true })) === stamp);
		return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes), stamp };
	} finally {
		fs.closeSync(fd);
	}
}

function checkIndex(root: string): void {
	const marker = join(root, ".git");
	const git = inspect(marker);
	if (!git || (git.isDirectory() && fs.readdirSync(marker).length === 0)) {
		// An empty test marker must not hide an enclosing checkout's index.
		for (let parent = dirname(root); ; parent = dirname(parent)) {
			requireSafe(!inspect(join(parent, ".git")));
			if (dirname(parent) === parent) return;
		}
	}
	requireSafe(git.isDirectory() || git.isFile());

	// Do not inherit Git redirects, configuration, tracing, or transport settings.
	function run(...args: string[]): Buffer {
		return execFileSync(
			"git",
			["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null", ...args],
			{
				cwd: root,
				env: {
					PATH: process.env.PATH,
					GIT_CEILING_DIRECTORIES: dirname(root),
					GIT_CONFIG_NOSYSTEM: "1",
					GIT_CONFIG_GLOBAL: "/dev/null",
					GIT_NO_LAZY_FETCH: "1",
					GIT_ALLOW_PROTOCOL: "",
					GIT_TERMINAL_PROMPT: "0",
				},
				stdio: ["ignore", "pipe", "pipe"],
				timeout: 5000,
			},
		);
	}
	const location = run("rev-parse", "--show-toplevel", "--absolute-git-dir").toString();
	requireSafe(location.startsWith(`${root}\n`) && location.endsWith("\n"));
	const gitDir = location.slice(root.length + 1, -1);
	requireSafe(fs.realpathSync.native(gitDir) === gitDir);
	if (git.isDirectory()) {
		requireSafe(gitDir === marker);
	} else {
		// Linked worktrees point back to their own marker, unlike arbitrary gitdir redirects.
		const backlink = join(gitDir, "gitdir");
		const file = inspect(backlink);
		requireSafe(file?.isFile() && file.size <= 4096n);
		requireSafe(resolve(gitDir, fs.readFileSync(backlink, "utf8").replace(/\n$/, "")) === marker);
	}
	const index = inspect(join(gitDir, "index"));
	requireSafe(!index || index.isFile());
	requireSafe(run("--icase-pathspecs", "ls-files", "--cached", "--", ".zzpi/learning").length === 0);
}

function directory(path: string, create: boolean, leaf: boolean): string | undefined {
	if (create && !inspect(path)) fs.mkdirSync(path, { mode: 0o700 });
	const stat = inspect(path);
	if (!stat && !create) return undefined;
	requireSafe(stat);
	requireSafe(stat.isDirectory() && owner(stat) && fs.realpathSync.native(path) === path);
	requireSafe(leaf ? (stat.mode & 0o7777n) === 0o700n : (stat.mode & 0o022n) === 0n);
	return identity(stat);
}

const ignoreText = "*\n";

/** The transaction owns barrier checks; inspecting again with its barrier held must work. */
export function projectPaths(root: string, mode: "inspect" | "prepare" = "inspect") {
	const rootId = directory(root, false, false);
	requireSafe(rootId);
	checkIndex(root);
	const prepare = mode === "prepare";
	const parent = join(root, ".zzpi");
	const leaf = join(parent, "learning");
	const parentId = directory(parent, prepare, false);
	const leafId = directory(leaf, prepare, true);
	const content = join(leaf, "lessons.json");
	const barrier = join(leaf, ".write");
	const ignore = join(leaf, ".gitignore");
	const existing = inspect(content);
	if (existing) privateFile(existing);
	if (!inspect(ignore)) {
		requireSafe(!existing);
		if (prepare) {
			const fd = fs.openSync(ignore, "wx", 0o600);
			try {
				fs.writeFileSync(fd, ignoreText);
				fs.fsyncSync(fd);
			} finally {
				fs.closeSync(fd);
			}
		}
	}
	const snapshot = readPrivateFile(ignore);
	requireSafe(snapshot.text === ignoreText || (!prepare && !existing && snapshot.text === undefined));
	if (prepare) {
		// Persist the ignore entry before callers may create a prose stage.
		const fd = fs.openSync(leaf, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
		try {
			requireSafe(identity(fs.fstatSync(fd, { bigint: true })) === leafId);
			fs.fsyncSync(fd);
		} finally {
			fs.closeSync(fd);
		}
	}
	return { rootId, parentId, leafId, ignoreStamp: snapshot.stamp, leaf, content, barrier };
}
