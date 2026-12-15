import { Console } from "node:console";
import { write as writeFd } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { Writable } from "node:stream";
import { parseArgs } from "node:util";
import { APP_NAME } from "../../config.ts";
import { restoreStdout, takeOverStdout } from "../output-guard.ts";
import { SettingsManager } from "../settings-manager.ts";
import { startReadSubagentMcpServer } from "./readsubagent-mcp.ts";
import { RustSymbols } from "./rust-symbols.ts";

const USAGE = `Usage: ${APP_NAME} subagents-mcp --cwd <directory> [--implementation]`;

export async function runSubagentsMcpCommand(
	args: string[],
	options: { cwd: string; agentDir: string },
): Promise<number> {
	let cwd: string;
	let implementationRequested = false;
	try {
		const { values } = parseArgs({
			args,
			options: {
				cwd: { type: "string" },
				help: { type: "boolean", short: "h" },
				implementation: { type: "boolean" },
			},
		});
		implementationRequested = Boolean(values.implementation);
		if (values.help) {
			console.log(
				`${USAGE}\n\nServe readsubagent and optional implementationsubagent over local MCP stdio.\n\n  --implementation  Enable implementationsubagent when allowed by Pi settings.`,
			);
			return 0;
		}
		if (!values.cwd?.trim()) throw new Error("A workspace directory is required.");
		cwd = await realpath(resolve(options.cwd, values.cwd));
		if (!(await stat(cwd)).isDirectory()) throw new Error("The workspace must be a directory.");
	} catch (error) {
		console.error(`${error instanceof Error ? error.message : String(error)}\n${USAGE}`);
		return 1;
	}

	// The SDK writes only to this pinned protocol stream. Redirect ordinary logs to stderr.
	const processStdout = process.stdout;
	const previousConsole = globalThis.console;
	const write = processStdout.write.bind(processStdout);
	const protocolOutput = new Writable({
		write(chunk: Buffer, encoding, callback) {
			// Node's Windows stdio pipe writes block the event loop. Use async fd I/O so EOF and
			// the drain deadline can still be observed while a host stops reading its pipe.
			if (process.platform !== "win32") {
				write(chunk, encoding, callback);
				return;
			}
			let offset = 0;
			function writeRemaining() {
				writeFd(1, chunk, offset, chunk.length - offset, null, (error, bytesWritten) => {
					if (error) return callback(error);
					if (bytesWritten === 0 && offset < chunk.length)
						return callback(new Error("MCP stdout did not accept data."));
					offset += bytesWritten;
					if (offset < chunk.length) writeRemaining();
					else callback();
				});
			}
			writeRemaining();
		},
	});
	const onOutputError = (error: Error) => protocolOutput.destroy(error);
	const shutdown = new AbortController();
	const onSignal = () => shutdown.abort();
	const rustSymbols = new RustSymbols(cwd, options.agentDir, () => false);
	takeOverStdout();
	// Bun's default console can write directly to the terminal without going through stdout.write.
	globalThis.console = new Console({ stdout: process.stderr, stderr: process.stderr });
	processStdout.on("error", onOutputError);
	process.on("SIGINT", onSignal);
	process.on("SIGTERM", onSignal);
	try {
		const settings = SettingsManager.create(cwd, options.agentDir, { projectTrusted: false });
		const settingsError = settings.drainErrors()[0];
		if (settingsError) {
			console.error(`Could not load ${APP_NAME} settings for subagents-mcp.`);
			return 1;
		}
		const blockImages = settings.getBlockImages();
		const server = await startReadSubagentMcpServer({
			enabled: settings.getUseReadSubagent(),
			implementationRequested,
			implementationEnabled: implementationRequested && settings.getUseImplementationSubagent(),
			environment: {
				agentDir: options.agentDir,
				allowImplementationDebugging:
					settings.getUseDebuggerSubagent() && settings.getAllowImplementationDebugging(),
				allowReadSubagent: false,
				blockImages,
				blockToolImages: blockImages,
				cwd,
				persist: true,
				rustSymbols,
			},
			stdin: process.stdin,
			stdout: protocolOutput,
			shutdownSignal: shutdown.signal,
		});
		const exit = await server.closed;
		if (exit.status === "clean") return 0;
		console.error(`${APP_NAME} subagents-mcp stopped: ${exit.reason}.`);
		if (exit.reason === "drain-timeout") {
			// On Windows, normal Node exit can wait indefinitely for a blocked native pipe write.
			if (process.platform === "win32") process.kill(process.pid, "SIGKILL");
			process.exit(1);
		}
		return 1;
	} finally {
		process.off("SIGINT", onSignal);
		process.off("SIGTERM", onSignal);
		processStdout.off("error", onOutputError);
		rustSymbols.dispose();
		globalThis.console = previousConsole;
		restoreStdout();
	}
}
