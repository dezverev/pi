import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs, { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { OPENAI_MID_CONVO_EFFORT_MODEL_IDS } from "../packages/ai/catalog/families/openai.ts";
import { formatSnapshot, snapshotPath } from "./model-catalog-snapshots.mjs";
import { runUpdate, updateModelCatalogPin } from "./update-model-catalog-pin.mjs";

const model = {
	type: "chat",
	id: "model-a",
	name: "Model A",
	api: "openai-completions",
	provider: "openai",
	baseUrl: "https://example.test/v1",
	reasoning: false,
	input: ["text"],
	cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 1000,
	maxTokens: 100,
};
const classifier = { ...model, type: "classifier", id: "classifier-a", name: "Classifier A" };
delete classifier.reasoning;
delete classifier.maxTokens;

function catalog(models) {
	const bytes = Buffer.from(`${JSON.stringify(models)}\n`);
	const revision = `sha256-${createHash("sha256").update(bytes).digest("hex")}`;
	return { bytes, revision, contents: formatSnapshot(revision, bytes) };
}

const base = (openai) => catalog({ openai, azure: [], "openai-codex": [] });
const current = base([model]);
const latest = base([model, { ...model, id: "model-b" }]);
const stale = catalog({ openai: [model], azure: [] }); // Same groups as latest, but cannot merge openai-codex.
const ids = [...OPENAI_MID_CONVO_EFFORT_MODEL_IDS];
function overlay(models) {
	const entries = (provider, api) => models.map((id) => ({ ...model, provider, api, id, name: id }));
	return catalog({
		openai: entries("openai", "openai-responses"),
		azure: entries("azure", "azure-openai-responses"),
		"openai-codex": entries("openai-codex", "openai-codex-responses"),
	});
}
const originalOverlay = overlay(ids.filter((id) => id !== "gpt-6.3-astra"));
const latestOverlay = overlay(ids);
const typed = "types=chat,image,classifier";
const discovery = `https://pi.dev/api/models?${typed}`;
const immutable = (revision) => `https://pi.dev/api/models/revisions/${revision}?${typed}`;

let root;
let providers;
let basePath;
let overlayPath;
let requests;
let remote;
let failure;

beforeEach((t) => {
	root = mkdtempSync(join(tmpdir(), "pi-catalog-pin-"));
	const src = join(root, "packages/ai/src");
	providers = join(src, "providers");
	mkdirSync(join(providers, "data"), { recursive: true });
	writeFileSync(join(providers, "data/openai.json"), "original");
	writeFileSync(join(providers, "openai.models.ts"), "");
	writeFileSync(
		join(src, "models.generated.ts"),
		'import { OPENAI_CLASSIFIER_MODELS, OPENAI_IMAGE_MODELS, OPENAI_MODELS } from "./providers/openai.models.ts";\n',
	);
	basePath = snapshotPath(root, "base");
	overlayPath = snapshotPath(root, "openai");
	mkdirSync(dirname(basePath), { recursive: true });
	writeFileSync(basePath, current.contents);
	writeFileSync(overlayPath, originalOverlay.contents);

	requests = [];
	remote = latest;
	failure = undefined;
	t.mock.method(globalThis, "fetch", async (url) => {
		requests.push(url);
		if (url === discovery) {
			if (failure === "discovery-http") return new Response(null, { status: 503 });
			return new Response(failure === "discovery-hash" ? current.bytes : remote.bytes, {
				headers: { "x-pi-model-catalog-revision": failure === "discovery-revision" ? "latest" : remote.revision },
			});
		}
		assert.equal(url, immutable(remote.revision));
		if (failure === "revision-http") return new Response(null, { status: 503 });
		return new Response(failure === "revision-hash" ? current.bytes : remote.bytes);
	});
});

afterEach(() => {
	try {
		assert.deepEqual(readdirSync(dirname(basePath)).sort(), ["base.json", "openai.json"]);
		assert.deepEqual(readdirSync(providers).sort(), ["data", "openai.models.ts"]);
		assert.deepEqual(readdirSync(join(providers, "data")), ["openai.json"]);
		assert.equal(readFileSync(join(providers, "data/openai.json"), "utf8"), "original");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

function assertPair(expectedBase = current, expectedOverlay = originalOverlay) {
	assert.equal(readFileSync(basePath, "utf8"), expectedBase.contents);
	assert.equal(readFileSync(overlayPath, "utf8"), expectedOverlay.contents);
}

for (const slot of ["base", "openai"]) {
	for (const explicit of [false, true]) {
		test(`imports ${slot} by ${explicit ? "reviewed revision" : "typed discovery"} alone`, async (t) => {
			const messages = [];
			t.mock.method(console, "log", (message) => messages.push(message));
			const openAi = slot === "openai";
			remote = openAi ? latestOverlay : latest;
			const sibling = openAi ? basePath : overlayPath;
			const before = statSync(sibling);
			const args = explicit ? ["--revision", remote.revision] : [];
			if (openAi) args.push("--openai");
			await runUpdate(root, args);
			const source = immutable(remote.revision);
			assert.deepEqual(requests, explicit ? [source] : [discovery, source]);
			assert.equal(statSync(sibling).ino, before.ino);
			assertPair(openAi ? current : latest, openAi ? latestOverlay : originalOverlay);
			assert.match(messages[0], new RegExp(`Pinned .*${remote.revision}`));
			assert.equal(messages[1], `Source: ${source}`);
			assert.match(messages[2], /Review the git diff.*API changes.*runtime compatibility/);
		});
	}

	test(`rejects a damaged ${slot} sibling before fetching`, async () => {
		const path = snapshotPath(root, slot);
		writeFileSync(path, `${readFileSync(path, "utf8")} `);
		await assert.rejects(updateModelCatalogPin(root, { openAi: slot === "base" }), /Invalid model catalog snapshot/);
		assert.deepEqual(requests, []);
		assert.equal(readFileSync(path, "utf8").at(-1), " ");
		assert.equal(
			readFileSync(slot === "base" ? overlayPath : basePath, "utf8"),
			slot === "base" ? originalOverlay.contents : current.contents,
		);
	});
}

test("rejects malformed, repeated and ambiguous CLI arguments before fetching", async () => {
	const rev = latest.revision;
	for (const args of [
		["--base"],
		["--revision"],
		["--revision", "latest"],
		["--revision", `${rev}x`],
		["--revision", rev.toUpperCase()],
		["--revision", rev, "--revision", rev],
		["--openai", "--openai"],
		["--if-stale", "--if-stale"],
		["--if-stale", "--openai"],
		["--revision", rev, "--if-stale"],
		["--openai", "--revision", "--if-stale"],
	]) {
		await assert.rejects(runUpdate(root, args), /Usage:/);
	}
	assert.deepEqual(requests, []);
	assertPair();
});

test("keeps a usable local base with the same groups without refetching it", async () => {
	const before = statSync(basePath);
	assert.deepEqual(await updateModelCatalogPin(root, { ifStale: true }), {
		revision: current.revision,
		updated: false,
		bytes: current.bytes,
	});
	assert.deepEqual(requests, [discovery, immutable(latest.revision)]);
	assert.equal(statSync(basePath).ino, before.ino);
	assertPair();
});

for (const [description, previous, next, reason] of [
	["missing type", current, base([model, classifier]), "missing openai/classifier/openai-completions"],
	// #10985: provider switched APIs on main.
	[
		"changed API",
		base([{ ...model, api: "anthropic-messages" }]),
		latest,
		"missing openai/chat/openai-completions; extra openai/chat/anthropic-messages",
	],
	["unmergeable intact base", stale, latest, "missing OpenAI Responses provider: openai-codex"],
]) {
	test(`--if-stale replaces a stale base: ${description}`, async (t) => {
		const errors = [];
		t.mock.method(console, "error", (message) => errors.push(message));
		t.mock.method(console, "log", () => {});
		writeFileSync(basePath, previous.contents);
		remote = next;
		await runUpdate(root, ["--if-stale"]);
		assert.ok(errors[0].includes(reason));
		assertPair(next);
	});
}

test("rejects a candidate base that hydrates alone but cannot merge the overlay", async () => {
	remote = stale;
	await assert.rejects(updateModelCatalogPin(root), /cannot hydrate this checkout: .*openai-codex/);
	assertPair();
});

test("rejects an incomplete overlay even if it has typed models for the checkout provider", async () => {
	remote = overlay(ids.filter((id) => id !== "gpt-6.2-astra"));
	await assert.rejects(updateModelCatalogPin(root, { openAi: true }), /Missing OpenAI Responses model: openai\/gpt-6.2/);
	assertPair();
});

for (const slot of ["base", "openai"]) {
	test(`rejects ${slot} when only the merged data has conflicting APIs for GPT-6.3`, async () => {
		const openAi = slot === "openai";
		// The original overlay adds this ID via the fallback; the new overlay publishes it directly.
		const conflicting = base([{ ...model, id: "gpt-6.3-astra" }]);
		if (openAi) writeFileSync(basePath, conflicting.contents);
		remote = openAi ? latestOverlay : conflicting;
		await assert.rejects(updateModelCatalogPin(root, { openAi }), /gpt-6\.3-astra appears in more than one API group/);
		assertPair(openAi ? conflicting : current);
	});
}

test("does not replace a stale base when the new groups fail staging", async (t) => {
	t.mock.method(console, "error", () => {});
	remote = base([model, classifier, classifier]);
	await assert.rejects(updateModelCatalogPin(root, { ifStale: true }), /duplicate/);
	assertPair();
});

for (const problem of ["discovery-http", "discovery-revision", "discovery-hash", "revision-http", "revision-hash"]) {
	test(`keeps both snapshots on ${problem} failure`, async () => {
		failure = problem;
		await assert.rejects(updateModelCatalogPin(root), /HTTP 503|invalid or missing revision|does not match/);
		assertPair();
	});
}

test("verifies reviewed overlay bytes even without discovery", async () => {
	remote = latestOverlay;
	failure = "revision-hash";
	await assert.rejects(runUpdate(root, ["--openai", "--revision", remote.revision]), /does not match/);
	assert.deepEqual(requests, [immutable(remote.revision)]);
	assertPair();
});

test("a transient staging I/O failure cannot trigger a stale base replacement", async (t) => {
	const failure = Object.assign(new Error("temporary storage unavailable"), { code: "EIO" });
	const read = fs.readFileSync;
	let injected = false;
	const mocked = t.mock.method(fs, "readFileSync", (path, ...args) => {
		if (!injected && String(path).endsWith(".manifest.json")) {
			injected = true;
			throw failure;
		}
		return read(path, ...args);
	});
	syncBuiltinESMExports();
	try {
		await assert.rejects(updateModelCatalogPin(root, { ifStale: true }), { code: "EIO" });
	} finally {
		mocked.mock.restore();
		syncBuiltinESMExports();
	}
	assertPair();
});

test("a partial write leaves the original pair and removes the temp sibling", async (t) => {
	t.mock.method(fs, "writeFileSync", (fd) => {
		writeFileSync(fd, "partial");
		throw new Error("write failed");
	});
	await assert.rejects(updateModelCatalogPin(root), /write failed/);
	assertPair();
});

test("failed atomic rename leaves the original pair and removes the completed temp sibling", async (t) => {
	t.mock.method(fs, "renameSync", (temp, path) => {
		assert.equal(path, basePath);
		assert.equal(dirname(temp), dirname(path));
		assert.equal(readFileSync(temp, "utf8"), latest.contents);
		assertPair();
		throw new Error("rename failed");
	});
	await assert.rejects(updateModelCatalogPin(root), /rename failed/);
	assertPair();
});
