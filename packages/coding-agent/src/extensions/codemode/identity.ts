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
// Foreground-only inherited context needs source authorization without task token transport.
const inheritedSources = new WeakMap<object, (outerId: string, source: string) => void>();

export function bindInheritedSource(input: object, bind: (outerId: string, source: string) => void): void {
	inheritedSources.set(input, bind);
}

export function bindTaskTransport(input: object, transport: TaskTransport): void {
	transports.set(input, transport);
}

export function takeTaskTransport(input: object, outerId: string, source: string): TaskTransport | undefined {
	inheritedSources.get(input)?.(outerId, source);
	inheritedSources.delete(input);
	const transport = transports.get(input);
	transports.delete(input);
	return transport?.outerId === outerId ? transport : undefined;
}

export function registerCodemodeExecutor(execute: object): void {
	executors.add(execute);
}

export function isCodemodeExecutor(execute: object): boolean {
	return executors.has(execute);
}
