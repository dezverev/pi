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
// Foreground-only forks need source authorization without enabling task token transport.
const forkSources = new WeakMap<object, (outerId: string, source: string) => void>();

export function bindForkSource(input: object, bind: (outerId: string, source: string) => void): void {
	forkSources.set(input, bind);
}

export function bindTaskTransport(input: object, transport: TaskTransport): void {
	transports.set(input, transport);
}

export function takeTaskTransport(input: object, outerId: string, source: string): TaskTransport | undefined {
	forkSources.get(input)?.(outerId, source);
	forkSources.delete(input);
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
