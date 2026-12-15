import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { runLearningCommand } from "../src/core/learning/commands.ts";
import { LessonStore } from "../src/core/learning/store.ts";
import { ProjectTrustStore } from "../src/core/trust-manager.ts";

function fixture() {
	const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "learning-trust-")));
	onTestFinished(() => fs.rmSync(base, { recursive: true, force: true }));
	const profile = join(base, "profile");
	const parent = join(base, "projects");
	const root = join(parent, "checkout");
	const cwd = join(root, "nested");
	fs.mkdirSync(profile, { mode: 0o700 });
	fs.mkdirSync(cwd, { recursive: true });
	fs.mkdirSync(join(root, ".git"));
	const trust = new ProjectTrustStore(profile);
	const saved = join(profile, "trust.json");
	const proof = join(profile, "learning-trust.json");
	function enable(task = "captureLessons", subagentExecutionMode = "managed") {
		fs.writeFileSync(
			join(profile, "settings.json"),
			JSON.stringify({ subagentExecutionMode, subagentTasks: { [task]: true } }),
		);
	}
	function fresh() {
		return execFileSync(
			process.execPath,
			[
				"--import",
				"./src/experimental/source-resolver.ts",
				"test/fixtures/learning-trust-read.ts",
				profile,
				root,
				cwd,
			],
			{ encoding: "utf8" },
		);
	}
	return { base, profile, parent, root, cwd, trust, saved, proof, enable, fresh };
}

it("never infers explicit trust from legacy or automatic saves, even after another approval", () => {
	const { profile, root, cwd, trust, saved, proof, enable, fresh } = fixture();
	enable();
	fs.writeFileSync(saved, JSON.stringify({ [root]: true }));
	expect(trust.get(cwd)).toBe(true);
	expect(fresh()).toBe("false");
	trust.set(cwd, true);
	expect(fresh()).toBe("false");
	trust.set(root, false);
	trust.setAutomatic(root, true);
	expect(JSON.parse(fs.readFileSync(saved, "utf8"))).toEqual({ [root]: true, [cwd]: true });
	expect(trust.get(cwd)).toBe(true);
	expect(fresh()).toBe("false");
	const host = {
		store: new LessonStore(profile, cwd),
		saved: true,
		captureLessons: true,
		current: () => true,
		authorized: () => true,
	};
	expect(runLearningCommand("/learning grant", host).message).toContain("/trust");
	trust.set(root, true);
	expect(fresh()).toBe("true");
	trust.setAutomatic(cwd, true);
	expect(fresh()).toBe("false");
	expect(fs.existsSync(proof)).toBe(true);
});

it("keeps inherited explicit approval across saves, never skipping nearer unproved grants or denials", () => {
	const { base, parent, root, cwd, trust, proof, enable, fresh } = fixture();
	enable("recallLessons");
	trust.setMany([
		{ path: parent, decision: true },
		{ path: root, decision: null },
	]);
	expect(fs.statSync(proof).mode & 0o777).toBe(0o600);
	expect(fs.readFileSync(proof, "utf8")).not.toContain(base);
	expect(fresh()).toBe("true");
	trust.setAutomatic(cwd, true);
	expect(fresh()).toBe("false");
	trust.set(cwd, false);
	expect(fresh()).toBe("false");
	trust.set(cwd, null);
	expect(fresh()).toBe("true");
});

it("keeps off-mode approval local and never imports it on later opt-in", () => {
	const { root, cwd, profile, trust, enable, fresh } = fixture();
	trust.set(root, true);
	expect(fs.readdirSync(profile)).toEqual(["trust.json"]);
	enable("captureLessons", "legacy");
	trust.set(root, true);
	expect(fs.readdirSync(profile).sort()).toEqual(["settings.json", "trust.json"]);
	expect(trust.allowsSavedProject(root, cwd)).toBe(true);
	enable();
	expect(fresh()).toBe("false");
	trust.set(cwd, true);
	expect(fresh()).toBe("false");
});

it("withdraws the last explicit key and never maintains the sidecar while disabled", () => {
	const { root, cwd, trust, proof, enable, fresh } = fixture();
	enable();
	trust.set(root, true);
	trust.setAutomatic(root, true);
	expect(fresh()).toBe("false");
	trust.set(root, true);
	const before = fs.readFileSync(proof);
	enable("observeLearning");
	trust.set(cwd, true);
	expect(fs.readFileSync(proof)).toEqual(before);
	expect(fresh()).toBe("false");
});

it("rejects replacement, corruption, unsafe permissions and missing proof even in the original process", () => {
	const { root, cwd, trust, saved, proof, enable, fresh } = fixture();
	enable();
	trust.set(root, true);
	const trusted = () => trust.allowsSavedProject(root, cwd);
	expect(trusted()).toBe(true);
	fs.copyFileSync(saved, `${saved}.copy`);
	fs.renameSync(`${saved}.copy`, saved);
	expect(trusted()).toBe(false);
	expect(fresh()).toBe("false");
	trust.set(root, true);
	fs.chmodSync(proof, 0o644);
	expect(trusted()).toBe(false);
	fs.chmodSync(proof, 0o600);
	fs.appendFileSync(proof, " ");
	expect(trusted()).toBe(false);
	expect(fresh()).toBe("false");
	fs.unlinkSync(proof);
	expect(trusted()).toBe(false);
	fs.symlinkSync(saved, proof);
	trust.set(root, true);
	expect(fs.lstatSync(proof).isSymbolicLink()).toBe(true);
	expect(trusted()).toBe(false);
	expect(trust.get(root)).toBe(true);
});

it("ephemeral trust saves cannot grant learning or revoke unrelated checkout approvals", () => {
	const { root, cwd, profile, enable, proof, trust, fresh } = fixture();
	enable();
	const ephemeral = new ProjectTrustStore(profile, { persistLearningProof: false });
	ephemeral.set(root, true);
	expect(trust.get(cwd)).toBe(true);
	expect(fs.existsSync(proof)).toBe(false);
	expect(fresh()).toBe("false");
	trust.set(root, true);
	const other = join(dirname(root), "other");
	fs.mkdirSync(other);
	ephemeral.set(other, true);
	expect(trust.get(other)).toBe(true);
	expect(trust.allowsSavedProject(other, other)).toBe(false);
	expect(fresh()).toBe("true");
	ephemeral.setAutomatic(other, true);
	expect(fresh()).toBe("true");
	ephemeral.setAutomatic(cwd, true);
	expect(fresh()).toBe("false");
});

it("does not publish proof into the checkout or for automatic-only saves", () => {
	const { root, cwd, profile, trust, proof, enable, fresh } = fixture();
	enable();
	trust.setAutomatic(root, true);
	expect(fs.existsSync(proof)).toBe(false);
	expect(fresh()).toBe("false");
	fs.copyFileSync(join(profile, "settings.json"), join(cwd, "settings.json"));
	new ProjectTrustStore(cwd).set(root, true);
	expect(fs.readdirSync(cwd).sort()).toEqual(["settings.json", "trust.json"]);
});
