import type { AssistantMessage, FetchFunction, JsonObject } from "../types.ts";
import { appendAssistantMessageDiagnostic } from "../utils/diagnostics.ts";

const transportCodes = new Set([
	"EPROTO",
	"ECONNRESET",
	"ECONNREFUSED",
	"EPIPE",
	"ETIMEDOUT",
	"ENOTFOUND",
	"EAI_AGAIN",
	"ENETUNREACH",
	"UND_ERR_CONNECT_TIMEOUT",
	"UND_ERR_HEADERS_TIMEOUT",
	"UND_ERR_SOCKET",
	"ERR_SSL_WRONG_VERSION_NUMBER",
	"ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION",
	"ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
	"ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE",
	"ERR_TLS_CERT_ALTNAME_INVALID",
	"CERT_HAS_EXPIRED",
	"UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

export function isOpenAITransportCode(value: unknown): value is string {
	return typeof value === "string" && transportCodes.has(value);
}

function runtimeDetails(): JsonObject {
	const versions = typeof process !== "undefined" ? process.versions : undefined;
	const runtime = versions?.bun ? "bun" : versions?.node ? "node" : "other";
	const version = versions?.bun ?? versions?.node;
	return version && /^\d+\.\d+\.\d+$/.test(version) ? { runtime, runtimeVersion: version } : { runtime };
}

function inspectFailure(error: unknown, details: JsonObject): void {
	for (let depth = 0; depth < 5 && error !== null && typeof error === "object"; depth++) {
		try {
			const current = error as { name?: unknown; code?: unknown; cause?: unknown };
			if (current.name === "AbortError") details.outcome = "aborted";
			const code = current.code;
			if (!details.code && isOpenAITransportCode(code)) details.code = code;
			error = current.cause;
		} catch {
			// Custom fetch implementations can reject with objects with throwing getters.
			break;
		}
	}
}

export function instrumentResponsesFetch(output: AssistantMessage, fetch: FetchFunction): FetchFunction {
	const runtime = runtimeDetails();
	let attempt = 0;
	return async (input, init) => {
		const details: JsonObject = { ...runtime, attempt: ++attempt };
		// The SDK has already serialized the final payload. Never consume a request stream.
		const body = init?.body;
		if (typeof body === "string") {
			details.requestBytes =
				typeof Buffer !== "undefined" ? Buffer.byteLength(body) : new TextEncoder().encode(body).length;
		}
		const timestamp = Date.now();
		const record = (response: Response | undefined, error?: unknown) => {
			try {
				details.elapsedMs = Math.max(0, Math.round(performance.now() - start));
				if (response) {
					details.outcome = "headers";
					details.status = response.status;
				} else {
					details.outcome = init?.signal?.aborted ? "aborted" : "failed";
					inspectFailure(error, details);
				}
				appendAssistantMessageDiagnostic(output, { type: "openai_transport", timestamp, details });
			} catch {
				// Diagnostics must never replace the fetch result or rejection.
			}
		};
		const start = performance.now();
		try {
			const response = await fetch(input, init);
			record(response);
			return response;
		} catch (error) {
			record(undefined, error);
			throw error;
		}
	};
}
