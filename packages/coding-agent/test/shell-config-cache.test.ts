import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalBashOperations, createLocalShellOperations } from "../src/core/tools/bash.ts";
import { createLocalPowerShellOperations } from "../src/core/tools/powershell.ts";
import * as shell from "../src/utils/shell.ts";

const platformDescriptor = Object.getOwnPropertyDescriptor(process, "platform")!;
const nodeShell = { shell: process.execPath, args: ["-e", ""] };

function setPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { configurable: true, value: platform });
}

afterEach(() => {
	Object.defineProperty(process, "platform", platformDescriptor);
	vi.restoreAllMocks();
});

// #13103: avoid synchronous Windows shell discovery before every command.
describe("Windows shell discovery cache", () => {
	beforeEach(() => {
		setPlatform("win32");
	});

	it("evicts a vanished shell even if rediscovery fails and the old file later reappears", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-shell-cache-"));
		try {
			const path = join(dir, "bash.exe");
			writeFileSync(path, "");
			const lookup = vi
				.fn(() => nodeShell)
				.mockReturnValueOnce({ shell: path, args: ["-c"] })
				.mockImplementationOnce(() => {
					throw new Error("No shell found");
				});
			const resolve = shell.cacheShellConfig(lookup);
			expect(resolve().shell).toBe(path);
			expect(resolve().shell).toBe(path);
			rmSync(path);
			expect(resolve).toThrow("No shell found");
			writeFileSync(path, "");
			expect(resolve()).toBe(nodeShell);
			expect(resolve()).toBe(nodeShell);
			expect(lookup).toHaveBeenCalledTimes(3);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it.each([
		{ lookup: "getShellConfig", create: createLocalBashOperations },
		{ lookup: "getPowerShellConfig", create: createLocalPowerShellOperations },
	] as const)("retries $lookup and caches success per operations instance", async ({ lookup, create }) => {
		const discover = vi
			.spyOn(shell, lookup)
			.mockReturnValue(nodeShell)
			.mockImplementationOnce(() => {
				throw new Error("No shell found");
			});
		const first = create();
		const second = create();
		const options = { onData: () => {} };
		await expect(first.exec("one", process.cwd(), options)).rejects.toThrow("No shell found");
		expect((await first.exec("two", process.cwd(), options)).exitCode).toBe(0);
		expect((await first.exec("three", process.cwd(), options)).exitCode).toBe(0);
		expect(discover).toHaveBeenCalledTimes(2);
		expect((await second.exec("four", process.cwd(), options)).exitCode).toBe(0);
		expect(discover).toHaveBeenCalledTimes(3);
	});

	it("keeps custom resolvers and explicit Bash paths live", async () => {
		const resolve = vi.fn(() => nodeShell);
		const custom = createLocalShellOperations("custom", resolve);
		const lookup = vi.spyOn(shell, "getShellConfig").mockReturnValue(nodeShell);
		const options = { shellPath: "first.exe" };
		const bash = createLocalBashOperations(options);
		for (const shellPath of ["first.exe", "second.exe"]) {
			options.shellPath = shellPath;
			await custom.exec("custom", process.cwd(), { onData: () => {} });
			await bash.exec("bash", process.cwd(), { onData: () => {} });
			expect(lookup).toHaveBeenLastCalledWith(shellPath);
		}
		expect(resolve).toHaveBeenCalledTimes(2);
	});
});

it.each(["linux", "darwin"] as const)("leaves shell discovery unchanged on %s", (platform) => {
	setPlatform(platform);
	const lookup = vi.fn(() => nodeShell);
	const resolve = shell.cacheShellConfig(lookup);
	expect(resolve).toBe(lookup);
	resolve();
	resolve();
	expect(lookup).toHaveBeenCalledTimes(2);
});
