import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { createBashTool } from "../src/core/tools/bash.ts";
import * as shell from "../src/utils/shell.ts";

// #11613: the shell is already running during PID tracking. On Unix the deadline can kill the remaining group.
it.skipIf(process.platform === "win32")("counts slow PID tracking toward both shell run time and timeout", async () => {
	const bashTool = createBashTool(tmpdir());
	const trackPid = shell.trackDetachedChildPid;
	try {
		// Simulate 400 ms of synchronous setup without blocking the event loop or depending on runner speed.
		const now = vi.spyOn(performance, "now").mockReturnValue(1000);
		vi.spyOn(shell, "trackDetachedChildPid").mockImplementation((pid) => {
			now.mockReturnValue(1400);
			trackPid(pid);
		});
		const timer = vi.spyOn(globalThis, "setTimeout");
		const command = '(i=0; while [ "$i" -lt 100 ]; do echo tick; sleep 0.02; i=$((i+1)); done) & exit 3';
		await expect(bashTool.execute("test-11613-clock", { command, timeout: 1 })).rejects.toThrow(
			"Command timed out after 1 seconds. The shell exited with code 3 after 0.4 seconds",
		);
		expect(timer).toHaveBeenCalledWith(expect.any(Function), 600);
	} finally {
		vi.restoreAllMocks();
	}
});
