import type * as childProcess from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	controller: new AbortController(),
	localEntry: vi.fn(),
	gitCheck: vi.fn(),
	ensureTool: vi.fn(async () => "fd"),
	spawn: vi.fn(),
}));

vi.mock("child_process", async (importOriginal) => ({
	...(await importOriginal<typeof childProcess>()),
	spawn: mocks.spawn,
}));

vi.mock("../src/utils/tools-manager.ts", () => ({
	ensureTool: mocks.ensureTool,
}));

// Abort while find looks for a .git directory above the search path.
vi.mock("../src/core/tools/path-utils.ts", async (importOriginal) => ({
	...(await importOriginal<typeof pathUtils>()),
	localEntry: mocks.localEntry,
	pathExists: async (filePath: string) => {
		if (!filePath.endsWith(".git")) return true;
		mocks.controller.abort();
		return mocks.gitCheck(filePath);
	},
}));

import { createFindTool } from "../src/core/tools/find.ts";
import type * as pathUtils from "../src/core/tools/path-utils.ts";

describe("find abort before fd starts", () => {
	beforeEach(() => {
		mocks.controller = new AbortController();
		vi.clearAllMocks();
	});

	it.each([false, true])("stops at the first .git check on abort (found: %s)", async (found) => {
		mocks.gitCheck.mockReturnValueOnce(found);
		const find = createFindTool(tmpdir());
		await expect(find.execute("find", { pattern: "*.ts" }, mocks.controller.signal)).rejects.toThrow(
			"Operation aborted",
		);
		// The abort listener rejects immediately. Let any pending continuations finish.
		await setImmediate();
		expect(mocks.localEntry).not.toHaveBeenCalled();
		expect(mocks.gitCheck).toHaveBeenCalledExactlyOnceWith(join(tmpdir(), ".git"));
		expect(mocks.spawn).not.toHaveBeenCalled();
	});

	it("does not try a second spelling or start fd setup after an aborted local lookup", async () => {
		mocks.localEntry.mockImplementationOnce(async () => {
			mocks.controller.abort();
			throw Object.assign(new Error("missing"), { code: "ENOENT" });
		});
		const path = "meeting\u3000notes";
		const find = createFindTool(tmpdir());
		await expect(find.execute("find", { pattern: "*.ts", path }, mocks.controller.signal)).rejects.toThrow(
			"Operation aborted",
		);
		await setImmediate();
		expect(mocks.localEntry).toHaveBeenCalledExactlyOnceWith(join(tmpdir(), path), mocks.controller.signal);
		expect(mocks.ensureTool).not.toHaveBeenCalled();
		expect(mocks.gitCheck).not.toHaveBeenCalled();
		expect(mocks.spawn).not.toHaveBeenCalled();
	});
});
