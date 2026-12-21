import {
	type Component,
	dispatchMouseToChildLines,
	renderChildLines,
	stableRenderers,
	type TuiMouseDispatchResult,
	type TuiMouseEvent,
} from "../tui.ts";
import { flattenLines, visibleWidth } from "../utils.ts";

type RenderCache = {
	childLines: string[];
	width: number;
	bgSample: string | undefined;
	lines: string[];
};

/**
 * Box component - a container that applies padding and background to all children
 */
export class Box implements Component {
	children: Component[] = [];
	private paddingX: number;
	private paddingY: number;
	private bgFn?: (text: string) => string;

	// Cache for rendered output
	private cache?: RenderCache;
	private childLines?: ReturnType<typeof renderChildLines>;
	private drawnPaddingX?: number;

	constructor(paddingX = 1, paddingY = 1, bgFn?: (text: string) => string) {
		this.paddingX = paddingX;
		this.paddingY = paddingY;
		this.bgFn = bgFn;
	}

	addChild(component: Component): void {
		this.children.push(component);
		this.invalidateCache();
	}

	removeChild(component: Component): void {
		const index = this.children.indexOf(component);
		if (index !== -1) {
			this.children.splice(index, 1);
			this.invalidateCache();
		}
	}

	clear(): void {
		this.children = [];
		this.invalidateCache();
	}

	setBgFn(bgFn?: (text: string) => string): void {
		this.bgFn = bgFn;
		// Don't invalidate here - we'll detect bgFn changes by sampling output
	}

	setPaddingX(paddingX: number): void {
		if (this.paddingX === paddingX) return;
		this.paddingX = paddingX;
		this.invalidateCache();
	}

	private invalidateCache(): void {
		this.cache = undefined;
	}

	invalidate(): void {
		this.invalidateCache();
		for (const child of this.children) {
			child.invalidate?.();
		}
	}

	handleMouse(event: TuiMouseEvent): TuiMouseDispatchResult | undefined {
		const contentWidth = this.childLines?.width ?? Math.max(1, event.width - this.paddingX * 2);
		const y = event.y - this.paddingY;
		const x = event.x - (this.drawnPaddingX ?? this.paddingX);
		if (y < 0 || x < 0 || x >= contentWidth) return undefined;

		const layout = this.childLines ?? renderChildLines(this.children, contentWidth, undefined);
		return dispatchMouseToChildLines(layout, { ...event, x, y });
	}

	render(width: number): string[] {
		const contentWidth = Math.max(1, width - this.paddingX * 2);
		const layout = renderChildLines(this.children, contentWidth, this.childLines);
		const lines = this.renderPadded(layout.lines, width);
		this.childLines = layout;
		this.drawnPaddingX = this.paddingX;
		// Keep the cached padding isolated from overrides decorating super.render() in place.
		return this.render === Box.prototype.render ? lines : lines.slice();
	}

	private renderPadded(childLines: string[], width: number): string[] {
		if (childLines.length === 0) {
			this.cache = undefined;
			return childLines;
		}

		// Check if bgFn output changed by sampling
		const bgSample = this.bgFn ? this.bgFn("test") : undefined;

		// Check cache validity
		const cache = this.cache;
		if (cache?.childLines === childLines && cache.width === width && cache.bgSample === bgSample) {
			return cache.lines;
		}

		// Apply background and padding
		const leftPad = " ".repeat(this.paddingX);
		const result: string[] = [];

		// Top padding
		for (let i = 0; i < this.paddingY; i++) {
			result.push(this.applyBg("", width));
		}

		// Content
		for (const line of childLines) {
			result.push(this.applyBg(leftPad + line, width));
		}

		// Bottom padding
		for (let i = 0; i < this.paddingY; i++) {
			result.push(this.applyBg("", width));
		}

		// Update cache
		flattenLines(result);
		this.cache = { childLines, width, bgSample, lines: result };

		return result;
	}

	private applyBg(line: string, width: number): string {
		const visLen = visibleWidth(line);
		const padNeeded = Math.max(0, width - visLen);
		const padded = line + " ".repeat(padNeeded);
		// Already padded to width, so apply the background directly instead of measuring the line again.
		return this.bgFn ? this.bgFn(padded) : padded;
	}
}

stableRenderers.add(Box.prototype.render);
