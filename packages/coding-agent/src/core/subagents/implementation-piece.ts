import { StringDecoder } from "node:string_decoder";

export type ImplementationPieceStatus = "completed" | "needs-decomposition" | "blocked";

export const IMPLEMENTATION_CONFIDENCE_THRESHOLD = 80;

export interface ParsedImplementationPieceReport {
	readonly clarificationsNeeded?: string | undefined;
	readonly confidence: number;
	readonly lowConfidenceReason?: string | undefined;
	readonly status: ImplementationPieceStatus;
}

export type ImplementationPieceReportParseFailureKind = "format" | "semantic";

export type ImplementationPieceReportParseFailureCode =
	| "empty-report"
	| "status-heading-missing"
	| "status-heading-duplicate"
	| "status-not-first"
	| "status-heading-format"
	| "status-value-invalid"
	| "status-extra-content"
	| "confidence-heading-missing"
	| "confidence-heading-duplicate"
	| "confidence-not-after-status"
	| "confidence-heading-format"
	| "confidence-value-format"
	| "completed-below-threshold"
	| "completed-has-low-confidence-sections"
	| "low-confidence-reason-missing"
	| "low-confidence-reason-duplicate"
	| "low-confidence-reason-heading-format"
	| "low-confidence-reason-empty"
	| "low-confidence-reason-not-substantive"
	| "clarifications-missing"
	| "clarifications-duplicate"
	| "clarifications-heading-format"
	| "clarifications-empty"
	| "clarifications-not-substantive";

export interface ImplementationPieceReportParseFailure {
	readonly code: ImplementationPieceReportParseFailureCode;
	readonly kind: ImplementationPieceReportParseFailureKind;
	readonly message: string;
	readonly ok: false;
}

export type ImplementationPieceReportParseResult =
	| { readonly ok: true; readonly report: ParsedImplementationPieceReport }
	| ImplementationPieceReportParseFailure;

export interface ImplementationConfidenceCheckpoint {
	readonly phase: string;
	readonly score: number;
}

export type ImplementationConfidenceErrorCode =
	| "confidence-checkpoint-missing"
	| "confidence-marker-malformed"
	| "confidence-history-replaced"
	| "confidence-history-unreadable"
	| "confidence-owner-replayed"
	| "confidence-owner-conflict"
	| "confidence-checkpoint-duplicate"
	| "confidence-checkpoint-sequence-invalid"
	| "confidence-continued-after-low"
	| "confidence-report-missing"
	| "confidence-piece-status-missing"
	| "confidence-minimum-mismatch"
	| "confidence-below-threshold";

export interface ImplementationConfidenceFailure {
	readonly code: ImplementationConfidenceErrorCode;
	readonly message: string;
	readonly ok: false;
}

export type ImplementationConfidenceParseResult =
	| {
			readonly checkpoints: readonly ImplementationConfidenceCheckpoint[];
			readonly ok: true;
			readonly ownerCorrected?: true;
	  }
	| ImplementationConfidenceFailure;

export interface ImplementationConfidenceEvaluation {
	readonly confidenceCheckpointCount: number;
	readonly confidenceError?: string | undefined;
	readonly confidenceErrorCode?: ImplementationConfidenceErrorCode | undefined;
	readonly confidenceEvidenceValid: boolean;
	readonly confidenceGatePassed: boolean;
	readonly minimumObservedConfidence?: number | undefined;
}

export interface ImplementationHandoffState {
	readonly confidenceEvidenceValid: boolean;
	readonly confidenceGatePassed: boolean;
	readonly documentUnchanged: boolean;
	readonly executionStatus: string;
	readonly ledgerUpdated: boolean;
	readonly pieceStatus?: ImplementationPieceStatus | undefined;
}

export interface NormalizedImplementationPiece {
	readonly acceptanceCriteria: readonly string[];
	readonly focusedValidation: readonly string[];
	readonly task: string;
}

function normalizeRequiredList(value: readonly string[], label: string, minimumItemLength: number): readonly string[] {
	const normalized = value.map((item) => item.trim());
	if (normalized.some((item) => item.length < minimumItemLength)) {
		throw new Error(
			`implementation piece ${label} must each contain at least ${minimumItemLength} non-whitespace characters`,
		);
	}
	return normalized;
}

function normalizeLevelTwoHeading(line: string): string | undefined {
	const trimmed = line.trim();
	if (!/^##[ \t]+/.test(trimmed)) return undefined;
	return trimmed
		.slice(2)
		.trim()
		.replace(/[ \t]+#+$/, "")
		.trim()
		.replace(/[ \t]+/g, " ")
		.toLowerCase();
}

function isReservedHeading(line: string, headingName: string): boolean {
	return normalizeLevelTwoHeading(line) === headingName.toLowerCase();
}

function parseFailure(
	kind: ImplementationPieceReportParseFailureKind,
	code: ImplementationPieceReportParseFailureCode,
	message: string,
): ImplementationPieceReportParseFailure {
	return { code, kind, message, ok: false };
}

function reportLines(markdown: string): string[] {
	return markdown.replaceAll("\r\n", "\n").split("\n");
}

function headingIndices(lines: readonly string[], headingName: string): number[] {
	const indices: number[] = [];
	for (let index = 0; index < lines.length; index += 1) {
		if (isReservedHeading(lines[index] ?? "", headingName)) indices.push(index);
	}
	return indices;
}

function skipBlankLines(lines: readonly string[], index: number): number {
	while (index < lines.length && !lines[index]?.trim()) index += 1;
	return index;
}

interface ParsedStatusStage {
	readonly lines: readonly string[];
	readonly status: ImplementationPieceStatus;
	readonly nextContent: number;
}

interface ParsedConfidenceStage extends ParsedStatusStage {
	readonly confidence: number;
}

type StageResult<T> = { readonly ok: true; readonly value: T } | ImplementationPieceReportParseFailure;

function parseStatusStage(markdown: string): StageResult<ParsedStatusStage> {
	const lines = reportLines(markdown);
	const indices = headingIndices(lines, "Status");
	if (indices.length === 0) {
		return parseFailure("format", "status-heading-missing", "Report must contain exactly one `## Status` heading.");
	}
	if (indices.length > 1) {
		return parseFailure("format", "status-heading-duplicate", "Report contains more than one Status heading.");
	}
	const statusHeading = indices[0]!;
	if (statusHeading !== 0) {
		return parseFailure("format", "status-not-first", "`## Status` must be the first line of the report.");
	}
	if (lines[statusHeading]?.trim() !== "## Status") {
		return parseFailure("format", "status-heading-format", "Status heading must be exactly `## Status`.");
	}
	const statusIndex = skipBlankLines(lines, statusHeading + 1);
	const status = lines[statusIndex]?.trim();
	if (status !== "completed" && status !== "needs-decomposition" && status !== "blocked") {
		return parseFailure(
			"format",
			"status-value-invalid",
			"Status must be exactly `completed`, `needs-decomposition`, or `blocked` on the first nonblank line after its heading.",
		);
	}
	const nextContent = skipBlankLines(lines, statusIndex + 1);
	if (nextContent < lines.length && normalizeLevelTwoHeading(lines[nextContent] ?? "") === undefined) {
		return parseFailure(
			"format",
			"status-extra-content",
			"Status value must be followed by a level-two section heading.",
		);
	}
	return { ok: true, value: { lines, status, nextContent } };
}

function parseConfidenceStage(markdown: string): StageResult<ParsedConfidenceStage> {
	const statusResult = parseStatusStage(markdown);
	if (!statusResult.ok) return statusResult;
	const { lines, nextContent } = statusResult.value;
	const indices = headingIndices(lines, "Confidence");
	if (indices.length === 0) {
		return parseFailure(
			"format",
			"confidence-heading-missing",
			"Report must contain exactly one `## Confidence` heading.",
		);
	}
	if (indices.length > 1) {
		return parseFailure(
			"format",
			"confidence-heading-duplicate",
			"Report contains more than one Confidence heading.",
		);
	}
	const confidenceHeading = indices[0]!;
	if (confidenceHeading !== nextContent) {
		return parseFailure(
			"format",
			"confidence-not-after-status",
			"`## Confidence` must immediately follow the Status block.",
		);
	}
	if (lines[confidenceHeading]?.trim() !== "## Confidence") {
		return parseFailure("format", "confidence-heading-format", "Confidence heading must be exactly `## Confidence`.");
	}
	const confidenceIndex = skipBlankLines(lines, confidenceHeading + 1);
	const match = /^(0|[1-9]\d?|100)%?$/.exec(lines[confidenceIndex]?.trim() ?? "");
	for (let i = confidenceIndex + 1; i < lines.length; i++) {
		const line = lines[i]!;
		if (normalizeLevelTwoHeading(line)) break;
		if (/^[+-]?\d+(?:\.\d+)?\s*(?:$|%|percent\b)/i.test(line.trim())) {
			return parseFailure("format", "confidence-value-format", "Confidence must contain only one score.");
		}
	}
	if (!match) {
		return parseFailure(
			"format",
			"confidence-value-format",
			"Confidence must be one integer percentage from `0` through `100`, optionally followed by `%`.",
		);
	}
	return { ok: true, value: { ...statusResult.value, confidence: Number(match[1]) } };
}

function isSubstantiveClarification(value: string): boolean {
	const placeholder =
		/^(?:(?:n a|na|none|no clarifications? (?:is |are )?(?:needed|required))(?: at this time| for now)?|not applicable|nothing(?: to clarify)?|placeholder|tbd|to be determined|unknown)$/;
	return value
		.normalize("NFKC")
		.toLowerCase()
		.replace(/^[ \t]*(?:[-+*]|\d+[.)])[ \t]+(?:\[[ x]\][ \t]+)?/gm, "")
		.split(/\n|[.!?;][ \t]+/)
		.some((part) => {
			const normalized = part.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
			return normalized !== "" && !placeholder.test(normalized);
		});
}

function isSubstantiveLowConfidenceReason(value: string): boolean {
	if (value.length < 12) return false;
	const normalized = value
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim();
	if (normalized.split(/\s+/).filter(Boolean).length < 3) return false;
	if (/^(?:n a|none|not applicable|nothing|placeholder|tbd)(?:\b|$)/.test(normalized)) return false;
	if (/^(?:no reason|reason (?:is )?unknown|unknown reason)(?:\b|$)/.test(normalized)) return false;
	return true;
}

function parseRequiredReportSection(options: {
	readonly emptyCode: ImplementationPieceReportParseFailureCode;
	readonly heading: string;
	readonly headingFormatCode: ImplementationPieceReportParseFailureCode;
	readonly lines: readonly string[];
	readonly missingCode: ImplementationPieceReportParseFailureCode;
	readonly duplicateCode: ImplementationPieceReportParseFailureCode;
}): StageResult<string> {
	const headingName = options.heading.replace(/^##[ \t]+/, "");
	const indices = headingIndices(options.lines, headingName);
	if (indices.length === 0) {
		return parseFailure("semantic", options.missingCode, `Low-confidence report must include ${options.heading}.`);
	}
	if (indices.length > 1) {
		return parseFailure("format", options.duplicateCode, `Report contains more than one ${options.heading} heading.`);
	}
	const headingIndex = indices[0]!;
	if (options.lines[headingIndex]?.trim() !== options.heading) {
		return parseFailure("format", options.headingFormatCode, `Heading must be exactly ${options.heading}.`);
	}
	const bodyStart = headingIndex + 1;
	let bodyEnd = bodyStart;
	while (bodyEnd < options.lines.length && normalizeLevelTwoHeading(options.lines[bodyEnd] ?? "") === undefined)
		bodyEnd += 1;
	const body = options.lines.slice(bodyStart, bodyEnd).join("\n").trim();
	if (!body) {
		return parseFailure("semantic", options.emptyCode, `${options.heading} must contain substantive text.`);
	}
	return { ok: true, value: body };
}

export function requiresImplementationUserApproval(markdown: string): boolean {
	return reportLines(markdown).some((line) => isReservedHeading(line, "User approval required"));
}

export function diagnoseImplementationPieceReport(markdown: string): ImplementationPieceReportParseResult {
	if (!markdown.trim()) return parseFailure("format", "empty-report", "Implementation report is empty.");
	const confidenceResult = parseConfidenceStage(markdown);
	if (!confidenceResult.ok) return confidenceResult;
	const { confidence, lines, status } = confidenceResult.value;
	if (confidence >= IMPLEMENTATION_CONFIDENCE_THRESHOLD) {
		if (
			status === "completed" &&
			lines.some(
				(line) =>
					isReservedHeading(line, "Low-confidence reason") || isReservedHeading(line, "Clarifications needed"),
			)
		) {
			return parseFailure(
				"semantic",
				"completed-has-low-confidence-sections",
				"A completed report at or above the confidence threshold must not include reserved low-confidence sections.",
			);
		}
		return { ok: true, report: { confidence, status } };
	}
	if (status === "completed") {
		return parseFailure(
			"semantic",
			"completed-below-threshold",
			`A completed report must have confidence of at least ${IMPLEMENTATION_CONFIDENCE_THRESHOLD}%.`,
		);
	}

	const reasonResult = parseRequiredReportSection({
		duplicateCode: "low-confidence-reason-duplicate",
		emptyCode: "low-confidence-reason-empty",
		heading: "## Low-confidence reason",
		headingFormatCode: "low-confidence-reason-heading-format",
		lines,
		missingCode: "low-confidence-reason-missing",
	});
	if (!reasonResult.ok) return reasonResult;
	if (!isSubstantiveLowConfidenceReason(reasonResult.value)) {
		return parseFailure(
			"semantic",
			"low-confidence-reason-not-substantive",
			"Low-confidence reason must contain specific, substantive evidence rather than boilerplate.",
		);
	}

	const clarificationResult = parseRequiredReportSection({
		duplicateCode: "clarifications-duplicate",
		emptyCode: "clarifications-empty",
		heading: "## Clarifications needed",
		headingFormatCode: "clarifications-heading-format",
		lines,
		missingCode: "clarifications-missing",
	});
	if (!clarificationResult.ok) return clarificationResult;
	if (!isSubstantiveClarification(clarificationResult.value)) {
		return parseFailure(
			"semantic",
			"clarifications-not-substantive",
			"Clarifications needed must contain substantive text rather than only placeholders or punctuation.",
		);
	}
	return {
		ok: true,
		report: {
			clarificationsNeeded: clarificationResult.value,
			confidence,
			lowConfidenceReason: reasonResult.value,
			status,
		},
	};
}

/** A format diagnostic is only the first error. Never use a repaired report for acceptance. */
export function canReviewImplementationReportFormat(markdown: string): boolean {
	const headings = ["Status", "Confidence", "Low-confidence reason", "Clarifications needed"];
	const lines = reportLines(markdown.trim());
	const normalized = lines.map((line) => {
		const name = headings.find((heading) => isReservedHeading(line, heading));
		return name ? `## ${name}` : line;
	});
	const text = normalized.join("\n");
	const parsed = diagnoseImplementationPieceReport(text);
	if (parsed.ok) return parsed.report.status !== "needs-decomposition";
	// Missing fields can request fresh evidence, not supply it. Don't guess between scores or statuses.
	if (parsed.code !== "status-heading-missing" && parsed.code !== "confidence-heading-missing") return false;
	if (parsed.code === "status-heading-missing" && /\b(?:status|completed|blocked)\b/i.test(text)) return false;
	if (parsed.code === "confidence-heading-missing") {
		const status = parseStatusStage(text);
		if (!status.ok || status.value.status === "needs-decomposition") return false;
	}
	return !normalized.some((line) =>
		/^\d+%?$|\d\s*%|\b(?:confidence|clarifications needed|needs-decomposition)\b/i.test(line.trim()),
	);
}

function confidenceFailure(code: ImplementationConfidenceErrorCode, message: string): ImplementationConfidenceFailure {
	return { code, message, ok: false };
}

function diagnoseConfidenceCheckpointSequence(
	checkpoints: readonly ImplementationConfidenceCheckpoint[],
): ImplementationConfidenceParseResult {
	if (checkpoints.length < 2) {
		return confidenceFailure(
			"confidence-checkpoint-missing",
			"Current-run confidence evidence must include at least an initial and final checkpoint.",
		);
	}
	const seenPhases = new Set<string>();
	for (const checkpoint of checkpoints) {
		if (seenPhases.has(checkpoint.phase)) {
			return confidenceFailure(
				"confidence-checkpoint-duplicate",
				"Current-run confidence evidence contains a duplicate checkpoint phase.",
			);
		}
		seenPhases.add(checkpoint.phase);
	}
	if (checkpoints[0]?.phase !== "initial" || checkpoints[checkpoints.length - 1]?.phase !== "final") {
		return confidenceFailure(
			"confidence-checkpoint-sequence-invalid",
			"Current-run confidence checkpoints must start with initial and end with final, in ledger order.",
		);
	}
	for (let index = 1; index < checkpoints.length - 1; index += 1) {
		if (checkpoints[index]?.phase !== `milestone-${index}`) {
			return confidenceFailure(
				"confidence-checkpoint-sequence-invalid",
				"Current-run confidence checkpoints must use sequential milestone-N phases between initial and final.",
			);
		}
	}
	const firstLowIndex = checkpoints.findIndex((checkpoint) => checkpoint.score < IMPLEMENTATION_CONFIDENCE_THRESHOLD);
	const finalIndex = checkpoints.length - 1;
	if (firstLowIndex >= 0 && firstLowIndex < finalIndex) {
		if (firstLowIndex !== finalIndex - 1) {
			return confidenceFailure(
				"confidence-continued-after-low",
				"Current-run confidence evidence contains continued work after a low-confidence checkpoint; the final stop checkpoint is invalidated by an intervening marker.",
			);
		}
		if (checkpoints[finalIndex]!.score > checkpoints[firstLowIndex]!.score) {
			return confidenceFailure(
				"confidence-continued-after-low",
				"Confidence increased in the final checkpoint after a low-confidence checkpoint; work must stop at the first low score.",
			);
		}
	}
	return { checkpoints, ok: true };
}

const confidenceMarker =
	/^<!-- implementationsubagent-confidence:(?:([\w.-]{0,128}):)?(initial|final|milestone-[1-9]\d*):(0|[1-9]\d?|100)% -->$/;
const confidenceOwnerCandidate = /^<!--\s*implementationsubagent-confidence[^\w.-]+([\w.-]+)/i;

function malformedConfidenceMarker(line: number): ImplementationConfidenceFailure {
	return confidenceFailure(
		"confidence-marker-malformed",
		`Malformed current-run confidence marker on ledger line ${line}. Use one exact standalone marker per checkpoint.`,
	);
}

export function diagnoseImplementationConfidenceCheckpoints(
	ledger: string,
	runId: string,
): ImplementationConfidenceParseResult {
	if (!/^[A-Za-z0-9._-]{1,128}$/.test(runId)) {
		return confidenceFailure(
			"confidence-checkpoint-missing",
			"Current-run confidence evidence cannot be checked because the supplied run ID is invalid.",
		);
	}
	const checkpoints: ImplementationConfidenceCheckpoint[] = [];
	// Identify the reserved comment and its complete ID before enforcing exact syntax.
	// A heading containing the ID is not evidence, and a malformed low score must not disappear.
	for (const [index, rawLine] of reportLines(ledger).entries()) {
		const marker = rawLine.trim();
		const candidate = confidenceOwnerCandidate.exec(marker);
		if (candidate?.[1]?.toLowerCase() !== runId.toLowerCase()) continue;
		const match = confidenceMarker.exec(marker);
		if (!match || match[1] !== runId) return malformedConfidenceMarker(index + 1);
		checkpoints.push({ phase: match[2]!, score: Number(match[3]) });
	}
	if (checkpoints.length === 0) {
		return confidenceFailure(
			"confidence-checkpoint-missing",
			"Ledger has no standalone confidence markers for the current run; headings, prose, and other runs do not count.",
		);
	}
	return diagnoseConfidenceCheckpointSequence(checkpoints);
}

const reservedName = "implementationsubagent-confidence";
const ownerSeparatorOffset = "<!--".length + reservedName.length;
// Enough for every owner and practical milestone number. Never accept a truncated marker.
const markerLimit = 512;

/** Keep a bounded exact prefix plus just the characters needed to recognize damaged comments. */
function scanConfidenceLines(history: boolean, visit: (marker: string, candidate: string, line: number) => void) {
	const decoder = new StringDecoder("utf8");
	let line = 1;
	let length = 0;
	let trimmedLength = 0;
	let raw = "";
	let candidate = "";

	function endLine() {
		if (trimmedLength) visit(trimmedLength > markerLimit ? `${raw}…` : raw.trimEnd(), candidate, line);
		line++;
		length = trimmedLength = 0;
		raw = candidate = "";
	}

	function scan(text: string) {
		for (const ch of text) {
			if (ch === "\n") {
				endLine();
				continue;
			}
			const space = /\s/.test(ch);
			if (!length && space) continue;
			if (++length <= markerLimit) raw += ch;
			if (!space) trimmedLength = length;
			if (history) {
				// Collapse only the two unbounded runs in confidenceOwnerCandidate: whitespace
				// after the opener and non-ID separators between the name and owner.
				if (candidate.length >= markerLimit || (candidate === "<!--" && space)) continue;
				// Collapse separators to one ASCII character, including two-unit Unicode code points.
				if (
					candidate.length >= ownerSeparatorOffset &&
					candidate.length <= ownerSeparatorOffset + 1 &&
					!/[\w.-]/.test(ch)
				) {
					if (candidate.length === ownerSeparatorOffset) candidate += ":";
					continue;
				}
				candidate += ch;
			} else if (!space && candidate.length < 3 + reservedName.length) {
				// A wrapped reserved name ignores whitespace and extra opening hyphens.
				if (ch === "-" && (candidate === "<!-" || candidate === "-")) continue;
				candidate += ch;
			}
		}
	}

	return {
		write(bytes: Buffer) {
			for (let i = 0; i < bytes.length; i += 65536) scan(decoder.write(bytes.subarray(i, i + 65536)));
		},
		finish() {
			scan(decoder.end());
			const tail = { lineCount: line, tailHasContent: trimmedLength > 0 };
			endLine();
			return tail;
		},
	};
}

export interface ConfidenceHistory {
	readonly lineCount: number;
	readonly tailHasContent: boolean;
	readonly owners: ReadonlySet<string>;
}

/** Keep only possible owner comments across chunks, not arbitrary long prose lines. */
export function createConfidenceHistoryScanner() {
	const owners = new Set<string>();
	const scanner = scanConfidenceLines(true, (marker, candidate) => {
		const match = confidenceMarker.exec(marker);
		const prior = match ? match[1] : confidenceOwnerCandidate.exec(candidate)?.[1];
		if (prior && prior.length <= 128) owners.add(Buffer.from(prior).toString().toLowerCase());
	});

	return {
		write: scanner.write,
		finish(): ConfidenceHistory {
			return { ...scanner.finish(), owners };
		},
	};
}

export function diagnoseImplementationConfidenceDelta(
	before: Buffer | undefined,
	after: Buffer | undefined,
): ImplementationConfidenceParseResult {
	const scanner = createConfidenceHistoryScanner();
	if (before) scanner.write(before);
	if (before && !after?.subarray(0, before.length).equals(before)) return confidenceHistoryReplaced();
	const append = createConfidenceAppendScanner(scanner.finish());
	if (after) append.write(after.subarray(before?.length ?? 0));
	return append.finish();
}

export function confidenceHistoryReplaced() {
	return confidenceFailure(
		"confidence-history-replaced",
		"Ledger history changed or disappeared. Preserve the original bytes and append new checkpoints only.",
	);
}

/** Only the leased worker's append owns the evidence, decoded independently of the old EOF. */
export function createConfidenceAppendScanner(before: ConfidenceHistory | undefined) {
	const checkpoints: ImplementationConfidenceCheckpoint[] = [];
	let owner: string | undefined;
	let failure: ImplementationConfidenceFailure | undefined;
	let wrapped = "";
	let start = 0;
	const scanner = scanConfidenceLines(false, (marker, candidate, index) => {
		if (failure || (index === 1 && before?.tailHasContent)) return;
		const line = (before?.lineCount ?? 1) + index - 1;
		if (candidate.startsWith("<!-")) {
			// The opener itself must be contiguous, even on an oversized line.
			if (!marker.startsWith("<!-")) {
				start = 0;
				return;
			}
			start = line;
			wrapped = candidate.slice(3).toLowerCase();
		} else if (start) {
			// Opening hyphens may continue on the next line before the reserved name starts.
			wrapped += (!wrapped && candidate.startsWith("-") ? candidate.slice(1) : candidate).toLowerCase();
		} else return;
		if (!wrapped.startsWith(reservedName)) {
			if (!reservedName.startsWith(wrapped)) start = 0;
			return;
		}
		const match = start === line && confidenceMarker.exec(marker);
		if (!match) {
			failure = malformedConfidenceMarker(start);
			return;
		}
		start = 0;
		const label = match[1] ?? "";
		if (owner !== undefined && owner !== label) {
			failure = confidenceFailure(
				"confidence-owner-conflict",
				`Conflicting confidence marker owners on ledger line ${line}. Use current consistently for all new checkpoints.`,
			);
			return;
		}
		owner = label;
		checkpoints.push({ phase: match[2]!, score: Number(match[3]) });
	});
	return {
		write: scanner.write,
		finish(): ImplementationConfidenceParseResult {
			scanner.finish();
			if (failure) return failure;
			if (owner && owner !== "current" && before?.owners.has(owner.toLowerCase())) {
				return confidenceFailure(
					"confidence-owner-replayed",
					"New confidence markers reuse an earlier explicit ID. Append checkpoints with current instead.",
				);
			}
			const evidence = diagnoseConfidenceCheckpointSequence(checkpoints);
			return evidence.ok && owner !== "current" ? { ...evidence, ownerCorrected: true } : evidence;
		},
	};
}

export function evaluateImplementationConfidence(
	reportConfidence: number | undefined,
	evidence: ImplementationConfidenceParseResult,
	pieceStatus: ImplementationPieceStatus | undefined,
): ImplementationConfidenceEvaluation {
	const valid = evidence.ok ? evidence.checkpoints : undefined;
	const confidenceCheckpointCount = valid?.length ?? 0;
	const minimumObservedConfidence = valid?.reduce((minimum, { score }) => Math.min(minimum, score), 100);
	let confidenceError = evidence.ok ? undefined : evidence;
	if (!confidenceError && reportConfidence === undefined) {
		confidenceError = confidenceFailure(
			"confidence-report-missing",
			"Implementation report has no valid confidence value to compare with the ledger minimum.",
		);
	}
	if (!confidenceError && pieceStatus === undefined) {
		confidenceError = confidenceFailure(
			"confidence-piece-status-missing",
			"Implementation report has no valid piece status for confidence evidence verification.",
		);
	}
	if (!confidenceError && reportConfidence !== minimumObservedConfidence) {
		confidenceError = confidenceFailure(
			"confidence-minimum-mismatch",
			`Report confidence ${reportConfidence}% does not match the minimum current-run ledger confidence ${minimumObservedConfidence}%.`,
		);
	}
	const confidenceEvidenceValid = confidenceError === undefined;
	if (
		confidenceEvidenceValid &&
		minimumObservedConfidence !== undefined &&
		minimumObservedConfidence < IMPLEMENTATION_CONFIDENCE_THRESHOLD
	) {
		confidenceError = confidenceFailure(
			"confidence-below-threshold",
			`Minimum current-run confidence ${minimumObservedConfidence}% is below the required ${IMPLEMENTATION_CONFIDENCE_THRESHOLD}% threshold; the piece must stop.`,
		);
	}
	return {
		confidenceCheckpointCount,
		confidenceEvidenceValid,
		confidenceGatePassed:
			confidenceEvidenceValid && (minimumObservedConfidence ?? -1) >= IMPLEMENTATION_CONFIDENCE_THRESHOLD,
		...(minimumObservedConfidence === undefined ? {} : { minimumObservedConfidence }),
		...(confidenceError
			? { confidenceError: confidenceError.message, confidenceErrorCode: confidenceError.code }
			: {}),
	};
}

export function isImplementationHandoffAccepted(state: ImplementationHandoffState): boolean {
	return (
		state.executionStatus === "completed" &&
		state.pieceStatus === "completed" &&
		state.confidenceEvidenceValid &&
		state.confidenceGatePassed &&
		state.documentUnchanged &&
		state.ledgerUpdated
	);
}

export function normalizeImplementationPiece(
	task: string,
	acceptanceCriteria: readonly string[],
	focusedValidation: readonly string[],
): NormalizedImplementationPiece {
	const normalizedTask = task.trim();
	if (normalizedTask.length < 12) {
		throw new Error("implementation task must contain at least 12 non-whitespace characters");
	}
	return {
		task: normalizedTask,
		acceptanceCriteria: normalizeRequiredList(acceptanceCriteria, "acceptance criterion", 12),
		focusedValidation: normalizeRequiredList(focusedValidation, "focused validation step", 8),
	};
}
