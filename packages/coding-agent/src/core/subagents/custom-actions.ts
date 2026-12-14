import type { ToolName } from "../tools/index.ts";
import { SUBAGENT_NAMES, type SubagentName } from "./names.ts";

// Parsing definitions must not load the tool implementations at startup.
const nativeActions = new Set<string>([
	"read",
	"bash",
	"powershell",
	"edit",
	"write",
	"grep",
	"find",
	"ls",
	...SUBAGENT_NAMES,
] satisfies (ToolName | SubagentName)[]);

export function isCustomNativeTool(name: string): boolean {
	return nativeActions.has(name);
}

export function customNativeTools(tools: readonly string[], allowed: ReadonlySet<string>): string[] {
	const requested = tools.includes("*") ? [...nativeActions] : tools;
	return requested.filter((name) => isCustomNativeTool(name) && allowed.has(name));
}
