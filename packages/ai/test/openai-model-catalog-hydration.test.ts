import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { OPENAI_LONG_CONTEXT_INPUT_THRESHOLD, OPENAI_MID_CONVO_EFFORT_MODEL_IDS } from "../catalog/families/openai.ts";
import { hydrateModelCatalog } from "../scripts/hydrate-model-catalog.ts";

const providers = {
	openai: "openai-responses",
	azure: "azure-openai-responses",
	"openai-codex": "openai-codex-responses",
};

function chat(provider: string, api: string, id: string, contextWindow: number) {
	return {
		type: "chat",
		provider,
		api,
		id,
		name: id,
		contextWindow,
		maxTokens: 128,
		baseUrl: "https://example.test/v1",
		input: ["text"],
		reasoning: true,
		cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
	};
}

describe("fork Responses catalog hydration", () => {
	let root: string;
	let basePath: string;
	let overlayPath: string;
	let overlay: Record<string, ReturnType<typeof chat>[]>;

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), "zzpi-catalog-overlay-"));
		mkdirSync(join(root, "src/providers"), { recursive: true });
		const providerIds = [...Object.keys(providers), "qwen"];
		for (const provider of providerIds) writeFileSync(join(root, `src/providers/${provider}.models.ts`), "");
		writeFileSync(
			join(root, "src/models.generated.ts"),
			providerIds
				.map((provider) => {
					const name = provider.toUpperCase().replaceAll("-", "_");
					return `import { ${name}_CLASSIFIER_MODELS, ${name}_IMAGE_MODELS, ${name}_MODELS } from "./providers/${provider}.models.ts";\n`;
				})
				.join(""),
		);
		basePath = join(root, "base.json");
		overlayPath = join(root, "overlay.json");
		const base = Object.fromEntries(
			Object.entries(providers).map(([provider, api]) => [provider, [chat(provider, api, "gpt-6-sol", 1024)]]),
		);
		base.azure.push(chat("azure", "openai-completions", "deepseek", 2048));
		base.qwen = [chat("qwen", "openai-completions", "qwen", 2048)];
		writeFileSync(basePath, JSON.stringify(base));
		overlay = Object.fromEntries(
			Object.entries(providers).map(([provider, api]) => [
				provider,
				Array.from(OPENAI_MID_CONVO_EFFORT_MODEL_IDS, (id) => chat(provider, api, id, 4096)),
			]),
		);
		overlay.azure.push(chat("azure", "openai-completions", "deepseek", 4096));
		overlay.openai.push(chat("openai", "openai-responses", "unlisted", 4096));
		overlay.qwen = [chat("qwen", "openai-completions", "qwen", 4096)];
	});

	afterEach(() => rmSync(root, { force: true, recursive: true }));

	it("replaces or adds only the chosen GPT-6 Responses models", () => {
		writeFileSync(overlayPath, JSON.stringify(overlay));
		hydrateModelCatalog(root, basePath, { openAiCatalogPath: overlayPath });
		const hydrated = (provider: string) =>
			JSON.parse(readFileSync(join(root, `src/providers/data/${provider}.json`), "utf8"));
		expect(hydrated("openai")["openai-responses"]["chat:gpt-6-sol"].contextWindow).toBe(4096);
		expect(hydrated("openai")["openai-responses"]["chat:gpt-6.2-astra"].contextWindow).toBe(4096);
		expect(hydrated("openai")["openai-responses"]["chat:gpt-6.3-astra"]).toEqual(
			overlay.openai.find((model) => model.id === "gpt-6.3-astra"),
		);
		expect(hydrated("openai")["openai-responses"]["chat:unlisted"]).toBeUndefined();
		expect(hydrated("azure")["openai-completions"]["chat:deepseek"].contextWindow).toBe(2048);
		expect(hydrated("qwen")["openai-completions"]["chat:qwen"].contextWindow).toBe(2048);
	});

	it("synthesizes only a missing GPT-6.3 Astra from the pinned GPT-6.2 record", () => {
		for (const provider of Object.keys(providers)) {
			overlay[provider] = overlay[provider].filter((model) => model.id !== "gpt-6.3-astra");
		}
		writeFileSync(overlayPath, JSON.stringify(overlay));
		hydrateModelCatalog(root, basePath, { openAiCatalogPath: overlayPath });

		for (const [provider, api] of Object.entries(providers)) {
			const hydrated = JSON.parse(readFileSync(join(root, `src/providers/data/${provider}.json`), "utf8"));
			const previous = overlay[provider].find((model) => model.id === "gpt-6.2-astra");
			expect(previous).toBeDefined();
			expect(hydrated[api]["chat:gpt-6.3-astra"]).toEqual({
				...previous!,
				id: "gpt-6.3-astra",
				name: "GPT-6.3 Astra",
				contextWindow: OPENAI_LONG_CONTEXT_INPUT_THRESHOLD,
			});
		}
	});

	it("rejects a required GPT-6.2 Astra even when GPT-6.3 Astra is present", () => {
		overlay.openai = overlay.openai.filter((model) => model.id !== "gpt-6.2-astra");
		writeFileSync(overlayPath, JSON.stringify(overlay));
		expect(() => hydrateModelCatalog(root, basePath, { openAiCatalogPath: overlayPath })).toThrow(
			"Missing OpenAI Responses model: openai/gpt-6.2-astra",
		);
	});

	it("rejects a required Codex model listed on the wrong API", () => {
		overlay["openai-codex"][0].api = "openai-responses";
		writeFileSync(overlayPath, JSON.stringify(overlay));
		expect(() => hydrateModelCatalog(root, basePath, { openAiCatalogPath: overlayPath })).toThrow(
			"Missing OpenAI Responses model: openai-codex/gpt-6-astra",
		);
	});
});
