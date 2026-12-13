import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { SUBAGENT_NAMES } from "../src/core/subagents/names.ts";
import {
	configureSubagentModel,
	configureSubagentThinking,
	describeSidetaskProfile,
	loadSidetaskProfile,
} from "../src/core/subagents/profile.ts";
import { readProjectSubagentModel, writeProjectSubagentModel } from "../src/core/subagents/project-model.ts";

let cwd: string;
let parentAgentDir: string;
let role: string;
function options() {
	return {
		name: "sidetask",
		cwd,
		parentAgentDir,
		parentModel: { provider: "fixture", id: "parent", api: "openai-completions" },
		parentThinking: "high",
		instructions: "fixed contract",
	} as const;
}
function settings(value: object) {
	writeFileSync(join(role, "settings.json"), JSON.stringify(value));
}
function catalog(dir: string, ids: string[]) {
	writeFileSync(
		join(dir, "models.json"),
		JSON.stringify({
			providers: {
				fixture: {
					api: "openai-completions",
					baseUrl: "http://localhost.invalid",
					apiKey: "fixture-only",
					models: ids.map((id) => ({ id, reasoning: id !== "plain" })),
				},
			},
		}),
	);
}

beforeEach(() => {
	cwd = mkdtempSync(join(tmpdir(), "sidetask-profile-"));
	mkdirSync(join(cwd, ".git"));
	parentAgentDir = join(cwd, "agent");
	role = join(parentAgentDir, "subagents", "sidetask");
	mkdirSync(role, { recursive: true });
	catalog(parentAgentDir, ["parent", "global", "plain"]);
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(cwd, { recursive: true, force: true });
});

test("project > global > physical parent; model-specific > default > parent effort, clamped", async () => {
	const opts = options();
	settings({ modelThinkingLevels: { "fixture/global": "low" } });
	expect(await describeSidetaskProfile(opts)).toContain("fixture/parent · scope: parent · thinking: high");
	await configureSubagentThinking(opts, "medium");
	expect((await loadSidetaskProfile(opts)).thinkingLevel).toBe("medium");
	await configureSubagentModel(opts, "fixture/global", "global");
	expect(await describeSidetaskProfile(opts)).toContain("fixture/global · scope: global · thinking: low");
	await configureSubagentModel(opts, "fixture/plain");
	expect(await describeSidetaskProfile(opts)).toContain("fixture/plain · scope: project · thinking: off");
	await configureSubagentModel(opts, "default");
	expect(readProjectSubagentModel(cwd, "sidetask")).toBeUndefined();
	expect((await loadSidetaskProfile(opts)).source).toBe("global");
	await configureSubagentModel(opts, "", "global", async (_, choices) => {
		expect(choices[0].reference).toBe("fixture/global");
		expect(choices.at(-1)?.reference).toBe("Use parent model");
		return choices.at(-1)?.reference;
	});
	expect(await configureSubagentThinking(opts, "default")).toContain("parent thinking");
	expect(await describeSidetaskProfile(opts)).toContain("fixture/parent · scope: parent · thinking: high");
});

test("no discovery for picker, config, load or reload; only trusted text and restricted tools", async () => {
	const reload = vi.spyOn(DefaultResourceLoader.prototype, "reload");
	const opts = options();
	const projectDir = join(cwd, ".zzpi");
	mkdirSync(projectDir);
	writeFileSync(join(projectDir, "settings.json"), "not JSON");
	writeFileSync(join(cwd, "AGENTS.md"), "project context");
	writeFileSync(join(role, "SYSTEM.md"), "trusted prompt");
	writeFileSync(join(role, "APPEND_SYSTEM.md"), "trusted appendix");
	writeFileSync(join(role, "AGENTS.md"), "trusted context");
	settings({
		packages: ["./missing"],
		extensions: ["./missing.ts"],
		defaultTools: ["read", "grep", "bash", "edit", "write", "codemode", "sidetask"],
		images: { blockImages: false },
	});
	await configureSubagentModel(
		opts,
		"",
		"project",
		async (_, choices) => choices.find((c) => c.reference === "fixture/parent")?.reference,
	);
	expect(await describeSidetaskProfile(opts)).toContain("scope: project");
	const { resourceLoader: resources, settingsManager } = await loadSidetaskProfile(opts);
	await resources.reload();
	expect(reload).not.toHaveBeenCalled();
	expect(resources.getExtensions().extensions).toEqual([]);
	expect(resources.getSkills().skills).toEqual([]);
	expect(resources.getPrompts().prompts).toEqual([]);
	expect(resources.getThemes().themes).toEqual([]);
	expect(resources.getAgentsFiles().agentsFiles.map((f) => f.content)).toEqual(["trusted context"]);
	expect(resources.getSystemPrompt()).toBe("trusted prompt");
	expect(resources.getAppendSystemPrompt()).toEqual(["trusted appendix", "fixed contract"]);
	expect(settingsManager.getBlockImages()).toBe(true);
	expect(settingsManager.getDefaultTools()).toEqual(["read", "grep"]);
	settings({ defaultTools: ["bash"] });
	expect((await loadSidetaskProfile(opts)).settingsManager.getDefaultTools()).toEqual([]);
	settings({});
	expect((await loadSidetaskProfile(opts)).settingsManager.getDefaultTools()).toEqual(["read", "grep", "find", "ls"]);
	expect(existsSync(join(role, "auth.json"))).toBe(false);
	expect(existsSync(join(role, "models.json"))).toBe(false);
	expect(SUBAGENT_NAMES).not.toContain("sidetask");
});

test("unavailable and virtual routes fail closed without replacing saved selections", async () => {
	const opts = options();
	await expect(loadSidetaskProfile({ ...opts, parentModel: undefined })).rejects.toThrow(/physical parent/);
	await expect(
		loadSidetaskProfile({ ...opts, parentModel: { ...opts.parentModel, api: "pi-virtual" } }),
	).rejects.toThrow(/physical parent/);
	catalog(role, ["global"]);
	await expect(loadSidetaskProfile(opts)).rejects.toThrow(/parent model fixture\/parent/);
	settings({ defaultProvider: "fixture" });
	await expect(describeSidetaskProfile(opts)).rejects.toThrow(/missing model/);
	settings({ defaultProvider: "other", defaultModel: "global" });
	await expect(loadSidetaskProfile(opts)).rejects.toThrow(/global model other\/global/);
	await configureSubagentModel(opts, "fixture/global", "global");
	writeProjectSubagentModel(cwd, "sidetask", { provider: "fixture", model: "gone" });
	await expect(loadSidetaskProfile(opts)).rejects.toThrow(/project model fixture\/gone/);
	await expect(configureSubagentModel(opts, "fixture/parent")).rejects.toThrow(/not available/);
	expect(readProjectSubagentModel(cwd, "sidetask")?.model).toBe("gone");
	writeFileSync(join(cwd, ".zzpi", "subagents", "sidetask.json"), "{}");
	await expect(describeSidetaskProfile(opts)).rejects.toThrow(/Invalid project/);
	await configureSubagentModel(opts, "default");
	expect((await loadSidetaskProfile(opts)).model.id).toBe("global");
});
