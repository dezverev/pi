import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hasTrustRequiringProjectResources, ProjectTrustStore } from "../src/core/trust-manager.ts";

describe("ProjectTrustStore", () => {
	let tempDir: string;
	let agentDir: string;
	let cwd: string;

	beforeEach(() => {
		tempDir = join(tmpdir(), `trust-test-${Date.now()}-${Math.random().toString(36).slice(2)}`);
		agentDir = join(tempDir, "agent");
		cwd = join(tempDir, "project");
		mkdirSync(agentDir, { recursive: true });
		mkdirSync(cwd, { recursive: true });
	});

	afterEach(() => {
		rmSync(tempDir, { recursive: true, force: true });
	});

	it("stores decisions and inherits from parent directories", () => {
		const store = new ProjectTrustStore(agentDir);
		const parentDir = join(tempDir, "trusted-parent");
		const childDir = join(parentDir, "project");
		mkdirSync(childDir, { recursive: true });

		expect(store.get(childDir)).toBeNull();
		store.set(parentDir, true);
		expect(store.get(childDir)).toBe(true);
		store.set(childDir, false);
		expect(store.get(childDir)).toBe(false);
		store.set(childDir, null);
		expect(store.get(childDir)).toBe(true);
	});

	it("detects trust-requiring resources only in the working directory's .pi", () => {
		mkdirSync(join(tempDir, ".pi", "agent"), { recursive: true });
		expect(hasTrustRequiringProjectResources(tempDir)).toBe(false);

		writeFileSync(join(tempDir, ".pi", "settings.json"), "{}");
		expect(hasTrustRequiringProjectResources(tempDir)).toBe(true);
		expect(hasTrustRequiringProjectResources(cwd)).toBe(false);

		mkdirSync(join(cwd, ".pi", "skills"), { recursive: true });
		expect(hasTrustRequiringProjectResources(cwd)).toBe(true);
	});

	it("does not require trust for .agents/skills in the working directory or its ancestors", () => {
		mkdirSync(join(tempDir, ".agents", "skills"), { recursive: true });
		mkdirSync(join(cwd, ".agents", "skills"), { recursive: true });
		expect(hasTrustRequiringProjectResources(cwd)).toBe(false);
	});

	// Regression test for https://github.com/earendil-works/pi/issues/10488
	it("matches saved decisions regardless of casing on Windows", () => {
		const originalPlatform = Object.getOwnPropertyDescriptor(process, "platform");
		const projectDir = join(tempDir, "Project-Mixed");
		mkdirSync(projectDir, { recursive: true });
		const store = new ProjectTrustStore(agentDir);
		store.set(projectDir, true);
		Object.defineProperty(process, "platform", { value: "win32" });
		try {
			expect(store.get(projectDir.toLowerCase())).toBe(true);
			store.set(projectDir.toLowerCase(), false);
			const saved = JSON.parse(readFileSync(join(agentDir, "trust.json"), "utf-8")) as Record<string, boolean>;
			expect(Object.values(saved)).toEqual([false]);
			expect(store.get(projectDir)).toBe(false);
		} finally {
			if (originalPlatform) Object.defineProperty(process, "platform", originalPlatform);
		}
	});
});
