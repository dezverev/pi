// A headless rust-analyzer LSP client shared by the scouts of one Pi session.
import { once } from "node:events";
import { relative, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	CancellationTokenSource,
	createProtocolConnection,
	DefinitionRequest,
	ImplementationRequest,
	InitializedNotification,
	InitializeRequest,
	ReferencesRequest,
} from "vscode-languageserver-protocol/node";
import { raceWithAbortSignal } from "../../utils/abort.ts";
import { spawnProcess } from "../../utils/child-process.ts";
import { killProcessTree } from "../../utils/shell.ts";

export type RustOperation = "definition" | "references" | "implementation";

interface RustAnalyzer {
	ready: Promise<void>;
	signal: AbortSignal;
	dispose(): void;
	lookup(
		operation: RustOperation,
		file: string,
		line: number,
		column: number,
		signal?: AbortSignal,
	): Promise<string[]>;
}

export function startRustAnalyzer(root: string): RustAnalyzer {
	const child = spawnProcess("rust-analyzer", [], {
		cwd: root,
		stdio: "pipe",
		windowsHide: true,
		detached: process.platform !== "win32",
	});
	// All three streams are pipes by construction.
	const connection = createProtocolConnection(child.stdout!, child.stdin!);
	const lifetime = new AbortController();
	let diagnostics = "";
	child.stderr!.setEncoding("utf8").on("data", (chunk: string) => {
		diagnostics = (diagnostics + chunk).slice(-2000);
	});
	const kill = () => {
		if (child.pid && child.exitCode === null && child.signalCode === null) killProcessTree(child.pid);
	};
	process.once("exit", kill);
	function stop(reason: Error) {
		if (lifetime.signal.aborted) return;
		lifetime.abort(reason);
		connection.dispose();
		kill();
		process.removeListener("exit", kill);
	}
	child.on("error", (error) =>
		stop(
			new Error(
				`Cannot start rust-analyzer: ${error.message}. Install rust-analyzer and make it available on PATH.`,
			),
		),
	);
	child.stdin!.on("error", stop);
	child.once("exit", (code) => stop(new Error(`rust-analyzer exited (${code}): ${diagnostics.trim()}`)));
	const uri = pathToFileURL(root).href;
	const indexed = Promise.withResolvers<void>();
	connection.onNotification(
		"experimental/serverStatus",
		(status: { quiescent: boolean; health: string; message?: string }) => {
			if (!status.quiescent) return;
			if (status.health === "error")
				stop(new Error(`rust-analyzer: ${status.message || "workspace failed to load"}`));
			else indexed.resolve();
		},
	);
	connection.listen();
	const ready = raceWithAbortSignal(
		(async () => {
			// Do not write an initialize frame to a missing executable's already-closed pipe.
			await once(child, "spawn", { signal: lifetime.signal });
			await connection.sendRequest(InitializeRequest.type, {
				processId: process.pid,
				rootUri: uri,
				workspaceFolders: [{ uri, name: "workspace" }],
				capabilities: { experimental: { serverStatusNotification: true } },
				initializationOptions: {
					cargo: { buildScripts: { enable: false } },
					procMacro: { enable: false },
					checkOnSave: false,
					files: { watcher: "server" },
				},
			});
			await connection.sendNotification(InitializedNotification.type, {});
			await raceWithAbortSignal(indexed.promise, lifetime.signal);
		})(),
		AbortSignal.any([lifetime.signal, AbortSignal.timeout(180_000)]),
	).catch((error) => {
		stop(error);
		throw error;
	});
	return {
		ready,
		signal: lifetime.signal,
		dispose: () => stop(new Error("Rust symbol lookup stopped.")),
		async lookup(operation: RustOperation, file: string, line: number, column: number, signal?: AbortSignal) {
			const deadline = AbortSignal.any([lifetime.signal, AbortSignal.timeout(180_000), ...(signal ? [signal] : [])]);
			await raceWithAbortSignal(ready, deadline);
			deadline.throwIfAborted();
			const cancel = new CancellationTokenSource();
			const onAbort = () => cancel.cancel();
			deadline.addEventListener("abort", onAbort, { once: true });
			const params = {
				textDocument: { uri: pathToFileURL(file).href },
				position: { line: line - 1, character: column - 1 },
			};
			try {
				const request =
					operation === "references"
						? connection.sendRequest(
								ReferencesRequest.type,
								{ ...params, context: { includeDeclaration: false } },
								cancel.token,
							)
						: operation === "definition"
							? connection.sendRequest(DefinitionRequest.type, params, cancel.token)
							: connection.sendRequest(ImplementationRequest.type, params, cancel.token);
				const result = await raceWithAbortSignal(request, deadline);
				const locations = result === null ? [] : Array.isArray(result) ? result : [result];
				return locations.map((loc) => {
					const target = "targetUri" in loc ? loc.targetUri : loc.uri;
					const start = "targetSelectionRange" in loc ? loc.targetSelectionRange.start : loc.range.start;
					return `${target.startsWith("file:") ? relative(root, fileURLToPath(target)).split(sep).join("/") : target}:${start.line + 1}:${start.character + 1}`;
				});
			} finally {
				deadline.removeEventListener("abort", onAbort);
				cancel.dispose();
			}
		},
	};
}
