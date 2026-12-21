import { Container } from "@earendil-works/pi-tui";
import { afterEach, describe, expect, test, vi } from "vitest";
import { UserMessageComponent } from "../src/modes/interactive/components/user-message.ts";
import { initTheme } from "../src/modes/interactive/theme/theme.ts";
import { stripAnsi } from "../src/utils/ansi.ts";

const OSC133_ZONE_START = "\x1b]133;A\x07";
const OSC133_ZONE_END = "\x1b]133;B\x07";
const OSC133_ZONE_FINAL = "\x1b]133;C\x07";
const BG_RESET = "\x1b[49m";

describe("UserMessageComponent", () => {
	afterEach(() => vi.restoreAllMocks());

	test("keeps user message height stable while moving closing OSC markers off line end", () => {
		initTheme("dark");

		const component = new UserMessageComponent("hello");
		const lines = component.render(20);

		expect(component.render(20)).toBe(lines);
		expect(lines).toHaveLength(3);
		expect(lines[0]).toContain(OSC133_ZONE_START);
		expect(lines[0].endsWith(BG_RESET)).toBe(true);
		expect(lines[0]).not.toContain(OSC133_ZONE_END);
		expect(lines[1]).toContain("hello");
		expect(lines[2].startsWith(OSC133_ZONE_END + OSC133_ZONE_FINAL)).toBe(true);
		expect(lines[2].endsWith(BG_RESET)).toBe(true);
	});

	// #9549: Container may return the same lines across frames.
	test("reuses a marked copy without modifying shared rows and replaces it on source changes", () => {
		initTheme("dark");
		const component = new UserMessageComponent("hello");
		const source = ["hello"];
		Object.freeze(source);
		const render = vi.spyOn(Container.prototype, "render").mockReturnValue(source);
		const first = component.render(20);
		expect(component.render(20)).toBe(first);
		expect(first).toEqual([`${OSC133_ZONE_END}${OSC133_ZONE_FINAL}${OSC133_ZONE_START}hello`]);

		const updated = ["top", "hello", "bottom"];
		render.mockReturnValue(updated);
		const second = component.render(20);
		expect(second).not.toBe(first);
		expect(component.render(20)).toBe(second);
		expect(second).toEqual([`${OSC133_ZONE_START}top`, "hello", `${OSC133_ZONE_END}${OSC133_ZONE_FINAL}bottom`]);
		expect(updated).toEqual(["top", "hello", "bottom"]);

		const empty: string[] = [];
		render.mockReturnValueOnce(empty);
		expect(component.render(20)).toBe(empty);
		const restored = component.render(20);
		expect(restored).not.toBe(second);
		expect(restored).toEqual(second);
	});

	test("chains Markdown transformers with user message context", () => {
		initTheme("dark");
		const calls: string[] = [];
		const component = new UserMessageComponent("The input is $x^2$.", undefined, 1, [
			(markdown, context) => {
				calls.push("formula");
				expect(context).toEqual({ messageType: "user", isStreaming: false, availableWidth: 78 });
				return markdown.replace("$x^2$", "x²");
			},
			(markdown) => {
				calls.push("suffix");
				return `${markdown} Done.`;
			},
		]);

		expect(stripAnsi(component.render(80).join("\n"))).toContain("The input is x². Done.");
		expect(calls).toEqual(["formula", "suffix"]);
	});

	test("reapplies Markdown transformers when invalidated", () => {
		initTheme("dark");
		let suffix = "before";
		const component = new UserMessageComponent("Message", undefined, 1, [(markdown) => `${markdown} ${suffix}`]);

		expect(stripAnsi(component.render(80).join("\n"))).toContain("Message before");

		suffix = "after";
		component.invalidate();

		expect(stripAnsi(component.render(80).join("\n"))).toContain("Message after");
	});

	test("passes persisted entry identity in transformer context; live leaves it undefined", () => {
		initTheme("dark");
		const captured: Array<{ messageId?: string; timestamp?: string }> = [];
		const capture = (_markdown: string, context: { messageId?: string; timestamp?: string }) => {
			captured.push({ messageId: context.messageId, timestamp: context.timestamp });
			return _markdown;
		};

		new UserMessageComponent("restored", undefined, 1, [capture], "entry-abc", "2025-01-15T10:30:00.000Z").render(80);
		new UserMessageComponent("live", undefined, 1, [capture]).render(80);

		expect(captured).toEqual([
			{ messageId: "entry-abc", timestamp: "2025-01-15T10:30:00.000Z" },
			{ messageId: undefined, timestamp: undefined },
		]);
	});
});
