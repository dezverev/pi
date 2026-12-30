import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { hydrateModelCatalog } from "../packages/ai/scripts/hydrate-model-catalog.ts";

export function snapshotPath(root, slot) {
	if (slot !== "base" && slot !== "openai") throw new Error(`Unknown model catalog slot: ${slot}`);
	return join(root, "packages/ai/catalog/snapshots", `${slot}.json`);
}

function isRecord(value) {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

// pi.dev hashes the original compact catalog, including its final LF, not the reviewable envelope.
function verifiedBytes(revision, models, original) {
	if (!isRecord(models)) throw new Error("Expected a model catalog object");
	const bytes = Buffer.from(`${JSON.stringify(models)}\n`);
	if (original && !bytes.equals(original)) throw new Error("Model catalog does not round-trip to its original bytes");
	if (revision !== `sha256-${createHash("sha256").update(bytes).digest("hex")}`) {
		throw new Error("Model catalog revision does not match its content");
	}
	return bytes;
}

function renderSnapshot(revision, models) {
	const providers = Object.entries(models).map(([provider, entries]) => {
		if (!Array.isArray(entries) || !entries.every(isRecord)) {
			throw new Error(`Expected a list of model records for ${provider}`);
		}
		const records = entries.map((entry) => `      ${JSON.stringify(entry)}`).join(",\n");
		return `    ${JSON.stringify(provider)}: [\n${records}\n    ]`;
	});
	return `{\n  "revision": "${revision}",\n  "models": {\n${providers.join(",\n")}\n  }\n}\n`;
}

export function formatSnapshot(revision, bytes) {
	const source = Buffer.from(bytes);
	const models = JSON.parse(source.toString("utf8"));
	verifiedBytes(revision, models, source);
	return renderSnapshot(revision, models);
}

export function readSnapshot(root, slot) {
	const path = snapshotPath(root, slot);
	const source = readFileSync(path);
	try {
		const { revision, models } = JSON.parse(source.toString("utf8"));
		const bytes = verifiedBytes(revision, models);
		// Also reject duplicate keys and other edits that disappear during JSON parsing.
		if (!source.equals(Buffer.from(renderSnapshot(revision, models)))) throw new Error("Non-canonical snapshot");
		return { revision, bytes };
	} catch (cause) {
		throw new Error(`Invalid model catalog snapshot ${path}: ${cause.message}`, { cause });
	}
}

/** Stage the same verified pair for offline hydration and prospective import validation. */
export function hydrateModelCatalogBytes(root, bytes, { openAiBytes, validateOnly }) {
	const directory = mkdtempSync(join(tmpdir(), "pi-model-catalog-pin-"));
	try {
		const catalogPath = join(directory, "models.all.json");
		const openAiCatalogPath = join(directory, "openai-models.all.json");
		writeFileSync(catalogPath, bytes);
		writeFileSync(openAiCatalogPath, openAiBytes);
		hydrateModelCatalog(join(root, "packages/ai"), catalogPath, { validateOnly, openAiCatalogPath });
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}

export function hydratePinnedModelCatalog(root) {
	const base = readSnapshot(root, "base");
	const openAi = readSnapshot(root, "openai");
	hydrateModelCatalogBytes(root, base.bytes, { openAiBytes: openAi.bytes });
	return `${base.revision} + OpenAI Responses from ${openAi.revision}`;
}
