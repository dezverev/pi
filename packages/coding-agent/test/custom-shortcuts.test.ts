import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type CustomAgentCatalog, loadCustomAgentCatalog } from "../src/core/subagents/custom-catalog.ts";
import { resolveCustomAgentShortcuts } from "../src/core/subagents/custom-shortcuts.ts";

let root: string;
let agentDir: string;
let projectRoot: string;

beforeEach(() => {
	root = mkdtempSync(join(realpathSync(tmpdir()), "pi-shortcuts-"));
	agentDir = join(root, "profile");
	projectRoot = join(root, "checkout");
});

afterEach(() => rmSync(root, { recursive: true, force: true }));

function add(source: "project" | "global", name: string, command?: string): void {
	const dir = source === "global" ? join(agentDir, "custom-agents") : join(projectRoot, ".zzpi", "agents");
	mkdirSync(dir, { recursive: true });
	const shortcut = command ? `command: ${command}\n` : "";
	writeFileSync(join(dir, `${name}.md`), `---\nname: ${name}\ndescription: Inspect\n${shortcut}---\nPrivate body`);
}

function load(scope: "off" | "global-and-project" = "global-and-project") {
	return loadCustomAgentCatalog({ scope, agentDir, projectRoot, reservedNames: [] });
}

const empty = { bindings: new Map(), ambiguous: new Set(), diagnostics: [] };

describe("resolveCustomAgentShortcuts", () => {
	it("binds exact qualified entries without adding commands to model summaries", () => {
		add("global", "audit", "check-global");
		add("project", "audit", "perf-audit");
		add("project", "plain");
		const catalog = load();
		const result = resolveCustomAgentShortcuts(catalog, []);
		expect(result.bindings.size).toBe(2);
		expect(result.bindings.get("check-global")).toBe(catalog.lookup("global:audit"));
		expect(result.bindings.get("perf-audit")).toBe(catalog.lookup("project:audit"));
		expect(catalog.summaries).toEqual([
			{ id: "global:audit", description: "Inspect" },
			{ id: "project:audit", description: "Inspect" },
			{ id: "project:plain", description: "Inspect" },
		]);
	});

	it("keeps reserved names with their owners without rejecting qualified roles", () => {
		const names = ["agents", "fanout", "closeout-audit", "asset-review", "session-wrap", "native"];
		for (const name of names) add("global", `role-${name}`, name);
		const catalog = load();
		const result = resolveCustomAgentShortcuts(catalog, ["/Native"]);
		expect(result.bindings.size).toBe(0);
		expect(result.ambiguous.size).toBe(0);
		expect(result.diagnostics).toHaveLength(names.length);
		for (const name of names) {
			const id = `global:role-${name}`;
			expect(catalog.lookup(id)).toBeDefined();
			expect(result.diagnostics).toContain(`${id}: reserved shortcut /${name}`);
		}
	});

	it("rejects every duplicate claimant across and within scopes", () => {
		add("global", "one", "compare");
		add("project", "one", "compare");
		add("project", "two", "compare");
		add("project", "three", "unique");
		const catalog = load();
		const result = resolveCustomAgentShortcuts(catalog, []);
		expect([...result.bindings.keys()]).toEqual(["unique"]);
		expect([...result.ambiguous]).toEqual(["compare"]);
		const ids = ["global:one", "project:one", "project:two"];
		expect(result.diagnostics).toEqual(ids.map((id) => `${id}: duplicate shortcut /compare`));
		for (const id of ids) expect(catalog.lookup(id)).toBeDefined();
	});

	it("publishes nothing when discovery is disabled or a lookup loses authority", () => {
		add("global", "one", "compare");
		add("project", "one", "compare");
		expect(resolveCustomAgentShortcuts(undefined, [])).toEqual(empty);
		expect(resolveCustomAgentShortcuts(load("off"), [])).toEqual(empty);
		const catalog = load();
		const lookup = (id: string) => (id.startsWith("project:") ? undefined : catalog.lookup(id));
		expect(resolveCustomAgentShortcuts({ ...catalog, lookup }, [])).toEqual(empty);
	});

	it("discards even successful lookups if the authorized view changed mid-read", () => {
		add("global", "one", "compare");
		add("project", "two", "private");
		const catalog = load();
		let summaries = catalog.summaries;
		const changing: CustomAgentCatalog = {
			diagnostics: [],
			get summaries() {
				return summaries;
			},
			lookup(id) {
				const entry = catalog.lookup(id);
				if (entry?.source === "project") summaries = summaries.filter((item) => item.id !== id);
				return entry;
			},
		};
		expect(resolveCustomAgentShortcuts(changing, ["private"])).toEqual(empty);
	});
});
