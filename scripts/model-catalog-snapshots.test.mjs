import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs, { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, test } from "node:test";
import { pathToFileURL } from "node:url";
import { OPENAI_MID_CONVO_EFFORT_MODEL_IDS } from "../packages/ai/catalog/families/openai.ts";
import {
	formatSnapshot,
	hydrateModelCatalogBytes,
	hydratePinnedModelCatalog,
	readSnapshot,
	snapshotPath,
} from "./model-catalog-snapshots.mjs";

const revisionOf = (bytes) => `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
const catalog = (models) => Buffer.from(`${JSON.stringify(models)}\n`);

function chat(provider, api, id) {
	return {
		type: "chat",
		provider,
		api,
		id,
		name: id,
		contextWindow: 4096,
		maxTokens: 128,
		baseUrl: "https://example.test/v1",
		input: ["text"],
		reasoning: true,
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	};
}

const base = catalog({ openai: [chat("openai", "openai-completions", "base-only")], azure: [], "openai-codex": [] });
const ids = [...OPENAI_MID_CONVO_EFFORT_MODEL_IDS].filter((id) => id !== "gpt-6.3-astra");
const overlay = catalog({
	openai: ids.map((id) => chat("openai", "openai-responses", id)),
	azure: ids.map((id) => chat("azure", "azure-openai-responses", id)),
	"openai-codex": ids.map((id) => chat("openai-codex", "openai-codex-responses", id)),
});

let root;
let data;
beforeEach((t) => {
	const fetch = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected fetch"));
	root = mkdtempSync(join(tmpdir(), "pi-catalog-snapshots-"));
	t.after(() => {
		rmSync(root, { recursive: true, force: true });
		assert.equal(fetch.mock.callCount(), 0);
	});
	const src = join(root, "packages/ai/src");
	data = join(src, "providers/data");
	mkdirSync(data, { recursive: true });
	writeFileSync(join(data, "openai.json"), "original");
	writeFileSync(join(src, "providers/openai.models.ts"), "");
	writeFileSync(
		join(src, "models.generated.ts"),
		'import { OPENAI_CLASSIFIER_MODELS, OPENAI_IMAGE_MODELS, OPENAI_MODELS } from "./providers/openai.models.ts";\n',
	);
	mkdirSync(join(root, "packages/ai/catalog/snapshots"), { recursive: true });
	writeFileSync(snapshotPath(root, "base"), formatSnapshot(revisionOf(base), base));
	writeFileSync(snapshotPath(root, "openai"), formatSnapshot(revisionOf(overlay), overlay));
});

test("preserves original provider and model order with one compact record per line", () => {
	const bytes = catalog({ z: [{ id: "é", nested: [1, 2] }, { id: "b" }], a: [{ id: "c" }] });
	const revision = revisionOf(bytes);
	const text = formatSnapshot(revision, bytes);
	assert.equal(text, `{
  "revision": "${revision}",
  "models": {
    "z": [
      {"id":"é","nested":[1,2]},
      {"id":"b"}
    ],
    "a": [
      {"id":"c"}
    ]
  }
}
`);
	writeFileSync(snapshotPath(root, "base"), text);
	const loaded = readSnapshot(root, "base");
	assert.deepEqual(loaded, { revision, bytes });
	assert.equal(formatSnapshot(loaded.revision, loaded.bytes), text);
});

test("rejects wrong revisions, non-roundtripping inputs, malformed lists and arbitrary paths", () => {
	assert.throws(() => formatSnapshot(revisionOf(overlay), base), /revision/);
	const noLf = base.subarray(0, -1);
	assert.throws(() => formatSnapshot(revisionOf(noLf), noLf), /round-trip/);
	const malformed = catalog({ provider: [null] });
	assert.throws(() => formatSnapshot(revisionOf(malformed), malformed), /model records/);
	assert.throws(() => readSnapshot(root, "../base"), /Unknown model catalog slot/);
});

for (const slot of ["base", "openai"]) {
	test(`${slot} snapshot errors leave existing data untouched without fetching`, () => {
		const path = snapshotPath(root, slot);
		const original = readFileSync(path, "utf8");
		for (const [source, error] of [
			[original.replace('"contextWindow":4096', '"contextWindow":1024'), /revision/],
			[original.replace("sha256-", "invalid-"), /revision/],
			[original.replace('"models":', '"models": {}, "models":'), /Non-canonical/],
			["{", /Invalid model catalog snapshot/],
			[undefined, /ENOENT/],
		]) {
			if (source === undefined) rmSync(path);
			else writeFileSync(path, source);
			assert.throws(() => hydratePinnedModelCatalog(root), error);
			assert.equal(readFileSync(join(data, "openai.json"), "utf8"), "original");
		}
	});
}

test("validateOnly uses the Responses merge without replacing data; hydration consumes both snapshots", () => {
	hydrateModelCatalogBytes(root, base, { openAiBytes: overlay, validateOnly: true });
	assert.throws(
		() => hydrateModelCatalogBytes(root, base, { openAiBytes: base, validateOnly: true }),
		/Missing OpenAI Responses model/,
	);
	assert.equal(readFileSync(join(data, "openai.json"), "utf8"), "original");
	assert.equal(hydratePinnedModelCatalog(root), `${revisionOf(base)} + OpenAI Responses from ${revisionOf(overlay)}`);
	const models = JSON.parse(readFileSync(join(data, "openai.json"), "utf8"));
	assert.equal(models["openai-completions"]["chat:base-only"].id, "base-only");
	assert.equal(models["openai-responses"]["chat:gpt-6-sol"].id, "gpt-6-sol");
	assert.equal(models["openai-responses"]["chat:gpt-6.3-astra"].id, "gpt-6.3-astra");
});

test("failed installation restores previous provider data and manifest", (t) => {
	writeFileSync(join(data, ".manifest.json"), "previous manifest");
	const rename = fs.renameSync;
	const mocked = t.mock.method(fs, "renameSync", (from, to) => {
		if (to === data && from.endsWith("data")) throw new Error("install failed");
		return rename(from, to);
	});
	syncBuiltinESMExports();
	try {
		assert.throws(() => hydratePinnedModelCatalog(root), /install failed/);
	} finally {
		mocked.mock.restore();
		syncBuiltinESMExports();
	}
	assert.equal(readFileSync(join(data, "openai.json"), "utf8"), "original");
	assert.equal(readFileSync(join(data, ".manifest.json"), "utf8"), "previous manifest");
});

test("offline CLI locates snapshots relative to the script, not the working directory", () => {
	const scripts = join(root, "scripts");
	mkdirSync(scripts);
	const cli = "hydrate-pinned-model-catalog.mjs";
	for (const file of [cli, "model-catalog-snapshots.mjs"]) {
		copyFileSync(join(import.meta.dirname, file), join(scripts, file));
	}
	symlinkSync(join(import.meta.dirname, "../packages/ai/scripts"), join(root, "packages/ai/scripts"), "junction");
	const preload = join(scripts, "offline.mjs");
	writeFileSync(preload, 'globalThis.fetch = () => { throw new Error("Unexpected fetch"); };\n');
	const output = execFileSync(process.execPath, ["--import", pathToFileURL(preload).href, join(scripts, cli)], {
		cwd: tmpdir(),
		encoding: "utf8",
	});
	assert.equal(
		output.trim(),
		`Hydrated pinned model catalog ${revisionOf(base)} + OpenAI Responses from ${revisionOf(overlay)}`,
	);
});
