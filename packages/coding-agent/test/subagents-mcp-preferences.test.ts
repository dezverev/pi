import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";
import * as server from "../src/core/subagents/readsubagent-mcp.ts";
import { runSubagentsMcpCommand } from "../src/core/subagents/readsubagent-mcp-command.ts";

test.each([true, false])("MCP implementation honors debugger load setting %s", async (useDebuggerSubagent) => {
	const cwd = mkdtempSync(join(tmpdir(), "pi-mcp-preferences-"));
	onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
	writeFileSync(
		join(cwd, "settings.json"),
		JSON.stringify({ useDebuggerSubagent, allowImplementationDebugging: true }),
	);
	const start = vi.spyOn(server, "startReadSubagentMcpServer").mockResolvedValue({
		closed: Promise.resolve({ status: "clean" }),
		close: async () => ({ status: "clean" }),
	});
	onTestFinished(() => start.mockRestore());
	await expect(runSubagentsMcpCommand(["--cwd", ".", "--implementation"], { cwd, agentDir: cwd })).resolves.toBe(0);
	expect(start.mock.calls[0]?.[0]).toMatchObject({
		implementationEnabled: true,
		environment: { allowImplementationDebugging: useDebuggerSubagent },
	});
});
