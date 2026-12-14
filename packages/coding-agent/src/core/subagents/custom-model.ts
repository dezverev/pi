import { createHash, randomUUID } from "node:crypto";
import fs, { type BigIntStats } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Model } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/compat";
import { THINKING_LEVEL_OPTIONS } from "../defaults.ts";
import type { ModelRuntime } from "../model-runtime.ts";
import { isVirtualModel } from "../virtual-models.ts";
import type { CustomAgentEntry } from "./custom-catalog.ts";

export type CustomAgentRoute = { model: Model<Api>; thinkingLevel: ThinkingLevel };

type Reference = { provider: string; id: string };
type Override = { model?: Reference; thinking?: ThinkingLevel };
type Patch = { model?: Reference | null; thinking?: ThinkingLevel | null };
const maxBytes = 4096;
const stale = Symbol("stale profile");

function invalid(): never {
	throw new Error("Invalid or unsafe custom agent profile.");
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype;
}

function identifier(value: unknown): value is string {
	return typeof value === "string" && value.length > 0 && value.length <= 512 && value.trim() === value;
}

function validate(value: unknown): asserts value is Patch {
	if (!record(value) || Object.keys(value).some((key) => key !== "model" && key !== "thinking")) invalid();
	const { model, thinking } = value;
	if (model != null) {
		if (!record(model) || Object.keys(model).length !== 2 || !identifier(model.provider) || !identifier(model.id)) {
			invalid();
		}
	}
	if (thinking != null && !THINKING_LEVEL_OPTIONS.some((level) => level === thinking)) invalid();
}

function same(a: BigIntStats, b: BigIntStats): boolean {
	return a.dev === b.dev && a.ino === b.ino;
}

function verifyFile(path: string, expected: BigIntStats): void {
	const current = fs.lstatSync(path, { bigint: true });
	if (
		!current.isFile() ||
		current.nlink !== 1n ||
		!same(current, expected) ||
		current.size !== expected.size ||
		current.ctimeNs !== expected.ctimeNs ||
		fs.realpathSync.native(path) !== path
	) {
		invalid();
	}
}

// Only the application's compact encoding is accepted, including unique keys and exact UTF-8.
function encode(key: string, digest: string, { model, thinking }: Override): Buffer {
	const bytes = Buffer.from(JSON.stringify({ key, digest, model, thinking }));
	if (bytes.length > maxBytes) invalid();
	return bytes;
}

type Profile = Override & { revision?: string };

function readProfile(path: string, before: BigIntStats, key: string, digest: string): Profile {
	if (before.size > BigInt(maxBytes)) invalid();
	verifyFile(path, before);
	const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
	const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
	try {
		if (!same(before, fs.fstatSync(fd, { bigint: true }))) invalid();
		const bytes = Buffer.alloc(Number(before.size));
		if (fs.readSync(fd, bytes, 0, bytes.length, 0) !== bytes.length) invalid();
		verifyFile(path, before);
		const data: unknown = JSON.parse(bytes.toString());
		if (!record(data) || data.key !== key || typeof data.digest !== "string" || !/^[a-f0-9]{64}$/.test(data.digest)) {
			invalid();
		}
		const values = { model: data.model, thinking: data.thinking };
		validate(values);
		const override = { model: values.model ?? undefined, thinking: values.thinking ?? undefined };
		if (!bytes.equals(encode(key, data.digest, override))) invalid();
		// A different definition still owns the same file, even when its settings are not inherited.
		const revision = createHash("sha256")
			.update(`${before.dev}:${before.ino}:${before.ctimeNs}:`)
			.update(bytes)
			.digest("hex");
		return data.digest === digest ? { ...override, revision } : { revision };
	} finally {
		fs.closeSync(fd);
	}
}

function profile(agentDir: string, entry: CustomAgentEntry, patch?: Patch, expected?: string | null): Profile {
	const key = createHash("sha256")
		.update(JSON.stringify([entry.source, entry.root, entry.definition.name]))
		.digest("hex");
	const base = resolve(agentDir);
	const dir = join(base, "custom-agent-profiles");
	const path = join(dir, `${key}.json`);
	const stat = (file: string) => fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
	try {
		const writing = patch && (patch.model || patch.thinking);
		if (!stat(base)) {
			if (expected) throw stale;
			if (!writing) return {};
			let ancestor = dirname(base);
			while (!stat(ancestor)) {
				if (ancestor === dirname(ancestor)) invalid();
				ancestor = dirname(ancestor);
			}
			if (fs.realpathSync.native(ancestor) !== ancestor) invalid();
			fs.mkdirSync(base, { recursive: true, mode: 0o700 });
		}
		const root = fs.lstatSync(base, { bigint: true });
		if (!root.isDirectory() || fs.realpathSync.native(base) !== base) invalid();
		if (!stat(dir)) {
			if (expected) throw stale;
			if (!writing) return {};
			fs.mkdirSync(dir, { mode: 0o700 });
		}
		const directory = fs.lstatSync(dir, { bigint: true });
		function checkDirectory() {
			if (
				!directory.isDirectory() ||
				fs.realpathSync.native(dir) !== dir ||
				!same(root, fs.lstatSync(base, { bigint: true })) ||
				!same(directory, fs.lstatSync(dir, { bigint: true }))
			) {
				invalid();
			}
		}
		checkDirectory();
		const before = stat(path);
		const current = before ? readProfile(path, before, key, entry.digest) : {};
		checkDirectory();
		if (!patch) return current;
		if (expected !== undefined && expected !== (current.revision ?? null)) throw stale;
		const next = {
			model: patch.model === undefined ? current.model : (patch.model ?? undefined),
			thinking: patch.thinking === undefined ? current.thinking : (patch.thinking ?? undefined),
		};
		// Reset an existing selection with an empty record, not an unlink. Otherwise a
		// picker opened before another process set and reset this role sees null twice.
		// A role that has never had a selection still needs no file.
		if (!before && !next.model && !next.thinking) return {};
		const bytes = encode(key, entry.digest, next);
		const temp = join(dir, `${randomUUID()}.tmp`);
		checkDirectory();
		const fd = fs.openSync(temp, "wx", 0o600);
		let published = false;
		try {
			checkDirectory();
			fs.writeFileSync(fd, bytes);
			verifyFile(temp, fs.fstatSync(fd, { bigint: true }));
			if (before) verifyFile(path, before);
			else if (stat(path)) invalid();
			checkDirectory();
			fs.renameSync(temp, path);
			published = true;
		} finally {
			try {
				if (!published) {
					checkDirectory();
					verifyFile(temp, fs.fstatSync(fd, { bigint: true }));
					fs.unlinkSync(temp);
				}
			} finally {
				fs.closeSync(fd);
			}
		}
		return next;
	} catch (error) {
		if (error === stale) throw new Error("Custom agent profile changed. Retry /agents.");
		invalid();
	}
}

export function customAgentProfileRevision(agentDir: string, entry: CustomAgentEntry): string | null {
	return profile(agentDir, entry).revision ?? null;
}

export function setCustomAgentOverride(
	agentDir: string,
	entry: CustomAgentEntry,
	patch: Patch,
	expected?: string | null,
): void {
	validate(patch);
	if (patch.model !== undefined || patch.thinking !== undefined) profile(agentDir, entry, patch, expected);
}

export function selectCustomAgentModel(
	agentDir: string,
	entry: CustomAgentEntry,
	runtime: ModelRuntime,
	parent: CustomAgentRoute | undefined,
	inheritedRuntime = runtime,
) {
	const override = profile(agentDir, entry);
	const reference = override.model ?? parent?.model;
	const requestedThinking = override.thinking ?? parent?.thinkingLevel;
	if (!reference || (parent && isVirtualModel(parent.model))) {
		throw new Error("Custom agent requires a resolved physical model.");
	}
	const model = (override.model ? runtime : inheritedRuntime)
		.getAvailableSnapshot()
		.find((item) => item.provider === reference.provider && item.id === reference.id);
	if (!model || isVirtualModel(model) || (!override.model && !isDeepStrictEqual(model, parent?.model))) {
		throw new Error("Custom agent model unavailable, changed or unresolved.");
	}
	if (!requestedThinking || !THINKING_LEVEL_OPTIONS.includes(requestedThinking)) {
		throw new Error("Custom agent requires a resolved thinking level.");
	}
	const thinkingLevel = clampThinkingLevel(model, requestedThinking);
	return {
		model,
		thinkingLevel,
		modelSource: override.model ? "global" : "parent",
		thinkingSource: override.thinking ? "global" : "parent",
		requestedThinking,
		clamped: thinkingLevel !== requestedThinking,
	} as const;
}
