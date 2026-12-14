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

export function bindInheritedSource(input: object, bind: SourceBinding): void {
	inheritedSources.set(input, bind);
}

export function bindTaskTransport(input: object, transport: TaskTransport): void {
	transports.set(input, transport);
}

// A caller ID alone cannot distinguish a sandbox call from an extension using ctx.executeTool.
const scriptInputs = new WeakMap<object, object>();

export function takeTaskTransport(input: object, outerId: string, source: string) {
	const bind = inheritedSources.get(input);
	inheritedSources.delete(input);
	const transport = transports.get(input);
	transports.delete(input);
	// Never key execution authority by the hook-visible input, which a handler could retain.
	const execution = {};
	const catalogCurrent = bind?.(outerId, source, execution);
	return {
		catalogCurrent,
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
