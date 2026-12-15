import { createHash } from "node:crypto";
import {
	captureLesson,
	correctLesson,
	isActiveLesson,
	type Lesson,
	type LessonDocument,
	lessonConfidenceBasis,
	promoteLesson,
	reinforceLesson,
	transitionLesson,
} from "./lessons.ts";
import type { LearningSummary } from "./observation.ts";
import type { LessonStore } from "./store.ts";

export interface LearningCommandHost {
	store: LessonStore;
	saved: boolean;
	captureLessons?: boolean;
	recallLessons?: boolean;
	current(): boolean;
	authorized(): boolean;
	last?: LearningSummary["match"];
	lastGrant?: string;
	reviews?: ReadonlyMap<string, string>;
	/** Already bound by the host. No credential lookup here. */
	disclosure?: {
		binding: NonNullable<LessonDocument["disclosure"]>;
		grant: string;
		previous?: string;
		consentRevision?: string;
		label: string;
	};
}

export interface LearningCommandResult {
	ok: boolean;
	message: string;
	review?: { id: string; digest: string };
}

function reviewDigest(lesson: Lesson): string {
	return createHash("sha256").update(JSON.stringify(lesson)).digest("hex");
}

/** Commit only after private delivery. Automatic capture never commits a review. */
export function rememberLessonReview(reviews: Map<string, string>, result: LearningCommandResult): void {
	if (!result.review) return;
	const { id, digest } = result.review;
	reviews.delete(id);
	reviews.set(id, digest);
	// At most 128 project and 128 global lessons, including churn from forgotten IDs.
	if (reviews.size > 256) reviews.delete(reviews.keys().next().value!);
}

const help = [
	"Private /learning controls (local only): help, status, list, show ID, reflect",
	"grant / revoke checkout access; disclose / silence sharing with the selected destination and account",
	"capture NOTES; correct ID NOTES; promote ID NOTES (fresh, project-independent wording)",
	"NOTES: when | observed | change | uncertainty. Use 2–6 specific keywords for when; project observations may use @last.",
	"Review pending advice with /learning show ID before accept ID or reject ID. No automatic approval.",
	"reinforce ID distinct observation; retire ID; forget ID. IDs: p- project, g- global.",
].join("\n");
const syntax = "Invalid private control. See /learning help for exact syntax.";
const trustHint = "After opting in, re-confirm saved trust with /trust for the project root and working directory.";
const stale = "Learning session changed. Retry in the current idle session.";
const storage = "Check project and private lesson storage, permissions and interrupted writes before retrying.";
const transitionHint = "Check /learning list. Accept or reject pending advice only; retire active advice only.";
const notes =
	"Use sanitized plain text (320 characters per field), 2–6 specific keywords and distinct evidence. See /learning help.";

type Command =
	| { action: "help" | "status" | "list" | "grant" | "revoke" | "disclose" | "silence" }
	| { action: "capture"; input: string }
	| { action: "show" | "accept" | "reject" | "retire" | "forget"; id: string }
	| { action: "correct" | "reinforce" | "promote"; id: string; input: string };

function parse(text: string): Command | undefined {
	if (text === "/learning") return { action: "help" };
	if (text.length > 1340 || /[^ -~]/.test(text) || !text.startsWith("/learning ") || text.endsWith(" ")) return;
	const [action, ...args] = text.slice(10).split(" ");
	const [id, ...rest] = args;
	switch (action) {
		case "help":
		case "status":
		case "list":
		case "grant":
		case "revoke":
		case "disclose":
		case "silence":
			return args.length === 0 ? { action } : undefined;
		case "capture":
			return args[0] ? { action, input: args.join(" ") } : undefined;
	}
	if (!id || !/^[pg]-[0-9a-f]{16}$/.test(id)) return;
	switch (action) {
		case "show":
		case "accept":
		case "reject":
		case "retire":
		case "forget":
			return rest.length === 0 ? { action, id } : undefined;
		case "promote":
		case "correct":
		case "reinforce":
			return rest[0] ? { action, id, input: rest.join(" ") } : undefined;
	}
}

export function isLearningControl(text: string): boolean {
	const command = parse(text);
	if (!command) return false;
	if (command.action === "capture" || command.action === "correct" || command.action === "promote") {
		const fields = command.input.split("|");
		return fields.length === 4 && fields.every((field) => field.trim());
	}
	return true;
}

function summary(lesson: Lesson): string {
	const expired = lesson.status === "active" && !isActiveLesson(lesson, Date.now());
	return `${lesson.id} ${lesson.status}${expired ? " (stale)" : ""} | when: ${lesson.when} | ${lessonConfidenceBasis(lesson)}`;
}

function show(lesson: Lesson): string {
	return [
		`${lesson.id.startsWith("g-") ? "Global" : "Project"}: ${summary(lesson)}`,
		`Observed: ${lesson.observed}`,
		`Change: ${lesson.change}`,
		`Uncertainty: ${lesson.uncertainty}`,
		`Created: ${new Date(lesson.createdAt).toISOString()} | updated: ${new Date(lesson.updatedAt).toISOString()}`,
		`Last validated: ${lesson.lastValidatedAt === undefined ? "never" : new Date(lesson.lastValidatedAt).toISOString()}`,
		...(lesson.status === "pending" ? [`/learning accept ${lesson.id} or /learning reject ${lesson.id}`] : []),
	].join("\n");
}

function success(message: string, reviewed?: Lesson): LearningCommandResult {
	if (reviewed?.status === "pending") {
		return { ok: true, message, review: { id: reviewed.id, digest: reviewDigest(reviewed) } };
	}
	return { ok: true, message };
}

function refusal(message: string): LearningCommandResult {
	return { ok: false, message };
}

/** Return only to the private UI. The session owns direct, idle admission and reflection. */
export function runLearningCommand(text: string, host: LearningCommandHost): LearningCommandResult {
	const command = parse(text);
	if (!command) return refusal(syntax);
	const { action } = command;
	const { store } = host;
	let failure = storage;
	try {
		if (!host.current()) return refusal(stale);
		if (action === "help") return success(help);
		if (action === "status") {
			const project = store.read();
			const trusted = host.authorized() && store.trusted();
			return success(
				[
					`Saved session: ${host.saved}; trusted: ${trusted}`,
					...(trusted ? [] : [trustHint]),
					`captureLessons: ${!!host.captureLessons}; recallLessons: ${!!host.recallLessons}`,
					`Checkout grant: ${project.granted}; disclosure binding stored: ${!!project.disclosure}`,
					"Review with /learning list. Withdraw with /learning silence or /learning revoke.",
				].join("\n"),
			);
		}
		if (action === "list") {
			// Each validated scope has at most 128 entries. Keep prose in the individual review.
			const lines = ["/learning show ID for observation, change, uncertainty and timestamps."];
			for (const global of [false, true]) {
				const { lessons } = store.read(global);
				lines.push(`${global ? "Global" : "Project"} (${lessons.length})`, ...lessons.map(summary));
			}
			return success(lines.join("\n"));
		}
		const global = "id" in command && command.id.startsWith("g-");
		if (action === "show") {
			const lesson = store.read(global).lessons.find((item) => item.id === command.id);
			return lesson ? success(show(lesson), lesson) : refusal("Lesson not found. Check /learning list.");
		}
		if (!host.saved) return refusal("Use a saved session to change local learning data.");
		const withdrawal = ["revoke", "silence", "reject", "retire", "forget"].includes(action);
		if (!withdrawal && !(action === "disclose" ? host.recallLessons : host.captureLessons)) {
			return refusal(`Enable ${action === "disclose" ? "recallLessons" : "captureLessons"} and reload first.`);
		}
		const current = () => {
			if (host.saved && host.current() && (withdrawal || host.authorized())) return true;
			failure = "Session or authorization changed. Check /learning status before retrying.";
			return false;
		};
		if (!withdrawal && (!host.authorized() || !store.trusted())) {
			return refusal(`Saved project trust and current checkout authorization are required. ${trustHint}`);
		}
		if (action === "revoke" || action === "silence") {
			store.withdraw(action, current);
			return success(action === "revoke" ? "Checkout grant and disclosure withdrawn." : "Disclosure withdrawn.");
		}
		if (global && (action === "reject" || action === "retire" || action === "forget")) {
			if (!store.withdraw({ action, id: command.id }, current)) return refusal(transitionHint);
			if (action === "forget") return success("Lesson forgotten.");
			return success(`${action === "reject" ? "rejected" : "retired"}. Review: /learning show ${command.id}`);
		}
		if (action === "disclose" && !host.disclosure) {
			if (!store.read().granted) return refusal("This checkout needs /learning grant first.");
			return refusal("Enable context and select a supported destination with a verified account before disclosure.");
		}
		if ("input" in command && command.input.split("|")[1]?.trim() === "@last") {
			if (global || action === "promote" || action === "reinforce" || !host.last) {
				return refusal("Use a plain observation or provide a matched project recheck for @last.");
			}
		}

		let changedId: string | undefined;
		let capture = "";
		const updated = store.update(
			global || action === "promote",
			(doc, project) => {
				if (!withdrawal && action !== "grant" && !project.granted) {
					failure = "This checkout needs /learning grant first.";
					throw new Error(failure);
				}
				if (
					"input" in command &&
					command.input.split("|")[1]?.trim() === "@last" &&
					host.lastGrant !== undefined &&
					project.grantId !== host.lastGrant
				) {
					failure = "Checkout consent changed. Supply a new observation.";
					throw new Error(failure);
				}
				const now = Date.now();
				let next: LessonDocument;
				switch (action) {
					case "grant":
						return { ...doc, granted: true };
					case "disclose":
						if (
							!host.disclosure ||
							project.grantId !== host.disclosure.grant ||
							project.consentRevision !== host.disclosure.consentRevision ||
							project.disclosure?.salt !== host.disclosure.previous
						) {
							failure = "Checkout consent changed. Retry /learning disclose.";
							throw new Error(failure);
						}
						return { ...doc, disclosure: host.disclosure.binding };
					case "capture":
						failure = notes;
						next = captureLesson(doc, command.input, now, host.last);
						capture = next.lessons.length > doc.lessons.length ? "Created lesson: " : "Merged evidence: ";
						break;
					case "correct":
						failure = `Check /learning list and use project-independent wording for global advice. ${notes}`;
						next = correctLesson(doc, command.id, command.input, now, host.last);
						break;
					case "reinforce":
						failure = "Choose active advice from /learning list and supply a distinct sanitized observation.";
						next = reinforceLesson(doc, command.id, command.input, now);
						break;
					case "promote":
						failure =
							"Choose current approved project advice and supply fresh sanitized project-independent fields.";
						next = promoteLesson(project, doc, command.id, command.input, now);
						break;
					case "accept":
					case "reject":
					case "retire":
					case "forget":
						if (action === "accept") {
							const pending = doc.lessons.find((item) => item.id === command.id);
							if (pending?.status !== "pending" || host.reviews?.get(command.id) !== reviewDigest(pending)) {
								failure = `Please review the current lesson with /learning show ${command.id} first.`;
								throw new Error(failure);
							}
						}
						failure = transitionHint;
						next = transitionLesson(doc, command.id, action, now);
						break;
					default:
						throw new Error(syntax);
				}
				if (next === doc) {
					failure = "Duplicate or suppressed evidence. Review /learning list before retrying.";
					throw new Error(failure);
				}
				changedId = next.lessons.find((lesson, index) => lesson !== doc.lessons[index])?.id;
				failure = storage;
				return next;
			},
			current,
		);
		switch (action) {
			case "grant":
				return success("Checkout granted. Sharing requires separate /learning disclose consent.");
			case "disclose":
				return success(
					`Disclosure bound to ${host.disclosure?.label} and verified account. Withdraw with /learning silence.`,
				);
			case "forget":
				return success("Lesson forgotten.");
			default: {
				const lesson = updated.lessons.find((item) => item.id === changedId);
				if (!lesson) return refusal(storage);
				// Only newly supplied owner wording: merges retain older evidence and @last uses host facts.
				const supplied =
					(action === "capture" || action === "correct" || action === "promote") &&
					lesson.currentFrom === lesson.evidence.length - 1 &&
					lesson.evidence[lesson.currentFrom].kind === "owner";
				return success(
					`${capture}${lesson.status}. Review: /learning show ${lesson.id}`,
					supplied ? lesson : undefined,
				);
			}
		}
	} catch {
		return refusal(failure);
	}
}
