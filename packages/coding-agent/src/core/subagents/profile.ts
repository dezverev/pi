import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { createCodemodeExtension } from "../../extensions/codemode/index.ts";
import { builtInExtensions } from "../../extensions/index.ts";
import { loadMcpConfig } from "../../extensions/mcp/config.ts";
import { createMcpExtension } from "../../extensions/mcp/index.ts";
import { McpOAuthCredentialStore } from "../../extensions/mcp/oauth.ts";
import { createAgentSessionServices } from "../agent-session-services.ts";
import { FileAuthStorageBackend } from "../auth-storage.ts";
import { DEFAULT_THINKING_LEVEL, THINKING_LEVEL_OPTIONS } from "../defaults.ts";
import { createToolNameMatcher } from "../mcp-servers.ts";
import { findExactModelReferenceMatch } from "../model-resolver.ts";
import { ModelRuntime } from "../model-runtime.ts";
import { SettingsManager } from "../settings-manager.ts";
import type { SubagentName } from "./names.ts";

interface SubagentProfileOptions {
	name: SubagentName;
	cwd: string;
	parentAgentDir: string;
	instructions?: string;
	signal?: AbortSignal;
}

export interface SubagentModelChoice {
	reference: string;
	model?: Model<Api>;
}

const AUTOMATIC_MODEL = "Use automatic model selection";

export function describeSubagentProfile({ name, cwd, parentAgentDir }: SubagentProfileOptions): string {
	const agentDir = join(parentAgentDir, "subagents", name);
	const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	checkProfileErrors(settings);
	const model = [settings.getDefaultProvider(), settings.getDefaultModel()].filter(Boolean).join("/") || "automatic";
	return `${name} config: ${join(agentDir, "settings.json")} · model: ${model} · thinking: ${settings.getDefaultThinkingLevel() ?? `default (${DEFAULT_THINKING_LEVEL})`}`;
}

/** Pick and save a child profile's default model without changing the parent session. */
export async function configureSubagentModel(
	options: SubagentProfileOptions,
	reference: string,
	pick?: (title: string, choices: SubagentModelChoice[]) => Promise<string | undefined>,
): Promise<string | undefined> {
	const { name, cwd, parentAgentDir } = options;
	if (!reference && !pick) throw new Error(`Use /${name} model <provider/model> or /${name} model default.`);

	const agentDir = join(parentAgentDir, "subagents", name);
	const settings = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	checkProfileErrors(settings);
	if (reference === "default") return persistModel(name, settings);

	const { modelRuntime } = await loadSubagentProfile(options, settings);
	const models = getSubagentModels(name, modelRuntime);
	if (reference) {
		const model = findExactModelReferenceMatch(reference, models);
		if (!model) throw new Error(`${name}: model "${reference}" is not available in the child profile.`);
		return persistModel(name, settings, model);
	}

	const choices = new Map(models.map((model) => [`${model.provider}/${model.id}`, model]));
	const current = `${settings.getDefaultProvider()}/${settings.getDefaultModel()}`;
	const labels = [...choices.keys()].sort((a, b) => a.localeCompare(b));
	if (choices.has(current)) labels.unshift(...labels.splice(labels.indexOf(current), 1));
	if (labels.length === 0) throw new Error(`${name}: no available models in the child profile.`);
	const selected = await pick?.(`Select model for ${name}`, [
		...labels.map((reference) => ({ reference, model: choices.get(reference) })),
		{ reference: AUTOMATIC_MODEL },
	]);
	if (selected === AUTOMATIC_MODEL) return persistModel(name, settings);
	const model = selected ? choices.get(selected) : undefined;
	return model ? persistModel(name, settings, model) : undefined;
}

/** Set the role default, independent of model availability and of the parent session's thinking level. */
export async function configureSubagentThinking(
	{ name, cwd, parentAgentDir }: SubagentProfileOptions,
	argument: string,
	pick?: (title: string, choices: string[]) => Promise<string | undefined>,
): Promise<string | undefined> {
	const settings = SettingsManager.create(cwd, join(parentAgentDir, "subagents", name), { projectTrusted: false });
	checkProfileErrors(settings);
	const current = settings.getDefaultThinkingLevel() ?? "default";
	const choices = [current, ...["default", ...THINKING_LEVEL_OPTIONS].filter((level) => level !== current)];
	const title = `${name} thinking (role default: ${current === "default" ? `default, ${DEFAULT_THINKING_LEVEL}` : current})`;
	if (!argument && !pick) return title;
	const selected = argument.toLowerCase() || (await pick?.(title, choices));
	if (selected === undefined) return undefined;
	const level = THINKING_LEVEL_OPTIONS.find((candidate) => candidate === selected);
	if (!level && selected !== "default")
		throw new Error(`Unknown thinking level "${selected}". Use ${choices.join(", ")}.`);
	settings.setDefaultThinkingLevel(level);
	await settings.flush();
	checkProfileErrors(settings);
	return `${name} thinking: ${level ?? `default (${DEFAULT_THINKING_LEVEL})`} (role default saved for future runs)`;
}

async function persistModel(name: SubagentName, settings: SettingsManager, model?: Model<Api>): Promise<string> {
	settings.setDefaultModelAndProvider(model?.provider, model?.id);
	await settings.flush();
	checkProfileErrors(settings);
	return model
		? `${name} model: ${model.provider}/${model.id} (saved for future runs)`
		: `${name} model: automatic selection (saved for future runs)`;
}

/** Load the same trusted role resources and credentials for model selection and child execution. */
export async function loadSubagentProfile(
	{ name, cwd, parentAgentDir, instructions, signal }: SubagentProfileOptions,
	settings?: SettingsManager,
) {
	const agentDir = join(parentAgentDir, "subagents", name);
	const settingsManager = settings ?? SettingsManager.create(cwd, agentDir, { projectTrusted: false });
	const modelRuntime = await ModelRuntime.create({
		authPath: profileFile(agentDir, parentAgentDir, "auth.json"),
		modelsPath: profileFile(agentDir, parentAgentDir, "models.json"),
		signal,
	});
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
							loadConfig: () => loadMcpConfig({ agentDir, cwd, projectTrusted: false }),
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
	return { ...services, scoutBatching };
}

function checkProfileErrors(settings: SettingsManager, extra: (string | undefined)[] = []): void {
	const errors = [...settings.drainErrors().map(({ error }) => error.message), ...extra].filter(Boolean);
	if (errors.length) throw new Error(errors.join("\n"));
}

function profileFile(agentDir: string, parentDir: string, file: string): string {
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
