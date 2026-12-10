import { getCapabilities, type ImageTranscoder, setImageTranscoder, setSixelDecoder } from "@earendil-works/pi-tui";
import { applyExifOrientation } from "./exif-orientation.ts";
import { loadPhoton } from "./photon.ts";

type Photon = NonNullable<Awaited<ReturnType<typeof loadPhoton>>>;

function withOrientedImage<T>(
	photon: Photon,
	bytes: Uint8Array,
	convert: (image: InstanceType<Photon["PhotonImage"]>) => T,
): T | null {
	try {
		const raw = photon.PhotonImage.new_from_byteslice(bytes);
		try {
			const image = applyExifOrientation(photon, raw, bytes);
			try {
				return convert(image);
			} finally {
				if (image !== raw) image.free();
			}
		} finally {
			raw.free();
		}
	} catch {
		return null;
	}
}

function encodePng(photon: Photon, bytes: Uint8Array): Uint8Array | null {
	return withOrientedImage(photon, bytes, (image) => new Uint8Array(image.get_bytes()));
}

export async function convertImageBytesToPng(bytes: Uint8Array): Promise<Uint8Array | null> {
	const photon = await loadPhoton();
	if (!photon) {
		// Photon not available, can't convert
		return null;
	}
	return encodePng(photon, bytes);
}

/**
 * Convert image to PNG format for terminal display.
 * Kitty graphics protocol requires PNG format (f=100).
 */
export async function convertToPng(
	base64Data: string,
	mimeType: string,
): Promise<{ data: string; mimeType: string } | null> {
	// Already PNG, no conversion needed
	if (mimeType === "image/png") {
		return { data: base64Data, mimeType };
	}

	const bytes = new Uint8Array(Buffer.from(base64Data, "base64"));
	const pngBytes = await convertImageBytesToPng(bytes);
	if (!pngBytes) {
		return null;
	}

	return {
		data: Buffer.from(pngBytes).toString("base64"),
		mimeType: "image/png",
	};
}

/**
 * Load photon and return a synchronous PNG transcoder for pi-tui's Kitty image rendering.
 * Returns undefined if photon cannot be loaded.
 */
export async function loadPngTranscoder(): Promise<ImageTranscoder | undefined> {
	const photon = await loadPhoton();
	return photon ? makePngTranscoder(photon) : undefined;
}

function makePngTranscoder(photon: Photon): ImageTranscoder {
	return (base64Data) => {
		const pngBytes = encodePng(photon, new Uint8Array(Buffer.from(base64Data, "base64")));
		return pngBytes ? Buffer.from(pngBytes).toString("base64") : null;
	};
}

let imageCodecsLoad: Promise<boolean> | undefined;
let imageCodecsRegistered = false;

/**
 * Register Photon for Kitty's PNG conversion and Sixel's scaled RGBA decoding.
 * Loads photon once. `onRegistered` runs after registration so callers can re-render images that
 * showed text fallbacks; it is not called if the transcoder was already registered or cannot load.
 */
export function ensureImageCodecs(onRegistered: () => void): void {
	const protocol = getCapabilities().images;
	if (imageCodecsRegistered) return;
	if (protocol !== "kitty" && protocol !== "sixel") {
		// Negotiation may finish after startup. Load Photon on the first actual Sixel render,
		// not in every Windows console or when image output is disabled.
		setSixelDecoder(() => {
			setSixelDecoder(undefined);
			ensureImageCodecs(onRegistered);
			return null;
		});
		return;
	}
	imageCodecsLoad ??= loadPhoton().then((photon) => {
		if (!photon) return false;
		setImageTranscoder(makePngTranscoder(photon));
		setSixelDecoder((data, maxWidth, maxHeight) =>
			withOrientedImage(photon, Buffer.from(data, "base64"), (image) => {
				const scale = Math.min(maxWidth / image.get_width(), maxHeight / image.get_height());
				const width = Math.max(1, Math.round(image.get_width() * scale));
				const height = Math.max(1, Math.round(image.get_height() * scale));
				const resized = photon.resize(image, width, height, photon.SamplingFilter.Triangle);
				try {
					return { width, height, pixels: resized.get_raw_pixels() };
				} finally {
					resized.free();
				}
			}),
		);
		imageCodecsRegistered = true;
		return true;
	});
	void imageCodecsLoad.then((registered) => {
		if (registered) onRegistered();
	});
}
