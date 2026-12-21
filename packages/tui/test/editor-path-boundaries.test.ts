import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, it, type TestContext } from "node:test";
import { setImmediate } from "node:timers/promises";
import { CombinedAutocompleteProvider } from "../src/autocomplete.ts";
import { Editor } from "../src/components/editor.ts";
import { TuiMainScreen } from "../src/tui-main-screen.ts";
import { defaultEditorTheme } from "./test-themes.ts";
import { VirtualTerminal } from "./virtual-terminal.ts";

function createEditor(t: TestContext, fdEntries: string[] = []) {
	const baseDir = mkdtempSync(join(tmpdir(), "pi-editor-paths-"));
	t.after(() => rmSync(baseDir, { recursive: true, force: true }));

	// Feed the real provider synthetic fd output, including paths relative to /, without spawning a process.
	if (fdEntries.length) {
		const spawn = t.mock.method(childProcess, "spawn", () => {
			const child = Object.assign(new EventEmitter(), { stdout: new PassThrough() });
			queueMicrotask(() => {
				child.stdout.end(`${fdEntries.join("\n")}\n`);
				child.emit("close", 0);
			});
			return child;
		});
		syncBuiltinESMExports();
		t.after(() => {
			spawn.mock.restore();
			syncBuiltinESMExports();
		});
	}

	const commands = [{ name: "export" }, { name: "tools/export" }];
	const provider = new CombinedAutocompleteProvider(commands, baseDir, fdEntries.length ? "mock-fd" : null);
	const editor = new Editor(new TuiMainScreen(new VirtualTerminal(80, 24)), defaultEditorTheme);
	editor.setAutocompleteProvider(provider);
	const submitted: string[] = [];
	editor.onSubmit = (text) => submitted.push(text);
	return { editor, provider, submitted, baseDir };
}

async function confirmBeforeRefresh(editor: Editor, keys: string) {
	editor.handleInput("\t");
	await setImmediate();
	assert.equal(editor.isShowingAutocomplete(), true);
	// Keep the old selection visible until Enter: no yield between typing and confirming.
	for (const key of keys) editor.handleInput(key);
	editor.handleInput("\r");
	assert.equal(editor.isShowingAutocomplete(), false);
}

describe("Editor file completion boundaries", () => {
	for (const trigger of ["/", "@"]) {
		it(`does not accept a stale ordinary Tab selection after typing ${trigger}`, async (t) => {
			const { editor, submitted, baseDir } = createEditor(t);
			writeFileSync(join(baseDir, "export"), "");
			writeFileSync(join(baseDir, "other"), "");

			await confirmBeforeRefresh(editor, trigger);
			assert.equal(editor.getText(), trigger);
			assert.deepEqual(submitted, []);
		});
	}

	it("does not replace @sr=@b with a stale suggestion for @sr", async (t) => {
		const { editor, submitted } = createEditor(t, ["src/", "sre/"]);
		editor.setText("@sr");
		await confirmBeforeRefresh(editor, "=@b");
		assert.equal(editor.getText(), "@sr=@b");
		assert.deepEqual(submitted, []);
	});

	it("quotes an absolute file search result matching a multi-segment slash command", async (t) => {
		const { editor, submitted } = createEditor(t, ["tools/export"]);
		editor.setText("@/ex");
		editor.handleInput("\t");
		await setImmediate();
		assert.equal(editor.getText(), '"/tools/export" ');
		assert.deepEqual(submitted, []);
		editor.handleInput("\r");
		assert.deepEqual(submitted, ['"/tools/export"']);
	});

	it("drops a pending single result when kill/yank restores the draft without its virtual prefix", async (t) => {
		const { editor, provider } = createEditor(t, ["src/"]);
		editor.setText("see @sr");
		editor.handleInput("\t");
		await setImmediate();
		assert.equal(editor.getText(), "see src/");

		const started = Promise.withResolvers<void>();
		const finish = Promise.withResolvers<void>();
		provider.getSuggestions = async (lines) => {
			assert.equal(lines[0], "see @src/");
			started.resolve();
			await finish.promise;
			return { prefix: "@src/", items: [{ value: "@src/main.ts", label: "main.ts", trigger: "@" }] };
		};
		editor.handleInput("\t");
		await started.promise;
		editor.handleInput("\x15");
		editor.handleInput("\x19");
		finish.resolve();
		await setImmediate();
		assert.equal(editor.getText(), "see src/");
		assert.equal(editor.isShowingAutocomplete(), false);
	});

	it("forgets the file-search trigger when a directory is killed and yanked back", async (t) => {
		const { editor, baseDir } = createEditor(t, ["src/"]);
		mkdirSync(join(baseDir, "src"));
		writeFileSync(join(baseDir, "src", "main.ts"), "");
		editor.setText("@sr");
		editor.handleInput("\t");
		await setImmediate();
		assert.equal(editor.getText(), "src/");

		editor.handleInput("\x15"); // Ctrl+U
		assert.equal(editor.getText(), "");
		editor.handleInput("\x19"); // Ctrl+Y
		assert.equal(editor.getText(), "src/");
		editor.handleInput("\t");
		await setImmediate();
		assert.equal(editor.getText(), "src/main.ts");
	});
});
