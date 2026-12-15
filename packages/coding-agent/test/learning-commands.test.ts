import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type LearningCommandHost, rememberLessonReview, runLearningCommand } from "../src/core/learning/commands.ts";
import { LearningObservationRun } from "../src/core/learning/observation.ts";
import { LessonStore } from "../src/core/learning/store.ts";
import { ProjectTrustStore } from "../src/core/trust-manager.ts";

const note = "asset scale | Export bounds differed | Check decoded bounds | Cause uncertain";
const fresh = "asset dimensions | Output size differed | Compare dimensions | Cause unknown";
const binding = { salt: "c".repeat(64), fingerprint: "a".repeat(64) };
let base: string;
let root: string;
let trust: ProjectTrustStore;
let host: LearningCommandHost;
let reviews: Map<string, string>;

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "learning-controls-")));
	root = join(base, "checkout");
	fs.mkdirSync(join(root, ".git"), { recursive: true });
	const profile = join(base, "profile");
	trust = new ProjectTrustStore(profile);
	trust.set(root, true);
	reviews = new Map();
	host = {
		reviews,
		store: new LessonStore(profile, root),
		current: () => true,
		authorized: () => true,
		saved: true,
		captureLessons: true,
	};
});

afterEach(() => {
	vi.restoreAllMocks();
	fs.rmSync(base, { recursive: true, force: true });
});

function command(input: string, ok = true) {
	const result = runLearningCommand(`/learning ${input}`, host);
	expect(result.ok, result.message).toBe(ok);
	rememberLessonReview(reviews, result);
	return result.message;
}

function pending() {
	command("grant");
	const result = command(`capture ${note}`);
	const { id } = host.store.read().lessons[0];
	expect(result).toContain(`pending. Review: /learning show ${id}`);
	return id;
}

it("accepts only canonical direct controls and never relays private arguments or exceptions", () => {
	expect(runLearningCommand("/learning", host).message).toBe(command("help"));
	for (const input of [
		" /learning grant",
		"/Learning grant",
		"/learning  grant",
		"/learning grant\n",
		"/learning grant confidential",
		"/learning reflect",
		"/learning show p-confidential",
		"/learning accept g-aaaaaaaaaaaaaaaa confidential",
		"/learning capture  confidential",
		"/learning revoke\tconfidential",
		`/learning capture confidential${"a".repeat(1400)}`,
	]) {
		const result = runLearningCommand(input, host);
		expect(result.ok).toBe(false);
		expect(result.message).not.toContain("confidential");
	}
	expect(host.store.read().granted).toBe(false);
	host.current = () => {
		throw new Error("confidential");
	};
	expect(command("status", false)).not.toContain("confidential");
});

it("requires saved sessions, effective flags, saved trust, live authorization and a checkout grant", () => {
	host.saved = false;
	expect(command("grant", false)).toContain("saved session");
	command("list");
	host.saved = true;
	host.captureLessons = false;
	expect(command("grant", false)).toContain("captureLessons");
	host.captureLessons = true;
	host.authorized = () => false;
	command("grant", false);
	host.authorized = () => true;
	trust.set(root, false);
	command("grant", false);
	trust.set(root, true);
	expect(command(`capture ${note}`, false)).toContain("/learning grant");
	command("grant");
	for (const check of ["current", "authorized"] as const) {
		let calls = 0;
		host[check] = () => ++calls < 3;
		expect(command(`capture ${note}`, false)).toContain("authorization changed");
		expect(host.store.read().lessons).toEqual([]);
		host[check] = () => true;
	}
});

it("binds disclosure separately, keeps digests private and clears it on either withdrawal", () => {
	command("grant");
	expect(command("disclose", false)).toContain("recallLessons");
	host.captureLessons = false;
	host.recallLessons = true;
	command("disclose", false);
	host.disclosure = { binding, grant: host.store.read().grantId!, label: "local/test" };
	expect(command("disclose")).not.toContain(binding.salt);
	expect(host.store.read().disclosure).toEqual(binding);
	expect(command("status")).toContain("disclosure binding stored: true");
	expect(command("status")).not.toContain(binding.fingerprint);
	command("silence");
	expect(host.store.read().disclosure).toBeUndefined();
	host.authorized = () => false;
	command("disclose", false);
	host.authorized = () => true;
	host.disclosure.consentRevision = host.store.read().consentRevision;
	command("disclose");
	host.recallLessons = false;
	command("revoke");
	expect(host.store.read()).toMatchObject({ granted: false });
	expect(host.store.read().disclosure).toBeUndefined();
	host.recallLessons = true;
	command("disclose", false);
	host.captureLessons = true;
	command("grant");
	expect(command("disclose", false)).toContain("consent changed");
	expect(host.store.read().disclosure).toBeUndefined();
});

it.each(["missing", "unsafe", "corrupt", "interrupted"])("withdraws without touching %s project data", (kind) => {
	const id = pending();
	command(`accept ${id}`);
	command(`promote ${id} ${fresh}`);
	const global = host.store.read(true).lessons[0].id;
	const retire = kind === "unsafe" || kind === "interrupted";
	if (retire) command(`accept ${global}`);
	const { grantId, scope } = host.store.read();
	host.recallLessons = true;
	host.disclosure = { binding, grant: grantId!, label: "local/test" };
	command("disclose");
	const leaf = join(root, ".zzpi", "learning");
	const content = join(leaf, "lessons.json");
	const original = fs.readFileSync(content);
	if (kind === "missing") fs.unlinkSync(content);
	if (kind === "unsafe") fs.chmodSync(content, 0o400);
	if (kind === "corrupt") fs.writeFileSync(content, "corrupt");
	if (kind === "interrupted") fs.writeFileSync(join(leaf, ".write"), "pending");
	command("status", false);
	command("grant", false);
	if (!retire) command(`accept ${global}`, false);
	for (const action of ["reject", "retire", "forget"]) command(`${action} ${id}`, false);
	host.captureLessons = host.recallLessons = false;
	host.authorized = () => false;
	const stats = vi.spyOn(fs, "lstatSync");
	command("silence");
	command("revoke");
	command(`${retire ? "reject" : "retire"} ${global}`, false);
	command(`${retire ? "retire" : "reject"} ${global}`);
	expect(host.store.read(true).lessons[0].status).toBe(retire ? "retired" : "rejected");
	command(`forget ${global}`);
	expect(host.store.read(true).lessons).toEqual([]);
	const touched = stats.mock.calls.map(([path]) => String(path));
	stats.mockRestore();
	expect(touched.some((path) => path.includes(".zzpi") || path.endsWith(`${scope}.seal`))).toBe(false);
	if (kind === "missing") fs.writeFileSync(content, original, { mode: 0o600, flag: "wx" });
	if (kind === "unsafe") fs.chmodSync(content, 0o600);
	if (kind === "corrupt") fs.writeFileSync(content, original);
	if (kind === "interrupted") fs.unlinkSync(join(leaf, ".write"));
	const restored = host.store.read();
	expect(restored.granted).toBe(false);
	expect(restored.disclosure).toBeUndefined();
	expect(restored.lessons[0]).toMatchObject({ id, status: "active" });
});

it("checks saved and current session before publishing private withdrawals", () => {
	const id = pending();
	command(`accept ${id}`);
	command(`promote ${id} ${fresh}`);
	const global = host.store.read(true).lessons[0].id;
	const directory = join(base, "profile", "learning");
	for (const action of ["silence", "revoke", `reject ${global}`, `forget ${global}`]) {
		host.saved = false;
		expect(command(action, false)).toContain("saved session");
		host.saved = true;
		host.current = () => !fs.readdirSync(directory).some((entry) => entry.endsWith(".tmp"));
		expect(command(action, false)).toContain("authorization changed");
	}
	expect(host.store.read().granted).toBe(true);
	expect(host.store.read().consentRevision).toBeUndefined();
	expect(host.store.read(true).lessons[0].status).toBe("pending");
});

it("bounds remembered reviews across ID churn and retains only digests", () => {
	const id = pending();
	const digest = reviews.get(id)!;
	for (let i = 0; i < 256; i++) {
		rememberLessonReview(reviews, {
			ok: true,
			message: note,
			review: { id: `g-${i.toString(16).padStart(16, "0")}`, digest },
		});
	}
	expect(reviews.size).toBe(256);
	expect([...reviews.values()].every((item) => /^[a-f0-9]{64}$/.test(item))).toBe(true);
	expect(command(`accept ${id}`, false)).toContain(`/learning show ${id}`);
});

it.each([false, true])("checks the reviewed wording inside the acceptance lock (global: %s)", (global) => {
	const project = pending();
	if (global) {
		command(`accept ${project}`);
		command(`promote ${project} ${fresh}`);
	}
	const { id } = host.store.read(global).lessons[0];
	const other = {
		...host,
		store: new LessonStore(join(base, "profile"), root),
		reviews: new Map<string, string>(),
	};
	expect(runLearningCommand("/learning list", other).message).toContain(id);
	expect(runLearningCommand(`/learning accept ${id}`, other).ok).toBe(false);
	command(`show ${id}`);
	expect(reviews.get(id)).toMatch(/^[a-f0-9]{64}$/);
	const update = host.store.update.bind(host.store);
	vi.spyOn(host.store, "update").mockImplementationOnce((scope, transform, current) => {
		const replacement = global ? note : fresh;
		runLearningCommand(`/learning correct ${id} ${replacement}`, other);
		return update(scope, transform, current);
	});
	expect(command(`accept ${id}`, false)).toContain(`/learning show ${id}`);
	const change = global ? "Check decoded bounds" : "Compare dimensions";
	expect(host.store.read(global).lessons[0]).toMatchObject({ id, status: "pending", change });
	command("list");
	command(`accept ${id}`, false);
	expect(command(`show ${id}`)).toContain(change);
	expect(command(`accept ${id}`)).toContain("active");
});

it("fences a disclosure at locked publish even if silence had no binding to remove", () => {
	command("silence");
	command("revoke");
	expect(fs.existsSync(join(base, "profile", "learning"))).toBe(false);
	command("grant");
	const grant = host.store.read().grantId!;
	host.recallLessons = true;
	host.disclosure = { binding, grant, label: "local/test" };
	const other = { ...host, store: new LessonStore(join(base, "profile"), root), recallLessons: false };
	const update = host.store.update.bind(host.store);
	vi.spyOn(host.store, "update").mockImplementationOnce((scope, transform, current) => {
		runLearningCommand("/learning silence", other);
		return update(scope, transform, current);
	});
	expect(command("disclose", false)).toContain("consent changed");
	const first = other.store.read();
	expect(first.grantId).toBe(grant);
	expect(first.disclosure).toBeUndefined();
	expect(first.consentRevision).toMatch(/^[a-f0-9]{64}$/);
	host.disclosure.consentRevision = first.consentRevision;
	command("grant");
	expect(runLearningCommand("/learning silence", other).ok).toBe(true);
	expect(host.store.read().consentRevision).not.toBe(first.consentRevision);
	command("disclose", false);
	expect(host.store.read().disclosure).toBeUndefined();
});

it("requires fresh project-independent promotion, separate approval and fresh approval after corrections", () => {
	const id = pending();
	const promote = `promote ${id} ${fresh}`;
	command(promote, false);
	command(`reinforce ${id} Another export failed`, false);
	command(`accept ${id}`);
	command(`promote ${id} ${note}`, false);
	command(`promote ${id} ${fresh} in this project`, false);
	expect(host.store.read(true).lessons).toEqual([]);
	command(promote);
	const global = host.store.read(true).lessons[0].id;
	expect(global).toMatch(/^g-/);
	expect(command(`show ${global}`)).toContain("pending");
	command(promote, false);
	command(`accept ${global}`);
	command(`reinforce ${global} Another export failed`);
	command(`reinforce ${global} Another export failed`, false);
	const list = command("list");
	for (const part of [id, global, "asset dimensions", "owner observations: 2"]) expect(list).toContain(part);
	const review = command(`show ${global}`);
	for (const part of [
		"Global:",
		"Output size differed",
		"Compare dimensions",
		"Uncertainty: Cause unknown",
		"Created:",
		"updated:",
		"Last validated:",
		"Owner approved",
	]) {
		expect(review).toContain(part);
	}
	command(`correct ${global} ${note}`);
	expect(host.store.read(true).lessons[0].status).toBe("pending");
	command(`correct ${id} ${fresh}`);
	expect(command(`show ${id}`)).toContain("Last validated: never");
	command(`reject ${id}`);
	command(`accept ${id}`, false);
	command(promote, false);
	command(`capture ${note}`, false);
	expect(host.store.read().lessons[0].status).toBe("rejected");
});

it("checks grant inside global edits and keeps inspection and withdrawals available when disabled", () => {
	const id = pending();
	command(`accept ${id}`);
	command(`promote ${id} ${fresh}`);
	const global = host.store.read(true).lessons[0].id;
	const update = host.store.update.bind(host.store);
	vi.spyOn(host.store, "update").mockImplementationOnce((scope, transform, current) => {
		update(false, (doc) => ({ ...doc, granted: false }), current);
		return update(scope, transform, current);
	});
	expect(command(`accept ${global}`, false)).toContain("/learning grant");
	expect(host.store.read(true).lessons[0].status).toBe("pending");
	command("grant");
	host.captureLessons = false;
	for (const action of [
		`capture ${note}`,
		`correct ${id} ${fresh}`,
		`accept ${global}`,
		`reinforce ${id} New evidence`,
		`promote ${id} ${fresh}`,
	]) {
		expect(command(action, false)).toContain("captureLessons");
	}
	trust.set(root, false);
	host.authorized = () => false;
	command("revoke");
	host.saved = false;
	command(`forget ${id}`, false);
	command(`show ${id}`);
	command("list");
	host.saved = true;
	command(`reject ${global}`);
	command(`retire ${id}`);
	command(`forget ${id}`);
	command(`forget ${global}`);
	command(`show ${global}`, false);
	expect(host.store.read().lessons).toEqual([]);
	expect(host.store.read(true).lessons).toEqual([]);
});

it("refuses sensitive notes and accepts only available matched host facts for @last", () => {
	command("grant");
	const sensitive = note.replace("Export bounds differed", "confidential password");
	const error = command(`capture ${sensitive}`, false);
	expect(error).toContain("sanitized");
	expect(error).not.toContain("confidential");
	const capture = "capture npm test | @last | Review the change | Cause unknown";
	command(capture, false);
	expect(host.store.read().lessons).toEqual([]);
	function observe() {
		const run = new LearningObservationRun();
		const check = { tool: "bash", command: "npm test" } as const;
		run.begin(check)("failure");
		run.begin({ tool: "write" })("success");
		run.begin(check)("success");
		host.last = run.summary().match;
	}
	observe();
	command(capture);
	const { id } = host.store.read().lessons[0];
	command(capture, false);
	command(`capture ${note}`);
	observe();
	expect(command(capture)).toContain(id);
	expect(command(`show ${id}`)).toContain("matched host occurrences: 2");
	expect(host.store.read().lessons[0].status).toBe("pending");
});
