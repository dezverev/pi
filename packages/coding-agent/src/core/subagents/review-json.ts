import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

export const reviewText = Type.String({ pattern: "\\S" });

export function reviewInstructions(schema: TSchema): string {
	return `Return only one JSON object matching this schema, without Markdown fences: ${JSON.stringify(schema)}`;
}

export function readReviewJson(text: string): unknown {
	const reply = text.trim();
	const json = /^```(?:json)?\s*\n([\s\S]*)\n```$/iu.exec(reply)?.[1] ?? reply;
	return JSON.parse(json);
}

/** Validate the final message, not intermediate tool output or a fragment of a failed turn. */
export function parseReview<T extends TSchema>(schema: T, text: string): Static<T> | undefined {
	try {
		const value = readReviewJson(text);
		return Value.Check(schema, value) ? value : undefined;
	} catch {
		return undefined;
	}
}
