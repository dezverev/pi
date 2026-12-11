import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { Readable, Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	CallToolRequestSchema,
	type CallToolResult,
	type JSONRPCMessage,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { VERSION } from "../../config.ts";
import type { UsageRecord } from "../extensions/index.ts";
import { combineUsage } from "../usage-totals.ts";
import type { ChildEnvironment } from "./child.ts";
import { createReadSubagentTool } from "./tools.ts";

const MAX_TEXT_CHARS = 16_000;
const MAX_DRAIN_MS = 5_000;
const MAX_PROGRESS_NOTIFICATIONS = 16;

export type ReadSubagentMcpScoutFactory = typeof createReadSubagentTool;

export type ReadSubagentMcpExit =
	| { status: "clean" }
	| { status: "failed"; reason: "startup-failed" | "transport-failed" | "drain-timeout" };

export interface ReadSubagentMcpOptions {
	enabled: boolean;
	environment: Omit<ChildEnvironment, "appendUsage">;
	stdin: Readable;
	stdout: Writable;
	shutdownSignal?: AbortSignal;
	scoutFactory?: ReadSubagentMcpScoutFactory;
	/** Capped at five seconds; intended only to shorten deterministic cleanup tests. */
	drainTimeoutMs?: number;
}

export interface ReadSubagentMcpServer {
	readonly closed: Promise<ReadSubagentMcpExit>;
	close(): Promise<ReadSubagentMcpExit>;
}

function scoutInputSchema(parameters: ReturnType<ReadSubagentMcpScoutFactory>["parameters"]) {
	return Type.Omit(parameters, ["cwd"], { additionalProperties: false });
}

type FailureReason = Exclude<ReadSubagentMcpExit, { status: "clean" }>["reason"];

/** Start the isolated stdio endpoint for Pi's shared native readsubagent definition. */
export async function startReadSubagentMcpServer(options: ReadSubagentMcpOptions): Promise<ReadSubagentMcpServer> {
	const { stdin, stdout } = options;
	const factory = options.scoutFactory ?? createReadSubagentTool;
	const noUsage = () => {};
	const advertisedTool = factory(() => ({ ...options.environment, appendUsage: noUsage }));
	const inputSchema = scoutInputSchema(advertisedTool.parameters);
	const server = new Server({ name: "zzpi-readsubagent", version: VERSION }, { capabilities: { tools: {} } });
	const transport = new ScoutStdioTransport(stdin, stdout);
	const active = new Set<Promise<CallToolResult>>();
	const drainTimeoutMs = Math.min(MAX_DRAIN_MS, Math.max(0, options.drainTimeoutMs ?? MAX_DRAIN_MS));
	let accepting = true;
	let failureReason: FailureReason | undefined;
	let shutdownPromise: Promise<ReadSubagentMcpExit> | undefined;
	let settleClosed: (exit: ReadSubagentMcpExit) => void = () => {};
	const closed = new Promise<ReadSubagentMcpExit>((resolve) => {
		settleClosed = resolve;
	});

	const removeStreamListeners = () => {
		stdin.off("end", onInputEnd);
		stdin.off("close", onInputEnd);
		stdin.off("error", onInputError);
		stdout.off("close", onOutputClose);
		stdout.off("error", onOutputError);
		options.shutdownSignal?.removeEventListener("abort", onShutdownSignal);
	};
	const shutdown = (failure?: FailureReason): Promise<ReadSubagentMcpExit> => {
		if (failure) failureReason ??= failure;
		if (shutdownPromise) return shutdownPromise;
		accepting = false;
		shutdownPromise = Promise.resolve().then(async () => {
			try {
				await server.close();
			} catch {
				failureReason ??= "transport-failed";
			}
			const outputFinished = finished(stdout, { readable: false, cleanup: true }).catch(() => {});
			stdout.end();
			if (!(await waitForSettled([...active, outputFinished], drainTimeoutMs))) failureReason = "drain-timeout";
			removeStreamListeners();
			const exit: ReadSubagentMcpExit = failureReason
				? { status: "failed", reason: failureReason }
				: { status: "clean" };
			settleClosed(exit);
			return exit;
		});
		return shutdownPromise;
	};
	const requestFailure = () => {
		void shutdown("transport-failed");
	};
	function onInputEnd() {
		void shutdown();
	}
	function onInputError() {
		requestFailure();
	}
	function onOutputClose() {
		void shutdown();
	}
	function onOutputError() {
		requestFailure();
	}
	function onShutdownSignal() {
		void shutdown();
	}

	stdin.on("end", onInputEnd);
	stdin.on("close", onInputEnd);
	stdin.on("error", onInputError);
	stdout.on("close", onOutputClose);
	stdout.on("error", onOutputError);
	options.shutdownSignal?.addEventListener("abort", onShutdownSignal, { once: true });
	server.onerror = requestFailure;
	server.onclose = () => {
		void shutdown();
	};
	server.setRequestHandler(ListToolsRequestSchema, () => ({
		tools: options.enabled
			? [
					{
						name: "readsubagent",
						description: advertisedTool.description,
						inputSchema,
					},
				]
			: [],
	}));
	server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
		const task = handleCall(request.params, extra, options, factory, inputSchema, () => accepting);
		active.add(task);
		void task.then(
			() => active.delete(task),
			() => active.delete(task),
		);
		return task;
	});

	try {
		await server.connect(transport);
		if (options.shutdownSignal?.aborted) void shutdown();
	} catch {
		await shutdown("startup-failed");
	}

	return {
		closed,
		close: () => shutdown(),
	};
}

// SDK 1.32.2 ignores cancellation for falsy request IDs. Keep valid zero/empty IDs on the wire
// while giving the SDK nonempty IDs for matching cancellation and suppressing cancelled replies.
class ScoutStdioTransport extends StdioServerTransport {
	private readonly zeroId = randomUUID();
	private readonly emptyId = randomUUID();

	override async start(): Promise<void> {
		const receive = this.onmessage;
		this.onmessage = (message) => {
			if ("method" in message && "id" in message && (message.id === 0 || message.id === "")) {
				receive?.({ ...message, id: message.id === 0 ? this.zeroId : this.emptyId });
			} else if ("method" in message && message.method === "notifications/cancelled") {
				const id = message.params?.requestId;
				receive?.(
					id === 0 || id === ""
						? { ...message, params: { ...message.params, requestId: id === 0 ? this.zeroId : this.emptyId } }
						: message,
				);
			} else {
				receive?.(message);
			}
		};
		await super.start();
	}

	override send(message: JSONRPCMessage): Promise<void> {
		if ("id" in message && (message.id === this.zeroId || message.id === this.emptyId)) {
			return super.send({ ...message, id: message.id === this.zeroId ? 0 : "" });
		}
		return super.send(message);
	}
}

async function handleCall(
	request: { name: string; arguments?: Record<string, unknown>; _meta?: { progressToken?: string | number } },
	extra: {
		signal: AbortSignal;
		requestId: string | number;
		_meta?: { progressToken?: string | number };
		sendNotification(notification: {
			method: "notifications/progress";
			params: { progressToken: string | number; progress: number; message: string };
		}): Promise<void>;
	},
	options: ReadSubagentMcpOptions,
	factory: ReadSubagentMcpScoutFactory,
	inputSchema: ReturnType<typeof scoutInputSchema>,
	isAccepting: () => boolean,
): Promise<CallToolResult> {
	const startedAt = performance.now();
	if (request.name !== "readsubagent") return unavailable("The requested MCP tool is unavailable.", "failed");
	if (!options.enabled) return unavailable("readsubagent is disabled by Pi settings.", "disabled");
	if (!isAccepting() || extra.signal.aborted) return unavailable("readsubagent is shutting down.", "aborted");
	const args = request.arguments ?? {};
	if (!Value.Check(inputSchema, args))
		return unavailable("readsubagent was not run because its arguments are invalid.", "invalid");

	const records: UsageRecord[] = [];
	const tool = factory(() => ({
		...options.environment,
		appendUsage: (record) => records.push(record),
	}));
	let progress = 0;
	const progressToken = request._meta?.progressToken ?? extra._meta?.progressToken;
	const onUpdate = () => {
		if (
			progressToken === undefined ||
			progress >= MAX_PROGRESS_NOTIFICATIONS ||
			!isAccepting() ||
			extra.signal.aborted
		)
			return;
		progress++;
		void extra
			.sendNotification({
				method: "notifications/progress",
				params: {
					progressToken,
					progress,
					message: "Read subagent is working.",
				},
			})
			.catch(() => {
				// A later server/transport close owns endpoint failure reporting.
			});
	};

	try {
		const result = await tool.execute(String(extra.requestId), args, extra.signal, onUpdate);
		const details = result.details;
		const status =
			details.status === "running" || (details.status === "completed" && result.isError) ? "failed" : details.status;
		const report =
			status === "completed"
				? result.content
						.map((part) => (part.type === "text" ? part.text : ""))
						.join("\n")
						.slice(0, MAX_TEXT_CHARS)
				: `readsubagent ${status} while using Pi's local scout profile and sessions.`;
		return scoutResponse(report, status, details.durationMs ?? performance.now() - startedAt, records, details.model);
	} catch {
		return scoutResponse(
			"readsubagent failed while using Pi's local scout profile and sessions.",
			"failed",
			performance.now() - startedAt,
			records,
		);
	}
}

function unavailable(text: string, status: string): CallToolResult {
	return scoutResponse(text, status, 0, []);
}

function scoutResponse(
	report: string,
	status: string,
	durationMs: number,
	records: readonly UsageRecord[],
	model?: string,
): CallToolResult {
	return {
		content: [{ type: "text", text: report }],
		// Some MCP hosts prefer structuredContent and omit the text blocks from their model's context.
		structuredContent: { report, status, ...(model ? { model } : {}), durationMs, usage: usageReceipt(records) },
		...(status !== "completed" ? { isError: true } : {}),
	};
}

function usageReceipt(records: readonly UsageRecord[]) {
	const grouped = new Map<string, { provider: string; model: string; usage: UsageRecord["usage"] }>();
	for (const record of records) {
		const key = JSON.stringify([record.provider, record.model]);
		const previous = grouped.get(key);
		if (previous) previous.usage = combineUsage(previous.usage, record.usage);
		else grouped.set(key, { provider: record.provider, model: record.model, usage: record.usage });
	}
	return [...grouped.values()].map(({ provider, model, usage }) => ({
		provider,
		model,
		input: usage.input,
		output: usage.output,
		cacheRead: usage.cacheRead,
		cacheWrite: usage.cacheWrite,
		totalTokens: usage.totalTokens,
		cost: usage.cost.total,
	}));
}

function waitForSettled(tasks: readonly Promise<unknown>[], timeoutMs: number): Promise<boolean> {
	return new Promise((resolve) => {
		let finished = false;
		const timer = setTimeout(() => {
			if (finished) return;
			finished = true;
			resolve(false);
		}, timeoutMs);
		void Promise.allSettled(tasks).then(() => {
			if (finished) return;
			finished = true;
			clearTimeout(timer);
			resolve(true);
		});
	});
}
