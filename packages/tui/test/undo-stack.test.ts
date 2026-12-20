import assert from "node:assert";
import { describe, it } from "node:test";
import { UndoStack } from "../src/undo-stack.ts";

describe("UndoStack", () => {
	it("returns detached snapshots, most recent first", () => {
		const stack = new UndoStack<{ lines: string[] }>();
		const state = { lines: ["a"] };
		stack.push(state);
		state.lines.push("b");
		stack.push(state);
		state.lines.push("c");

		assert.deepStrictEqual(stack.pop(), { lines: ["a", "b"] });
		assert.deepStrictEqual(stack.pop(), { lines: ["a"] });
		assert.strictEqual(stack.pop(), undefined);
	});

	it("keeps the newest 1000 snapshots in order across repeated overflows", () => {
		const stack = new UndoStack<number>();
		for (let step = 0; step < 1000; step++) stack.push(step);
		assert.strictEqual(stack.length, 1000);

		for (let step = 1000; step < 1005; step++) {
			stack.push(step);
			assert.strictEqual(stack.length, 1000);
		}
		for (let step = 1004; step >= 5; step--) assert.strictEqual(stack.pop(), step);
		assert.strictEqual(stack.length, 0);
		assert.strictEqual(stack.pop(), undefined);
	});

	it("does not evict a snapshot when cloning fails at capacity", () => {
		const stack = new UndoStack<unknown>();
		for (let step = 0; step < 1000; step++) stack.push(step);

		assert.throws(() => stack.push(() => 1), { name: "DataCloneError" });
		assert.strictEqual(stack.length, 1000);
		assert.strictEqual(stack.pop(), 999);
	});

	it("clears an overflowing history and accepts new snapshots", () => {
		const stack = new UndoStack<number>();
		for (let step = 0; step < 1001; step++) stack.push(step);
		stack.clear();
		assert.strictEqual(stack.length, 0);
		assert.strictEqual(stack.pop(), undefined);

		stack.push(42);
		assert.strictEqual(stack.pop(), 42);
		assert.strictEqual(stack.pop(), undefined);
	});
});
