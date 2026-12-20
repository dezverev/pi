import { type TUI, type Component as TuiComponent, visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, test, vi } from "vitest";
import { ExtensionRunner } from "../src/core/extensions/runner.ts";
import type { ExtensionContext, ExtensionRuntime, ExtensionUIContext } from "../src/core/extensions/types.ts";
import type { KeybindingsManager } from "../src/core/keybindings.ts";
import type { ModelRegistry } from "../src/core/model-registry.ts";
import type { SessionManager } from "../src/core/session-manager.ts";
import { type CoopOverlayView, coopOverlayRows, createCoopOverlay } from "../src/extensions/zz-coop/overlay.ts";
import type { Job, Snapshot } from "../src/extensions/zz-coop/state.ts";
import type { Theme } from "../src/modes/interactive/theme/theme.ts";

type Component = TuiComponent & { dispose?(): void };
type CustomOptions = NonNullable<Parameters<ExtensionUIContext["custom"]>[1]>;
type CustomFactory<T> = (
	tui: TUI,
	theme: Theme,
	keybindings: KeybindingsManager,
	done: (result: T) => void,
) => Component | Promise<Component>;

type FakeInvocation = {
	options: CustomOptions | undefined;
	component: Component | undefined;
	doneCalls: number;
	started: boolean;
	start(): void;
	close(): void;
	reject(error: Error): void;
	settled: Promise<unknown>;
};

const fakeTheme = {
	fg: (_color: string, text: string) => text,
} as unknown as Theme;

function createFakeUi() {
	const invocations: FakeInvocation[] = [];
	const requestRender = vi.fn();
	const tui = { requestRender } as unknown as TUI;
	let deferFactories = 0;
	let rejection: Error | undefined;
	let throwOnCustom: Error | undefined;

	const custom = vi.fn(<T>(factory: CustomFactory<T>, options?: CustomOptions): Promise<T> => {
		if (throwOnCustom) {
			const error = throwOnCustom;
			throwOnCustom = undefined;
			throw error;
		}

		let resolvePromise!: (result: T) => void;
		let rejectPromise!: (error: Error) => void;
		const settled = new Promise<T>((resolve, reject) => {
			resolvePromise = resolve;
			rejectPromise = reject;
		});
		let closed = false;
		let finish: ((result: T) => void) | undefined;
		let produced: Component | Promise<Component> | undefined;
		const invocation: FakeInvocation = {
			options,
			component: undefined,
			doneCalls: 0,
			started: false,
			start() {
				if (invocation.started) return;
				invocation.started = true;
				try {
					finish = (result) => {
						if (closed) return;
						closed = true;
						invocation.doneCalls += 1;
						try {
							invocation.component?.dispose?.();
						} finally {
							resolvePromise(result);
						}
					};
					produced = factory(tui, fakeTheme, {} as KeybindingsManager, finish);
					if (produced && typeof (produced as Promise<Component>).then !== "function") {
						invocation.component = produced as Component;
					} else {
						void Promise.resolve(produced).then((component) => {
							invocation.component = component;
							if (closed) component.dispose?.();
						});
					}
				} catch (error) {
					closed = true;
					rejectPromise(error as Error);
				}
			},
			close() {
				finish?.(undefined as T);
			},
			reject(error) {
				if (closed) return;
				closed = true;
				invocation.component?.dispose?.();
				rejectPromise(error);
			},
			settled,
		};
		invocations.push(invocation);

		if (rejection) {
			const error = rejection;
			rejection = undefined;
			invocation.reject(error);
		} else if (deferFactories > 0) {
			deferFactories -= 1;
		} else {
			invocation.start();
		}
		return settled;
	});

	return {
		invocations,
		requestRender,
		ui: { custom } as unknown as ExtensionUIContext,
		deferNext() {
			deferFactories += 1;
		},
		rejectNext(error: Error) {
			rejection = error;
		},
		throwNext(error: Error) {
			throwOnCustom = error;
		},
	};
}

function contextWith(ui: ExtensionUIContext): ExtensionContext {
	return { ui } as unknown as ExtensionContext;
}

function job(overrides: Partial<Job> & Pick<Job, "id" | "memberId" | "updatedAt">): Job {
	return {
		id: overrides.id,
		memberId: overrides.memberId,
		memberName: "worker",
		prompt: overrides.prompt ?? "read fixture",
		status: overrides.status ?? "completed",
		requestedAt: overrides.requestedAt ?? overrides.updatedAt - 100,
		updatedAt: overrides.updatedAt,
		...(overrides.result === undefined ? {} : { result: overrides.result }),
	};
}

function hostView(): CoopOverlayView {
	const at = Date.UTC(2026, 0, 2, 12, 0, 0);
	const snapshot: Snapshot = {
		members: [
			{
				id: "worker-1",
				name: "frontend",
				description: "UI worker",
				joinedAt: at - 10_000,
				lastSeen: at,
				online: true,
			},
			{
				id: "worker-2",
				name: "backend",
				description: "API worker",
				joinedAt: at - 20_000,
				lastSeen: at - 30_000,
				online: false,
			},
		],
		jobs: [
			job({ id: "old", memberId: "worker-1", updatedAt: at - 5_000, result: "old" }),
			job({ id: "middle", memberId: "worker-1", updatedAt: at - 4_000, result: "middle" }),
			job({ id: "new", memberId: "worker-1", updatedAt: at - 3_000, result: "new" }),
			job({ id: "newest", memberId: "worker-1", updatedAt: at - 2_000, result: "newest" }),
			job({
				id: "active",
				memberId: "worker-1",
				status: "running",
				prompt: "inspect   the\nlong fixture",
				updatedAt: at - 1_000,
			}),
			job({ id: "other", memberId: "worker-2", status: "queued", updatedAt: at - 500 }),
		],
		reports: [],
	};
	return { kind: "host", address: "127.0.0.1:31337", snapshot };
}

async function flushMicrotasks(): Promise<void> {
	await Promise.resolve();
	await Promise.resolve();
}

afterEach(() => {
	vi.useRealTimers();
});

describe("co-op overlay rows and rendering", () => {
	test("shows the roster, connections, active jobs, and the latest three result times", () => {
		const rows = coopOverlayRows(hostView());
		expect(rows).toContain("frontend");
		expect(rows).toContain("  Connection: Online");
		expect(rows).toContain("  Active job: Running: inspect the long fixture");
		expect(rows).toContain("backend");
		expect(rows).toContain("  Connection: Offline");
		expect(rows).toContain("  Active job: Queued: read fixture");
		expect(rows).toContain("  2026-01-02 11:59:58");
		expect(rows).toContain("  2026-01-02 11:59:57");
		expect(rows).toContain("  2026-01-02 11:59:56");
		expect(rows).not.toContain("  2026-01-02 11:59:55");
		expect(rows).not.toContain("  2026-01-02 11:59:59");
	});

	test("normalizes worker tasks and fits rendered rows to every terminal width", async () => {
		vi.useFakeTimers();
		const fake = createFakeUi();
		let view: CoopOverlayView = { kind: "worker", host: "local.test", online: false };
		const overlay = createCoopOverlay(() => view);
		overlay.toggle(contextWith(fake.ui));
		await flushMicrotasks();
		const component = fake.invocations[0]?.component;
		expect(component).toBeDefined();
		for (const width of [1, 7, 11, 18, 36, 80]) {
			for (const line of component!.render(width)) expect(visibleWidth(line)).toBeLessThanOrEqual(width);
		}

		view = { kind: "worker", host: "local.test", online: true, task: "read   a\nvery long fixture" };
		overlay.refresh();
		for (const line of component!.render(18)) expect(visibleWidth(line)).toBeLessThanOrEqual(18);
		expect(component!.render(80).join("\n")).toContain("read a very long fixture");
		overlay.hide();
		expect(vi.getTimerCount()).toBe(0);
	});

	test("refreshes only while open and clears its unrefed timer on stop", async () => {
		vi.useFakeTimers();
		const fake = createFakeUi();
		let online = false;
		const overlay = createCoopOverlay(() => ({ kind: "worker", host: "local.test", online }));

		for (let index = 0; index < 2; index += 1) {
			overlay.toggle(contextWith(fake.ui));
			expect(vi.getTimerCount()).toBe(1);
			const renders = fake.requestRender.mock.calls.length;
			online = !online;
			await vi.advanceTimersByTimeAsync(1_000);
			expect(fake.requestRender.mock.calls.length).toBeGreaterThan(renders);
			overlay.hide();
			expect(vi.getTimerCount()).toBe(0);
		}
	});
});

describe("co-op overlay lifecycle", () => {
	test("rapid toggles complete pending UI without leaving timers or completion handles", async () => {
		vi.useFakeTimers();
		const fake = createFakeUi();
		const overlay = createCoopOverlay(() => undefined);
		const ctx = contextWith(fake.ui);

		overlay.toggle(ctx);
		expect(vi.getTimerCount()).toBe(1);
		overlay.toggle(ctx);
		await flushMicrotasks();
		expect(vi.getTimerCount()).toBe(0);
		expect(fake.invocations[0]?.doneCalls).toBe(1);
		await expect(fake.invocations[0]?.settled).resolves.toBeUndefined();

		overlay.toggle(ctx);
		expect(vi.getTimerCount()).toBe(1);
		overlay.hide();
		expect(vi.getTimerCount()).toBe(0);
		expect(fake.invocations[1]?.doneCalls).toBe(1);
	});

	test("a pending factory cannot hide or consume a replacement when it later starts", async () => {
		vi.useFakeTimers();
		const fake = createFakeUi();
		fake.deferNext();
		const overlay = createCoopOverlay(() => undefined);
		const ctx = contextWith(fake.ui);

		overlay.toggle(ctx);
		overlay.hide();
		overlay.toggle(ctx);
		const stale = fake.invocations[0]!;
		const replacement = fake.invocations[1]!;
		expect(vi.getTimerCount()).toBe(1);
		stale.start();
		await flushMicrotasks();
		expect(stale.doneCalls).toBe(1);
		expect(vi.getTimerCount()).toBe(1);
		overlay.hide();
		await expect(replacement.settled).resolves.toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	test("external disposal completes the UI handle and permits a clean reopen", async () => {
		vi.useFakeTimers();
		const fake = createFakeUi();
		const overlay = createCoopOverlay(() => undefined);
		const ctx = contextWith(fake.ui);

		overlay.toggle(ctx);
		const first = fake.invocations[0]!;
		first.component?.dispose?.();
		await flushMicrotasks();
		expect(first.doneCalls).toBe(1);
		await expect(first.settled).resolves.toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);

		overlay.toggle(ctx);
		expect(vi.getTimerCount()).toBe(1);
		overlay.hide();
		expect(vi.getTimerCount()).toBe(0);
	});

	test("shutdown rejection and failed setup are consumed without affecting a replacement", async () => {
		vi.useFakeTimers();
		const fake = createFakeUi();
		fake.deferNext();
		const overlay = createCoopOverlay(() => undefined);
		const ctx = contextWith(fake.ui);

		overlay.toggle(ctx);
		const rejected = fake.invocations[0]!;
		overlay.hide();
		overlay.toggle(ctx);
		expect(vi.getTimerCount()).toBe(1);
		rejected.reject(new Error("Session closing"));
		await flushMicrotasks();
		expect(vi.getTimerCount()).toBe(1);
		overlay.hide();
		expect(vi.getTimerCount()).toBe(0);

		fake.rejectNext(new Error("Session closing"));
		overlay.toggle(ctx);
		await flushMicrotasks();
		expect(vi.getTimerCount()).toBe(0);
		fake.throwNext(new Error("custom UI failed"));
		overlay.toggle(ctx);
		expect(vi.getTimerCount()).toBe(0);
		overlay.toggle(ctx);
		expect(vi.getTimerCount()).toBe(1);
		overlay.hide();
		expect(vi.getTimerCount()).toBe(0);
	});
});

describe("extension prompt state", () => {
	function runnerWith(fake: ReturnType<typeof createFakeUi>) {
		const runner = new ExtensionRunner(
			[],
			{} as ExtensionRuntime,
			process.cwd(),
			{} as SessionManager,
			{} as ModelRegistry,
		);
		const emit = vi.fn(async () => undefined);
		(runner as unknown as { emit: typeof emit }).emit = emit;
		runner.setUIContext(fake.ui, "tui");
		return { emit, ui: runner.getUIContext() };
	}

	const passiveOptions = {
		overlay: true,
		overlayOptions: { anchor: "top-right", nonCapturing: true },
	} satisfies CustomOptions;

	test("the native co-op overlay bypasses pending-user prompt events", async () => {
		vi.useFakeTimers();
		const fake = createFakeUi();
		const { emit, ui } = runnerWith(fake);
		const overlay = createCoopOverlay(() => undefined);
		overlay.toggle(contextWith(ui));
		await flushMicrotasks();
		expect(fake.invocations[0]?.options?.overlay).toBe(true);
		expect(typeof fake.invocations[0]?.options?.overlayOptions).toBe("object");
		expect(emit).not.toHaveBeenCalled();
		overlay.hide();
		await flushMicrotasks();
		expect(emit).not.toHaveBeenCalled();
	});

	test("capturing, dynamic, blocked, and inline custom UI retain prompt events", async () => {
		const cases: Array<CustomOptions | undefined> = [
			undefined,
			{ overlay: true, overlayOptions: { nonCapturing: false } },
			{ overlay: true, overlayOptions: () => ({ nonCapturing: true }) },
			{
				overlay: true,
				overlayOptions: { nonCapturing: true },
				blocked: { kind: "question", message: "Waiting for the user" },
			},
		];

		for (const options of cases) {
			const fake = createFakeUi();
			const { emit, ui } = runnerWith(fake);
			const promise = ui.custom<void>(() => ({ render: () => ["dialog"], invalidate() {} }), options);
			await flushMicrotasks();
			expect(emit).toHaveBeenCalledTimes(1);
			expect(emit).toHaveBeenCalledWith({ type: "ui_prompt_start", reason: "ui_prompt", kind: "custom" });
			fake.invocations[0]?.close();
			await promise;
			await flushMicrotasks();
			expect(emit).toHaveBeenCalledTimes(2);
			expect(emit).toHaveBeenLastCalledWith({ type: "ui_prompt_end", reason: "ui_prompt", kind: "custom" });
		}
	});

	test("only a static passive overlay object is exempt", async () => {
		const fake = createFakeUi();
		const { emit, ui } = runnerWith(fake);
		const promise = ui.custom<void>(() => ({ render: () => ["passive"], invalidate() {} }), passiveOptions);
		await flushMicrotasks();
		expect(emit).not.toHaveBeenCalled();
		fake.invocations[0]?.close();
		await promise;
		await flushMicrotasks();
		expect(emit).not.toHaveBeenCalled();
	});
});
