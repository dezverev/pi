import { execFile } from "node:child_process";
import type { X509Certificate } from "node:crypto";
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createHttpsServer, request } from "node:https";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { connect } from "node:tls";
import { promisify } from "node:util";
import { expect, onTestFinished, test, vi } from "vitest";
import { type CoopHost, joinHost, startHost, validatePoll } from "../src/extensions/zz-coop/transport.ts";

const execFileAsync = promisify(execFile);
const TEST_WORKER_ID = "2b44e956-412b-46b6-aaf4-af6ab56b862f";

interface SocketResponse {
	status: number;
	headers: Record<string, string | string[] | undefined>;
	body: string;
}

interface SocketRequestOptions {
	method?: string;
	path?: string;
	headers?: Record<string, string>;
	body?: string | Buffer;
	ca?: string;
}

interface ControlledServer {
	address: string;
	activeSockets: number;
	close(): Promise<void>;
}

function certificateOf(host: CoopHost): Promise<X509Certificate> {
	const url = new URL(host.dashboard);
	return new Promise((resolve, reject) => {
		const socket = connect({ host: url.hostname, port: Number(url.port), rejectUnauthorized: false });
		socket.once("error", reject);
		socket.once("secureConnect", () => {
			const certificate = socket.getPeerX509Certificate();
			socket.destroy();
			if (!certificate) reject(new Error("Expected a TLS peer certificate"));
			else resolve(certificate);
		});
	});
}

function socketRequest(target: string | URL, options: SocketRequestOptions = {}): Promise<SocketResponse> {
	const url = target instanceof URL ? target : new URL(target);
	return new Promise((resolve, reject) => {
		const requestBody = options.body === undefined ? undefined : Buffer.from(options.body);
		const client = request(
			{
				protocol: "https:",
				hostname: url.hostname,
				port: url.port,
				path: options.path ?? url.pathname,
				method: options.method ?? "GET",
				agent: false,
				ca: options.ca,
				rejectUnauthorized: options.ca !== undefined,
				headers: requestBody
					? { "Content-Length": String(requestBody.length), ...(options.headers ?? {}) }
					: options.headers,
			},
			(response) => {
				const chunks: Buffer[] = [];
				response.on("data", (chunk: Buffer) => chunks.push(chunk));
				response.on("end", () =>
					resolve({
						status: response.statusCode ?? 0,
						headers: response.headers,
						body: Buffer.concat(chunks).toString("utf8"),
					}),
				);
				response.on("error", reject);
			},
		);
		client.on("error", reject);
		client.end(requestBody);
	});
}

async function start(): Promise<CoopHost> {
	const host = await startHost("127.0.0.1", 0);
	onTestFinished(() => host.close());
	return host;
}

async function makeCertificate(identity: string): Promise<{ key: string; cert: string }> {
	const directory = await fs.mkdtemp(join(tmpdir(), "zz-coop-test-"));
	try {
		const config = join(directory, "openssl.cnf");
		const key = join(directory, "key.pem");
		const cert = join(directory, "cert.pem");
		await fs.writeFile(
			config,
			[
				"[req]",
				"distinguished_name = subject",
				"x509_extensions = extensions",
				"prompt = no",
				"[subject]",
				`CN = ${identity}`,
				"[extensions]",
				`subjectAltName = IP:${identity}`,
				"basicConstraints = critical,CA:true",
				"keyUsage = critical,keyCertSign,digitalSignature,keyEncipherment",
				"extendedKeyUsage = serverAuth",
				"",
			].join("\n"),
			{ mode: 0o600 },
		);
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
				key,
				"-out",
				cert,
			],
			{ timeout: 10_000 },
		);
		return { key: await fs.readFile(key, "utf8"), cert: await fs.readFile(cert, "utf8") };
	} finally {
		await fs.rm(directory, { recursive: true, force: true });
	}
}

async function controlledServer(
	identity: string,
	handle: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<ControlledServer> {
	const material = await makeCertificate(identity);
	const sockets = new Set<Duplex>();
	const server = createHttpsServer(material, handle);
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.once("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			server.off("error", reject);
			resolve();
		});
	});
	const bound = server.address();
	if (bound === null || typeof bound === "string") throw new Error("controlled HTTPS server did not bind");
	let closePromise: Promise<void> | undefined;
	const close = () => {
		if (closePromise) return closePromise;
		for (const socket of sockets) socket.destroy();
		closePromise = new Promise<void>((resolve) => server.close(() => resolve()));
		return closePromise;
	};
	return {
		address: `127.0.0.1:${bound.port}`,
		get activeSockets() {
			return sockets.size;
		},
		close,
	};
}

function joinResponse(response: ServerResponse): void {
	const body = JSON.stringify({
		id: TEST_WORKER_ID,
		name: "controlled",
		token: "a".repeat(64),
		hostName: "controlled-host",
	});
	response.writeHead(201, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
	response.end(body);
}

test("host returns a plain address and separates dashboard credentials", async () => {
	await expect(startHost("0.0.0.0", 0)).rejects.toMatchObject({ status: 400 });
	await expect(startHost("224.0.0.1", 0)).rejects.toMatchObject({ status: 400 });
	await expect(startHost("127.0.0.1", 65_536)).rejects.toMatchObject({ status: 400 });

	const host = await start();
	const certificate = await certificateOf(host);
	const ca = certificate.toString();
	expect(host.address).toMatch(/^127\.0\.0\.1:\d+$/);
	expect(host.fingerprint).toBe(certificate.fingerprint256);
	expect(host.dashboard).toBe(`https://${host.address}/dashboard`);
	expect(host.dashboard).not.toContain(host.dashboardPassword);
	expect("invite" in host).toBe(false);

	const unauthenticated = await socketRequest(host.dashboard, { ca });
	expect(unauthenticated.status).toBe(401);
	expect(unauthenticated.headers["cache-control"]).toBe("no-store");
	const basic = Buffer.from(`coop:${host.dashboardPassword}`).toString("base64");
	const authorized = await socketRequest(host.dashboard, { ca, headers: { Authorization: `Basic ${basic}` } });
	expect(authorized.status).toBe(200);
	expect(authorized.body).toContain("Read-only snapshot");
	expect(authorized.headers["content-security-policy"]).toContain("frame-ancestors 'none'");
	expect(authorized.headers["cache-control"]).toBe("no-store");
	expect(authorized.body).not.toContain(host.dashboardPassword);
});

test("address-only join rejects invalid addresses and pins the host across requests", async () => {
	const first = await start();
	const parsed = new URL(first.dashboard);
	const ca = (await certificateOf(first)).toString();
	for (const invalid of [
		"127.0.0.1",
		"127.0.0.1:0",
		"127.0.0.1:65536",
		"https://user@127.0.0.1:80",
		`${first.address}/#old-invite`,
	]) {
		await expect(joinHost(invalid, "invalid", "runner")).rejects.toMatchObject({ status: 400 });
	}
	const socket = connect({
		host: parsed.hostname,
		port: Number(parsed.port),
		servername: "wrong.example.invalid",
		ca,
		rejectUnauthorized: true,
	});
	await expect(
		new Promise((resolve, reject) => {
			socket.once("secureConnect", resolve);
			socket.once("error", reject);
		}),
	).rejects.toMatchObject({ code: "ERR_TLS_CERT_ALTNAME_INVALID" });
	expect(first.state.snapshot().members).toHaveLength(0);
	const client = await joinHost(first.address, "runner", "worker");
	await first.close();
	const replacement = await startHost(parsed.hostname, Number(parsed.port));
	onTestFinished(() => replacement.close());
	await expect(client.poll()).rejects.toThrow(/self-signed|certificate|issuer/i);
	expect((await joinHost(replacement.address, "runner", "worker")).name).toBe("runner");
});

test("routes authenticate roles before bodies and dashboard escapes untrusted state", async () => {
	const host = await start();
	const ca = (await certificateOf(host)).toString();
	const member = host.state.join("danger", "runner <script>");
	const job = host.state.delegate(member.id, "<script>alert('job')</script>");
	host.state.publish("<img src=x onerror=alert('report')>");

	const tooLargeWithoutAuth = await socketRequest(new URL(host.dashboard), {
		ca,
		path: "/api/start",
		method: "POST",
		body: "x".repeat(40_000),
	});
	expect(tooLargeWithoutAuth.status).toBe(401);

	const dashboardAsWorker = await socketRequest(new URL(host.dashboard), {
		ca,
		path: "/dashboard",
		headers: { Authorization: `Bearer ${member.token}` },
	});
	expect(dashboardAsWorker.status).toBe(401);
	const basic = Buffer.from(`coop:${host.dashboardPassword}`).toString("base64");
	const apiAsDashboard = await socketRequest(new URL(host.dashboard), {
		ca,
		path: "/api/join",
		method: "POST",
		headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/json" },
		body: JSON.stringify({ hostname: "intruder", description: "intruder" }),
	});
	expect(apiAsDashboard.status).toBe(401);
	const browserForm = await socketRequest(host.dashboard, {
		ca,
		path: "/api/join",
		method: "POST",
		headers: { "Content-Type": "text/plain" },
		body: JSON.stringify({ hostname: "browser", description: "cross-origin form" }),
	});
	expect(browserForm.status).toBe(415);
	expect(host.state.snapshot().members).toHaveLength(1);

	const wrongRoute = await socketRequest(new URL(host.dashboard), {
		ca,
		path: "/api/start/extra",
		method: "POST",
		headers: { Authorization: `Bearer ${member.token}` },
		body: "{}",
	});
	expect(wrongRoute.status).toBe(404);

	const oversized = await socketRequest(new URL(host.dashboard), {
		ca,
		path: "/api/start",
		method: "POST",
		headers: { Authorization: `Bearer ${member.token}`, "Content-Type": "application/json" },
		body: "x".repeat(129 * 1024),
	});
	expect(oversized.status).toBe(413);

	const authorized = await socketRequest(host.dashboard, {
		ca,
		headers: { Authorization: `Basic ${basic}` },
	});
	expect(authorized.status).toBe(200);
	expect(authorized.body).not.toContain("<script>");
	expect(authorized.body).not.toContain("<img src=x");
	expect(authorized.body).toContain("&lt;script&gt;alert(&#39;job&#39;)&lt;/script&gt;");
	expect(authorized.body).toContain("&lt;img src=x onerror=alert(&#39;report&#39;)&gt;");
	expect(authorized.body).toMatch(/requested <time>\d{4}-\d{2}-\d{2}T/);
	expect(authorized.body).toContain('class="preserve"');
	expect(authorized.body).not.toContain(member.token);
	expect(authorized.body).toContain(job.id);
});

test("client lifecycle scopes jobs, shares reports, rejects other workers and revokes on leave", async () => {
	const host = await start();
	const alice = await joinHost(host.address, "alice", "linux");
	const bob = await joinHost(host.address, "bob", "windows");
	expect(alice.id).not.toBe(bob.id);

	const aliceJob = host.state.delegate(alice.id, "alice prompt");
	const rejectedJob = host.state.delegate(alice.id, "reject me");
	host.state.delegate(bob.id, "bob prompt");
	const shared = host.state.publish("shared report");
	const polled = await alice.poll();
	expect(polled.jobs.map((entry) => entry.id)).toEqual([aliceJob.id, rejectedJob.id]);
	expect(polled.reports).toEqual([shared]);

	expect((await alice.start(aliceJob.id)).status).toBe("running");
	expect((await alice.start(aliceJob.id)).status).toBe("running");
	await expect(bob.start(aliceJob.id)).rejects.toMatchObject({ status: 404 });
	expect((await alice.reject(rejectedJob.id)).status).toBe("rejected");
	const completed = await alice.finish(aliceJob.id, { status: "completed", result: "done" });
	expect(completed.result).toBe("done");
	expect(host.state.getJob(aliceJob.id).status).toBe("completed");

	const queued = host.state.delegate(alice.id, "leave me queued");
	const running = host.state.delegate(alice.id, "leave me running");
	await alice.start(running.id);
	await alice.leave();
	expect(host.state.getJob(queued.id).status).toBe("cancelled");
	expect(host.state.getJob(running.id).status).toBe("cancelled");
	await expect(alice.poll()).rejects.toMatchObject({ status: 401 });
	expect(host.state.snapshot().members.some((member) => member.id === alice.id)).toBe(false);
});

test("poll updates running progress only for the owner and preserves it on plain polls", async () => {
	const host = await start();
	const owner = await joinHost(host.address, "owner", "runner");
	const other = await joinHost(host.address, "other", "runner");
	const job = host.state.delegate(owner.id, "task");
	await owner.start(job.id);
	const activity = { phase: "tool", turns: 1, toolCalls: 1, activeTools: 1, events: 3, lastTool: "read" } as const;
	const update = { jobId: job.id, activity };
	const { jobs } = await owner.poll(undefined, update);
	expect(jobs[0].progress).toEqual({ ...activity, lastActivityAt: jobs[0].updatedAt });
	expect(host.state.getJob(job.id)).toEqual(jobs[0]);

	await expect(other.poll(undefined, update)).rejects.toMatchObject({ status: 404 });
	const malformed = { jobId: job.id, activity: { ...activity, events: -1 } };
	await expect(owner.poll(undefined, malformed)).rejects.toMatchObject({ status: 400 });
	expect((await owner.poll()).jobs).toEqual(jobs);
	expect((await other.poll()).jobs).toEqual([]);
});

test("client accepts maximum multibyte results and large valid polls", async () => {
	const resultHost = await start();
	const resultClient = await joinHost(resultHost.address, "result-worker", "runner");
	const resultJob = resultHost.state.delegate(resultClient.id, "produce max result");
	await resultClient.start(resultJob.id);
	const maxResult = "\u{20000}".repeat(8_000);
	const finished = await resultClient.finish(resultJob.id, { status: "completed", result: maxResult });
	expect(finished.result).toBe(maxResult);

	const pollHost = await start();
	const pollClient = await joinHost(pollHost.address, "poll-worker", "runner");
	const openPrompt = "\ud800".repeat(8_000);
	for (let index = 0; index < 128; index += 1) pollHost.state.delegate(pollClient.id, openPrompt);
	const report = "\ud800".repeat(4_000);
	for (let index = 0; index < 64; index += 1) pollHost.state.publish(report);
	const polled = await pollClient.poll();
	expect(polled.jobs).toHaveLength(128);
	expect(polled.reports).toHaveLength(64);
	expect(polled.jobs[127].prompt.length).toBe(8_000);
	expect(polled.reports[63].text.length).toBe(4_000);
});

test("poll rejects malformed jobs and reports without retaining invalid state", () => {
	const job = {
		id: "99ed31c5-75bf-418c-aa38-b878723c3f70",
		memberId: TEST_WORKER_ID,
		memberName: "test",
		prompt: "task",
		status: "queued",
		requestedAt: 5,
		updatedAt: 5,
	};
	expect(() => validatePoll({ jobs: {}, reports: [] }, TEST_WORKER_ID)).toThrow(/invalid response/);
	expect(() => validatePoll({ jobs: [{ ...job, memberId: job.id }], reports: [] }, TEST_WORKER_ID)).toThrow(
		/invalid response/,
	);
	expect(() => validatePoll({ jobs: [job], reports: [{ at: 1e18, text: "bad date" }] }, TEST_WORKER_ID)).toThrow(
		/invalid response/,
	);
	expect(validatePoll({ jobs: [job], reports: [] }, TEST_WORKER_ID)).toEqual({ jobs: [job], reports: [] });

	const running = { ...job, status: "running" };
	const activity = { phase: "model", turns: 1, toolCalls: 0, activeTools: 0, events: 1 };
	const progress = { ...activity, lastActivityAt: 5 };
	expect(validatePoll({ jobs: [running], reports: [] }, TEST_WORKER_ID).jobs).toEqual([running]);
	for (const invalid of [
		{ ...job, progress },
		{ ...running, progress: null },
		{ ...running, progress: activity },
		{ ...running, progress: { ...progress, lastActivityAt: 1e18 } },
		{ ...running, progress: { ...progress, turns: -1 } },
		{ ...running, progress: { ...progress, toolCalls: 1, lastTool: "private/path" } },
		{ ...running, progress: { ...progress, output: "unexpected" } },
	]) {
		expect(() => validatePoll({ jobs: [invalid], reports: [] }, TEST_WORKER_ID)).toThrow(/invalid response/);
	}
});

test("client abort closes an in-flight socket without hanging", async () => {
	const pollStarted = Promise.withResolvers<void>();
	const server = await controlledServer("127.0.0.1", (request, response) => {
		if (request.url === "/api/join") {
			joinResponse(response);
			return;
		}
		request.resume();
		pollStarted.resolve();
	});
	onTestFinished(() => server.close());
	const client = await joinHost(server.address, "aborter", "runner");
	const controller = new AbortController();
	const polling = client.poll(controller.signal);
	await pollStarted.promise;
	controller.abort(new Error("cancelled by test"));
	await expect(polling).rejects.toThrow("cancelled by test");
	await vi.waitFor(() => expect(server.activeSockets).toBe(0));
});

test("host rejects truncated requests and client rejects truncated responses", async () => {
	const host = await start();
	const member = host.state.join("partial", "runner");
	const dashboard = new URL(host.dashboard);
	const ca = (await certificateOf(host)).toString();
	const socket = connect({ host: dashboard.hostname, port: Number(dashboard.port), ca, rejectUnauthorized: true });
	await new Promise<void>((resolve, reject) => {
		socket.once("secureConnect", resolve);
		socket.once("error", reject);
	});
	const closed = new Promise<void>((resolve) => socket.once("close", resolve));
	socket.write(
		`POST /api/poll HTTP/1.1\r\nHost: ${dashboard.host}\r\nAuthorization: Bearer ${member.token}\r\nContent-Type: application/json\r\nContent-Length: 100\r\nConnection: close\r\n\r\n{`,
	);
	socket.destroy();
	await closed;
	await expect((await joinHost(host.address, "still-alive", "runner")).poll()).resolves.toEqual({
		jobs: [],
		reports: [],
	});

	const partial = await controlledServer("127.0.0.1", (request, response) => {
		if (request.url === "/api/join") {
			joinResponse(response);
			return;
		}
		response.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
		response.write('{"jobs":');
		response.on("error", () => {});
		response.destroy();
	});
	onTestFinished(() => partial.close());
	const client = await joinHost(partial.address, "partial-response", "runner");
	await expect(client.poll()).rejects.toMatchObject({ status: 502 });
	await vi.waitFor(() => expect(partial.activeSockets).toBe(0));
});

test("invalid certificate identities fail and close discovery sockets", async () => {
	const invalid = await controlledServer("127.0.0.2", () => {
		throw new Error("an invalid identity must fail before HTTP handling");
	});
	onTestFinished(() => invalid.close());
	await expect(joinHost(invalid.address, "identity", "runner")).rejects.toThrow(/certificate.*address/i);
	await vi.waitFor(() => expect(invalid.activeSockets).toBe(0));
});

test("host shutdown destroys sockets, is repeatable, and abort leaves its port reusable", async () => {
	const host = await startHost("127.0.0.1", 0);
	onTestFinished(() => host.close());
	const client = await joinHost(host.address, "shutdown", "runner");
	const controller = new AbortController();
	controller.abort(new Error("already cancelled"));
	await expect(client.poll(controller.signal)).rejects.toThrow("already cancelled");

	const url = new URL(host.dashboard);
	const ca = (await certificateOf(host)).toString();
	const socket = connect({ host: url.hostname, port: Number(url.port), ca, rejectUnauthorized: true });
	await new Promise<void>((resolve, reject) => {
		socket.once("secureConnect", resolve);
		socket.once("error", reject);
	});
	const closed = new Promise<void>((resolve) => socket.once("close", resolve));
	await Promise.all([host.close(), host.close()]);
	await closed;
	await host.close();
	await expect(client.poll()).rejects.toThrow(/socket|closed|hang up|reset|refused|incomplete/i);

	const reservation = createNetServer();
	await new Promise<void>((resolve, reject) => {
		reservation.once("error", reject);
		reservation.listen(0, "127.0.0.1", resolve);
	});
	const reserved = reservation.address();
	if (reserved === null || typeof reserved === "string") throw new Error("reservation did not bind");
	await new Promise<void>((resolve, reject) => reservation.close((error) => (error ? reject(error) : resolve())));
	const startup = new AbortController();
	const starting = startHost("127.0.0.1", reserved.port, startup.signal);
	startup.abort(new Error("startup cancelled"));
	await expect(starting).rejects.toThrow("startup cancelled");
	const reuse = createNetServer();
	onTestFinished(() => new Promise<void>((resolve) => reuse.close(() => resolve())));
	await new Promise<void>((resolve, reject) => {
		reuse.once("error", reject);
		reuse.listen(reserved.port, "127.0.0.1", resolve);
	});

	const liveAbort = new AbortController();
	const liveHost = await startHost("127.0.0.1", 0, liveAbort.signal);
	onTestFinished(() => liveHost.close());
	const liveUrl = new URL(liveHost.dashboard);
	const liveCa = (await certificateOf(liveHost)).toString();
	const liveSocket = connect({
		host: liveUrl.hostname,
		port: Number(liveUrl.port),
		ca: liveCa,
		rejectUnauthorized: true,
	});
	await new Promise<void>((resolve, reject) => {
		liveSocket.once("secureConnect", resolve);
		liveSocket.once("error", reject);
	});
	const liveClosed = new Promise<void>((resolve) => liveSocket.once("close", resolve));
	liveAbort.abort(new Error("live host cancelled"));
	await liveHost.close();
	await liveClosed;
	const liveReuse = createNetServer();
	onTestFinished(() => new Promise<void>((resolve) => liveReuse.close(() => resolve())));
	await new Promise<void>((resolve, reject) => {
		liveReuse.once("error", reject);
		liveReuse.listen(Number(liveUrl.port), "127.0.0.1", resolve);
	});
});
