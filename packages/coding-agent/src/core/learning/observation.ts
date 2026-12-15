import { createHmac, randomBytes, randomUUID } from "node:crypto";

export type LearningOutcome = "success" | "failure" | "timeout" | "unknown";
export type LearningOperation = { tool: "bash"; command: string } | { tool: "edit" | "write" };

type Category = "check" | "test";
interface Observation {
	category: Category | "edit" | "write";
	outcome: LearningOutcome;
}

interface Recheck {
	category: Category;
	keywords: readonly string[];
	observation: string;
	occurrence: string;
}

export interface LearningSummary {
	observations: readonly Observation[];
	omitted: number;
	match?: Recheck;
}

export function renderLearningReflection(summary: LearningSummary & { completed: boolean }): string {
	const chronology = summary.observations.map(({ category, outcome }) => `${category}: ${outcome}`);
	return [
		`Local reflection (${summary.completed ? "completed" : "incomplete"})`,
		`Observed: ${chronology.join(" → ") || "no classified operations"}. Omitted: ${summary.omitted}.`,
		summary.match?.observation ?? "No matched recheck established. Cause unknown.",
		summary.match
			? "Next: review the intervening change and add a regression case for the earlier failure."
			: "Next: verify the intended behavior with a focused check and compare the result.",
	].join("\n");
}

function classify(command: string): Category | undefined {
	switch (command) {
		case "npm run check":
		case "cargo check":
			return "check";
		case "npm test":
		case "npm run test":
		case "cargo test":
			return "test";
		default:
			return undefined;
	}
}

/** One foreground run. Only the native tool adapter supplies operations and outcomes. */
export class LearningObservationRun {
	readonly #key = randomBytes(32);
	readonly #observations: Observation[] = [];
	#omitted = 0;
	#invalid = false;
	#suppressed = false;
	#pending?: symbol;
	#failed?: { digest: string; mutated: boolean };
	#match?: Recheck;

	begin(operation: LearningOperation): (outcome: LearningOutcome) => void {
		if (this.#invalid) return ignore;
		if (this.#suppressed || this.#pending || this.#observations.length >= 32) {
			// No trustworthy serial chronology, even if an earlier retry matched.
			this.#omitted += this.#pending ? 2 : 1;
			this.#suppress();
			return ignore;
		}
		if (operation.tool !== "bash") return this.#start(operation.tool);
		const category = classify(operation.command);
		if (!category) {
			this.#failed = undefined;
			return this.#start(undefined);
		}
		const digest = createHmac("sha256", this.#key).update(operation.command).digest("hex");
		return this.#start(category, { digest, family: operation.command.startsWith("npm ") ? "npm" : "cargo" });
	}

	// Keep the original input out of the completion closure, including for omitted commands.
	#start(
		category: Observation["category"] | undefined,
		check?: { digest: string; family: "npm" | "cargo" },
	): (outcome: LearningOutcome) => void {
		const token = Symbol();
		this.#pending = token;
		return (outcome) => {
			if (this.#pending !== token) return;
			this.#pending = undefined;
			if (!category) {
				this.#omitted++;
				return;
			}
			this.#observations.push({ category, outcome });
			if (category === "edit" || category === "write") {
				if (this.#failed && outcome === "success") this.#failed.mutated = true;
				return;
			}
			if (!check) return;
			const { digest, family } = check;
			if (outcome === "success" && this.#failed?.mutated && this.#failed.digest === digest) {
				this.#match = {
					category,
					keywords: [family, category],
					observation: `A ${category} failed. A file mutation succeeded. The same ${category} then passed. Cause unknown.`,
					occurrence: randomUUID(),
				};
			}
			this.#failed = outcome === "failure" ? { digest, mutated: false } : undefined;
		};
	}

	#suppress(): void {
		this.#suppressed = true;
		this.#pending = undefined;
		this.#failed = undefined;
		this.#match = undefined;
	}

	invalidate(): void {
		this.#invalid = true;
		this.#suppress();
		this.#observations.length = 0;
		this.#omitted = 0;
	}

	summary(): LearningSummary {
		const match = !this.#pending && this.#match;
		return {
			observations: this.#observations.map((entry) => ({ ...entry })),
			omitted: this.#omitted,
			...(match && { match: { ...match, keywords: [...match.keywords] } }),
		};
	}
}

function ignore(): void {}
