import { createHash } from "node:crypto";
import fs, { type BigIntStats } from "node:fs";
import { join, resolve } from "node:path";
import { type CustomAgentDefinition, parseCustomAgentDefinition } from "./custom-definition.ts";

type Source = "global" | "project";

export interface CustomAgentCatalogOptions {
	readonly scope: "off" | "global" | "global-and-project";
	readonly agentDir: string;
	/** Canonical host-authorized checkout only. Absence is not permission to infer a root. */
	readonly projectRoot?: string;
	/** Check the actual directory pinned by discovery against the original host grant. */
	readonly matchesProjectRoot?: (directory: BigIntStats) => boolean;
	readonly reservedNames: Iterable<string>;
}

export interface CustomAgentEntry {
	readonly id: string;
	readonly source: Source;
	readonly root: string;
	readonly digest: string;
	readonly key: string;
	readonly definition: CustomAgentDefinition;
}

export interface CustomAgentCatalog {
	readonly summaries: readonly Readonly<{ id: string; description: string }>[];
	readonly diagnostics: readonly string[];
	lookup(id: string): CustomAgentEntry | undefined;
}

const maxBytes = 32 * 1024;
const maxEntries = 32;

function sameFile(a: BigIntStats, b: BigIntStats): boolean {
	return a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.ctimeNs === b.ctimeNs && a.mtimeNs === b.mtimeNs;
}

function readCandidate(path: string, before: BigIntStats, current: () => boolean): Buffer | undefined {
	if (fs.realpathSync.native(path) !== path || !current()) return;
	const { O_RDONLY, O_NOFOLLOW, O_NONBLOCK } = fs.constants;
	const fd = fs.openSync(path, O_RDONLY | O_NOFOLLOW | O_NONBLOCK);
	try {
		const opened = fs.fstatSync(fd, { bigint: true });
		if (!current() || !opened.isFile() || !sameFile(before, opened)) return;
		// Never size an allocation from a mutable file or read through unbounded growth.
		const bytes = Buffer.alloc(Number(opened.size));
		let offset = 0;
		while (offset < bytes.length) {
			const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
			if (!count) return;
			offset += count;
		}
		if (!sameFile(opened, fs.fstatSync(fd, { bigint: true }))) return;
		const after = fs.lstatSync(path, { bigint: true });
		if (after.isFile() && sameFile(opened, after) && fs.realpathSync.native(path) === path) return bytes;
	} finally {
		fs.closeSync(fd);
	}
}

function foldedName(name: string): string {
	return name
		.replace(/[. ]+$/, "")
		.toUpperCase()
		.toLowerCase();
}

function listCandidates(root: string, current: () => boolean): string[] | undefined {
	const names: string[] = [];
	const dir = fs.opendirSync(root, { bufferSize: 1 });
	try {
		if (!current()) return;
		for (let item = dir.readSync(); item; item = dir.readSync()) {
			if (names.length === maxEntries) return;
			names.push(item.name);
		}
	} finally {
		dir.closeSync();
	}
	return names.filter((name) => foldedName(name).endsWith(".md")).sort();
}

interface RootSnapshot {
	source: Source;
	current: () => boolean;
	entries: CustomAgentEntry[];
	diagnostics: string[];
}

function loadRoot(
	source: Source,
	base: string,
	reserved: Set<string>,
	options: CustomAgentCatalogOptions,
): RootSnapshot {
	// Node has no portable openat chain. Reject observed changes, including rename/restore
	// metadata changes, without claiming an atomic filesystem snapshot.
	const empty: RootSnapshot = { source, current: () => true, entries: [], diagnostics: [] };
	const unsafe = { ...empty, current: () => false };
	const baseStat = fs.lstatSync(base, { bigint: true, throwIfNoEntry: false });
	if (!baseStat) return empty;
	if (source === "project" && options.matchesProjectRoot && !options.matchesProjectRoot(baseStat)) return empty;
	if (!baseStat.isDirectory()) return unsafe;
	const canonicalBase = fs.realpathSync.native(base);
	if (source === "project" && canonicalBase !== resolve(base)) return unsafe;
	const chain = new Map([[canonicalBase, baseStat]]);
	let config: BigIntStats | undefined;
	let valid = true;
	function current(): boolean {
		if (!valid) return false;
		// Keep a failed check sticky even if a candidate read catches an I/O error.
		valid = false;
		if (base !== canonicalBase && fs.realpathSync.native(base) !== canonicalBase) return false;
		if (config) {
			// The example extension scans <agentDir>/agents, following profile aliases.
			const profile = fs.statSync(options.agentDir, { bigint: true, throwIfNoEntry: false });
			if (profile && profile.dev === config.dev && profile.ino === config.ino) return false;
		}
		for (const [path, initial] of chain) {
			const stat = fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
			if (!stat?.isDirectory() || !sameFile(initial, stat) || fs.realpathSync.native(path) !== path) {
				return false;
			}
		}
		valid = true;
		return true;
	}
	const overflow = { ...empty, current, diagnostics: [`${source}: custom agent file limit exceeded`] };
	let root = canonicalBase;
	if (!current()) return unsafe;
	for (const segment of source === "global" ? ["custom-agents"] : [".zzpi", "agents"]) {
		root = join(root, segment);
		const stat = fs.lstatSync(root, { bigint: true, throwIfNoEntry: false });
		if (!stat) return empty;
		chain.set(root, stat);
		if (segment === ".zzpi") config = stat;
		if (!current()) return unsafe;
	}
	const names = listCandidates(root, current);
	if (!current()) return unsafe;
	if (!names) return overflow;
	const entries: CustomAgentEntry[] = [];
	const diagnostics: string[] = [];
	const files = new Map<string, BigIntStats>();
	const folded = names.map(foldedName);
	for (const filename of names) {
		const stem = filename.slice(0, -3);
		const exact = filename.length <= 51 && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*\.md$/.test(filename);
		if (!current()) return unsafe;
		const path = join(root, filename);
		const before = fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
		if (before?.isFile()) {
			if (before.size > maxBytes) return overflow;
			files.set(path, before);
		}
		const unique = folded.indexOf(filename) === folded.lastIndexOf(filename);
		if (before?.isFile() && exact && !reserved.has(stem) && unique) {
			try {
				const bytes = readCandidate(path, before, current);
				if (!current()) return unsafe;
				if (bytes) {
					const definition = parseCustomAgentDefinition(filename, bytes);
					const digest = createHash("sha256").update(bytes).digest("hex");
					const key = JSON.stringify([source, root, stem, digest]);
					entries.push(Object.freeze({ id: `${source}:${stem}`, source, root, digest, key, definition }));
					continue;
				}
			} catch {
				// Never expose OS paths, parser errors or definition text.
			}
		}
		diagnostics.push(`${source}${exact ? `:${stem}` : ""}: rejected custom agent`);
	}
	// In-place growth need not change directory timestamps. Check all Markdown files,
	// including rejected spellings, before publishing any subset of this root.
	function unchanged(): boolean {
		if (!current()) return false;
		for (const [path, initial] of files) {
			const stat = fs.lstatSync(path, { bigint: true, throwIfNoEntry: false });
			if (!stat?.isFile() || !sameFile(initial, stat)) return false;
		}
		return current();
	}
	return { source, current: unchanged, entries, diagnostics };
}

/** Single preflight snapshot. Lookup never consults disk or falls back between sources. */
export function loadCustomAgentCatalog(options: CustomAgentCatalogOptions): CustomAgentCatalog {
	const diagnostics: string[] = [];
	const entries: CustomAgentEntry[] = [];
	if (options.scope === "global" || options.scope === "global-and-project") {
		const reserved = new Set(["agents", "custom_agent"]);
		for (const name of options.reservedNames) reserved.add(name.replace(/^\//, "").toLowerCase());
		try {
			const roots = [loadRoot("global", options.agentDir, reserved, options)];
			if (options.scope === "global-and-project" && options.projectRoot) {
				roots.push(loadRoot("project", options.projectRoot, reserved, options));
			}
			for (const snapshot of roots) {
				if (!snapshot.current()) {
					diagnostics.push(`${snapshot.source}: unsafe custom agent directory`);
					continue;
				}
				entries.push(...snapshot.entries);
				diagnostics.push(...snapshot.diagnostics);
			}
		} catch {
			throw new Error("Cannot read custom agent directory");
		}
	}
	const byId = new Map(entries.map((entry) => [entry.id, entry]));
	const summaries = entries.map(({ id, definition }) => Object.freeze({ id, description: definition.description }));
	return Object.freeze({
		summaries: Object.freeze(summaries),
		diagnostics: Object.freeze(diagnostics),
		lookup: (id: string) => byId.get(id),
	});
}
