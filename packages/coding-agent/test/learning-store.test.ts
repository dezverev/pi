import { createHash } from "node:crypto";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captureLesson, type LessonDocument, promoteLesson, transitionLesson } from "../src/core/learning/lessons.ts";
import { LessonStore } from "../src/core/learning/store.ts";
import { ProjectTrustStore } from "../src/core/trust-manager.ts";

let base: string;
let profile: string;
let directory: string;
let root: string;
let cwd: string;
let leaf: string;
let content: string;
let store: LessonStore;
let trust: ProjectTrustStore;

function checkout(parent: string) {
	const path = join(base, parent, "checkout");
	fs.mkdirSync(join(path, ".git"), { recursive: true });
	fs.mkdirSync(join(path, "nested"));
	return path;
}

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "lesson-store-")));
	profile = join(base, "profile");
	directory = join(profile, "learning");
	root = checkout("first");
	cwd = join(root, "nested");
	leaf = join(root, ".zzpi", "learning");
	content = join(leaf, "lessons.json");
	trust = new ProjectTrustStore(profile);
	store = new LessonStore(profile, cwd);
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(base, { recursive: true, force: true });
});

function current() {
	return true;
}

function capture(doc: LessonDocument) {
	return captureLesson(doc, "parser bounds | Parser failed | Check bounds | Cause unknown", Date.now());
}

function grant() {
	trust.set(root, true);
	store = new LessonStore(profile, cwd);
	const transform = vi.fn((doc: LessonDocument) => ({ ...doc, granted: true }));
	const doc = store.update(false, transform, current);
	expect(transform).toHaveBeenCalledOnce();
	return join(directory, `${doc.scope}.json`);
}

it("keeps absent reads and unchanged updates side-effect free", () => {
	expect(store.read().granted).toBe(false);
	expect(store.read(true).scope).toBe("global");
	expect(store.trusted()).toBe(false);
	store.update(false, (doc) => doc, current);
	expect(fs.existsSync(profile)).toBe(false);
	const path = grant();
	const stamp = fs.statSync(path, { bigint: true });
	store.update(false, (doc) => doc, current);
	expect(fs.statSync(path, { bigint: true }).ino).toBe(stamp.ino);
	expect(fs.statSync(path, { bigint: true }).ctimeNs).toBe(stamp.ctimeNs);
	expect(fs.statSync(directory).mode & 0o777).toBe(0o700);
	expect(fs.statSync(path).mode & 0o777).toBe(0o600);
	expect(fs.readFileSync(path, "utf8")).not.toContain(base);
	expect(fs.readdirSync(root).sort()).toEqual([".git", "nested"]);
	expect(fs.readdirSync(cwd)).toEqual([]);
});

it("writes only records at the root and keeps authority and commitment private", () => {
	const authority = grant();
	const sibling = join(root, ".zzpi", "agents");
	fs.mkdirSync(sibling, { recursive: true });
	fs.writeFileSync(join(sibling, "custom.md"), "keep");
	const disclosure = { salt: "a".repeat(64), fingerprint: "b".repeat(64) };
	store.update(false, (doc) => ({ ...doc, disclosure }), current);
	expect(fs.existsSync(leaf)).toBe(false);
	const before = fs.readFileSync(authority);
	const captured = store.update(false, capture, current);
	const doc = store.update(false, (d) => transitionLesson(d, captured.lessons[0].id, "accept", Date.now()), current);
	expect(JSON.stringify(new LessonStore(profile, root).read())).toBe(JSON.stringify(doc));
	expect(JSON.parse(fs.readFileSync(content, "utf8"))).toEqual({ version: 1, lessons: doc.lessons });
	expect(fs.readFileSync(authority)).toEqual(before);
	expect(fs.readFileSync(join(sibling, "custom.md"), "utf8")).toBe("keep");
	expect(fs.readdirSync(cwd)).toEqual([]);
	expect(fs.readFileSync(join(leaf, ".gitignore"), "utf8")).toBe("*\n");
	expect(fs.readdirSync(directory).sort()).toEqual([`${doc.scope}.json`, `${doc.scope}.seal`]);
	for (const name of fs.readdirSync(directory)) {
		expect(fs.readFileSync(join(directory, name), "utf8")).not.toContain("Parser failed");
	}
});

it("keeps a committed empty generation after forget and rejects rollback or deletion", () => {
	grant();
	const doc = store.update(false, capture, current);
	const old = fs.readFileSync(content);
	store.update(false, (d) => transitionLesson(d, doc.lessons[0].id, "reject", Date.now()), current);
	store.update(false, (d) => transitionLesson(d, doc.lessons[0].id, "forget", Date.now()), current);
	expect(store.read().lessons).toEqual([]);
	expect(fs.readFileSync(content, "utf8")).toBe('{"version":1,"lessons":[]}');
	const seal = join(directory, `${doc.scope}.seal`);
	const committed = fs.readFileSync(seal);
	fs.writeFileSync(content, old);
	expect(() => store.read()).toThrow();
	expect(() => store.update(false, capture, current)).toThrow();
	expect(fs.readFileSync(content)).toEqual(old);
	fs.unlinkSync(content);
	expect(() => store.read()).toThrow();
	expect(() => store.update(false, capture, current)).toThrow();
	expect(fs.readFileSync(seal)).toEqual(committed);
});

it("rejects another profile during publication and never adopts its unbound checkout", () => {
	const other = join(base, "other-profile");
	new ProjectTrustStore(other).set(root, true);
	const competitor = new LessonStore(other, root);
	competitor.update(false, (d) => ({ ...d, granted: true }), current);
	grant();
	let observed = false;
	store.update(false, capture, () => {
		if (!observed && fs.existsSync(join(leaf, ".write"))) {
			expect(() => competitor.read()).toThrow();
			expect(() => competitor.update(false, capture, current)).toThrow();
			observed = true;
		}
		return true;
	});
	expect(observed).toBe(true);
	const absent = new LessonStore(join(base, "absent"), cwd);
	for (const reader of [competitor, absent]) {
		expect(() => reader.read()).toThrow();
		expect(() => reader.update(false, (d) => d, current)).toThrow();
		expect(reader.read(true).lessons).toEqual([]);
	}
	fs.rmSync(join(other, "learning"), { recursive: true });
	expect(() => competitor.update(false, (d) => ({ ...d, granted: true }), current)).toThrow();
	expect(fs.existsSync(join(other, "learning"))).toBe(false);
});

it.each(["silence", "revoke"] as const)("keeps %s through stopped-writer seal recovery", (action) => {
	const path = grant();
	const disclosure = { salt: "a".repeat(64), fingerprint: "b".repeat(64) };
	const before = store.update(false, (doc) => ({ ...doc, disclosure }), current);
	const original = fs.readFileSync(path);
	const rename = fs.renameSync;
	vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
		if (String(to).endsWith(".seal")) throw new Error("interrupted");
		rename(from, to);
	});
	expect(() => store.update(false, capture, current)).toThrow();
	expect(fs.readFileSync(content, "utf8")).toContain("Parser failed");
	expect(fs.existsSync(join(leaf, ".write"))).toBe(true);
	expect(fs.readFileSync(path)).toEqual(original);
	const prepared = fs.readdirSync(directory).filter((name) => name.endsWith(".prepared"));
	expect(prepared).toHaveLength(1);
	expect(fs.readFileSync(join(directory, prepared[0]), "utf8")).not.toContain("Parser failed");
	expect(() => store.read()).toThrow();
	expect(() => store.update(false, capture, current)).toThrow();
	expect(store.read(true).lessons).toEqual([]);
	const retained = join(directory, prepared[0]);
	const seal = fs.readFileSync(retained);
	const bytes = fs.readFileSync(content);
	store.withdraw(action, current);
	const withdrawn = fs.readFileSync(path);
	expect(withdrawn).not.toEqual(original);
	expect(fs.readFileSync(retained)).toEqual(seal);
	expect(fs.readFileSync(content)).toEqual(bytes);
	expect(() => store.read()).toThrow();
	// Finish only the stopped writer's seal rename, never restore its authority.
	rename(retained, join(directory, `${before.scope}.seal`));
	expect(() => store.read()).toThrow();
	fs.unlinkSync(join(leaf, ".write"));
	const recovered = new LessonStore(profile, root).read();
	expect(recovered.lessons[0].observed).toBe("Parser failed");
	expect(recovered.disclosure).toBeUndefined();
	expect(recovered.granted).toBe(action === "silence");
	expect(recovered.grantId).toBe(action === "silence" ? before.grantId : undefined);
	if (action === "silence") expect(recovered.consentRevision).toMatch(/^[a-f0-9]{64}$/);
	else expect(recovered.consentRevision).toBeUndefined();
	expect(fs.readFileSync(path)).toEqual(withdrawn);
});

it("refuses combined changes and never migrates a checksummed legacy profile", () => {
	const path = grant();
	const original = fs.readFileSync(path);
	expect(() => store.update(false, (d) => ({ ...capture(d), consentRevision: "e".repeat(64) }), current)).toThrow();
	expect(fs.readFileSync(path)).toEqual(original);
	const document = capture(store.read());
	const checksum = createHash("sha256").update(JSON.stringify(document)).digest("hex");
	const legacy = JSON.stringify({ document, checksum });
	fs.writeFileSync(path, legacy);
	expect(() => store.read()).toThrow();
	expect(() => store.update(false, capture, current)).toThrow();
	expect(() => store.withdraw("revoke", current)).toThrow();
	expect(fs.readFileSync(path, "utf8")).toBe(legacy);
	expect(fs.existsSync(leaf)).toBe(false);
});

it("requires saved decisions covering both paths without settings or automatic allows", () => {
	fs.mkdirSync(profile);
	store = new LessonStore(profile, cwd);
	fs.writeFileSync(join(profile, "settings.json"), '{"defaultProjectTrust":"always"}');
	expect(trust.allowsCustomAgentProject(root, root, true)).toBe(true);
	expect(new LessonStore(profile, root).trusted()).toBe(false);
	trust.setAutomatic(root, true);
	expect(store.trusted()).toBe(false);
	trust.set(cwd, true);
	expect(store.trusted()).toBe(false);
	trust.set(root, true);
	expect(store.trusted()).toBe(true);
	trust.set(cwd, false);
	expect(store.trusted()).toBe(false);
	trust.setAutomatic(cwd, true);
	expect(store.trusted()).toBe(false);
	trust.set(cwd, null);
	expect(store.trusted()).toBe(true);
	const key = JSON.stringify(root);
	fs.writeFileSync(join(profile, "trust.json"), `{${key}:false,${key}:true}`);
	expect(store.trusted()).toBe(false);
});

it("shares a canonical checkout, isolates namesakes and promotes from the locked project only", () => {
	grant();
	const captured = store.update(false, capture, current);
	const id = captured.lessons[0].id;
	const other = new LessonStore(profile, checkout("other"));
	expect(other.read().granted).toBe(false);
	expect(new LessonStore(profile, root).read()).toEqual(captured);
	const promote = (global: LessonDocument, project: LessonDocument) =>
		promoteLesson(project, global, id, "parser limits | Limits varied | Review ranges | Unknown", Date.now());
	expect(() => store.update(true, promote, current)).toThrow();
	store.update(false, (doc) => transitionLesson(doc, id, "accept", Date.now()), current);
	const global = store.update(true, promote, current);
	expect(global.lessons[0].status).toBe("pending");
	expect(other.read(true)).toEqual(global);
	expect(other.read().lessons).toEqual([]);
});

it("permits inspection and withdrawal after denial but prevents grant, disclosure or capture", () => {
	grant();
	const id = store.update(false, capture, current).lessons[0].id;
	trust.set(root, false);
	expect(store.read().lessons[0].id).toBe(id);
	const disclosure = { salt: "a".repeat(64), fingerprint: "b".repeat(64) };
	expect(() => store.update(false, (doc) => ({ ...doc, disclosure }), current)).toThrow();
	store.update(false, (doc) => transitionLesson(doc, id, "reject", Date.now()), current);
	store.update(false, (doc) => transitionLesson(doc, id, "forget", Date.now()), current);
	expect(() => store.update(false, capture, current)).toThrow();
	store.update(false, (doc) => ({ ...doc, granted: false }), current);
	expect(() => store.update(false, (doc) => ({ ...doc, granted: true }), current)).toThrow();
	trust.set(root, true);
	expect(() => store.update(false, capture, current)).toThrow();
});

it.each(["content", "seal", "lock"] as const)("rejects late %s replacement before private publication", (kind) => {
	const path = grant();
	const { scope } = store.update(false, capture, current);
	const original = fs.readFileSync(path);
	const target = { content, seal: join(directory, `${scope}.seal`), lock: join(directory, ".write") }[kind];
	const replacement = join(base, "replacement");
	let replaced = false;
	expect(() =>
		store.update(
			false,
			(doc) => ({ ...doc, granted: false }),
			() => {
				if (fs.readdirSync(directory).some((entry) => entry.endsWith(".tmp"))) {
					fs.writeFileSync(replacement, fs.readFileSync(target), { mode: 0o600 });
					fs.renameSync(replacement, target);
					replaced = true;
				}
				return true;
			},
		),
	).toThrow();
	expect(replaced).toBe(true);
	expect(fs.existsSync(target)).toBe(true);
	expect(fs.readFileSync(path)).toEqual(original);
});

it("avoids private writes for absent authority even with an existing learning directory", () => {
	grant();
	const other = new LessonStore(profile, checkout("other"));
	const before = fs.statSync(directory, { bigint: true });
	other.withdraw("revoke", current);
	other.withdraw("silence", current);
	expect(fs.statSync(directory, { bigint: true }).ctimeNs).toBe(before.ctimeNs);
	expect(other.read().granted).toBe(false);
});

it.each(["lock", "authority"])("checks %s replacement at withdrawal publication", (kind) => {
	const path = grant();
	const original = fs.readFileSync(path);
	const target = kind === "lock" ? join(directory, ".write") : path;
	let replaced = false;
	expect(() =>
		store.withdraw("revoke", () => {
			if (fs.readdirSync(directory).some((entry) => entry.endsWith(".tmp"))) {
				const replacement = join(base, "replacement");
				fs.writeFileSync(replacement, fs.readFileSync(target), { mode: 0o600 });
				fs.renameSync(replacement, target);
				replaced = true;
			}
			return true;
		}),
	).toThrow();
	expect(replaced).toBe(true);
	expect(fs.readFileSync(path)).toEqual(original);
});

it("does not overwrite a concurrent replacement or publish an invalid transform", () => {
	const path = grant();
	const original = fs.readFileSync(path);
	expect(() => store.update(false, (doc) => ({ ...doc, scope: "global" }), current)).toThrow();
	expect(fs.readFileSync(path)).toEqual(original);
	const replacement = join(base, "replacement");
	fs.writeFileSync(replacement, original, { mode: 0o600 });
	const inode = fs.statSync(replacement).ino;
	let checks = 0;
	expect(() =>
		store.update(false, capture, () => {
			if (++checks === 2) fs.renameSync(replacement, path);
			return true;
		}),
	).toThrow();
	expect(fs.statSync(path).ino).toBe(inode);
	expect(store.read().lessons).toEqual([]);
});

it("refuses competing writers, interrupted publication and late loss of either authority", () => {
	const path = grant();
	const original = fs.readFileSync(path);
	const competitor = new LessonStore(profile, root);
	let blocked = false;
	expect(() =>
		store.update(
			false,
			(doc) => {
				try {
					competitor.update(true, (global) => global, current);
				} catch {
					blocked = true;
				}
				return capture(doc);
			},
			vi.fn(current).mockReturnValueOnce(true).mockReturnValue(false),
		),
	).toThrow();
	expect(blocked).toBe(true);
	expect(fs.readFileSync(path)).toEqual(original);
	vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
		throw new Error(base);
	});
	expect(() => store.update(false, capture, current)).toThrow(/^Lesson storage unavailable/);
	expect(fs.readFileSync(path)).toEqual(original);
	let checks = 0;
	expect(() =>
		store.update(false, capture, () => {
			if (++checks === 2) trust.set(root, false);
			return true;
		}),
	).toThrow();
	expect(checks).toBe(2);
	expect(fs.readFileSync(path)).toEqual(original);
	expect(fs.readdirSync(directory)).toHaveLength(1);
	fs.writeFileSync(join(directory, ".write"), "partial");
	expect(() => store.read()).toThrow();
	expect(() => store.update(false, capture, current)).toThrow();
	expect(fs.readFileSync(path)).toEqual(original);
});

it.each(["oversized", "edited", "duplicate", "corrupt", "permissions", "hardlink", "symlink", "directory"])(
	"refuses %s storage without rewriting or disclosing data",
	(kind) => {
		const path = grant();
		const text = fs.readFileSync(path, "utf8");
		if (kind === "oversized") fs.truncateSync(path, 1048577);
		if (kind === "edited") fs.writeFileSync(path, text.replace("true", "false"));
		if (kind === "duplicate") fs.writeFileSync(path, text.replace('"granted":', '"granted":false,"granted":'));
		if (kind === "corrupt") fs.writeFileSync(path, `private-content ${base}`);
		if (kind === "permissions") fs.chmodSync(path, 0o644);
		if (kind === "hardlink") fs.linkSync(path, join(base, "link"));
		if (kind === "symlink") {
			fs.renameSync(path, join(base, "victim"));
			fs.symlinkSync(join(base, "victim"), path);
		}
		if (kind === "directory") fs.chmodSync(directory, 0o755);
		const original = fs.readFileSync(path);
		expect(() => store.read()).toThrow(
			/^Lesson storage unavailable\. Check private permissions, saved data and interrupted writes\.$/,
		);
		expect(() => store.update(false, capture, current)).toThrow();
		expect(() => store.withdraw("revoke", current)).toThrow();
		expect(() => store.withdraw("silence", current)).toThrow();
		expect(fs.readFileSync(path).equals(original)).toBe(true);
	},
);

it("refuses project storage, linked directories and replaced checkout identities", () => {
	const path = grant();
	const unsafe = join(root, "unsafe");
	fs.mkdirSync(unsafe);
	expect(() => new LessonStore(unsafe, cwd).update(false, (doc) => ({ ...doc, granted: true }), current)).toThrow();
	expect(fs.readdirSync(unsafe)).toEqual([]);
	fs.renameSync(directory, join(base, "old"));
	fs.symlinkSync(join(base, "old"), directory);
	expect(() => store.read()).toThrow();
	fs.unlinkSync(directory);
	fs.renameSync(join(base, "old"), directory);
	fs.renameSync(join(root, ".git"), join(root, "old-marker"));
	fs.mkdirSync(join(root, ".git"));
	expect(store.trusted()).toBe(false);
	expect(() => store.read()).toThrow();
	expect(() => store.withdraw("revoke", current)).toThrow();
	expect(new LessonStore(profile, cwd).read().granted).toBe(false);
	expect(fs.existsSync(path)).toBe(true);
});
