import { stripVTControlCharacters } from "node:util";

import { isLearningControl } from "../learning/commands.ts";

// Recognition is deliberately broader than execution. Never dispatch normalized text.
const separator = String.raw`[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{P}\p{S}]`;
const gap = `${separator}*`;
const names = ["sessionwrap", "learning"].map((name) => [...name].join(gap));
const reserved = new RegExp(`^(?:(?!/)${separator})*/${gap}(?:${names.join("|")})(?![a-z0-9])`, "iu");

export function isPrivateInput(text: string): boolean {
	// Compatibility normalization can erase a separator (for example, the trademark sign becomes TM).
	if (reserved.test(text)) return true;
	const stripped = stripVTControlCharacters(text);
	return reserved.test(stripped) || reserved.test(text.normalize("NFKC")) || reserved.test(stripped.normalize("NFKC"));
}

export function directLearningCommand(text: string): "reflect" | "local" | undefined {
	if (text === "/learning reflect") return "reflect";
	if (isLearningControl(text)) return "local";
	if (text.startsWith("/learning")) throw new Error("Private command unavailable or malformed.");
	return undefined;
}

export function assertDirectWrap(text: string): void {
	const match = /^\/session-wrap ([a-z0-9]+(?:-[a-z0-9]+)*)(?: \S[\s\S]*)?$/u.exec(text);
	if (!match || match[1].length > 64 || text !== text.trimEnd() || /[\p{Cc}\p{Cf}]/u.test(text.replaceAll("\n", ""))) {
		throw new Error("Private command unavailable or malformed.");
	}
}
