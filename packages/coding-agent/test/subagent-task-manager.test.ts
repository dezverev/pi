import { getEventListeners } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reserveImplementation } from "../src/core/subagents/implementation.ts";
import {
	SubagentTaskManager,
	type TaskContext,
	type TaskRequest,
	type TaskStatus,
} from "../src/core/subagents/task-manager.ts";

function gate() {
	let release!: () => void;
	const wait = new Promise<void>((resolve) => {
		release = resolve;
	});
	return { wait, release };
}

const ok = { state: "completed", value: { verdict: "negative" } } as const;
const impl = "implementationsubagent";
let manager: SubagentTaskManager;
let serial = 0;
function request(patch: Partial<TaskRequest<unknown>> = {}): TaskRequest<unknown> {
	return {
		owner: manager.owner,
		turnId: "turn",
		callId: String(++serial),
		runId: "run",
		goalId: "goal",
		leafId: "leaf",
		role: "readsubagent",
		model: "selected",
		thinking: "low",
		cwd: "/work",
		title: "Status",
		recheck() {},
		async execute() {
			return ok;
		},
		...patch,
	};
}

function launch(patch: Partial<TaskRequest<unknown>> = {}, required = true) {
	const reservation = manager.reserve(request(patch), required);
	reservation.commit();
	return reservation.id;
}

beforeEach(() => {
	vi.useFakeTimers();
	manager = new SubagentTaskManager("session", 2, 1);
});
afterEach(() => {
	vi.useRealTimers();
});

describe("generation and admission", () => {
	it("binds a queued detached profile only at commit and waits for it before dispatch", async () => {
		const hold = gate();
		const binding = gate();
		launch({
			execute: async () => {
				await hold.wait;
				return ok;
			},
		});
		const bindQueuedProfile = vi.fn(async () => {
			await binding.wait;
			return { model: "bound", thinking: "low" };
		});
		const execute = vi.fn(async () => ok);
		manager.reserve(request({ bindQueuedProfile, execute })).rollback();
		const ticket = manager.reserve(request({ bindQueuedProfile, execute }));
		expect(bindQueuedProfile).not.toHaveBeenCalled();
		ticket.commit();
		expect(bindQueuedProfile).toHaveBeenCalledOnce();
		hold.release();
		await vi.advanceTimersByTimeAsync(0);
		expect(execute).not.toHaveBeenCalled();
		binding.release();
		await manager.drain();
		expect(execute).toHaveBeenCalledOnce();
		expect(manager.status(ticket.id)).toMatchObject({ model: "bound", state: "completed" });
	});
	it("rejects stale owners, duplicate calls, stale fence releases and late commit", async () => {
		for (const limit of [0, 1.2, 17]) expect(() => new SubagentTaskManager("s", 1, limit)).toThrow();
		const other = new SubagentTaskManager("session", 2);
		const req = request();
		expect(() => other.reserve(req)).toThrow(/owner/);
		const release = manager.fence();
		expect(() => manager.foreground(req)).toThrow(/owner/);
		release();
		const release2 = manager.fence();
		release(true);
		expect(() => manager.reserve(req)).toThrow(/owner/);
		release2();
		const ticket = manager.reserve(req);
		expect(() => manager.wait([ticket.id])).toThrow(/not committed/);
		expect(() => manager.fence()).toThrow(/busy/);
		expect(() => manager.foreground({ ...req, leafId: "later" })).toThrow(/Duplicate/);
		ticket.commit();
		ticket.rollback();
		expect(() => ticket.commit()).toThrow();
		expect(() => other.result(ticket.id)).toThrow(/unavailable/);
		expect(() => other.cancel(ticket.id)).toThrow();
		await manager.drain();
		expect(() => manager.reserve(req)).toThrow(/Duplicate/);
		await manager.foreground({ ...req, turnId: "other" }).completion;
		manager.fence()(true);
		expect(manager.list()).toEqual([]);
		expect(() => manager.reserve(request())).toThrow(/owner/);
	});

	it("holds the synchronous implementation lease and capacity through provisional rollback, abort or expiry", async () => {
		const release = vi.fn();
		const execute = vi.fn(async () => ok);
		const lock = vi.fn(() => ({ release, transfer: () => Symbol() }));
		manager = new SubagentTaskManager("s", 1, 1, lock);
		const controller = new AbortController();
		const reserve = () => manager.reserve(request({ role: impl, execute, signal: controller.signal }));
		const first = reserve();
		expect(lock).toHaveBeenCalledOnce();
		expect(() => reserve()).toThrow(/busy/);
		const queued = launch();
		expect(manager.status(queued)?.state).toBe("queued");
		first.rollback();
		first.rollback();
		expect(() => first.commit()).toThrow();
		await manager.drain();
		const second = reserve();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(() => second.commit()).toThrow();
		const third = reserve();
		controller.abort();
		expect(() => third.commit()).toThrow();
		expect(() => reserve()).toThrow(/cancelled/);
		expect(release).toHaveBeenCalledTimes(3);
		expect(execute).not.toHaveBeenCalled();
		expect(manager.busy).toBe(false);
	});

	it("expires real reservations and retains the guard through cancelled setup", async () => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const ticket = manager.reserve(request({ role: impl }));
		expect(reserveImplementation()).toBeUndefined();
		await vi.advanceTimersByTimeAsync(30_000);
		const held = gate();
		const execute = vi.fn(async () => ok);
		const job = manager.foreground(request({ role: impl, recheck: () => held.wait, execute }));
		expect(() => ticket.commit()).toThrow();
		manager.cancel(job.id);
		expect(reserveImplementation()).toBeUndefined();
		held.release();
		await expect(job.completion).rejects.toThrow(/cancelled/);
		expect(execute).not.toHaveBeenCalled();
		const old = reserveImplementation();
		expect(old).toBeDefined();
		old?.release();
		const next = reserveImplementation();
		expect(next).toBeDefined();
		old?.release();
		expect(reserveImplementation()).toBeUndefined();
		next?.release();
	});

	it("does not infer irrecoverability from a failed state, reason or retrieval", async () => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const id = launch({
			role: impl,
			execute: async () => ({ state: "failed", reason: "result_too_large", value: "intact report" }),
		});
		expect(() => manager.confirmImplementationInspection(id)).toThrow(/Irrecoverable/);
		await manager.drain();
		expect(manager.result(id).value).toBe("intact report");
		expect(() => manager.confirmImplementationInspection(id)).toThrow(/Irrecoverable/);
		manager.setRecoveryRun("fresh");
		expect(() => launch({ role: impl, runId: "fresh" })).toThrow(/fenced/);
	});

	it("keeps the lost handoff and rejected run after idempotent artifact inspection", async () => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const id = launch({ role: impl, execute: async () => ({ state: "completed", value: "x".repeat(1024 * 1024) }) });
		await manager.drain();
		const failure = manager.result(id);
		expect(failure).toMatchObject({ state: "failed", reason: "result_too_large", value: { handoffAccepted: false } });
		manager.confirmImplementationInspection(id);
		manager.confirmImplementationInspection(id);
		manager.setRecoveryRun("run");
		expect(() => launch({ role: impl })).toThrow(/fenced/);
		expect(() => launch({ role: impl, runId: "other" })).toThrow(/fenced/);
		manager.setRecoveryRun("fresh");
		launch({ role: impl, runId: "fresh" });
		await manager.drain();
		expect(manager.result(id)).toEqual(failure);
		expect(manager.status(id)).toMatchObject({
			state: "failed",
			acknowledged: false,
			artifactsInspected: true,
			possiblePartialEdits: true,
		});
		expect(() => launch({ role: impl, runId: "fresh" })).toThrow(/fenced/);
	});

	it("pins acknowledged lost reports under retention pressure until inspection", async () => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const id = launch({ role: impl, execute: async () => ({ state: "failed", reportLost: true, value: null }) });
		await manager.drain();
		manager.acknowledge(id);
		for (let i = 1; i < 32; i++) launch();
		await manager.drain();
		expect(() => launch()).toThrow(/retention full/);
		expect(manager.status(id)).toMatchObject({ acknowledged: true, reportLost: true });
		manager.confirmImplementationInspection(id);
		launch();
		await manager.drain();
		expect(manager.status(id)).toBeUndefined();
		const next = () => manager.foreground(request({ role: impl, runId: "fresh" }));
		expect(next).toThrow(/fenced/);
		manager.setRecoveryRun("fresh");
		await next().completion;
	});

	it("withholds a late successful native implementation after cancellation", async () => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const held = gate();
		const id = launch({
			role: impl,
			async execute() {
				await held.wait;
				return {
					state: "completed",
					value: {
						gates: { handoffAccepted: true },
						structuredContent: { handoffAccepted: true },
						content: [{ type: "text", text: "handoffAccepted=true" }],
					},
				};
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		manager.cancel(id);
		held.release();
		await manager.drain();
		expect(manager.result(id)).toMatchObject({ state: "cancelled", value: { handoffAccepted: false } });
		expect(JSON.stringify(manager.result(id))).not.toContain("true");
		manager.acknowledge(id);
		manager.setRecoveryRun("fresh");
		expect(() => launch({ role: impl, runId: "fresh" })).toThrow(/fenced/);
		manager.confirmImplementationInspection(id);
	});

	it("never queues implementations and requires delivery plus fresh run after rejection", async () => {
		const release = vi.fn();
		const token = Symbol();
		const lock = vi.fn(() => ({ release, transfer: () => token }));
		manager = new SubagentTaskManager("s", 1, 1, lock);
		const next = () => manager.foreground(request({ role: impl }));
		launch();
		expect(next).toThrow(/busy/);
		expect(lock).not.toHaveBeenCalled();
		await manager.drain();
		expect(() => launch({ role: impl }, false)).toThrow(/required/);
		const held = gate();
		const id = launch({
			role: impl,
			async execute(_, transferred) {
				expect(transferred).toBe(token);
				await held.wait;
				return { state: "blocked", value: { handoffAccepted: false } };
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		expect(release).not.toHaveBeenCalled();
		held.release();
		await manager.drain();
		expect(release).toHaveBeenCalledOnce();
		expect(manager.result(id).state).toBe("blocked");
		const fresh = () => manager.foreground(request({ role: impl, runId: "fresh" }));
		expect(fresh).toThrow(/fenced/);
		manager.acknowledge(id);
		expect(next).toThrow(/fenced/);
		await fresh().completion;
		expect(release).toHaveBeenCalledTimes(2);
		manager = new SubagentTaskManager("s", 1, 2, () => undefined);
		expect(next).toThrow(/busy/);
		expect(manager.busy).toBe(false);
	});
});

describe("queue and execution", () => {
	it("orders committed roots FIFO, caps backlog at 32 and expires without executing", async () => {
		const held = gate();
		const starts: number[] = [];
		const first = manager.foreground(
			request({
				async execute() {
					await held.wait;
					return ok;
				},
			}),
		);
		const backlog = Array.from({ length: 32 }, (_, i) =>
			manager.foreground(
				request({
					async execute() {
						starts.push(i);
						return ok;
					},
				}),
			),
		);
		expect(() => launch()).toThrow(/queue full/);
		const settled = Promise.allSettled(backlog.map((entry) => entry.completion));
		manager.cancel(backlog[0].id);
		const id = launch();
		await vi.advanceTimersByTimeAsync(300_000);
		expect(manager.status(first.id)?.state).toBe("running");
		expect(manager.result(id)).toMatchObject({ state: "failed", reason: "queue_timeout" });
		expect((await settled).every((item) => item.status === "rejected")).toBe(true);
		expect(starts).toEqual([]);
		launch({
			async execute() {
				starts.push(1);
				return ok;
			},
		});
		const last = manager.foreground(
			request({
				async execute() {
					starts.push(2);
					return ok;
				},
			}),
		);
		held.release();
		await last.completion;
		expect(starts).toEqual([1, 2]);
	});

	it("binds dispatch metadata and stops on queued profile drift; preserves native failures", async () => {
		const held = gate();
		launch({
			async execute() {
				await held.wait;
				return ok;
			},
		});
		const execute = vi.fn(async () => ok);
		const error = new Error("profile changed");
		const req = request({
			execute,
			recheck(binding) {
				expect(binding.model).toBe("selected");
				expect(Object.isFrozen(binding)).toBe(true);
				throw error;
			},
		});
		const job = manager.foreground(req);
		req.model = "different";
		held.release();
		await expect(job.completion).rejects.toBe(error);
		expect(execute).not.toHaveBeenCalled();
		const structured = { state: "failed", reason: "incomplete", value: { evidence: "partial" } } as const;
		const failure = manager.foreground(
			request({
				async execute() {
					return structured;
				},
			}),
		);
		expect(await failure.completion).toBe(structured);
		expect(() => manager.result(failure.id)).toThrow(/unavailable/);
		const thrown = launch({
			async execute() {
				throw error;
			},
		});
		await manager.drain();
		expect(manager.result(thrown)).toEqual({ state: "failed", reason: "target_exception", value: null });
	});

	it("keeps implementation reservation and rollback exceptions out of detached responses", async () => {
		const failure = new Error("PRIVATE_LEASE");
		const fail = () => {
			throw failure;
		};
		manager = new SubagentTaskManager("session", 2, 1, fail);
		expect(() => manager.foreground(request({ role: impl }))).toThrow(failure);
		expect(() => manager.reserve(request({ role: impl }))).toThrow(/^implementation_reservation_failed$/);
		const abort = new AbortController();
		const release = vi.fn(fail);
		manager = new SubagentTaskManager("session", 2, 1, () => {
			abort.abort();
			return { transfer: fail, release };
		});
		expect(() => manager.reserve(request({ role: impl, signal: abort.signal }))).toThrow(/^cleanup_failed$/);
		const events: TaskStatus[] = [];
		manager.subscribe((event) => events.push(event));
		manager.reserve(request({ role: impl })).rollback();
		await Promise.resolve();
		expect(events.at(-1)).toMatchObject({ launchFailed: true, reason: "cleanup_failed" });
		expect(JSON.stringify(events)).not.toContain("PRIVATE_LEASE");
		expect(release).toHaveBeenCalledTimes(2);
		expect(manager.list()).toEqual([]);
	});

	it("discards queued binding exceptions without dispatch or retry", async () => {
		const hold = gate();
		launch({
			execute: async () => {
				await hold.wait;
				return ok;
			},
		});
		const bindQueuedProfile = vi.fn(async () => {
			throw new Error("PRIVATE_BIND");
		});
		const execute = vi.fn(async () => ok);
		const events: TaskStatus[] = [];
		manager.subscribe((event) => events.push(event));
		const id = launch({ bindQueuedProfile, execute });
		hold.release();
		await manager.drain();
		expect(bindQueuedProfile).toHaveBeenCalledOnce();
		expect(execute).not.toHaveBeenCalled();
		expect(manager.result(id)).toEqual({ state: "failed", reason: "preflight_failed", value: null });
		expect(JSON.stringify([manager.list(), events])).not.toContain("PRIVATE_BIND");
	});

	it.each(["recheck", "transfer", "execute", "release"])(
		"keeps detached %s throws private and fences only lost reports",
		async (phase) => {
			const fail = (step: string) => {
				if (step === phase) throw new Error("PRIVATE_IMPL");
			};
			const release = vi.fn(() => fail("release"));
			manager = new SubagentTaskManager("session", 2, 1, () => ({
				transfer() {
					fail("transfer");
					return Symbol();
				},
				release,
			}));
			const execute = vi.fn(async () => {
				fail("execute");
				return { state: "completed" as const, value: { handoffAccepted: true } };
			});
			const id = launch({ role: impl, recheck: () => fail("recheck"), execute });
			await manager.drain();
			const effects = phase === "execute" || phase === "release";
			expect(execute).toHaveBeenCalledTimes(effects ? 1 : 0);
			expect(release).toHaveBeenCalledOnce();
			expect(manager.status(id)?.possiblePartialEdits).toBe(effects);
			expect(Boolean(manager.status(id)?.reportLost)).toBe(effects);
			expect(manager.result(id)).toEqual({
				state: "failed",
				reason: phase === "release" ? "cleanup_failed" : effects ? "target_exception" : "preflight_failed",
				value: null,
			});
			expect(JSON.stringify(manager.list())).not.toContain("PRIVATE_IMPL");
		},
	);

	it.each([
		["visual-critic", 5],
		[impl, 45],
		["vettingagents", 30],
	] as const)("times out %s setup and retains capacity until cleanup", async (role, minutes) => {
		const release = vi.fn();
		manager = new SubagentTaskManager("s", 1, 1, () => ({ release, transfer: () => Symbol() }));
		const held = gate();
		const execute = vi.fn(async () => ok);
		let signal!: AbortSignal;
		const id = launch({
			role,
			execute,
			recheck(_, context) {
				signal = context.signal;
				return held.wait;
			},
		});
		await vi.advanceTimersByTimeAsync(minutes * 60_000 - 1);
		expect(signal.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(signal.aborted).toBe(true);
		manager.cancel(id);
		expect(manager.status(id)).toMatchObject({ state: "draining", reason: "timeout" });
		expect(() => manager.fence()).toThrow();
		expect(() => manager.result(id)).toThrow(/not ready/);
		const next = launch();
		expect(manager.status(next)?.state).toBe("queued");
		expect(release).not.toHaveBeenCalled();
		held.release();
		await manager.drain();
		expect(manager.result(id)).toMatchObject({ state: "failed", reason: "timeout" });
		expect(manager.result(next)).toEqual(ok);
		expect(execute).not.toHaveBeenCalled();
		expect(release).toHaveBeenCalledTimes(role === impl ? 1 : 0);
	});

	it("drains all lenses and nested descendants after early rejection; ignores late updates", async () => {
		const held = gate();
		const events: TaskStatus[] = [];
		manager.subscribe(() => {
			throw new Error("observer");
		});
		manager.subscribe(async () => {
			throw new Error("async observer");
		});
		manager.subscribe((event) => {
			event.title = "changed";
		});
		manager.subscribe((event) => events.push(event));
		let nested!: TaskContext;
		let parent!: TaskContext;
		const id = launch({
			role: "vettingagents",
			async execute(context) {
				parent = context;
				await Promise.all(
					[0, 1, 2].map((i) =>
						context.child("vettingagents", async (lens) => {
							lens.update({ calls: 1, model: "actual", cost: 0 });
							if (!i) throw new Error("lens");
							if (i === 1)
								await lens.child("readsubagent", async (child) => {
									nested = child;
									await held.wait;
								});
						}),
					),
				);
				return ok;
			},
		});
		await vi.advanceTimersByTimeAsync(0);
		const status = manager.status(id)!;
		expect(status).toMatchObject({ activeChildren: 2, childCount: 4, title: "Status" });
		expect(status.children[2].parentId).toBe(status.children[1].id);
		expect(status.children[0].progress?.cost).toBe(0);
		expect(nested.signal).toBe(parent.signal);
		expect(nested.deadline).toBe(parent.deadline);
		manager.cancel(id);
		manager.cancel(id);
		expect(nested.signal.aborted).toBe(true);
		expect(manager.busy).toBe(true);
		held.release();
		await manager.drain();
		nested.update({ calls: 123 });
		manager.cancel(id);
		await vi.advanceTimersByTimeAsync(0);
		expect(events.at(-1)).toMatchObject({ state: "cancelled", activeChildren: 0 });
		expect(events.filter((event) => event.state === "cancelled")).toHaveLength(1);
		expect(events.map(({ sequence }) => sequence)).toEqual(events.map((_, i) => i + 1));
	});

	it.each(["timeout", "cancelled"])(
		"preserves opted-in native failures on %s without accepting success",
		async (reason) => {
			const held = gate();
			const value = { isError: true, structuredContent: { complete: false, findings: ["partial"] } };
			const job = manager.foreground(
				request({
					async execute() {
						await held.wait;
						return { state: "failed", retainFailureOnStop: true, value };
					},
				}),
			);
			await vi.advanceTimersByTimeAsync(0);
			if (reason === "timeout") await vi.advanceTimersByTimeAsync(30 * 60_000);
			else manager.cancel(job.id);
			expect(manager.status(job.id)?.state).toBe("draining");
			held.release();
			const terminal = { state: reason === "timeout" ? "failed" : "cancelled", reason };
			const result = await job.completion;
			expect(result.value).toBe(value);
			expect(result).toMatchObject(terminal);
			expect(manager.status(job.id)).toMatchObject(terminal);
		},
	);

	it("lets foreground abort win before terminal commit, not after; releases the guard only after descendants", async () => {
		const held = gate();
		const release = vi.fn();
		manager = new SubagentTaskManager("s", 1, 2, () => ({ release, transfer: () => Symbol() }));
		const parent = new AbortController();
		const first = manager.foreground(
			request({
				role: impl,
				signal: parent.signal,
				async execute(context) {
					void context.child("debuggersubagent", async () => held.wait);
					return { state: "completed", retainFailureOnStop: true, value: { handoffAccepted: true } };
				},
			}),
		);
		const second = launch();
		await vi.advanceTimersByTimeAsync(0);
		parent.abort();
		manager.cancel(second);
		expect(manager.status(second)?.state).toBe("completed");
		expect(manager.status(first.id)?.state).toBe("draining");
		expect(release).not.toHaveBeenCalled();
		expect(() => launch({ role: impl, runId: "new" })).toThrow(/busy/);
		held.release();
		await expect(first.completion).rejects.toThrow(/cancelled/);
		expect(release).toHaveBeenCalledOnce();
		expect(manager.status(first.id)).toMatchObject({ state: "cancelled", possiblePartialEdits: true });
	});

	it("unlinks authority on rollback, expiry, queued cancellation and completion", async () => {
		const grant = new AbortController();
		const project = { role: "custom_agent", agent: "project:audit", revocationSignal: grant.signal } as const;
		const listeners = () => getEventListeners(grant.signal, "abort");
		const first = manager.reserve(request(project));
		expect(listeners()).toHaveLength(1);
		first.rollback();
		expect(listeners()).toHaveLength(0);
		manager.reserve(request(project));
		await vi.advanceTimersByTimeAsync(30_000);
		expect(listeners()).toHaveLength(0);
		const normal = launch(project);
		const queued = launch(project);
		expect(listeners()).toHaveLength(2);
		manager.cancel(queued);
		expect(listeners()).toHaveLength(1);
		await manager.drain();
		expect(listeners()).toHaveLength(0);
		const pending = manager.reserve(request(project));
		grant.abort();
		expect(() => pending.commit()).toThrow(/unavailable/);
		expect(() => manager.reserve(request(project))).toThrow(/cancelled/);
		expect(manager.busy).toBe(false);
		expect(manager.result(normal)).toEqual(ok);
	});

	it("keeps a committed grant through descendant cleanup and discards late success", async () => {
		const launcher = new AbortController();
		const grant = new AbortController();
		const held = gate();
		let descendant!: TaskContext;
		const id = launch({
			role: "custom_agent",
			agent: "project:audit",
			signal: launcher.signal,
			revocationSignal: grant.signal,
			async execute(root) {
				void root.child("custom_agent", async (child) => {
					descendant = child;
					await held.wait;
					child.finishChild(true, {
						incomplete: false,
						totals: { input: 10, output: 4, cost: 5, cacheRead: 0, cacheWrite: 0 },
					});
				});
				return { state: "completed", value: { structuredContent: { status: "completed" } } };
			},
		});
		launcher.abort();
		await vi.advanceTimersByTimeAsync(0);
		expect(descendant.signal.aborted).toBe(false);
		grant.abort();
		expect(descendant.signal.aborted).toBe(true);
		expect(manager.status(id)).toMatchObject({ state: "draining", activeChildren: 1 });
		const next = launch();
		expect(manager.status(next)?.state).toBe("queued");
		held.release();
		await manager.drain();
		expect(manager.result(id)).toEqual({ state: "cancelled", reason: "cancelled", value: null });
		expect(manager.inspect(id)?.children).toMatchObject([{ hasReceipt: true, usage: { cost: 5 } }]);
		expect(manager.result(next)).toEqual(ok);
	});

	it("transfers signal ownership at commit, isolates run cancellation and fences shutdown", async () => {
		const parent = new AbortController();
		const held = gate();
		const id = launch({
			signal: parent.signal,
			async execute() {
				await held.wait;
				return ok;
			},
		});
		const foreground = manager.foreground(request({ signal: parent.signal }));
		parent.abort();
		await expect(foreground.completion).rejects.toThrow(/cancelled/);
		expect(manager.status(id)?.state).toBe("running");
		const next = launch({ runId: "next" });
		manager.cancelRun("run");
		expect(manager.status(next)?.state).toBe("queued");
		const done = vi.fn();
		const shutdown = manager.shutdown().then(done);
		expect(() => launch()).toThrow(/owner/);
		await vi.advanceTimersByTimeAsync(0);
		expect(done).not.toHaveBeenCalled();
		expect(manager.status(next)?.state).toBe("cancelled");
		held.release();
		await shutdown;
		expect(manager.list()).toEqual([]);
		expect(vi.getTimerCount()).toBe(0);
	});

	it("wakes multiple any/all waiters; wait timeout and abort never cancel tasks", async () => {
		const held = gate();
		const a = launch();
		const b = launch({
			async execute() {
				await held.wait;
				return ok;
			},
		});
		expect(() => manager.wait([a, a])).toThrow();
		expect(() => manager.wait([a], "any", 120001)).toThrow();
		const any = manager.wait([a, b], "any");
		const all = manager.wait([a, b]);
		const timeout = manager.wait([b], "all", 10);
		const controller = new AbortController();
		const abort = manager.wait([b], "all", 100, controller.signal);
		await vi.advanceTimersByTimeAsync(10);
		controller.abort();
		expect((await abort)[0].state).toBe("running");
		expect((await timeout)[0].state).toBe("running");
		expect((await any).map((task) => task.state)).toEqual(["completed", "running"]);
		manager.cancel(a);
		held.release();
		expect((await all).map((task) => task.state)).toEqual(["completed", "completed"]);
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("retention", () => {
	it("reserves all detached slots before execution and only evicts optional or acknowledged terminal results", async () => {
		const ids = Array.from({ length: 32 }, (_, i) => launch({}, i !== 1));
		expect(() => launch()).toThrow(/retention/);
		await manager.drain();
		launch();
		expect(() => manager.result(ids[1])).toThrow(/expired/);
		const first = manager.result(ids[0]);
		first.value = null;
		expect(manager.result(ids[0])).toEqual(ok);
		expect(() => launch()).toThrow(/retention/);
		manager.acknowledge(ids[0]);
		launch();
		expect(() => manager.result(ids[0])).toThrow(/expired/);
		await manager.drain();
		expect(manager.list()).toHaveLength(32);
	});

	it("inspects cumulative calls without retaining private fields, reviving evicted previews or acknowledging", async () => {
		const entered = gate();
		const hold = gate();
		const events: TaskStatus[] = [];
		manager.subscribe((s) => {
			events.push(s);
		});
		const id = launch({
			async execute(root) {
				await root.child("readsubagent", async (child) => {
					const calls = Array.from({ length: 1200 }, (_, i) => ({
						id: `private-${i}`,
						name: i === 1199 ? "private-extension" : "read",
						args: { image: "private-data" },
						status: "running" as const,
						isError: false,
					}));
					child.update({ model: "provider/worker", turns: 1, cost: 3 }, calls);
					entered.release();
					await hold.wait;
					child.update(
						{ model: "provider/worker", turns: 2, cost: 4 },
						calls.map((c) => ({ ...c, status: "done", isError: true })),
					);
					child.finishChild(false, {
						incomplete: false,
						totals: { input: 10, output: 4, cost: 5, cacheRead: 0, cacheWrite: 0 },
					});
				});
				return { ...ok, value: "private-report" };
			},
		});
		await entered.wait;
		const active = manager.inspect(id)!;
		expect(active).toMatchObject({
			state: "running",
			omitted: true,
			children: [{ status: "running", calls: 1200, usage: { cost: 3 } }],
		});
		const worker = active.children[0];
		expect(worker.omittedCalls).toBeGreaterThan(0);
		expect(worker.toolCalls[0]).toMatchObject({
			id: String(worker.omittedCalls + 1),
			name: "read",
			status: "running",
		});
		expect(worker.toolCalls.at(-1)).toMatchObject({ id: "1200", name: "tool" });
		expect(Buffer.byteLength(JSON.stringify(active))).toBeLessThanOrEqual(65536);
		worker.toolCalls.length = 0;
		expect(manager.inspect(id)!.children[0].toolCalls.length).toBe(1200 - worker.omittedCalls);
		hold.release();
		await manager.drain();
		await vi.runAllTicks();
		const final = manager.inspect(id)!;
		expect(final.children[0]).toMatchObject({
			hasReceipt: true,
			status: "completed",
			usage: { cost: 5, turns: 2, input: 10 },
		});
		expect(final.children[0].omittedCalls).toBeGreaterThanOrEqual(worker.omittedCalls);
		expect(final.children[0].toolCalls.at(-1)).toMatchObject({ status: "done", isError: true });
		expect(Buffer.byteLength(JSON.stringify(final))).toBeLessThanOrEqual(65536);
		expect(JSON.stringify(final)).not.toContain("private");
		expect(events.length).toBeGreaterThan(0);
		expect(JSON.stringify([events, manager.listForInspection(), manager.status(id)])).not.toMatch(
			/private|toolCalls/,
		);
		expect(manager.result(id).value).toBe("private-report");
		expect(manager.status(id)?.acknowledged).toBe(false);
		await manager.shutdown();
		expect(manager.inspect(id)).toBeUndefined();
	});

	it("evicts previews across descendants before losing worker summaries", async () => {
		const id = launch({
			model: "https://user:private@host/model",
			async execute(root) {
				await root.child("debuggersubagent", async (worker) => {
					const call = {
						id: "private-id",
						name: "read",
						status: "done" as const,
						isError: false,
						args: "private-args",
					};
					worker.update({ model: "provider/model" }, [call]);
					await worker.child("readsubagent", async (nested) => {
						nested.update({ model: "provider/model?token=private" }, Array(700).fill(call));
					});
					worker.update({ model: "provider/model" }, [call, { ...call, name: "grep" }]);
				});
				return ok;
			},
		});
		await manager.drain();
		const detail = manager.inspect(id)!;
		expect(detail.children).toHaveLength(2);
		const [parent, nested] = detail.children;
		expect(parent).toMatchObject({ model: "provider/model", omittedCalls: 1, toolCalls: [{ name: "grep" }] });
		expect(nested.parentId).toBe(parent.id);
		expect(nested.omittedCalls).toBeGreaterThan(0);
		expect(nested.toolCalls.length + nested.omittedCalls).toBe(700);
		expect(JSON.stringify([detail, manager.status(id)])).not.toContain("private");
		expect(Buffer.byteLength(JSON.stringify(detail))).toBeLessThanOrEqual(65536);
	});

	it("bounds UTF-8 evidence separately from sanitized metadata; never truncates into success", async () => {
		const data = {
			state: "completed",
			value: { handoffAccepted: true, text: "é".repeat(500_000) },
			evidencePaths: ["proof.md"],
		} as const;
		const execute = async (context: TaskContext) => {
			const extra = { calls: 1, prompt: "private" };
			context.update(extra);
			for (let i = 0; i < 200; i++) {
				await context.child("readsubagent", async (child) => child.update({ model: "m".repeat(256) }));
			}
			return { ...data, evidencePaths: [...data.evidencePaths] };
		};
		const id = launch({ execute, title: "x".repeat(500) });
		await manager.drain();
		expect(manager.result(id)).toMatchObject({
			state: "failed",
			reason: "result_too_large",
			value: { handoffAccepted: false, evidencePaths: ["proof.md"] },
		});
		const status = manager.status(id)!;
		expect(status.omitted).toBe(true);
		expect(status.title).toHaveLength(120);
		expect(status.progress).toEqual({ calls: 1 });
		expect(Buffer.byteLength(JSON.stringify(status))).toBeLessThanOrEqual(64 * 1024);
		const foreground = manager.foreground(
			request({
				async execute() {
					return { state: "completed", value: data.value };
				},
			}),
		);
		expect((await foreground.completion).value).toBe(data.value);
		expect(manager.status(foreground.id)).not.toHaveProperty("value");
	});
});
