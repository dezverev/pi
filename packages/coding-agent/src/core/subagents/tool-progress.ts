import type { AfterToolCallContext, Agent } from "@earendil-works/pi-agent-core";

/** Only file observations may earn progress for a changed output on an identical request. */
export function isFileObservation(name: string): boolean {
	return name === "read" || name === "grep" || name === "find" || name === "ls";
}

/** Direct and nested worker calls share the session's result hook. Capture before extension
 * filtering, then commit only a successful observation. Never retain the result body. */
export const workerObservations = new WeakMap<Agent, (context: AfterToolCallContext) => (() => void) | undefined>();
