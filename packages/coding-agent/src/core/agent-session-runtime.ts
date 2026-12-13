import { constants, copyFileSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { basename, join, parse } from "node:path";
import { pathsEqual, resolvePath } from "../utils/paths.ts";
import type { AgentSession } from "./agent-session.ts";
import type { AgentSessionRuntimeDiagnostic, AgentSessionServices } from "./agent-session-services.ts";
import type {
	ProjectTrustContext,
	ReplacedSessionContext,
	SessionShutdownEvent,
	SessionStartEvent,
} from "./extensions/index.ts";
import { emitSessionShutdownEvent } from "./extensions/runner.ts";
import type { CreateAgentSessionResult } from "./sdk.ts";
import { assertSessionCwdExists } from "./session-cwd.ts";
import { SessionManager } from "./session-manager.ts";

/**
 * Result returned by runtime creation.
 *
 * The caller gets the created session, its cwd-bound services, and all
 * diagnostics collected during setup.
 */
export interface CreateAgentSessionRuntimeResult extends CreateAgentSessionResult {
	services: AgentSessionServices;
	diagnostics: AgentSessionRuntimeDiagnostic[];
}

/**
 * Creates a full runtime for a target cwd and session manager.
 *
 * The factory closes over process-global fixed inputs, recreates cwd-bound
 * services for the effective cwd, resolves session options against those
 * services, and finally creates the AgentSession.
 */
export type CreateAgentSessionRuntimeFactory = (options: {
	subagentHost?: AgentSession["subagentHost"];
	cwd: string;
	agentDir: string;
	sessionManager: SessionManager;
	sessionStartEvent?: SessionStartEvent;
	projectTrustContext?: ProjectTrustContext;
}) => Promise<CreateAgentSessionRuntimeResult>;

/**
 * Thrown when /import references a JSONL file path that does not exist.
 */
export class SessionImportFileNotFoundError extends Error {
	readonly filePath: string;

	constructor(filePath: string) {
		super(`File not found: ${filePath}`);
		this.name = "SessionImportFileNotFoundError";
		this.filePath = filePath;
	}
}

function extractUserMessageText(content: string | Array<{ type: string; text?: string }>): string {
	if (typeof content === "string") {
		return content;
	}

	return content
		.filter((part): part is { type: "text"; text: string } => part.type === "text" && typeof part.text === "string")
		.map((part) => part.text)
		.join("");
}

/**
 * Owns the current AgentSession plus its cwd-bound services.
 *
 * Session replacement methods tear down the current runtime first, then create
 * and apply the next runtime. If creation fails, the error is propagated to the
 * caller. The caller is responsible for user-facing error handling.
 */
export class AgentSessionRuntime {
	private quit?: Promise<void>;
	private retiring?: Promise<void>;
	private pendingFactory?: Promise<CreateAgentSessionRuntimeResult | undefined>;
	private rebindSession?: (session: AgentSession) => Promise<void>;
	private beforeSessionInvalidate?: () => void;
	private _session: AgentSession;
	private _services: AgentSessionServices;
	private readonly factory: CreateAgentSessionRuntimeFactory;
	private _diagnostics: AgentSessionRuntimeDiagnostic[];
	private _modelFallbackMessage?: string;

	constructor(
		_session: AgentSession,
		_services: AgentSessionServices,
		createRuntime: CreateAgentSessionRuntimeFactory,
		_diagnostics: AgentSessionRuntimeDiagnostic[] = [],
		_modelFallbackMessage?: string,
	) {
		this._session = _session;
		this._services = _services;
		const { subagentHost } = _session;
		this.factory = (options) => createRuntime({ ...options, subagentHost });
		this._diagnostics = _diagnostics;
		this._modelFallbackMessage = _modelFallbackMessage;
	}

	get services(): AgentSessionServices {
		return this._services;
	}

	get session(): AgentSession {
		return this._session;
	}

	get cwd(): string {
		return this._services.cwd;
	}

	get diagnostics(): readonly AgentSessionRuntimeDiagnostic[] {
		return this._diagnostics;
	}

	get modelFallbackMessage(): string | undefined {
		return this._modelFallbackMessage;
	}

	setRebindSession(rebindSession?: (session: AgentSession) => Promise<void>): void {
		this.rebindSession = rebindSession;
	}

	/**
	 * Set a synchronous callback that runs after `session_shutdown` handlers finish
	 * but before the current session is invalidated.
	 *
	 * This is for host-owned UI teardown that must not yield to the event loop,
	 * such as detaching extension-provided TUI components before the old extension
	 * context becomes stale.
	 */
	setBeforeSessionInvalidate(beforeSessionInvalidate?: () => void): void {
		this.beforeSessionInvalidate = beforeSessionInvalidate;
	}

	private async emitBeforeSwitch(
		reason: "new" | "resume",
		targetSessionFile?: string,
	): Promise<{ cancelled: boolean }> {
		const runner = this.session.extensionRunner;
		if (!runner.hasHandlers("session_before_switch")) {
			return { cancelled: false };
		}

		const result = await runner.emit({
			type: "session_before_switch",
			reason,
			targetSessionFile,
		});
		return { cancelled: result?.cancel === true };
	}

	private async emitBeforeFork(
		entryId: string,
		options: { position: "before" | "at" },
	): Promise<{ cancelled: boolean }> {
		const runner = this.session.extensionRunner;
		if (!runner.hasHandlers("session_before_fork")) {
			return { cancelled: false };
		}

		const result = await runner.emit({
			type: "session_before_fork",
			entryId,
			...options,
		});
		return { cancelled: result?.cancel === true };
	}

	private branchCopy(manager: SessionManager, leaf: string | null, managed: boolean): string | undefined {
		// Persisted forks use a separate copy. In-memory forks reuse the manager only
		// after the outgoing session has drained and relinquished its lease.
		const lease = managed ? manager.acquireMovementLease() : undefined;
		try {
			const movement = lease ?? manager;
			if (leaf) return movement.createBranchedSession(leaf);
			movement.newSession({ parentSession: this.session.sessionFile });
			return undefined;
		} finally {
			lease?.release();
		}
	}

	private beginReplacement() {
		this.assertOpen();
		return this.session.beginOwnerTransition();
	}

	private assertOpen(): void {
		if (this.quit) throw new Error("Session runtime is shutting down.");
	}

	private teardownCurrent(reason: SessionShutdownEvent["reason"], targetSessionFile?: string): Promise<void> {
		if (this.retiring) return this.retiring;
		const done = Promise.withResolvers<void>();
		this.retiring = done.promise;
		void this.teardown(this, reason, targetSessionFile).then(done.resolve, done.reject);
		return done.promise;
	}

	private async teardown(
		owner: Pick<CreateAgentSessionRuntimeResult, "session" | "services">,
		reason: SessionShutdownEvent["reason"],
		targetSessionFile?: string,
	): Promise<void> {
		// Settle any active response first so the aborted turn (including tool
		// results) is persisted to the outgoing session before it is replaced.
		const { session, services } = owner;
		if (session.subagentTaskManager) await session.drainForShutdown();
		else await session.abort();
		try {
			await emitSessionShutdownEvent(session.extensionRunner, {
				type: "session_shutdown",
				reason,
				...(reason === "quit" ? {} : { targetSessionFile }),
			});
			if (session.subagentTaskManager) await session.settleShutdownCredentials();
			if (owner === this) this.beforeSessionInvalidate?.();
		} finally {
			await session.shutdown();
		}
		// A quit can join an outgoing replacement, including after the retirement
		// promise has resolved. Never release a runtime with pending credential writes.
		if (!session.subagentTaskManager) await services.modelRuntime.settleCredentialWrites();
	}

	private async createRuntime(
		options: Parameters<CreateAgentSessionRuntimeFactory>[0],
	): Promise<CreateAgentSessionRuntimeResult> {
		this.assertOpen();
		// Quit joins only factory acquisition, never a preflight gate or host callback.
		// Transfer an unpublished result to disposal if quit won the race.
		const acquired = Promise.withResolvers<CreateAgentSessionRuntimeResult | undefined>();
		this.pendingFactory = acquired.promise;
		try {
			const result = await this.factory(options);
			acquired.resolve(result);
			return result;
		} catch (error) {
			this.pendingFactory = undefined;
			acquired.resolve(undefined);
			throw error;
		}
	}

	private apply(result: CreateAgentSessionRuntimeResult): void {
		this.pendingFactory = undefined;
		this.assertOpen();
		this.retiring = undefined;
		this._session = result.session;
		this._services = result.services;
		this._diagnostics = result.diagnostics;
		this._modelFallbackMessage = result.modelFallbackMessage;
	}

	private async finishSessionReplacement(withSession?: (ctx: ReplacedSessionContext) => Promise<void>): Promise<void> {
		this.assertOpen();
		if (this.rebindSession) {
			await this.rebindSession(this.session);
			this.assertOpen();
		}
		if (withSession) {
			await withSession(this.session.createReplacedSessionContext());
		}
	}

	async switchSession(
		sessionPath: string,
		options?: {
			cwdOverride?: string;
			withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
			projectTrustContextFactory?: (cwd: string) => ProjectTrustContext;
		},
	): Promise<{ cancelled: boolean }> {
		const gate = this.beginReplacement();
		try {
			const beforeResult = await this.emitBeforeSwitch("resume", sessionPath);
			this.assertOpen();
			if (beforeResult.cancelled) {
				return beforeResult;
			}

			const previousSessionFile = this.session.sessionFile;
			if (gate) await gate.drain();
			this.assertOpen();
			const sessionManager = SessionManager.open(
				sessionPath,
				this.session.sessionManager.getCustomSessionDir(),
				options?.cwdOverride,
			);
			assertSessionCwdExists(sessionManager, this.cwd);
			await this.teardownCurrent("resume", sessionManager.getSessionFile());
			this.apply(
				await this.createRuntime({
					cwd: sessionManager.getCwd(),
					agentDir: this.services.agentDir,
					sessionManager,
					sessionStartEvent: { type: "session_start", reason: "resume", previousSessionFile },
					projectTrustContext: options?.projectTrustContextFactory?.(sessionManager.getCwd()),
				}),
			);
			await this.finishSessionReplacement(options?.withSession);
			return { cancelled: false };
		} finally {
			gate?.release();
		}
	}

	async newSession(options?: {
		parentSession?: string;
		setup?: (sessionManager: SessionManager) => Promise<void>;
		withSession?: (ctx: ReplacedSessionContext) => Promise<void>;
	}): Promise<{ cancelled: boolean }> {
		const gate = this.beginReplacement();
		try {
			const beforeResult = await this.emitBeforeSwitch("new");
			this.assertOpen();
			if (beforeResult.cancelled) {
				return beforeResult;
			}

			const previousSessionFile = this.session.sessionFile;
			const sessionDir = this.session.sessionManager.getCustomSessionDir();
			if (gate) await gate.drain();
			this.assertOpen();
			const sessionManager = this.session.sessionManager.isPersisted()
				? SessionManager.create(this.cwd, sessionDir)
				: SessionManager.inMemory(this.cwd);
			if (options?.parentSession) {
				sessionManager.newSession({ parentSession: options.parentSession });
			}

			await this.teardownCurrent("new", sessionManager.getSessionFile());
			this.apply(
				await this.createRuntime({
					cwd: this.cwd,
					agentDir: this.services.agentDir,
					sessionManager,
					sessionStartEvent: { type: "session_start", reason: "new", previousSessionFile },
				}),
			);
			if (options?.setup) {
				await options.setup(this.session.sessionManager);
				this.assertOpen();
				this.session.refreshContext();
			}
			await this.finishSessionReplacement(options?.withSession);
			return { cancelled: false };
		} finally {
			gate?.release();
		}
	}

	async fork(
		entryId: string,
		options?: { position?: "before" | "at"; withSession?: (ctx: ReplacedSessionContext) => Promise<void> },
	): Promise<{ cancelled: boolean; selectedText?: string }> {
		const gate = this.beginReplacement();
		try {
			const position = options?.position ?? "before";
			const beforeResult = await this.emitBeforeFork(entryId, { position });
			this.assertOpen();
			if (beforeResult.cancelled) {
				return { cancelled: true };
			}
			let targetLeafId: string | null;
			let selectedText: string | undefined;

			const selectedEntry = this.session.sessionManager.getEntry(entryId);
			if (!selectedEntry) {
				throw new Error("Invalid entry ID for forking");
			}

			if (position === "at") {
				targetLeafId = selectedEntry.id;
			} else {
				if (selectedEntry.type !== "message" || selectedEntry.message.role !== "user") {
					throw new Error("Invalid entry ID for forking");
				}
				targetLeafId = selectedEntry.parentId;
				selectedText = extractUserMessageText(selectedEntry.message.content);
			}

			const previousSessionFile = this.session.sessionFile;
			if (gate) await gate.drain();
			this.assertOpen();
			if (this.session.sessionManager.isPersisted()) {
				const currentSessionFile = this.session.sessionFile;
				if (!currentSessionFile) {
					throw new Error("Persisted session is missing a session file");
				}
				const sessionDir = this.session.sessionManager.getCustomSessionDir();
				if (!targetLeafId) {
					const sessionManager = SessionManager.create(this.cwd, sessionDir);
					this.branchCopy(sessionManager, null, !!gate);
					await this.teardownCurrent("fork", sessionManager.getSessionFile());
					this.apply(
						await this.createRuntime({
							cwd: this.cwd,
							agentDir: this.services.agentDir,
							sessionManager,
							sessionStartEvent: { type: "session_start", reason: "fork", previousSessionFile },
						}),
					);
					await this.finishSessionReplacement(options?.withSession);
					return { cancelled: false, selectedText };
				}

				if (!existsSync(currentSessionFile)) {
					throw new Error("This session has not been saved yet. Send a message before cloning or forking it.");
				}
				// Keep the cwd the session runs in; it differs from the header's after "continue in current cwd".
				const sessionManager = SessionManager.open(currentSessionFile, sessionDir, this.cwd);
				const forkedSessionPath = this.branchCopy(sessionManager, targetLeafId, !!gate);
				if (!forkedSessionPath) {
					throw new Error("Failed to create forked session");
				}
				await this.teardownCurrent("fork", sessionManager.getSessionFile());
				this.apply(
					await this.createRuntime({
						cwd: sessionManager.getCwd(),
						agentDir: this.services.agentDir,
						sessionManager,
						sessionStartEvent: { type: "session_start", reason: "fork", previousSessionFile },
					}),
				);
				await this.finishSessionReplacement(options?.withSession);
				return { cancelled: false, selectedText };
			}

			const sessionManager = this.session.sessionManager;
			await this.teardownCurrent("fork", sessionManager.getSessionFile());
			this.assertOpen();
			this.branchCopy(sessionManager, targetLeafId, !!gate);
			this.apply(
				await this.createRuntime({
					cwd: this.cwd,
					agentDir: this.services.agentDir,
					sessionManager,
					sessionStartEvent: { type: "session_start", reason: "fork", previousSessionFile },
				}),
			);
			await this.finishSessionReplacement(options?.withSession);
			return { cancelled: false, selectedText };
		} finally {
			gate?.release();
		}
	}

	/**
	 * Import a session JSONL file and switch runtime state to the imported session.
	 *
	 * @returns `{ cancelled: true }` when cancelled by `session_before_switch`, otherwise `{ cancelled: false }`.
	 * @throws {SessionImportFileNotFoundError} When the input path does not exist.
	 * @throws {MissingSessionCwdError} When the imported session cwd cannot be resolved and no override is provided.
	 */
	async importFromJsonl(inputPath: string, cwdOverride?: string): Promise<{ cancelled: boolean }> {
		const gate = this.beginReplacement();
		try {
			const resolvedPath = resolvePath(inputPath);
			if (!existsSync(resolvedPath)) {
				throw new SessionImportFileNotFoundError(resolvedPath);
			}

			const sessionDir = this.session.sessionManager.getSessionDir();

			let destinationPath = join(sessionDir, basename(resolvedPath));
			const sourceAlreadyStored = pathsEqual(destinationPath, resolvedPath);
			if (!sourceAlreadyStored) {
				const { name, ext } = parse(destinationPath);
				let suffix = 1;
				while (existsSync(destinationPath)) {
					destinationPath = join(sessionDir, `${name}-${suffix++}${ext}`);
				}
			}
			const beforeResult = await this.emitBeforeSwitch("resume", destinationPath);
			this.assertOpen();
			if (beforeResult.cancelled) {
				return beforeResult;
			}

			const previousSessionFile = this.session.sessionFile;
			if (gate) await gate.drain();
			this.assertOpen();
			if (!sourceAlreadyStored) {
				mkdirSync(sessionDir, { recursive: true });
				copyFileSync(resolvedPath, destinationPath, constants.COPYFILE_EXCL);
			}

			const sessionManager = SessionManager.open(
				destinationPath,
				this.session.sessionManager.getCustomSessionDir(),
				cwdOverride,
			);
			try {
				assertSessionCwdExists(sessionManager, this.cwd);
			} catch (error) {
				// The import did not happen; drop the copy so a retry with a cwd override or a fork leaves no stray file.
				if (!sourceAlreadyStored) rmSync(destinationPath, { force: true });
				throw error;
			}
			await this.teardownCurrent("resume", sessionManager.getSessionFile());
			this.apply(
				await this.createRuntime({
					cwd: sessionManager.getCwd(),
					agentDir: this.services.agentDir,
					sessionManager,
					sessionStartEvent: { type: "session_start", reason: "resume", previousSessionFile },
				}),
			);
			await this.finishSessionReplacement();
			return { cancelled: false };
		} finally {
			gate?.release();
		}
	}

	/**
	 * Dispose the session for process exit. Also waits for credential writes in progress: an OAuth
	 * refresh may already have spent the old single-use refresh token, so exiting before the new one
	 * is saved would lose the login (#11692).
	 */
	dispose(): Promise<void> {
		if (this.quit) return this.quit;
		const done = Promise.withResolvers<void>();
		this.quit = done.promise;
		const shutdown = this.pendingFactory
			? this.pendingFactory.then((result) => result && this.teardown(result, "quit"))
			: this.teardownCurrent("quit");
		void shutdown.then(done.resolve, done.reject);
		return done.promise;
	}
}

/**
 * Create the initial runtime from a runtime factory and initial session target.
 *
 * The same factory is stored on the returned AgentSessionRuntime and reused for
 * later /new, /resume, /fork, and import flows.
 */
export async function createAgentSessionRuntime(
	createRuntime: CreateAgentSessionRuntimeFactory,
	options: {
		cwd: string;
		agentDir: string;
		sessionManager: SessionManager;
		sessionStartEvent?: SessionStartEvent;
		subagentHost?: AgentSession["subagentHost"];
	},
): Promise<AgentSessionRuntime> {
	assertSessionCwdExists(options.sessionManager, options.cwd);
	const result = await createRuntime(options);
	return new AgentSessionRuntime(
		result.session,
		result.services,
		createRuntime,
		result.diagnostics,
		result.modelFallbackMessage,
	);
}

export {
	type AgentSessionRuntimeDiagnostic,
	type AgentSessionServices,
	type CreateAgentSessionFromServicesOptions,
	type CreateAgentSessionServicesOptions,
	createAgentSessionFromServices,
	createAgentSessionServices,
} from "./agent-session-services.ts";
