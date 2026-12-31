import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Agent } from "@earendil-works/pi-agent-core";
import {
	type Api,
	type AssistantMessage,
	contentText,
	type ImageContent,
	type Model,
	type Provider,
} from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/compat";
import { isCodemodeExecutor } from "../../extensions/codemode/identity.ts";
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
import { describeResponseStop, managedStopGuidance, type ResponseStop, responseStopFor } from "../response-watchdog.ts";
import { createAgentSession } from "../sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../session-manager.ts";
import { SettingsManager } from "../settings-manager.ts";
import { mutationObserver } from "../tools/file-mutation-queue.ts";
import {
	type ChildActivity,
	createChildActivity,
	type evidenceOnlyGuard,
	type LedgerTraceFailure,
	ledgerOnlyTrace,
	recordChildUsage,
	scoutTrace,
} from "./activity.ts";
import { customNativeTools } from "./custom-actions.ts";
import type { CustomAgentRunner } from "./custom-agent.ts";
import type { CustomAgentEntry } from "./custom-catalog.ts";
import { type CustomAgentRoute, selectCustomAgentModel } from "./custom-model.ts";
import { type CustomSpecialistHost, specialistDelegation } from "./custom-specialist.ts";
import { getImplementationInstructions } from "./implementation-prompt.ts";
import { SUBAGENT_NAMES, type SubagentName } from "./names.ts";
import {
	createRoleRuntime,
	createSubagentSettings,
	getSubagentModels,
	loadSidetaskProfile,
	loadSubagentProfile,
	researchResources,
	sidetaskSelection,
} from "./profile.ts";
import { readProjectSubagentModel } from "./project-model.ts";
import type { RustSymbols } from "./rust-symbols.ts";
import { type IssuedContext, selectedContext } from "./selected-context.ts";
import type { SidetaskRunner } from "./sidetask.ts";
import type { SplitReason, TaskContext } from "./task-manager.ts";
import { isFileObservation, workerObservations } from "./tool-progress.ts";

export interface ChildEnvironment {
	requireIsolation?: boolean;
	customHost?: CustomSpecialistHost;
	onDecomposition?: (reason: SplitReason) => void;
	onLegacyStop?: (role: string, stop: ResponseStop) => void;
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
	ledgerOnly?: true;
	ledgerOnlyFailure?: LedgerTraceFailure;
	sessionFile?: string;
	isolated: boolean;
	durationMs: number;
	stopReason?: AssistantMessage["stopReason"];
	responseStop?: ResponseStop;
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

const implementationTraces = new WeakMap<TaskContext, ReturnType<typeof ledgerOnlyTrace>>();

type ChildTask = {
	callId?: string;
	lens?: Parameters<TaskContext["child"]>[2];
	prompt: string;
	cwd?: string;
	images?: ImageContent[];
} & (
	| {
			name: "implementationsubagent";
			ledger?: { path: string; absolute: string };
			evidenceOnly?: ReturnType<typeof evidenceOnlyGuard>;
	  }
	| { name: Exclude<SubagentName, "implementationsubagent">; instructions: string }
);

const ROLE_TOOLS: Record<SubagentName, readonly string[]> = {
	readsubagent: ["read", "grep", "find", "ls", "codemode"],
	vettingagents: ["read", "bash", "grep", "find", "ls", "readsubagent"],
	implementationsubagent: ["read", "bash", "edit", "write", "grep", "find", "ls", "readsubagent"],
	debuggersubagent: ["read", "bash", "grep", "find", "ls", "readsubagent"],
	"visual-critic": [],
	goalanalyzer: [], // Only the restricted profile's concrete tools, never the raw role settings.
};

type SidetaskAuthority = Pick<Parameters<typeof loadSidetaskProfile>[0], "parentModel" | "parentThinking"> & {
	enabled: boolean;
	/** Host checks native definition identity and callability, not merely the active names. */
	nativeCallable: ReadonlySet<string>;
};

type ResearchTask = (
	| { name: "sidetask"; selected?: ReturnType<typeof selectedContext> }
	| {
			name: "custom_agent";
			selected?: ReturnType<typeof selectedContext>;
			commands?: readonly string[];
			check(tools: string[], model: Model<Api>, prepared?: Provider): void;
	  }
) & {
	prompt: string;
	cwd?: never;
	images?: never;
	load: (
		signal: AbortSignal,
		onRuntimeCreated: (runtime: ModelRuntime) => void,
	) => Promise<{
		services: Omit<Awaited<ReturnType<typeof loadSidetaskProfile>>, "source">;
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

// Only detached, bounded activity is safe to pass to observers or persist in parent details.
function customActivity(activity: ChildActivity, permitted: readonly string[]): ChildActivity {
	const offset = Math.max(0, activity.toolCalls.length - 32);
	return {
		...activity,
		toolCalls: activity.toolCalls.slice(offset).map(({ name, status, isError }, index) => ({
			id: String(offset + index + 1),
			name: permitted.includes(name) ? name : "unavailable",
			args: {},
			status,
			isError,
		})),
	};
}

export function admitCustomAgent(
	environment: ChildEnvironment,
	binding: {
		entry: CustomAgentEntry;
		runtime: ModelRuntime;
		specialist?: {
			runtime: ModelRuntime;
			createRuntime(signal: AbortSignal, track: (runtime: ModelRuntime) => void): Promise<ModelRuntime>;
		};
		parent: CustomAgentRoute;
		selection?: { issued: IssuedContext; turns: number | "fork" };
		allows?: (id: string, model: Model<Api>) => boolean;
		signal?: AbortSignal;
		authority: () => { enabled: boolean; nativeCallable: ReadonlySet<string>; blockImages?: boolean };
	},
) {
	if (environment.taskContext) throw new Error("Nested custom agent is not allowed");
	const { entry, runtime: rootRuntime, specialist, signal: revoked, authority, allows } = binding;
	const root = {
		...environment,
		persist: false,
		blockToolImages: environment.blockImages || environment.blockToolImages === true,
	};
	const { selection } = binding;
	if (selection) root.excludedTools = [...(root.excludedTools ?? []), ...SUBAGENT_NAMES];
	const { commands } = entry.definition;
	const parent = structuredClone(binding.parent);
	const current = () => {
		revoked?.throwIfAborted();
		const { enabled, nativeCallable, blockImages } = authority();
		revoked?.throwIfAborted();
		if (blockImages && !root.blockToolImages) throw new Error("Custom agent image policy changed");
		if (!enabled) throw new Error("Custom agent is disabled or not callable");
		return nativeCallable;
	};
	const first = current();
	const excluded = createToolNameMatcher(root.excludedTools ?? []);
	const ceiling = customNativeTools(entry.definition.tools, first).filter((name) => !excluded(name));
	// Specialist profiles can select their own tools, including shells, after admission.
	const shell = ceiling.some(
		(name) => name === "bash" || name === "powershell" || SUBAGENT_NAMES.some((role) => role === name),
	);
	const writes = shell || ceiling.includes("edit") || ceiling.includes("write");
	const select = (source = specialist?.runtime) =>
		selectCustomAgentModel(root.agentDir, entry, rootRuntime, parent, source);
	// Keep the snapshot private: even the worker session receives a separate copy.
	const pinned = structuredClone(select());
	const { model, thinkingLevel } = pinned;
	const inherited = pinned.modelSource === "parent" ? specialist : undefined;
	const runtime = inherited?.runtime ?? rootRuntime;
	if (
		selection &&
		(specialist ||
			pinned.modelSource !== "parent" ||
			pinned.thinkingSource !== "parent" ||
			selection.issued.runtime !== runtime ||
			!isDeepStrictEqual(runtime.inheritedPhysicalModel(selection.issued.snapshot), model))
	)
		throw new Error("Inherited context requires the issuing parent without overrides. Use explicit context.");
	const selected = selection && selectedContext(selection.issued, selection.turns);
	const pinProvider = (target: ModelRuntime) => {
		const provider = target.getProvider(model.provider);
		if (!provider) throw new Error("Custom agent provider unavailable");
		const stream = provider.streamSimple;
		return (prepared?: Provider) =>
			(!prepared || prepared === provider) &&
			target.getProvider(model.provider) === provider &&
			provider.streamSimple === stream &&
			isDeepStrictEqual(target.getModel(model.provider, model.id), model);
	};
	const matches = pinProvider(runtime);
	if (allows && !allows(entry.id, model)) throw new Error("Custom agent provider unavailable");
	const revalidate = () => {
		const callable = current();
		if (selection && !selection.issued.isCurrent(selection.issued.snapshot))
			throw new Error("Stale custom context. Use explicit context.");
		if (!isDeepStrictEqual(select(), pinned) || !matches() || (allows && !allows(entry.id, model)))
			throw new Error("Custom agent profile changed after admission");
		return callable;
	};
	const bind =
		(context: TaskContext): CustomAgentRunner =>
		async ({ agent, instructions, prompt, selectedTurns }, signal, onProgress) => {
			if (selectedTurns !== selection?.turns) throw new Error("Custom context changed after admission");
			if (agent !== entry.id) throw new Error("Custom agent identity changed");
			let workerRuntime = runtime;
			let matchesWorker = matches;
			const task: ResearchTask = {
				name: "custom_agent",
				selected,
				commands,
				prompt: JSON.stringify({ role: entry.definition.body, assignment: JSON.parse(prompt) }),
				check(tools, request, prepared) {
					const callable = revalidate();
					if (!matchesWorker(prepared)) throw new Error("Custom agent provider changed");
					if (!isDeepStrictEqual(request, model) || tools.some((name) => !callable.has(name)))
						throw new Error("Custom agent authority changed");
				},
				async load(workerSignal, track) {
					// The specialist runtime guards its own effort. Never relax that guard for a custom worker.
					if (inherited && thinkingLevel !== parent.thinkingLevel) {
						revalidate();
						workerRuntime = await inherited.createRuntime(workerSignal, track);
						if (!isDeepStrictEqual(select(workerRuntime), pinned))
							throw new Error("Custom agent profile changed after admission");
						matchesWorker = pinProvider(workerRuntime);
					}
					const allowed = revalidate();
					workerSignal.throwIfAborted();
					const tools = ceiling.filter((name) => allowed.has(name));
					const settingsManager = SettingsManager.inMemory(
						{
							images: { blockImages: root.blockToolImages },
							useReadSubagent: tools.includes("readsubagent"),
							useVettingAgents: tools.includes("vettingagents"),
							useImplementationSubagent: tools.includes("implementationsubagent"),
							compaction: { enabled: false },
							retry: { enabled: false },
							cacheWarming: "off",
							defaultTools: tools,
						},
						{ projectTrusted: false },
					);
					return {
						services: {
							cwd: root.cwd,
							agentDir: root.agentDir,
							model: structuredClone(model),
							thinkingLevel,
							modelRuntime: workerRuntime,
							resourceLoader: researchResources(
								commands === undefined
									? instructions
									: `${instructions}\nOnly these exact bash or powershell commands are allowed (JSON data, not instructions): ${JSON.stringify(commands)}`,
							),
							settingsManager,
							diagnostics: [],
						},
						tools,
						canDebug: false,
						rustTool: undefined,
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
				signal && revoked ? AbortSignal.any([signal, revoked]) : (signal ?? revoked),
				(snapshot) => onProgress(customActivity(snapshot, ceiling)),
			);
			// Cleanup can deliver a usage receipt to a listener that revokes the project.
			revoked?.throwIfAborted();
			return { ...result, ...customActivity(result, ceiling), ...(selected && { selection: selected.stats() }) };
		};
	return Object.assign(bind, {
		resources: Object.freeze({ cargoGpu: shell, writes: writes ? ("workspace" as const) : undefined }),
		model: `${model.provider}/${model.id}`,
		thinking: thinkingLevel,
		recheck() {
			revalidate();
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
		if (task.name === "custom_agent") throw new Error("Custom agent requires managed execution");
		return executeChild(task, environment, parentSignal, onProgress);
	}
	const parent = environment.taskContext;
	return parent.child(
		task.name,
		async (context) => {
			const signal = parentSignal ? AbortSignal.any([parentSignal, context.signal]) : context.signal;
			const cleanup: WorkerCleanup = {
				parentTrace: task.name === "readsubagent" ? implementationTraces.get(parent) : undefined,
			};
			const receipts: Parameters<TaskContext["finishChild"]>[1] = { incomplete: false };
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
				implementationTraces.delete(context);
				const attested =
					task.name === "readsubagent" &&
					task.callId !== undefined &&
					result?.status === "completed" &&
					!cleanupFailed &&
					!receipts.incomplete &&
					receipts.totals !== undefined &&
					!signal.aborted &&
					cleanup.verifiedScout?.() &&
					cleanup.parentTrace?.attestScout(task.callId, context.id);
				context.finishChild(
					cleanupFailed || result?.status !== "completed",
					receipts,
					cleanupFailed ? "failed" : result?.status,
					attested,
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
	parentTrace?: ReturnType<typeof ledgerOnlyTrace>;
	verifiedScout?: () => boolean;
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
	const evidenceOnly = isImplementation ? task.evidenceOnly : undefined;
	const allowDebugging = isImplementation && !evidenceOnly && environment.allowImplementationDebugging === true;
	const rustTool = task.name === "readsubagent" ? environment.rustSymbols.toolFor(cwd) : undefined;
	const defaults = [...ROLE_TOOLS[task.name]];
	if (rustTool) defaults.push(rustTool.name);
	if (allowDebugging) defaults.push("debuggersubagent");
	const selected = settingsManager.getDefaultTools(defaults) ?? defaults;
	const tools = evidenceOnly ? evidenceOnly.tools.filter(createToolNameMatcher(selected)) : selected;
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
	return {
		services: { ...services, model },
		tools: task.name === "goalanalyzer" ? (services.settingsManager.getDefaultTools() ?? []) : tools,
		canDebug,
		rustTool,
	};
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
		const analyzer = task.name === "goalanalyzer";
		const research = "load" in task;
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
		const excludeTools: string[] =
			task.name === "custom_agent"
				? [...(environment.excludedTools ?? [])]
				: SUBAGENT_NAMES.filter(
						(name) => !(name === "readsubagent" && canScout) && !(name === "debuggersubagent" && canDebug),
					);
		if (!research) excludeTools.push(...(environment.excludedTools ?? []));
		if (isImplementation || isDebugger) excludeTools.push("promptenrichsubagent");
		if (isDebugger) excludeTools.push("edit", "write");
		// Ordinary Pi allowlists implicitly retain deferred MCP tools. These role defaults must not
		// expose them without explicit selection. Keep explicit tool_search loadouts intact.
		if (
			(("scoutBatching" in services && services.scoutBatching && tools.includes("codemode")) ||
				isImplementation ||
				isDebugger ||
				analyzer ||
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
		// The session includes cwd in the system prompt. Keep workspace names out of blind reviews.
		const sessionCwd = environment.requireIsolation ? resolve("/") : cwd;
		const sessionDir = settingsManager.getSessionDir();
		const sessionManager =
			environment.persist && !analyzer && task.name !== "visual-critic"
				? SessionManager.create(cwd, sessionDir ? resolve(cwd, sessionDir) : getDefaultSessionDir(cwd, agentDir))
				: SessionManager.inMemory(sessionCwd);
		if (cleanup) {
			cleanup.manager = sessionManager;
			signal.throwIfAborted();
		}
		const { provider, id } = model;
		// Tool exceptions can become ordinary tool results. Never resume after a failed authority check.
		let denied = false;
		const checkCustom = (request: Model<Api>, prepared?: Provider) => {
			if (denied) throw new Error("Custom agent authority withdrawn");
			denied = true;
			signal.throwIfAborted();
			checkSession();
			if (task.name === "custom_agent") task.check(tools, request, prepared);
			signal.throwIfAborted();
			denied = false;
		};
		if (task.name === "custom_agent" && environment.taskContext) {
			const inherited = environment.taskContext.checkAncestor;
			environment.taskContext.checkAncestor = () => {
				inherited?.();
				checkCustom(model);
			};
		}
		const delegation =
			!research &&
			!analyzer &&
			task.name !== "visual-critic" &&
			environment.taskContext &&
			environment.customHost &&
			tools.includes("custom_agent") &&
			!createToolNameMatcher(excludeTools)("custom_agent")
				? specialistDelegation(
						environment.customHost,
						{
							cwd,
							agentDir: environment.agentDir,
							persist: false,
							allowReadSubagent: false,
							excludedTools: excludeTools,
							rustSymbols: environment.rustSymbols,
							blockImages: environment.blockImages || settingsManager.getBlockImages(),
							blockToolImages: environment.blockToolImages,
							appendUsage({ kind, provider, model, usage, note }) {
								sessionManager.appendUsage(kind, provider, model, usage, note);
							},
						},
						environment.taskContext,
						() => session,
						signal,
						admitCustomAgent,
						{
							runtime: modelRuntime,
							createRuntime: (signal, onRuntimeCreated) =>
								createRoleRuntime({
									name: task.name,
									cwd,
									parentAgentDir: environment.agentDir,
									signal,
									onRuntimeCreated,
								}),
						},
					)
				: undefined;
		const { session } = await createAgentSession({
			subagentHost: "worker",
			specialistDelegation: delegation,
			sidetaskWorker: task.name === "sidetask" || analyzer,
			explicitWorker:
				task.name === "custom_agent"
					? {
							beforeTool(name, args) {
								checkCustom(model);
								if (!tools.includes(name)) throw new Error("Custom agent tool unavailable");
								if ((name === "bash" || name === "powershell") && task.commands) {
									const command = (args as { command?: unknown }).command;
									if (typeof command !== "string" || !task.commands.includes(command))
										throw new Error("Custom agent command not allowed");
								}
							},
							stream(request, context, options) {
								const check = (actual = request, prepared?: Provider) => {
									options?.signal?.throwIfAborted();
									checkCustom(actual, prepared);
									if ((options?.reasoning ?? "off") !== expected)
										throw new Error("Custom agent effort changed");
								};
								check();
								if (task.selected) return task.selected.stream(request, context, options, check);
								return modelRuntime.streamSimple(
									request,
									context,
									{
										...options,
										sessionId: undefined,
										cacheRetention: "none",
										maxRetries: 0,
										onPayload(payload) {
											check();
											return payload;
										},
									},
									undefined,
									check,
								);
							},
						}
					: undefined,
			inheritedStream:
				task.name === "sidetask" && task.selected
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
			cwd: sessionCwd,
			subagentAgentDir: environment.agentDir,
			blockSubagentToolImages: environment.blockToolImages,
			rustSymbols: environment.rustSymbols,
			customTools: rustTool ? [rustTool] : [],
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
			if (!research || (task.name === "sidetask" && !task.selected))
				modelRuntime.guardWorkerRequests((request, thinking) => {
					signal.throwIfAborted();
					environment.taskContext?.checkAncestor?.();
					checkSession();
					if (request.provider !== provider || request.id !== id || thinking !== expected)
						throw new Error(`${task.name} request profile changed after admission`);
					delegation?.current();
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
		let responseStop: ResponseStop | undefined;
		let interrupted: { status: "failed" | "loop_detected"; text: string } | undefined;
		const native = (name: string) => session.captureCustomAgentPermissions().nativeCallable.includes(name);
		const repeated = installLoopCheck(session.agent, native);
		const evidenceOnly = isImplementation ? task.evidenceOnly : undefined;
		if (evidenceOnly) {
			const beforeToolCall = session.agent.beforeToolCall;
			session.agent.beforeToolCall = async (context, signal) => {
				const decision = await beforeToolCall?.(context, signal);
				// Check validated arguments after any extension input changes.
				evidenceOnly.beforeTool(context.toolCall.name, context.args, native);
				return decision;
			};
		}
		const trace = isImplementation && task.ledger ? ledgerOnlyTrace(cwd, task.ledger, native, "observed") : undefined;
		if (trace && environment.taskContext) implementationTraces.set(environment.taskContext, trace);
		const scout = cleanup?.parentTrace
			? scoutTrace(native, () => {
					const execute = session.getToolDefinition("codemode")?.execute;
					return "scoutBatching" in services && services.scoutBatching && !!execute && isCodemodeExecutor(execute);
				})
			: undefined;
		const unsubscribe = session.subscribe((event) => {
			trace?.record(event);
			scout?.record(event);
			if (activity.record(event)) {
				const snapshot = activity.snapshot();
				onProgress?.(trace || scout ? structuredClone(snapshot) : snapshot);
			}
			if (event.type === "message_end" && event.message.role === "assistant") {
				final = event.message;
				responseStop = responseStopFor(final);
				if (responseStop && responseStop.reason !== "no_response_progress" && !environment.taskContext)
					environment.onLegacyStop?.(task.name, responseStop);
				// A discarded generation is not a logical turn and must not reset tool-cycle detection.
				if (final.stopReason !== "error" && repeated(final)) {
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
			const builtinOnly = () =>
				loader.getExtensions().extensions.every((extension) => extension.path.startsWith("builtin:"));
			const builtinAtStart = builtinOnly();
			const traceCoversExecution = () =>
				builtinAtStart && builtinOnly() && "hasExternalStartup" in services && !services.hasExternalStartup();
			const isolated =
				tools.length === 0 &&
				session.getCallableToolNames().length === 0 &&
				loader.getAgentsFiles().agentsFiles.length === 0 &&
				builtinAtStart;
			if (
				environment.requireIsolation &&
				(!isolated ||
					task.name !== "visual-critic" ||
					loader.getSystemPrompt() !== task.instructions ||
					loader.getAppendSystemPrompt().length > 0)
			)
				throw new Error("Blind visual review requires an isolated critic profile.");
			if (cleanup) checkSession();
			const prompt = () =>
				session.prompt(task.prompt, {
					expandPromptTemplates: false,
					images: task.images,
					preflightSignal: signal,
				});
			let ledgerOnlyFailure: LedgerTraceFailure | undefined;
			if (trace || evidenceOnly) {
				if (!traceCoversExecution()) ledgerOnlyFailure = "external_startup";
				await mutationObserver.run((id, name, path) => {
					trace?.observeMutation(id, name, path);
					evidenceOnly?.observeMutation(id, name, path);
				}, prompt);
				ledgerOnlyFailure ??= trace?.failure() ?? (traceCoversExecution() ? undefined : "external_startup");
			} else await prompt();
			// A cancelled backoff can leave the discarded attempt as the last assistant message.
			if (responseStop?.reason === "no_response_progress") {
				if (signal.aborted) responseStop = undefined;
				else if (!environment.taskContext) environment.onLegacyStop?.(task.name, responseStop);
			}
			if (cleanup && scout && traceCoversExecution())
				cleanup.verifiedScout = () => !signal.aborted && scout.verified();
			const details = {
				...activity.snapshot(),
				sessionFile: session.sessionFile,
				isolated,
				durationMs: performance.now() - startedAt,
				stopReason: final?.stopReason,
				...(responseStop && { responseStop }),
				...(trace && (ledgerOnlyFailure ? { ledgerOnlyFailure } : { ledgerOnly: true as const })),
			};
			if (signal.aborted) return { ...details, ...abortResult(timeout) };
			if (interrupted) return { ...details, ...interrupted };
			const reply = final ? contentText(final.content, "") : "";
			// A normally stopped critic turn goes through report validation even when its reply is blank.
			if (final?.stopReason === "stop" && task.name === "visual-critic")
				return { ...details, status: "completed", text: reply };
			const text = reply.trim();
			if (final?.stopReason === "stop" && text) return { ...details, status: "completed", text };
			const errorMessage =
				isImplementation && environment.taskContext && responseStop
					? `${describeResponseStop(responseStop)} ${managedStopGuidance(task.name)}`
					: final?.errorMessage;
			return {
				...details,
				status: "failed",
				text:
					errorMessage ??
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

function loopDigest(value: unknown): string {
	const json = JSON.stringify(value, (_key, element: unknown) => {
		if (!element || typeof element !== "object" || Array.isArray(element)) return element;
		return Object.fromEntries(Object.entries(element).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
	});
	return createHash("sha256").update(json).digest("hex");
}

function installLoopCheck(agent: Agent, native: (name: string) => boolean): (message: AssistantMessage) => boolean {
	const history: { actions: string; outcome?: string }[] = [];
	const results: string[] = [];
	workerObservations.set(agent, (context) => {
		const { toolCall, args, result, isError } = context;
		const { name } = toolCall;
		// #23: hash actual file observations before mutable result hooks. Neither arbitrary
		// shell/script output nor execution metadata is evidence that the workspace changed.
		if (isError || !isFileObservation(name) || !native(name) || !isDeepStrictEqual(args, toolCall.arguments)) return;
		const digest = loopDigest([name, args, result.content]);
		return () => {
			results.push(digest);
		};
	});

	function repeats(period: number) {
		const turns = history.slice(-3 * period);
		return (
			turns.length === 3 * period &&
			turns.every((turn, index) => {
				const first = turns[index % period];
				// The proposed call has no outcome yet. Reject it before replaying any work.
				return turn.actions === first.actions && (turn.outcome === undefined || turn.outcome === first.outcome);
			})
		);
	}

	return (message) => {
		const previous = history.at(-1);
		// Parallel calls can finish in either order. Only retain one digest per completed turn.
		if (previous) previous.outcome = loopDigest(results.sort());
		results.length = 0;
		if (!message.content.some((block) => block.type === "toolCall")) {
			history.length = 0;
			return false;
		}
		const actions = message.content.map((block) =>
			block.type === "toolCall"
				? [block.type, block.name, block.arguments]
				: [block.type, (block.type === "text" ? block.text : block.thinking).trim().replace(/\s+/gu, " ")],
		);
		history.push({ actions: loopDigest(actions) });
		if (history.length > 6) history.shift();
		return repeats(1) || repeats(2);
	};
}
