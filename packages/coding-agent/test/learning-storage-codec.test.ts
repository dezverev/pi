import { createHash } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
	captureLesson,
	initializeLessonDocument,
	promoteLesson,
	transitionLesson,
} from "../src/core/learning/lessons.ts";
import {
	decodeGlobalLessons,
	decodeProjectAuthority,
	decodeProjectLessons,
	encodeGlobalLessons,
	encodeProjectAuthority,
	encodeProjectLessons,
} from "../src/core/learning/storage-codec.ts";

function hash(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function envelope(document: unknown): string {
	return JSON.stringify({ document, checksum: hash(JSON.stringify(document)) });
}

function commitment(text: string): string {
	return JSON.stringify({ version: 1, scope, sha256: hash(text) });
}

const scope = "a".repeat(64);
const other = "b".repeat(64);
const empty = initializeLessonDocument(scope);
const grant = {
	version: 1 as const,
	scope,
	granted: true,
	grantId: hash("grant"),
	consentRevision: hash("revision"),
	disclosure: { salt: hash("salt"), fingerprint: hash("account") },
};
const pending = captureLesson(
	{ ...empty, ...grant },
	"asset scale | Export bounds differed | Compare asset bounds | Cause uncertain",
	1,
);
const id = pending.lessons[0].id;
const active = transitionLesson(pending, id, "accept", 2);
const authority = encodeProjectAuthority(scope, active);
const { seal, content } = encodeProjectLessons(scope, active);

describe("split lesson storage", () => {
	it("round trips exact disjoint projections and keeps consent independent of content", () => {
		expect(authority).toBe(envelope(grant));
		expect(content).toBe(JSON.stringify({ version: 1, lessons: active.lessons }));
		expect(seal).toBe(commitment(content));
		expect(decodeProjectAuthority(scope, authority)).toEqual({ ...grant, lessons: [] });
		expect(decodeProjectLessons(scope, authority, seal, content)).toEqual(active);
		const withdrawn = { ...empty, lessons: active.lessons };
		expect(encodeProjectLessons(scope, withdrawn)).toEqual({ seal, content });
		expect(decodeProjectLessons(scope, encodeProjectAuthority(scope, withdrawn), seal, content)).toEqual(withdrawn);
	});

	it("distinguishes no pair from sealed empty and rejects every incomplete combination", () => {
		expect(decodeProjectLessons(scope, undefined, undefined, undefined)).toEqual(empty);
		expect(decodeProjectLessons(scope, authority, undefined, undefined)).toEqual({ ...grant, lessons: [] });
		const forgotten = transitionLesson(active, id, "forget", 3);
		const pair = encodeProjectLessons(scope, forgotten);
		expect(pair.content).toBe('{"version":1,"lessons":[]}');
		expect(decodeProjectLessons(scope, authority, pair.seal, pair.content)).toEqual(forgotten);
		for (const auth of [undefined, authority]) {
			expect(() => decodeProjectLessons(scope, auth, pair.seal, undefined)).toThrow();
			expect(() => decodeProjectLessons(scope, auth, undefined, pair.content)).toThrow();
		}
		expect(() => decodeProjectLessons(scope, undefined, pair.seal, pair.content)).toThrow();
		expect(() => decodeProjectLessons(scope, authority, pair.seal, content)).toThrow(/commitment/);
	});

	it("authenticates exact bytes before parsing even malformed records", () => {
		const parse = vi.spyOn(JSON, "parse");
		try {
			for (const changed of ["{", `${content}\n`, envelope(active), encodeProjectLessons(scope, pending).content]) {
				expect(() => decodeProjectLessons(scope, authority, seal, changed)).toThrow(/commitment/);
				expect(parse).not.toHaveBeenCalledWith(changed);
			}
		} finally {
			parse.mockRestore();
		}
	});

	it("rejects wrong scopes and noncanonical seals", () => {
		expect(() => decodeProjectAuthority(other, authority)).toThrow();
		expect(() => encodeProjectAuthority(other, active)).toThrow();
		expect(() => encodeProjectLessons(other, active)).toThrow();
		expect(() => decodeProjectAuthority("global", undefined)).toThrow();
		expect(() => decodeProjectAuthority("bad", undefined)).toThrow();
		for (const bad of ["", seal.replace(scope, other), seal.replace("{", '{"version":1,'), `${seal} `, authority]) {
			expect(() => decodeProjectLessons(scope, authority, bad, content)).toThrow();
		}
	});

	it("rejects legacy, surplus, duplicate and inconsistent private fields even with recomputed checksums", () => {
		for (const bad of [
			"",
			"null",
			envelope(active),
			envelope(empty),
			envelope({ ...grant, extra: true }),
			envelope({ ...grant, grantId: undefined }),
			envelope({ ...grant, disclosure: { ...grant.disclosure, fingerprint: "invalid" } }),
			envelope({ version: 1, scope, granted: false, grantId: grant.grantId }),
			authority.replace("true", "false"),
			authority.replace('"scope"', `"scope":"${scope}","scope"`),
			authority.replace('"checksum":"', '"checksum":"0'),
		]) {
			expect(() => decodeProjectAuthority(scope, bad)).toThrow();
		}
		expect(() => encodeProjectAuthority(scope, { ...empty, granted: true })).toThrow();
		expect(() => encodeProjectLessons(scope, { ...empty, grantId: grant.grantId })).toThrow();
	});

	it("still requires canonical strict composed data after a digest match", () => {
		const lesson = active.lessons[0];
		for (const bad of [
			"{",
			"null",
			`\uFEFF${content}`,
			`${content}\n`,
			content.replace("{", '{"granted":true,'),
			content.replace("{", '{"vers\\u0069on":1,'),
			content.replace('"version":1', '"version":2'),
			content.replace('"status"', '"status":"pending","status"'),
			content.replace(lesson.observed, "Changed observation"),
			content.replace(lesson.change, "a".repeat(321)),
			JSON.stringify({ version: 1, lessons: [{ ...lesson, surplus: true }] }),
			JSON.stringify({ version: 1, lessons: [lesson, lesson] }),
			JSON.stringify({ version: 1, lessons: Array(129).fill(lesson) }),
		]) {
			expect(() => decodeProjectLessons(scope, authority, commitment(bad), bad)).toThrow();
		}
		expect(() => encodeProjectLessons(scope, { ...active, lessons: [lesson, lesson] })).toThrow();
	});

	it("bounds exact UTF-8 bytes before digest comparison or JSON parsing", () => {
		const limit = "é".repeat(512 * 1024);
		const oversized = `${limit}x`;
		expect(() => decodeProjectLessons(scope, authority, seal, limit)).toThrow(/commitment/);
		expect(() => decodeProjectLessons(scope, authority, seal, oversized)).toThrow(/Invalid lesson storage/);
		expect(() => decodeProjectLessons(scope, authority, oversized, content)).toThrow(/Invalid lesson storage/);
		expect(() => decodeProjectAuthority(scope, oversized)).toThrow();
		expect(() => decodeGlobalLessons(oversized)).toThrow();
	});

	it("retains independent checksummed global documents without accepting project or grant data", () => {
		const global = initializeLessonDocument("global");
		const promoted = promoteLesson(active, global, id, "image dimensions | Size varied | Check output | Unknown", 3);
		const text = envelope(promoted);
		expect(encodeGlobalLessons(promoted)).toBe(text);
		expect(decodeGlobalLessons(text)).toEqual(promoted);
		expect(decodeGlobalLessons(undefined)).toEqual(global);
		expect(() => encodeGlobalLessons(active)).toThrow();
		expect(() => encodeProjectLessons("global", global)).toThrow();
		for (const bad of [envelope(active), envelope({ ...global, grantId: grant.grantId }), `${text} `, content]) {
			expect(() => decodeGlobalLessons(bad)).toThrow();
		}
	});
});
