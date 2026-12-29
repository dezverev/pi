import { describe, expect, test } from "vitest";
import { CoopError, CoopState, LIMITS } from "../src/extensions/zz-coop/state.ts";

function expectStatus(status: number, action: () => unknown): void {
	let thrown: unknown;
	try {
		action();
	} catch (error) {
		thrown = error;
	}
	expect(thrown).toBeInstanceOf(CoopError);
	expect((thrown as CoopError).status).toBe(status);
}

function clockAt(initial = 1000): {
	clock: () => number;
	set: (next: number) => void;
	add: (amount: number) => void;
} {
	let now = initial;
	return {
		clock: () => now,
		set: (next) => {
			now = next;
		},
		add: (amount) => {
			now += amount;
		},
	};
}

describe("zz-coop host state", () => {
	test("join creates opaque credentials and unique case-insensitive names", () => {
		const state = new CoopState(() => 100);
		const first = state.join("build-host", "Linux runner");
		const second = state.join("BUILD-HOST", "Windows runner");

		expect(first.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(first.token).toMatch(/^[0-9a-f]{64}$/);
		expect(first.name).toBe("build-host");
		expect(second.name).toBe("BUILD-HOST-2");
		expect(second.token).not.toBe(first.token);

		const snapshot = state.snapshot();
		expect(snapshot.members.map((member) => member.online)).toEqual([true, true]);
		expect("token" in snapshot.members[0]).toBe(false);
		expect(JSON.stringify(snapshot)).not.toContain(first.token);
	});

	test("read APIs return isolated copies and poll scopes jobs and updates heartbeat", () => {
		const timer = clockAt();
		const state = new CoopState(timer.clock);
		const alice = state.join("alice", "one");
		const bob = state.join("bob", "two");
		const aliceJob = state.delegate(alice.id, "test Alice");
		state.delegate(bob.id, "test Bob");
		const report = state.publish("shared finding");

		const snapshot = state.snapshot();
		snapshot.members[0].description = "changed";
		snapshot.jobs[0].prompt = "changed";
		snapshot.reports[0].text = "changed";
		expect(state.snapshot().members[0].description).toBe("one");
		expect(state.getJob(aliceJob.id).prompt).toBe("test Alice");
		expect(state.snapshot().reports[0].text).toBe("shared finding");

		timer.add(LIMITS.heartbeatMs + 1);
		expect(state.snapshot().members.find((member) => member.id === alice.id)?.online).toBe(false);
		const polled = state.poll(alice.token);
		expect(polled.jobs.map((job) => job.id)).toEqual([aliceJob.id]);
		expect(polled.reports).toEqual([report]);
		expect(state.snapshot().members.find((member) => member.id === alice.id)?.online).toBe(true);
		polled.jobs[0].status = "cancelled";
		polled.reports[0].text = "tampered";
		expect(state.getJob(aliceJob.id).status).toBe("queued");
		expect(state.snapshot().reports[0].text).toBe("shared finding");
		expectStatus(409, () => state.delegate(bob.id, "still offline"));
	});

	test("progress polls refresh the heartbeat but only new events replace the isolated snapshot", () => {
		const timer = clockAt();
		const state = new CoopState(timer.clock);
		const { id, token } = state.join("worker", "one");
		const jobId = state.delegate(id, "task").id;
		timer.set(1100);
		const started = state.start(token, jobId);
		const waiting = { phase: "waiting", turns: 0, toolCalls: 0, activeTools: 0, events: 0 };
		expect(started.progress).toEqual({ ...waiting, lastActivityAt: 1100 });
		timer.set(1200);
		expect(state.poll(token).jobs[0]).toEqual(started);
		expect(state.poll(token, { jobId, activity: waiting }).jobs[0]).toEqual({ ...started, updatedAt: 1200 });

		timer.set(1300);
		const tool = { phase: "tool", turns: 1, toolCalls: 2, activeTools: 2, events: 6, lastTool: "A_1.b-c" };
		const activity = { ...tool, lastActivityAt: 1, output: "private" };
		const polled = state.poll(token, { jobId, activity }).jobs[0];
		const expected = { ...tool, lastActivityAt: 1300 };
		expect(polled.progress).toStrictEqual(expected);
		activity.events = 99;
		for (const copy of [polled, state.getJob(jobId), state.snapshot().jobs[0], state.start(token, jobId)]) {
			expect(copy.progress).toStrictEqual(expected);
			if (copy.progress) copy.progress.events = 100;
		}
		expect(state.getJob(jobId).progress).toStrictEqual(expected);
		for (const events of [6, 5]) {
			timer.add(100);
			state.poll(token, { jobId, activity: { ...waiting, phase: "model", events } });
			expect(state.getJob(jobId)).toMatchObject({ updatedAt: timer.clock(), progress: expected });
		}
		timer.set(1400);
		state.poll(token, { jobId, activity: tool });
		expect(state.getJob(jobId).updatedAt).toBe(1500);
		timer.set(1600);
		const model = { ...tool, phase: "model", activeTools: 0, events: 7 };
		state.poll(token, { jobId, activity: model });
		expect(state.getJob(jobId).progress).toStrictEqual({ ...model, lastActivityAt: 1600 });
	});

	test("only the authenticated owner can update running jobs and finish clears progress", () => {
		const timer = clockAt();
		const state = new CoopState(timer.clock);
		const { id, token } = state.join("worker", "one");
		const other = state.join("other", "two");
		const queued = state.delegate(id, "task");
		const activity = { phase: "model", turns: 1, toolCalls: 0, activeTools: 0, events: 1 };
		const update = { jobId: queued.id, activity };
		timer.add(100);
		expectStatus(409, () => state.poll(token, update));
		expect(state.getJob(queued.id)).toEqual(queued);
		const running = state.start(token, queued.id);
		timer.add(100);
		expectStatus(401, () => state.poll("bad", update));
		expectStatus(404, () => state.poll(other.token, update));
		expect(state.getJob(queued.id)).toEqual(running);
		state.poll(token, update);
		const finished = state.finish(token, queued.id, { status: "completed", result: "done" });
		expect(finished).not.toHaveProperty("progress");
		timer.add(100);
		expectStatus(409, () => state.poll(token, update));
		expect(state.getJob(queued.id)).toEqual(finished);
	});

	test("malformed progress never changes job or membership timestamps", () => {
		const timer = clockAt();
		const state = new CoopState(timer.clock);
		const { id, token } = state.join("worker", "one");
		const jobId = state.delegate(id, "task").id;
		state.start(token, jobId);
		const before = state.snapshot();
		timer.add(100);
		const activity = { phase: "model", turns: 1, toolCalls: 0, activeTools: 0, events: 1 };
		const malformed = [
			null,
			[],
			false,
			{},
			{ jobId },
			{ activity },
			{ jobId: 1, activity },
			{ jobId, activity: null },
		];
		for (const invalid of malformed) {
			expectStatus(400, () => state.poll(token, invalid));
		}
		for (const invalid of [
			{ phase: "idle" },
			{ phase: "waiting" },
			{ phase: "tool" },
			{ phase: "tool", toolCalls: 1, activeTools: 2 },
			{ phase: "model", toolCalls: 1, activeTools: 1 },
			{ lastTool: "read" },
			{ turns: -1 },
			{ toolCalls: 1.5 },
			{ activeTools: "0" },
			{ events: Number.MAX_SAFE_INTEGER + 1 },
			{ events: undefined },
			...[null, 1, "", "bad/name", "α", "x".repeat(65)].map((lastTool) => ({ toolCalls: 1, lastTool })),
		]) {
			expectStatus(400, () => state.poll(token, { jobId, activity: { ...activity, ...invalid } }));
		}
		expect(state.snapshot()).toEqual(before);
	});

	test("job transitions enforce ownership, one running job, and retry semantics", () => {
		const state = new CoopState(() => 2000);
		const alice = state.join("alice", "one");
		const bob = state.join("bob", "two");
		const first = state.delegate(alice.id, "first");
		const second = state.delegate(alice.id, "second");
		const bobsJob = state.delegate(bob.id, "bob job");

		expectStatus(404, () => state.start(bob.token, first.id));
		expect(state.start(alice.token, first.id).status).toBe("running");
		expect(state.start(alice.token, first.id).status).toBe("running");
		expectStatus(409, () => state.start(alice.token, second.id));
		expectStatus(409, () => state.reject(alice.token, first.id));
		expect(state.finish(alice.token, first.id, { status: "completed", result: "done" }).status).toBe("completed");
		expect(state.finish(alice.token, first.id, { status: "completed", result: "done" }).result).toBe("done");
		expectStatus(409, () => state.finish(alice.token, first.id, { status: "completed", result: "different" }));
		expectStatus(409, () => state.start(alice.token, first.id));

		expect(state.reject(alice.token, second.id).status).toBe("rejected");
		expect(state.reject(alice.token, second.id).status).toBe("rejected");
		expectStatus(409, () => state.start(alice.token, second.id));
		expectStatus(409, () => state.finish(alice.token, second.id, { status: "failed", result: "no" }));
		const cancelled = state.cancel(bobsJob.id);
		expect(cancelled.status).toBe("cancelled");
		expect(state.cancel(bobsJob.id)).toEqual(cancelled);
		expectStatus(409, () => state.start(bob.token, bobsJob.id));
	});

	test("leave revokes authentication and cancels queued and running work", () => {
		const state = new CoopState(() => 3000);
		const worker = state.join("worker", "description");
		const running = state.delegate(worker.id, "running");
		const queued = state.delegate(worker.id, "queued");
		state.start(worker.token, running.id);

		state.leave(worker.token);
		expect(state.getJob(running.id).status).toBe("cancelled");
		expect(state.getJob(running.id)).not.toHaveProperty("progress");
		expect(state.getJob(queued.id).status).toBe("cancelled");
		expect(state.snapshot().members).toHaveLength(0);
		expectStatus(401, () => state.poll(worker.token));
		expectStatus(401, () => state.start(worker.token, running.id));
	});

	test("inputs are validated and terminal control characters are sanitized", () => {
		const state = new CoopState();
		expectStatus(400, () => state.join("bad host", "description"));
		expectStatus(400, () => state.join("host\n", "description"));
		expectStatus(400, () => state.join("", "description"));
		expectStatus(400, () => state.join("a".repeat(LIMITS.hostname + 1), "description"));
		const member = state.join("valid-host", "description\u0007");
		expect(state.snapshot().members[0].description).toBe("description ");

		expectStatus(400, () => state.delegate(member.id, ""));
		expectStatus(400, () => state.delegate(member.id, "x".repeat(LIMITS.prompt + 1)));
		const job = state.delegate(member.id, "prompt\u0000text");
		expect(job.prompt).toBe("prompt text");
		state.start(member.token, job.id);
		expectStatus(400, () => state.finish(member.token, job.id, null as never));
		expectStatus(400, () => state.finish(member.token, job.id, { status: "ok", result: "x" } as never));
		expectStatus(400, () => state.finish(member.token, job.id, { status: "failed", result: 12 } as never));
		expectStatus(400, () =>
			state.finish(member.token, job.id, { status: "failed", result: "x".repeat(LIMITS.result + 1) }),
		);
		const completed = state.finish(member.token, job.id, { status: "failed", result: "bad\u001b[2J" });
		expect(completed.result).toBe("bad [2J");
		expectStatus(400, () => state.publish(""));
		expectStatus(400, () => state.publish("x".repeat(LIMITS.report + 1)));
		expect(state.publish("report\u0007").text).toBe("report ");
	});

	test("capacity limits are bounded and reports retain only the latest entries", () => {
		const state = new CoopState();
		const workers: ReturnType<CoopState["join"]>[] = [];
		for (let index = 0; index < LIMITS.members; index += 1) {
			workers.push(state.join(`host-${index}`, `runner ${index}`));
		}
		expectStatus(409, () => state.join("overflow", "runner"));

		for (let index = 0; index < LIMITS.jobs; index += 1) {
			state.delegate(workers[0].id, `job ${index}`);
		}
		expectStatus(409, () => state.delegate(workers[0].id, "overflow"));

		for (let index = 0; index < LIMITS.reports + 3; index += 1) {
			state.publish(`report ${index}`);
		}
		const reports = state.snapshot().reports;
		expect(reports).toHaveLength(LIMITS.reports);
		expect(reports[0].text).toBe("report 3");
		expect(reports.at(-1)?.text).toBe(`report ${LIMITS.reports + 2}`);
	});
});
