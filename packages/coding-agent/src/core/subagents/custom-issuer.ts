import { isDeepStrictEqual } from "node:util";
import type { AssistantMessage, Provider, ToolCall } from "@earendil-works/pi-ai";
import type { ModelRuntime } from "../model-runtime.ts";
import { isVirtualModel } from "../virtual-models.ts";
import type { CustomAgentCatalog } from "./custom-catalog.ts";
import { type CustomAgentRoute, selectCustomAgentModel } from "./custom-model.ts";

export interface CustomAgentPermissions {
	readonly nativeCallable: readonly string[];
	readonly direct: boolean;
	readonly directStart?: boolean;
}

type PhysicalModel = CustomAgentRoute["model"];
type Batch = {
	active: () => boolean;
	committing: () => boolean;
	route: CustomAgentRoute;
	permissions: CustomAgentPermissions;
	calls: ToolCall[];
	allows: (id: string, model: PhysicalModel) => boolean;
};

function safeModel(model: PhysicalModel) {
	return (
		!isVirtualModel(model) &&
		!Object.keys(model.headers ?? {}).length &&
		!/^[^:]+:\/\/[^/]*@|[?#]/.test(model.baseUrl)
	);
}

function pin(runtime: ModelRuntime, model: PhysicalModel) {
	const provider = runtime.getProvider(model.provider);
	if (!provider || !safeModel(model)) return;
	const stream = provider.streamSimple;
	const snapshot = structuredClone(model);
	return (candidate: PhysicalModel, prepared?: Provider) =>
		(!prepared || prepared === provider) &&
		isDeepStrictEqual(snapshot, candidate) &&
		runtime.getProvider(snapshot.provider) === provider &&
		provider.streamSimple === stream;
}

function callsOf(message: AssistantMessage): ToolCall[] {
	const calls: ToolCall[] = [];
	for (const block of message.content) {
		if (block.type === "toolCall") {
			const { type, id, name, arguments: args } = block;
			calls.push({ type, id, name, arguments: args });
		}
	}
	return calls;
}

/** Only the SDK stream closure keeps begin; the session can rotate or inspect, never issue. */
export function createCustomIssuer(runtime: ModelRuntime, agentDir: string, sourceRuntime = runtime) {
	let getCatalog: (() => CustomAgentCatalog | undefined) | undefined;
	let current: WeakMap<AssistantMessage, Batch> | undefined;
	let turn: symbol | undefined;
	let closing: symbol | undefined;
	return {
		begin(
			model: CustomAgentRoute["model"],
			thinkingLevel: CustomAgentRoute["thinkingLevel"],
			capturePermissions: () => CustomAgentPermissions,
			signal?: AbortSignal,
		) {
			const owner = current;
			// Never retain request options, credentials or provider headers in a route.
			if (!owner || !safeModel(model)) return;
			let route: CustomAgentRoute;
			let parent: ReturnType<typeof pin>;
			let permissions: CustomAgentPermissions;
			const destinations = new Map<string, (candidate: PhysicalModel) => boolean>();
			try {
				route = { model: structuredClone(model), thinkingLevel };
				parent = pin(sourceRuntime, route.model);
				if (!parent) return;
				const catalog = getCatalog?.();
				const { nativeCallable, direct, directStart } = capturePermissions();
				permissions = Object.freeze({ nativeCallable: Object.freeze([...nativeCallable]), direct, directStart });
				for (const { id } of catalog?.summaries ?? []) {
					const entry = catalog?.lookup(id);
					if (!entry) continue;
					try {
						const select = () => selectCustomAgentModel(agentDir, entry, runtime, route, sourceRuntime);
						const selected = select();
						const target = selected.modelSource === "parent" ? parent : pin(runtime, selected.model);
						if (!target) continue;
						const snapshot = structuredClone(selected);
						destinations.set(id, (candidate) => target(candidate) && isDeepStrictEqual(snapshot, select()));
					} catch {
						// An unavailable override denies only this role, never falls back to the parent.
					}
				}
			} catch {
				return;
			}
			const token = Symbol();
			turn = token;
			closing = undefined;
			const committing = () => closing === token && owner === current && !signal?.aborted;
			const active = () => turn === token && owner === current && !signal?.aborted;
			let verified = false;
			const prepared = (actual: PhysicalModel, provider: Provider) => {
				verified = parent(actual, provider);
			};
			const allows = (id: string, candidate: PhysicalModel) =>
				parent(route.model) && destinations.get(id)?.(candidate) === true;
			const bind = (message: AssistantMessage) => {
				if (!verified || owner !== current || signal?.aborted) return;
				if (message.stopReason !== "toolUse" && message.stopReason !== "stop") return;
				const calls = callsOf(message);
				if (!calls.length || new Set(calls.map((call) => call.id)).size !== calls.length) return;
				owner.set(message, { route, permissions, allows, active, committing, calls: structuredClone(calls) });
			};
			return { prepared, bind };
		},
		session: {
			// Manual authority stays local to one foreground invocation, never in the SDK result map.
			manual(
				assistant: AssistantMessage,
				id: string,
				assignment: Readonly<{ agent: string; task: string; contextMode?: "selected" | "fork" }>,
				parent: CustomAgentRoute,
				nativeCallable: string[],
				active: () => boolean,
			) {
				const owner = current;
				const entry = getCatalog?.()?.lookup(assignment.agent);
				if (!owner || !entry) throw new Error("Custom agent unavailable");
				const route = structuredClone(parent);
				const selected = structuredClone(selectCustomAgentModel(agentDir, entry, runtime, route));
				const source = pin(runtime, route.model);
				const target = pin(runtime, selected.model);
				if (!source || !target) throw new Error("Custom agent provider unavailable");
				const permissions = Object.freeze({ nativeCallable: Object.freeze(nativeCallable), direct: true });
				const call: ToolCall = {
					type: "toolCall",
					id,
					name: "custom_agent",
					arguments: Object.freeze({ ...assignment }),
				};
				const allows = (agent: string, model: PhysicalModel) =>
					agent === entry.id &&
					source(route.model) &&
					target(model) &&
					isDeepStrictEqual(selected, selectCustomAgentModel(agentDir, entry, runtime, route));
				return (message: AssistantMessage, callId: string) => {
					if (message !== assistant || id !== callId || !isDeepStrictEqual(message.content, [call])) return;
					return {
						call,
						route,
						permissions,
						allows,
						active: () => owner === current && getCatalog?.()?.lookup(entry.id) === entry && active(),
						committing: () => false,
					};
				};
			},
			// Expire admission only. Route evidence and already admitted workers outlive the turn.
			closeTurn(message?: AssistantMessage) {
				// Stop new admissions before turn_end hooks. Only the closing batch can settle reservations.
				closing = message && current?.get(message)?.active() ? turn : undefined;
				turn = undefined;
			},
			rotate(enabled: boolean, catalog?: () => CustomAgentCatalog | undefined) {
				getCatalog = catalog;
				current = enabled ? new WeakMap() : undefined;
			},
			lookup(assistant: AssistantMessage, callId: string) {
				if (assistant.stopReason !== "toolUse" && assistant.stopReason !== "stop") return;
				const batch = current?.get(assistant);
				const call = batch?.calls.find((item) => item.id === callId);
				if (!batch || !call || !isDeepStrictEqual(callsOf(assistant), batch.calls)) return;
				return {
					...structuredClone({ route: batch.route, call }),
					active: batch.active,
					committing: batch.committing,
					permissions: batch.permissions,
					allows: batch.allows,
				};
			},
		},
	};
}

export type CustomIssuerSession = ReturnType<typeof createCustomIssuer>["session"];
