import { createHash, randomUUID } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { AfterToolCallContext, AgentToolCallOutcome, BeforeToolCallContext } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai/compat";
import { Type } from "typebox";
import { Value } from "typebox/value";
import { defineTool } from "../extensions/types.ts";
import type { ModelRuntime } from "../model-runtime.ts";
import { callDigest, type NestedImplementation, wrapperDigest } from "../request-provenance.ts";
import type { ImplementationGuidance } from "../settings-schema.ts";
import type { ToolDef } from "../tools/index.ts";
import type { ChildEnvironment } from "./child.ts";
import { isCustomNativeTool } from "./custom-actions.ts";
import { createCustomAgentTool, validateCustomAgent } from "./custom-agent.ts";
import type { CustomAgentGeneration } from "./custom-generation.ts";
import type { CustomIssuerSession } from "./custom-issuer.ts";
import type { SpecialistDelegation } from "./custom-specialist.ts";
import { type Assistant, type CustomIssue, type DetachedHooks, type NativeTarget, reserveTarget } from "./detached.ts";
import { IMPLEMENTATION_REVIEW_GUIDELINE } from "./implementation-prompt.ts";
import type { ForegroundServices } from "./load-managed.ts";
import { type ManualIssueFactory, type ManualJob, prepareManualJob } from "./manual-group.ts";
import { SUBAGENT_NAMES, type SubagentName } from "./names.ts";
import type { IssuedContext } from "./selected-context.ts";
import { createSidetaskTool, validateSidetask } from "./sidetask.ts";
import type { ManagedImplementationRequest, SplitReason, SubagentTaskManager } from "./task-manager.ts";

export { SubagentTaskManager } from "./task-manager.ts";
export { TaskTools } from "./task-tools.ts";

export interface CustomStartScript {
	assistant: Assistant;
	id: string;
	current(commit?: boolean): boolean;
}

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

interface WrapperIssue {
	parentId: string;
	batchDigest: string;
	callId: string;
	inputDigest: string;
	receipt: NestedImplementation;
	structured?: unknown;
}

interface ForwardedImplementation extends WrapperIssue {
	sha256: string;
	filtered: WeakRef<object>;
	scriptContent?: WeakRef<object>;
}

function reportHash(content: ToolResultMessage["content"] = []) {
	if (content.length === 1 && content[0].type === "text")
		return createHash("sha256").update(content[0].text).digest("hex");
}

/** One per managed root runtime. Use the validated argument object's identity to carry
 * the actual issuing message across async hooks, including nested and goal calls. */
export class ForegroundDispatch {
	private readonly targets = new Map<string, NativeTarget>();
	private readonly turns = new WeakMap<object, string>();
	private readonly customCalls = new WeakMap<Assistant, Set<string>>();
	private customIssuer?: CustomIssuerSession["lookup"];
	private customHost?: {
		generation: CustomAgentGeneration;
		runtime: ModelRuntime;
		current(): { manager?: SubagentTaskManager; nativeCallable: Set<string> };
	};
	// #23: only the issuing assistant and its real outer execution can bind a nested rejection.
	private readonly forwarded = new WeakMap<Assistant, ForwardedImplementation>();
	private readonly wrappers = new WeakMap<
		object,
		ForwardedImplementation & { assistantEntryId: string; block: number; contentDigest: string }
	>();
	private readonly persisted = new WeakMap<ToolResultMessage, (entryId: string) => void>();
	private readonly calls = new WeakMap<
		object,
		{
			turnId: string;
			digest: string;
			assistant?: Assistant;
			callId: string;
			customIssue?: () => CustomIssue;
			wrapper?: WrapperIssue;
		}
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

	issue({ assistantMessage, toolCall, args }: BeforeToolCallContext, parentId?: string): void {
		const research = toolCall.name === "sidetask";
		if ((!research && !this.services.specialistName(toolCall.name)) || !args || typeof args !== "object") return;
		if (
			toolCall.name === "implementationsubagent" &&
			"retry" in args &&
			(parentId !== undefined ||
				!assistantMessage.content.some(
					(block) =>
						block.type === "toolCall" &&
						block.name === toolCall.name &&
						block.id === toolCall.id &&
						isDeepStrictEqual(block.arguments, args),
				))
		)
			throw new Error("Reviewed retry requires an explicit direct parent call");
		const turnId = this.turn(assistantMessage);
		this.calls.set(args, {
			turnId,
			callId: toolCall.id,
			assistant: research ? assistantMessage : undefined,
			digest: createHash("sha256").update(JSON.stringify(args)).digest("hex"),
			wrapper:
				parentId !== undefined && toolCall.name === "implementationsubagent"
					? {
							parentId,
							batchDigest: callDigest(assistantMessage.content.filter((b) => b.type === "toolCall")),
							callId: toolCall.id,
							inputDigest: callDigest([args]),
							receipt: {},
						}
					: undefined,
		});
	}

	returnedImplementation(context: AfterToolCallContext, content: ToolResultMessage["content"]) {
		const { assistantMessage, toolCall, args } = context;
		if (!args || typeof args !== "object") return;
		const wrapper = this.calls.get(args)?.wrapper;
		if (!wrapper || wrapper.callId !== toolCall.id || callDigest([args]) !== wrapper.inputDigest) return;
		const sha256 = reportHash(content);
		if (sha256 && sha256 === wrapper.receipt.responseSha256)
			this.forwarded.set(assistantMessage, { ...wrapper, sha256, filtered: new WeakRef(content) });
	}

	// #23: the trusted sandbox attested the returned record's identity. Only offer the actual
	// post-filter report, never an earlier copy, and never put report text in script memory.
	forwardImplementation(
		assistant: Assistant,
		parentId: string,
		{ result, toolCall, isError }: AgentToolCallOutcome,
		value: unknown,
		header: string,
		budget: number,
	) {
		const issue = this.forwarded.get(assistant);
		if (
			!issue ||
			issue.parentId !== parentId ||
			issue.scriptContent ||
			isError ||
			toolCall.name !== "implementationsubagent" ||
			toolCall.id !== issue.callId ||
			callDigest([toolCall.arguments]) !== issue.inputDigest ||
			result.content !== issue.filtered.deref() ||
			!issue.structured ||
			!isDeepStrictEqual(result.structuredContent, issue.structured) ||
			JSON.stringify(value) !== JSON.stringify(issue.structured)
		)
			return;
		const block = result.content[0];
		if (result.content.length !== 1 || block?.type !== "text") return;
		const text = block.text;
		if (text.length > budget || createHash("sha256").update(text).digest("hex") !== issue.sha256) return;
		const content = [header, text].map((part) => ({ type: "text" as const, text: part }));
		issue.scriptContent = new WeakRef(content);
		return content;
	}

	// Agent-core's outer after-hook, before result interception. A hook cannot manufacture forwarding.
	captureWrapper(context: AfterToolCallContext, assistantEntryId?: string) {
		const { assistantMessage, toolCall, args, result, isError } = context;
		const issue = this.forwarded.get(assistantMessage);
		if (!issue || issue.parentId !== toolCall.id) return;
		this.forwarded.delete(assistantMessage);
		const calls = assistantMessage.content.filter((b) => b.type === "toolCall");
		const script = toolCall.name === "codemode";
		if (
			!assistantEntryId ||
			isError ||
			(script && (!issue.scriptContent || issue.scriptContent.deref() !== result.content)) ||
			!isDeepStrictEqual(
				calls.find((call) => call.id === issue.parentId),
				toolCall,
			) ||
			!isDeepStrictEqual(toolCall.arguments, args) ||
			callDigest(calls) !== issue.batchDigest ||
			reportHash(script ? result.content.slice(1) : result.content) !== issue.sha256
		)
			return;
		this.wrappers.set(result.content, {
			...issue,
			assistantEntryId,
			block: script ? 1 : 0,
			contentDigest: callDigest(result.content),
		});
	}

	// Match the host recorder before message events. Neither replayed nestedCalls nor text alone is proof.
	bindWrapper(message: ToolResultMessage, omittedInputDigest?: string) {
		const wrapper = this.wrappers.get(message.content);
		if (!wrapper || message.toolCallId !== wrapper.parentId) return;
		this.wrappers.delete(message.content);
		const { nestedCalls, toolName, toolCallId } = message;
		if (!nestedCalls || message.isError || callDigest(message.content) !== wrapper.contentDigest) return;
		const matches = nestedCalls.calls.filter((call) => call.id === wrapper.callId);
		if (
			matches.length !== 1 ||
			matches[0].name !== "implementationsubagent" ||
			matches[0].status !== "ok" ||
			(wrapper.block === 1 && nestedCalls.calls.length !== 1) ||
			(nestedCalls.complete && matches[0].arguments ? callDigest([matches[0].arguments]) : omittedInputDigest) !==
				wrapper.inputDigest
		)
			return;
		const { receipt, sha256, assistantEntryId, batchDigest, block } = wrapper;
		const nestedDigest = wrapperDigest(message);
		if (!nestedDigest) return;
		this.persisted.set(message, (entryId) => {
			receipt.delivery = {
				entryId,
				assistantEntryId,
				batchDigest,
				toolName,
				toolCallId,
				block,
				nestedDigest,
				sha256,
			};
		});
	}

	persistWrapper(message: ToolResultMessage, entryId: string) {
		this.persisted.get(message)?.(entryId);
		this.persisted.delete(message);
	}

	// Do not make the argument object executable until all tool_call handlers have allowed it.
	issueCustom(
		{ assistantMessage, toolCall, args }: BeforeToolCallContext,
		signal?: AbortSignal,
		script?: { id: string; current(): boolean },
	): () => void {
		const callId = toolCall.id;
		validateCustomAgent(args);
		const assignment = structuredClone(args);
		const check = () => {
			const issue = this.customIssuer?.(assistantMessage, script?.id ?? callId);
			if (
				!issue?.active() ||
				signal?.aborted ||
				(script
					? issue.call.name !== "codemode" || !script.current()
					: !issue.permissions.direct ||
						issue.call.name !== "custom_agent" ||
						!isDeepStrictEqual(issue.call.arguments, assignment)) ||
				toolCall.name !== "custom_agent" ||
				toolCall.id !== callId ||
				!isDeepStrictEqual(assignment, toolCall.arguments) ||
				!isDeepStrictEqual(assignment, args)
			)
				throw new Error("Invalid custom agent call authorization");
			return issue;
		};
		check();
		const used = this.customCalls.get(assistantMessage) ?? new Set<string>();
		if (used.has(callId)) throw new Error("Repeated custom agent call");
		used.add(callId);
		this.customCalls.set(assistantMessage, used);
		return () => {
			validateCustomAgent(args);
			check();
			this.calls.set(args, {
				turnId: this.turn(assistantMessage),
				callId,
				assistant: assistantMessage,
				customIssue: check,
				digest: createHash("sha256").update(JSON.stringify(args)).digest("hex"),
			});
		};
	}

	private turn(assistant: Assistant) {
		const id = this.turns.get(assistant) ?? randomUUID();
		this.turns.set(assistant, id);
		return id;
	}

	checkCustomStart(
		assistant: Assistant,
		callId: string,
		envelope: unknown,
		script?: CustomStartScript,
		commit = false,
	): CustomIssue {
		const issue = this.customIssuer?.(assistant, script?.id ?? callId);
		if (
			!issue ||
			!(commit ? issue.committing() : issue.active()) ||
			(script
				? issue.call.name !== "codemode" ||
					script.assistant !== assistant ||
					!script.current(commit) ||
					!issue.permissions.nativeCallable.includes("task_start") ||
					!issue.permissions.nativeCallable.includes("custom_agent")
				: !issue.permissions.directStart ||
					issue.call.name !== "task_start" ||
					!isDeepStrictEqual(issue.call.arguments, envelope)) ||
			!envelope ||
			typeof envelope !== "object" ||
			!("role" in envelope) ||
			envelope.role !== "custom_agent" ||
			!("request" in envelope)
		)
			throw new Error("Invalid custom task authorization");
		validateCustomAgent(envelope.request);
		const target = this.targets.get("custom_agent");
		if (!target || !Value.Check(target.tool.parameters, envelope.request))
			throw new Error("Custom agent unavailable");
		return issue;
	}

	reserve(
		role: string,
		args: unknown,
		assistant: Assistant,
		callId: string,
		hooks: DetachedHooks,
		required = true,
		signal?: AbortSignal,
		envelope?: { request: unknown; required?: boolean },
		script?: CustomStartScript,
	) {
		const target = this.targets.get(role);
		if (!target || typeof required !== "boolean") throw new Error("Invalid native task target");
		let issue: CustomIssue | undefined;
		if (role === "custom_agent") {
			issue = this.checkCustomStart(assistant, callId, envelope, script);
			if (!envelope || !isDeepStrictEqual(envelope.request, args) || (envelope.required ?? true) !== required)
				throw new Error("Changed custom task request");
		}
		return reserveTarget(target, args, assistant, this.turn(assistant), callId, hooks, required, signal, issue);
	}

	prepareManualJob(
		job: ManualJob,
		runId: string,
		signal: AbortSignal,
		issue: ManualIssueFactory,
		hooks: DetachedHooks,
		callable: (role: string) => boolean,
	) {
		if (!this.customHost) throw new Error("Managed root required");
		return prepareManualJob(this.targets, this.customHost.generation, job, runId, signal, issue, hooks, callable);
	}

	reserveManualCustom(
		assistant: Assistant,
		id: string,
		hooks: DetachedHooks,
		signal: AbortSignal,
		available: () => boolean,
	) {
		const target = this.targets.get("custom_agent");
		const issue = this.customIssuer?.(assistant, id);
		if (!target || issue?.call.name !== "custom_agent" || !issue.active())
			throw new Error("Custom agent unavailable");
		return reserveTarget(target, issue.call.arguments, assistant, id, id, hooks, false, signal, issue, () => {
			if (!issue.active() || !available()) throw new Error("Manual custom agent authorization withdrawn");
		});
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
		// Goal settlement uses foreground admission but is never a detached or manual target.
		if (tool.name !== "goalanalyzer") {
			this.targets.set(tool.name, {
				tool,
				prepare,
				contextForking,
				// Match the native exception in the host module graph, not the lazy loader's cache.
				preflightError:
					tool.name === "implementationsubagent" ? this.services.ImplementationPreflightError : undefined,
			});
		}
		return {
			...tool,
			execute: async (callId, args, signal, onUpdate, ctx) => {
				const role = tool.name;
				if (!args || typeof args !== "object") throw new Error(`Invalid ${role} input`);
				const issue = this.calls.get(args);
				if (role === "custom_agent") {
					this.calls.delete(args);
					signal?.throwIfAborted();
					if (!issue?.assistant || issue.callId !== callId) throw new Error("Missing custom agent authorization");
					validateCustomAgent(args);
				}
				if (role === "sidetask" && (!issue?.assistant || issue.callId !== callId))
					throw new Error("Missing sidetask call authorization");
				const input = structuredClone(args);
				if (role === "implementationsubagent" && "retry" in input && issue?.callId !== callId)
					throw new Error("Reviewed retry requires a direct managed parent call");
				if (issue && issue.digest !== createHash("sha256").update(JSON.stringify(input)).digest("hex"))
					throw new Error(`Changed ${role} input after validation`);
				const { manager, request, execute } = prepare(
					callId,
					input,
					issue?.turnId ?? this.runId,
					issue?.assistant,
					undefined,
					issue?.customIssue?.(),
				);
				const { completion } = manager.foreground({
					...request,
					nestedImplementation: issue?.wrapper?.receipt,
					signal,
					execute: (context, token) => execute(context, token, ctx, onUpdate),
				});
				const result = await completion;
				if (issue?.wrapper?.receipt.responseSha256)
					issue.wrapper.structured = structuredClone(result.value.structuredContent);
				if (result.reason === "accounting_incomplete" && !result.value.isError)
					throw new Error("accounting incomplete");
				return result.value;
			},
		};
	}

	// The specialist already owns a managed slot. Consume its validated call without reserving another.
	specialistAgent(bridge: SpecialistDelegation, issuer: CustomIssuerSession["lookup"]): ToolDef {
		this.customIssuer = issuer;
		return defineTool(
			bridge.tool((id, args) => {
				const call = this.calls.get(args);
				this.calls.delete(args);
				if (!call?.customIssue || call.callId !== id) throw new Error("Missing custom agent authorization");
				return call.customIssue();
			}),
		);
	}

	customAgent(
		environment: () => ChildEnvironment,
		generation: CustomAgentGeneration,
		runtime: ModelRuntime,
		issuer: CustomIssuerSession["lookup"],
		current: () => { manager?: SubagentTaskManager; leafId: string | null; nativeCallable: Set<string> },
		getIssuedContext: (assistant: Assistant) => IssuedContext | undefined,
		contextForking: boolean,
	): ToolDef | undefined {
		const managed = { selected: true, contextForking } as const;
		const summaries = generation.summaries;
		if (!summaries.length) return;
		let definition: ReturnType<typeof createCustomAgentTool>;
		try {
			definition = createCustomAgentTool(
				async () => {
					throw new Error("Custom agent requires admission");
				},
				summaries,
				managed,
			);
		} catch {
			// Never publish a subset of an oversized catalog.
			return;
		}
		this.customIssuer = issuer;
		this.customHost = { generation, runtime, current };
		return this.register(defineTool(definition), (callId, input, turnId, assistant, _detached, issue, group) => {
			validateCustomAgent(input);
			if (!issue || !assistant) throw new Error("Invalid custom agent call authorization");
			let selection: { issued: IssuedContext; turns: number | "fork" } | undefined;
			if (input.contextMode === "fork" || input.contextMode === "selected") {
				const issued = getIssuedContext(assistant);
				if (!issued || (input.contextMode === "fork" && !contextForking))
					throw new Error("Custom context unavailable. Use explicit context.");
				selection = {
					issued: Object.freeze({ ...issued }),
					turns: input.contextMode === "fork" ? "fork" : (input.recentTurns ?? 3),
				};
			}
			const { manager, leafId } = current();
			const entry = generation.lookup(input.agent);
			if (!manager || !entry) throw new Error("Custom agent unavailable");
			const env = environment();
			const ceiling = group
				? issue.permissions.nativeCallable.filter(
						(name) =>
							name === definition.name ||
							(isCustomNativeTool(name) && !SUBAGENT_NAMES.some((role) => role === name)),
					)
				: issue.permissions.nativeCallable;
			const revocationSignal = entry.source === "project" ? generation.projectSignal : undefined;
			const bind = this.services.admitCustomAgent(env, {
				entry,
				runtime,
				parent: issue.route,
				selection,
				allows: issue.allows,
				signal: revocationSignal,
				authority: () => {
					const live = generation.lookup(entry.id) === entry;
					const { manager: owner, nativeCallable: callable } = current();
					const nativeCallable = new Set(ceiling.filter((name) => callable.has(name)));
					return {
						enabled: live && owner === manager && nativeCallable.has(definition.name),
						nativeCallable,
						blockImages: environment().blockImages,
					};
				},
			});
			return {
				manager,
				request: {
					owner: manager.owner,
					runId: this.runId,
					goalId: this.goalId,
					leafId: leafId ?? undefined,
					turnId,
					callId,
					role: "custom_agent",
					agent: entry.id,
					revocationSignal,
					title: definition.label,
					model: bind.model,
					thinking: bind.thinking,
					resources: bind.resources,
					cwd: env.cwd,
					recheck: bind.recheck,
				},
				execute: async (context, _token, _ctx, onUpdate) => {
					const value = await createCustomAgentTool(bind(context), generation.summaries, managed).execute(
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
					if (generation.lookup(entry.id) !== entry) throw new Error("Custom agent authorization withdrawn");
					return value.details.status === "blocked"
						? { state: "blocked", reason: "custom_agent_blocked", value }
						: { state: "completed", value };
				},
			};
		});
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
			specialistName,
			createSubagentSettings,
			createRoleRuntime,
			getSubagentModels,
			readProjectSubagentModel,
			selectModel,
			workerThinking,
			createGoalAnalyzerTool,
			createSubagentTools,
		} = this.services;
		const role = specialistName(tool.name);
		if (!role || role !== tool.name) throw new Error("Unknown specialist");
		if (role === "implementationsubagent") {
			const retry = Type.Optional(
				Type.Object(
					{
						taskId: Type.String({ minLength: 1, maxLength: 256 }),
						review: Type.String({
							minLength: 24,
							maxLength: 4000,
							description:
								"Report, partial changes, diff, ledger, validation and resolution reviewed by the parent.",
						}),
						existingAuthority: Type.Literal(true),
					},
					{
						additionalProperties: false,
						description:
							"For a revised same-design assignment after cleanup and intact delivery of a rejected foreground or detached handoff. Use only the latest native retry target under existing user authority. Omit for corrected work with no eligible target. Never bypass approval.",
					},
				),
			);
			tool = {
				...tool,
				promptGuidelines: [...(tool.promptGuidelines ?? []), IMPLEMENTATION_REVIEW_GUIDELINE],
				parameters: Type.Object({ ...tool.parameters.properties, retry }, { additionalProperties: false }),
			};
		}
		return this.register(tool, (callId, input, turnId, _assistant, detached, _issue, group) => {
			const { manager, leafId, callable } = current();
			if (!manager || !callable) throw new Error(`${role} is no longer callable`);
			const env = environment();
			if (detached && env.taskContext) throw new Error("Nested task not allowed");
			const implementationInput =
				role === "implementationsubagent" ? (input as ManagedImplementationRequest) : undefined;
			if (implementationInput?.retry && (env.taskContext || (detached && !_assistant)))
				throw new Error("Reviewed implementation retry requires a managed root request");
			const host =
				!env.taskContext && role !== "visual-critic" && role !== "goalanalyzer" ? this.customHost : undefined;
			const ceiling = host?.current().nativeCallable;
			const customHost =
				host && ceiling?.has("custom_agent")
					? {
							generation: host.generation,
							runtime: host.runtime,
							current() {
								const live = host.current();
								const root = environment();
								if (
									live.manager !== manager ||
									!current().callable ||
									root.cwd !== env.cwd ||
									root.agentDir !== env.agentDir
								)
									return;
								return {
									blockImages: root.blockImages,
									nativeCallable: new Set([...ceiling].filter((name) => live.nativeCallable.has(name))),
								};
							},
						}
					: undefined;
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
					implementation: implementationInput,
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
					let splitReason: SplitReason | undefined;
					const invocation: ChildEnvironment = {
						...env,
						customHost,
						requireIsolation: group && role === "visual-critic",
						onDecomposition:
							role === "implementationsubagent" && !detached
								? (reason) => {
										splitReason = reason;
									}
								: undefined,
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
					const native =
						role === "goalanalyzer"
							? createGoalAnalyzerTool(() => invocation)
							: createSubagentTools(() => invocation, guidance, token ? { token } : undefined).find(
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
						return {
							state: "blocked",
							reason: splitReason ?? "handoff_rejected",
							value,
						};
					return { state: "completed", value };
				},
			};
		});
	}
}
