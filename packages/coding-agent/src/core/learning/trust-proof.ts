import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { dirname, join } from "node:path";
import { getPathComparisonKey, isPathWithin } from "../../utils/paths.ts";
import { stripBom } from "../../utils/text.ts";
import { findProjectRoot } from "../subagents/project-model.ts";

const limit = 1024 * 1024;
const volatile = new Map<string, { fingerprint: string; keys: Set<string> }>();

function digest(value: string | Buffer): string {
	return createHash("sha256").update(value).digest("hex");
}

function key(path: string): string {
	return digest(getPathComparisonKey(path));
}

function stamp(file: fs.BigIntStats, privateOnly: boolean): string {
	if (
		!process.getuid ||
		file.uid !== BigInt(process.getuid()) ||
		!file.isFile() ||
		file.nlink !== 1n ||
		file.size > BigInt(limit) ||
		file.mode & 0o022n ||
		(privateOnly && (file.mode & 0o7777n) !== 0o600n)
	)
		throw new Error("Unsafe trust metadata");
	return `${file.dev}:${file.ino}:${file.ctimeNs}:${file.size}`;
}

function snapshot(path: string, privateOnly = false) {
	const file = fs.lstatSync(path, { bigint: true });
	const identity = stamp(file, privateOnly);
	const fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
	try {
		const bytes = Buffer.alloc(Number(file.size));
		if (
			identity !== stamp(fs.fstatSync(fd, { bigint: true }), privateOnly) ||
			fs.readSync(fd, bytes) !== bytes.length ||
			identity !== stamp(fs.lstatSync(path, { bigint: true }), privateOnly)
		)
			throw new Error("Trust changed");
		return { bytes, fingerprint: digest(`${identity}:${digest(bytes)}`) };
	} finally {
		fs.closeSync(fd);
	}
}

function encode(fingerprint: string, keys: Set<string>): string {
	const allows = [...keys].sort();
	return JSON.stringify({ version: 1, fingerprint, allows, checksum: digest(JSON.stringify([fingerprint, allows])) });
}

function sidecar(path: string): string {
	return join(dirname(path), "learning-trust.json");
}

function confirmed(path: string, fingerprint: string): Set<string> {
	try {
		const { bytes } = snapshot(sidecar(path), true);
		const proof: unknown = JSON.parse(bytes.toString("utf8"));
		if (!proof || typeof proof !== "object" || !("allows" in proof) || !Array.isArray(proof.allows)) return new Set();
		const keys = new Set<string>();
		for (const item of proof.allows) {
			if (typeof item !== "string" || !/^[a-f0-9]{64}$/.test(item)) return new Set();
			keys.add(item);
		}
		if (bytes.equals(Buffer.from(encode(fingerprint, keys)))) return keys;
	} catch {
		// Missing, unsafe or malformed proof never grants authority.
	}
	return new Set();
}

function approvals(path: string, profile: string, fingerprint: string) {
	const local = volatile.get(profile);
	return {
		local: new Set(local?.fingerprint === fingerprint ? local.keys : []),
		durable: confirmed(path, fingerprint),
	};
}

export function explicitlyTrusted(path: string, profile: string, nearestAllows: (bytes: Buffer) => string[]): boolean {
	const { bytes, fingerprint } = snapshot(path);
	const { local, durable } = approvals(path, profile, fingerprint);
	const entries = nearestAllows(bytes);
	return (
		entries.length === 2 &&
		entries.every((entry) => local.has(key(entry)) || durable.has(key(entry))) &&
		snapshot(path).fingerprint === fingerprint
	);
}

function optedIn(path: string): boolean {
	try {
		const settings: unknown = JSON.parse(
			stripBom(snapshot(join(dirname(path), "settings.json")).bytes.toString("utf8")),
		);
		if (
			!settings ||
			typeof settings !== "object" ||
			!("subagentExecutionMode" in settings) ||
			settings.subagentExecutionMode !== "managed" ||
			!("subagentTasks" in settings)
		)
			return false;
		const tasks = settings.subagentTasks;
		return (
			!!tasks &&
			typeof tasks === "object" &&
			(("captureLessons" in tasks && tasks.captureLessons === true) ||
				("recallLessons" in tasks && tasks.recallLessons === true))
		);
	} catch {
		return false;
	}
}

function publish(path: string, text: string, updates: Map<string, boolean>, allowCreate: boolean): void {
	const dir = dirname(path);
	const profile = fs.realpathSync.native(dir);
	const stat = fs.lstatSync(dir);
	if (!stat.isDirectory() || stat.uid !== process.getuid?.() || stat.mode & 0o022 || Buffer.byteLength(text) > limit)
		return;
	if (findProjectRoot(profile) !== profile || fs.existsSync(join(profile, ".git"))) return;
	for (let parent = dirname(profile); ; parent = dirname(parent)) {
		const ancestor = fs.lstatSync(parent);
		if (ancestor.uid !== stat.uid && ancestor.uid !== 0) return;
		if (ancestor.mode & 0o022 && !(ancestor.mode & 0o1000)) return;
		if (dirname(parent) === parent) break;
	}
	for (const checkout of updates.keys()) if (isPathWithin(checkout, profile)) return;
	const target = sidecar(path);
	const prior = fs.lstatSync(target, { bigint: true, throwIfNoEntry: false });
	if (prior) stamp(prior, true);
	else if (!allowCreate) return;
	const temp = `${target}.${randomUUID()}`;
	const fd = fs.openSync(temp, "wx", 0o600);
	try {
		try {
			fs.writeFileSync(fd, text);
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(temp, target);
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw error;
	}
}

/** Both halves run under the ordinary trust save lock. Never promote a pre-opt-in local approval on an unrelated save. */
export function prepareTrustProof(path: string, profile: string, allowNew: boolean) {
	let local = new Set<string>();
	let durable = new Set<string>();
	try {
		({ local, durable } = approvals(path, profile, snapshot(path).fingerprint));
	} catch {
		// First save or invalid previous snapshot: start with no approvals.
	}
	return (written: string, updates: Map<string, boolean>) => {
		volatile.delete(profile);
		try {
			const { fingerprint, bytes } = snapshot(path);
			if (!bytes.equals(Buffer.from(written))) return;
			const persist = optedIn(path);
			const maintaining = durable.size > 0;
			for (const [entry, explicit] of updates) {
				const id = key(entry);
				local.delete(id);
				durable.delete(id);
				if (explicit && allowNew) (persist ? durable : local).add(id);
			}
			if (!persist) for (const id of durable) local.add(id);
			if (local.size) volatile.set(profile, { fingerprint, keys: local });
			// An ephemeral trust save changes the ordinary file's fingerprint too. Rebind only
			// previously proved, untouched keys; never create proof or add grants in this mode.
			if (persist && (maintaining || durable.size)) publish(path, encode(fingerprint, durable), updates, allowNew);
		} catch {
			// Learning metadata failure must not interrupt ordinary trust or its notifications.
		}
	};
}
