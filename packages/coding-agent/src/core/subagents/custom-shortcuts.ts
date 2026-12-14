import type { CustomAgentCatalog, CustomAgentEntry } from "./custom-catalog.ts";

export interface CustomAgentShortcuts {
	readonly bindings: ReadonlyMap<string, CustomAgentEntry>;
	readonly ambiguous: ReadonlySet<string>;
	readonly diagnostics: readonly string[];
}

/** Resolve only the current authorized view. Callers must recheck identity before dispatch. */
export function resolveCustomAgentShortcuts(
	catalog: CustomAgentCatalog | undefined,
	occupiedNames: Iterable<string>,
	initialDuplicates?: ReadonlySet<string>,
): CustomAgentShortcuts {
	const bindings = new Map<string, CustomAgentEntry>();
	const ambiguous = new Set<string>();
	const diagnostics: string[] = [];
	const result = { bindings, ambiguous, diagnostics };
	if (!catalog) return result;

	const reserved = new Set(["agents", "fanout", "closeout-audit", "asset-review", "session-wrap"]);
	for (const name of occupiedNames) reserved.add(name.replace(/^\//, "").toLowerCase());

	const summaries = catalog.summaries;
	const claims = new Map<string, CustomAgentEntry[]>();
	for (const { id } of summaries) {
		const entry = catalog.lookup(id);
		if (!entry || entry.id !== id) return result;
		const { command } = entry.definition;
		if (!command) continue;
		const owners = claims.get(command);
		if (owners) owners.push(entry);
		else claims.set(command, [entry]);
	}
	// Revocation replaces summaries even when the last lookup still succeeds for a global role.
	if (catalog.summaries !== summaries) return result;

	for (const [command, owners] of claims) {
		const duplicate = owners.length > 1 || initialDuplicates?.has(command);
		const reason = reserved.has(command) ? "reserved" : duplicate ? "duplicate" : undefined;
		if (!reason) {
			bindings.set(command, owners[0]);
			continue;
		}
		if (reason === "duplicate") ambiguous.add(command);
		for (const { id } of owners) diagnostics.push(`${id}: ${reason} shortcut /${command}`);
	}
	return result;
}
