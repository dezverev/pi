/** RGBA pixels fitted inside the requested pixel bounds, preserving the source aspect ratio. */
export type SixelDecoder = (
	data: string,
	maxWidth: number,
	maxHeight: number,
) => { pixels: Uint8Array; width: number; height: number } | null;

let decoder: SixelDecoder | undefined;

export function setSixelDecoder(value: SixelDecoder | undefined): void {
	decoder = value;
}

// Square pixels, transparent background. Each DCS paints one terminal row so scrolling,
// clipping and differential repainting can treat image rows just like text rows.
export const SIXEL_PREFIX = "\x1bP7;1q";

export function renderSixelRows(
	data: string,
	maxWidth: number,
	maxHeight: number,
	cellHeight: number,
): { lines: string[]; width: number } | null {
	const image = decoder?.(data, Math.min(maxWidth, 1024), Math.min(maxHeight, 1024));
	if (!image) return null;
	const { width, height, pixels } = image;
	const rows: string[] = [];
	for (let top = 0; top < height; top += cellHeight) {
		const bottom = Math.min(top + cellHeight, height);
		const defined = new Set<number>();
		let output = `${SIXEL_PREFIX}"1;1;${width};${bottom - top}`;
		for (let y = top; y < bottom; y += 6) {
			if (y > top) output += "-";
			const planes = new Map<number, Uint8Array>();
			for (let dy = 0; dy < 6 && y + dy < bottom; dy++) {
				for (let x = 0; x < width; x++) {
					const i = ((y + dy) * width + x) * 4;
					if (pixels[i + 3] < 128) continue;
					const color =
						Math.round(pixels[i] / 51) * 36 + Math.round(pixels[i + 1] / 51) * 6 + Math.round(pixels[i + 2] / 51);
					let plane = planes.get(color);
					if (!plane) {
						plane = new Uint8Array(width);
						planes.set(color, plane);
					}
					plane[x] |= 1 << dy;
				}
			}
			for (const [color, plane] of planes) {
				output += `$#${color}`;
				if (!defined.has(color)) {
					defined.add(color);
					output += `;2;${Math.floor(color / 36) * 20};${(Math.floor(color / 6) % 6) * 20};${(color % 6) * 20}`;
				}
				for (let x = 0; x < width; ) {
					const value = plane[x];
					const start = x++;
					while (x < width && plane[x] === value) x++;
					if (x === width && !value) break;
					const n = x - start;
					const char = String.fromCharCode(63 + value);
					output += n > 3 ? `!${n}${char}` : char.repeat(n);
				}
			}
		}
		rows.push(`${output}\x1b\\`);
	}
	return { lines: rows, width };
}

/** Windows Terminal scrolls if even the unset bits of a final six-pixel band cross the bottom margin. */
export function fitSixelAtBottom(line: string, cellHeight: number): string {
	const start = line.indexOf(SIXEL_PREFIX);
	if (start < 0 || cellHeight % 6 === 0) return line;
	const end = line.indexOf("\x1b\\", start);
	const raster = line.slice(start, end);
	const height = Number(/^\x1bP7;1q"1;1;\d+;(\d+)/.exec(raster)?.[1]);
	if (Math.ceil(height / 6) * 6 <= cellHeight || !height) return line;
	const band = raster.lastIndexOf("-");
	return band < 0 ? line.slice(0, start) + line.slice(end + 2) : line.slice(0, start + band) + line.slice(end);
}
