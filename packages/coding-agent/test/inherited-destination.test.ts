import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	getApiProvider,
	type Message,
	registerApiProvider,
	registerBuiltInApiProviders,
	resetApiProviders,
} from "@earendil-works/pi-ai/compat";
import { expect, it, vi } from "vitest";
import { setupCli } from "../src/cli/setup.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { VIRTUAL_MODEL_API } from "../src/core/virtual-models.ts";

it("binds inherited requests to the issuing SDK send, including retries and redirect denial", async () => {
	const previousFetch = globalThis.fetch;
	const { title, emitWarning } = process;
	vi.stubEnv("PI_CODING_AGENT", undefined);
	vi.stubEnv("AI_AGENT", undefined);
	try {
		setupCli();
		expect(globalThis.fetch).not.toBe(previousFetch);
	} finally {
		process.title = title;
		process.emitWarning = emitWarning;
		vi.unstubAllEnvs();
	}
	const root = mkdtempSync(join(tmpdir(), "pi-destination-"));
	const captures: { path: string | undefined; body: string }[] = [];
	let status = 200;
	let onRetry = () => {};
	const server = createServer(async (req, res) => {
		let body = "";
		for await (const data of req) body += data;
		captures.push({ path: req.url, body });
		if (status === 307) {
			res.writeHead(307, { location: "/elsewhere" }).end();
			return;
		}
		if (status === 503) {
			status = 200;
			onRetry();
			res.writeHead(503, { "retry-after": "0.01" }).end();
			return;
		}
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(
			`data: ${JSON.stringify({ id: "loop", object: "chat.completion.chunk", model: "local", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	try {
		const address = server.address();
		if (!address || typeof address === "string") throw new Error("No server");
		const baseUrl = `http://127.0.0.1:${address.port}/v1`;
		const modelsPath = join(root, "models.json");
		const configure = (apiKey: string) =>
			writeFileSync(
				modelsPath,
				JSON.stringify({
					providers: {
						localtest: { api: "openai-completions", apiKey, baseUrl, models: [{ id: "local", name: "Local" }] },
					},
				}),
			);
		configure("dummy-key");
		const runtimeOptions = { modelsPath, authPath: join(root, "auth.json"), allowModelNetwork: false };
		const runtime = await ModelRuntime.create(runtimeOptions);
		const model = runtime.getPhysicalModel("localtest", "local")!;
		// Native providers are trusted by their original implementation, not the provider object or API.
		const native = runtime.getProvider("openai")!;
		expect(runtime.isTrustedTextDispatch(native.streamSimple)).toBe(true);
		const wrapped = vi.spyOn(native, "streamSimple");
		expect(runtime.isTrustedTextDispatch(native.streamSimple)).toBe(false);
		wrapped.mockRestore();
		const settingsManager = SettingsManager.inMemory({
			subagentExecutionMode: "managed",
			subagentTasks: { sidetask: true },
		});
		const resourceLoader = new DefaultResourceLoader({
			cwd: root,
			agentDir: root,
			settingsManager,
			noExtensions: true,
		});
		await resourceLoader.reload();
		const { session } = await createAgentSession({
			cwd: root,
			agentDir: root,
			model,
			modelRuntime: runtime,
			settingsManager,
			resourceLoader,
			sessionManager: SessionManager.inMemory(root),
		});
		try {
			await session.prompt("parent-sentinel");
			const snapshot = session.requestProvenance!.latest!;
			expect(snapshot?.history?.[0].text).toBe("parent-sentinel");
			expect(JSON.stringify(snapshot)).not.toContain("dummy-key");
			const messages: Message[] = [{ role: "user", content: `child:${snapshot.history![0].text}`, timestamp: 1 }];
			const send = (options: Parameters<ModelRuntime["streamInherited"]>[3] = {}, target = model, owner = runtime) =>
				owner.streamInherited(snapshot, target, { messages }, { maxRetries: 0, ...options }).result();
			status = 503;
			expect(await send({ maxRetries: 1 })).toMatchObject({ stopReason: "stop" });
			expect(captures.map((c) => c.path)).toEqual(Array(3).fill("/v1/chat/completions"));
			expect(captures.slice(1).every((c) => c.body.includes("child:parent-sentinel"))).toBe(true);
			const deny = async (result: ReturnType<typeof send>) =>
				expect(await result).toMatchObject({ stopReason: "error" });
			await deny(runtime.streamInherited({ ...snapshot }, model, { messages }).result());
			vi.stubEnv("OPENAI_ORG_ID", "different-local-tenant");
			try {
				await deny(send());
			} finally {
				vi.unstubAllEnvs();
			}
			vi.stubEnv("OPENAI_CUSTOM_HEADERS", "X-Tenant: changed");
			try {
				await deny(send());
			} finally {
				vi.unstubAllEnvs();
			}
			const changeAtWire = vi.fn(() => vi.stubEnv("OPENAI_CUSTOM_HEADERS", "X-Tenant: late"));
			try {
				await deny(
					runtime.streamInherited(snapshot, model, { messages }, { maxRetries: 0 }, changeAtWire).result(),
				);
				expect(changeAtWire).toHaveBeenCalledOnce();
			} finally {
				vi.unstubAllEnvs();
			}
			const wrapper = vi.fn(globalThis.fetch);
			vi.stubGlobal("fetch", wrapper);
			try {
				await deny(send());
				expect(wrapper).not.toHaveBeenCalled();
			} finally {
				vi.unstubAllGlobals();
			}
			// Inject during SDK header assembly, independently of process.env.
			for (const name of ["authorization", "x-tenant", "x-stainless-route", "openai-project"]) {
				const append = Headers.prototype.append;
				let injected = false;
				const spy = vi.spyOn(Headers.prototype, "append").mockImplementation(function (this: Headers, key, value) {
					if (!injected && key.toLowerCase() === "authorization") {
						injected = true;
						append.call(this, name, "changed");
						if (name === "authorization") return;
					}
					append.call(this, key, value);
				});
				try {
					await deny(send());
					expect(injected).toBe(true);
				} finally {
					spy.mockRestore();
				}
			}
			await deny(send({}, { ...model, baseUrl: `${baseUrl}/other` }));
			await deny(send({}, { ...model, id: "other" }));
			await deny(send({}, { ...model, provider: "other" }));
			await deny(send({}, { ...model, api: "openai-responses" }));
			const router = vi.spyOn(runtime, "resolveModel");
			await deny(send({}, { ...model, api: VIRTUAL_MODEL_API }));
			expect(router).not.toHaveBeenCalled();
			router.mockRestore();
			await runtime.setRuntimeApiKey(model.provider, "dummy-key");
			await deny(send()); // same value, different credential source
			await runtime.removeRuntimeApiKey(model.provider);
			configure("different-key");
			await runtime.refresh({ allowNetwork: false });
			await deny(send());
			configure("dummy-key");
			await runtime.refresh({ allowNetwork: false });
			const auth = await runtime.getAuth(model);
			const override = vi
				.spyOn(runtime, "getAuth")
				.mockResolvedValueOnce({ ...auth, auth: { ...auth!.auth, baseUrl: `${baseUrl}/redirected` } });
			await deny(send());
			expect(override).toHaveBeenCalledOnce();
			override.mockRestore();
			const handler = vi.fn(() => {
				throw new Error("not reachable");
			});
			await deny(send({ onPayload: handler }));
			await deny(send({ transformHeaders: handler }));
			await deny(send({ fetch: handler }));
			await deny(send({ apiKey: "dummy-key" }));
			await deny(send({}, model, await ModelRuntime.create(runtimeOptions)));
			expect(handler).not.toHaveBeenCalled();
			expect(captures).toHaveLength(3);
			status = 307;
			await deny(send());
			expect(captures).toHaveLength(4);
			expect(captures[3].path).toBe("/v1/chat/completions");
			status = 503;
			onRetry = () => vi.stubEnv("OPENAI_CUSTOM_HEADERS", "X-Tenant: changed");
			try {
				await deny(send({ maxRetries: 1 }));
				expect(captures).toHaveLength(5);
			} finally {
				vi.unstubAllEnvs();
			}
			status = 503;
			const api = getApiProvider("openai-completions")!;
			onRetry = () => registerApiProvider({ api: "openai-completions", stream: api.stream, streamSimple: handler });
			await deny(send({ maxRetries: 1 }));
			registerBuiltInApiProviders(); // Must not bless an existing override.
			expect(runtime.isTrustedTextDispatch(getApiProvider("openai-completions")!.streamSimple)).toBe(false);
			await deny(send());
			resetApiProviders(); // Even a fresh built-in is a different dispatch identity.
			await deny(send());
			expect(handler).not.toHaveBeenCalled();
			expect(captures).toHaveLength(6);
		} finally {
			await session.shutdown();
		}
	} finally {
		resetApiProviders();
		server.closeAllConnections();
		server.close();
		rmSync(root, { recursive: true, force: true });
	}
});
