import { getCurrentTools } from "@earendil-works/pi-ai";
import type { SessionManager } from "../session-manager.ts";
import { applyToolModifiers, DEFAULT_TOOL_NAMES, type SettingsManager } from "../settings-manager.ts";

const ENTRY = "native-task-tool-selection";
const controls = new Set([
	"sidetask",
	"custom_agent",
	"task_start",
	"task_status",
	"task_wait",
	"task_result",
	"task_cancel",
]);

export class TaskLoadoutError extends Error {}

interface Selection {
	name: string;
	extension: boolean;
	native?: boolean;
}

/** Only actual native registrations establish ownership. Transcript names alone never do. */
export class NativeLoadout {
	readonly enabled = new Set<string>();
	private selections = new Map<string, Selection>();

	begin(manager: SessionManager, names: string[], previous?: (name: string) => boolean | undefined): void {
		this.enabled.clear();
		this.selections.clear();
		const branch = manager.getBranch();
		for (const entry of branch) {
			if (entry.type !== "custom" || entry.customType !== ENTRY) continue;
			const data = entry.data as Partial<Selection> | undefined;
			if (typeof data?.name !== "string" || !controls.has(data.name)) continue;
			this.selections.set(data.name, {
				name: data.name,
				extension: data.extension === true,
				native: typeof data.native === "boolean" ? data.native : undefined,
			});
		}
		let declared: Set<string> | undefined;
		for (const name of names) {
			if (!controls.has(name) || this.enabled.has(name))
				throw new Error(`Invalid native task registration: ${name}`);
			this.enabled.add(name);
			if (this.selections.has(name)) continue;
			// A pending name might just be a CLI modifier. Require a pre-native declaration
			// unless we know the actual state of the registered extension at reload.
			const active = previous?.(name);
			if (active === undefined)
				declared ??= new Set(
					getCurrentTools(
						branch.flatMap((item) =>
							item.type === "message" && item.message.role === "system" ? [item.message] : [],
						),
					).map((tool) => tool.name),
				);
			this.save(manager, { name, extension: active ?? declared?.has(name) ?? false });
		}
	}

	get hasCustomSelection(): boolean {
		return this.selections.has("custom_agent");
	}

	private save(manager: SessionManager, selection: Selection): void {
		manager.appendCustomEntry(ENTRY, selection);
		this.selections.set(selection.name, selection);
	}

	record(manager: SessionManager, before: string[], after: Set<string>): void {
		for (const [name, selection] of this.selections) {
			if (before.includes(name) === after.has(name)) continue;
			const origin = this.enabled.has(name) ? "native" : "extension";
			this.save(manager, { ...selection, [origin]: after.has(name) });
		}
	}

	/** Reconcile only reserved or previously reserved names, including the pending set. */
	reconcile(
		names: string[],
		pending: Set<string>,
		options: {
			settings: SettingsManager;
			defaults: boolean;
			modifiers: readonly string[];
			initial?: string[];
			allowed?: (name: string) => boolean;
			registered: (name: string) => boolean;
			permitted: (name: string) => boolean;
		},
	): string[] {
		if (!this.selections.size) return names;
		const base = [...DEFAULT_TOOL_NAMES, ...this.enabled];
		const defaults = options.settings.getDefaultTools(base) ?? base;
		const result = names.filter((name) => !this.selections.has(name));
		for (const [name, selection] of this.selections) {
			pending.delete(name);
			if (!options.permitted(name)) continue;
			const native = this.enabled.has(name);
			const selected = native ? (selection.native ?? defaults.includes(name)) : selection.extension;
			const active =
				!native || options.defaults
					? applyToolModifiers(selected ? [name] : [], options.modifiers).includes(name)
					: selection.native !== false && (options.allowed?.(name) ?? options.initial?.includes(name));
			if (!active || (!native && !selection.extension)) continue;
			if (options.registered(name)) result.push(name);
			else if (!native) pending.add(name);
		}
		return result;
	}
}
