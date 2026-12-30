import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type Api,
	type AssistantMessage,
	createAssistantMessageEventStream,
	type Model,
	normalizeContext,
	type SimpleStreamOptions,
} from "@earendil-works/pi-ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { type Settings, SettingsManager } from "../src/core/settings-manager.ts";
import { createModelRegistry, getModelRuntime } from "./model-runtime-test-utils.ts";

describe("createAgentSession stream options", () => {
	let tempDir: string;
	let cwd: string;
	let agentDir: string;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), "pi-sdk-stream-options-"));
		cwd = join(tempDir, "project");
		agentDir = join(tempDir, "agent");
		mkdirSync(cwd, { recursive: true });
		mkdirSync(agentDir, { recursive: true });
	});

	afterEach(() => {
		if (tempDir) {
			rmSync(tempDir, { recursive: true, force: true });
		}
	});

	function createModel(api: Api): Model<Api> {
		return {
			id: "capture-model",
			name: "Capture Model",
			api,
			provider: "capture-provider",
			baseUrl: "https://capture.invalid/v1",
			reasoning: false,
			input: ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: 128000,
			maxTokens: 4096,
			headers: { "x-model": "model" },
		};
	}

	function createDoneMessage(api: Api, promptTokens = 0): AssistantMessage {
		return {
			role: "assistant",
			content: [{ type: "text", text: "ok" }],
			api,
			provider: "capture-provider",
			model: "capture-model",
			usage: {
				input: 0,
				output: 0,
				cacheRead: promptTokens,
				cacheWrite: 0,
				totalTokens: promptTokens,
				cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
			},
			stopReason: "stop",
			timestamp: Date.now(),
		};
	}

	function createDoneStream(api: Api, promptTokens = 0) {
		const stream = createAssistantMessageEventStream();
		stream.end(createDoneMessage(api, promptTokens));
		return stream;
	}

	async function captureStreamOptions(
		api: Api,
		settings: Partial<Settings>,
		requestOptions: SimpleStreamOptions = {},
		extensionFactory?: ExtensionFactory,
		providerEvent?: unknown,
	): Promise<SimpleStreamOptions | undefined> {
		const model = createModel(api);
		const settingsManager = SettingsManager.inMemory(settings);
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			extensionFactories: extensionFactory ? [extensionFactory] : [],
		});
		await resourceLoader.reload();

		const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
		await authStorage.modify(model.provider, async () => ({ type: "api_key", key: "test-api-key" }));
		const modelRegistry = await createModelRegistry(authStorage, join(agentDir, "models.json"));
		let capturedOptions: SimpleStreamOptions | undefined;

		modelRegistry.registerProvider(model.provider, {
			api,
			headers: { "x-provider": "provider" },
			streamSimple: (requestModel, _context, providerOptions) => {
				capturedOptions = providerOptions;
				if (providerEvent === undefined) return createDoneStream(api);

				const stream = createAssistantMessageEventStream();
				void (async () => {
					await providerOptions?.onProviderStreamEvent?.(providerEvent, requestModel);
					stream.end(createDoneMessage(api));
				})();
				return stream;
			},
		});

		const modelRuntime = getModelRuntime(modelRegistry);
		const sessionManager = SessionManager.inMemory(cwd);
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model,
			modelRuntime,
			settingsManager,
			sessionManager,
			resourceLoader,
		});

		try {
			if (providerEvent === undefined) {
				const stream = await session.agent.streamFunction(
					model,
					normalizeContext({ messages: [] }),
					requestOptions,
				);
				await stream.result();
			} else {
				await session.prompt("test");
			}
			return capturedOptions;
		} finally {
			session.dispose();
			modelRegistry.unregisterProvider(model.provider);
		}
	}

	async function createCacheWarmingSession(populate?: (manager: SessionManager, model: Model<Api>) => void) {
		const model: Model<Api> = {
			...createModel("anthropic-messages"),
			cost: { input: 10, output: 50, cacheRead: 0.25, cacheWrite: 12.5 },
			promptCache: { short: 300 },
		};
		const authStorage = AuthStorage.create(join(agentDir, "auth.json"));
		await authStorage.modify(model.provider, async () => ({ type: "api_key", key: "test-api-key" }));
		const modelRegistry = await createModelRegistry(authStorage, join(agentDir, "models.json"));
		let providerCalls = 0;
		modelRegistry.registerProvider(model.provider, {
			api: model.api,
			streamSimple: () => {
				providerCalls++;
				return createDoneStream(model.api, 100_000);
			},
		});
		const sessionManager = SessionManager.inMemory(cwd);
		populate?.(sessionManager, model);
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model,
			modelRuntime: getModelRuntime(modelRegistry),
			settingsManager: SettingsManager.inMemory({ cacheWarming: "idle" }),
			sessionManager,
		});
		return {
			session,
			providerCalls: () => providerCalls,
			dispose: () => {
				session.dispose();
				modelRegistry.unregisterProvider(model.provider);
			},
		};
	}

	async function createContextSession(mode: "legacy" | "managed") {
		const model = createModel("anthropic-messages");
		const auth = AuthStorage.create(join(agentDir, "auth.json"));
		const runtime = getModelRuntime(await createModelRegistry(auth, join(agentDir, "models.json")));
		const dispatched: Model<Api>[] = [];
		await runtime.initializeProviders(() => {
			runtime.registerProvider(model.provider, {
				api: model.api,
				apiKey: "test-api-key",
				baseUrl: model.baseUrl,
				models: [{ ...model, headers: undefined }],
				streamSimple: (requestModel) => {
					dispatched.push(requestModel);
					return createDoneStream(model.api);
				},
			});
			for (const [provider, id] of [
				["routing/test", "model"],
				["routing", "test/model"],
			]) {
				runtime.registerVirtualModel({ provider, id, name: id, route: () => ({ model, thinkingLevel: "off" }) });
			}
		});
		const physical = runtime.getPhysicalModel(model.provider, model.id)!;
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model: physical,
			modelRuntime: runtime,
			settingsManager: SettingsManager.inMemory({
				subagentExecutionMode: mode,
				subagentTasks: { sidetask: true },
			}),
			sessionManager: SessionManager.inMemory(cwd),
		});
		return { session, runtime, physical, dispatched };
	}

	it.each(["legacy", "managed"] as const)("raises only the provider window for %s SDK requests", async (mode) => {
		const { session, runtime, physical, dispatched } = await createContextSession(mode);
		const stream = vi.spyOn(runtime, "streamSimple");
		const auth = vi.spyOn(runtime, "getAuth");
		const guard = vi.fn();
		runtime.guardWorkerRequests(guard);
		try {
			session.setCompactContext(500_000);
			await session.prompt("test");
			expect(session.model).toBe(physical);
			expect(stream.mock.calls[0][0]).toBe(physical);
			expect(!!stream.mock.calls[0][3]).toBe(mode === "managed");
			expect(auth.mock.calls[0][0]).toBe(physical);
			expect(guard.mock.calls[0][0]).toBe(physical);
			expect(physical.contextWindow).toBe(128_000);
			expect(dispatched).toEqual([{ ...physical, contextWindow: 516_384 }]);

			const direct = await session.agent.streamFunction(physical, normalizeContext({ messages: [] }));
			await direct.result();
			expect(dispatched[1]).toBe(physical);
			session.setCompactContext(undefined);
			await session.prompt("reset");
			expect(dispatched[2]).toBe(physical);
		} finally {
			await session.shutdown();
		}
	});

	it("isolates virtual selections with the same slash-joined name on the same physical route", async () => {
		const { session, runtime, physical, dispatched } = await createContextSession("managed");
		const resolve = vi.spyOn(runtime, "resolveModel");
		const stream = vi.spyOn(runtime, "streamSimple");
		try {
			const first = runtime.getModel("routing/test", "model")!;
			await session.setModel(first);
			session.setCompactContext(500_000);
			await session.prompt("first");
			// The extension catalog creates a fresh model on every lookup. Compare to this exact route.
			const firstRoute = await resolve.mock.results[0].value;
			expect(firstRoute.model).toEqual(physical);
			expect(stream.mock.calls[0][0]).toBe(firstRoute.model);
			expect(dispatched[0].contextWindow).toBe(516_384);
			await session.setModel(runtime.getModel("routing", "test/model")!);
			expect(session.compactContext).toBeUndefined();
			await session.prompt("second");
			const secondRoute = await resolve.mock.results[1].value;
			expect(stream.mock.calls[1][0]).toBe(secondRoute.model);
			expect(dispatched[1]).toBe(secondRoute.model);
			session.setCompactContext(undefined);
			await session.setModel(first);
			expect(session.compactContext).toBe(500_000);
		} finally {
			await session.shutdown();
		}
	});

	it("schedules cache warming after a completed session request", async () => {
		const fixture = await createCacheWarmingSession();
		try {
			await fixture.session.prompt("test");
			expect(fixture.session.cacheWarmingStatus?.nextWarmAt).toBeGreaterThan(Date.now());

			// Equivalent shallow copies remain current, but removing the request prefix does not.
			fixture.session.agent.state.messages = [...fixture.session.agent.state.messages];
			fixture.session.agent.state.model = { ...fixture.session.agent.state.model };
			expect(fixture.session.cacheWarmingStatus?.nextWarmAt).toBeGreaterThan(Date.now());
			fixture.session.agent.state.messages = fixture.session.agent.state.messages.slice(1);
			expect(fixture.session.cacheWarmingStatus?.reason).toBe("conversation context changed");
		} finally {
			fixture.dispose();
		}
	});

	it("waits for the next request instead of restoring cache warming", async () => {
		const fixture = await createCacheWarmingSession((manager, model) => {
			manager.appendModelChange(model.provider, model.id);
			manager.appendThinkingLevelChange("off");
			manager.appendMessage({ role: "user", content: "test", timestamp: Date.now() - 60_000 });
			const assistant = { ...createDoneMessage(model.api, 100_000), timestamp: Date.now() - 59_000 };
			manager.appendMessage(assistant);
			manager.appendUsage("cache_warm", model.provider, model.id, assistant.usage);
		});
		try {
			expect(fixture.providerCalls()).toBe(0);
			expect(fixture.session.cacheWarmingStatus).toEqual({
				state: "inactive",
				reason: "waiting for first request",
			});
		} finally {
			fixture.dispose();
		}
	});

	it("forwards httpIdleTimeoutMs as timeoutMs for OpenAI Codex", async () => {
		const options = await captureStreamOptions("openai-codex-responses", { httpIdleTimeoutMs: 1234 });

		expect(options?.timeoutMs).toBe(1234);
	});

	it("defaults timeoutMs from httpIdleTimeoutMs for all providers", async () => {
		const options = await captureStreamOptions("openai-completions", { httpIdleTimeoutMs: 1234 });

		expect(options?.timeoutMs).toBe(1234);
	});

	it("lets request timeoutMs override httpIdleTimeoutMs for OpenAI Codex", async () => {
		const options = await captureStreamOptions(
			"openai-codex-responses",
			{ httpIdleTimeoutMs: 1234 },
			{ timeoutMs: 0 },
		);

		expect(options?.timeoutMs).toBe(0);
	});

	it("forwards websocketConnectTimeoutMs from settings", async () => {
		const options = await captureStreamOptions("openai-codex-responses", { websocketConnectTimeoutMs: 1234 });

		expect(options?.websocketConnectTimeoutMs).toBe(1234);
	});

	it("lets request websocketConnectTimeoutMs override settings", async () => {
		const options = await captureStreamOptions(
			"openai-codex-responses",
			{ websocketConnectTimeoutMs: 1234 },
			{ websocketConnectTimeoutMs: 0 },
		);

		expect(options?.websocketConnectTimeoutMs).toBe(0);
	});

	it("forwards provider retry settings", async () => {
		const options = await captureStreamOptions("openai-completions", {
			retry: { provider: { maxRetries: 2, maxRetryDelayMs: 3000 } },
		});

		expect(options?.maxRetries).toBe(2);
		expect(options?.maxRetryDelayMs).toBe(3000);
	});

	// #20: hosted tool progress can be visible only on the raw provider stream.
	it.each(["normal", "inherited", "explicit", "direct"])("observes raw progress on %s requests", async (path) => {
		const model = createModel("openai-responses");
		const auth = AuthStorage.create(join(agentDir, "auth.json"));
		await auth.modify(model.provider, async () => ({ type: "api_key", key: "test-api-key" }));
		const registry = await createModelRegistry(auth, join(agentDir, "models.json"));
		const source = createAssistantMessageEventStream();
		const started = Promise.withResolvers<void>();
		const dispatch = vi.fn((_model: Model<Api>, _context: unknown, _options?: SimpleStreamOptions) => {
			started.resolve();
			return source;
		});
		const worker = path === "inherited" || path === "explicit";
		const provider = vi.fn((...args: Parameters<typeof dispatch>) => dispatch(...args));
		registry.registerProvider(model.provider, { api: model.api, streamSimple: provider });
		const sessionManager = SessionManager.inMemory(cwd);
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			model,
			modelRuntime: getModelRuntime(registry),
			settingsManager: SettingsManager.inMemory(),
			sessionManager,
			tools: [],
			subagentHost: worker ? "worker" : "sdk",
			sidetaskWorker: path === "inherited",
			inheritedStream: path === "inherited" ? dispatch : undefined,
			explicitWorker: path === "explicit" ? { stream: dispatch, beforeTool: vi.fn() } : undefined,
		});
		vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
		try {
			const events: string[] = [];
			session.subscribe((event) => {
				if (event.type === "response_waiting") throw new Error("broken observer");
			});
			session.subscribe((event) => {
				if (event.type === "response_waiting") events.push(event.waiting ? "waiting" : "resumed");
				if (event.type === "auto_retry_start") events.push("retry");
			});
			const result = Promise.resolve();
			const callback = vi.fn((_data: unknown, _model: Model<Api>) => {
				events.push("callback");
				return result;
			});
			session.agent.onProviderStreamEvent = callback;
			const direct = path === "direct";
			const request = { sessionId: sessionManager.getSessionId(), onProviderStreamEvent: callback };
			const completion = direct
				? (await session.agent.streamFunction(model, normalizeContext({ messages: [] }), request)).result()
				: session.prompt("test");
			await started.promise;
			const messageCount = session.messages.length;
			const [requested, , options] = dispatch.mock.calls[0];
			await vi.advanceTimersByTimeAsync(180_000);
			expect(events).toEqual(direct ? [] : ["waiting"]);
			expect(options?.signal?.aborted).toBe(false);
			const raw = { type: "response.web_search_call.searching", item_id: "ws_1", output_index: 0 };
			expect(options?.onProviderStreamEvent?.(raw, requested)).toBe(result);
			expect(callback).toHaveBeenCalledExactlyOnceWith(raw, requested);
			expect(events).toEqual(direct ? ["callback"] : ["waiting", "resumed", "callback"]);
			expect(request.onProviderStreamEvent).toBe(callback);
			expect(session.agent.onProviderStreamEvent).toBe(callback);

			// Past the original hard deadline, the same request must still be live.
			await vi.advanceTimersByTimeAsync(421_000);
			expect(options?.signal?.aborted).toBe(false);
			source.end(createDoneMessage(model.api));
			await completion;
			expect(dispatch).toHaveBeenCalledOnce();
			expect(provider).toHaveBeenCalledTimes(worker ? 0 : 1);
			expect(events).toEqual(direct ? ["callback"] : ["waiting", "resumed", "callback", "waiting", "resumed"]);
			expect(session.messages.slice(messageCount)).toMatchObject(
				direct ? [] : [{ role: "assistant", stopReason: "stop" }],
			);
		} finally {
			vi.useRealTimers();
			session.dispose();
			registry.unregisterProvider(model.provider);
		}
	});

	// Regression test for #9784.
	it("forwards provider stream events to extensions", async () => {
		const providerEvent = { openrouter_metadata: { strategy: "direct" } };
		const extensionEvents: unknown[] = [];

		const options = await captureStreamOptions(
			"openai-completions",
			{},
			{},
			(pi) => {
				pi.on("provider_stream_event", (event) => {
					extensionEvents.push(event);
				});
			},
			providerEvent,
		);

		expect(options?.onProviderStreamEvent).toEqual(expect.any(Function));
		expect(extensionEvents).toEqual([
			{
				data: providerEvent,
				type: "provider_stream_event",
				provider: "capture-provider",
				api: "openai-completions",
				model: "capture-model",
			},
		]);
	});

	it("runs before_provider_headers on assembled headers without forwarding the transform", async () => {
		const options = await captureStreamOptions(
			"openai-completions",
			{},
			{ headers: { "x-explicit": "explicit" } },
			(pi) => {
				pi.on("before_provider_headers", (event) => {
					event.headers["x-hook"] = [
						event.headers["x-provider"],
						event.headers["x-model"],
						event.headers["x-explicit"],
					].join(":");
				});
			},
		);

		expect(options?.headers).toMatchObject({
			"x-provider": "provider",
			"x-model": "model",
			"x-explicit": "explicit",
			"x-hook": "provider:model:explicit",
		});
		expect(options).not.toHaveProperty("transformHeaders");
	});
});
