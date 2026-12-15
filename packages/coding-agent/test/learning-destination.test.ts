import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CredentialStore } from "@earendil-works/pi-ai";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AuthStorage, InMemoryAuthStorageBackend } from "../src/core/auth-storage.ts";
import { learningDestination } from "../src/core/learning/destination.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

let dir: string;
const key = "sk-synthetic-only";
const salt = "ab".repeat(32);
const stock = { type: "api_key", key } as const;
const local = {
	api: "openai-completions",
	apiKey: key,
	baseUrl: "http://127.0.0.1:41555/v1",
	models: [{ id: "local" }],
};

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "learning-destination-"));
	for (const name of ["OPENAI_CUSTOM_HEADERS", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "OPENAI_API_KEY"])
		vi.stubEnv(name, undefined);
});
afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

async function fixture(credentials?: CredentialStore, providers?: object) {
	const modelsPath = providers ? join(dir, "models.json") : null;
	if (modelsPath) writeFileSync(modelsPath, JSON.stringify({ providers }));
	return ModelRuntime.create({ credentials, authPath: join(dir, "auth.json"), modelsPath, refreshOnCreate: false });
}

it("binds a fresh salt to the stock destination, credential kind, account, model and tenant", async () => {
	const credentials = AuthStorage.inMemory({ openai: stock });
	const runtime = await fixture(credentials);
	const model = runtime.getPhysicalModel("openai", "gpt-5.4")!;
	const first = await runtime.learningDisclosure(model);
	expect(first).toEqual({
		salt: expect.stringMatching(/^[a-f0-9]{64}$/),
		fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
	});
	expect((await runtime.learningDisclosure(model))?.salt).not.toBe(first!.salt);
	const bind = () => runtime.learningDisclosure(model, first!.salt);
	expect(await bind()).toEqual(first);
	expect(first).toEqual(learningDestination(model, "stored credential", key, first!.salt));
	const other = runtime
		.getModels("openai")
		.find((item) => item.id !== model.id && item.api === model.api && !item.headers)!;
	const changed = await runtime.learningDisclosure(other, first!.salt);
	expect(changed).toBeDefined();
	expect(changed).not.toEqual(first);
	vi.stubEnv("OPENAI_ORG_ID", "synthetic-org");
	const org = await bind();
	expect(org).toBeDefined();
	expect(org).not.toEqual(first);
	vi.stubEnv("OPENAI_PROJECT_ID", "synthetic-project");
	const project = await bind();
	expect(project).toBeDefined();
	expect(project).not.toEqual(org);
	await credentials.modify("openai", async () => ({ ...stock, key: "rotated" }));
	const rotated = await bind();
	expect(rotated).toBeDefined();
	expect(rotated).not.toEqual(project);
	const oauth = {
		type: "oauth",
		access: "rotated",
		refresh: "unused",
		expires: Date.now() + 3600000,
		clientId: "issued-test-client",
		scopes: ["openid", "chatgpt.tokens.use.direct"],
	} as const;
	await credentials.modify("openai", async () => oauth);
	const signedIn = await bind();
	expect(signedIn).toBeDefined();
	expect(signedIn).not.toEqual(rotated);
	expect(signedIn).toEqual(learningDestination(model, "OAuth", oauth.access, first!.salt));
	await credentials.modify("openai", async () => ({ ...oauth, access: "changed-access" }));
	const changedAccess = await bind();
	expect(changedAccess).toBeDefined();
	expect(changedAccess).not.toEqual(signedIn);
	for (const invalid of [
		{ clientId: "" },
		{ scopes: ["openid"] },
		{ scopes: [1, "chatgpt.tokens.use.direct"] },
		{ baseUrl: "https://example.invalid" },
	]) {
		await credentials.modify("openai", async () => ({ ...oauth, ...invalid }));
		expect(await bind()).toBeUndefined();
	}
	await credentials.modify("openai", async () => ({ ...oauth, expires: 1 }));
	const modify = vi.spyOn(credentials, "modify");
	expect(await bind()).toBeUndefined();
	expect(modify).not.toHaveBeenCalled();
});

it("reads the scoped file without stale cache, mutation, commands, or substitution", async () => {
	const path = join(dir, "auth.json");
	writeFileSync(path, JSON.stringify({ openai: stock }));
	const runtime = await fixture();
	const model = runtime.getPhysicalModel("openai", "gpt-5.4")!;
	const bind = () => runtime.learningDisclosure(model, salt);
	expect(await bind()).toEqual(learningDestination(model, "stored credential", key, salt));
	vi.stubEnv("OPENAI_API_KEY", key);
	const marker = join(dir, "marker");
	for (const raw of [
		"{",
		"{}",
		...[`!echo ran > '${marker}'`, "$OPENAI_API_KEY", "$$escaped", ""].map((value) =>
			JSON.stringify({ openai: { ...stock, key: value } }),
		),
	]) {
		writeFileSync(path, raw);
		expect(await bind()).toBeUndefined();
		expect(readFileSync(path, "utf8")).toBe(raw);
		expect(existsSync(marker)).toBe(false);
	}
	rmSync(path);
	expect(await bind()).toBeUndefined();
	expect(existsSync(path)).toBe(false);
});

it("refuses unknown stores, custom backends and runtime overrides", async () => {
	const custom = AuthStorage.fromStorage(new InMemoryAuthStorageBackend());
	await custom.modify("openai", async () => stock);
	const read = vi.fn(async () => stock);
	for (const store of [
		custom,
		{ read, list: async () => [], modify: async () => undefined, delete: async () => {} },
	]) {
		const runtime = await fixture(store, { localtest: local });
		expect(await runtime.learningDisclosure(runtime.getPhysicalModel("openai", "gpt-5.4")!)).toBeUndefined();
		expect(await runtime.learningDisclosure(runtime.getPhysicalModel("localtest", "local")!)).toBeUndefined();
	}
	expect(read).not.toHaveBeenCalled();
	const runtime = await fixture(AuthStorage.inMemory({ openai: stock }));
	await runtime.setRuntimeApiKey("openai", key);
	expect(await runtime.learningDisclosure(runtime.getPhysicalModel("openai", "gpt-5.4")!)).toBeUndefined();
});

it("rejects changed stock dispatch, overlays, altered, virtual and canceled selections", async () => {
	const credentials = AuthStorage.inMemory({ openai: stock });
	const runtime = await fixture(credentials);
	const model = runtime.getPhysicalModel("openai", "gpt-5.4")!;
	for (const patch of [{ baseUrl: `${model.baseUrl}/` }, { id: "absent" }, { headers: {} }, { compat: {} }]) {
		expect(await runtime.learningDisclosure({ ...model, ...patch })).toBeUndefined();
	}
	expect(await runtime.learningDisclosure(model, "bad")).toBeUndefined();
	const abort = new AbortController();
	const pending = runtime.learningDisclosure(model, salt, abort.signal);
	abort.abort();
	expect(await pending).toBeUndefined();
	const spy = vi.spyOn(runtime.getProvider("openai")!, "streamSimple");
	expect(await runtime.learningDisclosure(model)).toBeUndefined();
	spy.mockRestore();
	const overlay = await fixture(credentials, { openai: { baseUrl: model.baseUrl } });
	expect(await overlay.learningDisclosure(model)).toBeUndefined();
	const route = vi.fn((): never => {
		throw new Error("Unexpected routing");
	});
	runtime.registerVirtualModel({ provider: "virtual", id: "v", name: "Virtual", route });
	expect(await runtime.learningDisclosure(runtime.getModel("virtual", "v")!)).toBeUndefined();
	expect(route).not.toHaveBeenCalled();
	const extension = await fixture(credentials);
	extension.registerNativeProvider({ ...extension.getProvider("openai")! });
	expect(await extension.learningDisclosure(model)).toBeUndefined();
});

it("refuses a stale composer after an on-disk model or account change without refresh", async () => {
	const runtime = await fixture(AuthStorage.inMemory(), { localtest: local });
	const path = join(dir, "models.json");
	const model = runtime.getPhysicalModel("localtest", "local")!;
	expect(await runtime.learningDisclosure(model, salt)).toBeDefined();
	for (const patch of [{ apiKey: "rotated" }, { baseUrl: "https://different.invalid/v1" }]) {
		writeFileSync(path, JSON.stringify({ providers: { localtest: { ...local, ...patch } } }));
		expect(await runtime.learningDisclosure(model, salt)).toBeUndefined();
	}
	writeFileSync(path, "{");
	expect(await runtime.learningDisclosure(model, salt)).toBeUndefined();
	rmSync(path);
	expect(await runtime.learningDisclosure(model, salt)).toBeUndefined();
});

it("requires unambiguous literal configured chat and binds its exact URL", async () => {
	const bind = async (patch: object, credentials = AuthStorage.inMemory()) => {
		const runtime = await fixture(credentials, { localtest: { ...local, ...patch } });
		return runtime.learningDisclosure(runtime.getPhysicalModel("localtest", "local")!, salt);
	};
	const loop = await bind({});
	expect(loop).toBeDefined();
	expect(await bind({})).toEqual(loop);
	const https = await bind({ baseUrl: "https://example.invalid/v1" });
	expect(https).toBeDefined();
	expect(https).not.toEqual(loop);
	for (const patch of [
		{ apiKey: "$SYNTHETIC" },
		{ apiKey: "!echo fake" },
		{ headers: { tenant: "other" } },
		{ authHeader: true },
		{ compat: {} },
		{ models: [{ id: "local", headers: { tenant: "other" } }] },
		{ models: [{ id: "local", samplingParams: { messages: [] } }] },
		{ models: [{ id: "local", samplingParamsByThinkingLevel: { off: { providerOptions: {} } } }] },
		...[
			"http://example.invalid",
			"https://example.invalid/?alt",
			"https://name@example.invalid",
			"https://openrouter.ai/v1",
		].map((baseUrl) => ({ baseUrl })),
	])
		expect(await bind(patch)).toBeUndefined();
	expect(await bind({}, AuthStorage.inMemory({ localtest: stock }))).toBeUndefined();
	vi.stubEnv("OPENAI_CUSTOM_HEADERS", "tenant: other");
	expect(await bind({})).toBeUndefined();
});
