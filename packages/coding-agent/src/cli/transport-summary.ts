import { createReadStream } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { isOpenAITransportCode } from "@earendil-works/pi-ai/api/openai-responses-transport";
import { APP_NAME, ENV_SESSION_DIR, expandTildePath, getSessionsDir, getSettingsPath } from "../config.ts";
import { stripBom } from "../utils/text.ts";
import { parseArgs } from "./args.ts";

const noSamples = "No samples. Enable recording with PI_OPENAI_TRANSPORT_DIAGNOSTICS=1.";
const sizes = ["<256 KiB", "256 KiB to <1 MiB", "1 MiB to <4 MiB", ">=4 MiB", "unknown"];

interface Group {
	attempts: number;
	failures: number;
	aborts: number;
	codes: Map<string, number>;
}

function object(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function sizeIndex(bytes: unknown): number {
	if (!count(bytes)) return 4;
	if (bytes < 256 * 1024) return 0;
	if (bytes < 1024 * 1024) return 1;
	if (bytes < 4 * 1024 * 1024) return 2;
	return 3;
}

function rate(n: number, attempts: number): string {
	if (!attempts) return "n/a";
	const percent = (100 * n) / attempts;
	if (n && percent < 0.01) return "<0.01%";
	return `${percent.toFixed(n && percent < 0.1 ? 2 : 1)}%`;
}

// Read only the global file, without taking settings locks or consulting the project.
async function globalSessionDir(): Promise<string | undefined> {
	let content: string;
	try {
		content = await readFile(getSettingsPath(), "utf8");
	} catch (error) {
		if (object(error) && error.code === "ENOENT") return undefined;
		throw error;
	}
	const settings: unknown = JSON.parse(stripBom(content));
	if (!object(settings)) throw new Error("Invalid global settings");
	if (settings.sessionDir === undefined) return undefined;
	if (typeof settings.sessionDir !== "string" || !settings.sessionDir.trim()) throw new Error("Invalid sessionDir");
	return settings.sessionDir;
}

export function isTransportSummaryCommand(argv: string[]): boolean {
	if (argv[0] === "transport-summary") return true;
	// Reject misplaced commands instead of sending stdin to a model. Preserve option values and literal prompts after --.
	if (!argv[0]?.startsWith("-") || !argv.includes("transport-summary")) return false;
	const end = argv.indexOf("--");
	return parseArgs(end < 0 ? argv : argv.slice(0, end)).messages[0] === "transport-summary";
}

export async function runTransportSummary([command, ...args]: string[]): Promise<number> {
	const usage = `Usage: ${APP_NAME} transport-summary [--session-dir <dir>]`;
	if (command !== "transport-summary") {
		console.error(usage);
		return 1;
	}
	if (args.length === 1 && (args[0] === "-h" || args[0] === "--help")) {
		console.log(`${usage}\nSummarize OpenAI transport diagnostics from local sessions. No data is sent.`);
		return 0;
	}
	if (
		args.length &&
		(args.length !== 2 || args[0] !== "--session-dir" || !args[1].trim() || args[1].startsWith("-"))
	) {
		console.error(usage);
		return 1;
	}

	let directory: string | undefined;
	try {
		directory = args[1] || process.env[ENV_SESSION_DIR] || (await globalSessionDir());
	} catch {
		console.error("Error: Cannot read global settings. Specify --session-dir <dir>.");
		return 1;
	}
	try {
		console.log(await summarizeTransport(directory ? expandTildePath(directory) : getSessionsDir()));
		return 0;
	} catch (error) {
		if (!directory && object(error) && error.code === "ENOENT") {
			console.log(noSamples);
			return 0;
		}
		console.error("Error: Cannot read the session directory.");
		return 1;
	}
}

export async function summarizeTransport(directory: string): Promise<string> {
	const seen = new Set<string>();
	const groups = new Map<string, Map<number, Group>>();
	let unreadable = 0;

	function collect(entry: unknown): void {
		if (!object(entry) || entry.type !== "message" || typeof entry.id !== "string" || !entry.id) return;
		const message = entry.message;
		if (
			!object(message) ||
			message.role !== "assistant" ||
			message.provider !== "openai" ||
			message.api !== "openai-responses" ||
			!Array.isArray(message.diagnostics)
		) {
			return;
		}

		for (const diagnostic of message.diagnostics) {
			if (!object(diagnostic) || diagnostic.type !== "openai_transport" || !count(diagnostic.timestamp)) continue;
			const d = diagnostic.details;
			if (!object(d) || !count(d.attempt) || !d.attempt || !count(d.elapsedMs)) continue;
			const { runtime, runtimeVersion, outcome } = d;
			if (runtime !== "node" && runtime !== "bun" && runtime !== "other") continue;
			if (outcome !== "headers" && outcome !== "failed" && outcome !== "aborted") continue;
			if (outcome === "headers" && !count(d.status)) continue;

			const key = `${entry.id}:${diagnostic.timestamp}:${d.attempt}`;
			if (seen.has(key)) continue;
			seen.add(key);

			const version = typeof runtimeVersion === "string" && /^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(runtimeVersion);
			const label = version ? `${runtime} ${runtimeVersion}` : runtime;
			const buckets = groups.get(label) ?? new Map<number, Group>();
			groups.set(label, buckets);
			const size = sizeIndex(d.requestBytes);
			const group = buckets.get(size) ?? { attempts: 0, failures: 0, aborts: 0, codes: new Map<string, number>() };
			buckets.set(size, group);
			if (outcome === "aborted") {
				group.aborts++;
				continue;
			}
			group.attempts++;
			if (outcome === "failed") {
				group.failures++;
				const code = isOpenAITransportCode(d.code) ? d.code : "unknown";
				group.codes.set(code, (group.codes.get(code) ?? 0) + 1);
			}
		}
	}

	async function scan(dir: string, root: boolean): Promise<void> {
		for (const file of await readdir(dir, { withFileTypes: true })) {
			const path = join(dir, file.name);
			if (root && file.isDirectory()) {
				await scan(path, false).catch(() => {
					unreadable++;
				});
			} else if (file.isFile() && file.name.endsWith(".jsonl")) {
				const input = createReadStream(path, { encoding: "utf8" });
				try {
					const lines = createInterface({ input, crlfDelay: Infinity });
					for await (const line of lines) {
						if (!line.includes("openai_transport")) continue;
						let entry: unknown;
						try {
							entry = JSON.parse(line);
						} catch {
							continue;
						}
						collect(entry);
					}
				} catch {
					unreadable++;
				} finally {
					input.destroy();
				}
			}
		}
	}

	// A trailing slash would make lstat follow a symlink at the root.
	const root = resolve(directory);
	if (!(await lstat(root)).isDirectory()) throw new Error("Expected a session directory");
	await scan(root, true);
	const report = [
		"OpenAI transport rates use attempts = headers + failed (all HTTP statuses included, aborts excluded).",
	];
	if (!groups.size) report.push(noSamples);
	for (const runtime of [...groups.keys()].sort()) {
		const buckets = groups.get(runtime)!;
		for (const [index, size] of sizes.entries()) {
			const group = buckets.get(index);
			if (!group) continue;
			const { attempts, failures, aborts, codes } = group;
			report.push(
				`${runtime} | ${size} | attempts ${attempts} | failures ${failures} (${rate(failures, attempts)}) | aborts ${aborts}`,
			);
			for (const code of [...codes.keys()].sort()) {
				const n = codes.get(code)!;
				report.push(`  ${code}: ${n} (${rate(n, attempts)})`);
			}
		}
	}
	if (unreadable) report.push(`Warning: unreadable files or directories: ${unreadable}`);
	return report.join("\n");
}
