import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { Message, TextContent, UserMessage } from "@earendil-works/pi-ai/compat";
import type { SessionProjection } from "../session-manager.ts";
import type { SettingsManager } from "../settings-manager.ts";
import { selectAdvice } from "./advice.ts";
import { LessonStore } from "./store.ts";
import type { LearningWire } from "./wire.ts";

function digest(text: string) {
	return createHash("sha256").update(text, "utf16le").digest("hex");
}

/** One direct task, independent of history collection. Only the runner may transfer its identity. */
export class RecallOrigin {
	readonly #expected: string;
	#message: WeakRef<UserMessage>;
	#block: WeakRef<TextContent>;
	#input?: WeakRef<AgentMessage[]>;
	#output?: WeakRef<Message[]>;
	#clonedLength?: number;
	#failed = false;

	constructor(message: UserMessage, block: TextContent) {
		this.#message = new WeakRef(message);
		this.#block = new WeakRef(block);
		this.#expected = digest(block.text);
	}

	#intact(message: AgentMessage | undefined) {
		return (
			!this.#failed &&
			message?.role === "user" &&
			message === this.#message.deref() &&
			typeof message.content !== "string" &&
			message.content.length === 1 &&
			message.content[0]?.type === "text" &&
			message.content[0] === this.#block.deref() &&
			digest(message.content[0].text) === this.#expected
		);
	}

	project(projection: SessionProjection, ids: WeakMap<object, string>) {
		const entry = projection.entries.at(-1);
		const message = projection.messages.at(-1);
		if (
			this.#input ||
			!message ||
			!this.#intact(message) ||
			entry?.sourceEntry.type !== "message" ||
			entry.sourceEntry.id !== ids.get(message) ||
			entry.sourceEntry.message !== message ||
			entry.messages.at(-1) !== message
		)
			return this.failed();
		this.#input = new WeakRef(projection.messages);
	}

	failed = () => {
		this.#failed = true;
	};

	cloned(input: AgentMessage[], messages: AgentMessage[]) {
		const message = messages.at(-1);
		if (
			this.#clonedLength !== undefined ||
			this.#input?.deref() !== input ||
			input.length !== messages.length ||
			!this.#intact(input.at(-1)) ||
			message?.role !== "user" ||
			typeof message.content === "string" ||
			message.content[0]?.type !== "text"
		)
			return this.failed();
		this.#message = new WeakRef(message);
		this.#block = new WeakRef(message.content[0]);
		this.#clonedLength = messages.length;
	}

	converted(input: AgentMessage[], output: Message[]) {
		const message = input.at(-1);
		if (
			this.#clonedLength === undefined ||
			input.length > this.#clonedLength ||
			this.#output ||
			!message ||
			!this.#intact(message) ||
			// Reject replay of the same object in the transformed request, without reading history text.
			input.indexOf(message) !== input.length - 1 ||
			output.at(-1) !== message
		)
			return this.failed();
		this.#output = new WeakRef(output);
	}

	matches(messages: Message[]) {
		return this.#output?.deref() === messages;
	}

	current() {
		return this.#intact(this.#output?.deref()?.at(-1));
	}
}

/** Pin consent, not advice. Read the active records only at the actual send boundary. */
export function pinRecall(
	agentDir: string,
	cwd: string,
	settings: SettingsManager,
	prompt: string,
	current: () => boolean,
	notify: (notice: string) => void,
): ((auditable: () => boolean) => LearningWire | undefined) | undefined {
	const enabled = () => {
		const saved = settings.readSavedSubagentExecution();
		return saved.mode === "managed" && saved.tasks.recallLessons === true;
	};
	if (!current() || !enabled()) return;
	const store = new LessonStore(agentDir, cwd);
	if (!store.trusted()) return;
	const { granted, grantId, disclosure, consentRevision } = store.readAuthority();
	if (!granted || !grantId || !disclosure) return;
	const matches = (now: ReturnType<LessonStore["readAuthority"]>) =>
		now.granted &&
		now.grantId === grantId &&
		now.consentRevision === consentRevision &&
		isDeepStrictEqual(now.disclosure, disclosure);
	const expected = digest(prompt);
	return (auditable) => {
		const eligible = () => auditable() && current() && enabled() && store.trusted();
		if (!eligible() || !matches(store.readAuthority())) return;
		return {
			disclosure,
			async prepare(task) {
				if (digest(task) !== expected) return;
				await settings.flush();
				const select = () => {
					if (!eligible()) return;
					const project = store.read();
					if (matches(project)) return selectAdvice(project, store.read(true), task, Date.now());
				};
				return () => {
					const advice = select();
					if (!advice) return;
					notify(advice.notice);
					// A synchronous UI callback can itself withdraw authority or edit a lesson.
					if (select()?.text === advice.text) return advice.text;
				};
			},
		};
	};
}
