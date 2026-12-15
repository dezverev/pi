import { createHash } from "node:crypto";
import { initializeLessonDocument, type LessonDocument, validateLessonDocument } from "./lessons.ts";

export const lessonStorageLimit = 1024 * 1024;

function invalid(): never {
	throw new Error("Invalid lesson storage.");
}

function bounded(text: string): string {
	if (Buffer.byteLength(text) > lessonStorageLimit) invalid();
	return text;
}

function digest(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

function parse(text: string): object {
	let value: unknown;
	try {
		value = JSON.parse(bounded(text));
	} catch {
		invalid();
	}
	if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
	return value;
}

function validate(value: unknown, scope: string): LessonDocument {
	const document = validateLessonDocument(value, scope);
	if (document.granted !== (document.grantId !== undefined)) invalid();
	return document;
}

function envelope(document: Omit<LessonDocument, "lessons">): string {
	return bounded(JSON.stringify({ document, checksum: digest(JSON.stringify(document)) }));
}

export function encodeGlobalLessons(document: LessonDocument): string {
	return envelope(validate(document, "global"));
}

export function decodeGlobalLessons(text: string | undefined): LessonDocument {
	if (text === undefined) return initializeLessonDocument("global");
	const parsed = parse(text);
	if (!("document" in parsed)) invalid();
	const document = validate(parsed.document, "global");
	if (encodeGlobalLessons(document) !== text) invalid();
	return document;
}

function authority(document: LessonDocument): string {
	const { version, scope, granted, grantId, consentRevision, disclosure } = document;
	return envelope({ version, scope, granted, grantId, consentRevision, disclosure });
}

export function encodeProjectAuthority(scope: string, document: LessonDocument): string {
	if (scope === "global") invalid();
	return authority(validate(document, scope));
}

/** Private-only read for withdrawal. Never consult project data or treat legacy records as authority. */
export function decodeProjectAuthority(scope: string, text: string | undefined): LessonDocument {
	if (scope === "global") invalid();
	if (text === undefined) return initializeLessonDocument(scope);
	const parsed = parse(text);
	if (!("document" in parsed) || !parsed.document || typeof parsed.document !== "object") invalid();
	if ("lessons" in parsed.document) invalid();
	const document = validate({ ...parsed.document, lessons: [] }, scope);
	if (authority(document) !== text) invalid();
	return document;
}

function contentText({ lessons }: LessonDocument): string {
	// Fix order even when a lifecycle transition adds lastValidatedAt after creation.
	return bounded(
		JSON.stringify({
			version: 1,
			lessons: lessons.map((lesson) => ({
				when: lesson.when,
				observed: lesson.observed,
				change: lesson.change,
				uncertainty: lesson.uncertainty,
				id: lesson.id,
				status: lesson.status,
				createdAt: lesson.createdAt,
				updatedAt: lesson.updatedAt,
				evidence: lesson.evidence.map(({ kind, hash }) => ({ kind, hash })),
				currentFrom: lesson.currentFrom,
				lastValidatedAt: lesson.lastValidatedAt,
			})),
		}),
	);
}

function sealText(scope: string, content: string): string {
	return JSON.stringify({ version: 1, scope, sha256: digest(bounded(content)) });
}

/** Produce both strings from a validated document, never issue a seal for arbitrary input bytes. */
export function encodeProjectLessons(scope: string, document: LessonDocument): { content: string; seal: string } {
	if (scope === "global") invalid();
	const content = contentText(validate(document, scope));
	return { content, seal: sealText(scope, content) };
}

/** Inputs are exact fatal-decoded UTF-8 (preserve BOM), or undefined only for absent files. */
export function decodeProjectLessons(
	scope: string,
	authorityText: string | undefined,
	seal: string | undefined,
	content: string | undefined,
): LessonDocument {
	const document = decodeProjectAuthority(scope, authorityText);
	if (seal === undefined && content === undefined) return document;
	if (authorityText === undefined || seal === undefined || content === undefined) invalid();
	// Exact comparison validates the entire private seal before parsing any project records.
	if (bounded(seal) !== sealText(scope, content)) throw new Error("Lesson commitment mismatch.");
	const parsed = parse(content);
	if (!("lessons" in parsed)) invalid();
	const composed = validate({ ...document, lessons: parsed.lessons }, scope);
	if (contentText(composed) !== content) invalid();
	return composed;
}
