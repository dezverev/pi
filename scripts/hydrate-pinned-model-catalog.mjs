#!/usr/bin/env node

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hydratePinnedModelCatalog } from "./update-model-catalog-pin.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const revision = await hydratePinnedModelCatalog(root);
console.log(`Hydrated pinned model catalog ${revision}`);
