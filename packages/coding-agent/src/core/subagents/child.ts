import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { type Api, type AssistantMessage, contentText, type ImageContent, type Model } from "@earendil-works/pi-ai";
import { builtInExtensions } from "../../extensions/index.ts";
import { loadMcpConfig } from "../../extensions/mcp/config.ts";
import { createMcpExtension } from "../../extensions/mcp/index.ts";
import { McpOAuthCredentialStore } from "../../extensions/mcp/oauth.ts";
import { createAgentSessionServices } from "../agent-session-services.ts";
import { FileAuthStorageBackend } from "../auth-storage.ts";
import { emitSessionShutdownEvent } from "../extensions/runner.ts";
import { ModelRuntime } from "../model-runtime.ts";
import { createAgentSession } from "../sdk.ts";
import { getDefaultSessionDir, SessionManager } from "../session-manager.ts";
import { SettingsManager } from "../settings-manager.ts";
import { SUBAGENT_NAMES, type SubagentName } from "./names.ts";

export interface ChildEnvironment {
	agentDir: string;
	cwd: string;
	model?: Model<Api>;
	persist: boolean;
	blockImages: boolean;
}

export type ChildResult = {
	model?: string;
	sessionFile?: string;
	toolCalls: { name: string; isError: boolean }[];
	isolated: boolean;
} & (
	| { status: "completed"; text: string }
	| { status: "failed" | "aborted" | "timeout" | "loop_detected"; text: string }
);

interface ChildTask {
	name: SubagentName;
	prompt: string;
	instructions: string;
	cwd?: string;
	images?: ImageContent[];
}

const ROLE_TOOLS: Record<SubagentName, readonly string[]> = {
	readsubagent: ["read", "grep", "find", "ls"],
	vettingagents: ["read", "bash", "grep", "find", "ls", "readsubagent"],
	"visual-critic": [],
};

export async function runChildAgent(
	task: ChildTask,
	environment: ChildEnvironment,
	parentSignal?: AbortSignal,
	onProgress?: (text: string) => void,
): Promise<ChildResult> {
	const timeout = AbortSignal.timeout((task.name === "visual-critic" ? 5 : 30) * 60_000);
	const signal = parentSignal ? AbortSignal.any([timeout, parentSignal]) : timeout;
	const toolCalls: ChildResult["toolCalls"] = [];
	try {
		signal.throwIfAborted();
		const cwd = resolve(environment.cwd, task.cwd ?? ".");
		if (!(await stat(cwd)).isDirectory()) throw new Error(`Not a directory: ${cwd}`);
		const agentDir = join(environment.agentDir, "subagents", task.name);
		const settingsManager = SettingsManager.create(cwd, agentDir, { projectTrusted: false });
		const modelRuntime = await ModelRuntime.create({
			authPath: profileFile(agentDir, environment.agentDir, "auth.json"),
			modelsPath: profileFile(agentDir, environment.agentDir, "models.json"),
			signal,
		});
		const services = await createAgentSessionServices({
			cwd,
			agentDir,
			modelRuntime,
			settingsManager,
			resourceLoaderOptions: {
				extensionFactories: builtInExtensions.map((extension) =>
					extension.name === "mcp"
						? {
								...extension,
								name: "mcp",
								factory: createMcpExtension({
									loadConfig: () => loadMcpConfig({ agentDir, cwd, projectTrusted: false }),
									credentials: new McpOAuthCredentialStore(
										new FileAuthStorageBackend(join(agentDir, "mcp-auth.json")),
										agentDir,
									),
									logPath: join(agentDir, "mcp.log"),
								}),
							}
						: extension,
				),
				noContextFiles: true,
				agentsFilesOverride: () => ({ agentsFiles: loadProfileContext(agentDir) }),
				systemPromptOverride: (configured) => configured ?? task.instructions,
			},
		});
		signal.throwIfAborted();
		const loadErrors = [
			...settingsManager.drainErrors().map(({ error }) => error.message),
			...services.diagnostics.filter(({ type }) => type === "error").map(({ message }) => message),
			...services.resourceLoader.getExtensions().errors.map(({ error }) => error),
			modelRuntime.getError(),
		].filter(Boolean);
		if (loadErrors.length) throw new Error(loadErrors.join("\n"));
		const model = selectModel(task.name, modelRuntime, settingsManager, environment.model);
		if (task.images && (environment.blockImages || settingsManager.getBlockImages())) {
			throw new Error("Images are blocked by Pi settings; no visual review was performed.");
		}

		const tools = settingsManager.getDefaultTools(ROLE_TOOLS[task.name]) ?? [...ROLE_TOOLS[task.name]];
		const excludeTools = SUBAGENT_NAMES.filter((name) => !(task.name === "vettingagents" && name === "readsubagent"));
		const sessionDir = settingsManager.getSessionDir();
		const sessionManager =
			environment.persist && task.name !== "visual-critic"
				? SessionManager.create(cwd, sessionDir ? resolve(cwd, sessionDir) : getDefaultSessionDir(cwd, agentDir))
				: SessionManager.inMemory(cwd);
		const { session } = await createAgentSession({
			...services,
			subagentAgentDir: environment.agentDir,
			sessionManager,
			model,
			tools,
			excludeTools,
		});
		const stop = () => {
			void session.abort();
		};
		signal.addEventListener("abort", stop, { once: true });
		let final: AssistantMessage | undefined;
		let interrupted: { status: "failed" | "loop_detected"; text: string } | undefined;
		const repeated = createLoopCheck();
		const unsubscribe = session.subscribe((event) => {
			if (event.type === "tool_execution_end") toolCalls.push({ name: event.toolName, isError: event.isError });
			if (event.type === "tool_execution_start") onProgress?.(`${task.name}: ${event.toolName}`);
			if (event.type === "message_end" && event.message.role === "assistant") {
				final = event.message;
				if (repeated(final)) {
					interrupted = {
						status: "loop_detected",
						text: "Child repeated the same tool-calling turn or two-turn cycle three times.",
					};
					stop();
				}
			}
			if (event.type === "message_end" && event.message.role === "user" && task.images) {
				const attached = Array.isArray(event.message.content)
					? event.message.content.filter((part) => part.type === "image").length
					: 0;
				if (attached !== task.images.length) {
					interrupted = {
						status: "failed",
						text: "Not all requested images could be attached. No visual review was performed.",
					};
					stop();
				}
			}
		});
		try {
			await session.bindExtensions({ mode: "print" });
			signal.throwIfAborted();
			const loader = services.resourceLoader;
			const isolated =
				tools.length === 0 &&
				session.getCallableToolNames().length === 0 &&
				loader.getAgentsFiles().agentsFiles.length === 0 &&
				loader.getExtensions().extensions.every((extension) => extension.path.startsWith("builtin:"));
			await session.prompt(task.prompt, { expandPromptTemplates: false, images: task.images });
			const details = {
				model: final ? `${final.provider}/${final.model}` : `${model.provider}/${model.id}`,
				sessionFile: session.sessionFile,
				toolCalls,
				isolated,
			};
			if (signal.aborted) return { ...details, ...abortResult(timeout) };
			if (interrupted) return { ...details, ...interrupted };
			const text = final ? contentText(final.content, "").trim() : "";
			if (final?.stopReason === "stop" && text) return { ...details, status: "completed", text };
			return {
				...details,
				status: "failed",
				text:
					final?.errorMessage ??
					`No complete report (stop: ${final?.stopReason ?? "none"}).${text ? `\n\nPartial output:\n${text}` : ""}`,
			};
		} finally {
			unsubscribe();
			signal.removeEventListener("abort", stop);
			await emitSessionShutdownEvent(session.extensionRunner, { type: "session_shutdown", reason: "quit" });
			session.dispose();
			await modelRuntime.settleCredentialWrites();
		}
	} catch (error) {
		return {
			toolCalls,
			isolated: false,
			...(signal.aborted
				? abortResult(timeout)
				: { status: "failed", text: error instanceof Error ? error.message : String(error) }),
		};
	}
}

function profileFile(agentDir: string, parentDir: string, file: string): string {
	const own = join(agentDir, file);
	return existsSync(own) ? own : join(parentDir, file);
}

function loadProfileContext(agentDir: string): { path: string; content: string }[] {
	const path = ["AGENTS.override.md", "AGENTS.md"].map((file) => join(agentDir, file)).find(existsSync);
	return path ? [{ path, content: readFileSync(path, "utf8") }] : [];
}

function selectModel(
	name: SubagentName,
	runtime: ModelRuntime,
	settings: SettingsManager,
	parent?: Model<Api>,
): Model<Api> {
	const provider = settings.getDefaultProvider();
	const id = settings.getDefaultModel();
	const available = runtime.getAvailableSnapshot();
	const isEligible = (model: Model<Api>) => name !== "visual-critic" || model.input.includes("image");
	const find = (provider: string, id: string) =>
		available.find((model) => model.provider === provider && model.id === id);
	const model =
		id || provider
			? available.find(
					(model) => (!provider || model.provider === provider) && (!id || model.id === id) && isEligible(model),
				)
			: [find("openai", "gpt-6.2-sol"), parent && find(parent.provider, parent.id)].find(
					(candidate) => candidate && isEligible(candidate),
				);
	if (!model)
		throw new Error(
			`${name}: no available ${name === "visual-critic" ? "vision-capable " : ""}model${id || provider ? ` matching ${[provider, id].filter(Boolean).join("/")}` : ""}. Set defaultProvider and defaultModel in the role's settings.json.`,
		);
	return model;
}

function abortResult(timeout: AbortSignal): { status: "timeout" | "aborted"; text: string } {
	return timeout.aborted
		? { status: "timeout", text: "Child deadline exceeded." }
		: { status: "aborted", text: "Child execution cancelled." };
}

function canonicalJson(value: unknown): string {
	return JSON.stringify(value, (_key, element: unknown) => {
		if (!element || typeof element !== "object" || Array.isArray(element)) return element;
		return Object.fromEntries(Object.entries(element).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
	});
}

function createLoopCheck(): (message: AssistantMessage) => boolean {
	const history: string[] = [];
	return (message) => {
		if (!message.content.some((block) => block.type === "toolCall")) {
			history.length = 0;
			return false;
		}
		const actions = message.content.map((block) =>
			block.type === "toolCall"
				? [block.type, block.name, block.arguments]
				: [block.type, (block.type === "text" ? block.text : block.thinking).trim().replace(/\s+/gu, " ")],
		);
		const signature = createHash("sha256").update(canonicalJson(actions)).digest("hex");
		history.push(signature);
		if (history.length > 6) history.shift();
		return (
			(history.length >= 3 && history.slice(-3).every((item) => item === signature)) ||
			(history.length === 6 && history.every((item, index) => item === history[index % 2]))
		);
	};
}
