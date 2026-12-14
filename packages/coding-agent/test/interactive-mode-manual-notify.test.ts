import { Container } from "@earendil-works/pi-tui";
import { beforeAll, expect, it, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";

beforeAll(() => initTheme("dark"));

it.each(["Optional global:audit reserved: task-42", "Audit report\nSecond line"])(
	"keeps manual output across subsequent status renders: %s",
	(message) => {
		const session = { isManualSidetaskRunning: true };
		const chatContainer = new Container();
		const ui = { requestRender: vi.fn() };
		const mode = Object.assign(Object.create(InteractiveMode.prototype), {
			runtimeHost: { session },
			chatContainer,
			ui,
		}) as {
			showExtensionNotify(message: string, type: "info"): void;
		};
		const render = () => chatContainer.render(100).join("\n");
		mode.showExtensionNotify(`${message}\x1b[2J\x07\r\u009b\u202e`, "info");
		expect(ui.requestRender).toHaveBeenCalledOnce();
		const manual = render();
		expect(manual).not.toContain("\x1b[2J");
		for (const control of ["\x07", "\r", "\u009b", "\u202e"]) expect(manual).not.toContain(control);
		for (const line of message.split("\n")) expect(manual).toContain(line);

		session.isManualSidetaskRunning = false;
		mode.showExtensionNotify("global:audit - available", "info");
		const listed = render();
		expect(listed).toContain(manual);
		expect(listed).toContain("global:audit - available");

		mode.showExtensionNotify("Optional global:audit reserved: transient", "info");
		mode.showExtensionNotify("Updated status", "info");
		chatContainer.invalidate();
		const updated = render();
		expect(updated).toContain(manual);
		expect(updated).not.toContain("available");
		expect(updated).not.toContain("transient");
		expect(updated).toContain("Updated status");
	},
);
