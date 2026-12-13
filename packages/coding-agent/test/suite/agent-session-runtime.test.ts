import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse } from "node:path";
import { normalizeContext } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall, registerFauxProvider } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentSession, SubagentHost } from "../../src/core/agent-session.ts";
import {
	type CreateAgentSessionRuntimeFactory,
	createAgentSessionFromServices,
	createAgentSessionRuntime,
	createAgentSessionServices,
} from "../../src/core/agent-session-runtime.ts";
import { AuthStorage } from "../../src/core/auth-storage.ts";
import type { CacheWarmer } from "../../src/core/cache-warmer.ts";
import { MissingSessionCwdError } from "../../src/core/session-cwd.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import type { SubagentTaskManager, TaskRequest } from "../../src/core/subagents/task-manager.ts";
import type {
	AgentToolResult,
	ExtensionAPI,
	ExtensionFactory,
	SessionBeforeForkEvent,
	SessionBeforeSwitchEvent,
	SessionShutdownEvent,
	SessionStartEvent,
} from "../../src/index.ts";

interface SessionTestSeam {
	_cacheWarmer: CacheWarmer;
	_appendUsage: AgentSession["_appendUsage"];
}

type RecordedSessionEvent =
	| SessionBeforeSwitchEvent
	| SessionBeforeForkEvent
	| SessionShutdownEvent
	| SessionStartEvent;

describe("AgentSessionRuntime characterization", () => {
	const cleanups: Array<() => Promise<void> | void> = [];

	afterEach(async () => {
		while (cleanups.length > 0) {
			await cleanups.pop()?.();
		}
	});

	async function createRuntimeForTest(
		extensionFactory: ExtensionFactory,
		options?: {
			cwd?: string;
			sessionDir?: string;
			inMemory?: boolean;
			managed?: boolean;
			bootstrapModel?: boolean;
			bootstrapThinkingLevel?: boolean;
			subagentHost?: SubagentHost;
		},
	) {
		const tempDir =
			options?.cwd ?? join(tmpdir(), `pi-runtime-suite-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(tempDir, { recursive: true });
		if (options?.managed)
			writeFileSync(join(tempDir, "settings.json"), JSON.stringify({ subagentExecutionMode: "managed" }));

		const faux = registerFauxProvider({
			models: [
				{ id: "faux-1", reasoning: true },
				{ id: "faux-2", reasoning: false },
			],
		});
		faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three")]);

		const authStorage = AuthStorage.inMemory();
		await authStorage.modify(faux.getModel().provider, async () => ({ type: "api_key", key: "faux-key" }));

		const runtimeOptions = {
			agentDir: tempDir,
			authStorage,
			model: options?.bootstrapModel === false ? undefined : faux.getModel(),
			thinkingLevel: options?.bootstrapThinkingLevel === false ? undefined : undefined,
			resourceLoaderOptions: {
				extensionFactories: [
					(pi: ExtensionAPI) => {
						pi.registerProvider(faux.getModel().provider, {
							baseUrl: faux.getModel().baseUrl,
							apiKey: "faux-key",
							api: faux.api,
							models: faux.models.map((registeredModel) => ({
								id: registeredModel.id,
								name: registeredModel.name,
								api: registeredModel.api,
								reasoning: registeredModel.reasoning,
								input: registeredModel.input,
								cost: registeredModel.cost,
								contextWindow: registeredModel.contextWindow,
								maxTokens: registeredModel.maxTokens,
							})),
						});
						extensionFactory(pi);
					},
				],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
			},
		};
		const createRuntime: CreateAgentSessionRuntimeFactory = async ({
			cwd,
			sessionManager,
			sessionStartEvent,
			subagentHost,
		}) => {
			const services = await createAgentSessionServices({
				...runtimeOptions,
				cwd,
			});
			return {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
					subagentHost,
					model: runtimeOptions.model,
					thinkingLevel: runtimeOptions.thinkingLevel,
				})),
				services,
				diagnostics: services.diagnostics,
			};
		};
		const runtime = await createAgentSessionRuntime(createRuntime, {
			cwd: tempDir,
			agentDir: tempDir,
			subagentHost: options?.subagentHost,
			sessionManager: options?.inMemory
				? SessionManager.inMemory(tempDir)
				: SessionManager.create(tempDir, options?.sessionDir),
		});
		await runtime.session.bindExtensions({});

		cleanups.push(async () => {
			await runtime.dispose();
			faux.unregister();
			if (existsSync(tempDir)) {
				rmSync(tempDir, { recursive: true, force: true });
			}
		});

		return { runtime, faux, tempDir };
	}

	it.each([
		["interactive", true],
		["rpc", true],
		["print", false],
		["json", false],
		["sdk-long-lived", true],
		["worker", false],
	] as const)("preserves %s host across replacement and reload", async (subagentHost, detached) => {
		const { runtime } = await createRuntimeForTest(() => {}, { subagentHost });
		const previous = runtime.session;
		await previous.settingsManager.saveSubagentExecution({ subagentExecutionMode: "managed" });
		expect(previous.effectiveSubagentExecution.mode).toBe("legacy");
		await runtime.newSession();
		const { session } = runtime;
		expect(session).not.toBe(previous);
		expect(session.subagentHost).toBe(subagentHost);
		expect(session.supportsDetachedSubagents).toBe(detached);
		const expected = subagentHost === "worker" ? "legacy" : "managed";
		expect(session.effectiveSubagentExecution.mode).toBe(expected);
		expect(!!session.subagentTaskManager).toBe(expected === "managed");
		await session.reload();
		expect(!!session.subagentTaskManager).toBe(expected === "managed");
		expect(session.effectiveSubagentExecution.mode).toBe(expected);
	});

	function request(manager: SubagentTaskManager): TaskRequest<void> {
		return {
			owner: manager.owner,
			turnId: "turn",
			callId: "call",
			runId: "run",
			role: "readsubagent",
			title: "Read",
			model: "faux",
			thinking: "low",
			cwd: ".",
			recheck() {},
			async execute() {
				return { state: "completed", value: undefined };
			},
		};
	}

	it("holds admission through preflight, vetoes busy movement, and rotates only on commit", async () => {
		let veto = true;
		const { runtime } = await createRuntimeForTest((pi) => {
			pi.on("session_before_tree", async () => ({ cancel: veto }));
		});
		const { session } = runtime;
		const sm = session.sessionManager;
		expect(session.subagentTaskManager).toBeUndefined();
		await session.settingsManager.saveSubagentExecution({ subagentExecutionMode: "managed" });
		await session.reload({
			beforeSessionStart: () => {
				const candidate = session.subagentTaskManager!;
				expect(session.effectiveSubagentExecution.mode).toBe("legacy");
				expect(() => candidate.foreground(request(candidate))).toThrow(/Inactive/);
			},
		});
		const manager = session.subagentTaskManager!;
		const target = sm.appendMessage({ role: "user", content: "first", timestamp: Date.now() });
		sm.appendMessage({ role: "user", content: "second", timestamp: Date.now() });
		expect(() => sm.branch(target)).toThrow(/leased/);
		const gate = session.beginOwnerTransition()!;
		expect(() => manager.foreground(request(manager))).toThrow(/Inactive/);
		gate.release();
		const ticket = manager.reserve(request(manager));
		const beforeTeardown = vi.fn();
		await expect(session.reload({ beforeTeardown })).rejects.toThrow(/busy/);
		await expect(session.navigateTree(target)).rejects.toThrow(/busy/);
		expect(beforeTeardown).not.toHaveBeenCalled();
		ticket.rollback();
		expect((await session.navigateTree(target)).cancelled).toBe(true);
		expect(session.subagentTaskManager).toBe(manager);
		await manager.foreground({ ...request(manager), callId: "again" }).completion;
		const warmer = (session as unknown as SessionTestSeam)._cacheWarmer;
		const start = vi.spyOn(warmer, "start");
		const stale = warmer.captureStart();
		veto = false;
		await session.navigateTree(target);
		stale({} as never, () => true);
		expect(start).not.toHaveBeenCalled();
		expect(sm.getLeafId()).toBe(sm.getEntry(target)?.parentId);
		const next = session.subagentTaskManager!;
		expect(next.owner.epoch).toBeGreaterThan(manager.owner.epoch);
		expect(() => manager.foreground(request(manager))).toThrow(/Inactive/);
		const oldStart = warmer.captureStart();
		await session.settingsManager.saveSubagentExecution({ subagentExecutionMode: "legacy" });
		await session.reload();
		oldStart({} as never, () => true);
		expect(start).not.toHaveBeenCalled();
		expect(() => next.foreground(request(next))).toThrow(/Inactive/);
		expect(session.subagentTaskManager).toBeUndefined();
		sm.branch(target);
	});

	it("rejects busy replacements before hooks or copies and holds admission across a delayed veto", async () => {
		const entered = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const hook = vi.fn(async () => {
			entered.resolve();
			await resume.promise;
			return { cancel: true };
		});
		const { runtime, tempDir } = await createRuntimeForTest((pi) => {
			pi.on("session_before_switch", hook);
			pi.on("session_before_fork", hook);
		});
		const { session } = runtime;
		await session.settingsManager.saveSubagentExecution({ subagentExecutionMode: "managed" });
		await session.reload();
		const manager = session.subagentTaskManager!;
		const source = join(tempDir, "incoming.jsonl");
		writeFileSync(source, "{}");
		const destination = join(session.sessionManager.getSessionDir(), "incoming.jsonl");
		const invalidate = vi.fn();
		runtime.setBeforeSessionInvalidate(invalidate);
		const ticket = manager.reserve(request(manager));
		await expect(runtime.newSession()).rejects.toThrow(/busy/);
		await expect(runtime.switchSession(source)).rejects.toThrow(/busy/);
		await expect(runtime.fork("missing")).rejects.toThrow(/busy/);
		await expect(runtime.importFromJsonl(source)).rejects.toThrow(/busy/);
		expect(hook).not.toHaveBeenCalled();
		ticket.rollback();
		const pending = runtime.importFromJsonl(source);
		await entered.promise;
		expect(() => manager.reserve(request(manager))).toThrow(/Inactive/);
		await expect(runtime.newSession()).rejects.toThrow(/in progress/);
		expect(() => session.sessionManager.resetLeaf()).toThrow(/leased/);
		resume.resolve();
		expect(await pending).toEqual({ cancelled: true });
		expect(await runtime.fork("missing")).toEqual({ cancelled: true });
		expect(existsSync(destination)).toBe(false);
		expect(invalidate).not.toHaveBeenCalled();
		expect(runtime.session).toBe(session);
		await manager.foreground({ ...request(manager), callId: "after-veto" }).completion;
	});

	it.each([false, true])(
		"forks only after preflight and replaces the managed generation (memory: %s)",
		async (inMemory) => {
			const { runtime } = await createRuntimeForTest(() => {}, { subagentHost: "rpc", inMemory });
			const { session } = runtime;
			await session.settingsManager.saveSubagentExecution({ subagentExecutionMode: "managed" });
			await session.reload();
			await session.prompt("first");
			const manager = session.subagentTaskManager!;
			await expect(runtime.fork("missing")).rejects.toThrow(/Invalid entry/);
			const leaf = session.sessionManager.getLeafId()!;
			const shutdown = vi.spyOn(session, "shutdown");
			const oldId = session.sessionManager.getSessionId();
			expect(await runtime.fork(leaf, { position: "at" })).toMatchObject({ cancelled: false });
			expect(shutdown).toHaveBeenCalledOnce();
			expect(runtime.session.subagentHost).toBe("rpc");
			expect(runtime.session.subagentTaskManager!.owner.namespace).not.toBe(manager.owner.namespace);
			expect(runtime.session.sessionManager.getSessionId()).not.toBe(oldId);
			expect(runtime.session.sessionManager.getEntry(leaf)).toBeDefined();
			expect(() => runtime.session.sessionManager.resetLeaf()).toThrow(/leased/);
			expect(() => manager.reserve(request(manager))).toThrow(/Inactive/);
		},
	);

	async function delayedPrompt(hook: "input" | "before_agent_start" | "context") {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const { runtime } = await createRuntimeForTest(
			(pi) => {
				const block = async () => {
					entered.resolve();
					await release.promise;
				};
				if (hook === "input") pi.on("input", block);
				else if (hook === "before_agent_start") pi.on("before_agent_start", block);
				else pi.on("context", block);
			},
			{ managed: true },
		);
		const { session } = runtime;
		const warmer = (session as unknown as SessionTestSeam)._cacheWarmer;
		const start = vi.spyOn(warmer, "start");
		const stream = vi.spyOn(runtime.services.modelRuntime, "streamSimple");
		const prompt = session.prompt("delayed");
		await entered.promise;
		return { runtime, session, warmer, stream, start, prompt, release };
	}

	it.each(["input", "before_agent_start", "context"] as const)(
		"holds the managed owner through delayed %s on shutdown",
		async (hook) => {
			const { session, warmer, stream, start, prompt, release } = await delayedPrompt(hook);
			const signal = session.agent.signal;
			const drain = vi.spyOn(warmer, "drain");
			const settled = vi.fn();
			const done = session.shutdown().then(settled);
			try {
				await expect(session.prompt("late")).rejects.toThrow(/closed/);
				expect(drain).toHaveBeenCalledOnce();
				expect(settled).not.toHaveBeenCalled();
				expect(() => session.sessionManager.resetLeaf()).toThrow(/leased/);
				if (hook === "context") expect(signal?.aborted).toBe(true);
			} finally {
				release.resolve();
			}
			if (hook === "context") await prompt;
			else await expect(prompt).rejects.toThrow(/closed/);
			await done;
			expect(session.isIdle).toBe(true);
			session.sessionManager.newSession();
			expect(stream).not.toHaveBeenCalled();
			expect(start).not.toHaveBeenCalled();
		},
	);

	it("fences quit during context projection and rejects a retained SDK stream after owner release", async () => {
		const { runtime, session, stream, start, prompt, release } = await delayedPrompt("context");
		const retained = session.agent.streamFunction;
		const invalidate = vi.fn();
		runtime.setBeforeSessionInvalidate(invalidate);
		const done = runtime.dispose();
		try {
			await expect(session.prompt("late")).rejects.toThrow(/closed/);
			expect(invalidate).not.toHaveBeenCalled();
			expect(() => session.sessionManager.resetLeaf()).toThrow(/leased/);
		} finally {
			release.resolve();
		}
		await Promise.all([done, prompt]);
		expect(invalidate).toHaveBeenCalledOnce();
		session.sessionManager.newSession();
		await expect(retained(session.agent.state.model, normalizeContext({ messages: [] }))).rejects.toThrow(/closed/);
		expect(stream).not.toHaveBeenCalled();
		expect(start).not.toHaveBeenCalled();
	});

	it("invalidates the SDK warm start captured before a delayed context hook, not the next request", async () => {
		const { session, warmer, stream, start, prompt, release } = await delayedPrompt("context");
		await warmer.drain();
		release.resolve();
		await prompt;
		expect(stream).toHaveBeenCalledOnce();
		expect(start).not.toHaveBeenCalled();
		await session.prompt("fresh");
		expect(stream).toHaveBeenCalledTimes(2);
		expect(start).toHaveBeenCalledOnce();
	});

	it.each(["new", "switch", "import", "fork", "memory fork"])(
		"drains an unpublished %s replacement on quit",
		async (method) => {
			const acquired = Promise.withResolvers<AgentSession>();
			const release = Promise.withResolvers<void>();
			const cleanup = Promise.withResolvers<void>();
			const { runtime } = await createRuntimeForTest(() => {}, {
				managed: true,
				inMemory: method === "memory fork",
			});
			const seam = runtime as unknown as { factory: CreateAgentSessionRuntimeFactory };
			const factory = seam.factory;
			vi.spyOn(seam, "factory").mockImplementation(async (options) => {
				const result = await factory(options);
				acquired.resolve(result.session);
				await release.promise;
				return result;
			});
			const old = runtime.session;
			await old.prompt("first");
			const shutdown = vi.spyOn(old, "shutdown");
			const oldSettle = vi.spyOn(old.modelRuntime, "settleCredentialWrites");
			const rebind = vi.fn();
			const invalidate = vi.fn();
			runtime.setRebindSession(rebind);
			runtime.setBeforeSessionInvalidate(invalidate);
			const transition =
				method === "new"
					? runtime.newSession()
					: method === "switch"
						? runtime.switchSession(old.sessionFile!)
						: method === "import"
							? runtime.importFromJsonl(old.sessionFile!)
							: runtime.fork(old.sessionManager.getLeafId()!, { position: "at" });
			const candidate = await acquired.promise;
			const nextShutdown = vi.spyOn(candidate, "shutdown");
			const settle = vi.spyOn(candidate.modelRuntime, "settleCredentialWrites");
			const manager = candidate.subagentTaskManager!;
			const started = Promise.withResolvers<AbortSignal>();
			const ticket = manager.foreground({
				...request(manager),
				async execute({ signal }) {
					started.resolve(signal);
					await cleanup.promise;
					return { state: "completed", value: undefined };
				},
			});
			const signal = await started.promise;
			const done = runtime.dispose();
			const finished = vi.fn();
			void done.then(finished);
			try {
				expect(runtime.dispose()).toBe(done);
				await expect(runtime.newSession()).rejects.toThrow(/shutting down/);
				expect(finished).not.toHaveBeenCalled();
				release.resolve();
				await expect(transition).rejects.toThrow(/shutting down/);
				expect(signal.aborted).toBe(true);
				expect(settle).not.toHaveBeenCalled();
				expect(finished).not.toHaveBeenCalled();
			} finally {
				release.resolve();
				cleanup.resolve();
			}
			await done;
			await expect(ticket.completion).rejects.toThrow(/cancelled/);
			expect(runtime.dispose()).toBe(done);
			expect(runtime.session).toBe(old);
			expect(rebind).not.toHaveBeenCalled();
			expect(invalidate).toHaveBeenCalledOnce();
			expect(shutdown).toHaveBeenCalledOnce();
			expect(oldSettle).toHaveBeenCalledOnce();
			expect(nextShutdown).toHaveBeenCalledOnce();
			expect(settle).toHaveBeenCalledOnce();
			expect(() => manager.reserve(request(manager))).toThrow(/Inactive/);
			candidate.sessionManager.resetLeaf();
		},
	);

	it.each([true, false])(
		"joins outgoing shutdown once and settles credentials when quit wins (managed %s)",
		async (managed) => {
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			const hook = vi.fn(async () => {
				entered.resolve();
				await release.promise;
			});
			const { runtime } = await createRuntimeForTest(
				(pi) => {
					pi.on("session_shutdown", hook);
				},
				{ managed },
			);
			const settle = vi.spyOn(runtime.services.modelRuntime, "settleCredentialWrites");
			const factory = vi.spyOn(runtime as unknown as { factory: CreateAgentSessionRuntimeFactory }, "factory");
			const shutdown = vi.spyOn(runtime.session, "shutdown");
			const transition = runtime.newSession();
			await entered.promise;
			const done = runtime.dispose();
			release.resolve();
			await expect(transition).rejects.toThrow(/shutting down/);
			await done;
			expect(hook).toHaveBeenCalledOnce();
			expect(shutdown).toHaveBeenCalledOnce();
			expect(settle).toHaveBeenCalledOnce();
			expect(factory).not.toHaveBeenCalled();
		},
	);

	it("does not wait on a replacement preflight hook to quit", async () => {
		const entered = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const { runtime } = await createRuntimeForTest(
			(pi) => {
				pi.on("session_before_switch", async () => {
					entered.resolve();
					await release.promise;
				});
			},
			{ managed: true },
		);
		const transition = runtime.newSession();
		await entered.promise;
		await runtime.dispose();
		release.resolve();
		await expect(transition).rejects.toThrow(/shutting down/);
	});

	it.each(["raw", "session", "runtime"])("fences until shutdown usage is recorded (%s)", async (method) => {
		const { runtime } = await createRuntimeForTest(() => {});
		const { session } = runtime;
		await session.settingsManager.saveSubagentExecution({ subagentExecutionMode: "managed" });
		await session.reload();
		const manager = session.subagentTaskManager!;
		const started = Promise.withResolvers<AbortSignal>();
		const cleanup = Promise.withResolvers<void>();
		const receipt = vi.fn();
		session.subscribe((event) => {
			if (event.type === "entry_appended" && event.entry.type === "usage") receipt();
		});
		const task = manager.foreground({
			...request(manager),
			async execute({ signal }) {
				started.resolve(signal);
				await cleanup.promise;
				(session as unknown as SessionTestSeam)._appendUsage({
					kind: "external",
					provider: "aux",
					model: "test",
					usage: {
						input: 1,
						output: 0,
						cacheRead: 0,
						cacheWrite: 0,
						totalTokens: 1,
						cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
					},
				});
				return { state: "completed", value: undefined };
			},
		});
		const signal = await started.promise;
		const abort = vi.spyOn(session.agent, "abort");
		const invalidate = vi.fn();
		runtime.setBeforeSessionInvalidate(invalidate);
		const settle = vi.spyOn(runtime.services.modelRuntime, "settleCredentialWrites");
		if (method === "raw") session.dispose();
		const done = method === "runtime" ? runtime.dispose() : session.shutdown();
		expect(abort).toHaveBeenCalledOnce();
		expect(signal.aborted).toBe(true);
		expect(() => manager.foreground(request(manager))).toThrow(/Inactive/);
		expect(() => session.sessionManager.resetLeaf()).toThrow(/leased/);
		if (method !== "runtime") expect(session.shutdown()).toBe(done);
		expect(invalidate).not.toHaveBeenCalled();
		expect(settle).not.toHaveBeenCalled();
		cleanup.resolve();
		await done;
		expect(receipt).toHaveBeenCalledOnce();
		expect(settle).toHaveBeenCalledOnce();
		expect(receipt).toHaveBeenCalledBefore(settle);
		if (method === "runtime") expect(settle).toHaveBeenCalledBefore(invalidate);
		await expect(task.completion).rejects.toThrow(/cancelled/);
		session.sessionManager.resetLeaf();
	});

	it("vetoes invalid settings before UI reset or shutdown, then publishes only the preflight snapshot", async () => {
		let shutdowns = 0;
		const { runtime, tempDir } = await createRuntimeForTest((pi) => {
			pi.on("session_shutdown", async () => {
				shutdowns++;
			});
		});
		const { session } = runtime;
		expect(session.subagentHost).toBe("sdk");
		expect(session.supportsDetachedSubagents).toBe(false);
		const original = session.effectiveSubagentExecution;
		const runner = session.extensionRunner;
		const tools = session.getActiveToolNames();
		let resets = 0;
		const beforeTeardown = () => {
			resets++;
		};
		const file = join(tempDir, "settings.json");
		for (const invalid of ["{", '{"subagentExecutionMode":"wrong"}']) {
			writeFileSync(file, invalid);
			await expect(session.reload({ beforeTeardown })).rejects.toThrow(/global subagent/);
		}
		expect(resets).toBe(0);
		expect(shutdowns).toBe(0);
		expect(session.extensionRunner).toBe(runner);
		expect(session.getActiveToolNames()).toEqual(tools);
		expect(session.effectiveSubagentExecution).toBe(original);
		writeFileSync(file, '{"subagentExecutionMode":"managed"}');
		await session.reload({
			beforeTeardown: async () => {
				await expect(session.reload()).rejects.toThrow(/in progress/);
				await expect(session.prompt("busy")).rejects.toThrow(/in progress/);
				writeFileSync(file, "{}");
			},
			beforeSessionStart: () => {
				expect(session.effectiveSubagentExecution).toBe(original);
			},
		});
		expect(shutdowns).toBe(1);
		expect(session.effectiveSubagentExecution.mode).toBe("managed");
		expect(Object.isFrozen(session.effectiveSubagentExecution)).toBe(true);
		expect(Object.isFrozen(session.effectiveSubagentExecution.tasks)).toBe(true);
		await session.reload();
		expect(session.effectiveSubagentExecution.mode).toBe("legacy");
	});

	it("keeps the interactive editor and extension UI intact on reload veto", async () => {
		const { InteractiveMode } = await import("../../src/modes/interactive/interactive-mode.ts");
		const { runtime, tempDir } = await createRuntimeForTest(() => {}, { subagentHost: "interactive" });
		writeFileSync(join(tempDir, "settings.json"), "{");
		const events: string[] = [];
		const reload = InteractiveMode.prototype as unknown as {
			showReloadBox(): void;
			handleReloadCommand(): Promise<void>;
		};
		const host = {
			session: runtime.session,
			resetExtensionUI: () => events.push("reset"),
			editorContainer: { clear: () => events.push("clear") },
			showError: (error: string) => events.push(error),
			showReloadBox: reload.showReloadBox,
		};
		await reload.handleReloadCommand.call(host);
		expect(events).toEqual([expect.stringContaining("Cannot reload global subagent settings")]);
	});

	it("requires restart after destructive failure without publishing managed settings", async () => {
		const { runtime } = await createRuntimeForTest(() => {});
		const { session } = runtime;
		await session.settingsManager.saveSubagentExecution({ subagentExecutionMode: "managed" });
		session.resourceLoader.reload = async () => {
			throw new Error("broken resources");
		};
		await expect(session.reload()).rejects.toThrow(/restart required: broken resources/);
		expect(session.effectiveSubagentExecution.mode).toBe("legacy");
		await expect(session.prompt("no")).rejects.toThrow(/restart required/);
		await expect(session.followUp("no")).rejects.toThrow(/restart required/);
		await expect(session.steer("no")).rejects.toThrow(/restart required/);
		await expect(session.reload()).rejects.toThrow(/restart required/);
	});

	it("persists message_end assistant replacements to the session manager", async () => {
		const { runtime } = await createRuntimeForTest((pi: ExtensionAPI) => {
			pi.on("message_end", (event) => {
				if (event.message.role !== "assistant") return;

				return {
					message: {
						...event.message,
						usage: {
							...event.message.usage,
							cost: {
								...event.message.usage.cost,
								total: 0.123,
							},
						},
					},
				};
			});
		});

		await runtime.session.prompt("hello");

		const sessionAssistant = runtime.session.messages.find((message) => message.role === "assistant");
		expect(sessionAssistant?.role).toBe("assistant");
		if (sessionAssistant?.role !== "assistant") {
			throw new Error("missing assistant message");
		}
		expect(sessionAssistant.usage.cost.total).toBe(0.123);

		const persistedAssistant = runtime.session.sessionManager
			.getEntries()
			.filter((entry) => entry.type === "message")
			.map((entry) => entry.message)
			.find((message) => message.role === "assistant");
		expect(persistedAssistant?.role).toBe("assistant");
		if (persistedAssistant?.role !== "assistant") {
			throw new Error("missing persisted assistant message");
		}
		expect(persistedAssistant.usage.cost.total).toBe(0.123);
	});

	it("settles the active response before session replacement", async () => {
		let toolStarted!: () => void;
		const toolStartedPromise = new Promise<void>((resolve) => {
			toolStarted = resolve;
		});
		const { runtime, faux } = await createRuntimeForTest((pi: ExtensionAPI) => {
			pi.registerTool({
				name: "block",
				label: "Block",
				description: "Blocks until aborted",
				parameters: Type.Object({}),
				execute: (_toolCallId, _params, signal) =>
					new Promise<AgentToolResult<unknown>>((resolve) => {
						toolStarted();
						signal?.addEventListener("abort", () =>
							resolve({ content: [{ type: "text", text: "tool aborted" }], details: {} }),
						);
					}),
			});
		});

		await runtime.session.prompt("hello");
		const firstSessionFile = runtime.session.sessionFile!;
		await runtime.newSession();
		await runtime.session.bindExtensions({});

		faux.setResponses([fauxAssistantMessage(fauxToolCall("block", {}), { stopReason: "toolUse" })]);
		const outgoingSession = runtime.session;
		const promptPromise = outgoingSession.prompt("start blocking tool");
		await toolStartedPromise;

		const switchResult = await runtime.switchSession(firstSessionFile);
		await promptPromise;

		expect(switchResult.cancelled).toBe(false);
		expect(runtime.session.sessionFile).toBe(firstSessionFile);
		// The outgoing session settled before replacement: the interrupted tool
		// call has a persisted tool result instead of dangling forever.
		const outgoingEntries = SessionManager.open(outgoingSession.sessionFile!)
			.getEntries()
			.filter((entry) => entry.type === "message");
		expect(outgoingEntries.map((entry) => entry.message.role)).toEqual([
			"system",
			"user",
			"assistant",
			"toolResult",
			"assistant",
		]);
	});

	it("keeps a custom session directory across resume, new session and fork", async () => {
		const cwd = join(tmpdir(), `pi-runtime-suite-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const sessionDir = join(cwd, "custom-sessions");
		const { runtime } = await createRuntimeForTest(() => {}, { cwd, sessionDir });
		await runtime.session.prompt("hello");
		const firstSessionFile = runtime.session.sessionFile!;
		await runtime.newSession();

		await runtime.switchSession(firstSessionFile);
		expect(runtime.session.sessionManager.getCustomSessionDir()).toBe(sessionDir);

		await runtime.newSession();
		expect(parse(runtime.session.sessionFile!).dir).toBe(sessionDir);

		await runtime.switchSession(firstSessionFile);
		await runtime.fork(runtime.session.sessionManager.getLeafId()!, { position: "at" });
		expect(parse(runtime.session.sessionFile!).dir).toBe(sessionDir);
	});

	it("clones a session continued in another cwd into that cwd", async () => {
		const cwd = join(tmpdir(), `pi-runtime-suite-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const sessionDir = join(cwd, "custom-sessions");
		const { runtime } = await createRuntimeForTest(() => {}, { cwd, sessionDir });
		const removedCwd = join(cwd, "removed");
		mkdirSync(removedCwd);
		const original = SessionManager.create(removedCwd, sessionDir);
		original.appendMessage({ role: "user", content: "hello", timestamp: Date.now() });
		rmSync(removedCwd, { recursive: true });

		await runtime.switchSession(original.getSessionFile()!, { cwdOverride: cwd });
		await runtime.fork(runtime.session.sessionManager.getLeafId()!, { position: "at" });

		expect(realpathSync(runtime.cwd)).toBe(realpathSync(cwd));
		expect(realpathSync(runtime.session.sessionManager.getHeader()!.cwd)).toBe(realpathSync(cwd));
	});

	// #11060
	it("leaves no copy behind when an import fails on a missing session cwd", async () => {
		const { runtime, tempDir } = await createRuntimeForTest(() => {});
		const sessionDir = runtime.session.sessionManager.getSessionDir();
		const importPath = join(tempDir, "import", "orphan.jsonl");
		mkdirSync(join(tempDir, "import"), { recursive: true });
		writeFileSync(
			importPath,
			`${JSON.stringify({
				type: "session",
				version: 3,
				id: "orphan",
				timestamp: new Date().toISOString(),
				cwd: join(tempDir, "renamed-away"),
			})}\n`,
		);

		await expect(runtime.importFromJsonl(importPath)).rejects.toBeInstanceOf(MissingSessionCwdError);
		expect(existsSync(join(sessionDir, "orphan.jsonl"))).toBe(false);

		await runtime.importFromJsonl(importPath, tempDir);
		expect(runtime.session.sessionFile).toBe(join(sessionDir, "orphan.jsonl"));
		expect(existsSync(join(sessionDir, "orphan-1.jsonl"))).toBe(false);
	});

	it("preserves an existing session when importing a file with the same name", async () => {
		const { runtime, tempDir } = await createRuntimeForTest(() => {});
		const sessionDir = runtime.session.sessionManager.getSessionDir();
		const importDir = join(tempDir, "import");
		const filename = "collision.jsonl";
		const storedPath = join(sessionDir, filename);
		const importPath = join(importDir, filename);
		const storedSession = `${JSON.stringify({
			type: "session",
			version: 3,
			id: "stored",
			timestamp: new Date().toISOString(),
			cwd: tempDir,
		})}\n`;
		const importedSession = `${JSON.stringify({
			type: "session",
			version: 3,
			id: "imported",
			timestamp: new Date().toISOString(),
			cwd: tempDir,
		})}\n`;
		mkdirSync(sessionDir, { recursive: true });
		mkdirSync(importDir, { recursive: true });
		writeFileSync(storedPath, storedSession);
		writeFileSync(importPath, importedSession);

		await runtime.importFromJsonl(importPath);

		expect(readFileSync(storedPath, "utf8")).toBe(storedSession);
		expect(runtime.session.sessionFile).not.toBe(storedPath);
		expect(readFileSync(runtime.session.sessionFile!, "utf8")).toContain('"id":"imported"');
	});

	it("emits session_before_switch and session_start for new and resume flows", async () => {
		const events: RecordedSessionEvent[] = [];
		const { runtime } = await createRuntimeForTest((pi: ExtensionAPI) => {
			pi.on("session_before_switch", (event) => {
				events.push(event);
			});
			pi.on("session_shutdown", (event) => {
				events.push(event);
			});
			pi.on("session_start", (event) => {
				events.push(event);
			});
		});

		expect(events).toEqual([{ type: "session_start", reason: "startup" }]);
		events.length = 0;

		await runtime.session.prompt("hello");
		const originalSessionFile = runtime.session.sessionFile;
		const originalSession = runtime.session;

		const newSessionResult = await runtime.newSession();
		expect(newSessionResult.cancelled).toBe(false);
		await runtime.session.bindExtensions({});
		expect(runtime.session).not.toBe(originalSession);
		expect(runtime.session.messages).toEqual([]);
		const secondSessionFile = runtime.session.sessionFile;
		expect(events).toEqual([
			{ type: "session_before_switch", reason: "new", targetSessionFile: undefined },
			{ type: "session_shutdown", reason: "new", targetSessionFile: secondSessionFile },
			{ type: "session_start", reason: "new", previousSessionFile: originalSessionFile },
		]);

		events.length = 0;

		const switchResult = await runtime.switchSession(originalSessionFile!);
		expect(switchResult.cancelled).toBe(false);
		await runtime.session.bindExtensions({});
		expect(events).toEqual([
			{ type: "session_before_switch", reason: "resume", targetSessionFile: originalSessionFile },
			{ type: "session_shutdown", reason: "resume", targetSessionFile: originalSessionFile },
			{ type: "session_start", reason: "resume", previousSessionFile: secondSessionFile },
		]);
	});

	it("honors session_before_switch cancellation for new and resume", async () => {
		const events: RecordedSessionEvent[] = [];
		let cancelReason: "new" | "resume" | undefined;
		const { runtime } = await createRuntimeForTest((pi: ExtensionAPI) => {
			pi.on("session_before_switch", (event) => {
				events.push(event);
				if (event.reason === cancelReason) {
					return { cancel: true };
				}
			});
			pi.on("session_start", (event) => {
				events.push(event);
			});
		});

		await runtime.session.prompt("hello");
		const originalSessionFile = runtime.session.sessionFile;

		cancelReason = "new";
		const newResult = await runtime.newSession();
		expect(newResult.cancelled).toBe(true);
		expect(runtime.session.sessionFile).toBe(originalSessionFile);

		events.length = 0;
		const otherDir = join(tmpdir(), `pi-runtime-other-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(otherDir, { recursive: true });
		const otherSession = SessionManager.create(otherDir);
		otherSession.appendMessage({ role: "user", content: [{ type: "text", text: "other" }], timestamp: Date.now() });
		const otherSessionFile = otherSession.getSessionFile();
		cancelReason = "resume";
		const resumeResult = await runtime.switchSession(otherSessionFile!);
		expect(resumeResult.cancelled).toBe(true);
		expect(runtime.session.sessionFile).toBe(originalSessionFile);
	});

	it("emits session_before_fork and session_start and honors cancellation", async () => {
		const events: RecordedSessionEvent[] = [];
		let cancelNextFork = false;
		const { runtime } = await createRuntimeForTest((pi: ExtensionAPI) => {
			pi.on("session_before_fork", (event) => {
				events.push(event);
				if (cancelNextFork) {
					cancelNextFork = false;
					return { cancel: true };
				}
			});
			pi.on("session_shutdown", (event) => {
				events.push(event);
			});
			pi.on("session_start", (event) => {
				events.push(event);
			});
		});

		events.length = 0;
		await runtime.session.prompt("hello");
		const userMessage = runtime.session.getUserMessagesForForking()[0]!;
		const previousSessionFile = runtime.session.sessionFile;

		const successResult = await runtime.fork(userMessage.entryId);
		expect(successResult.cancelled).toBe(false);
		expect(successResult.selectedText).toBe("hello");
		await runtime.session.bindExtensions({});
		expect(events).toEqual([
			{ type: "session_before_fork", entryId: userMessage.entryId, position: "before" },
			{ type: "session_shutdown", reason: "fork", targetSessionFile: runtime.session.sessionFile },
			{ type: "session_start", reason: "fork", previousSessionFile },
		]);
		const sessionFileName = parse(runtime.session.sessionFile!).name;
		expect(sessionFileName.endsWith(`_${runtime.session.sessionId}`)).toBe(true);

		events.length = 0;
		cancelNextFork = true;
		const cancelResult = await runtime.fork(userMessage.entryId);
		expect(cancelResult).toEqual({ cancelled: true });
		expect(events).toEqual([{ type: "session_before_fork", entryId: userMessage.entryId, position: "before" }]);

		events.length = 0;
		cancelNextFork = true;
		const cancelAtResult = await runtime.fork("missing-entry", { position: "at" });
		expect(cancelAtResult).toEqual({ cancelled: true });
		expect(events).toEqual([{ type: "session_before_fork", entryId: "missing-entry", position: "at" }]);
	});

	it("reports why an unflushed session cannot be forked", async () => {
		const { runtime } = await createRuntimeForTest(() => {});
		const sessionFile = runtime.session.sessionFile;
		const leafId = runtime.session.sessionManager.getLeafId();
		expect(sessionFile).toBeDefined();
		expect(existsSync(sessionFile!)).toBe(false);
		expect(leafId).toBeTruthy();

		await expect(runtime.fork(leafId!, { position: "at" })).rejects.toThrow(
			"This session has not been saved yet. Send a message before cloning or forking it.",
		);
	});

	it("duplicates the current active branch when forking at the current position", async () => {
		const { runtime } = await createRuntimeForTest(() => {});
		await runtime.session.prompt("hello");
		await runtime.session.prompt("again");

		const beforeMessages = runtime.session.messages.map((message) => ({
			role: message.role,
			text:
				message.role === "user"
					? typeof message.content === "string"
						? message.content
						: message.content
								.filter((part): part is { type: "text"; text: string } => part.type === "text")
								.map((part) => part.text)
								.join("")
					: undefined,
		}));
		const previousSessionFile = runtime.session.sessionFile;
		const leafId = runtime.session.sessionManager.getLeafId();
		expect(leafId).toBeTruthy();

		const result = await runtime.fork(leafId!, { position: "at" });
		expect(result).toEqual({ cancelled: false, selectedText: undefined });
		expect(runtime.session.sessionFile).not.toBe(previousSessionFile);
		expect(
			runtime.session.messages.map((message) => ({
				role: message.role,
				text:
					message.role === "user"
						? typeof message.content === "string"
							? message.content
							: message.content
									.filter((part): part is { type: "text"; text: string } => part.type === "text")
									.map((part) => part.text)
									.join("")
						: undefined,
			})),
		).toEqual(beforeMessages);
	});

	it("duplicates the current active branch in-memory when forking at the current position", async () => {
		const tempDir = join(tmpdir(), `pi-runtime-suite-in-memory-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(tempDir, { recursive: true });

		const faux = registerFauxProvider({
			models: [
				{ id: "faux-1", reasoning: true },
				{ id: "faux-2", reasoning: false },
			],
		});
		faux.setResponses([fauxAssistantMessage("one"), fauxAssistantMessage("two"), fauxAssistantMessage("three")]);

		const authStorage = AuthStorage.inMemory();
		await authStorage.modify(faux.getModel().provider, async () => ({ type: "api_key", key: "faux-key" }));

		const runtimeOptions = {
			agentDir: tempDir,
			authStorage,
			model: faux.getModel(),
			resourceLoaderOptions: {
				extensionFactories: [
					(pi: ExtensionAPI) => {
						pi.registerProvider(faux.getModel().provider, {
							baseUrl: faux.getModel().baseUrl,
							apiKey: "faux-key",
							api: faux.api,
							models: faux.models.map((registeredModel) => ({
								id: registeredModel.id,
								name: registeredModel.name,
								api: registeredModel.api,
								reasoning: registeredModel.reasoning,
								input: registeredModel.input,
								cost: registeredModel.cost,
								contextWindow: registeredModel.contextWindow,
								maxTokens: registeredModel.maxTokens,
							})),
						});
					},
				],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
			},
		};
		const createRuntime: CreateAgentSessionRuntimeFactory = async ({ cwd, sessionManager, sessionStartEvent }) => {
			const services = await createAgentSessionServices({
				...runtimeOptions,
				cwd,
			});
			return {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
					model: runtimeOptions.model,
				})),
				services,
				diagnostics: services.diagnostics,
			};
		};
		const runtime = await createAgentSessionRuntime(createRuntime, {
			cwd: tempDir,
			agentDir: tempDir,
			sessionManager: SessionManager.inMemory(tempDir),
		});
		await runtime.session.bindExtensions({});
		cleanups.push(async () => {
			await runtime.dispose();
			faux.unregister();
			if (existsSync(tempDir)) {
				rmSync(tempDir, { recursive: true, force: true });
			}
		});

		await runtime.session.prompt("hello");
		await runtime.session.prompt("again");

		const beforeMessages = runtime.session.messages.map((message) => ({
			role: message.role,
			text:
				message.role === "user"
					? typeof message.content === "string"
						? message.content
						: message.content
								.filter((part): part is { type: "text"; text: string } => part.type === "text")
								.map((part) => part.text)
								.join("")
					: undefined,
		}));
		const leafId = runtime.session.sessionManager.getLeafId();
		expect(leafId).toBeTruthy();
		expect(runtime.session.sessionFile).toBeUndefined();

		const result = await runtime.fork(leafId!, { position: "at" });
		expect(result).toEqual({ cancelled: false, selectedText: undefined });
		expect(runtime.session.sessionFile).toBeUndefined();
		expect(
			runtime.session.messages.map((message) => ({
				role: message.role,
				text:
					message.role === "user"
						? typeof message.content === "string"
							? message.content
							: message.content
									.filter((part): part is { type: "text"; text: string } => part.type === "text")
									.map((part) => part.text)
									.join("")
						: undefined,
			})),
		).toEqual(beforeMessages);
	});

	it("throws when forking with an invalid entry id", async () => {
		const { runtime } = await createRuntimeForTest(() => {});
		await expect(runtime.fork("missing-entry")).rejects.toThrow("Invalid entry ID for forking");
	});

	it("updates the runtime session cwd on cross-cwd session replacement", async () => {
		const firstDir = join(tmpdir(), `pi-runtime-cwd-a-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		const secondDir = join(tmpdir(), `pi-runtime-cwd-b-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		mkdirSync(firstDir, { recursive: true });
		mkdirSync(secondDir, { recursive: true });
		const { runtime, faux, tempDir } = await createRuntimeForTest(() => {}, { cwd: firstDir });
		const otherAuthStorage = AuthStorage.inMemory();
		await otherAuthStorage.modify(faux.getModel().provider, async () => ({ type: "api_key", key: "faux-key" }));
		const otherRuntimeOptions = {
			agentDir: tempDir,
			authStorage: otherAuthStorage,
			resourceLoaderOptions: {
				extensionFactories: [
					(pi: ExtensionAPI) => {
						pi.registerProvider(faux.getModel().provider, {
							baseUrl: faux.getModel().baseUrl,
							apiKey: "faux-key",
							api: faux.api,
							models: faux.models.map((registeredModel) => ({
								id: registeredModel.id,
								name: registeredModel.name,
								api: registeredModel.api,
								reasoning: registeredModel.reasoning,
								input: registeredModel.input,
								cost: registeredModel.cost,
								contextWindow: registeredModel.contextWindow,
								maxTokens: registeredModel.maxTokens,
							})),
						});
					},
				],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
			},
		};
		const createOtherRuntime: CreateAgentSessionRuntimeFactory = async ({
			cwd,
			sessionManager,
			sessionStartEvent,
		}) => {
			const services = await createAgentSessionServices({
				...otherRuntimeOptions,
				cwd,
			});
			return {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
				})),
				services,
				diagnostics: services.diagnostics,
			};
		};
		const otherRuntime = await createAgentSessionRuntime(createOtherRuntime, {
			cwd: secondDir,
			agentDir: tempDir,
			sessionManager: SessionManager.create(secondDir),
		});
		cleanups.push(async () => {
			await otherRuntime.dispose();
		});
		await otherRuntime.session.prompt("other");
		const otherSessionFile = otherRuntime.session.sessionFile!;

		await runtime.switchSession(otherSessionFile);

		expect(realpathSync(runtime.session.sessionManager.getCwd())).toBe(realpathSync(secondDir));
		expect(realpathSync(runtime.cwd)).toBe(realpathSync(secondDir));
	});

	it("restores model and thinking state from the destination session", async () => {
		const { runtime, faux, tempDir } = await createRuntimeForTest(() => {}, {
			bootstrapModel: false,
			bootstrapThinkingLevel: false,
		});
		const otherDir = join(tempDir, "other");
		mkdirSync(otherDir, { recursive: true });
		const otherAuthStorage = AuthStorage.inMemory();
		await otherAuthStorage.modify(faux.getModel().provider, async () => ({ type: "api_key", key: "faux-key" }));
		const otherRuntimeOptions = {
			agentDir: tempDir,
			authStorage: otherAuthStorage,
			resourceLoaderOptions: {
				extensionFactories: [
					(pi: ExtensionAPI) => {
						pi.registerProvider(faux.getModel().provider, {
							baseUrl: faux.getModel().baseUrl,
							apiKey: "faux-key",
							api: faux.api,
							models: faux.models.map((registeredModel) => ({
								id: registeredModel.id,
								name: registeredModel.name,
								api: registeredModel.api,
								reasoning: registeredModel.reasoning,
								input: registeredModel.input,
								cost: registeredModel.cost,
								contextWindow: registeredModel.contextWindow,
								maxTokens: registeredModel.maxTokens,
							})),
						});
					},
				],
				noSkills: true,
				noPromptTemplates: true,
				noThemes: true,
			},
		};
		const createOtherRuntime: CreateAgentSessionRuntimeFactory = async ({
			cwd,
			sessionManager,
			sessionStartEvent,
		}) => {
			const services = await createAgentSessionServices({
				...otherRuntimeOptions,
				cwd,
			});
			return {
				...(await createAgentSessionFromServices({
					services,
					sessionManager,
					sessionStartEvent,
				})),
				services,
				diagnostics: services.diagnostics,
			};
		};
		const otherRuntime = await createAgentSessionRuntime(createOtherRuntime, {
			cwd: otherDir,
			agentDir: tempDir,
			sessionManager: SessionManager.create(otherDir),
		});
		cleanups.push(async () => {
			await otherRuntime.dispose();
		});
		await otherRuntime.session.setModel(faux.getModel("faux-2")!);
		otherRuntime.session.setThinkingLevel("off");
		await otherRuntime.session.prompt("hello");
		const targetSessionFile = otherRuntime.session.sessionFile!;

		await runtime.switchSession(targetSessionFile);

		expect(runtime.session.model?.id).toBe("faux-2");
		expect(runtime.session.thinkingLevel).toBe("off");
	});
});
