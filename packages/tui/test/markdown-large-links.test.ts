import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { Markdown } from "../src/components/markdown.ts";
import { resetCapabilitiesCache, setCapabilities } from "../src/terminal-image.ts";
import { defaultMarkdownTheme } from "./test-themes.ts";

describe("Oversized Markdown links", () => {
	afterEach(() => resetCapabilitiesCache());

	it("shows a bare www URL once even when the parser adds a scheme", () => {
		setCapabilities({ images: null, trueColor: false, hyperlinks: true });
		const url = `www.example.org/${"x".repeat(10_000)}`;
		const lines = new Markdown(url, 0, 0, defaultMarkdownTheme).render(80);
		assert.ok(stripVTControlCharacters(lines.join("")).trimEnd() === url);
	});

	// #12416: wrapping the visible fallback can produce more rows than a function accepts arguments.
	for (const [kind, source, width] of [
		["list", "- [link][ref]", 3],
		["nested list", "- parent\n  - [link][ref]", 7],
		["table", "| h |\n|---|\n| [link][ref] |", 5],
	] as const) {
		it(`renders every row of a narrow ${kind} without overflowing the stack`, () => {
			setCapabilities({ images: null, trueColor: false, hyperlinks: true });
			const url = `https://example.org/${"x".repeat(150_000)}`;
			const lines = new Markdown(`${source}\n\n[ref]: ${url}`, 0, 0, defaultMarkdownTheme).render(width);
			assert.ok(lines.length >= url.length);
			assert.ok(!lines.some((line) => line.includes("\x1b]8;")));
		});
	}
});
