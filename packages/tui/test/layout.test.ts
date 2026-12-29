import assert from "node:assert";
import { describe, it } from "node:test";
import { HStack } from "../src/components/h-stack.ts";
import { ScrollView } from "../src/components/scroll-view.ts";
import { Spacer } from "../src/components/spacer.ts";
import { Text } from "../src/components/text.ts";
import { VStack } from "../src/components/v-stack.ts";
import { renderLayoutFrame } from "../src/layout.ts";
import { encodeKitty, registerKittyImageMetadata } from "../src/terminal-image.ts";
import { type Component, Container } from "../src/tui.ts";
import { stripTerminalSequences } from "../src/utils.ts";

function visibleLines(lines: string[]): string[] {
	return lines.map((line) => stripTerminalSequences(line).trimEnd());
}

const WORDS = "one two three four five six seven eight nine ten";

function topLine(scrollView: ScrollView, width: number): string | undefined {
	return visibleLines(renderLayoutFrame(scrollView, width, 4, () => {}).lines)[0];
}

function rowOf(components: readonly Component[], width: number, index: number): number {
	return components.slice(0, index).reduce((rows, component) => rows + component.render(width).length, 0);
}

function transcript(count: number): Container {
	const document = new Container();
	for (let i = 0; i < count; i++) document.addChild(new Text(`message ${i + 1} ${WORDS}`, 0, 0));
	return document;
}

// #13255: rewrapping content above the viewport must not move the reader to another message.
describe("fullscreen resize anchors", () => {
	it("keeps the top message inside a nested container when narrowing and widening", () => {
		const document = transcript(10);
		const messages = document.children.slice();
		const nested = new Container();
		nested.children = document.children.splice(2);
		document.addChild(nested);
		const view = new ScrollView(document, { follow: "end", primary: true });

		topLine(view, 30);
		view.scrollTo(rowOf(messages, 30, 3));
		assert.strictEqual(topLine(view, 30), "message 4 one two three four");
		assert.strictEqual(topLine(view, 15), "message 4 one");
		assert.strictEqual(topLine(view, 60), `message 4 ${WORDS}`);
		assert.strictEqual(view.isFollowingEnd, false);

		topLine(view, 15);
		view.scrollTo(rowOf(messages, 15, 2) + 2);
		assert.strictEqual(topLine(view, 15), "five six seven");
		assert.strictEqual(topLine(view, 30), "five six seven eight nine ten");
		assert.strictEqual(topLine(view, 15), "five six seven");
	});

	it("keeps the text offset across a round trip until the user scrolls", () => {
		const document = transcript(7);
		const long = "alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo lima mike";
		document.children[0] = new Text(`a\nb\nc\n${long}`, 0, 0);
		const view = new ScrollView(document, { follow: "end", primary: true });
		topLine(view, 30);
		view.scrollTo(4);
		assert.strictEqual(topLine(view, 30), "foxtrot golf hotel india");
		// A fraction of the message's rows would show "golf hotel".
		assert.strictEqual(topLine(view, 15), "echo foxtrot");
		assert.strictEqual(topLine(view, 15), "echo foxtrot");
		assert.strictEqual(topLine(view, 30), "foxtrot golf hotel india");

		assert.strictEqual(topLine(view, 15), "echo foxtrot");
		view.scrollBy(1);
		view.scrollBy(-1);
		assert.strictEqual(topLine(view, 30), "alpha bravo charlie delta echo");
		assert.strictEqual(topLine(view, 15), "echo foxtrot");
		view.scrollBy(3);
		assert.strictEqual(topLine(view, 15), "kilo lima mike");
		assert.strictEqual(topLine(view, 30), "juliet kilo lima mike");
	});

	it("ignores ANSI, padding and box-drawing decorations", () => {
		const document = transcript(7);
		const body = new Text(WORDS, 0, 0);
		document.children[0] = {
			render: (width) => ["─".repeat(width), ...body.render(width).map((line) => `\x1b[38;5;123m${line}\x1b[39m`)],
			invalidate: () => {},
		};
		const view = new ScrollView(document, { follow: "end" });
		topLine(view, 15);
		view.scrollTo(2);
		assert.strictEqual(topLine(view, 15), "four five six");
		assert.strictEqual(topLine(view, 30), "one two three four five six");
	});

	it("keeps the place among blank rows", () => {
		const document = transcript(8);
		document.children.splice(3, 0, new Spacer(3));
		const view = new ScrollView(document, { follow: "end" });
		topLine(view, 30);
		view.scrollTo(rowOf(document.children, 30, 3) + 1);
		topLine(view, 30);
		topLine(view, 15);
		assert.strictEqual(view.scrollTop, rowOf(document.children, 15, 3) + 1);
	});

	it("does not follow the end after a resize reaches it", () => {
		const document = transcript(4);
		const view = new ScrollView(document, { follow: "end" });
		topLine(view, 15);
		view.scrollTo(rowOf(document.children, 15, 2));
		assert.strictEqual(topLine(view, 15), "message 3 one");
		topLine(view, 60);
		assert.strictEqual(view.isFollowingEnd, false);
		assert.strictEqual(topLine(view, 15), "message 3 one");

		topLine(view, 60);
		const tail = new Text("message 5", 0, 0);
		document.addChild(tail);
		assert.strictEqual(topLine(view, 60), `message 1 ${WORDS}`);
		assert.strictEqual(view.isFollowingEnd, false);
		tail.setText("message 5 streaming update");
		topLine(view, 60);
		assert.strictEqual(topLine(view, 15), "message 3 one");
		view.scrollToEnd();
		topLine(view, 15);
		assert.strictEqual(view.isFollowingEnd, true);
		assert.strictEqual(view.scrollTop, document.render(15).length - 4);
	});

	it("anchors a repeated component instance at its own place", () => {
		const document = transcript(8);
		const separator = new Text("---", 0, 0);
		document.children = document.children.flatMap((message) => [separator, message]);
		const view = new ScrollView(document, { follow: "end" });
		topLine(view, 30);
		view.scrollTo(rowOf(document.children, 30, 6));
		const at = (width: number): string[] =>
			visibleLines(renderLayoutFrame(view, width, 4, () => {}).lines).slice(0, 2);
		assert.deepStrictEqual(at(30), ["---", "message 4 one two three four"]);
		assert.deepStrictEqual(at(15), ["---", "message 4 one"]);
	});

	it("anchors through wrappers of render() and updateLayout()", () => {
		const document = transcript(10);
		const render = document.render;
		document.render = (width) => render.call(document, width).map((line) => `\x1b[1m${line}\x1b[22m`);
		const view = new ScrollView(document, { follow: "end" });
		const updateLayout = view.updateLayout;
		view.updateLayout = (contentHeight, viewportHeight, requestRender) =>
			updateLayout.call(view, contentHeight, viewportHeight, requestRender);
		topLine(view, 30);
		view.scrollTo(rowOf(document.children, 30, 3));
		assert.strictEqual(topLine(view, 30), "message 4 one two three four");
		assert.strictEqual(topLine(view, 15), "message 4 one");
	});

	it("keeps the row index when the content's rows differ from its child lines", () => {
		for (const inPlace of [false, true]) {
			const document = transcript(10);
			const render = document.render;
			document.render = (width) => {
				const rows = render.call(document, width);
				if (!inPlace) return ["header", ...rows];
				rows.push("footer");
				return rows;
			};
			const view = new ScrollView(document, { follow: "end" });
			topLine(view, 30);
			view.scrollTo(5);
			topLine(view, 30);
			topLine(view, 15);
			assert.strictEqual(view.scrollTop, 5);
		}
	});

	it("falls back to the old row when a nested leaf is replaced or no longer renders rows", () => {
		for (const replace of [true, false]) {
			const document = new Container();
			const nested = transcript(8);
			const message = new Text(`message 4 ${WORDS}`, 0, 0);
			nested.children[3] = message;
			document.addChild(nested);
			const view = new ScrollView(document, { follow: "end" });
			topLine(view, 30);
			const row = rowOf(nested.children, 30, 3);
			view.scrollTo(row);
			assert.strictEqual(topLine(view, 30), "message 4 one two three four");
			if (replace) nested.children[3] = new Text(`replaced ${WORDS}`, 0, 0);
			else message.setText("");
			topLine(view, 15);
			assert.strictEqual(view.scrollTop, row);
		}
	});

	it("anchors a direct Text child and resets after content changes at the same width", () => {
		const text = new Text(`${WORDS}\n${WORDS}\n${WORDS}`, 0, 0);
		const view = new ScrollView(text);
		topLine(view, 15);
		view.scrollTo(1);
		assert.strictEqual(topLine(view, 15), "four five six");
		assert.strictEqual(topLine(view, 30), "one two three four five six");
		text.setText(`first\n${WORDS}\n${WORDS}\n${WORDS}`);
		assert.strictEqual(topLine(view, 30), "first");
		assert.strictEqual(topLine(view, 15), "first");
	});

	it("does not read offscreen joined rows to anchor stable frames", () => {
		const document = new Container();
		document.addChild(transcript(100));
		const view = new ScrollView(document);
		const frame = renderLayoutFrame(view, 30, 4, () => {});
		const rows = frame.root.scrollContentLines!;
		const first = rows[0];
		let reads = 0;
		Object.defineProperty(rows, 0, {
			get() {
				reads++;
				return first;
			},
		});
		view.scrollTo(100);
		const next = renderLayoutFrame(view, 30, 4, () => {});
		assert.strictEqual(next.root.scrollContentLines, rows);
		assert.strictEqual(reads, 0);
	});

	it("uses joined rows and saved geometry when a renderer mutates its output on resize", () => {
		const rows: string[] = [];
		const document = new Container();
		const nested = new Container();
		let renders = 0;
		nested.addChild({
			render(width) {
				renders++;
				rows.length = 0;
				if (width === 10) rows.push("abcdefghij", "klmnop");
				else rows.push("abcde", "fghij", "klmno", "p");
				return rows;
			},
			invalidate() {},
			handleMouse: () => ({ handled: true }),
		});
		document.addChild(nested);
		document.addChild(new Spacer(5));
		const view = new ScrollView(document);
		topLine(view, 10);
		view.scrollTo(1);
		assert.strictEqual(topLine(view, 10), "klmnop");
		rows.length = 0;
		const frame = renderLayoutFrame(view, 5, 4, () => {});
		assert.strictEqual(visibleLines(frame.lines)[0], "klmno");
		assert.strictEqual(renders, 3);
		const box = frame.root.children[0]!;
		assert.strictEqual(box.rect.y, -2);
		const hit = document.handleMouse({
			type: "press",
			button: "left",
			x: 0,
			y: -box.rect.y,
			screenX: 0,
			screenY: 0,
			width: box.rect.width,
			height: box.rect.height,
			shift: false,
			alt: false,
			ctrl: false,
		});
		assert.strictEqual(hit?.target.height, 4);
		assert.strictEqual(hit?.target.originY, -2);
		assert.strictEqual(renders, 3);
	});
});

describe("viewport layout", () => {
	it("allocates vertical grow space deterministically", () => {
		const frame = renderLayoutFrame(
			new VStack([
				{ component: new Text("top", 0, 0), basis: 1, shrink: 0 },
				{ component: new Text("body", 0, 0), basis: 0, grow: 1 },
			]),
			10,
			4,
			() => {},
		);

		assert.deepStrictEqual(
			frame.root.children.map((child) => child.rect.height),
			[1, 3],
		);
		assert.deepStrictEqual(visibleLines(frame.lines), ["top", "body", "", ""]);
	});

	it("does not render fixed-basis scroll content during stack measurement", () => {
		let renderCount = 0;
		const transcript = new ScrollView({
			render: () => {
				renderCount += 1;
				return ["one", "two", "three"];
			},
			invalidate: () => {},
		});
		const root = new VStack([
			{ component: transcript, basis: 0, grow: 1 },
			{ component: new Text("dock", 0, 0), basis: "auto" },
		]);
		renderLayoutFrame(root, 10, 3, () => {});
		assert.strictEqual(renderCount, 1);
	});

	it("paints only clipped rows from very large scroll content", () => {
		const lineCount = 1_000_000_000;
		const lines: string[] = [];
		lines.length = lineCount;
		lines[lineCount - 4] = "before";
		lines[lineCount - 3] = "visible 1";
		lines[lineCount - 2] = "visible 2";
		lines[lineCount - 1] = "visible 3";
		const transcript = new ScrollView(
			{
				render: () => lines,
				invalidate: () => {},
			},
			{ follow: "end" },
		);

		const frame = renderLayoutFrame(transcript, 10, 3, () => {});
		assert.deepStrictEqual(visibleLines(frame.lines), ["visible 1", "visible 2", "visible 3"]);
	});

	it("shrinks entries to their minimum sizes", () => {
		const frame = renderLayoutFrame(
			new VStack([
				{ component: new Text("a1\na2\na3", 0, 0), shrink: 1, minSize: 1 },
				{ component: new Text("b1\nb2\nb3", 0, 0), shrink: 0 },
			]),
			10,
			4,
			() => {},
		);

		assert.deepStrictEqual(
			frame.root.children.map((child) => child.rect.height),
			[1, 3],
		);
		assert.deepStrictEqual(visibleLines(frame.lines), ["a1", "b1", "b2", "b3"]);
	});

	it("includes nested minimum sizes in intrinsic stack measurement", () => {
		const dock = new VStack([
			new Text("top1\ntop2\ntop3", 0, 0),
			{ component: new Text("selector", 0, 0), minSize: 3 },
			new Text("below", 0, 0),
			{ component: new Text("footer", 0, 0), minSize: 1 },
		]);
		const frame = renderLayoutFrame(
			new VStack([
				{ component: new Text("body", 0, 0), basis: 0, grow: 1, minSize: 1 },
				{ component: dock, basis: "auto", minSize: 1 },
			]),
			10,
			9,
			() => {},
		);

		assert.deepStrictEqual(visibleLines(frame.lines), [
			"body",
			"top1",
			"top2",
			"top3",
			"selector",
			"",
			"",
			"below",
			"footer",
		]);
	});

	it("omits gaps around invisible entries", () => {
		const stack = new VStack(
			[new Text("one", 0, 0), { component: new Text("hidden", 0, 0), visible: () => false }, new Text("two", 0, 0)],
			{ gap: 1 },
		);
		assert.deepStrictEqual(
			stack.render(10).map((line) => line.trimEnd()),
			["one", "", "two"],
		);
	});

	it("crops Kitty images at a scroll view's lower boundary", () => {
		const imageId = 124;
		const imageLine = encodeKitty("AAAA", { columns: 2, rows: 3, imageId, moveCursor: false });
		registerKittyImageMetadata({ imageId, columns: 2, rows: 3, widthPx: 100, heightPx: 100 });
		const transcript = new ScrollView({
			render: () => ["one", "two", imageLine, "", ""],
			invalidate: () => {},
		});
		const frame = renderLayoutFrame(
			new VStack([{ component: transcript, basis: 0, grow: 1 }, new Text("dock", 0, 0)]),
			20,
			4,
			() => {},
		);

		assert.ok(frame.lines[2]?.includes("y=0,h=34,r=1"));
	});

	it("composes horizontal children at allocated widths", () => {
		const frame = renderLayoutFrame(
			new HStack([
				{ component: new Text("left", 0, 0), basis: 6, shrink: 0 },
				{ component: new Text("right", 0, 0), basis: 6, shrink: 0 },
			]),
			12,
			1,
			() => {},
		);
		assert.deepStrictEqual(visibleLines(frame.lines), ["left  right"]);
	});

	it("does not paint zero-width horizontal children", () => {
		const frame = renderLayoutFrame(
			new HStack([
				{ component: new Text("hidden", 0, 0), basis: 0, shrink: 0 },
				{ component: new Text("shown", 0, 0), basis: 0, grow: 1 },
			]),
			5,
			1,
			() => {},
		);
		assert.deepStrictEqual(visibleLines(frame.lines), ["shown"]);
	});

	it("tracks follow-end state and returns unused scroll delta", () => {
		const scrollView = new ScrollView(new Text("1\n2\n3\n4\n5\n6", 0, 0), {
			follow: "end",
			primary: true,
		});
		renderLayoutFrame(scrollView, 10, 3, () => {});
		assert.strictEqual(scrollView.scrollTop, 3);
		assert.strictEqual(scrollView.isFollowingEnd, true);

		assert.strictEqual(scrollView.scrollBy(-2), 0);
		assert.strictEqual(scrollView.scrollTop, 1);
		assert.strictEqual(scrollView.isFollowingEnd, false);
		assert.strictEqual(scrollView.scrollBy(-3), -2);
		assert.strictEqual(scrollView.scrollTop, 0);
		assert.strictEqual(scrollView.scrollBy(10), 7);
		assert.strictEqual(scrollView.scrollTop, 3);
		assert.strictEqual(scrollView.isFollowingEnd, true);
	});

	it("renders a proportional glyph scrollbar with an expanded active thumb", async () => {
		const sourceLines = ["abcd界", "abcde2", "abcde3", "abcde4", "abcde5", "abcde6", "abcde7", "abcde8"];
		const contentBackground = "\x1b[42m";
		const trackColor = "\x1b[38;5;2m";
		const thumbColor = "\x1b[38;5;1m";
		const scrollbarTrackStyle = (text: string) => `${trackColor}${text}\x1b[39m`;
		const scrollbarThumbStyle = (text: string) => `${thumbColor}${text}\x1b[39m`;
		const content = new Text(sourceLines.join("\n"), 0, 0, (text) => `${contentBackground}${text}\x1b[49m`);
		const scrollView = new ScrollView(content, {
			scrollbar: "auto",
			scrollbarTrackStyle,
			scrollbarThumbStyle,
			scrollbarHideDelayMs: 10,
		});
		const render = () => renderLayoutFrame(scrollView, 6, 4, () => {}).lines;
		const visible = (lines: string[]) => lines.map(stripTerminalSequences);

		let lines = render();
		assert.deepStrictEqual(visible(lines), sourceLines.slice(0, 4));

		scrollView.scrollBy(2);
		lines = render();
		assert.deepStrictEqual(visible(lines), ["abcde│", "abcde┃", "abcde┃", "abcde│"]);
		assert.deepStrictEqual(
			lines.map((line) => line.includes(trackColor)),
			[true, false, false, true],
		);
		assert.deepStrictEqual(
			lines.map((line) => line.includes(thumbColor)),
			[false, true, true, false],
		);

		scrollView.setScrollbarActive(true);
		lines = render();
		assert.deepStrictEqual(visible(lines), ["abcde│", "abcde█", "abcde█", "abcde│"]);
		assert.deepStrictEqual(
			lines.map((line) => line.includes(thumbColor)),
			[false, true, true, false],
		);
		assert.ok(lines[1]!.lastIndexOf(contentBackground) < lines[1]!.lastIndexOf(thumbColor));

		scrollView.setScrollbarActive(false);
		await new Promise((resolve) => setTimeout(resolve, 30));
		lines = render();
		assert.deepStrictEqual(visible(lines), sourceLines.slice(2, 6));

		scrollView.scrollToEnd();
		lines = render();
		assert.deepStrictEqual(visible(lines), ["abcde│", "abcde│", "abcde┃", "abcde┃"]);

		scrollView.scrollToStart();
		lines = render();
		assert.strictEqual(visible(lines)[0], "abcd ┃");

		const followedContent = new Text(sourceLines.join("\n"), 0, 0);
		const followed = new ScrollView(followedContent, {
			follow: "end",
			scrollbar: "auto",
			scrollbarTrackStyle,
			scrollbarThumbStyle,
		});
		renderLayoutFrame(followed, 6, 4, () => {});
		assert.strictEqual(followed.scrollTop, 4);
		followedContent.setText(`${sourceLines.join("\n")}\nabcde9`);
		const growthFrame = renderLayoutFrame(followed, 6, 4, () => {});
		assert.strictEqual(followed.scrollTop, 5);
		assert.ok(growthFrame.lines.every((line) => !/[│┃]/.test(stripTerminalSequences(line))));

		const fittingContent = new Text("1\n2", 0, 0);
		const automatic = new ScrollView(fittingContent, { scrollbar: "auto", scrollbarThumbStyle });
		renderLayoutFrame(automatic, 6, 4, () => {});
		automatic.scrollBy(1);
		assert.ok(
			renderLayoutFrame(automatic, 6, 4, () => {}).lines.every((line) => !/[│┃]/.test(stripTerminalSequences(line))),
		);

		const alwaysFitting = new ScrollView(fittingContent, { scrollbar: "always", scrollbarThumbStyle });
		const alwaysFittingFrame = renderLayoutFrame(alwaysFitting, 6, 4, () => {});
		assert.strictEqual(alwaysFittingFrame.root.children[0]?.rect.width, 5);
		assert.ok(visible(alwaysFittingFrame.lines).every((line) => line.endsWith("┃")));

		const alwaysOverflowing = new ScrollView(content, {
			scrollbar: "always",
			scrollbarTrackStyle,
			scrollbarThumbStyle,
		});
		const alwaysOverflowingFrame = renderLayoutFrame(alwaysOverflowing, 6, 4, () => {});
		assert.strictEqual(alwaysOverflowingFrame.root.children[0]?.rect.width, 5);
		assert.strictEqual(visible(alwaysOverflowingFrame.lines).filter((line) => line.endsWith("┃")).length, 2);
		assert.strictEqual(visible(alwaysOverflowingFrame.lines).filter((line) => line.endsWith("│")).length, 2);
		for (const line of alwaysOverflowingFrame.lines) {
			const scrollbarStyleIndex = Math.max(line.lastIndexOf(trackColor), line.lastIndexOf(thumbColor));
			const reservedColumnResetIndex = line.lastIndexOf("\x1b[0m\x1b]8;;\x07", scrollbarStyleIndex);
			assert.ok(reservedColumnResetIndex > line.lastIndexOf(contentBackground));
		}

		const thumbHeightFor = (contentHeight: number) => {
			const sized = new ScrollView(new Text(Array.from({ length: contentHeight }, () => "x").join("\n"), 0, 0), {
				scrollbar: "auto",
				scrollbarThumbStyle,
			});
			renderLayoutFrame(sized, 6, 20, () => {});
			sized.scrollBy(1);
			return renderLayoutFrame(sized, 6, 20, () => {}).lines.filter((line) =>
				stripTerminalSequences(line).endsWith("┃"),
			).length;
		};
		assert.strictEqual(thumbHeightFor(21), 19);
		assert.strictEqual(thumbHeightFor(40), 10);
		assert.strictEqual(thumbHeightFor(100), 4);
		assert.strictEqual(thumbHeightFor(400), 2);
	});

	it("preserves only the underlying background beneath overlay scrollbar glyphs", () => {
		const background = "\x1b[42m";
		const borderForeground = "\x1b[31m";
		const content = {
			render: (width: number) =>
				Array.from(
					{ length: 8 },
					() => `${background}${"x".repeat(width - 1)}${borderForeground}│\x1b[39m\x1b[49m`,
				),
			invalidate: () => {},
		};
		const scrollView = new ScrollView(content, {
			scrollbar: "auto",
			scrollbarTrackStyle: (text) => text,
			scrollbarThumbStyle: (text) => text,
		});
		renderLayoutFrame(scrollView, 6, 4, () => {});
		scrollView.scrollBy(1);
		const frame = renderLayoutFrame(scrollView, 6, 4, () => {});

		assert.deepStrictEqual(frame.lines.map(stripTerminalSequences), ["xxxxx│", "xxxxx┃", "xxxxx┃", "xxxxx│"]);
		for (const line of frame.lines) {
			assert.ok(line.includes(background));
			assert.ok(!line.includes(borderForeground));
			assert.ok(line.includes(`\x1b[0m\x1b]8;;\x07${background}`));
		}
	});

	it("updates reserved scrollbar layout at runtime", () => {
		const scrollView = new ScrollView(new Text("123456", 0, 0), { scrollbar: "always" });
		const render = () => renderLayoutFrame(new HStack([scrollView], { align: "start" }), 6, 2, () => {});
		const always = render();
		assert.deepStrictEqual(visibleLines(always.lines), ["12345┃", "6    ┃"]);
		assert.strictEqual(always.root.children[0]?.rect.width, 6);
		assert.strictEqual(always.root.children[0]?.children[0]?.rect.width, 5);

		scrollView.setScrollbar("hidden");
		assert.strictEqual(render().root.children[0]?.children[0]?.rect.width, 6);
		assert.strictEqual(scrollView.isScrollbarVisible, false);
	});

	it("measures nested scroll content from constrained child geometry", () => {
		const inner = new ScrollView(new Text("1\n2\n3\n4\n5\n6", 0, 0));
		const outer = new ScrollView(new VStack([{ component: inner, basis: 2 }, new Text("tail", 0, 0)]));
		renderLayoutFrame(outer, 10, 2, () => {});

		assert.strictEqual(inner.viewportHeight, 2);
		assert.strictEqual(outer.scrollBy(10), 9);
		assert.strictEqual(outer.scrollTop, 1);
	});

	it("rebuilds geometry after content changes", () => {
		const text = new Text("one", 0, 0);
		const root = new VStack([text]);
		const first = renderLayoutFrame(root, 10, 4, () => {});
		text.setText("one\ntwo\nthree");
		const second = renderLayoutFrame(root, 10, 4, () => {});

		assert.strictEqual(first.root.children[0]?.lines?.length, 1);
		assert.strictEqual(second.root.children[0]?.lines?.length, 3);
	});
});
