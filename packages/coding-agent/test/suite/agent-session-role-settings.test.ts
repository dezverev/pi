import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { expect, onTestFinished, test, vi } from "vitest";
import type { RolePreferenceChoice } from "../../src/core/agent-session.ts";
import { DefaultPackageManager } from "../../src/core/package-manager.ts";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { type CreateAgentSessionOptions, createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { readProjectSubagentModel, writeProjectSubagentModel } from "../../src/core/subagents/project-model.ts";
import { getFileRevision } from "../../src/utils/paths.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

async function fixture(
	mode: "managed" | "legacy" = "managed",
	excludeTools = ["vettingagents"],
	nested = false,
	selection: Pick<CreateAgentSessionOptions, "tools" | "noTools" | "customTools" | "subagentHost"> = {},
) {
	const input = vi.fn();
	const hooks: string[] = [];
	const run = await createHarness({
		models: [
			{ id: "parent", input: ["text"] },
			{ id: "critic", input: ["image", "text"], reasoning: true },
		],
		extensionFactories: [
			(pi) => {
				pi.on("input", input);
				pi.on("tool_call", ({ toolName }) => {
					hooks.push(`call:${toolName}`);
				});
				pi.on("tool_result", ({ toolName }) => {
					hooks.push(`result:${toolName}`);
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const root = realpathSync(run.tempDir);
	const cwd = nested ? join(root, "nested") : root;
	mkdirSync(join(root, ".git"));
	for (const dir of [join(cwd, "custom-agents"), join(cwd, ".zzpi", "agents")]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "audit.md"), "---\nname: audit\ndescription: Audit\ntools: []\n---\nReview.");
	}
	const parent = run.session.modelRuntime.getModel("faux", "parent")!;
	writeFileSync(
		join(cwd, "models.json"),
		JSON.stringify({
			providers: { faux: { baseUrl: parent.baseUrl, api: run.faux.api, apiKey: "faux-key", models: run.models } },
		}),
	);
	const grant = new AbortController();
	const { session } = await createAgentSession({
		cwd,
		agentDir: cwd,
		model: parent,
		modelRuntime: run.session.modelRuntime,
		resourceLoader: run.session.resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "sdk",
		excludeTools,
		...selection,
		authorizeCustomAgentProject: () => ({ signal: grant.signal, isTrusted: () => true }),
		settingsManager: SettingsManager.inMemory({
			useDebuggerSubagent: false,
			subagentExecutionMode: mode,
			subagentTasks: { customAgents: "global-and-project", sidetask: true },
		}),
	});
	onTestFinished(() => session.shutdown());
	expect(session.listRolePreferences()).toEqual([]);
	const select = vi
		.fn<(title: string, choices: string[]) => Promise<string | undefined>>()
		.mockResolvedValue(undefined);
	const notify = vi.fn();
	const bind = () => session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext({ select, notify }) });
	await bind();
	run.setResponses([fauxAssistantMessage("unexpected")]);
	const entries = session.sessionManager.getEntries();
	const list = () => session.listRolePreferences();
	const role = (id: string, action: RolePreferenceChoice["action"]) =>
		list().find((row) => (row.kind === "custom" ? row.id : row.name) === id && row.action === action)!;
	const profile = (name: string) => join(cwd, "subagents", name, "settings.json");
	const custom = join(cwd, "custom-agent-profiles");
	function unchanged() {
		expect(input).not.toHaveBeenCalled();
		expect(run.getPendingResponseCount()).toBe(1);
		expect(session.state.messages).toEqual([]);
		expect(session.sessionManager.getEntries()).toEqual(entries);
	}
	return { list, role, select, notify, grant, session, root, cwd, profile, custom, bind, unchanged, hooks, run };
}

test("registered roles only; browsing and cancelling never save or prompt", async () => {
	const f = await fixture();
	const rows = f.list();
	expect(rows.filter((row) => row.kind === "native").map((row) => [row.name, row.action])).toEqual(
		["readsubagent", "implementationsubagent", "visual-critic", "goalanalyzer", "sidetask"].flatMap((name) =>
			["model", "globalmodel", "thinking"].map((action) => [name, action]),
		),
	);
	expect(
		rows
			.filter((row) => row.kind === "custom")
			.map((row) => `${row.id} ${row.action}`)
			.sort(),
	).toEqual(["global:audit model", "global:audit thinking", "project:audit model", "project:audit thinking"]);
	expect(f.select).not.toHaveBeenCalled();
	await f.role("readsubagent", "thinking").choose();
	await f.role("visual-critic", "model").choose();
	await f.role("project:audit", "model").choose();
	expect(f.select).toHaveBeenCalledTimes(3);
	expect(existsSync(f.profile("readsubagent"))).toBe(false);
	expect(readProjectSubagentModel(f.cwd, "visual-critic")).toBeUndefined();
	expect(existsSync(f.custom)).toBe(false);
	f.unchanged();
});

test.each(["legacy", "managed"] as const)("%s: goal analyzer controls are local and independent", async (mode) => {
	const f = await fixture(mode, []);
	const { session } = f;
	const parent = session.model;
	const thinking = session.thinkingLevel;
	const tools = session.getActiveToolNames();
	const settings = () => JSON.parse(readFileSync(f.profile("goalanalyzer"), "utf8"));
	const project = () => readProjectSubagentModel(f.cwd, "goalanalyzer");
	f.select.mockResolvedValueOnce("faux/parent").mockResolvedValueOnce("faux/critic").mockResolvedValueOnce("low");
	await f.role("goalanalyzer", "globalmodel").choose();
	await f.role("goalanalyzer", "model").choose();
	await f.role("goalanalyzer", "thinking").choose();
	expect(settings()).toMatchObject({ defaultProvider: "faux", defaultModel: "parent", defaultThinkingLevel: "low" });
	expect(project()).toEqual({ provider: "faux", model: "critic" });
	await session.prompt("/goalanalyzer");
	expect(f.notify).toHaveBeenCalledWith(
		expect.stringContaining("model: faux/critic · scope: project · thinking: low"),
		"info",
	);
	await session.prompt("/goalanalyzer off");
	expect(f.notify).toHaveBeenLastCalledWith(expect.stringContaining("Usage: /goalanalyzer"), "warning");
	const stale = f.role("goalanalyzer", "thinking");
	const controls = ["model", "globalmodel", "thinking"];
	for (const setting of controls) await session.prompt(`/goalanalyzer ${setting} default`);
	await expect(stale.choose()).rejects.toThrow(/Stale/);
	expect(project()).toBeUndefined();
	expect(settings()).toEqual({});
	f.select.mockResolvedValueOnce("faux/critic").mockResolvedValueOnce("faux/parent").mockResolvedValueOnce("high");
	for (const setting of controls) await session.prompt(`/goalanalyzer ${setting}`);
	expect(project()).toEqual({ provider: "faux", model: "critic" });
	expect(settings()).toMatchObject({ defaultProvider: "faux", defaultModel: "parent", defaultThinkingLevel: "high" });
	await expect(session.steer("/goalanalyzer model")).rejects.toThrow(/cannot be queued/);
	await expect(session.followUp("/goalanalyzer thinking high")).rejects.toThrow(/cannot be queued/);
	expect(session.pendingMessageCount).toBe(0);
	expect(session.model).toBe(parent);
	expect(session.thinkingLevel).toBe(thinking);
	expect(session.getActiveToolNames()).toEqual(tools);
	expect(existsSync(f.profile("vettingagents"))).toBe(false);
	expect(readProjectSubagentModel(f.cwd, "vettingagents")).toBeUndefined();
	f.unchanged();
});

test.each(["legacy", "managed"] as const)("%s: /goal uses one private analyzer and no vetters", async (mode) => {
	const execute = vi.fn();
	const f = await fixture(mode, ["vettingagents"], false, {
		tools: mode === "legacy" ? ["goalanalyzer"] : undefined,
		customTools: [
			{ name: "goalanalyzer", label: "Other", description: "Other", parameters: Type.Object({}), execute },
		],
	});
	const { session } = f;
	expect(session.getToolDefinition("goalanalyzer")).toBeUndefined();
	expect(session.getToolDefinition("vettingagents")).toBeUndefined();
	expect(session.getCallableToolNames()).not.toContain("goalanalyzer");
	await session.prompt("/goalanalyzer globalmodel faux/parent");
	await session.prompt("/goalanalyzer model faux/critic");
	await session.prompt("/goalanalyzer thinking high");
	f.unchanged();
	const requests: string[] = [];
	let parentTools: string[] = [];
	f.run.setResponses([
		({ messages }, _options, _state, model) => {
			parentTools = getCurrentTools(messages).map((tool) => tool.name);
			requests.push(model.id);
			return fauxAssistantMessage("Red and blue.");
		},
		(_context, options, _state, model) => {
			requests.push(`${model.id}:${options?.reasoning}`);
			return fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "Both colors are named." }));
		},
	]);
	await session.prompt("/goal Name two colors.");
	expect(requests).toEqual(["parent", "critic:high"]);
	expect(parentTools).not.toContain("goalanalyzer");
	expect(execute).not.toHaveBeenCalled();
	expect(f.hooks).toEqual(["call:goalanalyzer", "result:goalanalyzer"]);
	expect(f.notify).toHaveBeenCalledWith("Goal complete: Both colors are named.", "info");
	expect(session.getLastAssistantText()).toBe("Red and blue.");
	expect(session.sessionManager.getEntries().filter((entry) => entry.type === "usage")).toMatchObject([
		{ kind: "subagent", model: "critic", note: "goalanalyzer" },
	]);
	expect(session.listSubagentTasks()).toMatchObject(
		mode === "managed" ? [{ role: "goalanalyzer", state: "completed", detached: false, childCount: 1 }] : [],
	);
});

test.each([
	{ excludeTools: ["goalanalyzer"] },
	{ tools: ["vettingagents"] },
	{ tools: ["-goalanalyzer"] },
	{ noTools: "all" },
	{ noTools: "builtin" },
	{ subagentHost: "worker" },
] satisfies CreateAgentSessionOptions[])("unavailable analyzer: %j", async ({ excludeTools, ...options }) => {
	const f = await fixture("managed", excludeTools ?? [], false, options);
	expect(f.role("goalanalyzer", "model")).toBeUndefined();
	await expect(f.session.prompt("/goal Say hello")).rejects.toThrow(/requires goalanalyzer/);
	await f.session.prompt("/goalanalyzer thinking high");
	expect(f.notify).toHaveBeenCalledWith(expect.stringContaining("goalanalyzer is unavailable"), "warning");
	await expect(f.session.steer("/goalanalyzer")).rejects.toThrow(/cannot be queued/);
	expect(existsSync(f.profile("goalanalyzer"))).toBe(false);
	f.unchanged();
});

test("/goal off during analysis cancels the child and prevents completion", async () => {
	const f = await fixture();
	await f.session.prompt("/goalanalyzer model faux/critic");
	let cancelled = false;
	f.run.setResponses([
		fauxAssistantMessage("Red and blue."),
		async (_context, options) => {
			await f.session.prompt("/goal off");
			cancelled = !!options?.signal?.aborted;
			return fauxAssistantMessage(JSON.stringify({ verdict: "DONE", evidence: "Late response." }));
		},
	]);
	await f.session.prompt("/goal Name two colors.");
	expect(cancelled).toBe(true);
	expect(f.notify).not.toHaveBeenCalledWith(expect.stringContaining("Goal complete"), "info");
	expect(f.session.getLastAssistantText()).toBe("Red and blue.");
});

test("native settings discovery never initializes child resources or writes profile files", async () => {
	const f = await fixture();
	const unexpected = new Error("Browsing must stay local");
	const reload = vi.spyOn(DefaultResourceLoader.prototype, "reload").mockRejectedValue(unexpected);
	const resolve = vi.spyOn(DefaultPackageManager.prototype, "resolve").mockRejectedValue(unexpected);
	const fetch = vi.spyOn(globalThis, "fetch").mockRejectedValue(unexpected);
	onTestFinished(() => {
		reload.mockRestore();
		resolve.mockRestore();
		fetch.mockRestore();
	});
	const before = readdirSync(f.cwd, { recursive: true });
	await f.role("readsubagent", "globalmodel").choose();
	await f.role("sidetask", "model").choose();
	expect(readdirSync(f.cwd, { recursive: true })).toEqual(before);
	for (const file of ["auth.json", "models-store.json", "subagents"]) {
		expect(existsSync(join(f.cwd, file))).toBe(false);
	}

	const dir = join(f.cwd, "subagents", "sidetask");
	mkdirSync(dir, { recursive: true });
	writeFileSync(f.profile("sidetask"), JSON.stringify({ defaultThinkingLevel: "low" }));
	const catalog = JSON.parse(readFileSync(join(f.cwd, "models.json"), "utf8"));
	catalog.providers.faux.models = [{ id: "physical" }, { id: "virtual", api: "pi-virtual" }];
	writeFileSync(join(dir, "models.json"), JSON.stringify(catalog));
	writeFileSync(join(dir, "auth.json"), JSON.stringify({ openai: { type: "api_key", key: "faux-key" } }));
	const cached = { ...f.session.model, provider: "openai", id: "cached" };
	writeFileSync(
		join(dir, "models-store.json"),
		JSON.stringify({ openai: { models: [cached], lastModified: Number.MAX_SAFE_INTEGER } }),
	);
	const paths = [f.cwd, dir, ...readdirSync(dir).map((file) => join(dir, file))];
	const revisions = paths.map(getFileRevision);
	await f.role("sidetask", "globalmodel").choose();
	const choices = f.select.mock.calls.at(-1)![1];
	expect(choices).toContain("openai/cached");
	expect(choices).toContain("faux/physical");
	expect(choices).not.toContain("faux/virtual");
	expect(choices).not.toContain("faux/parent");
	expect(paths.map(getFileRevision)).toEqual(revisions);
	expect(reload).not.toHaveBeenCalled();
	expect(resolve).not.toHaveBeenCalled();
	expect(fetch).not.toHaveBeenCalled();
	f.unchanged();
});

test("a stale visual catalog cannot save and a text-only catalog still permits resets", async () => {
	const f = await fixture();
	const models = join(f.cwd, "models.json");
	const catalog = JSON.parse(readFileSync(models, "utf8"));
	f.select.mockImplementationOnce(async (_, choices) => {
		expect(choices).toContain("faux/critic");
		catalog.providers.faux.models = [{ id: "critic", input: ["text"] }];
		writeFileSync(models, JSON.stringify(catalog));
		return "faux/critic";
	});
	await expect(f.role("visual-critic", "model").choose()).rejects.toThrow(/Stale/);
	expect(readProjectSubagentModel(f.cwd, "visual-critic")).toBeUndefined();
	writeProjectSubagentModel(f.cwd, "visual-critic", { provider: "faux", model: "critic" });
	mkdirSync(join(f.cwd, "subagents", "visual-critic"), { recursive: true });
	const settings = f.profile("visual-critic");
	writeFileSync(settings, JSON.stringify({ defaultProvider: "faux", defaultModel: "critic" }));
	f.select.mockResolvedValueOnce("Use global default").mockResolvedValueOnce("Use automatic model selection");
	await f.role("visual-critic", "model").choose();
	await f.role("visual-critic", "globalmodel").choose();
	expect(f.select.mock.calls.slice(1).map(([, choices]) => choices)).toEqual([
		["Use global default"],
		["Use automatic model selection"],
	]);
	expect(readProjectSubagentModel(f.cwd, "visual-critic")).toBeUndefined();
	expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual({});
	f.unchanged();
});

test("changes to fallback sources or role settings invalidate pending global model edits", async () => {
	const f = await fixture();
	const dir = join(f.cwd, "subagents", "readsubagent");
	mkdirSync(dir, { recursive: true });
	const settings = f.profile("readsubagent");
	const initial = JSON.stringify({ defaultProvider: "faux", defaultModel: "parent" });
	writeFileSync(settings, initial);
	const models = readFileSync(join(f.cwd, "models.json"), "utf8");
	for (const [path, content] of [
		[join(f.cwd, "auth.json"), "{}"],
		[join(dir, "auth.json"), "{}"],
		[join(f.cwd, "models-store.json"), "{}"],
		[join(dir, "models.json"), models],
	]) {
		f.select.mockImplementationOnce(async () => {
			writeFileSync(path, content);
			return "Use automatic model selection";
		});
		await expect(f.role("readsubagent", "globalmodel").choose()).rejects.toThrow(/Stale/);
		expect(readFileSync(settings, "utf8")).toBe(initial);
	}
	f.select.mockImplementationOnce(async () => {
		writeFileSync(settings, "{}");
		return "faux/critic";
	});
	await expect(f.role("readsubagent", "globalmodel").choose()).rejects.toThrow(/Stale/);
	expect(readFileSync(settings, "utf8")).toBe("{}");
	f.unchanged();
});

test.each(["faux/critic", "Use global default"])("a nearer .git prevents project selection %s", async (choice) => {
	const f = await fixture("managed", [], true);
	const original = { provider: "faux", model: "parent" };
	const reset = choice === "Use global default";
	if (reset) writeProjectSubagentModel(f.cwd, "readsubagent", original);
	f.select.mockImplementationOnce(async () => {
		mkdirSync(join(f.cwd, ".git"));
		if (reset) writeProjectSubagentModel(f.cwd, "readsubagent", original);
		return choice;
	});
	await expect(f.role("readsubagent", "model").choose()).rejects.toThrow(/Stale/);
	for (const dir of [f.root, f.cwd]) {
		expect(readProjectSubagentModel(dir, "readsubagent")).toEqual(reset ? original : undefined);
	}
	f.unchanged();
});

test("replacing the checkout marker or project override invalidates reset at the same path", async () => {
	const f = await fixture();
	const original = { provider: "faux", model: "parent" };
	writeProjectSubagentModel(f.cwd, "readsubagent", original);
	f.select.mockImplementationOnce(async () => {
		renameSync(join(f.cwd, ".git"), join(f.cwd, "previous-marker"));
		mkdirSync(join(f.cwd, ".git"));
		return "Use global default";
	});
	await expect(f.role("readsubagent", "model").choose()).rejects.toThrow(/Stale/);
	f.select.mockImplementationOnce(async () => {
		writeProjectSubagentModel(f.cwd, "readsubagent", original);
		return "Use global default";
	});
	await expect(f.role("readsubagent", "model").choose()).rejects.toThrow(/Stale/);
	expect(readProjectSubagentModel(f.cwd, "readsubagent")).toEqual(original);
	f.unchanged();
});

test("legacy and explicit exclusions omit unavailable roles", async () => {
	const f = await fixture("legacy");
	expect(f.list().every((row) => row.kind === "native" && row.name !== "sidetask")).toBe(true);
	expect(f.role("readsubagent", "model")).toBeDefined();
	f.unchanged();
});

test("busy session and replaced registration reject saved callbacks", async () => {
	const f = await fixture("managed", ["custom_agent", "sidetask"]);
	expect(f.list().every((row) => row.kind === "native" && row.name !== "sidetask")).toBe(true);
	const stale = f.role("readsubagent", "thinking");
	const idle = vi.spyOn(f.session, "isIdle", "get").mockReturnValue(false);
	await expect(stale.choose()).rejects.toThrow(/busy/);
	idle.mockRestore();
	await f.session.reload();
	await expect(stale.choose()).rejects.toThrow(/Stale/);
	expect(f.select).not.toHaveBeenCalled();
	expect(existsSync(f.profile("readsubagent"))).toBe(false);
});

test("a newer native command wins over an open picker", async () => {
	const f = await fixture();
	f.select.mockImplementationOnce(async () => {
		await f.session.prompt("/readsubagent thinking low");
		return "high";
	});
	await expect(f.role("readsubagent", "thinking").choose()).rejects.toThrow(/Stale/);
	expect(JSON.parse(readFileSync(f.profile("readsubagent"), "utf8")).defaultThinkingLevel).toBe("low");
	f.unchanged();
});

test("native scope, vision filtering and defaults use existing pickers", async () => {
	const f = await fixture();
	const settings = () => JSON.parse(readFileSync(f.profile("sidetask"), "utf8"));
	f.select.mockResolvedValueOnce("faux/critic");
	await f.role("visual-critic", "model").choose();
	expect(f.select.mock.calls[0].slice(0, 2)).toEqual([
		"Select project model for visual-critic",
		["faux/critic", "Use global default"],
	]);
	expect(readProjectSubagentModel(f.cwd, "visual-critic")).toMatchObject({ provider: "faux", model: "critic" });
	f.select.mockResolvedValueOnce("Use global default");
	await f.role("visual-critic", "model").choose();
	expect(readProjectSubagentModel(f.cwd, "visual-critic")).toBeUndefined();
	f.select.mockResolvedValueOnce("faux/parent").mockResolvedValueOnce("high");
	await f.role("sidetask", "globalmodel").choose();
	await f.role("sidetask", "thinking").choose();
	expect(settings()).toMatchObject({ defaultProvider: "faux", defaultModel: "parent", defaultThinkingLevel: "high" });
	expect(readProjectSubagentModel(f.cwd, "sidetask")).toBeUndefined();
	f.select.mockResolvedValueOnce("Use parent model").mockResolvedValueOnce("default");
	await f.role("sidetask", "globalmodel").choose();
	await f.role("sidetask", "thinking").choose();
	expect(settings()).toEqual({});
	f.unchanged();
});

test("custom qualified model and thinking overrides reset independently", async () => {
	const f = await fixture();
	const profile = () => JSON.parse(readFileSync(join(f.custom, readdirSync(f.custom)[0]), "utf8"));
	f.select.mockResolvedValueOnce("faux/critic").mockResolvedValueOnce("high");
	await f.role("project:audit", "model").choose();
	await f.role("project:audit", "thinking").choose();
	expect(profile()).toMatchObject({ model: { provider: "faux", id: "critic" }, thinking: "high" });
	f.select.mockResolvedValue("default");
	await f.role("project:audit", "model").choose();
	expect(profile().thinking).toBe("high");
	expect(profile().model).toBeUndefined();
	await f.role("project:audit", "thinking").choose();
	expect(profile().thinking).toBeUndefined();
	f.unchanged();
});

test("lost trust and UI replacement invalidate pending selections before persistence", async () => {
	const f = await fixture();
	const stale = f.role("global:audit", "model");
	await f.bind();
	await expect(stale.choose()).rejects.toThrow(/Stale/);
	expect(f.select).not.toHaveBeenCalled();
	f.select.mockImplementationOnce(async () => {
		f.grant.abort();
		return "high";
	});
	await expect(f.role("project:audit", "thinking").choose()).rejects.toThrow(/unavailable/);
	expect(f.role("project:audit", "model")).toBeUndefined();
	expect(existsSync(f.custom)).toBe(false);
	f.select.mockImplementationOnce(async () => {
		await f.bind();
		return "faux/critic";
	});
	await expect(f.role("visual-critic", "model").choose()).rejects.toThrow(/Stale/);
	expect(readProjectSubagentModel(f.cwd, "visual-critic")).toBeUndefined();
	f.select.mockImplementationOnce(async () => {
		await f.role("global:audit", "thinking").choose();
		return "high";
	});
	await expect(f.role("sidetask", "thinking").choose()).rejects.toThrow(/Stale/);
	expect(existsSync(f.profile("sidetask"))).toBe(false);
	f.unchanged();
});
