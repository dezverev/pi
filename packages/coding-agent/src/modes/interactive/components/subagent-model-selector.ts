import type { ExtensionMode, ExtensionUIContext } from "../../../core/extensions/index.ts";
import type { SubagentModelChoice } from "../../../core/subagents/profile.ts";
import { getDistinctModelName, getModelSelectorSearchText } from "../model-search.ts";
import { SelectSubmenu } from "./settings-submenu.ts";

/** Pick a role model with the same search terms and ranking as /model. */
export function showSubagentModelPicker(
	title: string,
	choices: readonly SubagentModelChoice[],
	ui: ExtensionUIContext,
	mode: ExtensionMode,
): Promise<string | undefined> {
	if (mode !== "tui")
		return ui.select(
			title,
			choices.map(({ reference }) => reference),
		);

	const searchTexts = new Map(
		choices.map(({ reference, model }) => [reference, model ? getModelSelectorSearchText(model) : reference]),
	);
	return ui.custom<string | undefined>(
		(_tui, _theme, _keys, done) =>
			new SelectSubmenu(
				title,
				"Choose a model for future runs of this subagent.",
				choices.map(({ reference, model }) => ({
					value: reference,
					label: reference,
					description: model && getDistinctModelName(model),
				})),
				"",
				done,
				() => done(undefined),
				undefined,
				{ searchable: true, searchText: (item) => searchTexts.get(item.value) ?? item.label },
			),
		{ blocked: { kind: "question", message: title } },
	);
}
