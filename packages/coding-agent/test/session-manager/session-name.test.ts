import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { SessionManager } from "../../src/core/session-manager.ts";

// #11567: the footer reads the session name on every frame, even when the session is unnamed.
describe("SessionManager.getSessionName", () => {
	it("skips covered entries on unchanged frames and after appends", () => {
		const session = SessionManager.inMemory();
		const id = session.appendModelChange("anthropic", "claude");
		const readType = vi.fn(() => "model_change");
		Object.defineProperty(session.getEntry(id)!, "type", { get: readType });

		expect(session.getSessionName()).toBeUndefined();
		expect(readType).toHaveBeenCalledTimes(1);
		expect(session.getSessionName()).toBeUndefined();
		session.appendModelChange("anthropic", "claude-2");
		expect(session.getSessionName()).toBeUndefined();
		expect(readType).toHaveBeenCalledTimes(1);
	});

	it("uses the latest rename or explicit clear in the appended suffix", () => {
		const session = SessionManager.inMemory();
		expect(session.getSessionName()).toBeUndefined();
		session.appendSessionInfo("first");
		expect(session.getSessionName()).toBe("first");
		session.appendModelChange("anthropic", "claude");
		expect(session.getSessionName()).toBe("first");

		session.appendSessionInfo("second");
		session.appendSessionInfo("  ");
		expect(session.getSessionName()).toBeUndefined();
		session.appendSessionInfo("  third\nname  ");
		session.appendModelChange("anthropic", "claude-2");
		expect(session.getSessionName()).toBe("third name");
	});

	it("discards a name read during a failed write even when the next append reuses its slot", () => {
		const session = SessionManager.inMemory();
		session.appendSessionInfo("original");
		expect(session.getSessionName()).toBe("original");
		vi.spyOn(session, "_persist").mockImplementationOnce(() => {
			expect(session.getSessionName()).toBe("unwritten");
			throw new Error("write failed");
		});
		expect(() => session.appendSessionInfo("unwritten")).toThrow("write failed");

		session.appendModelChange("anthropic", "claude");
		expect(session.getSessionName()).toBe("original");
	});

	it("starts over on a same-length file switch and a new session", () => {
		const dir = mkdtempSync(join(tmpdir(), "pi-session-name-"));
		try {
			const file = join(dir, "named.jsonl");
			const timestamp = new Date().toISOString();
			const header = { type: "session", version: 3, id: "named", timestamp, cwd: dir };
			const info = { type: "session_info", id: "a1", parentId: null, timestamp, name: "  loaded  " };
			writeFileSync(file, `${JSON.stringify(header)}\n${JSON.stringify(info)}\n`);

			const session = SessionManager.inMemory(dir);
			session.appendSessionInfo("previous");
			expect(session.getSessionName()).toBe("previous");
			session.setSessionFile(file);
			expect(session.getSessionName()).toBe("loaded");
			session.newSession();
			expect(session.getSessionName()).toBeUndefined();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it("uses the retained path's name after extracting a branch", () => {
		const session = SessionManager.inMemory();
		const first = session.appendSessionInfo("first");
		session.appendSessionInfo("second");
		expect(session.getSessionName()).toBe("second");
		session.createBranchedSession(first);
		expect(session.getSessionName()).toBe("first");
	});
});
