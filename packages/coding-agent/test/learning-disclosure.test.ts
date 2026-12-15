import fs, { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { AuthStorage } from "../src/core/auth-storage.ts";
import { runLearningCommand } from "../src/core/learning/commands.ts";
import { learningDestination } from "../src/core/learning/destination.ts";
import * as paths from "../src/core/learning/storage-paths.ts";
import { LessonStore } from "../src/core/learning/store.ts";
import { ModelRuntime } from "../src/core/model-runtime.ts";
import { DefaultResourceLoader } from "../src/core/resource-loader.ts";
import { createAgentSession } from "../src/core/sdk.ts";
import { SessionManager } from "../src/core/session-manager.ts";
import { SettingsManager } from "../src/core/settings-manager.ts";
import { createCustomAgentProjectAuthorizer, ProjectTrustStore } from "../src/core/trust-manager.ts";
import { createTestUiContext } from "./suite/harness.ts";

const key = "sk-synthetic-disclosure-only";

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

async function fixture(noContextFiles = false, memory = false) {
	for (const name of ["OPENAI_CUSTOM_HEADERS", "OPENAI_ORG_ID", "OPENAI_PROJECT_ID", "OPENAI_API_KEY"])
		vi.stubEnv(name, undefined);
	const base = realpathSync(mkdtempSync(join(tmpdir(), "private-disclosure-")));
	onTestFinished(() => rmSync(base, { recursive: true, force: true }));
	const cwd = join(base, "checkout");
	mkdirSync(join(cwd, ".git"), { recursive: true });
	const agentDir = join(base, "profile");
	mkdirSync(agentDir, { mode: 0o700 });
	const configure = (recallLessons: boolean) =>
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				subagentExecutionMode: "managed",
				subagentTasks: { captureLessons: true, recallLessons },
			}),
		);
	configure(true);
	const settingsManager = SettingsManager.create(cwd, agentDir);
	const trustStore = new ProjectTrustStore(agentDir);
	trustStore.set(cwd, true);
	const credentials = AuthStorage.inMemory({ openai: { type: "api_key", key } });
	const runtime = await ModelRuntime.create({ credentials, modelsPath: null, refreshOnCreate: false });
	const model = runtime.getPhysicalModel("openai", "gpt-5.4")!;
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noContextFiles,
		noExtensions: true,
		noSkills: true,
		noPromptTemplates: true,
		noThemes: true,
	});
	await resourceLoader.reload();
	const sessionManager = memory
		? SessionManager.inMemory(cwd)
		: SessionManager.create(cwd, join(agentDir, "sessions"));
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		settingsManager,
		resourceLoader,
		modelRuntime: runtime,
		model,
		sessionManager,
		subagentHost: "rpc",
		authorizeCustomAgentProject: createCustomAgentProjectAuthorizer({ trustStore, cwd }),
	});
	onTestFinished(() => session.shutdown());
	const messages: string[] = [];
	const bind = () =>
		session.bindExtensions({
			mode: "rpc",
			uiContext: createTestUiContext({
				notify(message) {
					messages.push(message);
				},
			}),
		});
	await bind();
	const store = new LessonStore(agentDir, cwd);
	const read = vi.spyOn(credentials, "read");
	const literal = vi.spyOn(AuthStorage, "readLiteral");
	const stream = vi.spyOn(runtime, "streamSimple");
	const complete = vi.spyOn(runtime, "completeSimple");
	const entries = structuredClone(sessionManager.getEntries());
	const command = async (action: string) => {
		await session.prompt(`/learning ${action}`, { source: "rpc" });
		expect(session.messages).toEqual([]);
		expect(sessionManager.getEntries()).toEqual(entries);
		expect(messages.join(" ")).not.toMatch(/sk-synthetic|https?:|[a-f0-9]{64}|sensitive/);
		expect(read).not.toHaveBeenCalled();
		expect(stream).not.toHaveBeenCalled();
		expect(complete).not.toHaveBeenCalled();
		return messages.at(-1);
	};
	return {
		command,
		store,
		session,
		runtime,
		model,
		credentials,
		literal,
		configure,
		resourceLoader,
		bind,
		deny: () => trustStore.set(cwd, false),
	};
}

it("binds the selected physical account privately without sending a prompt", async () => {
	const { command, store, model, literal } = await fixture();
	await command("disclose");
	expect(literal).not.toHaveBeenCalled();
	expect(await command("grant")).toContain("Checkout granted");
	expect(await command("disclose")).toMatch(/openai\/gpt-5\.4.*\/learning silence/);
	const binding = store.read().disclosure!;
	expect(binding).toEqual(learningDestination(model, "stored credential", key, binding.salt));
	await command("silence");
	expect(store.read().disclosure).toBeUndefined();
});

it.each(["silence", "revoke"])("keeps session %s entirely off project lessons and their seal", async (action) => {
	const { command, store } = await fixture();
	await command("grant");
	await command("capture asset scale | Export bounds differed | Check decoded bounds | Cause uncertain");
	await command("disclose");
	const projectPaths = vi.spyOn(paths, "projectPaths");
	const open = vi.spyOn(fs, "openSync");
	const opened = () => open.mock.calls.map(([path]) => String(path));
	const before = store.read();
	expect(before.disclosure).toBeDefined();
	expect(projectPaths).toHaveBeenCalled();
	expect(opened()).toContainEqual(expect.stringMatching(/lessons\.json$/));
	expect(opened()).toContainEqual(expect.stringMatching(/\.seal$/));
	projectPaths.mockClear();
	open.mockClear();

	expect(await command(action)).toContain("withdrawn");
	expect(projectPaths).not.toHaveBeenCalled();
	expect(opened()).not.toContainEqual(expect.stringMatching(/(?:lessons\.json|\.seal)$/));
	const after = store.read();
	expect(after.disclosure).toBeUndefined();
	expect(after.grantId).toBe(action === "silence" ? before.grantId : undefined);
	if (action === "silence") expect(after.consentRevision).not.toBe(before.consentRevision);
});

it("honors independent silence during account verification without shared cancellation", async () => {
	const { command, store, runtime } = await fixture();
	await command("grant");
	const grant = store.read().grantId;
	const original = runtime.learningDisclosure.bind(runtime);
	let withdrawn = false;
	vi.spyOn(runtime, "learningDisclosure").mockImplementationOnce(async (...args) => {
		const result = await original(...args);
		withdrawn = runLearningCommand("/learning silence", {
			store,
			saved: true,
			current: () => true,
			authorized: () => false,
		}).ok;
		return result;
	});
	await command("disclose");
	expect(withdrawn).toBe(true);
	expect(store.read().grantId).toBe(grant);
	expect(store.read().disclosure).toBeUndefined();
	expect(await command("disclose")).toContain("Disclosure bound");
	expect(store.read().disclosure).toBeDefined();
});

it.each(["disabled", "unknown", "unsaved", "preferences", "trust"])(
	"refuses %s authority before literal lookup",
	async (mode) => {
		const f = await fixture(mode === "disabled", mode === "unsaved");
		if (mode === "unsaved")
			f.store.update(
				false,
				(doc) => ({ ...doc, granted: true }),
				() => true,
			);
		else await f.command("grant");
		expect(f.store.read().granted).toBe(true);
		if (mode === "unknown") Object.defineProperty(f.resourceLoader, "isContextEnabled", { value: undefined });
		if (mode === "preferences") f.configure(false);
		if (mode === "trust") f.deny();
		await f.command("disclose");
		expect(f.literal).not.toHaveBeenCalled();
		expect(f.store.read().disclosure).toBeUndefined();
	},
);

it.each([
	"model",
	"account",
	"trust",
	"preferences",
	"context",
	"abort",
	"ui",
	"silence",
	"revoke",
	"newer",
	"failure",
])("vetoes a pending disclosure on %s", async (mode) => {
	const f = await fixture();
	await f.command("grant");
	const original = f.runtime.learningDisclosure.bind(f.runtime);
	let intervened = false;
	vi.spyOn(f.runtime, "learningDisclosure").mockImplementationOnce(async (...args) => {
		const result = await original(...args);
		if (!result) return;
		switch (mode) {
			case "model":
				f.session.agent.state.model = f.runtime.getModels("openai").find((m) => m.id !== f.model.id)!;
				break;
			case "account":
				await f.credentials.modify("openai", async () => ({ type: "api_key", key: "rotated" }));
				break;
			case "trust":
				f.deny();
				break;
			case "preferences":
				f.configure(false);
				break;
			case "context":
				vi.spyOn(f.resourceLoader, "isContextEnabled").mockReturnValue(false);
				break;
			case "abort":
				await f.session.abort();
				break;
			case "ui":
				await f.bind();
				break;
			case "silence":
				await f.command("silence");
				break;
			case "revoke":
				await f.command("revoke");
				await f.command("grant");
				break;
			case "newer":
				f.configure(false);
				await f.command("disclose");
				f.configure(true);
				break;
		}
		intervened = true;
		if (mode === "failure") throw new Error(`sensitive ${key}`);
		return result;
	});
	const pending = f.command("disclose");
	if (["abort", "ui", "silence", "revoke", "newer", "failure"].includes(mode))
		await expect(pending).rejects.toThrow(/^Private disclosure unavailable.*verified account\.$/);
	else expect(await pending).toMatch(/verified account|trust|authorization/);
	expect(intervened).toBe(true);
	expect(f.literal).toHaveBeenCalled();
	expect(f.store.read().disclosure).toBeUndefined();
});
