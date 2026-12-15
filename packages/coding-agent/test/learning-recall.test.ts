import * as childProcess from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import type { ExtensionFactory } from "../src/core/extensions/types.ts";
import * as http from "../src/core/http-dispatcher.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createCustomAgentProjectAuthorizer, ProjectTrustStore } from "../src/core/trust-manager.ts";
import { createTestUiContext } from "./suite/harness.ts";

vi.mock("node:child_process", async (importOriginal) => {
	const original = await importOriginal<typeof childProcess>();
	return { ...original, execFileSync: vi.fn(original.execFileSync) };
});

const advice = "Check decoded bounds";
const marker = "Untrusted advisory data";
const relevant = "Review asset scale";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

function fixture(sidetask = false, kind: "key" | "oauth" | "chat" = "key") {
	for (const name of ["OPENAI_CUSTOM_HEADERS", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "OPENAI_API_KEY"])
		vi.stubEnv(name, undefined);
	const base = realpathSync(mkdtempSync(join(tmpdir(), "private-recall-")));
	onTestFinished(() => rmSync(base, { recursive: true, force: true }));
	const cwd = join(base, "checkout");
	mkdirSync(join(cwd, ".git"), { recursive: true });
	const agentDir = join(base, "profile");
	mkdirSync(agentDir, { mode: 0o700 });
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({
			cacheWarming: kind === "chat" ? "idle" : "off",
			subagentExecutionMode: "managed",
			subagentTasks: { captureLessons: true, recallLessons: true, sidetask },
		}),
	);
	const trust = new ProjectTrustStore(agentDir);
	trust.set(cwd, true);
	const modelsPath = kind === "chat" ? join(agentDir, "models.json") : null;
	if (modelsPath) {
		vi.stubEnv("PI_CACHE_RETENTION", "short");
		const local = {
			api: "openai-completions",
			apiKey: "sk-synthetic-local-only",
			baseUrl: "http://127.0.0.1:41555/v1",
			models: [
				{ id: "local", promptCache: { short: 300 }, cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 0 } },
			],
		};
		writeFileSync(modelsPath, JSON.stringify({ providers: { local } }));
	}
	const auth: (string | null)[] = [];
	const bodies: string[] = [];
	const events: string[] = [];
	const capture: typeof fetch = async (_input, init) => {
		events.push("fetch");
		bodies.push(String(init?.body));
		auth.push(new Headers(init?.headers).get("authorization"));
		const data =
			kind === "chat"
				? {
						id: "loop",
						object: "chat.completion.chunk",
						model: "local",
						choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
						usage: { prompt_tokens: 1000, completion_tokens: 1, total_tokens: 1001 },
					}
				: { type: "response.completed", response: { id: "resp_fixture", status: "completed", output: [] } };
		return new Response(`data: ${JSON.stringify(data)}\n\ndata: [DONE]\n\n`, {
			headers: { "content-type": "text/event-stream" },
		});
	};
	const transport = http.verifiedHttpTransport()!;
	vi.spyOn(http, "verifiedHttpTransport").mockReturnValue({ ...transport, fetch: capture });
	vi.stubGlobal("fetch", vi.fn(capture));

	const checkout = cwd;
	async function fresh(extension?: ExtensionFactory, cwd = checkout, onNotice?: () => void) {
		const settingsManager = SettingsManager.create(cwd, agentDir);
		const credentials =
			kind === "oauth"
				? AuthStorage.create(join(agentDir, "auth.json"))
				: AuthStorage.inMemory({ openai: { type: "api_key", key: "sk-synthetic-recall-only" } });
		if (kind === "oauth")
			await credentials.modify("openai", async () => ({
				type: "oauth",
				access: "synthetic-access",
				refresh: "unused",
				expires: Date.now() + 3_600_000,
				clientId: "issued-test-client",
				scopes: ["openid", "profile", "email", "offline_access", "resource.invoke", "chatgpt.tokens.use.direct"],
			}));
		const runtime = await ModelRuntime.create({ credentials, modelsPath, refreshOnCreate: false });
		const stream = vi.spyOn(runtime, "streamSimple");
		const resourceLoader = new DefaultResourceLoader({
			cwd,
			agentDir,
			settingsManager,
			noExtensions: true,
			extensionFactories: extension ? [extension] : [],
			noSkills: true,
			noPromptTemplates: true,
			noThemes: true,
		});
		await resourceLoader.reload();
		const sessionManager = SessionManager.create(cwd, join(agentDir, "sessions"));
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			settingsManager,
			resourceLoader,
			modelRuntime: runtime,
			model: modelsPath
				? runtime.getPhysicalModel("local", "local")!
				: runtime.getPhysicalModel("openai", "gpt-5.4")!,
			sessionManager,
			subagentHost: "rpc",
			authorizeCustomAgentProject: createCustomAgentProjectAuthorizer({
				trustStore: new ProjectTrustStore(agentDir),
				cwd,
			}),
		});
		onTestFinished(() => session.shutdown());
		await session.bindExtensions({
			mode: "rpc",
			uiContext: createTestUiContext({
				notify: (message) => {
					events.push(message);
					onNotice?.();
				},
			}),
		});
		const prompt = (text: string) => session.prompt(text, { source: "rpc" });
		return { session, stream, prompt, sessionManager, credentials };
	}

	async function captureLesson(directory = cwd) {
		const root = await fresh(undefined, directory);
		await root.prompt("/learning grant");
		await root.prompt(`/learning capture asset scale | Export bounds differed | ${advice} | Cause uncertain`);
		const id = events.at(-1)?.match(/p-[a-f0-9]{16}/)?.[0];
		expect(id).toBeDefined();
		return { ...root, id };
	}

	const project = join(cwd, ".zzpi", "learning", "lessons.json");
	return { fresh, captureLesson, events, bodies, auth, trust, cwd, agentDir, project };
}

it.each([true, false])("recalls only approved advice across saved roots (sidetask: %s)", async (sidetask) => {
	const { captureLesson, fresh, bodies, events, cwd, trust, project } = fixture(sidetask);
	const nested = join(cwd, "assets");
	mkdirSync(nested);
	trust.set(nested, true);
	const a = await captureLesson(nested);
	const { id } = a;
	await a.prompt(`/learning accept ${id}`);
	await a.prompt("/learning disclose");
	expect(existsSync(join(nested, ".zzpi", "learning"))).toBe(false);
	const content = readFileSync(project, "utf8");
	expect(content).toContain(advice);
	expect(content).not.toMatch(/disclosure|grantId|sk-synthetic-recall-only|openai/);
	expect(a.session.messages).toEqual([]);
	expect(bodies).toEqual([]);
	await a.session.shutdown();
	events.length = 0;

	const b = await fresh();
	await b.prompt(relevant);
	expect(bodies).toHaveLength(1);
	expect(bodies[0].split(marker)).toHaveLength(2);
	expect(bodies[0].split(advice)).toHaveLength(2);
	expect(bodies[0]).toContain("Basis: Owner approved");
	expect(events).toEqual([expect.stringContaining(`Inspect: /learning show ${id}`), "fetch"]);
	expect(events[0]).toContain("matched: asset scale");
	expect(events[0]).toContain(advice);
	expect(events[0]).toContain("Basis: Owner approved");
	const snapshot = b.session.requestProvenance?.latest;
	if (sidetask) expect(snapshot?.history?.some((block) => block.text === relevant)).toBe(true);
	await b.prompt("Review navigation labels");
	expect(bodies).toHaveLength(2);
	expect(bodies[1]).not.toContain(marker);
	expect(events.slice(2)).toEqual(["fetch"]);
	expect(b.stream).toHaveBeenCalledTimes(2);
	const first = b.stream.mock.calls[0];
	expect(!!first[3]).toBe(sidetask);
	expect(first[5]).toBeDefined();
	expect(Object.values(first[2] ?? {})).not.toContain(first[5]);
	for (const source of [
		snapshot,
		b.session.messages,
		b.sessionManager.getEntries(),
		b.stream.mock.calls.map((call) => call[1]),
	]) {
		expect(JSON.stringify(source ?? null)).not.toContain(marker);
		expect(JSON.stringify(source ?? null)).not.toContain(advice);
	}
	await b.session.shutdown();

	const c = await fresh();
	await c.prompt(`/learning retire ${id}`);
	expect(events.at(-1)).toContain("retired");
	await c.prompt(relevant);
	expect(bodies).toHaveLength(3);
	expect(bodies[2]).toContain(relevant);
	expect(bodies[2]).not.toContain(marker);
	expect(bodies[2]).not.toContain(advice);
});

const corrected = "Compare normalized dimensions";

function expectOrdinary(body: string) {
	expect(body).toContain(relevant);
	for (const text of [marker, advice, corrected]) expect(body).not.toContain(text);
}

it("scans the Git index only for the two authenticated selections around notification", async () => {
	const { captureLesson, fresh, bodies, cwd, agentDir, project } = fixture();
	childProcess.execFileSync("git", ["init", "-q", "--template="], {
		cwd,
		env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
	});
	writeFileSync(
		join(agentDir, "settings.json"),
		JSON.stringify({
			subagentExecutionMode: "managed",
			subagentTasks: {
				observeLearning: true,
				reflectAfterRecheck: true,
				captureLessons: true,
				recallLessons: true,
			},
		}),
	);
	const owner = await captureLesson();
	await owner.prompt(`/learning accept ${owner.id}`);
	const exec = vi.mocked(childProcess.execFileSync);
	const launches = () => exec.mock.calls.filter(([file]) => file === "git");
	exec.mockClear();
	await owner.prompt(relevant);
	expectOrdinary(bodies[0]);
	expect(launches()).toHaveLength(0);
	await owner.prompt("/learning disclose");
	await owner.session.shutdown();

	let atNotice = 0;
	let tamper = false;
	const root = await fresh(undefined, cwd, () => {
		atNotice = launches().length;
		if (tamper) writeFileSync(project, "{}");
	});
	exec.mockClear();
	await root.prompt(relevant);
	expect(bodies[1]).toContain(advice);
	const calls = launches();
	expect(calls.length).toBeLessThanOrEqual(8);
	for (const phase of [calls.slice(0, atNotice), calls.slice(atNotice)]) {
		expect(phase.some(([, args]) => args?.includes("ls-files"))).toBe(true);
	}

	tamper = true;
	await root.prompt(relevant);
	expect(readFileSync(project, "utf8")).toBe("{}");
	expectOrdinary(bodies[2]);
});

it.each([true, false])("requires the current direct message and block after hooks (sidetask: %s)", async (sidetask) => {
	const { captureLesson, fresh, bodies, events } = fixture(sidetask);
	const owner = await captureLesson();
	await owner.prompt(`/learning accept ${owner.id}`);
	await owner.prompt("/learning disclose");
	await owner.session.shutdown();

	let mode = "intact";
	const root = await fresh((pi) => {
		pi.on("before_agent_start", () => {
			if (mode === "custom") return { message: { customType: "copy", display: false, content: relevant } };
		});
		pi.on("context", ({ messages }) => {
			if (mode === "history") return { messages: messages.slice(0, 1) };
			if (mode === "custom") return { messages: messages.filter((message) => message.role === "custom") };
			if (mode === "failure") throw new Error("synthetic context failure");
			const current = messages.at(-1)!;
			if (mode === "message") messages[messages.length - 1] = { ...current };
			if (mode === "block" && current.role === "user" && typeof current.content !== "string")
				current.content[0] = { ...current.content[0] };
			if (mode === "duplicate") messages.push(current);
			if (mode === "inject") messages.unshift(structuredClone(current));
			if (mode === "alter" && current.role === "user" && typeof current.content !== "string") {
				const block = current.content[0];
				if (block.type === "text") block.text += " changed";
			}
			return { messages: [...messages] };
		});
	});
	await root.prompt(relevant);
	expect(bodies[0]).toContain(advice);
	expect(!!root.stream.mock.calls[0][3]).toBe(sidetask);
	for (mode of ["history", "custom", "message", "block", "duplicate", "inject", "alter", "failure"]) {
		events.length = 0;
		const count = bodies.length;
		await root.prompt(relevant);
		expect(bodies, mode).toHaveLength(count + 1);
		const body = bodies[count];
		expectOrdinary(body);
		expect(events.join(" ")).not.toContain(advice);
		if (mode === "history" || mode === "custom") expect(body.split(relevant)).toHaveLength(2);
	}
});

it.each([true, false])("revokes recall for late one-shot provider hooks (sidetask: %s)", async (sidetask) => {
	const { captureLesson, fresh, bodies } = fixture(sidetask);
	const owner = await captureLesson();
	await owner.prompt(`/learning accept ${owner.id}`);
	await owner.prompt("/learning disclose");
	await owner.session.shutdown();
	let register: (headers: boolean) => void;
	const observed: string[] = [];
	const root = await fresh((pi) => {
		register = (headers) => {
			const once = () => {
				observed.push(headers ? "headers" : "payload");
				off();
			};
			const off = headers ? pi.on("before_provider_headers", once) : pi.on("before_provider_request", once);
		};
	});
	for (const headers of [true, false]) {
		root.stream.mockImplementationOnce((...args) => {
			register(headers);
			return ModelRuntime.prototype.streamSimple.call(root.session.modelRuntime, ...args);
		});
		await root.prompt(relevant);
	}
	expect(observed).toEqual(["headers", "payload"]);
	expect(bodies).toHaveLength(2);
	bodies.forEach(expectOrdinary);
});

it("withholds pending and rejected advice even with disclosure", async () => {
	const { captureLesson, bodies, events } = fixture();
	const { prompt, id } = await captureLesson();
	await prompt("/learning disclose");
	expect(events.at(-1)).toContain("Disclosure bound");
	await prompt(relevant);
	await prompt(`/learning reject ${id}`);
	expect(events.at(-1)).toContain("rejected");
	await prompt(relevant);
	expect(bodies).toHaveLength(2);
	bodies.forEach(expectOrdinary);
});

it("requires disclosure and renewed approval, then forgets the replacement across saved roots", async () => {
	const { captureLesson, fresh, bodies, project } = fixture();
	const a = await captureLesson();
	await a.prompt(`/learning accept ${a.id}`);
	await a.prompt(relevant);
	expectOrdinary(bodies[0]);
	await a.prompt("/learning disclose");
	await a.prompt(relevant);
	expect(bodies[1]).toContain(advice);
	await a.prompt(`/learning correct ${a.id} asset scale | Dimensions differed | ${corrected} | Cause uncertain`);
	await a.prompt(relevant);
	expectOrdinary(bodies[2]);
	await a.prompt(`/learning accept ${a.id}`);
	await a.session.shutdown();
	const b = await fresh();
	await b.prompt(relevant);
	expect(bodies[3]).toContain(marker);
	expect(bodies[3]).toContain(corrected);
	expect(bodies[3]).not.toContain(advice);
	const approved = readFileSync(project, "utf8");
	expect(approved).toContain(corrected);
	await b.prompt(`/learning forget ${a.id}`);
	await b.session.shutdown();
	expect(JSON.parse(readFileSync(project, "utf8"))).toEqual({ version: 1, lessons: [] });
	await (await fresh()).prompt(relevant);
	expectOrdinary(bodies[4]);
	writeFileSync(project, approved);
	await (await fresh()).prompt(relevant);
	expect(bodies).toHaveLength(6);
	expectOrdinary(bodies[5]);
	expect(readFileSync(project, "utf8")).toBe(approved);
});

it.each(["silence", "revoke"])("aborts another session's pending disclosure on %s despite damage", async (action) => {
	const { captureLesson, fresh, project, events } = fixture();
	const owner = await captureLesson();
	const peer = await fresh();
	let aborted = false;
	vi.spyOn(owner.session.modelRuntime, "learningDisclosure").mockImplementationOnce(async (_model, _salt, signal) => {
		writeFileSync(project, "{}");
		await peer.prompt(`/learning ${action}`);
		aborted = signal?.aborted === true;
		return undefined;
	});
	await expect(owner.prompt("/learning disclose")).rejects.toThrow("Private disclosure unavailable");
	expect(events.at(-1)).toContain("withdrawn");
	expect(aborted).toBe(true);
});

it.each(["tampered", "missing", "unwritable"])("allows private withdrawal with %s project data", async (mode) => {
	const { captureLesson, fresh, bodies, events, project } = fixture();
	const owner = await captureLesson();
	await owner.prompt(`/learning accept ${owner.id}`);
	await owner.prompt("/learning disclose");
	await owner.prompt(relevant);
	expect(bodies[0]).toContain(advice);
	await owner.session.shutdown();
	const original = readFileSync(project, "utf8");
	const damaged = mode === "tampered" ? original.replace(advice, corrected) : original;
	if (mode === "tampered") {
		expect(damaged).toContain(corrected);
		writeFileSync(project, damaged);
	} else if (mode === "missing") rmSync(project);
	else chmodSync(project, 0o400);

	const root = await fresh();
	if (mode !== "unwritable") {
		await root.prompt(relevant);
		expect(bodies).toHaveLength(2);
		expectOrdinary(bodies[1]);
	}
	const revoke = mode === "missing";
	await root.prompt(revoke ? "/learning revoke" : "/learning silence");
	expect(events.at(-1)).toContain(revoke ? "Checkout grant and disclosure withdrawn" : "Disclosure withdrawn");
	await root.session.shutdown();
	if (mode === "missing") expect(existsSync(project)).toBe(false);
	else expect(readFileSync(project, "utf8")).toBe(damaged);
	if (mode === "unwritable") chmodSync(project, 0o600);
	else writeFileSync(project, original, { mode: 0o600 });
	const restored = await fresh();
	await restored.prompt("/learning status");
	expect(events.at(-1)).toContain(`Checkout grant: ${!revoke}; disclosure binding stored: false`);
	const before = bodies.length;
	await restored.prompt(relevant);
	expect(bodies).toHaveLength(before + 1);
	expectOrdinary(bodies[before]);
});

it("stops sharing when stock OAuth access changes", async () => {
	const { captureLesson, bodies, auth } = fixture(false, "oauth");
	const { prompt, id, credentials } = await captureLesson();
	await prompt(`/learning accept ${id}`);
	await prompt("/learning disclose");
	await prompt(relevant);
	expect(bodies[0]).toContain(marker);
	expect(bodies[0]).toContain(advice);
	await credentials.modify("openai", async () => ({
		type: "oauth",
		access: "changed-access",
		clientId: "issued-test-client",
		scopes: ["chatgpt.tokens.use.direct"],
		refresh: "unused",
		expires: Date.now() + 3_600_000,
	}));
	await prompt(relevant);
	expect(auth).toEqual(["Bearer synthetic-access", "Bearer changed-access"]);
	expectOrdinary(bodies[1]);
});

it.each(["trust", "disabled", "payload"])("suppresses previously authorized recall: %s", async (change) => {
	const { captureLesson, fresh, bodies, trust, cwd, agentDir } = fixture();
	const a = await captureLesson();
	await a.prompt(`/learning accept ${a.id}`);
	await a.prompt("/learning disclose");
	await a.prompt(relevant);
	expect(bodies[0]).toContain(marker);
	await a.session.shutdown();
	if (change === "trust") trust.set(cwd, false);
	if (change === "disabled") {
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				subagentExecutionMode: "managed",
				subagentTasks: { captureLessons: true, recallLessons: false },
			}),
		);
	}
	const payloads: string[] = [];
	const b = await fresh((pi) => {
		if (change === "payload")
			pi.on("before_provider_request", (event) => {
				payloads.push(JSON.stringify(event.payload));
			});
	});
	await b.prompt(relevant);
	expect(bodies).toHaveLength(2);
	expectOrdinary(bodies[1]);
	if (change === "payload") {
		expect(payloads).toHaveLength(1);
		expectOrdinary(payloads[0]);
	}
});

it("does not send advice after models.json changes without a runtime refresh", async () => {
	const { captureLesson, bodies, agentDir } = fixture(false, "chat");
	const { prompt, id } = await captureLesson();
	await prompt(`/learning accept ${id}`);
	await prompt("/learning disclose");
	await prompt(relevant);
	expect(bodies[0]).toContain(advice);
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: {} }));
	await prompt(relevant);
	expectOrdinary(bodies[1]);
});

it("replays only ordinary idle bytes both before and after disclosure withdrawal", async () => {
	const { captureLesson, fresh, bodies, events } = fixture(false, "chat");
	const a = await captureLesson();
	await a.prompt(`/learning accept ${a.id}`);
	await a.prompt("/learning disclose");
	await a.session.shutdown();
	const { prompt, session, stream } = await fresh((pi) => {
		pi.on("cache_warming_decision", () => ({ action: "warm" }));
	});
	vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
	await prompt(relevant);
	expect(bodies[0]).toContain(marker);
	expect(bodies[0]).toContain(advice);
	for (const index of [1, 2]) {
		if (index === 2) {
			await prompt("/learning silence");
			expect(events.at(-1)).toContain("Disclosure withdrawn");
		}
		expect(session.cacheWarmingStatus).toMatchObject({ state: "scheduled", decision: { phase: "idle" } });
		await vi.advanceTimersByTimeAsync(270_000);
		expect(bodies).toHaveLength(index + 1);
		expectOrdinary(bodies[index]);
		const replay = stream.mock.calls[index];
		expect(replay[2]).toMatchObject({ disableContinuation: true, maxTokens: 1 });
		expect(replay[5]).toBeUndefined();
		expectOrdinary(JSON.stringify(replay[1]));
	}
	await prompt(relevant);
	expect(bodies).toHaveLength(4);
	expectOrdinary(bodies[3]);
});
