#!/usr/bin/env node

import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hydratePinnedModelCatalog } from "./model-catalog-snapshots.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const revision = hydratePinnedModelCatalog(root);
console.log(`Hydrated pinned model catalog ${revision}`);
