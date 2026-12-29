import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { McpClient, StdioTransport } from "../src/index.ts";

const fixture = fileURLToPath(new URL("./fixtures/stdio-server.mjs", import.meta.url));
const stubborn = fileURLToPath(new URL("./fixtures/stubborn-server.mjs", import.meta.url));
const exitingParent = fileURLToPath(new URL("./fixtures/exiting-parent-server.mjs", import.meta.url));

// Hand both pipes to a helper outside the launcher's process group, then exit when stdin closes.
const escapingLauncher = `
	const { spawn } = require("node:child_process");
	const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		stdio: ["ignore", "inherit", "inherit"],
		detached: true,
	});
	console.error("helper " + helper.pid);
	helper.unref();
	process.stdin.resume();
	process.stdin.on("end", () => process.exit(0));
`;

// The helper has its own pipes. On Windows it must leave libuv's job object to survive the server.
const startHelper = `
	const { spawn } = require("node:child_process");
	const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
		stdio: "ignore",
		detached: process.platform === "win32",
	});
	console.error("helper " + helper.pid);
	helper.unref();
`;
const exitingWrapper = `${startHelper}\nsetTimeout(() => process.exit(0), 50);`;
const helperServer = `${startHelper}\nsetInterval(() => {}, 1000);`;
const exitingHost = `
	import { StdioTransport } from ${JSON.stringify(new URL("../src/transports/stdio.ts", import.meta.url).href)};
	const transport = new StdioTransport({
		command: process.execPath,
		args: ["-e", ${JSON.stringify(helperServer)}],
		onStderr: (chunk) => {
			const match = /helper (\\d+)/.exec(chunk);
			if (!match) return;
			console.log("helper " + match[1]);
			process.exit(0);
		},
	});
	await transport.start();
`;

function isAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function waitFor(condition: () => boolean, timeoutMs = 2_000): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (!condition()) {
		if (Date.now() > deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, 10));
	}
	return true;
}

describe("StdioTransport", () => {
	it("connects to a newline-delimited MCP server and captures stderr", async () => {
		const stderr: string[] = [];
		const transport = new StdioTransport({
			command: process.execPath,
			args: [fixture],
			onStderr: (chunk) => stderr.push(chunk),
		});
		const client = new McpClient({ name: "stdio-test", version: "1.0.0" });
		await client.connect(transport);
		expect(await client.listTools()).toEqual([{ name: "echo", inputSchema: { type: "object" } }]);
		expect(await client.callTool("echo", { text: "hello" })).toEqual({
			content: [{ type: "text", text: "hello" }],
		});
		expect(transport.pid).toBeTypeOf("number");
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(stderr.join("")).toContain("stdio fixture ready");
		expect(transport.stderr).toContain("stdio fixture ready");
		await client.close();
		expect(client.connectionState).toBe("closed");
	});

	it.skipIf(process.platform === "win32")(
		"kills a server that ignores shutdown, including its children",
		async () => {
			const transport = new StdioTransport({
				command: process.execPath,
				args: [stubborn],
				closeTimeoutMs: 100,
			});
			const client = new McpClient({ name: "stdio-test", version: "1.0.0" });
			await client.connect(transport);
			let grandchild: number | undefined;
			for (let i = 0; i < 100 && grandchild === undefined; i++) {
				const match = /grandchild (\d+)/.exec(transport.stderr);
				if (match) grandchild = Number(match[1]);
				else await new Promise((resolve) => setTimeout(resolve, 10));
			}
			expect(grandchild).toBeTypeOf("number");

			const startedAt = Date.now();
			await client.close();
			expect(Date.now() - startedAt).toBeLessThan(5_000);
			let alive = true;
			for (let i = 0; i < 100 && alive; i++) {
				try {
					process.kill(grandchild as number, 0);
					await new Promise((resolve) => setTimeout(resolve, 20));
				} catch {
					alive = false;
				}
			}
			expect(alive).toBe(false);
		},
		10_000,
	);

	it.skipIf(process.platform === "win32")(
		"kills children still holding the pipes after the server process exited",
		async () => {
			const transport = new StdioTransport({
				command: process.execPath,
				args: [exitingParent],
				closeTimeoutMs: 100,
			});
			let closeEvents = 0;
			transport.onClose(() => closeEvents++);
			await transport.start();
			const serverPid = transport.pid as number;
			let helper: number | undefined;
			await waitFor(() => {
				const match = /helper (\d+)/.exec(transport.stderr);
				if (match) helper = Number(match[1]);
				return helper !== undefined;
			});
			expect(helper).toBeTypeOf("number");
			expect(await waitFor(() => !isAlive(serverPid))).toBe(true);
			try {
				expect(isAlive(helper as number)).toBe(true);

				await transport.close();
				expect(await waitFor(() => !isAlive(helper as number))).toBe(true);
				expect(closeEvents).toBe(1);
			} finally {
				try {
					process.kill(helper as number, "SIGKILL");
				} catch {}
			}
		},
		10_000,
	);

	// #12749: the helper is outside every kill's reach (another process group; on Windows, the server already exited).
	it("finishes closing at the deadline when an unreachable helper keeps the pipes open", async () => {
		const transport = new StdioTransport({
			command: process.execPath,
			args: ["-e", escapingLauncher],
			closeTimeoutMs: 100,
		});
		let closeEvents = 0;
		transport.onClose(() => closeEvents++);
		await transport.start();
		let helper: number | undefined;
		await waitFor(() => {
			const match = /helper (\d+)/.exec(transport.stderr);
			if (match) helper = Number(match[1]);
			return helper !== undefined;
		});
		expect(helper).toBeTypeOf("number");
		try {
			const startedAt = Date.now();
			const closed = await Promise.race([
				transport.close().then(() => true),
				new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 3_000)),
			]);
			expect(closed).toBe(true);
			// The deadline: the stdin grace (capped at closeTimeoutMs) plus closeTimeoutMs.
			expect(Date.now() - startedAt).toBeGreaterThanOrEqual(200);
			expect(closeEvents).toBe(1);
			expect(isAlive(helper as number)).toBe(true);
		} finally {
			try {
				process.kill(helper as number, "SIGKILL");
			} catch {}
		}
	}, 10_000);

	// #12749: on Windows the host's exit used to leave what the server started running.
	it("kills the server's tree when the host exits without closing it", async () => {
		const output = execFileSync(process.execPath, ["--input-type=module", "-e", exitingHost], {
			encoding: "utf8",
			timeout: 10_000,
		});
		const helper = Number(/helper (\d+)/.exec(output)?.[1]);
		expect(helper).toBeGreaterThan(0);
		try {
			expect(await waitFor(() => !isAlive(helper))).toBe(true);
		} finally {
			try {
				process.kill(helper, "SIGKILL");
			} catch {}
		}
	}, 15_000);

	it.skipIf(process.platform === "win32")(
		"kills the children of a server that exited on its own, before any close",
		async () => {
			const transport = new StdioTransport({ command: process.execPath, args: ["-e", exitingWrapper] });
			let closed = false;
			transport.onClose(() => {
				closed = true;
			});
			await transport.start();
			let helper: number | undefined;
			await waitFor(() => {
				const match = /helper (\d+)/.exec(transport.stderr);
				if (match) helper = Number(match[1]);
				return helper !== undefined;
			});
			expect(helper).toBeTypeOf("number");
			try {
				expect(await waitFor(() => closed)).toBe(true);
				expect(await waitFor(() => !isAlive(helper as number))).toBe(true);
			} finally {
				try {
					process.kill(helper as number, "SIGKILL");
				} catch {}
			}
		},
		10_000,
	);
});
