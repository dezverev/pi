import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxProvider } from "@earendil-works/pi-ai";
import { expect, it, onTestFinished, vi } from "vitest";
import { createAgentSessionServices } from "../src/core/agent-session-services.ts";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";

it("finishes one full offline refresh for pending registrations and still refreshes live providers", async () => {
	const cwd = mkdtempSync(join(tmpdir(), "pi-runtime-startup-"));
	onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
	const runtime = await ModelRuntime.create({ credentials: AuthStorage.inMemory(), modelsPath: null });
	const faux = fauxProvider();
	const refresh = runtime.refresh.bind(runtime);
	const completed: string[][] = [];
	const passes: ReturnType<ModelRuntime["refresh"]>[] = [];
	const spy = vi.spyOn(runtime, "refresh").mockImplementation((options) => {
		const registered = [...runtime.getRegisteredProviderIds()];
		const pass = refresh(options).then((result) => {
			completed.push(registered);
			return result;
		});
		passes.push(pass);
		return pass;
	});
	onTestFinished(() => Promise.allSettled(passes).then(() => spy.mockRestore()));

	const services = await createAgentSessionServices({
		cwd,
		agentDir: join(cwd, "agent"),
		modelRuntime: runtime,
		resourceLoaderOptions: {
			noExtensions: true,
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
			extensionFactories: [
				(pi) => {
					pi.registerProvider(faux.provider);
					pi.registerProvider("configured", {
						baseUrl: faux.getModel().baseUrl,
						apiKey: "faux-key",
						api: faux.api,
						models: faux.models,
					});
					pi.registerVirtualModel({
						provider: "router",
						id: "auto",
						name: "Auto",
						route: () => ({ model: faux.getModel(), thinkingLevel: "off" }),
					});
				},
			],
		},
	});

	expect(services.diagnostics).toEqual([]);
	expect(spy.mock.calls).toEqual([[{ allowNetwork: false }]]);
	expect(completed).toEqual([["configured", faux.provider.id]]);
	expect(runtime.getAvailableSnapshot()).toEqual(
		expect.arrayContaining([
			expect.objectContaining({ provider: "configured" }),
			expect.objectContaining({ provider: faux.provider.id }),
			expect.objectContaining({ provider: "router", id: "auto" }),
		]),
	);

	const live = fauxProvider({ provider: "live" });
	runtime.registerNativeProvider(live.provider);
	expect(runtime.getRegisteredNativeProvider("live")).toBe(live.provider);
	expect(spy).toHaveBeenCalledTimes(2);
	expect(spy).toHaveBeenLastCalledWith({ allowNetwork: false });
	await passes[1];
	expect(runtime.hasConfiguredAuth("live")).toBe(true);
});
