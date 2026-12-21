import assert from "node:assert";
import { describe, it } from "node:test";
import { Box } from "../src/components/box.ts";
import { Spacer } from "../src/components/spacer.ts";
import { Text } from "../src/components/text.ts";
import { type Component, Container, type TuiMouseEvent } from "../src/tui.ts";

function press(x: number, y: number, width: number, height: number): TuiMouseEvent {
	return {
		type: "press",
		button: "left",
		x,
		y,
		screenX: x,
		screenY: y,
		width,
		height,
		shift: false,
		alt: false,
		ctrl: false,
	};
}

// #9549: don't copy all transcript rows again at each level of nesting.
describe("container output reuse", () => {
	it("keeps nested output while unchanged and leaves earlier frames intact on edits", () => {
		const text = new Text("hello", 0, 0);
		const inner = new Container();
		inner.addChild(text);
		inner.addChild(new Spacer());
		const box = new Box(1, 0);
		box.addChild(inner);
		const outer = new Container();
		outer.addChild(box);

		const first = outer.render(10);
		const boxed = box.render(10);
		const content = inner.render(8);
		assert.strictEqual(outer.render(10), first);
		assert.strictEqual(box.render(10), boxed);
		assert.strictEqual(inner.render(8), content);

		text.setText("new\nrows");
		const changed = outer.render(10);
		assert.deepStrictEqual(changed, [" new      ", " rows     ", "          "]);
		assert.strictEqual(outer.render(10), changed);
		assert.deepStrictEqual(first, [" hello    ", "          "]);
		assert.deepStrictEqual(boxed, first);
		assert.deepStrictEqual(content, ["hello   ", ""]);
	});

	it("renders every child once in order, including fresh equal arrays and changes in the middle", () => {
		const calls: string[] = [];
		const values = ["a", "b", "c"];
		const box = new Box(1, 0);
		for (let i = 0; i < values.length; i++) {
			box.addChild({
				render: (width) => {
					calls.push(`${i}:${width}`);
					return [values[i]!];
				},
				invalidate() {},
			});
		}
		const first = box.render(5);
		assert.strictEqual(box.render(5), first);
		values[1] = "x";
		assert.deepStrictEqual(box.render(5), [" a   ", " x   ", " c   "]);
		assert.deepStrictEqual(box.render(6), [" a    ", " x    ", " c    "]);
		const initial = ["0:3", "1:3", "2:3"];
		assert.deepStrictEqual(calls, initial.concat(initial, initial, ["0:4", "1:4", "2:4"]));
	});

	it("uses the latest equal built-in output by identity without reading its rows again", () => {
		const box = new Box(0, 0);
		box.addChild(new Text("same", 0, 0));
		const parent = new Container();
		parent.addChild(box);
		const first = parent.render(10);
		const prior = box.render(10);
		box.invalidate();
		const current = box.render(10);
		assert.notStrictEqual(current, prior);
		const row = current[0];
		let reads = 0;
		Object.defineProperty(current, 0, {
			get() {
				reads++;
				return row;
			},
		});
		assert.strictEqual(parent.render(10), first);
		assert.strictEqual(reads, 1);
		assert.strictEqual(parent.render(10), first);
		assert.strictEqual(reads, 1);
	});

	it("tracks child count, identity, order and width even if the joined rows look the same", () => {
		const container = new Container();
		const a = new Spacer();
		const b = new Spacer();
		const empty = container.render(5);
		assert.strictEqual(container.render(5), empty);
		container.addChild(a);
		const one = container.render(5);
		assert.deepStrictEqual(one, [""]);
		container.addChild(b);
		const two = container.render(5);
		assert.deepStrictEqual(two, ["", ""]);
		container.children.reverse();
		const reversed = container.render(5);
		assert.notStrictEqual(reversed, two);
		container.children[1] = new Spacer();
		const replaced = container.render(5);
		assert.notStrictEqual(replaced, reversed);
		assert.notStrictEqual(container.render(6), replaced);
		container.removeChild(b);
		assert.deepStrictEqual(container.render(6), one);
		container.clear();
		assert.deepStrictEqual(container.render(6), []);
	});

	it("follows siblings added or removed during render, including on a cache hit", () => {
		for (const parent of [new Container(), new Box(0, 0)]) {
			const sibling = { render: () => ["b"], invalidate() {}, handleMouse: () => ({ focus: true }) };
			let show = true;
			parent.addChild({
				render() {
					if (!show) parent.removeChild(sibling);
					else if (!parent.children.includes(sibling)) parent.addChild(sibling);
					return ["a"];
				},
				invalidate() {},
			});
			parent.addChild(sibling);
			const first = parent.render(1);
			show = false;
			assert.deepStrictEqual(parent.render(1), ["a"]);
			assert.strictEqual(parent.handleMouse(press(0, 1, 1, 2)), undefined);
			assert.deepStrictEqual(first, ["a", "b"]);
			show = true;
			assert.deepStrictEqual(parent.render(1), first);
			assert.strictEqual(parent.handleMouse(press(0, 1, 1, 2))?.focusTarget, sibling);
		}
	});

	it("picks up edits, growth, shrinkage and empty output from the same extension array", () => {
		const box = new Box(0, 0);
		const container = new Container();
		container.addChild(box);
		const rows = ["a"];
		box.addChild({ render: () => rows, invalidate() {} });
		const first = container.render(1);
		assert.strictEqual(container.render(1), first);
		rows[0] = "b";
		assert.deepStrictEqual(container.render(1), ["b"]);
		rows.push("c");
		const grown = container.render(1);
		assert.deepStrictEqual(grown, ["b", "c"]);
		rows.shift();
		assert.deepStrictEqual(container.render(1), ["c"]);
		rows.length = 0;
		const empty = container.render(1);
		assert.deepStrictEqual(empty, []);
		assert.strictEqual(container.render(1), empty);
		rows.push("d");
		assert.deepStrictEqual(container.render(1), ["d"]);
		assert.deepStrictEqual(first, ["a"]);
		assert.deepStrictEqual(grown, ["b", "c"]);
	});

	it("rebuilds from current parts when a later child changes", () => {
		const container = new Container();
		let head = ["head"];
		const tail = ["tail"];
		container.addChild({ render: () => head, invalidate() {} });
		container.addChild({ render: () => tail, invalidate() {} });
		const prior = head;
		const first = container.render(10);
		head = ["head"];
		assert.strictEqual(container.render(10), first);
		prior.push("stale");
		tail[0] = "changed";
		assert.deepStrictEqual(container.render(10), ["head", "changed"]);
		head.push("second");
		assert.deepStrictEqual(container.render(10), ["head", "second", "changed"]);
	});

	it("captures each position before a later render reuses the same scratch buffer", () => {
		const scratch: string[] = [];
		const container = new Container();
		let tail = "b";
		for (const head of [true, false]) {
			container.addChild({
				render() {
					scratch.length = 0;
					if (head) scratch.push("a", "a");
					else scratch.push(tail);
					return scratch;
				},
				invalidate() {},
			});
		}
		const first = container.render(1);
		assert.deepStrictEqual(first, ["a", "a", "b"]);
		assert.strictEqual(container.render(1), first);
		tail = "c";
		assert.deepStrictEqual(container.render(1), ["a", "a", "c"]);
	});

	it("does not reuse an undrawn child update after a later render throws", () => {
		const text = new Text("a", 0, 0);
		const inner = new Container();
		inner.addChild(text);
		const parent = new Container();
		parent.addChild(inner);
		let fail = false;
		parent.addChild({
			render() {
				if (fail) throw new Error("interrupted");
				return [];
			},
			invalidate() {},
		});
		assert.deepStrictEqual(parent.render(1), ["a"]);
		text.setText("b");
		fail = true;
		assert.throws(() => parent.render(1), /interrupted/);
		fail = false;
		assert.deepStrictEqual(parent.render(1), ["b"]);
	});

	it("does not accumulate in-place decoration by render overrides", () => {
		let prefix = "a";
		class Label extends Container {
			override render(width: number): string[] {
				const lines = super.render(width);
				lines[0] = prefix + lines[0];
				return lines;
			}
		}
		class Tail extends Spacer {
			override render(width: number): string[] {
				const lines = super.render(width);
				lines[0] += prefix;
				return lines;
			}
		}
		class Footer extends Container {
			override render(width: number): string[] {
				const lines = super.render(width);
				lines.push(prefix);
				return lines;
			}
		}
		class Frame extends Box {
			override render(width: number): string[] {
				const lines = super.render(width);
				lines[0] += prefix;
				return lines;
			}
		}
		const label = new Label();
		label.addChild(new Spacer());
		const frame = new Frame(0, 0);
		frame.addChild(new Tail());
		const parent = new Container();
		parent.addChild(label);
		parent.addChild(frame);
		parent.addChild(new Footer());
		const first = parent.render(2);
		assert.deepStrictEqual(first, ["a", "a a", "a"]);
		assert.strictEqual(parent.render(2), first);
		prefix = "b";
		assert.deepStrictEqual(parent.render(2), ["b", "b b", "b"]);
	});

	it("resamples the background, preserves padding and skips restyling unchanged rows", () => {
		let color = "A";
		const calls: string[] = [];
		const box = new Box(1, 1, (text) => {
			calls.push(text);
			return color + text;
		});
		box.addChild({ render: () => ["x"], invalidate() {} });
		const first = box.render(5);
		assert.deepStrictEqual(first, ["A     ", "A x   ", "A     "]);
		calls.length = 0;
		assert.strictEqual(box.render(5), first);
		assert.deepStrictEqual(calls, ["test"]);
		color = "B";
		assert.deepStrictEqual(box.render(5), ["B     ", "B x   ", "B     "]);
		box.setPaddingX(2);
		assert.deepStrictEqual(box.render(5), ["B     ", "B  x  ", "B     "]);
		box.setBgFn(undefined);
		assert.deepStrictEqual(box.render(5), ["     ", "  x  ", "     "]);
		box.clear();
		const empty = box.render(5);
		assert.deepStrictEqual(empty, []);
		assert.strictEqual(box.render(5), empty);
	});

	it("keeps the original spacer row counts and reuses the array across widths", () => {
		const counts = [0, -1, Number.NaN, 1.5, 2].map((n) => new Spacer(n).render(10).length);
		assert.deepStrictEqual(counts, [0, 0, 0, 2, 2]);
		const spacer = new Spacer(2);
		const first = spacer.render(10);
		spacer.setLines(1.1);
		assert.strictEqual(spacer.render(20), first);
		spacer.setLines(3);
		assert.deepStrictEqual(spacer.render(10), ["", "", ""]);
		assert.deepStrictEqual(first, ["", ""]);
	});

	it("joins large results without argument spreading", () => {
		const rows = new Array<string>(200_000).fill("x");
		const container = new Container();
		container.addChild({ render: () => rows, invalidate() {} });
		container.addChild(new Spacer());
		const first = container.render(1);
		assert.strictEqual(first.length, rows.length + 1);
		assert.strictEqual(container.render(1), first);
		rows[rows.length - 1] = "y";
		assert.deepStrictEqual(container.render(1).slice(-2), ["y", ""]);
		assert.deepStrictEqual(first.slice(-2), ["x", ""]);
	});
});

describe("drawn child layout", () => {
	it("measures on demand before the first draw, then dispatches with the drawn width", () => {
		const container = new Container();
		const box = new Box(1, 0);
		const widths: number[] = [];
		box.addChild({
			render(width) {
				widths.push(width);
				return ["a"];
			},
			invalidate() {},
			handleMouse: () => ({ handled: true }),
		});
		container.addChild(box);
		const event = press(1, 0, 10, 1);
		assert.strictEqual(container.handleMouse(event)?.target.width, 8);
		container.render(6);
		assert.strictEqual(container.handleMouse(event)?.target.width, 4);
		assert.deepStrictEqual(widths, [8, 4]);
	});

	it("uses saved heights until redraw even when mutable rows move between children", () => {
		const head = ["x", "x"];
		const tail = ["x"];
		const target = (rows: string[]): Component => ({
			render: () => rows,
			invalidate() {},
			handleMouse: () => ({ focus: true }),
		});
		const first = target(head);
		const second = target(tail);
		const container = new Container();
		container.addChild(first);
		container.addChild(second);
		const drawn = container.render(10);
		head.pop();
		tail.push("x");
		const event = press(1, 1, 10, 3);
		assert.strictEqual(container.handleMouse(event)?.focusTarget, first);
		const next = container.render(10);
		assert.deepStrictEqual(next, drawn);
		assert.notStrictEqual(next, drawn);
		assert.strictEqual(container.handleMouse(event)?.focusTarget, second);
		container.children.reverse();
		assert.strictEqual(container.handleMouse(press(1, 0, 10, 3))?.focusTarget, first);
		container.render(10);
		assert.strictEqual(container.handleMouse(press(1, 0, 10, 3))?.focusTarget, second);
	});

	it("dispatches inside drawn padding without re-rendering and keeps a delegating host focused", () => {
		class Host extends Container {
			handleInput(): void {}
		}
		const host = new Host();
		const box = new Box(1, 1);
		const events: TuiMouseEvent[] = [];
		let renders = 0;
		const input: Component = {
			render() {
				renders++;
				return ["a", "b"];
			},
			invalidate() {},
			handleMouse(event) {
				events.push(event);
				return { focus: true };
			},
		};
		host.addChild(new Spacer());
		host.addChild(box);
		box.addChild(new Spacer(2));
		box.addChild(input);
		const lines = host.render(10);
		assert.strictEqual(host.render(10), lines);
		box.setPaddingX(2);
		box.invalidate();
		box.clear();
		const event = press(1, 5, 10, lines.length);
		const result = host.handleMouse(event);
		assert.strictEqual(result?.focusTarget, host);
		assert.deepStrictEqual(result?.target, { component: input, originX: 1, originY: 4, width: 8, height: 2 });
		assert.deepStrictEqual(events, [{ ...event, x: 0, y: 1, width: 8, height: 2 }]);
		assert.strictEqual(host.handleMouse({ ...event, x: 0 }), undefined);
		assert.strictEqual(host.handleMouse({ ...event, x: 9 }), undefined);
		assert.strictEqual(host.handleMouse({ ...event, y: 6 }), undefined);
		assert.strictEqual(renders, 2);
		assert.deepStrictEqual(host.render(10), [""]);
		assert.strictEqual(box.handleMouse(press(2, 3, 10, 6)), undefined);
		box.addChild(input);
		host.render(10);
		assert.strictEqual(host.handleMouse(press(1, 2, 10, 5)), undefined);
		assert.strictEqual(host.handleMouse(press(2, 2, 10, 5))?.target.width, 6);
		assert.strictEqual(renders, 3);
	});
});
