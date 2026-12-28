import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";

const idleMs = 180_000;
const maxPeriod = 16;
const repetitionLimit = 4096;
const editGraceMs = 500;
const stopped = new WeakMap<AssistantMessage, ResponseStop>();

export interface ResponseStop {
	reason: "repetitive_tool_arguments" | "no_response_progress";
	elapsedMs: number;
}

export function responseStopFor(message: AssistantMessage): ResponseStop | undefined {
	return stopped.get(message);
}

export function describeResponseStop(stop: ResponseStop): string {
	const reason =
		stop.reason === "repetitive_tool_arguments" ? "repetitive tool arguments" : "no model progress for 3 minutes";
	return `Model response stopped after ${stop.elapsedMs}ms: ${reason}. No tools from this response ran.`;
}

export function managedStopGuidance(
	role: string,
	fallback = "Review earlier work before retrying in a new prompt.",
): string {
	return role === "implementationsubagent"
		? "After cleanup and delivery, review the report, diff and ledger. Under existing authority, correct the assignment this turn without retry metadata."
		: fallback;
}

/** Match short periods without retaining or rescanning the growing argument. */
class Progress {
	private readonly window = new Uint16Array(maxPeriod);
	private readonly matches = new Uint32Array(maxPeriod + 1);
	private position = 0;

	append(delta: string, stopAtLimit = false): "repeat" | "progress" | "idle" {
		let progress = false;
		let periodic = 0;
		for (let i = 0; i < delta.length; i++) {
			const code = delta.charCodeAt(i);
			periodic = 0;
			for (let period = 1; period <= Math.min(this.position, maxPeriod); period++) {
				if (this.window[(this.position - period) % maxPeriod] === code) {
					const matches = ++this.matches[period];
					if (matches >= period) periodic = Math.max(periodic, matches + period);
				} else this.matches[period] = 0;
			}
			if (stopAtLimit && periodic >= repetitionLimit) return "repeat";
			if (!periodic && code > 32) progress = true;
			this.window[this.position++ % maxPeriod] = code;
		}
		// A whole repeated chunk is not progress, even at one chunk per minute.
		if (periodic >= repetitionLimit) return "repeat";
		return progress && periodic < delta.length * 2 ? "progress" : "idle";
	}
}

/** Bound one generation, never the agent turn, tools, or the next request. */
export function watchModelResponse(
	model: Parameters<StreamFn>[0],
	parent: AbortSignal | undefined,
	start: (signal: AbortSignal) => ReturnType<StreamFn>,
	onStop?: (stop: ResponseStop) => void,
) {
	const output = createAssistantMessageEventStream();
	const controller = new AbortController();
	const timestamp = Date.now();
	const started = performance.now();
	const blocks = new Map<number, Progress>();
	const grace = new Map<number, { deadline: number; timer: ReturnType<typeof setTimeout> }>();
	let lastProgress = started;
	let partial: AssistantMessage | undefined;
	let finished = false;
	let timer = setTimeout(checkIdle, idleMs);

	function clearGrace(index: number) {
		clearTimeout(grace.get(index)?.timer);
		grace.delete(index);
	}

	function clearTimers() {
		clearTimeout(timer);
		for (const index of grace.keys()) clearGrace(index);
	}

	function finish() {
		finished = true;
		parent?.removeEventListener("abort", cancel);
		clearTimers();
		blocks.clear();
	}

	function checkIdle() {
		const remaining = idleMs - (performance.now() - lastProgress);
		if (remaining > 0) timer = setTimeout(checkIdle, remaining);
		else interrupt("no_response_progress");
	}

	function cancel() {
		// Give cooperative providers a bounded chance to return final usage on cancellation.
		// Never forward another tool call or wait indefinitely for an abort acknowledgment.
		controller.abort(parent?.reason);
		clearTimers();
		timer = setTimeout(() => interrupt(), 250);
	}

	function interrupt(reason?: ResponseStop["reason"], failure?: string) {
		if (finished) return;
		finish();
		const elapsedMs = Math.round(performance.now() - started);
		const stop = reason && { reason, elapsedMs };
		const stopReason = stop || failure !== undefined ? "error" : "aborted";
		// Settle even when the provider ignores abort. No calls from this batch enter history.
		const error: AssistantMessage = {
			role: "assistant",
			api: partial?.api ?? model.api,
			provider: partial?.provider ?? model.provider,
			model: partial?.model ?? model.id,
			responseModel: partial?.responseModel,
			responseId: partial?.responseId,
			timestamp,
			durationMs: elapsedMs,
			content: [],
			usage: partial
				? structuredClone(partial.usage)
				: {
						input: 0,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 0,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
			stopReason,
			errorMessage: stop
				? `${describeResponseStop(stop)} Review earlier work before retrying in a new prompt.`
				: (failure ?? "Request was aborted"),
		};
		if (stop) stopped.set(error, stop);
		output.push({ type: "error", reason: stopReason, error });
		output.end();
		controller.abort(parent?.reason);
		if (stop) onStop?.(stop);
	}

	function observe(event: AssistantMessageEvent) {
		if (event.type === "done" || event.type === "error") return finish();
		partial = event.partial;
		if (event.type === "start") return;
		const index = event.contentIndex;
		if (event.type === "toolcall_end" || event.type === "text_end" || event.type === "thinking_end") {
			clearGrace(index);
			blocks.delete(index);
			if (event.type === "toolcall_end") lastProgress = performance.now();
			return;
		}
		if (!("delta" in event) || !event.delta) return;
		const block = blocks.get(index) ?? new Progress();
		blocks.set(index, block);
		const call = partial.content[index];
		const edit = call?.type === "toolCall" && (call.name === "edit" || call.name === "write");
		const result = block.append(event.delta, event.type === "toolcall_delta" && !edit);
		if (result === "progress") {
			lastProgress = performance.now();
			clearGrace(index);
		} else if (event.type === "toolcall_delta" && result === "repeat") {
			// An edit may contain a large repeated fixture. Allow a burst to finish or resume
			// useful output, but don't extend the grace period with further repetition.
			if (!edit) return interrupt("repetitive_tool_arguments");
			if (!grace.has(index))
				grace.set(index, {
					deadline: performance.now() + editGraceMs,
					timer: setTimeout(() => interrupt("repetitive_tool_arguments"), editGraceMs),
				});
		}
	}

	async function forward() {
		const source = await start(controller.signal);
		if (finished) return;
		for await (const event of source) {
			if (finished) return;
			if (parent?.aborted) {
				partial = event.type === "error" ? event.error : event.type === "done" ? event.message : event.partial;
				return interrupt();
			}
			// A buffered stream can keep the microtask queue busy past a timer's deadline.
			const now = performance.now();
			if (now - lastProgress >= idleMs) return interrupt("no_response_progress");
			for (const { deadline } of grace.values()) {
				if (now >= deadline) return interrupt("repetitive_tool_arguments");
			}
			// OpenAI Responses may supply initial or replacement arguments outside the deltas.
			// Recheck the authoritative command once, without double-counting a live partial.
			if (event.type === "toolcall_end") {
				const command = event.toolCall.arguments.command;
				if (
					typeof command === "string" &&
					command.length >= repetitionLimit &&
					new Progress().append(command, true) === "repeat"
				)
					return interrupt("repetitive_tool_arguments");
			}
			observe(event);
			if (controller.signal.aborted) return;
			output.push(event);
			if (finished) return;
		}
		const message = await source.result();
		if (finished) return;
		if (parent?.aborted) {
			partial = message;
			return interrupt();
		}
		finish();
		output.end(message);
	}

	if (parent?.aborted) interrupt();
	else {
		parent?.addEventListener("abort", cancel, { once: true });
		void forward().catch((error: unknown) =>
			interrupt(undefined, parent?.aborted ? undefined : error instanceof Error ? error.message : String(error)),
		);
	}
	return output;
}
