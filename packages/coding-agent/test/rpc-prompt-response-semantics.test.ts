import type { EventEmitter } from "node:events";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Agent } from "@earendil-works/pi-agent-core";
import {
	type AssistantMessage,
	createAssistantMessageEventStream,
	getModel,
	type Model,
} from "@earendil-works/pi-ai/compat";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentSession } from "../src/core/agent-session.ts";
import { AgentSessionRuntime } from "../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { LoadExtensionsResult } from "../src/core/extensions/index.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { runRpcMode } from "../src/modes/rpc/rpc-mode.ts";
import { createInMemoryModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";
import { createTestExtensionsResult, createTestResourceLoader } from "./utilities.ts";

const rpcIo = vi.hoisted(() => ({
	outputLines: [] as string[],
	flush: undefined as Promise<void> | undefined,
	lineHandler: undefined as ((line: string) => void) | undefined,
}));

vi.mock("../src/core/output-guard.js", () => ({
	flushRawStdout: vi.fn(async () => {}),
	takeOverStdout: vi.fn(),
	waitForRawStdoutBackpressure: vi.fn(async () => rpcIo.flush),
	writeRawStdout: (line: string) => {
		rpcIo.outputLines.push(line);
	},
}));

vi.mock("../src/modes/interactive/theme/theme.js", () => ({ theme: {} }));

vi.mock("../src/modes/rpc/jsonl.js", () => ({
	attachJsonlLineReader: vi.fn((_stream: NodeJS.ReadableStream, onLine: (line: string) => void) => {
		rpcIo.lineHandler = onLine;
		return () => {};
	}),
	serializeJsonLine: (value: unknown) => `${JSON.stringify(value)}\n`,
}));

function createAssistantMessage(text: string): AssistantMessage {
	return {
		role: "assistant",
		content: [{ type: "text", text }],
		api: "anthropic-messages",
		provider: "anthropic",
		model: "claude-sonnet-4-5",
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
		stopReason: "stop",
		timestamp: Date.now(),
	};
}

type ParsedOutputLine = Record<string, unknown>;

function parseOutputLines(outputLines: string[]): ParsedOutputLine[] {
	return outputLines
		.flatMap((line) => line.split("\n"))
		.filter((line) => line.trim().length > 0)
		.map((line) => JSON.parse(line) as ParsedOutputLine);
}

function getPromptResponses(outputLines: string[], id: string): ParsedOutputLine[] {
	return parseOutputLines(outputLines).filter(
		(record) => record.id === id && record.type === "response" && record.command === "prompt",
	);
}

function sleep(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

async function createRuntimeHost(options: {
	withAuth: boolean;
	sidetask?: boolean;
	background?: boolean;
	responseDelayMs: number;
	model?: Model<any>;
	extensionsResult?: LoadExtensionsResult;
}): Promise<{
	runtimeHost: AgentSessionRuntime;
	cleanup: () => Promise<void>;
}> {
	const tempDir = join(tmpdir(), `pi-rpc-prompt-${Date.now()}-${Math.random().toString(36).slice(2)}`);
	mkdirSync(tempDir, { recursive: true });

	const model = options.model ?? getModel("anthropic", "claude-sonnet-4-5");
	if (!model) {
		throw new Error("Test model not found");
	}

	const agent = new Agent({
		getApiKey: () => "test-key",
		initialState: {
			model,
			systemPrompt: "Test",
			tools: [],
		},
		streamFn: (_model, _context, _options) => {
			const stream = createAssistantMessageEventStream();
			queueMicrotask(() => {
				stream.push({ type: "start", partial: createAssistantMessage("") });
				setTimeout(() => {
					stream.push({ type: "done", reason: "stop", message: createAssistantMessage("done") });
				}, options.responseDelayMs);
			});
			return stream;
		},
	});

	const sessionManager = SessionManager.inMemory();
	const settingsManager = options.sidetask
		? SettingsManager.inMemory({
				subagentExecutionMode: "managed",
				subagentTasks: { sidetask: true, backgroundExecution: options.background ?? false },
			})
		: SettingsManager.create(tempDir, tempDir);
	const authStorage = AuthStorage.create(join(tempDir, "auth.json"));
	const modelRegistry = await createInMemoryModelRegistry(authStorage);
	if (options.withAuth) {
		await authStorage.modify("anthropic", async () => ({ type: "api_key", key: "test-key" }));
	}

	const session = new AgentSession({
		subagentHost: "rpc",
		subagentAgentDir: tempDir,
		initialActiveToolNames: options.background
			? ["sidetask", "task_start", "task_result", "task_status", "task_wait", "task_cancel"]
			: options.sidetask
				? ["sidetask"]
				: undefined,
		agent,
		sessionManager,
		settingsManager,
		cwd: tempDir,
		modelRuntime: getModelRuntime(modelRegistry),
		resourceLoader: createTestResourceLoader({ extensionsResult: options.extensionsResult }),
	});

	const runtimeHost = {
		session,
		newSession: vi.fn(async () => ({ cancelled: true })),
		switchSession: vi.fn(async () => ({ cancelled: true })),
		fork: vi.fn(async () => ({ cancelled: true, selectedText: "" })),
		dispose: vi.fn(async () => {}),
		setRebindSession: vi.fn(),
	} as unknown as AgentSessionRuntime;

	return {
		runtimeHost,
		cleanup: async () => {
			try {
				await session.abort();
			} catch {
				// ignore test cleanup failures
			}
			session.dispose();
			if (existsSync(tempDir)) {
				rmSync(tempDir, { recursive: true });
			}
		},
	};
}

// RPC normally keeps these handlers until process exit. Capture only the additions
// during startup, without detaching or firing the test runner's own listeners.
function trackRpcListener(emitter: EventEmitter, event: "SIGTERM" | "SIGHUP" | "end") {
	const listeners = () => emitter.rawListeners(event) as Array<() => void>;
	const before = listeners();
	let added: Array<() => void> = [];
	return {
		capture() {
			added = listeners().filter((listener) => !before.includes(listener));
		},
		trigger() {
			const active = added.filter((listener) => listeners().includes(listener));
			expect(active).toHaveLength(1);
			active[0].call(emitter);
		},
		remove() {
			for (const listener of added) emitter.off(event, listener);
			expect.soft(listeners()).toEqual(before);
		},
	};
}

async function startRpcMode(options: Parameters<typeof createRuntimeHost>[0]) {
	rpcIo.outputLines = [];
	rpcIo.lineHandler = undefined;

	const { runtimeHost, cleanup: dispose } = await createRuntimeHost(options);
	const term = trackRpcListener(process, "SIGTERM");
	const end = trackRpcListener(process.stdin, "end");
	const tracked = [term, end, trackRpcListener(process, "SIGHUP")];
	async function cleanup() {
		for (const listener of tracked) listener.remove();
		await dispose();
	}
	try {
		void runRpcMode(runtimeHost);
		await vi.waitFor(() => expect(rpcIo.lineHandler).toBeDefined());
		return { lineHandler: rpcIo.lineHandler!, runtimeHost, signal: term.trigger, eof: end.trigger, cleanup };
	} finally {
		for (const listener of tracked) listener.capture();
		if (!rpcIo.lineHandler) await cleanup();
	}
}

describe("RPC prompt response semantics", () => {
	afterEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
	});

	it.each([true, false])("waits for the RPC task ID response before dispatch (flush success: %s)", async (success) => {
		const { lineHandler, runtimeHost, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			sidetask: true,
			background: true,
		});
		const { session } = runtimeHost;
		const manager = session.subagentTaskManager!;
		const flush = Promise.withResolvers<void>();
		try {
			const hook = vi.spyOn(session.extensionRunner, "emitToolCall").mockResolvedValue({ block: true });
			rpcIo.flush = flush.promise;
			lineHandler(JSON.stringify({ id: "manual", type: "prompt", message: "/sidetask run compare" }));
			await vi.waitFor(() => expect(getPromptResponses(rpcIo.outputLines, "manual")).toHaveLength(1));
			const [{ id }] = manager.list();
			expect(getPromptResponses(rpcIo.outputLines, "manual")).toMatchObject([
				{ success: true, data: { disposition: "handled", taskId: id } },
			]);
			expect(manager.status(id)?.state).toBe("reserved");
			expect(hook).not.toHaveBeenCalled();
			if (success) flush.resolve();
			else flush.reject(new Error("write failed"));
			await session.waitForIdle();
			if (success) {
				await manager.wait([id]);
				expect(manager.result(id).reason).toBe("target_denied");
				expect(hook).toHaveBeenCalledTimes(1);
			} else {
				expect(manager.list()).toEqual([]);
				expect(hook).not.toHaveBeenCalled();
			}
			expect(getPromptResponses(rpcIo.outputLines, "manual")).toHaveLength(1);
		} finally {
			rpcIo.flush = undefined;
			flush.resolve();
			await cleanup();
		}
	});

	it.each(["success", "failure", "cancel"])("acknowledges a long manual sidetask once before %s", async (result) => {
		const { lineHandler, runtimeHost, cleanup } = await startRpcMode({
			withAuth: true,
			responseDelayMs: 0,
			sidetask: true,
		});
		const { session } = runtimeHost;
		const hold = Promise.withResolvers<void>();
		try {
			const tool = session.agent.state.tools.find((t) => t.name === "sidetask")!;
			const execute = vi.spyOn(tool, "execute").mockImplementation(async () => {
				await hold.promise;
				if (result === "failure") throw new Error("worker failed");
				return { content: [{ type: "text", text: "worker report" }], details: {} };
			});
			lineHandler(JSON.stringify({ id: "manual", type: "prompt", message: "/sidetask run compare" }));
			await vi.waitFor(() => expect(execute).toHaveBeenCalledTimes(1));
			expect(getPromptResponses(rpcIo.outputLines, "manual")).toMatchObject([
				{ success: true, data: { disposition: "started" } },
			]);
			lineHandler(JSON.stringify({ id: "busy", type: "prompt", message: "/sidetask run another" }));
			await vi.waitFor(() =>
				expect(getPromptResponses(rpcIo.outputLines, "busy")).toMatchObject([
					{ success: false, error: expect.stringContaining("busy") },
				]),
			);
			expect(execute).toHaveBeenCalledTimes(1);
			vi.useFakeTimers();
			await vi.advanceTimersByTimeAsync(31_000);
			vi.useRealTimers();
			expect(session.isIdle).toBe(false);
			expect(parseOutputLines(rpcIo.outputLines).some((r) => r.type === "agent_settled")).toBe(false);
			if (result === "cancel") lineHandler(JSON.stringify({ id: "cancel", type: "abort" }));
			hold.resolve();
			await session.waitForIdle();
			expect(session.isIdle).toBe(true);
			expect(getPromptResponses(rpcIo.outputLines, "manual")).toHaveLength(1);
			const output = parseOutputLines(rpcIo.outputLines);
			expect(output.filter((r) => r.method === "notify" || r.type === "agent_settled")).toMatchObject([
				{
					type: "extension_ui_request",
					method: "notify",
					notifyType: result === "success" ? "info" : "error",
					message: expect.stringContaining(
						result === "cancel" ? "cancelled" : result === "failure" ? "worker failed" : "worker report",
					),
				},
				{ type: "agent_settled", aborted: result === "cancel" },
			]);
		} finally {
			vi.useRealTimers();
			hold.resolve();
			await cleanup();
		}
	});

	it("emits one failure response when prompt preflight rejects", async () => {
		const { lineHandler, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			model: {
				id: "fake-model",
				name: "Fake Model",
				api: "openai-completions",
				provider: "fake-provider",
				baseUrl: "https://example.invalid",
				reasoning: false,
				input: [],
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: 0,
				maxTokens: 0,
			},
		});

		try {
			lineHandler(JSON.stringify({ id: "b1", type: "prompt", message: "Hello" }));

			await vi.waitFor(() => {
				const responses = getPromptResponses(rpcIo.outputLines, "b1");
				expect(responses).toHaveLength(1);
				expect(responses[0]).toMatchObject({
					id: "b1",
					type: "response",
					command: "prompt",
					success: false,
					error: expect.stringContaining(
						"No API key found for fake-provider.\n\nUse /login to log into a provider via OAuth or API key. See:",
					),
				});
			});
		} finally {
			await cleanup();
		}
	});

	// #9098: a successful prompt may start an agent run or be consumed by an extension.
	it("emits one started response when prompt preflight succeeds", async () => {
		const { lineHandler, cleanup } = await startRpcMode({ withAuth: true, responseDelayMs: 0 });

		try {
			lineHandler(JSON.stringify({ id: "b2", type: "prompt", message: "Hello" }));

			await vi.waitFor(() => {
				const responses = getPromptResponses(rpcIo.outputLines, "b2");
				expect(responses).toHaveLength(1);
				expect(responses[0]).toMatchObject({
					id: "b2",
					type: "response",
					command: "prompt",
					success: true,
					data: { disposition: "started" },
				});
			});
		} finally {
			await cleanup();
		}
	});

	it("reports extension commands and intercepted input as handled without starting a run", async () => {
		const { lineHandler, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(pi) => {
					pi.registerCommand("handled", { handler: async () => {} });
					pi.on("input", (event) => {
						if (event.text === "handled input") return { action: "handled" };
					});
				},
			]),
		});

		try {
			for (const [id, message] of [
				["command", "/handled"],
				["input", "handled input"],
			]) {
				lineHandler(JSON.stringify({ id, type: "prompt", message }));
				await vi.waitFor(() => {
					expect(getPromptResponses(rpcIo.outputLines, id)).toEqual([
						{ id, type: "response", command: "prompt", success: true, data: { disposition: "handled" } },
					]);
				});
			}
			expect(parseOutputLines(rpcIo.outputLines).filter((line) => line.type === "agent_start")).toHaveLength(0);
		} finally {
			await cleanup();
		}
	});

	it("emits one success response when prompt is queued during streaming", async () => {
		const { lineHandler, cleanup } = await startRpcMode({ withAuth: true, responseDelayMs: 100 });

		try {
			lineHandler(JSON.stringify({ id: "b3-start", type: "prompt", message: "Start" }));
			await vi.waitFor(() => {
				expect(getPromptResponses(rpcIo.outputLines, "b3-start")).toHaveLength(1);
			});

			rpcIo.outputLines = [];
			lineHandler(
				JSON.stringify({
					id: "b3",
					type: "prompt",
					message: "Queue this",
					streamingBehavior: "followUp",
				}),
			);

			await vi.waitFor(() => {
				const responses = getPromptResponses(rpcIo.outputLines, "b3");
				expect(responses).toHaveLength(1);
				expect(responses[0]).toMatchObject({
					id: "b3",
					type: "response",
					command: "prompt",
					success: true,
					data: { disposition: "queued" },
				});
			});

			await sleep(150);
		} finally {
			await cleanup();
		}
	});

	// #9803: a handler can consume A while independently queueing B; report A's outcome.
	it.each(["steer", "follow_up"] as const)(
		"reports %s as handled even when an extension queues another message",
		async (type) => {
			const { lineHandler, cleanup } = await startRpcMode({
				withAuth: true,
				responseDelayMs: 500,
				extensionsResult: await createTestExtensionsResult([
					(pi) => {
						pi.on("input", (event) => {
							if (event.text === "A" && event.source === "rpc") {
								pi.sendUserMessage("B", { deliverAs: type === "steer" ? "steer" : "followUp" });
								return { action: "handled" };
							}
						});
					},
				]),
			});

			try {
				lineHandler(JSON.stringify({ id: "start", type: "prompt", message: "Start" }));
				await vi.waitFor(() => expect(getPromptResponses(rpcIo.outputLines, "start")).toHaveLength(1));

				lineHandler(JSON.stringify({ id: "A", type, message: "A" }));
				await vi.waitFor(() => {
					expect(parseOutputLines(rpcIo.outputLines)).toContainEqual({
						id: "A",
						type: "response",
						command: type,
						success: true,
						data: { disposition: "handled" },
					});
					expect(parseOutputLines(rpcIo.outputLines)).toContainEqual({
						type: "queue_update",
						steering: type === "steer" ? ["B"] : [],
						followUp: type === "follow_up" ? ["B"] : [],
					});
				});
				await vi.waitFor(() => {
					expect(
						parseOutputLines(rpcIo.outputLines).filter((line) => line.type === "response" && line.id === "A"),
					).toHaveLength(1);
				});
			} finally {
				await cleanup();
			}
		},
	);

	it.each(["steer", "follow_up"] as const)("reports %s as queued after input transformation", async (type) => {
		const { lineHandler, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(pi) => {
					pi.on("input", (event) => {
						if (event.text === "A") return { action: "transform", text: "B" };
					});
				},
			]),
		});

		try {
			lineHandler(JSON.stringify({ id: "A", type, message: "A" }));
			await vi.waitFor(() => {
				expect(parseOutputLines(rpcIo.outputLines)).toContainEqual({
					id: "A",
					type: "response",
					command: type,
					success: true,
					data: { disposition: "queued" },
				});
				expect(parseOutputLines(rpcIo.outputLines)).toContainEqual({
					type: "queue_update",
					steering: type === "steer" ? ["B"] : [],
					followUp: type === "follow_up" ? ["B"] : [],
				});
			});
		} finally {
			await cleanup();
		}
	});

	it("returns and clears queued steering and follow-up messages", async () => {
		const { lineHandler, cleanup } = await startRpcMode({ withAuth: true, responseDelayMs: 500 });

		try {
			lineHandler(JSON.stringify({ id: "clear-start", type: "prompt", message: "Start" }));
			await vi.waitFor(() => {
				expect(getPromptResponses(rpcIo.outputLines, "clear-start")).toHaveLength(1);
			});

			lineHandler(
				JSON.stringify({
					id: "clear-steering",
					type: "prompt",
					message: "Change direction",
					streamingBehavior: "steer",
				}),
			);
			await vi.waitFor(() => {
				expect(getPromptResponses(rpcIo.outputLines, "clear-steering")).toMatchObject([
					{ data: { disposition: "queued" } },
				]);
			});

			lineHandler(
				JSON.stringify({
					id: "clear-follow-up",
					type: "prompt",
					message: "Summarize when finished",
					streamingBehavior: "followUp",
				}),
			);
			await vi.waitFor(() => {
				expect(getPromptResponses(rpcIo.outputLines, "clear-follow-up")).toHaveLength(1);
			});

			lineHandler(JSON.stringify({ id: "clear", type: "clear_queue" }));
			await vi.waitFor(() => {
				expect(parseOutputLines(rpcIo.outputLines)).toContainEqual({
					id: "clear",
					type: "response",
					command: "clear_queue",
					success: true,
					data: {
						steering: ["Change direction"],
						followUp: ["Summarize when finished"],
					},
				});
			});

			await sleep(600);
			expect(parseOutputLines(rpcIo.outputLines).filter((record) => record.type === "agent_start")).toHaveLength(1);
		} finally {
			await cleanup();
		}
	});
});

describe("RPC extension shutdown requests", () => {
	afterEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
		vi.restoreAllMocks();
	});

	// #11599: an async ctx.shutdown() while idle must not wait for another stdin command.
	it("shuts down an idle session when an extension requests shutdown asynchronously", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		let requestShutdown: (() => void) | undefined;
		const { cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(pi) => {
					pi.on("session_start", (_event, ctx) => {
						requestShutdown = () => ctx.shutdown();
					});
				},
			]),
		});

		try {
			await vi.waitFor(() => expect(requestShutdown).toBeDefined());
			expect(exitSpy).not.toHaveBeenCalled();
			requestShutdown!();
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
			expect(exitSpy).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	it("writes the command response before shutting down for a shutdown requested by an extension command", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			rpcIo.outputLines.push(`${JSON.stringify({ type: "exit" })}\n`);
		}) as never);
		const { lineHandler, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(pi) => {
					pi.registerCommand("quit-now", {
						handler: async (_args, ctx) => {
							ctx.shutdown();
							await sleep(10);
						},
					});
				},
			]),
		});

		try {
			lineHandler(JSON.stringify({ id: "q", type: "prompt", message: "/quit-now" }));
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(1));
			const types = parseOutputLines(rpcIo.outputLines).map((line) => (line.id === "q" ? "response" : line.type));
			expect(types.indexOf("response")).toBeGreaterThanOrEqual(0);
			expect(types.indexOf("response")).toBeLessThan(types.indexOf("exit"));
		} finally {
			await cleanup();
		}
	});

	it("waits for a command that arrives before an idle shutdown request is processed", async () => {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => {
			rpcIo.outputLines.push(`${JSON.stringify({ type: "exit" })}\n`);
		}) as never);
		let requestShutdown: (() => void) | undefined;
		const { lineHandler, cleanup } = await startRpcMode({
			withAuth: false,
			responseDelayMs: 0,
			extensionsResult: await createTestExtensionsResult([
				(pi) => {
					pi.on("session_start", (_event, ctx) => {
						requestShutdown = () => ctx.shutdown();
					});
					pi.registerCommand("slow", {
						handler: async () => {
							await sleep(50);
						},
					});
				},
			]),
		});

		try {
			await vi.waitFor(() => expect(requestShutdown).toBeDefined());
			// The idle check is scheduled for the next tick; the command starts before it runs.
			requestShutdown!();
			lineHandler(JSON.stringify({ id: "s", type: "prompt", message: "/slow" }));
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledTimes(1));
			const types = parseOutputLines(rpcIo.outputLines).map((line) => (line.id === "s" ? "response" : line.type));
			expect(types.filter((type) => type === "response" || type === "exit")).toEqual(["response", "exit"]);
		} finally {
			await cleanup();
		}
	});
});

describe("RPC shutdown triggers", () => {
	afterEach(() => {
		rpcIo.outputLines = [];
		rpcIo.lineHandler = undefined;
		vi.restoreAllMocks();
	});

	it("preserves existing once listeners across host cleanup", async () => {
		const existing = vi.fn();
		process.once("SIGTERM", existing);
		process.once("SIGHUP", existing);
		process.stdin.once("end", existing);
		try {
			const { cleanup } = await startRpcMode({ withAuth: false, responseDelayMs: 0 });
			await cleanup();
			expect(existing).not.toHaveBeenCalled();
		} finally {
			process.off("SIGTERM", existing);
			process.off("SIGHUP", existing);
			process.stdin.off("end", existing);
		}
	});

	it.each(["eof", "signal"] as const)("awaits managed detached cleanup before RPC exit on %s", async (trigger) => {
		const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		vi.spyOn(process.stdin, "pause").mockImplementation(() => process.stdin);
		const host = await startRpcMode({ withAuth: false, responseDelayMs: 0, sidetask: true });
		const { session } = host.runtimeHost;
		const { modelRuntime, settingsManager, resourceLoader } = session;
		const cwd = session.sessionManager.getCwd();
		const runtime = new AgentSessionRuntime(
			session,
			{ cwd, agentDir: cwd, modelRuntime, settingsManager, resourceLoader, diagnostics: [] },
			async () => {
				throw new Error("Unexpected replacement");
			},
		);
		vi.mocked(host.runtimeHost.dispose).mockImplementation(() => runtime.dispose());
		const manager = session.subagentTaskManager!;
		const started = Promise.withResolvers<AbortSignal>();
		const release = Promise.withResolvers<void>();
		const settled = vi.spyOn(modelRuntime, "settleCredentialWrites");
		try {
			const ticket = manager.reserve(
				{
					owner: manager.owner,
					role: "readsubagent",
					runId: "run",
					callId: "call",
					turnId: "turn",
					title: "held",
					model: "fixture",
					thinking: "off",
					cwd,
					recheck: () => {},
					execute: async ({ signal }) => {
						started.resolve(signal);
						await release.promise;
						return { state: "completed", value: null };
					},
				},
				false,
			);
			ticket.commit();
			const signal = await started.promise;
			host[trigger]();
			expect(signal.aborted).toBe(true);
			expect(manager.status(ticket.id)?.state).toBe("draining");
			expect(exit).not.toHaveBeenCalled();
			expect(settled).not.toHaveBeenCalled();
			release.resolve();
			await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(trigger === "signal" ? 143 : 0));
			expect(settled).toHaveBeenCalledBefore(exit);
			expect(manager.list()).toEqual([]);
		} finally {
			release.resolve();
			await runtime.dispose();
			await host.cleanup();
		}
	});

	async function startWithSlowDispose() {
		const exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
		vi.spyOn(process.stdin, "pause").mockImplementation(() => process.stdin);
		const started = await startRpcMode({ withAuth: false, responseDelayMs: 0 });
		let finishDispose = () => {};
		const disposeFinished = new Promise<void>((resolve) => {
			finishDispose = resolve;
		});
		vi.mocked(started.runtimeHost.dispose).mockImplementation(() => disposeFinished);
		return { ...started, exitSpy, finishDispose };
	}

	// fcatuhe's report on #11599: Paseo closes stdin and sends SIGTERM together.
	it("lets a shutdown started by stdin EOF finish when one SIGTERM follows", async () => {
		const { runtimeHost, exitSpy, finishDispose, cleanup, eof, signal } = await startWithSlowDispose();
		try {
			eof();
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			signal();
			await sleep(10);
			expect(exitSpy).not.toHaveBeenCalled();

			finishDispose();
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(0));
			expect(exitSpy).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	it("lets a shutdown started by SIGTERM finish when stdin EOF follows", async () => {
		const { runtimeHost, exitSpy, finishDispose, cleanup, eof, signal } = await startWithSlowDispose();
		try {
			signal();
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			eof();
			await sleep(10);
			expect(exitSpy).not.toHaveBeenCalled();

			finishDispose();
			await vi.waitFor(() => expect(exitSpy).toHaveBeenCalledWith(143));
			expect(exitSpy).toHaveBeenCalledTimes(1);
			expect(runtimeHost.dispose).toHaveBeenCalledTimes(1);
		} finally {
			await cleanup();
		}
	});

	it("exits at once on a repeated signal during shutdown", async () => {
		const { runtimeHost, exitSpy, cleanup, eof, signal } = await startWithSlowDispose();
		try {
			eof();
			await vi.waitFor(() => expect(runtimeHost.dispose).toHaveBeenCalledTimes(1));
			signal();
			signal();
			expect(exitSpy).toHaveBeenCalledTimes(1);
			expect(exitSpy).toHaveBeenCalledWith(143);
		} finally {
			await cleanup();
		}
	});
});
