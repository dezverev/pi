import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { printHelp } from "../src/cli/args.ts";
import { isTransportSummaryCommand, summarizeTransport } from "../src/cli/transport-summary.ts";
import { APP_NAME, CONFIG_DIR_NAME, ENV_AGENT_DIR, ENV_SESSION_DIR } from "../src/config.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { main } from "../src/main.ts";

function sample(details: Record<string, unknown> = {}, timestamp = 100) {
	return {
		type: "openai_transport",
		timestamp,
		details: { runtime: "node", attempt: 1, elapsedMs: 3, outcome: "failed", ...details },
	};
}

function entry(id: string, ...diagnostics: unknown[]) {
	return {
		type: "message",
		id,
		message: { role: "assistant", provider: "openai", api: "openai-responses", diagnostics },
	};
}

describe("transport-summary CLI", () => {
	let home: string;
	let agent: string;
	const exitCode = process.exitCode;
	const fetch = vi.fn(() => {
		throw new Error("Unexpected network request");
	});

	beforeEach(async () => {
		home = await mkdtemp(join(tmpdir(), "transport-cli-"));
		agent = join(home, "agent");
		vi.stubEnv("HOME", home);
		vi.stubEnv("USERPROFILE", home);
		vi.stubEnv(ENV_AGENT_DIR, agent);
		vi.stubEnv(ENV_SESSION_DIR, undefined);
		expect(homedir()).toBe(home);
		vi.spyOn(process, "cwd").mockReturnValue(home);
		vi.stubGlobal("fetch", fetch);
		vi.spyOn(SettingsManager, "create").mockImplementation(() => {
			throw new Error("Unexpected agent startup");
		});
	});

	afterEach(async () => {
		process.exitCode = exitCode;
		vi.restoreAllMocks();
		vi.unstubAllGlobals();
		vi.unstubAllEnvs();
		await rm(home, { recursive: true, force: true });
		expect(fetch).not.toHaveBeenCalled();
	});

	async function run(args: string[], status = 0) {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		const error = vi.spyOn(console, "error").mockImplementation(() => {});
		log.mockClear();
		error.mockClear();
		const extension = vi.fn();
		await main(["transport-summary", ...args], { extensionFactories: [extension] });
		expect(extension).not.toHaveBeenCalled();
		expect(process.exitCode).toBe(status);
		expect(status ? log : error).not.toHaveBeenCalled();
		const output = status ? error : log;
		expect(output).toHaveBeenCalledTimes(1);
		return output.mock.calls[0][0];
	}

	it("advertises the command and handles help or missing default without creating a profile", async () => {
		const log = vi.spyOn(console, "log").mockImplementation(() => {});
		printHelp();
		expect(log).toHaveBeenCalledWith(expect.stringContaining(`${APP_NAME} transport-summary`));
		for (const flag of ["-h", "--help"]) {
			expect(await run([flag])).toContain(`${APP_NAME} transport-summary [--session-dir <dir>]`);
		}
		expect(await run([])).toContain("PI_OPENAI_TRANSPORT_DIAGNOSTICS=1");
		expect(await readdir(home)).toEqual([]);
	});

	it("uses flag over environment over global settings over default, ignoring project settings", async () => {
		const project = join(home, CONFIG_DIR_NAME);
		await mkdir(project);
		await writeFile(join(project, "settings.json"), JSON.stringify({ sessionDir: "~/missing" }));
		for (const [i, name] of ["agent/sessions", "global", "env", "flag"].entries()) {
			const dir = join(home, name);
			await mkdir(dir, { recursive: true });
			const data = entry("one", sample({ runtimeVersion: `1.0.${i}` }));
			await writeFile(join(dir, "data.jsonl"), JSON.stringify(data));
		}
		expect(await run([])).toContain("node 1.0.0");
		await writeFile(join(agent, "settings.json"), JSON.stringify({ sessionDir: "~/global" }));
		expect(await run([])).toContain("node 1.0.1");
		vi.stubEnv(ENV_SESSION_DIR, "~/env");
		expect(await run([])).toContain("node 1.0.2");
		expect(await run(["--session-dir", "~/flag"])).toContain("node 1.0.3");
	});

	it("rejects invalid arguments without echoing input or falling through", async () => {
		for (const args of [["secret"], ["--secret"], ["--session-dir"], ["--session-dir", "-h"], ["-h", "secret"]]) {
			expect(await run(args, 1)).toBe(`Usage: ${APP_NAME} transport-summary [--session-dir <dir>]`);
		}
	});

	it("rejects misplaced commands without capturing flag values or literal prompts", async () => {
		for (const args of [
			["--offline", "transport-summary"],
			["--session-dir", home, "transport-summary"],
		]) {
			const error = vi.spyOn(console, "error").mockImplementation(() => {});
			await main(args);
			expect(process.exitCode).toBe(1);
			expect(error).toHaveBeenCalledWith(`Usage: ${APP_NAME} transport-summary [--session-dir <dir>]`);
		}
		expect(isTransportSummaryCommand(["--name", "transport-summary"])).toBe(false);
		expect(isTransportSummaryCommand(["--offline", "--", "transport-summary"])).toBe(false);
	});

	it("bypasses proxy setup in the executable", () => {
		const resolver = new URL("../src/experimental/source-resolver.ts", import.meta.url).href;
		const cli = fileURLToPath(new URL("../src/cli.ts", import.meta.url));
		const result = spawnSync(process.execPath, ["--import", resolver, cli, "transport-summary"], {
			cwd: home,
			encoding: "utf8",
			env: { ...process.env, HTTPS_PROXY: "http://fake:secret@invalid:badport" },
		});
		expect(result.status).toBe(0);
		expect(result.stderr).toBe("");
		expect(result.stdout).toContain("No samples.");
	});

	it("reports explicit root and settings errors without exposing paths or contents", async () => {
		const error = "Error: Cannot read the session directory.";
		expect(await run(["--session-dir", "~/secret"], 1)).toBe(error);
		await writeFile(join(home, "secret"), "secret");
		vi.stubEnv(ENV_SESSION_DIR, "~/secret");
		expect(await run([], 1)).toBe(error);
		vi.stubEnv(ENV_SESSION_DIR, undefined);
		await mkdir(agent);
		await writeFile(join(agent, "settings.json"), "secret");
		expect(await run([], 1)).toBe("Error: Cannot read global settings. Specify --session-dir <dir>.");
	});
});

describe("summarizeTransport", () => {
	let dir: string;
	beforeEach(async () => {
		dir = await mkdtemp(join(tmpdir(), "transport-"));
	});
	afterEach(async () => {
		await rm(dir, { recursive: true, force: true });
	});

	it("deduplicates copies but counts retries and HTTP errors, excluding aborts from rates", async () => {
		const failed = sample({ code: "ECONNRESET" });
		const original = entry(
			"secret",
			failed,
			sample({ attempt: 2, code: "EPROTO" }),
			sample({ attempt: 3, outcome: "aborted", code: "EPIPE" }),
			sample({ attempt: 4, outcome: "headers", status: 503 }),
		);
		const project = join(dir, "project");
		await mkdir(project);
		await writeFile(join(dir, "one.jsonl"), JSON.stringify(original));
		await writeFile(
			join(project, "copy.jsonl"),
			[
				"{openai_transport",
				JSON.stringify(original),
				JSON.stringify(entry("secret", sample({ outcome: "headers", status: 200 }, 101))),
				JSON.stringify(entry("another", failed)),
				'{"openai_transport":',
			].join("\r\n"),
		);
		const report = await summarizeTransport(dir);
		expect(report.split("\n").slice(1)).toEqual([
			"node | unknown | attempts 5 | failures 3 (60.0%) | aborts 1",
			"  ECONNRESET: 2 (40.0%)",
			"  EPROTO: 1 (20.0%)",
		]);
		expect(await summarizeTransport(dir)).toBe(report);
	});

	it("does not round rare transport failures down to zero", async () => {
		const successes = Array.from({ length: 2499 }, (_, i) =>
			sample({ outcome: "headers", status: 200, attempt: i + 2 }),
		);
		await writeFile(join(dir, "rare.jsonl"), JSON.stringify(entry("one", sample({ code: "EPROTO" }), ...successes)));
		const report = await summarizeTransport(dir);
		expect(report).toContain("failures 1 (0.04%)");
		expect(report).toContain("EPROTO: 1 (0.04%)");
	});

	it("orders versions and size boundaries and reports abort-only groups", async () => {
		const sizes = [4096, 1024, 256].flatMap((k) => [k * 1024, k * 1024 - 1]);
		const rows = sizes.map((requestBytes, i) => sample({ runtimeVersion: "22.1.0", requestBytes, attempt: i + 1 }));
		rows.push(sample({ runtime: "bun", runtimeVersion: "1.2.3", outcome: "aborted", attempt: 7 }));
		rows.push(sample({ runtimeVersion: "20.0.0", requestBytes: 0, attempt: 8 }));
		await writeFile(join(dir, "sizes.jsonl"), JSON.stringify(entry("one", ...rows)));
		const report = await summarizeTransport(dir);
		expect(report.split("\n").filter((line) => line.includes(" | "))).toEqual([
			"bun 1.2.3 | unknown | attempts 0 | failures 0 (n/a) | aborts 1",
			"node 20.0.0 | <256 KiB | attempts 1 | failures 1 (100.0%) | aborts 0",
			"node 22.1.0 | <256 KiB | attempts 1 | failures 1 (100.0%) | aborts 0",
			"node 22.1.0 | 256 KiB to <1 MiB | attempts 2 | failures 2 (100.0%) | aborts 0",
			"node 22.1.0 | 1 MiB to <4 MiB | attempts 2 | failures 2 (100.0%) | aborts 0",
			"node 22.1.0 | >=4 MiB | attempts 1 | failures 1 (100.0%) | aborts 0",
		]);
	});

	it("rejects unrelated records and unsafe required fields without leaking optional labels", async () => {
		const secret = "\x1b[31msecret EPIPE";
		const valid = entry(secret, sample());
		const rows = [
			{ ...valid, type: "custom" },
			{ ...valid, id: null },
			...[{ role: "user" }, { provider: "other" }, { api: "other" }, { diagnostics: {} }].map((fields) => ({
				...valid,
				message: { ...valid.message, ...fields },
			})),
			entry("invalid", null, [], { ...sample(), type: "other" }, sample({}, -1), sample({}, 1e20)),
			...[
				{ attempt: 0 },
				{ attempt: "1" },
				{ elapsedMs: 0.5 },
				{ outcome: "headers" },
				{ outcome: secret },
				{ runtime: secret },
			].map((fields, i) => entry(String(i), sample(fields))),
			entry(
				"private",
				sample({ runtime: "other", runtimeVersion: secret, requestBytes: -1, code: secret }),
				sample({ runtime: "other", runtimeVersion: "123456789.0.0", code: ["EPROTO"], attempt: 2 }),
			),
		];
		await writeFile(join(dir, "secret.jsonl"), rows.map((row) => JSON.stringify(row)).join("\n"));
		const report = await summarizeTransport(dir);
		expect(report).not.toContain("\x1b");
		expect(report).not.toMatch(/secret|EPIPE/);
		expect(report.split("\n").slice(1)).toEqual([
			"other | unknown | attempts 2 | failures 2 (100.0%) | aborts 0",
			"  unknown: 2 (100.0%)",
		]);
	});

	it("ignores deep files, symlinks, other extensions and disabled sessions; rejects missing roots", async () => {
		const deep = join(dir, "project", "deep");
		await mkdir(deep, { recursive: true });
		const data = JSON.stringify(entry("one", sample()));
		await writeFile(join(deep, "ignored.jsonl"), data);
		await writeFile(join(dir, "ignored.txt"), data);
		await writeFile(join(dir, "disabled.jsonl"), JSON.stringify(entry("disabled")));
		if (process.platform !== "win32") {
			await symlink(deep, join(dir, "link"));
			await expect(summarizeTransport(`${dir}/link/`)).rejects.toThrow("Expected a session directory");
			await symlink(join(dir, "ignored.txt"), join(dir, "link.jsonl"));
		}
		expect(await summarizeTransport(dir)).toContain("PI_OPENAI_TRANSPORT_DIAGNOSTICS=1");
		await expect(summarizeTransport(join(dir, "missing"))).rejects.toMatchObject({ code: "ENOENT" });
	});

	it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
		"warns by count only on read failures",
		async () => {
			const project = join(dir, "secret");
			await mkdir(project, { mode: 0 });
			try {
				await writeFile(join(dir, "secret.jsonl"), "", { mode: 0 });
				const report = await summarizeTransport(dir);
				expect(report).toContain("Warning: unreadable files or directories: 2");
				expect(report).not.toContain("secret");
			} finally {
				await chmod(project, 0o700);
			}
		},
	);
});
