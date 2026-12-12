import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
	type ProjectSubagentModel,
	readProjectSubagentModel,
	writeProjectSubagentModel,
} from "../src/core/subagents/project-model.ts";

const DIRECTORY_LINK_TYPE = process.platform === "win32" ? "junction" : "dir";

function model(provider: string, id: string): ProjectSubagentModel {
	return { provider, model: id };
}

function roleFile(project: string, name: string): string {
	return join(project, ".zzpi", "subagents", `${name}.json`);
}

function makeRoleDirectory(project: string): void {
	mkdirSync(join(project, ".zzpi", "subagents"), { recursive: true });
}

describe("project subagent model storage", () => {
	let temp: string;

	beforeEach(() => {
		temp = mkdtempSync(join(tmpdir(), "pi-project-subagent-model-"));
	});

	afterEach(() => {
		rmSync(temp, { recursive: true, force: true });
	});

	test("uses the nearest checkout root, including a linked worktree .git file", () => {
		const main = join(temp, "main");
		const worktree = join(main, "nested", "feature");
		const nested = join(worktree, "packages", "coding-agent");
		mkdirSync(join(main, ".git"), { recursive: true });
		mkdirSync(nested, { recursive: true });
		writeFileSync(join(worktree, ".git"), "gitdir: ../../.git/worktrees/feature\n");

		const selection = model("anthropic", "claude");
		writeProjectSubagentModel(nested, "readsubagent", selection);

		expect(readProjectSubagentModel(nested, "readsubagent")).toEqual(selection);
		expect(JSON.parse(readFileSync(roleFile(worktree, "readsubagent"), "utf8"))).toEqual(selection);
		expect(existsSync(roleFile(main, "readsubagent"))).toBe(false);
		expect(readdirSync(join(worktree, ".zzpi", "subagents"))).toEqual(["readsubagent.json"]);
	});

	test("uses the same checkout when entered through a directory alias", () => {
		const project = join(temp, "project");
		const nested = join(project, "packages", "coding-agent");
		const alias = join(temp, "alias");
		mkdirSync(join(project, ".git"), { recursive: true });
		mkdirSync(nested, { recursive: true });
		symlinkSync(nested, alias, DIRECTORY_LINK_TYPE);

		const selection = model("openai", "scout");
		writeProjectSubagentModel(alias, "readsubagent", selection);
		expect(readProjectSubagentModel(project, "readsubagent")).toEqual(selection);
		expect(existsSync(roleFile(nested, "readsubagent"))).toBe(false);
	});

	test("falls back to the exact current directory without searching ancestor .zzpi folders", () => {
		const parent = join(temp, "plain");
		const nested = join(parent, "nested", "folder");
		mkdirSync(nested, { recursive: true });
		writeProjectSubagentModel(parent, "readsubagent", model("global-looking", "parent"));

		expect(readProjectSubagentModel(nested, "readsubagent")).toBeUndefined();
		const selection = model("local", "nested");
		writeProjectSubagentModel(nested, "readsubagent", selection);
		expect(readProjectSubagentModel(nested, "readsubagent")).toEqual(selection);
		expect(existsSync(roleFile(nested, "readsubagent"))).toBe(true);
		expect(readProjectSubagentModel(parent, "readsubagent")).toEqual(model("global-looking", "parent"));
	});

	test("keeps roles and projects independent, and reset removes only one role file", () => {
		const first = join(temp, "first");
		const second = join(temp, "second");
		for (const project of [first, second]) mkdirSync(join(project, ".git"), { recursive: true });

		const scout = model("openai", "scout");
		const debuggerModel = model("anthropic", "debugger");
		const otherProject = model("google", "other");
		writeProjectSubagentModel(first, "readsubagent", scout);
		writeProjectSubagentModel(first, "debuggersubagent", debuggerModel);
		writeProjectSubagentModel(second, "readsubagent", otherProject);
		writeProjectSubagentModel(first, "readsubagent");

		expect(readProjectSubagentModel(first, "readsubagent")).toBeUndefined();
		expect(readProjectSubagentModel(first, "debuggersubagent")).toEqual(debuggerModel);
		expect(readProjectSubagentModel(second, "readsubagent")).toEqual(otherProject);
		expect(existsSync(roleFile(first, "readsubagent"))).toBe(false);
	});

	test("distinguishes missing from invalid data and reset recovers malformed regular files", () => {
		const project = join(temp, "project");
		mkdirSync(join(project, ".git"), { recursive: true });
		makeRoleDirectory(project);
		const file = roleFile(project, "readsubagent");
		expect(readProjectSubagentModel(project, "readsubagent")).toBeUndefined();

		const invalidFiles = [
			"{",
			JSON.stringify([]),
			JSON.stringify({ provider: "anthropic" }),
			JSON.stringify({ provider: "", model: "claude" }),
			JSON.stringify({ provider: "anthropic", model: "   " }),
			JSON.stringify({ provider: "anthropic", model: "claude", extra: true }),
			JSON.stringify({ provider: "anthropic", model: "x".repeat(20_000) }),
		];
		for (const content of invalidFiles) {
			writeFileSync(file, content);
			expect(() => readProjectSubagentModel(project, "readsubagent")).toThrow(file);
			writeProjectSubagentModel(project, "readsubagent");
			expect(existsSync(file)).toBe(false);
		}

		expect(() => writeProjectSubagentModel(project, "readsubagent", { provider: " ", model: "valid" })).toThrow(file);
		expect(existsSync(file)).toBe(false);
	});

	test("reads valid multibyte content and rejects regular files over the byte limit", () => {
		const project = join(temp, "project");
		mkdirSync(join(project, ".git"), { recursive: true });
		makeRoleDirectory(project);
		const file = roleFile(project, "readsubagent");
		const valid = model("模型", "😀-scout");
		writeFileSync(file, `${JSON.stringify(valid, null, 2)}\n`);
		expect(readProjectSubagentModel(project, "readsubagent")).toEqual(valid);

		const oversized = model("openai", "😀".repeat(4_100));
		const serialized = `${JSON.stringify(oversized, null, 2)}\n`;
		expect(Buffer.byteLength(serialized, "utf8")).toBeGreaterThan(16 * 1024);
		writeFileSync(file, serialized);
		expect(() => readProjectSubagentModel(project, "readsubagent")).toThrow(`exceeds ${16 * 1024} bytes`);
	});

	test("rejects oversized serialized saves before creating or replacing stored overrides", () => {
		const oversized = model("openai", "😀".repeat(4_100));
		const serialized = `${JSON.stringify(oversized, null, 2)}\n`;
		expect(serialized.length).toBeLessThan(16 * 1024);
		expect(Buffer.byteLength(serialized, "utf8")).toBeGreaterThan(16 * 1024);

		const missing = join(temp, "missing");
		mkdirSync(missing);
		expect(() => writeProjectSubagentModel(missing, "readsubagent", oversized)).toThrow(`exceeds ${16 * 1024} bytes`);
		expect(existsSync(join(missing, ".zzpi"))).toBe(false);

		const existing = join(temp, "existing");
		mkdirSync(join(existing, ".git"), { recursive: true });
		const saved = model("anthropic", "正常なモデル");
		writeProjectSubagentModel(existing, "readsubagent", saved);
		const file = roleFile(existing, "readsubagent");
		const previousBytes = readFileSync(file);

		expect(() => writeProjectSubagentModel(existing, "readsubagent", oversized)).toThrow(
			`exceeds ${16 * 1024} bytes`,
		);
		expect(readFileSync(file)).toEqual(previousBytes);
		expect(readProjectSubagentModel(existing, "readsubagent")).toEqual(saved);
		expect(readdirSync(join(existing, ".zzpi", "subagents"))).toEqual(["readsubagent.json"]);
	});

	test("refuses redirected configuration directories", () => {
		const project = join(temp, "project");
		const outside = join(temp, "outside");
		mkdirSync(project);
		mkdirSync(outside);
		const config = join(project, ".zzpi");
		symlinkSync(outside, config, DIRECTORY_LINK_TYPE);

		expect(() => readProjectSubagentModel(project, "readsubagent")).toThrow("must not redirect");
		expect(() => writeProjectSubagentModel(project, "readsubagent", model("openai", "gpt"))).toThrow(
			"must not redirect",
		);
		expect(readdirSync(outside)).toEqual([]);

		rmSync(config, { recursive: true, force: true });
		mkdirSync(config);
		const roles = join(config, "subagents");
		symlinkSync(outside, roles, DIRECTORY_LINK_TYPE);
		expect(() => readProjectSubagentModel(project, "readsubagent")).toThrow("must not redirect");
		expect(() => writeProjectSubagentModel(project, "readsubagent", model("openai", "gpt"))).toThrow(
			"must not redirect",
		);
		expect(readdirSync(outside)).toEqual([]);
	});

	test("refuses a redirected role path without changing its target", () => {
		const project = join(temp, "project");
		makeRoleDirectory(project);
		const outside = join(temp, "outside");
		const target = process.platform === "win32" ? outside : join(outside, "outside.json");
		mkdirSync(outside);
		if (process.platform !== "win32") writeFileSync(target, JSON.stringify(model("outside", "untouched")));
		const marker = join(outside, "marker.txt");
		writeFileSync(marker, "untouched");
		symlinkSync(target, roleFile(project, "readsubagent"), process.platform === "win32" ? "junction" : "file");

		expect(() => readProjectSubagentModel(project, "readsubagent")).toThrow("must not redirect");
		expect(() => writeProjectSubagentModel(project, "readsubagent", model("inside", "replacement"))).toThrow(
			"must not redirect",
		);
		expect(() => writeProjectSubagentModel(project, "readsubagent")).toThrow("must not redirect");
		expect(readFileSync(marker, "utf8")).toBe("untouched");
		if (process.platform !== "win32")
			expect(JSON.parse(readFileSync(target, "utf8"))).toEqual(model("outside", "untouched"));
	});
});
