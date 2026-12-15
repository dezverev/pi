import { createRequire } from "node:module";
import { isBunBinary, isBundledNode } from "../../config.ts";
import { DEFAULT_THINKING_LEVEL } from "../defaults.ts";
import { admitCustomAgent, admitSidetask, selectModel, workerThinking } from "./child.ts";
import type * as CustomGeneration from "./custom-generation.ts";
import type * as Managed from "./foreground.ts";
import { ImplementationPreflightError } from "./implementation.ts";
import { specialistName } from "./names.ts";
import { createRoleRuntime, createSubagentSettings, getSubagentModels, profileFile } from "./profile.ts";
import { readProjectSubagentModel } from "./project-model.ts";
import { createGoalAnalyzerTool, createSubagentTools } from "./tools.ts";
import type * as Workflows from "./workflows.ts";

// Keep the require literal for esbuild and Bun to embed, but don't initialize either
// managed module until a managed generation is constructed. Node can require ESM
// synchronously in both the strip-only source tree and the unbundled JS distribution.
export function loadManaged(): typeof Managed {
	if (isBundledNode || isBunBinary) return require("./foreground.js");
	const load = createRequire(import.meta.url);
	return load(import.meta.url.endsWith(".ts") ? "./foreground.ts" : "./foreground.js");
}

export function loadWorkflows(): typeof Workflows {
	if (isBundledNode || isBunBinary) return require("./workflows.js");
	const load = createRequire(import.meta.url);
	return load(import.meta.url.endsWith(".ts") ? "./workflows.ts" : "./workflows.js");
}

export function loadCustomGeneration(): typeof CustomGeneration {
	if (isBundledNode || isBunBinary) return require("./custom-generation.js");
	const load = createRequire(import.meta.url);
	return load(import.meta.url.endsWith(".ts") ? "./custom-generation.ts" : "./custom-generation.js");
}

// Always run roles through the host graph, even when a source loader and native
// require use different module caches. In particular there is only one role lock.
function foregroundServices() {
	return {
		DEFAULT_THINKING_LEVEL,
		admitCustomAgent,
		admitSidetask,
		selectModel,
		workerThinking,
		specialistName,
		createRoleRuntime,
		createSubagentSettings,
		getSubagentModels,
		profileFile,
		readProjectSubagentModel,
		createGoalAnalyzerTool,
		createSubagentTools,
		ImplementationPreflightError,
	};
}

export type ForegroundServices = ReturnType<typeof foregroundServices>;

export function createForegroundDispatch(): Managed.ForegroundDispatch {
	const { ForegroundDispatch } = loadManaged();
	return new ForegroundDispatch(foregroundServices());
}
