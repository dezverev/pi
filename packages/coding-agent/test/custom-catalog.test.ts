import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CustomAgentCatalogOptions, loadCustomAgentCatalog } from "../src/core/subagents/custom-catalog.ts";

let fixture: string;
let agentDir: string;
let projectRoot: string;
let globalDir: string;
let projectDir: string;

beforeEach(() => {
	fixture = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()), "pi-catalog-"));
	agentDir = join(fixture, "profile");
	projectRoot = join(fixture, "checkout");
	globalDir = join(agentDir, "custom-agents");
	projectDir = join(projectRoot, ".zzpi", "agents");
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(fixture, { recursive: true, force: true });
});

function load(options: Partial<CustomAgentCatalogOptions> = {}) {
	return loadCustomAgentCatalog({
		scope: "global-and-project",
		agentDir,
		projectRoot,
		reservedNames: ["read", "/Help", "task-start"],
		...options,
	});
}

function markdown(name: string, body = "PRIVATE-BODY") {
	return `---\nname: ${name}\ndescription: Inspect source\n---\n${body}`;
}

function put(dir: string, name: string, data = markdown(name)) {
	fs.mkdirSync(dir, { recursive: true });
	const path = join(dir, `${name}.md`);
	fs.writeFileSync(path, data);
	return path;
}

describe("native custom agent catalog", () => {
	it("does no discovery when disabled and never probes an unauthorized project", () => {
		put(globalDir, "alpha");
		put(projectDir, "private", "invalid");
		const probe = vi.spyOn(fs, "lstatSync");
		const open = vi.spyOn(fs, "openSync");
		const dir = vi.spyOn(fs, "opendirSync");
		expect(load({ scope: "off" }).summaries).toEqual([]);
		expect(probe).not.toHaveBeenCalled();
		expect(open).not.toHaveBeenCalled();
		expect(dir).not.toHaveBeenCalled();
		for (const catalog of [load({ scope: "global" }), load({ projectRoot: undefined })]) {
			expect(catalog.summaries).toEqual([{ id: "global:alpha", description: "Inspect source" }]);
			expect(catalog.diagnostics).toEqual([]);
		}
		for (const spy of [probe, open, dir]) {
			expect(spy.mock.calls.some(([path]) => String(path).startsWith(projectRoot))).toBe(false);
		}
	});

	it("treats missing roots as empty and unexpected directory failures as safe preflight errors", () => {
		expect(load()).toMatchObject({ summaries: [], diagnostics: [] });
		put(globalDir, "alpha");
		vi.spyOn(fs, "opendirSync").mockImplementationOnce(() => {
			throw new Error("PRIVATE-PATH");
		});
		expect(() => load()).toThrow(/^Cannot read custom agent directory$/);
	});

	it("freezes ordered summaries and exact source identities across edits and removals", () => {
		const path = put(globalDir, "zeta");
		put(globalDir, "alpha");
		put(projectDir, "zeta");
		const catalog = load();
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["global:alpha", "global:zeta", "project:zeta"]);
		expect(JSON.stringify(catalog)).not.toContain("PRIVATE-BODY");
		for (const id of ["zeta", "global:Zeta", "project:../zeta", "global:zeta ", "toString"]) {
			expect(catalog.lookup(id)).toBeUndefined();
		}
		const entry = catalog.lookup("global:zeta");
		expect(entry).toMatchObject({ source: "global", root: globalDir, definition: { name: "zeta" } });
		for (const value of [
			catalog,
			catalog.summaries,
			...catalog.summaries,
			catalog.diagnostics,
			entry,
			entry?.definition,
		]) {
			expect(Object.isFrozen(value)).toBe(true);
		}
		expect(entry?.key).toBe(load().lookup("global:zeta")?.key);
		expect(entry?.key).not.toBe(catalog.lookup("project:zeta")?.key);
		const other = join(fixture, "other");
		put(join(other, ".zzpi", "agents"), "zeta");
		const otherEntry = load({ projectRoot: other }).lookup("project:zeta");
		expect(otherEntry?.digest).toBe(entry?.digest);
		expect(otherEntry?.key).not.toBe(catalog.lookup("project:zeta")?.key);
		put(globalDir, "zeta", markdown("zeta", "changed"));
		const changed = load().lookup("global:zeta");
		expect(changed?.definition.body).toBe("changed");
		expect(changed?.digest).not.toBe(entry?.digest);
		expect(changed?.key).not.toBe(entry?.key);
		fs.unlinkSync(path);
		const removed = load();
		expect(removed.lookup("global:zeta")).toBeUndefined();
		expect(removed.lookup("project:zeta")).toBeDefined();
		expect(catalog.lookup("global:zeta")?.definition.body).toBe("PRIVATE-BODY");
	});

	it("rejects reserved, mismatched and malformed candidates without echoing data", () => {
		for (const name of ["read", "help", "agents", "task-start", "good"]) put(globalDir, name);
		put(globalDir, "wrong", markdown("good"));
		put(globalDir, "broken", "---\nPRIVATE-FIELD\n---\nPRIVATE-BODY");
		put(globalDir, "PRIVATE-FILENAME");
		const catalog = load();
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["global:good"]);
		expect(catalog.diagnostics).toHaveLength(7);
		expect(JSON.stringify(catalog.diagnostics)).not.toContain("PRIVATE");
	});

	it.each(["Audit.MD", "audit.md.", "AUDIT.md . ", "audıt.md"])("rejects both spellings of alias %s", (alias) => {
		put(globalDir, "audit");
		put(globalDir, "second");
		const read = fs.Dir.prototype.readSync;
		vi.spyOn(fs.Dir.prototype, "readSync").mockImplementation(function (this: fs.Dir) {
			const item = read.call(this);
			if (item?.name === "second.md") item.name = alias;
			return item;
		});
		const catalog = load();
		expect(catalog.lookup("global:audit")).toBeUndefined();
		expect(catalog.diagnostics).toHaveLength(2);
	});

	it("ignores nested files and rejects linked candidates and linked directories", () => {
		const target = put(join(globalDir, "nested"), "escape");
		fs.symlinkSync(target, join(globalDir, "escape.md"));
		fs.mkdirSync(join(globalDir, "folder.md"));
		fs.mkdirSync(projectRoot);
		put(join(fixture, "external", "agents"), "escape");
		fs.symlinkSync(join(fixture, "external"), join(projectRoot, ".zzpi"), "junction");
		const open = vi.spyOn(fs, "openSync");
		const catalog = load();
		expect(catalog.summaries).toEqual([]);
		expect(catalog.diagnostics).toHaveLength(3);
		expect(open).not.toHaveBeenCalled();
	});

	it("rejects the whole overflowing root before reading any of its candidates", () => {
		for (let i = 0; i < 32; i++) put(globalDir, `agent${i}`);
		expect(load().summaries).toHaveLength(32);
		put(globalDir, "extra");
		put(projectDir, "extra");
		const open = vi.spyOn(fs, "openSync");
		const catalog = load();
		expect(open).toHaveBeenCalledTimes(1);
		expect(catalog.lookup("global:extra")).toBeUndefined();
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["project:extra"]);
		expect(catalog.diagnostics).toEqual(["global: custom agent file limit exceeded"]);
	});

	it("counts unrelated entries and stops at the first excess dirent", () => {
		put(globalDir, "audit");
		for (let i = 0; i < 40; i++) fs.mkdirSync(join(globalDir, `folder${i}`));
		const read = vi.spyOn(fs.Dir.prototype, "readSync");
		const open = vi.spyOn(fs, "openSync");
		expect(load()).toMatchObject({ summaries: [], diagnostics: ["global: custom agent file limit exceeded"] });
		expect(read).toHaveBeenCalledTimes(33);
		expect(open).not.toHaveBeenCalled();
	});

	it("accepts a file of exactly 32 KiB", () => {
		const data = markdown("limit", "界".repeat(10000));
		const valid = data + " ".repeat(32768 - Buffer.byteLength(data));
		put(globalDir, "limit", valid);
		const open = vi.spyOn(fs, "openSync");
		const read = vi.spyOn(fs, "readSync");
		const catalog = load();
		expect(open).toHaveBeenCalledTimes(1);
		expect(read).toHaveBeenCalledWith(expect.any(Number), expect.any(Buffer), 0, 32768, 0);
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["global:limit"]);
		expect(catalog.diagnostics).toEqual([]);
	});

	it.each(["large", "read", "Bad-Name"])("rejects only the root with oversized %s.md", (name) => {
		put(globalDir, "audit");
		put(projectDir, "audit");
		const oversized = put(projectDir, name, "x".repeat(32769));
		const open = vi.spyOn(fs, "openSync");
		const catalog = load();
		expect(open.mock.calls.some(([path]) => path === oversized)).toBe(false);
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["global:audit"]);
		expect(catalog.diagnostics).toEqual(["project: custom agent file limit exceeded"]);
	});

	it.each(["direct", "parent alias", "profile alias"])("excludes the example user directory via %s", (kind) => {
		put(projectDir, "private");
		const config = join(projectRoot, ".zzpi");
		const alias = join(fixture, "alias");
		if (kind !== "direct") fs.symlinkSync(kind === "parent alias" ? projectRoot : config, alias, "junction");
		const profile = kind === "direct" ? config : kind === "parent alias" ? join(alias, ".zzpi") : alias;
		const dir = vi.spyOn(fs, "opendirSync");
		const catalog = load({ agentDir: profile });
		expect(catalog.summaries).toEqual([]);
		expect(catalog.diagnostics).toContain("project: unsafe custom agent directory");
		expect(dir).not.toHaveBeenCalled();
	});

	it("rejects a global base redirected between lstat and canonicalization", () => {
		put(globalDir, "original");
		const other = join(fixture, "other");
		put(join(other, "custom-agents"), "private");
		const realpath = fs.realpathSync.native;
		vi.spyOn(fs.realpathSync, "native").mockImplementationOnce((path) => {
			fs.renameSync(agentDir, join(fixture, "old"));
			fs.symlinkSync(other, agentDir, "junction");
			return realpath(path);
		});
		const dir = vi.spyOn(fs, "opendirSync");
		expect(load()).toMatchObject({ summaries: [], diagnostics: ["global: unsafe custom agent directory"] });
		expect(dir).not.toHaveBeenCalled();
	});

	it.each(["open", "list", "overflow", "candidate"])("discards swapped project data during %s", (when) => {
		put(projectDir, "audit");
		const config = join(projectRoot, ".zzpi");
		const other = join(fixture, "other");
		put(join(other, "agents"), "private", "invalid");
		put(join(other, "agents"), "audit", markdown("audit", "substitute"));
		if (when === "overflow") {
			for (let i = 0; i < 33; i++) put(projectDir, `entry${i}`);
		}
		function swap() {
			const root = when === "list" ? projectDir : config;
			fs.renameSync(root, join(fixture, "old"));
			fs.renameSync(when === "list" ? join(other, "agents") : other, root);
		}
		if (when === "open") {
			const open = fs.opendirSync;
			vi.spyOn(fs, "opendirSync").mockImplementationOnce((path, options) => {
				swap();
				return open(path, options);
			});
		} else if (when === "candidate") {
			const open = fs.openSync;
			vi.spyOn(fs, "openSync").mockImplementationOnce((path, flags) => {
				const fd = open(path, flags);
				swap();
				return fd;
			});
		} else {
			const read = fs.Dir.prototype.readSync;
			vi.spyOn(fs.Dir.prototype, "readSync").mockImplementationOnce(function (this: fs.Dir) {
				swap();
				return read.call(this);
			});
		}
		const read = vi.spyOn(fs, "readSync");
		const catalog = load();
		expect(read).not.toHaveBeenCalled();
		expect(catalog).toMatchObject({ summaries: [], diagnostics: ["project: unsafe custom agent directory"] });
		expect(catalog.lookup("project:audit")).toBeUndefined();
	});

	it.each(["rename", "growth"])("withholds entries and rejection names after late %s", (change) => {
		const rejected = put(globalDir, "private", "invalid");
		put(globalDir, "original");
		put(projectDir, "stable");
		const open = fs.opendirSync;
		vi.spyOn(fs, "opendirSync").mockImplementation((path, options) => {
			if (path === projectDir) {
				if (change === "rename") fs.renameSync(agentDir, join(fixture, "old"));
				else fs.truncateSync(rejected, 32769);
			}
			return open(path, options);
		});
		const catalog = load();
		expect(catalog.summaries.map(({ id }) => id)).toEqual(["project:stable"]);
		expect(catalog.diagnostics).toEqual(["global: unsafe custom agent directory"]);
	});

	it.each(["before", "after"])("refuses a same-size replacement %s opening the descriptor", (when) => {
		const path = put(globalDir, "swap");
		const replacement = put(fixture, "swap");
		const open = fs.openSync;
		vi.spyOn(fs, "openSync").mockImplementationOnce((file, flags) => {
			if (when === "before") fs.renameSync(replacement, path);
			const fd = open(file, flags);
			if (when === "after") fs.renameSync(replacement, path);
			return fd;
		});
		const read = vi.spyOn(fs, "readSync");
		const catalog = load();
		expect(read).not.toHaveBeenCalled();
		expect(catalog.lookup("global:swap")).toBeUndefined();
		expect(catalog.diagnostics).toEqual(["global: unsafe custom agent directory"]);
	});
});
