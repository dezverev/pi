import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { type Api, type AssistantMessage, contentText, type ImageContent, type Model } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/compat";
import { DEFAULT_THINKING_LEVEL } from "../defaults.ts";
import type { AppendUsageHandler } from "../extensions/index.ts";
import { emitSessionShutdownEvent } from "../extensions/runner.ts";
import {
	createToolNameMatcher,
	LIST_MCP_RESOURCE_TEMPLATES_TOOL,
	LIST_MCP_RESOURCES_TOOL,
	READ_MCP_RESOURCE_TOOL,
} from "../mcp-servers.ts";
import type { ModelRuntime } from "../model-runtime.ts";
import { createAgentSession } from "../sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../session-manager.ts";
import type { SettingsManager } from "../settings-manager.ts";
import { type ChildActivity, createChildActivity, recordChildUsage } from "./activity.ts";
import { getImplementationInstructions } from "./implementation-prompt.ts";
import { SUBAGENT_NAMES, type SubagentName } from "./names.ts";
import {
	createSubagentSettings,
	getSubagentModels,
	loadSidetaskProfile,
	loadSubagentProfile,
	sidetaskSelection,
} from "./profile.ts";
import { readProjectSubagentModel } from "./project-model.ts";

import type { RustSymbols } from "./rust-symbols.ts";
import { type IssuedContext, selectedContext } from "./selected-context.ts";
import type { SidetaskRunner } from "./sidetask.ts";
import type { TaskContext } from "./task-manager.ts";

export interface ChildEnvironment {
	taskContext?: TaskContext;
	checkProfile?: (model: string, thinking: string) => void;
	takeQueuedRuntime?: () => ModelRuntime | undefined;
	allowImplementationDebugging?: boolean;
	allowReadSubagent: boolean;
	excludedTools?: readonly string[];
	rustSymbols: RustSymbols;
	agentDir: string;
	cwd: string;
	model?: Model<Api>;
	persist: boolean;
	blockImages: boolean;
	blockToolImages?: boolean;
	appendUsage: AppendUsageHandler;
}

export type ChildModelResolutionFailure =
	| "invalid-project-model"
	| "unavailable-project-model"
	| "unavailable-global-model"
	| "no-available-model";

export type ChildResult = ChildActivity & {
	sessionFile?: string;
	isolated: boolean;
	durationMs: number;
	stopReason?: AssistantMessage["stopReason"];
	modelResolutionFailure?: ChildModelResolutionFailure;
} & (
		| { status: "completed"; text: string }
		| { status: "failed" | "aborted" | "timeout" | "loop_detected"; text: string }
	);

class ChildModelResolutionError extends Error {
	readonly modelResolutionFailure: ChildModelResolutionFailure;

	constructor(modelResolutionFailure: ChildModelResolutionFailure, message: string) {
		super(message);
		this.name = "ChildModelResolutionError";
		this.modelResolutionFailure = modelResolutionFailure;
	}
}

type ChildTask = {
	lens?: Parameters<TaskContext["child"]>[2];
	prompt: string;
	cwd?: string;
	images?: ImageContent[];
} & (
	| { name: "implementationsubagent" }
	| { name: Exclude<SubagentName, "implementationsubagent">; instructions: string }
);

const ROLE_TOOLS: Record<SubagentName, readonly string[]> = {
	readsubagent: ["read", "grep", "find", "ls", "codemode"],
	vettingagents: ["read", "bash", "grep", "find", "ls", "readsubagent"],
	implementationsubagent: ["read", "bash", "edit", "write", "grep", "find", "ls", "readsubagent"],
	debuggersubagent: ["read", "bash", "grep", "find", "ls", "readsubagent"],
	"visual-critic": [],
};

type SidetaskAuthority = Pick<Parameters<typeof loadSidetaskProfile>[0], "parentModel" | "parentThinking"> & {
	enabled: boolean;
	/** Host checks native definition identity and callability, not merely the active names. */
	nativeCallable: ReadonlySet<string>;
};

type ResearchTask = {
	name: "sidetask";
	prompt: string;
	selected?: ReturnType<typeof selectedContext>;
	cwd?: never;
	images?: never;
	load: (
		signal: AbortSignal,
		onRuntimeCreated: (runtime: ModelRuntime) => void,
	) => Promise<{
		services: Awaited<ReturnType<typeof loadSidetaskProfile>>;
		tools: string[];
		canDebug: false;
		rustTool: undefined;
	}>;
};

/** Capture permissions synchronously before enqueueing. Bind the runner to the manager's root context at dispatch. */
export function admitSidetask(
	environment: ChildEnvironment,
	authority: () => SidetaskAuthority,
	issuer?: IssuedContext,
) {
	if (environment.taskContext) throw new Error("Nested sidetask is not allowed");
	const root = { ...environment, persist: false, blockImages: true, blockToolImages: true, allowReadSubagent: false };
	const current = () => {
		const { enabled, nativeCallable, parentModel, parentThinking } = authority();
		if (!enabled) throw new Error("Sidetask is disabled or not callable");
		return {
			name: "sidetask" as const,
			cwd: root.cwd,
			parentAgentDir: root.agentDir,
			parentModel,
			parentThinking,
			nativeCallable,
		};
	};
	const issued = issuer && Object.freeze({ ...issuer });
	const first = current();
	const { reference, source, effort, tools } = sidetaskSelection(first);
	const ceiling = new Set(tools.filter((name) => first.nativeCallable.has(name)));
	const bind =
		(context: TaskContext): SidetaskRunner =>
		async ({ instructions, prompt, selectedTurns }, signal, onProgress) => {
			if (selectedTurns !== undefined && (!issued || source !== "parent"))
				throw new Error(
					"Inherited context requires the issuing parent without role or project overrides. Use explicit context.",
				);
			const selected = selectedTurns !== undefined && issued ? selectedContext(issued, selectedTurns) : undefined;
			const task: ResearchTask = {
				selected,
				name: "sidetask",
				prompt,
				async load(workerSignal, onRuntimeCreated) {
					const dispatch = current();
					const allowed = new Set([...ceiling].filter((name) => dispatch.nativeCallable.has(name)));
					const services = await loadSidetaskProfile({
						...dispatch,
						issuingRuntime: selected ? issued?.runtime : undefined,
						instructions,
						signal: workerSignal,
						onRuntimeCreated,
					});
					const { model, thinkingLevel, settingsManager } = services;
					if (
						model.provider !== reference.provider ||
						model.id !== reference.model ||
						thinkingLevel !== clampThinkingLevel(model, effort)
					)
						throw new Error("sidetask profile changed after admission");
					const latest = current();
					return {
						services,
						canDebug: false,
						rustTool: undefined,
						tools: (settingsManager.getDefaultTools() ?? []).filter(
							(name) => allowed.has(name) && latest.nativeCallable.has(name),
						),
					};
				},
			};
			const result = await runWorker(
				task,
				{
					...root,
					taskContext: context,
					checkProfile: (model, thinking) => context.selectProfile?.(model, thinking),
				},
				signal,
				onProgress,
			);
			return selected ? { ...result, selection: selected.stats() } : result;
		};
	return Object.assign(bind, {
		model: `${reference.provider}/${reference.model}`,
		thinking: effort,
		recheck(selectedTurns?: number | "fork") {
			const latest = sidetaskSelection({
				...current(),
				issuingRuntime: selectedTurns !== undefined ? issued?.runtime : undefined,
			});
			if (
				latest.source !== source ||
				latest.reference.provider !== reference.provider ||
				latest.reference.model !== reference.model ||
				latest.effort !== effort
			)
				throw new Error("sidetask profile changed after admission");
			if (selectedTurns !== undefined) {
				if (!issued || source !== "parent") throw new Error("Inherited context requires the issuing parent");
				selectedContext(issued, selectedTurns);
			}
		},
	});
}

export async function runChildAgent(
	task: ChildTask,
	environment: ChildEnvironment,
	parentSignal?: AbortSignal,
	onProgress?: (activity: ChildActivity) => void,
): Promise<ChildResult> {
	return runWorker(task, environment, parentSignal, onProgress);
}

async function runWorker(
	task: ChildTask | ResearchTask,
	environment: ChildEnvironment,
	parentSignal?: AbortSignal,
	onProgress?: (activity: ChildActivity) => void,
): Promise<ChildResult> {
	if (!environment.taskContext) {
		if (task.name === "sidetask") throw new Error("Sidetask requires managed execution");
		return executeChild(task, environment, parentSignal, onProgress);
	}
	return environment.taskContext.child(
		task.name,
		async (context) => {
			const signal = parentSignal ? AbortSignal.any([parentSignal, context.signal]) : context.signal;
			const cleanup: WorkerCleanup = {};
			const receipts = { incomplete: false };
			let cleanupFailed = false;
			let result: ChildResult | undefined;
			const attempt = async (step?: () => unknown, accounting = false) => {
				try {
					await step?.();
				} catch {
					cleanupFailed = true;
					if (accounting) receipts.incomplete = true;
				}
			};
			try {
				result = await executeChild(
					task,
					{ ...environment, taskContext: context },
					signal,
					(snapshot) => {
						const { model, usage, latestOutputChars, toolCalls } = snapshot;
						context.update(
							{
								...usage,
								model,
								latestOutputChars,
								calls: toolCalls.length,
								errors: toolCalls.filter((call) => call.isError).length,
							},
							toolCalls,
						);
						try {
							onProgress?.(snapshot);
						} catch {
							// A foreground observer cannot invalidate the worker.
						}
					},
					cleanup,
				);
			} finally {
				await attempt(() => context.drainChildren());
				await attempt(cleanup.unsubscribe);
				await attempt(cleanup.unlink);
				await attempt(cleanup.shutdown);
				await attempt(cleanup.drain, true);
				await attempt(() => {
					if (cleanup.manager)
						recordChildUsage(cleanup.manager.getEntries(), task.name, environment.appendUsage, receipts);
				}, true);
				await attempt(cleanup.flush);
				await attempt(cleanup.dispose);
				context.finishChild(
					cleanupFailed || result?.status !== "completed",
					receipts,
					cleanupFailed ? "failed" : result?.status,
				);
			}
			if (!cleanupFailed && !receipts.incomplete) return result;
			const reason = receipts.incomplete ? "accounting incomplete" : "child cleanup failed";
			return { ...result, status: "failed" as const, text: `${reason}: ${result.text}` };
		},
		"lens" in task ? task.lens : undefined,
	);
}

interface WorkerCleanup {
	manager?: SessionManager;
	unsubscribe?: () => void;
	unlink?: () => void;
	shutdown?: () => Promise<boolean>;
	drain?: () => Promise<void>;
	flush?: () => Promise<void>;
	dispose?: () => void;
}

async function loadSpecialist(
	task: ChildTask,
	environment: ChildEnvironment,
	cwd: string,
	signal: AbortSignal,
	onRuntimeCreated?: (runtime: ModelRuntime) => void,
) {
	const profile = { name: task.name, cwd, parentAgentDir: environment.agentDir, signal };
	const settingsManager = createSubagentSettings(profile);
	const isImplementation = task.name === "implementationsubagent";
	const allowDebugging = isImplementation && environment.allowImplementationDebugging === true;
	const rustTool = task.name === "readsubagent" ? environment.rustSymbols.toolFor(cwd) : undefined;
	const defaults = [...ROLE_TOOLS[task.name]];
	if (rustTool) defaults.push(rustTool.name);
	if (allowDebugging) defaults.push("debuggersubagent");
	const tools = settingsManager.getDefaultTools(defaults) ?? defaults;
	// Modifiers resolve exact names first. A remaining wildcard must not undo an explicit removal.
	const canDebug =
		allowDebugging &&
		!createToolNameMatcher(environment.excludedTools ?? [])("debuggersubagent") &&
		(tools.includes("debuggersubagent") ||
			(createToolNameMatcher(tools)("debuggersubagent") &&
				!settingsManager.getSettings().defaultTools?.includes("-debuggersubagent")));
	const instructions = isImplementation ? getImplementationInstructions(canDebug) : task.instructions;
	const services = await loadSubagentProfile(
		{
			...profile,
			instructions,
			queuedRuntime: environment.takeQueuedRuntime?.(),
			onRuntimeCreated,
		},
		settingsManager,
	);
	const { modelRuntime } = services;
	if (environment.blockToolImages) settingsManager.applyOverrides({ images: { blockImages: true } });
	const model = selectModel(
		task.name,
		getSubagentModels(task.name, modelRuntime),
		settingsManager,
		readProjectModel(environment.cwd, task.name),
		environment.model,
	);
	return { services: { ...services, model }, tools, canDebug, rustTool };
}

async function executeChild(
	task: ChildTask | ResearchTask,
	environment: ChildEnvironment,
	parentSignal?: AbortSignal,
	onProgress?: (activity: ChildActivity) => void,
	cleanup?: WorkerCleanup,
): Promise<ChildResult> {
	const timeoutMinutes = task.name === "visual-critic" ? 5 : task.name === "implementationsubagent" ? 45 : 30;
	const timeout = AbortSignal.timeout(
		Math.max(0, Math.min(timeoutMinutes * 60_000, (environment.taskContext?.deadline ?? Infinity) - Date.now())),
	);
	const signal = parentSignal ? AbortSignal.any([timeout, parentSignal]) : timeout;
	const activity = createChildActivity();
	const startedAt = performance.now();
	try {
		signal.throwIfAborted();
		const cwd = resolve(environment.cwd, task.cwd ?? ".");
		if (!(await stat(cwd)).isDirectory()) throw new Error(`Not a directory: ${cwd}`);
		const track = (runtime: ModelRuntime) => {
			if (cleanup) cleanup.flush = () => runtime.settleCredentialWrites();
		};
		const isImplementation = task.name === "implementationsubagent";
		const research = task.name === "sidetask";
		const { services, tools, canDebug, rustTool } = research
			? await task.load(signal, track)
			: await loadSpecialist(task, environment, cwd, signal, cleanup ? track : undefined);
		const { agentDir, modelRuntime, settingsManager, model } = services;
		const reference = `${model.provider}/${model.id}`;
		const expected = cleanup
			? "thinkingLevel" in services
				? services.thinkingLevel
				: workerThinking(model, settingsManager)
			: undefined;
		if (expected) environment.checkProfile?.(reference, expected);
		activity.selectModel(reference);
		onProgress?.(activity.snapshot());
		if (task.images && (environment.blockImages || settingsManager.getBlockImages())) {
			throw new Error("Images are blocked by Pi settings; no visual review was performed.");
		}

		const isDebugger = task.name === "debuggersubagent";
		const canScout =
			(task.name === "vettingagents" || isImplementation || isDebugger) && environment.allowReadSubagent;
		const excludeTools: string[] = SUBAGENT_NAMES.filter(
			(name) => !(name === "readsubagent" && canScout) && !(name === "debuggersubagent" && canDebug),
		);
		if (isImplementation || isDebugger || task.name === "readsubagent") {
			excludeTools.push(...(environment.excludedTools ?? []));
		}
		if (isImplementation || isDebugger) excludeTools.push("promptenrichsubagent");
		if (isDebugger) excludeTools.push("edit", "write");
		// Ordinary Pi allowlists implicitly retain deferred MCP tools. These role defaults must not
		// expose them without explicit selection. Keep explicit tool_search loadouts intact.
		if (
			(("scoutBatching" in services && services.scoutBatching && tools.includes("codemode")) ||
				isImplementation ||
				isDebugger ||
				research) &&
			!tools.includes("tool_search") &&
			!tools.some((name) => name.startsWith("mcp__"))
		) {
			excludeTools.push(
				"mcp__*",
				...[LIST_MCP_RESOURCES_TOOL, LIST_MCP_RESOURCE_TEMPLATES_TOOL, READ_MCP_RESOURCE_TOOL].filter(
					(name) => !tools.includes(name),
				),
			);
		}
		const sessionDir = settingsManager.getSessionDir();
		const sessionManager =
			environment.persist && task.name !== "visual-critic"
				? SessionManager.create(cwd, sessionDir ? resolve(cwd, sessionDir) : getDefaultSessionDir(cwd, agentDir))
				: SessionManager.inMemory(cwd);
		if (cleanup) {
			cleanup.manager = sessionManager;
			signal.throwIfAborted();
		}
		const { provider, id } = model;
		const { session } = await createAgentSession({
			subagentHost: "worker",
			sidetaskWorker: research,
			inheritedStream:
				research && task.selected
					? (model, context, options) => {
							signal.throwIfAborted();
							checkSession();
							if (model.provider !== provider || model.id !== id || (options?.reasoning ?? "off") !== expected)
								throw new Error("Inherited worker profile changed");
							return task.selected!.stream(model, context, options);
						}
					: undefined,
			workerTaskContext: environment.taskContext,
			...services,
			subagentAgentDir: environment.agentDir,
			blockSubagentToolImages: environment.blockToolImages,
			rustSymbols: environment.rustSymbols,
			customTools: rustTool ? [rustTool] : undefined,
			sessionManager,
			model,
			tools,
			excludeTools,
		});
		const checkSession = () => {
			if (session.model?.provider !== provider || session.model.id !== id || session.thinkingLevel !== expected)
				throw new Error(`${task.name} worker profile changed after admission`);
		};
		if (cleanup) {
			if (!research || !task.selected)
				modelRuntime.guardWorkerRequests((request, thinking) => {
					signal.throwIfAborted();
					checkSession();
					if (request.provider !== provider || request.id !== id || thinking !== expected)
						throw new Error(`${task.name} request profile changed after admission`);
				});
			cleanup.dispose = () => session.dispose();
			cleanup.drain = () => session.drainWorkerUsage();
			cleanup.shutdown = () =>
				emitSessionShutdownEvent(session.extensionRunner, { type: "session_shutdown", reason: "quit" });
			signal.throwIfAborted();
		}
		const stop = () => {
			void session.abort();
		};
		signal.addEventListener("abort", stop, { once: true });
		if (cleanup) cleanup.unlink = () => signal.removeEventListener("abort", stop);
		let final: AssistantMessage | undefined;
		let interrupted: { status: "failed" | "loop_detected"; text: string } | undefined;
		const repeated = createLoopCheck();
		const unsubscribe = session.subscribe((event) => {
			if (activity.record(event)) onProgress?.(activity.snapshot());
			if (event.type === "message_end" && event.message.role === "assistant") {
				final = event.message;
				if (repeated(final)) {
					interrupted = {
						status: "loop_detected",
						text: "Child repeated the same tool-calling turn or two-turn cycle three times.",
					};
					stop();
				}
			}
			if (event.type === "message_end" && event.message.role === "user" && task.images) {
				const attached = Array.isArray(event.message.content)
					? event.message.content.filter((part) => part.type === "image").length
					: 0;
				if (attached !== task.images.length) {
					interrupted = {
						status: "failed",
						text: "Not all requested images could be attached. No visual review was performed.",
					};
					stop();
				}
			}
		});
		if (cleanup) cleanup.unsubscribe = unsubscribe;
		try {
			await session.bindExtensions({ mode: "print" });
			signal.throwIfAborted();
			const loader = services.resourceLoader;
			const isolated =
				tools.length === 0 &&
				session.getCallableToolNames().length === 0 &&
				loader.getAgentsFiles().agentsFiles.length === 0 &&
				loader.getExtensions().extensions.every((extension) => extension.path.startsWith("builtin:"));
			if (cleanup) checkSession();
			await session.prompt(task.prompt, {
				expandPromptTemplates: false,
				images: task.images,
				preflightSignal: signal,
			});
			const details = {
				...activity.snapshot(),
				sessionFile: session.sessionFile,
				isolated,
				durationMs: performance.now() - startedAt,
				stopReason: final?.stopReason,
			};
			if (signal.aborted) return { ...details, ...abortResult(timeout) };
			if (interrupted) return { ...details, ...interrupted };
			const reply = final ? contentText(final.content, "") : "";
			// A normally stopped critic turn goes through report validation even when its reply is blank.
			if (final?.stopReason === "stop" && task.name === "visual-critic")
				return { ...details, status: "completed", text: reply };
			const text = reply.trim();
			if (final?.stopReason === "stop" && text) return { ...details, status: "completed", text };
			return {
				...details,
				status: "failed",
				text:
					final?.errorMessage ??
					`No complete report (stop: ${final?.stopReason ?? "none"}).${text ? `\n\nPartial output:\n${text}` : ""}`,
			};
		} finally {
			if (!cleanup) {
				unsubscribe();
				signal.removeEventListener("abort", stop);
				try {
					await emitSessionShutdownEvent(session.extensionRunner, { type: "session_shutdown", reason: "quit" });
				} finally {
					// Harvest persisted accounting, including nested scouts and extension shutdown usage.
					session.dispose();
					recordChildUsage(sessionManager.getEntries(), task.name, environment.appendUsage);
					await modelRuntime.settleCredentialWrites();
				}
			}
		}
	} catch (error) {
		const details = {
			...activity.snapshot(),
			isolated: false,
			durationMs: performance.now() - startedAt,
		};
		if (signal.aborted) return { ...details, ...abortResult(timeout) };
		return {
			...details,
			status: "failed",
			text: errorMessage(error),
			...(error instanceof ChildModelResolutionError
				? { modelResolutionFailure: error.modelResolutionFailure }
				: {}),
		};
	}
}

function readProjectModel(cwd: string, name: SubagentName): ReturnType<typeof readProjectSubagentModel> {
	try {
		return readProjectSubagentModel(cwd, name);
	} catch (error) {
		throw new ChildModelResolutionError("invalid-project-model", errorMessage(error));
	}
}

export function workerThinking(model: Model<Api>, settings: SettingsManager) {
	return clampThinkingLevel(
		model,
		settings.getModelThinkingLevel(model.provider, model.id) ??
			settings.getDefaultThinkingLevel() ??
			DEFAULT_THINKING_LEVEL,
	);
}

export function selectModel(
	name: SubagentName,
	available: readonly Model<Api>[],
	settings: SettingsManager,
	project: ReturnType<typeof readProjectSubagentModel>,
	parent?: Model<Api>,
): Model<Api> {
	const find = (provider: string, id: string) =>
		available.find((model) => model.provider === provider && model.id === id);
	if (project) {
		const model = find(project.provider, project.model);
		if (!model)
			throw new ChildModelResolutionError(
				"unavailable-project-model",
				`${name}: no available ${name === "visual-critic" ? "vision-capable " : ""}model matching the configured project model ${project.provider}/${project.model}. Update or reset /${name} model default.`,
			);
		return model;
	}
	const provider = settings.getDefaultProvider();
	const id = settings.getDefaultModel();
	const model =
		id || provider
			? available.find((model) => (!provider || model.provider === provider) && (!id || model.id === id))
			: (find("openai", "gpt-6.2-sol") ?? (parent && find(parent.provider, parent.id)));
	if (!model)
		throw new ChildModelResolutionError(
			id || provider ? "unavailable-global-model" : "no-available-model",
			`${name}: no available ${name === "visual-critic" ? "vision-capable " : ""}model${id || provider ? ` matching ${[provider, id].filter(Boolean).join("/")}` : ""}. Update or reset /${name} globalmodel, or set defaultProvider and defaultModel in the role's settings.json.`,
		);
	return model;
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function abortResult(timeout: AbortSignal): { status: "timeout" | "aborted"; text: string } {
	return timeout.aborted
		? { status: "timeout", text: "Child deadline exceeded." }
		: { status: "aborted", text: "Child execution cancelled." };
}

function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_key, element: unknown) => {
		if (!element || typeof element !== "object" || Array.isArray(element)) return element;
		return Object.fromEntries(Object.entries(element).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
	});
}

function createLoopCheck(): (message: AssistantMessage) => boolean {
	const history: string[] = [];
	return (message) => {
		if (!message.content.some((block) => block.type === "toolCall")) {
			history.length = 0;
			return false;
		}
		const actions = message.content.map((block) =>
			block.type === "toolCall"
				? [block.type, block.name, block.arguments]
				: [block.type, (block.type === "text" ? block.text : block.thinking).trim().replace(/\s+/gu, " ")],
		);
		const signature = createHash("sha256").update(canonicalJson(actions)).digest("hex");
		history.push(signature);
		if (history.length > 6) history.shift();
		return (
			(history.length >= 3 && history.slice(-3).every((item) => item === signature)) ||
			(history.length === 6 && history.every((item, index) => item === history[index % 2]))
		);
	};
}
