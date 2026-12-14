import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { discoverAgents } from "../examples/extensions/subagent/agents.ts";
import { CONFIG_DIR_NAME, ENV_AGENT_DIR, getAgentDir } from "../src/config.ts";
import { loadCustomAgentCatalog } from "../src/core/subagents/custom-catalog.ts";

it("does not let aliases reinterpret native files as unrestricted example roles", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "custom-agent-alias-")));
	try {
		const profile = join(root, "profile");
		const project = join(root, "checkout");
		const config = join(project, ".zzpi");
		const native = join(config, "agents");
		const global = join(profile, "custom-agents");
		for (const dir of [native, global, join(project, CONFIG_DIR_NAME)]) mkdirSync(dir, { recursive: true });
		for (const dir of [native, global]) {
			writeFileSync(join(dir, "role.md"), "---\nname: role\ndescription: Inspect\ntools: []\n---\nReason only.");
		}
		symlinkSync(native, join(project, CONFIG_DIR_NAME, "agents"), "junction");
		symlinkSync(global, join(profile, "agents"), "junction");
		const catalog = loadCustomAgentCatalog({
			scope: "global-and-project",
			agentDir: profile,
			projectRoot: project,
			reservedNames: [],
		});
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["global:role", "project:role"]);
		for (const agentDir of [profile, config]) {
			vi.stubEnv(ENV_AGENT_DIR, agentDir);
			expect(discoverAgents(project, "both").agents).toEqual([]);
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it("keeps reasoning-only native definitions out of the example extension's tool defaults", () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "custom-agent-isolation-")));
	try {
		const agentDir = join(root, "profile");
		const project = join(root, "checkout");
		vi.stubEnv(ENV_AGENT_DIR, agentDir);
		expect(getAgentDir()).toBe(agentDir);
		mkdirSync(join(project, ".git"), { recursive: true });
		for (const [dir, name] of [
			[join(agentDir, "agents"), "example-user"],
			[join(project, CONFIG_DIR_NAME, "agents"), "example-project"],
			[join(agentDir, "custom-agents"), "native-user"],
			[join(project, ".zzpi", "agents"), "native-project"],
		]) {
			mkdirSync(dir, { recursive: true });
			const filename = `${name}.md`;
			const path = join(dir, filename);
			writeFileSync(
				path,
				`---\nname: ${name}\ndescription: Compare evidence\ntools: []\n---\nUse supplied context.`,
			);
		}
		const catalog = loadCustomAgentCatalog({
			scope: "global-and-project",
			agentDir,
			projectRoot: project,
			reservedNames: [],
		});
		expect(catalog.diagnostics).toEqual([]);
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["global:native-user", "project:native-project"]);
		for (const { id } of catalog.summaries) expect(catalog.lookup(id)?.definition.tools).toEqual([]);
		const { agents } = discoverAgents(project, "both");
		expect(agents.map(({ name, source, tools }) => ({ name, source, tools }))).toEqual([
			{ name: "example-user", source: "user", tools: undefined },
			{ name: "example-project", source: "project", tools: undefined },
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
