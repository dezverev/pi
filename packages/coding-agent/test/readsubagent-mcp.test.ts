import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { fauxAssistantMessage, fauxToolCall, type TranscriptContext } from "@earendil-works/pi-ai";
import { registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { type CallToolResult, McpClient, PipeTransport } from "@earendil-works/pi-mcp";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { UsageRecord } from "../src/core/extensions/index.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import type { ChildEnvironment } from "../src/core/subagents/child.ts";
import {
	createImplementationTool,
	type ImplementationHandoff,
	ImplementationPreflightError,
	reserveImplementation,
} from "../src/core/subagents/implementation.ts";
import { IMPLEMENTATION_DOC_ROOT } from "../src/core/subagents/implementation-docs.ts";
import { writeProjectSubagentModel } from "../src/core/subagents/project-model.ts";
import * as mcpServerModule from "../src/core/subagents/readsubagent-mcp.ts";
import {
	type ReadSubagentMcpImplementationFactory,
	type ReadSubagentMcpOptions,
	type ReadSubagentMcpScoutFactory,
	type ReadSubagentMcpServer,
	startReadSubagentMcpServer,
} from "../src/core/subagents/readsubagent-mcp.ts";
import { runSubagentsMcpCommand } from "../src/core/subagents/readsubagent-mcp-command.ts";
import { RustSymbols } from "../src/core/subagents/rust-symbols.ts";
import { SubagentTaskManager, type TaskContext } from "../src/core/subagents/task-manager.ts";
import { createReadSubagentTool } from "../src/core/subagents/tools.ts";
import { wrapToolDefinition } from "../src/core/tools/tool-definition-wrapper.ts";

const environment: Omit<ChildEnvironment, "appendUsage"> = {
	allowReadSubagent: true,
	rustSymbols: new RustSymbols("/test/workspace", "/test/agent", () => false),
	agentDir: "/test/agent",
	cwd: "/test/workspace",
	persist: false,
	blockImages: true,
};

interface Harness {
	client: McpClient;
	server: ReadSubagentMcpServer;
	stdin: PassThrough;
	stdout: PassThrough;
}

const harnesses: Harness[] = [];
const temporaryDirectories: string[] = [];

afterEach(async () => {
	await Promise.all(
		harnesses.splice(0).map(async ({ client, server }) => {
			await client.close().catch(() => {});
			await server.closed.catch(() => {});
		}),
	);
	for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
	vi.restoreAllMocks();
});

async function launch(
	overrides: Partial<
		Pick<
			ReadSubagentMcpOptions,
			| "enabled"
			| "environment"
			| "scoutFactory"
			| "implementationEnabled"
			| "implementationRequested"
			| "implementationFactory"
			| "shutdownSignal"
			| "drainTimeoutMs"
		>
	> = {},
): Promise<Harness> {
	const stdin = new PassThrough();
	const stdout = new PassThrough();
	const server = await startReadSubagentMcpServer({
		enabled: true,
		environment,
		stdin,
		stdout,
		...overrides,
	});
	const client = new McpClient({ name: "readsubagent-test", version: "1.0.0" });
	await client.connect(
		new PipeTransport({
			closeTimeoutMs: 100,
			open: async ({ onStdout }) => {
				stdout.on("data", onStdout);
				return {
					write: (data) => stdin.write(data),
					closeStdin: () => stdin.end(),
					close: () => stdin.destroy(),
					exited: server.closed.then(() => undefined),
				};
			},
		}),
	);
	const harness = { client, server, stdin, stdout };
	harnesses.push(harness);
	return harness;
}

type ScoutExecute = ReturnType<ReadSubagentMcpScoutFactory>["execute"];
type ScoutResult = Awaited<ReturnType<ScoutExecute>>;

function factory(execute: ScoutExecute): ReadSubagentMcpScoutFactory {
	return (getEnvironment) => ({ ...createReadSubagentTool(getEnvironment), execute });
}

function result(
	text: string,
	details: ScoutResult["details"] = { status: "completed", model: "fixture/model", durationMs: 12 },
	isError = false,
): ScoutResult {
	return { content: [{ type: "text", text }], details, isError };
}

type ImplementationExecute = ReturnType<ReadSubagentMcpImplementationFactory>["execute"];
type ImplementationResult = Awaited<ReturnType<ImplementationExecute>>;

function implementationFactory(execute: ImplementationExecute): ReadSubagentMcpImplementationFactory {
	return (getEnvironment) => ({ ...createImplementationTool(getEnvironment), execute });
}

function implementationHandoff(overrides: Partial<ImplementationHandoff> = {}): ImplementationHandoff {
	return {
		executionStatus: "completed",
		pieceStatus: "completed",
		confidence: 95,
		confidenceCheckpointCount: 3,
		confidenceEvidenceValid: true,
		confidenceGatePassed: true,
		confidenceRunId: "fixture-run",
		confidenceThreshold: 85,
		minimumObservedConfidence: 90,
		documentPath: `${IMPLEMENTATION_DOC_ROOT}/fixture.md`,
		documentUnchanged: true,
		ledgerPath: `${IMPLEMENTATION_DOC_ROOT}/ledgers/fixture.ledger.md`,
		ledgerUpdated: true,
		handoffAccepted: true,
		...overrides,
	};
}

function implementationResult(
	text: string,
	handoff = implementationHandoff(),
	options: { isError?: boolean; status?: string; model?: string; durationMs?: number } = {},
): ImplementationResult {
	return {
		content: [{ type: "text", text }],
		isError: options.isError ?? false,
		structuredContent: handoff,
		details: {
			...handoff,
			status: (options.status ?? handoff.executionStatus) as ImplementationResult["details"]["status"],
			model: options.model ?? "fixture/implementation",
			durationMs: options.durationMs ?? 24,
		},
	} as ImplementationResult;
}

const implementationArgs = {
	implementationDoc: `${IMPLEMENTATION_DOC_ROOT}/fixture.md`,
	task: "Implement one coherent focused adapter piece.",
	acceptanceCriteria: ["The implementation exposes the approved MCP behavior."],
	focusedValidation: ["Run the focused Vitest targets."],
};

function usage(provider: string, model: string, input: number, note: string = "readsubagent"): UsageRecord {
	return {
		kind: "subagent",
		provider,
		model,
		note,
		usage: {
			input,
			output: input + 1,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: input * 2 + 1,
			cost: { input: input / 100, output: 0.01, cacheRead: 0, cacheWrite: 0, total: input / 100 + 0.01 },
		},
	};
}

function receipt(call: CallToolResult): {
	report: string;
	status: string;
	model?: string;
	durationMs: number;
	usage: Array<Record<string, unknown>>;
	handoff?: ImplementationHandoff;
} {
	return call.structuredContent as ReturnType<typeof receipt>;
}

function text(call: CallToolResult): string {
	const content = call.content[0];
	if (!content || content.type !== "text") throw new Error("Expected text result");
	return content.text;
}

describe("readsubagent MCP adapter", () => {
	test("advertises only the enabled native scout with cwd removed and unknown fields rejected", async () => {
		let executions = 0;
		const scoutFactory = factory(async () => {
			executions++;
			return result("should not run");
		});
		const { client } = await launch({ scoutFactory });
		const tools = await client.listTools();
		expect(tools).toHaveLength(1);
		expect(tools[0]).toMatchObject({ name: "readsubagent", description: expect.any(String) });
		expect(tools[0].inputSchema).toMatchObject({ type: "object", additionalProperties: false });
		expect(tools[0].inputSchema.properties).not.toHaveProperty("cwd");
		expect(tools[0].inputSchema.required).toContain("question");

		const missing = await client.callTool("readsubagent", {});
		const unknownField = await client.callTool("readsubagent", { question: "map files", cwd: "." });
		const unknownTool = await client.callTool("vettingagents", { question: "review" });
		expect(missing.isError).toBe(true);
		expect(unknownField.isError).toBe(true);
		expect(unknownTool.isError).toBe(true);
		expect(executions).toBe(0);
	});

	test("keeps a disabled scout out of discovery and rejects direct calls", async () => {
		let executions = 0;
		const { client } = await launch({
			enabled: false,
			scoutFactory: factory(async () => {
				executions++;
				return result("should not run");
			}),
		});
		expect(await client.listTools()).toEqual([]);
		const call = await client.callTool("readsubagent", { question: "map files" });
		expect(call.isError).toBe(true);
		expect(text(call)).toContain("disabled");
		expect(executions).toBe(0);
	});

	test("returns capped text and isolated final per-call grouped usage", async () => {
		const seen: Array<{ question: string; environment: ChildEnvironment }> = [];
		const scoutFactory: ReadSubagentMcpScoutFactory = (getEnvironment) => ({
			...createReadSubagentTool(getEnvironment),
			async execute(_id, args) {
				const current = getEnvironment();
				seen.push({ question: args.question, environment: current });
				current.appendUsage(usage("fixture", "same", args.question === "first" ? 2 : 7));
				if (args.question === "first") current.appendUsage(usage("fixture", "same", 3));
				current.appendUsage(usage("fixture", "other", args.question === "first" ? 11 : 13));
				return result("x".repeat(17_000));
			},
		});
		const { client } = await launch({ scoutFactory });
		const [first, second] = await Promise.all([
			client.callTool("readsubagent", { question: "first" }),
			client.callTool("readsubagent", { question: "second" }),
		]);

		expect(text(first)).toHaveLength(16_000);
		expect(receipt(first)).toMatchObject({
			report: text(first),
			status: "completed",
			model: "fixture/model",
			durationMs: 12,
		});
		expect(receipt(first).usage).toHaveLength(2);
		expect(receipt(first).usage[0]).toMatchObject({ provider: "fixture", model: "same", input: 5, output: 7 });
		expect(receipt(second).usage[0]).toMatchObject({ provider: "fixture", model: "same", input: 7 });
		expect(receipt(first).usage[0]).not.toEqual(receipt(second).usage[0]);
		expect(seen).toHaveLength(2);
		expect(seen.every(({ environment: current }) => current.allowReadSubagent === false)).toBe(true);
		expect(seen[0].environment.appendUsage).not.toBe(seen[1].environment.appendUsage);
	});

	test("redacts raw provider and partial-output failures", async () => {
		const { client } = await launch({
			scoutFactory: factory(async () => {
				throw new Error("provider secret: token and partial diagnostics");
			}),
		});
		const call = await client.callTool("readsubagent", { question: "map files" });
		expect(call.isError).toBe(true);
		expect(text(call)).toContain("local scout profile");
		expect(text(call)).not.toContain("secret");
		expect(text(call)).not.toContain("diagnostics");
		expect(receipt(call)).toMatchObject({ report: text(call), status: "failed", usage: [] });
	});

	test("sends only neutral requested progress and MCP cancellation aborts the child", async () => {
		const started = Promise.withResolvers<void>();
		const cleaned = Promise.withResolvers<void>();
		let aborts = 0;
		const progress: Array<{ message?: string }> = [];
		const { client, server } = await launch({
			scoutFactory: factory(async (_id, _args, signal, onUpdate) => {
				onUpdate?.({ ...result("raw secret tool arguments") });
				started.resolve();
				await new Promise<void>((resolve) => {
					signal?.addEventListener(
						"abort",
						() => {
							aborts++;
							queueMicrotask(() => {
								cleaned.resolve();
								resolve();
							});
						},
						{ once: true },
					);
				});
				return result("cancelled", { status: "aborted", model: "fixture/model", durationMs: 2 }, true);
			}),
		});
		const cancellation = new AbortController();
		const pending = client.callTool(
			"readsubagent",
			{ question: "keep working" },
			{ signal: cancellation.signal, onProgress: (update) => progress.push(update) },
		);
		await started.promise;
		cancellation.abort();
		await expect(pending).rejects.toThrow();
		await cleaned.promise;
		expect(aborts).toBe(1);
		expect(progress).not.toHaveLength(0);
		expect(progress.every((update) => update.message === "Read subagent is working.")).toBe(true);
		expect(JSON.stringify(progress)).not.toContain("raw secret");
		await server.close();
	});

	test.each([0, ""])("cancels valid falsy request ID %j without closing the transport", async (requestId) => {
		const started = Promise.withResolvers<void>();
		const aborted = Promise.withResolvers<void>();
		const { client, stdin } = await launch({
			scoutFactory: factory(async (_id, _args, signal) => {
				started.resolve();
				await new Promise<void>((resolve) => signal?.addEventListener("abort", () => resolve(), { once: true }));
				aborted.resolve();
				return result("cancelled", { status: "aborted" }, true);
			}),
		});
		stdin.write(
			`${JSON.stringify({ jsonrpc: "2.0", id: requestId, method: "tools/call", params: { name: "readsubagent", arguments: { question: "Cancel this request" } } })}\n`,
		);
		await started.promise;
		stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId } })}\n`);
		await aborted.promise;
		expect(await client.listTools()).toHaveLength(1);
	});

	test("stdin EOF aborts an accepted task and waits for fixture cleanup before closing", async () => {
		const started = Promise.withResolvers<void>();
		let cleaned = false;
		const { client, server, stdin } = await launch({
			scoutFactory: factory(async (_id, _args, signal) => {
				started.resolve();
				await new Promise<void>((resolve) => {
					signal?.addEventListener(
						"abort",
						() => {
							queueMicrotask(() => {
								cleaned = true;
								resolve();
							});
						},
						{ once: true },
					);
				});
				return result("cancelled", { status: "aborted" }, true);
			}),
		});
		void client.callTool("readsubagent", { question: "wait for EOF" }).catch(() => {});
		await started.promise;
		stdin.end();
		await expect(server.closed).resolves.toEqual({ status: "clean" });
		expect(cleaned).toBe(true);
	});

	test("reports a failed bounded drain when an aborted fixture never cleans up", async () => {
		const started = Promise.withResolvers<void>();
		const { client, server, stdin } = await launch({
			drainTimeoutMs: 20,
			scoutFactory: factory(async () => {
				started.resolve();
				await new Promise(() => {});
				return result("unreachable");
			}),
		});
		void client.callTool("readsubagent", { question: "stuck" }).catch(() => {});
		await started.promise;
		stdin.end();
		await expect(server.closed).resolves.toEqual({ status: "failed", reason: "drain-timeout" });
	});

	test("stream errors take the failed endpoint shutdown path", async () => {
		const { server, stdout } = await launch();
		stdout.destroy(new Error("fixture output failure"));
		await expect(server.closed).resolves.toEqual({ status: "failed", reason: "transport-failed" });
	});
});

describe("implementationsubagent MCP adapter", () => {
	const enabledImplementation = { implementationEnabled: true, implementationRequested: true };

	test("keeps the default endpoint read-only and distinguishes launch opt-in from disabled settings", async () => {
		let readDefaultExecutions = 0;
		const defaultHarness = await launch({
			implementationFactory: implementationFactory(async () => {
				readDefaultExecutions++;
				return implementationResult("should not run");
			}),
		});
		expect((await defaultHarness.client.listTools()).map(({ name }) => name)).toEqual(["readsubagent"]);
		const defaultCall = await defaultHarness.client.callTool("implementationsubagent", implementationArgs);
		expect(defaultCall.isError).toBe(true);
		expect(text(defaultCall)).toBe(
			"implementationsubagent is not enabled for this MCP server; pass --implementation at launch.",
		);
		expect(readDefaultExecutions).toBe(0);

		const settingsHarness = await launch({ implementationRequested: true, implementationEnabled: false });
		expect((await settingsHarness.client.listTools()).map(({ name }) => name)).toEqual(["readsubagent"]);
		const settingsCall = await settingsHarness.client.callTool("implementationsubagent", implementationArgs);
		expect(settingsCall.isError).toBe(true);
		expect(text(settingsCall)).toBe("implementationsubagent is disabled by Pi settings.");
	});

	test("advertises implementation alone when readsubagent is disabled and forwards that setting", async () => {
		let seenEnvironment: ChildEnvironment | undefined;
		const onlyImplementationFactory: ReadSubagentMcpImplementationFactory = (getEnvironment) => ({
			...createImplementationTool(getEnvironment),
			async execute() {
				seenEnvironment = getEnvironment();
				return implementationResult("implementation report");
			},
		});
		const { client } = await launch({
			enabled: false,
			...enabledImplementation,
			environment: { ...environment, allowImplementationDebugging: true },
			implementationFactory: onlyImplementationFactory,
		});
		const only = await client.listTools();
		expect(only.map(({ name }) => name)).toEqual(["implementationsubagent"]);
		const call = await client.callTool("implementationsubagent", implementationArgs);
		expect(call.isError).not.toBe(true);
		expect(text(call)).toBe("implementation report");
		expect(seenEnvironment?.allowReadSubagent).toBe(false);
		expect(seenEnvironment?.allowImplementationDebugging).toBe(true);
		const scoutCall = await client.callTool("readsubagent", { question: "map files" });
		expect(text(scoutCall)).toContain("disabled");
	});

	test("even fully opted-in MCP advertises no background guidance or task controls", async () => {
		const { client } = await launch(enabledImplementation);
		const tools = await client.listTools();
		expect(tools.map(({ name }) => name)).toEqual(["readsubagent", "implementationsubagent"]);
		expect(JSON.stringify(tools)).not.toMatch(/task_(start|wait|status|result|cancel)|deliveryToken/);
		const denied = await client.callTool("task_start", {
			role: "readsubagent",
			request: { question: "unavailable" },
		});
		expect(denied.isError).toBe(true);
	});

	test("validates the exact native implementation schema before invoking the worker", async () => {
		let executions = 0;
		const { client } = await launch({
			...enabledImplementation,
			implementationFactory: implementationFactory(async () => {
				executions++;
				return implementationResult("should not run");
			}),
		});
		const tool = (await client.listTools()).find(({ name }) => name === "implementationsubagent");
		expect(tool?.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
		expect(tool?.inputSchema.properties).not.toHaveProperty("cwd");
		expect(tool?.inputSchema.required).toEqual(
			expect.arrayContaining(["implementationDoc", "task", "acceptanceCriteria", "focusedValidation"]),
		);
		for (const args of [
			{},
			{ ...implementationArgs, task: "short" },
			{ ...implementationArgs, unknown: true },
			{ ...implementationArgs, acceptanceCriteria: [] },
		]) {
			const call = await client.callTool("implementationsubagent", args);
			expect(call.isError).toBe(true);
			expect(receipt(call).status).toBe("invalid");
		}
		expect(executions).toBe(0);
	});

	test("returns capped native text, handoff, model, grouped nested usage, and role environment", async () => {
		let seen: { environment: ChildEnvironment; args: unknown } | undefined;
		const footer =
			"\n\n## Handoff verification\n- handoffAccepted=true\n- ledgerUpdated=true: docs/artifacts/implementationdocs/ledgers/fixture.ledger.md";
		const report = `${"x".repeat(44_000)}${footer}`;
		const nativeFactory: ReadSubagentMcpImplementationFactory = (getEnvironment) => ({
			...createImplementationTool(getEnvironment),
			async execute(_id, args) {
				const current = getEnvironment();
				seen = { environment: current, args };
				current.appendUsage(usage("fixture", "implementation", 2, "implementationsubagent"));
				current.appendUsage(usage("fixture", "implementation", 3, "readsubagent"));
				current.appendUsage(usage("fixture", "scout", 7, "readsubagent"));
				return implementationResult(report);
			},
		});
		const { client } = await launch({
			...enabledImplementation,
			environment: { ...environment, blockToolImages: true },
			implementationFactory: nativeFactory,
		});
		const call = await client.callTool("implementationsubagent", implementationArgs);
		expect(text(call)).toHaveLength(44_000);
		expect(text(call).endsWith(footer)).toBe(true);
		expect(receipt(call)).toMatchObject({
			report: text(call),
			status: "completed",
			model: "fixture/implementation",
			durationMs: 24,
			handoff: { handoffAccepted: true, pieceStatus: "completed" },
		});
		expect(receipt(call).usage).toHaveLength(2);
		expect(receipt(call).usage[0]).toMatchObject({ provider: "fixture", model: "implementation", input: 5 });
		expect(seen?.args).toEqual(implementationArgs);
		expect(seen?.environment.allowReadSubagent).toBe(true);
		expect(seen?.environment.blockImages).toBe(true);
		expect(seen?.environment.blockToolImages).toBe(true);
	});

	test.each(["blocked", "needs-decomposition"] as const)(
		"returns a valid %s handoff without treating the MCP call as a crash",
		async (pieceStatus) => {
			const handoff = implementationHandoff({ pieceStatus, confidence: 79, handoffAccepted: false });
			const { client } = await launch({
				...enabledImplementation,
				implementationFactory: implementationFactory(async () =>
					implementationResult(`## Status\n${pieceStatus}`, handoff, { status: "blocked" }),
				),
			});
			const call = await client.callTool("implementationsubagent", implementationArgs);
			expect(call.isError).not.toBe(true);
			expect(receipt(call)).toMatchObject({ status: "blocked", handoff: { pieceStatus, handoffAccepted: false } });
		},
	);

	test("marks a malformed completed report as an error while preserving its verification handoff", async () => {
		const handoff = implementationHandoff({
			pieceStatus: undefined,
			handoffAccepted: false,
			parseError: "[format:status-heading] Missing status",
			parseErrorCode: "status-heading",
			parseErrorKind: "format",
		});
		const { client } = await launch({
			...enabledImplementation,
			implementationFactory: implementationFactory(async () =>
				implementationResult("malformed report\n\n## Handoff verification", handoff, {
					isError: true,
					status: "blocked",
				}),
			),
		});
		const call = await client.callTool("implementationsubagent", implementationArgs);
		expect(call.isError).toBe(true);
		expect(receipt(call)).toMatchObject({ status: "blocked", handoff: { parseErrorCode: "status-heading" } });
	});

	test.each(["failed", "aborted", "timeout", "loop_detected"] as const)(
		"redacts %s execution text, keeps usage, and strips raw artifact errors",
		async (executionStatus) => {
			const handoff = implementationHandoff({
				executionStatus,
				pieceStatus: undefined,
				handoffAccepted: false,
				documentError: "secret document /private/host/path",
				ledgerError: "secret ledger /private/host/path",
			});
			const { client } = await launch({
				...enabledImplementation,
				implementationFactory: (getEnvironment) => ({
					...createImplementationTool(getEnvironment),
					async execute() {
						getEnvironment().appendUsage(usage("fixture", "implementation", 4, "implementationsubagent"));
						return implementationResult("provider secret and partial output", handoff, {
							isError: true,
							status: executionStatus,
						});
					},
				}),
			});
			const call = await client.callTool("implementationsubagent", implementationArgs);
			expect(call.isError).toBe(true);
			expect(text(call)).toContain(`implementationsubagent ${executionStatus}`);
			expect(text(call)).not.toContain("provider secret");
			expect(receipt(call)).toMatchObject({ status: executionStatus });
			expect(receipt(call).usage).toHaveLength(1);
			expect(receipt(call).handoff).not.toHaveProperty("documentError");
			expect(receipt(call).handoff).not.toHaveProperty("ledgerError");
		},
	);

	test.each([
		["busy", "active piece", "busy"],
		["invalid", "invalid implementation document", "invalid"],
	] as const)("surfaces safe %s preflight errors", async (reason, message, status) => {
		const { client } = await launch({
			...enabledImplementation,
			implementationFactory: implementationFactory(async () => {
				throw new ImplementationPreflightError(reason, message);
			}),
		});
		const call = await client.callTool("implementationsubagent", implementationArgs);
		expect(call.isError).toBe(true);
		expect(text(call)).toBe(message);
		expect(receipt(call)).toMatchObject({ status, usage: [] });
	});

	test("redacts unexpected implementation throws while retaining collected usage", async () => {
		const factoryWithThrow: ReadSubagentMcpImplementationFactory = (getEnvironment) => ({
			...createImplementationTool(getEnvironment),
			async execute() {
				getEnvironment().appendUsage(usage("fixture", "implementation", 1, "implementationsubagent"));
				throw new Error("provider stack secret");
			},
		});
		const { client } = await launch({
			...enabledImplementation,
			implementationFactory: factoryWithThrow,
		});
		const call = await client.callTool("implementationsubagent", implementationArgs);
		expect(call.isError).toBe(true);
		expect(text(call)).toBe(
			"implementationsubagent failed while using Pi's local implementation profile and sessions.",
		);
		expect(receipt(call)).toMatchObject({ status: "failed" });
		expect(receipt(call).usage).toHaveLength(1);
	});

	test.each(["expired", "cancelled", "released"])("rejects an unused %s implementation token", async (state) => {
		const controller = new AbortController();
		const context: TaskContext = {
			id: "piece",
			signal: controller.signal,
			deadline: state === "expired" ? Date.now() : Date.now() + 60_000,
			update() {},
			async drainChildren() {},
			finishChild() {},
			async child() {
				throw new Error("Unexpected child");
			},
		};
		const lease = reserveImplementation();
		if (!lease) throw new Error("Expected available guard");
		try {
			const token = lease.transfer(context);
			expect(() => lease.transfer(context)).toThrow(/active piece/);
			if (state === "cancelled") controller.abort();
			if (state === "released") lease.release();
			const tool = wrapToolDefinition(
				createImplementationTool(() => ({ ...environment, appendUsage() {} }), undefined, { token }),
			);
			await expect(tool.execute("call", implementationArgs)).rejects.toMatchObject({ reason: "busy" });
		} finally {
			lease.release();
		}
	});

	test("exercises the real implementation concurrency guard through MCP", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "pi-subagents-mcp-"));
		temporaryDirectories.push(cwd);
		const agentDir = join(cwd, "agent");
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers"), { recursive: true });
		mkdirSync(join(agentDir, "subagents", "implementationsubagent"), { recursive: true });
		writeFileSync(join(cwd, implementationArgs.implementationDoc), "Approved design");

		const faux = registerFauxProvider({ models: [{ id: "worker", input: ["text"] }] });
		const model = faux.getModel();
		writeFileSync(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					[model.provider]: {
						baseUrl: model.baseUrl,
						api: faux.api,
						apiKey: "faux-key",
						models: faux.models,
					},
				},
			}),
		);
		writeFileSync(
			join(agentDir, "subagents", "implementationsubagent", "settings.json"),
			JSON.stringify({ defaultProvider: model.provider, defaultModel: model.id }),
		);

		const started = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		faux.setResponses([
			() => {
				started.resolve();
				return release.promise.then(() => fauxAssistantMessage("malformed child report"));
			},
		]);
		try {
			const { client } = await launch({
				...enabledImplementation,
				scoutFactory: factory(async () => result("scout concurrent answer")),
				environment: {
					...environment,
					agentDir,
					cwd,
					rustSymbols: new RustSymbols(cwd, agentDir, () => false),
					blockToolImages: true,
				},
			});
			const manager = new SubagentTaskManager("owner", 1, 1, reserveImplementation);
			const binding = {
				owner: manager.owner,
				role: "implementationsubagent",
				turnId: "turn",
				callId: "call",
				runId: "run",
				title: "piece",
				model: model.id,
				thinking: "low",
				cwd,
				recheck() {},
			} as const;
			const invoke = (token?: symbol, taskContext?: TaskContext) =>
				wrapToolDefinition(
					createImplementationTool(
						() => ({ ...environment, cwd, agentDir, taskContext, appendUsage() {} }),
						undefined,
						token === undefined ? undefined : { token },
					),
				).execute("call", implementationArgs, taskContext?.signal);
			const first = client.callTool("implementationsubagent", implementationArgs);
			const firstOutcome = await Promise.race([
				started.promise.then(() => "started" as const),
				first.then((value) => ({ value })),
			]);
			expect(firstOutcome).toBe("started");
			expect(() =>
				manager.foreground({ ...binding, execute: async () => ({ state: "completed", value: 1 }) }),
			).toThrow(/busy/);
			await expect(invoke()).rejects.toMatchObject({ reason: "busy" });
			const second = await client.callTool("implementationsubagent", implementationArgs);
			expect(second.isError).toBe(true);
			expect(receipt(second)).toMatchObject({ status: "busy", usage: [] });
			expect(text(second)).toContain("active piece");

			// readsubagent can still run concurrently on the same server while implementation is active.
			const concurrentScout = await client.callTool("readsubagent", {
				question: "check concurrent scout",
			});
			expect(concurrentScout.isError).not.toBe(true);
			expect(text(concurrentScout)).toBe("scout concurrent answer");

			release.resolve();
			const firstResult = await first;
			expect(firstResult.isError).toBe(true);
			expect(receipt(firstResult)).toMatchObject({
				status: "blocked",
				model: `${model.provider}/${model.id}`,
				handoff: { executionStatus: "completed", handoffAccepted: false },
			});

			faux.setResponses([fauxAssistantMessage("malformed managed report")]);
			let stale: symbol | undefined;
			const managed = manager.foreground({
				...binding,
				async execute(context, token) {
					if (!token) throw new Error("Missing implementation token");
					stale = token;
					await expect(invoke(Symbol(), context)).rejects.toMatchObject({ reason: "busy" });
					const running = invoke(token, context);
					await expect(invoke(token, context)).rejects.toMatchObject({ reason: "busy" });
					expect(receipt(await client.callTool("implementationsubagent", implementationArgs))).toMatchObject({
						status: "busy",
					});
					const result = await running;
					expect(result.structuredContent).toMatchObject({ executionStatus: "completed", handoffAccepted: false });
					await expect(invoke(token, context)).rejects.toMatchObject({ reason: "busy" });
					await expect(invoke()).rejects.toMatchObject({ reason: "busy" });
					return { state: "blocked", value: result };
				},
			});
			expect(reserveImplementation()).toBeUndefined();
			expect((await managed.completion).state).toBe("blocked");
			await expect(invoke(stale)).rejects.toMatchObject({ reason: "busy" });
			faux.setResponses([fauxAssistantMessage("malformed direct report")]);
			const direct = invoke();
			expect(reserveImplementation()).toBeUndefined();
			expect((await direct).structuredContent).toMatchObject({ executionStatus: "completed" });
		} finally {
			release.resolve();
			faux.unregister();
		}
	});

	test("re-reads role model overrides for each live workspace dispatch and falls back after removal", async () => {
		const root = mkdtempSync(join(tmpdir(), "pi-subagents-mcp-models-"));
		temporaryDirectories.push(root);
		const workspaceA = join(root, "workspace-a");
		const workspaceB = join(root, "workspace-b");
		const agentDir = join(root, "agent");
		for (const workspace of [workspaceA, workspaceB]) {
			mkdirSync(join(workspace, ".git"), { recursive: true });
			mkdirSync(join(workspace, IMPLEMENTATION_DOC_ROOT, "ledgers"), { recursive: true });
			writeFileSync(join(workspace, implementationArgs.implementationDoc), "Approved design");
		}
		mkdirSync(join(agentDir, "subagents", "readsubagent"), { recursive: true });
		mkdirSync(join(agentDir, "subagents", "implementationsubagent"), { recursive: true });

		const faux = registerFauxProvider({
			models: [
				{ id: "global-scout", input: ["text"] },
				{ id: "workspace-a-scout", input: ["text"] },
				{ id: "workspace-b-scout", input: ["text"] },
				{ id: "global-implementation", input: ["text"] },
				{ id: "workspace-a-implementation", input: ["text"] },
				{ id: "workspace-b-implementation", input: ["text"] },
			],
		});
		const model = (id: string) => {
			const found = faux.getModel(id);
			if (!found) throw new Error(`Missing faux model ${id}`);
			return found;
		};
		const globalScout = model("global-scout");
		const workspaceAScout = model("workspace-a-scout");
		const workspaceBScout = model("workspace-b-scout");
		const globalImplementation = model("global-implementation");
		const workspaceAImplementation = model("workspace-a-implementation");
		const workspaceBImplementation = model("workspace-b-implementation");
		writeFileSync(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					[globalScout.provider]: {
						baseUrl: globalScout.baseUrl,
						api: faux.api,
						apiKey: "faux-key",
						models: faux.models,
					},
				},
			}),
		);
		writeFileSync(
			join(agentDir, "subagents", "readsubagent", "settings.json"),
			JSON.stringify({ defaultProvider: globalScout.provider, defaultModel: globalScout.id }),
		);
		writeFileSync(
			join(agentDir, "subagents", "implementationsubagent", "settings.json"),
			JSON.stringify({
				defaultProvider: globalImplementation.provider,
				defaultModel: globalImplementation.id,
			}),
		);
		writeProjectSubagentModel(workspaceA, "readsubagent", {
			provider: workspaceAScout.provider,
			model: workspaceAScout.id,
		});
		writeProjectSubagentModel(workspaceB, "readsubagent", {
			provider: workspaceBScout.provider,
			model: workspaceBScout.id,
		});
		writeProjectSubagentModel(workspaceA, "implementationsubagent", {
			provider: workspaceAImplementation.provider,
			model: workspaceAImplementation.id,
		});
		writeProjectSubagentModel(workspaceB, "implementationsubagent", {
			provider: workspaceBImplementation.provider,
			model: workspaceBImplementation.id,
		});
		faux.setResponses([
			fauxAssistantMessage("workspace A scout report"),
			fauxAssistantMessage("malformed workspace A implementation report"),
			fauxAssistantMessage("workspace B scout report"),
			fauxAssistantMessage("malformed workspace B implementation report"),
			fauxAssistantMessage("workspace A scout fallback report"),
			fauxAssistantMessage("malformed workspace A fallback implementation report"),
		]);

		try {
			const launchWorkspace = (cwd: string) =>
				launch({
					...enabledImplementation,
					environment: {
						...environment,
						agentDir,
						cwd,
						rustSymbols: new RustSymbols(cwd, agentDir, () => false),
					},
				});
			const harnessA = await launchWorkspace(workspaceA);
			const harnessB = await launchWorkspace(workspaceB);

			const scoutA = await harnessA.client.callTool("readsubagent", { question: "Inspect workspace A" });
			expect(scoutA.isError).not.toBe(true);
			expect(receipt(scoutA)).toMatchObject({
				status: "completed",
				model: `${workspaceAScout.provider}/${workspaceAScout.id}`,
			});
			const implementationA = await harnessA.client.callTool("implementationsubagent", implementationArgs);
			expect(implementationA.isError).toBe(true);
			expect(receipt(implementationA)).toMatchObject({
				status: "blocked",
				model: `${workspaceAImplementation.provider}/${workspaceAImplementation.id}`,
				handoff: { executionStatus: "completed", handoffAccepted: false },
			});

			const scoutB = await harnessB.client.callTool("readsubagent", { question: "Inspect workspace B" });
			expect(scoutB.isError).not.toBe(true);
			expect(receipt(scoutB)).toMatchObject({
				status: "completed",
				model: `${workspaceBScout.provider}/${workspaceBScout.id}`,
			});
			const implementationB = await harnessB.client.callTool("implementationsubagent", implementationArgs);
			expect(implementationB.isError).toBe(true);
			expect(receipt(implementationB)).toMatchObject({
				status: "blocked",
				model: `${workspaceBImplementation.provider}/${workspaceBImplementation.id}`,
				handoff: { executionStatus: "completed", handoffAccepted: false },
			});

			writeProjectSubagentModel(workspaceA, "readsubagent");
			writeProjectSubagentModel(workspaceA, "implementationsubagent");
			const fallbackScoutA = await harnessA.client.callTool("readsubagent", {
				question: "Inspect workspace A after reset",
			});
			expect(fallbackScoutA.isError).not.toBe(true);
			expect(receipt(fallbackScoutA)).toMatchObject({
				status: "completed",
				model: `${globalScout.provider}/${globalScout.id}`,
			});
			const fallbackImplementationA = await harnessA.client.callTool("implementationsubagent", implementationArgs);
			expect(fallbackImplementationA.isError).toBe(true);
			expect(receipt(fallbackImplementationA)).toMatchObject({
				status: "blocked",
				model: `${globalImplementation.provider}/${globalImplementation.id}`,
				handoff: { executionStatus: "completed", handoffAccepted: false },
			});
		} finally {
			faux.unregister();
		}
	});

	test("sanitizes real model configuration failures for both exported roles", async () => {
		const root = mkdtempSync(join(tmpdir(), "pi-subagents-mcp-model-failures-"));
		temporaryDirectories.push(root);
		const cwd = join(root, "workspace");
		const agentDir = join(root, "agent");
		mkdirSync(join(cwd, ".git"), { recursive: true });
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers"), { recursive: true });
		writeFileSync(join(cwd, implementationArgs.implementationDoc), "Approved design");
		for (const role of ["readsubagent", "implementationsubagent"] as const)
			mkdirSync(join(agentDir, "subagents", role), { recursive: true });

		const faux = registerFauxProvider({
			models: [
				{ id: "global-scout", input: ["text"] },
				{ id: "global-implementation", input: ["text"] },
			],
		});
		const scout = faux.getModel("global-scout");
		const implementation = faux.getModel("global-implementation");
		if (!scout || !implementation) throw new Error("Missing faux models");
		writeFileSync(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					[scout.provider]: {
						baseUrl: scout.baseUrl,
						api: faux.api,
						apiKey: "faux-key",
						models: faux.models,
					},
				},
			}),
		);
		const globalSelections = {
			readsubagent: { defaultProvider: scout.provider, defaultModel: scout.id },
			implementationsubagent: { defaultProvider: implementation.provider, defaultModel: implementation.id },
		};
		for (const role of ["readsubagent", "implementationsubagent"] as const)
			writeFileSync(join(agentDir, "subagents", role, "settings.json"), JSON.stringify(globalSelections[role]));

		try {
			const { client } = await launch({
				...enabledImplementation,
				environment: {
					...environment,
					agentDir,
					cwd,
					rustSymbols: new RustSymbols(cwd, agentDir, () => false),
				},
			});
			const expectFailure = async (
				role: "readsubagent" | "implementationsubagent",
				expected: string,
				forbidden: readonly string[],
			) => {
				const call = await client.callTool(
					role,
					role === "readsubagent" ? { question: "Inspect this workspace" } : implementationArgs,
				);
				expect(call.isError).toBe(true);
				expect(text(call)).toBe(expected);
				expect(receipt(call)).toMatchObject({ report: expected, status: "failed" });
				expect(receipt(call)).not.toHaveProperty("modelResolutionFailure");
				expect(receipt(call)).not.toHaveProperty("handoff.modelResolutionFailure");
				for (const value of forbidden) expect(text(call)).not.toContain(value);
				expect(text(call)).not.toContain(cwd);
			};
			const roles = ["readsubagent", "implementationsubagent"] as const;
			const reportFor = (role: (typeof roles)[number], reason: string) => {
				switch (reason) {
					case "invalid-project-model":
						return `${role} failed because its project model configuration is invalid. Repair .zzpi/subagents/${role}.json or run /${role} model default.`;
					case "unavailable-project-model":
						return `${role} failed because its configured project model is unavailable. Update the project choice with /${role} model or run /${role} model default.`;
					case "unavailable-global-model":
						return `${role} failed because its configured global model is unavailable. Update or reset /${role} globalmodel.`;
					case "no-available-model":
						return `${role} failed because no model is available. Configure an available model with /${role} globalmodel.`;
					default:
						throw new Error(`Unknown model failure fixture ${reason}`);
				}
			};

			mkdirSync(join(cwd, ".zzpi", "subagents"), { recursive: true });
			for (const role of roles)
				writeFileSync(
					join(cwd, ".zzpi", "subagents", `${role}.json`),
					`{ "provider": "invalid-provider-secret-${role}", `,
				);
			for (const role of roles)
				await expectFailure(role, reportFor(role, "invalid-project-model"), [
					"invalid-provider-secret",
					"Unexpected",
					"Invalid project subagent model",
				]);

			for (const role of roles)
				writeProjectSubagentModel(cwd, role, {
					provider: `private-project-provider-${role}`,
					model: `private-project-model-${role}`,
				});
			for (const role of roles)
				await expectFailure(role, reportFor(role, "unavailable-project-model"), [
					"private-project-provider",
					"private-project-model",
					"matching the configured project model",
				]);

			for (const role of roles) writeProjectSubagentModel(cwd, role);
			for (const role of roles)
				writeFileSync(
					join(agentDir, "subagents", role, "settings.json"),
					JSON.stringify({
						defaultProvider: `private-global-provider-${role}`,
						defaultModel: `private-global-model-${role}`,
					}),
				);
			for (const role of roles)
				await expectFailure(role, reportFor(role, "unavailable-global-model"), [
					"private-global-provider",
					"private-global-model",
					"matching private-global",
				]);

			for (const role of roles) writeFileSync(join(agentDir, "subagents", role, "settings.json"), "{}\n");
			for (const role of roles)
				await expectFailure(role, reportFor(role, "no-available-model"), ["globalmodel, or set"]);
		} finally {
			faux.unregister();
		}
	});

	test("sanitizes a real missing-document and invalid-ledger preflight error through MCP", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "pi-subagents-mcp-"));
		temporaryDirectories.push(cwd);
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers"), { recursive: true });
		const missing = `${IMPLEMENTATION_DOC_ROOT}/missing.md`;
		const { client } = await launch({
			...enabledImplementation,
			environment: { ...environment, cwd },
		});
		const call = await client.callTool("implementationsubagent", {
			...implementationArgs,
			implementationDoc: missing,
		});
		expect(call.isError).toBe(true);
		expect(receipt(call)).toMatchObject({ status: "invalid", usage: [] });
		expect(text(call)).toBe(`implementation document not found: ${missing}`);
		expect(text(call)).not.toContain(cwd);

		// A directory at the derived ledger path is classified as an invalid preflight error, not a worker failure.
		writeFileSync(join(cwd, implementationArgs.implementationDoc), "Approved design");
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers", "fixture.ledger.md"));
		const badLedger = await client.callTool("implementationsubagent", implementationArgs);
		expect(badLedger.isError).toBe(true);
		expect(receipt(badLedger)).toMatchObject({ status: "invalid", usage: [] });
		expect(text(badLedger)).toContain("implementation ledger must be a regular file");
		expect(text(badLedger)).not.toContain(cwd);
	});

	test("propagates blockToolImages into nested readsubagent and harvests nested usage end to end", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "pi-subagents-mcp-nested-"));
		temporaryDirectories.push(cwd);
		const agentDir = join(cwd, "agent");
		mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT, "ledgers"), { recursive: true });
		mkdirSync(join(agentDir, "subagents", "implementationsubagent"), { recursive: true });
		mkdirSync(join(agentDir, "subagents", "readsubagent"), { recursive: true });
		writeFileSync(join(cwd, implementationArgs.implementationDoc), "Approved design");
		writeFileSync(
			join(cwd, "pixel.png"),
			Buffer.from(
				"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
				"base64",
			),
		);

		const faux = registerFauxProvider({
			models: [
				{ id: "worker", input: ["text"] },
				{ id: "scout-vision", input: ["text", "image"] },
			],
		});
		const workerModel = faux.getModel("worker");
		const scoutModel = faux.getModel("scout-vision");
		if (!workerModel || !scoutModel) throw new Error("Missing faux models");
		writeFileSync(
			join(agentDir, "models.json"),
			JSON.stringify({
				providers: {
					[workerModel.provider]: {
						baseUrl: workerModel.baseUrl,
						api: faux.api,
						apiKey: "faux-key",
						models: faux.models,
					},
				},
			}),
		);
		writeFileSync(
			join(agentDir, "subagents", "implementationsubagent", "settings.json"),
			JSON.stringify({ defaultProvider: workerModel.provider, defaultModel: workerModel.id }),
		);
		writeFileSync(
			join(agentDir, "subagents", "readsubagent", "settings.json"),
			JSON.stringify({
				defaultProvider: scoutModel.provider,
				defaultModel: scoutModel.id,
				images: { blockImages: false },
			}),
		);

		const scoutContexts: TranscriptContext[] = [];
		faux.setResponses([
			fauxAssistantMessage([fauxToolCall("readsubagent", { question: "Inspect pixel.png", path: "pixel.png" })], {
				stopReason: "toolUse",
			}),
			fauxAssistantMessage([fauxToolCall("read", { path: "pixel.png" })], { stopReason: "toolUse" }),
			(context) => {
				scoutContexts.push(context);
				return fauxAssistantMessage("Checked pixel.png without image data.");
			},
			fauxAssistantMessage(
				"## Status\nblocked\n\n## Confidence\n75%\n\n## Low-confidence reason\nImage preview blocked.\n\n## Clarifications needed\nPlease confirm whether text-only inspection suffices.\n\n## Summary\nChecked via nested scout.",
			),
		]);

		try {
			const { client } = await launch({
				...enabledImplementation,
				environment: {
					...environment,
					agentDir,
					cwd,
					rustSymbols: new RustSymbols(cwd, agentDir, () => false),
					blockImages: true,
					blockToolImages: true,
				},
			});
			const call = await client.callTool("implementationsubagent", implementationArgs);
			expect(call.isError).not.toBe(true);
			expect(scoutContexts).toHaveLength(1);
			const scoutToolResult = scoutContexts[0]?.messages.find((message) => message.role === "toolResult");
			expect(scoutToolResult?.content.some((part) => part.type === "image")).toBe(false);
			expect(
				scoutToolResult?.content.some(
					(part) => part.type === "text" && part.text.includes("Image reading is disabled."),
				),
			).toBe(true);
			expect(receipt(call)).toMatchObject({
				status: "blocked",
				model: `${workerModel.provider}/${workerModel.id}`,
				handoff: { executionStatus: "completed", pieceStatus: "blocked", handoffAccepted: false },
			});
			const models = receipt(call).usage.map((entry) => entry.model);
			expect(models).toEqual(expect.arrayContaining([workerModel.id, scoutModel.id]));
		} finally {
			faux.unregister();
		}
	});

	test("sends bounded neutral implementation progress and cancellation aborts the child", async () => {
		const started = Promise.withResolvers<void>();
		const cleaned = Promise.withResolvers<void>();
		let aborts = 0;
		const progress: Array<{ message?: string }> = [];
		const { client } = await launch({
			...enabledImplementation,
			implementationFactory: implementationFactory(async (_id, _args, signal, onUpdate) => {
				for (let index = 0; index < 20; index++) onUpdate?.(implementationResult("secret partial output"));
				started.resolve();
				await new Promise<void>((resolve) =>
					signal?.addEventListener(
						"abort",
						() => {
							aborts++;
							queueMicrotask(() => {
								cleaned.resolve();
								resolve();
							});
						},
						{ once: true },
					),
				);
				return implementationResult(
					"secret partial output",
					implementationHandoff({ executionStatus: "aborted" }),
					{
						isError: true,
					},
				);
			}),
		});
		const cancellation = new AbortController();
		const pending = client.callTool("implementationsubagent", implementationArgs, {
			signal: cancellation.signal,
			onProgress: (update) => progress.push(update),
		});
		await started.promise;
		cancellation.abort();
		await expect(pending).rejects.toThrow();
		await cleaned.promise;
		expect(aborts).toBe(1);
		expect(progress).toHaveLength(16);
		expect(progress.every(({ message }) => message === "Implementation subagent is working.")).toBe(true);
		expect(JSON.stringify(progress)).not.toContain("secret");
	});

	test("stdin EOF waits for implementation fixture cleanup", async () => {
		const started = Promise.withResolvers<void>();
		let cleaned = false;
		const { client, server, stdin } = await launch({
			...enabledImplementation,
			implementationFactory: implementationFactory(async (_id, _args, signal) => {
				started.resolve();
				await new Promise<void>((resolve) =>
					signal?.addEventListener(
						"abort",
						() => {
							queueMicrotask(() => {
								cleaned = true;
								resolve();
							});
						},
						{ once: true },
					),
				);
				return implementationResult("cancelled", implementationHandoff({ executionStatus: "aborted" }), {
					isError: true,
				});
			}),
		});
		void client.callTool("implementationsubagent", implementationArgs).catch(() => {});
		await started.promise;
		stdin.end();
		await expect(server.closed).resolves.toEqual({ status: "clean" });
		expect(cleaned).toBe(true);
	});
});

describe("subagents-mcp CLI", () => {
	test("documents and parses the --implementation boolean flag in command help", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		await expect(
			runSubagentsMcpCommand(["--implementation", "--help"], { cwd: process.cwd(), agentDir: "." }),
		).resolves.toBe(0);
		const output = log.mock.calls.map((call) => call.join(" ")).join("\n");
		expect(output).toContain("Usage:");
		expect(output).toContain("[--implementation]");
		expect(output).toContain("optional implementationsubagent");
	});

	test("passes requested and settings-gated implementation options to the server", async () => {
		const settings = SettingsManager.inMemory({
			images: { blockImages: true },
			useReadSubagent: false,
			useImplementationSubagent: false,
			allowImplementationDebugging: true,
		});
		vi.spyOn(SettingsManager, "create").mockReturnValue(settings);
		const start = vi.spyOn(mcpServerModule, "startReadSubagentMcpServer").mockResolvedValue({
			closed: Promise.resolve({ status: "clean" }),
			close: async () => ({ status: "clean" }),
		});
		await expect(
			runSubagentsMcpCommand(["--cwd", ".", "--implementation"], {
				cwd: process.cwd(),
				agentDir: ".",
			}),
		).resolves.toBe(0);
		expect(start).toHaveBeenCalledTimes(1);
		expect(start.mock.calls[0]?.[0]).toMatchObject({
			enabled: false,
			implementationRequested: true,
			implementationEnabled: false,
			environment: { allowImplementationDebugging: true },
		});
	});
});
