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
import type { ChildEnvironment, ChildModelResolutionFailure } from "./child.ts";
import {
	createImplementationTool,
	type ImplementationHandoff,
	ImplementationPreflightError,
} from "./implementation.ts";
import { createReadSubagentTool } from "./tools.ts";

const MAX_TEXT_CHARS = 16_000;
const MAX_IMPLEMENTATION_TEXT_CHARS = 44_000;
const MAX_DRAIN_MS = 5_000;
const MAX_PROGRESS_NOTIFICATIONS = 16;

export type ReadSubagentMcpScoutFactory = typeof createReadSubagentTool;
export type ReadSubagentMcpImplementationFactory = typeof createImplementationTool;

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
	implementationEnabled?: boolean;
	implementationRequested?: boolean;
	implementationFactory?: ReadSubagentMcpImplementationFactory;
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
	const implementationFactory = options.implementationFactory ?? createImplementationTool;
	const implementationEnabled = options.implementationEnabled ?? false;
	const implementationRequested = options.implementationRequested ?? implementationEnabled;
	const noUsage = () => {};
	const advertisedTool = factory(() => ({
		...options.environment,
		allowReadSubagent: false,
		appendUsage: noUsage,
	}));
	const inputSchema = scoutInputSchema(advertisedTool.parameters);
	const advertisedImplementationTool = implementationFactory(() => ({
		...options.environment,
		allowReadSubagent: options.enabled,
		appendUsage: noUsage,
	}));
	const implementationInputSchema = advertisedImplementationTool.parameters;
	const server = new Server({ name: "zzpi-subagents", version: VERSION }, { capabilities: { tools: {} } });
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
		tools: [
			...(options.enabled ? [{ name: "readsubagent", description: advertisedTool.description, inputSchema }] : []),
			...(implementationEnabled
				? [
						{
							name: "implementationsubagent",
							description: advertisedImplementationTool.description,
							inputSchema: implementationInputSchema,
						},
					]
				: []),
		],
	}));
	server.setRequestHandler(CallToolRequestSchema, (request, extra) => {
		const task = dispatchCall(
			request.params,
			extra,
			options,
			factory,
			implementationFactory,
			inputSchema,
			implementationInputSchema,
			implementationRequested,
			() => accepting,
		);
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

interface McpCallExtra {
	signal: AbortSignal;
	requestId: string | number;
	_meta?: { progressToken?: string | number };
	sendNotification(notification: {
		method: "notifications/progress";
		params: { progressToken: string | number; progress: number; message: string };
	}): Promise<void>;
}

function dispatchCall(
	request: { name: string; arguments?: Record<string, unknown>; _meta?: { progressToken?: string | number } },
	extra: McpCallExtra,
	options: ReadSubagentMcpOptions,
	factory: ReadSubagentMcpScoutFactory,
	implementationFactory: ReadSubagentMcpImplementationFactory,
	inputSchema: ReturnType<typeof scoutInputSchema>,
	implementationInputSchema: ReturnType<ReadSubagentMcpImplementationFactory>["parameters"],
	implementationRequested: boolean,
	isAccepting: () => boolean,
): Promise<CallToolResult> {
	if (request.name === "readsubagent")
		return handleReadCall(request, extra, options, factory, inputSchema, isAccepting);
	if (request.name === "implementationsubagent")
		return handleImplementationCall(
			request,
			extra,
			options,
			implementationFactory,
			implementationInputSchema,
			implementationRequested,
			isAccepting,
		);
	return Promise.resolve(unavailable("The requested MCP tool is unavailable.", "failed"));
}

async function handleReadCall(
	request: { name: string; arguments?: Record<string, unknown>; _meta?: { progressToken?: string | number } },
	extra: McpCallExtra,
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
		allowReadSubagent: false,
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
				: executionFailureReport("readsubagent", "scout", status, details.modelResolutionFailure);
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

async function handleImplementationCall(
	request: { name: string; arguments?: Record<string, unknown>; _meta?: { progressToken?: string | number } },
	extra: McpCallExtra,
	options: ReadSubagentMcpOptions,
	factory: ReadSubagentMcpImplementationFactory,
	inputSchema: ReturnType<ReadSubagentMcpImplementationFactory>["parameters"],
	implementationRequested: boolean,
	isAccepting: () => boolean,
): Promise<CallToolResult> {
	const startedAt = performance.now();
	if (!(options.implementationEnabled ?? false)) {
		const report = implementationRequested
			? "implementationsubagent is disabled by Pi settings."
			: "implementationsubagent is not enabled for this MCP server; pass --implementation at launch.";
		return implementationResponse(report, "disabled", 0, []);
	}
	if (!isAccepting() || extra.signal.aborted)
		return implementationResponse("implementationsubagent is shutting down.", "aborted", 0, []);
	const args = request.arguments ?? {};
	if (!Value.Check(inputSchema, args))
		return implementationResponse(
			"implementationsubagent was not run because its arguments are invalid.",
			"invalid",
			0,
			[],
		);

	const records: UsageRecord[] = [];
	const tool = factory(() => ({
		...options.environment,
		allowReadSubagent: options.enabled,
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
				params: { progressToken, progress, message: "Implementation subagent is working." },
			})
			.catch(() => {
				// A later server/transport close owns endpoint failure reporting.
			});
	};

	try {
		const result = await tool.execute(String(extra.requestId), args, extra.signal, onUpdate, undefined!);
		const handoff = result.structuredContent as ImplementationHandoff;
		const executionStatus = handoff.executionStatus;
		const durationMs = result.details.durationMs ?? performance.now() - startedAt;
		if (executionStatus === "completed") {
			const fullReport = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
			const report = capImplementationReport(fullReport);
			return implementationResponse(
				report,
				handoff.handoffAccepted ? "completed" : "blocked",
				durationMs,
				records,
				handoff,
				result.details.model,
				result.isError === true,
			);
		}
		const { documentError: _documentError, ledgerError: _ledgerError, ...safeHandoff } = handoff;
		return implementationResponse(
			executionFailureReport(
				"implementationsubagent",
				"implementation",
				executionStatus,
				result.details.modelResolutionFailure,
			),
			executionStatus,
			durationMs,
			records,
			safeHandoff,
			result.details.model,
			true,
		);
	} catch (error) {
		if (error instanceof ImplementationPreflightError) {
			return implementationResponse(error.message, error.reason, performance.now() - startedAt, []);
		}
		return implementationResponse(
			"implementationsubagent failed while using Pi's local implementation profile and sessions.",
			"failed",
			performance.now() - startedAt,
			records,
		);
	}
}

function executionFailureReport(
	role: "readsubagent" | "implementationsubagent",
	profile: "scout" | "implementation",
	status: string,
	failure?: ChildModelResolutionFailure,
): string {
	const neutral = `${role} ${status} while using Pi's local ${profile} profile and sessions.`;
	if (status !== "failed") return neutral;
	switch (failure) {
		case "invalid-project-model":
			return `${role} failed because its project model configuration is invalid. Repair .zzpi/subagents/${role}.json or run /${role} model default.`;
		case "unavailable-project-model":
			return `${role} failed because its configured project model is unavailable. Update the project choice with /${role} model or run /${role} model default.`;
		case "unavailable-global-model":
			return `${role} failed because its configured global model is unavailable. Update or reset /${role} globalmodel.`;
		case "no-available-model":
			return `${role} failed because no model is available. Configure an available model with /${role} globalmodel.`;
		default:
			return neutral;
	}
}

function capImplementationReport(text: string): string {
	if (text.length <= MAX_IMPLEMENTATION_TEXT_CHARS) return text;
	const footerIndex = text.lastIndexOf("\n\n## Handoff verification\n");
	if (footerIndex === -1) return text.slice(0, MAX_IMPLEMENTATION_TEXT_CHARS);
	const footer = text.slice(footerIndex);
	if (footer.length >= MAX_IMPLEMENTATION_TEXT_CHARS) return footer.slice(0, MAX_IMPLEMENTATION_TEXT_CHARS);
	return `${text.slice(0, MAX_IMPLEMENTATION_TEXT_CHARS - footer.length)}${footer}`;
}

function implementationResponse(
	report: string,
	status: string,
	durationMs: number,
	records: readonly UsageRecord[],
	handoff?: Omit<ImplementationHandoff, "documentError" | "ledgerError"> | ImplementationHandoff,
	model?: string,
	isError = true,
): CallToolResult {
	return {
		content: [{ type: "text", text: report }],
		structuredContent: {
			report,
			status,
			...(model ? { model } : {}),
			durationMs,
			usage: usageReceipt(records),
			...(handoff ? { handoff } : {}),
		},
		...(isError ? { isError: true } : {}),
	};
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
