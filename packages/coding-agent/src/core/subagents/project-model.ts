import { randomUUID } from "node:crypto";
import {
	closeSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	realpathSync,
	renameSync,
	rmSync,
	type Stats,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type { SubagentProfileName } from "./names.ts";

const MAX_PROJECT_SUBAGENT_MODEL_BYTES = 16 * 1024;

export type ProjectSubagentModel = {
	provider: string;
	model: string;
};

/** Read one project-local role model. Missing data is undefined; malformed or redirected data is an error. */
export function readProjectSubagentModel(cwd: string, name: SubagentProfileName): ProjectSubagentModel | undefined {
	const { configDirectory, rolesDirectory, modelFile } = projectSubagentPaths(cwd, name);
	if (!validateDirectory(configDirectory, modelFile)) return undefined;
	if (!validateDirectory(rolesDirectory, modelFile)) return undefined;

	const state = lstatIfPresent(modelFile);
	if (!state) return undefined;
	if (state.isSymbolicLink())
		throw invalidModelFile(modelFile, "the role file must not redirect through a symbolic link");
	if (!state.isFile()) throw invalidModelFile(modelFile, "the role path must be a regular file");

	const bytes = readBoundedModelFile(modelFile);
	if (bytes.length > MAX_PROJECT_SUBAGENT_MODEL_BYTES)
		throw invalidModelFile(modelFile, `the file exceeds ${MAX_PROJECT_SUBAGENT_MODEL_BYTES} bytes`);

	let value: unknown;
	try {
		value = JSON.parse(bytes.toString("utf8"));
	} catch (error) {
		throw invalidModelFile(modelFile, `invalid JSON: ${errorMessage(error)}`);
	}
	return validateModel(modelFile, value);
}

/** Atomically save one project-local role model, or remove only that role when selection is omitted. */
export function writeProjectSubagentModel(
	cwd: string,
	name: SubagentProfileName,
	selection?: ProjectSubagentModel,
): void {
	const { configDirectory, rolesDirectory, modelFile } = projectSubagentPaths(cwd, name);
	if (selection === undefined) {
		removeProjectSubagentModel(configDirectory, rolesDirectory, modelFile);
		return;
	}

	const model = validateModel(modelFile, selection);
	const serialized = `${JSON.stringify(model, null, 2)}\n`;
	if (Buffer.byteLength(serialized, "utf8") > MAX_PROJECT_SUBAGENT_MODEL_BYTES)
		throw invalidModelFile(modelFile, `the serialized file exceeds ${MAX_PROJECT_SUBAGENT_MODEL_BYTES} bytes`);

	ensureDirectory(configDirectory, modelFile);
	ensureDirectory(rolesDirectory, modelFile);
	const existing = lstatIfPresent(modelFile);
	if (existing?.isSymbolicLink())
		throw invalidModelFile(modelFile, "the role file must not redirect through a symbolic link");
	if (existing && !existing.isFile()) throw invalidModelFile(modelFile, "the role path must be a regular file");

	const temporaryFile = join(rolesDirectory, `.${name}.${process.pid}.${randomUUID()}.tmp`);
	let descriptor: number | undefined;
	try {
		descriptor = openSync(temporaryFile, "wx", 0o600);
		writeFileSync(descriptor, serialized, "utf8");
		closeSync(descriptor);
		descriptor = undefined;
		renameSync(temporaryFile, modelFile);
	} catch (error) {
		if (descriptor !== undefined) {
			try {
				closeSync(descriptor);
			} catch {
				// Preserve the original write failure.
			}
		}
		rmSync(temporaryFile, { force: true });
		throw error;
	}
}

function readBoundedModelFile(modelFile: string): Buffer {
	let descriptor: number;
	try {
		descriptor = openSync(modelFile, "r");
	} catch (error) {
		throw invalidModelFile(modelFile, `the file could not be read: ${errorMessage(error)}`);
	}

	try {
		let state: Stats;
		try {
			state = fstatSync(descriptor);
		} catch (error) {
			throw invalidModelFile(modelFile, `the opened file could not be inspected: ${errorMessage(error)}`);
		}
		if (!state.isFile()) throw invalidModelFile(modelFile, "the opened role path must be a regular file");

		const bytes = Buffer.allocUnsafe(MAX_PROJECT_SUBAGENT_MODEL_BYTES + 1);
		let length = 0;
		while (length < bytes.length) {
			let count: number;
			try {
				count = readSync(descriptor, bytes, length, bytes.length - length, null);
			} catch (error) {
				throw invalidModelFile(modelFile, `the file could not be read: ${errorMessage(error)}`);
			}
			if (count === 0) break;
			length += count;
		}
		return bytes.subarray(0, length);
	} finally {
		closeSync(descriptor);
	}
}

/** Pin the checkout and role target across a settings picker without creating either directory. */
export function projectSubagentModelRevision(cwd: string, name: SubagentProfileName): string {
	const { root, configDirectory, rolesDirectory, modelFile } = projectSubagentPaths(cwd, name);
	const stamp = (path: string) => {
		const state = lstatSync(path, { bigint: true, throwIfNoEntry: false });
		if (!state) return undefined;
		const identity = `${state.dev}:${state.ino}:${state.birthtimeNs}`;
		// Directory timestamps can change for unrelated edits within the same checkout.
		return state.isDirectory() ? identity : `${identity}:${state.size}:${state.ctimeNs}:${state.mtimeNs}`;
	};
	const revision = [root, stamp(root), stamp(join(root, ".git"))];
	if (validateDirectory(configDirectory, modelFile)) {
		revision.push(stamp(configDirectory));
		if (validateDirectory(rolesDirectory, modelFile)) revision.push(stamp(rolesDirectory), stamp(modelFile));
	}
	return JSON.stringify(revision);
}

function projectSubagentPaths(
	cwd: string,
	name: SubagentProfileName,
): {
	root: string;
	configDirectory: string;
	rolesDirectory: string;
	modelFile: string;
} {
	const root = findProjectRoot(realpathSync(cwd));
	const configDirectory = join(root, ".zzpi");
	const rolesDirectory = join(configDirectory, "subagents");
	return { root, configDirectory, rolesDirectory, modelFile: join(rolesDirectory, `${name}.json`) };
}

export function findProjectRoot(cwd: string): string {
	let current = cwd;
	while (true) {
		const marker = lstatIfPresent(join(current, ".git"));
		if (marker && (marker.isDirectory() || marker.isFile())) return current;
		const parent = dirname(current);
		if (parent === current) return cwd;
		current = parent;
	}
}

function removeProjectSubagentModel(configDirectory: string, rolesDirectory: string, modelFile: string): void {
	if (!validateDirectory(configDirectory, modelFile)) return;
	if (!validateDirectory(rolesDirectory, modelFile)) return;
	const state = lstatIfPresent(modelFile);
	if (!state) return;
	if (state.isSymbolicLink())
		throw invalidModelFile(modelFile, "the role file must not redirect through a symbolic link");
	if (!state.isFile()) throw invalidModelFile(modelFile, "the role path must be a regular file");
	unlinkSync(modelFile);
}

function ensureDirectory(path: string, modelFile: string): void {
	const state = lstatIfPresent(path);
	if (!state) {
		try {
			mkdirSync(path, { recursive: true });
		} catch (error) {
			throw invalidModelFile(
				modelFile,
				`could not create configuration directory "${path}": ${errorMessage(error)}`,
			);
		}
		validateCreatedDirectory(path, modelFile);
		return;
	}
	validateDirectoryState(path, state, modelFile);
}

function validateCreatedDirectory(path: string, modelFile: string): void {
	const state = lstatIfPresent(path);
	if (!state) throw invalidModelFile(modelFile, `configuration directory "${path}" disappeared`);
	validateDirectoryState(path, state, modelFile);
}

function validateDirectory(path: string, modelFile: string): boolean {
	const state = lstatIfPresent(path);
	if (!state) return false;
	validateDirectoryState(path, state, modelFile);
	return true;
}

function validateDirectoryState(path: string, state: Stats, modelFile: string): void {
	if (state.isSymbolicLink())
		throw invalidModelFile(modelFile, `configuration directory "${path}" must not redirect through a symbolic link`);
	if (!state.isDirectory()) throw invalidModelFile(modelFile, `configuration path "${path}" must be a directory`);
}

function validateModel(modelFile: string, value: unknown): ProjectSubagentModel {
	if (!value || typeof value !== "object" || Array.isArray(value))
		throw invalidModelFile(modelFile, "expected an object with only provider and model strings");
	const keys = Object.keys(value);
	if (keys.length !== 2 || !keys.includes("provider") || !keys.includes("model"))
		throw invalidModelFile(modelFile, "expected exactly the provider and model fields");
	const record = value as Record<string, unknown>;
	if (typeof record.provider !== "string" || !record.provider.trim())
		throw invalidModelFile(modelFile, "provider must be a nonblank string");
	if (typeof record.model !== "string" || !record.model.trim())
		throw invalidModelFile(modelFile, "model must be a nonblank string");
	return { provider: record.provider, model: record.model };
}

function lstatIfPresent(path: string): Stats | undefined {
	try {
		return lstatSync(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

function invalidModelFile(path: string, reason: string): Error {
	return new Error(`Invalid project subagent model file "${path}": ${reason}.`);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
