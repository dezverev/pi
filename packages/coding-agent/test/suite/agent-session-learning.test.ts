import { createHash } from "node:crypto";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { LessonStore } from "../../src/core/learning/store.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { createCustomAgentProjectAuthorizer, ProjectTrustStore } from "../../src/core/trust-manager.ts";
import { createHarness, createTestUiContext } from "./harness.ts";

const note = "asset scale | Export bounds differed | Check decoded bounds | Cause uncertain";
const fresh = "asset dimensions | Output size differed | Compare dimensions | Cause unknown";

async function fixture(automatic = false) {
	const inputs: string[] = [];
	const run = await createHarness({
		models: [{ id: "parent", contextWindow: 50000 }],
		extensionFactories: [
			(pi) => {
				pi.on("input", async ({ text }) => {
					inputs.push(text);
				});
			},
		],
	});
	onTestFinished(run.cleanup);
	const base = realpathSync(run.tempDir);
	const agentDir = join(base, "profile");
	mkdirSync(agentDir, { mode: 0o700 });
	const trust = new ProjectTrustStore(agentDir);
	const learning = join(agentDir, "learning");
	const root = join(base, "checkout");
	const configure = (enabled: boolean, always = false) => {
		writeFileSync(
			join(agentDir, "settings.json"),
			JSON.stringify({
				subagentExecutionMode: "managed",
				subagentTasks: {
					captureLessons: enabled,
					recallLessons: enabled && !automatic,
					observeLearning: automatic,
					reflectAfterRecheck: automatic,
					backgroundExecution: automatic,
				},
				defaultProjectTrust: always ? "always" : undefined,
			}),
		);
	};
	configure(true);
	const open = async (mode: "saved" | "memory" | "approve" | "missing" | "short" = "saved", cwd = root) => {
		mkdirSync(join(cwd, ".git"), { recursive: true });
		const { modelRuntime, resourceLoader } = run.session;
		const settingsManager = SettingsManager.create(cwd, agentDir);
		const sessionManager =
			mode === "memory" ? SessionManager.inMemory(cwd) : SessionManager.create(cwd, join(agentDir, "sessions"));
		const { session } = await createAgentSession({
			cwd,
			agentDir,
			modelRuntime,
			resourceLoader,
			model: modelRuntime.getModel("faux", "parent")!,
			sessionManager,
			subagentHost: mode === "short" ? "print" : "rpc",
			authorizeCustomAgentProject:
				mode === "missing"
					? undefined
					: createCustomAgentProjectAuthorizer({
							trustStore: trust,
							cwd,
							projectTrustOverride: mode === "approve" ? true : undefined,
						}),
			settingsManager,
		});
		onTestFinished(() => session.shutdown());
		const notifications: string[] = [];
		await session.bindExtensions({
			mode: "rpc",
			uiContext: createTestUiContext({
				notify(message) {
					notifications.push(message);
				},
			}),
		});
		const entries = structuredClone(sessionManager.getEntries());
		const command = async (input: string) => {
			const dispositions: string[] = [];
			await session.prompt(input ? `/learning ${input}` : "/learning", {
				source: "rpc",
				preflightResult: (result) => dispositions.push(result),
			});
			expect(dispositions).toEqual(["handled"]);
			expect(notifications).toHaveLength(1);
			expect(inputs).toEqual([]);
			expect(session.messages).toEqual([]);
			expect(sessionManager.getEntries()).toEqual(entries);
			return notifications.pop()!;
		};
		return { session, command, settingsManager, notifications };
	};
	return { open, trust, root, learning, configure, base, agentDir, run };
}

function expectSplitCapture(root: string, learning: string, store: LessonStore) {
	const { lessons, ...authority } = store.read();
	const { scope } = authority;
	const content = readFileSync(join(root, ".zzpi", "learning", "lessons.json"), "utf8");
	expect(JSON.parse(content)).toEqual({ version: 1, lessons });
	expect(readdirSync(learning).sort()).toEqual([`${scope}.json`, `${scope}.seal`]);
	expect(JSON.parse(readFileSync(join(learning, `${scope}.json`), "utf8"))).toEqual({
		document: authority,
		checksum: expect.any(String),
	});
	expect(JSON.parse(readFileSync(join(learning, `${scope}.seal`), "utf8"))).toEqual({
		version: 1,
		scope,
		sha256: createHash("sha256").update(content).digest("hex"),
	});
}

async function recheckFixture(grant = true) {
	const { open, trust, root, run, agentDir, learning, configure } = await fixture(true);
	const { session, notifications, command } = await open();
	trust.set(root, true);
	if (grant) expect(await command("grant")).toContain("granted");
	expect(existsSync(join(root, ".zzpi", "learning"))).toBe(false);
	const store = new LessonStore(agentDir, root);
	writeFileSync(
		join(root, "package.json"),
		JSON.stringify({ scripts: { check: `node -e "process.exit(require('fs').existsSync('private.txt') ? 0 : 1)"` } }),
	);
	const check = () =>
		fauxAssistantMessage([fauxToolCall("bash", { command: "npm run check" })], { stopReason: "toolUse" });
	const attempt = async (during?: () => void, answer = "done") => {
		rmSync(join(root, "private.txt"), { force: true });
		const events: string[] = [];
		const unsubscribe = session.subscribe((event) => {
			if (event.type === "tool_execution_end" && event.toolName === "write") during?.();
			if (event.type === "task_run_outcome") events.push(event.outcome);
			if (event.type === "agent_settled") events.push(event.type);
		});
		run.setResponses([
			check(),
			fauxAssistantMessage([fauxToolCall("write", { path: "private.txt", content: "secret" })], {
				stopReason: "toolUse",
			}),
			check(),
			fauxAssistantMessage(answer),
			fauxAssistantMessage("unexpected extra call"),
		]);
		await session.prompt("attempt", { source: "rpc" });
		unsubscribe();
		expect(run.getPendingResponseCount()).toBe(1);
		expect(events).toEqual(["verified", "agent_settled"]);
		expect(JSON.stringify(session.sessionManager.getEntries())).not.toMatch(
			/Local reflection|\/learning|Merged evidence/,
		);
		return notifications.splice(0);
	};
	return { session, notifications, attempt, store, learning, configure, root };
}

test("automatic rechecks create and merge project evidence without approving or renewing it", async () => {
	const { session, notifications, attempt, store, root, learning } = await recheckFixture();
	const first = await attempt();
	expectSplitCapture(root, learning, store);
	const [lesson] = store.read().lessons;
	expect(first).toEqual([
		expect.stringContaining("same check then passed"),
		`Created lesson: pending. Review: /learning show ${lesson.id}`,
	]);
	expect(lesson).toMatchObject({ when: "npm check", status: "pending", evidence: [{ kind: "host" }] });
	expect(JSON.stringify(lesson)).not.toMatch(/secret|private.txt|npm run check/);
	await session.prompt("/learning capture npm check | @last | Compare checks | Cause unknown");
	expect(notifications.pop()).toContain("Duplicate");
	await session.prompt(`/learning accept ${lesson.id}`);
	expect(notifications.pop()).toContain(`/learning show ${lesson.id}`);
	await session.prompt(`/learning show ${lesson.id}`);
	expect(notifications.pop()).toContain("matched host occurrences: 1");
	expect((await attempt())[1]).toBe(`Merged evidence: pending. Review: /learning show ${lesson.id}`);
	expect(store.read().lessons).toMatchObject([{ status: "pending", evidence: [{ kind: "host" }, { kind: "host" }] }]);
	await session.prompt(`/learning accept ${lesson.id}`);
	expect(notifications.pop()).toContain(`/learning show ${lesson.id}`);
	await session.prompt(`/learning show ${lesson.id}`);
	expect(notifications.pop()).toContain("matched host occurrences: 2");
	await session.prompt(`/learning accept ${lesson.id}`);
	expect(notifications.pop()).toContain("active");
	const validated = store.read().lessons[0].lastValidatedAt;
	expect((await attempt())[1]).toContain("Merged evidence: active");
	expect(store.read().lessons[0].lastValidatedAt).toBe(validated);
});

test("a new grant cannot publish evidence collected under the previous grant", async () => {
	const { attempt, store, session, notifications } = await recheckFixture();
	const first = store.read().grantId;
	await attempt(() => {
		for (const granted of [false, true])
			store.update(
				false,
				(doc) => ({ ...doc, granted }),
				() => true,
			);
	});
	expect(store.read().grantId).not.toBe(first);
	expect(store.read().lessons).toEqual([]);
	await session.prompt("/learning capture npm check | @last | Check again | Cause unknown");
	expect(notifications.pop()).toContain("consent changed");
	await session.prompt("/learning revoke");
	expect(session.getLastLearningSummary()).toBeUndefined();
});

test("unresolved required delivery at settlement blocks reflection and automatic capture", async () => {
	const { attempt, session, store } = await recheckFixture();
	const tasks = session.subagentTaskManager!;
	const list = vi.spyOn(tasks, "list");
	const unsubscribe = session.subscribe((event) => {
		if (event.type !== "task_run_outcome") return;
		list.mockReturnValue([
			{
				owner: tasks.owner,
				id: "required",
				turnId: "turn",
				callId: "call",
				runId: "run",
				role: "custom_agent",
				label: "audit",
				title: "audit",
				model: "parent",
				thinking: "off",
				state: "completed",
				sequence: 1,
				detached: true,
				required: true,
				acknowledged: false,
				createdAt: Date.now(),
				childCount: 0,
				activeChildren: 0,
				children: [],
			},
		]);
	});
	try {
		expect(await attempt()).toEqual([expect.stringContaining("reflection skipped")]);
		expect(store.read().lessons).toEqual([]);
	} finally {
		unsubscribe();
		list.mockRestore();
	}
});

test.each(["absent", "late", "revoked", "disabled", "unsafe", "malformed", "busy", "incomplete"])(
	"automatic capture fails closed: %s",
	async (mode) => {
		const { attempt, store, learning, configure, root } = await recheckFixture(mode !== "absent" && mode !== "late");
		const file = () => join(learning, readdirSync(learning).find((name) => name.endsWith(".json"))!);
		if (mode === "malformed") writeFileSync(file(), "broken");
		if (mode === "busy") writeFileSync(join(learning, ".write"), "busy");
		if (mode === "unsafe") chmodSync(file(), 0o644);
		const messages = await attempt(
			() => {
				if (mode === "late" || mode === "revoked")
					store.update(
						false,
						(doc) => ({ ...doc, granted: mode === "late" }),
						() => true,
					);
				if (mode === "disabled") configure(false);
			},
			mode === "incomplete" ? " " : "done",
		);
		if (mode === "unsafe") chmodSync(file(), 0o600);
		expect(messages[0]).toContain(mode === "incomplete" ? "reflection skipped" : "same check then passed");
		if (["absent", "late", "incomplete"].includes(mode)) expect(messages).toHaveLength(1);
		else expect(messages[1]).toMatch(/^Automatic lesson capture skipped/);
		expect(messages.join(" ")).not.toMatch(/p-[a-f0-9]{16}|secret|private.txt/);
		expect(existsSync(join(root, ".zzpi", "learning"))).toBe(false);
		if (mode === "absent") expect(existsSync(learning)).toBe(false);
		else if (mode === "malformed") expect(readFileSync(file(), "utf8")).toBe("broken");
		else if (mode === "busy") expect(readFileSync(join(learning, ".write"), "utf8")).toBe("busy");
		else expect(store.read().lessons).toEqual([]);
	},
);

test("saved sessions do not share approval of a pending lesson or its replacement", async () => {
	const { open, trust, root } = await fixture();
	const owner = await open();
	trust.set(root, true);
	await owner.command("grant");
	const id = (await owner.command(`capture ${note}`)).match(/p-[a-f0-9]{16}/)?.[0];
	expect(id).toBeDefined();
	const other = await open();
	expect(await other.command(`accept ${id}`)).toContain(`/learning show ${id}`);
	expect(await other.command(`correct ${id} ${fresh}`)).toContain("pending");
	expect(await owner.command(`accept ${id}`)).toContain(`/learning show ${id}`);
	expect(await other.command(`accept ${id}`)).toContain("active");
});

test("persisted private controls review, approve, promote, replace and withdraw without dialogue", async () => {
	const { open, trust, root, configure, base, learning, agentDir } = await fixture();
	const { command } = await open();
	trust.set(root, true);
	expect(await command("")).toContain("Private /learning");
	expect(await command(`capture ${note}`)).toContain("/learning grant");
	expect(await command("grant")).toContain("Checkout granted");
	expect(await command("disclose")).toContain("verified account");
	expect(await command("status")).toContain("disclosure binding stored: false");
	expect(existsSync(join(root, ".zzpi", "learning"))).toBe(false);
	const id = (await command(`capture ${note}`)).match(/p-[a-f0-9]{16}/)?.[0];
	expect(id).toBeDefined();
	expectSplitCapture(root, learning, new LessonStore(agentDir, root));
	expect(await command(`show ${id}`)).toContain("Observed: Export bounds differed");
	expect(await command(`accept ${id}`)).toContain("active");
	expect(await command(`reinforce ${id} Another export differed`)).toContain("active");
	const other = join(base, "other");
	const second = await open("saved", other);
	trust.set(other, true);
	expect(await second.command("status")).toContain("Checkout grant: false");
	expect(await second.command(`show ${id}`)).toContain("not found");
	expect(await second.command(`capture ${note}`)).toContain("/learning grant");
	const global = (await command(`promote ${id} ${fresh}`)).match(/g-[a-f0-9]{16}/)?.[0];
	expect(global).toBeDefined();
	expect(await command(`accept ${global}`)).toContain("active");
	expect(await command(`correct ${id} ${fresh}`)).toContain("pending");
	configure(false);
	expect(await command(`accept ${id}`)).toContain("Enable captureLessons");
	trust.set(root, false);
	const disabled = await open();
	expect(await disabled.command(`show ${id}`)).toContain("Observed: Output size differed");
	expect(await disabled.command(`reject ${id}`)).toContain("rejected");
	expect(await disabled.command(`retire ${global}`)).toContain("retired");
	for (const key of [id, global]) expect(await disabled.command(`forget ${key}`)).toContain("forgotten");
	expect(await disabled.command("silence")).toContain("withdrawn");
	expect(await disabled.command("revoke")).toContain("withdrawn");
	expect(await disabled.command("status")).toContain("Checkout grant: false");
	expect(await disabled.command("list")).toContain("Project (0)\nGlobal (0)");
});

test.each(["default", "memory", "automatic", "approve", "always", "denied", "missing", "settings"] as const)(
	"%s cannot create learning data",
	async (mode) => {
		const { open, trust, root, learning, configure } = await fixture();
		configure(mode !== "default", mode === "always");
		const { command, settingsManager } = await open(
			mode === "memory" || mode === "approve" || mode === "missing" ? mode : "saved",
		);
		if (mode === "automatic") trust.setAutomatic(root, true);
		else if (mode === "denied") trust.set(root, false);
		else if (mode !== "approve" && mode !== "always") trust.set(root, true);
		if (mode === "settings") settingsManager.setProjectTrusted(false);
		if (mode === "default") configure(true);
		expect(await command("grant")).toMatch(/Enable captureLessons|saved session|Saved project trust/);
		expect(await command(`capture ${note}`)).not.toContain("Export bounds");
		expect(existsSync(join(root, ".zzpi", "learning"))).toBe(false);
		expect(existsSync(learning)).toBe(false);
	},
);

test("saved revocation and trust signal loss across preflight block publication", async () => {
	const { open, trust, root } = await fixture();
	const { command, settingsManager } = await open();
	trust.set(root, true);
	expect(await command("grant")).toContain("granted");
	const pending = command(`capture ${note}`);
	settingsManager.setProjectTrusted(false);
	settingsManager.setProjectTrusted(true);
	expect(await pending).toContain("Saved project trust");
	const revoked = command(`capture ${note}`);
	trust.set(root, false);
	trust.set(root, true);
	expect(await revoked).toContain("Saved project trust");
	trust.set(root, false);
	expect(await command(`capture ${note}`)).toContain("Saved project trust");
	expect(await command("list")).toContain("Project (0)");
});

test("local actions reject unsupported hosts, replay, queued input, cancellation and UI replacement", async () => {
	const { open, trust, root, learning } = await fixture();
	const short = await open("short");
	const text = "/learning grant";
	await expect(short.session.prompt(text)).rejects.toThrow(/unavailable/);
	const { session, notifications } = await open();
	trust.set(root, true);
	await expect(session.prompt(text, { expandPromptTemplates: false })).rejects.toThrow(/Cannot queue/);
	await expect(session.prompt(text, { source: "extension" })).rejects.toThrow(/Cannot queue/);
	await expect(session.steer(text)).rejects.toThrow(/Cannot queue/);
	await expect(session.followUp(text)).rejects.toThrow(/Cannot queue/);
	const abort = new AbortController();
	const pending = session.prompt(text, { preflightSignal: abort.signal });
	abort.abort();
	await expect(pending).rejects.toThrow(/unavailable/);
	const rpc = session.prompt(text, { source: "rpc" });
	const stopping = session.abort();
	await expect(rpc).rejects.toThrow(/unavailable/);
	await stopping;
	expect(existsSync(learning)).toBe(false);
	const changed = session.prompt(text);
	const rebound = session.bindExtensions({ mode: "rpc", uiContext: createTestUiContext() });
	await expect(changed).rejects.toThrow(/unavailable/);
	await rebound;
	expect(notifications).toEqual([]);
	expect(existsSync(learning)).toBe(false);
});
