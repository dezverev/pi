#!/usr/bin/env node

import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
	OPENAI_LONG_CONTEXT_INPUT_THRESHOLD,
	OPENAI_MID_CONVO_EFFORT_MODEL_IDS,
} from "../catalog/families/openai.ts";
import {
	createModelDataManifest,
	groupProviderModelData,
	MODEL_DATA_MANIFEST_FILE,
	type ModelCatalogEntry,
	type ModelDataStructure,
	readModelDataProviderIds,
	validateModelDataDirectory,
} from "./model-data.ts";

type CatalogEntry = ModelCatalogEntry & Record<string, unknown>;

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCatalogEntry(value: unknown): value is CatalogEntry {
	return (
		isRecord(value) &&
		typeof value.type === "string" &&
		typeof value.id === "string" &&
		typeof value.api === "string" &&
		value.api.length > 0
	);
}

const RESPONSES_APIS = {
	openai: "openai-responses",
	azure: "azure-openai-responses",
	"openai-codex": "openai-codex-responses",
};

function mergeOpenAiResponses(catalog: Record<string, unknown>, input: unknown): void {
	if (!isRecord(input)) throw new Error("OpenAI model catalog must be an object");
	for (const [provider, api] of Object.entries(RESPONSES_APIS)) {
		const base: unknown = catalog[provider];
		const overlay: unknown = input[provider];
		if (!Array.isArray(base) || !Array.isArray(overlay)) {
			throw new Error(`Model catalog is missing OpenAI Responses provider: ${provider}`);
		}
		const responses = new Map<string, CatalogEntry>();
		for (const model of overlay) {
			if (!isCatalogEntry(model) || model.type !== "chat" || model.api !== api) continue;
			if (!OPENAI_MID_CONVO_EFFORT_MODEL_IDS.has(model.id)) continue;
			if (responses.has(model.id)) throw new Error(`Duplicate OpenAI Responses model: ${provider}/${model.id}`);
			responses.set(model.id, model);
		}
		// The current pin predates 6.3 Astra. The source catalog matches the pinned 6.2 Astra
		// records except for ID, name and Azure's context cap. Prefer a published 6.3 record.
		const astra62 = responses.get("gpt-6.2-astra");
		if (astra62 && !responses.has("gpt-6.3-astra")) {
			responses.set("gpt-6.3-astra", {
				...astra62,
				id: "gpt-6.3-astra",
				name: "GPT-6.3 Astra",
				contextWindow: OPENAI_LONG_CONTEXT_INPUT_THRESHOLD,
			});
		}
		for (const id of OPENAI_MID_CONVO_EFFORT_MODEL_IDS) {
			if (!responses.has(id)) throw new Error(`Missing OpenAI Responses model: ${provider}/${id}`);
		}
		// Replace whole Responses records so the matching API, pricing and compatibility flags travel together.
		catalog[provider] = [
			...base.filter((model: unknown) =>
				!(isCatalogEntry(model) && model.type === "chat" && model.api === api && responses.has(model.id)),
			),
			...responses.values(),
		];
	}
}

/**
 * Hydrate the checkout's provider data files from a published typed catalog
 * (`models.all.json`) without network access. With `validateOnly`, stage and
 * validate the data without replacing the checkout's current data.
 */
export function hydrateModelCatalog(
	packageRoot: string,
	catalogPath: string,
	options: { validateOnly?: boolean; openAiCatalogPath?: string } = {},
): void {
	const catalog: unknown = JSON.parse(readFileSync(catalogPath, "utf8"));
	if (!isRecord(catalog)) throw new Error("Model catalog must be an object");
	if (options.openAiCatalogPath) {
		mergeOpenAiResponses(catalog, JSON.parse(readFileSync(options.openAiCatalogPath, "utf8")));
	}

	const files: Record<string, string> = {};
	const structure: ModelDataStructure = {};
	for (const provider of readModelDataProviderIds(packageRoot)) {
		const models = catalog[provider];
		if (models === undefined) throw new Error(`Model catalog is missing provider: ${provider}`);
		if (!Array.isArray(models) || models.length === 0) {
			throw new Error(`Model catalog has no typed model list for provider: ${provider}`);
		}
		const entries: CatalogEntry[] = [];
		for (const model of models) {
			if (!isCatalogEntry(model)) throw new Error(`Model catalog has an invalid entry for provider ${provider}`);
			entries.push(model);
		}
		const grouped = groupProviderModelData(provider, entries);
		structure[provider] = grouped.structure;
		files[`${provider}.json`] = `${JSON.stringify(grouped.groups)}\n`;
	}

	// Public catalogs have no generation timestamp. Use a fixed stamp so hydration
	// produces identical bytes for identical input, regardless of build time.
	const manifest = createModelDataManifest(structure, files, "1970-01-01T00:00:00.000Z");
	const providersDir = join(packageRoot, "src", "providers");
	const stagingRoot = mkdtempSync(join(providersDir, ".model-hydration-"));
	const stagedData = join(stagingRoot, "data");
	const previous = join(stagingRoot, "previous");
	let keepBackup = false;
	try {
		mkdirSync(stagedData);
		for (const [name, content] of Object.entries(files)) writeFileSync(join(stagedData, name), content);
		writeFileSync(join(stagedData, MODEL_DATA_MANIFEST_FILE), `${JSON.stringify(manifest)}\n`);
		validateModelDataDirectory(structure, stagedData);
		if (options.validateOnly) return;
		const dataDir = join(providersDir, "data");
		const hadData = existsSync(dataDir);
		if (hadData) renameSync(dataDir, previous);
		try {
			renameSync(stagedData, dataDir);
		} catch (error) {
			if (hadData) {
				// If restoration itself fails, leave the previous dataset available for recovery.
				keepBackup = true;
				renameSync(previous, dataDir);
				keepBackup = false;
			}
			throw error;
		}
	} finally {
		if (!keepBackup) rmSync(stagingRoot, { recursive: true, force: true });
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	const [, , catalogPath, openAiCatalogPath] = process.argv;
	if (!catalogPath || process.argv.length > 4) {
		throw new Error("Usage: node hydrate-model-catalog.ts <models.all.json> [openai-models.all.json]");
	}
	hydrateModelCatalog(join(dirname(fileURLToPath(import.meta.url)), ".."), catalogPath, { openAiCatalogPath });
}
