import { showSubagentModelPicker } from "../../modes/interactive/components/subagent-model-selector.ts";
import { THINKING_LEVEL_OPTIONS } from "../defaults.ts";
import type { ExtensionMode, ExtensionUIContext } from "../extensions/index.ts";
import type { ModelRuntime } from "../model-runtime.ts";
import { customNativeTools } from "./custom-actions.ts";
import type { CustomAgentEntry } from "./custom-catalog.ts";
import type { CustomAgentGeneration } from "./custom-generation.ts";
import {
	type CustomAgentRoute,
	customAgentProfileRevision,
	selectCustomAgentModel,
	setCustomAgentOverride,
} from "./custom-model.ts";

function describeRoute(
	agentDir: string,
	entry: CustomAgentEntry,
	runtime: ModelRuntime,
	parent: CustomAgentRoute | undefined,
): string {
	try {
		const route = selectCustomAgentModel(agentDir, entry, runtime, parent);
		const clamp = route.clamped ? `, clamped from ${route.requestedThinking}` : "";
		return `Model: ${route.model.provider}/${route.model.id} (${route.modelSource}); thinking: ${route.thinkingLevel} (${route.thinkingSource}${clamp})`;
	} catch {
		return "Model and thinking unavailable. Check the selected physical model and global overrides.";
	}
}

function modelChoices(runtime: ModelRuntime) {
	return runtime.getAvailableSnapshot().flatMap((model) => {
		const reference = `${model.provider}/${model.id}`;
		if (!model.provider || !model.id || model.provider.includes("/") || /[\s\p{Cc}\p{Cf}]/u.test(reference))
			return [];
		return runtime.getPhysicalModel(model.provider, model.id) ? [{ reference, model }] : [];
	});
}

export type CustomAgentEdit = { setting: "model" | "thinking"; id: string };

export async function editCustomAgent(
	action: string | CustomAgentEdit,
	generation: CustomAgentGeneration,
	agentDir: string,
	runtime: ModelRuntime,
	ui: ExtensionUIContext,
	mode: ExtensionMode,
	signal: AbortSignal,
	checkSession: () => CustomAgentRoute | undefined,
): Promise<void> {
	const [setting, id, argument, extra] =
		typeof action === "string" ? action.split(/\s+/u) : [action.setting, action.id];
	if (!id || extra || (setting === "reset" && argument)) {
		throw new Error(
			"Usage: /agents model <id> [provider/model|default], thinking <id> [level|default] or reset <id>",
		);
	}
	const entry = generation.lookup(id);
	if (!entry) throw new Error("Custom agent unavailable. Use /agents for source-qualified IDs.");
	checkSession();
	const revision = !argument && setting !== "reset" ? customAgentProfileRevision(agentDir, entry) : undefined;
	let patch: Parameters<typeof setCustomAgentOverride>[2];
	let selected: ReturnType<typeof modelChoices>[number] | undefined;
	if (setting === "reset") {
		patch = { model: null, thinking: null };
	} else if (setting === "thinking") {
		const value =
			argument ?? (await ui.select(`Thinking for ${id}`, ["default", ...THINKING_LEVEL_OPTIONS], { signal }));
		signal.throwIfAborted();
		if (value === undefined) return;
		const thinking = THINKING_LEVEL_OPTIONS.find((level) => level === value);
		if (!thinking && value !== "default") throw new Error("Unknown thinking level.");
		patch = { thinking: thinking ?? null };
	} else {
		const choices = modelChoices(runtime);
		const title = `Model for ${id}`;
		const options = [{ reference: "default" }, ...choices];
		const value =
			argument ??
			(await (mode === "tui"
				? showSubagentModelPicker(title, options, ui, mode)
				: ui.select(
						title,
						options.map(({ reference }) => reference),
						{ signal },
					)));
		signal.throwIfAborted();
		if (value === undefined) return;
		selected = choices.find(({ reference }) => reference === value);
		if (value === "default") patch = { model: null };
		else if (!selected) {
			throw new Error("Custom agent model unavailable. Choose a configured physical provider/model.");
		} else {
			const { provider, id } = selected.model;
			patch = { model: { provider, id } };
		}
	}
	if (generation.lookup(id) !== entry) throw new Error("Custom agent unavailable. Retry /agents.");
	const parent = checkSession();
	if (
		selected &&
		modelChoices(runtime).find(({ reference }) => reference === selected?.reference)?.model !== selected.model
	) {
		throw new Error("Custom agent model unavailable. Retry /agents.");
	}
	setCustomAgentOverride(agentDir, entry, patch, revision);
	const route = describeRoute(agentDir, entry, runtime, parent);
	ui.notify(`${id}: ${route}`.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " "), "info");
}

export function inspectCustomAgents(
	action: string,
	generation: CustomAgentGeneration,
	agentDir: string,
	runtime: ModelRuntime,
	parent: CustomAgentRoute | undefined,
	allowed: ReadonlySet<string>,
	occupied: Iterable<string>,
): string {
	const id = /^show\s+(\S+)$/u.exec(action)?.[1];
	if (action && !id) throw new Error("Usage: /agents or /agents show <source:name>");
	const { summaries, diagnostics } = generation.list();
	const shortcuts = generation.shortcuts(occupied);
	const lines: string[] = [];
	for (const name of id ? [id] : summaries.map((summary) => summary.id)) {
		const entry = generation.lookup(name);
		if (!entry) throw new Error("Custom agent unavailable. Use /agents for source-qualified IDs.");
		const { definition } = entry;
		lines.push(`${entry.id}: ${definition.description}`);
		if (definition.command) {
			if (shortcuts.bindings.get(definition.command) === entry) lines.push(`Shortcut: /${definition.command}`);
			else lines.push(...shortcuts.diagnostics.filter((message) => message.startsWith(`${entry.id}:`)));
		}
		lines.push(describeRoute(agentDir, entry, runtime, parent));
		const tools = customNativeTools(definition.tools, allowed);
		lines.push(`Allowed tools: ${tools.join(", ") || "none"}`);
		if (id) {
			const { commands } = definition;
			const shell = tools.includes("bash") || tools.includes("powershell");
			let policy = "unrestricted";
			if (commands) policy = commands.length ? `exact ${JSON.stringify(commands)}` : "deny all";
			lines.push(
				`Direct shell commands${shell ? "" : " (no shell tool enabled)"}: ${policy}`,
				`Definition: model ${definition.model}, thinking ${definition.thinking}, context ${definition.context}, tools: ${definition.tools.join(", ") || "none"}`,
				"Role instructions:",
				definition.body,
			);
		}
	}
	// A trust check during lookup can withdraw entries already formatted above.
	if (generation.summaries !== summaries) throw new Error("Custom agent catalog changed. Retry /agents.");
	if (!lines.length) lines.push("No custom agents available.");
	if (!id) lines.push(...diagnostics);
	lines.unshift(
		"No sandbox. Enabled tools can read or change files outside the workspace and run commands with your privileges.",
	);
	return lines.join("\n").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (ch) => (ch === "\n" ? ch : " "));
}
