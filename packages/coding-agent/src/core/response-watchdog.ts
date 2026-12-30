import { createHash } from "node:crypto";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	type AssistantMessageEvent,
	createAssistantMessageEventStream,
} from "@earendil-works/pi-ai";
import { ProviderProgress } from "./provider-progress.ts";

const waitMs = 180_000;
const idleMs = 600_000;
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

export function isDiscardedIdleResponse(message: AssistantMessage): boolean {
	return (
		message.stopReason === "error" &&
		message.content.length === 0 &&
		stopped.get(message)?.reason === "no_response_progress"
	);
}

export function describeResponseStop(stop: ResponseStop): string {
	const reason =
		stop.reason === "repetitive_tool_arguments" ? "repetitive tool arguments" : "no model progress for 10 minutes";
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
	private lastChunk?: string;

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
		if (periodic >= repetitionLimit) return "repeat";
		// A newline between repeated lines is not new content and must not erase the fingerprint.
		if (!progress || periodic >= delta.length * 2 || !/\S/.test(delta)) return "idle";
		// The short-period window cannot recognize a repeated chunk longer than the window itself.
		const chunk = delta.length > maxPeriod ? createHash("sha256").update(delta).digest("hex") : undefined;
		const duplicate = chunk !== undefined && chunk === this.lastChunk;
		this.lastChunk = chunk;
		return duplicate ? "idle" : "progress";
	}
}

/** Bound one generation, never the agent turn, tools, or the next request. */
export function watchModelResponse(
	model: Parameters<StreamFn>[0],
	parent: AbortSignal | undefined,
	start: (signal: AbortSignal, observeProviderEvent: (data: unknown) => void) => ReturnType<StreamFn>,
	onStop?: (stop: ResponseStop) => void,
	onWaiting?: (waiting: boolean) => void,
) {
	const output = createAssistantMessageEventStream();
	const controller = new AbortController();
	const timestamp = Date.now();
	const started = performance.now();
	const blocks = new Map<number, Progress>();
	const completed = new Set<number>();
	let provider: ProviderProgress | undefined = new ProviderProgress();
	const grace = new Map<number, { deadline: number; timer: ReturnType<typeof setTimeout> }>();
	let lastProgress = started;
	let partial: AssistantMessage | undefined;
	let finished = false;
	let waiting = false;
	let timer = setTimeout(checkIdle, waitMs);

	function setWaiting(value: boolean) {
		if (waiting === value) return;
		waiting = value;
		try {
			onWaiting?.(value);
		} catch {
			// A failed status observer must not interrupt the request or disable the deadline.
		}
	}

	function progress() {
		lastProgress = performance.now();
		// During normal streaming the current timer can wake early and check the remaining time.
		// After a notice it targets the hard deadline instead, so re-arm the earlier soft check.
		if (waiting) {
			clearTimeout(timer);
			timer = setTimeout(checkIdle, waitMs);
			setWaiting(false);
		}
	}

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
		completed.clear();
		provider = undefined;
		setWaiting(false);
	}

	// Buffered events can keep the microtask queue busy past a timer's deadline.
	function active(): boolean {
		if (finished || parent?.aborted) return false;
		const now = performance.now();
		if (now - lastProgress >= idleMs) {
			interrupt("no_response_progress");
			return false;
		}
		for (const { deadline } of grace.values()) {
			if (now >= deadline) {
				interrupt("repetitive_tool_arguments");
				return false;
			}
		}
		if (now - lastProgress >= waitMs) setWaiting(true);
		return !finished && !parent?.aborted;
	}

	function checkIdle() {
		if (!active()) return;
		const remaining = (waiting ? idleMs : waitMs) - (performance.now() - lastProgress);
		clearTimeout(timer);
		timer = setTimeout(checkIdle, Math.ceil(remaining));
	}

	function observeProviderEvent(data: unknown) {
		if (active() && provider?.observe(data)) progress();
	}

	function cancel() {
		// Give cooperative providers a bounded chance to return final usage on cancellation.
		// Never forward another tool call or wait indefinitely for an abort acknowledgment.
		controller.abort(parent?.reason);
		clearTimers();
		timer = setTimeout(() => interrupt(), 250);
		setWaiting(false);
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
		const thinking = partial.content[index]?.type === "thinking";
		if (event.type === "thinking_start" && thinking && !blocks.has(index) && !completed.has(index)) {
			blocks.set(index, new Progress());
			progress();
			return;
		}
		if (event.type === "toolcall_end" || event.type === "text_end" || event.type === "thinking_end") {
			clearGrace(index);
			blocks.delete(index);
			if (!completed.has(index) && (event.type === "toolcall_end" || (event.type === "thinking_end" && thinking))) {
				completed.add(index);
				progress();
			}
			return;
		}
		if (!("delta" in event) || !event.delta) return;
		const block = blocks.get(index) ?? new Progress();
		blocks.set(index, block);
		const call = partial.content[index];
		const edit = call?.type === "toolCall" && (call.name === "edit" || call.name === "write");
		const result = block.append(event.delta, event.type === "toolcall_delta" && !edit);
		if (result === "progress") {
			clearGrace(index);
			if (!completed.has(index)) progress();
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
		const source = await start(controller.signal, observeProviderEvent);
		if (finished) return;
		for await (const event of source) {
			if (finished) return;
			if (parent?.aborted) {
				partial = event.type === "error" ? event.error : event.type === "done" ? event.message : event.partial;
				return interrupt();
			}
			if (!active()) return;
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
		if (!active()) return;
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
