import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	fauxAssistantMessage,
	fauxToolCall,
	getCurrentSystemPrompt,
	getCurrentTools,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { emitSessionShutdownEvent } from "../../src/core/extensions/runner.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { builtInExtensions } from "../../src/extensions/index.ts";
import { createCoopExtension } from "../../src/extensions/zz-coop/index.ts";
import { CoopState } from "../../src/extensions/zz-coop/state.ts";
import { createHarness, createTestUiContext, type Harness } from "./harness.ts";

async function until(check: () => boolean, description: string): Promise<void> {
	for (let attempt = 0; attempt < 500; attempt += 1) {
		if (check()) return;
		await delay(10);
	}
	throw new Error(`Timed out waiting for ${description}`);
}

async function createRealSession(harness: Harness, name: string) {
	const cwd = join(realpathSync(harness.tempDir), name);
	mkdirSync(cwd, { recursive: true });
	const trust = new AbortController();
	const { modelRuntime, resourceLoader } = harness.session;
	const model = harness.getModel();
	const { session } = await createAgentSession({
		cwd,
		agentDir: harness.tempDir,
		modelRuntime,
		resourceLoader,
		model: modelRuntime.getModel(model.provider, model.id)!,
		sessionManager: SessionManager.inMemory(cwd),
		subagentHost: "interactive",
		authorizeCustomAgentProject: () => ({ signal: trust.signal, isTrusted: () => true }),
		settingsManager: SettingsManager.inMemory(),
	});
	return { session, cwd, trust };
}

async function assertPortIsAvailable(port: number): Promise<void> {
	const server = createServer();
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(port, "127.0.0.1", resolve);
	});
	await new Promise<void>((resolve, reject) => {
		server.close((error) => (error ? reject(error) : resolve()));
	});
}

function providerToolNames(context: TranscriptContext): string[] {
	return getCurrentTools(context.messages).map((tool) => tool.name);
}

async function shutdownSession(session: Awaited<ReturnType<typeof createRealSession>>["session"]): Promise<void> {
	await session.abort();
	await emitSessionShutdownEvent(session.extensionRunner, { type: "session_shutdown", reason: "quit" });
	await session.shutdown();
}

test("bundled zz-coop delegates between real sessions without sharing worker history", async () => {
	const registryEntry = builtInExtensions.find((extension) => extension.name === "zz-coop");
	expect(registryEntry).toMatchObject({ replaceable: true, builtin: true });
	const extensionFactories = builtInExtensions.map((extension) =>
		extension === registryEntry ? { ...extension, factory: createCoopExtension(10, 10) } : extension,
	);
	const hostRun = await createHarness({
		provider: "zz-host-faux",
		models: [{ id: "controller", contextWindow: 50_000 }],
		extensionFactories,
	});
	let startLocalFollowUp = false;
	const workerRun = await createHarness({
		provider: "zz-worker-faux",
		models: [{ id: "worker", contextWindow: 50_000 }],
		extensionFactories: [
			...extensionFactories,
			(pi) => {
				pi.on("agent_settled", () => {
					if (!startLocalFollowUp) return;
					startLocalFollowUp = false;
					pi.sendMessage(
						{ customType: "local", content: "local follow-up", display: false },
						{ triggerTurn: true },
					);
				});
			},
		],
	});
	let host: Awaited<ReturnType<typeof createRealSession>> | undefined;
	let worker: Awaited<ReturnType<typeof createRealSession>> | undefined;
	let hostStopped = false;
	let workerStopped = false;
	const stopHost = async () => {
		if (!host || hostStopped) return;
		hostStopped = true;
		await shutdownSession(host.session);
	};
	const stopWorker = async () => {
		if (!worker || workerStopped) return;
		workerStopped = true;
		await shutdownSession(worker.session);
	};
	let cleaned = false;
	const cleanup = async () => {
		if (cleaned) return;
		cleaned = true;
		try {
			await Promise.all([stopWorker(), stopHost()]);
		} finally {
			worker?.trust.abort();
			host?.trust.abort();
			workerRun.cleanup();
			hostRun.cleanup();
		}
	};
	onTestFinished(cleanup);

	host = await createRealSession(hostRun, "controller-project");
	worker = await createRealSession(workerRun, "worker-project");
	writeFileSync(join(host.cwd, "shared.txt"), "HOST_ONLY_FIXTURE");
	writeFileSync(join(worker.cwd, "shared.txt"), "WORKER_TOOL_OUTPUT_ONLY");
	const hostNotify = vi.fn();
	const workerNotify = vi.fn();
	await host.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ notify: hostNotify }) });
	await worker.session.bindExtensions({ mode: "tui", uiContext: createTestUiContext({ notify: workerNotify }) });

	expect(host.cwd).not.toBe(worker.cwd);
	expect(host.session.getActiveToolNames()).not.toContain("zz_coop");
	expect(worker.session.getActiveToolNames()).not.toContain("zz_coop");
	expect(hostRun.getPendingResponseCount()).toBe(0);
	expect(workerRun.getPendingResponseCount()).toBe(0);

	const hostRequests: TranscriptContext[] = [];
	const workerRequests: TranscriptContext[] = [];
	const releaseReply = Promise.withResolvers<void>();
	const releaseLocal = Promise.withResolvers<void>();
	let localWaiting = false;
	workerRun.setResponses([
		(context) => {
			workerRequests.push(context);
			return fauxAssistantMessage("UNRELATED_LOCAL_ANSWER");
		},
		(context) => {
			workerRequests.push(context);
			return fauxAssistantMessage([fauxToolCall("read", { path: "shared.txt" })], { stopReason: "toolUse" });
		},
		async (context) => {
			workerRequests.push(context);
			await releaseReply.promise;
			startLocalFollowUp = true;
			return fauxAssistantMessage("VISIBLE_WORKER_MARKER");
		},
		fauxAssistantMessage([fauxToolCall("write", { path: "local.txt", content: "local only" })], {
			stopReason: "toolUse",
		}),
		async () => {
			localWaiting = true;
			await releaseLocal.promise;
			return fauxAssistantMessage("DEFERRED_LOCAL_ANSWER");
		},
	]);
	hostRun.setResponses([
		(context) => {
			hostRequests.push(context);
			return fauxAssistantMessage("HOST_PRIVATE_REVIEW_MARKER");
		},
	]);

	await worker.session.prompt("Local work that must remain in the worker history");
	await host.session.prompt("/zz-coop host 127.0.0.1 0");
	const address = /Hosting zz-coop at (127\.0\.0\.1:\d+)/.exec(String(hostNotify.mock.lastCall?.[0]))?.[1];
	if (!address) throw new Error(`Host did not report a loopback address: ${String(hostNotify.mock.lastCall?.[0])}`);
	const port = Number(address.split(":")[1]);
	await worker.session.prompt(`/zz-coop join ${address} worker-backend`);
	expect(host.session.getActiveToolNames()).toContain("zz_coop");
	expect(worker.session.getActiveToolNames()).not.toContain("zz_coop");
	expect(worker.session.getCallableToolNames()).not.toContain("zz_coop");

	await host.session.prompt("/zz-coop members");
	const members = String(hostNotify.mock.lastCall?.[0]);
	const memberId = /\s·\s([0-9a-f-]+)\s·\sonline/.exec(members)?.[1];
	expect(members).toContain("worker-backend");
	if (!memberId) throw new Error(`Host did not report an online worker id: ${members}`);
	const poll = vi.spyOn(CoopState.prototype, "poll");
	try {
		await host.session.prompt(`/zz-coop delegate ${memberId} Read shared.txt and report completion`);
		await until(
			() =>
				poll.mock.results.some(
					(result) =>
						result.type === "return" &&
						result.value.jobs[0]?.progress?.lastTool === "read" &&
						result.value.jobs[0].progress.activeTools === 0,
				),
			"host progress after the worker read, before the final reply",
		);
		expect(hostRequests).toHaveLength(0);
		releaseReply.resolve();
		await until(
			() => localWaiting && host.session.getLastAssistantText() === "HOST_PRIVATE_REVIEW_MARKER",
			"delegated reply delivered while a deferred local turn is still running",
		);
		expect(JSON.stringify(poll.mock.calls.map(([, progress]) => progress))).not.toContain("write");
	} finally {
		poll.mockRestore();
		releaseReply.resolve();
		releaseLocal.resolve();
	}
	await until(() => worker.session.getLastAssistantText() === "DEFERRED_LOCAL_ANSWER", "local turn completion");
	await delay(80);

	expect(hostRequests).toHaveLength(1);
	expect(workerRequests).toHaveLength(3);
	expect(getCurrentSystemPrompt(hostRequests[0].messages)).toContain("This session is hosting zz-coop workers");
	expect(providerToolNames(hostRequests[0])).toContain("zz_coop");
	expect(providerToolNames(workerRequests[1])).not.toContain("zz_coop");
	expect(providerToolNames(workerRequests[2])).not.toContain("zz_coop");
	expect(getCurrentSystemPrompt(workerRequests[1].messages)).not.toContain("This session is hosting zz-coop workers");

	const hostHistory = JSON.stringify(host.session.messages);
	const workerHistory = JSON.stringify(worker.session.messages);
	expect(workerHistory).toContain("Read shared.txt and report completion");
	expect(workerHistory).toContain("WORKER_TOOL_OUTPUT_ONLY");
	expect(workerHistory).toContain("VISIBLE_WORKER_MARKER");
	expect(worker.session.messages.filter((message) => message.role === "user")).toHaveLength(1);
	expect(host.session.messages.filter((message) => message.role === "user")).toHaveLength(0);
	expect(hostHistory).toContain("VISIBLE_WORKER_MARKER");
	expect(hostHistory).toContain("HOST_PRIVATE_REVIEW_MARKER");
	expect(hostHistory).not.toContain("UNRELATED_LOCAL_ANSWER");
	expect(hostHistory).not.toContain("DEFERRED_LOCAL_ANSWER");
	expect(hostHistory).not.toContain("WORKER_TOOL_OUTPUT_ONLY");
	expect(hostHistory).not.toContain("HOST_ONLY_FIXTURE");
	expect(workerHistory).not.toContain("HOST_PRIVATE_REVIEW_MARKER");
	expect(workerHistory).not.toContain("HOST_ONLY_FIXTURE");
	expect(hostRun.getPendingResponseCount()).toBe(0);
	expect(workerRun.getPendingResponseCount()).toBe(0);

	await worker.session.reload();
	expect(worker.session.getActiveToolNames()).not.toContain("zz_coop");
	expect(JSON.stringify(worker.session.messages)).toContain("VISIBLE_WORKER_MARKER");
	await worker.session.prompt("/zz-coop status");
	expect(String(workerNotify.mock.lastCall?.[0])).toContain("No active zz-coop session");

	await stopHost();
	expect(host.session.getActiveToolNames()).not.toContain("zz_coop");
	await assertPortIsAvailable(port);
	await cleanup();
	expect(existsSync(host.cwd)).toBe(false);
	expect(existsSync(worker.cwd)).toBe(false);
});
