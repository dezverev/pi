import type { AgentTool } from "@earendil-works/pi-agent-core";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHarness, getAssistantTexts, getUserTexts, type Harness } from "./harness.ts";

const idleMessage = (suffix = "job") => ({
	customType: "idle-test",
	content: `delegated ${suffix}`,
	display: true,
	details: { suffix },
});

async function createWaitingHarness(extensionFactories: Array<(pi: ExtensionAPI) => void> = []): Promise<{
	harness: Harness;
	release: () => void;
	waitForToolStart: Promise<void>;
}> {
	let releaseTool: (() => void) | undefined;
	const toolRelease = new Promise<void>((resolve) => {
		releaseTool = resolve;
	});
	const waitTool: AgentTool = {
		name: "wait",
		label: "Wait",
		description: "Wait for release",
		parameters: Type.Object({}),
		execute: async () => {
			await toolRelease;
			return { content: [{ type: "text", text: "released" }], details: {} };
		},
	};
	const harness = await createHarness({ tools: [waitTool], extensionFactories });
	const waitForToolStart = new Promise<void>((resolve) => {
		const unsubscribe = harness.session.subscribe((event) => {
			if (event.type === "tool_execution_start" && event.toolName === "wait") {
				unsubscribe();
				resolve();
			}
		});
	});
	return { harness, release: () => releaseTool?.(), waitForToolStart };
}

describe("AgentSession tryRunIdleMessage", () => {
	const harnesses: Harness[] = [];

	afterEach(() => {
		while (harnesses.length > 0) harnesses.pop()?.cleanup();
	});

	it("awaits an admitted visible custom turn from a live command context", async () => {
		let submission: Promise<boolean> | undefined;
		let accepted: boolean | undefined;
		const waiting = await createWaitingHarness([
			(pi) => {
				pi.registerCommand("delegate", {
					description: "Delegate a test turn",
					handler: async (_args, ctx) => {
						submission = ctx.tryRunIdleMessage(idleMessage());
						accepted = await submission;
					},
				});
			},
		]);
		const { harness, waitForToolStart, release } = waiting;
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("delegated response"),
		]);

		const command = harness.session.prompt("/delegate");
		await waitForToolStart;
		expect(accepted).toBeUndefined();
		expect(harness.session.messages.some((message) => message.role === "custom")).toBe(true);

		release();
		await command;
		expect(await submission).toBe(true);
		expect(accepted).toBe(true);
		expect(getAssistantTexts(harness)).toEqual(["", "delegated response"]);
	});

	it("marks only custom prompts enqueued as steering or follow-up as queued input", async () => {
		const starts = new Map<string, true | undefined>();
		const waiting = await createWaitingHarness([
			(pi) => {
				pi.on("before_agent_start", () => ({
					message: {
						customType: "visible-context",
						content: "visible before-agent context",
						display: true,
						details: undefined,
					},
				}));
				pi.on("message_start", (event) => {
					if (event.message.role === "custom") starts.set(event.message.customType, event.queuedInput);
				});
			},
		]);
		const { harness, waitForToolStart, release } = waiting;
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("steering response"),
			fauxAssistantMessage("follow-up response"),
		]);

		const run = harness.session.sendCustomMessage(idleMessage("initial"), { triggerTurn: true });
		await waitForToolStart;
		await harness.session.sendCustomMessage(
			{ customType: "queued-steering", content: "hidden steering", display: false, details: undefined },
			{ deliverAs: "steer" },
		);
		await harness.session.sendCustomMessage(
			{ customType: "queued-follow-up", content: "hidden follow-up", display: false, details: undefined },
			{ deliverAs: "followUp" },
		);
		release();
		await run;

		expect(starts.has("idle-test")).toBe(true);
		expect(starts.has("visible-context")).toBe(true);
		expect(starts.get("idle-test")).toBeUndefined();
		expect(starts.get("visible-context")).toBeUndefined();
		expect(starts.get("queued-steering")).toBe(true);
		expect(starts.get("queued-follow-up")).toBe(true);
	});

	it("returns false without transcript or queue input while the agent is busy", async () => {
		let accepted: boolean | undefined;
		const waiting = await createWaitingHarness([
			(pi) => {
				pi.registerCommand("delegate", {
					description: "Delegate a test turn",
					handler: async (_args, ctx) => {
						accepted = await ctx.tryRunIdleMessage(idleMessage());
					},
				});
			},
		]);
		const { harness, waitForToolStart, release } = waiting;
		harnesses.push(harness);
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("original response"),
		]);

		const original = harness.session.prompt("original");
		await waitForToolStart;
		await harness.session.prompt("/delegate busy");

		expect(accepted).toBe(false);
		expect(harness.session.pendingMessageCount).toBe(0);
		expect(harness.session.messages.some((message) => message.role === "custom")).toBe(false);
		expect(getUserTexts(harness)).toEqual(["original"]);

		release();
		await original;
		expect(getAssistantTexts(harness)).toEqual(["", "original response"]);
	});

	it("claims admission synchronously before asynchronous run preflight", async () => {
		let enteredPreflight: (() => void) | undefined;
		let releasePreflight: (() => void) | undefined;
		const entered = new Promise<void>((resolve) => {
			enteredPreflight = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			releasePreflight = resolve;
		});
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("before_agent_start", async (event) => {
						if (event.messageType !== "custom") return;
						enteredPreflight?.();
						await gate;
					});
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("first run")]);
		const ctx = harness.session.extensionRunner.createCommandContext();

		const first = ctx.tryRunIdleMessage(idleMessage("first"));
		await entered;
		const second = ctx.tryRunIdleMessage(idleMessage("second"));
		expect(await second).toBe(false);

		releasePreflight?.();
		expect(await first).toBe(true);
		expect(
			harness.session.messages.filter((message) => message.role === "custom").map((message) => message.content),
		).toEqual(["delegated first"]);
	});

	it("rejects admission during prompt preflight without changing the prompt", async () => {
		let enteredInput: (() => void) | undefined;
		let releaseInput: (() => void) | undefined;
		const entered = new Promise<void>((resolve) => {
			enteredInput = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			releaseInput = resolve;
		});
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("input", async (event) => {
						if (event.text !== "preflight") return { action: "continue" };
						enteredInput?.();
						await gate;
						return { action: "continue" };
					});
				},
			],
		});
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("preflight response")]);

		const prompt = harness.session.prompt("preflight");
		await entered;
		const accepted = await harness.session.extensionRunner
			.createCommandContext()
			.tryRunIdleMessage(idleMessage("blocked"));
		expect(accepted).toBe(false);
		expect(getUserTexts(harness)).toEqual([]);

		releaseInput?.();
		await prompt;
		expect(getUserTexts(harness)).toEqual(["preflight"]);
		expect(harness.session.messages.some((message) => message.role === "custom")).toBe(false);
	});

	it("rejects admission while queue input is still running through preflight", async () => {
		let enteredInput: (() => void) | undefined;
		let releaseInput: (() => void) | undefined;
		const entered = new Promise<void>((resolve) => {
			enteredInput = resolve;
		});
		const gate = new Promise<void>((resolve) => {
			releaseInput = resolve;
		});
		const harness = await createHarness({
			extensionFactories: [
				(pi) => {
					pi.on("input", async (event) => {
						if (event.text !== "queue in flight") return { action: "continue" };
						enteredInput?.();
						await gate;
						return { action: "continue" };
					});
				},
			],
		});
		harnesses.push(harness);

		const queued = harness.session.followUp("queue in flight");
		await entered;
		const accepted = await harness.session.extensionRunner
			.createCommandContext()
			.tryRunIdleMessage(idleMessage("queue blocked"));
		expect(accepted).toBe(false);

		releaseInput?.();
		await queued;
		expect(harness.session.getFollowUpMessages()).toEqual(["queue in flight"]);
		expect(harness.session.agent.hasQueuedMessages()).toBe(true);
	});

	it("honors pending next-turn messages and the optional frontend admission predicate", async () => {
		const pendingHarness = await createHarness();
		harnesses.push(pendingHarness);
		await pendingHarness.session.sendCustomMessage(idleMessage("next turn"), { deliverAs: "nextTurn" });
		const pendingCtx = pendingHarness.session.extensionRunner.createCommandContext();
		expect(await pendingCtx.tryRunIdleMessage(idleMessage("admission"))).toBe(false);
		expect(pendingHarness.getPendingResponseCount()).toBe(0);
		expect(pendingHarness.session.messages.some((message) => message.role === "custom")).toBe(false);

		const frontendHarness = await createHarness();
		harnesses.push(frontendHarness);
		let frontendIdle = false;
		await frontendHarness.session.bindExtensions({
			commandContextActions: {
				waitForIdle: () => frontendHarness.session.waitForIdle(),
				isIdleMessageAdmissible: () => frontendIdle,
				newSession: async () => ({ cancelled: false }),
				fork: async () => ({ cancelled: false }),
				navigateTree: async () => ({ cancelled: false }),
				switchSession: async () => ({ cancelled: false }),
				reload: async () => {},
			},
		});
		frontendHarness.setResponses([fauxAssistantMessage("frontend ready")]);
		const frontendCtx = frontendHarness.session.extensionRunner.createCommandContext();
		expect(await frontendCtx.tryRunIdleMessage(idleMessage("frontend blocked"))).toBe(false);
		expect(frontendHarness.getPendingResponseCount()).toBe(1);
		frontendIdle = true;
		expect(await frontendCtx.tryRunIdleMessage(idleMessage("frontend accepted"))).toBe(true);
		expect(getAssistantTexts(frontendHarness)).toEqual(["frontend ready"]);
	});

	it("rejects failed preflight and detaches cancellation before releasing admission", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		vi.spyOn(harness.session.modelRuntime, "hasConfiguredAuth").mockReturnValueOnce(false);
		vi.spyOn(harness.session.modelRuntime, "checkAuth").mockResolvedValueOnce(undefined);
		harness.setResponses([fauxAssistantMessage("recovered")]);
		const ctx = harness.session.extensionRunner.createCommandContext();
		const controller = new AbortController();
		const removeAbortListener = vi.spyOn(controller.signal, "removeEventListener");
		const prototype = Object.getPrototypeOf(harness.session);
		const getIsIdle = Object.getOwnPropertyDescriptor(prototype, "isIdle")?.get;
		let cleanupBeforeIdleRelease: boolean | undefined;
		vi.spyOn(harness.session, "isIdle", "get").mockImplementation(() => {
			const idle = getIsIdle?.call(harness.session) ?? false;
			if (idle && cleanupBeforeIdleRelease === undefined)
				cleanupBeforeIdleRelease = removeAbortListener.mock.calls.length > 0;
			return idle;
		});

		await expect(ctx.tryRunIdleMessage(idleMessage("failed"), controller.signal)).rejects.toThrow(/API key/u);
		expect(cleanupBeforeIdleRelease).toBe(true);
		expect(harness.session.isIdle).toBe(true);
		expect(harness.session.pendingMessageCount).toBe(0);
		expect(harness.session.messages).toEqual([]);

		expect(await ctx.tryRunIdleMessage(idleMessage("retry"))).toBe(true);
		expect(getAssistantTexts(harness)).toEqual(["recovered"]);
	});

	it("rejects a pre-aborted signal before adding transcript or network input", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("must not run")]);
		const controller = new AbortController();
		controller.abort();

		await expect(
			harness.session.extensionRunner.createCommandContext().tryRunIdleMessage(idleMessage(), controller.signal),
		).rejects.toThrow();
		expect(harness.session.messages).toEqual([]);
		expect(harness.getPendingResponseCount()).toBe(1);
	});

	it("cancels through Session.abort without restoring or draining user queues", async () => {
		const waiting = await createWaitingHarness();
		const { harness, waitForToolStart, release } = waiting;
		harnesses.push(harness);
		const restoreAbort = vi.fn();
		await harness.session.bindExtensions({ abortHandler: restoreAbort });
		harness.setResponses([
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("next response"),
		]);
		const controller = new AbortController();
		const run = harness.session.extensionRunner
			.createCommandContext()
			.tryRunIdleMessage(idleMessage("cancel"), controller.signal);
		await waitForToolStart;
		await harness.session.followUp("keep this queued");

		controller.abort();
		release();
		expect(await run).toBe(true);
		expect(restoreAbort).not.toHaveBeenCalled();
		expect(harness.session.getFollowUpMessages()).toEqual(["keep this queued"]);
		expect(harness.session.pendingMessageCount).toBe(1);

		harness.session.clearQueue();
		harness.setResponses([fauxAssistantMessage("next response")]);
		await harness.session.prompt("after cancellation");
		expect(getAssistantTexts(harness)).toContain("next response");
	});

	it("removes cancellation ownership before agent_settled can start a newer turn", async () => {
		const waiting = await createWaitingHarness([
			(pi) => {
				pi.on("agent_settled", async (event) => {
					if (event.aborted || replacementStarted) return;
					replacementStarted = true;
					await replacementSession?.prompt("newer user turn");
				});
			},
		]);
		const { harness, waitForToolStart, release } = waiting;
		harnesses.push(harness);
		let replacementStarted = false;
		let replacementSession: Harness["session"] | undefined;
		replacementSession = harness.session;
		harness.setResponses([
			fauxAssistantMessage("delegated settled"),
			fauxAssistantMessage(fauxToolCall("wait", {}), { stopReason: "toolUse" }),
			fauxAssistantMessage("newer completed"),
		]);
		const controller = new AbortController();
		const delegated = harness.session.extensionRunner
			.createCommandContext()
			.tryRunIdleMessage(idleMessage("old owner"), controller.signal);

		await waitForToolStart;
		controller.abort();
		release();
		expect(await delegated).toBe(true);
		expect(getUserTexts(harness)).toEqual(["newer user turn"]);
		expect(getAssistantTexts(harness)).toEqual(["delegated settled", "", "newer completed"]);
	});

	it("fails closed for a stale command context", async () => {
		const harness = await createHarness();
		harnesses.push(harness);
		harness.setResponses([fauxAssistantMessage("must not run")]);
		const ctx = harness.session.extensionRunner.createCommandContext();
		harness.session.extensionRunner.invalidate();

		await expect(ctx.tryRunIdleMessage(idleMessage("stale"))).rejects.toThrow("stale");
		expect(harness.session.messages).toEqual([]);
		expect(harness.getPendingResponseCount()).toBe(1);
	});
});
