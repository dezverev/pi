import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	type CustomAgentGeneration,
	type CustomAgentGenerationOptions,
	createCustomAgentGeneration,
} from "../src/core/subagents/custom-generation.ts";

let fixture: string;
let root: string;
let cwd: string;
let agentDir: string;
let grant: AbortController;
let options: CustomAgentGenerationOptions;

function put(directory: string, name: string, body: string) {
	fs.mkdirSync(directory, { recursive: true });
	fs.writeFileSync(join(directory, `${name}.md`), `---\nname: ${name}\ndescription: Inspect ${name}\n---\n${body}`);
}

beforeEach(() => {
	fixture = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()), "pi-generation-"));
	root = join(fixture, "checkout");
	cwd = join(root, "nested");
	agentDir = join(fixture, "profile");
	fs.mkdirSync(cwd, { recursive: true });
	put(join(agentDir, "custom-agents"), "role", "global");
	put(join(agentDir, "custom-agents"), "reserved", "excluded");
	put(join(root, ".zzpi", "agents"), "role", "project");
	put(join(root, ".zzpi", "agents"), "secret", "excluded");
	grant = new AbortController();
	options = {
		snapshot: {
			mode: "managed",
			tasks: {
				customAgents: "global-and-project",
				sidetask: false,
				contextForking: false,
				backgroundExecution: false,
				maxConcurrentTasks: 3,
			},
		},
		agentDir,
		cwd,
		reservedNames: ["reserved", "/secret"],
		isProjectTrusted: () => true,
		authorizeProject: (path) => (path === root ? { signal: grant.signal, isTrusted: () => true } : undefined),
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(fixture, { recursive: true, force: true });
});

function create(overrides: Partial<CustomAgentGenerationOptions> = {}) {
	const generation = createCustomAgentGeneration({ ...options, ...overrides });
	if (!generation) throw new Error("Expected an enabled generation");
	return generation;
}

function globalOnly(generation: CustomAgentGeneration) {
	expect(generation.summaries.map(({ id }) => id)).toEqual(["global:role"]);
	expect(generation.diagnostics).toEqual(["global:reserved: rejected custom agent"]);
	expect(generation.lookup("project:role")).toBeUndefined();
	expect(generation.lookup("global:role")?.definition.body).toBe("global");
	expect(generation.projectSignal.aborted).toBe(true);
}

describe("custom agent generation", () => {
	it("skips dormant discovery and never probes the project without explicit host authorization", () => {
		const { snapshot } = options;
		const authorizeProject = vi.fn(options.authorizeProject);
		const isProjectTrusted = vi.fn(options.isProjectTrusted);
		const stat = vi.spyOn(fs, "lstatSync");
		const canonical = vi.spyOn(fs.realpathSync, "native");
		const list = vi.spyOn(fs, "opendirSync");
		const host = { ...options, authorizeProject, isProjectTrusted };
		expect(createCustomAgentGeneration({ ...host, snapshot: { ...snapshot, mode: "legacy" } })).toBeUndefined();
		const tasks = { ...snapshot.tasks, customAgents: "off" as const };
		expect(createCustomAgentGeneration({ ...host, snapshot: { ...snapshot, tasks } })).toBeUndefined();
		for (const spy of [stat, canonical, list]) expect(spy).not.toHaveBeenCalled();
		globalOnly(create({ ...host, snapshot: { ...snapshot, tasks: { ...tasks, customAgents: "global" } } }));
		globalOnly(create({ ...host, authorizeProject: undefined }));
		expect(authorizeProject).not.toHaveBeenCalled();
		expect(isProjectTrusted).not.toHaveBeenCalled();
		globalOnly(create({ authorizeProject, isProjectTrusted: () => false }));
		expect(authorizeProject).not.toHaveBeenCalled();
		for (const spy of [stat, canonical, list]) {
			expect(spy.mock.calls.some(([path]) => String(path).startsWith(root))).toBe(false);
		}
	});

	it("never reads a parent catalog with only a nested grant or an inactive grant", () => {
		fs.mkdirSync(join(root, ".git"));
		const nested = vi.fn((path: string) =>
			path === cwd ? { signal: grant.signal, isTrusted: () => true } : undefined,
		);
		const stat = vi.spyOn(fs, "lstatSync");
		const list = vi.spyOn(fs, "opendirSync");
		globalOnly(create({ authorizeProject: nested }));
		expect(nested.mock.calls).toEqual([[root]]);
		globalOnly(create({ authorizeProject: () => ({ signal: grant.signal, isTrusted: () => false }) }));
		// @ts-expect-error An untyped SDK host must not authorize a project with a pending Promise.
		globalOnly(create({ authorizeProject: () => ({ signal: grant.signal, isTrusted: async () => false }) }));
		grant.abort();
		globalOnly(create());
		for (const spy of [stat, list]) {
			expect(spy.mock.calls.some(([path]) => String(path).startsWith(join(root, ".zzpi")))).toBe(false);
		}
	});

	it("binds the catalog's first directory observation to the authorized checkout", () => {
		fs.mkdirSync(join(root, ".git"));
		const substitute = join(fixture, "substitute");
		fs.mkdirSync(join(substitute, "nested"), { recursive: true });
		fs.mkdirSync(join(substitute, ".git"));
		put(join(substitute, ".zzpi", "agents"), "role", "not authorized");
		const original = join(fixture, "original");
		const open = fs.opendirSync;
		const list = vi.spyOn(fs, "opendirSync").mockImplementationOnce((path, opts) => {
			fs.renameSync(root, original);
			fs.renameSync(substitute, root);
			return open(path, opts);
		});
		const generation = create();
		fs.renameSync(root, substitute);
		fs.renameSync(original, root);
		globalOnly(generation);
		expect(list.mock.calls.map(([path]) => path)).toEqual([join(agentDir, "custom-agents")]);
	});

	it("rechecks the boundary after the host callback and before reading definitions", () => {
		fs.mkdirSync(join(root, ".git"));
		const list = vi.spyOn(fs, "opendirSync");
		const generation = create({
			authorizeProject() {
				fs.mkdirSync(join(cwd, ".git"));
				return { signal: grant.signal, isTrusted: () => true };
			},
		});
		globalOnly(generation);
		expect(list.mock.calls.map(([path]) => path)).toEqual([join(agentDir, "custom-agents")]);
	});

	it.each(["file", "directory", "outside"])("uses only the canonical boundary: %s", (kind) => {
		if (kind === "file") fs.writeFileSync(join(root, ".git"), "gitdir: elsewhere");
		if (kind === "directory") fs.mkdirSync(join(root, ".git"));
		put(join(cwd, ".zzpi", "agents"), "role", "nested");
		const alias = join(fixture, "alias");
		fs.symlinkSync(cwd, alias, "junction");
		const authorizeProject = vi.fn(() => ({ signal: grant.signal, isTrusted: () => true }));
		const generation = create({ cwd: alias, authorizeProject });
		expect(generation.lookup("role")).toBeUndefined();
		expect(generation.lookup("project:role")?.definition.body).toBe(kind === "outside" ? "nested" : "project");
		expect(authorizeProject.mock.calls).toEqual([[kind === "outside" ? cwd : root]]);
		expect(Object.isFrozen(generation.summaries)).toBe(true);
		expect(Object.isFrozen(generation.diagnostics)).toBe(true);
	});

	it("immediately cancels on abort, withdrawing project data before listeners run", () => {
		fs.mkdirSync(join(root, ".git"));
		const generation = create();
		expect(generation.diagnostics).toContain("project:secret: rejected custom agent");
		expect(generation.lookup("project:role")).toBeDefined();
		const notified = vi.fn(() => generation.lookup("project:role"));
		generation.projectSignal.addEventListener("abort", notified);
		grant.abort();
		expect(notified).toHaveBeenCalledOnce();
		expect(notified).toHaveReturnedWith(undefined);
		globalOnly(generation);
	});

	it.each(["settings", "host", "throw", "settings-error"])("sticks after trust loss via %s until reloaded", (kind) => {
		fs.mkdirSync(join(root, ".git"));
		let trusted = true;
		const authorizeProject = vi.fn(() => ({
			signal: grant.signal,
			isTrusted() {
				if (!trusted && kind === "throw") throw new Error("private");
				return trusted || kind === "settings";
			},
		}));
		const host = {
			authorizeProject,
			isProjectTrusted() {
				if (!trusted && kind === "settings-error") throw new Error("private");
				return trusted || kind !== "settings";
			},
		};
		const generation = create(host);
		const signal = generation.projectSignal;
		expect(generation.summaries).toHaveLength(2);
		trusted = false;
		expect(generation.diagnostics).toHaveLength(1);
		expect(signal.aborted).toBe(true);
		trusted = true;
		globalOnly(generation);
		expect(authorizeProject).toHaveBeenCalledOnce();
		expect(create(host).lookup("project:role")).toBeDefined();
	});

	it.each(["replacement", "nested", "marker"])("revokes on boundary change: %s", (kind) => {
		fs.mkdirSync(join(root, ".git"));
		const generation = create();
		expect(generation.lookup("project:role")).toBeDefined();
		if (kind === "replacement") {
			fs.renameSync(root, join(fixture, "old"));
			fs.mkdirSync(cwd, { recursive: true });
			fs.mkdirSync(join(root, ".git"));
		} else if (kind === "nested") {
			fs.mkdirSync(join(cwd, ".git"));
		} else {
			fs.renameSync(join(root, ".git"), join(root, "old"));
			fs.mkdirSync(join(root, ".git"));
		}
		expect(generation.lookup("project:role")).toBeUndefined();
		globalOnly(generation);
	});

	it("never rescans definitions and fences stale access on disposal", () => {
		fs.mkdirSync(join(root, ".git"));
		const generation = create();
		const { lookup, projectSignal } = generation;
		const original = lookup("project:role");
		put(join(root, ".zzpi", "agents"), "role", "edited");
		const list = vi.spyOn(fs, "opendirSync");
		const open = vi.spyOn(fs, "openSync");
		expect(lookup("project:role")).toBe(original);
		expect(generation.summaries).toHaveLength(2);
		expect(list).not.toHaveBeenCalled();
		expect(open).not.toHaveBeenCalled();
		generation.dispose();
		expect(projectSignal.aborted).toBe(true);
		expect(lookup("project:role")).toBeUndefined();
		expect(lookup("global:role")).toBeUndefined();
		expect(generation.summaries).toEqual([]);
		expect(generation.diagnostics).toEqual([]);
		const fresh = create().lookup("project:role");
		expect(fresh?.definition.body).toBe("edited");
		expect(fresh?.key).not.toBe(original?.key);
	});
});
