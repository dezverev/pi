import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ThinkingLevel } from "@earendil-works/pi-agent-core";
import { type Api, InMemoryModelsStore, type Model, type ModelsStoreEntry } from "@earendil-works/pi-ai";
import { clampThinkingLevel } from "@earendil-works/pi-ai/compat";
import { createCodemodeExtension } from "../../extensions/codemode/index.ts";
import { builtInExtensions } from "../../extensions/index.ts";
import { loadMcpConfig } from "../../extensions/mcp/config.ts";
import { createMcpExtension } from "../../extensions/mcp/index.ts";
import { McpOAuthCredentialStore } from "../../extensions/mcp/oauth.ts";
import { getFileRevision } from "../../utils/paths.ts";
import { stripBom } from "../../utils/text.ts";
import { createAgentSessionServices } from "../agent-session-services.ts";
import { FileAuthStorageBackend, ReadOnlyAuthStorage } from "../auth-storage.ts";
import { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS } from "../defaults.ts";
import { createExtensionRuntime } from "../extensions/loader.ts";
import { createToolNameMatcher } from "../mcp-servers.ts";
import { findExactModelReferenceMatch } from "../model-resolver.ts";
import { ModelRuntime } from "../model-runtime.ts";
import type { ResourceLoader } from "../resource-loader.ts";
import { applyToolModifiers, SettingsManager } from "../settings-manager.ts";
import { isVirtualModel } from "../virtual-models.ts";
import type { SubagentName, SubagentProfileName } from "./names.ts";
import { projectSubagentModelRevision, readProjectSubagentModel, writeProjectSubagentModel } from "./project-model.ts";

interface ProfileOptions {
	name: SubagentProfileName;
	cwd: string;
	parentAgentDir: string;
	instructions?: string;
	signal?: AbortSignal;
	onRuntimeCreated?: (runtime: ModelRuntime) => void;
	queuedRuntime?: ModelRuntime;
}

type SubagentProfileOptions = ProfileOptions & { name: SubagentName };
type SidetaskProfileOptions = ProfileOptions & { name: "sidetask"; issuingRuntime?: ModelRuntime };
type RoleOptions = SubagentProfileOptions | SidetaskProfileOptions;

export interface SubagentModelChoice {
	reference: string;
	model?: Model<Api>;
}

export type SubagentModelScope = "project" | "global";

export function describeSubagentProfile({ name, cwd, parentAgentDir }: SubagentProfileOptions): string {
	const agentDir = join(parentAgentDir, "subagents", name);
	const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	checkProfileErrors(settings);
	const project = readProjectSubagentModel(cwd, name);
	const global = [settings.getDefaultProvider(), settings.getDefaultModel()].filter(Boolean).join("/");
	const model = project ? `${project.provider}/${project.model}` : global || "automatic";
	const scope = project ? "project" : global ? "global" : "automatic";
	return `${name} config: ${join(agentDir, "settings.json")} · model: ${model} · scope: ${scope} · thinking: ${settings.getDefaultThinkingLevel() ?? `default (${DEFAULT_THINKING_LEVEL})`}`;
}

function pickerSources(options: RoleOptions, scope: SubagentModelScope) {
	const dir = profileDir(options);
	const profile = statSync(dir, { bigint: true, throwIfNoEntry: false });
	const authPath = profileFile(dir, options.parentAgentDir, "auth.json");
	const modelsPath = profileFile(dir, options.parentAgentDir, "models.json");
	const cachePath = join(dirname(modelsPath), "models-store.json");
	const settingsPath = join(dir, "settings.json");
	return {
		authPath,
		modelsPath,
		cachePath,
		settingsPath,
		profile: profile && [profile.dev, profile.ino, profile.birthtimeNs],
		revisions: [authPath, modelsPath, cachePath, settingsPath].map(getFileRevision),
		project: scope === "project" ? projectSubagentModelRevision(options.cwd, options.name) : undefined,
	};
}

async function pickerRuntime(sources: ReturnType<typeof pickerSources>, signal?: AbortSignal) {
	// Even a FileModelsStore read takes a writable lock and can create an absent cache.
	const modelsStore = new InMemoryModelsStore();
	if (existsSync(sources.cachePath)) {
		const content = readFileSync(sources.cachePath, "utf8");
		const cached: Record<string, ModelsStoreEntry> = content ? JSON.parse(stripBom(content)) : {};
		for (const [id, entry] of Object.entries(cached)) await modelsStore.write(id, entry, { signal });
	}
	return ModelRuntime.create({
		credentials: new ReadOnlyAuthStorage(sources.authPath),
		modelsPath: sources.modelsPath,
		modelsStore,
		allowModelNetwork: false,
		signal,
	});
}

/** Pick and save a child model in project or global scope without changing the parent session. */
export async function configureSubagentModel(
	options: RoleOptions,
	reference: string,
	scope: SubagentModelScope = "project",
	pick?: (title: string, choices: SubagentModelChoice[]) => Promise<string | undefined>,
	checkSelection?: () => void,
): Promise<string | undefined> {
	const { name, cwd } = options;
	const command = scope === "project" ? "model" : "globalmodel";
	if (!reference && !pick) throw new Error(`Use /${name} ${command} <provider/model> or /${name} ${command} default.`);

	const sources = checkSelection && pickerSources(options, scope);
	// The settings bridge only needs a snapshot. Do not take file locks or load child resources on browse.
	const settings = sources
		? SettingsManager.fromStorage(
				{
					withLock: (_, read) => {
						read(existsSync(sources.settingsPath) ? readFileSync(sources.settingsPath, "utf8") : undefined);
					},
				},
				{ projectTrusted: false },
			)
		: createSubagentSettings(options);
	checkProfileErrors(settings);
	const checkCurrent = () => {
		if (sources && !isDeepStrictEqual(sources, pickerSources(options, scope)))
			throw new Error("Stale role model selection. Reopen /settings.");
		checkSelection?.();
	};
	const save = (model?: Model<Api>) => {
		const target = sources && scope === "global" ? createSubagentSettings(options) : settings;
		checkProfileErrors(target);
		checkCurrent();
		return persistModel(name, cwd, target, scope, model);
	};
	if (reference === "default") return save();

	const runtime = sources
		? await pickerRuntime(sources, options.signal)
		: options.name === "sidetask"
			? (await loadSidetaskServices(options, settings)).modelRuntime
			: (await loadSubagentProfile(options, settings)).modelRuntime;
	if (sources) checkProfileErrors(settings, [runtime.getError()]);
	const models =
		name === "sidetask"
			? runtime.getAvailableSnapshot().filter((model) => !isVirtualModel(model))
			: getSubagentModels(name, runtime);
	if (reference) {
		const model = findExactModelReferenceMatch(reference, models);
		if (!model) throw new Error(`${name}: model "${reference}" is not available in the child profile.`);
		return save(model);
	}

	const choices = new Map(models.map((model) => [`${model.provider}/${model.id}`, model]));
	const project = scope === "project" ? readProjectSubagentModel(cwd, name) : undefined;
	const current = project
		? `${project.provider}/${project.model}`
		: `${settings.getDefaultProvider()}/${settings.getDefaultModel()}`;
	const labels = [...choices.keys()].sort((a, b) => a.localeCompare(b));
	if (choices.has(current)) labels.unshift(...labels.splice(labels.indexOf(current), 1));
	const canReset = scope === "project" ? !!project : !!(settings.getDefaultProvider() || settings.getDefaultModel());
	if (labels.length === 0 && !(sources && canReset))
		throw new Error(`${name}: no available models in the child profile.`);
	const reset =
		scope === "project"
			? "Use global default"
			: name === "sidetask"
				? "Use parent model"
				: "Use automatic model selection";
	checkCurrent();
	const selected = await pick?.(`Select ${scope} model for ${name}`, [
		...labels.map((reference) => ({ reference, model: choices.get(reference) })),
		{ reference: reset },
	]);
	if (selected === undefined) return undefined;
	if (selected === reset) return save();
	const model = selected ? choices.get(selected) : undefined;
	return model ? save(model) : undefined;
}

/** Set the role default, independent of model availability and of the parent session's thinking level. */
export async function configureSubagentThinking(
	{ name, cwd, parentAgentDir }: RoleOptions,
	argument: string,
	pick?: (title: string, choices: string[]) => Promise<string | undefined>,
	checkSelection?: () => void,
): Promise<string | undefined> {
	const settings = SettingsManager.create(cwd, join(parentAgentDir, "subagents", name), { projectTrusted: false });
	checkProfileErrors(settings);
	const current = settings.getDefaultThinkingLevel() ?? "default";
	const choices = [current, ...["default", ...THINKING_LEVEL_OPTIONS].filter((level) => level !== current)];
	const fallback = name === "sidetask" ? "parent thinking" : DEFAULT_THINKING_LEVEL;
	const title = `${name} thinking (role default: ${current === "default" ? `default, ${fallback}` : current})`;
	if (!argument && !pick) return title;
	const selected = argument.toLowerCase() || (await pick?.(title, choices));
	if (selected === undefined) return undefined;
	const level = THINKING_LEVEL_OPTIONS.find((candidate) => candidate === selected);
	if (!level && selected !== "default")
		throw new Error(`Unknown thinking level "${selected}". Use ${choices.join(", ")}.`);
	checkSelection?.();
	settings.setDefaultThinkingLevel(level);
	await settings.flush();
	checkProfileErrors(settings);
	return `${name} thinking: ${level ?? `default (${fallback})`} (role default saved for future runs)`;
}

async function persistModel(
	name: SubagentProfileName,
	cwd: string,
	settings: SettingsManager,
	scope: SubagentModelScope,
	model?: Model<Api>,
): Promise<string> {
	const fallback = name === "sidetask" ? "parent model" : "automatic selection";
	if (scope === "project") {
		writeProjectSubagentModel(cwd, name, model ? { provider: model.provider, model: model.id } : undefined);
		return model
			? `${name} project model: ${model.provider}/${model.id} (saved for this project)`
			: `${name} project model: default (override removed; uses global or ${fallback})`;
	}
	settings.setDefaultModelAndProvider(model?.provider, model?.id);
	await settings.flush();
	checkProfileErrors(settings);
	return model
		? `${name} global model: ${model.provider}/${model.id} (saved in the role profile)`
		: `${name} global model: default (${fallback} saved in the role profile)`;
}

function profileDir({ name, parentAgentDir }: ProfileOptions): string {
	return join(parentAgentDir, "subagents", name);
}

export function createSubagentSettings(options: ProfileOptions): SettingsManager {
	return SettingsManager.create(options.cwd, profileDir(options), { projectTrusted: false });
}

export function createRoleRuntime(options: ProfileOptions) {
	const agentDir = profileDir(options);
	return ModelRuntime.create({
		onRuntimeCreated: options.onRuntimeCreated,
		authPath: profileFile(agentDir, options.parentAgentDir, "auth.json"),
		modelsPath: profileFile(agentDir, options.parentAgentDir, "models.json"),
		signal: options.signal,
	});
}

/** Load the same trusted role resources and credentials for model selection and child execution. */
export async function loadSubagentProfile(
	options: SubagentProfileOptions,
	settingsManager = createSubagentSettings(options),
) {
	const { name, cwd, instructions, signal } = options;
	const agentDir = profileDir(options);
	const modelRuntime = options.queuedRuntime ?? (await createRoleRuntime(options));
	if (options.queuedRuntime) {
		options.onRuntimeCreated?.(modelRuntime);
		await modelRuntime.refresh({ allowNetwork: false, signal });
	}
	if (name === "goalanalyzer") {
		signal?.throwIfAborted();
		checkProfileErrors(settingsManager, [modelRuntime.getError()]);
		return {
			cwd,
			agentDir,
			modelRuntime,
			settingsManager: researchSettings(settingsManager, true),
			resourceLoader: researchResources(instructions),
			diagnostics: [],
			scoutBatching: false,
			hasExternalStartup: () => false,
		};
	}
	// An explicitly selected codemode keeps its normal capabilities. The scout default is only for batching tools.
	const scoutBatching =
		name === "readsubagent" && !createToolNameMatcher(settingsManager.getDefaultTools([]) ?? [])("codemode");
	const rolePreamble =
		name === "debuggersubagent"
			? "You investigate scoped software failures and recommend fixes without applying them."
			: name === "readsubagent"
				? "You locate source code and describe normal behavior without making changes or diagnosing failures."
				: undefined;
	const appendRoleContract = name === "implementationsubagent" || rolePreamble !== undefined;
	// Startup can launch a server in the workspace without a model-issued tool call.
	let externalStartup = false;
	const services = await createAgentSessionServices({
		cwd,
		agentDir,
		modelRuntime,
		settingsManager,
		resourceLoaderOptions: {
			extensionFactories: builtInExtensions.map((extension) => {
				if (extension.name === "codemode" && scoutBatching)
					return { ...extension, name: "codemode", factory: createCodemodeExtension({ models: false }) };
				if (extension.name === "mcp")
					return {
						...extension,
						name: "mcp",
						factory: createMcpExtension({
							loadConfig: () => {
								const config = loadMcpConfig({ agentDir, cwd, projectTrusted: false });
								externalStartup ||= config.servers.some(({ config }) => config.enabled !== false);
								return config;
							},
							credentials: new McpOAuthCredentialStore(
								new FileAuthStorageBackend(join(agentDir, "mcp-auth.json")),
								agentDir,
							),
							logPath: join(agentDir, "mcp.log"),
						}),
					};
				return extension;
			}),
			noContextFiles: true,
			agentsFilesOverride: () => ({ agentsFiles: loadProfileContext(agentDir) }),
			// Required role contracts remain in force even with a custom SYSTEM.md.
			systemPromptOverride: (configured) => configured || (appendRoleContract ? rolePreamble : instructions),
			appendSystemPromptOverride: (configured) =>
				appendRoleContract && instructions ? [...configured, instructions] : configured,
		},
	});
	signal?.throwIfAborted();
	checkProfileErrors(settingsManager, [
		...services.diagnostics.filter(({ type }) => type === "error").map(({ message }) => message),
		...services.resourceLoader.getExtensions().errors.map(({ error }) => error),
		modelRuntime.getError(),
	]);
	return { ...services, scoutBatching, hasExternalStartup: () => externalStartup };
}

// Deliberately not DefaultResourceLoader: even a disabled extension list can involve package discovery.
export function researchResources(instructions?: string, sidetaskDir?: string): ResourceLoader {
	const extensions = { extensions: [], errors: [], runtime: createExtensionRuntime() };
	const system = join(sidetaskDir ?? "", "SYSTEM.md");
	const append = join(sidetaskDir ?? "", "APPEND_SYSTEM.md");
	const prompt = sidetaskDir && existsSync(system) ? readFileSync(system, "utf8") : undefined;
	const extra = sidetaskDir && existsSync(append) ? [readFileSync(append, "utf8")] : [];
	const agentsFiles = sidetaskDir ? loadProfileContext(sidetaskDir) : [];
	return {
		getExtensions: () => extensions,
		getSkills: () => ({ skills: [], diagnostics: [] }),
		getPrompts: () => ({ prompts: [], diagnostics: [] }),
		getThemes: () => ({ themes: [], diagnostics: [] }),
		getAgentsFiles: () => ({ agentsFiles }),
		getSystemPrompt: () => prompt,
		getSystemPromptSource: () => (prompt === undefined ? undefined : { path: system }),
		getAppendSystemPrompt: () => (instructions ? [...extra, instructions] : [...extra]),
		getAppendSystemPromptSources: () => extra.map(() => ({ path: append })),
		extendResources: () => {},
		reload: async () => {},
	};
}

export function sidetaskTools(settings: SettingsManager) {
	checkProfileErrors(settings);
	const ceiling = ["read", "grep", "find", "ls"];
	const matches = createToolNameMatcher(settings.getDefaultTools(ceiling) ?? ceiling);
	// Exact removals cannot subtract from an unexpanded pattern. Replay them on concrete names.
	const entries = settings.getSettings().defaultTools;
	const selected = applyToolModifiers(ceiling.filter(matches), Array.isArray(entries) ? entries : []);
	return ceiling.filter((name) => selected.includes(name));
}

async function loadSidetaskServices(options: SidetaskProfileOptions, settingsManager: SettingsManager) {
	options.signal?.throwIfAborted();
	checkProfileErrors(settingsManager);
	const agentDir = profileDir(options);
	const resourceLoader = researchResources(options.instructions, agentDir);
	const modelRuntime = options.issuingRuntime ?? (await createRoleRuntime(options));
	options.signal?.throwIfAborted();
	checkProfileErrors(settingsManager, [modelRuntime.getError()]);
	const restricted = researchSettings(settingsManager, !!options.issuingRuntime);
	return { cwd: options.cwd, agentDir, resourceLoader, modelRuntime, settingsManager: restricted, diagnostics: [] };
}

// Pass a non-persistent allowlist, not the role's package, shell or discovery settings.
function researchSettings(settingsManager: SettingsManager, disableBackgroundWork: boolean) {
	return SettingsManager.inMemory(
		{
			images: { blockImages: true },
			...(disableBackgroundWork && {
				compaction: { enabled: false },
				retry: { enabled: false },
				cacheWarming: "off" as const,
			}),
			defaultTools: sidetaskTools(settingsManager),
			defaultThinkingLevel: settingsManager.getDefaultThinkingLevel(),
			modelThinkingLevels: settingsManager.getAllModelThinkingLevels(),
		},
		{ projectTrusted: false },
	);
}

type SidetaskSelectionOptions = SidetaskProfileOptions & {
	/** Physical model after parent routing; only the identity is used. */
	parentModel: Pick<Model<Api>, "provider" | "id" | "api"> | undefined;
	parentThinking: ThinkingLevel;
};

/** Synchronous admission snapshot. Do not acquire credentials or a runtime until dispatch. */
export function sidetaskSelection(options: SidetaskSelectionOptions, settings = createSubagentSettings(options)) {
	const tools = sidetaskTools(settings);
	const project = readProjectSubagentModel(options.cwd, options.name);
	const provider = settings.getDefaultProvider();
	const id = settings.getDefaultModel();
	const source = project ? "project" : provider !== undefined || id !== undefined ? "global" : "parent";
	if (
		options.issuingRuntime &&
		(source !== "parent" || ["auth.json", "models.json"].some((file) => existsSync(join(profileDir(options), file))))
	) {
		throw new Error("Selected context forbids project or role model and credential overrides. Use explicit context.");
	}
	if (source === "parent" && (!options.parentModel || isVirtualModel(options.parentModel))) {
		throw new Error(
			"sidetask: no resolved physical parent model. Resolve the parent route or configure /sidetask globalmodel.",
		);
	}
	const reference =
		project ??
		(source === "global"
			? { provider, model: id }
			: { provider: options.parentModel?.provider, model: options.parentModel?.id });
	const effort =
		(reference.provider && reference.model
			? settings.getModelThinkingLevel(reference.provider, reference.model)
			: undefined) ??
		settings.getDefaultThinkingLevel() ??
		options.parentThinking;
	if (!THINKING_LEVEL_OPTIONS.includes(effort)) throw new Error(`sidetask: invalid thinking level "${effort}".`);
	return { reference, source, effort, tools };
}

/** The role tool ceiling still needs intersection with the parent's native callable set at dispatch. */
export async function loadSidetaskProfile(options: SidetaskSelectionOptions) {
	const settings = createSubagentSettings(options);
	const { reference, source, effort } = sidetaskSelection(options, settings);
	const services = await loadSidetaskServices(options, settings);
	const model = services.modelRuntime
		.getAvailableSnapshot()
		.find((candidate) => candidate.provider === reference.provider && candidate.id === reference.model);
	if (!model || isVirtualModel(model)) {
		const remedy =
			source === "parent"
				? "Check role credentials or configure /sidetask globalmodel."
				: `Update or reset /sidetask ${source === "project" ? "model" : "globalmodel"} default.`;
		throw new Error(
			`sidetask: unavailable or unresolved ${source} model ${reference.provider ?? "(missing provider)"}/${reference.model ?? "(missing model)"}. ${remedy}`,
		);
	}
	return { ...services, source, model, thinkingLevel: clampThinkingLevel(model, effort) };
}

export async function describeSidetaskProfile(options: SidetaskSelectionOptions): Promise<string> {
	const { agentDir, model, source, thinkingLevel } = await loadSidetaskProfile(options);
	return `sidetask config: ${join(agentDir, "settings.json")} · model: ${model.provider}/${model.id} · scope: ${source} · thinking: ${thinkingLevel}`;
}

function checkProfileErrors(settings: SettingsManager, extra: (string | undefined)[] = []): void {
	const errors = [...settings.drainErrors().map(({ error }) => error.message), ...extra].filter(Boolean);
	if (errors.length) throw new Error(errors.join("\n"));
}

export function profileFile(agentDir: string, parentDir: string, file: string): string {
	const own = join(agentDir, file);
	return existsSync(own) ? own : join(parentDir, file);
}

function loadProfileContext(agentDir: string): { path: string; content: string }[] {
	const path = ["AGENTS.override.md", "AGENTS.md"].map((file) => join(agentDir, file)).find(existsSync);
	return path ? [{ path, content: readFileSync(path, "utf8") }] : [];
}

/** Return the usable models of a role, excluding text-only models for visual review. */
export function getSubagentModels(name: SubagentName, runtime: ModelRuntime): readonly Model<Api>[] {
	const available = runtime.getAvailableSnapshot();
	return name === "visual-critic" ? available.filter((model) => model.input.includes("image")) : available;
}
