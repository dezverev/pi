// User-enabled per-checkout Rust navigation for readsubagent. Consent is stored outside the checkout.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { Type } from "typebox";
import { getPathComparisonKey, pathsEqual } from "../../utils/paths.ts";
import { defineTool } from "../extensions/types.ts";
import { startRustAnalyzer } from "./rust-analyzer.ts";

function checkout(cwd: string): string | undefined {
	if (!existsSync(cwd)) return undefined;
	let cargo: string | undefined;
	for (let dir = realpathSync(cwd); ; dir = dirname(dir)) {
		if (existsSync(join(dir, "Cargo.toml"))) cargo = dir;
		if (existsSync(join(dir, ".git"))) return cargo ?? dir;
		if (dirname(dir) === dir) return cargo;
	}
}

function inCheckout(root: string, directory: string): boolean {
	const found = checkout(directory);
	return found !== undefined && pathsEqual(root, found);
}

export class RustSymbols {
	private readonly cwd: string;
	private readonly approvals: string;
	private readonly trusted: () => boolean;
	private analyzer?: ReturnType<typeof startRustAnalyzer>;
	private closed = false;
	private serverRoot?: string;

	constructor(cwd: string, agentDir: string, trusted: () => boolean) {
		this.cwd = cwd;
		this.approvals = join(agentDir, "rust-symbols");
		this.trusted = trusted;
	}

	async command(action: string): Promise<string> {
		if (!["on", "off", "status"].includes(action)) throw new Error("Usage: /readsubagent rust [on|off|status]");
		const root = checkout(this.cwd);
		if (!root) throw new Error("No Git checkout or Cargo workspace found here.");
		const marker = this.marker(root);
		if (action === "off") {
			rmSync(marker, { force: true });
			this.analyzer?.dispose();
			this.analyzer = undefined;
		} else if (action === "on") {
			if (!this.trusted()) throw new Error("Trust the project before enabling Rust symbol lookup.");
			if (!existsSync(join(root, "Cargo.toml"))) throw new Error(`No Cargo.toml at the workspace root: ${root}`);
			const analyzer = this.server(root);
			try {
				await analyzer.ready;
				analyzer.signal.throwIfAborted();
				if (!this.trusted()) throw new Error("Project is no longer trusted.");
				mkdirSync(this.approvals, { recursive: true });
				writeFileSync(marker, `${root}\n`, { mode: 0o600 });
			} catch (error) {
				analyzer.dispose();
				throw error;
			}
		}
		return `Rust symbols: ${this.trusted() && existsSync(marker) ? "on" : "off"} (${root})`;
	}

	toolFor(cwd: string) {
		if (this.closed || !this.trusted() || !existsSync(this.approvals)) return undefined;
		const root = checkout(this.cwd);
		if (!root || !existsSync(this.marker(root)) || !existsSync(join(root, "Cargo.toml")) || !inCheckout(root, cwd))
			return undefined;
		return defineTool({
			name: "rust_symbol",
			label: "Rust symbol lookup",
			description: `Use rust-analyzer for a Rust symbol at a known source position. Input path is relative to the scout cwd. Result paths are relative to ${root}. Use read/grep to locate the position first.`,
			parameters: Type.Object({
				operation: Type.Union([
					Type.Literal("definition"),
					Type.Literal("references"),
					Type.Literal("implementation"),
				]),
				path: Type.String(),
				line: Type.Integer({ minimum: 1, description: "1-based source line" }),
				column: Type.Integer({ minimum: 1, description: "1-based UTF-16 column within the identifier" }),
			}),
			execute: async (_id, { operation, path, line, column }, signal) => {
				signal?.throwIfAborted();
				if (!this.trusted() || !existsSync(this.marker(root)))
					throw new Error("Rust symbol lookup is off for this workspace.");
				const file = realpathSync(resolve(cwd, path));
				if (extname(file) !== ".rs" || !inCheckout(root, dirname(file)))
					throw new Error("Choose a Rust source file in the enabled workspace.");
				const hits = await this.server(root).lookup(operation, file, line, column, signal);
				return {
					content: [
						{
							type: "text",
							text: hits.length
								? hits.slice(0, 200).join("\n") +
									(hits.length > 200 ? `\n… showing 200 of ${hits.length} locations.` : "")
								: "No locations returned by rust-analyzer.",
						},
					],
					details: { count: hits.length },
				};
			},
		});
	}

	private marker(root: string) {
		return join(this.approvals, createHash("sha256").update(getPathComparisonKey(root)).digest("hex"));
	}
	private server(root: string) {
		if (this.closed) throw new Error("Rust symbol session is closed.");
		if (this.serverRoot !== root) this.analyzer?.dispose();
		if (!this.analyzer || this.analyzer.signal.aborted) {
			this.analyzer = startRustAnalyzer(root);
			this.serverRoot = root;
		}
		return this.analyzer;
	}
	dispose() {
		this.closed = true;
		this.analyzer?.dispose();
	}
}
