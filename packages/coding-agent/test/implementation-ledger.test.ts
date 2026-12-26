import { createHash } from "node:crypto";
import {
	appendFileSync,
	linkSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { IMPLEMENTATION_DOC_ROOT, resolveImplementationArtifacts } from "../src/core/subagents/implementation-docs.ts";
import { implementationLedgerEvidence, readImplementationLedger } from "../src/core/subagents/implementation-ledger.ts";
import {
	diagnoseImplementationConfidenceDelta,
	evaluateImplementationConfidence,
} from "../src/core/subagents/implementation-piece.ts";

const phases = ["initial", "milestone-1", "milestone-2", "milestone-3", "milestone-4", "final"];
const markers = phases
	.map((phase, i) => `<!-- implementationsubagent-confidence:current:${phase}:${i === 2 ? 91 : 94}% -->`)
	.join("\r\n");
const chunk = 64 * 1024;

// #16: the active ledger is cumulative; only the new suffix supplies confidence evidence.
describe("streaming implementation ledger", () => {
	let dir: string;
	let file: string;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-ledger-"));
		file = join(dir, "active.md");
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	async function validate(history: string, append: string) {
		writeFileSync(file, history);
		const before = await readImplementationLedger(file);
		expect(before?.byteLength).toBe(Buffer.byteLength(history));
		expect(before?.digest).toBe(createHash("sha256").update(history).digest("hex"));
		expect(before).not.toHaveProperty("evidence");
		appendFileSync(file, append);
		const after = await readImplementationLedger(file, { before });
		expect(after?.digest).toBe(
			createHash("sha256")
				.update(history + append)
				.digest("hex"),
		);
		const evidence = implementationLedgerEvidence(before, after);
		expect(evidence).toEqual(
			diagnoseImplementationConfidenceDelta(Buffer.from(history), Buffer.from(history + append)),
		);
		return evidence;
	}

	// #16: exact production crossing and six-checkpoint minimum.
	test("accepts 249625 + 2542 characters with a 91% minimum", async () => {
		const history = `${markers}\n`.padEnd(249_625, "x");
		const append = `\r\n${markers}`.padEnd(2542, " ");
		expect(evaluateImplementationConfidence(91, await validate(history, append), "completed")).toMatchObject({
			confidenceCheckpointCount: 6,
			confidenceGatePassed: true,
			minimumObservedConfidence: 91,
		});
	});

	test.each([249_999, 250_000, 250_001])("accepts %i characters of history and of append", async (size) => {
		const history = `${"界".repeat(size - 1)}\n`;
		const append = `\r\n${markers}`.padStart(size, "界");
		expect((await validate(history, append)).ok).toBe(true);
	});

	test("decodes split whitespace, CRLF and malformed markers with absolute line numbers", async () => {
		const history = `${"x".repeat(chunk - 1)}\r\n${" ".repeat(chunk - 2)}\u3000\uFEFF`;
		const broken = markers.replace("current:initial", "current initial");
		expect(await validate(history, broken)).toMatchObject({
			code: "confidence-marker-malformed",
			message: expect.stringContaining("line 2."),
		});
		expect((await validate("\uFEFF", markers)).ok).toBe(true);
		expect((await validate("prose\r", `\n${markers}`)).ok).toBe(true);
	});

	test("never credits old checkpoints or an initial joined to old prose", async () => {
		expect(await validate(markers, "")).toMatchObject({ code: "confidence-checkpoint-missing" });
		expect(await validate("old prose", markers)).toMatchObject({ code: "confidence-checkpoint-sequence-invalid" });
	});

	test.each([
		"<!-- implementationsubagent-confidence:Old:initial:90% -->",
		"<!--IMPLEMENTATIONSUBAGENT-CONFIDENCE Old!",
	])("rejects replay across chunks after %s", async (comment) => {
		const history = `${" ".repeat(chunk - 2)}${comment}\r\n`;
		expect(await validate(history, markers.replaceAll("current", "old"))).toMatchObject({
			code: "confidence-owner-replayed",
		});
	});

	// #16: neither unrelated HTML nor newline-heavy appends should accumulate as evidence.
	test("streams multi-MiB comments and blank lines before valid evidence", async () => {
		const comment = `<!-- unrelated ${"x".repeat(32 * chunk)}`;
		const blanks = "\r\n".repeat(32 * chunk);
		expect((await validate(`${comment}\n`, `${comment}${blanks}${markers}`)).ok).toBe(true);
	});

	test.each([":", "\u{1F4A1}"])("keeps damaged owners across long separator runs (%#)", async (separator) => {
		const history = `<!--${" ".repeat(chunk)}IMPLEMENTATIONSUBAGENT-CONFIDENCE${separator}${":".repeat(chunk)}Old!\n`;
		expect(await validate(history, markers.replaceAll("current", "old"))).toMatchObject({
			code: "confidence-owner-replayed",
		});
	});

	test.each([
		`<!-${"-".repeat(chunk)} implementati\r\n${"\n".repeat(chunk)}onsubagent-confidence:current:initial:1% -->`,
		"<!--\n- implementationsubagent-confidence:current:milestone-1:1% -->",
		`<!--\r\n${"-".repeat(chunk)} implementationsubagent-confidence:current:milestone-1:1% -->`,
		`<!--${" ".repeat(chunk)}implementationsubagent-confidence:current:initial:1% -->`,
		`<!-- implementationsubagent-confidence:current:initial:1% -->${" ".repeat(chunk)}extra`,
	])("rejects split or oversized malformed evidence at its opening line (%#)", async (broken) => {
		const history = `old\n${" ".repeat(chunk - 6)}`;
		expect(await validate(history, `${broken}\n${markers}`)).toMatchObject({
			code: "confidence-marker-malformed",
			message: expect.stringContaining("line 2."),
		});
	});

	test("rejects same-length replacement, truncation and deletion", async () => {
		const history = "a".repeat(chunk * 2);
		writeFileSync(file, history);
		const before = await readImplementationLedger(file);
		for (const replacement of [`${history.slice(1)}b\n${markers}`, history.slice(1), undefined]) {
			if (replacement === undefined) unlinkSync(file);
			else writeFileSync(file, replacement);
			const after = await readImplementationLedger(file, { before });
			expect(implementationLedgerEvidence(before, after)).toMatchObject({ code: "confidence-history-replaced" });
		}
	});

	test("distinguishes missing, newly created and empty files", async () => {
		const before = await readImplementationLedger(file);
		expect(before).toBeUndefined();
		expect(implementationLedgerEvidence(before, undefined)).toMatchObject({ code: "confidence-checkpoint-missing" });
		writeFileSync(file, markers);
		expect((await readImplementationLedger(file, { before }))?.evidence?.ok).toBe(true);
		writeFileSync(file, "");
		const empty = await readImplementationLedger(file);
		expect(implementationLedgerEvidence(empty, undefined)).toMatchObject({ code: "confidence-history-replaced" });
		expect((await validate("", markers)).ok).toBe(true);
	});

	// #16: only the exact link-only active file can stand in for a verified previous digest.
	function archive(content: string) {
		const digest = createHash("sha256").update(content).digest("hex");
		const name = `ledger-${digest}.archive.md`;
		const path = join(dir, name);
		writeFileSync(path, content);
		return { digest, path, link: `[Previous ledger](${name})\n` };
	}

	test.each(["\n", "\r\n"])("verifies nested archives and protects archived owners with %j", async (newline) => {
		const oldest = archive(`${"界".repeat(chunk)}\n${markers.replaceAll("current", "Old")}`);
		const prior = archive(`${oldest.link}<!--IMPLEMENTATIONSUBAGENT-CONFIDENCE Other!\n`);
		const link = prior.link.replace("\n", newline);
		writeFileSync(file, link);
		const before = await readImplementationLedger(file);
		expect(before?.rotationDigest).toBe(prior.digest);
		expect((await readImplementationLedger(file, { before }))?.evidence).toMatchObject({
			code: "confidence-checkpoint-missing",
		});
		for (const owner of ["old", "other"]) {
			writeFileSync(file, link + markers.replaceAll("current", owner));
			expect((await readImplementationLedger(file, { before }))?.evidence).toMatchObject({
				code: "confidence-owner-replayed",
			});
		}
		writeFileSync(file, link + markers);
		expect((await readImplementationLedger(file, { before }))?.evidence?.ok).toBe(true);
		const continued = await readImplementationLedger(file);
		expect(continued?.rotationDigest).toBeUndefined();
		appendFileSync(file, `\n${markers}`);
		expect((await readImplementationLedger(file, { before: continued }))?.evidence?.ok).toBe(true);
		writeFileSync(oldest.path, "changed");
		await expect(readImplementationLedger(file, { before })).rejects.toThrow("digest mismatch");
		await expect(readImplementationLedger(file)).rejects.toThrow("digest mismatch");
		unlinkSync(oldest.path);
		await expect(readImplementationLedger(file, { before })).rejects.toMatchObject({ code: "ENOENT" });
	});

	test("does not authorize extra bytes or discover archives via noncanonical links", async () => {
		const { link, path, digest } = archive(markers);
		for (const extra of ["\n", "\r", " ", "\0", "x".repeat(chunk)]) {
			writeFileSync(file, link + extra);
			expect(await readImplementationLedger(file)).not.toHaveProperty("rotationDigest");
		}
		unlinkSync(path);
		for (const text of [
			link.trimEnd(),
			`\uFEFF${link}`,
			`\n${link}`,
			link.replace(digest, digest.toUpperCase()),
			link.replace("(ledger", "(../ledger"),
			link.replace("(ledger", "(nested/ledger"),
		]) {
			writeFileSync(file, text);
			expect(await readImplementationLedger(file)).not.toHaveProperty("rotationDigest");
		}
	});

	test("rejects a link introduced, completed or replaced during work", async () => {
		const { link } = archive(markers);
		const other = archive("other");
		for (const history of [undefined, "", link.trimEnd(), other.link]) {
			if (history !== undefined) writeFileSync(file, history);
			const before = await readImplementationLedger(file);
			writeFileSync(file, link + markers);
			expect((await readImplementationLedger(file, { before }))?.evidence).toMatchObject({
				code: "confidence-history-replaced",
			});
		}
	});

	test("rejects redirected, shared and nonregular archives even with a matching target", async () => {
		const { link, path } = archive(markers);
		writeFileSync(file, link);
		const target = join(dir, "target");
		writeFileSync(target, markers);
		unlinkSync(path);
		symlinkSync(target, path);
		await expect(readImplementationLedger(file)).rejects.toThrow("regular file");
		unlinkSync(path);
		linkSync(target, path);
		await expect(readImplementationLedger(file)).rejects.toThrow("hard links");
		unlinkSync(path);
		mkdirSync(path);
		await expect(readImplementationLedger(file)).rejects.toThrow("regular file");
	});

	// #16: the production resolver must not turn a verified archive into a writable active ledger.
	test("refuses an active ledger symlink to an archive inside the ledger root", async () => {
		const doc = `${IMPLEMENTATION_DOC_ROOT}/work.md`;
		const root = join(dir, IMPLEMENTATION_DOC_ROOT, "ledgers");
		mkdirSync(root, { recursive: true });
		writeFileSync(join(dir, doc), "Design");
		const name = `ledger-${createHash("sha256").update(markers).digest("hex")}.archive.md`;
		writeFileSync(join(root, name), markers);
		symlinkSync(name, join(root, "work.ledger.md"));
		await expect(resolveImplementationArtifacts(dir, doc)).rejects.toThrow("must not redirect");
	});

	test("stops a cancelled ledger scan between chunks", async () => {
		writeFileSync(file, "a".repeat(8 * chunk));
		const controller = new AbortController();
		const signal = controller.signal;
		const check = signal.throwIfAborted.bind(signal);
		let checks = 0;
		vi.spyOn(signal, "throwIfAborted").mockImplementation(() => {
			if (++checks === 3) controller.abort(new Error("cancelled scan"));
			check();
		});
		await expect(readImplementationLedger(file, undefined, signal)).rejects.toThrow("cancelled scan");
	});

	test("propagates lookup errors and refuses nonregular, symlink and shared targets", async () => {
		writeFileSync(file, markers);
		await expect(readImplementationLedger(join(file, "child"))).rejects.toThrow();
		await expect(readImplementationLedger(dir)).rejects.toThrow("regular file");
		const redirect = join(dir, "redirect");
		symlinkSync(file, redirect);
		await expect(readImplementationLedger(redirect)).rejects.toThrow("regular file");
		linkSync(file, join(dir, "alias"));
		await expect(readImplementationLedger(file)).rejects.toThrow("hard links");
	});
});
