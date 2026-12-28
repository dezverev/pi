import { createHash } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
	type ConfidenceHistory,
	confidenceHistoryReplaced,
	createConfidenceAppendScanner,
	createConfidenceHistoryScanner,
	type ImplementationConfidenceParseResult,
} from "./implementation-piece.ts";

export interface LedgerSnapshot extends ConfidenceHistory {
	readonly byteLength: number;
	readonly digest: string;
	readonly previousDigest?: string;
	/** Verified link-only preflight; no continuation bytes beyond the newline. */
	readonly rotationDigest?: string;
	readonly evidence?: ImplementationConfidenceParseResult;
}

/** `before` validates new evidence. `prefix` requires the original history and reads a new baseline, not evidence. */
export type LedgerReadOptions =
	| { readonly before: LedgerSnapshot | undefined }
	| { readonly prefix: LedgerSnapshot | undefined };

const blockSize = 64 * 1024;
interface PrefixDiagnostics {
	first: Buffer;
	/** Cumulative digests at complete block boundaries after the first block. */
	blocks: string[];
}

// Keep private bytes and diagnostic hashes off the snapshot, and only as long as it is held.
const diagnostics = new WeakMap<LedgerSnapshot, PrefixDiagnostics>();

export class LedgerPrefixError extends Error {
	readonly mismatch: { start: number; end: number };

	constructor(start: number, end: number, missing = false) {
		const location = start === end ? `byte ${start}` : `bytes ${start}-${end}`;
		super(`implementation ledger ${missing ? "missing; " : ""}prefix mismatch at ${location} (zero-based)`);
		this.mismatch = { start, end };
	}
}

function prefixMismatch(before: LedgerSnapshot, current: PrefixDiagnostics, byteLength: number): Error {
	const original = diagnostics.get(before);
	if (!original) return new Error("implementation ledger prefix mismatch; original snapshot unavailable");
	let start = 0;
	while (start < original.first.length && original.first[start] === current.first[start]) start++;
	if (start === blockSize) {
		for (let i = 0; i < original.blocks.length && original.blocks[i] === current.blocks[i]; i++) {
			start += blockSize;
		}
	}
	// A partial final block may differ before the first missing byte. Offsets are zero-based and inclusive.
	const end = start < blockSize ? start : Math.min(start + blockSize - 1, before.byteLength - 1, byteLength);
	return new LedgerPrefixError(start, end);
}

function checkLedgerFile(file: Stats, original: Stats) {
	if (!file.isFile()) throw new Error("implementation ledger must be a regular file");
	if (file.nlink !== 1) throw new Error("implementation ledger must not have hard links");
	if (
		file.dev !== original.dev ||
		file.ino !== original.ino ||
		file.size !== original.size ||
		file.ctimeMs !== original.ctimeMs ||
		file.mtimeMs !== original.mtimeMs
	) {
		throw new Error("implementation ledger changed during read");
	}
}

/** Only absence at the initial lookup is a missing ledger. Never downgrade a failed read to deletion. */
export async function readImplementationLedger(
	absolute: string,
	options?: LedgerReadOptions,
	signal?: AbortSignal,
): Promise<LedgerSnapshot | undefined> {
	signal?.throwIfAborted();
	const before = options && ("prefix" in options ? options.prefix : options.before);
	const append = options !== undefined && "before" in options;
	let original: Stats;
	try {
		original = await lstat(absolute);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		if (!append && before) throw new LedgerPrefixError(0, 0, true);
		return undefined;
	}
	const current: PrefixDiagnostics | undefined = append
		? undefined
		: { first: Buffer.alloc(Math.min(original.size, blockSize)), blocks: [] };
	const { snapshot, link, preserved } = await readSingleLedger(absolute, original, signal, {
		before,
		append,
		current,
	});
	if (!preserved || (options && link?.[1] !== before?.previousDigest)) {
		if (append) return { ...snapshot, evidence: confidenceHistoryReplaced() };
		if (!preserved && before && current) throw prefixMismatch(before, current, snapshot.byteLength);
		throw new Error("implementation ledger archive link changed");
	}
	if (!link) {
		if (current) diagnostics.set(snapshot, current);
		return snapshot;
	}

	const previousDigest = link[1]!;
	const owners = new Set(snapshot.owners);
	const archives = new Map<string, Stats>();
	let digest: string | undefined = previousDigest;
	while (digest) {
		signal?.throwIfAborted();
		// The host validates the active parent. Only construct direct siblings from lowercase hex.
		const archive = join(dirname(absolute), `ledger-${digest}.archive.md`);
		if (archives.has(archive)) throw new Error("cyclic implementation ledger archive chain");
		const file = await lstat(archive);
		archives.set(archive, file);
		const prior = await readSingleLedger(archive, file, signal);
		if (prior.snapshot.digest !== digest) throw new Error("implementation ledger archive digest mismatch");
		for (const owner of prior.snapshot.owners) owners.add(owner);
		digest = prior.link?.[1];
	}
	// A newer archive can change while an older one is still being streamed.
	for (const [path, file] of archives) {
		signal?.throwIfAborted();
		checkLedgerFile(await lstat(path), file);
	}
	checkLedgerFile(await lstat(absolute), original);
	const linked = { ...snapshot, owners, previousDigest };
	const result =
		!append && snapshot.byteLength === link[0].length ? { ...linked, rotationDigest: previousDigest } : linked;
	if (current) diagnostics.set(result, current);
	return result;
}

const headerLength = "[Previous ledger](ledger-.archive.md)\r\n".length + 64;

async function readSingleLedger(
	absolute: string,
	original: Stats,
	signal?: AbortSignal,
	active?: { before: LedgerSnapshot | undefined; append: boolean; current: PrefixDiagnostics | undefined },
) {
	checkLedgerFile(original, original);
	const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	try {
		checkLedgerFile(await handle.stat(), original);
		const hash = createHash("sha256");
		const scanner = createConfidenceHistoryScanner();
		const before = active?.before;
		const current = active?.current;
		const prefixLength = before?.byteLength ?? 0;
		const append = active?.append ? createConfidenceAppendScanner(before) : undefined;
		let byteLength = 0;
		let preserved = !before || (prefixLength === 0 && hash.copy().digest("hex") === before.digest);
		const header = Buffer.alloc(headerLength);
		const buffer = Buffer.allocUnsafe(blockSize);
		// Never chase a concurrently growing file to EOF. The closing stat rejects changes.
		while (byteLength < original.size) {
			signal?.throwIfAborted();
			const { bytesRead } = await handle.read(
				buffer,
				0,
				Math.min(blockSize - (byteLength % blockSize), original.size - byteLength),
				byteLength,
			);
			if (!bytesRead) break;
			const chunk = buffer.subarray(0, bytesRead);
			if (byteLength < header.length) chunk.copy(header, byteLength);
			scanner.write(chunk);
			// Split the hash update exactly at the old EOF, even inside a UTF-8 character.
			const boundary = prefixLength - byteLength;
			if (before && boundary > 0 && boundary <= bytesRead) {
				hash.update(chunk.subarray(0, boundary));
				preserved = hash.copy().digest("hex") === before.digest;
				hash.update(chunk.subarray(boundary));
			} else {
				hash.update(chunk);
			}
			if (append && preserved && boundary < bytesRead) {
				append.write(chunk.subarray(Math.max(0, boundary)));
			}
			if (current && byteLength < current.first.length) chunk.copy(current.first, byteLength);
			byteLength += bytesRead;
			if (current && byteLength > blockSize && byteLength % blockSize === 0) {
				current.blocks.push(hash.copy().digest("hex"));
			}
		}
		signal?.throwIfAborted();
		checkLedgerFile(await handle.stat(), original);
		checkLedgerFile(await lstat(absolute), original);
		if (byteLength !== original.size) throw new Error("implementation ledger changed during read");
		// Latin-1 maps each raw byte one-to-one; never normalize a BOM or mask high bits.
		const link = /^\[Previous ledger\]\(ledger-([a-f0-9]{64})\.archive\.md\)\r?\n/.exec(header.toString("latin1"));
		const snapshot: LedgerSnapshot = { ...scanner.finish(), byteLength, digest: hash.digest("hex") };
		if (!append || !preserved) return { snapshot, link, preserved };
		const evidence = append.finish();
		return { snapshot: { ...snapshot, evidence }, link, preserved };
	} finally {
		await handle.close();
	}
}

/** Missing after a preflight snapshot means deletion, including deletion of an empty file. */
export function implementationLedgerEvidence(
	before: LedgerSnapshot | undefined,
	after: LedgerSnapshot | undefined,
): ImplementationConfidenceParseResult {
	if (!after) return before ? confidenceHistoryReplaced() : createConfidenceAppendScanner(undefined).finish();
	if (!after.evidence) throw new Error("implementation ledger was read without append validation");
	return after.evidence;
}
