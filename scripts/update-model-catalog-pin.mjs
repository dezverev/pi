#!/usr/bin/env node

import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { readModelDataProviderIds } from "../packages/ai/scripts/model-data.ts";
import { formatSnapshot, hydrateModelCatalogBytes, readSnapshot, snapshotPath } from "./model-catalog-snapshots.mjs";

// Request the typed catalog; its bytes are what a revision hashes.
const MODEL_TYPES = "types=chat,image,classifier";
const REVISION_RE = /^sha256-[0-9a-f]{64}$/;
const USAGE = "Usage: node scripts/update-model-catalog-pin.mjs [--if-stale | [--openai] [--revision sha256-...]]";

function revisionUrl(revision) {
	return `https://pi.dev/api/models/revisions/${revision}?${MODEL_TYPES}`;
}

/**
 * Discover the upstream default catalog. Do not send zzpi's version as
 * `pi-version`: zzpi and upstream Pi have independent release histories.
 */
async function fetchLiveCatalog() {
	const response = await fetch(`https://pi.dev/api/models?${MODEL_TYPES}`);
	if (!response.ok) throw new Error(`Catalog discovery failed: HTTP ${response.status}`);
	const revision = response.headers.get("x-pi-model-catalog-revision");
	if (typeof revision !== "string" || !REVISION_RE.test(revision)) {
		throw new Error("Catalog discovery returned an invalid or missing revision");
	}
	const hash = createHash("sha256").update(Buffer.from(await response.arrayBuffer())).digest("hex");
	if (`sha256-${hash}` !== revision) throw new Error("Catalog discovery body does not match its revision");
	return revision;
}

/**
 * Return the `provider/type/api` model groups the catalog provides for this
 * checkout's providers. The generated `*.models.ts` types are derived from the
 * data, which is grouped by API, so code only type-checks when the catalog has
 * the same groups as main: e.g. OPENCODE_CLASSIFIER_MODELS needs opencode
 * classifier models, and a provider factory returning
 * `Provider<"openai-completions">` fails when its models use another API.
 */
function modelApiGroups(root, bytes) {
	const catalog = JSON.parse(bytes.toString("utf8"));
	const groups = new Set();
	for (const provider of readModelDataProviderIds(join(root, "packages/ai"))) {
		for (const model of catalog[provider] ?? []) groups.add(`${provider}/${model.type}/${model.api}`);
	}
	return groups;
}

function canKeepBase(root, baseBytes, openAiBytes, liveBytes) {
	try {
		hydrateModelCatalogBytes(root, baseBytes, { openAiBytes, validateOnly: true });
	} catch (error) {
		// A filesystem failure while staging is not evidence of a stale pin.
		if (error.code) throw error;
		console.error(`Pinned model catalog is stale: ${error.message}`);
		return false;
	}
	const pinned = modelApiGroups(root, baseBytes);
	const live = modelApiGroups(root, liveBytes);
	const missing = [...live].filter((group) => !pinned.has(group)).sort();
	const extra = [...pinned].filter((group) => !live.has(group)).sort();
	if (missing.length === 0 && extra.length === 0) return true;
	const differences = [
		missing.length > 0 ? `missing ${missing.join(", ")}` : "",
		extra.length > 0 ? `extra ${extra.join(", ")}` : "",
	].filter(Boolean);
	console.error(`Pinned model catalog is stale: model groups differ (${differences.join("; ")})`);
	return false;
}

function replaceSnapshot(path, contents) {
	const temp = `${path}.${randomUUID()}.tmp`;
	const fd = fs.openSync(temp, "wx");
	try {
		try {
			fs.writeFileSync(fd, contents);
		} finally {
			fs.closeSync(fd);
		}
		fs.renameSync(temp, path);
	} catch (error) {
		fs.rmSync(temp, { force: true });
		throw error;
	}
}

/** Import one immutable catalog only after staging the prospective release pair. */
export async function updateModelCatalogPin(root, { ifStale = false, openAi = false, revision: requested } = {}) {
	if (ifStale && (openAi || requested !== undefined)) throw new Error(USAGE);
	if (requested !== undefined && !REVISION_RE.test(requested)) throw new Error(USAGE);

	const base = readSnapshot(root, "base");
	const overlay = readSnapshot(root, "openai");
	const revision = requested ?? (await fetchLiveCatalog());
	const response = await fetch(revisionUrl(revision));
	if (!response.ok) throw new Error(`Catalog revision ${revision} is unavailable: HTTP ${response.status}`);
	const bytes = Buffer.from(await response.arrayBuffer());
	const contents = formatSnapshot(revision, bytes);
	if (ifStale && canKeepBase(root, base.bytes, overlay.bytes, bytes)) {
		return { ...base, updated: false };
	}

	try {
		hydrateModelCatalogBytes(root, openAi ? base.bytes : bytes, {
			openAiBytes: openAi ? bytes : overlay.bytes,
			validateOnly: true,
		});
	} catch (cause) {
		throw new Error(`Model catalog ${revision} cannot hydrate this checkout: ${cause.message}`, { cause });
	}
	const updated = revision !== (openAi ? overlay : base).revision;
	if (updated) replaceSnapshot(snapshotPath(root, openAi ? "openai" : "base"), contents);
	return { revision, updated, bytes };
}

export async function runUpdate(root, args) {
	const options = {};
	for (let i = 0; i < args.length; i++) {
		const arg = args[i];
		if (arg === "--openai" && !options.openAi) options.openAi = true;
		else if (arg === "--if-stale" && !options.ifStale) options.ifStale = true;
		else if (arg === "--revision" && !options.revision && args[i + 1]) options.revision = args[++i];
		else throw new Error(USAGE);
	}
	const { revision, updated } = await updateModelCatalogPin(root, options);
	console.log(`${updated ? "Pinned" : "Kept"} ${options.openAi ? "OpenAI Responses" : "base"} model catalog ${revision}`);
	console.log(`Source: ${revisionUrl(revision)}`);
	if (updated) {
		console.log("Review the git diff, especially API changes. Structural validation does not ensure runtime compatibility.");
	}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	await runUpdate(join(dirname(fileURLToPath(import.meta.url)), ".."), process.argv.slice(2));
}
