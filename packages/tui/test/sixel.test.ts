import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { Image } from "../src/components/image.ts";
import { fitSixelAtBottom, SIXEL_PREFIX, setSixelDecoder } from "../src/sixel.ts";
import {
	getCapabilities,
	isImageLine,
	recordWindowsTerminalAttributes,
	resetCapabilitiesCache,
	setCapabilities,
	setCellDimensions,
} from "../src/terminal-image.ts";
import { compositeTuiLine } from "../src/tui.ts";
import { TuiAltScreen } from "../src/tui-alt-screen.ts";
import { sliceByColumn, stripTerminalSequences, visibleWidth } from "../src/utils.ts";

import { VirtualTerminal } from "./virtual-terminal.ts";

const image = () => new Image("data", "image/png", { fallbackColor: (text) => text });

describe("Sixel", () => {
	afterEach(() => {
		setSixelDecoder(undefined);
		setCellDimensions({ widthPx: 9, heightPx: 18 });
		resetCapabilitiesCache();
	});

	it("requires a Windows Terminal DA1 feature, not a device class or WT_SESSION alone", () => {
		const env = process.env;
		process.env = { WT_SESSION: "test" };
		try {
			assert.equal(getCapabilities().images, null);
			assert.equal(recordWindowsTerminalAttributes("\x1b[?4;14c"), false);
			assert.equal(recordWindowsTerminalAttributes("\x1b[?61;4;22c"), true);
			assert.equal(getCapabilities().images, "sixel");
			process.env.PI_IMAGE_PROTOCOL = "none";
			resetCapabilitiesCache();
			assert.equal(getCapabilities().images, null);
			delete process.env.PI_IMAGE_PROTOCOL;
			process.env.TERM = "screen";
			resetCapabilitiesCache();
			assert.equal(getCapabilities().images, null);
		} finally {
			recordWindowsTerminalAttributes("\x1b[?61c");
			process.env = env;
		}
	});

	it("does not resurrect iTerm2 images suppressed by the fullscreen renderer", () => {
		const env = process.env;
		process.env = { WT_SESSION: "test", PI_IMAGE_PROTOCOL: "iterm2" };
		try {
			setCapabilities({ images: null, trueColor: true, hyperlinks: true });
			assert.equal(recordWindowsTerminalAttributes("\x1b[?61;4c"), false);
			assert.equal(getCapabilities().images, null);
		} finally {
			recordWindowsTerminalAttributes("\x1b[?61c");
			process.env = env;
		}
	});

	it("updates a mounted fallback on late negotiation without waiting for cell dimensions", async () => {
		const env = process.env;
		process.env = { WT_SESSION: "test" };
		class TestTerminal extends VirtualTerminal {
			changed?: () => void;
			output = "";
			override start(input: (data: string) => void, resize: () => void, changed?: () => void) {
				super.start(input, resize);
				this.changed = changed;
			}
			override write(data: string) {
				this.output += data;
				super.write(data);
			}
		}
		const terminal = new TestTerminal(60, 8);
		const tui = new TuiAltScreen(terminal);
		const preview = image();
		let status = "ready";
		tui.addChild(preview);
		tui.addChild({ render: () => [status], invalidate() {} });
		setSixelDecoder(() => ({ pixels: new Uint8Array(4).fill(255), width: 1, height: 1 }));
		try {
			tui.start();
			await terminal.waitForRender();
			assert.match(terminal.output, /\[Image:/);
			assert.ok(recordWindowsTerminalAttributes("\x1b[?61;4c"));
			terminal.changed?.();
			await terminal.waitForRender();
			assert.ok(terminal.output.includes(SIXEL_PREFIX));
			terminal.output = "";
			status = "done";
			tui.requestRender();
			await terminal.waitForRender();
			assert.ok(!terminal.output.includes(SIXEL_PREFIX));
		} finally {
			tui.stop();
			recordWindowsTerminalAttributes("\x1b[?61c");
			process.env = env;
		}
	});

	it("encodes independent cell rows with RLE, transparent pixels and partial six-pixel bands", () => {
		setCapabilities({ images: "sixel", trueColor: true, hyperlinks: true });
		setCellDimensions({ widthPx: 10, heightPx: 20 });
		const pixels = new Uint8Array(5 * 21 * 4);
		for (let i = 0; i < pixels.length; i += 4) {
			pixels[i] = 255;
			pixels[i + 3] = 255;
		}
		pixels[3] = 0;
		setSixelDecoder(() => ({ pixels, width: 5, height: 21 }));
		const [first, last] = image().render(60);
		assert.equal(first, `${SIXEL_PREFIX}"1;1;5;20$#180;2;100;0;0}!4~-$#180!5~-$#180!5~-$#180!5B\x1b\\`);
		assert.equal(last, `${SIXEL_PREFIX}"1;1;5;1$#180;2;100;0;0!5@\x1b\\`);
		assert.ok(isImageLine(`  ${first}`));
		assert.equal(visibleWidth(` ${first}`), 1);
		assert.equal(stripTerminalSequences(`a${first}b`), "ab");
		assert.equal(sliceByColumn(`${first} xyz`, 2, 1), "y");
		const overlay = compositeTuiLine(first, "menu", 4, 4, 40);
		assert.ok(overlay.startsWith(`${first}\x1b[5G`));
		assert.equal(stripTerminalSequences(overlay), "menu");
		assert.equal(fitSixelAtBottom(first, 20), first.replace("-$#180!5B", ""));
		assert.equal(fitSixelAtBottom(last, 20), last);
	});

	it("shows text rather than reserving blank rows when decoding fails", () => {
		setCapabilities({ images: "sixel", trueColor: true, hyperlinks: true });
		setSixelDecoder(() => null);
		assert.match(image().render(60)[0], /\[Image:/);
	});
});
