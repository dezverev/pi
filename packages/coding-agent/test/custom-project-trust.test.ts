import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type CustomAgentGeneration, createCustomAgentGeneration } from "../src/core/subagents/custom-generation.ts";
import { createCustomAgentProjectAuthorizer, ProjectTrustStore } from "../src/core/trust-manager.ts";

let fixture: string;
let root: string;
let cwd: string;
let agentDir: string;
let trustPath: string;
let trustStore: ProjectTrustStore;
const generations: CustomAgentGeneration[] = [];

beforeEach(() => {
	fixture = fs.mkdtempSync(join(fs.realpathSync.native(tmpdir()), "pi-project-grant-"));
	root = join(fixture, "checkout");
	cwd = join(root, "nested");
	agentDir = join(fixture, "profile");
	trustPath = join(agentDir, "trust.json");
	trustStore = new ProjectTrustStore(agentDir);
	fs.mkdirSync(cwd, { recursive: true });
	fs.mkdirSync(join(root, ".git"));
	for (const directory of [join(agentDir, "custom-agents"), join(root, ".zzpi", "agents")]) {
		fs.mkdirSync(directory, { recursive: true });
		fs.writeFileSync(join(directory, "role.md"), "---\nname: role\ndescription: Inspect code\n---\nInspect.");
	}
});

afterEach(() => {
	for (const generation of generations.splice(0)) generation.dispose();
	vi.restoreAllMocks();
	fs.rmSync(fixture, { recursive: true, force: true });
});

function create(
	options: { cwd?: string; projectTrustOverride?: boolean; sessionOnlyAllow?: boolean; veto?: boolean } = {},
) {
	const generation = createCustomAgentGeneration({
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
		cwd: options.cwd ?? cwd,
		reservedNames: [],
		isProjectTrusted: () => !options.veto,
		authorizeProject: createCustomAgentProjectAuthorizer({ trustStore, cwd, ...options }),
	});
	if (!generation) throw new Error("Expected managed generation");
	generations.push(generation);
	return generation;
}

function ids(generation: CustomAgentGeneration) {
	return generation.summaries.map(({ id }) => id);
}

const both = ["global:role", "project:role"];
const globalOnly = ["global:role"];

describe("CLI custom project trust", () => {
	it("uses saved root and inherited approvals without changing the profile or taking a lock", () => {
		for (const path of [root, fixture]) {
			trustStore.set(path, true);
			fs.utimesSync(agentDir, 1, 1);
			const before = fs.statSync(agentDir).mtimeMs;
			const saved = fs.statSync(trustPath, { bigint: true }).ctimeNs;
			expect(ids(create())).toEqual(both);
			expect(fs.statSync(agentDir).mtimeMs).toBe(before);
			expect(fs.statSync(trustPath, { bigint: true }).ctimeNs).toBe(saved);
			trustStore.set(path, null);
		}
	});

	it("rejects implicit, narrower and denied trust and session vetoes without subscriptions", () => {
		const subscribe = vi.spyOn(trustStore, "onChange");
		expect(ids(create())).toEqual(globalOnly);
		expect(fs.existsSync(trustPath)).toBe(false);
		trustStore.set(cwd, true);
		expect(ids(create())).toEqual(globalOnly);
		trustStore.set(root, false);
		expect(ids(create())).toEqual(globalOnly);
		trustStore.set(root, true);
		expect(ids(create({ projectTrustOverride: false, sessionOnlyAllow: true }))).toEqual(globalOnly);
		expect(ids(create({ veto: true }))).toEqual(globalOnly);
		trustStore.set(cwd, false);
		expect(ids(create())).toEqual(globalOnly);
		expect(subscribe).not.toHaveBeenCalled();
	});

	it.each([{ projectTrustOverride: true }, { sessionOnlyAllow: true }])("limits %o to exact cwd", (options) => {
		expect(ids(create(options))).toEqual(globalOnly);
		expect(ids(create({ ...options, cwd: root }))).toEqual(both);
		expect(fs.existsSync(trustPath)).toBe(false);
		trustStore.set(root, false);
		expect(ids(create({ ...options, cwd: root }))).toEqual(globalOnly);
	});

	it("keeps implicit reload saves out of later generations until explicit approval", () => {
		const alias = join(fixture, "profile-alias");
		fs.symlinkSync(agentDir, alias, "junction");
		const writer = new ProjectTrustStore(alias);
		const open = vi.spyOn(fs, "opendirSync");
		const projectDir = join(root, ".zzpi", "agents");
		const observed: boolean[] = [];
		const unsubscribe = trustStore.onChange(() =>
			observed.push(trustStore.allowsCustomAgentProject(root, cwd, false)),
		);
		try {
			expect(writer.get(root)).toBeNull();
			writer.setAutomatic(root, true);
			expect(trustStore.get(cwd)).toBe(true);
			const first = create({ cwd: root });
			expect(ids(first)).toEqual(globalOnly);
			writer.setAutomatic(root, true);
			writer.setAutomatic(cwd, true);
			expect(ids(create())).toEqual(globalOnly);
			expect(ids(create({ cwd: root }))).toEqual(globalOnly);
			expect(open.mock.calls.some(([path]) => path === projectDir)).toBe(false);
			expect(observed).toEqual([false, false, false]);
			expect(ids(create({ cwd: root, projectTrustOverride: true }))).toEqual(both);
			writer.set(root, true);
			expect(ids(first)).toEqual(globalOnly);
			expect(ids(create({ cwd: root }))).toEqual(both);
			// The automatic nested write must not shadow the new explicit parent grant.
			expect(ids(create())).toEqual(both);
			writer.setMany([{ path: cwd, decision: true }]);
			expect(ids(create())).toEqual(both);
			expect(open.mock.calls.some(([path]) => path === projectDir)).toBe(true);
		} finally {
			unsubscribe();
		}
	});

	it("preserves a denial across repeated automatic allows and still saves automatic denials", () => {
		trustStore.set(root, false);
		trustStore.setAutomatic(root, true);
		trustStore.setAutomatic(root, true);
		expect(trustStore.get(root)).toBe(true);
		expect(ids(create({ cwd: root, projectTrustOverride: true }))).toEqual(globalOnly);
		trustStore.set(root, true);
		const live = create();
		expect(ids(live)).toEqual(both);
		trustStore.setAutomatic(cwd, true);
		expect(ids(live)).toEqual(both);
		trustStore.setAutomatic(cwd, false);
		expect(trustStore.get(cwd)).toBe(false);
		expect(live.projectSignal.aborted).toBe(true);
	});

	it("does not turn inherited trust into an independent permanent grant", () => {
		trustStore.set(fixture, true);
		trustStore.setAutomatic(root, true);
		const live = create();
		expect(ids(live)).toEqual(both);
		trustStore.set(fixture, false);
		expect(live.projectSignal.aborted).toBe(true);
		expect(ids(live)).toEqual(globalOnly);
		expect(ids(create())).toEqual(globalOnly);
	});

	it("checks the current default at discovery and revokes an always-only grant on access", () => {
		const path = join(agentDir, "settings.json");
		const authorizer = createCustomAgentProjectAuthorizer({ trustStore, cwd: root });
		fs.writeFileSync(path, JSON.stringify({ defaultProjectTrust: "always" }));
		const live = create({ cwd: root });
		expect(ids(live)).toEqual(both);
		fs.writeFileSync(path, JSON.stringify({ defaultProjectTrust: "never" }));
		expect(authorizer(root)).toBeUndefined();
		expect(ids(live)).toEqual(globalOnly);
		fs.writeFileSync(path, JSON.stringify({ defaultProjectTrust: "always" }));
		expect(ids(live)).toEqual(globalOnly);
		expect(authorizer(root)).toBeDefined();
	});

	it("compares canonical session paths and refuses unrelated approved roots", () => {
		const alias = join(fixture, "alias");
		fs.symlinkSync(cwd, alias, "junction");
		trustStore.set(fixture, true);
		expect(ids(create({ cwd: alias }))).toEqual(both);
		expect(createCustomAgentProjectAuthorizer({ trustStore, cwd: alias })(agentDir)).toBeUndefined();
	});

	it("fails closed on malformed or unreadable snapshots even with session approval", () => {
		const key = JSON.stringify(root);
		for (const data of [
			"{",
			"[]",
			JSON.stringify({ [root]: true, [cwd]: "false" }),
			JSON.stringify({ "": true }),
			`{${key}:false,${key}:true}`,
			`{${key}:false,${key.replace("checkout", "\\u0063heckout")}:true}`,
		]) {
			fs.writeFileSync(trustPath, data);
			expect(ids(create({ cwd: root, projectTrustOverride: true }))).toEqual(globalOnly);
		}
		fs.unlinkSync(trustPath);
		fs.mkdirSync(trustPath);
		expect(ids(create({ cwd: root, sessionOnlyAllow: true }))).toEqual(globalOnly);
	});

	it("never collapses conflicting grants into an allow when saving another project", () => {
		const key = JSON.stringify(root);
		const conflict = `{${key}:false,${key}:true}`;
		fs.writeFileSync(trustPath, conflict);
		expect(ids(create())).toEqual(globalOnly);
		const other = join(fixture, "other");
		expect(() => trustStore.setAutomatic(other, true)).toThrow("Ambiguous trust file");
		expect(() => trustStore.set(other, true)).toThrow("Ambiguous trust file");
		expect(fs.readFileSync(trustPath, "utf8")).toBe(conflict);
		expect(ids(create())).toEqual(globalOnly);
	});

	it("revokes immediately across stores, preserves global entries and requires a new generation", () => {
		trustStore.set(root, true);
		const live = create();
		const signal = live.projectSignal;
		const other = new ProjectTrustStore(agentDir);
		new ProjectTrustStore(join(fixture, "other")).set(root, false);
		other.set(agentDir, false);
		expect(signal.aborted).toBe(false);
		other.setMany([{ path: cwd, decision: false }]);
		expect(signal.aborted).toBe(true);
		other.set(cwd, true);
		expect(ids(live)).toEqual(globalOnly);
		expect(ids(create())).toEqual(both);
	});

	it("observes the first saved denial for a session-only grant through a profile alias", () => {
		const alias = join(fixture, "profile-alias");
		fs.symlinkSync(agentDir, alias, "junction");
		trustStore = new ProjectTrustStore(alias);
		const signal = create({ cwd: root, sessionOnlyAllow: true }).projectSignal;
		expect(signal.aborted).toBe(false);
		new ProjectTrustStore(agentDir).set(root, false);
		expect(signal.aborted).toBe(true);
	});

	it("rechecks external withdrawal on access and releases listeners on revocation and disposal", () => {
		trustStore.set(root, true);
		const revoked = create();
		const disposed = create();
		disposed.dispose();
		fs.unlinkSync(trustPath);
		expect(ids(revoked)).toEqual(globalOnly);
		const check = vi.spyOn(trustStore, "allowsCustomAgentProject");
		new ProjectTrustStore(agentDir).set(root, true);
		expect(check).not.toHaveBeenCalled();
		expect(ids(revoked)).toEqual(globalOnly);
	});
});
