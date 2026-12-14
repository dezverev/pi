import { lstatSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

/** Trusted host claims only. Unconfined writers must claim the workspace. */
export interface TaskResources {
	readonly cargoGpu?: boolean;
	readonly writes?: "workspace" | readonly string[];
}

function output(cwd: string, path: string): string {
	// Resolving '..' lexically across a symlink could name a different output.
	for (const value of [cwd, path]) {
		if (!value.trim() || value.split(/[\\/]/).includes("..") || value.includes("\0") || !value.isWellFormed())
			throw new Error();
		if (sep === "/" && value.includes("\\")) throw new Error();
		if (sep === "\\") {
			const local = value.replace(/^[a-z]:[\\/]/i, "");
			if (/^[\\/]|:|[. ](?:[\\/]|$)/.test(local)) throw new Error();
		}
	}
	if (!isAbsolute(cwd)) throw new Error();
	let ancestor = resolve(cwd, path);
	const missing: string[] = [];
	while (!lstatSync(ancestor, { throwIfNoEntry: false })) {
		const parent = dirname(ancestor);
		if (parent === ancestor) throw new Error();
		missing.unshift(basename(ancestor));
		ancestor = parent;
	}
	// A dangling link, inaccessible ancestor or multiply linked file has no safe unique key.
	const real = realpathSync.native(ancestor);
	const info = statSync(real);
	if (!info.isDirectory() && (missing.length || !info.isFile() || info.nlink !== 1)) throw new Error();
	const canonical = join(real, ...missing)
		.normalize("NFD")
		.toLowerCase()
		.toUpperCase()
		.normalize("NFD");
	return canonical.endsWith(sep) ? canonical : canonical + sep;
}

export function claims(cwd: string, resources?: TaskResources): TaskResources {
	const { cargoGpu, writes } = resources ?? {};
	try {
		if (writes?.length === 0) throw new Error();
		return Object.freeze({
			cargoGpu,
			writes: writes && writes !== "workspace" ? Object.freeze(writes.map((path) => output(cwd, path))) : writes,
		});
	} catch {
		throw new Error("Invalid task output claim");
	}
}

export function conflicts(a: TaskResources, b: TaskResources): boolean {
	if (a.cargoGpu && b.cargoGpu) return true;
	const left = a.writes;
	const right = b.writes;
	if (!left || !right) return false;
	if (left === "workspace" || right === "workspace") return true;
	return left.some((x) => right.some((y) => x.startsWith(y) || y.startsWith(x)));
}
