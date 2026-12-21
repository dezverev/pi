import type * as childProcess from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	spawn: mocks.spawn,
}));

vi.mock("../src/utils/tools-manager.ts", () => ({
	ensureTool: async () => "rg",
}));

import { createGrepTool } from "../src/core/tools/grep.ts";

describe("grep abort before ripgrep starts", () => {
	it.each([
		{ path: "meeting\u3000notes", missing: true },
		{ path: "meeting\u3000notes", missing: false },
		{ path: "notes", missing: true },
		{ path: "notes", missing: false },
	])("stops after isDirectory for $path (missing: $missing)", async ({ path, missing }) => {
		const controller = new AbortController();
		const isDirectory = vi.fn(async () => {
			controller.abort();
			if (missing) throw Object.assign(new Error("missing"), { code: "ENOENT" });
			return true;
		});
		const grep = createGrepTool(tmpdir(), { operations: { isDirectory } });
		await expect(grep.execute("grep", { pattern: "a", path }, controller.signal)).rejects.toThrow(
			"Operation aborted",
		);
		expect(isDirectory).toHaveBeenCalledExactlyOnceWith(join(tmpdir(), path));
		expect(mocks.spawn).not.toHaveBeenCalled();
	});
});
