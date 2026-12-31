import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { contentText, type FauxResponseFactory, fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { expect, onTestFinished, test, vi } from "vitest";
import { DefaultResourceLoader } from "../../src/core/resource-loader.ts";
import { createAgentSession } from "../../src/core/sdk.ts";
import { SessionManager } from "../../src/core/session-manager.ts";
import { SettingsManager } from "../../src/core/settings-manager.ts";
import { IMPLEMENTATION_DOC_ROOT } from "../../src/core/subagents/implementation-docs.ts";
import { loadManaged } from "../../src/core/subagents/load-managed.ts";
import type { TaskTools } from "../../src/core/subagents/task-tools.ts";
import { createCodemodeExtension } from "../../src/extensions/codemode/index.ts";
import { createHarness } from "./harness.ts";

const role = "implementationsubagent";
const ledger = `${IMPLEMENTATION_DOC_ROOT}/ledgers/export.ledger.md`;
const request = {
	implementationDoc: `${IMPLEMENTATION_DOC_ROOT}/export.md`,
	task: "Check the export header",
	acceptanceCriteria: ["The export has the expected header"],
	focusedValidation: ["Read the export and check its header"],
};
const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
	fauxAssistantMessage([fauxToolCall(name, args)], { stopReason: "toolUse" });
const launch = (task: string) => call("task_start", { role, request: { ...request, task } });
const invalid = [
	"replace array",
	"replace block",
	"edit text",
	"replace call",
	"duplicate",
	"share array",
	"re-pair",
	"error",
	"unrelated copy",
	"edit arguments",
] as const;

type Mutation =
	| (typeof invalid)[number]
	| "copy"
	| "drop first"
	| "drop all"
	| "throw first"
	| "throw all"
	| "replace first"
	| "omit"
	| "omit twice"
	| "redact first"
	| "redact latest"
	| "duplicate text"
	| "shrink batch"
	| "edit boundary"
	| "shrink boundary"
	| "keep middle";

async function deliverySession(mutation: Mutation = "copy", codemode: boolean | "only" = false) {
	const harness = await createHarness({ models: [{ id: "parent", input: ["text"] }] });
	onTestFinished(harness.cleanup);
	const cwd = harness.tempDir;
	const agentDir = join(cwd, "agent");
	const profile = join(agentDir, "subagents", role);
	mkdirSync(profile, { recursive: true });
	mkdirSync(join(cwd, ".git"));
	mkdirSync(join(cwd, IMPLEMENTATION_DOC_ROOT), { recursive: true });
	writeFileSync(join(cwd, request.implementationDoc), "Approved design");
	const model = harness.getModel();
	const provider = { baseUrl: model.baseUrl, api: harness.faux.api, apiKey: "faux-key", models: harness.models };
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { [model.provider]: provider } }));
	writeFileSync(
		join(profile, "settings.json"),
		JSON.stringify({ defaultProvider: model.provider, defaultModel: model.id }),
	);
	const settingsManager = SettingsManager.inMemory({
		subagentExecutionMode: "managed",
		subagentTasks: { backgroundExecution: true, sidetask: true },
	});
	const resultName = codemode ? "codemode" : "task_result";
	const resourceLoader = new DefaultResourceLoader({
		cwd,
		agentDir,
		settingsManager,
		noExtensions: true,
		extensionFactories: [
			...(codemode ? [createCodemodeExtension(codemode === "only" ? { mode: "only" } : {})] : []),
			(pi) => {
				let dropped = false;
				pi.on("tool_result", (event) => {
					if (
						event.toolName === resultName &&
						(mutation === "throw all" || (mutation === "throw first" && !dropped))
					) {
						dropped = true;
						throw new Error("Failed to filter receipt");
					}
					if (
						event.toolName === resultName &&
						(mutation === "drop all" || (mutation === "drop first" && !dropped))
					) {
						dropped = true;
						return { content: [{ type: "text", text: "Receipt removed" }] };
					}
				});
				pi.on("turn_end", (event) => {
					if (mutation !== "edit boundary" && mutation !== "shrink boundary") return;
					if (event.message.role !== "assistant" || event.toolResults[0]?.toolName !== "task_result") return;
					const content = structuredClone(event.message.content);
					if (mutation === "shrink boundary") content.pop();
					else if (content[0]?.type === "toolCall") content[0].arguments.id = "different";
					return {
						entries: [
							{ type: "context_edit", targetId: event.messageEntryId, replacement: { content } },
							...(mutation === "shrink boundary"
								? [{ type: "context_edit" as const, targetId: event.toolResultEntryIds[1], replacement: null }]
								: []),
						],
					};
				});
				pi.on("context", (event) => {
					const messages = event.messages.map((m) =>
						m.role === "toolResult" && m.toolName === resultName ? { ...m } : m,
					);
					const reports = messages.filter((m) => m.role === "toolResult" && m.toolName === resultName);
					if (mutation === "keep middle" && reports.length === 3 && messages.at(-1) !== reports[2]) {
						for (const report of [reports[0], reports[2]])
							if (report.role === "toolResult" && report.content[0].type === "text")
								report.content[0].text = "redacted";
					}
					if (mutation === "redact first" && reports.length) {
						// Replace the old content in place on its original wrapper, not the fresh receipt.
						const index = messages.indexOf(reports[0]);
						const original = event.messages[index];
						if (original.role === "toolResult") original.content = [{ type: "text", text: "Old result omitted" }];
						messages[index] = original;
					}
					if (mutation === "redact latest" && reports.length === 2 && messages.at(-1) !== reports[1])
						return { messages: messages.filter((m) => m !== reports[1]) };
					if (mutation === "shrink batch" && reports.length) {
						const index = messages.indexOf(reports[0]);
						const assistant = messages[index - 1];
						if (assistant?.role === "assistant") assistant.content.pop();
						messages.splice(index + 1, 1);
					}
					if (mutation === "omit" || (mutation === "omit twice" && reports.length < 3))
						return { messages: messages.filter((m) => m.role !== "toolResult" || m.toolName !== resultName) };
					const result = messages.at(-1);
					if (result?.role === "toolResult" && result.toolName === resultName) {
						const assistant = messages.at(-2);
						const wait = messages.findLast((m) => m.role === "toolResult" && m.toolName === "task_wait");
						if (mutation === "replace array" || (mutation === "replace first" && !dropped)) {
							dropped = true;
							result.content = [...result.content];
						}
						if (
							mutation === "edit arguments" &&
							assistant?.role === "assistant" &&
							assistant.content[0]?.type === "toolCall"
						)
							assistant.content[0].arguments[codemode ? "code" : "id"] = "different";
						if (
							mutation === "duplicate text" &&
							result.content[0]?.type === "text" &&
							result.content[1]?.type === "text"
						)
							result.content[0].text = result.content[1].text;
						if (mutation === "replace block") result.content[0] = { ...result.content[0] };
						if (mutation === "edit text" && result.content[0].type === "text") result.content[0].text += "!";
						if (mutation === "duplicate") messages.push({ ...result });
						if (mutation === "error") result.isError = true;
						if (mutation === "share array" && wait?.role === "toolResult") wait.content = result.content;
						if (mutation === "unrelated copy" && wait?.role === "toolResult")
							messages[messages.indexOf(wait)] = { ...wait };
						if (mutation === "replace call" && assistant?.role === "assistant")
							assistant.content[0] = { ...assistant.content[0] };
						if (mutation === "re-pair" && assistant?.role === "assistant") {
							const previous = messages.filter((m) => m.role === "assistant").at(-2)!;
							previous.content = assistant.content;
							const start = messages.indexOf(previous) + 1;
							messages.splice(start, messages.length - start - 1);
						}
					}
					return { messages };
				});
			},
		],
	});
	await resourceLoader.reload();
	const { session } = await createAgentSession({
		cwd,
		agentDir,
		settingsManager,
		resourceLoader,
		sessionManager: SessionManager.inMemory(cwd),
		model,
		modelRuntime: harness.session.modelRuntime,
		subagentHost: "sdk-long-lived",
		tools: [
			role,
			"read",
			"task_start",
			"task_wait",
			"task_status",
			"task_cancel",
			"task_result",
			...(codemode ? ["codemode"] : []),
		],
	});
	onTestFinished(() => session.dispose());
	const manager = session.subagentTaskManager!;
	const acknowledge = vi.spyOn(manager, "acknowledge");
	const outcomes: ReturnType<TaskTools["outcome"]>[] = [];
	session.subscribe((event) => {
		if (event.type === "task_run_outcome") outcomes.push(event);
	});
	// The manager lists live jobs first, then retained results in completion order.
	const id = () => (manager.list().find((task) => !task.acknowledged) ?? manager.list().at(-1)!).id;
	const retrieve = () =>
		codemode
			? call("codemode", { code: `return (await tools.task_result({id:${JSON.stringify(id())}})).deliveryToken` })
			: call("task_result", { id: id() });
	const start = (task: string) =>
		codemode === "only"
			? call("codemode", {
					code: `return (await tools.task_start(${JSON.stringify({ role, request: { ...request, task } })})).deliveryToken`,
				})
			: launch(task);
	const wait = () =>
		codemode === "only"
			? call("codemode", { code: `return await tools.task_wait({ids:[${JSON.stringify(id())}]})` })
			: call("task_wait", { ids: [id()], timeoutMs: 5000 });
	const prompt = async (afterResult: FauxResponseFactory[] = [], retrieval = retrieve, workerStatus = "completed") => {
		let history = "";
		const parent = [() => start(request.task), wait, retrieval, ...afterResult];
		const respond: FauxResponseFactory = (ctx, options, state, target) => {
			const user = ctx.messages.findLast((m) => m.role === "user");
			const text = user ? contentText(user.content) : "";
			if (!text.includes("Assigned piece:"))
				return parent.shift()?.(ctx, options, state, target) ?? fauxAssistantMessage("Reviewed the export.");
			if (ctx.messages.at(-1)?.role === "user") {
				const markers =
					text.match(/<!-- implementationsubagent-confidence:[\w-]+:(?:initial|final):\d+% -->/g) ?? [];
				history += `${markers.map((m) => m.replace(/final:\d+%/, "final:85%")).join("\n")}\n`;
				return call("write", { path: ledger, content: history });
			}
			return fauxAssistantMessage(
				`## Status\n${workerStatus}\n## Confidence\n85%\n## Summary\nVerified the export.`,
			);
		};
		harness.setResponses(Array.from({ length: 14 }, () => respond));
		await session.prompt("Delegate the export checks and review the reports.");
		return session.messages.filter((m) => m.role === "toolResult");
	};
	const followUp = async (...responses: ReturnType<typeof fauxAssistantMessage>[]) => {
		const start = session.messages.length;
		harness.setResponses([...responses, fauxAssistantMessage("Done.")]);
		await session.prompt("Check the retained export handoff.");
		return session.messages.slice(start).filter((m) => m.role === "toolResult");
	};
	return { session, manager, acknowledge, outcomes, prompt, retrieve, wait, resultName, followUp, id, start };
}

// #22: the first report must still prove delivery when the next piece is issued after review.
test.each([false, true])("continues the same design across copied result wrappers (codemode: %s)", async (codemode) => {
	const run = await deliverySession("copy", codemode);
	const results = await run.prompt([
		() => call("read", { path: ledger }),
		() => launch("Check the export footer"),
		run.wait,
		run.retrieve,
	]);
	const tasks = run.manager.list();
	const completed = { detached: true, required: true, state: "completed", acknowledged: true };
	expect(tasks).toMatchObject([completed, completed]);
	expect(results.every((m) => !m.isError)).toBe(true);
	expect(run.acknowledge.mock.calls).toEqual(tasks.map(({ id }) => [id]));
	expect(run.outcomes).toMatchObject([{ outcome: "verified", ids: tasks.map(({ id }) => id) }]);
});

// #22: after task_wait, let the parent see the refusal and retry delivery before advancing the same design.
test.each([
	["drop first", "undelivered report"],
	["throw first", "undelivered report"],
	["redact first", "undelivered report"],
	["replace first", "auditable delivery path"],
] as const)("recovers in one prompt after %s and a refused launch", async (mutation, reason) => {
	const run = await deliverySession(mutation);
	const next = () => launch("Check the export footer");
	const results = await run.prompt([next, run.retrieve, next, run.wait, run.retrieve]);
	const starts = results.filter((m) => m.toolName === "task_start");
	expect(starts.map((m) => m.isError)).toEqual([false, true, false]);
	expect(contentText(starts[1].content)).toContain(reason);
	const tasks = run.manager.list();
	const accepted = { state: "completed", acknowledged: true };
	expect(tasks).toMatchObject([accepted, accepted]);
	expect(run.acknowledge.mock.calls).toEqual(tasks.map(({ id }) => [id]));
	expect(run.outcomes).toMatchObject([{ outcome: "verified", ids: tasks.map(({ id }) => id) }]);
});

// #22: persistent missing proof never acknowledges; a second failed delivery cannot buy more polls.
test.each(["diagnostic", "receipt"])("stops a repeated recovery %s", async (repeat) => {
	const run = await deliverySession("omit");
	const status = () => call("task_status", { id: run.id() });
	const next = () => launch("Check the export footer");
	const results = await run.prompt([status, run.retrieve, repeat === "diagnostic" ? next : run.retrieve]);
	expect(JSON.parse(contentText(results[3].content))).toMatchObject({ deliveryIssue: "proof_mismatch" });
	if (repeat === "diagnostic") expect(contentText(results.at(-1)!.content)).toContain("undelivered report");
	expect(run.manager.list()).toMatchObject([
		{
			state: "completed",
			acknowledged: false,
			deliveryIssue: repeat === "receipt" ? "candidate_dropped" : "proof_mismatch",
		},
	]);
	expect(run.acknowledge).not.toHaveBeenCalled();
	expect(run.outcomes).toMatchObject([
		{
			outcome: "not_verified",
			reasons: expect.arrayContaining(["repeated_empty_task_controls"]),
			guardStop: { operationCount: 6, committedLaunchCount: 1 },
		},
	]);
});

// #22: only the first drop may spend the normal attempted delivery chance. A retry must commit.
test.each(["drop all", "throw all"] as const)("stops on a second dropped retrieval: %s", async (mutation) => {
	const run = await deliverySession(mutation);
	await run.prompt([run.retrieve]);
	expect(run.manager.list()).toMatchObject([{ acknowledged: false, deliveryIssue: "candidate_dropped" }]);
	expect(run.outcomes).toMatchObject([{ guardStop: { operationCount: 4 } }]);
});

// #22: the tool-free explanation is not an extra delivery opportunity.
test("does not acknowledge the last retrieval after the guard stops", async () => {
	const run = await deliverySession("omit twice");
	await run.prompt([run.retrieve, run.retrieve]);
	expect(run.outcomes).toMatchObject([{ guardStop: { operationCount: 5 } }]);
	expect(run.acknowledge).not.toHaveBeenCalled();
});

// #22, #23: a wait and an inspection are distinct; a prior issue cannot excuse a repeated inspection.
test("does not grant a prior run's diagnostic exception", async () => {
	const run = await deliverySession("omit");
	await run.prompt();
	const id = run.id();
	await run.followUp(call("task_wait", { ids: [id] }), call("task_status", { id }), call("task_status", { id }));
	expect(run.manager.status(id)?.deliveryIssue).toBe("proof_mismatch");
	expect(run.outcomes.at(-1)).toMatchObject({ guardStop: { operationCount: 3 } });
});

// #22: real independent work resets ordinary polls but cannot refill the recovery budget.
test.each(["diagnostic", "receipt"])("does not renew the %s exception after independent work", async (repeat) => {
	const run = await deliverySession("omit");
	const status = () => call("task_status", { id: run.id() });
	await run.prompt([
		status,
		run.retrieve,
		() => call("read", { path: ledger }),
		run.retrieve,
		repeat === "diagnostic" ? status : run.retrieve,
	]);
	expect(run.acknowledge).not.toHaveBeenCalled();
	expect(run.outcomes).toMatchObject([{ guardStop: { operationCount: 2, committedLaunchCount: 0 } }]);
});

// #22: the exception is for a single direct request, not general polling or script exports.
test.each(["list", "mixed", "nested"])("stops a %s control after failed delivery", async (kind) => {
	const run = await deliverySession("omit", kind === "nested");
	await run.prompt([
		() => {
			if (kind === "list") return call("task_status", {});
			if (kind === "nested") return run.retrieve();
			const args = { id: run.id() };
			return fauxAssistantMessage([fauxToolCall("task_status", args), fauxToolCall("task_result", args)], {
				stopReason: "toolUse",
			});
		},
	]);
	expect(run.acknowledge).not.toHaveBeenCalled();
	expect(run.outcomes).toMatchObject([{ guardStop: { operationCount: kind === "mixed" ? 5 : 4 } }]);
});

// #22: a rejected implementation cannot use the accepted-handoff exception.
test("does not extend polling for a rejected implementation", async () => {
	const run = await deliverySession("omit");
	await run.prompt([() => call("task_status", { id: run.id() })], run.retrieve, "blocked");
	expect(run.manager.list()).toMatchObject([
		{ state: "blocked", acknowledged: false, deliveryIssue: "proof_mismatch" },
	]);
	expect(run.outcomes).toMatchObject([{ guardStop: { operationCount: 4 } }]);
});

// #22: repeating retrieval does not repeat work or acknowledgment.
test.each([false, true])("acknowledges repeated copied retrievals only once (codemode: %s)", async (codemode) => {
	const run = await deliverySession("copy", codemode);
	const results = await run.prompt([run.retrieve, () => call("read", { path: ledger })]);
	const reports = results.filter((m) => m.toolName === run.resultName);
	expect(reports).toHaveLength(2);
	for (const report of reports) expect(contentText(report.content)).toContain("Verified the export.");
	expect(run.manager.list()).toMatchObject([{ state: "completed", acknowledged: true }]);
	expect(run.acknowledge).toHaveBeenCalledTimes(1);
	const history = run.session.requestProvenance!.latest?.history;
	expect(history?.some((block) => block.text.includes("Verified the export."))).toBe(false);
	expect(run.outcomes).toMatchObject([{ outcome: "verified" }]);
});

// #22: retained failures are actionable without disclosing the worker input or report.
test.each([
	["drop first", "candidate_dropped", "separate successful batch"],
	["replace array", "provenance_unavailable", "restore an auditable request path"],
	["edit text", "proof_mismatch", "lacked matching task_result proof"],
	["omit", "proof_mismatch", "lacked matching task_result proof"],
	["copy", "response_unsuccessful", "unsuccessful or interrupted"],
] as const)("diagnoses %s without releasing the implementation fence", async (mutation, deliveryIssue, guidance) => {
	const run = await deliverySession(mutation);
	const interrupted = () => fauxAssistantMessage("incomplete", { stopReason: "aborted" });
	const results = await run.prompt(mutation === "copy" ? [interrupted] : []);
	const initial = contentText(results.find((m) => m.toolName === "task_wait")!.content);
	expect(JSON.parse(initial)).toMatchObject({ tasks: [{ resultAvailable: true, acknowledged: false }] });
	expect(initial).not.toContain("deliveryIssue");
	if (mutation !== "drop first") expect(contentText(results.at(-1)!.content)).toContain("Verified the export.");
	const id = run.id();
	const [status, wait, refused] = await run.followUp(
		fauxAssistantMessage(
			[
				fauxToolCall("task_status", { id }),
				fauxToolCall("task_wait", { ids: [id] }),
				fauxToolCall("task_start", { role, request }),
			],
			{ stopReason: "toolUse" },
		),
	);
	const expected = { id, resultAvailable: true, acknowledged: false, deliveryIssue };
	expect(JSON.parse(contentText(status.content))).toMatchObject(expected);
	expect(JSON.parse(contentText(wait.content))).toMatchObject({ tasks: [expected] });
	expect(refused.isError).toBe(true);
	expect(contentText(refused.content)).toContain("undelivered report");
	for (const m of [status, wait, refused]) {
		const text = contentText(m.content);
		expect(text).toContain(guidance);
		expect(text).not.toContain(request.task);
		expect(text).not.toContain("Verified the export.");
		expect(text).not.toContain("deliveryToken");
	}
	expect(run.manager.list()).toMatchObject([{ state: "completed", acknowledged: false, deliveryIssue }]);
	expect(run.acknowledge).not.toHaveBeenCalled();
});

// #22: cancelling an auditable in-flight request is not a provider configuration failure.
test("distinguishes a parent abort from missing request provenance", async () => {
	const run = await deliverySession();
	const entered = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const running = run.prompt([
		async () => {
			entered.resolve();
			await release.promise;
			return fauxAssistantMessage("late answer");
		},
	]);
	await entered.promise;
	const abort = run.session.abort();
	release.resolve();
	await Promise.all([running, abort]);
	expect(run.manager.list()).toMatchObject([{ acknowledged: false, deliveryIssue: "response_unsuccessful" }]);
});

// #22: an unauditable issuer fails before implementation reservation, with a distinct explanation.
test.each([false, true])("explains unauditable task_start (codemode: %s)", async (codemode) => {
	const run = await deliverySession("replace array", codemode);
	const code = `return (await tools.task_start(${JSON.stringify({ role, request })})).deliveryToken`;
	const results = await run.prompt([
		() => (codemode ? call("codemode", { code }) : launch("Check the export footer")),
	]);
	const refused = results.at(-1)!;
	expect(refused.toolName).toBe(codemode ? "codemode" : "task_start");
	expect(refused.isError).toBe(true);
	const reason = codemode ? run.outcomes[0].implementationBlock : contentText(refused.content);
	expect(reason).toMatch(/auditable delivery path.*provenance.*provider.*context hooks/i);
	expect(run.manager.list()).toMatchObject([{ acknowledged: false, deliveryIssue: "provenance_unavailable" }]);
});

// #22: only a proven retrieval clears delivery diagnostics, not inspection or a new run.
test("clears the retained issue on successful delivery", async () => {
	const run = await deliverySession("drop first");
	await run.prompt();
	expect(run.manager.status(run.id())?.deliveryIssue).toBe("candidate_dropped");
	const [, status] = await run.followUp(run.retrieve(), call("task_status", {}));
	const text = contentText(status.content);
	expect(JSON.parse(text)).toMatchObject({ tasks: [{ resultAvailable: true, acknowledged: true }] });
	expect(text).not.toMatch(/deliveryIssue|deliveryGuidance/);
	expect(run.manager.status(run.id())?.deliveryIssue).toBeUndefined();
	expect(run.acknowledge).toHaveBeenCalledTimes(1);
});

// #22: a dropped sibling cannot mark a concurrent intact retrieval as failed.
test("keeps a surviving candidate for the same task", async () => {
	const run = await deliverySession("drop first");
	const issues = vi.spyOn(run.manager, "recordDeliveryIssue");
	await run.prompt([], () => {
		const args = { id: run.id() };
		return fauxAssistantMessage([fauxToolCall("task_result", args), fauxToolCall("task_result", args)], {
			stopReason: "toolUse",
		});
	});
	expect(issues).not.toHaveBeenCalled();
	expect(run.acknowledge).toHaveBeenCalledTimes(1);
});

// #22: displace a real pending receipt before its original response binds. A stale proof cannot deliver it.
test.each(["projection", "request", "run", "idle retry", "other retry"])("pending delivery across %s", async (kind) => {
	const run = await deliverySession();
	const tools = loadManaged().TaskTools.prototype;
	const watch = tools.watch;
	let displaced = false;
	const spy = vi.spyOn(tools, "watch").mockImplementation(function (this: TaskTools, ...args) {
		const current = watch.call(this, ...args);
		if (!current || !this.lastBatch?.deliveries.length) return current;
		displaced = true;
		spy.mockRestore();
		const [projection] = args;
		if (kind === "run") return undefined;
		if (kind === "projection") this.project({ ...projection, entries: [], messages: [] });
		else if (kind === "request") watch.call(this, projection, {});
		else {
			const stalled = fauxAssistantMessage("", { stopReason: "error" });
			current.observe(this.lastBatch.deliveries, false, stalled, "response_unsuccessful");
			return watch.call(this, projection, {}, kind === "idle retry" ? stalled : { ...stalled });
		}
		return current;
	});
	onTestFinished(() => spy.mockRestore());
	await run.prompt();
	expect(displaced).toBe(true);
	if (kind === "run") await run.followUp(call("task_status", {}));
	const [task] = run.manager.list();
	expect(task.acknowledged).toBe(kind === "idle retry");
	expect(task.deliveryIssue).toBe(kind === "idle retry" ? undefined : "candidate_dropped");
});

// #22: redacting the outer two receipts must not erase an independently proven middle receipt.
test("keeps a surviving middle receipt from a batch", async () => {
	const run = await deliverySession("keep middle");
	await run.prompt([() => call("read", { path: ledger })], () =>
		fauxAssistantMessage(
			Array.from({ length: 3 }, () => fauxToolCall("task_result", { id: run.id() })),
			{ stopReason: "toolUse" },
		),
	);
	expect(run.outcomes).toMatchObject([{ outcome: "verified" }]);
	expect(run.acknowledge).toHaveBeenCalledTimes(1);
});

// #22: the original proven report still survives when only a reread is removed.
test("keeps surviving evidence after a reread disappears", async () => {
	const run = await deliverySession("redact latest");
	await run.prompt([run.retrieve, () => call("read", { path: ledger })]);
	expect(run.outcomes).toMatchObject([{ outcome: "verified" }]);
	expect(run.acknowledge).toHaveBeenCalledTimes(1);
});

// #22: all task controls, not just retrieval, use codemode in an only-mode session.
test("continues with copied codemode-only task wrappers", async () => {
	const run = await deliverySession("copy", "only");
	const results = await run.prompt([() => run.start("Check the export footer"), run.wait, run.retrieve]);
	expect(results.map((m) => m.toolName)).toEqual(Array(6).fill("codemode"));
	expect(results.filter((m) => m.isError).map((m) => contentText(m.content))).toEqual([]);
	expect(run.outcomes[0].reasons).toEqual([]);
	expect(run.outcomes).toMatchObject([{ outcome: "verified" }]);
	expect(run.acknowledge).toHaveBeenCalledTimes(2);
});

// #22: the same codemode wrapper and original block objects alone are not sufficient.
test.each(["duplicate text", "edit arguments"] as const)("rejects codemode %s", async (mutation) => {
	const run = await deliverySession(mutation, true);
	await run.prompt();
	expect(run.manager.list()).toMatchObject([{ state: "completed", acknowledged: false }]);
});

// #22: the remaining pair may look valid but is no longer the original batch.
test.each(["shrink batch", "edit boundary", "shrink boundary"] as const)(
	"rejects a changed call batch: %s",
	async (mutation) => {
		const run = await deliverySession(mutation);
		await run.prompt([], () =>
			fauxAssistantMessage(
				[fauxToolCall("task_result", { id: run.id() }), fauxToolCall("task_status", { id: run.id() })],
				{ stopReason: "toolUse" },
			),
		);
		expect(run.manager.list()).toMatchObject([{ state: "completed", acknowledged: false }]);
	},
);

// #22: equal text and matching IDs cannot replace the original pairing and block.
test.each(invalid)("rejects a copied result with %s", async (mutation) => {
	const run = await deliverySession(mutation);
	const results = await run.prompt();
	expect(contentText(results.at(-1)!.content)).toContain("Verified the export.");
	expect(run.manager.list()).toMatchObject([{ state: "completed", acknowledged: false }]);
	expect(run.acknowledge).not.toHaveBeenCalled();
	expect(run.outcomes).toMatchObject([{ outcome: "not_verified" }]);
});
