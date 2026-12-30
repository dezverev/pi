import { getEventListeners } from "node:events";
import { linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

	// #9: neither cancellation nor delivery authorizes a second writer after a lost handoff.
	it("keeps real partial edits fenced through draining and lost-report recovery", async () => {
		const cwd = mkdtempSync(join(tmpdir(), "task-recovery-"));
		const file = join(cwd, "partial.txt");
		const descendant = gate();
		try {
			writeFileSync(file, "original\n");
			manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
			const entered = gate();
			const id = launch({
				role: impl,
				cwd,
				async execute(context) {
					writeFileSync(file, "partial\n");
					void context.child("readsubagent", async () => descendant.wait);
					entered.release();
					return {
						state: "completed",
						value: { handoffAccepted: true, text: "late success" },
					};
				},
			});
			await entered.wait;
			const denied = (runId: string) => {
				try {
					launch({ role: impl, cwd, runId });
					return "";
				} catch (error) {
					return String(error);
				}
			};
			const running = denied("fresh-running");
			expect(running).toContain(id);
			expect(running).toMatch(/running.*wait.*finish.*drain.*task_result.*retry/i);
			expect(readFileSync(file, "utf8")).toBe("partial\n");

			manager.cancel(id);
			expect(manager.status(id)).toMatchObject({ state: "draining", reason: "cancelled" });
			const draining = denied("fresh-draining");
			expect(draining).toContain(id);
			expect(draining).toMatch(/draining.*wait.*cleanup.*task_result.*retry/i);
			descendant.release();
			await manager.drain();
			expect(readFileSync(file, "utf8")).toBe("partial\n");
			expect(manager.status(id)).toMatchObject({
				state: "cancelled",
				reportLost: true,
				possiblePartialEdits: true,
			});
			manager.acknowledge(id);
			const unresolved = denied("run");
			expect(unresolved).toContain(id);
			expect(unresolved).toMatch(/lost.*inspect.*files.*diff.*ledger.*idle \/tasks.*fresh user prompt/i);
			expect(unresolved).toMatch(/rejected this run.*review.*partial work.*fresh user prompt/i);

			manager.confirmImplementationInspection(id);
			const userOnly = denied("fresh");
			expect(userOnly).toContain(id);
			expect(userOnly).toMatch(/inspected loss.*user-only.*fresh user prompt/i);
			manager.setRecoveryRun("fresh");
			launch({ role: impl, cwd, runId: "fresh" });
			await manager.drain();
			expect(readFileSync(file, "utf8")).toBe("partial\n");
		} finally {
			descendant.release();
			await manager.drain();
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	// #22: only the retained native gate can allow a bounded delivery retry, never a report claim.
	it.each([
		["native", { gates: { handoffAccepted: true } }, true],
		["claim", { handoffAccepted: true }, false],
		["conflicting", { gates: { handoffAccepted: false }, structuredContent: { handoffAccepted: true } }, false],
		["lost", { gates: { handoffAccepted: true } }, false],
	] as const)("limits recovery to the accepted handoff's own run: %s", async (kind, value, eligible) => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const id = launch({
			role: impl,
			execute: async () => ({ state: "completed", value, reportLost: kind === "lost" ? true : undefined }),
		});
		await manager.drain();
		expect(manager.deliveryRecovery(id, "run")).toBeUndefined();
		manager.recordDeliveryIssue(id, "proof_mismatch");
		expect(manager.deliveryRecovery(id, "other")).toBeUndefined();
		expect(manager.deliveryRecovery(id, "run")).toBe(eligible ? "proof_mismatch" : undefined);
		manager.acknowledge(id);
		expect(manager.deliveryRecovery(id, "run")).toBeUndefined();
	});

	// #19: delivery permits a corrected assignment, not acceptance of the earlier failed requirement.
	it("admits same-run corrected work only after delivery and retains the rejection", async () => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const resolved = manager.beginImplementationSettlement("run");
		const id = launch({
			role: impl,
			async execute() {
				return { state: "blocked", value: { handoffAccepted: false, text: "needs review" } };
			},
		});
		await manager.drain();
		const denied = () => {
			try {
				launch({ role: impl });
				return "";
			} catch (error) {
				return String(error);
			}
		};
		const blocked = denied();
		expect(blocked).toContain(id);
		expect(blocked).toMatch(/undelivered.*task_result.*successful delivery.*retry/i);
		expect(blocked).not.toContain("fresh user prompt");
		const report = manager.result(id);
		manager.acknowledge(id);
		const corrected = launch({ role: impl, title: "Corrected assignment after inspection" });
		await manager.drain();
		expect(manager.status(corrected)).toMatchObject({ state: "completed", runId: "run" });
		expect(manager.status(id)).toMatchObject({ state: "blocked", acknowledged: true, runId: "run" });
		expect(manager.result(id)).toEqual(report);
		expect(resolved.has(id)).toBe(false);
	});

	// #19: an exception after the worker ran loses its report; a preflight refusal does not.
	it.each([false, true])("keeps the foreground loss fence only after worker dispatch: %s", async (dispatched) => {
		manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
		const job = manager.foreground(
			request({
				role: impl,
				async execute(context) {
					if (dispatched)
						await context.child(impl, async (worker) => {
							worker.finishChild(false, { incomplete: false }, "completed");
						});
					throw new Error("no report");
				},
			}),
		);
		await expect(job.completion).rejects.toThrow("no report");
		expect(manager.status(job.id)?.reportLost).toBe(dispatched ? true : undefined);
		const next = () => manager.foreground(request({ role: impl }));
		if (dispatched) expect(next).toThrow(/report loss/);
		else await next().completion;
	});

	// #19: goal-off teardown may precede the native rejection or race its final cleanup.
	it.each(["active", "during cleanup", "after teardown", "in next run", "late approval"])(
		"limits detached repair review to the live parent: %s",
		async (timing) => {
			manager = new SubagentTaskManager("s", 1, 1, reserveImplementation);
			const resolved = manager.beginImplementationSettlement("run");
			const implementation = {
				implementationDoc: "design.md",
				task: "Implement the change",
				acceptanceCriteria: ["Change works"],
				focusedValidation: ["Run focused tests"],
			};
			const ready = gate();
			const finish = gate();
			const id = launch({
				role: impl,
				implementation,
				async execute(context) {
					await context.child(impl, async (worker) => {
						worker.finishChild(false, { incomplete: false }, "completed");
					});
					const pause = () => {
						ready.release();
						return finish.wait;
					};
					if (timing !== "during cleanup") await pause();
					const prefix = {
						digest: "private-ledger",
						byteLength: 12,
						lineCount: 1,
						tailHasContent: false,
						owners: new Set<string>(),
					};
					context.recordImplementationStop?.({
						digest: "private-binding",
						responseSha256: "private-response",
						repair: { prefix },
					});
					if (timing === "during cleanup") await pause();
					if (timing === "late approval") context.recordImplementationStop?.({ approval: true });
					return { state: "blocked", reason: "handoff_rejected", value: { handoffAccepted: false } };
				},
			});
			await ready.wait;
			if (timing !== "active") manager.setRecoveryRun(undefined);
			if (timing === "in next run") {
				manager.beginImplementationSettlement("next");
				manager.setRecoveryRun("next");
			}
			finish.release();
			await manager.drain();
			expect(manager.status(id)).toMatchObject({
				state: "blocked",
				reason: "handoff_rejected",
				acknowledged: false,
			});
			expect(manager.result(id).value).toEqual({ handoffAccepted: false });
			expect(JSON.stringify([manager.list(), manager.inspect(id), manager.result(id)])).not.toContain("private-");
			expect(() => launch({ role: impl, runId: "next" })).toThrow(/undelivered/);
			manager.acknowledge(id);
			const retry = () => {
				const revision = request({
					role: impl,
					implementation: {
						...implementation,
						task: "Append corrected evidence only",
						retry: {
							taskId: id,
							review: "Reviewed the report and restored the ledger",
							existingAuthority: true,
						},
					},
				});
				manager.reserve(revision).rollback();
			};
			expect(retry).toThrow(/fenced/);
			const deliver = () =>
				manager.observeImplementationDelivery({
					id,
					runId: "run",
					callId: "delivery",
					toolCallId: "delivery",
					assistantEntryId: "assistant",
					entryId: "result",
					toolName: "task_result",
					block: 0,
					sha256: "proof",
					batchDigest: "issued calls",
				});
			if (timing === "active") {
				deliver();
				expect(retry).not.toThrow();
				manager.setRecoveryRun(undefined);
			}
			deliver();
			expect(retry).toThrow(/fenced/);
			if (timing === "late approval") {
				expect(() => launch({ role: impl, runId: "next" })).toThrow(/user decision/);
			}
			expect(resolved.has(id)).toBe(false);
		},
	);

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

	it("never queues implementations and requires delivery even across runs after rejection", async () => {
		const release = vi.fn();
		const token = Symbol();
		const lock = vi.fn(() => ({ release, transfer: () => token }));
		manager = new SubagentTaskManager("s", 1, 1, lock);
		const next = () => manager.foreground(request({ role: impl }));
		const occupied = launch();
		expect(next).toThrow(occupied);
		expect(next).toThrow(/running.*wait.*finish.*drain.*retry/i);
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
		expect(fresh).toThrow(/undelivered/);
		expect(next).toThrow(/undelivered/);
		manager.acknowledge(id);
		await next().completion;
		expect(release).toHaveBeenCalledTimes(2);
		manager = new SubagentTaskManager("s", 1, 2, () => undefined);
		expect(next).toThrow(/busy/);
		expect(manager.busy).toBe(false);
	});
});

describe("foreground groups", () => {
	function cargo(wait: Promise<void>, workspace = false) {
		return request({
			resources: { cargoGpu: true, writes: workspace ? "workspace" : undefined },
			async execute() {
				await wait;
				return ok;
			},
		});
	}

	it("rolls back unpublished admissions, listeners and identities; denies direct and nested implementations", async () => {
		const lock = vi.fn(() => ({ release() {}, transfer: () => Symbol() }));
		manager = new SubagentTaskManager("s", 1, 2, lock);
		const controller = new AbortController();
		const recheck = vi.fn();
		const event = vi.fn();
		manager.subscribe(event);
		const first = request({ signal: controller.signal, revocationSignal: controller.signal, recheck });
		expect(() => manager.foregroundGroup([])).toThrow();
		expect(() => manager.foregroundGroup(Array.from({ length: 17 }, () => request()))).toThrow();
		for (const last of [first, request({ role: impl }), request({ signal: AbortSignal.abort() })]) {
			expect(() => manager.foregroundGroup([first, last])).toThrow();
			expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
			expect(manager.busy).toBe(false);
		}
		await Promise.resolve();
		expect(event).not.toHaveBeenCalled();
		expect(recheck).not.toHaveBeenCalled();
		const nested = request({
			role: "custom_agent",
			async execute(root) {
				await root.child("custom_agent", async (child) => {
					expect(() => child.reserveImplementation?.()).toThrow();
					expect(() => child.child(impl, async () => ok)).toThrow();
				});
				return ok;
			},
		});
		await Promise.all(manager.foregroundGroup([first, nested]).map((job) => job.completion));
		expect(lock).not.toHaveBeenCalled();
		expect(recheck).toHaveBeenCalledOnce();
	});

	it("progresses at one, rolls back capacity overflow and preserves required results", async () => {
		const required = launch();
		const batch = (length: number) => manager.foregroundGroup(Array.from({ length }, () => request()));
		const jobs = [...batch(16), ...batch(15)];
		const last = request();
		expect(() => manager.foregroundGroup([last, request()])).toThrow(/queue full/);
		jobs.push(...manager.foregroundGroup([last]));
		await Promise.all(jobs.map((job) => job.completion));
		expect(manager.status(required)?.acknowledged).toBe(false);
		expect(manager.result(required)).toEqual(ok);
		expect(manager.busy).toBe(false);
	});

	it("bounds conflicting waiters despite idle slots and rechecks detached commits", async () => {
		const lock = vi.fn(() => ({ release() {}, transfer: () => Symbol() }));
		manager = new SubagentTaskManager("s", 1, 16, lock);
		const hold = gate();
		const batch = () => Array.from({ length: 16 }, () => cargo(hold.wait));
		const ticket = manager.reserve(cargo(hold.wait));
		const jobs = [...manager.foregroundGroup(batch()), ...manager.foregroundGroup(batch())];
		const controller = new AbortController();
		const overflow = batch();
		overflow[0].signal = controller.signal;
		expect(() => manager.foregroundGroup(overflow)).toThrow(/queue full/);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
		expect(manager.list()).toHaveLength(33);
		jobs.push(manager.foreground(overflow[0]));
		expect(() => manager.foreground(overflow[1])).toThrow(/queue full/);
		expect(() => manager.reserve(overflow[1])).toThrow(/queue full/);
		expect(ticket.commit).toThrow(/queue full/);
		expect(manager.status(ticket.id)).toBeUndefined();
		expect(manager.list().filter((task) => task.state === "queued")).toHaveLength(32);
		await manager.foreground(request()).completion;
		hold.release();
		await Promise.all(jobs.map((job) => job.completion));
		expect(manager.busy).toBe(false);
		expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
		expect(lock).not.toHaveBeenCalled();
		await manager.foreground(overflow[1]).completion;
	});

	it("allows reads past a blocked dual claim but not a younger conflicting writer", async () => {
		manager = new SubagentTaskManager("s", 1, 2);
		const hold = gate();
		const next = gate();
		const [active, older, writer, read] = manager.foregroundGroup([
			cargo(hold.wait),
			cargo(next.wait, true),
			request({ resources: { writes: ["private-output"] }, cwd: tmpdir() }),
			request(),
		]);
		await read.completion;
		expect(manager.status(active.id)?.state).toBe("running");
		expect(manager.status(older.id)?.state).toBe("queued");
		expect(manager.status(writer.id)?.state).toBe("queued");
		expect(JSON.stringify(manager.list())).not.toContain("private-output");
		hold.release();
		await active.completion;
		expect(manager.status(older.id)?.state).toBe("running");
		expect(manager.status(writer.id)?.state).toBe("queued");
		next.release();
		await Promise.all([older.completion, writer.completion]);
	});

	it("freezes canonical ancestor claims through cancelled descendant drain but allows disjoint siblings", async () => {
		manager = new SubagentTaskManager("s", 1, 2);
		const cwd = mkdtempSync(join(tmpdir(), "task-claims-"));
		try {
			mkdirSync(join(cwd, "real"));
			symlinkSync(join(cwd, "real"), join(cwd, "alias"), "junction");
			writeFileSync(join(cwd, "file"), "");
			linkSync(join(cwd, "file"), join(cwd, "hard"));
			symlinkSync(join(cwd, "missing"), join(cwd, "dangling"), "junction");
			for (const path of ["", "alias/../file", "hard", "dangling/out", "bad\0path"]) {
				expect(() => manager.foregroundGroup([request(), request({ cwd, resources: { writes: [path] } })])).toThrow(
					/claim/,
				);
				expect(manager.busy).toBe(false);
			}
			const held = gate();
			const writes = ["alias/Café"];
			const [active, conflict, sibling] = manager.foregroundGroup([
				request({
					cwd,
					resources: { writes },
					async execute(root) {
						void root.child("readsubagent", async () => held.wait);
						return ok;
					},
				}),
				request({ cwd, resources: { writes: [join(cwd, "real", "CAFE\u0301", "child")] } }),
				request({ cwd, resources: { writes: ["real/Café2"] } }),
			]);
			writes[0] = "other";
			await sibling.completion;
			manager.cancel(active.id);
			await manager.foreground(request()).completion;
			expect(manager.status(active.id)?.state).toBe("draining");
			expect(manager.status(conflict.id)?.state).toBe("queued");
			held.release();
			await expect(active.completion).rejects.toThrow(/cancelled/);
			await conflict.completion;
		} finally {
			rmSync(cwd, { recursive: true, force: true });
		}
	});

	it("cancels a queued claim independently and drains its binding without blocking younger jobs", async () => {
		manager = new SubagentTaskManager("s", 1, 2);
		const hold = gate();
		const binding = gate();
		const execute = vi.fn(async () => ok);
		const [active, waiting, younger] = manager.foregroundGroup([
			cargo(hold.wait),
			request({
				resources: { cargoGpu: true, writes: "workspace" },
				async bindQueuedProfile() {
					await binding.wait;
					return { model: "bound", thinking: "low" };
				},
				execute,
			}),
			request({ resources: { writes: "workspace" } }),
		]);
		manager.cancel(waiting.id);
		await younger.completion;
		expect(manager.status(waiting.id)?.state).toBe("draining");
		binding.release();
		await expect(waiting.completion).rejects.toThrow(/cancelled/);
		expect(execute).not.toHaveBeenCalled();
		hold.release();
		await active.completion;
	});

	it("holds the lane through throwing lease cleanup, then releases it", async () => {
		const resources = { cargoGpu: true };
		const later = vi.fn(() => {});
		const release = vi.fn(() => {
			throw new Error("cleanup");
		});
		manager = new SubagentTaskManager("s", 1, 2, () => ({ release, transfer: () => Symbol() }));
		const ticket = manager.reserve(request({ role: impl, resources }));
		const [job] = manager.foregroundGroup([request({ resources, recheck: later })]);
		expect(manager.status(job.id)?.state).toBe("queued");
		ticket.commit();
		await job.completion;
		expect(release).toHaveBeenCalledOnce();
		expect(release.mock.invocationCallOrder[0]).toBeLessThan(later.mock.invocationCallOrder[0]);
		expect(manager.status(ticket.id)?.reason).toBe("cleanup_failed");
		expect(later).toHaveBeenCalledOnce();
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
