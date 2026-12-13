import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { SessionManager, type SessionMovementLease } from "../../src/core/session-manager.ts";

type Movement = Omit<SessionMovementLease, "release">;

function expectDenied(target: Movement, id: string, error: RegExp) {
	expect(() => target.setSessionFile("unused.jsonl")).toThrow(error);
	expect(() => target.newSession()).toThrow(error);
	expect(() => target.branch(id)).toThrow(error);
	expect(() => target.resetLeaf()).toThrow(error);
	expect(() => target.branchWithSummary(id, "summary")).toThrow(error);
	expect(() => target.createBranchedSession(id)).toThrow(error);
}

describe("SessionManager movement lease", () => {
	it("blocks raw movement before effects, but not appends or independent managers", () => {
		const manager = SessionManager.inMemory();
		const session = manager.getSessionId();
		const root = manager.appendCustomEntry("root");
		const move = manager.resetLeaf.bind(manager);
		manager.acquireMovementLease();
		expect(() => manager.acquireMovementLease()).toThrow(/leased/);
		const leaf = manager.appendCustomEntry("child");
		expect(move).toThrow(/leased/);
		expectDenied(manager, root, /leased/);
		expect(manager.getSessionFile()).toBeUndefined();
		expect(manager.getSessionId()).toBe(session);
		expect(manager.getLeafId()).toBe(leaf);
		expect(manager.getEntries().map((entry) => entry.id)).toEqual([root, leaf]);
		SessionManager.inMemory().acquireMovementLease().newSession();
	});

	it.each(["leased", "unleased"])("preserves synchronous %s movement results", (mode) => {
		const manager = SessionManager.inMemory();
		const target = mode === "leased" ? manager.acquireMovementLease() : manager;
		const root = manager.appendCustomEntry("root");
		manager.appendCustomEntry("child");
		target.branch(root);
		expect(manager.getLeafId()).toBe(root);
		target.resetLeaf();
		expect(manager.getLeafId()).toBeNull();
		const summary = target.branchWithSummary(root, "summary", { value: 1 }, true);
		expect(manager.getLeafId()).toBe(summary);
		expect(manager.getEntry(summary)).toMatchObject({ parentId: root, summary: "summary", fromHook: true });
		const previous = manager.getSessionId();
		expect(target.createBranchedSession(root)).toBeUndefined();
		expect(manager.getSessionId()).not.toBe(previous);
		expect(manager.getLeafId()).toBe(root);
		expect(target.newSession()).toBeUndefined();
		expect(manager.getEntries()).toEqual([]);
		const file = resolve(`${randomUUID()}.jsonl`);
		const beforeSwitch = manager.getSessionId();
		target.setSessionFile(file);
		expect(manager.getSessionFile()).toBe(file);
		expect(manager.getSessionId()).not.toBe(beforeSwitch);
	});

	it("does not grant reentrant, deferred or post-error raw access", async () => {
		const manager = SessionManager.inMemory();
		const lease = manager.acquireMovementLease();
		let deferred: Promise<void> | undefined;
		lease.newSession({
			get parentSession() {
				expect(() => manager.resetLeaf()).toThrow(/leased/);
				deferred = Promise.resolve().then(() => manager.resetLeaf());
				return "parent";
			},
		});
		await expect(deferred).rejects.toThrow(/leased/);
		expect(() => lease.branch("missing")).toThrow(/not found/);
		expect(() => manager.resetLeaf()).toThrow(/leased/);
		lease.resetLeaf();
	});

	it("revokes every capability and ignores stale releases across reacquisition", () => {
		const manager = SessionManager.inMemory();
		const root = manager.appendCustomEntry("root");
		const stale = manager.acquireMovementLease();
		stale.release();
		expectDenied(stale, root, /expired/);
		manager.resetLeaf();
		const current = manager.acquireMovementLease();
		stale.release();
		expectDenied(stale, root, /expired/);
		expectDenied(manager, root, /leased/);
		current.branch(root);
		expect(manager.getLeafId()).toBe(root);
		current.release();
		manager.newSession();
		expect(manager.getLeafId()).toBeNull();
	});
});
