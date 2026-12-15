import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { captureLesson, initializeLessonDocument } from "../src/core/learning/lessons.ts";
import {
	decodeProjectLessons,
	encodeProjectAuthority,
	encodeProjectLessons,
} from "../src/core/learning/storage-codec.ts";
import { identity, projectPaths, readPrivateFile } from "../src/core/learning/storage-paths.ts";
import { publishPrivate, publishProject, withPrivateLock } from "../src/core/learning/storage-transaction.ts";

const scope = "a".repeat(64);
const grant = { ...initializeLessonDocument(scope), granted: true, grantId: "b".repeat(64) };
const authorityText = encodeProjectAuthority(scope, grant);
const previous = encodeProjectLessons(scope, grant);
const next = encodeProjectLessons(
	scope,
	captureLesson(grant, "asset scale | Export bounds differed | Compare asset bounds | Cause uncertain", 1),
);

function id(path: string): string {
	return identity(fs.lstatSync(path, { bigint: true }));
}

function replace(path: string, text: string): void {
	fs.unlinkSync(path);
	fs.writeFileSync(path, text, { mode: 0o600 });
}

function stage(directory: string, suffix: string): string {
	const matches = fs.readdirSync(directory).filter((name) => name.endsWith(suffix));
	expect(matches).toHaveLength(1);
	return join(directory, matches[0]);
}

let base: string;
let root: string;
let profile: string;
let sealPath: string;
let privateLock: string;
let paths: ReturnType<typeof projectPaths>;

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "lesson-commit-")));
	root = join(base, "checkout");
	profile = join(base, "profile");
	sealPath = join(profile, `${scope}.seal`);
	privateLock = join(profile, ".write");
	for (const directory of [root, profile]) fs.mkdirSync(directory, { mode: 0o700 });
	paths = projectPaths(root);
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(base, { recursive: true, force: true });
});

function snapshot() {
	return {
		root,
		before: projectPaths(root),
		sealPath,
		authorityText,
		contentStamp: readPrivateFile(paths.content).stamp,
		sealStamp: readPrivateFile(sealPath).stamp,
		next,
	};
}

function publish(pair = next, hook?: () => void): void {
	withPrivateLock(profile, (assertLock) => {
		publishProject({
			...snapshot(),
			next: pair,
			recheck() {
				hook?.();
				assertLock();
			},
		});
	});
}

describe("lesson publication", () => {
	it("holds both distinct locks across renames and flushes the stages and directories first", () => {
		const synced = new Set<string>();
		const sync = fs.fsyncSync;
		vi.spyOn(fs, "fsyncSync").mockImplementation((fd) => {
			sync(fd);
			synced.add(identity(fs.fstatSync(fd, { bigint: true })));
		});
		const rename = fs.renameSync;
		const order: string[] = [];
		const locks: string[][] = [];
		vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
			order.push(String(to));
			locks.push([id(privateLock), id(paths.barrier)]);
			expect(readPrivateFile(paths.barrier).text).toBe("");
			expect(readPrivateFile(privateLock).text).toBe("");
			const prepared = stage(profile, ".prepared");
			expect(readPrivateFile(prepared).text).toBe(next.seal);
			if (to === paths.content) {
				expect(from).toBe(stage(paths.leaf, ".tmp"));
				for (const path of [String(from), prepared, paths.barrier, profile, paths.leaf]) {
					expect(synced.has(id(path))).toBe(true);
				}
			} else {
				expect(from).toBe(prepared);
				expect(readPrivateFile(paths.content).text).toBe(next.content);
			}
			rename(from, to);
		});
		publish();
		expect(order).toEqual([paths.content, sealPath]);
		expect(locks[0]).toEqual(locks[1]);
		expect(locks[0][0]).not.toBe(locks[0][1]);
		expect(fs.readdirSync(profile)).toEqual([`${scope}.seal`]);
		expect(fs.readdirSync(paths.leaf).sort()).toEqual([".gitignore", "lessons.json"]);
		expect(readPrivateFile(sealPath).text).toBe(next.seal);
	});

	it.each([1, 2])("preserves the correct generation on rename %i failure", (failure) => {
		publish(previous);
		const rename = fs.renameSync;
		let attempt = 0;
		vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
			if (++attempt === failure) throw new Error("rename fault");
			rename(from, to);
		});
		expect(() => publish()).toThrow("rename fault");
		expect(readPrivateFile(sealPath).text).toBe(previous.seal);
		expect(fs.existsSync(privateLock)).toBe(false);
		const content = readPrivateFile(paths.content).text;
		if (failure === 1) {
			expect(content).toBe(previous.content);
			expect(fs.readdirSync(profile)).toEqual([`${scope}.seal`]);
			expect(fs.readdirSync(paths.leaf).sort()).toEqual([".gitignore", "lessons.json"]);
		} else {
			expect(content).toBe(next.content);
			expect(readPrivateFile(paths.barrier).text).toBe("");
			const prepared = stage(profile, ".prepared");
			expect(prepared.startsWith(`${sealPath}.`)).toBe(true);
			expect(readPrivateFile(prepared).text).toBe(next.seal);
			expect(() => decodeProjectLessons(scope, authorityText, previous.seal, content)).toThrow();
			expect(() => publish()).toThrow();
			withPrivateLock(profile, (assertLock) =>
				publishPrivate(join(profile, `${scope}.json`), authorityText, assertLock),
			);
			expect(fs.existsSync(paths.barrier)).toBe(true);
		}
	});

	it("does not overwrite a seal replaced after the first rename", () => {
		publish(previous);
		let replacement = "";
		expect(() =>
			publish(next, () => {
				if (readPrivateFile(paths.content).text === next.content) {
					replace(sealPath, previous.seal);
					replacement = id(sealPath);
				}
			}),
		).toThrow();
		expect(id(sealPath)).toBe(replacement);
		expect(readPrivateFile(stage(profile, ".prepared")).text).toBe(next.seal);
		expect(fs.existsSync(paths.barrier)).toBe(true);
		expect(fs.existsSync(privateLock)).toBe(false);
	});

	it("excludes same-profile and other-profile competitors", () => {
		const other = join(base, "other");
		fs.mkdirSync(other, { mode: 0o700 });
		publish(next, () => {
			expect(() => publish(previous)).toThrow();
			withPrivateLock(other, (recheck) => {
				const attempt = { ...snapshot(), sealPath: join(other, `${scope}.seal`), next: previous, recheck };
				expect(fs.existsSync(paths.barrier)).toBe(true);
				expect(() => publishProject(attempt)).toThrow();
			});
		});
		expect(fs.readdirSync(other)).toEqual([]);
		expect(readPrivateFile(paths.content).text).toBe(next.content);
	});

	it.each(["content", "seal", "ignore", "barrier", "private lock", "prepared", "temp"] as const)(
		"rejects replacement of %s and never removes the replacement",
		(kind) => {
			publish(previous);
			let replaced = "";
			let replacementId = "";
			expect(() =>
				publish(next, () => {
					replaced = {
						content: paths.content,
						seal: sealPath,
						ignore: join(paths.leaf, ".gitignore"),
						barrier: paths.barrier,
						"private lock": privateLock,
						prepared: stage(profile, ".prepared"),
						temp: stage(paths.leaf, ".tmp"),
					}[kind];
					replace(replaced, fs.readFileSync(replaced, "utf8"));
					replacementId = id(replaced);
				}),
			).toThrow();
			expect(id(replaced)).toBe(replacementId);
			expect(readPrivateFile(paths.content).text).toBe(previous.content);
			expect(readPrivateFile(sealPath).text).toBe(previous.seal);
		},
	);

	it("rejects changed parents including unexpected creation before preparation", () => {
		withPrivateLock(profile, (recheck) => {
			const absent = snapshot();
			fs.mkdirSync(join(root, ".zzpi"), { mode: 0o700 });
			expect(() => publishProject({ ...absent, recheck })).toThrow();
			const existing = snapshot();
			fs.renameSync(join(root, ".zzpi"), join(root, "old"));
			fs.mkdirSync(join(root, ".zzpi"), { mode: 0o700 });
			expect(() => publishProject({ ...existing, recheck })).toThrow();
			expect(fs.existsSync(paths.leaf)).toBe(false);
		});
	});

	it("rejects unvalidated seal bytes before writing anything to a stage", () => {
		const write = vi.spyOn(fs, "writeFileSync");
		expect(() => publish({ ...next, seal: next.content })).toThrow();
		expect(write.mock.calls.every(([, data]) => data === "")).toBe(true);
		expect(fs.readdirSync(profile)).toEqual([]);
		expect(fs.readdirSync(root)).toEqual([]);
	});

	it("aborts both publication paths on caller veto", () => {
		const veto = () => {
			throw new Error("stale authority");
		};
		expect(() => publish(next, veto)).toThrow("stale authority");
		expect(() => withPrivateLock(profile, () => publishPrivate(join(profile, "global.json"), "{}", veto))).toThrow(
			"stale authority",
		);
		expect(fs.readdirSync(profile)).toEqual([]);
		expect(fs.readdirSync(paths.leaf)).toEqual([".gitignore"]);
	});
});
