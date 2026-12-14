import { stripVTControlCharacters } from "node:util";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { KeybindingsManager } from "../src/core/keybindings.ts";
import type { TaskRequest } from "../src/core/subagents/task-manager.ts";
import type { TaskBrowser } from "../src/modes/interactive/components/task-browser.ts";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { createHarness, type Harness } from "./suite/harness.ts";

let harness: Harness;
let browser: TaskBrowser | undefined;
beforeAll(() => initTheme("dark"));
afterEach(async () => {
	browser?.dispose();
	browser = undefined;
	vi.useRealTimers();
	await harness.session.shutdown();
	harness.cleanup();
});

async function setup(mode: "legacy" | "managed" = "managed", backgroundExecution = true) {
	const extension = vi.fn();
	harness = await createHarness({
		settings: { subagentExecutionMode: mode, subagentTasks: { backgroundExecution } },
		extensionFactories: [
			(pi) => {
				pi.registerCommand("tasks", {
					handler: async () => {
						extension();
					},
				});
			},
		],
	});
	const { session } = harness;
	const manager = session.subagentTaskManager!;
	const ui = {
		terminal: { rows: 30 },
		requestRender: vi.fn(),
		showOverlay: (component: TaskBrowser) => {
			browser = component;
			return { hide: vi.fn() };
		},
	};
	const host = Object.assign(Object.create(InteractiveMode.prototype) as { openTasks(text: string): void }, {
		ui,
		keybindings: new KeybindingsManager({
			"tui.select.confirm": "x",
			"tui.select.cancel": "z",
			"tui.select.pageDown": "p",
		}),
		editor: { getText: () => "" },
		extensionOverlays: new Map(),
		showStatus: vi.fn(),
		showError: vi.fn(),
	});
	Object.defineProperty(host, "session", { value: session });
	function launch(
		execute: TaskRequest<unknown>["execute"],
		role: TaskRequest<unknown>["role"] = "readsubagent",
		agent?: string,
	) {
		const ticket = manager.reserve({
			owner: manager.owner,
			callId: crypto.randomUUID(),
			turnId: "turn",
			runId: "run",
			role,
			agent,
			title: "inspect\x1b[2J\u202etest",
			model: "fixture/model",
			thinking: "off",
			cwd: harness.tempDir,
			recheck: () => {},
			execute,
		});
		ticket.commit();
		return ticket.id;
	}
	async function open(text: string) {
		host.openTasks(text);
		await Promise.resolve();
		return browser!;
	}
	return { session, extension, host, ui, launch, open, manager };
}

it("reserves only the effective command, never a prompt, queue item or extension call", async () => {
	const { session, extension } = await setup();
	expect(session.classifySubagentCommand("/taskss")).toBeUndefined();
	await expect(session.prompt("/tasks cancel private")).rejects.toThrow("local");
	await expect(session.steer("  /tasks\tprivate")).rejects.toThrow("Cannot queue");
	await expect(session.followUp("/tasks")).rejects.toThrow("Cannot queue");
	expect(session.pendingMessageCount).toBe(0);
	expect(session.messages).toEqual([]);
	expect(extension).not.toHaveBeenCalled();
});

it.each([
	["legacy", true],
	["managed", false],
] as const)("preserves the extension in %s when native tasks are unavailable", async (mode, enabled) => {
	const { session, extension } = await setup(mode, enabled);
	expect(session.classifySubagentCommand("/tasks")).toBeUndefined();
	await session.prompt("/tasks");
	expect(extension).toHaveBeenCalledOnce();
});

it("keeps same-stem custom agents distinct in list and detail", async () => {
	const { launch, manager, open } = await setup();
	const agents = ["global:audit", "project:audit"];
	const ids = agents.map((agent) => launch(async () => ({ state: "completed", value: null }), "custom_agent", agent));
	await manager.drain();
	const list = await open("/tasks");
	for (const agent of agents) expect(list.render(120).join(" ")).toContain(`custom_agent ${agent}`);
	list.handleInput("z");
	const detail = await open(`/tasks ${ids[1]}`);
	expect(detail.render(120).join(" ")).toContain("custom_agent project:audit");
	expect(detail.render(120).join(" ")).not.toContain("global:audit");
});

it("renders live shared history, coalesces completions and releases a closed overlay", async () => {
	const { launch, manager, open, ui, host, extension } = await setup();
	vi.useFakeTimers();
	const ready = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const id = launch(async (root) => {
		await root.child("readsubagent", async (child) => {
			child.update({ cost: 0, model: "fixture/actual" }, [
				{ name: "read", id: "hidden", args: { secret: true }, status: "running", isError: false },
			]);
			ready.resolve();
			await release.promise;
		});
		return {
			state: "completed",
			value: { content: [{ type: "text", text: "final evidence\x1b]52;bad\u0007\u202e" }] },
		};
	});
	await ready.promise;
	const view = await open("/tasks");
	const render = () => stripVTControlCharacters(view.render(105).join("\n"));
	const list = render();
	for (const part of [id, "readsubagent", "running", "inspect", "fixture/actual", "0.0s", "1 calls", "$0.0000"])
		expect(list).toContain(part);
	expect(host.showStatus).toHaveBeenCalledWith(expect.stringContaining("conflicting"));
	view.handleInput("x");
	expect(render()).toContain("Stored tool-call history");
	expect(render()).toContain("read (running)");
	expect(render()).not.toContain("secret");
	for (const width of [1, 8, 24]) expect(view.render(width).every((line) => visibleWidth(line) <= width)).toBe(true);
	launch(async () => ({ state: "failed", value: null }));
	release.resolve();
	await manager.drain();
	ui.requestRender.mockClear();
	vi.advanceTimersByTime(500);
	expect(ui.requestRender).toHaveBeenCalledOnce();
	expect(render()).toContain("final evidence");
	expect(view.render(105).join("")).not.toMatch(/\x1b\]52|\x1b\[2J|\u202e/u);
	expect(manager.inspect(id)?.acknowledged).toBe(false);
	view.handleInput("z");
	view.handleInput("z");
	expect(host.extensionOverlays.size).toBe(0);
	ui.requestRender.mockClear();
	vi.advanceTimersByTime(1000);
	expect(ui.requestRender).not.toHaveBeenCalled();
	expect(view.render(80)).toEqual([]);
	expect(extension).not.toHaveBeenCalled();
});

it("bounds long reports, scrolls to the tail, and never resolves stale IDs to other tasks", async () => {
	const { launch, open, manager, ui } = await setup();
	const id = launch(async () => ({
		state: "completed",
		value: { content: [{ type: "text", text: `first\n${"evidence line\n".repeat(3000)}last` }] },
	}));
	await manager.drain();
	const stale = await open("/tasks expired");
	expect(stale.render(60).join(" ")).toContain("expired or unavailable");
	stale.handleInput("z");
	stale.handleInput("z");
	const view = await open(`/tasks ${id}`);
	expect(view.render(60).join(" ")).toContain("first");
	ui.terminal.rows = 3000;
	const text = view.render(60).join(" ");
	expect(text).toContain("report truncated");
	expect(text).toContain("last");
	ui.terminal.rows = 30;
	for (let i = 0; i < 110; i++) view.handleInput("p");
	expect(view.render(60).join(" ")).toContain("last");
	expect(manager.inspect(id)?.acknowledged).toBe(false);
});

it("drills down by ID and cancels independently with feedback", async () => {
	const { launch, open, host, manager } = await setup();
	const run: TaskRequest<unknown>["execute"] = async ({ signal }) => {
		if (!signal.aborted) await new Promise((resolve) => signal.addEventListener("abort", resolve, { once: true }));
		return { state: "failed", value: null };
	};
	const id = launch(run);
	const other = launch(run);
	const view = await open(`/tasks ${id}`);
	expect(view.render(100).join(" ")).toContain(id);
	view.handleInput("x");
	expect(view.render(100).join(" ")).toContain("Confirm cancellation");
	view.handleInput("z");
	expect(manager.inspect(id)?.state).toBe("running");
	view.handleInput("x");
	view.render(100);
	view.handleInput("x");
	expect(view.render(100).join(" ")).toContain("Cancellation: draining");
	expect(manager.inspect(other)?.state).toBe("running");
	host.openTasks(`/tasks cancel ${other}`);
	expect(host.showStatus).toHaveBeenCalledWith(expect.stringContaining("cancellation requested"));
	await manager.drain();
	expect(manager.inspect(id)?.state).toBe("cancelled");
	host.openTasks("/tasks cancel unknown");
	expect(host.showError).toHaveBeenCalledWith(expect.stringContaining("unavailable"));
});

it.each([true, false])(
	"requires visible explicit artifact confirmation regardless of delivery: %s",
	async (acknowledged) => {
		const { launch, open, manager } = await setup();
		const id = launch(
			async () => ({ state: "failed", reportLost: true, reason: "verification_filtered", value: null }),
			"implementationsubagent",
		);
		await manager.drain();
		if (acknowledged) manager.acknowledge(id);
		const view = await open(`/tasks ${id}`);
		expect(view.render(100).join(" ")).toContain("verification_filtered");
		view.handleInput("x");
		view.render(1);
		view.handleInput("x");
		expect(manager.inspect(id)?.artifactsInspected).toBeUndefined();
		expect(view.render(100).join(" ")).toContain("inspected the artifacts");
		view.handleInput("x");
		expect(view.render(100).join(" ")).toContain("handoff not accepted");
		expect(manager.inspect(id)).toMatchObject({ artifactsInspected: true, acknowledged });
	},
);
