import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, parse, relative, resolve, sep } from "node:path";

export const IMPLEMENTATION_DOC_ROOT = "docs/artifacts/implementationdocs";
const LEDGER_DIR = "ledgers";

function isInside(root: string, candidate: string): boolean {
	const rel = relative(root, candidate);
	return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

async function canonical(path: string): Promise<string> {
	try {
		return await realpath(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) throw error;
		// A missing ledger is allowed, but a dangling symlink must not be treated as a creatable path.
		await lstat(path).then(
			() => {
				throw error;
			},
			(failure: NodeJS.ErrnoException) => {
				if (failure.code !== "ENOENT") throw failure;
			},
		);
		return join(await canonical(dirname(path)), parse(path).base);
	}
}

async function readArtifact(path: string, ledger: boolean): Promise<Buffer | undefined> {
	const label = ledger ? "implementation ledger" : "implementation document";
	const maxChars = ledger ? 250_000 : 500_000;
	try {
		const file = await stat(path);
		if (!file.isFile()) throw new Error(`${label} must be a regular file`);
		if (ledger && file.nlink !== 1) throw new Error("implementation ledger must not have hard links");
		if (file.size > maxChars * 4) throw new Error(`${label} exceeds ${maxChars} characters`);
		const content = await readFile(path);
		const text = content.toString("utf8");
		if (!ledger && !text.trim()) throw new Error(`${label} must not be empty`);
		if (text.length > maxChars) throw new Error(`${label} exceeds ${maxChars} characters`);
		return content;
	} catch (error) {
		if (ledger && (error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
		throw error;
	}
}

interface Artifact {
	path: string;
	absolute: string;
	read: () => Promise<Buffer | undefined>;
}

/** Derive the ledger from the canonical document path and recheck containment on every read. */
export async function resolveImplementationArtifacts(
	cwd: string,
	input: string,
): Promise<{
	document: Artifact;
	ledger: Artifact;
}> {
	const workspace = await realpath(cwd);
	const root = join(workspace, IMPLEMENTATION_DOC_ROOT);
	const ledgerRoot = join(root, LEDGER_DIR);
	const requested = resolve(workspace, input);
	if (
		isAbsolute(input) ||
		extname(requested).toLowerCase() !== ".md" ||
		!isInside(root, requested) ||
		isInside(ledgerRoot, requested)
	) {
		throw new Error(
			`implementation document must be a repo-relative Markdown file under ${IMPLEMENTATION_DOC_ROOT}, outside ${LEDGER_DIR}/`,
		);
	}
	// Do not let an artifact root redirect reads or writes to an unrelated directory, even inside the workspace.
	if (relative(root, await canonical(root)) || relative(ledgerRoot, await canonical(ledgerRoot))) {
		throw new Error("implementation artifact directories must not redirect outside their designated paths");
	}
	const absoluteDocument = await canonical(requested);
	if (
		!isInside(root, absoluteDocument) ||
		isInside(ledgerRoot, absoluteDocument) ||
		extname(absoluteDocument).toLowerCase() !== ".md"
	) {
		throw new Error("implementation document resolves outside the document directory or into the ledger directory");
	}
	const doc = parse(relative(root, absoluteDocument));
	const ledgerPath = join(ledgerRoot, doc.dir, `${doc.name}.ledger.md`);
	const absoluteLedger = await canonical(ledgerPath);
	if (!isInside(ledgerRoot, absoluteLedger) || !relative(ledgerRoot, absoluteLedger)) {
		throw new Error("implementation ledger resolves outside the ledger directory");
	}

	return {
		document: {
			path: `${IMPLEMENTATION_DOC_ROOT}/${join(doc.dir, doc.base).split(sep).join("/")}`,
			absolute: absoluteDocument,
			async read() {
				if (
					(await canonical(requested)) !== absoluteDocument ||
					(await canonical(absoluteDocument)) !== absoluteDocument
				) {
					throw new Error("implementation document path changed during the run");
				}
				return readArtifact(absoluteDocument, false);
			},
		},
		ledger: {
			path: relative(workspace, ledgerPath).split(sep).join("/"),
			absolute: absoluteLedger,
			async read() {
				if (
					(await canonical(ledgerPath)) !== absoluteLedger ||
					(await canonical(absoluteLedger)) !== absoluteLedger
				) {
					throw new Error("implementation ledger path changed during the run");
				}
				return readArtifact(absoluteLedger, true);
			},
		},
	};
}
