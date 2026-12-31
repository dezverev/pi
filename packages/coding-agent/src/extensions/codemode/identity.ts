import type { AgentToolCallOutcome } from "@earendil-works/pi-agent-core";
import type { TextContent } from "@earendil-works/pi-ai";

// Registry wrapping can copy a definition. Only the native executor supports task export.
const executors = new WeakSet<object>();

interface TaskTransport {
	outerId: string;
	bindSource(source: string): void;
	read(callId: string): unknown;
	exportToken(value: string, budget: number): { type: "text"; text: string } | undefined;
}

// Validated arguments are unique to the invocation; never index by a model-provided ID alone.
const transports = new WeakMap<object, TaskTransport>();
// Foreground calls need source authorization independently of task token transport.
type SourceBinding = (outerId: string, source: string, execution: object) => (() => boolean) | undefined;
const inheritedSources = new WeakMap<object, SourceBinding>();

// #23: only the original native script can offer its actual nested result for forwarding.
type ForwardImplementation = (
	outcome: AgentToolCallOutcome,
	value: unknown,
	header: string,
	budget: number,
) => TextContent[] | undefined;
const implementations = new WeakMap<object, { outerId: string; source: unknown; forward: ForwardImplementation }>();

export function bindImplementationReturn(
	input: object,
	outerId: string,
	source: unknown,
	forward: ForwardImplementation,
) {
	implementations.set(input, { outerId, source, forward });
}

export function bindInheritedSource(input: object, bind: SourceBinding): void {
	inheritedSources.set(input, bind);
}

export function bindTaskTransport(input: object, transport: TaskTransport): void {
	transports.set(input, transport);
}

// A caller ID alone cannot distinguish a sandbox call from an extension using ctx.executeTool.
const scriptInputs = new WeakMap<object, object>();

export function takeTaskTransport(input: object, outerId: string, source: string) {
	const implementation = implementations.get(input);
	implementations.delete(input);
	const bind = inheritedSources.get(input);
	inheritedSources.delete(input);
	const transport = transports.get(input);
	transports.delete(input);
	// Never key execution authority by the hook-visible input, which a handler could retain.
	const execution = {};
	const catalogCurrent = bind?.(outerId, source, execution);
	return {
		catalogCurrent,
		forwardImplementation:
			implementation?.outerId === outerId && implementation.source === source ? implementation.forward : undefined,
		transport: transport?.outerId === outerId ? transport : undefined,
		bindScriptInput(args: object) {
			if (bind) scriptInputs.set(args, execution);
		},
	};
}

export function takeScriptInput(args: object): object | undefined {
	const script = scriptInputs.get(args);
	scriptInputs.delete(args);
	return script;
}

export function registerCodemodeExecutor(execute: object): void {
	executors.add(execute);
}

export function isCodemodeExecutor(execute: object): boolean {
	return executors.has(execute);
}
