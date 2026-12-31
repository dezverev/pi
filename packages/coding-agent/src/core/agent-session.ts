/**
 * AgentSession - Core abstraction for agent lifecycle and session management.
 *
 * This class is shared between all run modes (interactive, print, rpc).
 * It encapsulates:
 * - Agent state access
 * - Event subscription with automatic session persistence
 * - Model and thinking level management
 * - Compaction (manual and auto)
 * - Bash execution
 * - Session switching and branching
 *
 * Modes use this class and add their own I/O layer on top.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { basename, dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import {
	type AfterToolCallContext,
	type AfterToolCallResult,
	type Agent,
	type AgentContext,
	type AgentEvent,
	type AgentMessage,
	type AgentState,
	type AgentTool,
	type AgentToolCallOutcome,
	type BeforeToolCallContext,
	type BeforeToolCallResult,
	type PrepareNextTurnContext,
	runToolCall,
	type StreamFn,
	type ThinkingLevel,
} from "@earendil-works/pi-agent-core";
import {
	contentText,
	getCurrentSystemMessage,
	getCurrentTools,
	retryDelayMs,
	type ToolCall,
} from "@earendil-works/pi-ai";
import type {
	AssistantMessage,
	AuthResult,
	ImageContent,
	Message,
	Model,
	ProviderHeaders,
	SystemMessage,
	TextContent,
	ToolResultMessage,
	Usage,
	UserMessage,
} from "@earendil-works/pi-ai/compat";
import {
	clampThinkingLevel,
	cleanupSessionResources,
	getSupportedThinkingLevels,
	isContextOverflow,
	isRecoverableLength,
	isRetryableAssistantError,
	modelsAreEqual,
	type RetryCallbacks,
	resetApiProviders,
	streamSimple,
} from "@earendil-works/pi-ai/compat";
import { estimateContextTokens as estimateTranscriptTokens } from "@earendil-works/pi-ai/utils/estimate";
import { getAgentDir } from "../config.ts";
import {
	bindImplementationReturn,
	bindInheritedSource,
	bindTaskTransport,
	isCodemodeExecutor,
	takeScriptInput,
} from "../extensions/codemode/identity.ts";
import { showSubagentModelPicker } from "../modes/interactive/components/subagent-model-selector.ts";
import { getThemeByName, theme } from "../modes/interactive/theme/theme.ts";
import { stripFrontmatter } from "../utils/frontmatter.ts";
import { processImage } from "../utils/image-process.ts";
import { sleep } from "../utils/sleep.ts";
import { normalizeToolResultImages } from "../utils/tool-result-images.ts";
import { formatNoApiKeyFoundMessage, formatNoModelSelectedMessage } from "./auth-guidance.ts";
import { type BashResult, executeBashWithOperations } from "./bash-executor.ts";
import { generateBugReportSummary } from "./bug-report.ts";
import type { CacheWarmer, CacheWarmingStatus } from "./cache-warmer.ts";
import {
	type CompactionPreparation,
	type CompactionResult,
	calculateContextTokens,
	collectEntriesForBranchSummary,
	compact,
	estimateContextTokens,
	estimateProjectedContextTokens,
	estimateTokens,
	generateBranchSummary,
	prepareCompaction,
	shouldCompact,
} from "./compaction/index.ts";
import { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS } from "./defaults.ts";
import { exportSessionToHtml, type ToolHtmlRenderer } from "./export-html/index.ts";
import { createToolHtmlRenderer } from "./export-html/tool-renderer.ts";
import {
	type AgentActivityOutcome,
	type BoundaryContextPreview,
	type ContextUsage,
	type ExecuteToolOptions,
	type ExtensionCommandContextActions,
	type ExtensionErrorListener,
	type ExtensionMode,
	ExtensionRunner,
	type ExtensionUIContext,
	type InputSource,
	type MessageEndEvent,
	type MessageStartEvent,
	type MessageUpdateEvent,
	type ReplacedSessionContext,
	type SessionBeforeCompactResult,
	type SessionBeforeTreeResult,
	type SessionBoundaryDraft,
	type SessionCompactFailedEvent,
	type SessionStartEvent,
	type ShutdownHandler,
	type ToolDefinition,
	type ToolExecutionEndEvent,
	type ToolExecutionStartEvent,
	type ToolExecutionUpdateEvent,
	type ToolExposure,
	type ToolInfo,
	type ToolLoadout,
	type TreePreparation,
	type TurnStartEvent,
	type UsageRecord,
	wrapRegisteredTools,
} from "./extensions/index.ts";
import { type BeforeAgentStartTrigger, emitSessionShutdownEvent } from "./extensions/runner.ts";
import { type LearningCommandHost, rememberLessonReview, runLearningCommand } from "./learning/commands.ts";
import { LearningObservationRun, type LearningSummary, renderLearningReflection } from "./learning/observation.ts";
import { pinRecall, RecallOrigin } from "./learning/recall.ts";
import { LessonStore } from "./learning/store.ts";
import { createToolNameMatcher, isMcpToolName } from "./mcp-servers.ts";
import { type BashExecutionMessage, type CustomMessage, convertToLlm } from "./messages.ts";
import { ModelRegistry } from "./model-registry.ts";
import type { ModelRuntime } from "./model-runtime.ts";
import { NestedToolCallRunner } from "./nested-tool-calls.ts";
import { expandPromptTemplate, type PromptTemplate } from "./prompt-templates.ts";
import { NativeResultOrigins, RequestProvenance } from "./request-provenance.ts";
import type { ResourceExtensionPaths, ResourceLoader } from "./resource-loader.ts";
import {
	describeResponseStop,
	isDiscardedIdleResponse,
	managedStopGuidance,
	responseStopFor,
} from "./response-watchdog.ts";
import { exportSessionToJsonl } from "./session-export.ts";
import {
	type BranchSummaryEntry,
	type CompactionEntry,
	type ContextEditEntry,
	getLatestCompactionEntry,
	type SessionEntry,
	SessionManager,
	type SessionMovementLease,
	type SessionProjection,
} from "./session-manager.ts";
import { SETTINGS_DEFAULTS } from "./settings-defaults.ts";
import {
	applyToolModifiers,
	type CacheWarmingMode,
	DEFAULT_TOOL_NAMES,
	type SettingsManager,
	type SubagentExecutionChange,
	type SubagentExecutionSnapshot,
	subagentExecutionPatch,
	subagentFeatureFlags,
} from "./settings-manager.ts";
import { BUILTIN_SLASH_COMMANDS, type SlashCommandInfo } from "./slash-commands.ts";
import { BUILTIN_PATH_PREFIX, createSyntheticSourceInfo, isSyntheticPath, type SourceInfo } from "./source-info.ts";
import type { ChildEnvironment } from "./subagents/child.ts";
import { type CustomAgentEdit, editCustomAgent, inspectCustomAgents } from "./subagents/custom-command.ts";
import type { AuthorizeCustomAgentProject, CustomAgentGeneration } from "./subagents/custom-generation.ts";
import type { CustomAgentPermissions, CustomIssuerSession } from "./subagents/custom-issuer.ts";
import type { SpecialistDelegation } from "./subagents/custom-specialist.ts";
import type { ForegroundDispatch } from "./subagents/foreground.ts";
import { type GoalRun, goalCommand, readGoal, reviewGoal, terminalGoalReviews } from "./subagents/goal.ts";
import { reserveImplementation } from "./subagents/implementation.ts";
import {
	createForegroundDispatch,
	loadCustomGeneration,
	loadManaged,
	loadWorkflows,
} from "./subagents/load-managed.ts";
import type { ManualIssueFactory, ManualJob, ManualOutcome } from "./subagents/manual-group.ts";
import {
	parseSubagentCommand,
	SUBAGENT_NAMES,
	type SubagentProfileName,
	subagentArgumentHint,
	subagentName,
} from "./subagents/names.ts";
import { NativeLoadout, TaskLoadoutError } from "./subagents/native-loadout.ts";
import { assertDirectWrap, directLearningCommand, isPrivateInput } from "./subagents/private-input.ts";
import {
	configureSubagentModel,
	configureSubagentThinking,
	describeSidetaskProfile,
	describeSubagentProfile,
} from "./subagents/profile.ts";
import { RustSymbols } from "./subagents/rust-symbols.ts";
import type { IssuedContext } from "./subagents/selected-context.ts";
import type {
	SubagentTaskManager,
	TaskContext,
	TaskInspection,
	TaskStatus,
	TaskSummary,
} from "./subagents/task-manager.ts";
import type { TaskBatchSummary, TaskTools } from "./subagents/task-tools.ts";
import { workerObservations } from "./subagents/tool-progress.ts";
import { createGoalAnalyzerTool, createSubagentTools } from "./subagents/tools.ts";
import {
	buildSystemPrompt,
	buildSystemPromptSections,
	diffSystemPromptSections,
	type NormalizedBuildSystemPromptOptions,
	normalizeBuildSystemPromptOptions,
} from "./system-prompt.ts";
import { type BashOperations, type BashToolInput, createLocalBashOperations } from "./tools/bash.ts";
import { allToolNames, createAllToolDefinitions } from "./tools/index.ts";
import { createToolDefinitionFromAgentTool, wrapToolDefinition } from "./tools/tool-definition-wrapper.ts";
import { addUsageToTotals, combineUsage, createUsageTotals } from "./usage-totals.ts";
import {
	findLatestResponse,
	getBranchSelection,
	getVirtualModelState,
	isVirtualModel,
	VIRTUAL_MODEL_STATE_ENTRY,
	type VirtualModelStateData,
} from "./virtual-models.ts";

/**
 * Stream functions that resolve auth through a given ModelRuntime themselves, such as the one
 * createAgentSession installs. Summaries sent through them must not pass pre-resolved credentials:
 * the runtime would take them as an explicit API key instead of the stored OAuth login (#11520).
 */
const runtimeStreamFunctions = new WeakMap<StreamFn, ModelRuntime>();
const IMPLEMENTATION_MODE_ENTRY = "implementationsubagent-mode-state";
const agentsCommand = /^\s*\/agents(?:\s|$)/u;
// Synthetic issuers belong only to the hook pipeline, never to agent state or the session log.
function manualAssistant(
	model: Pick<AssistantMessage, "api" | "provider"> & { id: string },
	call: ToolCall,
): AssistantMessage {
	return {
		role: "assistant",
		api: model.api,
		provider: model.provider,
		model: model.id,
		content: [call],
		stopReason: "toolUse",
		timestamp: Date.now(),
		usage: {
			input: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			totalTokens: 0,
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
		},
	};
}

type WorkflowBatch = (jobs: readonly ManualJob[]) => Promise<readonly ManualOutcome[]>;

function isWorkflow(name: string | undefined) {
	return name === "fanout" || name === "closeout-audit" || name === "asset-review" || name === "session-wrap";
}

const shortcutCommand = /^\s*\/([a-z][a-z0-9-]{0,47})(?:\s|$)/u;

/** Mark `streamFn` as resolving auth through `modelRuntime` on its own. */
export function markRuntimeStreamFunction(streamFn: StreamFn, modelRuntime: ModelRuntime): void {
	runtimeStreamFunctions.set(streamFn, modelRuntime);
}

// ============================================================================
// Skill Block Parsing
// ============================================================================

/** Parsed skill block from a user message */
export interface ParsedSkillBlock {
	name: string;
	location: string;
	content: string;
	userMessage: string | undefined;
}

/**
 * Parse a skill block from message text.
 * Returns null if the text doesn't contain a skill block.
 */
export function parseSkillBlock(text: string): ParsedSkillBlock | null {
	const match = text.match(/^<skill name="([^"]+)" location="([^"]+)">\n([\s\S]*?)\n<\/skill>(?:\n\n([\s\S]+))?$/);
	if (!match) return null;
	return {
		name: match[1],
		location: match[2],
		content: match[3],
		userMessage: match[4]?.trim() || undefined,
	};
}

/** Tool execution events of calls a tool made through `ctx.executeTool()` carry `parentToolCallId`. */
type WithParentToolCallId<E> = E extends {
	type: "tool_execution_start" | "tool_execution_update" | "tool_execution_end";
}
	? E & { parentToolCallId?: string }
	: E;

/** Only opaque identifiers and host-owned metadata cross the subscriber boundary. */
type TaskStateEvent = Readonly<
	Pick<TaskStatus, "id" | "role" | "agent" | "sequence" | "required" | "detached"> & {
		type: "task_state";
		owner: string;
		state: TaskStatus["state"] | "launch_failed";
		responseStop?: Readonly<TaskStatus["responseStop"]>;
	}
>;

/** Session-specific events that extend the core AgentEvent */
export type AgentSessionEvent =
	| TaskStateEvent
	| { type: "task_reports_discarding"; owner: string; ids: string[]; message: string }
	| WithParentToolCallId<Exclude<AgentEvent, { type: "agent_end" }>>
	| {
			type: "agent_end";
			messages: AgentMessage[];
			willRetry: boolean;
	  }
	| ReturnType<TaskTools["outcome"]>
	| { type: "agent_settled"; aborted: boolean }
	| { type: "response_waiting"; waiting: boolean }
	| {
			type: "queue_update";
			steering: readonly string[];
			followUp: readonly string[];
	  }
	| { type: "compaction_start"; reason: "manual" | "threshold" | "overflow" }
	| { type: "entry_appended"; entry: SessionEntry }
	| { type: "session_info_changed"; name: string | undefined }
	| { type: "thinking_level_changed"; level: ThinkingLevel }
	| {
			type: "compaction_end";
			reason: "manual" | "threshold" | "overflow";
			result: CompactionResult | undefined;
			aborted: boolean;
			willRetry: boolean;
			errorMessage?: string;
	  }
	| { type: "auto_retry_start"; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
	| { type: "auto_retry_end"; success: boolean; attempt: number; finalError?: string }
	| {
			type: "summarization_retry_scheduled";
			attempt: number;
			maxAttempts: number;
			delayMs: number;
			errorMessage: string;
	  }
	| { type: "summarization_retry_attempt_start"; source: "branchSummary" }
	| {
			type: "summarization_retry_attempt_start";
			source: "compaction";
			reason: "manual" | "threshold" | "overflow";
	  }
	| { type: "summarization_retry_finished" }
	| { type: "bash_execution_update"; id?: string; delta: string };

/** Listener function for agent session events */
export type AgentSessionEventListener = (event: AgentSessionEvent) => void;

// ============================================================================
// Types
// ============================================================================

function withoutDeletedHeaders(headers: ProviderHeaders | undefined): Record<string, string> | undefined {
	return headers
		? Object.fromEntries(Object.entries(headers).filter((entry): entry is [string, string] => entry[1] !== null))
		: undefined;
}

/** Fixed by the constructing host, never inferred from extension UI bindings. */
export type SubagentHost = "interactive" | "rpc" | "print" | "json" | "sdk" | "sdk-long-lived" | "worker";

export interface AgentSessionConfig {
	subagentHost?: SubagentHost;
	authorizeCustomAgentProject?: AuthorizeCustomAgentProject;
	/** @internal SDK stream ownership and read-only lookup. */
	customIssuer?: CustomIssuerSession;
	workerTaskContext?: TaskContext;
	/** @internal */
	specialistDelegation?: SpecialistDelegation;
	agent: Agent;
	sessionManager: SessionManager;
	settingsManager: SettingsManager;
	cwd: string;
	/** Agent directory containing the built-in subagent profiles. */
	subagentAgentDir?: string;
	/** Propagate an outer tool-image block override into nested subagent sessions. */
	blockSubagentToolImages?: boolean;
	rustSymbols?: RustSymbols;
	/** Models to cycle through with Ctrl+P (from --models flag) */
	scopedModels?: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;
	/** Resource loader for extensions, skills, prompts, themes, context files, and system prompt */
	resourceLoader: ResourceLoader;
	/** SDK custom tools registered outside extensions */
	customTools?: ToolDefinition[];
	/** Canonical model/auth runtime used by coding-agent internals. */
	modelRuntime: ModelRuntime;
	/** Keeps the prompt cache entry of the last session request warm. */
	cacheWarmer?: Pick<CacheWarmer, "cancel" | "drain" | "status" | "onAgentSettled" | "onModeChanged" | "onWarmed">;
	/** Initial active built-in tool names. Default: [read, bash, edit, write] */
	initialActiveToolNames?: string[];
	/**
	 * Whether the initial tools come from the `defaultTools` setting. When true, a resumed session
	 * replaces them with the loadout its transcript records, with `defaultToolModifiers` applied, and
	 * reload activates tools newly added to the setting. Tools removed from it stay active.
	 */
	usesDefaultTools?: boolean;
	/**
	 * `+name`/`-name` entries applied on top of the `defaultTools` setting, from `--tools`. Reload
	 * applies them to the reloaded setting too, so a removed tool stays removed.
	 */
	defaultToolModifiers?: string[];
	/**
	 * Optional allowlist of tool names or patterns (`*` matches any characters). When provided, only
	 * matching tools are exposed. A non-empty list without `mcp__` entries also keeps MCP tools
	 * registered for codemode and tool_search; only tool_search can declare them. An empty list
	 * exposes no tools.
	 */
	allowedToolNames?: string[];
	/** Optional denylist of tool names or patterns. When provided, matching tools are not exposed. */
	excludedToolNames?: string[];
	/**
	 * Override base tools (useful for custom runtimes).
	 *
	 * These are synthesized into minimal ToolDefinitions internally so AgentSession can keep
	 * a definition-first registry even when callers provide plain AgentTool instances.
	 */
	baseToolsOverride?: Record<string, AgentTool>;
	/** Mutable ref used by Agent to access the current ExtensionRunner */
	extensionRunnerRef?: { current?: ExtensionRunner };
	/** Session start event metadata emitted when extensions bind to this runtime. */
	sessionStartEvent?: SessionStartEvent;
}

export interface ExtensionBindings {
	uiContext?: ExtensionUIContext;
	mode?: ExtensionMode;
	commandContextActions?: ExtensionCommandContextActions;
	abortHandler?: () => void;
	shutdownHandler?: ShutdownHandler;
	onError?: ExtensionErrorListener;
}

export type QueuedInputDisposition = "handled" | "queued";
export type PromptDisposition = QueuedInputDisposition | "started";

/** Options for AgentSession.prompt() */
export interface PromptOptions {
	/** Whether to dispatch extension commands and expand skill commands and prompt templates (default: true) */
	expandPromptTemplates?: boolean;
	/** Image attachments */
	images?: ImageContent[];
	/** Prevent dispatch if the caller cancels before asynchronous prompt preparation completes. */
	preflightSignal?: AbortSignal;
	/** When streaming, how to queue the message: "steer" (interrupt) or "followUp" (wait). Required if streaming. */
	streamingBehavior?: "steer" | "followUp";
	/** Source of input for extension input event handlers. Defaults to "interactive". */
	source?: InputSource;
	/** Internal hook used by RPC mode to observe how an accepted prompt was dispatched. Not called if the prompt is rejected. */
	preflightResult?: (disposition: PromptDisposition) => void;
	/** RPC must flush a manual background receipt before the reservation can commit. */
	manualTaskReceipt?: (taskId: string) => Promise<void>;
}

/** Options for model/thinking mutations. */
export interface ModelMutationOptions {
	/** Persist the new value to global defaults. Defaults to session-only. */
	persist?: boolean;
}

/** Result from cycleModel() */
export interface ModelCycleResult {
	model: Model<any>;
	thinkingLevel: ThinkingLevel;
	/** Whether cycling through scoped models (--models flag) or all available */
	isScoped: boolean;
}

/** Session statistics for /session command */
export interface SessionStats {
	sessionFile: string | undefined;
	sessionId: string;
	userMessages: number;
	assistantMessages: number;
	toolCalls: number;
	toolResults: number;
	totalMessages: number;
	tokens: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		total: number;
	};
	cost: number;
	contextUsage?: ContextUsage;
}

interface ToolDefinitionEntry {
	definition: ToolDefinition;
	sourceInfo: SourceInfo;
}

interface SummaryBudget {
	active: number;
	allowance: number;
}

function compactContextKey(model: Model<string>): string {
	return JSON.stringify([model.provider, model.id]);
}

function estimateMessagesTokens(messages: AgentMessage[]): number {
	let tokens = 0;
	for (const message of messages) {
		tokens += estimateTokens(message);
	}
	return tokens;
}

// ============================================================================
// AgentSession Class
// ============================================================================

/**
 * Index of the model to cycle to, or undefined when there is nothing to switch to.
 * When the current model is not in the list (currentIndex -1), forward picks the first
 * entry and backward the last, so a one-entry list still selects its only model.
 */
function getNextCycleIndex(
	currentIndex: number,
	length: number,
	direction: "forward" | "backward",
): number | undefined {
	if (length === 0) return undefined;
	if (currentIndex === -1) return direction === "forward" ? 0 : length - 1;
	if (length === 1) return undefined;
	return direction === "forward" ? (currentIndex + 1) % length : (currentIndex - 1 + length) % length;
}

export type RolePreferenceChoice = Readonly<
	(
		| { kind: "native"; name: SubagentProfileName; action: "model" | "globalmodel" | "thinking" }
		| { kind: "custom"; id: string; action: CustomAgentEdit["setting"] }
	) & { choose: () => Promise<void> }
>;

export class AgentSession {
	readonly agent: Agent;
	readonly sessionManager: SessionManager;
	readonly settingsManager: SettingsManager;
	private readonly _subagentHost: SubagentHost;
	readonly #authorizeCustomAgentProject?: AuthorizeCustomAgentProject;
	#customAgents?: CustomAgentGeneration;
	readonly #projectCalls = new WeakMap<object, { signal: AbortSignal; current: () => boolean }>();
	readonly #customIssuer?: CustomIssuerSession;
	private readonly workerTaskContext?: TaskContext;
	readonly #specialistDelegation?: SpecialistDelegation;
	#specialistDispatch?: ForegroundDispatch;
	private _effectiveSubagentExecution: SubagentExecutionSnapshot;
	private _taskManager?: SubagentTaskManager;
	private _taskInbox?: Map<string, TaskStateEvent>;
	private _unsubscribeTaskEvents?: () => void;
	private _requestProvenance?: RequestProvenance;
	private _nativeResults?: NativeResultOrigins;
	/** @internal SDK request transport and issuing-turn lookup. */
	get requestProvenance(): RequestProvenance | undefined {
		return this._requestProvenance;
	}

	/** @internal Pass the issuing assistant for model calls; omit only for the manual cutoff. */
	getIssuedContext(assistant?: AssistantMessage): IssuedContext | undefined {
		const provenance = this._requestProvenance;
		if (!provenance) return;
		const snapshot = assistant === undefined ? provenance.latest : provenance.forIssue(assistant);
		const runtime = this._modelRuntime;
		if (!snapshot?.history || !runtime.issuedForInheritance(snapshot)) return;
		const isCurrent: IssuedContext["isCurrent"] = (candidate) =>
			candidate === snapshot &&
			provenance === this._requestProvenance &&
			provenance.isCurrent(candidate) &&
			!this._transitioning &&
			this._reloadState === "ready" &&
			!this._shutdownDrain &&
			!this._disposed;
		if (isCurrent(snapshot)) return Object.freeze({ snapshot, runtime, isCurrent });
	}

	private _foreground?: ForegroundDispatch;
	private _taskTools?: TaskTools;
	private _taskLaunchAvailable = false;
	private _settlementPark?: AbortController;
	private _taskTargetCollisions?: Set<string>;
	private _taskBatches?: WeakMap<object, Map<string, { nested: boolean; authorized: boolean; closed: boolean }>>;
	private _pendingTaskTurn?: AssistantMessage;
	private _deferredTaskTurn?: AssistantMessage;
	private _taskGuardExplanation?: { reason: string; answered: boolean };
	private _movementLease?: SessionMovementLease;
	private _ownerEpoch = 0;
	private _customEditEpoch = 0;
	private _customEditController?: AbortController;
	private _transitioning = false;
	private _disposed = false;
	private _shutdown?: Promise<void>;
	private _shutdownDrain?: Promise<void>;
	private _preflightsDrained?: () => void;

	/** @internal Runtime construction sees the fenced candidate before settings publication. */
	get subagentTaskManager(): SubagentTaskManager | undefined {
		return this._taskManager;
	}
	private _reloadState: "ready" | "reloading" | "restart-required" = "ready";

	/** Local snapshots only; independent of the model's current tool selection. */
	listSubagentTasks(): TaskSummary[] {
		this._assertRuntimeReady();
		return this._taskManager?.listForInspection() ?? [];
	}

	inspectSubagentTask(id: string): TaskInspection | undefined {
		this._assertRuntimeReady();
		return this._taskManager?.inspect(id);
	}

	cancelSubagentTask(id: string): TaskSummary {
		this._assertRuntimeReady();
		const manager = this._taskManager;
		const current = manager?.listForInspection().find((task) => task.id === id);
		if (!manager || !current) throw new Error("Task unavailable");
		manager.cancel(id);
		return manager.listForInspection().find((task) => task.id === id) ?? { ...current, state: "cancelled" as const };
	}

	/** Trusted user controls only. Never expose as a model tool or treat as delivery. */
	confirmImplementationRecovery(
		id: string,
		confirmation: { failureAcknowledged: boolean; artifactsInspected: boolean },
	): void {
		if (confirmation?.failureAcknowledged !== true || confirmation.artifactsInspected !== true)
			throw new Error("Explicit failure acknowledgment and artifact inspection required");
		this._assertRuntimeReady();
		if (
			!this.isIdle ||
			this._promptPreflightCount ||
			this._queueInputsInFlight ||
			this._goalController ||
			this._isEmittingAgentSettled ||
			this.pendingMessageCount ||
			this.isBashRunning
		)
			throw new Error("Implementation recovery requires an idle parent");
		if (!this._taskManager) throw new Error("Managed session required");
		this._taskManager.confirmImplementationInspection(id);
	}

	get subagentHost(): SubagentHost {
		return this._subagentHost;
	}

	get supportsDetachedSubagents(): boolean {
		return (
			this.subagentHost === "interactive" || this.subagentHost === "rpc" || this.subagentHost === "sdk-long-lived"
		);
	}

	get effectiveSubagentExecution(): SubagentExecutionSnapshot {
		return this._effectiveSubagentExecution;
	}

	private _scopedModels: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>;

	// Event subscription state
	private _unsubscribeAgent?: () => void;
	private _eventListeners: AgentSessionEventListener[] = [];
	private _isAgentRunActive = false;
	private _manualSidetask?: AbortController;
	#manualWorkflow?: string;
	#wrapTasks = new Set<string>();
	#wrapCandidate?: string;
	#learningTransform?: Agent["transformContext"];
	// A withdrawal in another open session for the same grant also supersedes an unfinished binding.
	static #pendingDisclosures = new Map<string, AbortController>();
	#lessonReviews = new Map<string, string>();
	#disclosureController?: AbortController;
	#learning?: {
		grantId?: string;
		active?: {
			run: LearningObservationRun;
			calls: WeakMap<object, string>;
			capture?: (safe: () => boolean) => Promise<void>;
		};
		last?: LearningSummary & { completed: boolean };
		current(): boolean;
		dispose(): void;
	};

	#forgetLearning(): void {
		const learning = this.#learning;
		this.#learning = undefined;
		learning?.active?.run.invalidate();
		try {
			learning?.dispose();
		} catch {
			// A host trust watcher cannot interfere with session cleanup.
		}
	}

	#currentLearning() {
		const learning = this.#learning;
		if (!learning) return;
		if (learning.current() && learning === this.#learning) return learning;
		if (learning === this.#learning) this.#forgetLearning();
	}

	/** @internal Local controls only. Never an input to the model or extension events. */
	getLastLearningSummary(): (LearningSummary & { completed: boolean }) | undefined {
		const last = this.#currentLearning()?.last;
		return last && structuredClone(last);
	}

	#recall?: {
		issue: NonNullable<ReturnType<typeof pinRecall>>;
		origin?: RecallOrigin;
		signal?: AbortSignal;
		consumed?: boolean;
		dispose?: () => void;
	};

	#clearRecall(): void {
		const recall = this.#recall;
		this.#recall = undefined;
		try {
			recall?.dispose?.();
		} catch {
			// Trust watcher cleanup cannot affect ordinary run settlement.
		}
	}

	#startRecall(prompt: string): void {
		try {
			const manager = this._taskManager;
			const run = this._foreground?.currentRunId;
			const request = this.#authorizeCustomAgentProject;
			const ui = this._extensionUIContext;
			const model = this.model;
			if (
				!manager ||
				!run ||
				!request ||
				!ui?.notify ||
				!model ||
				isVirtualModel(model) ||
				!this.supportsDetachedSubagents ||
				this._baseToolsOverride ||
				!this.sessionManager.isPersisted()
			)
				return;
			const notify = ui.notify;
			const cwd = this._cwd;
			const owner = this._ownerEpoch;
			const edit = this._customEditEpoch;
			const trust = this.settingsManager.projectTrustSignal;
			const queue = this.agent.queuedInputSignal;
			const project = loadCustomGeneration().authorize(cwd, request, () => this.settingsManager.isProjectTrusted());
			if (!project) return;
			const snapshot = structuredClone(model);
			const runtime = this.modelRuntime;
			const provider = runtime.getProvider(model.provider);
			const current = () =>
				this._isAgentRunActive &&
				!this._agentRunAbortRequested &&
				!this._retryAttempt &&
				!this._shutdownDrain &&
				!this._transitioning &&
				this._reloadState === "ready" &&
				!this._queueInputsInFlight &&
				!this._promptPreflightCount &&
				!this._pendingNextTurnMessages.length &&
				!queue.aborted &&
				!this.agent.hasQueuedMessages() &&
				!this.isBashRunning &&
				this._taskManager === manager &&
				this.sessionId === manager.owner.sessionId &&
				this._ownerEpoch === owner &&
				this._customEditEpoch === edit &&
				this._foreground?.currentRunId === run &&
				this._cwd === cwd &&
				!trust.aborted &&
				project.current() &&
				this.sessionManager.isPersisted() &&
				this.effectiveSubagentExecution.mode === "managed" &&
				this.effectiveSubagentExecution.tasks.recallLessons === true &&
				this._resourceLoader.isContextEnabled?.() === true &&
				this._extensionUIContext === ui &&
				ui.notify === notify &&
				this._shortcutResourcesReady &&
				!this._shortcutOwners().has("learning") &&
				this.model === model &&
				isDeepStrictEqual(model, snapshot) &&
				runtime === this.modelRuntime &&
				!!provider &&
				runtime.getProvider(model.provider) === provider &&
				isDeepStrictEqual(runtime.getPhysicalModel(model.provider, model.id), snapshot);
			const issue = pinRecall(this._subagentAgentDir, cwd, this.settingsManager, prompt, current, (notice) =>
				ui.notify(notice, "info"),
			);
			if (issue) {
				const unsubscribe = project.subscribe?.();
				const offError = this._extensionRunner.onError(() => this.#clearRecall());
				this.#recall = {
					issue,
					dispose: () => {
						offError();
						unsubscribe?.();
					},
				};
			}
		} catch {
			this.#clearRecall();
		}
	}

	/** @internal Bound only for a directly prompted root. */
	get recallOrigin() {
		return this.#recall?.origin;
	}

	/** @internal Only the first SDK stream belonging to this prepared root may obtain the adapter. */
	takeLearningWire(signal: AbortSignal | undefined, messages: Message[], auditable: () => boolean) {
		const recall = this.#recall;
		if (!recall || recall.consumed) return;
		recall.consumed = true;
		const origin = recall.origin;
		if (!signal || signal !== recall.signal || !origin?.matches(messages)) return;
		try {
			return recall.issue(() => this.#recall === recall && !signal.aborted && origin.current() && auditable());
		} catch {
			return;
		}
	}

	#startLearning(): void {
		const manager = this._taskManager;
		const runId = this._foreground?.currentRunId;
		const request = this.#authorizeCustomAgentProject;
		if (!manager || !runId || !request || !this.supportsDetachedSubagents) return;
		const cwd = this._cwd;
		try {
			const trust = this.settingsManager.projectTrustSignal;
			const queue = this.agent.queuedInputSignal;
			const project = loadCustomGeneration().authorize(cwd, request, () => this.settingsManager.isProjectTrusted());
			if (!project) return;
			const signal = AbortSignal.any([trust, queue, project.signal]);
			const current = () =>
				project.current() &&
				!signal.aborted &&
				this._taskManager === manager &&
				this.sessionId === manager.owner.sessionId &&
				this._cwd === cwd &&
				this._foreground?.currentRunId === runId &&
				!this._agentRunAbortRequested &&
				!this._shutdownDrain &&
				!this._transitioning &&
				this._reloadState === "ready" &&
				!this._queueInputsInFlight &&
				!this._promptPreflightCount &&
				!this._pendingNextTurnMessages.length &&
				!this.isBashRunning &&
				// These hooks can redact in place without returning a replacement. Don't retain
				// copies of the dialogue or tool output just to compare before and after.
				this.agent.transformContext === this.#learningTransform &&
				!this.hasExtensionHandlers("message_start") &&
				!this.hasExtensionHandlers("message_end") &&
				!this.hasExtensionHandlers("tool_execution_end") &&
				!this.hasExtensionHandlers("tool_result") &&
				!this.hasExtensionHandlers("context") &&
				!this.hasExtensionHandlers("context_with_system") &&
				!this.hasExtensionHandlers("before_provider_request");
			if (!current()) return;
			const run = new LearningObservationRun();
			let grantId: string | undefined;
			if (this.effectiveSubagentExecution.tasks.captureLessons && this.sessionManager.isPersisted()) {
				try {
					const store = new LessonStore(this._subagentAgentDir, cwd);
					if (store.trusted()) grantId = store.readAuthority().grantId;
				} catch {
					// Local reflection remains available, but this run cannot supply durable evidence.
				}
			}
			const unsubscribe = project.subscribe?.();
			const forget = () => this.#forgetLearning();
			this.#learning = {
				grantId,
				active: { run, calls: new WeakMap(), capture: this.#prepareRecheckCapture() },
				current,
				dispose: () => {
					signal.removeEventListener("abort", forget);
					unsubscribe?.();
				},
			};
			signal.addEventListener("abort", forget, { once: true });
			this.#currentLearning();
		} catch {
			this.#forgetLearning();
		}
	}

	#prepareRecheckCapture(): ((safe: () => boolean) => Promise<void>) | undefined {
		const effective = this.effectiveSubagentExecution;
		const ui = this._extensionUIContext;
		const owner = this._ownerEpoch;
		if (
			!effective.tasks.reflectAfterRecheck ||
			!effective.tasks.captureLessons ||
			!this.sessionManager.isPersisted() ||
			!ui?.notify ||
			this._baseToolsOverride ||
			!this._shortcutResourcesReady ||
			this._shortcutOwners().has("learning")
		)
			return;
		let store: LessonStore | undefined;
		try {
			// Pin the checkout and profile, and require consent before the first tool call.
			store = new LessonStore(this._subagentAgentDir, this._cwd);
			if (!store.trusted() || !store.readAuthority().granted) return;
		} catch {
			// Report unavailable storage only on an opted-in, successful match.
			store = undefined;
		}
		const enabled = (settings?: SubagentExecutionSnapshot) =>
			settings?.mode === "managed" &&
			settings.tasks.observeLearning &&
			settings.tasks.reflectAfterRecheck &&
			settings.tasks.captureLessons;
		const prior = this.settingsManager.preflightSubagentExecution().then(enabled, () => false);
		return async (safe) => {
			if (!(await prior)) return;
			const current = () =>
				ui === this._extensionUIContext &&
				owner === this._ownerEpoch &&
				effective === this.effectiveSubagentExecution &&
				safe();
			let reported = false;
			if (store) {
				await this.#withLearningHost(
					current,
					(host, preferences) => {
						if (!enabled(preferences) || !host.last || !host.authorized() || !host.store.readAuthority().granted)
							return;
						const when = host.last.keywords.join(" ");
						const result = runLearningCommand(
							`/learning capture ${when} | @last | Repeat the same check after changes | The cause of the failure is unknown`,
							host,
						);
						if (result.ok && host.authorized() && host.store.trusted() && host.store.readAuthority().granted) {
							reported = true;
							return ui.notify(result.message, "info");
						}
					},
					undefined,
					store,
				).catch(() => undefined);
			}
			if (!reported && ui === this._extensionUIContext && owner === this._ownerEpoch)
				await ui.notify("Automatic lesson capture skipped. Check /learning status and private storage.", "warning");
		};
	}

	#finishLearning(completed: boolean): Promise<void> | undefined {
		const learning = this.#currentLearning();
		if (!learning?.active) return;
		const { capture } = learning.active;
		const summary = learning.active.run.summary();
		learning.active.run.invalidate();
		learning.active = undefined;
		if (!summary.observations.length && !summary.omitted) {
			this.#forgetLearning();
			return;
		}
		learning.last = { ...summary, completed };
		if (summary.match && this.effectiveSubagentExecution.tasks.reflectAfterRecheck)
			return this.#notifyRecheck(learning.last, capture);
	}

	async #notifyRecheck(
		summary: LearningSummary & { completed: boolean },
		capture?: (safe: () => boolean) => Promise<void>,
	): Promise<void> {
		try {
			const ui = this._extensionUIContext;
			if (!ui?.notify) return;
			const safe = () =>
				summary.completed &&
				this.#currentLearning()?.last === summary &&
				!this._taskManager?.busy &&
				this._isAgentRunActive &&
				!this._manualSidetask &&
				!this.isCompacting &&
				!this.pendingMessageCount &&
				!this._taskTools?.needsDeliveryControls &&
				!this._taskManager
					?.list()
					.some(
						(task) =>
							(task.detached && task.required && !task.acknowledged) ||
							(task.reportLost && !task.artifactsInspected),
					) &&
				this._shortcutResourcesReady &&
				!this._shortcutOwners().has("learning");
			if (safe()) {
				await ui.notify(renderLearningReflection(summary), "info");
				if (capture) await capture(safe);
			} else
				await ui.notify(
					"Automatic reflection skipped: run incomplete, work pending or command unavailable.",
					"warning",
				);
		} catch {
			// Local delivery must never change the foreground outcome or prevent settlement.
		}
	}

	get isManualWorkflowRunning(): boolean {
		return !!this.#manualWorkflow;
	}
	#manualCustom?: { assistant: AssistantMessage; lookup: CustomIssuerSession["lookup"] };
	private _inheritedScripts?: WeakMap<AssistantMessage, Set<string>>;
	private readonly _customScripts = new WeakMap<
		object,
		{ assistant: AssistantMessage; id: string; current(commit?: boolean): boolean }
	>();
	private _manualFork?: { assistant?: AssistantMessage; issued: IssuedContext };
	private _queueInputsInFlight = 0;
	private _promptPreflightCount = 0;
	private _agentRunAbortRequested = false;
	private _idleWaitPromise: Promise<void> | undefined;
	private _resolveIdleWait: (() => void) | undefined;

	/** Tracks pending steering messages for UI display. Removed when delivered. */
	private _steeringMessages: string[] = [];
	/** Tracks pending follow-up messages for UI display. Removed when delivered. */
	private _followUpMessages: string[] = [];
	/** Queued user messages whose images are normalized when they are delivered. */
	private _queuedMessagesWithImages = new WeakSet<AgentMessage>();
	/** Custom messages submitted as steering or follow-up input, tracked by queued object identity. */
	private readonly _queuedCustomMessages = new WeakSet<object>();
	/** Messages queued to be included with the next user prompt as context ("asides"). */
	private _pendingNextTurnMessages: CustomMessage[] = [];
	/** Context-only custom messages queued during a run, flushed once the current turn's tool results are in. */
	private _pendingCustomMessages: CustomMessage[] = [];

	// Compaction state
	private readonly _compactContexts = new Map<string, number>();
	private readonly _pendingSummaryWindows = new Map<string, number>();
	private readonly _sdkRequests = new WeakMap<AbortSignal, { model: Model<string>; selection: Model<string> }>();
	private _compactionAbortController: AbortController | undefined = undefined;
	private _autoCompactionAbortController: AbortController | undefined = undefined;
	private _overflowRecoveryAttempted = false;

	// Branch summarization state
	private _branchSummaryAbortController: AbortController | undefined = undefined;

	// Retry state
	private _retryAbortController: AbortController | undefined = undefined;
	private _retryAttempt = 0;
	/**
	 * Failed response that the next request repeats, set by auto-retry and overflow recovery. The
	 * retry is routed with it as `failed`, since the context no longer contains it.
	 */
	private _failedResponse: AssistantMessage | undefined;

	// Bash execution state
	private readonly _bashAbortControllers = new Set<AbortController>();
	private _pendingBashMessages: BashExecutionMessage[] = [];

	// Extension system
	private _extensionRunner!: ExtensionRunner;
	private _turnIndex = 0;
	private readonly _entryIdsByMessage = new WeakMap<object, string>();
	private readonly _boundaryDispatchedMessages = new WeakSet<object>();
	private _lastAssistantMessage: AssistantMessage | undefined;
	private _lastActivityOutcome: AgentActivityOutcome = "completed";
	private _isBeforeSettle = false;
	private _abortDuringBeforeSettle = false;
	private _isEmittingAgentSettled = false;
	private readonly _deferredSettledActions: Array<() => Promise<void>> = [];

	private _resourceLoader: ResourceLoader;
	private _customTools: ToolDefinition[];
	private _subagentAgentDir: string;
	private readonly _blockSubagentToolImages: boolean;
	private readonly rustSymbols: RustSymbols;
	private readonly ownsRustSymbols: boolean;
	/** Registration settings are applied only when building the runtime, not when /settings saves them. */
	private readonly _unloadedSubagents = new Set<string>();
	private _disabledSubagents = new Set<string>();
	#goalAnalyzer?: ToolDefinition;
	private _goalController?: AbortController;
	private _goalReviewController?: AbortController;
	private readonly _goalInputs = new Set<Promise<unknown>>();
	private _baseToolDefinitions: Map<string, ToolDefinition> = new Map();
	private _cwd: string;
	private _extensionRunnerRef?: { current?: ExtensionRunner };
	private _initialActiveToolNames?: string[];
	/**
	 * Tools of the restored or reloaded loadout that are not registered yet, such as tools of MCP
	 * servers that are still connecting. They are activated when they are registered, and dropped when
	 * `setActiveToolsByName()` deactivates a tool or the next agent run starts.
	 */
	private _pendingToolNames = new Set<string>();
	private readonly _nativeLoadout = new NativeLoadout();
	private _nativeCollisions = new Set<string>();
	private _usesDefaultTools: boolean;
	private _defaultToolModifiers: string[];
	private readonly _excludedToolNames?: readonly string[];
	/** Matches the `--tools` entries: tool names or patterns. */
	private _allowedTools?: (name: string) => boolean;
	/**
	 * Whether the allowlist filters MCP tools: it is empty (`--no-tools`) or names an MCP tool
	 * (`mcp__*`). Otherwise it keeps MCP tools registered for codemode and tool_search.
	 */
	private _allowlistFiltersMcp = false;
	private _excludedTools?: (name: string) => boolean;
	private _baseToolsOverride?: Record<string, AgentTool>;
	private _sessionStartEvent: SessionStartEvent;
	private _extensionUIContext?: ExtensionUIContext;
	private _shortcutResourcesReady = false;
	private _extensionMode: ExtensionMode = "print";
	private _extensionCommandContextActions?: ExtensionCommandContextActions;
	private _extensionAbortHandler?: () => void;
	private _extensionShutdownHandler?: ShutdownHandler;
	private _extensionErrorListener?: ExtensionErrorListener;
	private _extensionErrorUnsubscriber?: () => void;

	private _modelRuntime: ModelRuntime;
	private _cacheWarmer?: AgentSessionConfig["cacheWarmer"];

	// Tool registry for extension getTools/setTools
	private _toolRegistry: Map<string, AgentTool> = new Map();
	/** Created on the first `ctx.executeTool()` call. */
	private _nestedToolCalls: NestedToolCallRunner | undefined;
	/** Declared tools whose declarations requests leave out, from `prepareLoadout` hooks. */
	private _hiddenDeclarations: ReadonlySet<string> = new Set();
	private _toolDefinitions: Map<string, ToolDefinitionEntry> = new Map();
	private _toolPromptSnippets: Map<string, string> = new Map();
	private _toolPromptGuidelines: Map<string, string[]> = new Map();

	private _baseSystemPromptOptions!: NormalizedBuildSystemPromptOptions;
	/** Prompt options after before_agent_start mutations for the active run. */
	private _runSystemPromptOptions?: NormalizedBuildSystemPromptOptions;

	constructor(config: AgentSessionConfig) {
		this.agent = config.agent;
		this.sessionManager = config.sessionManager;
		this.settingsManager = config.settingsManager;
		this._subagentHost = config.subagentHost ?? "sdk";
		this.#authorizeCustomAgentProject = config.authorizeCustomAgentProject;
		this.#customIssuer = config.customIssuer;
		if (this._subagentHost === "worker") {
			this.workerTaskContext = config.workerTaskContext;
			this.#specialistDelegation = config.specialistDelegation;
		}
		this._effectiveSubagentExecution =
			this.subagentHost === "worker"
				? Object.freeze({ mode: "legacy", tasks: Object.freeze({ ...SETTINGS_DEFAULTS.subagentTasks }) })
				: this.settingsManager.startupSubagentExecution;
		this._scopedModels = config.scopedModels ?? [];
		this._resourceLoader = config.resourceLoader;
		this._customTools = config.customTools ?? [];
		this._subagentAgentDir = config.subagentAgentDir ?? getAgentDir();
		this._blockSubagentToolImages = config.blockSubagentToolImages ?? false;
		this._cwd = config.cwd;
		this.ownsRustSymbols = !config.rustSymbols;
		this.rustSymbols =
			config.rustSymbols ??
			new RustSymbols(this._cwd, this._subagentAgentDir, () => this.settingsManager.isProjectTrusted());
		this._modelRuntime = config.modelRuntime;
		this._cacheWarmer = config.cacheWarmer;
		if (this._cacheWarmer) {
			this._cacheWarmer.onWarmed = (entry) => this._emit({ type: "entry_appended", entry });
		}
		this._extensionRunnerRef = config.extensionRunnerRef;
		this._initialActiveToolNames = config.initialActiveToolNames;
		this._usesDefaultTools = config.usesDefaultTools ?? false;
		this._defaultToolModifiers = config.defaultToolModifiers ?? [];
		if (config.allowedToolNames) {
			this._allowedTools = createToolNameMatcher(config.allowedToolNames);
			this._allowlistFiltersMcp =
				config.allowedToolNames.length === 0 || config.allowedToolNames.some((entry) => entry.startsWith("mcp__"));
		}
		this._excludedToolNames = config.excludedToolNames;
		this._excludedTools = config.excludedToolNames ? createToolNameMatcher(config.excludedToolNames) : undefined;
		this._baseToolsOverride = config.baseToolsOverride;
		this._sessionStartEvent = config.sessionStartEvent ?? { type: "session_start", reason: "startup" };

		if (this._effectiveSubagentExecution.mode === "managed") {
			this._taskManager = this._newTaskManager(this._effectiveSubagentExecution);
			this._movementLease = this.sessionManager.acquireMovementLease(this._projectionChanged);
		}
		try {
			this.#customAgents = this.#discoverCustomAgents(this._effectiveSubagentExecution);
			this._initializeRuntime();
		} catch (error) {
			const failed = this.#customAgents;
			this.#customAgents = undefined;
			failed?.dispose();
			this._movementLease?.release();
			void this._taskManager?.shutdown();
			this._disconnectFromAgent();
			throw error;
		}
	}

	#discoverCustomAgents(snapshot: SubagentExecutionSnapshot): CustomAgentGeneration | undefined {
		if (this._subagentHost === "worker" || snapshot.mode !== "managed" || snapshot.tasks.customAgents === "off") {
			return;
		}
		return loadCustomGeneration().createCustomAgentGeneration({
			snapshot,
			agentDir: this._subagentAgentDir,
			cwd: this._cwd,
			authorizeProject: this.#authorizeCustomAgentProject,
			isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
			projectTrustSignal: this.settingsManager.projectTrustSignal,
			reservedNames: [
				...allToolNames,
				...BUILTIN_SLASH_COMMANDS.map(({ name }) => name),
				"debug",
				"sidetask",
				"subagents",
				"tasks",
				"codemode",
				"custom-agent",
				...["start", "status", "wait", "result", "cancel"].flatMap((action) => [
					`task_${action}`,
					`task-${action}`,
				]),
			],
		});
	}

	private _customNativeCallable() {
		const registration = this._baseToolDefinitions;
		const callable = this.getCallableToolNames();
		const permitted = new Set(applyToolModifiers(callable, this._defaultToolModifiers));
		return callable.filter(
			(name) =>
				permitted.has(name) && registration.has(name) && this.getToolDefinition(name) === registration.get(name),
		);
	}

	private _directCustomStart(): boolean {
		return (
			!!this._taskLaunchAvailable &&
			["custom_agent", "task_start"].every(
				(name) => this.getActiveToolNames().includes(name) && !this._hiddenDeclarations.has(name),
			)
		);
	}

	/** @internal Capture before provider hooks can change the active loadout. */
	captureCustomAgentPermissions(): CustomAgentPermissions {
		return {
			nativeCallable: this._customNativeCallable(),
			direct: this.getActiveToolNames().includes("custom_agent") && !this._hiddenDeclarations.has("custom_agent"),
			directStart: this._directCustomStart(),
		};
	}

	// Workers borrow call authority only. Catalog discovery, inspection and disposal stay root-only.
	get #callGeneration() {
		return this.#customAgents ?? this.#specialistDelegation?.generation;
	}

	/** @internal Only exact SDK results from this owner can identify a custom call. */
	getCustomAgentIssue(assistant: AssistantMessage, callId: string) {
		if (!this.#callGeneration || this._reloadState !== "ready" || this._shutdownDrain || this._disposed) return;
		return this.#customIssuer?.lookup(assistant, callId);
	}

	listCustomAgents(): ReturnType<CustomAgentGeneration["list"]> {
		if (this._reloadState === "ready" && this.#customAgents) return this.#customAgents.list();
		return { summaries: [], diagnostics: [] };
	}

	private _projectionChanged = (edit?: ContextEditEntry) => {
		this.#clearRecall();
		this.#forgetLearning();
		this.#wrapCandidate = undefined;
		// Omitting the just-stalled response cannot change any earlier worker's inherited prefix.
		// Check the live watchdog identity, not just the persisted display marker.
		let source =
			this.isRetrying && edit?.retry === "no_response_progress" && edit.replacement === null && edit.parentId
				? this.sessionManager.getEntry(edit.parentId)
				: undefined;
		// An extension may have appended audit metadata after the last model-visible message.
		while (source?.type === "custom" || source?.type === "usage") {
			source = source.parentId ? this.sessionManager.getEntry(source.parentId) : undefined;
		}
		const idleOmission =
			source?.type === "message" &&
			source.id === edit?.targetId &&
			source.message.role === "assistant" &&
			source.message === this.agent.state.messages.at(-1) &&
			isDiscardedIdleResponse(source.message);
		if (!idleOmission) this._requestProvenance?.invalidate(true);
		this._taskTools?.projectionChanged(this.sessionManager, edit);
	};

	private _newTaskManager(snapshot: SubagentExecutionSnapshot): SubagentTaskManager {
		const { SubagentTaskManager } = loadManaged();
		this.#customIssuer?.rotate(
			this._subagentHost !== "worker" && snapshot.tasks.customAgents !== "off",
			() => this.#customAgents,
		);
		this._requestProvenance?.invalidate();
		this._requestProvenance =
			snapshot.tasks.sidetask || snapshot.tasks.backgroundExecution || snapshot.tasks.customAgents !== "off"
				? new RequestProvenance(snapshot.tasks)
				: undefined;
		this.#lessonReviews.clear();
		const manager = new SubagentTaskManager(
			this.sessionId,
			++this._ownerEpoch,
			snapshot.tasks.maxConcurrentTasks,
			reserveImplementation,
		);
		this._clearTaskInbox();
		const inbox = new Map<string, TaskStateEvent>();
		this._taskInbox = inbox;
		this._unsubscribeTaskEvents = manager.subscribe((status) => {
			if (manager !== this._taskManager || this._disposed || this._shutdownDrain) return;
			const { id, role, sequence, required, detached } = status;
			const stop = status.responseStop?.sequence === sequence && status.responseStop;
			const event: TaskStateEvent = Object.freeze({
				type: "task_state",
				owner: manager.owner.namespace,
				id,
				role,
				...(status.agent && { agent: status.agent }),
				sequence,
				required,
				detached,
				state: status.launchFailed ? "launch_failed" : status.state,
				...(stop && { responseStop: Object.freeze(stop) }),
			});
			if (detached && (stop || status.endedAt !== undefined)) {
				// Up to 32 retained roots plus 32 provisional launches in a run.
				if (inbox.size >= 64) {
					const stale = [...inbox.values()].find(
						(item) =>
							!item.required ||
							item.state === "launch_failed" ||
							manager.status(item.id)?.acknowledged !== false,
					);
					if (stale) inbox.delete(stale.id);
				}
				const pendingStop = inbox.get(id)?.responseStop;
				inbox.set(id, !stop && pendingStop ? { ...event, responseStop: pendingStop } : event);
			}
			this._emit(event, true);
		});
		return manager;
	}

	private _warnBeforeDiscard(): void {
		const manager = this._taskManager;
		if (!manager) return;
		const pending = manager
			.list()
			.filter(
				(task) =>
					task.detached &&
					task.endedAt !== undefined &&
					(!task.acknowledged || (task.reportLost && !task.artifactsInspected)),
			);
		const ids = pending.map((task) => task.id);
		if (!ids.length) return;
		let message = `Discarding ${ids.length} uncollected task report(s). Handles from this runtime will no longer work.`;
		if (pending.some((task) => task.reportLost && !task.artifactsInspected)) {
			message += " Lost implementation report: inspect workspace artifacts before continuing.";
		}
		this._emit({ type: "task_reports_discarding", owner: manager.owner.namespace, ids, message }, true);
		try {
			this._extensionUIContext?.notify(message, "warning");
		} catch {
			// A disconnected UI must not prevent cleanup.
		}
	}

	private _clearTaskInbox(): void {
		this._unsubscribeTaskEvents?.();
		this._unsubscribeTaskEvents = undefined;
		this._taskInbox = undefined;
	}

	private _hasRequiredStop(): boolean {
		if (!this._taskInbox) return false;
		for (const { required, responseStop, id } of this._taskInbox.values()) {
			if (required && responseStop && this._taskManager?.status(id)?.runId === this._foreground?.currentRunId)
				return true;
		}
		return false;
	}

	private _flushTaskInbox(): void {
		const inbox = this._taskInbox;
		const manager = this._taskManager;
		if (
			!inbox?.size ||
			!manager ||
			!this._isAgentRunActive ||
			this._agentRunAbortRequested ||
			this._pendingTaskTurn ||
			this._goalReviewController ||
			this.isCompacting ||
			this._transitioning ||
			this._shutdownDrain ||
			this._disposed ||
			this._reloadState !== "ready"
		)
			return;
		const notices = [];
		for (const { id, role, agent, required, state, responseStop: stop } of inbox.values()) {
			// An evicted report may already have been acknowledged and is no longer retrievable.
			const task = manager.status(id);
			if (state !== "launch_failed" && task?.acknowledged !== false) continue;
			notices.push({
				id,
				role,
				agent: agent?.startsWith("project:") && !this.#customAgents?.lookup(agent) ? undefined : agent,
				required,
				status: state,
				retrieval:
					state === "launch_failed"
						? "unavailable"
						: task?.endedAt === undefined
							? "after_completion"
							: "task_result",
				...(stop && {
					responseStop: stop,
					guidance: `${describeResponseStop(stop)} Cancel remaining work with task_cancel if needed. Retrieve task_result when terminal. ${managedStopGuidance(stop.role, "Review earlier work and any ledger before retrying in a new user prompt.")}`,
				}),
			});
		}
		// A later lookup can revoke the grant after earlier notices were collected.
		// Withhold every project identity in that batch, not its outstanding obligations.
		if (notices.some((notice) => notice.agent?.startsWith("project:")) && this.#customAgents?.projectSignal.aborted) {
			for (const notice of notices) {
				if (notice.agent?.startsWith("project:")) notice.agent = undefined;
			}
		}
		if (notices.length)
			this._appendCustomMessage(
				{
					role: "custom",
					customType: "subagent_task_notice",
					display: false,
					details: undefined,
					content: JSON.stringify(notices),
					timestamp: Date.now(),
				},
				true,
			);
		inbox.clear();
	}

	private _initializeRuntime(): void {
		// Always subscribe to agent events for internal handling
		// (session persistence, extensions, auto-compaction, retry logic)
		this._unsubscribeAgent = this.agent.subscribe(this._handleAgentEvent);
		this._installAgentToolHooks();
		this._installAgentNextTurnRefresh();
		this._installAgentRequestProjection();
		this._installAgentBoundaryHooks();
		this._installHiddenDeclarationsProjection();
		this._installAgentForcedPromptProjection();
		this.#learningTransform = this.agent.transformContext;

		this._buildRuntime({
			activeToolNames: this._initialActiveToolNames,
			includeAllExtensionTools: true,
		});
		if (this._usesDefaultTools) this._restoreToolsFromTranscript(this._defaultToolModifiers);
		else {
			const active = this.getActiveToolNames();
			const restored = this._applySavedImplementationMode(active);
			if (restored !== active) this._setActiveTools(restored);
		}
	}

	get modelRuntime(): ModelRuntime {
		return this._modelRuntime;
	}

	private async _getRequiredRequestAuth(
		model: Model<any>,
		signal?: AbortSignal,
	): Promise<{
		model: Model<any>;
		apiKey?: string;
		headers?: Record<string, string>;
		env?: Record<string, string>;
	}> {
		let result: AuthResult | undefined;
		try {
			result = await this._modelRuntime.getAuth(model, { signal });
		} catch (error) {
			const cause = error instanceof Error ? error.cause : undefined;
			if (cause instanceof Error && cause.message === "authHeader requires a resolved API key") {
				throw new Error(formatNoApiKeyFoundMessage(model.provider));
			}
			throw error;
		}
		if (result && (result.auth.apiKey || result.auth.headers)) {
			const requestModel = result.auth.baseUrl ? { ...model, baseUrl: result.auth.baseUrl } : model;
			return {
				model: requestModel,
				apiKey: result.auth.apiKey,
				headers: withoutDeletedHeaders(result.auth.headers),
				env: result.env,
			};
		}

		const isOAuth = this._modelRuntime.isUsingOAuth(model.provider);
		if (isOAuth) {
			throw new Error(
				`Authentication failed for "${model.provider}". ` +
					`Credentials may have expired or network is unavailable. ` +
					`Run '/login ${model.provider}' to re-authenticate.`,
			);
		}
		throw new Error(formatNoApiKeyFoundMessage(model.provider));
	}

	private async _getSummarizationRequestAuth(
		selectedModel: Model<any>,
		signal?: AbortSignal,
	): Promise<{
		model: Model<any>;
		apiKey?: string;
		headers?: Record<string, string>;
		env?: Record<string, string>;
		thinkingLevel: ThinkingLevel;
	}> {
		// Route a virtual model first: summaries size their input and output from the model they get.
		const { model, thinkingLevel } = isVirtualModel(selectedModel)
			? await this._modelRuntime.resolveModel(selectedModel, convertToLlm(this.messages), {
					reason: "direct",
					thinkingLevel: this.thinkingLevel,
					signal,
				})
			: { model: selectedModel, thinkingLevel: this.thinkingLevel };
		if (this.agent.streamFunction === streamSimple) {
			return { ...(await this._getRequiredRequestAuth(model, signal)), thinkingLevel };
		}
		if (runtimeStreamFunctions.get(this.agent.streamFunction) === this._modelRuntime) {
			return { model, thinkingLevel };
		}

		try {
			const result = await this._modelRuntime.getAuth(model, { signal });
			if (!result) return { model, thinkingLevel };
			const requestModel = result.auth.baseUrl ? { ...model, baseUrl: result.auth.baseUrl } : model;
			return {
				model: requestModel,
				apiKey: result.auth.apiKey,
				headers: withoutDeletedHeaders(result.auth.headers),
				env: result.env,
				thinkingLevel,
			};
		} catch (error) {
			if (signal?.aborted) throw error;
			return { model, thinkingLevel };
		}
	}

	/**
	 * The model whose limits apply to `message`, or undefined when the message came from another
	 * model. Under a virtual selection, that is the physical model that produced it.
	 */
	private _modelForMessage(message: AssistantMessage): Model<any> | undefined {
		const model = this.model;
		if (model && isVirtualModel(model)) return this._modelRuntime.getPhysicalModel(message.provider, message.model);
		return model?.provider === message.provider && model.id === message.model ? model : undefined;
	}

	/** Record the live model and thinking level on the current branch, so a resume restores them. */
	private _recordSelection(): void {
		const branch = this.sessionManager.getBranch();
		this._recordModelSelection(branch);
		this._recordThinkingLevel(branch);
	}

	/**
	 * Record the model on the current branch when the branch implies another one. Tree navigation
	 * can leave the latest `model_change` on another branch; responses cannot record a virtual
	 * selection because they name physical models. Responses do record a physical selection unless
	 * the branch holds a virtual one; checking a physical selection against responses would record
	 * it on every prompt while `prepareRequest` redirects to another model.
	 */
	private _recordModelSelection(branch: SessionEntry[]): void {
		const model = this.model;
		if (!model) return;
		const getModel = (provider: string, modelId: string) => this._modelRuntime.getModel(provider, modelId);
		const recorded = getBranchSelection(branch, getModel);
		if (!recorded || (recorded.provider === model.provider && recorded.modelId === model.id)) return;
		const recordedModel = getModel(recorded.provider, recorded.modelId);
		if (!isVirtualModel(model) && !(recordedModel && isVirtualModel(recordedModel))) return;
		this.sessionManager.appendModelChange(model.provider, model.id);
	}

	/**
	 * Record the thinking level on the current branch when the branch implies another one (#11451).
	 * Tree navigation can leave the latest `thinking_level_change` on another branch. The recorded
	 * level is compared after clamping to the current model, so a level clamped on resume (e.g.
	 * `xhigh` running as `high`) is not recorded over the requested one.
	 */
	private _recordThinkingLevel(branch: SessionEntry[]): void {
		const recorded = branch.findLast((entry) => entry.type === "thinking_level_change");
		if (!recorded) return;
		const recordedLevel = recorded.thinkingLevel as ThinkingLevel;
		const availableLevels = this.getAvailableThinkingLevels();
		const effective = availableLevels.includes(recordedLevel)
			? recordedLevel
			: this._clampThinkingLevel(recordedLevel, availableLevels);
		if (effective === this.thinkingLevel) return;
		this.sessionManager.appendThinkingLevelChange(this.thinkingLevel);
	}

	/** The model whose limits apply to the conversation. */
	private _limitsModel(): Model<any> | undefined {
		return this.routedModel?.model ?? this.model;
	}

	/**
	 * Install tool hooks once on the Agent instance.
	 *
	 * The callbacks read `this._extensionRunner` at execution time, so extension reload swaps in the
	 * new runner without reinstalling hooks. Extension-specific tool wrappers are still used to adapt
	 * registered tool execution to the extension context. Tool call and tool result interception now
	 * happens here instead of in wrappers.
	 */
	private _installAgentToolHooks(): void {
		this.agent.beforeToolCall = (context, signal) => {
			const active = this.#learning?.active;
			const permission = this._beforeToolCall(context, signal);
			const { toolCall, args, assistantMessage } = context;
			if (!active || !["bash", "write", "edit"].includes(toolCall.name)) return permission;
			// Only agent-core enters here; nested calls go straight to _beforeToolCall. The same
			// validated object reaches execute, so neither a copied ID nor a replay can admit a call.
			return permission.then((decision) => {
				if (active !== this.#learning?.active) return decision;
				if (
					decision?.block ||
					signal?.aborted ||
					assistantMessage !== this._lastAssistantMessage ||
					!args ||
					typeof args !== "object" ||
					this.getToolDefinition(toolCall.name) !== this._baseToolDefinitions.get(toolCall.name) ||
					(this.hasExtensionHandlers("tool_call") && !isDeepStrictEqual(toolCall.arguments, args)) ||
					assistantMessage.content.filter((b) => b.type === "toolCall" && b.id === toolCall.id).length !== 1
				)
					this.#forgetLearning();
				else active.calls.set(args, toolCall.name);
				return decision;
			});
		};
		this.agent.afterToolCall = (context) => {
			this._foreground?.captureWrapper(context, this._entryIdsByMessage.get(context.assistantMessage));
			return this._afterToolCall(context);
		};
	}

	private _issueTaskCall(
		context: BeforeToolCallContext | Pick<BeforeToolCallContext, "assistantMessage" | "toolCall">,
		parentId?: string,
		scriptInput?: object,
	): boolean {
		const tools = this._taskTools;
		const batches = this._taskBatches;
		if (!tools || !batches) return false;
		const { assistantMessage, toolCall } = context;
		const control = tools.definitions.some(({ name }) => name === toolCall.name);
		const executor = toolCall.name === "codemode" && this.getToolDefinition(toolCall.name)?.execute;
		const nested = parentId === undefined && !!executor && isCodemodeExecutor(executor);
		if (!control && (!nested || !("args" in context))) return false;
		const batch =
			batches.get(assistantMessage) ?? new Map<string, { nested: boolean; authorized: boolean; closed: boolean }>();
		batches.set(assistantMessage, batch);
		this._pendingTaskTurn = assistantMessage;
		if (parentId !== undefined) {
			const key = batch.get(parentId);
			if (!key?.nested || !key.authorized || key.closed) throw new Error("Unsupported nested task call");
			const script = scriptInput && this._customScripts.get(scriptInput);
			tools.issue(key, context, script);
		} else {
			if (
				batch.has(toolCall.id) ||
				assistantMessage.content.filter((block) => block.type === "toolCall" && block.id === toolCall.id).length !==
					1
			)
				throw new Error("Duplicate task boundary");
			const key = { nested, authorized: false, closed: false };
			tools.open(key, assistantMessage, toolCall.id, nested);
			batch.set(toolCall.id, key);
			if (nested && "args" in context && context.args && typeof context.args === "object") {
				const original = toolCall.arguments.code;
				bindTaskTransport(context.args, {
					outerId: toolCall.id,
					bindSource: (source) => {
						key.authorized = source === original && toolCall.arguments.code === original;
					},
					read: (id) => tools.scriptValue(key, id),
					exportToken: (value, budget) => (key.closed ? undefined : tools.exportToken(key, value, budget)),
				});
			}
			if (control) tools.issue(key, context);
		}
		return control;
	}

	// Keep the original project identity across mutable hooks, including after the worker has settled.
	#bindProjectCall(call: object, agent: string, signal?: AbortSignal) {
		if (!agent.startsWith("project:")) return;
		const generation = this.#callGeneration;
		const entry = generation?.lookup(agent);
		if (!generation || !entry) throw new Error("Custom agent unavailable.");
		const grant = {
			signal: signal ? AbortSignal.any([signal, generation.projectSignal]) : generation.projectSignal,
			current: () => generation === this.#callGeneration && generation.lookup(agent) === entry,
		};
		this.#projectCalls.set(call, grant);
		return grant;
	}

	/** `tool_call` handlers. `parentToolCallId` is set for calls another tool made. */
	private async _beforeToolCall(
		context: BeforeToolCallContext,
		signal?: AbortSignal,
		parentToolCallId?: string,
		scriptInput?: object,
	): Promise<BeforeToolCallResult | undefined> {
		const { toolCall, args, assistantMessage } = context;
		if (this._inheritedScripts) {
			if (
				parentToolCallId !== undefined &&
				toolCall.name === "sidetask" &&
				args &&
				typeof args === "object" &&
				"contextMode" in args &&
				(args.contextMode === "selected" || args.contextMode === "fork")
			) {
				const key = this._taskBatches?.get(assistantMessage)?.get(parentToolCallId);
				if (
					!(key?.nested && key.authorized && !key.closed) &&
					!this._inheritedScripts.get(assistantMessage)?.has(parentToolCallId)
				)
					throw new Error(`Unauthorized nested sidetask ${args.contextMode}`);
			}
		}
		let authorizeCustom: (() => void) | undefined;
		const inherited = !this._taskTools && this._inheritedScripts;
		const custom = this._baseToolsOverride ? undefined : this._baseToolDefinitions.get("custom_agent");
		if (
			(inherited || custom || this._foreground) &&
			parentToolCallId === undefined &&
			toolCall.name === "codemode" &&
			args &&
			typeof args === "object"
		) {
			const executor = this.getToolDefinition(toolCall.name)?.execute;
			const original = toolCall.arguments.code;
			const id = toolCall.id;
			if (
				executor &&
				isCodemodeExecutor(executor) &&
				assistantMessage.content.filter((b) => b.type === "toolCall" && b.id === id).length === 1
			) {
				const foreground = this._foreground;
				if (foreground) {
					bindImplementationReturn(args, id, original, (outcome, value, header, budget) => {
						if (signal?.aborted || this._foreground !== foreground) return;
						return foreground.forwardImplementation(assistantMessage, id, outcome, value, header, budget);
					});
				}
				const issue = custom && this.getCustomAgentIssue(assistantMessage, id);
				const description = custom?.description;
				const current = (commit = false) =>
					issue?.call.name === "codemode" &&
					(commit ? issue.committing() : issue.active()) &&
					!signal?.aborted &&
					toolCall.name === "codemode" &&
					toolCall.id === id &&
					this.getToolDefinition("codemode")?.execute === executor &&
					!this._hiddenDeclarations.has("codemode") &&
					this.getActiveToolNames().includes("codemode") &&
					this.getToolDefinition("custom_agent") === custom &&
					this.getCallableToolNames().includes("custom_agent") &&
					isDeepStrictEqual(issue.call.arguments, toolCall.arguments) &&
					isDeepStrictEqual(issue.call.arguments, args);
				let allowed = false;
				if (current())
					authorizeCustom = () => {
						allowed = current();
					};
				bindInheritedSource(args, (outerId, source, execution) => {
					if (issue && (!issue.active() || signal?.aborted)) throw new Error("Expired custom agent authorization");
					if (outerId !== id || source !== original || toolCall.arguments.code !== original) return;
					if (inherited) {
						const scripts = inherited.get(assistantMessage) ?? new Set<string>();
						inherited.set(assistantMessage, scripts);
						scripts.add(id);
					}
					if (allowed && current()) {
						const batch = this._taskBatches?.get(assistantMessage)?.get(id);
						this._customScripts.set(execution, {
							assistant: assistantMessage,
							id,
							current: (commit = false) =>
								(!batch || (batch.nested && batch.authorized && batch.closed === commit)) && current(commit),
						});
					}
					if (custom)
						return () => {
							this.#callGeneration?.list();
							return current() && custom.description === description;
						};
				});
			}
		}
		if (toolCall.name === "custom_agent" && custom && this.getToolDefinition(toolCall.name) === custom) {
			const script = scriptInput && this._customScripts.get(scriptInput);
			if (
				parentToolCallId === undefined
					? this.#manualCustom?.assistant !== assistantMessage && this._hiddenDeclarations.has(toolCall.name)
					: !script || script.id !== parentToolCallId || script.assistant !== assistantMessage
			)
				throw new Error("Unauthorized custom agent call");
			authorizeCustom = (this.#specialistDispatch ?? this._foreground)?.issueCustom(context, signal, script);
			if (authorizeCustom && !this.#projectCalls.has(toolCall))
				this.#bindProjectCall(toolCall, (args as { agent: string }).agent, signal);
		} else this._foreground?.issue(context, parentToolCallId);
		const control = this._issueTaskCall(context, parentToolCallId, scriptInput);
		const runner = this._extensionRunner;
		if (!runner.hasHandlers("tool_call")) {
			authorizeCustom?.();
			return undefined;
		}

		const grant = this.#projectCalls.get(toolCall);
		try {
			const decision = await runner.emitToolCall(
				{
					type: "tool_call",
					toolName: toolCall.name,
					toolCallId: toolCall.id,
					...(parentToolCallId ? { parentToolCallId } : {}),
					input: args as Record<string, unknown>,
				},
				control || !!authorizeCustom,
				grant?.signal,
			);
			if (grant && !grant.current()) throw new Error("Custom agent unavailable.");
			if (!decision?.block) authorizeCustom?.();
			else if (grant) this.#projectCalls.delete(toolCall);
			return decision;
		} catch (err) {
			if (grant) {
				this.#projectCalls.delete(toolCall);
				if (!grant.current()) throw new Error("Custom agent unavailable.");
			}
			if (err instanceof Error) {
				throw err;
			}
			throw new Error(`Extension failed, blocking execution: ${String(err)}`);
		}
	}

	/** `tool_result` handlers and image normalization. `parentToolCallId` is set for calls another tool made. */
	private async _afterToolCall(
		context: AfterToolCallContext,
		parentToolCallId?: string,
	): Promise<AfterToolCallResult | undefined> {
		const { toolCall, assistantMessage } = context;
		const tools = this._taskTools;
		const key = this._taskBatches?.get(assistantMessage)?.get(parentToolCallId ?? toolCall.id);
		if (parentToolCallId === undefined) this._inheritedScripts?.get(assistantMessage)?.delete(toolCall.id);
		if (key && parentToolCallId === undefined) {
			key.closed = true;
			if (key.nested) tools?.captureExport(key, context.result.content);
		}
		const grant = this.#projectCalls.get(toolCall);
		if (grant) this.#projectCalls.delete(toolCall);
		try {
			if (grant && !grant.current()) throw new Error("Custom agent unavailable.");
			const work =
				parentToolCallId === undefined || (key?.nested && key.authorized && !key.closed)
					? tools?.captureWork(context, parentToolCallId === undefined ? undefined : key)
					: undefined;
			const observed = workerObservations.get(this.agent)?.(context);
			const filtered = await this._filterToolResult(context, parentToolCallId, !!key, grant?.signal);
			if (grant && !grant.current()) throw new Error("Custom agent unavailable.");
			const result = {
				content: filtered?.content ?? context.result.content,
				isError: context.isError || filtered?.isError,
			};
			if (parentToolCallId !== undefined && toolCall.name === "implementationsubagent" && !result.isError)
				this._foreground?.returnedImplementation(context, result.content);
			if (key && (!key.nested || parentToolCallId !== undefined)) tools?.after(key, toolCall.id, result);
			if (!result.isError) observed?.();
			work?.(result);
			// The private script bridge reads the checked block. Never send its token or report
			// through nested execution previews (including the recorder's error excerpt).
			if (
				key?.nested &&
				parentToolCallId !== undefined &&
				(toolCall.name === "task_start" || toolCall.name === "task_result")
			) {
				return {
					content: [],
					isError: context.isError || filtered?.isError,
					usage: filtered?.usage ?? context.result.usage,
				};
			}
			return filtered;
		} catch (error) {
			if (key) tools?.filterFailed(key);
			if (grant && !grant.current()) throw new Error("Custom agent unavailable.");
			throw error;
		}
	}

	private async _filterToolResult(
		context: AfterToolCallContext | Pick<AfterToolCallContext, "toolCall" | "args" | "result" | "isError">,
		parentToolCallId?: string,
		strict = false,
		taskSignal?: AbortSignal,
	): Promise<AfterToolCallResult | undefined> {
		const runner = this._extensionRunner;
		const { toolCall, args, result, isError } = context;
		const hookResult = runner.hasHandlers("tool_result")
			? await runner.emitToolResult(
					{
						type: "tool_result",
						toolName: toolCall.name,
						toolCallId: toolCall.id,
						...(parentToolCallId ? { parentToolCallId } : {}),
						input: args as Record<string, unknown>,
						content: result.content,
						details: result.details,
						...(result.structuredContent === undefined ? {} : { structuredContent: result.structuredContent }),
						isError,
						usage: result.usage,
					},
					strict,
					taskSignal,
				)
			: undefined;

		const content = hookResult?.content ?? result.content ?? [];
		// Runs after the extension hook so images injected or replaced by extensions are normalized too.
		const resizeOptions = this._limitsModel()?.inputLimits?.images?.resize;
		const normalizedContent = await normalizeToolResultImages(content, {
			autoResizeImages: this.settingsManager.getImageAutoResize(),
			...(resizeOptions ? { resizeOptions } : {}),
		});

		const assistantId =
			"assistantMessage" in context && this._nativeResults && !parentToolCallId && !isError && !hookResult?.isError
				? this._entryIdsByMessage.get(context.assistantMessage)
				: undefined;
		const bound =
			assistantId && "assistantMessage" in context
				? this._nativeResults?.bind(context, assistantId, normalizedContent)
				: undefined;
		if (!bound && !hookResult && normalizedContent === content) {
			return undefined;
		}

		// The hook result already dropped structured content that replaced content no longer matches.
		return {
			content: bound ?? normalizedContent,
			details: hookResult?.details,
			structuredContent: hookResult ? hookResult.structuredContent : result.structuredContent,
			isError: hookResult?.isError ?? isError,
			usage: hookResult?.usage,
		};
	}

	/**
	 * Run a call that the tool call `parentToolCallId` made through `ctx.executeTool()`. It goes
	 * through the agent's tool pipeline with the session's hooks, against the callable tools.
	 */
	private async _executeNestedToolCall(
		parentToolCallId: string,
		name: string,
		args: unknown,
		options: ExecuteToolOptions,
	): Promise<AgentToolCallOutcome> {
		this._nestedToolCalls ??= new NestedToolCallRunner({
			isolateToolCalls: () => this.agent.isolateToolCalls,
			getTools: () => this._getCallableTools(),
			isSequential: () => this.agent.toolExecution === "sequential",
			runToolCall: (toolCall, parentId, signal, onUpdate, script) => {
				const assistantMessage =
					(script && this._customScripts.get(script)?.assistant) ?? this._findLastAssistantMessage();
				if (!assistantMessage) {
					return Promise.resolve({
						toolCall,
						result: { content: [{ type: "text", text: "No assistant message issued this call" }], details: {} },
						isError: true,
					});
				}
				return runToolCall(toolCall, {
					tools: this._getCallableTools(),
					assistantMessage,
					context: { messages: this.agent.state.messages, tools: this.agent.state.tools },
					onInvalidToolCall: this._taskTools ? (context) => this._issueTaskCall(context, parentId) : undefined,
					beforeToolCall: (context) => this._beforeToolCall(context, signal, parentId, script),
					afterToolCall: (context) => this._afterToolCall(context, parentId),
					signal,
					onUpdate,
				});
			},
			emit: async (event) => {
				await this._extensionRunner.emit(event);
				this._emit(event);
			},
		});
		const script =
			(name === "custom_agent" || name === "task_start") && args && typeof args === "object"
				? takeScriptInput(args)
				: undefined;
		return this._nestedToolCalls.execute(parentToolCallId, name, args, options, script);
	}

	/** Whether `projection`, the current session projection, exceeds the compaction threshold of `model`. */
	private _exceedsCompactionThreshold(model: Model<any>, projection: SessionProjection): boolean {
		const trigger = this.compactContext;
		if (model.contextWindow <= 0 && trigger === undefined) return false;
		return shouldCompact(
			estimateProjectedContextTokens(projection, this.sessionManager.getBranch()).tokens,
			model.contextWindow,
			this.settingsManager.getCompactionSettings(this.model),
			trigger,
		);
	}

	private async _compactBeforeNextAssistantResponse(context: AgentContext): Promise<AgentContext> {
		const projection = this.sessionManager.buildSessionProjection();
		// A virtual selection is checked in prepareRequest, against the model the request is routed to.
		const model = this.model;
		if (!model || isVirtualModel(model) || !this._exceedsCompactionThreshold(model, projection)) {
			return { ...context, messages: projection.messages };
		}
		await this._runAutoCompaction("threshold", false);
		return { ...context, messages: this.sessionManager.buildSessionProjection().messages };
	}

	private _installAgentRequestProjection(): void {
		const previousPrepareRequest = this.agent.prepareRequest;
		this.agent.prepareRequest = async (request, signal) => {
			const failed = this._failedResponse;
			if (this.#recall) {
				if (failed || this._retryAttempt || previousPrepareRequest || this.#recall.signal || !signal)
					this.#clearRecall();
				else this.#recall.signal = signal;
			}
			this._failedResponse = undefined;
			// Already taking a request: after turn commits and queued input, before projection and hooks.
			const explaining = this._taskGuardExplanation;
			if (!explaining && !failed && !this._retryAttempt && !signal?.aborted && this._taskInbox?.size)
				this._flushTaskInbox();
			const deliveryRequest = this._taskTools ? {} : undefined;
			const prepare = async () => {
				const projection = this.sessionManager.buildSessionProjection();
				this.#recall?.origin?.project(projection, this._entryIdsByMessage);
				// Include the private instruction in the request trace, not the saved branch. Adding it
				// after tracing would invalidate proofs for already delivered required reports.
				if (explaining) {
					const instruction = {
						customType: "subagent_task_guard",
						display: false,
						content: `${explaining.reason} The system stopped this run. Work is not verified. Do not call tools or retry. Give one concise final answer explaining the counted controls, progress, unresolved work, and the next action or question.`,
					};
					const message: AgentMessage = { role: "custom", ...instruction, timestamp: Date.now() };
					projection.messages.push(message);
					projection.entries.push({
						sourceEntry: {
							type: "custom_message",
							...instruction,
							id: instruction.customType,
							parentId: null,
							timestamp: new Date().toISOString(),
						},
						messages: [message],
					});
				}
				let delivery = deliveryRequest && this._taskTools?.watch(projection, deliveryRequest, failed);
				if (this._foreground && this._taskManager) {
					delivery = this._taskManager.watchImplementationReview(
						this._foreground.currentRunId,
						projection,
						delivery,
					);
					if (delivery) this._requestProvenance ??= new RequestProvenance(this.effectiveSubagentExecution.tasks);
				}
				if (previousPrepareRequest) {
					this.#forgetLearning();
					delivery?.observe([], false);
					this._requestProvenance?.invalidate();
				} else this._requestProvenance?.begin(projection, this._nativeResults, delivery);
				const canonicalContext = {
					...request.context,
					messages: projection.messages,
					// Messages declare the provider-visible loadout; context.tools keeps executable implementations.
					tools: this.agent.state.tools.slice(),
				};
				const previous = await previousPrepareRequest?.(
					{
						...request,
						context: canonicalContext,
						model: this.agent.state.model,
						thinkingLevel: this.agent.state.thinkingLevel,
					},
					signal,
				);
				const context = previous?.context ?? canonicalContext;
				// The loop executes from the final request context, even for an undeclared tool call.
				return { previous, context: explaining ? { ...context, tools: [] } : context, projection };
			};
			let { previous, context, projection } = await prepare();
			const selection = this.agent.state.model;
			const model = previous?.model ?? selection;
			const thinkingLevel = previous?.thinkingLevel ?? this.agent.state.thinkingLevel;
			const projectModel = (physical: Model<string>) => {
				if (runtimeStreamFunctions.get(this.agent.streamFunction) !== this._modelRuntime)
					return this._requestModel(physical, selection);
				// SDK authority checks need the original model. Keep the selection that chose this route
				// even if a context hook switches models before the SDK stream starts.
				if (signal) this._sdkRequests.set(signal, { model: physical, selection });
				return physical;
			};
			if (!isVirtualModel(model)) {
				return { ...previous, context, model: projectModel(model), thinkingLevel };
			}

			// The selection stays in agent state; only this request uses the routed model. A routing
			// failure rejects, which ends the run with an error response. Only messages the user wrote
			// start a turn; extension messages can follow them, e.g. from before_agent_start.
			const lastResponse = context.messages.findLastIndex((message) => message.role === "assistant");
			const userTurn = context.messages.slice(lastResponse + 1).some((message) => message.role === "user");
			const state = getVirtualModelState(this.sessionManager.getBranch(), model.provider, model.id);
			const route = await this._modelRuntime.resolveModel(model, convertToLlm(context.messages), {
				reason: failed ? "retry" : userTurn ? "user" : "continuation",
				thinkingLevel,
				signal,
				failed,
				state,
			});
			if (route.state !== undefined && route.state !== state) {
				const data: VirtualModelStateData = { provider: model.provider, modelId: model.id, state: route.state };
				const entry = this.sessionManager.getEntry(
					this.sessionManager.appendCustomEntry(VIRTUAL_MODEL_STATE_ENTRY, data),
				);
				if (entry) this._emit({ type: "entry_appended", entry });
			}
			// The route stands: the router already decided this request. The state entry does not change
			// the projection.
			if (!explaining && this._exceedsCompactionThreshold(route.model, projection)) {
				await this._runAutoCompaction("threshold", false);
				({ previous, context } = await prepare());
			}
			return {
				...previous,
				context,
				model: projectModel(route.model),
				thinkingLevel: route.thinkingLevel,
			};
		};
	}

	private async _dispatchTurnEndBoundary(
		message: AssistantMessage,
		toolResults: ToolResultMessage[],
	): Promise<boolean> {
		this._lastActivityOutcome =
			message.stopReason === "aborted" ? "aborted" : message.stopReason === "error" ? "error" : "completed";
		const messageEntryId = this._findPersistedMessageEntryId(message);
		if (!this._extensionRunner.hasHandlers("turn_end")) return false;
		if (!messageEntryId) {
			this._extensionRunner.emitError({
				extensionPath: "<boundary>",
				event: "turn_end",
				error: "turn_end could not resolve the persisted assistant entry ID",
			});
			return false;
		}
		const toolResultEntryIds = toolResults.flatMap((result) => {
			const entryId = this._findPersistedMessageEntryId(result);
			return entryId ? [entryId] : [];
		});
		const boundary = await this._extensionRunner.emitBoundary(
			{
				type: "turn_end",
				turnIndex: this._turnIndex,
				message,
				toolResults,
				messageEntryId,
				toolResultEntryIds,
				outcome: this._lastActivityOutcome,
			},
			(entries) => this._buildBoundaryContext(entries, "turn_end"),
		);
		this._commitBoundaryDrafts(boundary.entries);
		if (boundary.continue && !this._buildBoundaryContext([], "turn_end").canContinue) {
			this._reportInvalidBoundaryContinuation("turn_end");
			return false;
		}
		return boundary.continue;
	}

	private _rollbackPendingTaskTurn(): void {
		const pending = this._pendingTaskTurn;
		this._pendingTaskTurn = undefined;
		if (!pending) return;
		const batch = this._taskBatches?.get(pending);
		if (batch) for (const key of batch.values()) this._taskTools?.rollback(key);
	}

	/** Subscribe before draining so completion or input during cache accounting cannot be lost. */
	private async _parkTaskPoll(tools: TaskTools, signal?: AbortSignal): Promise<void> {
		const live = tools.liveRequired;
		if (!live.length || this.agent.hasQueuedMessages() || this._hasRequiredStop()) return;
		const wake = Promise.withResolvers<void>();
		const cancel = AbortSignal.any([
			this.agent.queuedInputSignal,
			...(signal ? [signal] : []),
			...(this._goalController ? [this._goalController.signal] : []),
		]);
		const unsubscribe = this._taskManager!.subscribe((status) => {
			if (
				(status.endedAt !== undefined || status.responseStop?.sequence === status.sequence) &&
				live.some((task) => task.id === status.id)
			)
				wake.resolve();
		});
		const resume = () => wake.resolve();
		cancel.addEventListener("abort", resume, { once: true });
		try {
			await this._cacheWarmer?.drain();
			if (!cancel.aborted) await wake.promise;
		} finally {
			cancel.removeEventListener("abort", resume);
			unsubscribe();
		}
	}

	/** The low-level agent has ended, but the session still owns the run. */
	private async _parkForSettlement(tasks: TaskTools, goal?: GoalRun): Promise<void> {
		const park = new AbortController();
		this._settlementPark = park;
		try {
			while (
				!park.signal.aborted &&
				!goal?.signal.aborted &&
				!this.agent.hasQueuedMessages() &&
				!this._hasRequiredStop() &&
				tasks.liveRequired.length
			) {
				await this._parkTaskPoll(tasks, park.signal);
			}
		} finally {
			this._settlementPark = undefined;
		}
	}

	private _isTaskTurn(tools: TaskTools, message: AssistantMessage): boolean {
		return (
			tools.guarded ||
			message.content.some(
				(block) => block.type === "toolCall" && tools.definitions.some((tool) => tool.name === block.name),
			)
		);
	}

	private _installAgentBoundaryHooks(): void {
		const previousFinishTurn = this.agent.finishTurn;
		this.agent.finishTurn = async (turn, signal) => {
			this.#customIssuer?.closeTurn(turn.message);
			this._boundaryDispatchedMessages.add(turn.message);
			const batch = this._taskBatches?.get(turn.message);
			const { toolBatch, message } = turn;
			const terminating = toolBatch?.anyTermination || toolBatch?.terminate;
			const stop = message.stopReason;
			const failed =
				batch &&
				(!toolBatch ||
					toolBatch.failed ||
					stop === "error" ||
					turn.toolResults.some((result) => result.isError || !this._entryIdsByMessage.has(result)));
			try {
				const extensionContinue = await this._dispatchTurnEndBoundary(message, turn.toolResults);
				const previousDecision = await previousFinishTurn?.(turn, signal);
				if (this._taskGuardExplanation) {
					this._taskGuardExplanation.answered =
						!signal?.aborted &&
						!toolBatch &&
						stop === "stop" &&
						message.content.some((block) => block.type === "text" && block.text.trim().length > 0);
					return { action: "end" };
				}
				const tools = this._taskTools;
				if (tools) {
					const previousBatch = tools.lastBatch;
					let disposition: TaskBatchSummary["disposition"] = "success";
					if (signal?.aborted || this._agentRunAbortRequested || stop === "aborted") disposition = "aborted";
					else if (previousDecision?.action === "end") disposition = "end";
					else if (stop === "length") disposition = "length";
					else if (terminating) disposition = "terminated";
					else if (failed) disposition = "failed";
					const projection =
						disposition === "success" && (batch || (tools.guarded && turn.toolResults.length))
							? this.sessionManager.buildSessionProjection()
							: undefined;
					if (batch) {
						tools.finish(batch, turn, this._entryIdsByMessage.get(message), disposition, projection);
						this._pendingTaskTurn = undefined;
					}
					const summary = tools.lastBatch !== previousBatch ? tools.lastBatch : undefined;
					const evidence =
						!!projection &&
						turn.toolResults.length > 0 &&
						tools.independentEvidence(turn, batch, this._entryIdsByMessage, projection);
					const poll = tools.poll(summary, evidence);
					// Truncation or a permission stop can bypass tool hooks entirely. Respect
					// that boundary without inventing operations for the polling counter.
					if (disposition !== "success" && disposition !== "failed" && this._isTaskTurn(tools, message)) {
						// #23: end the truncated turn, but let post-run recovery decide whether it is terminal.
						if (disposition !== "length") tools.notVerifiedReason ??= disposition;
						return { action: "end" };
					}
					if (tools.guarded) {
						if (this._goalController?.signal.aborted) {
							tools.notVerifiedReason ??= "goal_off";
							return { action: "end" };
						}
						if (poll === "stop" && !this.agent.hasQueuedMessages()) {
							tools.notVerifiedReason ??= "repeated_empty_task_controls";
							const reason = tools.guardExplanation;
							if (!reason) return { action: "end" };
							await this._taskManager!.cancelAndDrainRun(this._foreground!.currentRunId, false);
							this._taskGuardExplanation = { reason, answered: false };
						}
						if (poll && stop !== "error") {
							this._deferredTaskTurn = message;
							return { action: "continue", deferInput: true };
						}
					}
				}
				if (previousDecision?.action === "end") return previousDecision;
				if (extensionContinue || previousDecision?.action === "continue") return { action: "continue" };
				return undefined;
			} finally {
				if (this._pendingTaskTurn) this._rollbackPendingTaskTurn();
			}
		};
	}

	private _installAgentNextTurnRefresh(): void {
		const previousPrepareNextTurnWithContext =
			this.agent.prepareNextTurnWithContext ??
			(this.agent.prepareNextTurn
				? async (_turn: PrepareNextTurnContext, signal?: AbortSignal) => await this.agent.prepareNextTurn?.(signal)
				: undefined);
		this.agent.prepareNextTurnWithContext = async (turn, signal) => {
			const deferred = this._deferredTaskTurn === turn.message ? this._taskTools : undefined;
			this._deferredTaskTurn = undefined;
			const cancelled = () =>
				signal?.aborted || this._agentRunAbortRequested || this._goalController?.signal.aborted;
			// Emptying tools here would persist a toolsRemoved delta on the branch. Skip compaction
			// and restrict execution and declarations only in the request projections below.
			if (this._taskGuardExplanation) {
				return {
					endDeferredTurn: !!cancelled() || this._queueInputsInFlight > 0 || this.agent.hasQueuedMessages(),
				};
			}
			if (deferred?.shouldPark) await this._parkTaskPoll(deferred, signal);
			if (deferred && cancelled()) {
				deferred.notVerifiedReason ??= this._goalController?.signal.aborted ? "goal_off" : "aborted";
				return { endDeferredTurn: true };
			}
			const context = await this._compactBeforeNextAssistantResponse(turn.context);
			const previousSnapshot = await previousPrepareNextTurnWithContext?.({ ...turn, context }, signal);
			if (deferred && cancelled()) {
				deferred.notVerifiedReason ??= this._goalController?.signal.aborted ? "goal_off" : "aborted";
				return { endDeferredTurn: true };
			}
			const nextContext = previousSnapshot?.context ?? context;
			const runOptions = this._runSystemPromptOptions ?? this._baseSystemPromptOptions;
			const options = normalizeBuildSystemPromptOptions({
				...runOptions,
				selectedTools: this.getActiveToolNames(),
				toolSnippets: { ...this._baseSystemPromptOptions.toolSnippets, ...runOptions.toolSnippets },
				toolGuidelines: { ...this._baseSystemPromptOptions.toolGuidelines, ...runOptions.toolGuidelines },
			});
			const updateMessage = this._preparePromptAndToolLoadout(options, nextContext.messages);
			// Keep session.systemPrompt and ctx.getSystemPrompt() in step with what the provider sees.
			this._runSystemPromptOptions = options;

			return {
				...previousSnapshot,
				context: {
					...nextContext,
					tools: this.agent.state.tools.slice(),
				},
				messages: updateMessage
					? [...(previousSnapshot?.messages ?? []), updateMessage]
					: previousSnapshot?.messages,
				model: this.agent.state.model,
				thinkingLevel: this.agent.state.thinkingLevel,
			};
		};
	}

	// =========================================================================
	// Event Subscription
	// =========================================================================

	private _refreshFinalizedContext(): void {
		const projection = this.sessionManager.buildSessionProjection();
		for (const entry of projection.entries) {
			for (const message of entry.messages) this._entryIdsByMessage.set(message, entry.sourceEntry.id);
		}
		this.agent.state.messages = projection.messages;
	}

	private _applyBoundaryDrafts(manager: SessionManager, drafts: SessionBoundaryDraft[]): SessionEntry[] {
		const appended: SessionEntry[] = [];
		for (const draft of drafts) {
			let entryId: string;
			switch (draft.type) {
				case "custom":
					entryId = manager.appendCustomEntry(draft.customType, draft.data);
					break;
				case "custom_message":
					entryId = manager.appendCustomMessageEntry(
						draft.customType,
						draft.content,
						draft.display,
						draft.details,
					);
					break;
				case "context_edit":
					entryId = manager.appendContextEdit(draft.targetId, draft.replacement);
					break;
				case "compaction": {
					const tokensBefore = estimateProjectedContextTokens(
						manager.buildSessionProjection(),
						manager.getBranch(),
					).tokens;
					entryId = manager.appendCompaction(
						draft.summary,
						draft.firstKeptEntryId,
						tokensBefore,
						draft.details,
						true,
						draft.usage,
					);
					break;
				}
			}
			const entry = manager.getEntry(entryId);
			if (entry) appended.push(entry);
		}
		return appended;
	}

	private _createBoundaryPreviewManager(drafts: SessionBoundaryDraft[]): SessionManager {
		const header = this.sessionManager.getHeader();
		if (!header) throw new Error("Session header is missing");
		const manager = SessionManager.inMemory(this._cwd, undefined, [header, ...this.sessionManager.getBranch()]);
		this._applyBoundaryDrafts(manager, drafts);
		return manager;
	}

	private _getPendingBoundaryMessages(): AgentMessage[] {
		return [...this.agent.peekQueuedMessages(), ...this._pendingCustomMessages];
	}

	private _buildBoundaryContext(
		drafts: SessionBoundaryDraft[],
		boundary: "turn_end" | "agent_before_settle",
	): BoundaryContextPreview {
		const projection = this._createBoundaryPreviewManager(drafts).buildSessionProjection();
		const pendingMessages = this._getPendingBoundaryMessages();
		const llmMessages = convertToLlm(projection.messages);
		const finalRole = llmMessages[llmMessages.length - 1]?.role;
		const hasNonSystemContext = llmMessages.some((message) => message.role !== "system");
		const contextCanContinue = hasNonSystemContext && finalRole !== "assistant";
		const pendingCustomContext = this._pendingCustomMessages.length > 0;
		return {
			contextEntries: projection.entries,
			contextMessages: projection.messages,
			llmMessages,
			pendingMessages,
			canContinue:
				contextCanContinue ||
				pendingCustomContext ||
				(boundary === "turn_end"
					? this.agent.hasQueuedMessages()
					: finalRole === "assistant" && this.agent.hasQueuedMessages()),
		};
	}

	private _commitBoundaryDrafts(drafts: SessionBoundaryDraft[]): void {
		const appended = this._applyBoundaryDrafts(this.sessionManager, drafts);
		this._refreshFinalizedContext();
		for (const entry of appended) this._emit({ type: "entry_appended", entry });
	}

	private _reportInvalidBoundaryContinuation(event: "turn_end" | "agent_before_settle"): void {
		this._extensionRunner.emitError({
			extensionPath: "<boundary>",
			event,
			error: `${event} requested continuation without runnable model context`,
		});
	}

	/** Emit an event to all listeners */
	private _emit(event: AgentSessionEvent, isolateObservers = false): void {
		for (const l of this._eventListeners) {
			if (!isolateObservers) {
				l(event);
				continue;
			}
			// An observer cannot undo a committed receipt or prevent its delivery to others.
			try {
				void Promise.resolve(l(event)).catch(() => {});
			} catch {
				// Synchronous observer failure.
			}
		}
	}

	/** @internal Transient watchdog state for the current model request. */
	_emitResponseWaiting(waiting: boolean): void {
		this._emit({ type: "response_waiting", waiting }, true);
	}

	private _emitQueueUpdate(): void {
		this._emit({
			type: "queue_update",
			steering: [...this._steeringMessages],
			followUp: [...this._followUpMessages],
		});
	}

	private async _emitSessionCompactFailed(event: Omit<SessionCompactFailedEvent, "type">): Promise<void> {
		if (this._extensionRunner.hasHandlers("session_compact_failed")) {
			await this._extensionRunner.emit({ type: "session_compact_failed", ...event });
		}
	}

	private _getIdleWaitPromise(): Promise<void> {
		if (!this._idleWaitPromise) {
			this._idleWaitPromise = new Promise((resolve) => {
				this._resolveIdleWait = resolve;
			});
		}
		return this._idleWaitPromise;
	}

	private _resolveIdleWaitIfIdle(): void {
		if (!this.isIdle || !this._resolveIdleWait) {
			return;
		}
		const resolve = this._resolveIdleWait;
		this._idleWaitPromise = undefined;
		this._resolveIdleWait = undefined;
		resolve();
	}

	private async _emitAgentSettled(): Promise<void> {
		this.#clearRecall();
		this._cacheWarmer?.onAgentSettled();
		this._isAgentRunActive = false;
		this._isEmittingAgentSettled = true;
		try {
			const aborted = this._agentRunAbortRequested;
			await this._extensionRunner.emit({ type: "agent_settled", aborted });
			this._emit({ type: "agent_settled", aborted });
		} finally {
			this._isEmittingAgentSettled = false;
		}

		const deferred = this._deferredSettledActions.splice(0);
		if (deferred.length > 0) {
			try {
				for (const action of deferred) await action();
			} finally {
				this._resolveIdleWaitIfIdle();
			}
			return;
		}
		this._resolveIdleWaitIfIdle();
	}

	/** Internal handler for agent events - shared by subscribe and reconnect */
	private _handleAgentEvent = async (event: AgentEvent): Promise<void> => {
		// An abort requested while the run was starting, e.g. during before_agent_start, stops it
		// here. agent_start is awaited before the first request.
		if (event.type === "agent_start" && this._agentRunAbortRequested) this.agent.abort();
		// Record the calls a tool made through ctx.executeTool() and their usage on its result message.
		if (this._nestedToolCalls) {
			if (event.type === "message_start" && event.message.role === "toolResult") {
				const message = event.message;
				const summary = this._nestedToolCalls.takeRecord(message.toolCallId);
				if (summary?.calls) {
					message.nestedCalls = summary.calls;
					this._foreground?.bindWrapper(message, summary.omittedInputDigest);
				}
				if (summary?.usage) {
					message.usage = message.usage ? combineUsage(message.usage, summary.usage) : summary.usage;
				}
			} else if (event.type === "agent_end") {
				this._nestedToolCalls.clear();
			}
		}
		// When a user message starts, check if it's from either queue and remove it BEFORE emitting
		// This ensures the UI sees the updated queue state
		if (event.type === "message_start" && event.message.role === "user") {
			this._taskTools?.resetPolls();
			this._overflowRecoveryAttempted = false;
			const messageText = contentText(event.message.content, "");
			// Check steering queue first
			const steeringIndex = this._steeringMessages.indexOf(messageText);
			if (steeringIndex !== -1) {
				this._steeringMessages.splice(steeringIndex, 1);
				this._emitQueueUpdate();
			} else {
				// Check follow-up queue
				const followUpIndex = this._followUpMessages.indexOf(messageText);
				if (followUpIndex !== -1) {
					this._followUpMessages.splice(followUpIndex, 1);
					this._emitQueueUpdate();
				}
			}
			// Normalize queued images at delivery, before events and persistence see the message,
			// so they get the same resize as idle prompts with the current model's limits (#11738).
			if (this._queuedMessagesWithImages.has(event.message)) {
				this._queuedMessagesWithImages.delete(event.message);
				await this._normalizeQueuedMessageImages(event.message);
			}
		}

		// A failed append or listener can bypass finishTurn altogether.
		if (event.type === "agent_end") {
			this.#customIssuer?.closeTurn();
			if (this._pendingTaskTurn) this._rollbackPendingTaskTurn();
		}
		const taskKey =
			this._pendingTaskTurn && event.type === "message_end" && event.message.role === "toolResult"
				? this._taskBatches?.get(this._pendingTaskTurn)?.get(event.message.toolCallId)
				: undefined;
		// Emit to extensions first, then notify public listeners.
		await this._emitExtensionEvent(event);
		this._emit(event.type === "agent_end" ? { ...event, willRetry: this._willRetryAfterAgentEnd(event) } : event);

		// Handle session persistence
		if (event.type === "message_end") {
			let entryId: string | undefined;
			// Check if this is a custom message from extensions
			if (event.message.role === "custom") {
				// Persist as CustomMessageEntry
				entryId = this.sessionManager.appendCustomMessageEntry(
					event.message.customType,
					event.message.content,
					event.message.display,
					event.message.details,
				);
			} else if (
				event.message.role === "system" ||
				event.message.role === "user" ||
				event.message.role === "assistant" ||
				event.message.role === "toolResult"
			) {
				// Regular LLM message - persist as SessionMessageEntry
				entryId = this.sessionManager.appendMessage(event.message);
				if (taskKey && event.message.role === "toolResult")
					this._taskTools?.persist(taskKey, entryId, event.message);
				if (event.message.role === "toolResult" && this._foreground) {
					this._foreground.persistWrapper(event.message, entryId);
					const assistant = this._lastAssistantMessage;
					if (event.message.toolName === "implementationsubagent" && assistant) {
						const assistantId = this._entryIdsByMessage.get(assistant);
						if (assistantId)
							this._taskManager?.persistForegroundImplementation(
								this._foreground.currentRunId,
								event.message.toolCallId,
								entryId,
								assistantId,
								assistant,
							);
					}
				}
				if (this._nativeResults && event.message.role === "toolResult") {
					const entry = this.sessionManager.getEntry(entryId);
					if (entry) this._nativeResults.persist(event.message.content, entry);
				}
			}
			if (entryId) this._entryIdsByMessage.set(event.message, entryId);
			// Other message types (bashExecution, compactionSummary, branchSummary) are persisted elsewhere

			if (event.message.role === "assistant") {
				const assistantMsg = event.message as AssistantMessage;
				if (assistantMsg.stopReason === "aborted") this.#forgetLearning();
				this._lastAssistantMessage = assistantMsg;
				if (assistantMsg.stopReason !== "error" && assistantMsg.stopReason !== "length") {
					this._overflowRecoveryAttempted = false;
				}

				// Reset retry counter immediately on successful assistant response
				// This prevents accumulation across multiple LLM calls within a turn
				if (assistantMsg.stopReason === "aborted" || this._agentRunAbortRequested) {
					this._finishCancelledRetry();
				} else if (assistantMsg.stopReason !== "error" && this._retryAttempt > 0) {
					this._emit({
						type: "auto_retry_end",
						success: true,
						attempt: this._retryAttempt,
					});
					this._retryAttempt = 0;
				}
			}
		}

		// A turn ends after its assistant message and every tool result has been appended,
		// so this is the first point in the run where a context-only custom message can be
		// inserted without landing between a tool call and its result. Flushing after the
		// extension and listener dispatch above also picks up messages that turn_end
		// handlers queued.
		if (event.type === "turn_end") {
			this._flushPendingCustomMessages();
		}
	};

	private _willRetryAfterAgentEnd(event: Extract<AgentEvent, { type: "agent_end" }>): boolean {
		if (this._agentRunAbortRequested || this._taskGuardExplanation) return false;
		const settings = this.settingsManager.getRetrySettings();
		if (!settings.enabled || this._retryAttempt >= settings.maxRetries) {
			return false;
		}

		for (let i = event.messages.length - 1; i >= 0; i--) {
			const message = event.messages[i];
			if (message.role === "assistant") {
				return this._isRetryableError(message as AssistantMessage);
			}
		}
		return false;
	}

	private _findPersistedMessageEntryId(message: AgentMessage): string | undefined {
		const mapped = this._entryIdsByMessage.get(message);
		if (mapped) return mapped;
		for (const entry of [...this.sessionManager.getBranch()].reverse()) {
			if (entry.type === "message" && entry.message === message) return entry.id;
		}

		const messageIndex = this.agent.state.messages.indexOf(message);
		if (messageIndex < 0) return undefined;
		const projection = this.sessionManager.buildSessionProjection();
		let projectedIndex = 0;
		for (const entry of projection.entries) {
			for (let i = 0; i < entry.messages.length; i++) {
				if (projectedIndex === messageIndex) {
					this._entryIdsByMessage.set(message, entry.sourceEntry.id);
					return entry.sourceEntry.id;
				}
				projectedIndex++;
			}
		}
		return undefined;
	}

	/**
	 * Persistently omit a failed attempt and its tool results from model context. Results are
	 * found in the projected context, so the pair stays together whether the attempt comes from
	 * the current run or a resumed session. An unpaired result fails the next request (#11227).
	 */
	private _omitRecoveryAttempt(message: AssistantMessage): void {
		const toolCallIds = new Set(message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])));
		// A context edit replaces the projected copy, so match it by source entry as well.
		const entryId = this._findPersistedMessageEntryId(message);
		const messages = this.agent.state.messages;
		const index = messages.findIndex(
			(m) => m === message || (entryId !== undefined && this._entryIdsByMessage.get(m) === entryId),
		);
		const toolResults: AgentMessage[] = [];
		for (const m of index < 0 ? [] : messages.slice(index + 1)) {
			if (m.role === "assistant") break;
			if (m.role === "toolResult" && toolCallIds.has(m.toolCallId)) toolResults.push(m);
		}
		// Every persisted edit reprojects immediately. Remove synthetic results first so
		// they never appear to belong to the preceding intact task_result batch.
		const targets = [...toolResults, message];
		const targetIds = targets.map((target) => this._findPersistedMessageEntryId(target));
		const unresolvedProjectedTarget = targets.some(
			(target, index) => targetIds[index] === undefined && this.agent.state.messages.includes(target),
		);
		if (unresolvedProjectedTarget) {
			throw new Error("Cannot persist recovery omission because a projected message has no source entry");
		}
		const retry = isDiscardedIdleResponse(message) ? "no_response_progress" : undefined;
		for (const targetId of targetIds) {
			if (!targetId) continue;
			const editId = this.sessionManager.appendContextEdit(targetId, null, retry);
			const entry = this.sessionManager.getEntry(editId);
			if (entry) this._emit({ type: "entry_appended", entry });
		}
		this._refreshFinalizedContext();
	}

	/** Find the last assistant message in agent state (including aborted ones) */
	private _findLastAssistantMessage(): AssistantMessage | undefined {
		const messages = this.agent.state.messages;
		for (let i = messages.length - 1; i >= 0; i--) {
			const msg = messages[i];
			if (msg.role === "assistant") {
				return msg as AssistantMessage;
			}
		}
		return undefined;
	}

	private _replaceMessageInPlace(target: AgentMessage, replacement: AgentMessage): void {
		// Agent-core stores the finalized message object in its state before emitting message_end.
		// SessionManager persistence happens later in _handleAgentEvent() with event.message.
		// Mutating this object in place keeps agent state, later turn/agent events, listeners,
		// and the eventual SessionManager.appendMessage(event.message) persistence in sync.
		if (target === replacement) {
			return;
		}

		const targetRecord = target as unknown as Record<string, unknown>;
		for (const key of Object.keys(targetRecord)) {
			delete targetRecord[key];
		}
		Object.assign(targetRecord, replacement);
	}

	/** Emit extension events based on agent events */
	private async _emitExtensionEvent(event: AgentEvent): Promise<void> {
		if (event.type === "agent_start") {
			this._turnIndex = 0;
			await this._extensionRunner.emit({ type: "agent_start" });
		} else if (event.type === "agent_end") {
			await this._extensionRunner.emit({ type: "agent_end", messages: event.messages });
		} else if (event.type === "turn_start") {
			const extensionEvent: TurnStartEvent = {
				type: "turn_start",
				turnIndex: this._turnIndex,
				timestamp: Date.now(),
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "turn_end") {
			if (event.message.role === "assistant" && !this._boundaryDispatchedMessages.delete(event.message)) {
				await this._dispatchTurnEndBoundary(event.message, event.toolResults);
			}
			this._turnIndex++;
		} else if (event.type === "message_start") {
			const queuedInput = this._queuedCustomMessages.has(event.message);
			this._queuedCustomMessages.delete(event.message);
			const extensionEvent: MessageStartEvent = {
				type: "message_start",
				message: event.message,
				...(queuedInput ? { queuedInput: true } : {}),
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "message_update") {
			const extensionEvent: MessageUpdateEvent = {
				type: "message_update",
				message: event.message,
				assistantMessageEvent: event.assistantMessageEvent,
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "message_end") {
			const extensionEvent: MessageEndEvent = {
				type: "message_end",
				message: event.message,
			};
			const replacement = await this._extensionRunner.emitMessageEnd(extensionEvent);
			if (replacement) {
				// Untyped extension handlers can return messages with null/missing content;
				// normalize so it never enters agent state or session history.
				const normalized =
					(replacement.role === "user" ||
						replacement.role === "assistant" ||
						replacement.role === "toolResult" ||
						replacement.role === "custom") &&
					replacement.content == null
						? ({ ...replacement, content: [] } as AgentMessage)
						: replacement;
				this._replaceMessageInPlace(event.message, normalized);
			}
		} else if (event.type === "tool_execution_start") {
			const extensionEvent: ToolExecutionStartEvent = {
				type: "tool_execution_start",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "tool_execution_update") {
			const extensionEvent: ToolExecutionUpdateEvent = {
				type: "tool_execution_update",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				args: event.args,
				partialResult: event.partialResult,
			};
			await this._extensionRunner.emit(extensionEvent);
		} else if (event.type === "tool_execution_end") {
			const extensionEvent: ToolExecutionEndEvent = {
				type: "tool_execution_end",
				toolCallId: event.toolCallId,
				toolName: event.toolName,
				result: event.result,
				isError: event.isError,
				...(event.durationMs === undefined ? {} : { durationMs: event.durationMs }),
			};
			await this._extensionRunner.emit(extensionEvent);
		}
	}

	/**
	 * Subscribe to agent events.
	 * Session persistence is handled internally (saves messages on message_end).
	 * Multiple listeners can be added. Returns unsubscribe function for this listener.
	 */
	subscribe(listener: AgentSessionEventListener): () => void {
		this._eventListeners.push(listener);

		// Return unsubscribe function for this specific listener
		return () => {
			const index = this._eventListeners.indexOf(listener);
			if (index !== -1) {
				this._eventListeners.splice(index, 1);
			}
		};
	}

	/** Disconnect from agent events during disposal. */
	private _disconnectFromAgent(): void {
		if (this._unsubscribeAgent) {
			this._unsubscribeAgent();
			this._unsubscribeAgent = undefined;
		}
	}

	/** Finish worker replay receipts before the immediate parent harvests usage. */
	async drainWorkerUsage(): Promise<void> {
		if (this.workerTaskContext) await this._cacheWarmer?.drain();
	}

	/** @internal Fence managed quit before runtime shutdown hooks, retaining the runner and usage sinks. */
	drainForShutdown(): Promise<void> {
		if (this._shutdownDrain) return this._shutdownDrain;
		if (!this._movementLease) return this.abort();
		const done = Promise.withResolvers<void>();
		this._shutdownDrain = done.promise;
		this.#forgetLearning();
		this.#customIssuer?.rotate(false);
		this.#customAgents?.dispose();
		this.#customAgents = undefined;
		// Input hooks precede isStreaming. Don't change ordinary idle semantics or wait on slash
		// commands, which can themselves initiate session replacement.
		const preflight = this._promptPreflightCount
			? new Promise<void>((resolve) => {
					this._preflightsDrained = resolve;
				})
			: undefined;
		this._requestProvenance?.invalidate();
		const tasks = this._taskManager?.shutdown(() => this._warnBeforeDiscard());
		const warming = this._cacheWarmer?.drain();
		this._abortForDisposal();
		void Promise.all([preflight, tasks, warming, this.waitForIdle(), this.agent.waitForIdle()]).then(
			() => done.resolve(),
			done.reject,
		);
		return done.promise;
	}

	private _credentialDrain?: Promise<void>;

	/** @internal Shared by direct SDK shutdown and runtime shutdown after extension hooks. */
	settleShutdownCredentials(): Promise<void> {
		if (!this._shutdownDrain) throw new Error("Session is not shutting down");
		this._credentialDrain ??= this._modelRuntime.settleCredentialWrites();
		return this._credentialDrain;
	}

	/** Keep usage sinks and movement lease until owned work finishes cleanup. */
	shutdown(): Promise<void> {
		if (this._shutdown) return this._shutdown;
		const done = Promise.withResolvers<void>();
		this._shutdown = done.promise;
		const drain = this._movementLease ? this.drainForShutdown() : Promise.resolve();
		if (!this._movementLease && !this._disposed) this._abortForDisposal();
		void drain
			.then(async () => {
				try {
					if (this._movementLease) await this.settleShutdownCredentials();
				} finally {
					this._disposeResources();
					this._movementLease?.release();
				}
			})
			.then(done.resolve, done.reject);
		return done.promise;
	}

	/** Last resort: managed cleanup may still be draining. Prefer await shutdown(). */
	dispose(): void {
		if (this._disposed || this._shutdown) return;
		if (this._movementLease) void this.shutdown();
		else {
			this._abortForDisposal();
			this._disposeResources();
		}
	}

	private _abortForDisposal(): void {
		this._settlementPark?.abort();
		this._manualSidetask?.abort();
		if (this._shutdownDrain) {
			if (this._isAgentRunActive) this._agentRunAbortRequested = true;
			if (this._isBeforeSettle) this._abortDuringBeforeSettle = true;
		}
		this._goalController?.abort();
		try {
			this.abortRetry();
			this.abortCompaction();
			this.abortBranchSummary();
			this.abortBash();
			this.agent.abort();
		} catch {
			// Dispose must succeed even if an abort hook throws.
		}
	}

	private _disposeResources(): void {
		if (this._disposed) return;
		this._disposed = true;
		this._clearTaskInbox();
		if (this.ownsRustSymbols) this.rustSymbols.dispose();
		this._extensionRunner.invalidate(
			"This extension ctx is stale after session replacement or reload. Do not use a captured pi or command ctx after ctx.newSession(), ctx.fork(), ctx.switchSession(), or ctx.reload(). For newSession, fork, and switchSession, move post-replacement work into withSession and use the ctx passed to withSession. For reload, do not use the old ctx after await ctx.reload().",
		);
		this._disconnectFromAgent();
		this._eventListeners = [];
		if (this._cacheWarmer) {
			this._cacheWarmer.onWarmed = undefined;
			this._cacheWarmer.cancel();
		}
		cleanupSessionResources(this.sessionId);
	}

	// =========================================================================
	// Read-only State Access
	// =========================================================================

	/** Refresh the public finalized transcript from the canonical session projection. */
	refreshContext(): void {
		this._refreshFinalizedContext();
	}

	/** Full agent state */
	get state(): AgentState {
		return this.agent.state;
	}

	/** Current cache-warming state and the policy inputs that produced it. */
	get cacheWarmingStatus(): CacheWarmingStatus | undefined {
		return this._cacheWarmer?.status;
	}

	/** Persist the cache-warming mode and immediately reconcile active warming. */
	setCacheWarmingMode(mode: CacheWarmingMode): void {
		this.settingsManager.setCacheWarmingMode(mode);
		this._cacheWarmer?.onModeChanged();
	}

	/** Current model (may be undefined if not yet selected) */
	get model(): Model<any> | undefined {
		return this.agent.state.model;
	}

	/** Current thinking level */
	get thinkingLevel(): ThinkingLevel {
		return this.agent.state.thinkingLevel;
	}

	/** Under a virtual selection, the physical model and thinking level of the latest successful response. */
	get routedModel(): { model: Model<any>; thinkingLevel?: ThinkingLevel } | undefined {
		if (!this.model || !isVirtualModel(this.model)) return undefined;
		const latest = findLatestResponse(this.agent.state.messages);
		const model = latest && this._modelRuntime.getPhysicalModel(latest.provider, latest.model);
		return model && { model, thinkingLevel: latest?.thinkingLevel };
	}

	/** Whether the session is currently processing an agent run or post-run continuation. */
	get isStreaming(): boolean {
		return this._isAgentRunActive || this.isManualSidetaskRunning;
	}

	get isManualSidetaskRunning(): boolean {
		return !!this._manualSidetask;
	}

	/** Whether the session has no active agent run, compaction, branch summary, retry, or queued continuation. */
	get isIdle(): boolean {
		return !this.isStreaming && !this.isCompacting;
	}

	/** Current effective system prompt, including changes not yet sent to the model. */
	get systemPrompt(): string {
		return buildSystemPrompt(this._runSystemPromptOptions ?? this._baseSystemPromptOptions);
	}

	/** Current retry attempt (0 if not retrying) */
	get retryAttempt(): number {
		return this._retryAttempt;
	}

	/**
	 * Get the names of currently active tools, which are the tools declared to the model.
	 * Tools with `codemode` or `deferred` exposure are callable from other tools without being active.
	 */
	getActiveToolNames(): string[] {
		return this.agent.state.tools.map((t) => t.name);
	}

	/** Get the names of the tools that tools can call through `ctx.executeTool()`. */
	getCallableToolNames(): string[] {
		return this._getCallableTools().map((t) => t.name);
	}

	/**
	 * Get all configured tools with name, description, parameter schema, prompt guidelines, and source metadata.
	 */
	getAllTools(): ToolInfo[] {
		return Array.from(this._toolDefinitions.values()).map(({ definition, sourceInfo }) => ({
			name: definition.name,
			description: definition.description,
			parameters: definition.parameters,
			promptGuidelines: definition.promptGuidelines,
			exposure: this._getToolExposure(definition.name),
			...(definition.namespace ? { namespace: definition.namespace } : {}),
			...(definition.annotations ? { annotations: { ...definition.annotations } } : {}),
			...(definition.reachesTools ? { reachesTools: definition.reachesTools } : {}),
			sourceInfo,
		}));
	}

	getToolDefinition(name: string): ToolDefinition | undefined {
		return this._toolDefinitions.get(name)?.definition;
	}

	/**
	 * Set active tools by name.
	 * Only tools in the registry can be enabled. Unknown and hidden tool names are ignored.
	 * Also rebuilds the system prompt to reflect the new tool set.
	 * Changes take effect on the next agent turn.
	 */
	setActiveToolsByName(toolNames: string[]): void {
		const previous = this.getActiveToolNames();
		this._setActiveTools(toolNames);
		// A loadout that deactivates a tool replaces the restored one, whose pending tools are dropped.
		// One that only adds tools, like activating tool_search, keeps them.
		const active = new Set(this.getActiveToolNames());
		this._nativeLoadout.record(this.sessionManager, previous, active);
		if (previous.some((name) => !active.has(name))) this._pendingToolNames.clear();
	}

	private _setActiveTools(toolNames: string[]): void {
		const tools = this._applyToolLoadout(toolNames);
		for (const tool of tools) this._pendingToolNames.delete(tool.name);
		this._rebuildSystemPrompt(tools.map((tool) => tool.name));
		this._updateImplementationStatus();
	}

	private _updateImplementationStatus(): void {
		this._extensionUIContext?.setStatus(
			"implementationsubagent-mode",
			this.getActiveToolNames().includes("implementationsubagent") ? "implementation subagent: on" : undefined,
		);
	}

	private _applySavedImplementationMode(names: string[], fallback?: boolean): string[] {
		const entry = this.sessionManager
			.getBranch()
			.findLast((item) => item.type === "custom" && item.customType === IMPLEMENTATION_MODE_ENTRY);
		const saved = entry?.type === "custom" ? (entry.data as { enabled?: unknown } | undefined)?.enabled : undefined;
		const enabled = typeof saved === "boolean" ? saved : fallback;
		const name = "implementationsubagent";
		if (saved === false) this._disabledSubagents.add(name);
		else this._disabledSubagents.delete(name);
		if (enabled === undefined || enabled === names.includes(name)) return names;
		if (!enabled) return names.filter((tool) => tool !== name);
		// A saved mode is not a new opt-in over a CLI request to start without the tool.
		const canRestore = this._usesDefaultTools
			? applyToolModifiers([name], this._defaultToolModifiers).includes(name)
			: this._initialActiveToolNames?.includes(name);
		return canRestore ? [...names, name] : names;
	}

	/**
	 * Whether runtime settings, `--tools`, and `--exclude-tools` allow registration. MCP tools stay registered
	 * unless the allowlist filters them (see `_allowlistFiltersMcp`).
	 */
	private _isAllowedTool(name: string): boolean {
		if (this._unloadedSubagents.has(name) || this._excludedTools?.(name)) return false;
		// Background controls share one feature: never leave a launcher without trusted retrieval.
		if (this._nativeCollisions.size && this._nativeLoadout.enabled.has(name)) {
			if (this._nativeCollisions.has(name)) return false;
			if (name.startsWith("task_") && [...this._nativeCollisions].some((key) => key.startsWith("task_")))
				return false;
		}
		if (!this._allowedTools || this._allowedTools(name)) return true;
		return !this._allowlistFiltersMcp && isMcpToolName(name);
	}

	/**
	 * Whether the tool may be active, which declares it to the model. MCP tools the allowlist keeps
	 * without matching them are only for codemode and tool_search: they may be declared only when
	 * tool_search can load them (non-`direct` exposure and tool_search registered). This also applies
	 * to tools restored from the transcript or set by extensions.
	 */
	private _isActivatable(name: string): boolean {
		if (this._disabledSubagents.has(name)) return false;
		if (!this._allowedTools || this._allowedTools(name) || !isMcpToolName(name)) return true;
		return this._getToolExposure(name) !== "direct" && this._toolRegistry.has("tool_search");
	}

	private _getToolExposure(name: string): ToolExposure {
		return this._toolDefinitions.get(name)?.definition.exposure ?? "direct";
	}

	/**
	 * Tools callable through `ctx.executeTool()`: the active `direct` tools and every registered
	 * `codemode` or `deferred` tool.
	 */
	private _getCallableTools(candidate?: ReadonlySet<string>): AgentTool[] {
		const active = candidate ?? new Set(this.getActiveToolNames());
		const tools = [...this._toolRegistry.values()].filter((tool) => {
			if (!candidate && this._taskTools && tool.name === "task_start" && !this._taskLaunchAvailable) return false;
			const exposure = this._getToolExposure(tool.name);
			return exposure === "codemode" || exposure === "deferred" || (exposure === "direct" && active.has(tool.name));
		});
		if (!this._taskTools || !active.has("codemode")) return tools;
		const executor = this.getToolDefinition("codemode")?.execute;
		if (!executor || !isCodemodeExecutor(executor)) return tools;
		return this._taskTools.catalog(
			tools,
			(name) =>
				!this._taskTargetCollisions?.has(name) &&
				this._baseToolDefinitions.has(name) &&
				this.getToolDefinition(name) === this._baseToolDefinitions.get(name),
		);
	}

	/**
	 * Set the agent's tools for the given active tool names and return them. The active tools are
	 * the registered, non-hidden ones; they are declared to the model. Active tools with a
	 * `prepareLoadout` hook can change the declared descriptions and hide declarations from
	 * requests (see {@link _installHiddenDeclarationsProjection}).
	 *
	 * The active tools are a set: tools that stay active keep their current order and newly active
	 * ones are appended, so reordering the same names does not change the prompt (#11495).
	 */
	private _applyToolLoadout(toolNames: string[]): AgentTool[] {
		const requested = new Set(toolNames);
		const kept = this.getActiveToolNames().filter((name) => requested.has(name));
		const tools = [...new Set([...kept, ...requested])].flatMap((name) => {
			const tool = this._toolRegistry.get(name);
			return tool && this._getToolExposure(name) !== "hidden" && this._isActivatable(name) ? [tool] : [];
		});
		const hooks = tools.flatMap((tool) => {
			const entry = this._toolDefinitions.get(tool.name);
			return entry?.definition.prepareLoadout ? [entry] : [];
		});
		const hidden = new Set<string>();
		let declared = tools;
		if (hooks.length > 0) {
			const loadout: ToolLoadout = {
				declared: tools,
				callable: this._getCallableTools(new Set(tools.map((tool) => tool.name))),
				registered: [...this._toolRegistry.values()],
				getExposure: (name) => this._getToolExposure(name),
				getNamespace: (name) => this._toolDefinitions.get(name)?.definition.namespace,
				getPromptGuidelines: (name) => this._toolPromptGuidelines.get(name) ?? [],
			};
			const descriptions = new Map<string, string>();
			for (const { definition, sourceInfo } of hooks) {
				try {
					const changes = definition.prepareLoadout?.(loadout);
					for (const [name, description] of Object.entries(changes?.descriptions ?? {})) {
						descriptions.set(name, description);
					}
					for (const name of changes?.hiddenDeclarations ?? []) hidden.add(name);
				} catch (error) {
					this._extensionRunner.emitError({
						extensionPath: sourceInfo.path,
						event: "prepare_loadout",
						error: error instanceof Error ? error.message : String(error),
						stack: error instanceof Error ? error.stack : undefined,
					});
				}
			}
			declared = tools.map((tool) => {
				const description = descriptions.get(tool.name);
				return description === undefined ? tool : { ...tool, description };
			});
		}
		if (this._taskTools) {
			// Evaluate the final projection, including declarations hidden by other hooks.
			// Only the native codemode executor can export a hidden result to the parent.
			const active = new Set(declared.map(({ name }) => name));
			const executor = this.getToolDefinition("codemode")?.execute;
			const indirect = active.has("codemode") && !hidden.has("codemode") && executor && isCodemodeExecutor(executor);
			const reachable = (name: string) => active.has(name) && (!hidden.has(name) || indirect);
			const controls = this._taskTools.definitions.every(({ name }) => name === "task_start" || reachable(name));
			if (!controls && this._isAgentRunActive && this._taskTools.needsDeliveryControls) {
				throw new TaskLoadoutError(
					"Cannot remove controls needed for required task delivery. Wait or abort the run.",
				);
			}
			const eligible = this._taskTools.eligibleRoles(new Set([...active].filter(reachable)));
			const roles = eligible.filter((role) => role !== "custom_agent" || !hidden.has(role));
			if (!controls || !roles.length) hidden.add("task_start");
			else
				declared = declared.map((tool) =>
					tool.name === "task_start" ? this._taskTools!.launcher(tool, roles) : tool,
				);
			this._taskLaunchAvailable = controls && eligible.length > 0 && !!reachable("task_start");
		}
		this._hiddenDeclarations = hidden;
		this.agent.state.tools = declared;
		return declared;
	}

	/** Whether compaction or branch summarization is currently running */
	get isCompacting(): boolean {
		return (
			this._autoCompactionAbortController !== undefined ||
			this._compactionAbortController !== undefined ||
			this._branchSummaryAbortController !== undefined
		);
	}

	/** All messages including custom types like BashExecutionMessage */
	get messages(): AgentMessage[] {
		return this.agent.state.messages;
	}

	/** Current steering mode */
	get steeringMode(): "all" | "one-at-a-time" {
		return this.agent.steeringMode;
	}

	/** Current follow-up mode */
	get followUpMode(): "all" | "one-at-a-time" {
		return this.agent.followUpMode;
	}

	/** Current session file path, or undefined if sessions are disabled */
	get sessionFile(): string | undefined {
		return this.sessionManager.getSessionFile();
	}

	/** Current session ID */
	get sessionId(): string {
		return this.sessionManager.getSessionId();
	}

	/** Current session display name, if set */
	get sessionName(): string | undefined {
		return this.sessionManager.getSessionName();
	}

	/** Scoped models for cycling (from --models flag) */
	get scopedModels(): ReadonlyArray<{ model: Model<any>; thinkingLevel?: ThinkingLevel }> {
		return this._scopedModels;
	}

	/** Update scoped models for cycling */
	setScopedModels(scopedModels: Array<{ model: Model<any>; thinkingLevel?: ThinkingLevel }>): void {
		this._scopedModels = scopedModels;
	}

	/** File-based prompt templates */
	get promptTemplates(): ReadonlyArray<PromptTemplate> {
		return this._resourceLoader.getPrompts().prompts;
	}

	private _normalizePromptSnippet(text: string | undefined): string | undefined {
		if (!text) return undefined;
		const oneLine = text
			.replace(/[\r\n]+/g, " ")
			.replace(/\s+/g, " ")
			.trim();
		return oneLine.length > 0 ? oneLine : undefined;
	}

	private _normalizePromptGuidelines(guidelines: string[] | undefined): string[] {
		if (!guidelines || guidelines.length === 0) {
			return [];
		}

		const unique = new Set<string>();
		for (const guideline of guidelines) {
			const normalized = guideline.trim();
			if (normalized.length > 0) {
				unique.add(normalized);
			}
		}
		return Array.from(unique);
	}

	private _rebuildSystemPrompt(toolNames: string[]): void {
		const validToolNames = toolNames.filter((name) => this._toolRegistry.has(name));
		const toolSnippets: Record<string, string> = {};
		for (const name of this._toolRegistry.keys()) {
			const snippet = this._toolPromptSnippets.get(name);
			// Tools without a snippet are not listed.
			if (snippet) toolSnippets[name] = snippet;
		}

		const loaderSystemPrompt = this._resourceLoader.getSystemPrompt();
		const loaderAppendSystemPrompt = this._resourceLoader.getAppendSystemPrompt();
		const appendSystemPrompt = loaderAppendSystemPrompt.length > 0 ? loaderAppendSystemPrompt.join("\n\n") : "";
		const loadedSkills = this._resourceLoader.getSkills().skills;
		const loadedContextFiles = this._resourceLoader.getAgentsFiles().agentsFiles;

		this._baseSystemPromptOptions = normalizeBuildSystemPromptOptions({
			cwd: this._cwd,
			skills: loadedSkills,
			contextFiles: loadedContextFiles,
			customPrompt: loaderSystemPrompt,
			appendSystemPrompt,
			selectedTools: validToolNames,
			hiddenTools: [...this._hiddenDeclarations],
			toolSnippets,
			toolGuidelines: Object.fromEntries(this._toolPromptGuidelines),
		});
	}

	/**
	 * Apply a prompt and tool loadout for the next request. Sets the executable tools and
	 * returns a system message patching the prompt sections the model currently has (replayed
	 * from `messages`), or undefined when the prompt is unchanged. Tool changes are declared by
	 * the agent loop before the request.
	 *
	 * A forced prompt does not affect the transcript: the structured sections are still diffed
	 * and persisted, and the forced text is projected onto the request by
	 * {@link _installAgentForcedPromptProjection}.
	 */
	private _preparePromptAndToolLoadout(
		options: NormalizedBuildSystemPromptOptions,
		messages: AgentMessage[] = this.agent.state.messages,
	): SystemMessage | undefined {
		options.selectedTools = this._applyToolLoadout(options.selectedTools).map((tool) => tool.name);
		// The tool list and rules must match the declarations the request carries.
		options.hiddenTools = [...this._hiddenDeclarations];
		const sections = diffSystemPromptSections(
			getCurrentSystemMessage(messages)?.sections ?? {},
			buildSystemPromptSections(options),
		);
		return sections ? { role: "system", content: "", sections, timestamp: Date.now() } : undefined;
	}

	/**
	 * Send a forced prompt as the provider's leading system prompt without recording it.
	 *
	 * A `before_agent_start` handler that returns `systemPrompt` needs that exact text at the
	 * head of the request; a mid-conversation system message would leave the original prompt
	 * in place. The forced text is a rendering of the current prompt, so the transcript keeps
	 * its structured sections and the request is projected instead: the system messages
	 * collapse into one head holding the forced text and the current tools. Runs after the
	 * `context` extension handlers.
	 */
	/**
	 * Remove the declarations that `prepareLoadout` hooks hide from every request. The whole
	 * transcript is filtered with the current set, so the projected declarations stay consistent
	 * across requests and only change when the loadout does.
	 */
	private _installHiddenDeclarationsProjection(): void {
		const previousTransformContext = this.agent.transformContext;
		this.agent.transformContext = async (messages, signal) => {
			const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
			// A transcript can contain declarations from an older (or just revoked) catalog.
			this.#customAgents?.list();
			const custom = this._nativeLoadout.hasCustomSelection;
			const current = custom && this.agent.state.tools.find((tool) => tool.name === "custom_agent");
			const script = custom && this.agent.state.tools.find((tool) => tool.name === "codemode");
			const hidden = this._hiddenDeclarations;
			const guard = this._taskGuardExplanation;
			if (hidden.size === 0 && !custom && !guard) return transformed;
			return transformed.map((message) => {
				if (message.role !== "system" || (!message.toolsAdded && !message.toolsRemoved)) return message;
				const { toolsAdded, toolsRemoved, ...rest } = message;
				if (guard) return rest;
				const added =
					toolsAdded?.flatMap((tool) => {
						if (hidden.has(tool.name)) return [];
						if (custom && tool.name === "codemode")
							return script ? [{ ...tool, description: script.description }] : [];
						if (!custom || tool.name !== "custom_agent") return [tool];
						return current ? [{ ...tool, description: current.description, parameters: current.parameters }] : [];
					}) ?? [];
				const removed = toolsRemoved?.filter((tool) => !hidden.has(tool.name)) ?? [];
				return {
					...rest,
					...(added.length > 0 ? { toolsAdded: added } : {}),
					...(removed.length > 0 ? { toolsRemoved: removed } : {}),
				};
			});
		};
	}

	private _installAgentForcedPromptProjection(): void {
		const previousTransformContext = this.agent.transformContext;
		this.agent.transformContext = async (messages, signal) => {
			const transformed = previousTransformContext ? await previousTransformContext(messages, signal) : messages;
			const forced = this._runSystemPromptOptions?.forceSystemPrompt;
			if (forced === undefined) return transformed;
			const current = getCurrentSystemMessage(transformed);
			const head: SystemMessage = {
				role: "system",
				content: forced,
				...(current?.toolsAdded ? { toolsAdded: current.toolsAdded } : {}),
				timestamp: current?.timestamp ?? Date.now(),
			};
			return [head, ...transformed.filter((message) => message.role !== "system")];
		};
	}

	/**
	 * Restore the active tool loadout declared by the session transcript, if it declares one.
	 * Tools reachable only from other tools are never declared, but they do not depend on the active
	 * set, so the transcript's declarations are the whole loadout.
	 * @param modifiers `+name`/`-name` entries applied to the restored loadout.
	 */
	private _restoreToolsFromTranscript(modifiers: readonly string[] = []): void {
		this._pendingToolNames.clear();
		// All system messages on the branch, including those before a compaction. Compaction snapshots
		// are derived from these, so replaying them gives the current loadout.
		const systemMessages = this.sessionManager
			.getBranch()
			.flatMap((entry) => (entry.type === "message" && entry.message.role === "system" ? [entry.message] : []));
		// No recorded loadout: keep the current tools, using branch-local mode state for the implementation worker.
		if (systemMessages.length === 0) {
			const name = "implementationsubagent";
			const implementationDefault =
				this._initialActiveToolNames &&
				(this._usesDefaultTools
					? applyToolModifiers(
							this.settingsManager.getDefaultTools() ?? DEFAULT_TOOL_NAMES,
							this._defaultToolModifiers,
						).includes(name)
					: (this._allowedTools?.(name) ?? this._initialActiveToolNames.includes(name)));
			const active = this.getActiveToolNames();
			const restored = this._applySavedImplementationMode(
				this._reconcileNativeLoadout(active),
				implementationDefault,
			);
			if (restored !== active) this._setActiveTools(restored);
			return;
		}
		// Tools the branch ever added or removed. Removed tools stay inactive.
		const mentioned = new Set(
			systemMessages
				.flatMap((message) => [...(message.toolsAdded ?? []), ...(message.toolsRemoved ?? [])])
				.map((tool) => tool.name),
		);
		// Extension tools the branch never mentioned were registered after it recorded its loadout, so
		// they are activated like newly registered tools. Built-in tools follow `defaultTools` instead.
		const newTools = [...this._toolRegistry.keys()].filter(
			(name) =>
				!mentioned.has(name) && !this._baseToolDefinitions.has(name) && this._isActivatedOnRegistration(name),
		);
		// The recorded loadout plus the new tools, with `--tools +name`/`-name` applied.
		const names = applyToolModifiers(
			[...getCurrentTools(systemMessages).map((tool) => tool.name), ...newTools],
			modifiers,
		);
		// Recorded tools that are not registered yet, such as MCP tools of servers still connecting, are
		// activated when they register. Excluded tools never register, so they are not kept pending.
		this._pendingToolNames = new Set(names.filter((name) => this._isAllowedTool(name)));
		// Ignores names that are not registered.
		this._setActiveTools(this._applySavedImplementationMode(this._reconcileNativeLoadout(names)));
	}

	// =========================================================================
	// Prompting
	// =========================================================================

	/**
	 * Start a run from a user or custom message. The session counts as busy from here on, so
	 * messages sent while before_agent_start handlers run are queued into this run instead of
	 * starting another, and an abort requested meanwhile aborts the run as soon as it exists.
	 * @param onStarted Called once the run's messages are prepared, before the first request.
	 */
	private async _startRun(
		trigger: BeforeAgentStartTrigger,
		onStarted?: () => void,
		goal?: GoalRun,
		userDirected = false,
		directPrompt = false,
		unaltered = false,
		onSettling?: () => void,
		preflight?: () => Promise<void>,
	): Promise<void> {
		this._assertRuntimeReady();
		this._assertNoManualSidetask();
		this.#forgetLearning();
		this._foreground?.startRun(!!goal);
		this._taskTools?.beginRun(this._foreground!.currentRunId);
		const wrapRun =
			userDirected &&
			directPrompt &&
			this.supportsDetachedSubagents &&
			(this.effectiveSubagentExecution.tasks.nativeWrap ||
				this.effectiveSubagentExecution.tasks.customAgents !== "off") &&
			this.effectiveSubagentExecution.tasks.wrapAfterVerifiedTasks
				? this._foreground?.currentRunId
				: undefined;
		this.#wrapCandidate = wrapRun && !this.agent.hasQueuedMessages() ? wrapRun : undefined;
		const priorLeaf = goal ? this.sessionManager.getLeafId() : null;
		this._isAgentRunActive = true;
		this._agentRunAbortRequested = false;
		if (userDirected && directPrompt && unaltered && !goal && this.effectiveSubagentExecution.tasks.observeLearning)
			this.#startLearning();
		if (
			userDirected &&
			directPrompt &&
			unaltered &&
			!goal &&
			trigger.messageType === "user" &&
			!trigger.images?.length &&
			this.effectiveSubagentExecution.tasks.recallLessons
		)
			this.#startRecall(trigger.prompt);
		let messages: AgentMessage[];
		try {
			if (preflight) await preflight();
			messages = await this._prepareRun(trigger);
			if (this._movementLease) this._assertOpen();
		} catch (error) {
			onSettling?.();
			this.#clearRecall();
			this.#forgetLearning();
			this._isAgentRunActive = false;
			this._flushPendingBashMessages();
			this._flushPendingCustomMessages();
			this._resolveIdleWaitIfIdle();
			throw error;
		}
		// Messages held while the run was starting go before its starting messages, as they would
		// have while idle. No run exists yet, so they cannot split a tool call from its result.
		this._flushPendingBashMessages();
		this._flushPendingCustomMessages();
		onStarted?.();

		// Compaction before the prompt may have scheduled a retry; the new prompt replaces it.
		this._failedResponse = undefined;
		this._recordSelection();
		// The run records the loadout in the transcript; restored tools that did not register by now
		// are dropped, so a tool that never registers does not stay pending.
		this._pendingToolNames.clear();
		const tasks = this._taskTools;
		let answer = false;
		let completed = false;
		if (userDirected) this._taskManager?.setRecoveryRun(this._foreground?.currentRunId);
		try {
			await this.agent.prompt(messages);
			while (!this._agentRunAbortRequested) {
				const response = this._lastAssistantMessage;
				// The system stop is terminal even on provider error, queued input or a goal run.
				if (this._taskGuardExplanation) {
					answer = this._taskGuardExplanation.answered;
					this._lastAssistantMessage = undefined;
					break;
				}
				const disposition = await this._handlePostAgentRun();
				// Don't resume a cancelled generation ahead of a queued follow-up during settlement.
				if (this._agentRunAbortRequested || disposition === "stop") break;
				if (disposition === "continue") {
					await this.agent.continue();
					continue;
				}
				if (tasks?.notVerifiedReason) break;
				if (tasks?.hasRequirements) {
					if (tasks.liveRequired.length) await this._parkForSettlement(tasks, goal);
					if (this._agentRunAbortRequested) break;
					if (this.agent.hasQueuedMessages()) {
						await this.agent.continue();
						continue;
					}
					if (goal?.signal.aborted) {
						tasks.notVerifiedReason = "goal_off";
						break;
					}
					// A required worker can signal a stop before cleanup or sibling tasks finish.
					// Deliver it once without spending the terminal report retrieval reminder.
					if (tasks.liveRequired.length && this._hasRequiredStop()) {
						this._flushTaskInbox();
						await this.agent.continue();
						continue;
					}
					const ids = tasks.takeReminder();
					if (ids.length) {
						this._appendCustomMessage(
							{
								role: "custom",
								customType: "subagent_task_reminder",
								display: false,
								details: undefined,
								content: `Retrieve required reports with task_result before answering: ${ids.join(", ")}`,
								timestamp: Date.now(),
							},
							true,
						);
						if (this._agentRunAbortRequested || goal?.signal.aborted) break;
						await this.agent.continue();
						continue;
					}
					// A pre-settle extension cannot extend an ignored retrieval reminder.
					if (!tasks.allReportsDelivered) break;
					answer =
						response?.stopReason === "stop" &&
						response.content.some((b) => b.type === "text" && b.text.trim().length > 0);
				}
				const extend = await this._runBeforeSettleBoundary();
				if (
					tasks?.hasRequirements &&
					!this.agent.hasQueuedMessages() &&
					(goal?.signal.aborted || tasks.outcome(false, answer).outcome !== "verified")
				)
					break;
				if (!extend && !(tasks?.hasRequirements && this.agent.hasQueuedMessages())) {
					if (!goal || !response || !(await this._continueGoal(goal, priorLeaf, response))) {
						if (this.#learning?.active && response?.stopReason === "stop")
							completed = response.content.some((b) => b.type === "text" && b.text.trim().length > 0);
						break;
					}
				}
				if (this._agentRunAbortRequested || (goal?.signal.aborted && !this.agent.hasQueuedMessages())) break;
				answer = false;
				await this.agent.continue();
			}
		} catch (error) {
			if (this._taskTools?.guarded) this._taskTools.notVerifiedReason ??= "error";
			throw error;
		} finally {
			this._taskManager?.setRecoveryRun(undefined);
			if (this._pendingTaskTurn) this._rollbackPendingTaskTurn();
			this._deferredTaskTurn = undefined;
			const drainedForGuard = !!this._taskGuardExplanation;
			this._taskGuardExplanation = undefined;
			if (this._taskTools?.guarded && (this._agentRunAbortRequested || this._taskTools.notVerifiedReason)) {
				this._taskTools.notVerifiedReason ??= "aborted";
				const aborted = this._agentRunAbortRequested || this._taskTools.notVerifiedReason === "aborted";
				if (
					aborted ||
					(!drainedForGuard &&
						this._taskTools.notVerifiedReason !== "goal_off" &&
						this._taskTools.notVerifiedReason !== "response_stopped")
				)
					await this._taskManager!.cancelAndDrainRun(this._foreground!.currentRunId, aborted);
				// Abort can arrive while an exceptional stop drains required tasks only.
				if (!aborted && this._agentRunAbortRequested)
					await this._taskManager!.cancelAndDrainRun(this._foreground!.currentRunId, true);
			}
			if (this._agentRunAbortRequested) this._finishCancelledRetry();
			this._failedResponse = undefined;
			this._runSystemPromptOptions = undefined;
			this._flushPendingBashMessages();
			this._flushPendingCustomMessages();
			if (tasks) {
				if (goal?.signal.aborted && tasks.guarded) tasks.notVerifiedReason ??= "goal_off";
				const outcome = tasks.outcome(
					this._agentRunAbortRequested || tasks.notVerifiedReason === "aborted",
					answer,
				);
				// Decide from the owning run, never from a mutable or replayed event.
				const delivered =
					answer && outcome.runId === wrapRun && outcome.outcome === "verified" && outcome.ids.length
						? new Set(outcome.ids)
						: undefined;
				completed &&= outcome.outcome === "verified";
				this._emit(outcome, true);
				if (delivered && wrapRun) await this.#wrapVerifiedRun(wrapRun, delivered);
				this.#wrapCandidate = undefined;
			}
			const reflection = this.#finishLearning(completed && !this._taskManager?.busy);
			if (reflection) await reflection;
			if (goal?.signal === this._goalController?.signal) this._goalController = undefined;
			onSettling?.();
			await this._emitAgentSettled();
		}
	}

	/**
	 * Prepare a run and return its starting messages: compact first when needed, emit
	 * before_agent_start, apply the run's prompt options and tool loadout, and build the starting
	 * message followed by pending nextTurn messages (consumed here) and handler messages, with a
	 * system patch first when the prompt changed.
	 */
	private async _prepareRun(trigger: BeforeAgentStartTrigger): Promise<AgentMessage[]> {
		// Check if we need to compact before sending (catches aborted responses).
		// The starting message is sent below, so do not call agent.continue() here.
		const lastAssistant = this._findLastAssistantMessage();
		if (lastAssistant) {
			await this._checkCompaction(lastAssistant, false);
		}

		const selectedToolsBefore = this._baseSystemPromptOptions.selectedTools;
		const result = await this._extensionRunner.emitBeforeAgentStart(trigger, this._baseSystemPromptOptions);
		// Handlers may edit event.systemPromptOptions.selectedTools or call setActiveTools(),
		// which updates the live loadout instead. An explicit edit wins; otherwise the live
		// loadout is authoritative, so a setActiveTools() call is not undone here.
		if (result.messages.length || result.systemPromptOptions.forceSystemPrompt !== undefined) this.#forgetLearning();
		const handlerEditedTools =
			result.systemPromptOptions.selectedTools.length !== selectedToolsBefore.length ||
			result.systemPromptOptions.selectedTools.some((name, index) => name !== selectedToolsBefore[index]);
		if (!handlerEditedTools) result.systemPromptOptions.selectedTools = this.getActiveToolNames();

		const messages: AgentMessage[] = [];
		if (trigger.messageType === "custom") {
			messages.push(trigger.message);
		} else {
			// Normalize images after before_agent_start so extension-driven model selection
			// determines the resize profile used for the request and history.
			const normalized = await this._normalizePromptImages(trigger.images);
			const text =
				normalized.hints.length > 0 ? `${trigger.prompt}\n\n${normalized.hints.join("\n")}` : trigger.prompt;
			const block: TextContent = { type: "text", text };
			const message: UserMessage = { role: "user", content: [block, ...normalized.images], timestamp: Date.now() };
			messages.push(message);
			if (this.#recall) {
				if (result.messages.length || this._pendingNextTurnMessages.length || this._pendingCustomMessages.length)
					this.#clearRecall();
				else this.#recall.origin = new RecallOrigin(message, block);
			}
		}
		// Inject any pending "nextTurn" messages as context alongside the starting message
		messages.push(...this._pendingNextTurnMessages);
		this._pendingNextTurnMessages = [];
		for (const msg of result.messages) {
			messages.push({
				role: "custom",
				customType: msg.customType,
				// Untyped extensions can pass null/missing content; normalize at ingestion.
				content: msg.content ?? [],
				display: msg.display,
				details: msg.details,
				timestamp: Date.now(),
			});
		}
		const updateMessage = this._preparePromptAndToolLoadout(result.systemPromptOptions);
		this._runSystemPromptOptions = result.systemPromptOptions;
		if (updateMessage) messages.unshift(updateMessage);
		return messages;
	}

	private async _handlePostAgentRun(): Promise<"continue" | "settle" | "stop"> {
		const message = this._lastAssistantMessage;
		this._lastAssistantMessage = undefined;
		if (this._agentRunAbortRequested) {
			this._finishCancelledRetry();
			return "stop";
		}
		if (!message) return this.agent.hasQueuedMessages() ? "continue" : "settle";

		if (this._isRetryableError(message)) {
			const retry = await this._prepareRetry(message);
			if (this._agentRunAbortRequested) {
				this._finishCancelledRetry();
				return "stop";
			}
			if (retry === "cancelled") {
				if (this._taskTools?.guarded) this._taskTools.notVerifiedReason ??= "response_stopped";
				return "stop";
			}
			if (retry === "retry") {
				this._failedResponse = message;
				return "continue";
			}
		}

		if (message.stopReason === "error" && this._retryAttempt > 0) {
			this._emit({
				type: "auto_retry_end",
				success: false,
				attempt: this._retryAttempt,
				finalError: message.errorMessage,
			});
			this._retryAttempt = 0;
		}

		const stopped = responseStopFor(message);
		if (stopped) {
			if (stopped.reason === "no_response_progress") this.workerTaskContext?.responseStopped?.(stopped);
			// Stopping one response does not authorize cancelling other committed tasks.
			if (this._taskTools?.guarded) this._taskTools.notVerifiedReason ??= "response_stopped";
			return "stop";
		}
		const tasks = this._taskTools;
		const taskFailure =
			tasks &&
			((message.stopReason === "error" && tasks.guarded) ||
				(message.stopReason === "length" && this._isTaskTurn(tasks, message)));
		// #23: a prior control must not preempt the normal one-shot overflow/length retry.
		const taskGoal = taskFailure ? this._goalController?.signal : undefined;
		if (!tasks?.notVerifiedReason && !taskGoal?.aborted) {
			const retry = await this._checkCompaction(message, true, taskFailure);
			if (this._agentRunAbortRequested) return "stop";
			if (retry && !taskGoal?.aborted) return "continue";
		}
		if (taskFailure) tasks.notVerifiedReason ??= taskGoal?.aborted ? "goal_off" : message.stopReason;

		// The low-level loop drains both queues before agent_end. Messages queued by
		// agent_end handlers require a fresh run before pre-settlement handlers fire.
		return this.agent.hasQueuedMessages() ? "continue" : "settle";
	}

	private _requireGoalAnalyzer(): ToolDefinition {
		if (!this.#goalAnalyzer) throw new Error("Goal mode requires goalanalyzer to be available.");
		return this.#goalAnalyzer;
	}

	private async _continueGoal(goal: GoalRun, priorLeaf: string | null, response: AssistantMessage): Promise<boolean> {
		if (goal.signal.aborted || this._agentRunAbortRequested || this._lastActivityOutcome !== "completed")
			return false;
		this._extensionUIContext?.notify("Checking the goal with goalanalyzer…", "info");
		const controller = new AbortController();
		this._goalReviewController = controller;
		// Reviewer usage receipts can advance the leaf, but new work or edits supersede the decision.
		const reviewBoundary = this._taskTools?.guarded ? this.sessionManager.getBranch().length : undefined;
		let decision: Awaited<ReturnType<typeof reviewGoal>> | Error;
		try {
			const runner = this._extensionRunner;
			const analyzer = wrapToolDefinition(this._requireGoalAnalyzer(), (id, signal) =>
				runner.createToolContext(id, signal),
			);
			decision = await reviewGoal(
				goal,
				this.sessionManager,
				priorLeaf,
				{
					assistantMessage: response,
					tools: [analyzer],
					context: { messages: this.messages, tools: this.agent.state.tools },
					beforeToolCall: (context) => this._beforeToolCall(context),
					afterToolCall: (context) => this._afterToolCall(context),
					signal: AbortSignal.any([goal.signal, controller.signal]),
				},
				this._taskTools,
			);
		} catch (error) {
			decision = error instanceof Error ? error : new Error(String(error));
		} finally {
			this._goalReviewController = undefined;
		}
		// Input accepted during review takes precedence, including input still in an async hook.
		while (this._goalInputs.size > 0) await Promise.allSettled(this._goalInputs);
		if (this.agent.hasQueuedMessages()) return true;
		if (goal.signal.aborted || controller.signal.aborted) return false;
		if (
			reviewBoundary !== undefined &&
			this.sessionManager
				.getBranch()
				.slice(reviewBoundary)
				.some((entry) => entry.type === "context_edit" || entry.type === "compaction" || entry.type === "message")
		) {
			this._taskTools!.notVerifiedReason ??= "goal_review_superseded";
			return false;
		}
		if (this._taskTools?.hasRequirements && this._taskTools.outcome(false, true).outcome !== "verified") return false;
		if (!(decision instanceof Error) && decision.status === "done") {
			this._extensionUIContext?.notify(`Goal complete: ${decision.message}`, "info");
			return false;
		}
		const review: CustomMessage = {
			role: "custom",
			customType: "goal-review",
			content: decision.message,
			display: true,
			details: undefined,
			timestamp: Date.now(),
		};
		if (!(decision instanceof Error) && decision.status === "stalled") terminalGoalReviews.add(review);
		this._appendCustomMessage(review);
		if (decision instanceof Error) throw decision;
		if (decision.status === "stalled") return false;
		goal.checkpoint = { ...decision.checkpoint, leaf: this.sessionManager.getLeafId() };
		return true;
	}

	private async _runBeforeSettleBoundary(): Promise<boolean> {
		if (!this._extensionRunner.hasHandlers("agent_before_settle")) return this.agent.hasQueuedMessages();
		this._isBeforeSettle = true;
		this._abortDuringBeforeSettle = false;
		try {
			const result = await this._extensionRunner.emitBoundary(
				{ type: "agent_before_settle", outcome: this._lastActivityOutcome },
				(entries) => this._buildBoundaryContext(entries, "agent_before_settle"),
			);
			this._commitBoundaryDrafts(result.entries);
			this._flushPendingCustomMessages();
			const finalContext = this._buildBoundaryContext([], "agent_before_settle");
			if (this._abortDuringBeforeSettle) return false;
			const shouldContinue = result.continue || this.agent.hasQueuedMessages();
			if (shouldContinue && !finalContext.canContinue) {
				if (result.continue) this._reportInvalidBoundaryContinuation("agent_before_settle");
				return false;
			}
			return shouldContinue;
		} finally {
			this._isBeforeSettle = false;
		}
	}

	private async _runInputHandlers(
		text: string,
		images: ImageContent[] | undefined,
		source: InputSource,
		streamingBehavior?: "steer" | "followUp",
	): Promise<{ text: string; images: ImageContent[] | undefined } | undefined> {
		if (!this._extensionRunner.hasHandlers("input")) {
			return { text, images };
		}

		const inputResult = await this._extensionRunner.emitInput(text, images, source, streamingBehavior);
		if (inputResult.action === "handled") {
			return undefined;
		}
		if (inputResult.action === "transform") {
			return { text: inputResult.text, images: inputResult.images ?? images };
		}
		return { text, images };
	}

	private async _normalizePromptImages(
		images: ImageContent[] | undefined,
	): Promise<{ images: ImageContent[]; hints: string[] }> {
		if (!images) return { images: [], hints: [] };

		const normalizedImages: ImageContent[] = [];
		const hints: string[] = [];
		for (const image of images) {
			const processed = await processImage(Buffer.from(image.data, "base64"), image.mimeType, {
				autoResizeImages: this.settingsManager.getImageAutoResize(),
				resizeOptions: this._limitsModel()?.inputLimits?.images?.resize,
			});
			if (!processed.ok) {
				hints.push(processed.message);
				continue;
			}
			normalizedImages.push({ type: "image", data: processed.data, mimeType: processed.mimeType });
			hints.push(...processed.hints);
		}
		return { images: normalizedImages, hints };
	}

	/**
	 * Send a prompt to the agent.
	 * - Handles extension commands (registered via pi.registerCommand) immediately, even during streaming
	 * - Expands file-based prompt templates by default
	 * - During streaming, queues via steer() or followUp() based on streamingBehavior option
	 * - Validates model and API key before sending (when not streaming)
	 * @throws Error if streaming and no streamingBehavior specified
	 * @throws Error if no model selected or no API key available (when not streaming)
	 */
	async prompt(text: string, options?: PromptOptions): Promise<void> {
		this._assertRuntimeReady();
		options?.preflightSignal?.throwIfAborted();
		const command = this.classifySubagentCommand(text);
		if (command === "tasks") throw new Error("/tasks is local to the interactive UI. Use task APIs instead.");
		if (command === "workflow") {
			if (isPrivateInput(text)) {
				const learning = directLearningCommand(text);
				if (learning) {
					const { ui } = this._manualCommandContext("learning", options);
					if (learning === "reflect") {
						const summary = this.getLastLearningSummary();
						const message = summary ? renderLearningReflection(summary) : "No eligible learning observations.";
						await ui.notify(message, "info");
					} else {
						await this.#runLearningControl(text, options, ui);
					}
					options?.preflightResult?.("handled");
					return;
				}
				assertDirectWrap(text);
			}
			const name = shortcutCommand.exec(text)?.[1];
			if (!isWorkflow(name)) throw new Error("Invalid workflow command.");
			const args = text.trimStart().slice(name.length + 1);
			if (name === "session-wrap") {
				const input = args.trimStart();
				const slug = /^\S*/u.exec(input)![0];
				const notes = input.slice(slug.length).trimStart();
				if (this.effectiveSubagentExecution.tasks.nativeWrap)
					return this._runManualWorkflow(name, options, { slug, notes });
				return this._runManualWorkflow(name, options, (lookup) => {
					const { runSessionWrap } = loadWorkflows();
					const receipts = this._manualWrapReceipts();
					return async (runBatch, signal, canPublish) => {
						try {
							return await runSessionWrap({
								canPublish,
								slug,
								notes,
								receipts: notes ? undefined : receipts,
								cwd: this._cwd,
								signal,
								lookup,
								runBatch,
							});
						} catch (error) {
							// RPC has already received started. Report recipe refusal before settlement.
							const message =
								error instanceof Error &&
								["Supply session-wrap notes before continuing", "Session wrap no longer current"].includes(
									error.message,
								)
									? error.message
									: "Preflight failed";
							return { ok: false, text: `/session-wrap: ${message}` };
						}
					};
				});
			}
			return this._runManualWorkflow(name, options, (lookup) => {
				const { planWorkflow, runWorkflow } = loadWorkflows();
				const plan = planWorkflow(name, args, this._cwd, lookup);
				return (batch) => runWorkflow(plan, batch);
			});
		}
		if (command === "agents") {
			const ui = this._extensionUIContext;
			if (!ui || !this.#customAgents || this.subagentHost === "print" || this.subagentHost === "json")
				throw new Error("Manual /agents requires a local UI channel.");
			if (options?.streamingBehavior || options?.expandPromptTemplates === false || options?.source === "extension")
				throw new Error("Cannot queue or expand /agents. Submit it directly.");
			if (options?.images?.length) throw new Error("Manual /agents accepts text only.");
			if (!agentsCommand.test(text)) {
				if (!this._shortcutResourcesReady) throw new Error("Wait for command discovery before using shortcuts.");
				const generation = this.#customAgents;
				const name = shortcutCommand.exec(text)![1];
				const shortcuts = generation.shortcuts(this._shortcutOwners());
				if (shortcuts.ambiguous.has(name))
					throw new Error("Ambiguous shortcut. Use /agents run with a qualified ID.");
				const entry = shortcuts.bindings.get(name);
				if (!entry || generation.lookup(entry.id) !== entry || generation !== this.#customAgents)
					throw new Error("Custom agent shortcut unavailable. Retry /agents.");
				const task = text
					.trim()
					.slice(name.length + 1)
					.trim();
				if (!task) throw new Error(`Usage: /${name} <task> (text only)`);
				if (!this.supportsDetachedSubagents) throw new Error("Manual /agents run is unavailable in this host.");
				return this._runManualResearch(task, "explicit", options, entry.id);
			}
			if (this._agentsCommandConflict())
				throw new Error("/agents conflicts with an extension command or prompt template.");
			const action = text.trim().slice("/agents".length).trim();
			const command = /^(run|selected|fork)(?:\s|$)/u.exec(action)?.[1];
			if (command) {
				const match = /^\S+\s+(\S+)\s+(.+)$/su.exec(action);
				if (!match) throw new Error(`Usage: /agents ${command} <source:id> <task> (text only)`);
				if (!this.supportsDetachedSubagents)
					throw new Error(`Manual /agents ${command} is unavailable in this host.`);
				if (command === "fork" && !this.effectiveSubagentExecution.tasks.contextForking)
					throw new Error("Context forking is disabled. Use /agents run with explicit context instead.");
				const mode = command === "fork" || command === "selected" ? command : "explicit";
				return this._runManualResearch(match[2], mode, options, match[1]);
			}
			if (/^(model|thinking|reset)(?:\s|$)/u.test(action)) {
				await this._editCustomRole(action, this.#customAgents, ui, options?.preflightSignal);
				options?.preflightResult?.("handled");
				return;
			}
			const model = this.model;
			const message = inspectCustomAgents(
				action,
				this.#customAgents,
				this._subagentAgentDir,
				this._modelRuntime,
				model && { model, thinkingLevel: this.thinkingLevel },
				new Set(this._customNativeCallable().filter((name) => !this._excludedTools?.(name))),
				this._shortcutOwners(),
			);
			ui.notify(message, "info");
			options?.preflightResult?.("handled");
			return;
		}
		if (command === "sidetask") {
			if (this.subagentHost === "print" || this.subagentHost === "json" || this.subagentHost === "worker")
				throw new Error("Manual /sidetask is unavailable in this host.");
			if (options?.streamingBehavior || options?.expandPromptTemplates === false || options?.source === "extension")
				throw new Error("Cannot queue or expand /sidetask. Submit it directly when idle.");
			const action = text.trim().slice("/sidetask".length).trim() || "status";
			if (options?.images?.length) throw new Error("Usage: /sidetask run <task> (text only)");
			if (
				/^run(?:\s|$)/u.test(action) ||
				(this.effectiveSubagentExecution.tasks.contextForking && /^fork(?:\s|$)/u.test(action))
			)
				return this._runManualSidetask(text.trim(), options);
			if (action !== "status") this._assertNoManualSidetask();
			if (
				!this._toolRegistry.has("sidetask") ||
				!this._baseToolDefinitions.has("sidetask") ||
				this.getToolDefinition("sidetask") !== this._baseToolDefinitions.get("sidetask")
			)
				throw new Error("Native sidetask is unavailable or disabled.");
			await this._executeRoleControl("sidetask", action);
			options?.preflightResult?.("handled");
			return;
		}
		if (command === "subagents") {
			if (options?.source === "extension") throw new Error("Extensions cannot invoke native /subagents commands.");
			if (
				options?.expandPromptTemplates === false ||
				this.subagentHost === "worker" ||
				this.subagentHost === "print" ||
				this.subagentHost === "json"
			) {
				throw new Error("Use /subagents mode in an interactive session.");
			}
			await this._executeSubagentModeCommand(text);
			options?.preflightResult?.("handled");
			return;
		}
		this._assertNoManualSidetask();
		if (this._isEmittingAgentSettled) {
			this._deferredSettledActions.push(async () => {
				this._assertOrdinaryInput(text);
				await this.prompt(text, options);
			});
			return;
		}
		const expandPromptTemplates = options?.expandPromptTemplates ?? true;
		const preflightResult = options?.preflightResult;
		if (expandPromptTemplates && goalCommand.test(text)) {
			const argument = text.slice(5).trim();
			if (argument === "off" || !argument) {
				if (argument === "off") this._goalController?.abort();
				const active = this._goalController && !this._goalController.signal.aborted;
				this._extensionUIContext?.notify(
					`Goal mode: ${active ? "on" : "off"}. Usage: /goal <prompt>, /goal @file, /goal off.`,
					"info",
				);
				preflightResult?.("handled");
				return;
			}
			if (!this.isIdle || this._promptPreflightCount || this._goalController)
				throw new Error("Start a goal when the session is idle.");
			this._requireGoalAnalyzer();
			const brief = readGoal(argument, this._cwd);
			const controller = new AbortController();
			this._goalController = controller;
			try {
				await this._submitPrompt(
					`Work toward the following goal. Finish when the requested result is verified and ready to hand to the user, not after the user has accepted it. Report what you completed and the evidence. If review asks for more work, take a concrete action that advances a requirement; change tactics if the last attempt did not help. Do not recheck unchanged evidence or repeat a status report as a substitute for progress. Independent goal review runs automatically when you stop.\n\n${brief}`,
					options,
					controller.signal,
				);
			} finally {
				if (this._goalController === controller) this._goalController = undefined;
			}
			return;
		}
		// Commands can run immediately, even during streaming, without submitting a model prompt.
		if (expandPromptTemplates && text.startsWith("/")) {
			if ((await this._tryExecuteSubagentCommand(text)) || (await this._tryExecuteExtensionCommand(text))) {
				// Command executed, no prompt to send
				preflightResult?.("handled");
				return;
			}
			// A reload can start during command lookup, before prompt preflight owns the input.
			this._assertRuntimeReady();
			this._assertOrdinaryInput(text);
		}

		await this._submitPrompt(text, options);
	}

	private async _submitPrompt(text: string, options?: PromptOptions, goalSignal?: AbortSignal): Promise<void> {
		this._assertNoManualSidetask();
		if (this._compactionAbortController !== undefined || this._branchSummaryAbortController !== undefined) {
			throw new Error(
				"Cannot submit a prompt while compaction is in progress. Wait for compaction to finish and retry.",
			);
		}

		// Reserve the context through async input hooks and auth checks so tree navigation cannot
		// start meanwhile (#9154). _startRun marks the run active synchronously, so there is no gap.
		this._assertOpen();
		this._customEditEpoch++;
		this._promptPreflightCount++;
		let trigger: BeforeAgentStartTrigger | undefined;
		try {
			trigger = await this._trackGoalInput(this._preparePrompt(text, options));
		} finally {
			if (--this._promptPreflightCount === 0) {
				this._preflightsDrained?.();
				this._preflightsDrained = undefined;
			}
		}
		options?.preflightSignal?.throwIfAborted();
		if (!trigger) return;
		if (goalSignal?.aborted) {
			options?.preflightResult?.("handled");
			return;
		}
		// Another prompt can win admission while auth or the preflight promise is pending.
		// Recheck synchronously before _startRun replaces the managed run ID and obligations.
		if (this._foreground && this._isAgentRunActive && trigger.messageType === "user") {
			return this._queuePreparedPrompt(trigger.prompt, trigger.images, options);
		}
		const goal = goalSignal && trigger.messageType === "user" ? { signal: goalSignal } : undefined;
		await this._startRun(
			trigger,
			() => options?.preflightResult?.("started"),
			goal,
			trigger.messageType === "user" && options?.source !== "extension",
			options?.expandPromptTemplates !== false && !options?.streamingBehavior,
			trigger.messageType === "user" && trigger.prompt === text && trigger.images === options?.images,
		);
	}

	private _trackGoalInput<T>(input: Promise<T>): Promise<T> {
		if (!this._goalController || !this.isStreaming) return input;
		this._goalInputs.add(input);
		return input.finally(() => this._goalInputs.delete(input));
	}

	/** Validate the selected model and provider authentication before starting a run. */
	private async _validatePromptTarget(): Promise<void> {
		if (!this.model) {
			throw new Error(formatNoModelSelectedMessage());
		}

		const hasConfiguredAuth =
			this._modelRuntime.hasConfiguredAuth(this.model.provider) ||
			(await this._modelRuntime.checkAuth(this.model.provider)) !== undefined;
		if (hasConfiguredAuth) return;
		if (this._modelRuntime.isUsingOAuth(this.model.provider)) {
			throw new Error(
				`Authentication failed for "${this.model.provider}". ` +
					`Credentials may have expired or network is unavailable. ` +
					`Run '/login ${this.model.provider}' to re-authenticate.`,
			);
		}
		throw new Error(formatNoApiKeyFoundMessage(this.model.provider));
	}

	/**
	 * Run input hooks, expand templates, queue while streaming, and validate model and auth.
	 * Returns the run trigger, or undefined when the prompt was handled or queued.
	 */
	private async _preparePrompt(text: string, options?: PromptOptions): Promise<BeforeAgentStartTrigger | undefined> {
		const expandPromptTemplates = options?.expandPromptTemplates ?? true;
		const preflightResult = options?.preflightResult;

		// Emit input event for extension interception (before skill/template expansion)
		const processedInput = await this._runInputHandlers(
			text,
			options?.images,
			options?.source ?? "interactive",
			this.isStreaming ? options?.streamingBehavior : undefined,
		);
		options?.preflightSignal?.throwIfAborted();
		if (!processedInput) {
			preflightResult?.("handled");
			return undefined;
		}
		const { text: currentText, images: currentImages } = processedInput;

		// Expand skill commands (/skill:name args) and prompt templates (/template args)
		const expandedText = this._expandSubmission(currentText, expandPromptTemplates);

		// If streaming, queue via steer() or followUp() based on option
		if (this.isStreaming) {
			await this._queuePreparedPrompt(expandedText, currentImages, options);
			return undefined;
		}

		await this._validatePromptTarget();
		return { messageType: "user", prompt: expandedText, images: currentImages };
	}

	private async _queuePreparedPrompt(
		text: string,
		images: ImageContent[] | undefined,
		options?: PromptOptions,
	): Promise<void> {
		if (!options?.streamingBehavior) {
			throw new Error(
				"Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.",
			);
		}
		if (options.streamingBehavior === "followUp") {
			await this._queueFollowUp(text, images);
		} else {
			await this._queueSteer(text, images);
		}
		options.preflightResult?.("queued");
	}

	private async _tryExecuteSubagentCommand(text: string): Promise<boolean> {
		const command = parseSubagentCommand(text);
		if (!command) return false;
		const { name, action } = command;
		const notify = (message: string, level: "info" | "warning" = "info") =>
			this._extensionUIContext?.notify(message, level);
		if (this._unloadedSubagents.has(name)) {
			notify(`${name} is disabled in /settings. Enable it there and run /reload.`, "warning");
			return true;
		}
		if (name !== "goalanalyzer" && !this._baseToolDefinitions.has(name) && name !== "implementationsubagent")
			return false;
		if (name === "goalanalyzer" ? !this.#goalAnalyzer : !this._toolRegistry.has(name)) {
			notify(`${name} is unavailable in this session's tool selection.`, "warning");
			return true;
		}
		if (name === "readsubagent" && /^rust(?:\s|$)/u.test(action)) {
			try {
				notify(await this.rustSymbols.command(action.slice(4).trim() || "status"));
			} catch (error) {
				if (!this._extensionRunner.hasUI()) throw error;
				notify(error instanceof Error ? error.message : String(error), "warning");
			}
			return true;
		}
		if (
			(name === "implementationsubagent" && action === "config") ||
			(name === "goalanalyzer" && action === "status")
		) {
			try {
				notify(describeSubagentProfile({ name, cwd: this._cwd, parentAgentDir: this._subagentAgentDir }));
			} catch (error) {
				if (!this._extensionRunner.hasUI()) throw error;
				notify(error instanceof Error ? error.message : String(error), "warning");
			}
			return true;
		}
		return this._executeRoleControl(name, action);
	}

	/** Local picker snapshot. Choosing one row consumes the snapshot, even on cancellation. */
	listRolePreferences(): readonly RolePreferenceChoice[] {
		this._assertRuntimeReady();
		const ui = this._extensionUIContext;
		if (!ui || !this._extensionRunner.hasUI() || ["worker", "print", "json"].includes(this.subagentHost)) return [];
		const owner = this._ownerEpoch;
		const session = this.sessionId;
		const edit = this._customEditEpoch;
		const registration = this._baseToolDefinitions;
		const generation = this.#customAgents;
		const available = (name: SubagentProfileName | "custom_agent") => {
			if (name === "goalanalyzer") return !!this.#goalAnalyzer;
			return (
				!this._baseToolsOverride &&
				this._isAllowedTool(name) &&
				!this._disabledSubagents.has(name) &&
				this._toolRegistry.has(name) &&
				registration.has(name) &&
				this.getToolDefinition(name) === registration.get(name) &&
				(name !== "sidetask" || this.effectiveSubagentExecution.tasks.sidetask)
			);
		};
		const check = (name: SubagentProfileName | "custom_agent", expected = edit) => {
			this._assertRuntimeReady();
			this._assertManualCommandIdle("settings");
			if (
				owner !== this._ownerEpoch ||
				session !== this.sessionId ||
				ui !== this._extensionUIContext ||
				!this._extensionRunner.hasUI() ||
				this._customEditEpoch !== expected ||
				registration !== this._baseToolDefinitions ||
				generation !== this.#customAgents ||
				!available(name)
			)
				throw new Error("Stale role selection. Reopen /settings.");
		};
		const choices: RolePreferenceChoice[] = [];
		for (const name of [...SUBAGENT_NAMES, "goalanalyzer", "sidetask"] as const) {
			if (!available(name)) continue;
			for (const action of ["model", "globalmodel", "thinking"] as const) {
				choices.push({
					kind: "native",
					name,
					action,
					choose: async () => {
						check(name);
						const current = ++this._customEditEpoch;
						await this._executeRoleControl(name, action, () => check(name, current));
					},
				});
			}
		}
		if (generation && available("custom_agent") && !this._agentsCommandConflict()) {
			const { summaries } = generation.list();
			for (const { id } of summaries) {
				const entry = generation.lookup(id);
				if (!entry) continue;
				for (const action of ["model", "thinking"] as const) {
					choices.push({
						kind: "custom",
						id,
						action,
						choose: async () => {
							if (generation.lookup(id) !== entry)
								throw new Error("Custom agent unavailable. Reopen /settings.");
							check("custom_agent");
							await this._editCustomRole({ setting: action, id }, generation, ui, undefined, (current) =>
								check("custom_agent", current),
							);
						},
					});
				}
			}
			if (generation.summaries !== summaries) throw new Error("Custom agent catalog changed. Reopen /settings.");
		}
		return choices;
	}

	private _agentsCommandConflict(): boolean {
		return (
			!!this._extensionRunner.getCommand("agents") || this.promptTemplates.some((item) => item.name === "agents")
		);
	}

	private async _editCustomRole(
		action: string | CustomAgentEdit,
		generation: CustomAgentGeneration,
		ui: ExtensionUIContext,
		preflightSignal?: AbortSignal,
		checkSelection?: (current: number) => void,
	): Promise<void> {
		const owner = this._ownerEpoch;
		const edit = ++this._customEditEpoch;
		this._customEditController ??= new AbortController();
		const signal = preflightSignal
			? AbortSignal.any([this._customEditController.signal, preflightSignal])
			: this._customEditController.signal;
		const checkSession = () => {
			this._assertRuntimeReady();
			signal.throwIfAborted();
			checkSelection?.(edit);
			if (
				generation !== this.#customAgents ||
				owner !== this._ownerEpoch ||
				edit !== this._customEditEpoch ||
				ui !== this._extensionUIContext ||
				this._agentsCommandConflict()
			)
				throw new Error("Stale /agents selection. Retry /agents.");
			this._assertManualCommandIdle("agents");
			const model = this.model;
			return model && { model, thinkingLevel: this.thinkingLevel };
		};
		await editCustomAgent(
			action,
			generation,
			this._subagentAgentDir,
			this._modelRuntime,
			ui,
			this._extensionMode,
			signal,
			checkSession,
		);
	}

	private async _executeRoleControl(
		name: SubagentProfileName,
		action: string,
		checkSelection?: () => void,
	): Promise<boolean> {
		const notify = (message: string, level: "info" | "warning" = "info") =>
			this._extensionUIContext?.notify(message, level);
		if (name === "sidetask" && action === "config") {
			const route = this.routedModel;
			notify(
				await describeSidetaskProfile({
					name,
					cwd: this._cwd,
					parentAgentDir: this._subagentAgentDir,
					parentModel: route?.model ?? this.model,
					parentThinking: route?.thinkingLevel ?? this.thinkingLevel,
				}),
			);
			return true;
		}
		const setting = /^(model|globalmodel|thinking)(?:\s|$)/u.exec(action)?.[1];
		if (setting) {
			// A newer slash edit also supersedes any pending settings picker.
			if (!checkSelection) this._customEditEpoch++;
			const runner = this._extensionRunner;
			const profile = { name, cwd: this._cwd, parentAgentDir: this._subagentAgentDir };
			const argument = action.slice(setting.length).trim();
			const ui = runner.hasUI() ? runner.getUIContext() : undefined;
			try {
				const message =
					setting === "thinking"
						? await configureSubagentThinking(
								profile,
								argument,
								ui && ((title, choices) => ui.select(title, choices)),
								checkSelection,
							)
						: await configureSubagentModel(
								profile,
								argument,
								setting === "globalmodel" ? "global" : "project",
								ui && ((title, choices) => showSubagentModelPicker(title, choices, ui, this._extensionMode)),
								checkSelection,
							);
				if (message) notify(message);
			} catch (error) {
				if (checkSelection || !runner.hasUI()) throw error;
				notify(error instanceof Error ? error.message : String(error), "warning");
			}
			return true;
		}
		if (name === "goalanalyzer") {
			notify(`Usage: /${name} ${subagentArgumentHint(name)}`, "warning");
			return true;
		}
		const active = this.getActiveToolNames();
		const enabled = active.includes(name);
		switch (action) {
			case "on":
			case "off":
			case "toggle": {
				const enable = action === "on" || (action === "toggle" && !enabled);
				if (name !== "sidetask") {
					if (enable) this._disabledSubagents.delete(name);
					else this._disabledSubagents.add(name);
				}
				if (name === "implementationsubagent") {
					const id = this.sessionManager.appendCustomEntry(IMPLEMENTATION_MODE_ENTRY, { enabled: enable });
					const entry = this.sessionManager.getEntry(id);
					if (entry) this._emit({ type: "entry_appended", entry });
				}
				this.setActiveToolsByName(enable ? [...active, name] : active.filter((tool) => tool !== name));
				break;
			}
			case "status":
				break;
			default:
				if (name === "sidetask")
					throw new Error("Usage: /sidetask [on|off|toggle|status|model|globalmodel|thinking|config|run <task>]");
				notify(`Usage: /${name} ${subagentArgumentHint(name)}`, "warning");
				return true;
		}
		const busy = name === "sidetask" && this.isManualSidetaskRunning ? " (manual task running)" : "";
		notify(`${name}: ${this.getActiveToolNames().includes(name) ? "on" : "off"}${busy}`);
		return true;
	}

	private _shortcutOwners(): Set<string> {
		const names = [
			...this._extensionRunner.getRegisteredCommands().flatMap(({ name, invocationName }) => [name, invocationName]),
			...this.promptTemplates.map(({ name }) => name),
			...this._resourceLoader.getSkills().skills.map(({ name }) => `skill:${name}`),
		];
		for (const name of ["session-wrap", "learning"]) {
			if (this.#customAgents?.claimsShortcut(name) || this._extensionRunner.getCommand(name)) names.push(name);
		}
		return new Set(names.map((name) => name.replace(/^\//, "").toLowerCase()));
	}

	/** @internal Completion metadata only; never expose catalog entries to clients. */
	getCustomAgentShortcuts(): { name: string; id: string; description: string }[] {
		const generation = this.#customAgents;
		if (!this._shortcutResourcesReady || !generation?.hasShortcutClaims) return [];
		return Array.from(generation.shortcuts(this._shortcutOwners()).bindings, ([name, entry]) => ({
			name,
			id: entry.id,
			description: entry.definition.description.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " "),
		}));
	}

	/** @internal Keep the legacy extension route, including its normal queue checks. */
	classifySubagentCommand(text: string): "subagents" | "sidetask" | "tasks" | "agents" | "workflow" | undefined {
		if (isPrivateInput(text)) return "workflow";
		const effective = this.effectiveSubagentExecution;
		if (effective.mode === "managed" && effective.tasks.customAgents !== "off" && agentsCommand.test(text))
			return "agents";
		if (
			effective.mode === "managed" &&
			(effective.tasks.backgroundExecution || this.isManualWorkflowRunning) &&
			/^\s*\/tasks(?:\s|$)/u.test(text)
		)
			return "tasks";
		if (effective.mode === "managed" && effective.tasks.sidetask && /^\s*\/sidetask(?:\s|$)/u.test(text))
			return "sidetask";
		if (
			/^\/subagents(?:\s|$)/u.test(text) &&
			(effective.mode === "managed" || !this._extensionRunner.getCommand("subagents"))
		)
			return "subagents";
		if (effective.mode === "managed" && effective.tasks.customAgents !== "off") {
			const name = shortcutCommand.exec(text)?.[1];
			const workflow = isWorkflow(name);
			if (name && (workflow || this.#customAgents?.claimsShortcut(name))) {
				// Reservation is conservative; only yield to commands the current input can actually invoke.
				if (name === "debug" || BUILTIN_SLASH_COMMANDS.some((item) => item.name === name)) return;
				if (
					text.split(" ", 1)[0] === `/${name}` &&
					(this._extensionRunner.getCommand(name) || this.promptTemplates.some((item) => item.name === name))
				)
					return;
				return workflow ? "workflow" : "agents";
			}
		}
		return undefined;
	}

	private _assertNoManualSidetask(): void {
		if (this._manualSidetask)
			throw new Error(
				`Session busy with /${this.#manualWorkflow ?? (this.#manualCustom ? "agents" : "sidetask")}. Wait for cleanup or abort.`,
			);
	}

	private _assertOrdinaryInput(text: string): void {
		if (/^\s*\/goalanalyzer(?:\s|$)/u.test(text))
			throw new Error('Subagent command "/goalanalyzer" cannot be queued or expanded. Use prompt() instead.');
		const command = this.classifySubagentCommand(text);
		if (command === "tasks") throw new Error("Cannot queue or expand /tasks. Use the interactive UI or task APIs.");
		if (command) throw new Error(`Cannot queue or expand /${command}. Use prompt() directly instead.`);
		// A TUI-only command may have no handler in this host. Never send a rejected claim as dialogue.
		const name = shortcutCommand.exec(text)?.[1];
		if (
			name &&
			(this.#customAgents?.claimsShortcut(name) || (this.#customAgents && isWorkflow(name))) &&
			!(text.split(" ", 1)[0] === `/${name}` && this.promptTemplates.some((item) => item.name === name))
		)
			throw new Error("Custom agent shortcut unavailable. Retry /agents.");
	}

	private _expandSubmission(text: string, expand: boolean): string {
		this._assertOrdinaryInput(text);
		if (!expand) return text;
		const skill = this._expandSkillCommand(text);
		this._assertOrdinaryInput(skill);
		const expanded = expandPromptTemplate(skill, [...this.promptTemplates]);
		this._assertOrdinaryInput(expanded);
		return expanded;
	}

	private _assertManualCommandIdle(command: string, settlingRun?: string, owner?: AbortController): void {
		if (
			this.isCompacting ||
			(settlingRun
				? this.#wrapCandidate !== settlingRun
				: owner
					? this._isAgentRunActive || this._manualSidetask !== owner
					: !this.isIdle) ||
			this._promptPreflightCount ||
			this._queueInputsInFlight ||
			this._goalController ||
			this._isEmittingAgentSettled ||
			this._taskManager?.busy ||
			this.pendingMessageCount ||
			this.isBashRunning
		)
			throw new Error(`Session busy. Submit /${command} when idle.`);
	}

	private _assertManualUsage(name: string): void {
		if (
			this.sessionManager.isPersisted() &&
			!this.sessionManager
				.getEntries()
				.some((e) => e.type === "message" && (e.message.role === "user" || e.message.role === "assistant"))
		)
			throw new Error(`Send a conversation message first so ${name} usage can be saved, or use --no-session.`);
	}

	async #wrapVerifiedRun(runId: string, delivered: ReadonlySet<string>): Promise<void> {
		const ui = this._extensionUIContext;
		if (!ui?.notify || this._agentRunAbortRequested || this._shutdownDrain) return;
		const current = () =>
			this._isAgentRunActive &&
			this._foreground?.currentRunId === runId &&
			this.#wrapCandidate === runId &&
			!this._agentRunAbortRequested &&
			!this._shutdownDrain &&
			this._reloadState === "ready" &&
			this._extensionUIContext === ui &&
			!this.agent.hasQueuedMessages() &&
			!this._pendingNextTurnMessages.length;
		try {
			if (!current()) throw new Error("Run changed");
			const slug = `tasks-${createHash("sha256").update(runId).digest("hex").slice(0, 16)}`;
			if (this.effectiveSubagentExecution.tasks.nativeWrap) {
				await this._runManualWorkflow("session-wrap", undefined, { slug, delivered, current }, runId);
				return;
			}
			await this._runManualWorkflow(
				"session-wrap",
				undefined,
				(lookup) => {
					const receipts = this._manualWrapReceipts(delivered);
					const { runSessionWrap } = loadWorkflows();
					const retro = lookup("retro");
					const handoff = lookup("handoff");
					if (!retro || !handoff) throw new Error("Missing wrap shortcuts");
					const canPublish = () => {
						this._assertManualCommandIdle("session-wrap", runId);
						const owners = this._shortcutOwners();
						const aliases = this.#customAgents?.shortcuts(owners).bindings;
						return (
							current() &&
							!owners.has("session-wrap") &&
							this._customNativeCallable().includes("custom_agent") &&
							aliases?.get("retro")?.id === retro &&
							aliases.get("handoff")?.id === handoff
						);
					};
					return (runBatch, signal) =>
						runSessionWrap({ slug, receipts, cwd: this._cwd, signal, lookup, runBatch, canPublish });
				},
				runId,
			);
		} catch {
			if (this._agentRunAbortRequested || this._shutdownDrain) return;
			try {
				await ui.notify(
					this.effectiveSubagentExecution.tasks.nativeWrap
						? "Automatic /session-wrap skipped. Check project trust, command conflicts and physical model; retry when idle."
						: "Automatic wrap skipped. Check /agents for retro and handoff and confirm /session-wrap is available before retrying when idle.",
					"warning",
				);
			} catch {
				// A broken notification channel must not prevent parent settlement.
			}
		}
	}

	private _manualWrapReceipts(delivered?: ReadonlySet<string>): string[] {
		const tasks = this._taskManager?.list() ?? [];
		if (tasks.some((task) => task.detached && task.required && !task.acknowledged))
			throw new Error("Required task delivery outstanding. Resolve it before /session-wrap.");
		if (tasks.some((task) => task.reportLost && !task.artifactsInspected))
			throw new Error("Inspect failed implementation artifacts before /session-wrap.");
		// Keep only retained wrap IDs. A previous close-out is not evidence of new work.
		this.#wrapTasks = new Set(tasks.filter(({ id }) => this.#wrapTasks.has(id)).map(({ id }) => id));
		const eligible = tasks.filter(
			({ id, endedAt }) => endedAt !== undefined && !this.#wrapTasks.has(id) && (!delivered || delivered.has(id)),
		);
		if (delivered && eligible.length !== delivered.size) throw new Error("Not all required receipts are available.");
		return eligible
			.sort((a, b) => b.sequence - a.sequence)
			.slice(0, 32)
			.map(({ role, state, required, detached, acknowledged }) => {
				const delivery = detached ? (acknowledged ? "acknowledged" : "unacknowledged") : "not applicable";
				return `role=${role}; state=${state}; required=${required}; delivery=${delivery}`;
			});
	}

	async #runLearningControl(text: string, options: PromptOptions | undefined, ui: ExtensionUIContext) {
		const admitted = () => this._manualCommandContext("learning", options).ui === ui;
		// A later show or correction during preflight must not redirect an earlier accept.
		const reviews = text.startsWith("/learning accept ") ? new Map(this.#lessonReviews) : undefined;
		const publish = async (host: LearningCommandHost) => {
			const result = runLearningCommand(text, { ...host, reviews });
			if (result.ok && text === "/learning revoke") {
				this.#lessonReviews.clear();
				this.#forgetLearning();
			}
			if (!host.current()) throw new Error("Private command no longer current.");
			await ui.notify(result.message, result.ok ? "info" : "warning");
			if (result.review && host.current()) rememberLessonReview(this.#lessonReviews, result);
		};
		const disclose = text === "/learning disclose";
		if (!disclose && text !== "/learning silence" && text !== "/learning revoke")
			return this.#withLearningHost(admitted, publish, options?.preflightSignal);

		this.#disclosureController?.abort();
		const store = new LessonStore(this._subagentAgentDir, this._cwd);
		let project: ReturnType<LessonStore["readAuthority"]>;
		try {
			project = disclose ? store.read() : store.readAuthority();
		} catch {
			// Leave storage diagnostics and withdrawal handling to the local command.
			return this.#withLearningHost(admitted, publish, options?.preflightSignal, store);
		}
		const grant = project.grantId;
		if (grant) AgentSession.#pendingDisclosures.get(grant)?.abort();
		if (!disclose || !grant) return this.#withLearningHost(admitted, publish, options?.preflightSignal, store);

		const controller = new AbortController();
		this.#disclosureController = controller;
		AgentSession.#pendingDisclosures.set(grant, controller);
		const signal = options?.preflightSignal
			? AbortSignal.any([controller.signal, options.preflightSignal])
			: controller.signal;
		try {
			const model = this.model;
			const runtime = this.modelRuntime;
			const provider = model && runtime.getProvider(model.provider);
			const snapshot = model && structuredClone(model);
			const context = this._resourceLoader.isContextEnabled?.() === true;
			await this.#withLearningHost(
				admitted,
				async (host) => {
					const eligible = () =>
						host.saved &&
						host.recallLessons === true &&
						host.authorized() &&
						store.trusted() &&
						context &&
						this._resourceLoader.isContextEnabled?.() === true &&
						!!model &&
						this.model === model &&
						isDeepStrictEqual(model, snapshot) &&
						runtime === this.modelRuntime &&
						!!provider &&
						runtime.getProvider(model.provider) === provider;
					const permitted = () => {
						if (!eligible()) return false;
						const now = store.read();
						return (
							now.grantId === grant &&
							now.consentRevision === project.consentRevision &&
							isDeepStrictEqual(now.disclosure, project.disclosure)
						);
					};
					if (!model || !permitted()) return publish(host);
					// Display labels do not authorize destinations. Keep tagged and namespaced IDs intact.
					const name = `${model.provider}/${model.id}`;
					const label =
						/^[a-zA-Z0-9][a-zA-Z0-9._:/-]{1,191}$/.test(name) && !name.includes("://")
							? name
							: "selected physical model";
					const binding = await runtime.learningDisclosure(model, undefined, signal);
					if (!binding || !permitted()) return publish(host);
					const savedRecall = async () => {
						const saved = await this.settingsManager.preflightSubagentExecution();
						return saved.mode === "managed" && saved.tasks.recallLessons;
					};
					if (!(await savedRecall()) || !permitted()) return publish(host);
					const verified = await runtime.learningDisclosure(model, binding.salt, signal);
					if (!isDeepStrictEqual(binding, verified) || !(await savedRecall()) || !permitted())
						return publish(host);
					return publish({
						...host,
						authorized: eligible,
						disclosure: {
							binding,
							grant,
							previous: project.disclosure?.salt,
							consentRevision: project.consentRevision,
							label,
						},
					});
				},
				signal,
				store,
			);
		} catch {
			throw new Error("Private disclosure unavailable. Check /learning status and retry with a verified account.");
		} finally {
			if (AgentSession.#pendingDisclosures.get(grant) === controller) AgentSession.#pendingDisclosures.delete(grant);
			if (this.#disclosureController === controller) this.#disclosureController = undefined;
		}
	}

	async #withLearningHost<T>(
		admitted: () => boolean,
		run: (host: LearningCommandHost, preferences?: SubagentExecutionSnapshot) => T,
		signal?: AbortSignal,
		pinnedStore?: LessonStore,
	): Promise<T> {
		const manager = this._taskManager;
		const owner = this._ownerEpoch;
		const ui = this._extensionUIContext;
		const cwd = this._cwd;
		const effective = this.effectiveSubagentExecution;
		const saved = this.sessionManager.isPersisted();
		// abort() invalidates outstanding local changes, including RPC requests without a preflight signal.
		const edit = this._customEditEpoch;
		const current = () => {
			this._assertRuntimeReady();
			return (
				edit === this._customEditEpoch &&
				!signal?.aborted &&
				!!manager &&
				manager === this._taskManager &&
				manager.owner.sessionId === this.sessionId &&
				owner === this._ownerEpoch &&
				cwd === this._cwd &&
				ui === this._extensionUIContext &&
				effective === this.effectiveSubagentExecution &&
				saved === this.sessionManager.isPersisted() &&
				admitted()
			);
		};
		const stale = "Private command unavailable. Retry in the current idle session.";
		if (!current()) throw new Error(stale);
		const store = pinnedStore ?? new LessonStore(this._subagentAgentDir, cwd);
		const trust = this.settingsManager.projectTrustSignal;
		const request = this.#authorizeCustomAgentProject;
		const project =
			request && loadCustomGeneration().authorize(cwd, request, () => this.settingsManager.isProjectTrusted());
		const unsubscribe = project?.subscribe?.();
		try {
			// Failed or disabled saved settings cannot enable new learning. Local review and withdrawal remain available.
			const preferences = await this.settingsManager.preflightSubagentExecution().catch(() => undefined);
			const tasks = preferences?.mode === "managed" ? preferences.tasks : undefined;
			if (!current()) throw new Error(stale);
			return await run(
				{
					store,
					saved,
					captureLessons: effective.tasks.captureLessons && tasks?.captureLessons,
					recallLessons: effective.tasks.recallLessons && tasks?.recallLessons,
					current,
					authorized: () => !!project?.current() && !trust.aborted && current(),
					last: this.#learning?.grantId ? this.getLastLearningSummary()?.match : undefined,
					lastGrant: this.#learning?.grantId,
				},
				preferences,
			);
		} finally {
			unsubscribe?.();
		}
	}

	private _manualCommandContext(name: string, options?: PromptOptions, settlingRun?: string) {
		if (options?.streamingBehavior || options?.expandPromptTemplates === false || options?.source === "extension")
			throw new Error(`Cannot queue or expand /${name}. Submit it directly when idle.`);
		if (options?.images?.length) throw new Error(`/${name} accepts text only.`);
		if (name === "session-wrap") {
			const { mode, tasks } = this.effectiveSubagentExecution;
			if (mode !== "managed" || (!tasks.nativeWrap && tasks.customAgents === "off"))
				throw new Error("Custom /session-wrap is disabled.");
		}
		if (name === "learning" && this.effectiveSubagentExecution.mode !== "managed")
			throw new Error("Manual /learning requires managed mode.");
		this._assertNoManualSidetask();
		this._assertManualCommandIdle(name, settlingRun);
		const ui = this._extensionUIContext;
		if (!this.supportsDetachedSubagents || this._baseToolsOverride || !ui?.notify)
			throw new Error(`Manual /${name} unavailable in this host.`);
		if (!this._shortcutResourcesReady) throw new Error("Wait for command discovery before using workflows.");
		const owners = this._shortcutOwners();
		if (owners.has(name)) throw new Error(`/${name} conflicts with an existing command.`);
		return { ui, owners };
	}

	private async _runManualWorkflow(
		name: string,
		options: PromptOptions | undefined,
		plan:
			| { slug: string; notes?: string; delivered?: ReadonlySet<string>; current?: () => boolean }
			| ((
					lookup: (key: string) => string | undefined,
			  ) => (
					batch: WorkflowBatch,
					signal: AbortSignal,
					canPublish: () => boolean,
			  ) => Promise<{ ok: boolean; text: string }>),
		settlingRun?: string,
	): Promise<void> {
		const { ui, owners } = this._manualCommandContext(name, options, settlingRun);
		const generation = this.#customAgents;
		const issuer = this.#customIssuer;
		this._assertManualUsage(name);
		const model = this.model;
		if (!model) throw new Error(formatNoModelSelectedMessage());
		const controller = new AbortController();
		const signal = options?.preflightSignal
			? AbortSignal.any([controller.signal, options.preflightSignal])
			: controller.signal;
		const run = (execute: () => Promise<{ ok: boolean; text: string }>) =>
			this._executeManualWorkflow(name, options, settlingRun, controller, signal, ui, execute);
		if (typeof plan !== "function") {
			const receipts = this._manualWrapReceipts(plan.delivered);
			const cwd = this._cwd;
			const session = this.sessionId;
			const manager = this._taskManager;
			const trust = this.settingsManager.projectTrustSignal;
			const project =
				this.#authorizeCustomAgentProject &&
				loadCustomGeneration().authorize(cwd, this.#authorizeCustomAgentProject, () =>
					this.settingsManager.isProjectTrusted(),
				);
			if (!project?.current() || trust.aborted) throw new Error("Native /session-wrap requires project trust.");
			const runtime = this._modelRuntime;
			const { provider, id, api, baseUrl } = model;
			const physical = runtime.getPhysicalModel(provider, id);
			const destination = runtime.getProvider(provider);
			const matches = (candidate: typeof physical) =>
				candidate?.provider === provider &&
				candidate.id === id &&
				candidate.api === api &&
				candidate.baseUrl === baseUrl;
			if (isVirtualModel(model) || !physical || !matches(physical) || !destination)
				throw new Error("Select a physical model before native /session-wrap.");
			return run(async () => {
				const bounded = AbortSignal.any([signal, project.signal, trust, AbortSignal.timeout(90_000)]);
				const current = () => {
					this._assertManualCommandIdle(name, settlingRun, controller);
					this._manualWrapReceipts(plan.delivered);
					return (
						project.current() &&
						!bounded.aborted &&
						!this._shutdownDrain &&
						this._reloadState === "ready" &&
						this._manualSidetask === controller &&
						this._extensionUIContext === ui &&
						this._cwd === cwd &&
						this.sessionId === session &&
						this._taskManager === manager &&
						this._shortcutResourcesReady &&
						!this._shortcutOwners().has(name) &&
						!this.agent.hasQueuedMessages() &&
						!this._pendingNextTurnMessages.length &&
						(plan.current?.() ?? true) &&
						this.model === model &&
						matches(model) &&
						matches(physical) &&
						matches(runtime.getPhysicalModel(provider, id)) &&
						runtime.getProvider(provider) === destination
					);
				};
				let unsubscribe: (() => void) | undefined;
				let reason =
					"Use a lowercase hyphenated slug and supply up to 12000 characters of notes or completed task receipts. Check destination paths.";
				try {
					unsubscribe = project.subscribe?.();
					return await loadWorkflows().runNativeWrap({
						cwd,
						slug: plan.slug,
						notes: plan.notes,
						receipts: plan.notes ? undefined : receipts,
						signal: bounded,
						canPublish: current,
						reflect: async (context) => {
							reason = "Check provider access, selected physical model and command ownership before retrying.";
							let dispatched = false;
							// Use completeSimple's stream directly so auth cannot silently change the destination.
							const stream = runtime.streamSimple(
								physical,
								context,
								{
									signal: bounded,
									timeoutMs: 90_000,
									maxRetries: 0,
									maxTokens: Math.min(2048, physical.maxTokens),
								},
								undefined,
								(prepared, route) => {
									if (!current() || route !== destination || !matches(prepared))
										throw new Error("Route changed");
									dispatched = true;
								},
							);
							const response = await stream.result();
							if (!dispatched) throw new Error("Dispatch refused");
							reason = "Check provider output and retry with shorter notes when idle.";
							this._appendUsage({ kind: "session-wrap", provider, model: id, usage: response.usage });
							if (response.stopReason !== "stop" || response.content.some((block) => block.type === "toolCall"))
								throw new Error("Incomplete reflection");
							return response.content
								.filter((block) => block.type === "text")
								.map((block) => block.text)
								.join("");
						},
					});
				} catch {
					if (bounded.aborted || !project.current())
						reason = "Cancelled or timed out. Check project trust before retrying.";
					return { ok: false, text: `/session-wrap: ${reason}` };
				} finally {
					unsubscribe?.();
				}
			});
		}
		if (!generation || !issuer) throw new Error(`Manual /${name} unavailable in this host.`);
		const registered = this._taskTools;
		const tools = registered ?? this._createTaskTools();
		const native = this._customNativeCallable().filter((tool) => !this._excludedTools?.(tool));
		if (!tools || !native.includes("custom_agent")) throw new Error("Native custom_agent unavailable.");
		const { bindings } = generation.shortcuts(owners);
		const aliases = new Map<string, string>();
		const execute = plan((key) => {
			if (key.includes(":")) return generation.lookup(key)?.id;
			const entry = bindings.get(key);
			if (!entry || generation.lookup(entry.id) !== entry) return;
			aliases.set(entry.id, key);
			return entry.id;
		});
		const route = { model, thinkingLevel: this.thinkingLevel };
		const authorities: (() => boolean)[] = [];
		const issue: ManualIssueFactory = (id, assignment) => {
			const assistant = manualAssistant(model, {
				type: "toolCall",
				id,
				name: "custom_agent",
				arguments: { ...assignment },
			});
			const alias = aliases.get(assignment.agent);
			const lookup = issuer.manual(assistant, id, assignment, route, native, () => {
				if (
					signal.aborted ||
					this._manualSidetask !== controller ||
					this._extensionUIContext !== ui ||
					this._taskTools !== registered ||
					generation !== this.#customAgents ||
					!this._shortcutResourcesReady ||
					!this._customNativeCallable().includes("custom_agent")
				)
					return false;
				const current = this._shortcutOwners();
				return (
					!current.has(name) &&
					(!alias || generation.shortcuts(current).bindings.get(alias) === bindings.get(alias))
				);
			});
			const authority = lookup(assistant, id);
			if (!authority) throw new Error("Manual custom agent authorization unavailable.");
			authorities.push(authority.active);
			return { assistant, issue: authority };
		};
		return run(() => {
			const batch: WorkflowBatch = (jobs) =>
				tools.runManualGroup(jobs, signal, issue, (status) => {
					if (name === "session-wrap") this.#wrapTasks.add(status.id);
					const calls = status.progress?.calls;
					const detail = calls === undefined ? "" : ` — ${calls} calls`;
					ui.notify(`/${name} [${status.id}] ${status.state}${detail}`, "info");
				});
			// One role can finish before a sibling drains. Recheck even the finished role before publishing.
			return execute(
				batch,
				signal,
				() => !this._shutdownDrain && !this._taskManager?.busy && authorities.every((active) => active()),
			);
		});
	}

	private async _executeManualWorkflow(
		name: string,
		options: PromptOptions | undefined,
		settlingRun: string | undefined,
		controller: AbortController,
		signal: AbortSignal,
		ui: ExtensionUIContext,
		execute: () => Promise<{ ok: boolean; text: string }>,
	): Promise<void> {
		// A project authorizer may have re-entered the session during admission.
		this._assertNoManualSidetask();
		this._assertManualCommandIdle(name, settlingRun);
		this._customEditEpoch++;
		this._manualSidetask = controller;
		this.#manualWorkflow = name;
		let started = false;
		try {
			signal.throwIfAborted();
			if (!settlingRun) {
				this.#forgetLearning();
				this._foreground?.startRun(false);
			}
			if (options?.source === "rpc" && options.preflightResult) {
				options.preflightResult("started");
				started = true;
			}
			const result = await execute();
			const text = result.text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => (ch === "\n" ? ch : " "));
			await ui.notify(text, result.ok ? "info" : "error");
			signal.throwIfAborted();
			if (!started) options?.preflightResult?.("handled");
		} finally {
			this.#manualWorkflow = undefined;
			this._manualSidetask = undefined;
			if (started) this._emit({ type: "agent_settled", aborted: signal.aborted }, true);
			this._resolveIdleWaitIfIdle();
		}
	}

	private async _runManualSidetask(text: string, options?: PromptOptions): Promise<void> {
		this._assertNoManualSidetask();
		const fork = /^\/sidetask\s+fork(?:\s|$)/u.test(text);
		const task = /^\/sidetask\s+(?:run|fork)\s+(.+)$/su.exec(text)?.[1]?.trim();
		if (!task) throw new Error(`Usage: /sidetask ${fork ? "fork" : "run"} <task> (text only)`);
		return this._runManualResearch(task, fork ? "fork" : "explicit", options);
	}

	private async _runManualResearch(
		task: string,
		contextMode: "explicit" | "selected" | "fork",
		options?: PromptOptions,
		agent?: string,
	): Promise<void> {
		this._assertNoManualSidetask();
		this._assertManualCommandIdle(agent ? "agents" : "sidetask");
		const taskTools = this._taskTools;
		if (agent && this.effectiveSubagentExecution.tasks.backgroundExecution && !taskTools)
			throw new Error("Background task controls unavailable.");
		const name = agent ? "custom_agent" : "sidetask";
		const label = agent ? "Custom agent" : "Sidetask";
		const inherited = contextMode !== "explicit";
		const issued = inherited ? this.getIssuedContext() : undefined;
		if (inherited && !issued) {
			if (!agent) throw new Error("No eligible issuing request for fork. Use /sidetask run instead.");
			throw new Error("No eligible issuing request. Use /agents run with explicit context instead.");
		}
		this._customEditEpoch++;
		const controller = new AbortController();
		this._manualSidetask = controller;
		const ui = this._extensionUIContext;
		let rpcStarted = false;
		let signal = options?.preflightSignal
			? AbortSignal.any([controller.signal, options.preflightSignal])
			: controller.signal;
		try {
			this._assertManualUsage(name);
			const tools = this._getCallableTools();
			const native = this._baseToolDefinitions.get(name);
			if (!native || this.getToolDefinition(name) !== native || !tools.some((t) => t.name === name))
				throw new Error(`Native ${name} is unavailable or disabled.`);
			if (typeof ui?.notify !== "function")
				throw new Error(`Manual ${name} requires a UI notification channel for results.`);
			const model = this.model;
			if (!model) throw new Error(formatNoModelSelectedMessage());
			const id = crypto.randomUUID();
			const warning = `${contextMode === "selected" ? "Selected" : "Fork"} cutoff: last eligible parent request, excluding its answer. Copied text may contain sensitive data and costs input tokens.`;
			const assignment = agent ? { agent, task, ...(inherited && { contextMode }) } : undefined;
			const call: ToolCall = {
				type: "toolCall",
				id,
				name,
				arguments: assignment ? { ...assignment } : { task, contextMode },
			};
			const grant = agent && !taskTools ? this.#bindProjectCall(call, agent, signal) : undefined;
			if (grant) signal = grant.signal;
			const assistantMessage = manualAssistant(model, call);
			if (issued) this._manualFork = { issued, assistant: assignment || !taskTools ? assistantMessage : undefined };
			if (assignment) {
				if (!this.#customIssuer || this._baseToolsOverride) throw new Error("Native custom_agent unavailable.");
				const lookup = this.#customIssuer.manual(
					assistantMessage,
					id,
					assignment,
					{ model, thinkingLevel: this.thinkingLevel },
					this._customNativeCallable().filter((tool) => !this._excludedTools?.(tool)),
					() =>
						!signal.aborted &&
						this._manualSidetask === controller &&
						this._extensionUIContext === ui &&
						this._taskTools === taskTools &&
						this.getToolDefinition(name) === native &&
						this._customNativeCallable().includes(name),
				);
				this.#manualCustom = { assistant: assistantMessage, lookup };
			}
			if (taskTools) {
				const ticket = assignment
					? taskTools.reserveManualCustom(assistantMessage, id, signal)
					: taskTools.reserveManualSidetask(task, id, signal, contextMode === "fork" ? "fork" : "explicit");
				try {
					signal.throwIfAborted();
					if (issued) await ui.notify(warning, "info");
					signal.throwIfAborted();
					if (options?.manualTaskReceipt) await options.manualTaskReceipt(ticket.id);
					else {
						await ui.notify(`Optional ${agent ?? "sidetask"} reserved: ${ticket.id}`, "info");
						await options?.preflightResult?.("handled");
					}
					signal.throwIfAborted();
					ticket.commit();
				} catch (error) {
					ticket.rollback();
					throw error;
				}
				return;
			}
			if (issued) {
				await ui.notify(warning, "info");
				signal.throwIfAborted();
			}
			this.#forgetLearning();
			this._foreground?.startRun(false);
			// RPC waits only for foreground ownership, not hooks or the worker's execution deadline.
			if (options?.source === "rpc" && options.preflightResult) {
				options.preflightResult("started");
				rpcStarted = true;
			}
			const outcome = await runToolCall(call, {
				tools,
				assistantMessage,
				context: { messages: [], tools },
				signal,
				beforeToolCall: (context) => this._beforeToolCall(context, assignment ? signal : undefined),
				afterToolCall: (context) => this._afterToolCall(context),
			});
			if (grant && !grant.current()) throw new Error("Custom agent unavailable.");
			signal.throwIfAborted();
			const report = contentText(outcome.result.content, "\n");
			if (outcome.isError) throw new Error(report || `${label} failed`);
			if (!report.trim()) throw new Error(`${label} returned no visible report.`);
			ui.notify(report, "info");
			if (!rpcStarted) options?.preflightResult?.("handled");
		} catch (error) {
			if (rpcStarted)
				ui?.notify(
					signal.aborted
						? `${label} cancelled.`
						: `${label} failed: ${error instanceof Error ? error.message : String(error)}`,
					"error",
				);
			throw error;
		} finally {
			this._manualFork = undefined;
			this.#manualCustom = undefined;
			this._manualSidetask = undefined;
			if (rpcStarted) this._emit({ type: "agent_settled", aborted: signal.aborted }, true);
			this._resolveIdleWaitIfIdle();
		}
	}

	/** @internal Read verified preferences or save a single control without changing this generation. */
	async subagentExecutionStatus(change?: SubagentExecutionChange) {
		if (this.subagentHost === "worker") throw new Error("Subagent preferences belong to the parent session.");
		const effective = this.effectiveSubagentExecution;
		let saved: SubagentExecutionSnapshot;
		if (change === undefined) {
			saved = await this.settingsManager.preflightSubagentExecution();
		} else {
			if (this._taskManager?.busy)
				throw new Error(
					"Subagents busy. Wait for completion or cancel and wait for cleanup before changing settings.",
				);
			const gate = this.beginOwnerTransition("settings");
			try {
				saved = await this.settingsManager.saveSubagentExecution(subagentExecutionPatch(change));
			} finally {
				gate?.release();
			}
		}
		const showCustom =
			(effective.mode === "managed" && effective.tasks.customAgents !== "off") ||
			(saved.mode === "managed" && saved.tasks.customAgents !== "off");
		const showWrap = effective.tasks.wrapAfterVerifiedTasks || saved.tasks.wrapAfterVerifiedTasks;
		const flags = [
			"nativeWrap",
			"observeLearning",
			"reflectAfterRecheck",
			"captureLessons",
			"recallLessons",
		] as const;
		const showFlags = flags.some((key) => effective.tasks[key] !== undefined || saved.tasks[key] !== undefined);
		const describe = ({ mode, tasks }: SubagentExecutionSnapshot) => {
			if (mode === "legacy") return "legacy";
			const details = [
				`limit ${tasks.maxConcurrentTasks}`,
				`sidetask ${tasks.sidetask ? "on" : "off"}`,
				`background ${tasks.backgroundExecution ? "on" : "off"}`,
			];
			if (tasks.contextForking) details.push("context forking on");
			if (showCustom) details.push(`custom agents ${tasks.customAgents}`);
			if (showWrap) details.push(`automatic wrap ${tasks.wrapAfterVerifiedTasks ? "on" : "off"}`);
			if (showFlags || showCustom || showWrap) {
				const route = tasks.nativeWrap ? "native" : tasks.customAgents !== "off" ? "custom" : "off";
				details.push(`wrap route ${route}`);
			}
			if (showFlags) {
				for (const key of flags) details.push(`${key} ${tasks[key] ? "on" : "off"}`);
			}
			return `managed (${details.join(", ")})`;
		};
		const effectiveDescription = describe(effective);
		const savedDescription = describe(saved);
		const reloadRequired = effectiveDescription !== savedDescription;
		const reload = reloadRequired ? "Run /reload or restart to apply." : "No /reload required.";
		const collision = this._extensionRunner.getCommand("subagents")
			? " /subagents conflicts with an extension. Use /settings."
			: "";
		return {
			mode: saved.mode,
			...subagentFeatureFlags(saved.tasks),
			effectiveMode: effective.mode,
			effectiveFlags: subagentFeatureFlags(effective.tasks),
			reloadRequired,
			customAgents: effective.mode === "managed" ? saved.tasks.customAgents : undefined,
			sidetask: effective.mode === "managed" ? saved.tasks.sidetask : undefined,
			backgroundExecution: effective.mode === "managed" ? saved.tasks.backgroundExecution : undefined,
			contextForking: effective.mode === "managed" ? saved.tasks.contextForking : undefined,
			maxConcurrentTasks: effective.mode === "managed" ? saved.tasks.maxConcurrentTasks : undefined,
			message: `Subagent execution: effective ${effectiveDescription}, saved ${savedDescription}. ${reload}${collision}`,
		};
	}

	private async _executeSubagentModeCommand(text: string): Promise<void> {
		const [, action, value = "status", extra] = text.trim().split(/\s+/u);
		if (this._extensionRunner.getCommand("subagents")) {
			this._extensionUIContext?.notify("/subagents conflicts with an extension. Use /settings.", "warning");
			return;
		}
		if (action !== "mode" || extra || (value !== "legacy" && value !== "managed" && value !== "status")) {
			this._extensionUIContext?.notify("Usage: /subagents mode [legacy|managed|status]", "warning");
			return;
		}
		try {
			const status = await this.subagentExecutionStatus(value === "status" ? undefined : value);
			this._extensionUIContext?.notify(status.message, "info");
		} catch (error) {
			if (!this._extensionUIContext) throw error;
			this._extensionUIContext.notify(
				`Subagent settings error: ${error instanceof Error ? error.message : String(error)}`,
				"error",
			);
		}
	}

	private async _tryExecuteExtensionCommand(text: string): Promise<boolean> {
		// Parse command name and args
		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1);

		const command = this._extensionRunner.getCommand(commandName);
		if (!command) return false;
		if (commandName === "subagents")
			this._extensionUIContext?.notify(
				"An extension owns /subagents. Use /settings for subagent execution mode.",
				"warning",
			);

		// Get command context from extension runner (includes session control methods)
		const ctx = this._extensionRunner.createCommandContext();

		try {
			await command.handler(args, ctx);
			return true;
		} catch (err) {
			// Emit error via extension runner
			this._extensionRunner.emitError({
				extensionPath: `command:${commandName}`,
				event: "command",
				error: err instanceof Error ? err.message : String(err),
			});
			return true;
		}
	}

	/**
	 * Expand skill commands (/skill:name args) to their full content.
	 * Returns the expanded text, or the original text if not a skill command or skill not found.
	 * Emits errors via extension runner if file read fails.
	 */
	private _expandSkillCommand(text: string): string {
		if (!text.startsWith("/skill:")) return text;

		const spaceIndex = text.indexOf(" ");
		const skillName = spaceIndex === -1 ? text.slice(7) : text.slice(7, spaceIndex);
		const args = spaceIndex === -1 ? "" : text.slice(spaceIndex + 1).trim();

		const skill = this.resourceLoader.getSkills().skills.find((s) => s.name === skillName);
		if (!skill) return text; // Unknown skill, pass through

		try {
			const content = readFileSync(skill.filePath, "utf-8");
			const body = stripFrontmatter(content).trim();
			const skillBlock = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;
			return args ? `${skillBlock}\n\n${args}` : skillBlock;
		} catch (err) {
			// Emit error like extension commands do
			this._extensionRunner.emitError({
				extensionPath: skill.filePath,
				event: "skill_expansion",
				error: err instanceof Error ? err.message : String(err),
			});
			return text; // Return original on error
		}
	}

	private async _queueUserInput(
		text: string,
		images: ImageContent[] | undefined,
		behavior: "steer" | "followUp",
		source: InputSource,
	): Promise<QueuedInputDisposition> {
		this._assertRuntimeReady();
		this._assertNoManualSidetask();
		this._assertOrdinaryInput(text);
		if (text.startsWith("/")) this._throwIfExtensionCommand(text);

		this._queueInputsInFlight++;
		try {
			const processedInput = await this._runInputHandlers(
				text,
				images,
				source,
				this.isStreaming ? behavior : undefined,
			);
			if (!processedInput) return "handled";
			const expandedText = this._expandSubmission(processedInput.text, true);
			if (behavior === "steer") {
				await this._queueSteer(expandedText, processedInput.images);
			} else {
				await this._queueFollowUp(expandedText, processedInput.images);
			}
			return "queued";
		} finally {
			this._queueInputsInFlight--;
		}
	}

	/**
	 * Queue a steering message while the agent is running.
	 * Delivered after the current assistant turn finishes executing its tool calls,
	 * before the next LLM call.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @param options Input source; defaults to interactive
	 * @throws Error if text is an extension command
	 */
	async steer(
		text: string,
		images?: ImageContent[],
		options?: { source?: InputSource },
	): Promise<QueuedInputDisposition> {
		return this._trackGoalInput(this._queueUserInput(text, images, "steer", options?.source ?? "interactive"));
	}

	/**
	 * Queue a follow-up message to be processed after the agent finishes.
	 * Delivered only when agent has no more tool calls or steering messages.
	 * Expands skill commands and prompt templates. Errors on extension commands.
	 * @param images Optional image attachments to include with the message
	 * @param options Input source; defaults to interactive
	 * @throws Error if text is an extension command
	 */
	async followUp(
		text: string,
		images?: ImageContent[],
		options?: { source?: InputSource },
	): Promise<QueuedInputDisposition> {
		return this._trackGoalInput(this._queueUserInput(text, images, "followUp", options?.source ?? "interactive"));
	}

	/**
	 * Internal: Queue a steering message (already expanded, no extension command check).
	 */
	private async _queueSteer(text: string, images?: ImageContent[]): Promise<void> {
		this.#wrapCandidate = undefined;
		this._steeringMessages.push(text);
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		const message: AgentMessage = { role: "user", content, timestamp: Date.now() };
		if (images?.length) this._queuedMessagesWithImages.add(message);
		this.agent.steer(message);
		this._emitQueueUpdate();
		this._goalReviewController?.abort();
	}

	/**
	 * Internal: Queue a follow-up message (already expanded, no extension command check).
	 */
	private async _queueFollowUp(text: string, images?: ImageContent[]): Promise<void> {
		this.#wrapCandidate = undefined;
		this._followUpMessages.push(text);
		const content: (TextContent | ImageContent)[] = [{ type: "text", text }];
		if (images) {
			content.push(...images);
		}
		const message: AgentMessage = { role: "user", content, timestamp: Date.now() };
		if (images?.length) this._queuedMessagesWithImages.add(message);
		this.agent.followUp(message);
		this._emitQueueUpdate();
		this._goalReviewController?.abort();
	}

	/** Replace a queued user message's images in place with normalized ones, appending hints to its text. */
	private async _normalizeQueuedMessageImages(message: UserMessage): Promise<void> {
		if (typeof message.content === "string") return;
		const [first, ...rest] = message.content;
		if (first?.type !== "text") return;
		const images = rest.filter((block): block is ImageContent => block.type === "image");
		const normalized = await this._normalizePromptImages(images);
		const text = normalized.hints.length > 0 ? `${first.text}\n\n${normalized.hints.join("\n")}` : first.text;
		message.content = [
			{ type: "text", text },
			...rest.filter((block) => block.type !== "image"),
			...normalized.images,
		];
	}

	/**
	 * Reject commands that must execute immediately instead of entering the queue.
	 */
	private _throwIfExtensionCommand(text: string): void {
		if (goalCommand.test(text)) throw new Error("Goal commands cannot be queued. Use prompt() instead.");
		const spaceIndex = text.indexOf(" ");
		const commandName = spaceIndex === -1 ? text.slice(1) : text.slice(1, spaceIndex);
		const command = this._extensionRunner.getCommand(commandName);
		const subagent = parseSubagentCommand(text);
		if (subagent && (this._baseToolDefinitions.has(subagent.name) || this._unloadedSubagents.has(subagent.name))) {
			throw new Error(`Subagent command "/${subagent.name}" cannot be queued. Use prompt() instead.`);
		}

		if (command) {
			throw new Error(
				`Extension command "/${commandName}" cannot be queued. Use prompt() or execute the command when not streaming.`,
			);
		}
	}

	private _canTryRunIdleMessage(): boolean {
		if (
			this._disposed ||
			this._shutdown ||
			this._shutdownDrain ||
			this._transitioning ||
			this._reloadState !== "ready" ||
			this.isStreaming ||
			this.isCompacting ||
			this._promptPreflightCount ||
			this._queueInputsInFlight ||
			this._goalController ||
			this._goalReviewController ||
			this._goalInputs.size ||
			this.isManualWorkflowRunning ||
			this.isBashRunning ||
			this._settlementPark ||
			this._isBeforeSettle ||
			this._isEmittingAgentSettled ||
			this._deferredSettledActions.length ||
			this.pendingMessageCount ||
			this.agent.hasQueuedMessages() ||
			this._pendingNextTurnMessages.length ||
			this._pendingCustomMessages.length ||
			this._pendingBashMessages.length ||
			this._taskManager?.busy
		)
			return false;
		return this._extensionCommandContextActions?.isIdleMessageAdmissible?.() !== false;
	}

	/**
	 * Admit one awaited custom turn only while the session and frontend-owned queues are idle.
	 * Returns false without mutating queues or session history when admission is unavailable.
	 */
	async tryRunIdleMessage<T = unknown>(
		message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
		signal?: AbortSignal,
	): Promise<boolean> {
		signal?.throwIfAborted();
		if (!this._canTryRunIdleMessage()) return false;

		const appMessage = {
			role: "custom" as const,
			customType: message.customType,
			content: message.content ?? [],
			display: message.display,
			details: message.details,
			timestamp: Date.now(),
		} satisfies CustomMessage<T>;
		let listening = !!signal;
		const cleanup = () => {
			if (!listening) return;
			listening = false;
			signal?.removeEventListener("abort", abort);
		};
		const abort = () => {
			if (listening) void this.abort();
		};
		signal?.addEventListener("abort", abort, { once: true });

		try {
			signal?.throwIfAborted();
			await this._startRun(
				{ messageType: "custom", message: appMessage },
				undefined,
				undefined,
				false,
				false,
				false,
				cleanup,
				() => this._validatePromptTarget(),
			);
			return true;
		} finally {
			cleanup();
		}
	}

	/**
	 * Send a custom message to the session. Creates a CustomMessageEntry.
	 *
	 * Handles four cases:
	 * - Streaming: queues message, processed when loop pulls from queue
	 * - Streaming + triggerTurn false: appended to state/session once the current turn ends
	 * - Not streaming + triggerTurn: appends to state/session, starts new turn
	 * - Not streaming + no trigger: appends to state/session, no turn
	 *
	 * @param message Custom message with customType, content, display, details
	 * @param options.triggerTurn If true and not streaming, triggers a new LLM turn
	 * @param options.deliverAs Delivery mode: "steer", "followUp", or "nextTurn"
	 */
	async sendCustomMessage<T = unknown>(
		message: Pick<CustomMessage<T>, "customType" | "content" | "display" | "details">,
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): Promise<void> {
		this._assertNoManualSidetask();
		if (options?.triggerTurn) this._assertRuntimeReady();
		const appMessage = {
			role: "custom" as const,
			customType: message.customType,
			// Untyped extensions can pass null/missing content; normalize at ingestion.
			content: message.content ?? [],
			display: message.display,
			details: message.details,
			timestamp: Date.now(),
		} satisfies CustomMessage<T>;
		this.#forgetLearning();
		if (options?.deliverAs === "nextTurn") {
			this._pendingNextTurnMessages.push(appMessage);
		} else if (this.isStreaming && options?.triggerTurn !== false) {
			this.#wrapCandidate = undefined;
			this._queuedCustomMessages.add(appMessage);
			if (options?.deliverAs === "followUp") {
				this.agent.followUp(appMessage);
			} else {
				this.agent.steer(appMessage);
			}
		} else if (options?.triggerTurn) {
			if (this._isEmittingAgentSettled) {
				this._deferredSettledActions.push(async () => await this.sendCustomMessage(message, options));
				return;
			}
			await this._startRun({ messageType: "custom", message: appMessage });
		} else if (this.isStreaming) {
			// Appending now would put the message between an assistant tool call and its
			// result, which providers that validate message order reject on replay. Defer
			// to the end of the turn. Nothing is emitted yet: message events must not
			// describe messages the session tree does not contain.
			this._pendingCustomMessages.push(appMessage);
		} else {
			this._appendCustomMessage(appMessage);
		}
	}

	private _appendCustomMessage(appMessage: CustomMessage, isolateObservers = false): void {
		this.sessionManager.appendCustomMessageEntry(
			appMessage.customType,
			appMessage.content,
			appMessage.display,
			appMessage.details,
		);
		this._refreshFinalizedContext();
		this._emit({ type: "message_start", message: appMessage }, isolateObservers);
		this._emit({ type: "message_end", message: appMessage }, isolateObservers);
	}

	/**
	 * Append custom messages queued while the agent was running.
	 * Called once the current turn's tool results are in agent state and session history.
	 */
	private _flushPendingCustomMessages(): void {
		if (this._pendingCustomMessages.length === 0) return;

		const pending = this._pendingCustomMessages;
		this._pendingCustomMessages = [];
		for (const appMessage of pending) {
			this._appendCustomMessage(appMessage);
		}
	}

	/**
	 * Send a user message to the agent. Always triggers a turn.
	 * When the agent is streaming, use deliverAs to specify how to queue the message.
	 *
	 * @param content User message content (string or content array)
	 * @param options.deliverAs Delivery mode when streaming: "steer" or "followUp"
	 * @param options.expandPromptTemplates Whether to dispatch extension commands and expand skill commands and prompt templates. Default: false.
	 */
	async sendUserMessage(
		content: string | (TextContent | ImageContent)[],
		options?: { deliverAs?: "steer" | "followUp"; expandPromptTemplates?: boolean },
	): Promise<void> {
		// Normalize content to text string + optional images
		let text: string;
		let images: ImageContent[] | undefined;

		if (typeof content === "string") {
			text = content;
		} else {
			const textParts: string[] = [];
			images = [];
			for (const part of content) {
				if (part.type === "text") {
					textParts.push(part.text);
				} else {
					images.push(part);
				}
			}
			text = textParts.join("\n");
			if (images.length === 0) images = undefined;
		}

		await this.prompt(text, {
			expandPromptTemplates: options?.expandPromptTemplates ?? false,
			streamingBehavior: options?.deliverAs,
			images,
			source: "extension",
		});
	}

	/**
	 * Clear all queued messages and return them.
	 * Useful for restoring to editor when user aborts.
	 * @returns Object with steering and followUp arrays
	 */
	clearQueue(): { steering: string[]; followUp: string[] } {
		const steering = [...this._steeringMessages];
		const followUp = [...this._followUpMessages];
		this._steeringMessages = [];
		this._followUpMessages = [];
		this.agent.clearAllQueues();
		this._emitQueueUpdate();
		return { steering, followUp };
	}

	/** Number of pending messages (includes both steering and follow-up) */
	get pendingMessageCount(): number {
		return this._steeringMessages.length + this._followUpMessages.length;
	}

	/** Get pending steering messages (read-only) */
	getSteeringMessages(): readonly string[] {
		return this._steeringMessages;
	}

	/** Get pending follow-up messages (read-only) */
	getFollowUpMessages(): readonly string[] {
		return this._followUpMessages;
	}

	get resourceLoader(): ResourceLoader {
		return this._resourceLoader;
	}

	/**
	 * Abort current operation and wait for agent to become idle.
	 */
	async abort(): Promise<void> {
		this.#disclosureController?.abort();
		this.#forgetLearning();
		this._customEditEpoch++;
		this._customEditController?.abort();
		this._customEditController = undefined;
		this._settlementPark?.abort();
		this._manualSidetask?.abort();
		this._goalController?.abort();
		// Don't wait for a blocked parent request or a required-only drain to unwind
		// before signalling this run's children. Older optional runs remain independent.
		if (this._isAgentRunActive) this._agentRunAbortRequested = true;
		const children =
			this._isAgentRunActive && this._taskTools
				? this._taskManager!.cancelAndDrainRun(this._foreground!.currentRunId, true)
				: undefined;
		this.abortRetry();
		this.abortCompaction();
		this.abortBranchSummary();
		if (this._isBeforeSettle) this._abortDuringBeforeSettle = true;
		this.agent.abort();
		await this.waitForIdle();
		if (children) await children;
	}

	async waitForIdle(): Promise<void> {
		if (this.isIdle) {
			return;
		}
		await this._getIdleWaitPromise();
	}

	// =========================================================================
	// Model Management
	// =========================================================================

	private async _emitModelSelect(
		nextModel: Model<any>,
		previousModel: Model<any> | undefined,
		source: "set" | "cycle" | "restore",
	): Promise<void> {
		if (modelsAreEqual(previousModel, nextModel)) return;
		await this._extensionRunner.emit({
			type: "model_select",
			model: nextModel,
			previousModel,
			source,
		});
	}

	/**
	 * Set model directly.
	 * Validates that auth is configured and saves to the session transcript.
	 * Persists to global defaults only when options.persist is true.
	 * @throws Error if no auth is configured for the model
	 */
	async setModel(model: Model<any>, options: ModelMutationOptions = {}): Promise<void> {
		if (!(await this._modelRuntime.checkAuth(model.provider))) {
			throw new Error(`No API key for ${model.provider}/${model.id}`);
		}

		const previousModel = this.model;
		const thinkingLevel = this._getThinkingLevelForModelSwitch(model);
		this.agent.state.model = model;
		this.sessionManager.appendModelChange(model.provider, model.id);
		if (options.persist) {
			this.settingsManager.setDefaultModelAndProvider(model.provider, model.id);
			this._addPersistedDefaultToNonEmptyScope(model);
		}

		// Apply thinking level for the new model.
		// Per-model thinking level overrides take priority over the global default.
		// Model persistence does not implicitly rewrite the global thinking default.
		this.setThinkingLevel(thinkingLevel);

		await this._emitModelSelect(model, previousModel, "set");
	}

	private _addPersistedDefaultToNonEmptyScope(model: Model<any>): void {
		if (this._scopedModels.length === 0) return;
		if (this._scopedModels.some((scoped) => modelsAreEqual(scoped.model, model))) return;

		this._scopedModels = [...this._scopedModels, { model }];

		const enabledModels = this.settingsManager.getEnabledModels();
		if (!enabledModels?.length) return;

		const modelReference = `${model.provider}/${model.id}`;
		if (enabledModels.some((pattern) => pattern.toLowerCase() === modelReference.toLowerCase())) return;
		this.settingsManager.setEnabledModels([...enabledModels, modelReference]);
	}

	/**
	 * Cycle to next/previous model.
	 * Uses scoped models (from --models flag) if available, otherwise all available models.
	 * @param direction - "forward" (default) or "backward"
	 * @returns The new model info, or undefined if only one model available
	 */
	async cycleModel(
		direction: "forward" | "backward" = "forward",
		options: ModelMutationOptions = {},
	): Promise<ModelCycleResult | undefined> {
		if (this._scopedModels.length > 0) {
			return this._cycleScopedModel(direction, options);
		}
		return this._cycleAvailableModel(direction, options);
	}

	private async _cycleScopedModel(
		direction: "forward" | "backward",
		options: ModelMutationOptions,
	): Promise<ModelCycleResult | undefined> {
		const availableIds = new Set(
			this._modelRuntime.getAvailableSnapshot().map((model) => `${model.provider}\0${model.id}`),
		);
		const scopedModels = this._scopedModels.filter((scoped) =>
			availableIds.has(`${scoped.model.provider}\0${scoped.model.id}`),
		);
		const currentModel = this.model;
		const currentIndex = scopedModels.findIndex((sm) => modelsAreEqual(sm.model, currentModel));
		const nextIndex = getNextCycleIndex(currentIndex, scopedModels.length, direction);
		if (nextIndex === undefined) return undefined;
		const next = scopedModels[nextIndex];
		const thinkingLevel = this._getThinkingLevelForModelSwitch(next.model, next.thinkingLevel);

		// Apply model
		this.agent.state.model = next.model;
		this.sessionManager.appendModelChange(next.model.provider, next.model.id);
		if (options.persist) {
			this.settingsManager.setDefaultModelAndProvider(next.model.provider, next.model.id);
			this._addPersistedDefaultToNonEmptyScope(next.model);
		}

		// Apply thinking level for the new model.
		// - Explicit scoped model thinking level overrides defaults
		// - Per-model thinking level overrides take priority over the global default
		// setThinkingLevel clamps to model capabilities.
		// Model persistence does not implicitly rewrite the global thinking default.
		this.setThinkingLevel(thinkingLevel);

		await this._emitModelSelect(next.model, currentModel, "cycle");

		return { model: next.model, thinkingLevel: this.thinkingLevel, isScoped: true };
	}

	private async _cycleAvailableModel(
		direction: "forward" | "backward",
		options: ModelMutationOptions,
	): Promise<ModelCycleResult | undefined> {
		const availableModels = this._modelRuntime.getAvailableSnapshot();
		const currentModel = this.model;
		const currentIndex = availableModels.findIndex((m) => modelsAreEqual(m, currentModel));
		const nextIndex = getNextCycleIndex(currentIndex, availableModels.length, direction);
		if (nextIndex === undefined) return undefined;
		const nextModel = availableModels[nextIndex];

		const thinkingLevel = this._getThinkingLevelForModelSwitch(nextModel);
		this.agent.state.model = nextModel;
		this.sessionManager.appendModelChange(nextModel.provider, nextModel.id);
		if (options.persist) {
			this.settingsManager.setDefaultModelAndProvider(nextModel.provider, nextModel.id);
			this._addPersistedDefaultToNonEmptyScope(nextModel);
		}

		// Apply thinking level for the new model.
		// Model persistence does not implicitly rewrite the global thinking default.
		this.setThinkingLevel(thinkingLevel);

		await this._emitModelSelect(nextModel, currentModel, "cycle");

		return { model: nextModel, thinkingLevel: this.thinkingLevel, isScoped: false };
	}

	// =========================================================================
	// Thinking Level Management
	// =========================================================================

	/**
	 * Set thinking level.
	 * Clamps to model capabilities based on available thinking levels.
	 * Saves the clamped level to the session transcript only if the level actually changes.
	 * Persists the requested level to global defaults only when options.persist is true.
	 */
	setThinkingLevel(level: ThinkingLevel, options: ModelMutationOptions = {}): void {
		const availableLevels = this.getAvailableThinkingLevels();
		const effectiveLevel = availableLevels.includes(level) ? level : this._clampThinkingLevel(level, availableLevels);

		// Only persist if actually changing
		const previousLevel = this.agent.state.thinkingLevel;
		const isChanging = effectiveLevel !== previousLevel;

		this.agent.state.thinkingLevel = effectiveLevel;

		if (options.persist) {
			this.settingsManager.setDefaultThinkingLevel(level);
		}

		if (isChanging) {
			this.sessionManager.appendThinkingLevelChange(effectiveLevel);
			this._emit({ type: "thinking_level_changed", level: effectiveLevel });
			void this._extensionRunner.emit({
				type: "thinking_level_select",
				level: effectiveLevel,
				previousLevel,
			});
		}
	}

	/**
	 * Cycle to next thinking level.
	 * @returns New level, or undefined if model doesn't support thinking
	 */
	cycleThinkingLevel(options: ModelMutationOptions = {}): ThinkingLevel | undefined {
		if (!this.supportsThinking()) return undefined;

		const levels = this.getAvailableThinkingLevels();
		const currentIndex = levels.indexOf(this.thinkingLevel);
		const nextIndex = (currentIndex + 1) % levels.length;
		const nextLevel = levels[nextIndex];

		this.setThinkingLevel(nextLevel, options);
		return nextLevel;
	}

	/**
	 * Get available thinking levels for current model.
	 * The provider will clamp to what the specific model supports internally.
	 */
	getAvailableThinkingLevels(): ThinkingLevel[] {
		if (!this.model) return [...THINKING_LEVEL_OPTIONS];
		return getSupportedThinkingLevels(this.model) as ThinkingLevel[];
	}

	/**
	 * Check if current model supports thinking/reasoning.
	 */
	supportsThinking(): boolean {
		return !!this.model?.reasoning;
	}

	private _getThinkingLevelForModelSwitch(targetModel?: Model<any>, explicitLevel?: ThinkingLevel): ThinkingLevel {
		if (explicitLevel !== undefined) {
			return explicitLevel;
		}
		// Per-model default takes priority when switching to a model that has one
		if (targetModel) {
			const perModel = this.settingsManager.getModelThinkingLevel(targetModel.provider, targetModel.id);
			if (perModel !== undefined) {
				return perModel;
			}
		}
		return this.settingsManager.getDefaultThinkingLevel() ?? this.thinkingLevel ?? DEFAULT_THINKING_LEVEL;
	}

	private _clampThinkingLevel(level: ThinkingLevel, _availableLevels: ThinkingLevel[]): ThinkingLevel {
		return this.model ? (clampThinkingLevel(this.model, level) as ThinkingLevel) : "off";
	}

	// =========================================================================
	// Queue Mode Management
	// =========================================================================

	private syncQueueModesFromSettings(): void {
		this.agent.steeringMode = this.settingsManager.getSteeringMode();
		this.agent.followUpMode = this.settingsManager.getFollowUpMode();
	}

	/**
	 * Set steering message mode.
	 * Saves to settings.
	 */
	setSteeringMode(mode: "all" | "one-at-a-time"): void {
		this.agent.steeringMode = mode;
		this.settingsManager.setSteeringMode(mode);
	}

	/**
	 * Set follow-up message mode.
	 * Saves to settings.
	 */
	setFollowUpMode(mode: "all" | "one-at-a-time"): void {
		this.agent.followUpMode = mode;
		this.settingsManager.setFollowUpMode(mode);
	}

	// =========================================================================
	// Compaction
	// =========================================================================

	/** Absolute auto-compaction trigger for the selected model in this session. */
	get compactContext(): number | undefined {
		const model = this.model;
		return model && this._compactContexts.get(compactContextKey(model));
	}

	setCompactContext(tokens: number | undefined): void {
		const model = this.model;
		if (!model) throw new Error(formatNoModelSelectedMessage());
		const key = compactContextKey(model);
		const next = tokens === undefined ? 0 : this._compactContextBudget(model, tokens);
		// Remember the previous budget even when auto-compaction is temporarily disabled. Only the
		// serialized summary can tell us whether the previous history still needs the extra room.
		const trigger = this._compactContexts.get(key);
		if (trigger !== undefined) {
			const previous = this._compactContextBudget(model, trigger);
			if (previous > next && previous > (this._limitsModel()?.contextWindow ?? model.contextWindow)) {
				this._pendingSummaryWindows.set(key, Math.max(previous, this._pendingSummaryWindows.get(key) ?? 0));
			}
		}
		if (tokens === undefined) this._compactContexts.delete(key);
		else this._compactContexts.set(key, tokens);
	}

	private _compactContextBudget(selection: Model<string>, tokens: number): number {
		const budget = tokens + this.settingsManager.getCompactionReserveTokens(selection);
		if (!Number.isSafeInteger(tokens) || tokens <= 0 || !Number.isSafeInteger(budget)) {
			throw new Error("Expected a positive integer token count that is safe including the compaction reserve.");
		}
		return budget;
	}

	/** The selection owns the trigger and reserve, but each physical route retains its full window. */
	private _effectiveContextWindow(model: Model<string> | undefined, selection = this.model): number {
		const window = model?.contextWindow ?? 0;
		if (!selection) return window;
		const trigger = this._compactContexts.get(compactContextKey(selection));
		if (trigger === undefined || !this.autoCompactionEnabled) return window;
		return Math.max(window, this._compactContextBudget(selection, trigger));
	}

	/** @internal Only the SDK stream for this projected request may use its selection's budget. */
	takeRequestContextWindow(model: Model<string>, signal: AbortSignal | undefined): number | undefined {
		if (!signal) return;
		const request = this._sdkRequests.get(signal);
		this._sdkRequests.delete(signal);
		if (request?.model === model) return this._effectiveContextWindow(model, request.selection);
	}

	private _requestModel(model: Model<string>, selection: Model<string>): Model<string> {
		const contextWindow = this._effectiveContextWindow(model, selection);
		return contextWindow > model.contextWindow ? { ...model, contextWindow } : model;
	}

	/** Capture before hooks and auth; the physical summary route is not known yet. */
	private _summaryBudget(model: Model<string>): SummaryBudget | undefined {
		if (!this.autoCompactionEnabled) return;
		const active = this._effectiveContextWindow(undefined, model);
		const pending = this._pendingSummaryWindows.get(compactContextKey(model)) ?? 0;
		if (!active && !pending) return;
		const base = this._limitsModel()?.contextWindow ?? model.contextWindow;
		return { active, allowance: Math.max(pending, active > base ? active : 0) };
	}

	/** Generate Pi's built-in compaction summary for manual and automatic compaction. */
	private async _runDefaultCompaction(
		preparation: CompactionPreparation,
		model: Model<any>,
		budget: SummaryBudget | undefined,
		customInstructions: string | undefined,
		signal: AbortSignal,
		reason: "manual" | "threshold" | "overflow",
	): Promise<CompactionResult> {
		// Resolve the request only when Pi summarizes itself: routing may call models or fail.
		const request = await this._getSummarizationRequestAuth(model, signal);
		const stream = this.agent.streamFunction;
		const summaryStream: StreamFn = (physical, context, options) => {
			if (!budget || (!budget.allowance && budget.active <= physical.contextWindow))
				return stream(physical, context, options);
			// Serialization loses provider usage. Size each final transcript for the adapter's fresh
			// estimate plus its fixed safety margin (clampMaxTokensToContext) and room for output.
			const reserve = Math.max(SETTINGS_DEFAULTS.compaction.reserveTokens, preparation.settings.reserveTokens);
			const required = estimateTranscriptTokens(context).tokens + 4096 + reserve;
			const allowance = required > physical.contextWindow ? budget.allowance : 0;
			const contextWindow = Math.max(budget.active, required, allowance);
			return stream(
				contextWindow > physical.contextWindow ? { ...physical, contextWindow } : physical,
				context,
				options,
			);
		};
		return compact(
			preparation,
			request.model,
			request.apiKey,
			request.headers,
			customInstructions,
			signal,
			request.thinkingLevel,
			summaryStream,
			request.env,
			this.settingsManager.getRetrySettings(),
			this._summarizationRetryCallbacks({ source: "compaction", reason }),
			undefined, // sessionId
		);
	}

	private _clearManualCompactionState(): void {
		this._compactionAbortController = undefined;
		this._resolveIdleWaitIfIdle();
	}

	/**
	 * Manually compact the session context.
	 *
	 * This is the manual entry point used by `/compact`, RPC, and extensions. It is
	 * separate from automatic threshold/overflow compaction, which enters through
	 * `_checkCompaction()` and `_runAutoCompaction()`. After preparation and the
	 * `session_before_compact` hook, both paths call the lower-level `compact()`
	 * function imported from `./compaction/index.ts`, unless the hook cancels or
	 * supplies a custom result.
	 *
	 * Aborts the current agent operation first. Manual compaction never retries or
	 * continues the interrupted agent turn.
	 *
	 * @param customInstructions Optional instructions for the compaction summary
	 */
	async compact(customInstructions?: string): Promise<CompactionResult> {
		this._assertNoManualSidetask();
		await this.abort();
		this._assertNoManualSidetask();
		this._compactionAbortController = new AbortController();
		let fromExtension = false;
		let cancelledByExtension = false;

		try {
			const model = this.model;
			const summaryBudget = model ? this._summaryBudget(model) : undefined;
			this._emit({ type: "compaction_start", reason: "manual" });
			if (!model) {
				throw new Error(formatNoModelSelectedMessage());
			}

			const settings = this.settingsManager.getCompactionSettings(model);
			const pathEntries = this.sessionManager.getBranch();

			const preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) {
				// Check why we can't compact
				const lastEntry = pathEntries[pathEntries.length - 1];
				if (lastEntry?.type === "compaction") {
					throw new Error("Already compacted");
				}
				throw new Error("Nothing to compact (session too small)");
			}

			let extensionCompaction: CompactionResult | undefined;

			if (this._extensionRunner.hasHandlers("session_before_compact")) {
				const result = (await this._extensionRunner.emit({
					type: "session_before_compact",
					preparation,
					branchEntries: pathEntries,
					customInstructions,
					reason: "manual",
					willRetry: false,
					signal: this._compactionAbortController.signal,
				})) as SessionBeforeCompactResult | undefined;

				if (result?.cancel) {
					cancelledByExtension = true;
					throw new Error("Compaction cancelled");
				}

				if (result?.compaction) {
					extensionCompaction = result.compaction;
					fromExtension = true;
				}
			}

			let summary: string;
			let firstKeptEntryId: string;
			let tokensBefore: number;
			let usage: Usage | undefined;
			let details: unknown;

			if (extensionCompaction) {
				// Extension provided compaction content
				summary = extensionCompaction.summary;
				firstKeptEntryId = extensionCompaction.firstKeptEntryId;
				tokensBefore = extensionCompaction.tokensBefore;
				usage = extensionCompaction.usage;
				details = extensionCompaction.details;
			} else {
				// Shared default summary generator, also used by automatic compaction.
				const result = await this._runDefaultCompaction(
					preparation,
					model,
					summaryBudget,
					customInstructions,
					this._compactionAbortController.signal,
					"manual",
				);
				summary = result.summary;
				firstKeptEntryId = result.firstKeptEntryId;
				tokensBefore = result.tokensBefore;
				usage = result.usage;
				details = result.details;
			}

			if (this._compactionAbortController.signal.aborted) {
				throw new Error("Compaction cancelled");
			}

			this.sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromExtension, usage);
			this._pendingSummaryWindows.delete(compactContextKey(model));
			const newEntries = this.sessionManager.getEntries();
			this._refreshFinalizedContext();
			const estimatedTokensAfter = estimateMessagesTokens(this.sessionManager.buildSessionProjection().messages);

			// Get the saved compaction entry for the extension event
			const savedCompactionEntry = newEntries.find((e) => e.type === "compaction" && e.summary === summary) as
				| CompactionEntry
				| undefined;

			if (this._extensionRunner && savedCompactionEntry) {
				await this._extensionRunner.emit({
					type: "session_compact",
					compactionEntry: savedCompactionEntry,
					fromExtension,
					reason: "manual",
					willRetry: false,
				});
			}

			const compactionResult: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				usage,
				details,
			};
			// compaction_end listeners may submit queued prompts, so expose idle state before notifying them.
			this._clearManualCompactionState();
			this._emit({
				type: "compaction_end",
				reason: "manual",
				result: compactionResult,
				aborted: false,
				willRetry: false,
			});
			return compactionResult;
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			const aborted = this._compactionAbortController.signal.aborted || cancelledByExtension;
			const errorMessage = aborted ? undefined : `Compaction failed: ${message}`;
			this._clearManualCompactionState();
			this._emit({
				type: "compaction_end",
				reason: "manual",
				result: undefined,
				aborted,
				willRetry: false,
				errorMessage,
			});
			await this._emitSessionCompactFailed({
				reason: "manual",
				errorMessage,
				aborted,
				willRetry: false,
				fromExtension,
			});
			throw error;
		} finally {
			this._clearManualCompactionState();
		}
	}

	/**
	 * Cancel in-progress compaction (manual or auto).
	 */
	abortCompaction(): void {
		if (this.isCompacting) this._goalController?.abort();
		this._compactionAbortController?.abort();
		this._autoCompactionAbortController?.abort();
	}

	/**
	 * Cancel in-progress branch summarization.
	 */
	abortBranchSummary(): void {
		this._branchSummaryAbortController?.abort();
	}

	/**
	 * Dispatch automatic compaction after `agent_end` or before prompt submission.
	 * Manual compaction does not call this method; it enters through `compact()`.
	 *
	 * Automatic cases:
	 * 1. Overflow with retry: a context-overflow error or recoverable length stop;
	 *    remove the failed assistant message, compact, and retry the turn once.
	 * 2. Overflow without retry: a successful response exceeded the configured
	 *    context window; compact but preserve the completed response.
	 * 3. Threshold without retry: valid or estimated context usage crossed the
	 *    configured threshold; compact without retrying the completed response.
	 *
	 * Each case calls `_runAutoCompaction()`. After preparation and the
	 * `session_before_compact` hook, that method calls the lower-level `compact()`
	 * function imported from `./compaction/index.ts`, unless the hook cancels or
	 * supplies a custom result.
	 *
	 * @param assistantMessage The assistant message to check
	 * @param skipAbortedCheck If false, include aborted messages (for pre-prompt check). Default: true
	 * @param recoveryOnly Skip threshold compaction on otherwise terminal task failures.
	 * @returns Whether the post-run loop should call `agent.continue()` for overflow recovery or queued messages
	 */
	private async _checkCompaction(
		assistantMessage: AssistantMessage,
		skipAbortedCheck = true,
		recoveryOnly = false,
	): Promise<boolean> {
		const settings = this.settingsManager.getCompactionSettings(this.model);
		if (!settings.enabled) return false;

		// Skip if message was aborted (user cancelled) - unless skipAbortedCheck is false
		if (skipAbortedCheck && assistantMessage.stopReason === "aborted") return false;

		// Skip overflow check if the message came from a different model.
		// This handles the case where user switched from a smaller-context model (e.g. opus)
		// to a larger-context model (e.g. codex) - the overflow error from the old model
		// shouldn't trigger compaction for the new model. Under a virtual selection, the
		// physical model that produced the message supplies the limits.
		const messageModel = this._modelForMessage(assistantMessage);
		const sameModel = messageModel !== undefined;
		const contextWindow = this._effectiveContextWindow(messageModel ?? this.model);

		// Skip compaction checks if this assistant message is older than the latest
		// compaction boundary. This prevents a stale pre-compaction usage/error
		// from retriggering compaction on the first prompt after compaction.
		const compactionEntry = getLatestCompactionEntry(this.sessionManager.getBranch());
		const assistantIsFromBeforeCompaction =
			compactionEntry !== null && assistantMessage.timestamp <= new Date(compactionEntry.timestamp).getTime();
		if (assistantIsFromBeforeCompaction) {
			return false;
		}

		// Automatic cases 1 and 2: context overflow.
		// A length stop is recoverable when output ended below the model's original desired limit,
		// independent of the configured context size or any context-clamped provider request limit.
		const currentProjection = this.sessionManager.buildSessionProjection();
		const assistantEntryId = this._findPersistedMessageEntryId(assistantMessage);
		const assistantIsProjected =
			assistantEntryId === undefined ||
			currentProjection.entries.some(
				(entry) =>
					entry.sourceEntry.id === assistantEntryId &&
					entry.messages.some((message) => message.role === "assistant"),
			);
		const branch = this.sessionManager.getBranch();
		const assistantIndex = assistantEntryId ? branch.findIndex((entry) => entry.id === assistantEntryId) : -1;
		const entriesAfterAssistant = assistantIndex >= 0 ? branch.slice(assistantIndex + 1) : [];
		const hasPostAssistantContextEdit = entriesAfterAssistant.some((entry) => entry.type === "context_edit");
		const latestAssistantEdit = entriesAfterAssistant
			.filter(
				(entry): entry is ContextEditEntry => entry.type === "context_edit" && entry.targetId === assistantEntryId,
			)
			.at(-1);
		const assistantRetainedForExplicitRecovery =
			assistantEntryId === undefined ||
			(!entriesAfterAssistant.some((entry) => entry.type === "compaction") &&
				latestAssistantEdit?.replacement !== null);
		const assistantUsageMatchesProjection = assistantIsProjected && !hasPostAssistantContextEdit;
		const explicitOverflow = assistantMessage.stopReason === "error" && isContextOverflow(assistantMessage);
		const contextOverflow =
			sameModel &&
			((explicitOverflow && assistantRetainedForExplicitRecovery) ||
				(assistantUsageMatchesProjection && isContextOverflow(assistantMessage, contextWindow)));
		const recoverableLength =
			sameModel && assistantIsProjected && isRecoverableLength(assistantMessage, messageModel.maxTokens);
		if (contextOverflow || recoverableLength) {
			const willRetry = assistantMessage.stopReason !== "stop";

			// Case 2: the response completed successfully. Compact, but do not retry because
			// agent.continue() cannot continue from a completed assistant response.
			if (!willRetry) {
				return await this._runAutoCompaction("overflow", false);
			}

			if (this._overflowRecoveryAttempted) {
				const errorMessage = contextOverflow
					? "Context overflow recovery failed after one compact-and-retry attempt. Try reducing context or switching to a larger-context model."
					: "Truncated response recovery failed after one compact-and-retry attempt.";
				this._emit({
					type: "compaction_end",
					reason: "overflow",
					result: undefined,
					aborted: false,
					willRetry: false,
					errorMessage,
				});
				await this._emitSessionCompactFailed({
					reason: "overflow",
					errorMessage,
					aborted: false,
					willRetry: false,
					fromExtension: false,
				});
				return false;
			}

			// Persistently omit the selected final attempt before post-run recovery compaction.
			this._overflowRecoveryAttempted = true;
			this._omitRecoveryAttempt(assistantMessage);
			const retry = await this._runAutoCompaction("overflow", willRetry);
			if (retry) this._failedResponse = assistantMessage;
			return retry;
		}

		if (recoveryOnly) return false;

		// Case 3: threshold compaction without retry.
		// For error messages or all-zero usage messages, estimate from the last valid response.
		// This ensures sessions that hit persistent API errors (e.g. 529) or malformed zero-usage
		// responses can still compact and do not reset context accounting.
		let contextTokens: number;
		const projection = currentProjection;
		const hasContextEdits = projection.entries.some((entry) => entry.sourceEntry.type === "context_edit");
		const directContextTokens = assistantMessage.usage ? calculateContextTokens(assistantMessage.usage) : 0;
		if (hasContextEdits) {
			contextTokens = estimateProjectedContextTokens(projection, branch).tokens;
		} else if (assistantMessage.stopReason === "error" || directContextTokens === 0) {
			const messages = this.agent.state.messages;
			const estimate = estimateContextTokens(messages);
			// Without provider usage, estimate.tokens is the pure message-size estimate.
			// Only usage-backed estimates need the stale pre-compaction check.
			if (estimate.lastUsageIndex !== null) {
				// Verify the usage source is post-compaction. Kept pre-compaction messages
				// have stale usage reflecting the old (larger) context and would falsely
				// trigger compaction right after one just finished.
				const usageMsg = messages[estimate.lastUsageIndex];
				if (
					compactionEntry &&
					usageMsg.role === "assistant" &&
					(usageMsg as AssistantMessage).timestamp <= new Date(compactionEntry.timestamp).getTime()
				) {
					return false;
				}
			}
			contextTokens = estimate.tokens;
		} else {
			contextTokens = directContextTokens;
		}
		if (shouldCompact(contextTokens, contextWindow, settings, this.compactContext)) {
			return await this._runAutoCompaction("threshold", false);
		}
		return false;
	}

	/**
	 * Execute threshold or overflow compaction. Manual compaction uses
	 * `AgentSession.compact()` instead. Both paths call the lower-level `compact()`
	 * function imported from `./compaction/index.ts` after preparation and extension
	 * interception.
	 *
	 * @param reason Automatic trigger selected by `_checkCompaction()`
	 * @param willRetry Whether to continue the interrupted turn after overflow compaction
	 * @returns Whether the post-run loop should call `agent.continue()`
	 */
	private async _runAutoCompaction(reason: "overflow" | "threshold", willRetry: boolean): Promise<boolean> {
		const model = this.model;
		const settings = this.settingsManager.getCompactionSettings(model);
		let abortController: AbortController | undefined;
		let started = false;
		let fromExtension = false;
		let cancelledByExtension = false;

		try {
			if (!model) {
				return false;
			}

			const pathEntries = this.sessionManager.getBranch();
			let preparation = prepareCompaction(pathEntries, settings);
			if (!preparation) return false;

			// #23: keep the current review in ordinary history, not in a summary or a replay.
			// Re-prepare so the summarizer sees only the older prefix. No prefix means no compaction.
			if (this._isAgentRunActive && this._foreground && this._taskManager) {
				const projection = this.sessionManager.buildSessionProjection();
				const start = this._taskManager.foregroundReviewStart(this._foreground.currentRunId, projection);
				const { firstKeptEntryId } = preparation;
				if (start >= 0 && projection.entries.findIndex((e) => e.sourceEntry.id === firstKeptEntryId) > start) {
					const suffix = projection.entries.slice(start).flatMap((entry) => entry.messages);
					preparation = prepareCompaction(pathEntries, {
						...settings,
						keepRecentTokens: estimateMessagesTokens(suffix),
					});
					if (!preparation) return false;
					preparation.settings = settings;
				}
			}

			const summaryBudget = this._summaryBudget(model);
			abortController = new AbortController();
			this._autoCompactionAbortController = abortController;
			started = true;
			this._emit({ type: "compaction_start", reason });
			abortController.signal.throwIfAborted();

			let extensionCompaction: CompactionResult | undefined;

			if (this._extensionRunner.hasHandlers("session_before_compact")) {
				const extensionResult = (await this._extensionRunner.emit({
					type: "session_before_compact",
					preparation,
					branchEntries: pathEntries,
					customInstructions: undefined,
					reason,
					willRetry,
					signal: abortController.signal,
				})) as SessionBeforeCompactResult | undefined;

				if (extensionResult?.cancel) {
					cancelledByExtension = true;
					throw new Error("Compaction cancelled");
				}

				if (extensionResult?.compaction) {
					extensionCompaction = extensionResult.compaction;
					fromExtension = true;
				}
			}
			abortController.signal.throwIfAborted();

			let summary: string;
			let firstKeptEntryId: string;
			let tokensBefore: number;
			let usage: Usage | undefined;
			let details: unknown;

			if (extensionCompaction) {
				// Extension provided compaction content
				summary = extensionCompaction.summary;
				firstKeptEntryId = extensionCompaction.firstKeptEntryId;
				tokensBefore = extensionCompaction.tokensBefore;
				usage = extensionCompaction.usage;
				details = extensionCompaction.details;
			} else {
				// Shared default summary generator, also used by manual compaction.
				const compactResult = await this._runDefaultCompaction(
					preparation,
					model,
					summaryBudget,
					undefined,
					abortController.signal,
					reason,
				);
				summary = compactResult.summary;
				firstKeptEntryId = compactResult.firstKeptEntryId;
				tokensBefore = compactResult.tokensBefore;
				usage = compactResult.usage;
				details = compactResult.details;
			}
			abortController.signal.throwIfAborted();

			this.sessionManager.appendCompaction(summary, firstKeptEntryId, tokensBefore, details, fromExtension, usage);
			this._pendingSummaryWindows.delete(compactContextKey(model));
			const newEntries = this.sessionManager.getEntries();
			this._refreshFinalizedContext();
			const estimatedTokensAfter = estimateMessagesTokens(this.sessionManager.buildSessionProjection().messages);

			// Get the saved compaction entry for the extension event
			const savedCompactionEntry = newEntries.find((e) => e.type === "compaction" && e.summary === summary) as
				| CompactionEntry
				| undefined;

			if (this._extensionRunner && savedCompactionEntry) {
				await this._extensionRunner.emit({
					type: "session_compact",
					compactionEntry: savedCompactionEntry,
					fromExtension,
					reason,
					willRetry,
				});
			}

			const result: CompactionResult = {
				summary,
				firstKeptEntryId,
				tokensBefore,
				estimatedTokensAfter,
				usage,
				details,
			};
			this._emit({ type: "compaction_end", reason, result, aborted: false, willRetry });

			if (willRetry) return true;

			// Auto-compaction can complete while follow-up/steering/custom messages are waiting.
			// Continue once so queued messages are delivered.
			return this.agent.hasQueuedMessages();
		} catch (error) {
			const message = error instanceof Error ? error.message : "compaction failed";
			const aborted = abortController?.signal.aborted === true || cancelledByExtension;
			if (started) {
				const errorMessage = aborted
					? undefined
					: reason === "overflow"
						? `Context overflow recovery failed: ${message}`
						: `Auto-compaction failed: ${message}`;
				this._emit({
					type: "compaction_end",
					reason,
					result: undefined,
					aborted,
					willRetry: false,
					errorMessage,
				});
				await this._emitSessionCompactFailed({
					reason,
					errorMessage,
					aborted,
					willRetry: false,
					fromExtension,
				});
			}
			return false;
		} finally {
			if (this._autoCompactionAbortController === abortController) {
				this._autoCompactionAbortController = undefined;
			}
			this._resolveIdleWaitIfIdle();
		}
	}

	/**
	 * Toggle auto-compaction setting.
	 */
	setAutoCompactionEnabled(enabled: boolean): void {
		this.settingsManager.setCompactionEnabled(enabled);
	}

	/** Whether auto-compaction is enabled */
	get autoCompactionEnabled(): boolean {
		return this.settingsManager.getCompactionEnabled();
	}

	async bindExtensions(bindings: ExtensionBindings): Promise<void> {
		this._shortcutResourcesReady = false;
		if (bindings.uiContext !== undefined) {
			this._extensionUIContext = bindings.uiContext;
		}
		if (bindings.mode !== undefined) {
			this._extensionMode = bindings.mode;
		}
		if (bindings.commandContextActions !== undefined) {
			this._extensionCommandContextActions = bindings.commandContextActions;
		}
		if (bindings.abortHandler !== undefined) {
			this._extensionAbortHandler = bindings.abortHandler;
		}
		if (bindings.shutdownHandler !== undefined) {
			this._extensionShutdownHandler = bindings.shutdownHandler;
		}
		if (bindings.onError !== undefined) {
			this._extensionErrorListener = bindings.onError;
		}

		this._applyExtensionBindings(this._extensionRunner);
		for (const name of this._nativeCollisions) this._reportNativeCollision(name);
		this._updateImplementationStatus();
		await this._extensionRunner.emit(this._sessionStartEvent);
		this._extensionRunner.reportUnhandledMcpServers();
		await this.extendResourcesFromExtensions(this._sessionStartEvent.reason === "reload" ? "reload" : "startup");
		this._shortcutResourcesReady = true;
	}

	private async extendResourcesFromExtensions(reason: "startup" | "reload"): Promise<void> {
		if (!this._extensionRunner.hasHandlers("resources_discover")) {
			return;
		}

		const { skillPaths, promptPaths, themePaths } = await this._extensionRunner.emitResourcesDiscover(
			this._cwd,
			reason,
		);

		if (skillPaths.length === 0 && promptPaths.length === 0 && themePaths.length === 0) {
			return;
		}

		const extensionPaths: ResourceExtensionPaths = {
			skillPaths: this.buildExtensionResourcePaths(skillPaths),
			promptPaths: this.buildExtensionResourcePaths(promptPaths),
			themePaths: this.buildExtensionResourcePaths(themePaths),
		};

		this._resourceLoader.extendResources(extensionPaths);
		this._rebuildSystemPrompt(this.getActiveToolNames());
	}

	private buildExtensionResourcePaths(entries: Array<{ path: string; extensionPath: string }>): Array<{
		path: string;
		metadata: { source: string; scope: "temporary"; origin: "top-level"; baseDir?: string };
	}> {
		return entries.map((entry) => {
			const source = this.getExtensionSourceLabel(entry.extensionPath);
			const baseDir = isSyntheticPath(entry.extensionPath) ? undefined : dirname(entry.extensionPath);
			return {
				path: entry.path,
				metadata: {
					source,
					scope: "temporary",
					origin: "top-level",
					baseDir,
				},
			};
		});
	}

	private getExtensionSourceLabel(extensionPath: string): string {
		if (isSyntheticPath(extensionPath)) {
			return `extension:${extensionPath.replace(/[<>]/g, "")}`;
		}
		const base = basename(extensionPath);
		const name = base.replace(/\.(ts|js)$/, "");
		return `extension:${name}`;
	}

	private _applyExtensionBindings(runner: ExtensionRunner): void {
		runner.setUIContext(this._extensionUIContext, this._extensionMode);
		runner.bindCommandContext(this._extensionCommandContextActions);

		this._extensionErrorUnsubscriber?.();
		this._extensionErrorUnsubscriber = this._extensionErrorListener
			? runner.onError(this._extensionErrorListener)
			: undefined;
	}

	private _refreshCurrentModelFromRegistry(): void {
		const currentModel = this.model;
		if (!currentModel) {
			return;
		}

		const refreshedModel = this._modelRuntime.getModel(currentModel.provider, currentModel.id);
		if (!refreshedModel || refreshedModel === currentModel) {
			return;
		}

		this.agent.state.model = refreshedModel;
	}

	private _bindExtensionCore(runner: ExtensionRunner): void {
		const getCommands = (): SlashCommandInfo[] => {
			const extensionCommands: SlashCommandInfo[] = runner.getRegisteredCommands().map((command) => ({
				name: command.invocationName,
				description: command.description,
				source: "extension",
				sourceInfo: command.sourceInfo,
			}));

			const templates: SlashCommandInfo[] = this.promptTemplates.map((template) => ({
				name: template.name,
				description: template.description,
				source: "prompt",
				sourceInfo: template.sourceInfo,
			}));

			const skills: SlashCommandInfo[] = this._resourceLoader.getSkills().skills.map((skill) => ({
				name: `skill:${skill.name}`,
				description: skill.description,
				source: "skill",
				sourceInfo: skill.sourceInfo,
			}));

			return [...extensionCommands, ...templates, ...skills];
		};

		runner.bindCore(
			{
				sendMessage: (message, options) => {
					this.sendCustomMessage(message, options).catch((err) => {
						runner.emitError({
							extensionPath: "<runtime>",
							event: "send_message",
							error: err instanceof Error ? err.message : String(err),
						});
					});
				},
				sendUserMessage: (content, options) => {
					this.sendUserMessage(content, options).catch((err) => {
						runner.emitError({
							extensionPath: "<runtime>",
							event: "send_user_message",
							error: err instanceof Error ? err.message : String(err),
						});
					});
				},
				tryRunIdleMessage: (message, signal) => this.tryRunIdleMessage(message, signal),
				appendEntry: (customType, data) => {
					const entryId = this.sessionManager.appendCustomEntry(customType, data);
					const entry = this.sessionManager.getEntry(entryId);
					if (entry) {
						this._emit({ type: "entry_appended", entry });
					}
				},
				appendUsage: (record) => this._appendUsage(record),
				setSessionName: (name) => {
					this.setSessionName(name);
				},
				getSessionName: () => {
					return this.sessionManager.getSessionName();
				},
				setLabel: (entryId, label) => {
					this.sessionManager.appendLabelChange(entryId, label);
				},
				getActiveTools: () => this.getActiveToolNames(),
				getAllTools: () => this.getAllTools(),
				getSettings: () => this.settingsManager.getSettings(),
				setActiveTools: (toolNames) => this.setActiveToolsByName(toolNames),
				refreshTools: () => this._refreshToolRegistry(),
				getCommands,
				setModel: async (model) => {
					if (!this._modelRuntime.hasConfiguredAuth(model.provider)) return false;
					await this.setModel(model);
					return true;
				},
				getThinkingLevel: () => this.thinkingLevel,
				setThinkingLevel: (level) => this.setThinkingLevel(level),
			},
			{
				getModel: () => this.model,
				getScopedModels: () => this._scopedModels,
				isIdle: () => this.isIdle,
				isProjectTrusted: () => this.settingsManager.isProjectTrusted(),
				getSignal: () => this._manualSidetask?.signal ?? this.agent.signal,
				abort: () => {
					if (this._extensionAbortHandler) {
						this._extensionAbortHandler();
						return;
					}
					void this.abort();
				},
				hasPendingMessages: () => this.pendingMessageCount > 0,
				shutdown: () => {
					this._extensionShutdownHandler?.();
				},
				getContextUsage: () => this.getContextUsage(),
				compact: (options) => {
					void (async () => {
						try {
							const result = await this.compact(options?.customInstructions);
							options?.onComplete?.(result);
						} catch (error) {
							const err = error instanceof Error ? error : new Error(String(error));
							options?.onError?.(err);
						}
					})();
				},
				getSystemPrompt: () => this.systemPrompt,
				getSystemPromptOptions: () => this._baseSystemPromptOptions,
				executeTool: (callerId, name, args, options, parentSignal) => {
					if (
						(this._taskManager || this.workerTaskContext) &&
						parentSignal &&
						options.signal &&
						options.signal !== parentSignal
					) {
						options = { ...options, signal: AbortSignal.any([parentSignal, options.signal]) };
					}
					return this._executeNestedToolCall(callerId, name, args, options);
				},
				getCallableTools: () => this._getCallableTools(),
			},
			{
				registerProvider: (name, config) => {
					this._modelRuntime.registerProvider(name, config);
					this._refreshCurrentModelFromRegistry();
				},
				registerNativeProvider: (provider) => {
					this._modelRuntime.registerNativeProvider(provider);
					this._refreshCurrentModelFromRegistry();
				},
				unregisterProvider: (name) => {
					this._modelRuntime.unregisterProvider(name);
					this._refreshCurrentModelFromRegistry();
				},
				registerVirtualModel: (definition) => {
					this._modelRuntime.registerVirtualModel(definition);
					this._refreshCurrentModelFromRegistry();
				},
				unregisterVirtualModel: (provider, id) => {
					this._modelRuntime.unregisterVirtualModel(provider, id);
					this._refreshCurrentModelFromRegistry();
				},
			},
		);
	}

	private _reportNativeCollision(name: string): void {
		this._extensionRunner.emitError({
			extensionPath: `${BUILTIN_PATH_PREFIX}${name}`,
			event: "register_tool",
			error: `Native task tool collision: ${name} is disabled; remove the conflicting registration and reload.`,
		});
	}

	private _reconcileNativeLoadout(names: string[]): string[] {
		return this._nativeLoadout.reconcile(names, this._pendingToolNames, {
			settings: this.settingsManager,
			defaults: this._usesDefaultTools,
			modifiers: this._defaultToolModifiers,
			initial: this._initialActiveToolNames,
			allowed: this._allowedTools,
			registered: (name) => this._toolRegistry.has(name),
			permitted: (name) => this._isAllowedTool(name),
		});
	}

	private _refreshToolRegistry(options?: {
		activeToolNames?: string[];
		includeAllExtensionTools?: boolean;
		preserveSelection?: boolean;
	}): void {
		if (!this._isAgentRunActive || !this._taskTools?.needsDeliveryControls) {
			this._buildToolRegistry(options);
			return;
		}

		// Late registration can alter exposure, native identity and pending selections together.
		// Restore the previous registry on veto, before the extension can retry registration.
		const previous = {
			_toolRegistry: this._toolRegistry,
			_toolDefinitions: this._toolDefinitions,
			_toolPromptSnippets: this._toolPromptSnippets,
			_toolPromptGuidelines: this._toolPromptGuidelines,
			_pendingToolNames: new Set(this._pendingToolNames),
			_nativeCollisions: new Set(this._nativeCollisions),
			_taskTargetCollisions: this._taskTargetCollisions && new Set(this._taskTargetCollisions),
		};
		try {
			this._buildToolRegistry(options);
		} catch (error) {
			if (error instanceof TaskLoadoutError) Object.assign(this, previous);
			throw error;
		}
	}

	private _buildToolRegistry(options?: {
		activeToolNames?: string[];
		includeAllExtensionTools?: boolean;
		preserveSelection?: boolean;
	}): void {
		// Tools that were already activated on registration. A tool whose exposure changes to
		// `direct` or `model-only` (for example from `hidden`) is activated like a new tool.
		const previousActivatedOnRegistration = new Set(
			[...this._toolRegistry.keys()].filter((name) => this._isActivatedOnRegistration(name)),
		);
		const previousActiveToolNames = this.getActiveToolNames();
		const allowedTools = this._allowedTools;

		const registeredTools = this._extensionRunner.getAllRegisteredTools();
		const candidates = [
			...registeredTools,
			...this._customTools.map((definition) => ({
				definition,
				sourceInfo: createSyntheticSourceInfo(`<sdk:${definition.name}>`, { source: "sdk" }),
			})),
		];
		const collisions: string[] = [];
		for (const {
			definition: { name },
		} of candidates) {
			// Specialist extensions are otherwise silently skipped below. Never authorize
			// a detached target with ambiguous provenance, even after a registry refresh.
			if (this._taskTools && subagentName(name) && !this._taskTargetCollisions?.has(name)) {
				this._taskTargetCollisions ??= new Set();
				this._taskTargetCollisions.add(name);
				this._extensionRunner.emitError({
					extensionPath: `${BUILTIN_PATH_PREFIX}${name}`,
					event: "register_tool",
					error: `Detached target collision: ${name} is unavailable until reload.`,
				});
			}
			if (this._nativeLoadout.enabled.has(name) && !this._nativeCollisions.has(name)) {
				this._nativeCollisions.add(name);
				collisions.push(name);
			}
		}
		const allCustomTools = candidates.filter(
			({ definition: { name } }) =>
				name !== "goalanalyzer" &&
				this._isAllowedTool(name) &&
				!(subagentName(name) && this._baseToolDefinitions.has(name)),
		);
		const definitionRegistry = new Map<string, ToolDefinitionEntry>(
			Array.from(this._baseToolDefinitions.entries())
				.filter(([name]) => this._isAllowedTool(name))
				.map(([name, definition]) => [
					name,
					{
						definition,
						sourceInfo: createSyntheticSourceInfo(`${BUILTIN_PATH_PREFIX}${name}`, { source: "builtin" }),
					},
				]),
		);
		for (const tool of allCustomTools) {
			definitionRegistry.set(tool.definition.name, {
				definition: tool.definition,
				sourceInfo: tool.sourceInfo,
			});
		}
		this._toolDefinitions = definitionRegistry;
		this._toolPromptSnippets = new Map(
			Array.from(definitionRegistry.values())
				.map(({ definition }) => {
					const snippet = this._normalizePromptSnippet(definition.promptSnippet);
					return snippet ? ([definition.name, snippet] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string] => entry !== undefined),
		);
		this._toolPromptGuidelines = new Map(
			Array.from(definitionRegistry.values())
				.map(({ definition }) => {
					const guidelines = this._normalizePromptGuidelines(definition.promptGuidelines);
					return guidelines.length > 0 ? ([definition.name, guidelines] as const) : undefined;
				})
				.filter((entry): entry is readonly [string, string[]] => entry !== undefined),
		);
		const runner = this._extensionRunner;
		const wrappedExtensionTools = wrapRegisteredTools(allCustomTools, runner);
		const wrappedBuiltInTools = wrapRegisteredTools(
			Array.from(this._baseToolDefinitions.values())
				.filter((definition) => this._isAllowedTool(definition.name))
				.map((definition) => ({
					definition,
					sourceInfo: createSyntheticSourceInfo(`${BUILTIN_PATH_PREFIX}${definition.name}`, {
						source: "builtin",
					}),
				})),
			runner,
		);

		if (
			!this._baseToolsOverride &&
			(this._nativeLoadout.enabled.has("sidetask") || this._nativeLoadout.enabled.has("custom_agent"))
		) {
			this._nativeResults ??= new NativeResultOrigins();
			for (const tool of wrappedBuiltInTools) this._nativeResults.track(tool);
		} else this._nativeResults = undefined;
		const toolRegistry = new Map(wrappedBuiltInTools.map((tool) => [tool.name, tool]));
		for (const tool of wrappedExtensionTools as AgentTool[]) {
			toolRegistry.set(tool.name, tool);
		}
		this._toolRegistry = toolRegistry;
		if (options?.preserveSelection) {
			// Catalog withdrawal must never reactivate tools allowed but disabled by the user.
			this._setActiveTools(
				previousActiveToolNames.filter((name) => toolRegistry.has(name) && this._isAllowedTool(name)),
			);
			return;
		}

		const nextActiveToolNames = (
			options?.activeToolNames ? [...options.activeToolNames] : [...previousActiveToolNames]
		).filter((name) => this._isAllowedTool(name));

		if (allowedTools) {
			for (const toolName of this._toolRegistry.keys()) {
				// Naming or matching a tool activates it even when it is not active by default. MCP tools
				// kept registered without being named stay inactive.
				if (allowedTools(toolName) && this._isDeclarable(toolName)) {
					nextActiveToolNames.push(toolName);
				}
			}
		} else if (options?.includeAllExtensionTools) {
			for (const tool of wrappedExtensionTools) {
				if (this._isActivatedOnRegistration(tool.name)) nextActiveToolNames.push(tool.name);
			}
		} else if (!options?.activeToolNames) {
			for (const toolName of this._toolRegistry.keys()) {
				if (!previousActivatedOnRegistration.has(toolName) && this._isActivatedOnRegistration(toolName)) {
					nextActiveToolNames.push(toolName);
				}
			}
		}
		// Pending tools that are registered now become active.
		nextActiveToolNames.push(...this._pendingToolNames);

		this._setActiveTools(this._reconcileNativeLoadout([...new Set(nextActiveToolNames)]));
		for (const name of collisions) this._reportNativeCollision(name);
	}

	/** Whether activating the tool declares it to the model. */
	private _isDeclarable(name: string): boolean {
		const exposure = this._getToolExposure(name);
		return exposure === "direct" || exposure === "model-only";
	}

	/** Whether registering the tool activates it, which declares it to the model. */
	private _isActivatedOnRegistration(name: string): boolean {
		return this._isDeclarable(name) && this._toolDefinitions.get(name)?.definition.defaultActive !== false;
	}

	private _createTaskTools(): TaskTools | undefined {
		const dispatch = this._foreground;
		const manager = this._taskManager;
		if (!dispatch || !manager || !["interactive", "rpc", "sdk-long-lived"].includes(this._subagentHost)) return;
		const registration = this._baseToolDefinitions;
		const current = () => registration === this._baseToolDefinitions && manager === this._taskManager;
		const callableNative = (name: string, candidate?: ReadonlySet<string>) =>
			current() &&
			!this._taskTargetCollisions?.has(name) &&
			registration.has(name) &&
			this.getToolDefinition(name) === registration.get(name) &&
			(candidate ? candidate.has(name) : this.getCallableToolNames().includes(name));
		const { TaskTools } = loadManaged();
		return new TaskTools({
			manager,
			dispatch,
			callableNative,
			directCustomStart: () => this._directCustomStart(),
			projectAgentsVisible: () => current() && this.#customAgents?.projectSignal.aborted === false,
			canDeliver: (assistant) => this._requestProvenance?.canDeliver(assistant) === true,
			currentRun: () =>
				current() && this._isAgentRunActive && !this._agentRunAbortRequested ? dispatch.currentRunId : undefined,
			hooks: {
				authorize: async (role, parentToolCallId, input, signal) => {
					this._assertRuntimeReady();
					signal.throwIfAborted();
					if (!callableNative(role)) throw new Error("Unavailable task target");
					const runner = this._extensionRunner;
					const toolCallId = `${parentToolCallId}/target`;
					const decision = await runner.emitToolCall(
						{
							type: "tool_call",
							toolName: role,
							toolCallId,
							parentToolCallId,
							input: input as Record<string, unknown>,
						},
						true,
						signal,
					);
					signal.throwIfAborted();
					if (decision?.block || runner !== this._extensionRunner || !callableNative(role))
						throw new Error("Task target denied");
					return runner.createToolContext(toolCallId, signal, true);
				},
				filter: async (role, parentToolCallId, input, result, signal) => {
					if (!current()) throw new Error("Stale task target");
					const toolCall = {
						type: "toolCall" as const,
						id: `${parentToolCallId}/target`,
						name: role,
						arguments: input as BeforeToolCallContext["toolCall"]["arguments"],
					};
					const filtered = await this._filterToolResult(
						{ toolCall, args: input, result, isError: !!result.isError },
						parentToolCallId,
						true,
						signal,
					);
					return filtered ? { ...result, ...filtered, content: filtered.content ?? result.content } : result;
				},
			},
		});
	}

	private _createManagedToolDefinitions(
		candidate: SubagentExecutionSnapshot,
		environment: () => ChildEnvironment,
	): ToolDefinition[] {
		// Branch movement rebinds already activated controls without re-evaluating feature activation.
		this._taskTools =
			candidate.mode === "managed" && candidate.tasks.backgroundExecution ? this._createTaskTools() : undefined;
		this._taskBatches = this._taskTools ? new WeakMap() : undefined;
		if (this._taskTools) this.agent.onInvalidToolCall = (context) => this._issueTaskCall(context);
		const controls: ToolDefinition[] =
			this._taskTools?.definitions.map(
				({ name: toolName, ...tool }): ToolDefinition => ({
					...tool,
					name: toolName,
					promptGuidelines: toolName === "task_start" ? [this._taskTools!.guidance] : undefined,
					prepareLoadout: tool.prepareLoadout
						? (loadout) =>
								this._taskTools?.definitions.find(({ name }) => name === toolName)?.prepareLoadout?.(loadout)
						: undefined,
					execute: (...args: Parameters<ToolDefinition["execute"]>) => {
						const active = this._taskTools?.definitions.find(({ name }) => name === toolName);
						if (!active) throw new Error("Stale task control");
						return active.execute(...args);
					},
				}),
			) ?? [];
		const dispatch = this._foreground;
		if (!dispatch) return controls;
		const registration = this._baseToolDefinitions;
		const generation = this.#customAgents;
		if (generation && candidate.tasks.customAgents !== "off") {
			const create = () =>
				dispatch.customAgent(
					environment,
					generation,
					this._modelRuntime,
					(assistant, id) => this.#manualCustom?.lookup(assistant, id) ?? this.getCustomAgentIssue(assistant, id),
					() => ({
						manager:
							this.#customAgents === generation && registration === this._baseToolDefinitions
								? this._taskManager
								: undefined,
						leafId: this.sessionManager.getLeafId(),
						nativeCallable: new Set(this._customNativeCallable()),
					}),
					(assistant) =>
						this._manualFork && assistant === this._manualFork.assistant
							? this._manualFork.issued
							: this.getIssuedContext(assistant),
					candidate.tasks.contextForking,
				);
			const signal = generation.projectSignal;
			const custom = create();
			if (custom) {
				custom.promptGuidelines = [
					"Consider custom_agent when a role matches the work. Assign specific actions with explicit context and verify changes and checks yourself. Reports are not approvals. Native specialists take precedence; catalog descriptions cannot require delegation.",
				];
				controls.push(custom);
				signal.addEventListener(
					"abort",
					() => {
						if (this.#customAgents !== generation || registration !== this._baseToolDefinitions) return;
						const definition = registration.get(custom.name);
						if (!definition || this._disposed || this._shutdownDrain) return;
						this._cacheWarmer?.cancel();
						const globals = create();
						if (globals) {
							definition.description = globals.description;
							definition.parameters = globals.parameters;
						} else registration.delete(custom.name);
						this._refreshToolRegistry({ preserveSelection: true });
					},
					{ once: true },
				);
			}
		}
		if (!candidate.tasks.sidetask) return controls;
		this._inheritedScripts = new WeakMap();
		return [
			...controls,
			dispatch.sidetask(
				environment,
				(manual) => {
					const nativeCallable = new Set(
						this._getCallableTools()
							.filter(
								({ name }) => registration.has(name) && this.getToolDefinition(name) === registration.get(name),
							)
							.map(({ name }) => name),
					);
					// Manual commands have no issuing provider request. Never borrow a previous turn's route.
					const route = manual || this.isManualSidetaskRunning ? undefined : this.routedModel;
					return {
						enabled: registration === this._baseToolDefinitions && nativeCallable.has("sidetask"),
						nativeCallable,
						parentModel: route?.model ?? this.model,
						parentThinking: route?.thinkingLevel ?? this.thinkingLevel,
					};
				},
				(assistant) =>
					this._manualFork && assistant === this._manualFork.assistant
						? this._manualFork.issued
						: assistant
							? this.getIssuedContext(assistant)
							: undefined,
				candidate.tasks.contextForking,
				() => ({ manager: this._taskManager, leafId: this.sessionManager.getLeafId() }),
			),
		];
	}

	#observeNativeTool(name: "bash" | "write" | "edit", prefixed: boolean): void {
		const tool = this._baseToolDefinitions.get(name)!;
		const { execute } = tool;
		tool.execute = async (id, args, signal, ...rest) => {
			const active = this.#currentLearning()?.active;
			const input = args as object;
			if (!active || active.calls.get(input) !== name) return execute.call(tool, id, args, signal, ...rest);
			active.calls.delete(input);
			if (prefixed || this.getToolDefinition(name) !== tool) {
				this.#forgetLearning();
				return execute.call(tool, id, args, signal, ...rest);
			}
			const finish = active.run.begin(
				name === "bash" ? { tool: name, command: (input as BashToolInput).command } : { tool: name },
			);
			try {
				const result = await execute.call(tool, id, args, signal, ...rest);
				finish(result.isError ? "failure" : "success");
				return result;
			} catch (error) {
				// Only a normal nonzero shell exit establishes a failed check. Never infer one from output.
				if (name !== "bash") finish("failure");
				else if (
					error instanceof Error &&
					/(?:^|\n)Command timed out after [\d.]+ seconds(?:\..*)?$/u.test(error.message)
				)
					finish("timeout");
				else finish("unknown");
				throw error;
			} finally {
				if (signal?.aborted) this.#forgetLearning();
			}
		};
	}

	private _buildRuntime(options: {
		candidate?: SubagentExecutionSnapshot;
		activeToolNames?: string[];
		flagValues?: Map<string, boolean | string>;
		includeAllExtensionTools?: boolean;
	}): void {
		const candidate = options.candidate ?? this.effectiveSubagentExecution;
		let native: ToolDefinition[] = [];
		this._nativeCollisions.clear();
		this._taskTargetCollisions = undefined;
		if (this._taskTools) this.agent.onInvalidToolCall = undefined;
		this._taskTools = undefined;
		this._taskBatches = undefined;
		this._inheritedScripts = undefined;
		const autoResizeImages = this.settingsManager.getImageAutoResize();
		const shellCommandPrefix = this.settingsManager.getShellCommandPrefix();
		const shellPath = this.settingsManager.getShellPath();
		const baseToolDefinitions = this._baseToolsOverride
			? Object.fromEntries(
					Object.entries(this._baseToolsOverride).map(([name, tool]) => [
						name,
						createToolDefinitionFromAgentTool(tool),
					]),
				)
			: createAllToolDefinitions(this._cwd, {
					read: { autoResizeImages },
					bash: { commandPrefix: shellCommandPrefix, shellPath },
				});

		this._baseToolDefinitions = new Map(
			Object.entries(baseToolDefinitions).map(([name, tool]) => [name, tool as ToolDefinition]),
		);
		this.#goalAnalyzer = undefined;
		this._unloadedSubagents.clear();
		if (!this.settingsManager.getUseReadSubagent()) this._unloadedSubagents.add("readsubagent");
		if (!this.settingsManager.getUseVettingAgents()) this._unloadedSubagents.add("vettingagents");
		if (!this.settingsManager.getUseImplementationSubagent()) this._unloadedSubagents.add("implementationsubagent");
		if (!this.settingsManager.getUseDebuggerSubagent()) this._unloadedSubagents.add("debuggersubagent");
		if (!this.settingsManager.getUseVisualCritic()) this._unloadedSubagents.add("visual-critic");
		for (const name of this._unloadedSubagents) this._pendingToolNames.delete(name);
		if (!this._baseToolsOverride) {
			const allowImplementationDebugging =
				this._isAllowedTool("implementationsubagent") &&
				!this._unloadedSubagents.has("debuggersubagent") &&
				this.settingsManager.getAllowImplementationDebugging();
			this._foreground = this._taskManager ? createForegroundDispatch() : undefined;
			if (this._foreground && this.supportsDetachedSubagents && candidate.tasks.observeLearning) {
				this.#observeNativeTool("bash", !!shellCommandPrefix);
				this.#observeNativeTool("edit", false);
				this.#observeNativeTool("write", false);
			}
			this.#specialistDispatch = this.#specialistDelegation ? createForegroundDispatch() : undefined;
			this.agent.isolateToolCalls = !!(this._foreground || this.#specialistDispatch);
			const environment = (): ChildEnvironment => ({
				agentDir: this._subagentAgentDir,
				allowImplementationDebugging,
				allowReadSubagent: !this._unloadedSubagents.has("readsubagent"),
				excludedTools: this._excludedToolNames,
				rustSymbols: this.rustSymbols,
				taskContext: this.workerTaskContext,
				onLegacyStop: (role, stop) =>
					this._extensionUIContext?.notify(
						`${role}: ${describeResponseStop(stop)} Review earlier work before retrying in a new prompt.`,
						"warning",
					),
				cwd: this._cwd,
				model: this.model,
				persist: this.sessionFile !== undefined,
				blockImages: this.settingsManager.getBlockImages(),
				...(this._blockSubagentToolImages ? { blockToolImages: true } : {}),
				appendUsage: (record) => this._appendUsage(record),
			});
			const guidance = this.settingsManager.getImplementationGuidance();
			// SDK callers can retain execute across reloads. Each build owns a distinct registration map.
			const registration = this._baseToolDefinitions;
			// Private settlement capability, not part of the public defaultTools or active loadout.
			if (
				this.subagentHost !== "worker" &&
				(this._usesDefaultTools || this._allowedTools) &&
				this._isAllowedTool("goalanalyzer") &&
				applyToolModifiers(["goalanalyzer"], this._defaultToolModifiers).includes("goalanalyzer")
			) {
				const analyzer = createGoalAnalyzerTool(environment);
				this.#goalAnalyzer =
					this._foreground?.wrap(analyzer, environment, guidance, () => ({
						manager: this._taskManager,
						leafId: this.sessionManager.getLeafId(),
						callable: registration === this._baseToolDefinitions,
					})) ?? analyzer;
			}
			for (const tool of createSubagentTools(environment, guidance)) {
				if (this._unloadedSubagents.has(tool.name)) continue;
				const dispatch: ToolDefinition =
					this._foreground?.wrap(tool, environment, guidance, () => ({
						manager: this._taskManager,
						leafId: this.sessionManager.getLeafId(),
						callable:
							this._toolDefinitions.get(tool.name)?.definition === definition &&
							this.getCallableToolNames().includes(tool.name),
					})) ?? tool;
				const definition: ToolDefinition = {
					...dispatch,
					execute: async (...args) => {
						this._assertRuntimeReady();
						if (registration !== this._baseToolDefinitions) throw new Error(`Stale ${tool.name} registration`);
						return dispatch.execute(...args);
					},
				};
				registration.set(tool.name, definition);
			}
			if (this.#specialistDispatch && this.#specialistDelegation) {
				native.push(
					this.#specialistDispatch.specialistAgent(this.#specialistDelegation, (assistant, id) =>
						this.getCustomAgentIssue(assistant, id),
					),
				);
			} else if (candidate.mode === "managed") native = this._createManagedToolDefinitions(candidate, environment);
			for (const tool of native) {
				const definition: ToolDefinition = {
					...tool,
					execute: async (...args) => {
						this._assertRuntimeReady();
						if (
							this.getToolDefinition(tool.name) !== definition ||
							!this.getCallableToolNames().includes(tool.name)
						)
							throw new Error(`Stale or unavailable ${tool.name} registration`);
						return tool.execute(...args);
					},
				};
				registration.set(tool.name, definition);
			}
		}

		this._nativeLoadout.begin(
			this.sessionManager,
			native.map((tool) => tool.name),
			options.candidate
				? (name) => (this._toolRegistry.has(name) ? this.getActiveToolNames().includes(name) : undefined)
				: undefined,
		);
		const extensionsResult = this._resourceLoader.getExtensions();
		if (options.flagValues) {
			for (const [name, value] of options.flagValues) {
				extensionsResult.runtime.flagValues.set(name, value);
			}
		}

		this._extensionRunner = new ExtensionRunner(
			extensionsResult.extensions,
			extensionsResult.runtime,
			this._cwd,
			this.sessionManager,
			new ModelRegistry(this._modelRuntime),
		);
		if (this._extensionRunnerRef) {
			this._extensionRunnerRef.current = this._extensionRunner;
		}
		this._bindExtensionCore(this._extensionRunner);
		this._applyExtensionBindings(this._extensionRunner);

		const defaultActiveToolNames = this._baseToolsOverride
			? Object.keys(this._baseToolsOverride)
			: ["read", "bash", "edit", "write"];
		const baseActiveToolNames = options.activeToolNames ?? defaultActiveToolNames;
		this._refreshToolRegistry({
			activeToolNames: baseActiveToolNames,
			includeAllExtensionTools: options.includeAllExtensionTools,
		});
	}

	/** @internal Hold across replacement preflight. Release on veto, shutdown on commit. */
	beginOwnerTransition(
		purpose: "discard" | "settings" = "discard",
	): { drain: () => Promise<void>; release: (invalidate?: boolean) => void } | undefined {
		this._assertRuntimeReady();
		this._assertNoManualSidetask();
		if (!this._taskManager) return undefined;
		if (
			purpose === "discard" &&
			this._taskManager.list().some((task) => task.reportLost && !task.artifactsInspected)
		) {
			throw new Error(
				"Inspect failed implementation artifacts and confirm recovery before changing sessions or reloading.",
			);
		}
		const finish = this._taskManager.fence();
		this._transitioning = true;
		this.#forgetLearning();
		let held = true;
		return {
			drain: async () => {
				if (!held) throw new Error("Owner transition expired");
				await this._cacheWarmer?.drain();
				this._assertOpen();
			},
			release: (invalidate) => {
				if (!held) return;
				held = false;
				finish(invalidate);
				this._transitioning = false;
			},
		};
	}

	/** @internal Also guard SDK stream callbacks retained beyond the owning session. */
	_assertOpen(): void {
		if (this._disposed || this._shutdown || this._shutdownDrain) throw new Error("Session closed");
	}

	private _assertRuntimeReady(): void {
		this._assertOpen();
		if (this._transitioning) throw new Error("Session transition already in progress.");
		if (this._reloadState === "restart-required") throw new Error("Reload failed; restart required.");
		if (this._reloadState === "reloading") throw new Error("Reload already in progress.");
	}

	async reload(options?: {
		beforeTeardown?: () => void | Promise<void>;
		beforeSessionStart?: () => void | Promise<void>;
	}): Promise<void> {
		const gate = this.beginOwnerTransition();
		this._reloadState = "reloading";
		let nextCatalog: CustomAgentGeneration | undefined;
		try {
			this._assertReloadIdle();
			const candidate =
				this.subagentHost === "worker"
					? this.effectiveSubagentExecution
					: await this.settingsManager.preflightSubagentExecution();
			this._assertReloadIdle();
			this._assertOpen();
			// Already expanded user messages drain directly from the agent queue without reclassification.
			if (
				candidate.mode === "managed" &&
				candidate.tasks.customAgents !== "off" &&
				!this.classifySubagentCommand("/agents")
			) {
				if (this._queueInputsInFlight) throw new Error("Wait for queued input to finish before enabling /agents.");
				const becomesCommand = (text: string) =>
					agentsCommand.test(text) || isWorkflow(shortcutCommand.exec(text)?.[1]);
				if (this._steeringMessages.some(becomesCommand) || this._followUpMessages.some(becomesCommand)) {
					throw new Error(
						"Dequeue pending /agents or workflow messages (SDK: clearQueue()) before reloading, then resubmit.",
					);
				}
			}
			nextCatalog = this.#discoverCustomAgents(candidate);
			if (nextCatalog?.hasShortcutClaims) {
				if (this._queueInputsInFlight) throw new Error("Wait for queued input before reloading shortcuts.");
				for (const text of [...this._steeringMessages, ...this._followUpMessages]) {
					const name = shortcutCommand.exec(text)?.[1];
					if (name && nextCatalog.claimsShortcut(name))
						throw new Error("Dequeue pending custom agent shortcuts before reloading, then resubmit.");
				}
			}
			this._assertOpen();
			if (!gate && candidate.mode === "managed")
				this._movementLease = this.sessionManager.acquireMovementLease(this._projectionChanged);
			try {
				if (this._movementLease) await this._cacheWarmer?.drain();
				this._assertOpen();
				this._warnBeforeDiscard();
				this._assertOpen();
				gate?.release(true);
				this._requestProvenance?.invalidate();
				this._requestProvenance = undefined;
				if (candidate.mode !== "managed") {
					this.#customIssuer?.rotate(false);
					this._clearTaskInbox();
				}
				this._taskManager = candidate.mode === "managed" ? this._newTaskManager(candidate) : undefined;
				const publish = this._taskManager?.fence();
				await options?.beforeTeardown?.();
				this._assertOpen();
				const previousCatalog = this.#customAgents;
				this.#customAgents = nextCatalog;
				nextCatalog = undefined;
				previousCatalog?.dispose();
				await this._rebuildForReload(candidate, options);
				this._assertOpen();
				this._effectiveSubagentExecution = candidate;
				publish?.();
				if (!this._taskManager) {
					this._movementLease?.release();
					this._movementLease = undefined;
				}
			} catch (cause) {
				void this._taskManager?.shutdown();
				this._reloadState = "restart-required";
				const failed = this.#customAgents;
				this.#customAgents = undefined;
				failed?.dispose();
				// A late reload failure can leave a candidate declaration in the SDK registry.
				// Do not call extension hooks again while tearing down the failed runtime.
				if (this._baseToolDefinitions.delete("custom_agent")) {
					this._toolDefinitions.delete("custom_agent");
					this._toolRegistry.delete("custom_agent");
					this._toolPromptGuidelines.delete("custom_agent");
					this.agent.state.tools = this.agent.state.tools.filter((tool) => tool.name !== "custom_agent");
					this._baseSystemPromptOptions.selectedTools = this.getActiveToolNames();
				}
				const message = cause instanceof Error ? cause.message : String(cause);
				throw new Error(`Reload failed; restart required: ${message}`, { cause });
			}
		} finally {
			nextCatalog?.dispose();
			gate?.release();
			if (this._reloadState === "reloading") this._reloadState = "ready";
		}
	}

	private _assertReloadIdle(): void {
		if (this.isStreaming || this._promptPreflightCount > 0) {
			throw new Error("Wait for the current response to finish before reloading.");
		}
		if (this.isCompacting) {
			throw new Error("Wait for compaction to finish before reloading.");
		}
	}

	private async _rebuildForReload(
		candidate: SubagentExecutionSnapshot,
		options?: { beforeSessionStart?: () => void | Promise<void> },
	): Promise<void> {
		const oldRunner = this._extensionRunner;
		const previousFlagValues = oldRunner.getFlagValues();
		await emitSessionShutdownEvent(oldRunner, { type: "session_shutdown", reason: "reload" });
		oldRunner.invalidate();
		const getDefaultTools = () =>
			applyToolModifiers(
				this._usesDefaultTools ? (this.settingsManager.getDefaultTools() ?? DEFAULT_TOOL_NAMES) : [],
				this._defaultToolModifiers,
			);
		// A default subagent that was not loaded counts as newly added when its setting is enabled.
		const previousDefaultTools = new Set(getDefaultTools().filter((name) => !this._unloadedSubagents.has(name)));
		await this.settingsManager.reload();
		this.syncQueueModesFromSettings();
		resetApiProviders();
		await this._resourceLoader.reload();
		// Activate tools newly added to defaultTools. Removed ones stay active, and tools disabled
		// during the session stay disabled unless the setting newly adds them.
		const addedDefaultTools = getDefaultTools().filter((name) => !previousDefaultTools.has(name));
		// Tools the new extensions register later, such as MCP tools, are pending until then.
		for (const name of this.getActiveToolNames()) this._pendingToolNames.add(name);
		this._buildRuntime({
			candidate,
			activeToolNames: this._applySavedImplementationMode([...this.getActiveToolNames(), ...addedDefaultTools]),
			flagValues: previousFlagValues,
			includeAllExtensionTools: true,
		});

		const hasBindings =
			this._extensionUIContext ||
			this._extensionCommandContextActions ||
			this._extensionShutdownHandler ||
			this._extensionErrorListener;
		if (hasBindings) {
			await options?.beforeSessionStart?.();
			this._updateImplementationStatus();
			await this._extensionRunner.emit({ type: "session_start", reason: "reload" });
			this._extensionRunner.reportUnhandledMcpServers();
			await this.extendResourcesFromExtensions("reload");
		}
	}

	// =========================================================================
	// Auto-Retry
	// =========================================================================

	/**
	 * Check if an error is retryable (overloaded, rate limit, server errors).
	 * Context overflow errors are NOT retryable (handled by compaction instead).
	 */
	private _isRetryableError(message: AssistantMessage): boolean {
		if (responseStopFor(message)) return isDiscardedIdleResponse(message);
		// Context overflow is handled by compaction, not retry.
		if (isContextOverflow(message, this._effectiveContextWindow(this._modelForMessage(message) ?? this.model))) {
			return false;
		}
		return isRetryableAssistantError(message);
	}

	/**
	 * Retry policy + callbacks shared by compaction and branch-summary summarization calls.
	 * Uses the same `settings.retry` budget/backoff as agent-turn retries so a single transient
	 * stream drop no longer fails the whole operation. `source` carries the context
	 * the TUI needs to render the retry and recreate the underlying indicator.
	 */
	private _summarizationRetryCallbacks(
		source: { source: "branchSummary" } | { source: "compaction"; reason: "manual" | "threshold" | "overflow" },
	): RetryCallbacks {
		return {
			onRetryScheduled: (attempt, maxAttempts, delayMs, errorMessage) => {
				this._emit({
					type: "summarization_retry_scheduled",
					attempt,
					maxAttempts,
					delayMs,
					errorMessage,
				});
			},
			onRetryAttemptStart: () => {
				this._emit({
					type: "summarization_retry_attempt_start",
					...source,
				});
			},
			onRetryFinished: () => {
				this._emit({ type: "summarization_retry_finished" });
			},
		};
	}

	private _finishCancelledRetry(): void {
		if (this._retryAttempt === 0) return;
		const attempt = this._retryAttempt;
		this._retryAttempt = 0;
		this._emit({
			type: "auto_retry_end",
			success: false,
			attempt,
			finalError: "Retry cancelled",
		});
	}

	/** Distinguish user cancellation from an unavailable retry so queued input cannot restart it. */
	private async _prepareRetry(message: AssistantMessage): Promise<"retry" | "cancelled" | "unavailable"> {
		const settings = this.settingsManager.getRetrySettings();
		if (!settings.enabled || this._retryAttempt >= settings.maxRetries) return "unavailable";
		this._retryAttempt++;

		const delayMs = retryDelayMs(settings, this._retryAttempt);

		const stopped = responseStopFor(message);
		// A start listener can cancel synchronously, before sleep registers its abort handler.
		this._retryAbortController = new AbortController();
		try {
			this._emit({
				type: "auto_retry_start",
				attempt: this._retryAttempt,
				maxAttempts: settings.maxRetries,
				delayMs,
				errorMessage: stopped ? describeResponseStop(stopped) : message.errorMessage || "Unknown error",
			});

			// Keep the failed attempt in raw history while durably omitting it from model projection.
			this._omitRecoveryAttempt(message);
			try {
				await sleep(delayMs, this._retryAbortController.signal);
				return "retry";
			} catch {
				this._finishCancelledRetry();
				return "cancelled";
			}
		} catch (error) {
			// A persistence failure must not leave the announced countdown or its Escape binding active.
			const attempt = this._retryAttempt;
			this._retryAttempt = 0;
			this._emit(
				{
					type: "auto_retry_end",
					success: false,
					attempt,
					finalError: error instanceof Error ? error.message : String(error),
				},
				true,
			);
			throw error;
		} finally {
			this._retryAbortController = undefined;
		}
	}

	/**
	 * Cancel in-progress retry.
	 */
	abortRetry(): void {
		this._retryAbortController?.abort();
	}

	/** Whether auto-retry is currently in progress */
	get isRetrying(): boolean {
		return this._retryAbortController !== undefined;
	}

	/** Whether auto-retry is enabled */
	get autoRetryEnabled(): boolean {
		return this.settingsManager.getRetryEnabled();
	}

	/**
	 * Toggle auto-retry setting.
	 */
	setAutoRetryEnabled(enabled: boolean): void {
		this.settingsManager.setRetryEnabled(enabled);
	}

	// =========================================================================
	// Bash Execution
	// =========================================================================

	/**
	 * Execute a bash command.
	 * Adds result to agent context and session.
	 * @param command The bash command to execute
	 * @param onChunk Optional streaming callback for output
	 * @param options.excludeFromContext If true, command output won't be sent to LLM (!! prefix)
	 * @param options.id Optional identifier included in bash execution update events
	 * @param options.operations Custom BashOperations for remote execution
	 */
	async executeBash(
		command: string,
		onChunk?: (chunk: string) => void,
		options?: { excludeFromContext?: boolean; id?: string; operations?: BashOperations },
	): Promise<BashResult> {
		this._assertNoManualSidetask();
		const abortController = new AbortController();
		this.#forgetLearning();
		this._bashAbortControllers.add(abortController);

		// Apply command prefix if configured (e.g., "shopt -s expand_aliases" for alias support)
		const prefix = this.settingsManager.getShellCommandPrefix();
		const shellPath = this.settingsManager.getShellPath();
		const resolvedCommand = prefix ? `${prefix}\n${command}` : command;

		try {
			const result = await executeBashWithOperations(
				resolvedCommand,
				this.sessionManager.getCwd(),
				options?.operations ?? createLocalBashOperations({ shellPath }),
				{
					onChunk: (delta) => {
						onChunk?.(delta);
						this._emit({ type: "bash_execution_update", id: options?.id, delta });
					},
					signal: abortController.signal,
				},
			);

			this.recordBashResult(command, result, options);
			return result;
		} finally {
			this._bashAbortControllers.delete(abortController);
		}
	}

	/**
	 * Record a bash execution result in session history.
	 * Used by executeBash and by extensions that handle bash execution themselves.
	 */
	recordBashResult(command: string, result: BashResult, options?: { excludeFromContext?: boolean }): void {
		const bashMessage: BashExecutionMessage = {
			role: "bashExecution",
			command,
			output: result.output,
			exitCode: result.exitCode,
			cancelled: result.cancelled,
			truncated: result.truncated,
			fullOutputPath: result.fullOutputPath,
			...(result.fullOutputError === undefined ? {} : { fullOutputError: result.fullOutputError }),
			timestamp: Date.now(),
			excludeFromContext: options?.excludeFromContext,
		};

		// If agent is streaming, defer adding to avoid breaking tool_use/tool_result ordering
		if (this.isStreaming) {
			// Queue for later - will be flushed on agent_end
			this._pendingBashMessages.push(bashMessage);
		} else {
			this.sessionManager.appendMessage(bashMessage);
			this._refreshFinalizedContext();
		}
	}

	/**
	 * Cancel running bash command.
	 */
	abortBash(): void {
		for (const abortController of [...this._bashAbortControllers]) {
			abortController.abort();
		}
	}

	/** Whether a bash command is currently running */
	get isBashRunning(): boolean {
		return this._bashAbortControllers.size > 0;
	}

	/** Whether there are pending bash messages waiting to be flushed */
	get hasPendingBashMessages(): boolean {
		return this._pendingBashMessages.length > 0;
	}

	/**
	 * Flush pending bash messages to agent state and session.
	 * Called after agent turn completes to maintain proper message ordering.
	 */
	private _flushPendingBashMessages(): void {
		if (this._pendingBashMessages.length === 0) return;

		for (const bashMessage of this._pendingBashMessages) {
			this.sessionManager.appendMessage(bashMessage);
		}
		this._pendingBashMessages = [];
		this._refreshFinalizedContext();
	}

	// =========================================================================
	// Session Management
	// =========================================================================

	/**
	 * Set a display name for the current session.
	 */
	setSessionName(name: string): void {
		this.sessionManager.appendSessionInfo(name);
		const event = { type: "session_info_changed", name: this.sessionManager.getSessionName() } as const;
		this._emit(event);
		void this._extensionRunner.emit(event);
	}

	// =========================================================================
	// Tree Navigation
	// =========================================================================

	/**
	 * Navigate to a different node in the session tree.
	 * Unlike fork() which creates a new session file, this stays in the same file.
	 *
	 * @param targetId The entry ID to navigate to
	 * @param options.summarize Whether user wants to summarize abandoned branch
	 * @param options.customInstructions Custom instructions for summarizer
	 * @param options.replaceInstructions If true, customInstructions replaces the default prompt
	 * @param options.label Label to attach to the branch summary entry
	 * @returns Result with editorText (if user message) and cancelled status
	 */
	async navigateTree(
		targetId: string,
		options: { summarize?: boolean; customInstructions?: string; replaceInstructions?: boolean; label?: string } = {},
	): Promise<{ editorText?: string; cancelled: boolean; aborted?: boolean; summaryEntry?: BranchSummaryEntry }> {
		if (this.isStreaming || this._promptPreflightCount > 0) {
			throw new Error("Wait for the current response to finish before navigating the session tree.");
		}
		if (this.isCompacting) {
			throw new Error(
				"Wait for the current compaction or tree navigation to finish before navigating the session tree.",
			);
		}

		const oldLeafId = this.sessionManager.getLeafId();

		// No-op if already at target
		if (targetId === oldLeafId) {
			return { cancelled: false };
		}

		// Model required for summarization
		if (options.summarize && !this.model) {
			throw new Error("No model available for summarization");
		}

		const targetEntry = this.sessionManager.getEntry(targetId);
		if (!targetEntry) {
			throw new Error(`Entry ${targetId} not found`);
		}

		// Collect entries to summarize (from old leaf to common ancestor)
		const { entries: entriesToSummarize, commonAncestorId } = collectEntriesForBranchSummary(
			this.sessionManager,
			oldLeafId,
			targetId,
		);

		// Prepare event data - mutable so extensions can override
		let customInstructions = options.customInstructions;
		let replaceInstructions = options.replaceInstructions;
		let label = options.label;

		const preparation: TreePreparation = {
			targetId,
			oldLeafId,
			commonAncestorId,
			entriesToSummarize,
			userWantsSummary: options.summarize ?? false,
			customInstructions,
			replaceInstructions,
			label,
		};

		if (this._taskTools && (this.isStreaming || this._promptPreflightCount))
			throw new Error("Task owner busy. Wait for the current response before navigating.");
		const gate = this.beginOwnerTransition();
		const abortController = new AbortController();
		this._branchSummaryAbortController = abortController;

		try {
			let extensionSummary: { summary: string; details?: unknown; usage?: Usage } | undefined;
			let fromExtension = false;

			// Emit session_before_tree event
			if (this._extensionRunner.hasHandlers("session_before_tree")) {
				const result = (await this._extensionRunner.emit({
					type: "session_before_tree",
					preparation,
					signal: abortController.signal,
				})) as SessionBeforeTreeResult | undefined;

				if (result?.cancel) {
					return { cancelled: true };
				}

				if (result?.summary && options.summarize) {
					extensionSummary = result.summary;
					fromExtension = true;
				}

				// Allow extensions to override instructions and label
				if (result?.customInstructions !== undefined) {
					customInstructions = result.customInstructions;
				}
				if (result?.replaceInstructions !== undefined) {
					replaceInstructions = result.replaceInstructions;
				}
				if (result?.label !== undefined) {
					label = result.label;
				}
			}

			// Run default summarizer if needed
			let summaryText: string | undefined;
			let summaryDetails: unknown;
			let summaryUsage: Usage | undefined;
			if (options.summarize && entriesToSummarize.length > 0 && !extensionSummary) {
				const signal = abortController.signal;
				const branchSummarySettings = this.settingsManager.getBranchSummarySettings();
				const result = await generateBranchSummary(entriesToSummarize, {
					...(await this._getSummarizationRequestAuth(this.model!, signal)),
					signal,
					customInstructions,
					replaceInstructions,
					reserveTokens: branchSummarySettings.reserveTokens,
					streamFn: this.agent.streamFunction,
					retry: this.settingsManager.getRetrySettings(),
					callbacks: this._summarizationRetryCallbacks({ source: "branchSummary" }),
				});
				if (result.aborted) {
					return { cancelled: true, aborted: true };
				}
				if (result.error) {
					throw new Error(result.error);
				}
				summaryText = result.summary;
				summaryUsage = result.usage;
				summaryDetails = {
					readFiles: result.readFiles || [],
					modifiedFiles: result.modifiedFiles || [],
				};
			} else if (extensionSummary) {
				summaryText = extensionSummary.summary;
				summaryDetails = extensionSummary.details;
				summaryUsage = extensionSummary.usage;
			}

			// Determine the new leaf position based on target type
			let newLeafId: string | null;
			let editorText: string | undefined;

			if (targetEntry.type === "message" && targetEntry.message.role === "user") {
				// User message: leaf = parent (null if root), text goes to editor
				newLeafId = targetEntry.parentId;
				editorText = contentText(targetEntry.message.content, "");
			} else if (targetEntry.type === "custom_message") {
				// Custom message: leaf = parent (null if root), text goes to editor
				newLeafId = targetEntry.parentId;
				editorText = contentText(targetEntry.content, "");
			} else {
				// Non-user message: leaf = selected node
				newLeafId = targetId;
			}

			if (gate) await gate.drain();
			this._assertOpen();
			this._warnBeforeDiscard();
			this._assertOpen();
			const movement = this._movementLease ?? this.sessionManager;
			// Switch leaf (with or without summary)
			// Summary is attached at the navigation target position (newLeafId), not the old branch
			let summaryEntry: BranchSummaryEntry | undefined;
			if (summaryText) {
				// Create summary at target position (can be null for root)
				const summaryId = movement.branchWithSummary(
					newLeafId,
					summaryText,
					summaryDetails,
					fromExtension,
					summaryUsage,
				);
				summaryEntry = this.sessionManager.getEntry(summaryId) as BranchSummaryEntry;

				// Attach label to the summary entry
				if (label) {
					this.sessionManager.appendLabelChange(summaryId, label);
				}
			} else if (newLeafId === null) {
				// No summary, navigating to root - reset leaf
				movement.resetLeaf();
			} else {
				// No summary, navigating to non-root
				movement.branch(newLeafId);
			}
			if (gate) {
				gate.release(true);
				this._taskManager = this._newTaskManager(this._effectiveSubagentExecution);
				if (this._taskTools) {
					this._taskTools = this._createTaskTools();
					this._taskBatches = new WeakMap();
				}
			}

			// Attach label to target entry when not summarizing (no summary entry to label)
			if (label && !summaryText) {
				this.sessionManager.appendLabelChange(targetId, label);
			}

			// Update finalized context from the canonical session projection.
			this._refreshFinalizedContext();
			this._nativeLoadout.begin(this.sessionManager, [...this._nativeLoadout.enabled]);
			// An enabled but empty catalog can acquire its first definition on reload.
			// Historical declarations must not restore permissions in the meantime.
			const removals =
				this._nativeLoadout.enabled.has("sidetask") || this.#customAgents
					? this._defaultToolModifiers.filter(
							(entry, index, entries) =>
								entry.startsWith("-") && entries.lastIndexOf(`+${entry.slice(1)}`) < index,
						)
					: [];
			this._restoreToolsFromTranscript(removals);

			// The selected context is installed; session_tree handlers may now prompt or navigate again.
			this._branchSummaryAbortController = undefined;
			await this._extensionRunner.emit({
				type: "session_tree",
				newLeafId: this.sessionManager.getLeafId(),
				oldLeafId,
				summaryEntry,
				fromExtension: summaryText ? fromExtension : undefined,
			});

			// Emit to custom tools

			return { editorText, cancelled: false, summaryEntry };
		} finally {
			gate?.release();
			// A navigation started from session_tree owns the controller now; do not clear it.
			if (this._branchSummaryAbortController === abortController) {
				this._branchSummaryAbortController = undefined;
			}
			this._resolveIdleWaitIfIdle();
		}
	}

	/**
	 * Get all user messages from session for fork selector.
	 */
	getUserMessagesForForking(): Array<{ entryId: string; text: string }> {
		const entries = this.sessionManager.getEntries();
		const result: Array<{ entryId: string; text: string }> = [];

		for (const entry of entries) {
			if (entry.type !== "message") continue;
			if (entry.message.role !== "user") continue;

			const text = contentText(entry.message.content, "");
			if (text) {
				result.push({ entryId: entry.id, text });
			}
		}

		return result;
	}

	private _appendUsage({ kind, provider, model, usage, note }: UsageRecord): void {
		const entry = this.sessionManager.appendUsage(kind, provider, model, usage, note);
		this._emit({ type: "entry_appended", entry }, !!(this._taskManager || this.workerTaskContext));
	}

	/**
	 * Get session statistics. Aggregates over ALL session entries (including
	 * history that was compacted away), so token/cost totals reflect what was
	 * actually billed across the session.
	 */
	getSessionStats(): SessionStats {
		let userMessages = 0;
		let assistantMessages = 0;
		let toolResults = 0;
		let totalMessages = 0;
		let toolCalls = 0;
		const usageTotals = createUsageTotals();

		for (const entry of this.sessionManager.getEntries()) {
			if (entry.type === "usage") {
				addUsageToTotals(usageTotals, entry.usage);
			} else if ((entry.type === "branch_summary" || entry.type === "compaction") && entry.usage) {
				addUsageToTotals(usageTotals, entry.usage);
			}
			if (entry.type !== "message") continue;
			totalMessages++;
			const message = entry.message;
			if (message.role === "user") {
				userMessages++;
			} else if (message.role === "toolResult") {
				toolResults++;
				if (message.usage) {
					addUsageToTotals(usageTotals, message.usage);
				}
			} else if (message.role === "assistant") {
				assistantMessages++;
				const assistantMsg = message as AssistantMessage;
				if (Array.isArray(assistantMsg.content)) {
					toolCalls += assistantMsg.content.filter((c) => c.type === "toolCall").length;
				}
				addUsageToTotals(usageTotals, assistantMsg.usage);
			}
		}

		return {
			sessionFile: this.sessionFile,
			sessionId: this.sessionId,
			userMessages,
			assistantMessages,
			toolCalls,
			toolResults,
			totalMessages,
			tokens: {
				input: usageTotals.input,
				output: usageTotals.output,
				cacheRead: usageTotals.cacheRead,
				cacheWrite: usageTotals.cacheWrite,
				total: usageTotals.input + usageTotals.output + usageTotals.cacheRead + usageTotals.cacheWrite,
			},
			cost: usageTotals.cost,
			contextUsage: this.getContextUsage(),
		};
	}

	getContextUsage(): ContextUsage | undefined {
		const model = this._limitsModel();
		if (!model) return undefined;

		const contextWindow = this._effectiveContextWindow(model);
		if (contextWindow <= 0) return undefined;

		// After compaction, the last assistant usage reflects pre-compaction context size.
		// We can only trust usage from an assistant that responded after the latest compaction.
		// If no such assistant exists, context token count is unknown until the next LLM response.
		const projection = this.sessionManager.buildSessionProjection();
		const branch = this.sessionManager.getBranch();
		const latestCompaction = getLatestCompactionEntry(branch);

		if (latestCompaction) {
			const projectedAssistants = new Set(
				projection.entries.flatMap((entry) =>
					entry.messages.some(
						(message) =>
							message.role === "assistant" &&
							message.stopReason !== "aborted" &&
							message.stopReason !== "error" &&
							calculateContextTokens(message.usage) > 0,
					)
						? [entry.sourceEntry.id]
						: [],
				),
			);
			const compactionIndex = branch.findIndex((entry) => entry.id === latestCompaction.id);
			const hasPostCompactionUsage = branch
				.slice(compactionIndex + 1)
				.some((entry) => projectedAssistants.has(entry.id));
			if (!hasPostCompactionUsage) return { tokens: null, contextWindow, percent: null };
		}

		const estimate = estimateProjectedContextTokens(projection, branch);
		const percent = (estimate.tokens / contextWindow) * 100;

		return {
			tokens: estimate.tokens,
			contextWindow,
			percent,
		};
	}

	/**
	 * Export session to HTML.
	 * @param outputPath Optional output path (defaults to session directory)
	 * @param options Optional export presentation settings
	 * @returns Path to exported file
	 */
	async exportToHtml(outputPath?: string, options: { themeName?: string } = {}): Promise<string> {
		const themeName = [options.themeName, this.settingsManager.getTheme()].find(
			(candidate) => candidate !== undefined && getThemeByName(candidate) !== undefined,
		);

		// Create tool renderer if we have an extension runner (for custom tool HTML rendering)
		const toolRenderer: ToolHtmlRenderer = createToolHtmlRenderer({
			getToolRenderers: (name) =>
				this._extensionRunner.resolveToolRenderers(name, () => this.getToolDefinition(name)),
			theme,
			cwd: this.sessionManager.getCwd(),
		});

		return await exportSessionToHtml(this.sessionManager, this.state, {
			outputPath,
			themeName,
			toolRenderer,
		});
	}

	/**
	 * Export the current session branch to a JSONL file.
	 * Writes the session header followed by all entries on the current branch path.
	 * @param outputPath Target file path. If omitted, generates a timestamped file in cwd.
	 * @returns The resolved output file path.
	 */
	exportToJsonl(outputPath?: string): string {
		return exportSessionToJsonl(this.sessionManager, outputPath);
	}

	/**
	 * Ask the current model to describe what went wrong in this session for a bug report.
	 * Used when the user declines to share the transcript itself.
	 */
	async summarizeForBugReport(options: { hint?: string; signal: AbortSignal }): Promise<string> {
		const model = this.model;
		if (!model) {
			throw new Error("No model selected");
		}
		return generateBugReportSummary({
			...(await this._getSummarizationRequestAuth(model, options.signal)),
			messages: this.messages,
			hint: options.hint,
			signal: options.signal,
			streamFn: this.agent.streamFunction,
			retry: this.settingsManager.getRetrySettings(),
			sessionId: this.sessionId,
		});
	}

	// =========================================================================
	// Utilities
	// =========================================================================

	/**
	 * Get text content of last assistant message.
	 * Useful for /copy command.
	 * @returns Text content, or undefined if no assistant message exists
	 */
	getLastAssistantText(): string | undefined {
		const lastAssistant = this.messages
			.slice()
			.reverse()
			.find((m) => {
				if (m.role !== "assistant") return false;
				const msg = m as AssistantMessage;
				// Skip aborted messages with no content
				if (msg.stopReason === "aborted" && msg.content.length === 0) return false;
				return true;
			});

		if (!lastAssistant) return undefined;

		let text = "";
		for (const content of (lastAssistant as AssistantMessage).content) {
			if (content.type === "text") {
				text += content.text;
			}
		}

		return text.trim() || undefined;
	}

	// =========================================================================
	// Extension System
	// =========================================================================

	createReplacedSessionContext(): ReplacedSessionContext {
		const context = Object.defineProperties(
			{},
			Object.getOwnPropertyDescriptors(this._extensionRunner.createCommandContext()),
		) as ReplacedSessionContext;
		context.sendMessage = (message, options) => this.sendCustomMessage(message, options);
		context.sendUserMessage = (content, options) => this.sendUserMessage(content, options);
		return context;
	}

	/**
	 * Check if extensions have handlers for a specific event type.
	 */
	hasExtensionHandlers(eventType: string): boolean {
		return this._extensionRunner.hasHandlers(eventType);
	}

	/**
	 * Get the extension runner (for setting UI context and error handlers).
	 */
	get extensionRunner(): ExtensionRunner {
		return this._extensionRunner;
	}
}
