import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import lockfile from "proper-lockfile";
import { CONFIG_DIR_NAME } from "../config.ts";
import { canonicalizePath, getPathComparisonKey, isPathWithin, pathsEqual, resolvePath } from "../utils/paths.ts";
import { stripBom } from "../utils/text.ts";
import { explicitlyTrusted, prepareTrustProof } from "./learning/trust-proof.ts";
import type { AuthorizeCustomAgentProject } from "./subagents/custom-generation.ts";

export type ProjectTrustDecision = boolean | null;

export interface ProjectTrustStoreEntry {
	path: string;
	decision: boolean;
}

export interface ProjectTrustUpdate {
	path: string;
	decision: ProjectTrustDecision;
}

export interface ProjectTrustOption {
	label: string;
	trusted: boolean;
	updates: ProjectTrustUpdate[];
	savedPath?: string;
}

type TrustFile = Record<string, boolean | null | undefined>;

const TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES = [
	"settings.json",
	"mcp.json",
	"extensions",
	"skills",
	"prompts",
	"themes",
	"SYSTEM.md",
	"APPEND_SYSTEM.md",
] as const;

function normalizeCwd(cwd: string): string {
	return canonicalizePath(resolvePath(cwd));
}

/** Trust file keys naming `path`. Usually one; several on Windows when saved with different casing. */
function findTrustFileKeys(data: TrustFile, path: string): string[] {
	return Object.keys(data).filter((key) => pathsEqual(key, path));
}

function findNearestTrustEntry(data: TrustFile, cwd: string): ProjectTrustStoreEntry | null {
	let currentDir = normalizeCwd(cwd);
	while (true) {
		for (const key of findTrustFileKeys(data, currentDir)) {
			const value = data[key];
			if (value === true || value === false) {
				return { path: key, decision: value };
			}
		}

		const parentDir = dirname(currentDir);
		if (parentDir === currentDir) {
			return null;
		}
		currentDir = parentDir;
	}
}

export function getProjectTrustParentPath(cwd: string): string | undefined {
	const trustPath = normalizeCwd(cwd);
	const parentDir = dirname(trustPath);
	return parentDir === trustPath ? undefined : parentDir;
}

export function getProjectTrustOptions(cwd: string, options?: { includeSessionOnly?: boolean }): ProjectTrustOption[] {
	const trustPath = normalizeCwd(cwd);
	const trustOptions: ProjectTrustOption[] = [
		{ label: "Trust", trusted: true, updates: [{ path: trustPath, decision: true }], savedPath: trustPath },
	];
	const parentPath = getProjectTrustParentPath(cwd);
	if (parentPath !== undefined) {
		trustOptions.push({
			label: `Trust parent folder (${parentPath})`,
			trusted: true,
			updates: [
				{ path: parentPath, decision: true },
				{ path: trustPath, decision: null },
			],
			savedPath: parentPath,
		});
	}
	if (options?.includeSessionOnly) {
		trustOptions.push({ label: "Trust (this session only)", trusted: true, updates: [] });
	}
	trustOptions.push({
		label: "Do not trust",
		trusted: false,
		updates: [{ path: trustPath, decision: false }],
		savedPath: trustPath,
	});
	if (options?.includeSessionOnly) {
		trustOptions.push({ label: "Do not trust (this session only)", trusted: false, updates: [] });
	}
	return trustOptions;
}

function readTrustFile(path: string, mode: "read" | "save" | "grant" = "read", snapshot?: Buffer): TrustFile {
	const strict = mode === "grant";
	if (!strict && !existsSync(path)) {
		return {};
	}

	let parsed: unknown;
	let rawKeyCount = 0;
	try {
		if (strict) {
			const file = lstatSync(path, { throwIfNoEntry: false });
			if (!file) return {};
			if (!file.isFile()) throw new Error("Expected a regular file");
		}
		const text = strict
			? new TextDecoder("utf-8", { fatal: true }).decode(snapshot ?? readFileSync(path))
			: readFileSync(path, "utf-8");
		parsed = JSON.parse(stripBom(text));
		// Valid trust files are flat and all values are boolean or null. Every JSON string
		// is therefore a key. JSON.parse alone silently drops duplicate keys, including escapes.
		// Check before rewriting too: an unrelated save must not normalize a conflict into an allow.
		if (mode !== "read") rawKeyCount = text.match(/"(?:[^"\\]|\\.)*"/g)?.length ?? 0;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		throw new Error(`Failed to read trust store ${path}: ${message}`);
	}

	if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
		throw new Error(`Invalid trust store ${path}: expected an object`);
	}

	if (mode !== "read" && rawKeyCount !== Object.keys(parsed).length) throw new Error("Ambiguous trust file");
	const data: TrustFile = {};
	const seen = strict ? new Set<string>() : undefined;
	for (const [key, value] of Object.entries(parsed)) {
		if (seen) {
			const identity = getPathComparisonKey(key);
			if (!isAbsolute(key) || key.includes("\0") || seen.has(identity)) throw new Error("Invalid trust path");
			seen.add(identity);
		}
		if (value !== true && value !== false && value !== null) {
			throw new Error(`Invalid trust store ${path}: value for ${JSON.stringify(key)} must be true, false, or null`);
		}
		data[key] = value;
	}
	return data;
}

function writeTrustFile(path: string, data: TrustFile): string {
	const sorted: TrustFile = {};
	for (const key of Object.keys(data).sort()) {
		const value = data[key];
		if (value === true || value === false || value === null) {
			sorted[key] = value;
		}
	}
	mkdirSync(dirname(path), { recursive: true });
	const text = `${JSON.stringify(sorted, null, 2)}\n`;
	writeFileSync(path, text, "utf-8");
	return text;
}

function acquireTrustLockSync(path: string): () => void {
	const trustDir = dirname(path);
	mkdirSync(trustDir, { recursive: true });
	const maxAttempts = 10;
	const delayMs = 20;
	let lastError: unknown;

	for (let attempt = 1; attempt <= maxAttempts; attempt++) {
		try {
			return lockfile.lockSync(trustDir, { realpath: false, lockfilePath: `${path}.lock` });
		} catch (error) {
			const code =
				typeof error === "object" && error !== null && "code" in error
					? String((error as { code?: unknown }).code)
					: undefined;
			if (code !== "ELOCKED" || attempt === maxAttempts) {
				throw error;
			}
			lastError = error;
			const start = Date.now();
			while (Date.now() - start < delayMs) {
				// Sleep synchronously to avoid changing trust store callers to async.
			}
		}
	}

	if (lastError instanceof Error) {
		throw lastError;
	}
	throw new Error("Failed to acquire trust store lock");
}

function withTrustFileLock<T>(path: string, fn: () => T): T {
	const release = acquireTrustLockSync(path);
	try {
		return fn();
	} finally {
		release();
	}
}

/** Returns whether the working directory's Pi config contains resources that require project trust. */
export function hasTrustRequiringProjectResources(cwd: string): boolean {
	const configDir = join(normalizeCwd(cwd), CONFIG_DIR_NAME);
	return TRUST_REQUIRING_PROJECT_CONFIG_RESOURCES.some((entry) => existsSync(join(configDir, entry)));
}

// /trust can use a separate store instance for the same profile.
const trustListeners = new Map<string, Set<() => void>>();
// Keep the previous denial or absence for automatic allows only until this process exits.
const automaticAllows = new Map<string, Map<string, false | null>>();

// Mask automatic allows before ancestor lookup. A remembered child must not keep
// inherited access after its parent approval is withdrawn.
function customTrustSnapshot(path: string, profile: string): TrustFile {
	const data = readTrustFile(path, "grant");
	const exclusions = automaticAllows.get(profile);
	if (exclusions) {
		for (const key of Object.keys(data)) {
			const prior = exclusions.get(getPathComparisonKey(key));
			if (data[key] === true && prior !== undefined) data[key] = prior;
		}
	}
	return data;
}

export class ProjectTrustStore {
	private readonly trustPath: string;
	private readonly persistLearningProof: boolean;

	constructor(agentDir: string, options?: { persistLearningProof: boolean }) {
		this.trustPath = join(resolvePath(agentDir), "trust.json");
		this.persistLearningProof = options?.persistLearningProof ?? true;
	}

	get(cwd: string): ProjectTrustDecision {
		return this.getEntry(cwd)?.decision ?? null;
	}

	getEntry(cwd: string): ProjectTrustStoreEntry | null {
		return withTrustFileLock(this.trustPath, () => {
			const data = readTrustFile(this.trustPath);
			return findNearestTrustEntry(data, cwd);
		});
	}

	set(cwd: string, decision: ProjectTrustDecision): void {
		this.setMany([{ path: cwd, decision }]);
	}

	setMany(decisions: ProjectTrustUpdate[]): void {
		this.save(decisions, false);
	}

	setAutomatic(cwd: string, decision: boolean): void {
		this.save([{ path: cwd, decision }], true);
	}

	private save(decisions: ProjectTrustUpdate[], automatic: boolean): void {
		withTrustFileLock(this.trustPath, () => {
			const profile = this.profileKey();
			const exclusions = new Map(automaticAllows.get(profile));
			const data = readTrustFile(this.trustPath, "save");
			const record = prepareTrustProof(this.trustPath, profile, this.persistLearningProof);
			const explicit = new Map<string, boolean>();
			for (const { path, decision } of decisions) {
				const key = normalizeCwd(path);
				const identity = getPathComparisonKey(key);
				explicit.set(key, !automatic && decision === true);
				if (automatic && decision) {
					let prior: ProjectTrustDecision;
					try {
						const snapshot = customTrustSnapshot(this.trustPath, profile);
						const existing = findTrustFileKeys(snapshot, key)[0];
						prior = existing ? (snapshot[existing] ?? null) : null;
					} catch {
						// Invalid custom authority must not prevent an ordinary trust save.
						prior = false;
					}
					if (prior !== true) exclusions.set(identity, prior);
					else exclusions.delete(identity);
				} else {
					exclusions.delete(identity);
				}
				for (const existingKey of findTrustFileKeys(data, key)) {
					delete data[existingKey];
				}
				if (decision !== null) {
					data[key] = decision;
				}
			}
			record(writeTrustFile(this.trustPath, data), explicit);
			if (exclusions.size) automaticAllows.set(profile, exclusions);
			else automaticAllows.delete(profile);
		});
		if (trustListeners.size) {
			const listeners = trustListeners.get(this.profileKey());
			if (listeners) {
				for (const notify of [...listeners]) notify();
			}
		}
	}

	private profileKey(): string {
		return getPathComparisonKey(canonicalizePath(dirname(this.trustPath)));
	}

	onChange(notify: () => void): () => void {
		const key = this.profileKey();
		const listeners = trustListeners.get(key) ?? new Set<() => void>();
		trustListeners.set(key, listeners);
		listeners.add(notify);
		return () => {
			if (listeners.delete(notify) && !listeners.size) trustListeners.delete(key);
		};
	}

	/** Learning requires both decisions from one saved snapshot, without session or settings defaults. */
	allowsSavedProject(root: string, cwd: string): boolean {
		try {
			return explicitlyTrusted(this.trustPath, this.profileKey(), (bytes) => {
				const data = readTrustFile(this.trustPath, "grant", bytes);
				const entries = [];
				for (const location of [root, cwd]) {
					const entry = findNearestTrustEntry(data, location);
					if (!entry?.decision) return [];
					entries.push(entry.path);
				}
				return entries;
			});
		} catch {
			return false;
		}
	}

	/** No lock: creating trust.json.lock changes the profile directory during catalog discovery. */
	allowsCustomAgentProject(root: string, cwd: string, sessionAllow: boolean): boolean {
		const data = customTrustSnapshot(this.trustPath, this.profileKey());
		const rootDecision = findNearestTrustEntry(data, root)?.decision;
		if (!pathsEqual(root, cwd)) return rootDecision === true && findNearestTrustEntry(data, cwd)?.decision === true;
		if (rootDecision !== undefined) return rootDecision;
		if (sessionAllow) return true;
		// Catalog preflight precedes SettingsManager.reload(). Never retain a stale "always"
		// from the previous generation or treat the ordinary no-resources fallback as a grant.
		const settingsPath = join(dirname(this.trustPath), "settings.json");
		if (!lstatSync(settingsPath, { throwIfNoEntry: false })?.isFile()) return false;
		const settings: unknown = JSON.parse(stripBom(readFileSync(settingsPath, "utf8")));
		return (
			settings !== null &&
			typeof settings === "object" &&
			"defaultProjectTrust" in settings &&
			settings.defaultProjectTrust === "always"
		);
	}
}

export function createCustomAgentProjectAuthorizer({
	trustStore,
	cwd,
	projectTrustOverride,
	sessionOnlyAllow = false,
}: {
	trustStore: ProjectTrustStore;
	cwd: string;
	projectTrustOverride?: boolean;
	sessionOnlyAllow?: boolean;
}): AuthorizeCustomAgentProject {
	const sessionCwd = normalizeCwd(cwd);
	return (root) => {
		if (projectTrustOverride === false || !isPathWithin(root, sessionCwd)) return;
		const isTrusted = () => {
			try {
				return (
					pathsEqual(realpathSync.native(cwd), sessionCwd) &&
					pathsEqual(realpathSync.native(root), root) &&
					trustStore.allowsCustomAgentProject(root, sessionCwd, projectTrustOverride === true || sessionOnlyAllow)
				);
			} catch {
				return false;
			}
		};
		if (!isTrusted()) return;
		const controller = new AbortController();
		return {
			signal: controller.signal,
			isTrusted,
			subscribe: () =>
				trustStore.onChange(() => {
					if (!isTrusted()) controller.abort();
				}),
		};
	};
}
