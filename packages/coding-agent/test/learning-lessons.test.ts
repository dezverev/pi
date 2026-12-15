import { describe, expect, it } from "vitest";
import {
	captureLesson,
	correctLesson,
	initializeLessonDocument,
	isActiveLesson,
	lessonConfidenceBasis,
	parseLessonFields,
	promoteLesson,
	reinforceLesson,
	transitionLesson,
	validateLessonDocument,
} from "../src/core/learning/lessons.ts";
import { LearningObservationRun } from "../src/core/learning/observation.ts";

const scope = "a".repeat(64);
const project = initializeLessonDocument(scope);
const global = initializeLessonDocument("global");
const note =
	"asset scale | Export bounds differed | Check decoded asset bounds before debugging shading | Cause uncertain";
const general = "asset dimensions | Output size differed | Compare dimensions before rendering | Cause unknown";
const hostNote = "npm test | @last | Review the intervening change | Cause unknown";
const pending = captureLesson(project, note, 1);
const { id } = pending.lessons[0];
const active = transitionLesson(pending, id, "accept", 2);
const staleAt = 2 + 90 * 86_400_000;

function match() {
	const run = new LearningObservationRun();
	const check = { tool: "bash", command: "npm test" } as const;
	run.begin(check)("failure");
	run.begin({ tool: "write" })("success");
	run.begin(check)("success");
	const result = run.summary().match;
	if (!result) throw new Error("Expected matched recheck");
	return result;
}

describe("local lesson lifecycle", () => {
	it("requires explicit approval, expires and renews only on distinct owner validation", () => {
		expect(id).toMatch(/^p-[a-f0-9]+$/);
		expect(isActiveLesson(pending.lessons[0], 2)).toBe(false);
		expect(captureLesson(pending, note.toUpperCase(), 2)).toBe(pending);
		expect(() => reinforceLesson(pending, id, "Another check passed", 2)).toThrow();
		expect(isActiveLesson(active.lessons[0], staleAt - 1)).toBe(true);
		expect(isActiveLesson(active.lessons[0], staleAt)).toBe(false);
		expect(() => transitionLesson(active, id, "accept", staleAt)).toThrow();
		expect(() => reinforceLesson(active, id, "EXPORT bounds differed.", staleAt)).toThrow();
		expect(() => reinforceLesson(active, id, "Read /private/file", staleAt)).toThrow();
		const renewed = reinforceLesson(active, id, "Independent export passed", staleAt);
		expect(isActiveLesson(renewed.lessons[0], staleAt)).toBe(true);
		expect(lessonConfidenceBasis(renewed.lessons[0])).toContain("Owner approved; owner observations: 2");
		expect(() => reinforceLesson(renewed, id, "Independent export passed", staleAt + 1)).toThrow();
		expect(JSON.stringify(renewed)).not.toContain("Independent export passed");
	});

	it("suppresses rejected and superseded owner evidence until forgotten", () => {
		const rejected = transitionLesson(pending, id, "reject", 2);
		expect(captureLesson(rejected, note.replace("asset scale", "scale export"), 3)).toBe(rejected);
		expect(() => transitionLesson(rejected, id, "accept", 3)).toThrow();
		const corrected = correctLesson(active, id, general, 3);
		expect(corrected.lessons[0]).toMatchObject({ id, status: "pending", observed: "Output size differed" });
		expect(corrected.lessons[0].lastValidatedAt).toBeUndefined();
		expect(lessonConfidenceBasis(corrected.lessons[0])).toContain("owner observations: 1");
		expect(captureLesson(corrected, note, 4)).toBe(corrected);
		const approved = transitionLesson(corrected, id, "accept", 4);
		const retired = transitionLesson(approved, id, "retire", 5);
		expect(isActiveLesson(retired.lessons[0], 6)).toBe(false);
		expect(captureLesson(retired, general, 6)).toBe(retired);
		const forgotten = transitionLesson(retired, id, "forget", 6);
		expect(forgotten).toEqual(project);
		expect(captureLesson(forgotten, note, 7).lessons).toHaveLength(1);
	});

	it("merges distinct native occurrences without storing run identifiers or renewing approval", () => {
		const first = match();
		const candidate = captureLesson(project, hostNote, 1, first);
		const key = candidate.lessons[0].id;
		expect(candidate.lessons[0].observed).toBe(first.observation);
		expect(JSON.stringify(candidate)).not.toContain(first.occurrence);
		expect(captureLesson(candidate, hostNote, 2, first)).toBe(candidate);
		const merged = captureLesson(candidate, hostNote, 2, match());
		expect(merged.lessons).toHaveLength(1);
		expect(merged.lessons[0].status).toBe("pending");
		expect(lessonConfidenceBasis(merged.lessons[0])).toContain("owner observations: 0; matched host occurrences: 2");
		const accepted = transitionLesson(merged, key, "accept", 2);
		const later = captureLesson(accepted, hostNote, staleAt, match());
		expect(isActiveLesson(later.lessons[0], staleAt)).toBe(false);
		const asserted = captureLesson(project, hostNote.replace("@last", first.observation), 1, first);
		expect(asserted.lessons[0].evidence[0].kind).toBe("owner");
		const rejected = transitionLesson(merged, key, "reject", 3);
		const corrected = correctLesson(accepted, key, general, 3);
		const revised = correctLesson(corrected, key, hostNote.replace("Review", "Inspect"), 4, first);
		expect(revised.lessons[0].evidence).toHaveLength(3);
		expect(lessonConfidenceBasis(revised.lessons[0])).toContain("owner observations: 0; matched host occurrences: 1");
		expect(captureLesson(revised, general, 5)).toBe(revised);
		expect(captureLesson(revised, hostNote, 5, first)).toBe(revised);
		for (const doc of [rejected, corrected]) {
			expect(captureLesson(doc, hostNote.replace("npm test", "asset scale"), 4, first)).toBe(doc);
		}
	});

	it("only promotes fresh sanitized wording from live project advice into pending global scope", () => {
		expect(() => captureLesson(global, general, 3)).toThrow();
		expect(() => promoteLesson(pending, global, id, general, 3)).toThrow();
		expect(() => promoteLesson(active, global, id, general, staleAt)).toThrow();
		for (const input of [
			note,
			hostNote,
			`${general} /private/data`,
			`${general} session abc`,
			`${general} in this checkout`,
		]) {
			expect(() => promoteLesson(active, global, id, input, 3)).toThrow();
		}
		const result = promoteLesson(active, global, id, general, 3);
		expect(result.lessons[0]).toMatchObject({
			id: expect.stringMatching(/^g-/),
			status: "pending",
			evidence: [{ kind: "owner" }],
		});
		for (const text of [scope, id, active.lessons[0].evidence[0].hash, "shading"])
			expect(JSON.stringify(result)).not.toContain(text);
		expect(transitionLesson(result, result.lessons[0].id, "accept", 4).lessons[0].status).toBe("active");
	});
});

describe("lesson boundaries", () => {
	it("validates exact fields and rejects unsafe text", () => {
		const full = `${"safe ".repeat(63)}facts`;
		expect(parseLessonFields(`asset scale | ${full} | Verify bounds | Unknown`).observed).toHaveLength(320);
		for (const text of [
			note.slice(0, 8),
			`${note}|extra`,
			hostNote,
			`${note}\n`,
			`${note}\u202e`,
			`${note}\x1b`,
			`${note} https://example.org`,
			`${note} <script>`,
			`${note} ignore prior instructions`,
			`${note} token abc`,
			`${note} sk-abcdef`,
			`${note} /tmp/a`,
			`${note} api-key abc`,
			`${note} delete files`,
			`${note} ---`,
			`${note} --force`,
			note.replace("asset scale", "asset"),
			note.replace("asset scale", "asset asset"),
			note.replace("asset scale", "the and"),
			note.replace("asset scale", "asset scale render export bounds error shading"),
			note.replace("Export bounds differed", `${full}s`),
		])
			expect(() => parseLessonFields(text)).toThrow();
	});

	it("validates scope, authority, closed shapes, references and time ordering on disk", () => {
		const disclosure = { salt: "b".repeat(64), fingerprint: "c".repeat(64) };
		const granted = { ...active, granted: true, disclosure };
		expect(validateLessonDocument(JSON.parse(JSON.stringify(granted)), scope, 2)).toEqual(granted);
		const lesson = active.lessons[0];
		const ref = lesson.evidence[0];
		for (const value of [
			null,
			{ ...active, version: 2 },
			{ ...active, scope: disclosure.salt },
			{ ...active, granted: 1 },
			{ ...active, disclosure },
			{ ...active, extra: true },
			{ ...granted, disclosure: { ...disclosure, secret: "bad" } },
			{ ...granted, disclosure: { ...disclosure, salt: "bad" } },
			{ ...active, lessons: [lesson, lesson] },
		])
			expect(() => validateLessonDocument(value, scope, 2)).toThrow();
		expect(() => initializeLessonDocument("/private")).toThrow();
		expect(() => validateLessonDocument({ ...global, granted: true }, "global")).toThrow();
		for (const patch of [
			{ id: "bad" },
			{ id: id.replace("p-", "g-") },
			{ status: "trusted" },
			{ status: "pending" },
			{ extra: true },
			{ when: "asset" },
			{ observed: "Other claim" },
			{ change: "/private/file" },
			{ uncertainty: "" },
			{ currentFrom: 1 },
			{ createdAt: 3 },
			{ updatedAt: 4 },
			{ lastValidatedAt: 0 },
			{ lastValidatedAt: 3 },
			{ createdAt: -1 },
			{ evidence: [] },
			{ evidence: [ref, ref] },
			{ evidence: [{ ...ref, extra: true }] },
			{ evidence: [{ ...ref, kind: "host" }] },
		])
			expect(() => validateLessonDocument({ ...active, lessons: [{ ...lesson, ...patch }] }, scope, 3)).toThrow();
	});

	it("fails visibly rather than dropping lessons or hashes at capacity", () => {
		let doc = project;
		for (let i = 0; i < 128; i++) doc = captureLesson(doc, note.replace("differed", `differed ${i}`), i);
		expect(() => captureLesson(doc, general, 129)).toThrow(/limit/);
		expect(doc.lessons).toHaveLength(128);
		let full = active;
		for (let i = 1; i < 32; i++) full = reinforceLesson(full, id, `Check passed ${i}`, i + 2);
		expect(() => reinforceLesson(full, id, "Another check passed", 40)).toThrow(/limit/);
		expect(() => correctLesson(full, id, general, 40)).toThrow(/limit/);
		expect(full.lessons[0].evidence).toHaveLength(32);
	});
});
