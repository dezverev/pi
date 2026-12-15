import { createHash } from "node:crypto";
import type { Api, Model } from "@earendil-works/pi-ai";
import { isLiteralKey } from "../auth-storage.ts";
import type { LessonDocument } from "./lessons.ts";

/** Compare with prepareRequest's source and actual bearer, not the token's prefix.
 * The caller separately verifies the provider, dispatch and wire headers. */
export function learningDestination(
	model: Model<Api>,
	source: string | undefined,
	token: string | undefined,
	salt: string,
): LessonDocument["disclosure"] {
	if (!/^[a-f0-9]{64}$/.test(salt) || !isLiteralKey(token) || process.env.OPENAI_CUSTOM_HEADERS !== undefined) return;
	const { provider, api, id, baseUrl } = model;
	if (api === "openai-responses") {
		if (provider !== "openai" || baseUrl !== "https://api.openai.com/v1") return;
		if (source !== "stored credential" && source !== "OAuth") return;
	} else {
		if (api !== "openai-completions" || source !== "configured API key" || provider === "openrouter") return;
		const url = URL.parse(baseUrl);
		if (
			!url ||
			url.username ||
			url.password ||
			/[?#$\\\s]/.test(baseUrl) ||
			baseUrl.includes("openrouter.ai") ||
			(url.href !== baseUrl && url.href !== `${baseUrl}/`) ||
			(url.protocol !== "https:" &&
				!(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)))
		)
			return;
	}
	const fingerprint = createHash("sha256")
		.update(
			JSON.stringify([
				salt,
				provider,
				api,
				id,
				baseUrl,
				source,
				token,
				process.env.OPENAI_ORG_ID,
				process.env.OPENAI_PROJECT_ID,
			]),
		)
		.digest("hex");
	return { salt, fingerprint };
}
