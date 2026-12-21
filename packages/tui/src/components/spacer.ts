import { type Component, stableRenderers } from "../tui.ts";

/**
 * Spacer component that renders empty lines
 */
export class Spacer implements Component {
	private lines: number;
	private cached: string[] = [];

	constructor(lines: number = 1) {
		this.lines = lines;
	}

	setLines(lines: number): void {
		this.lines = lines;
	}

	invalidate(): void {
		// Blank lines depend only on the row count.
	}

	render(_width: number): string[] {
		// Preserve the old loop's row count: round up positive fractions, no rows for negatives or NaN.
		const count = this.lines > 0 ? Math.ceil(this.lines) : 0;
		if (this.cached.length !== count) this.cached = new Array<string>(count).fill("");
		return this.render === Spacer.prototype.render ? this.cached : this.cached.slice();
	}
}

stableRenderers.add(Spacer.prototype.render);
