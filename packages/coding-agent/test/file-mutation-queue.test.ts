import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createEditTool } from "../src/core/tools/edit.ts";
import { mutationGuard, withFileMutationQueue, withFileMutationQueues } from "../src/core/tools/file-mutation-queue.ts";
import { createWriteTool } from "../src/core/tools/write.ts";

function delay(ms: number): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
	let resolve!: () => void;
	const promise = new Promise<void>((promiseResolve) => {
		resolve = promiseResolve;
	});
	return { promise, resolve };
}

async function resolvesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
	return Promise.race([promise.then(() => true), delay(ms).then(() => false)]);
}

const tempDirs: string[] = [];

async function createTempDir(): Promise<string> {
	const dir = await mkdtemp(join(tmpdir(), "pi-file-mutation-queue-"));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	await Promise.all(tempDirs.splice(0, tempDirs.length).map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("withFileMutationQueue", () => {
	it("serializes operations for the same file", async () => {
		const order: string[] = [];
		const path = "/tmp/file-mutation-queue-same";

		const first = withFileMutationQueue(path, async () => {
			order.push("first:start");
			await delay(30);
			order.push("first:end");
		});
		const second = withFileMutationQueue(path, async () => {
			order.push("second:start");
			order.push("second:end");
		});

		await Promise.all([first, second]);
		expect(order).toEqual(["first:start", "first:end", "second:start", "second:end"]);
	});

	it("allows different files to proceed in parallel", async () => {
		const order: string[] = [];

		await Promise.all([
			withFileMutationQueue("/tmp/file-mutation-queue-a", async () => {
				order.push("a:start");
				await delay(30);
				order.push("a:end");
			}),
			withFileMutationQueue("/tmp/file-mutation-queue-b", async () => {
				order.push("b:start");
				await delay(30);
				order.push("b:end");
			}),
		]);

		expect(order.indexOf("a:start")).toBeLessThan(order.indexOf("a:end"));
		expect(order.indexOf("b:start")).toBeLessThan(order.indexOf("b:end"));
		expect(order.indexOf("b:start")).toBeLessThan(order.indexOf("a:end"));
	});

	it("uses the same queue for symlink aliases", async () => {
		const dir = await createTempDir();
		const targetPath = join(dir, "target.txt");
		const symlinkPath = join(dir, "alias.txt");
		await writeFile(targetPath, "hello\n", "utf8");
		await symlink(targetPath, symlinkPath);

		const order: string[] = [];
		await Promise.all([
			withFileMutationQueue(targetPath, async () => {
				order.push("target:start");
				await delay(30);
				order.push("target:end");
			}),
			withFileMutationQueue(symlinkPath, async () => {
				order.push("alias:start");
				order.push("alias:end");
			}),
		]);

		expect(order).toEqual(["target:start", "target:end", "alias:start", "alias:end"]);
	});

	describe("on Windows", () => {
		const originalPlatform = process.platform;
		const setPlatform = (platform: NodeJS.Platform) =>
			Object.defineProperty(process, "platform", { value: platform, configurable: true });

		afterEach(() => {
			setPlatform(originalPlatform);
		});

		it("uses the same queue for a missing file named in different casing", async () => {
			const dir = await createTempDir();
			setPlatform("win32");

			const order: string[] = [];
			await Promise.all([
				withFileMutationQueue(join(dir, "new.txt"), async () => {
					order.push("lower:start");
					await delay(30);
					order.push("lower:end");
				}),
				withFileMutationQueue(join(dir, "NEW.txt"), async () => {
					order.push("upper:start");
					order.push("upper:end");
				}),
			]);

			expect(order).toEqual(["lower:start", "lower:end", "upper:start", "upper:end"]);
		});
	});
});

describe("withFileMutationQueues", () => {
	it("orders mutations sharing any path, also after one fails, and runs disjoint ones at once", async () => {
		const dir = await createTempDir();
		const [a, b, c, d] = ["a", "b", "c", "d"].map((name) => join(dir, name));
		const held = createDeferred();
		const order: number[] = [];
		const first = withFileMutationQueues([a, b, a], async () => {
			order.push(1);
			await held.promise;
			throw new Error("first failed");
		});
		const second = withFileMutationQueues([c, b], async () => {
			order.push(2);
		});
		const third = withFileMutationQueues([a, c], async () => {
			order.push(3);
		});
		await withFileMutationQueues([d], async () => {
			order.push(4);
		});
		expect(order).toEqual([1, 4]);
		held.resolve();
		await expect(first).rejects.toThrow("first failed");
		await Promise.all([second, third]);
		expect(order).toEqual([1, 4, 2, 3]);
	});

	it("rejects a link loop as the written path but allows it as an unused alternative", async () => {
		const dir = await createTempDir();
		const valid = join(dir, "valid.txt");
		const loop = join(dir, "loop.txt");
		await writeFile(valid, "before");
		await symlink(loop, loop);

		const broken = withFileMutationQueues([loop, valid], async () => "unexpected");
		await expect(broken).rejects.toMatchObject({ code: "ELOOP" });
		await expect(withFileMutationQueues([valid, loop], () => readFile(valid, "utf8"))).resolves.toBe("before");
	});

	it("keeps the caller's live guard while a symlink alternative waits on a single-path mutation", async () => {
		const dir = await createTempDir();
		const target = join(dir, "target.txt");
		const alias = join(dir, "alias.txt");
		await writeFile(target, "before");
		await symlink(target, alias);
		const held = createDeferred();
		const first = withFileMutationQueue(target, () => held.promise);
		let revoked = false;
		const guard = () => {
			if (revoked) throw new Error("revoked");
		};
		const second = mutationGuard.run(guard, () =>
			withFileMutationQueues([join(dir, "other.txt"), alias], async () => mutationGuard.getStore()?.()),
		);

		await withFileMutationQueue(join(dir, "disjoint.txt"), async () => {
			revoked = true;
		});
		held.resolve();
		await first;
		await expect(second).rejects.toThrow("revoked");
	});
});

describe("built-in edit and write tools", () => {
	it("preserves both parallel edits on the same file", async () => {
		const dir = await createTempDir();
		const filePath = join(dir, "parallel-edit.txt");
		await writeFile(filePath, "alpha\nbeta\ngamma\n", "utf8");

		const editTool = createEditTool(dir, {
			operations: {
				access,
				readFile: async (path) => {
					const buffer = await readFile(path);
					await delay(30);
					return buffer;
				},
				writeFile: async (path, content) => {
					await delay(30);
					await writeFile(path, content, "utf8");
				},
			},
		});

		await Promise.all([
			editTool.execute("call-1", { path: filePath, edits: [{ oldText: "alpha", newText: "ALPHA" }] }),
			editTool.execute("call-2", { path: filePath, edits: [{ oldText: "beta", newText: "BETA" }] }),
		]);

		const content = await readFile(filePath, "utf8");
		expect(content).toBe("ALPHA\nBETA\ngamma\n");
	});

	it("shares the queue between edit and write", async () => {
		const dir = await createTempDir();
		const filePath = join(dir, "mixed.txt");
		await writeFile(filePath, "original\n", "utf8");

		const editTool = createEditTool(dir, {
			operations: {
				access,
				readFile: async (path) => {
					const buffer = await readFile(path);
					await delay(30);
					return buffer;
				},
				writeFile: async (path, content) => {
					await delay(30);
					await writeFile(path, content, "utf8");
				},
			},
		});
		const writeTool = createWriteTool(dir, {
			operations: {
				mkdir: async () => {},
				writeFile: async (path, content) => {
					await delay(10);
					await writeFile(path, content, "utf8");
				},
			},
		});

		const editPromise = editTool.execute("call-1", {
			path: filePath,
			edits: [{ oldText: "original", newText: "edited" }],
		});
		await delay(5);
		const writePromise = writeTool.execute("call-2", {
			path: filePath,
			content: "replacement\n",
		});

		await Promise.all([editPromise, writePromise]);

		const content = await readFile(filePath, "utf8");
		expect(content).toBe("replacement\n");
	});

	it.each([
		["a.txt", "a.txt"],
		["meeting\u3000notes.md", "meeting notes.md"],
	])("keeps an edit of %s ahead of a later write to %s", async (editPath, writePath) => {
		const dir = await createTempDir();
		await writeFile(join(dir, writePath), "before");
		const edit = createEditTool(dir).execute("call-1", {
			path: editPath,
			edits: [{ oldText: "before", newText: "after" }],
		});
		const write = createWriteTool(dir).execute("call-2", { path: writePath, content: "before replacement" });
		await Promise.all([edit, write]);
		expect(await readFile(join(dir, writePath), "utf8")).toBe("before replacement");
	});

	it("keeps a fallback reservation when a queued create makes a symlinked path resolvable", async () => {
		const dir = await createTempDir();
		await mkdir(join(dir, "real"));
		await symlink(join(dir, "real"), join(dir, "link"), "dir");
		const alias = join(dir, "link", "O’Brien");
		const target = join(dir, "real", "O’Brien");
		const create = createDeferred();
		const read = createDeferred();
		const finish = createDeferred();
		const first = withFileMutationQueue(alias, async () => {
			await create.promise;
			await writeFile(alias, "initial");
		});
		const edit = createEditTool(dir, {
			operations: {
				access,
				readFile: async (path) => {
					const data = await readFile(path);
					read.resolve();
					await finish.promise;
					return data;
				},
				writeFile,
			},
		}).execute("edit", { path: "link/O'Brien", edits: [{ oldText: "initial", newText: "edited" }] });
		// A disjoint registration proves the edit reserved its keys before the file existed.
		await withFileMutationQueue(join(dir, "other"), async () => create.resolve());
		await first;
		await read.promise;
		const last = createWriteTool(dir).execute("write", { path: target, content: "replacement" });
		try {
			expect(await resolvesWithin(last, 30)).toBe(false);
		} finally {
			finish.resolve();
			await Promise.all([edit, last]);
		}
		expect(await readFile(alias, "utf8")).toBe("replacement");
	});

	it("rejects an already cancelled edit before resolving queue keys", async () => {
		const dir = await createTempDir();
		const loop = join(dir, "loop");
		await symlink(loop, loop);
		const edit = createEditTool(dir).execute(
			"edit",
			{ path: loop, edits: [{ oldText: "a", newText: "b" }] },
			AbortSignal.abort(),
		);
		await expect(edit).rejects.toThrow("Operation aborted");
	});

	it("reserves both spellings during lookup but lets a disjoint write proceed", async () => {
		const dir = await createTempDir();
		const written = "meeting\u3000notes.md";
		const fallback = "meeting notes.md";
		await writeFile(join(dir, fallback), "before");
		const lookupStarted = createDeferred();
		const finishLookup = createDeferred();
		const edit = createEditTool(dir, {
			operations: {
				access: async (path) => {
					lookupStarted.resolve();
					await finishLookup.promise;
					await access(path);
				},
				readFile,
				writeFile,
			},
		}).execute("call-1", { path: written, edits: [{ oldText: "before", newText: "after" }] });
		await lookupStarted.promise;
		const write = createWriteTool(dir);
		const exactWrite = write.execute("call-2", { path: written, content: "new" });
		const fallbackWrite = write.execute("call-3", { path: fallback, content: "replacement" });
		try {
			await write.execute("call-4", { path: "other.md", content: "other" });
			await expect(access(join(dir, written))).rejects.toMatchObject({ code: "ENOENT" });
			expect(await readFile(join(dir, fallback), "utf8")).toBe("before");
		} finally {
			finishLookup.resolve();
			await Promise.all([edit, exactWrite, fallbackWrite]);
		}
		expect(await readFile(join(dir, written), "utf8")).toBe("new");
		expect(await readFile(join(dir, fallback), "utf8")).toBe("replacement");
	});

	it.each(["queue wait", "custom lookup"])("blocks a fallback edit revoked during the %s", async (when) => {
		const dir = await createTempDir();
		const written = "meeting\u3000notes.md";
		const target = join(dir, "meeting notes.md");
		await writeFile(target, "before");
		const held = createDeferred();
		const first = withFileMutationQueue(target, () => held.promise);
		const calls: string[] = [];
		let revoked = false;
		const guard = () => {
			calls.push("guard");
			if (revoked) throw new Error("revoked");
		};
		const tool = createEditTool(dir, {
			operations: {
				access: async (path) => {
					calls.push(path);
					await access(path);
					if (when === "custom lookup") revoked = true;
				},
				readFile: async (path) => {
					calls.push("read");
					return readFile(path);
				},
				writeFile,
			},
		});
		const edit = mutationGuard.run(guard, () =>
			tool.execute("call-1", { path: written, edits: [{ oldText: "before", newText: "after" }] }),
		);

		// This disjoint registration runs after the edit has reserved its place behind the held fallback.
		await withFileMutationQueue(join(dir, "other.md"), async () => {
			calls.push("waiting");
			if (when === "queue wait") revoked = true;
		});
		held.resolve();
		await first;
		await expect(edit).rejects.toThrow("revoked");
		expect(calls).toEqual(["waiting", join(dir, written), target, "read", "guard"]);
		expect(await readFile(target, "utf8")).toBe("before");
	});

	it("keeps write queue locked while an aborted write is still in flight", async () => {
		const dir = await createTempDir();
		const filePath = join(dir, "abort-write.txt");
		const firstWriteStarted = createDeferred();
		const finishFirstWrite = createDeferred();
		const secondWriteStarted = createDeferred();
		let firstWriteSettled = false;

		const writeTool = createWriteTool(dir, {
			operations: {
				mkdir: async () => {},
				writeFile: async (path, content) => {
					if (content === "first\n") {
						firstWriteStarted.resolve();
						await finishFirstWrite.promise;
						await writeFile(path, content, "utf8");
						firstWriteSettled = true;
						return;
					}

					if (content === "second\n") {
						expect(firstWriteSettled).toBe(true);
						secondWriteStarted.resolve();
					}
					await writeFile(path, content, "utf8");
				},
			},
		});

		const controller = new AbortController();
		const firstWrite = writeTool.execute("call-1", { path: filePath, content: "first\n" }, controller.signal);
		await firstWriteStarted.promise;
		controller.abort();

		const secondWrite = writeTool.execute("call-2", { path: filePath, content: "second\n" });
		expect(await resolvesWithin(secondWriteStarted.promise, 20)).toBe(false);

		finishFirstWrite.resolve();
		await expect(firstWrite).rejects.toThrow("Operation aborted");
		await secondWrite;

		const content = await readFile(filePath, "utf8");
		expect(content).toBe("second\n");
	});

	it("keeps edit queue locked while an aborted edit write is still in flight", async () => {
		const dir = await createTempDir();
		const filePath = join(dir, "abort-edit.txt");
		await writeFile(filePath, "alpha\nbeta\n", "utf8");
		const firstWriteStarted = createDeferred();
		const finishFirstWrite = createDeferred();
		const secondWriteStarted = createDeferred();
		let firstWriteSettled = false;

		const editTool = createEditTool(dir, {
			operations: {
				access,
				readFile,
				writeFile: async (path, content) => {
					if (content === "ALPHA\nbeta\n") {
						firstWriteStarted.resolve();
						await finishFirstWrite.promise;
						await writeFile(path, content, "utf8");
						firstWriteSettled = true;
						return;
					}

					if (content === "ALPHA\nBETA\n" || content === "alpha\nBETA\n") {
						expect(firstWriteSettled).toBe(true);
						secondWriteStarted.resolve();
					}
					await writeFile(path, content, "utf8");
				},
			},
		});

		const controller = new AbortController();
		const firstEdit = editTool.execute(
			"call-1",
			{ path: filePath, edits: [{ oldText: "alpha", newText: "ALPHA" }] },
			controller.signal,
		);
		await firstWriteStarted.promise;
		controller.abort();

		const secondEdit = editTool.execute("call-2", {
			path: filePath,
			edits: [{ oldText: "beta", newText: "BETA" }],
		});
		expect(await resolvesWithin(secondWriteStarted.promise, 20)).toBe(false);

		finishFirstWrite.resolve();
		await expect(firstEdit).rejects.toThrow("Operation aborted");
		await secondEdit;

		const content = await readFile(filePath, "utf8");
		expect(content).toBe("ALPHA\nBETA\n");
	});
});
