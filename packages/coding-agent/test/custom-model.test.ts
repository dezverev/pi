import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Api, Model } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ModelRuntime } from "../src/core/model-runtime.ts";
import { loadCustomAgentCatalog } from "../src/core/subagents/custom-catalog.ts";
import {
	type CustomAgentRoute,
	selectCustomAgentModel,
	setCustomAgentOverride,
} from "../src/core/subagents/custom-model.ts";

const physical: Model<Api> = {
	id: "runtime-only",
	name: "Test",
	provider: "fixture",
	api: "openai-completions",
	baseUrl: "https://fixture.invalid",
	cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	reasoning: true,
	input: ["text"],
	contextWindow: 8192,
	maxTokens: 512,
};
const alternate = { ...physical, provider: "different", reasoning: false };
const virtual = { ...physical, api: "pi-virtual", id: "router" };
const parent: CustomAgentRoute = { model: physical, thinkingLevel: "high" };
const reference = { provider: alternate.provider, id: alternate.id };
const runtime = { getAvailableSnapshot: (): readonly Model<Api>[] => [physical, alternate, virtual] } as ModelRuntime;
let root: string;
let agentDir: string;
let profiles: string;

function define(dir: string, body = "Review text.") {
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(join(dir, "audit.md"), `---\nname: audit\ndescription: Test role\n---\n${body}`);
}

function lookup(source = "project", checkout = "one") {
	const projectRoot = join(root, checkout);
	const catalog = loadCustomAgentCatalog({ scope: "global-and-project", agentDir, projectRoot, reservedNames: [] });
	const entry = catalog.lookup(`${source}:audit`);
	if (!entry) throw new Error(catalog.diagnostics.join("; "));
	return entry;
}

function file() {
	const files = fs.readdirSync(profiles);
	expect(files).toHaveLength(1);
	expect(files[0]).toMatch(/^[a-f0-9]{64}\.json$/);
	return join(profiles, files[0]);
}

beforeEach(() => {
	root = fs.realpathSync.native(fs.mkdtempSync(join(tmpdir(), "custom-model-")));
	agentDir = join(root, "agent");
	profiles = join(agentDir, "custom-agent-profiles");
	define(join(agentDir, "custom-agents"));
	for (const checkout of ["one", "two"]) define(join(root, checkout, ".zzpi", "agents"));
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(root, { recursive: true, force: true });
});

it("inherits the issued physical route without creating defaults or consulting project profiles", () => {
	const entry = lookup();
	const project = join(root, "one");
	setCustomAgentOverride(project, entry, { model: reference });
	const selected = selectCustomAgentModel(agentDir, entry, runtime, parent);
	expect(selected).toMatchObject({ ...parent, modelSource: "parent", thinkingSource: "parent", clamped: false });
	expect(selected.model).toBe(physical);
	const next = selectCustomAgentModel(agentDir, entry, runtime, { ...parent, model: alternate });
	expect(next).toMatchObject({ model: alternate, requestedThinking: "high", thinkingLevel: "off", clamped: true });
	expect(selected.model).toBe(physical);
	expect(fs.existsSync(profiles)).toBe(false);
	const missing = join(root, "missing");
	selectCustomAgentModel(missing, entry, runtime, parent);
	expect(fs.existsSync(missing)).toBe(false);
});

it("applies and resets both fields independently and only persists a model reference", () => {
	const entry = lookup();
	const select = () => selectCustomAgentModel(agentDir, entry, runtime, parent);
	setCustomAgentOverride(agentDir, entry, { model: reference });
	expect(select()).toMatchObject({ model: alternate, modelSource: "global", thinkingSource: "parent", clamped: true });
	expect(fs.readFileSync(file(), "utf8")).not.toContain(physical.baseUrl);
	setCustomAgentOverride(agentDir, entry, { thinking: "low" });
	expect(select()).toMatchObject({ model: alternate, requestedThinking: "low", thinkingLevel: "off" });
	setCustomAgentOverride(agentDir, entry, { model: null });
	expect(select()).toMatchObject({ model: physical, thinkingLevel: "low", thinkingSource: "global" });
	setCustomAgentOverride(agentDir, entry, { model: reference });
	setCustomAgentOverride(agentDir, entry, { thinking: null });
	expect(select()).toMatchObject({ model: alternate, requestedThinking: "high", thinkingSource: "parent" });
	setCustomAgentOverride(agentDir, entry, { model: null });
	expect(select()).toMatchObject(parent);
	expect(JSON.parse(fs.readFileSync(file(), "utf8"))).toEqual({ key: expect.any(String), digest: entry.digest });
});

it("isolates equal names and digests, and never merges a stale selection", () => {
	const entry = lookup();
	setCustomAgentOverride(agentDir, entry, { model: reference, thinking: "low" });
	const original = file();
	for (const other of [lookup("global"), lookup("project", "two")]) {
		expect(other.digest).toBe(entry.digest);
		expect(selectCustomAgentModel(agentDir, other, runtime, parent)).toMatchObject(parent);
	}
	define(join(root, "one", ".zzpi", "agents"), "Changed.");
	const changed = lookup();
	expect(selectCustomAgentModel(agentDir, changed, runtime, parent)).toMatchObject(parent);
	setCustomAgentOverride(agentDir, changed, { thinking: "medium" });
	expect(file()).toBe(original);
	expect(selectCustomAgentModel(agentDir, changed, runtime, parent)).toMatchObject({
		model: physical,
		thinkingLevel: "medium",
	});
	expect(selectCustomAgentModel(agentDir, entry, runtime, parent)).toMatchObject(parent);
});

it("refuses missing, unavailable, changed and unresolved routes without fallback", () => {
	const entry = lookup();
	for (const model of [virtual, { ...physical, id: "missing" }, { ...physical, baseUrl: "https://changed.invalid" }]) {
		expect(() => selectCustomAgentModel(agentDir, entry, runtime, { ...parent, model })).toThrow(/model/);
	}
	expect(() => selectCustomAgentModel(agentDir, entry, runtime, undefined)).toThrow(/physical/);
	for (const id of [virtual.id, "unknown"]) {
		setCustomAgentOverride(agentDir, entry, { model: { provider: physical.provider, id } });
		expect(() => selectCustomAgentModel(agentDir, entry, runtime, parent)).toThrow(/unavailable/);
	}
});

it("rejects invalid patches and malformed, oversized, ambiguous or authority-bearing records", () => {
	const entry = lookup();
	const patch = { model: { ...reference, baseUrl: "https://changed.invalid" } };
	expect(() => setCustomAgentOverride(agentDir, entry, patch)).toThrow(/profile/);
	setCustomAgentOverride(agentDir, entry, { model: reference, thinking: "low" });
	const path = file();
	const saved = fs.readFileSync(path, "utf8");
	for (const value of [
		"{",
		"x".repeat(4097),
		saved.replace('"low"', '"invalid"'),
		saved.replace('"low"', '"high","thinking":"low"'),
		saved.replace('"provider"', '"baseUrl":"redirect","provider"'),
		saved.replace('"model"', '"apiKey":"fake","model"'),
		saved.replace(/"key":"\w+"/, '"key":"wrong"'),
	]) {
		fs.writeFileSync(path, value);
		expect(() => selectCustomAgentModel(agentDir, entry, runtime, parent)).toThrow(/profile/);
		expect(() => setCustomAgentOverride(agentDir, entry, { thinking: "medium" })).toThrow(/profile/);
	}
});

it.each(["directory", "file", "hardlink"])("refuses redirected %s on read and write", (kind) => {
	const entry = lookup();
	setCustomAgentOverride(agentDir, entry, { model: reference });
	const path = file();
	const target = join(root, "redirect");
	if (kind === "hardlink") fs.linkSync(path, target);
	else {
		const source = kind === "directory" ? profiles : path;
		fs.renameSync(source, target);
		fs.symlinkSync(target, source, kind === "directory" ? "junction" : "file");
	}
	expect(() => selectCustomAgentModel(agentDir, entry, runtime, parent)).toThrow(/profile/);
	expect(() => setCustomAgentOverride(agentDir, entry, { model: null })).toThrow(/profile/);
	expect(fs.existsSync(path)).toBe(true);
});

it("does not create a missing agent directory through a redirected ancestor", () => {
	const alias = join(root, "alias");
	fs.symlinkSync(agentDir, alias, "junction");
	const entry = lookup();
	expect(() => setCustomAgentOverride(join(alias, "missing"), entry, { model: reference })).toThrow(/profile/);
	expect(fs.existsSync(join(agentDir, "missing"))).toBe(false);
});

it("does not remove a replacement at the temporary path after failed publication", () => {
	const entry = lookup();
	vi.spyOn(fs, "renameSync").mockImplementationOnce((temp) => {
		fs.unlinkSync(temp);
		fs.writeFileSync(temp, "replacement");
		throw new Error("failed");
	});
	expect(() => setCustomAgentOverride(agentDir, entry, { model: reference })).toThrow(/profile/);
	const files = fs.readdirSync(profiles);
	expect(files).toHaveLength(1);
	expect(fs.readFileSync(join(profiles, files[0]), "utf8")).toBe("replacement");
});

it("keeps the last record and removes temporary files if publication fails", () => {
	const entry = lookup();
	setCustomAgentOverride(agentDir, entry, { model: reference });
	const saved = fs.readFileSync(file());
	vi.spyOn(fs, "renameSync").mockImplementationOnce(() => {
		throw new Error("failed");
	});
	expect(() => setCustomAgentOverride(agentDir, entry, { thinking: "medium" })).toThrow(/profile/);
	expect(fs.readFileSync(file())).toEqual(saved);
});
