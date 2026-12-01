export const SUBAGENT_NAMES = ["readsubagent", "vettingagents", "visual-critic"] as const;
export type SubagentName = (typeof SUBAGENT_NAMES)[number];

export function subagentArgumentHint(name: SubagentName): string {
	return `[on|off|toggle|status|model [<provider/model>|default]|thinking [<level>|default]${name === "readsubagent" ? "|rust [on|off|status]" : ""}]`;
}

export function subagentName(name: string): SubagentName | undefined {
	return SUBAGENT_NAMES.find((candidate) => candidate === name);
}

export function parseSubagentCommand(text: string): { name: SubagentName; action: string } | undefined {
	const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/u.exec(text);
	const name = match && subagentName(match[1]);
	return name ? { name, action: match[2]?.trim() || "status" } : undefined;
}
