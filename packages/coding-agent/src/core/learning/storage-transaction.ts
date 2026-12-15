import { randomUUID } from "node:crypto";
import fs from "node:fs";
import { basename, dirname, join } from "node:path";
import { decodeProjectLessons, type encodeProjectLessons } from "./storage-codec.ts";
import { identity, inspect, owner, privateFile, projectPaths, readPrivateFile } from "./storage-paths.ts";

type Paths = ReturnType<typeof projectPaths>;
type Check = () => void;

function check(ok: unknown): asserts ok {
	if (!ok) throw new Error("Lesson storage changed.");
}

function directoryId(path: string): string {
	const stat = fs.lstatSync(path, { bigint: true });
	check(stat.isDirectory() && owner(stat) && (stat.mode & 0o7777n) === 0o700n);
	return identity(stat);
}

function syncDirectory(path: string, expected: string | undefined): void {
	const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_DIRECTORY | fs.constants.O_NOFOLLOW);
	try {
		check(identity(fs.fstatSync(fd, { bigint: true })) === expected);
		fs.fsyncSync(fd);
	} finally {
		fs.closeSync(fd);
	}
}

function stamp(path: string): string | undefined {
	const stat = inspect(path);
	return stat && privateFile(stat);
}

interface Owned {
	assert: Check;
	retain: boolean;
	id: string;
}

/** Keep the descriptor open so even unlink and immediate recreation cannot reuse its inode. */
function withOwned<T>(path: string, text: string, run: (file: Owned) => T): T {
	const directory = dirname(path);
	const parent = directoryId(directory);
	const fd = fs.openSync(path, "wx", 0o600);
	let file: Owned | undefined;
	try {
		fs.writeFileSync(fd, text);
		fs.fsyncSync(fd);
		const stat = fs.fstatSync(fd, { bigint: true });
		const expected = privateFile(stat);
		file = {
			id: identity(stat),
			retain: false,
			assert() {
				check(directoryId(directory) === parent && stamp(path) === expected);
			},
		};
		file.assert();
		check(readPrivateFile(path).text === text);
		return run(file);
	} finally {
		try {
			if (!file?.retain) {
				const current = inspect(path);
				if (current && identity(current) === identity(fs.fstatSync(fd, { bigint: true }))) {
					check(directoryId(directory) === parent);
					file?.assert();
					fs.unlinkSync(path);
				}
			}
		} finally {
			fs.closeSync(fd);
		}
	}
}

/** Caller checks the profile boundary before entry. Hold through the entire synchronous read/transform/write. */
export function withPrivateLock<T>(directory: string, run: (assertLock: Check) => T): T {
	return withOwned(join(directory, ".write"), "", (lock) => run(lock.assert));
}

/** Inside withPrivateLock. Caller rechecks lock, authorization, profile and original target stamp. */
export function publishPrivate(target: string, text: string, recheck: Check): void {
	const directory = dirname(target);
	const parent = directoryId(directory);
	const temp = `${target}.${randomUUID()}.tmp`;
	withOwned(temp, text, (stage) => {
		recheck();
		stage.assert();
		fs.renameSync(temp, target);
		stage.retain = true;
		syncDirectory(directory, parent);
	});
}

function compare(before: Paths, now: Paths, preparing = false): void {
	check(before.rootId === now.rootId && before.leaf === now.leaf);
	for (const key of ["parentId", "leafId", "ignoreStamp"] as const) {
		check((preparing && before[key] === undefined) || before[key] === now[key]);
	}
}

interface Publication {
	root: string;
	before: Paths;
	contentStamp: string | undefined;
	sealStamp: string | undefined;
	sealPath: string;
	authorityText: string;
	next: ReturnType<typeof encodeProjectLessons>;
	recheck: Check;
}

/**
 * Inside withPrivateLock, after authenticating the old pair. Caller rechecks authority, profile,
 * session and private lock. This function checks both original stamps (including absence).
 * A stopped writer's barrier requires manual inspection: only install the private .prepared seal
 * matching these exact bytes and scope, never derive one from the checkout or replace consent.
 */
export function publishProject(publication: Publication): void {
	const { root, before, contentStamp, sealStamp, sealPath, authorityText, next, recheck } = publication;
	const { content, seal } = next;
	const scope = basename(sealPath, ".seal");
	check(/^[a-f0-9]{64}$/.test(scope) && basename(sealPath) === `${scope}.seal`);
	decodeProjectLessons(scope, authorityText, seal, content);
	const directory = dirname(sealPath);
	const privateId = directoryId(directory);
	check((contentStamp === undefined) === (sealStamp === undefined));
	const original = projectPaths(root);
	compare(before, original);
	check(!inspect(original.barrier) && stamp(original.content) === contentStamp && stamp(sealPath) === sealStamp);
	const paths = projectPaths(root, "prepare");
	compare(original, paths, true);
	const { leaf, leafId, barrier, content: target } = paths;
	const temp = `${target}.${randomUUID()}.tmp`;
	const prepared = `${sealPath}.${randomUUID()}.prepared`;
	withOwned(barrier, "", (lock) => {
		withOwned(temp, content, (project) => {
			withOwned(prepared, seal, (commitment) => {
				syncDirectory(directory, privateId);
				syncDirectory(leaf, leafId);
				syncDirectory(dirname(leaf), paths.parentId);
				syncDirectory(root, paths.rootId);
				function assertReady(): void {
					compare(paths, projectPaths(root));
					recheck();
					// Pin the local names again after the callback, without another Git subprocess.
					check(identity(fs.lstatSync(root, { bigint: true })) === paths.rootId);
					check(identity(fs.lstatSync(dirname(leaf), { bigint: true })) === paths.parentId);
					check(directoryId(leaf) === leafId && directoryId(directory) === privateId);
					check(stamp(join(leaf, ".gitignore")) === paths.ignoreStamp && stamp(sealPath) === sealStamp);
					lock.assert();
					commitment.assert();
				}
				assertReady();
				check(stamp(target) === contentStamp);
				project.assert();
				fs.renameSync(temp, target);
				project.retain = true;
				commitment.retain = true;
				lock.retain = true;
				syncDirectory(leaf, leafId);
				assertReady();
				check(identity(fs.lstatSync(target, { bigint: true })) === project.id);
				check(readPrivateFile(target).text === content);
				fs.renameSync(prepared, sealPath);
				syncDirectory(directory, privateId);
				lock.retain = false;
			});
		});
	});
	syncDirectory(leaf, leafId);
}
