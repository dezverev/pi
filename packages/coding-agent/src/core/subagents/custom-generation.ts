import fs, { type BigIntStats } from "node:fs";
import { join } from "node:path";
import type { SubagentExecutionSnapshot } from "../settings-manager.ts";
import { type CustomAgentCatalog, loadCustomAgentCatalog } from "./custom-catalog.ts";
import { type CustomAgentShortcuts, resolveCustomAgentShortcuts } from "./custom-shortcuts.ts";
import { findProjectRoot } from "./project-model.ts";

export type AuthorizeCustomAgentProject = (
	canonicalRoot: string,
) => { signal: AbortSignal; isTrusted: () => boolean; subscribe?: () => () => void } | undefined;

export interface CustomAgentGenerationOptions {
	readonly snapshot: SubagentExecutionSnapshot;
	readonly agentDir: string;
	readonly cwd: string;
	readonly reservedNames: Iterable<string>;
	readonly authorizeProject?: AuthorizeCustomAgentProject;
	readonly isProjectTrusted: () => boolean;
	readonly projectTrustSignal?: AbortSignal;
}

export interface CustomAgentGeneration extends CustomAgentCatalog {
	/** Already aborted if no project authority was acquired. */
	readonly projectSignal: AbortSignal;
	readonly hasShortcutClaims: boolean;
	claimsShortcut(name: string): boolean;
	shortcuts(occupied: Iterable<string>): CustomAgentShortcuts;
	list(): Pick<CustomAgentCatalog, "summaries" | "diagnostics">;
	dispose(): void;
}

function identity(stat: BigIntStats): string {
	return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
}

// Pin the checkout, not its contents. Ordinary edits inside the checkout must not invalidate a generation.
function boundary(cwd: string) {
	const canonical = fs.realpathSync.native(cwd);
	const root = findProjectRoot(canonical);
	const directory = fs.lstatSync(root, { bigint: true });
	if (!directory.isDirectory() || fs.realpathSync.native(root) !== root) return;
	const git = fs.lstatSync(join(root, ".git"), { bigint: true, throwIfNoEntry: false });
	if (git && !git.isDirectory() && !git.isFile()) return;
	const marker = git?.isFile() ? `${identity(git)}:${git.ctimeNs}` : git && identity(git);
	return { canonical, root, directory: identity(directory), marker };
}

export function authorize(cwd: string, request: AuthorizeCustomAgentProject, trusted: () => boolean) {
	try {
		if (!trusted()) return;
		const initial = boundary(cwd);
		if (!initial) return;
		const grant = request(initial.root);
		if (!grant) return;
		const { signal } = grant;
		return {
			root: initial.root,
			directory: initial.directory,
			signal,
			subscribe: grant.subscribe,
			current(): boolean {
				try {
					if (signal.aborted || !trusted() || grant.isTrusted() !== true || signal.aborted || !trusted())
						return false;
					const now = boundary(cwd);
					return (
						now?.canonical === initial.canonical &&
						now.root === initial.root &&
						now.directory === initial.directory &&
						now.marker === initial.marker
					);
				} catch {
					return false;
				}
			},
		};
	} catch {
		return;
	}
}

export function createCustomAgentGeneration(options: CustomAgentGenerationOptions): CustomAgentGeneration | undefined {
	const { snapshot, agentDir, cwd, authorizeProject, isProjectTrusted } = options;
	const scope = snapshot.tasks.customAgents;
	if (snapshot.mode !== "managed" || (scope !== "global" && scope !== "global-and-project")) return;

	const reservedNames = [...options.reservedNames];
	const { projectTrustSignal } = options;
	const trusted = () => isProjectTrusted() && !projectTrustSignal?.aborted;
	const project =
		scope === "global-and-project" && authorizeProject ? authorize(cwd, authorizeProject, trusted) : undefined;
	let projectRoot = project?.current() ? project.root : undefined;
	let catalog = loadCustomAgentCatalog({
		scope,
		agentDir,
		reservedNames,
		projectRoot,
		matchesProjectRoot(directory) {
			if (project && identity(directory) === project.directory && project.current()) return true;
			projectRoot = undefined;
			return false;
		},
	});
	// Remember names only. Withdrawal must neither forward a former shortcut to the parent
	// nor promote a surviving global role that originally had a duplicate claim.
	const claims = new Set<string>();
	const duplicates = new Set<string>();
	for (const { id } of catalog.summaries) {
		const name = catalog.lookup(id)?.definition.command;
		if (!name) continue;
		if (claims.has(name)) duplicates.add(name);
		claims.add(name);
	}
	const controller = new AbortController();
	const empty = Object.freeze([]);
	let disposed = false;
	let unsubscribe: (() => void) | undefined;

	function revoke(): void {
		if (controller.signal.aborted) return;
		unsubscribe?.();
		unsubscribe = undefined;
		project?.signal.removeEventListener("abort", revoke);
		projectTrustSignal?.removeEventListener("abort", revoke);
		const summaries = Object.freeze(catalog.summaries.filter(({ id }) => id.startsWith("global:")));
		const diagnostics = Object.freeze(catalog.diagnostics.filter((message) => message.startsWith("global:")));
		const entries = new Map(summaries.map(({ id }) => [id, catalog.lookup(id)]));
		catalog = { summaries, diagnostics, lookup: (id) => entries.get(id) };
		controller.abort();
	}

	function current(): CustomAgentCatalog | undefined {
		if (!controller.signal.aborted && !project?.current()) revoke();
		return disposed ? undefined : catalog;
	}

	if (project && projectRoot) {
		unsubscribe = project.subscribe?.();
		project.signal.addEventListener("abort", revoke, { once: true });
		projectTrustSignal?.addEventListener("abort", revoke, { once: true });
		current();
	} else {
		revoke();
	}
	return Object.freeze({
		hasShortcutClaims: claims.size > 0,
		claimsShortcut: (name: string) => !disposed && claims.has(name),
		shortcuts(occupied: Iterable<string>) {
			return resolveCustomAgentShortcuts(this, [...reservedNames, ...occupied], duplicates);
		},
		list() {
			const view = current();
			return { summaries: view?.summaries ?? empty, diagnostics: view?.diagnostics ?? empty };
		},
		get summaries() {
			return current()?.summaries ?? empty;
		},
		get diagnostics() {
			return current()?.diagnostics ?? empty;
		},
		lookup: (id: string) => current()?.lookup(id),
		get projectSignal() {
			current();
			return controller.signal;
		},
		dispose() {
			disposed = true;
			revoke();
		},
	});
}
