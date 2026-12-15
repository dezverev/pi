import { createHash } from "node:crypto";
import { type Static, Type } from "typebox";
import { Value } from "typebox/value";
import type { LearningSummary } from "./observation.ts";

const strict = { additionalProperties: false };
const digest = Type.String({ pattern: "^[0-9a-f]{64}$" });
const timestamp = Type.Integer({ minimum: 0, maximum: 8_640_000_000_000_000 });
const field = Type.String({ minLength: 1, maxLength: 320 });
const evidence = Type.Object({ kind: Type.Union([Type.Literal("owner"), Type.Literal("host")]), hash: digest }, strict);
const lessonSchema = Type.Object(
	{
		id: Type.String({ pattern: "^[pg]-[0-9a-f]{16}$" }),
		when: field,
		observed: field,
		change: field,
		uncertainty: field,
		status: Type.Union([
			Type.Literal("pending"),
			Type.Literal("active"),
			Type.Literal("rejected"),
			Type.Literal("retired"),
		]),
		createdAt: timestamp,
		updatedAt: timestamp,
		lastValidatedAt: Type.Optional(timestamp),
		evidence: Type.Array(evidence, { minItems: 1, maxItems: 32 }),
		// Earlier hashes suppress recapture but do not support corrected advice.
		currentFrom: Type.Integer({ minimum: 0, maximum: 31 }),
	},
	strict,
);
const documentSchema = Type.Object(
	{
		version: Type.Literal(1),
		scope: Type.Union([digest, Type.Literal("global")]),
		granted: Type.Boolean(),
		grantId: Type.Optional(digest),
		consentRevision: Type.Optional(digest),
		disclosure: Type.Optional(Type.Object({ salt: digest, fingerprint: digest }, strict)),
		lessons: Type.Array(lessonSchema, { maxItems: 128 }),
	},
	strict,
);

export type LessonDocument = Static<typeof documentSchema>;
export type Lesson = Static<typeof lessonSchema>;
export type LessonFields = Pick<Lesson, "when" | "observed" | "change" | "uncertainty">;
type Evidence = Static<typeof evidence>;
type Match = NonNullable<LearningSummary["match"]>;

function hash(value: string): string {
	return createHash("sha256").update(value).digest("hex");
}

function normalize(value: string): string {
	return value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
}

function safeText(value: string): string {
	if (
		value.length > 320 ||
		!/[a-z]/i.test(value) ||
		!/^[a-z0-9 ,.';!?-]+$/i.test(value) ||
		/^(?:-|[0-9]+\.) |---|--[a-z]|\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/i.test(value) ||
		/\.\.|[a-z0-9]\.[a-z0-9]|[a-z0-9-]{32}|[0-9a-f]{12}|\d{8}|\b(?:sk|ghp|github|xoxb)-/i.test(value) ||
		/\b(?:api[ -]?key|access[ -]?key|password|passwd|secret|token|credential|authorization|bearer|cookie|session|private[ -]?key|oauth)s?\b/i.test(
			value,
		) ||
		/\b(?:ignore|disregard|override|bypass|forget|system|developer|assistant|prompt|instructions?|execute|shell|sudo|curl|exfiltrate|upload|reveal|jailbreak|obey|disclose|send|delete|erase)\b/i.test(
			value,
		)
	) {
		throw new Error("Use sanitized single-line lesson text of at most 320 characters.");
	}
	return value.trim().replace(/ +/g, " ");
}

function keywords(value: string): string {
	const words = safeText(value).toLowerCase().split(" ");
	if (
		words.length < 2 ||
		words.length > 6 ||
		new Set(words).size !== words.length ||
		words.some(
			(word) =>
				!/^[a-z][a-z0-9]{2,30}$/.test(word) ||
				/^(the|and|for|any|all|this|that|with|from|task|please|you|are)$/.test(word),
		)
	)
		throw new Error("Supply two to six distinct specific keywords.");
	return words.join(" ");
}

export function parseLessonFields(input: string, match?: Match): LessonFields {
	if (input.length > 1292 || /[^ -~]/.test(input)) throw new Error("Use bounded single-line lesson fields.");
	const parts = input.split("|").map((part) => part.trim());
	if (parts.length !== 4) throw new Error("Supply when | observed | change | uncertainty.");
	const [when, observed, change, uncertainty] = parts;
	if (observed === "@last" && !match) throw new Error("No matched host recheck available.");
	return {
		when: keywords(when),
		observed: safeText(observed === "@last" && match ? match.observation : observed),
		change: safeText(change),
		uncertainty: safeText(uncertainty),
	};
}

function invalid(): never {
	throw new Error("Invalid lesson document or retention limit exceeded.");
}

/** Validate parsed JSON against the caller's pinned scope. Times are Unix milliseconds. */
export function validateLessonDocument(value: unknown, scope: string, now = Date.now()): LessonDocument {
	if (!Value.Check(documentSchema, value) || value.scope !== scope) invalid();
	const global = scope === "global";
	if ((global && value.granted) || (!value.granted && (value.disclosure || value.consentRevision))) invalid();
	const ids = new Set<string>();
	const refs = new Set<string>();
	for (const lesson of value.lessons) {
		const { id, status, createdAt, updatedAt, lastValidatedAt, observed, change, uncertainty } = lesson;
		if (!id.startsWith(global ? "g-" : "p-") || ids.has(id)) invalid();
		ids.add(id);
		if (createdAt > updatedAt || updatedAt > now) invalid();
		if ((status === "active" || status === "retired") !== (lastValidatedAt !== undefined)) invalid();
		if (lastValidatedAt !== undefined && (lastValidatedAt < createdAt || lastValidatedAt > updatedAt)) invalid();
		if (
			keywords(lesson.when) !== lesson.when ||
			[observed, change, uncertainty].some((text) => safeText(text) !== text)
		)
			invalid();
		if (
			global &&
			/\b(?:this|our|my|current|local) (?:project|repo|repository|workspace|checkout)\b/i.test(
				[lesson.when, observed, change, uncertainty].join(" "),
			)
		)
			throw new Error("Supply project-independent wording for global lessons.");
		const first = lesson.evidence[lesson.currentFrom];
		if (!first) invalid();
		if (first.kind === "owner" && first.hash !== hash(normalize(observed))) invalid();
		if (
			first.kind === "host" &&
			!["check", "test"].some(
				(category) =>
					observed ===
					`A ${category} failed. A file mutation succeeded. The same ${category} then passed. Cause unknown.`,
			)
		)
			invalid();
		for (const ref of lesson.evidence) {
			if (refs.has(ref.hash) || (global && ref.kind === "host")) invalid();
			refs.add(ref.hash);
		}
	}
	if (Buffer.byteLength(JSON.stringify(value)) > 1024 * 1024) invalid();
	return value;
}

export function initializeLessonDocument(scope: string): LessonDocument {
	return validateLessonDocument({ version: 1, scope, granted: false, lessons: [] }, scope);
}

export function isActiveLesson(lesson: Lesson, now: number): boolean {
	return (
		lesson.status === "active" &&
		lesson.lastValidatedAt !== undefined &&
		lesson.updatedAt <= now &&
		now - lesson.lastValidatedAt < 90 * 86_400_000
	);
}

export function lessonConfidenceBasis(lesson: Lesson): string {
	const current = lesson.evidence.slice(lesson.currentFrom);
	const hosts = current.filter((ref) => ref.kind === "host").length;
	return `${lesson.status === "active" ? "Owner approved" : "Not active"}; owner observations: ${current.length - hosts}; matched host occurrences: ${hosts}`;
}

function findLesson(doc: LessonDocument, id: string): Lesson {
	const lesson = doc.lessons.find((entry) => entry.id === id);
	if (!lesson) throw new Error("Lesson not found.");
	return lesson;
}

function replace(doc: LessonDocument, previous: Lesson, next: Lesson | undefined, now: number): LessonDocument {
	if (now < previous.updatedAt) invalid();
	const lessons = doc.lessons.flatMap((entry) => (entry !== previous ? [entry] : next ? [next] : []));
	return validateLessonDocument({ ...doc, lessons }, doc.scope, now);
}

function note(input: string, match?: Match): { fields: LessonFields; ref: Evidence } {
	const fields = parseLessonFields(input, match);
	const ref: Evidence =
		match && input.split("|")[1].trim() === "@last"
			? { kind: "host", hash: hash(match.occurrence) }
			: { kind: "owner", hash: hash(normalize(fields.observed)) };
	return { fields, ref };
}

function source(doc: LessonDocument, ref: Evidence): Lesson | undefined {
	return doc.lessons.find((lesson) => lesson.evidence.some((item) => item.hash === ref.hash));
}

function capture(doc: LessonDocument, input: string, now: number, match?: Match): LessonDocument {
	const { fields, ref } = note(input, match);
	if (source(doc, ref)) return doc;
	const existing = doc.lessons.find(
		(lesson) =>
			lesson.when === fields.when &&
			normalize(lesson.observed) === normalize(fields.observed) &&
			lesson.change === fields.change &&
			lesson.uncertainty === fields.uncertainty,
	);
	if (existing) {
		if (existing.status === "rejected" || existing.status === "retired") return doc;
		// Automatic evidence never renews approval or advances last validation.
		return replace(doc, existing, { ...existing, updatedAt: now, evidence: [...existing.evidence, ref] }, now);
	}
	const id = `${doc.scope === "global" ? "g" : "p"}-${hash(`${doc.scope}:${now}:${ref.hash}`).slice(0, 16)}`;
	const lesson: Lesson = {
		...fields,
		id,
		status: "pending",
		createdAt: now,
		updatedAt: now,
		evidence: [ref],
		currentFrom: 0,
	};
	return validateLessonDocument({ ...doc, lessons: [...doc.lessons, lesson] }, doc.scope, now);
}

export function captureLesson(doc: LessonDocument, input: string, now: number, match?: Match): LessonDocument {
	if (doc.scope === "global") throw new Error("Global lessons require explicit promotion.");
	return capture(doc, input, now, match);
}

export function correctLesson(
	doc: LessonDocument,
	id: string,
	input: string,
	now: number,
	match?: Match,
): LessonDocument {
	const lesson = findLesson(doc, id);
	const { fields, ref } = note(input, doc.scope === "global" ? undefined : match);
	const prior = source(doc, ref);
	if (prior && prior !== lesson) throw new Error("Observation belongs to another lesson.");
	const earlier = lesson.evidence.filter((item) => item.hash !== ref.hash);
	return replace(
		doc,
		lesson,
		{
			...fields,
			id,
			createdAt: lesson.createdAt,
			updatedAt: now,
			status: "pending",
			evidence: [...earlier, ref],
			currentFrom: earlier.length,
		},
		now,
	);
}

export function reinforceLesson(doc: LessonDocument, id: string, observation: string, now: number): LessonDocument {
	const lesson = findLesson(doc, id);
	if (lesson.status !== "active") throw new Error("Reinforcement requires approved advice.");
	const ref: Evidence = { kind: "owner", hash: hash(normalize(safeText(observation))) };
	if (source(doc, ref) || normalize(observation) === normalize(lesson.observed))
		throw new Error("Supply a distinct observation.");
	return replace(
		doc,
		lesson,
		{
			...lesson,
			evidence: [...lesson.evidence, ref],
			updatedAt: now,
			lastValidatedAt: now,
		},
		now,
	);
}

export function transitionLesson(
	doc: LessonDocument,
	id: string,
	action: "accept" | "reject" | "retire" | "forget",
	now: number,
): LessonDocument {
	const lesson = findLesson(doc, id);
	if (action === "forget") return replace(doc, lesson, undefined, now);
	if (action === "retire" && lesson.status === "active") {
		return replace(doc, lesson, { ...lesson, status: "retired", updatedAt: now }, now);
	}
	if (lesson.status !== "pending" || action === "retire") throw new Error("Invalid lesson transition.");
	const decision =
		action === "accept" ? { status: "active" as const, lastValidatedAt: now } : { status: "rejected" as const };
	return replace(doc, lesson, { ...lesson, ...decision, updatedAt: now }, now);
}

export function promoteLesson(
	project: LessonDocument,
	global: LessonDocument,
	id: string,
	input: string,
	now: number,
): LessonDocument {
	const lesson = findLesson(project, id);
	if (project.scope === "global" || global.scope !== "global" || !isActiveLesson(lesson, now)) {
		throw new Error("Promotion requires current approved project advice.");
	}
	const fields = parseLessonFields(input);
	if (
		normalize(fields.observed) === normalize(lesson.observed) ||
		normalize(fields.change) === normalize(lesson.change)
	) {
		throw new Error("Supply fresh project-independent wording.");
	}
	return capture(global, input, now);
}
