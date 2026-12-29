import { Text } from "./components/text.ts";
import { type ChildLines, type Component, getRenderedChildLines } from "./tui.ts";
import { stripTerminalSequences } from "./utils.ts";

/** Internal handoff of the rows already measured by layout, independent of updateLayout wrappers. */
export const PREPARE_SCROLL_LAYOUT = Symbol("prepareScrollLayout");
/** The implicit fullscreen document delegates its render to the terminal's container. */
export const SCROLL_CONTENT_OWNER = Symbol("scrollContentOwner");

export interface ScrollContent {
	width: number;
	lines: readonly string[];
	layout?: ChildLines;
}

const textRender = Text.prototype.render;

export function scrollContent(
	component: Component & { [SCROLL_CONTENT_OWNER]?: Component },
	width: number,
	lines: readonly string[] | undefined,
): ScrollContent | undefined {
	if (!lines) return undefined;
	// Text replaces its cached rows on rewrap. Arbitrary renderers may instead overwrite their old rows.
	if (component.render === textRender) return { width, lines };
	const layout = getRenderedChildLines(component[SCROLL_CONTENT_OWNER] ?? component, width, lines.length);
	return layout && { width, lines: layout.lines, layout };
}

export interface ScrollAnchor {
	// Check identity as well as index: a component can be repeated, or replaced at the same position.
	path: { index: number; component: Component }[];
	textBefore: number;
	blankRowsAbove?: number;
}

/** Ignore styling, padding, and rules or borders whose length follows the viewport width. */
function textLength(line: string): number {
	return stripTerminalSequences(line).replace(/[\s\u2500-\u259f]/gu, "").length;
}

/** Walk just the path to the top row. Read text from the joined snapshot, never from mutable parts. */
export function anchorAt(content: ScrollContent, row: number): ScrollAnchor | undefined {
	if (row < 0 || row >= content.lines.length) return undefined;
	const path: ScrollAnchor["path"] = [];
	let start = 0;
	let layout = content.layout;
	while (layout) {
		let index = 0;
		while (index < layout.heights.length && start + layout.heights[index]! <= row) {
			start += layout.heights[index++]!;
		}
		const component = layout.children[index];
		if (!component) return undefined;
		path.push({ index, component });
		layout = layout.nested?.[index];
	}

	let textBefore = 0;
	let blanks = 0;
	for (let i = start; i < row; i++) {
		const length = textLength(content.lines[i]!);
		textBefore += length;
		blanks = length === 0 ? blanks + 1 : 0;
	}
	const anchor: ScrollAnchor = { path, textBefore };
	if (textLength(content.lines[row]!) === 0) anchor.blankRowsAbove = blanks;
	return anchor;
}

function anchorRange(content: ScrollContent, anchor: ScrollAnchor): { start: number; end: number } | undefined {
	let start = 0;
	let end = content.lines.length;
	let layout = content.layout;
	for (const { index, component } of anchor.path) {
		if (layout?.children[index] !== component) return undefined;
		for (let i = 0; i < index; i++) start += layout.heights[i]!;
		end = start + layout.heights[index]!;
		layout = layout.nested?.[index];
	}
	if (layout || end > content.lines.length) return undefined;
	return { start, end };
}

/** A streaming tail can change the joined array without changing the reader's place. */
export function anchorUnchanged(previous: ScrollContent, current: ScrollContent, anchor: ScrollAnchor): boolean {
	const before = anchorRange(previous, anchor);
	const after = anchorRange(current, anchor);
	if (!before || !after || before.start !== after.start || before.end !== after.end) return false;
	for (let i = before.start; i < before.end; i++) {
		if (previous.lines[i] !== current.lines[i]) return false;
	}
	return true;
}

/** Locate the first character of the original row, or the same blank row after the preceding text. */
export function rowOfAnchor(content: ScrollContent, anchor: ScrollAnchor): number | undefined {
	const range = anchorRange(content, anchor);
	if (!range) return undefined;
	const { start, end } = range;
	let remaining = anchor.textBefore;
	let blanks = anchor.blankRowsAbove;
	for (let row = start; row < end; row++) {
		const length = textLength(content.lines[row]!);
		if (remaining === 0 && blanks !== undefined) {
			if (length !== 0) return undefined;
			if (blanks === 0) return row;
			blanks--;
		} else {
			remaining -= length;
			if (remaining < 0) return blanks === undefined ? row : undefined;
		}
	}
	return undefined;
}
