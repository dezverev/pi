import { execFile } from "node:child_process";
import { randomBytes, timingSafeEqual, X509Certificate } from "node:crypto";
import { promises as fs } from "node:fs";
import type { ClientRequest, IncomingMessage, ServerResponse } from "node:http";
import { createServer, request } from "node:https";
import { isIP } from "node:net";
import { hostname as machineName, tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { checkServerIdentity, connect as connectTls } from "node:tls";
import { promisify } from "node:util";
import {
	CoopError,
	CoopState,
	type Job,
	LIMITS,
	type Outcome,
	type ProgressUpdate,
	type Snapshot,
	validActivity,
} from "./state.ts";

const execFileAsync = promisify(execFile);
const REQUEST_LIMIT = 128 * 1024;
const RESPONSE_LIMIT = 9 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 10_000;
const API_PREFIX = "/api/";
const WORKER_ROUTES = new Set(["/api/poll", "/api/start", "/api/reject", "/api/finish", "/api/leave"]);
const TOKEN_BYTES = 32;
type Joined = ReturnType<CoopState["join"]>;
type HttpsServer = ReturnType<typeof createServer>;

export interface CoopClient {
	id: string;
	name: string;
	hostLabel: string;
	poll(signal?: AbortSignal, progress?: ProgressUpdate): Promise<Pick<Snapshot, "jobs" | "reports">>;
	start(jobId: string, signal?: AbortSignal): Promise<Job>;
	reject(jobId: string, signal?: AbortSignal): Promise<Job>;
	finish(jobId: string, outcome: Outcome, signal?: AbortSignal): Promise<Job>;
	leave(signal?: AbortSignal): Promise<void>;
}

export interface CoopHost {
	state: CoopState;
	address: string;
	dashboard: string;
	dashboardPassword: string;
	fingerprint: string;
	close(): Promise<void>;
}

interface Credentials {
	host: string;
	port: number;
	certificate: string;
	der: Buffer;
}

function invalidBind(): never {
	throw new CoopError(400, "bind must be an IPv4 unicast address");
}

function validateBind(bind: string): string {
	if (typeof bind !== "string" || isIP(bind) !== 4) return invalidBind();
	const octets = bind.split(".").map(Number);
	if (octets[0] === 0 || octets[0] >= 224 || octets.every((part) => part === 255)) return invalidBind();
	return bind;
}

function validatePort(port: number): number {
	if (!Number.isInteger(port) || port < 0 || port > 65_535) {
		throw new CoopError(400, "port must be between 0 and 65535");
	}
	return port;
}

function asPem(der: Buffer): string {
	const body =
		der
			.toString("base64")
			.match(/.{1,64}/g)
			?.join("\n") ?? "";
	return `-----BEGIN CERTIFICATE-----\n${body}\n-----END CERTIFICATE-----\n`;
}

async function makeCertificate(
	bind: string,
	signal?: AbortSignal,
): Promise<{ key: string; cert: string; der: Buffer }> {
	if (signal?.aborted) throw signal.reason ?? new Error("operation aborted");
	const directory = await fs.mkdtemp(join(tmpdir(), "zz-coop-"));
	try {
		await fs.chmod(directory, 0o700);
		const config = join(directory, "openssl.cnf");
		const keyPath = join(directory, "key.pem");
		const certPath = join(directory, "cert.pem");
		await fs.writeFile(
			config,
			[
				"[req]",
				"distinguished_name = subject",
				"x509_extensions = extensions",
				"prompt = no",
				"[subject]",
				`CN = ${bind}`,
				"[extensions]",
				`subjectAltName = IP:${bind}`,
				"basicConstraints = critical,CA:true",
				"keyUsage = critical,keyCertSign,digitalSignature,keyEncipherment",
				"extendedKeyUsage = serverAuth",
				"",
			].join("\n"),
			{ mode: 0o600 },
		);
		try {
			await execFileAsync(
				"openssl",
				[
					"req",
					"-x509",
					"-newkey",
					"rsa:2048",
					"-nodes",
					"-sha256",
					"-days",
					"1",
					"-config",
					config,
					"-keyout",
					keyPath,
					"-out",
					certPath,
				],
				{ signal, timeout: REQUEST_TIMEOUT_MS, maxBuffer: 1024 * 1024 },
			);
		} catch (error) {
			if (signal?.aborted) throw signal.reason ?? error;
			throw error;
		}
		if (signal?.aborted) throw signal.reason ?? new Error("operation aborted");
		const [key, cert] = await Promise.all([fs.readFile(keyPath, "utf8"), fs.readFile(certPath, "utf8")]);
		return { key, cert, der: new X509Certificate(cert).raw };
	} finally {
		await fs.rm(directory, { recursive: true, force: true });
	}
}

function bearer(request: IncomingMessage): string | null {
	const value = request.headers.authorization;
	if (typeof value !== "string" || !value.startsWith("Bearer ")) return null;
	const token = value.slice(7);
	return /^[0-9a-f]{64}$/.test(token) ? token : null;
}

function constantTimeSecret(actual: string | null, expected: string): boolean {
	if (actual === null) return false;
	const actualBytes = Buffer.from(actual, "utf8");
	const expectedBytes = Buffer.from(expected, "utf8");
	return actualBytes.length === expectedBytes.length && timingSafeEqual(actualBytes, expectedBytes);
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
	const body = JSON.stringify(value);
	response.writeHead(status, {
		"Content-Type": "application/json; charset=utf-8",
		"Content-Length": Buffer.byteLength(body),
		"Cache-Control": "no-store",
		"X-Content-Type-Options": "nosniff",
	});
	response.end(body);
}

function errorStatus(error: unknown): number {
	return error instanceof CoopError ? error.status : 500;
}

function errorMessage(error: unknown): string {
	if (error instanceof CoopError) return error.message;
	return "internal error";
}

function readBody(request: IncomingMessage): Promise<Record<string, unknown>> {
	const contentLength = request.headers["content-length"];
	if (contentLength !== undefined) {
		const length = Number(contentLength);
		if (!Number.isSafeInteger(length) || length < 0 || length > REQUEST_LIMIT) {
			return Promise.reject(new CoopError(413, "request body is too large"));
		}
	}
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		let settled = false;
		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			reject(error);
		};
		request.on("data", (chunk: Buffer) => {
			if (settled) return;
			size += chunk.length;
			if (size > REQUEST_LIMIT) {
				fail(new CoopError(413, "request body is too large"));
				request.resume();
				return;
			}
			chunks.push(chunk);
		});
		request.on("end", () => {
			if (settled) return;
			settled = true;
			try {
				const text = Buffer.concat(chunks).toString("utf8");
				if (Buffer.byteLength(text) > REQUEST_LIMIT) throw new CoopError(413, "request body is too large");
				const parsed = JSON.parse(text || "{}");
				if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
					throw new CoopError(400, "request body must be an object");
				}
				resolve(parsed as Record<string, unknown>);
			} catch (error) {
				if (error instanceof CoopError) reject(error);
				else reject(new CoopError(400, "request body is invalid JSON"));
			}
		});
		request.on("aborted", () => fail(new CoopError(400, "request was aborted")));
		request.on("error", fail);
	});
}

function methodNotAllowed(response: ServerResponse, allow: string): void {
	response.writeHead(405, { Allow: allow, "Cache-Control": "no-store" });
	response.end();
}

function escapeHtml(value: unknown): string {
	return String(value)
		.replaceAll("&", "&amp;")
		.replaceAll("<", "&lt;")
		.replaceAll(">", "&gt;")
		.replaceAll('"', "&quot;")
		.replaceAll("'", "&#39;");
}

function dashboardHtml(state: CoopState): string {
	const snapshot = state.snapshot();
	const render = (value: unknown) => escapeHtml(value);
	const iso = (at: number) => new Date(at).toISOString();
	const members =
		snapshot.members
			.map((member) =>
				[
					"<li>",
					`<strong>${render(member.name)}</strong> — ${render(member.description)}`,
					` (${member.online ? "online" : "offline"}; joined <time>${render(iso(member.joinedAt))}</time>; seen <time>${render(iso(member.lastSeen))}</time>)`,
					"</li>",
				].join(""),
			)
			.join("") || "<li>None</li>";
	const jobs =
		snapshot.jobs
			.map((job) =>
				[
					"<li>",
					`<strong>${render(job.id)}</strong> ${render(job.memberName)} — ${render(job.status)}`,
					` (requested <time>${render(iso(job.requestedAt))}</time>; updated <time>${render(iso(job.updatedAt))}</time>)`,
					`<p class="preserve">Prompt: ${render(job.prompt)}</p>`,
					job.result === undefined ? "" : `<p class="preserve">Result: ${render(job.result)}</p>`,
					"</li>",
				].join(""),
			)
			.join("") || "<li>None</li>";
	const reports =
		snapshot.reports
			.map(
				(report) => `<li><time>${render(iso(report.at))}</time><p class="preserve">${render(report.text)}</p></li>`,
			)
			.join("") || "<li>None</li>";
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>zz-coop dashboard</title><style>.preserve { white-space: pre-wrap; }</style></head><body><main><h1>zz-coop</h1>
<p>Read-only snapshot at <time>${render(iso(Date.now()))}</time>. <a href="/dashboard">Refresh</a></p>
<h2>Members</h2><ul>${members}</ul><h2>Jobs</h2><ul>${jobs}</ul><h2>Reports</h2><ul>${reports}</ul>
</main></body></html>`;
}

function dashboardAuthentication(request: IncomingMessage, password: string): boolean {
	const header = request.headers.authorization;
	if (typeof header !== "string" || !header.startsWith("Basic ")) return false;
	let decoded: string;
	try {
		decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
	} catch {
		return false;
	}
	const split = decoded.indexOf(":");
	return split === 4 && decoded.slice(0, split) === "coop" && constantTimeSecret(decoded.slice(split + 1), password);
}

function serveDashboard(request: IncomingMessage, response: ServerResponse, state: CoopState, password: string): void {
	if (!dashboardAuthentication(request, password)) {
		response.writeHead(401, {
			"WWW-Authenticate": 'Basic realm="zz-coop"',
			"Cache-Control": "no-store",
			"X-Content-Type-Options": "nosniff",
		});
		response.end();
		return;
	}
	const html = dashboardHtml(state);
	response.writeHead(200, {
		"Content-Type": "text/html; charset=utf-8",
		"Content-Length": Buffer.byteLength(html),
		"Cache-Control": "no-store",
		"Content-Security-Policy": "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
		"Referrer-Policy": "no-referrer",
		"X-Content-Type-Options": "nosniff",
		"X-Frame-Options": "DENY",
	});
	response.end(html);
}

async function serveApi(request: IncomingMessage, response: ServerResponse, state: CoopState): Promise<void> {
	const path = request.url;
	if (path !== "/api/join" && !WORKER_ROUTES.has(path ?? "")) {
		sendJson(response, 404, { error: "not found" });
		return;
	}
	if (request.method !== "POST") {
		methodNotAllowed(response, "POST");
		return;
	}

	if (path === "/api/join") {
		if (request.headers.authorization) throw new CoopError(401, "join does not take credentials");
		if (request.headers["content-type"]?.split(";", 1)[0].trim().toLowerCase() !== "application/json") {
			throw new CoopError(415, "join requires JSON");
		}
		const body = await readBody(request);
		const hostName = machineName();
		const joined = state.join(body.hostname as string, body.description as string);
		sendJson(response, 201, { ...joined, hostName: memberName(hostName) ? hostName : undefined });
		return;
	}
	const token = bearer(request);
	if (!token) throw new CoopError(401, "invalid credential");
	state.assertWorker(token);
	const body = await readBody(request);
	if (path === "/api/poll") {
		sendJson(response, 200, state.poll(token, body.progress));
	} else if (path === "/api/start") {
		sendJson(response, 200, state.start(token, body.jobId as string));
	} else if (path === "/api/reject") {
		sendJson(response, 200, state.reject(token, body.jobId as string));
	} else if (path === "/api/finish") {
		sendJson(response, 200, state.finish(token, body.jobId as string, body.outcome as Outcome));
	} else {
		state.leave(token);
		sendJson(response, 200, { ok: true });
	}
}

const FIRST_HOST_PORT = 40859;
const LAST_HOST_PORT = 40868;

async function closeServer(server: HttpsServer, sockets: Set<Duplex>): Promise<void> {
	for (const socket of sockets) socket.destroy();
	if (!server.listening) return;
	await new Promise<void>((resolve) => {
		server.close(() => resolve());
	});
}

export async function startHost(bind: string, port?: number, signal?: AbortSignal): Promise<CoopHost> {
	const address = validateBind(bind);
	let candidate = port === undefined ? FIRST_HOST_PORT : validatePort(port);
	if (signal?.aborted) throw signal.reason ?? new Error("operation aborted");
	const state = new CoopState();
	const dashboardPassword = randomBytes(TOKEN_BYTES).toString("hex");
	const material = await makeCertificate(address, signal);
	if (signal?.aborted) throw signal.reason ?? new Error("operation aborted");
	const sockets = new Set<Duplex>();
	const server = createServer(
		{ key: material.key, cert: material.cert, maxHeaderSize: 16_384, handshakeTimeout: 5_000 },
		async (request, response) => {
			try {
				if (request.url === "/dashboard") {
					if (request.method !== "GET") methodNotAllowed(response, "GET");
					else serveDashboard(request, response, state, dashboardPassword);
					return;
				}
				if (request.url?.startsWith(API_PREFIX)) {
					await serveApi(request, response, state);
					return;
				}
				sendJson(response, 404, { error: "not found" });
			} catch (error) {
				if (!response.headersSent) sendJson(response, errorStatus(error), { error: errorMessage(error) });
				else response.destroy();
			}
		},
	);
	server.maxConnections = 64;
	server.setTimeout(REQUEST_TIMEOUT_MS);
	server.requestTimeout = REQUEST_TIMEOUT_MS;
	server.headersTimeout = REQUEST_TIMEOUT_MS / 2;
	server.keepAliveTimeout = 1_000;
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});

	await new Promise<void>((resolve, reject) => {
		let settled = false;
		const reason = () => signal?.reason ?? new Error("operation aborted");
		const cleanup = () => {
			signal?.removeEventListener("abort", abort);
			server.off("error", bindError);
			server.off("listening", listening);
		};
		const closeWith = (error: unknown) => {
			if (settled) return;
			settled = true;
			cleanup();
			for (const socket of sockets) socket.destroy();
			try {
				server.close(() => reject(error));
			} catch {
				reject(error);
			}
		};
		const abort = () => closeWith(reason());
		const bindError = (error: NodeJS.ErrnoException) => {
			if (settled) return;
			if (signal?.aborted) return closeWith(reason());
			if (port !== undefined || error.code !== "EADDRINUSE") return closeWith(error);
			if (candidate === LAST_HOST_PORT) {
				return closeWith(
					new CoopError(
						409,
						`All zz-coop ports ${FIRST_HOST_PORT}-${LAST_HOST_PORT} are in use on ${address}. Stop a host or specify a different port.`,
					),
				);
			}
			server.listen(++candidate, address);
		};
		const listening = () => {
			if (settled) return;
			if (signal?.aborted) {
				closeWith(reason());
				return;
			}
			settled = true;
			cleanup();
			resolve();
		};
		signal?.addEventListener("abort", abort, { once: true });
		server.on("error", bindError);
		server.once("listening", listening);
		try {
			server.listen(candidate, address);
		} catch (error) {
			closeWith(error);
		}
	});
	if (signal?.aborted) {
		await closeServer(server, sockets);
		throw signal.reason ?? new Error("operation aborted");
	}
	const bound = server.address();
	if (bound === null || typeof bound === "string") {
		await closeServer(server, sockets);
		throw new Error("HTTPS host did not bind to a TCP address");
	}

	let closePromise: Promise<void> | undefined;
	let abortAfterStart: (() => void) | undefined;
	const close = () => {
		if (closePromise) return closePromise;
		if (abortAfterStart) signal?.removeEventListener("abort", abortAfterStart);
		closePromise = closeServer(server, sockets);
		return closePromise;
	};
	abortAfterStart = () => {
		void close();
	};
	signal?.addEventListener("abort", abortAfterStart, { once: true });

	const endpoint = `${address}:${bound.port}`;
	const certificate = new X509Certificate(material.der);
	return {
		state,
		address: endpoint,
		dashboard: `https://${endpoint}/dashboard`,
		dashboardPassword,
		fingerprint: certificate.fingerprint256,
		close,
	};
}

async function discoverHost(address: string, signal?: AbortSignal): Promise<Credentials> {
	const match = /^(?:https:\/\/)?([\d.]{7,15}):(\d{1,5})$/.exec(address);
	if (!match || Number(match[2]) === 0) {
		throw new CoopError(400, "Use an IPv4 address and port, e.g. /zz-coop join <address>:<port> <description>.");
	}
	const host = validateBind(match[1]);
	const port = validatePort(Number(match[2]));
	const deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
	const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
	stop.throwIfAborted();
	const der = await new Promise<Buffer>((resolve, reject) => {
		const socket = connectTls({ host, port, rejectUnauthorized: false });
		let settled = false;
		const cleanup = () => {
			stop.removeEventListener("abort", abort);
			socket.off("error", onError);
			socket.off("close", onClose);
			socket.off("secureConnect", onSecureConnect);
		};
		const fail = (error: Error) => {
			if (settled) return;
			settled = true;
			cleanup();
			socket.destroy();
			reject(error);
		};
		const abort = () =>
			fail(stop.reason instanceof Error ? stop.reason : new Error("Host certificate discovery was aborted."));
		const onError = (error: Error) => fail(stop.aborted && stop.reason instanceof Error ? stop.reason : error);
		const onClose = () => fail(new CoopError(502, "Connection closed before host certificate discovery."));
		const onSecureConnect = () => {
			const peer = socket.getPeerCertificate();
			if (!peer.raw || peer.raw.length > 16_384 || checkServerIdentity(host, peer)) {
				fail(new CoopError(502, "Host certificate does not match the requested address."));
				return;
			}
			settled = true;
			cleanup();
			socket.destroy();
			resolve(peer.raw);
		};
		stop.addEventListener("abort", abort, { once: true });
		socket.once("error", onError);
		socket.once("close", onClose);
		socket.once("secureConnect", onSecureConnect);
	});
	return { host, port, certificate: asPem(der), der };
}

interface ClientResponse {
	status: number;
	body: Buffer;
}

function incompleteClientError(error: Error): Error {
	const code = (error as NodeJS.ErrnoException).code;
	return code === "ECONNRESET" || code === "EPIPE" ? new CoopError(502, "host response was incomplete") : error;
}

function clientRequest(
	credentials: Credentials,
	path: string,
	authorization: string | undefined,
	body: unknown,
	signal?: AbortSignal,
): Promise<ClientResponse> {
	if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("operation aborted"));
	const payload = JSON.stringify(body);
	return new Promise((resolve, reject) => {
		let settled = false;
		let client: ClientRequest | undefined;
		let timer: NodeJS.Timeout | undefined;
		const cleanup = () => {
			if (timer) clearTimeout(timer);
			if (signal) signal.removeEventListener("abort", abort);
		};
		const fail = (error: Error, destroy = true) => {
			if (settled) return;
			settled = true;
			cleanup();
			if (destroy) client?.destroy(error);
			reject(error);
		};
		const abort = () => fail(signal?.reason instanceof Error ? signal.reason : new Error("operation aborted"));
		client = request(
			{
				protocol: "https:",
				hostname: credentials.host,
				port: credentials.port,
				path,
				method: "POST",
				agent: false,
				ca: credentials.certificate,
				rejectUnauthorized: true,
				checkServerIdentity(host, peer) {
					return (
						checkServerIdentity(host, peer) ??
						(peer.raw?.equals(credentials.der)
							? undefined
							: new Error("host certificate changed after discovery"))
					);
				},
				headers: {
					...(authorization ? { Authorization: `Bearer ${authorization}` } : {}),
					"Content-Type": "application/json",
					"Content-Length": Buffer.byteLength(payload),
					Connection: "close",
				},
			},
			(response) => {
				if (settled) {
					response.destroy();
					return;
				}
				const chunks: Buffer[] = [];
				let size = 0;
				response.on("data", (chunk: Buffer) => {
					if (settled) return;
					size += chunk.length;
					if (size > RESPONSE_LIMIT) {
						fail(new CoopError(502, "response is too large"));
						return;
					}
					chunks.push(chunk);
				});
				response.once("end", () => {
					if (settled) return;
					if (!response.complete) {
						fail(new CoopError(502, "host response was incomplete"));
						return;
					}
					settled = true;
					cleanup();
					resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks) });
				});
				response.once("aborted", () => fail(new CoopError(502, "host response was incomplete")));
				response.once("error", (error) => fail(incompleteClientError(error)));
			},
		);
		timer = setTimeout(() => fail(new CoopError(408, "request timed out")), REQUEST_TIMEOUT_MS);
		client.on("error", (error) => fail(incompleteClientError(error), false));
		client.once("close", () => fail(new CoopError(502, "host response was incomplete"), false));
		signal?.addEventListener("abort", abort, { once: true });
		client.end(payload);
	});
}

function invalidResponse(): never {
	throw new CoopError(502, "host returned an invalid response");
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function id(value: unknown): value is string {
	return typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
}

function memberName(value: unknown): value is string {
	return typeof value === "string" && value.length <= LIMITS.hostname && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value);
}

function timestamp(value: unknown): value is number {
	return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 8.64e15;
}

function remoteText(value: unknown, max: number): value is string {
	return (
		typeof value === "string" &&
		value.length <= max &&
		!!value.trim() &&
		!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)
	);
}

function validJob(value: unknown, workerId: string, expected?: string): value is Job {
	return (
		record(value) &&
		id(value.id) &&
		(!expected || value.id === expected) &&
		value.memberId === workerId &&
		memberName(value.memberName) &&
		remoteText(value.prompt, LIMITS.prompt) &&
		timestamp(value.requestedAt) &&
		timestamp(value.updatedAt) &&
		typeof value.status === "string" &&
		["queued", "running", "completed", "failed", "rejected", "cancelled"].includes(value.status) &&
		(value.progress === undefined ||
			(value.status === "running" &&
				record(value.progress) &&
				timestamp(value.progress.lastActivityAt) &&
				validActivity(value.progress) &&
				Object.keys(value.progress).every((key) =>
					["phase", "turns", "toolCalls", "activeTools", "events", "lastTool", "lastActivityAt"].includes(key),
				))) &&
		(value.result === undefined || remoteText(value.result, LIMITS.result))
	);
}

export function validatePoll(value: unknown, workerId: string): Pick<Snapshot, "jobs" | "reports"> {
	if (
		!record(value) ||
		!Array.isArray(value.jobs) ||
		value.jobs.length > LIMITS.jobs ||
		!value.jobs.every((job) => validJob(job, workerId) && (job.status === "queued" || job.status === "running")) ||
		!Array.isArray(value.reports) ||
		value.reports.length > LIMITS.reports ||
		!value.reports.every((report) => record(report) && timestamp(report.at) && remoteText(report.text, LIMITS.report))
	) {
		invalidResponse();
	}
	return { jobs: value.jobs, reports: value.reports };
}

async function apiCall(
	credentials: Credentials,
	path: string,
	authorization: string | undefined,
	body: unknown,
	signal?: AbortSignal,
): Promise<unknown> {
	const response = await clientRequest(credentials, path, authorization, body, signal);
	if (response.status < 200 || response.status >= 300) {
		throw new CoopError(response.status, `Host rejected the request (HTTP ${response.status}).`);
	}
	try {
		return JSON.parse(response.body.toString("utf8"));
	} catch {
		invalidResponse();
	}
}

export async function joinHost(
	address: string,
	hostname: string,
	description: string,
	signal?: AbortSignal,
): Promise<CoopClient> {
	if (!memberName(hostname) || !remoteText(description, LIMITS.description)) {
		throw new CoopError(400, "Use a nonempty description of up to 500 characters.");
	}
	const credentials = await discoverHost(address, signal);
	const joined = await apiCall(credentials, "/api/join", undefined, { hostname, description }, signal);
	if (
		!record(joined) ||
		!id(joined.id) ||
		!memberName(joined.name) ||
		typeof joined.token !== "string" ||
		!/^([0-9a-f]{64})$/.test(joined.token)
	) {
		invalidResponse();
	}
	const endpoint = `${credentials.host}:${credentials.port}`;
	const hostLabel = memberName(joined.hostName) ? `${joined.hostName} (${endpoint})` : endpoint;
	return workerClient(credentials, { id: joined.id, name: joined.name, token: joined.token }, hostLabel);
}

function workerClient(credentials: Credentials, { id: workerId, name, token }: Joined, hostLabel: string): CoopClient {
	async function jobCall(path: string, jobId: string, body: object, nextSignal?: AbortSignal) {
		const result = await apiCall(credentials, path, token, { ...body, jobId }, nextSignal);
		return validJob(result, workerId, jobId) ? result : invalidResponse();
	}
	return {
		id: workerId,
		name,
		hostLabel,
		async poll(nextSignal, progress) {
			return validatePoll(await apiCall(credentials, "/api/poll", token, { progress }, nextSignal), workerId);
		},
		start: (jobId, nextSignal) => jobCall("/api/start", jobId, {}, nextSignal),
		reject: (jobId, nextSignal) => jobCall("/api/reject", jobId, {}, nextSignal),
		finish: (jobId, outcome, nextSignal) => jobCall("/api/finish", jobId, { outcome }, nextSignal),
		async leave(nextSignal) {
			await apiCall(credentials, "/api/leave", token, {}, nextSignal);
		},
	};
}
