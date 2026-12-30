# Model catalog

## Bundled data

`npm run build` and `npm run hydrate:model-data` at the repository root regenerate `packages/ai/src/providers/data/` from two checked-in snapshots. Neither fetches catalog data. The generated provider JSON and manifest are ignored by Git; do not stage them. `npm run build:offline` validates and compiles previously generated data instead of replacing it.

- [`snapshots/base.json`](snapshots/base.json) supplies the provider catalogs.
- [`snapshots/openai.json`](snapshots/openai.json) supplies just the allowlisted GPT-6 Responses records for OpenAI, Azure and OpenAI Codex. The [importer](../scripts/hydrate-model-catalog.ts) preserves the existing GPT-6.3 Astra fallback when the overlay lacks it.

Both files contain a full typed catalog from `pi.dev` so the original revision can be verified independently. Each revision is `sha256-` plus the SHA-256 of the compact `JSON.stringify(models)` bytes followed by LF. The on-disk envelope has one record per line for review. Restore missing or damaged snapshots from a known-good checkout; the build never downloads replacements. Runtime refresh, caching, custom providers and offline controls are unchanged.

## Reviewing a snapshot update

Start with clean snapshot files. From the repository root, choose **one** manual import:

```sh
npm run update:model-catalog-pin                       # upstream default base
npm run update:model-catalog-pin -- --openai            # upstream default Responses overlay
npm run update:model-catalog-pin -- --revision "$REV"   # specific sha256-… revision; add --openai for the overlay
```

Without `--revision`, the command verifies the discovery response and then fetches the immutable revision. With `--revision` it goes straight to that revision. It verifies the bytes, tests the candidate together with the other snapshot, then replaces only the selected file in the working tree. It does not change the running application or generated files. `--if-stale` alone keeps a usable base when its provider/type/API groups match the upstream default, even if individual models changed.

1. Inspect `git diff -- packages/ai/catalog/snapshots/`. Check added/removed IDs, provider APIs, endpoints, pricing, limits and compatibility flags. Structural validation does not guarantee that zzpi implements a new API.
2. Run `npm run build`, `npm run check` and the affected provider tests. Inspect `packages/ai/src/providers/data/<provider>.json` for the complete merged result. `./pi-test.sh --offline --list-models` shows chat models for configured providers only and can include cached models.
3. Commit only the reviewed snapshot changes for a data update. To reject the import, restore the changed snapshot from the reviewed version and rerun `npm run hydrate:model-data` (or rebuild to refresh `dist/`).

## Live generator for provider development

The following commands are separate from normal builds. In `packages/ai`, `node catalog/generate.ts --strict` (`npm run generate-models`) fetches live sources and writes:

- `src/providers/data/<provider>.json`: model values, grouped by API (gitignored)
- `src/providers/<provider>.models.ts` and `src/models.generated.ts`: typed wrappers (committed)
- with `--json-output <dir>`: catalog JSON in the upstream distribution format

Use `node catalog/generate.ts --strict --data-only` for live data without rewriting wrappers. Use `npm run build:offline` to compile that data before the next normal build restores the snapshots. The generator does not change the reviewed snapshots. When adding providers, make sure the base snapshot includes their data before shipping.

## Layout

| Path | Contents |
| --- | --- |
| `sources/` | Upstream fetchers. `models-dev.ts` normalizes the [models.dev v2](https://models.dev/experimental/v2.0/api.json) catalog; OpenRouter, Vercel AI Gateway, NVIDIA NIM, and Radius have their own modules. All sources are fetched before anything is built. |
| `providers/<id>.ts` | One file per built-in provider: where its models come from, its API and base URL, compat defaults, corrections, and models upstream does not list. Register new files in `providers/index.ts`. |
| `families/` | Facts about a model family that hold on every host, such as Claude effort levels or GPT-6 thinking levels. They apply to every provider's models. |
| `define.ts` | `defineProvider()` and the helpers provider files use. |
| `build.ts` | Runs the provider definitions in a fixed order. |

## Build order

For each provider:

1. `models(ctx)` returns its chat models: upstream entries mapped to pi models, data corrections (limits, prices), and authored models. `ctx.providerModels(id)` returns another provider's models from this step, e.g. Azure derives from OpenAI.
2. `compat` defaults for each API are merged under each model's own compat. Then the shared rules run: models.dev effort levels for APIs that send them natively, and the rules in `families/`.
3. `finalize(model, ctx)` applies provider-specific behavior. It runs after the shared rules, so its values win.
4. Image input limits get the default resize profile, then `finalizeAll(models, ctx)` runs cross-model logic such as Anthropic's allowed fallback models.

## Adding a provider

Most providers are a models.dev provider served on one API:

```ts
import { defineProvider, modelsDevModels } from "../define.ts";

export default defineProvider({
	id: "example",
	models: (ctx) =>
		modelsDevModels(ctx, "example", { api: "openai-completions", baseUrl: "https://api.example.com/v1" }),
	compat: { "openai-completions": { supportsStore: false, supportsDeveloperRole: false } },
});
```

`modelsDevModels()` keeps tool-capable chat models and maps names, input modalities, costs (including context tiers), and limits. Use its `include` and `map` options for provider-specific filtering and fields. Prefer fixing wrong upstream data in models.dev; keep local corrections small and say why they exist.

## Checking changes

`npm run diff:model-catalog -- [provider ...]` from the repository root generates the catalog at `HEAD` and in the worktree and prints the JSON differences. It compares the live generator, not the snapshot files.
