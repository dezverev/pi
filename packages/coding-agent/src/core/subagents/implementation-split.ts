import type { LedgerTraceFailure } from "./activity.ts";

export type SplitFailure =
	`split_${LedgerTraceFailure | "approval_required" | "design_changed" | "ledger_invalid" | "invalid_evidence" | "missing_coverage" | "report_lost" | "worker_incomplete"}`;
export type SplitReason = "clean_decomposition" | SplitFailure;

const splitFailures: Record<SplitFailure, string> = {
	split_approval_required: "This split explicitly requires a user decision.",
	split_design_changed: "The design changed or could not be verified.",
	split_ledger_invalid: "The cumulative ledger was unreadable, replaced or not updated.",
	split_invalid_evidence: "Confidence evidence was invalid.",
	split_missing_coverage: "Native ledger-only coverage was unavailable.",
	split_unverified_tool: "A tool was not verified as a permitted native tool.",
	split_shell: "A shell command prevents ledger-only verification.",
	split_non_ledger_mutation: "A mutation targeted a file other than the ledger.",
	split_missing_proof: "A mutation lacked unique native destination proof.",
	split_failed_call: "A tool call failed.",
	split_missing_scout_verification: "A scout could not be verified as read-only.",
	split_incomplete_events: "Tool lifecycle events were incomplete or inconsistent.",
	split_missing_ledger_mutation: "No native ledger mutation was observed.",
	split_external_startup: "External startup or extensions prevented full trace coverage.",
	split_report_lost: "The worker report was lost.",
	split_worker_incomplete: "The implementation worker or its descendants did not verifiably finish.",
};

export function isSplitFailure(reason?: string): reason is SplitFailure {
	return !!reason && Object.hasOwn(splitFailures, reason);
}

export function splitGuidance(reason: SplitReason, reviewed = false): string {
	if (reason === "clean_decomposition") {
		const action = reviewed
			? "A smaller piece still requires reviewed retry targeting this task with the intact report in context."
			: "Under existing authority, submit a smaller piece separately in this run without retry metadata.";
		return `Clean scope split, not accepted work. Narrowing this assignment is not advancing past it. Inspect the report, diff and ledger; do not replay the assignment. ${action}`;
	}
	const guidance = `${splitFailures[reason]} No reviewed retry or evidence-only follow-up is available for this split. Inspect and preserve the diff and ledger.`;
	if (reason === "split_approval_required") return `${guidance} Ask the user for approval in a fresh user prompt.`;
	if (reason === "split_report_lost") return `${guidance} Inspect workspace artifacts before a fresh user prompt.`;
	return `${guidance} Do not replay the assignment. Resolve the failed check under existing authority, then submit a corrected piece in this run and omit retry metadata.`;
}
