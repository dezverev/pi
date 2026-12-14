import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { createProjectTrustContext } from "../src/cli/project-trust.ts";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR } from "../src/config.ts";
import { resolveProjectTrusted } from "../src/core/project-trust.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { ProjectTrustStore } from "../src/core/trust-manager.ts";

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function fixture() {
	const temp = realpathSync(mkdtempSync(join(tmpdir(), "pi-custom-trust-")));
	roots.push(temp);
	const agent = join(temp, "profile");
	const project = join(temp, "checkout");
	const nested = join(project, "nested");
	const globalDir = join(agent, "custom-agents");
	const projectDir = join(project, ".zzpi", "agents");
	for (const dir of [globalDir, projectDir, nested, join(project, ".git")]) mkdirSync(dir, { recursive: true });
	for (const dir of [globalDir, projectDir]) {
		writeFileSync(join(dir, "audit.md"), "---\nname: audit\ndescription: Check source\n---\nReport observations.");
	}
	return { temp, project, nested, agent, globalDir, projectDir, trustStore: new ProjectTrustStore(agent) };
}

interface Scenario {
	name: string;
	saved?: "root" | "nested" | "parent" | "deny";
	nested?: boolean;
	flag?: string;
	always?: boolean;
	extension?: boolean;
	remember?: boolean;
	rpc?: boolean;
	resume?: boolean;
	scope?: string;
	legacy?: boolean;
	projectRead?: boolean;
}

const cases: Scenario[] = [
	{ name: "saved root", saved: "root", projectRead: true },
	{ name: "resumed cwd", resume: true, saved: "root", projectRead: true },
	{ name: "resumed cwd with veto", resume: true, saved: "root", flag: "--no-approve" },
	{ name: "inherited RPC", saved: "parent", nested: true, rpc: true, projectRead: true },
	{ name: "no decision", rpc: true },
	{ name: "no protected resources" },
	{ name: "extension yes without remember", extension: true },
	{ name: "remembered extension yes", remember: true },
	{ name: "remembered yes over denial", remember: true, saved: "deny" },
	{ name: "remembered yes over approval", remember: true, saved: "root", projectRead: true },
	{ name: "remembered yes over inherited approval", remember: true, saved: "parent", projectRead: true },
	{ name: "explicit global default", always: true, projectRead: true },
	{ name: "denial over default", saved: "deny", always: true },
	{ name: "denial over flag", saved: "deny", flag: "--approve" },
	{ name: "negative flag", saved: "root", flag: "--no-approve", always: true },
	{ name: "positive flag", flag: "--approve", projectRead: true },
	{ name: "nested flag", nested: true, flag: "--approve" },
	{ name: "nested approval", nested: true, saved: "nested" },
	{ name: "nested default", nested: true, always: true },
	{ name: "global only", scope: "global", saved: "root" },
	{ name: "disabled", scope: "off", saved: "root" },
	{ name: "legacy", legacy: true, saved: "root" },
];

function checkStartup(scenario: Scenario) {
	const { temp, project, nested, agent, globalDir, projectDir, trustStore } = fixture();
	const cwd = scenario.nested ? nested : project;
	const trust = join(agent, "trust.json");
	if (scenario.saved) {
		const target = scenario.saved === "nested" ? nested : scenario.saved === "parent" ? temp : project;
		trustStore.set(target, scenario.saved !== "deny");
	}
	const before = existsSync(trust) ? readFileSync(trust, "utf8") : undefined;
	const settings = JSON.stringify({
		subagentExecutionMode: scenario.legacy ? "legacy" : "managed",
		subagentTasks: { customAgents: scenario.scope ?? "global-and-project" },
		defaultProjectTrust: scenario.always ? "always" : undefined,
	});
	writeFileSync(join(agent, "settings.json"), settings);
	if (scenario.extension || scenario.remember) {
		mkdirSync(join(cwd, CONFIG_DIR_NAME), { recursive: true });
		writeFileSync(join(cwd, CONFIG_DIR_NAME, "settings.json"), "{}");
	}
	const extension = join(temp, "startup.ts");
	writeFileSync(
		extension,
		`export default function (pi) {
		pi.on("project_trust", () => {
			console.error("extension answered");
			return { trusted: "yes", remember: ${Boolean(scenario.remember)} };
		});
		pi.on("session_start", () => {
			console.error("session started");
			if (!${Boolean(scenario.rpc)}) process.exit(0);
		});
	}`,
	);
	const probe = join(temp, "probe.mjs");
	writeFileSync(
		probe,
		`import fs from "node:fs";
		const dirs = new Map([[${JSON.stringify(globalDir)}, "global"], [${JSON.stringify(projectDir)}, "project"]]);
		const open = fs.opendirSync;
		fs.opendirSync = (path, ...args) => {
			if (dirs.has(path)) console.error("catalog:" + dirs.get(path));
			return open(path, ...args);
		};`,
	);
	const session = join(temp, "resume.jsonl");
	if (scenario.resume) {
		const header = { type: "session", version: 3, id: "probe", timestamp: new Date().toISOString(), cwd };
		writeFileSync(session, `${JSON.stringify(header)}\n`);
	}
	const result = spawnSync(
		process.execPath,
		[
			"--import",
			pathToFileURL(probe).href,
			"--import",
			new URL("../src/experimental/source-resolver.ts", import.meta.url).href,
			join(import.meta.dirname, "../src/cli.ts"),
			...(scenario.resume ? ["--session", session] : ["--no-session"]),
			"-e",
			extension,
			"--model",
			"openai/gpt-4o",
			"--api-key",
			"synthetic",
			...(scenario.flag ? [scenario.flag] : []),
			...(scenario.rpc ? ["--mode", "rpc"] : ["-p", "startup"]),
		],
		{
			cwd: scenario.resume ? temp : cwd,
			env: { PATH: process.env.PATH, HOME: temp, USERPROFILE: temp, [ENV_AGENT_DIR]: agent, PI_OFFLINE: "1" },
			input: scenario.rpc ? '{"type":"get_state"}\n' : "",
			encoding: "utf8",
			timeout: 20_000,
			killSignal: "SIGKILL",
		},
	);
	expect(result.status, result.stderr).toBe(0);
	expect(result.stderr).toContain("session started");
	expect(result.stdout + result.stderr).not.toContain("Trust project folder?");
	if (scenario.rpc) expect(result.stdout).toContain('"command":"get_state"');
	if (scenario.extension || scenario.remember) expect(result.stderr).toContain("extension answered");
	expect(result.stderr.includes("catalog:global")).toBe(!scenario.legacy && scenario.scope !== "off");
	expect(result.stderr.includes("catalog:project")).toBe(Boolean(scenario.projectRead));
	if (scenario.remember) {
		expect(JSON.parse(readFileSync(trust, "utf8"))).toEqual({ ...(before ? JSON.parse(before) : {}), [cwd]: true });
		expect(trustStore.allowsCustomAgentProject(project, cwd, false)).toBe(true);
	} else {
		expect(existsSync(trust) ? readFileSync(trust, "utf8") : undefined).toBe(before);
	}
	expect(readFileSync(join(agent, "settings.json"), "utf8")).toBe(settings);
}

it.each(cases)("source startup: $name", checkStartup, 30_000);

it("notifies only for a positive session-only user selection", async () => {
	const { project: cwd, trustStore, agent } = fixture();
	const context = createProjectTrustContext({
		cwd,
		mode: "interactive",
		hasUI: true,
		settingsManager: SettingsManager.inMemory(),
	});
	const onSessionOnlyAllow = vi.fn();
	const select = vi.fn(async () => "Trust (this session only)");
	context.ui.select = select;
	const resolve = () => resolveProjectTrusted({ cwd, trustStore, projectTrustContext: context, onSessionOnlyAllow });
	expect(await resolve()).toBe(true);
	expect(select).not.toHaveBeenCalled();
	mkdirSync(join(cwd, CONFIG_DIR_NAME), { recursive: true });
	writeFileSync(join(cwd, CONFIG_DIR_NAME, "settings.json"), "{}");
	select.mockResolvedValueOnce("Do not trust (this session only)");
	expect(await resolve()).toBe(false);
	expect(onSessionOnlyAllow).not.toHaveBeenCalled();
	expect(await resolve()).toBe(true);
	expect(onSessionOnlyAllow).toHaveBeenCalledTimes(1);
	expect(existsSync(join(agent, "trust.json"))).toBe(false);
	select.mockResolvedValueOnce("Trust");
	expect(await resolve()).toBe(true);
	expect(await resolve()).toBe(true);
	expect(onSessionOnlyAllow).toHaveBeenCalledTimes(1);
});
