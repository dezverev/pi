import { fauxAssistantMessage, validateToolArguments } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import { describe, expect, it, vi } from "vitest";
import { type DetachedHooks, type NativeTarget, reserveTarget } from "../src/core/subagents/detached.ts";
import { SubagentTaskManager } from "../src/core/subagents/task-manager.ts";
import { TaskTools } from "../src/core/subagents/task-tools.ts";
import type { ToolDef } from "../src/core/tools/index.ts";

const start = { role: "readsubagent", request: { question: "where?" } };
const ctx = {} as Parameters<ToolDef["execute"]>[4];
function fixture() {
	const manager = new SubagentTaskManager("session", 0, 1);
	const assistant = fauxAssistantMessage([], { stopReason: "toolUse" });
	const denied = new Set<string>();
	let run = "parent";
	let serial = 0;
	const worker = vi.fn(async (_signal: AbortSignal) => "report");
	const hooks: DetachedHooks = { authorize: async () => ctx, filter: async (_role, _id, _input, result) => result };
	const target: NativeTarget = {
		tool: {
			name: start.role,
			label: "read",
			description: "read",
			parameters: Type.Object({ question: Type.String() }),
			async execute() {
				throw new Error("wrong path");
			},
		},
		prepare(callId, _input, turnId) {
			return {
				manager,
				request: {
					owner: manager.owner,
					callId,
					turnId,
					runId: run,
					role: "readsubagent",
					model: "selected",
					cwd: "/private",
					title: "private",
					thinking: "low",
					recheck() {},
				},
				async execute(context) {
					context.update({ calls: 1, cost: 0 });
					const text = await worker(context.signal);
					return {
						state: "completed",
						value: {
							content: [{ type: "text", text }],
							details: { status: "completed", private: true },
							structuredContent: { paths: ["a"] },
						},
					};
				},
			};
		},
	};
	const tools = new TaskTools({
		manager,
		hooks,
		currentRun: () => run,
		canDeliver: () => true,
		callableNative: (name) => !denied.has(name),
		dispatch: {
			reserve(role, args, message, callId, callbacks, required = true, signal) {
				if (role !== start.role) throw new Error("No native role");
				return reserveTarget(target, args, message, "turn", callId, callbacks, required, signal);
			},
		},
	});
	function prepare(name: string, input: object, nested?: object) {
		const key = nested ?? {};
		const id = String(++serial);
		const tool = tools.definitions.find((t) => t.name === name)!;
		const toolCall = {
			type: "toolCall" as const,
			name,
			id,
			arguments: structuredClone(input) as Record<string, string>,
		};
		const args = validateToolArguments(tool, toolCall);
		if (!nested) tools.open(key, assistant, id);
		tools.issue(key, { assistantMessage: assistant, toolCall, args });
		return {
			key,
			id,
			args,
			toolCall,
			execute: (signal?: AbortSignal) => tool.execute(id, args, signal, undefined, ctx),
		};
	}
	async function invoke(name: string, input: object, nested?: object) {
		const call = prepare(name, input, nested);
		const result = await call.execute();
		tools.after(call.key, call.id, result);
		return {
			...call,
			result,
			data: JSON.parse(JSON.stringify(result.structuredContent)),
			commit: () => tools.commit(call.key, call.id, result),
		};
	}
	return {
		manager,
		target,
		tools,
		assistant,
		prepare,
		invoke,
		worker,
		hooks,
		denied,
		nextRun: () => {
			run += "!";
		},
	};
}

describe("generation task controls", () => {
	it("requires native authority, strict unmodified inputs and one issued invocation", async () => {
		const { tools, prepare, invoke, manager, denied } = fixture();
		for (const input of [
			{ ...start, command: "x" },
			{ ...start, role: "bash" },
			{ ...start, request: { other: true } },
			{ ...start, request: { ...start.request, extra: true } },
			{ ...start, required: "false" },
		])
			await expect(invoke("task_start", input)).rejects.toThrow();
		await expect(invoke("task_start", { ...start, role: "implementationsubagent", required: false })).rejects.toThrow(
			/required/,
		);
		for (const name of [start.role, "task_start", "task_cancel"]) {
			denied.add(name);
			await expect(invoke("task_start", start)).rejects.toThrow(/denied/);
			denied.clear();
		}
		for (const input of [
			{ ids: [] },
			{ ids: ["x", "x"] },
			{ ids: Array.from({ length: 17 }, (_, i) => String(i)) },
			{ ids: ["x"], timeoutMs: 120001 },
			{ ids: ["x"], mode: "both" },
		])
			await expect(invoke("task_wait", input)).rejects.toThrow(/invalid|validation/i);
		const call = prepare("task_start", start);
		call.args.request.question = "redirect";
		await expect(call.execute()).rejects.toThrow(/changed/);
		call.args.request.question = "where?";
		await expect(call.execute()).rejects.toThrow(/Unauthorized/);
		const raw = prepare("task_start", start);
		raw.toolCall.arguments.role = "sidetask";
		await expect(raw.execute()).rejects.toThrow(/changed/);
		await expect(tools.definitions[0].execute("x", start, undefined, undefined, ctx)).rejects.toThrow(/Unauthorized/);
		expect(manager.busy).toBe(false);
	});

	it("keeps reservations provisional and retrieves terminal evidence repeatedly without acknowledgment", async () => {
		const { manager, worker, invoke } = fixture();
		const launch = await invoke("task_start", start);
		const { id } = launch.data;
		expect(launch.data).toMatchObject({ role: start.role, state: "reserved", required: true });
		await expect(invoke("task_wait", { ids: [id] })).rejects.toThrow(/not committed/);
		await expect(invoke("task_result", { id })).rejects.toThrow(/not ready/);
		expect((await invoke("task_status", { id })).data).toMatchObject({ detached: true, resultAvailable: false });
		expect(worker).not.toHaveBeenCalled();
		launch.commit();
		expect(() => launch.commit()).toThrow();
		const waited = await invoke("task_wait", { ids: [id] });
		expect(waited.data).toMatchObject({
			pending: [],
			tasks: [{ state: "completed", detached: true, resultAvailable: true, progress: { calls: 1, cost: 0 } }],
		});
		const list = await invoke("task_status", {});
		expect(list.data.tasks).toMatchObject([{ id, detached: true, resultAvailable: true }]);
		expect(JSON.stringify(list.data)).not.toMatch(/report|private|paths/);
		const first = await invoke("task_result", { id });
		first.commit();
		const second = await invoke("task_result", { id });
		expect(first.data.deliveryToken).not.toBe(second.data.deliveryToken);
		expect(first.data.value).toEqual(second.data.value);
		expect(first.data.value).toEqual({
			content: [{ type: "text", text: "report" }],
			structuredContent: { paths: ["a"] },
			gates: { status: "completed" },
			isError: false,
		});
		expect(manager.status(id)?.acknowledged).toBe(false);
		expect(worker).toHaveBeenCalledOnce();
		for (const name of ["task_result", "task_cancel", "task_status"])
			await expect(invoke(name, { id: "foreign" })).rejects.toThrow(/unavailable/);
	});

	it("wait timeout leaves tasks live; cancellation cannot be redirected and failed reports are data", async () => {
		const { invoke, prepare, worker, hooks } = fixture();
		worker.mockImplementationOnce(
			(signal) => new Promise((resolve) => signal.addEventListener("abort", () => resolve("stopped"))),
		);
		const { id } = (await invoke("task_start", start)).commit();
		const sibling = (await invoke("task_start", { ...start, request: { question: "sibling" } })).commit().id;
		const changed = prepare("task_cancel", { id });
		changed.args.id = sibling;
		await expect(changed.execute()).rejects.toThrow(/changed/);
		const wait = await invoke("task_wait", { ids: [id, sibling], mode: "any", timeoutMs: 0 });
		expect(wait.data.pending).toEqual([id, sibling]);
		expect(wait.data.tasks).toMatchObject([{ resultAvailable: false }, { resultAvailable: false }]);
		await invoke("task_cancel", { id });
		await invoke("task_cancel", { id });
		const all = await invoke("task_wait", { ids: [id, sibling], mode: "all" });
		expect(all.data.tasks.map((t: { state: string }) => t.state)).toEqual(["cancelled", "completed"]);
		hooks.authorize = async () => {
			throw new Error("veto");
		};
		const failed = (await invoke("task_start", { ...start, request: { question: "denied" } })).commit().id;
		await invoke("task_wait", { ids: [failed] });
		const report = await invoke("task_result", { id: failed });
		expect(report.result.isError).toBeFalsy();
		expect(report.data).toMatchObject({ state: "failed", reason: "target_denied" });
		expect(worker).toHaveBeenCalledTimes(2);
	});

	it.each(["prepare", "initial", "linked", "worker"])("never exports %s exception text", async (phase) => {
		const { manager, target, worker, invoke } = fixture();
		const failure = new Error("PRIVATE_SENTINEL");
		const prepare = target.prepare;
		let checks = 0;
		target.prepare = (...args) => {
			if (phase === "prepare") throw failure;
			const prepared = prepare(...args);
			prepared.request.recheck = () => {
				checks++;
				if (phase === "initial" || (phase === "linked" && checks === 2)) throw failure;
			};
			return prepared;
		};
		worker.mockRejectedValue(failure);
		const events: unknown[] = [];
		manager.subscribe((event) => events.push(event));
		if (phase === "prepare") {
			await expect(invoke("task_start", start)).rejects.toThrow(/^preflight_failed:[^_]+$/);
			expect(manager.list()).toEqual([]);
			return;
		}
		const { id } = (await invoke("task_start", start)).commit();
		await manager.drain();
		const reason =
			phase === "initial" ? "preflight_failed" : phase === "linked" ? "recheck_failed" : "target_exception";
		expect(manager.result(id)).toEqual({ state: "failed", reason, value: null });
		const status = await invoke("task_status", { id });
		for (let i = 0; i < 2; i++) {
			const report = await invoke("task_result", { id });
			expect(report.data).toMatchObject({ state: "failed", reason });
			expect(JSON.stringify([events, manager.list(), status.result, report.result])).not.toContain(
				"PRIVATE_SENTINEL",
			);
		}
		expect(worker).toHaveBeenCalledTimes(phase === "worker" ? 1 : 0);
	});

	it("correlates actual nested operations, exports once and rolls back discarded launches", async () => {
		const { tools, assistant, invoke, manager } = fixture();
		const key = {},
			other = {};
		tools.open(key, assistant, "outer", true);
		tools.open(other, assistant, "other", true);
		const a = await invoke("task_start", start, other);
		await expect(invoke("task_start", start, other)).rejects.toThrow(/Only one/);
		expect(tools.operations(other)).toHaveLength(1);
		expect(tools.exportToken(other, a.data.deliveryToken)).toBeUndefined();
		expect(() => tools.commit(other, "other", a.result)).toThrow(/receipt/);
		const b = await invoke("task_start", start, key);
		await invoke("task_status", {}, key);
		expect(tools.operations(key).map((op) => op.name)).toEqual(["task_start", "task_status"]);
		expect(tools.exportToken(other, b.data.deliveryToken)).toBeUndefined();
		expect(tools.exportToken(key, [b.data.deliveryToken])).toBeUndefined();
		const block = tools.exportToken(key, b.data.deliveryToken)!;
		expect(tools.exportToken(key, a.data.deliveryToken)).toBeUndefined();
		expect(manager.status(b.data.id)?.state).toBe("reserved");
		expect(tools.commit(key, "outer", { content: [block] })).toMatchObject({ callId: b.id, id: b.data.id });
		expect(manager.status(a.data.id)).toBeUndefined();
		await manager.drain();
	});

	it("invalidates a pending launch when a retrieval races its hook", async () => {
		const { tools, assistant, prepare, manager } = fixture();
		const key = {};
		tools.open(key, assistant, "outer", true);
		const pending = prepare("task_start", start, key);
		expect(() => prepare("task_result", { id: "other" }, key)).toThrow(/Only one/);
		await expect(pending.execute()).rejects.toThrow(/Unauthorized/);
		expect(manager.list()).toEqual([]);
		tools.rollback(key);
	});

	it("never exports filtered or discarded nested evidence and rejects stale parent calls", async () => {
		const { tools, assistant, invoke, prepare, manager, nextRun, denied } = fixture();
		const { id } = (await invoke("task_start", start)).commit();
		await manager.drain();
		const key = {};
		tools.open(key, assistant, "script", true);
		const filtered = prepare("task_result", { id }, key);
		const result = await filtered.execute();
		tools.after(key, filtered.id, { content: [] });
		const token = JSON.parse(JSON.stringify(result.structuredContent)).deliveryToken;
		expect(tools.exportToken(key, token)).toBeUndefined();
		await expect(invoke("task_result", { id }, key)).rejects.toThrow(/Only one/);
		expect(() => tools.commit(key, "script", result)).toThrow(/receipt/);
		const discarded = {};
		tools.open(discarded, assistant, "discarded", true);
		const unexported = await invoke("task_result", { id }, discarded);
		expect(() => tools.commit(discarded, "discarded", unexported.result)).toThrow(/receipt/);
		const another = {};
		tools.open(another, assistant, "other", true);
		expect(tools.exportToken(another, unexported.data.deliveryToken)).toBeUndefined();
		const read = await invoke("task_result", { id }, another);
		const block = tools.exportToken(another, read.data.deliveryToken)!;
		expect(tools.commit(another, "other", { content: [block] })).toMatchObject({
			name: "task_result",
			id,
			callId: read.id,
		});
		expect(manager.status(id)?.acknowledged).toBe(false);
		const deniedCall = prepare("task_result", { id });
		denied.add("task_result");
		await expect(deniedCall.execute()).rejects.toThrow(/denied/);
		denied.clear();
		const pending = await invoke("task_start", { ...start, request: { question: "pending" }, required: false });
		const stale = prepare("task_cancel", { id: pending.data.id });
		nextRun();
		await expect(stale.execute()).rejects.toThrow(/denied/);
		expect(manager.status(pending.data.id)?.state).toBe("reserved");
		expect(pending.commit).toThrow(/denied/);
		expect(manager.busy).toBe(false);
	});

	it("rolls back on hook edits, failed projection, lost authority, abort or explicit discard", async () => {
		const { prepare, invoke, tools, manager, denied, worker } = fixture();
		const changed = prepare("task_start", start);
		await changed.execute();
		tools.after(changed.key, changed.id, { content: [] });
		expect(manager.busy).toBe(false);
		const controller = new AbortController();
		await prepare("task_start", start).execute(controller.signal);
		controller.abort();
		expect(manager.busy).toBe(false);
		const fail = await invoke("task_start", start);
		expect(() => tools.commit(fail.key, fail.id, { ...fail.result, isError: true })).toThrow();
		const edit = await invoke("task_start", start);
		expect(() =>
			tools.commit(edit.key, edit.id, { content: [{ type: "text", text: edit.data.deliveryToken }] }),
		).toThrow();
		tools.rollback((await invoke("task_start", start)).key);
		const revoked = await invoke("task_start", start);
		denied.add(start.role);
		expect(revoked.commit).toThrow(/denied/);
		expect(manager.busy).toBe(false);
		expect(worker).not.toHaveBeenCalled();
	});

	// #23: a duplicate is not a new ticket, even before the first commit or through a script.
	it("binds duplicates to a live reservation and forgets rolled-back or prior-run launches", async () => {
		const { tools, assistant, invoke, manager, worker, nextRun } = fixture();
		const first = await invoke("task_start", { ...start, required: false });
		const duplicate = await invoke("task_start", start);
		expect(duplicate.data).toMatchObject({ id: first.data.id, state: "duplicate", required: false });
		expect(duplicate.data.deliveryToken).toBeUndefined();
		expect(duplicate.commit).toThrow(/receipt/);
		tools.rollback(first.key);
		const { id } = (await invoke("task_start", { ...start, required: false })).commit();
		expect(id).not.toBe(first.data.id);
		const script = {};
		tools.open(script, assistant, "outer", true);
		const nested = await invoke("task_start", start, script);
		expect(tools.scriptValue(script, nested.id)).toMatchObject({ id, state: "duplicate", required: false });
		const block = tools.exportToken(script, nested.data.deliveryToken)!;
		expect(block.text).toContain(id);
		expect(() => tools.commit(script, "outer", { content: [block] })).toThrow(/receipt/);
		await manager.drain();
		expect(worker).toHaveBeenCalledOnce();
		expect(tools.hasRequirements).toBe(false);
		expect(manager.status(id)?.acknowledged).toBe(false);
		nextRun();
		expect((await invoke("task_start", start)).commit().id).not.toBe(id);
		await manager.drain();
		expect(worker).toHaveBeenCalledTimes(2);
	});

	// #23: a full inbox blocks new work until an acknowledged report can be evicted.
	it("admits a 33rd launch in the same run only after retention capacity frees up", async () => {
		const { invoke, manager, worker } = fixture();
		for (let i = 0; i < 32; i++) {
			(await invoke("task_start", { ...start, request: { question: `scan ${i}` } })).commit();
		}
		await manager.drain();
		await expect(invoke("task_start", start)).rejects.toThrow(/retention/);
		const first = manager.list()[0];
		manager.acknowledge(first.id);
		const replacement = await invoke("task_start", start);
		replacement.commit();
		await manager.drain();
		expect(worker).toHaveBeenCalledTimes(33);
		expect(manager.status(first.id)).toBeUndefined();
		expect(manager.status(replacement.data.id)).toMatchObject({ runId: first.runId, state: "completed" });
		expect((await invoke("task_status", {})).data.tasks).toHaveLength(32);
	});
});
