import { PassThrough } from "node:stream";
import { type CallToolResult, McpClient, PipeTransport } from "@earendil-works/pi-mcp";
import { afterEach, describe, expect, test } from "vitest";
import type { UsageRecord } from "../src/core/extensions/index.ts";
import type { ChildEnvironment } from "../src/core/subagents/child.ts";
import {
	type ReadSubagentMcpOptions,
	type ReadSubagentMcpScoutFactory,
	type ReadSubagentMcpServer,
	startReadSubagentMcpServer,
} from "../src/core/subagents/readsubagent-mcp.ts";
import { RustSymbols } from "../src/core/subagents/rust-symbols.ts";
import { createReadSubagentTool } from "../src/core/subagents/tools.ts";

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

afterEach(async () => {
	await Promise.all(
		harnesses.splice(0).map(async ({ client, server }) => {
			await client.close().catch(() => {});
			await server.closed.catch(() => {});
		}),
	);
});

async function launch(
	overrides: Partial<
		Pick<ReadSubagentMcpOptions, "enabled" | "scoutFactory" | "shutdownSignal" | "drainTimeoutMs">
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

function usage(provider: string, model: string, input: number): UsageRecord {
	return {
		kind: "subagent",
		provider,
		model,
		note: "readsubagent",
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
