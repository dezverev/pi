// Registry wrapping can copy a definition. Only the native executor supports task export.
const executors = new WeakSet<object>();

export function registerCodemodeExecutor(execute: object): void {
	executors.add(execute);
}

export function isCodemodeExecutor(execute: object): boolean {
	return executors.has(execute);
}
