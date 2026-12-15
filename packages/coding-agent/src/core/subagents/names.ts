export const SUBAGENT_NAMES = [
	"readsubagent",
	"vettingagents",
	"implementationsubagent",
	"debuggersubagent",
	"visual-critic",
] as const;
export type SubagentName = (typeof SUBAGENT_NAMES)[number] | "goalanalyzer";
export type SubagentProfileName = SubagentName | "sidetask";

export function subagentArgumentHint(name: SubagentName): string {
	const profile = "model [<provider/model>|default]|globalmodel [<provider/model>|default]|thinking [<level>|default]";
	if (name === "goalanalyzer") return `[${profile}]`;
	return `[on|off|toggle|status|${profile}${name === "readsubagent" ? "|rust [on|off|status]" : name === "implementationsubagent" ? "|config" : ""}]`;
}

export function subagentName(name: string): SubagentName | undefined {
	return SUBAGENT_NAMES.find((candidate) => candidate === name);
}

export function specialistName(name: string): SubagentName | undefined {
	return name === "goalanalyzer" ? name : subagentName(name);
}

export function parseSubagentCommand(text: string): { name: SubagentName; action: string } | undefined {
	const match = /^\/([^\s]+)(?:\s+([\s\S]*))?$/u.exec(text);
	if (!match) return undefined;
	const action = match[2]?.trim() || "status";
	if (match[1] === "implementation-mode") return { name: "implementationsubagent", action: action.toLowerCase() };
	const name = specialistName(match[1]);
	return name ? { name, action } : undefined;
}
