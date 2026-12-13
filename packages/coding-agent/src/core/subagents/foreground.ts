import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import { defineTool } from "../extensions/types.ts";
import type { ModelRuntime } from "../model-runtime.ts";
import type { ImplementationGuidance } from "../settings-schema.ts";
import type { ToolDef } from "../tools/index.ts";
import type { ChildEnvironment } from "./child.ts";
import { type Assistant, type DetachedHooks, type NativeTarget, reserveTarget } from "./detached.ts";
import type { ForegroundServices } from "./load-managed.ts";
import type { SubagentName } from "./names.ts";
import type { IssuedContext } from "./selected-context.ts";
import { createSidetaskTool, validateSidetask } from "./sidetask.ts";
import type { SubagentTaskManager } from "./task-manager.ts";

export { SubagentTaskManager } from "./task-manager.ts";
export { TaskTools } from "./task-tools.ts";

// Bind selection inputs synchronously: admission (including the implementation lock) must
// precede async profile loading. Don't create another runtime or retain credentials.
function selection(services: ForegroundServices, role: SubagentName, cwd: string, env: ChildEnvironment) {
	const { createSubagentSettings, readProjectSubagentModel, profileFile, DEFAULT_THINKING_LEVEL } = services;
	const settings = createSubagentSettings({ name: role, cwd, parentAgentDir: env.agentDir });
	let project: ReturnType<typeof readProjectSubagentModel>;
	try {
		project = readProjectSubagentModel(env.cwd, role);
	} catch (error) {
		// Let the role produce its normal structured resolution failure.
		return { model: "invalid-project-model", thinking: "unknown", key: String(error) };
	}
	const provider = project?.provider ?? settings.getDefaultProvider();
	const id = project?.model ?? settings.getDefaultModel();
	const model = provider || id ? `${provider ?? "*"}/${id ?? "*"}` : "automatic";
	const thinking =
		(provider && id && settings.getModelThinkingLevel(provider, id)) ||
		settings.getDefaultThinkingLevel() ||
		DEFAULT_THINKING_LEVEL;
	const dir = join(env.agentDir, "subagents", role);
	const models = profileFile(dir, env.agentDir, "models.json");
	const files = [models, join(dirname(models), "models-store.json"), profileFile(dir, env.agentDir, "auth.json")].map(
		(path) => {
			const stat = statSync(path, { throwIfNoEntry: false });
			// FileAuthStorageBackend creates both absent stores as {} on first use.
			if (!stat || (path !== models && stat.size === 2 && readFileSync(path, "utf8") === "{}")) return [path];
			return [path, stat.ino, stat.ctimeMs, stat.size];
		},
	);
	const key = createHash("sha256")
		.update(
			JSON.stringify([
				model,
				thinking,
				settings.getAllModelThinkingLevels(),
				settings.getSettings().defaultTools,
				settings.getBlockImages(),
				files,
				env.model?.provider,
				env.model?.id,
				env.allowImplementationDebugging,
				env.allowReadSubagent,
				env.blockImages,
				env.blockToolImages,
				env.excludedTools,
			]),
		)
		.digest("hex");
	return { model, thinking, key };
}

/** One per managed root runtime. Use the validated argument object's identity to carry
 * the actual issuing message across async hooks, including nested and goal calls. */
export class ForegroundDispatch {
	private readonly targets = new Map<string, NativeTarget>();
	private readonly turns = new WeakMap<object, string>();
	private readonly calls = new WeakMap<
		object,
		{ turnId: string; digest: string; assistant?: BeforeToolCallContext["assistantMessage"]; callId: string }
	>();
	private runId: string = randomUUID();
	private goalId?: string;
	private readonly services: ForegroundServices;

	constructor(services: ForegroundServices) {
		this.services = services;
	}

	get currentRunId(): string {
		return this.runId;
	}

	startRun(goal: boolean): void {
		this.runId = randomUUID();
		this.goalId = goal ? this.runId : undefined;
	}

	issue({ assistantMessage, toolCall, args }: BeforeToolCallContext): void {
		const research = toolCall.name === "sidetask";
		if ((!research && !this.services.subagentName(toolCall.name)) || !args || typeof args !== "object") return;
		const turnId = this.turn(assistantMessage);
		this.calls.set(args, {
			turnId,
			callId: toolCall.id,
			assistant: research ? assistantMessage : undefined,
			digest: createHash("sha256").update(JSON.stringify(args)).digest("hex"),
		});
	}

	private turn(assistant: Assistant) {
		const id = this.turns.get(assistant) ?? randomUUID();
		this.turns.set(assistant, id);
		return id;
	}

	reserve(
		role: string,
		args: unknown,
		assistant: Assistant,
		callId: string,
		hooks: DetachedHooks,
		required = true,
		signal?: AbortSignal,
	) {
		const target = this.targets.get(role);
		if (!target || typeof required !== "boolean") throw new Error("Invalid native task target");
		return reserveTarget(target, args, assistant, this.turn(assistant), callId, hooks, required, signal);
	}

	reserveManualSidetask(
		task: string,
		id: string,
		hooks: DetachedHooks,
		signal: AbortSignal,
		contextMode: "explicit" | "fork",
	) {
		const target = this.targets.get("sidetask");
		if (!target) throw new Error("Missing native sidetask");
		return reserveTarget(target, { task, contextMode }, undefined, id, id, hooks, false, signal);
	}

	private register(tool: ToolDef, prepare: NativeTarget["prepare"], contextForking = false): ToolDef {
		this.targets.set(tool.name, {
			tool,
			prepare,
			contextForking,
			// Match the native exception in the host module graph, not the lazy loader's cache.
			preflightError:
				tool.name === "implementationsubagent" ? this.services.ImplementationPreflightError : undefined,
		});
		return {
			...tool,
			execute: async (callId, args, signal, onUpdate, ctx) => {
				const role = tool.name;
				if (!args || typeof args !== "object") throw new Error(`Invalid ${role} input`);
				const issue = this.calls.get(args);
				if (role === "sidetask" && (!issue?.assistant || issue.callId !== callId))
					throw new Error("Missing sidetask call authorization");
				const input = structuredClone(args);
				if (issue && issue.digest !== createHash("sha256").update(JSON.stringify(input)).digest("hex"))
					throw new Error(`Changed ${role} input after validation`);
				const { manager, request, execute } = prepare(callId, input, issue?.turnId ?? this.runId, issue?.assistant);
				const { completion } = manager.foreground({
					...request,
					signal,
					execute: (context, token) => execute(context, token, ctx, onUpdate),
				});
				const result = await completion;
				if (result.reason === "accounting_incomplete" && !result.value.isError)
					throw new Error("accounting incomplete");
				return result.value;
			},
		};
	}

	sidetask(
		environment: () => ChildEnvironment,
		getAuthority: (manual: boolean) => ReturnType<Parameters<ForegroundServices["admitSidetask"]>[1]>,
		issuer: (assistant?: Assistant) => IssuedContext | undefined,
		contextForking: boolean,
		current: () => { manager?: SubagentTaskManager; leafId: string | null },
	): ToolDef {
		const definition = createSidetaskTool(async () => {
			throw new Error("Sidetask requires admission");
		}, contextForking);
		return this.register(
			defineTool(definition),
			(callId, input, turnId, assistant, detached) => {
				validateSidetask(input, contextForking);
				const fork = input.contextMode === "fork";
				const manual = !assistant && detached === true && (fork || input.contextMode === "explicit");
				if (!assistant && !manual) throw new Error("Missing sidetask call authorization");
				const issued = fork || input.contextMode === "selected" ? issuer(assistant) : undefined;
				const physical = fork && issued?.runtime.inheritedPhysicalModel(issued.snapshot);
				if (fork && !physical) throw new Error("No eligible issuing request for fork. Use explicit context.");
				const authority = () => {
					const current = getAuthority(manual);
					return physical ? { ...current, parentModel: physical } : current;
				};
				const { manager, leafId } = current();
				if (!manager) throw new Error("Sidetask requires managed execution");
				const env = environment();
				const bind = this.services.admitSidetask(env, authority, issued);
				const check = () => {
					if (current().manager !== manager || !authority().enabled || environment().cwd !== env.cwd)
						throw new Error("Sidetask no longer callable");
					if (detached || fork)
						bind.recheck(fork ? "fork" : input.contextMode === "selected" ? (input.recentTurns ?? 3) : undefined);
				};
				if (detached || fork) check();
				return {
					manager,
					request: {
						owner: manager.owner,
						runId: manual ? callId : this.runId,
						goalId: manual ? undefined : this.goalId,
						leafId: leafId ?? undefined,
						turnId,
						callId,
						role: "sidetask",
						title: input.title ?? definition.label,
						model: bind.model,
						thinking: bind.thinking,
						cwd: env.cwd,
						recheck: check,
					},
					execute: async (context, _token, _ctx, onUpdate) => {
						const value = await createSidetaskTool(bind(context), contextForking).execute(
							callId,
							input,
							context.signal,
							(update) => {
								try {
									onUpdate?.(update);
								} catch {
									/* Observers cannot interrupt research. */
								}
							},
						);
						return value.details.status === "blocked"
							? { state: "blocked", reason: "sidetask_blocked", value }
							: { state: "completed", value };
					},
				};
			},
			contextForking,
		);
	}

	wrap(
		tool: ToolDef,
		environment: () => ChildEnvironment,
		guidance: ImplementationGuidance | undefined,
		current: () => { manager: SubagentTaskManager | undefined; leafId: string | null; callable: boolean },
	): ToolDef {
		const {
			subagentName,
			createSubagentSettings,
			createRoleRuntime,
			getSubagentModels,
			readProjectSubagentModel,
			selectModel,
			workerThinking,
			createSubagentTools,
		} = this.services;
		const role = subagentName(tool.name);
		if (!role || role !== tool.name) throw new Error("Unknown specialist");
		return this.register(tool, (callId, input, turnId, _assistant, detached) => {
			const { manager, leafId, callable } = current();
			if (!manager || !callable) throw new Error(`${role} is no longer callable`);
			const env = environment();
			if (detached && env.taskContext) throw new Error("Nested task not allowed");
			const cwd = resolve(env.cwd, "cwd" in input && typeof input.cwd === "string" ? input.cwd : ".");
			const { model, thinking, key } = selection(this.services, role, cwd, env);
			if (detached && model === "invalid-project-model") throw new Error(`Invalid ${role} profile`);
			const recheck = () => {
				const now = current();
				if (manager !== now.manager || !now.callable) throw new Error(`${role} is no longer callable`);
				const latest = environment();
				if (
					latest.cwd !== env.cwd ||
					latest.agentDir !== env.agentDir ||
					selection(this.services, role, cwd, latest).key !== key
				)
					throw new Error(`${role} profile changed after admission`);
			};
			let queuedRuntime: ModelRuntime | undefined;
			let bound: { model: string; thinking: string } | undefined;
			return {
				manager,
				request: {
					owner: manager.owner,
					runId: this.runId,
					goalId: this.goalId,
					leafId: leafId ?? undefined,
					turnId,
					callId,
					role,
					title: tool.label,
					model,
					thinking,
					cwd,
					recheck,
					// Use the actual role registry, not the parent's availability or an assumed fallback.
					// Do not load worker extensions while waiting for a slot.
					bindQueuedProfile:
						model === "automatic" || model.includes("*")
							? async (signal) => {
									const profile = { name: role, cwd, parentAgentDir: env.agentDir, signal };
									const settings = createSubagentSettings(profile);
									try {
										const runtime = await createRoleRuntime({
											...profile,
											onRuntimeCreated(runtime) {
												queuedRuntime = runtime;
											},
										});
										recheck();
										const selected = selectModel(
											role,
											getSubagentModels(role, runtime),
											settings,
											readProjectSubagentModel(env.cwd, role),
											env.model,
										);
										bound = {
											model: `${selected.provider}/${selected.id}`,
											thinking: workerThinking(selected, settings),
										};
										return bound;
									} finally {
										await queuedRuntime?.settleCredentialWrites();
									}
								}
							: undefined,
				},
				execute: async (taskContext, token, ctx, onUpdate) => {
					const invocation: ChildEnvironment = {
						...env,
						taskContext,
						takeQueuedRuntime() {
							const runtime = queuedRuntime;
							queuedRuntime = undefined;
							return runtime;
						},
						checkProfile(actual, level) {
							recheck();
							if (model !== "automatic" && !model.includes("*") && actual !== model)
								throw new Error(`${role} resolved a different model after admission`);
							if (bound && (bound.model !== actual || bound.thinking !== level))
								throw new Error(`${role} profile changed after admission`);
							bound ??= { model: actual, thinking: level };
							taskContext.selectProfile?.(actual, level);
						},
					};
					if (role === "implementationsubagent" && !token) throw new Error("Missing implementation reservation");
					const native = createSubagentTools(() => invocation, guidance, token ? { token } : undefined).find(
						(candidate) => candidate.name === role,
					)!;
					const value = await native.execute(
						callId,
						input,
						taskContext.signal,
						(update) => {
							try {
								onUpdate?.(update);
							} catch {
								/* Progress observers cannot interrupt a lens. */
							}
						},
						ctx,
					);
					if (value.isError)
						return {
							state: "failed",
							reason: value.details?.status ?? "incomplete",
							retainFailureOnStop: role !== "implementationsubagent" || value.details?.handoffAccepted === false,
							value,
						};
					if (role === "implementationsubagent" && value.details?.handoffAccepted !== true)
						return { state: "blocked", reason: "handoff_rejected", value };
					return { state: "completed", value };
				},
			};
		});
	}
}
