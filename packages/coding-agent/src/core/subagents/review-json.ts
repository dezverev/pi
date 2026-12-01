import { type Static, type TSchema, Type } from "typebox";
import { Value } from "typebox/value";

export const reviewText = Type.String({ pattern: "\\S" });

export function reviewInstructions(schema: TSchema): string {
	return `Return only one JSON object matching this schema, without Markdown fences: ${JSON.stringify(schema)}`;
}

/** Validate the final message, not intermediate tool output or a fragment of a failed turn. */
export function parseReview<T extends TSchema>(schema: T, text: string): Static<T> | undefined {
	const json = /^```(?:json)?\s*\n([\s\S]*)\n```$/iu.exec(text)?.[1] ?? text;
	try {
		const value: unknown = JSON.parse(json);
		return Value.Check(schema, value) ? value : undefined;
	} catch {
		return undefined;
	}
}
