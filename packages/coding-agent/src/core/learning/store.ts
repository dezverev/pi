import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isPathWithin } from "../../utils/paths.ts";
import { findProjectRoot } from "../subagents/project-model.ts";
import { ProjectTrustStore } from "../trust-manager.ts";
import { type LessonDocument, transitionLesson, validateLessonDocument } from "./lessons.ts";
import {
	decodeGlobalLessons,
	decodeProjectAuthority,
	decodeProjectLessons,
	encodeGlobalLessons,
	encodeProjectAuthority,
	encodeProjectLessons,
} from "./storage-codec.ts";
import { identity, inspect, owner, privateFile, projectPaths, readPrivateFile } from "./storage-paths.ts";
import { publishPrivate, publishProject, withPrivateLock } from "./storage-transaction.ts";

function requireSafe(ok: unknown): asserts ok {
	if (!ok) throw new Error("Unsafe lesson storage.");
}

function guarded<T>(operation: () => T): T {
	try {
		return operation();
	} catch {
		throw new Error("Lesson storage unavailable. Check private permissions, saved data and interrupted writes.");
	}
}

function boundary(cwd: string) {
	const canonical = fs.realpathSync.native(cwd);
	const root = findProjectRoot(canonical);
	const directory = fs.lstatSync(root, { bigint: true });
	const working = fs.lstatSync(canonical, { bigint: true });
	requireSafe(directory.isDirectory() && working.isDirectory() && fs.realpathSync.native(root) === root);
	const git = inspect(join(root, ".git"));
	requireSafe(!git || git.isDirectory() || git.isFile());
	const marker = git?.isFile() ? `${identity(git)}:${git.ctimeNs}` : git && identity(git);
	const scope = createHash("sha256")
		.update(JSON.stringify([root, identity(directory), marker]))
		.digest("hex");
	return { canonical, root, scope, working: identity(working) };
}

function snapshot(path: string) {
	const { text, stamp } = readPrivateFile(path);
	return {
		path,
		text,
		stamp,
		check() {
			const stat = inspect(path);
			requireSafe((stat && privateFile(stat)) === stamp);
		},
	};
}

// Only removal, rejection, retirement and consent withdrawal may proceed without saved trust.
function withdrawal(before: LessonDocument, after: LessonDocument): boolean {
	if (after.granted && !before.granted) return false;
	if (after.disclosure && JSON.stringify(after.disclosure) !== JSON.stringify(before.disclosure)) return false;
	return after.lessons.every((lesson) => {
		const prior = before.lessons.find((item) => item.id === lesson.id);
		if (!prior) return false;
		if (JSON.stringify(prior) === JSON.stringify(lesson)) return true;
		const { status, updatedAt } = lesson;
		return (
			((prior.status === "pending" && status === "rejected") ||
				(prior.status === "active" && status === "retired")) &&
			updatedAt >= prior.updatedAt &&
			JSON.stringify({ ...prior, status, updatedAt }) === JSON.stringify(lesson)
		);
	});
}

/** Synchronous composed store. Callers supply session/settings authority separately via current. */
export class LessonStore {
	private readonly initial: ReturnType<typeof boundary>;
	private readonly cwd: string;
	private readonly profile: string;
	private readonly profileId: string | undefined;
	private readonly directory: string;
	private readonly lock: string;

	constructor(agentDir: string, cwd: string) {
		this.cwd = resolve(cwd);
		this.initial = guarded(() => boundary(this.cwd));
		this.profile = resolve(agentDir);
		this.profileId = guarded(() => {
			const stat = inspect(this.profile);
			return stat && identity(stat);
		});
		this.directory = join(this.profile, "learning");
		this.lock = join(this.directory, ".write");
	}

	private check(): string | undefined {
		const now = boundary(this.cwd);
		requireSafe(
			now.scope === this.initial.scope &&
				now.canonical === this.initial.canonical &&
				now.working === this.initial.working,
		);
		const profile = inspect(this.profile);
		requireSafe((profile && identity(profile)) === this.profileId);
		if (!profile) return;
		requireSafe(profile.isDirectory() && owner(profile) && !(profile.mode & 0o022n));
		const canonical = fs.realpathSync.native(this.profile);
		requireSafe(!isPathWithin(now.root, canonical));
		for (let path = dirname(canonical); ; path = dirname(path)) {
			const parent = fs.lstatSync(path, { bigint: true });
			requireSafe(parent.isDirectory() && (owner(parent) || parent.uid === 0n));
			requireSafe(!(parent.mode & 0o022n) || parent.mode & 0o1000n);
			if (dirname(path) === path) break;
		}
		const directory = inspect(this.directory);
		if (!directory) return;
		requireSafe(directory.isDirectory() && owner(directory) && (directory.mode & 0o7777n) === 0o700n);
		requireSafe(!isPathWithin(now.root, fs.realpathSync.native(this.directory)));
		return identity(directory);
	}

	trusted(): boolean {
		try {
			this.check();
			return new ProjectTrustStore(this.profile).allowsSavedProject(this.initial.root, this.initial.canonical);
		} catch {
			return false;
		}
	}

	private project() {
		const { root, scope } = this.initial;
		const paths = projectPaths(root);
		requireSafe(!inspect(paths.barrier));
		const authority = snapshot(join(this.directory, `${scope}.json`));
		const seal = snapshot(join(this.directory, `${scope}.seal`));
		const content = snapshot(paths.content);
		const document = decodeProjectLessons(scope, authority.text, seal.text, content.text);
		function check() {
			const now = projectPaths(root);
			requireSafe(
				now.rootId === paths.rootId &&
					now.parentId === paths.parentId &&
					now.leafId === paths.leafId &&
					now.ignoreStamp === paths.ignoreStamp,
			);
			authority.check();
			seal.check();
			content.check();
			requireSafe(!inspect(paths.barrier));
		}
		check();
		return { paths, authority, seal, content, document, check };
	}

	private readSnapshot(source: "project" | "global" | "authority"): LessonDocument {
		return guarded(() => {
			const directory = this.check();
			requireSafe(!inspect(this.lock));
			let document: LessonDocument;
			if (source === "project") document = this.project().document;
			else {
				const { scope } = this.initial;
				const file = snapshot(join(this.directory, source === "global" ? "global.json" : `${scope}.json`));
				document = source === "global" ? decodeGlobalLessons(file.text) : decodeProjectAuthority(scope, file.text);
				file.check();
			}
			requireSafe(this.check() === directory && !inspect(this.lock));
			return document;
		});
	}

	/** Consent only. This does not authenticate project lessons or their absence. */
	readAuthority(): Omit<LessonDocument, "lessons"> {
		return this.readSnapshot("authority");
	}

	read(global = false): LessonDocument {
		return this.readSnapshot(global ? "global" : "project");
	}

	/** Private withdrawals must remain available even during an interrupted project publication. */
	withdraw(
		request: "revoke" | "silence" | { action: "reject" | "retire" | "forget"; id: string },
		current: () => boolean,
	): boolean {
		return guarded(() => {
			requireSafe(current());
			const directory = this.check();
			const { scope } = this.initial;
			const consent = typeof request === "string";
			const path = join(this.directory, consent ? `${scope}.json` : "global.json");
			requireSafe(!inspect(this.lock));
			// Do not even create a lock for an absent file.
			if (!directory || !inspect(path)) {
				requireSafe(current() && this.check() === directory && !inspect(this.lock) && !inspect(path));
				return consent;
			}
			return withPrivateLock(this.directory, (assertLock) => {
				requireSafe(this.check() === directory);
				const file = snapshot(path);
				requireSafe(file.text !== undefined);
				const recheck = () => {
					requireSafe(current() && this.check() === directory);
					file.check();
					assertLock();
				};
				recheck();
				let text: string;
				if (consent) {
					const doc = decodeProjectAuthority(scope, file.text);
					if (!doc.granted) return true;
					delete doc.disclosure;
					if (request === "revoke") {
						doc.granted = false;
						delete doc.grantId;
						delete doc.consentRevision;
					} else {
						// Fence pending disclosures even when no binding existed.
						doc.consentRevision = randomBytes(32).toString("hex");
					}
					text = encodeProjectAuthority(scope, doc);
				} else {
					const doc = decodeGlobalLessons(file.text);
					let next: LessonDocument;
					try {
						next = transitionLesson(doc, request.id, request.action, Date.now());
					} catch {
						return false;
					}
					requireSafe(withdrawal(doc, next));
					text = encodeGlobalLessons(next);
				}
				publishPrivate(path, text, recheck);
				return true;
			});
		});
	}

	update(
		global: boolean,
		transform: (document: LessonDocument, project: LessonDocument) => LessonDocument,
		current: () => boolean,
	): LessonDocument {
		return guarded(() => {
			const { root, scope } = this.initial;
			requireSafe(current());
			let directory = this.check();
			// With no private directory, authenticate absence before even considering a first grant.
			const initial = directory ? undefined : this.project();
			let grant: LessonDocument | undefined;
			if (initial) {
				requireSafe(!this.check() && initial.authority.stamp === undefined);
				const empty = global ? decodeGlobalLessons(undefined) : initial.document;
				const candidate = validateLessonDocument(
					transform(structuredClone(empty), structuredClone(initial.document)),
					empty.scope,
				);
				requireSafe(!this.check());
				initial.check();
				if (!candidate.granted && !candidate.lessons.length && !candidate.grantId) return empty;
				requireSafe(!global && candidate.granted && !candidate.lessons.length && !candidate.disclosure);
				grant = structuredClone(candidate);
				requireSafe(current() && this.trusted() && !this.check());
				initial.check();
				fs.mkdirSync(this.directory, { mode: 0o700 });
				directory = this.check();
				requireSafe(directory);
			}

			return withPrivateLock(this.directory, (assertLock) => {
				requireSafe(this.check() === directory);
				const project = initial ?? this.project();
				const { authority, seal, content, paths } = project;
				const file = global ? snapshot(join(this.directory, "global.json")) : undefined;
				const previous = file ? decodeGlobalLessons(file.text) : project.document;
				requireSafe(this.check() === directory);
				assertLock();
				const next = validateLessonDocument(
					grant ?? transform(structuredClone(previous), structuredClone(project.document)),
					previous.scope,
				);
				if (next.granted) next.grantId = previous.grantId ?? randomBytes(32).toString("hex");
				else delete next.grantId;

				const text = file ? encodeGlobalLessons(next) : encodeProjectAuthority(scope, next);
				const pair = file ? undefined : encodeProjectLessons(scope, next);
				const recordsChanged =
					pair && (content.text === undefined ? next.lessons.length > 0 : pair.content !== content.text);
				const metadataChanged =
					text !== (file ? encodeGlobalLessons(previous) : encodeProjectAuthority(scope, previous));
				requireSafe(!recordsChanged || !metadataChanged);
				const saved = pair ? decodeProjectLessons(scope, text, pair.seal, pair.content) : decodeGlobalLessons(text);
				const removing = withdrawal(previous, saved);
				const grantOnly = !file && saved.granted && !saved.disclosure && !recordsChanged;
				const checkAuthority = () => {
					requireSafe(current() && (removing || (this.trusted() && (project.document.granted || grantOnly))));
					requireSafe(this.check() === directory);
					authority.check();
					assertLock();
				};
				const checkAll = () => {
					checkAuthority();
					project.check();
					file?.check();
					requireSafe(this.check() === directory);
					assertLock();
				};
				checkAll();
				if (recordsChanged) {
					requireSafe(authority.text);
					publishProject({
						root,
						before: paths,
						contentStamp: content.stamp,
						sealStamp: seal.stamp,
						sealPath: seal.path,
						authorityText: authority.text,
						next: pair,
						recheck: checkAuthority,
					});
				} else if (metadataChanged) {
					publishPrivate((file ?? authority).path, text, checkAll);
				}
				return saved;
			});
		});
	}
}
