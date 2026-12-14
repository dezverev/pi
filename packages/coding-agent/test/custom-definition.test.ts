import { describe, expect, it, vi } from "vitest";
import { customNativeTools } from "../src/core/subagents/custom-actions.ts";
import { parseCustomAgentDefinition } from "../src/core/subagents/custom-definition.ts";

const sample = `---
name: performance-auditor
description: Compare rendering and simulation costs using existing source and measurements.
model: inherit
thinking: inherit
tools: [read, grep, find, ls]
context: explicit
---
Identify likely bottlenecks, cite file and line evidence, distinguish measured costs
from estimates, and recommend the next measurement. Do not run a benchmark.
`;
const fields = "name: scout\ndescription: Inspect";
const encode = (text: string) => new TextEncoder().encode(text);
const file = (header = fields, body = "Investigate.") => `---\n${header}\n---\n${body}`;
const parse = (text: string, filename = "scout.md") => parseCustomAgentDefinition(filename, encode(text));

function reject(text: string | Uint8Array, filename = "scout.md"): void {
	const bytes = typeof text === "string" ? encode(text) : text;
	expect(() => parseCustomAgentDefinition(filename, bytes)).toThrow(/^Invalid custom agent definition$/);
}

describe("parseCustomAgentDefinition", () => {
	it("accepts the owner example with or without BOM and CRLF", () => {
		for (const text of [sample, `\ufeff${sample.replaceAll("\n", "\r\n")}`]) {
			const result = parse(text, "performance-auditor.md");
			expect(result).toEqual({
				name: "performance-auditor",
				description: "Compare rendering and simulation costs using existing source and measurements.",
				model: "inherit",
				thinking: "inherit",
				tools: ["read", "grep", "find", "ls"],
				context: "explicit",
				body: sample.slice(sample.indexOf("Identify")),
			});
			expect(Object.isFrozen(result)).toBe(true);
			expect(Object.isFrozen(result.tools)).toBe(true);
		}
	});

	it("defaults to explicit read only and preserves inert Markdown literally", () => {
		const body = "@file ./missing\n$(echo nope) $HOME\n---\n```js\nthrow Error('not executed')\n```";
		expect(parse(file(fields, body))).toEqual({
			name: "scout",
			description: "Inspect",
			body,
			model: "inherit",
			thinking: "inherit",
			context: "explicit",
			tools: ["read"],
		});
		expect(parse(file(`${fields}\ntools: []`)).tools).toEqual([]);
		expect(parse(file(`${fields}\ntools:\n  - ls\n  - 'grep'`)).tools).toEqual(["ls", "grep"]);
	});

	it("accepts all eight native actions and five specialists", () => {
		const tools = [
			"read",
			"bash",
			"powershell",
			"edit",
			"write",
			"grep",
			"find",
			"ls",
			"readsubagent",
			"vettingagents",
			"implementationsubagent",
			"debuggersubagent",
			"visual-critic",
		];
		const result = parse(file(`${fields}\ntools: [${tools.join(", ")}]`));
		expect(result.tools).toEqual(tools);
		expect(Object.isFrozen(result.tools)).toBe(true);
		expect(result).not.toHaveProperty("commands");
	});

	it.each(['"*"', "'*'"])("canonicalizes quoted wildcard %s and preserves empty commands", (wildcard) => {
		const result = parse(file(`${fields}\ntools: ${wildcard}\ncommands: []`));
		expect(result.tools).toEqual(["*"]);
		expect(result.commands).toEqual([]);
		expect(Object.isFrozen(result.tools)).toBe(true);
		expect(Object.isFrozen(result.commands)).toBe(true);
	});

	it("limits wildcard to parent-enabled native actions and specialists", () => {
		const { tools } = parse(file(`${fields}\ntools: "*"`));
		const allowed = new Set(["read", "visual-critic", "custom_agent", "task_start", "sidetask", "extension"]);
		expect(customNativeTools(tools, allowed)).toEqual(["read", "visual-critic"]);
	});

	it("keeps an optional shortcut separate from exact shell commands", () => {
		expect(parse(file())).not.toHaveProperty("command");
		const result = parse(file(`${fields}\ncommand: perf-audit\ncommands: [' echo ok ']`));
		expect(result.command).toBe("perf-audit");
		expect(result.commands).toEqual([" echo ok "]);
		const longest = `a-${"2".repeat(46)}`;
		expect(parse(file(`${fields}\ncommand: '${longest}'`)).command).toBe(longest);
	});

	it("requires one literal, non-block shortcut in the role name grammar", () => {
		const invalid = ["", "/go", "Go", " go", "go ", "a b", "a:b", "a_b", "a.b", "a--b", "-a", "a-", "1a"];
		for (const name of [...invalid, "con", "lpt9", "x".repeat(49)]) reject(file(`${fields}\ncommand: '${name}'`));
		for (const value of [
			"null",
			"true",
			"42",
			"[go]",
			"{go: now}",
			"|-\n  go",
			">-\n  go",
			"&a go",
			"*a",
			"!!str go",
			"go\n'command': other",
		]) {
			reject(file(`${fields}\ncommand: ${value}`));
		}
	});

	it("retains exact command strings without expanding patterns or stripping whitespace", () => {
		const commands = ["npm run check", " npm run check ", "echo *.ts && echo done", "Get-Item -Path 'a b'"];
		const result = parse(file(`${fields}\ntools: [bash, powershell]\ncommands: ${JSON.stringify(commands)}`));
		expect(result.commands).toEqual(commands);
		expect(Object.isFrozen(result.commands)).toBe(true);
	});

	it("sanitizes control characters and rejects blank or multiline descriptions", () => {
		const describeAs = (value: string) => file(`name: scout\ndescription: "${value}"`);
		expect(parse(describeAs("  Look\\x1bhere\\u202enow ")).description).toBe("Look here now");
		for (const value of ["", "  ", "\\x00", "a\\nb", "a\\rb", "a\\u0085b", "a\\u2028b", "a\\u2029b"]) {
			reject(describeAs(value));
		}
	});

	it.each(["LOG_TOKENS", "LOG_STREAM"])("never prints definitions when YAML %s is enabled", (flag) => {
		vi.stubEnv(flag, "1");
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		try {
			reject(file(`${fields}\n# private comment`));
			expect(log).not.toHaveBeenCalled();
		} finally {
			log.mockRestore();
			vi.unstubAllEnvs();
		}
	});

	it("rejects excessive YAML structure and multiline flow scalars before composition", () => {
		reject(file(`name: scout\ndescription: 'x\n${" ".repeat(32_000)}y'`));
		reject(file(Array.from({ length: 3000 }, (_, i) => `k${i}: x`).join("\n")));
		reject(file(`\ufeff---\n${fields}`));
		reject(file(`${fields}\ntools: !<> [read]`));
		reject(file(`${fields}\ntools: [!<> read]`));
		reject(file(`${fields}\n# \0`));
		reject(file('name: scout\ndescription: "\\uD800"'));
		expect(parse(file('name: scout\ndescription: "Literal !<> marker"')).description).toBe("Literal !<> marker");
	});

	it("bounds encoded bytes before decoding and rejects malformed UTF-8 anywhere", () => {
		const padding = 32 * 1024 - encode(file(`${fields}\n#é`)).length;
		const padded = file(`${fields}\n#é${"x".repeat(padding)}`);
		expect(parse(padded).name).toBe("scout");
		reject(`\ufeff${padded}`);
		reject(`${padded}x`);
		reject(Uint8Array.from([...encode(file()), 0xc3, 0x28]));
	});

	it("checks inclusive character limits without truncation", () => {
		const name = `a-${"2".repeat(46)}`;
		const header = `name: ${name}\ndescription: ${"é".repeat(240)}`;
		expect(parse(file(header, "a".repeat(16_000)), `${name}.md`).body).toHaveLength(16_000);
		reject(file(`${header}x`), `${name}.md`);
		reject(file(fields, "a".repeat(16_001)));
		for (const body of ["", " \n\t"]) reject(file(fields, body));
	});

	it("requires a safe, exact basename and a valid matching name", () => {
		for (const filename of ["other.md", "scout.MD", "scout", "../scout.md", "dir\\scout.md", "scout.md\0"]) {
			reject(file(), filename);
		}
		const invalid = ["", "Scout", "-a", "a-", "a--b", "a_b", "a.b", "1a", "é", "../x", "a\\b", "con", "com1"];
		for (const name of [...invalid, "x".repeat(49)]) {
			reject(file(`name: '${name}'\ndescription: Inspect`), `${name}.md`);
		}
	});

	it("requires exact delimiters and a single YAML mapping", () => {
		for (const text of [
			fields,
			` ${file()}`,
			`\ufeff\ufeff${file()}`,
			`--- \n${fields}\n---\nBody`,
			`---\n${fields}\n--- \nBody`,
			`---\n${fields}\n----\nBody`,
			`---\n${fields}\nBody`,
			file().replaceAll("\n", "\r"),
			file(`---\n${fields}`),
			file(`${fields}\n...\n---\nname: another`),
			file(`${fields}\n--- # next\nname: another`),
			file("[name, description]"),
			file("not a mapping"),
		]) {
			reject(text);
		}
	});

	it("rejects missing, non-string, duplicate, unknown or executable fields with safe errors", () => {
		for (const header of [
			"name: scout",
			"description: Inspect",
			"name: [scout]\ndescription: Inspect",
			"name: scout\ndescription: true",
			"name: scout\ndescription: 42",
			"name: scout\ndescription: {x: y}",
			"name: scout\ndescription: null",
			`${fields}\nname: scout`,
			`${fields}\n'description': SECRET`,
			`${fields}\nmodel: inherit\nmodel: inherit`,
			`${fields}\ninclude: SECRET`,
			`${fields}\nhooks: [SECRET]`,
			`${fields}\n__proto__: SECRET`,
			`${fields}\n? [context]\n: explicit`,
			`${fields}\ntools: [SECRET`,
		]) {
			reject(file(header, "SECRET"));
		}
	});

	it.each([
		"model: other",
		"thinking: high",
		"context: fork",
		"context: selected",
		"context: [explicit]",
		"model: null",
		"thinking: false",
		"tools: read",
		"tools: null",
		"tools: [read, 'read']",
		"tools: *",
		"tools: ['*']",
		"tools: &a '*'",
		"tools: |-\n  *",
		"tools: ['']",
		"tools: [custom_agent]",
		"tools: [read, asset-auditor]",
		"tools: [scout]",
		"tools: [project:author-2]",
		"tools: [global:reviewer]",
		"tools: [project:read]",
		"tools: [extension]",
		"tools: [sidetask]",
		"tools: [task_start]",
		"tools: [task_other]",
		"tools: [global:sidetask]",
		"tools: [project:task_list]",
		"tools: [local:role]",
		"tools: ['project:']",
		"tools: [global:project:role]",
		"tools: [project:../role]",
		"tools: [global:con]",
		`tools: [project:${"x".repeat(49)}]`,
		"commands: null",
		"commands: '*'",
		"commands: [true]",
		"commands: [echo, 'echo']",
		"commands: []\ncommands: []",
		"commands: ['']",
		"commands: ['  ']",
		'commands: ["a\\nb"]',
		'commands: ["a\\rb"]',
		'commands: ["a\\u2028b"]',
		'commands: ["a\\x00b"]',
		'commands: ["a\\u202eb"]',
		"commands:\n  - >-\n    echo\n    folded",
		"commands: [[echo]]",
		"commands: &a [echo]",
		"commands: [&a echo, *a]",
		"commands: [!<> echo]",
		"commands: !!seq [echo]",
		"tools: [Read]",
		"tools: [' read']",
		"tools: [true]",
		"tools: [[read]]",
		"tools: [{name: read}]",
		"tools: [*missing]",
		"tools: [&a read, *a]",
		"tools: &a [read]",
		"tools: !!seq [read]",
		"tools: [!!str read]",
		"tools: [!include read]",
		"<<: {tools: []}",
		"!tag model: inherit",
		"model: &m inherit\nthinking: *m",
	])("rejects unsupported authority or YAML structure: %s", (extra) => {
		reject(file(`${fields}\n${extra}`));
	});

	it("rejects annotations on the root, required fields and keys", () => {
		for (const prefix of ["!!map\n", "&root\n", "!!str ", "&key "]) reject(file(prefix + fields));
		reject(file("name: scout\ndescription: !!str Inspect"));
		reject(file("name: &n scout\ndescription: *n"));
	});
});
