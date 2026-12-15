import type { Api, Model, SimpleStreamOptions } from "@earendil-works/pi-ai";
import { verifiedHttpTransport } from "../http-dispatcher.ts";
import { parseLearningWire } from "./advice.ts";
import { learningDestination } from "./destination.ts";
import type { LessonDocument } from "./lessons.ts";

type Disclosure = NonNullable<LessonDocument["disclosure"]>;

export interface LearningWire {
	disclosure: Disclosure;
	/** Recheck host authority and select fresh advice synchronously at send time. */
	prepare(task: string): Promise<(() => string | undefined) | undefined>;
}

/** Install only on the physical request, outside any existing inheritance proof. */
export function installLearningWire(
	wire: LearningWire,
	model: Model<Api>,
	source: string | undefined,
	request: SimpleStreamOptions,
	allowedHeaders: ReadonlySet<string>,
	current: () => boolean,
	live: (salt: string) => Promise<Disclosure | undefined>,
): void {
	const transport = verifiedHttpTransport();
	const { api, id, baseUrl } = model;
	const { apiKey, sessionId, signal } = request;
	const { salt, fingerprint } = wire.disclosure;
	if (!transport || (api !== "openai-responses" && api !== "openai-completions") || !apiKey || !fingerprint) return;
	const responses = api === "openai-responses";
	const endpoint = `${baseUrl.replace(/\/$/, "")}/${responses ? "responses" : "chat/completions"}`;
	const eligible = () =>
		!signal?.aborted &&
		current() &&
		verifiedHttpTransport() === transport &&
		learningDestination(model, source, apiKey, salt)?.fingerprint === fingerprint;
	if (!eligible()) return;
	const send = request.fetch ?? transport.fetch;
	let attempted = false;
	request.fetch = async (input, init) => {
		if (attempted) return send(input, init);
		attempted = true;
		let augmented: RequestInit | undefined;
		try {
			if (String(input) === endpoint && init?.method === "POST" && typeof init.body === "string" && eligible()) {
				const headers = new Headers(init.headers);
				const parsed = parseLearningWire(init.body, responses ? "openai-responses" : "openai-completions", id);
				const validHeaders =
					headers.get("authorization") === `Bearer ${apiKey}` &&
					headers.get("openai-organization") === (process.env.OPENAI_ORG_ID?.trim() || null) &&
					headers.get("openai-project") === (process.env.OPENAI_PROJECT_ID?.trim() || null) &&
					Array.from(headers.keys()).every(
						(name) =>
							allowedHeaders.has(name) ||
							(responses &&
								(name === "session-id" || name === "x-client-request-id") &&
								!!sessionId &&
								headers.get(name) === sessionId),
					);
				if (parsed && validHeaders && (await live(salt))?.fingerprint === fingerprint && eligible()) {
					const select = await wire.prepare(parsed.task);
					if (select && (await live(salt))?.fingerprint === fingerprint && eligible() && !init.signal?.aborted) {
						const text = select();
						if (text?.trim() && Buffer.byteLength(text) <= 2048 && eligible()) {
							augmented = {
								method: "POST",
								headers,
								body: parsed.withAdvice(text),
								signal: init.signal,
								redirect: "error",
							};
						}
					}
				}
			}
		} catch {
			// Optional local recall must not suppress a normal request.
		}
		// Never catch dispatch errors or retry an augmented body ourselves.
		return augmented ? send(endpoint, augmented) : send(input, init);
	};
}
