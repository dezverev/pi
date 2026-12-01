import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RustSymbols } from "../src/core/subagents/rust-symbols.ts";

const installed = spawnSync("rust-analyzer", ["--version"], { timeout: 5000 }).status === 0;

describe("scout Rust symbols", () => {
	let dir: string;
	let root: string;
	let service: RustSymbols;
	let trusted = true;
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "pi-rust-scout-"));
		root = join(dir, "workspace");
		mkdirSync(join(root, "src"), { recursive: true });
		writeFileSync(join(root, "Cargo.toml"), '[package]\nname="scout_fixture"\nversion="0.1.0"\nedition="2021"\n');
		writeFileSync(
			join(root, "src/lib.rs"),
			"pub trait Pilot { fn fly(&self); }\npub struct Falcon;\nimpl Pilot for Falcon { fn fly(&self) {} }\npub fn launch() { Falcon.fly(); }\n",
		);
		trusted = true;
		service = new RustSymbols(join(root, "src"), join(dir, "agent"), () => trusted);
	});
	afterEach(() => {
		service.dispose();
		rmSync(dir, { recursive: true, force: true });
	});
	test("no tool by default, and untrusted sessions cannot opt in", async () => {
		expect(await service.command("status")).toContain("off");
		expect(service.toolFor(root)).toBeUndefined();
		trusted = false;
		await expect(service.command("on")).rejects.toThrow("Trust the project");
	});
	test("missing executable reports the prerequisite and leaves the checkout off", async () => {
		vi.stubEnv("PATH", dir);
		try {
			await expect(service.command("on")).rejects.toThrow(/rust-analyzer/);
			expect(service.toolFor(root)).toBeUndefined();
		} finally {
			vi.unstubAllEnvs();
		}
	});
	test.skipIf(!installed)(
		"indexes a real Cargo project, answers each query, persists opt-in and revokes existing tools",
		async () => {
			expect(await service.command("on")).toContain("symbols: on");
			const tool = service.toolFor(join(root, "src"));
			if (!tool) throw new Error("Missing Rust tool");
			expect(service.toolFor(dir)).toBeUndefined();
			const context = {} as Parameters<typeof tool.execute>[4]; // The tool uses only session-owned resources.
			const lookup = async (
				operation: "definition" | "references" | "implementation",
				line: number,
				column: number,
				path = "lib.rs",
			) => (await tool.execute("id", { operation, path, line, column }, undefined, undefined, context)).content;
			expect(await lookup("definition", 4, 21)).toEqual([
				{ type: "text", text: expect.stringMatching(/lib.rs:2:12/) },
			]);
			expect(await lookup("references", 2, 12)).toEqual([
				{ type: "text", text: expect.stringMatching(/lib.rs:4:19/) },
			]);
			expect(await lookup("implementation", 1, 12)).toEqual([
				{ type: "text", text: expect.stringMatching(/lib.rs:3:/) },
			]);
			const source = join(root, "src/lib.rs");
			writeFileSync(source, `// saved while the server was running\n${readFileSync(source, "utf8")}`);
			await expect
				.poll(() => lookup("definition", 5, 21), { timeout: 12000 })
				.toEqual([{ type: "text", text: expect.stringMatching(/lib.rs:3:12/) }]);
			await expect(lookup("definition", 1, 1, "../Cargo.toml")).rejects.toThrow("Rust source");
			const next = new RustSymbols(root, join(dir, "agent"), () => true);
			try {
				expect(await next.command("status")).toContain("symbols: on");
			} finally {
				next.dispose();
			}
			await service.command("off");
			expect(service.toolFor(root)).toBeUndefined();
			await expect(lookup("definition", 4, 21)).rejects.toThrow("off");
		},
		60000,
	);
});
