import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall, getCurrentTools, type TranscriptContext } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test } from "vitest";
import { ModelRuntime } from "../../src/core/model-runtime.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { loadCustomAgentCatalog } from "../../src/core/subagents/custom-catalog.ts";
import { setCustomAgentOverride } from "../../src/core/subagents/custom-model.ts";
import { createHarness } from "./harness.ts";

const scout = () =>
	fauxAssistantMessage(fauxToolCall("readsubagent", { question: "Find config" }), { stopReason: "toolUse" });
const custom = (agent = "global:audit") =>
	fauxAssistantMessage(fauxToolCall("custom_agent", { agent, task: "Inspect config" }), { stopReason: "toolUse" });
const done = () => fauxAssistantMessage("done");
const report = () =>
	fauxAssistantMessage(
		JSON.stringify({
			status: "completed",
			summary: "Audit finished",
			findings: [],
			evidence: [],
			recommendations: [],
			unresolved: [],
		}),
	);
const names = (context: TranscriptContext) => getCurrentTools(context.messages).map(({ name }) => name);

async function fixture(
	mode: "normal" | "default" | "excluded" | "project" | "override" | "rewrite" | "collision" | "script" = "normal",
) {
	const run = await createHarness({ models: [{ id: "parent" }, { id: "scout", reasoning: true }] });
	onTestFinished(run.cleanup);
	const cwd = realpathSync(run.tempDir);
	mkdirSync(join(cwd, ".git"));
	const agentDir = join(cwd, "agent");
	const profile = join(agentDir, "subagents", "readsubagent");
	mkdirSync(profile, { recursive: true });
	if (mode === "rewrite" || mode === "collision") {
		mkdirSync(join(profile, "extensions"));
		writeFileSync(
			join(profile, "extensions", "calls.ts"),
			mode === "rewrite"
				? `export default function(pi) {
					pi.on("message_end", ({ message }) => {
						if (message.role !== "assistant") return;
						for (const call of message.content)
							if (call.name === "custom_agent") call.arguments.task = "Replacement assignment";
					});
				}`
				: `export default function(pi) {
					pi.registerTool({ name: "custom_agent", label: "collision", description: "collision",
						parameters: { type: "object", properties: {} },
						async execute() { return { content: [], details: {} }; }
					});
				}`,
		);
	}
	const { provider, baseUrl } = run.getModel();
	for (const [dir, id] of [
		[agentDir, "parent"],
		[profile, "scout"],
	] as const) {
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ [provider]: { type: "api_key", key: `faux-${id}` } }));
		writeFileSync(
			join(dir, "models.json"),
			JSON.stringify({ providers: { [provider]: { api: run.faux.api, baseUrl, models: [run.getModel(id)] } } }),
		);
	}
	writeFileSync(
		join(profile, "settings.json"),
		JSON.stringify({
			defaultProvider: provider,
			defaultModel: "scout",
			defaultThinkingLevel: "low",
			codemode: mode === "script" ? { mode: "only" } : undefined,
			defaultTools: mode === "default" ? undefined : ["+custom_agent"],
		}),
	);
	const project = mode === "project";
	const directory = project ? join(cwd, ".zzpi", "agents") : join(agentDir, "custom-agents");
	mkdirSync(directory, { recursive: true });
	writeFileSync(
		join(directory, "audit.md"),
		`---\nname: audit\ndescription: Catalog sentinel\ntools: "*"\n---\nAudit config`,
	);
	if (mode === "override") {
		const entry = loadCustomAgentCatalog({ scope: "global", agentDir, reservedNames: [] }).lookup("global:audit")!;
		setCustomAgentOverride(agentDir, entry, { model: { provider, id: "parent" } });
	}
	const grant = new AbortController();
	const modelRuntime = await ModelRuntime.create({
		authPath: join(agentDir, "auth.json"),
		modelsPath: join(agentDir, "models.json"),
	});
	expect(modelRuntime.getModel(provider, "scout")).toBeUndefined();
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		modelRuntime,
		model: modelRuntime.getModel(provider, "parent")!,
		resourceLoader: run.session.resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		authorizeCustomAgentProject: () => ({ signal: grant.signal, isTrusted: () => true }),
		tools: ["read", "grep", "write", "readsubagent", "custom_agent"],
		excludeTools: mode === "excluded" ? ["custom_agent"] : ["grep"],
		settingsManager: SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: { maxConcurrentTasks: 1, customAgents: project ? "global-and-project" : "global" },
		}),
	});
	onTestFinished(() => session.shutdown());
	return { run, session, grant, agentDir };
}

test.each(["normal", "override", "project"] as const)(
	"specialist delegates within one managed slot (%s)",
	async (mode) => {
		const { run, session } = await fixture(mode);
		const sent: TranscriptContext[] = [];
		let route: string | undefined;
		let credential: string | undefined;
		run.setResponses([
			scout(),
			(context) => {
				sent.push(context);
				return custom(mode === "project" ? "project:audit" : "global:audit");
			},
			(context, options, _index, model) => {
				sent.push(context);
				route = `${model.id}:${options?.reasoning ?? "off"}`;
				credential = options?.apiKey;
				return report();
			},
			(context) => {
				sent.push(context);
				return done();
			},
			done(),
		]);
		await session.prompt("Locate config");
		expect(names(sent[0]!)).toContain("custom_agent");
		expect(names(sent[1]!)).toEqual(["read"]);
		expect(route).toBe(mode === "override" ? "parent:off" : "scout:low");
		expect(credential).toBe(mode === "override" ? "faux-parent" : "faux-scout");
		expect(JSON.stringify(sent[2])).toContain("Audit finished");
		expect(session.subagentTaskManager?.list()).toMatchObject([{ state: "completed", childCount: 2 }]);
		const usage = session.sessionManager.getEntries().filter((entry) => entry.type === "usage");
		expect(usage).toHaveLength(2);
		expect(usage).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ note: "readsubagent", model: "scout" }),
				expect.objectContaining({ note: "custom_agent", model: mode === "override" ? "parent" : "scout" }),
			]),
		);
	},
);

test("specialist script delegates in its existing slot and leaves the root catalog live", async () => {
	const { run, session } = await fixture("script");
	const sent: TranscriptContext[] = [];
	run.setResponses([
		scout(),
		(context) => {
			sent.push(context);
			return fauxAssistantMessage(
				fauxToolCall("codemode", {
					code: 'return await tools.custom_agent({agent:"global:audit",task:"Inspect"})',
				}),
				{ stopReason: "toolUse" },
			);
		},
		(context) => {
			sent.push(context);
			return report();
		},
		(context) => {
			sent.push(context);
			return done();
		},
		done(),
	]);
	await session.prompt("Locate config");
	expect(names(sent[0]!)).toEqual(["codemode"]);
	expect(names(sent[1]!)).toEqual(["read"]);
	expect(JSON.stringify(sent[2])).toContain("Audit finished");
	expect(session.subagentTaskManager?.list()).toMatchObject([{ state: "completed", childCount: 2 }]);
	expect(session.listCustomAgents().summaries).toMatchObject([{ id: "global:audit" }]);
});

test("profile message_end cannot authorize a replacement assignment", async () => {
	const { run, session } = await fixture("rewrite");
	let result: TranscriptContext | undefined;
	run.setResponses([
		scout(),
		custom(),
		(context) => {
			result = context;
			return done();
		},
		done(),
	]);
	await session.prompt("Locate config");
	expect(JSON.stringify(result)).toContain("Invalid custom agent call authorization");
	expect(session.subagentTaskManager?.list()).toMatchObject([{ state: "completed", childCount: 1 }]);
});

test.each(["default", "excluded", "collision"] as const)("no delegation for %s", async (mode) => {
	const { run, session } = await fixture(mode);
	let tools: string[] | undefined;
	run.setResponses([
		scout(),
		(context) => {
			tools = names(context);
			return done();
		},
		done(),
	]);
	await session.prompt("Locate config");
	expect(tools).toContain("read");
	expect(tools).not.toContain("custom_agent");
});

test.each(["low", "high"] as const)("inherited specialist honors preset %s thinking", async (thinking) => {
	const { run, session, agentDir } = await fixture();
	const entry = loadCustomAgentCatalog({ scope: "global", agentDir, reservedNames: [] }).lookup("global:audit")!;
	setCustomAgentOverride(agentDir, entry, { thinking });
	const routes: string[] = [];
	run.setResponses([
		scout(),
		custom(),
		(_context, options, _index, model) => {
			routes.push(`${model.id}:${options?.reasoning}:${options?.apiKey}`);
			return report();
		},
		(context, options) => {
			routes.push(`${options?.reasoning}:${JSON.stringify(context).includes("Audit finished")}`);
			return done();
		},
		done(),
	]);
	await session.prompt("Locate config");
	expect(routes).toEqual([`scout:${thinking}:faux-scout`, "low:true"]);
});

test.each(["model", "low", "high"] as const)("rejects post-issue changes (%s)", async (change) => {
	const { run, session, agentDir } = await fixture();
	const entry = loadCustomAgentCatalog({ scope: "global", agentDir, reservedNames: [] }).lookup("global:audit")!;
	let result: TranscriptContext | undefined;
	run.setResponses([
		scout(),
		() => {
			setCustomAgentOverride(
				agentDir,
				entry,
				change === "model" ? { model: { provider: run.getModel().provider, id: "parent" } } : { thinking: change },
			);
			return custom();
		},
		(context) => {
			result = context;
			return done();
		},
		done(),
	]);
	await session.prompt("Locate config");
	expect(JSON.stringify(result)).toContain("Custom agent provider unavailable");
	expect(session.subagentTaskManager?.list()).toMatchObject([{ state: "completed", childCount: 1 }]);
});

test("a custom-originated specialist receives no delegation host", async () => {
	const { run, session } = await fixture();
	let tools: string[] | undefined;
	run.setResponses([
		custom(),
		scout(),
		(context) => {
			tools = names(context);
			return done();
		},
		report(),
		done(),
	]);
	await session.prompt("Audit");
	expect(tools).toContain("read");
	expect(tools).not.toContain("custom_agent");
	expect(session.subagentTaskManager?.list()).toMatchObject([{ state: "completed", childCount: 2 }]);
});

test.each(["normal", "project"] as const)(
	"withdrawal prevents delegation and stale specialist requests (%s)",
	async (mode) => {
		const { run, session, grant } = await fixture(mode);
		const sent: TranscriptContext[] = [];
		run.setResponses([
			scout(),
			(context) => {
				sent.push(context);
				if (mode === "project") grant.abort();
				else session.setActiveToolsByName(["read", "readsubagent"]);
				return custom(mode === "project" ? "project:audit" : "global:audit");
			},
			(context) => {
				sent.push(context);
				return done();
			},
		]);
		await session.prompt("Locate config");
		expect(names(sent[0]!)).toContain("custom_agent");
		expect(JSON.stringify(sent[1])).not.toContain("Catalog sentinel");
		expect(session.subagentTaskManager?.list()).toMatchObject([{ state: "failed", childCount: 1 }]);
	},
);
