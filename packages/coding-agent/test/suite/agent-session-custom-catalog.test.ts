import { getEventListeners } from "node:events";
import fs from "node:fs";
import { join } from "node:path";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { createAgentSessionFromServices, createAgentSessionServices } from "../../src/core/agent-session-services.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import type { AuthorizeCustomAgentProject } from "../../src/core/subagents/custom-generation.ts";
import { createCustomAgentProjectAuthorizer, ProjectTrustStore } from "../../src/core/trust-manager.ts";
import { createHarness } from "./harness.ts";

const empty = { summaries: [], diagnostics: [] };
const globalOnly = { summaries: [{ id: "global:audit", description: "Original" }], diagnostics: [] };

function put(dir: string, name: string, description = "Original") {
	fs.writeFileSync(join(dir, `${name}.md`), `---\nname: ${name}\ndescription: ${description}\n---\nPrivate body`);
}

afterEach(() => {
	vi.restoreAllMocks();
});

async function fixture(scope: "off" | "global" | "global-and-project" = "global-and-project", legacy = false) {
	const run = await createHarness();
	onTestFinished(run.cleanup);
	const root = fs.realpathSync(run.tempDir);
	const agentDir = join(root, "profile");
	const cwd = join(root, "nested");
	const global = join(agentDir, "custom-agents");
	const project = join(root, ".zzpi", "agents");
	for (const dir of [cwd, global, project, join(root, ".git")]) fs.mkdirSync(dir, { recursive: true });
	put(global, "audit");
	put(project, "audit", "Project");
	fs.writeFileSync(join(project, "private.md"), "Invalid private file");
	const settingsManager = SettingsManager.inMemory({
		subagentExecutionMode: legacy ? "legacy" : "managed",
		subagentTasks: { customAgents: scope, sidetask: false, backgroundExecution: false, contextForking: false },
	});
	const services = await createAgentSessionServices({
		cwd,
		agentDir,
		settingsManager,
		modelRuntime: run.session.modelRuntime,
		resourceLoaderOptions: { noExtensions: true, noContextFiles: true },
	});
	const host = new AbortController();
	const grant = vi.fn((path: string) => (path === root ? { signal: host.signal, isTrusted: () => true } : undefined));
	const open = vi.spyOn(fs, "opendirSync");
	async function start(authorizeCustomAgentProject?: AuthorizeCustomAgentProject, worker = false) {
		const { session } = await createAgentSessionFromServices({
			services,
			sessionManager: SessionManager.inMemory(cwd),
			model: run.getModel(),
			subagentHost: worker ? "worker" : "sdk",
			authorizeCustomAgentProject,
		});
		onTestFinished(() => session.shutdown());
		return session;
	}
	return { global, project, root, grant, host, settingsManager, start, open, services };
}

test.each(["legacy", "off", "worker"])("%s never discovers on startup or reload", async (kind) => {
	const f = await fixture(kind === "off" ? "off" : "global-and-project", kind === "legacy");
	const session = await f.start(f.grant, kind === "worker");
	expect(session.listCustomAgents()).toEqual(empty);
	await session.reload();
	expect(session.listCustomAgents()).toEqual(empty);
	expect(f.grant).not.toHaveBeenCalled();
	expect(f.open.mock.calls.map(([path]) => path)).not.toContain(f.global);
	expect(f.open.mock.calls.map(([path]) => path)).not.toContain(f.project);
});

test.each(["global", "absent", "denied", "untrusted"])("%s: no project access or diagnostics", async (kind) => {
	const f = await fixture(kind === "global" ? "global" : "global-and-project");
	if (kind === "untrusted") f.settingsManager.setProjectTrusted(false);
	if (kind === "denied") f.grant.mockReturnValue(undefined);
	const session = await f.start(kind === "absent" ? undefined : f.grant);
	expect(session.listCustomAgents()).toEqual(globalOnly);
	expect(f.open.mock.calls.map(([path]) => path)).toContain(f.global);
	expect(f.open.mock.calls.map(([path]) => path)).not.toContain(f.project);
	expect(f.grant).toHaveBeenCalledTimes(kind === "denied" ? 1 : 0);
});

test("rejects native names, controls and slash aliases even without their features", async () => {
	const f = await fixture("global");
	const reserved = [
		"read",
		"powershell",
		"reload",
		"implementation-mode",
		"debug",
		"visual-critic",
		"agents",
		"sidetask",
		"subagents",
		"tasks",
		"task-start",
		"task-result",
		"task-cancel",
		"custom-agent",
		"codemode",
	];
	for (const name of reserved) put(f.global, name);
	const session = await f.start();
	const view = session.listCustomAgents();
	expect(view.summaries).toEqual(globalOnly.summaries);
	expect(view.diagnostics).toHaveLength(reserved.length);
	expect(JSON.stringify(view)).not.toContain("Private body");
});

test("a trust downgrade inside grant validation prevents even the initial project read", async () => {
	const f = await fixture();
	const session = await f.start(() => ({
		signal: f.host.signal,
		isTrusted() {
			f.settingsManager.setProjectTrusted(false);
			f.settingsManager.setProjectTrusted(true);
			return true;
		},
	}));
	expect(session.listCustomAgents()).toEqual(globalOnly);
	expect(f.open.mock.calls.map(([path]) => path)).not.toContain(f.project);
});

test("startup failure retires the authorized generation", async () => {
	const f = await fixture();
	const startup = f.start((root) => {
		vi.spyOn(f.services.resourceLoader, "getExtensions").mockImplementationOnce(() => {
			throw new Error("failed initialization");
		});
		return f.grant(root);
	});
	await expect(startup).rejects.toThrow("failed initialization");
	expect(f.open.mock.calls.map(([path]) => path)).toContain(f.project);
	expect(getEventListeners(f.host.signal, "abort")).toHaveLength(0);
});

test.each(["signal", "settings"])("%s immediately and permanently withdraws the granted project", async (kind) => {
	const f = await fixture();
	const session = await f.start(f.grant);
	expect(f.grant).toHaveBeenCalledWith(f.root);
	expect(session.listCustomAgents()).toEqual({
		summaries: [...globalOnly.summaries, { id: "project:audit", description: "Project" }],
		diagnostics: ["project:private: rejected custom agent"],
	});
	expect(getEventListeners(f.host.signal, "abort")).toHaveLength(1);
	if (kind === "signal") f.host.abort();
	else {
		f.settingsManager.setProjectTrusted(false);
		f.settingsManager.setProjectTrusted(true);
	}
	expect(getEventListeners(f.host.signal, "abort")).toHaveLength(0);
	expect(session.listCustomAgents()).toEqual(globalOnly);
	expect(session.listCustomAgents()).toEqual(globalOnly);
	expect(f.grant).toHaveBeenCalledTimes(1);
});

test("reload never uses the prior trust default to read a newly enabled project catalog", async () => {
	const run = await createHarness();
	onTestFinished(run.cleanup);
	const cwd = fs.realpathSync(run.tempDir);
	const agentDir = join(cwd, "profile");
	const projectDir = join(cwd, ".zzpi", "agents");
	fs.mkdirSync(projectDir, { recursive: true });
	fs.mkdirSync(agentDir, { recursive: true });
	put(projectDir, "audit");
	function save(defaultProjectTrust: string, customAgents: string) {
		fs.writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				subagentExecutionMode: "managed",
				defaultProjectTrust,
				subagentTasks: { customAgents },
			}),
		);
	}
	save("always", "off");
	const services = await createAgentSessionServices({
		cwd,
		agentDir,
		modelRuntime: run.session.modelRuntime,
		resourceLoaderOptions: { noExtensions: true, noContextFiles: true },
	});
	const { session } = await createAgentSessionFromServices({
		services,
		sessionManager: SessionManager.inMemory(cwd),
		model: run.getModel(),
		authorizeCustomAgentProject: createCustomAgentProjectAuthorizer({
			cwd,
			trustStore: new ProjectTrustStore(agentDir),
		}),
	});
	onTestFinished(() => session.shutdown());
	const open = vi.spyOn(fs, "opendirSync");
	save("never", "global-and-project");
	await session.reload();
	expect(open.mock.calls.map(([path]) => path)).not.toContain(projectDir);
	expect(session.listCustomAgents()).toEqual(empty);
	save("always", "global-and-project");
	await session.reload();
	expect(session.listCustomAgents().summaries.map(({ id }) => id)).toEqual(["project:audit"]);
	save("never", "global-and-project");
	expect(session.listCustomAgents()).toEqual(empty);
});

test("preflight veto preserves the live catalog; commit freezes the next snapshot and legacy retires it", async () => {
	const f = await fixture();
	const session = await f.start(f.grant);
	const original = session.listCustomAgents();
	put(f.global, "audit", "Changed");
	expect(session.listCustomAgents()).toEqual(original);
	const beforeTeardown = vi.fn(() => put(f.global, "audit", "Later"));
	f.open.mockImplementationOnce(() => {
		throw new Error("private I/O details");
	});
	await expect(session.reload({ beforeTeardown })).rejects.toThrow("Cannot read custom agent directory");
	expect(beforeTeardown).not.toHaveBeenCalled();
	expect(session.listCustomAgents()).toEqual(original);
	expect(getEventListeners(f.host.signal, "abort")).toHaveLength(1);
	await session.reload({ beforeTeardown });
	expect(session.listCustomAgents().summaries[0].description).toBe("Changed");
	expect(getEventListeners(f.host.signal, "abort")).toHaveLength(1);
	await f.settingsManager.saveSubagentExecution({ subagentExecutionMode: "legacy" });
	await session.reload();
	expect(session.listCustomAgents()).toEqual(empty);
	expect(getEventListeners(f.host.signal, "abort")).toHaveLength(0);
});

test.each(["rollback", "dispose", "shutdown"])("%s closes catalog access and releases grants", async (kind) => {
	const f = await fixture();
	const session = await f.start(f.grant);
	expect(session.listCustomAgents().summaries).toHaveLength(2);
	if (kind === "rollback") {
		const beforeTeardown = () => {
			throw new Error("failure");
		};
		await expect(session.reload({ beforeTeardown })).rejects.toThrow(/restart required/);
	} else if (kind === "dispose") session.dispose();
	else await session.shutdown();
	expect(session.listCustomAgents()).toEqual(empty);
	expect(getEventListeners(f.host.signal, "abort")).toHaveLength(0);
});
