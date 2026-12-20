# Implementation handoff and parent recovery progress

## Current piece
Stage 1 only: current-run confidence parsing and diagnostics with focused regression tests.

## Status
completed

## Run progress
- 2026-12-20T19:56:09Z: Read the complete approved implementation document and confirmed the requested derived ledger did not yet exist. Read the four approved stage-1 files and identified the existing report parser, confidence checkpoint parser/evaluator, handoff construction, worker instructions, and focused test suite.
- The scope is bounded to the four assigned files, with an executable focused Vitest command. A credible completion path is to make marker parsing return specific current-run failures, propagate diagnostics into structured and visible handoffs, update standalone examples/check-before-return guidance, and add focused regressions.
- Files changed: this ledger only. No implementation files have been edited yet.
- Confidence rationale: 90%. The design, acceptance criteria, authorized files, existing data flow, and focused validation are clear and available; implementation and regression verification remain pending.

<!-- implementationsubagent-confidence:31c6d82a-eeb8-4046-84f6-f073befb87bd:initial:90% -->

- 2026-12-20T20:01:00Z: Implemented a separate exact-marker diagnostic parser, sequence/duplicate/continued-after-low checks, minimum mismatch and low-threshold diagnostics, and handoff propagation for structured and visible output. Updated worker launch and policy guidance, then added focused cumulative CRLF, wrong-run, malformed, sequence, mismatch, and prompt regressions.
- Files changed for stage 1: `packages/coding-agent/src/core/subagents/implementation-piece.ts`, `implementation.ts`, `implementation-prompt.ts`, and `test/implementation-handoff.test.ts`; plus this ledger.
- Milestone confidence rationale: 90%. The implementation and negative-path tests are in place, with remaining uncertainty limited to executable focused validation and any resulting corrections.

<!-- implementationsubagent-confidence:31c6d82a-eeb8-4046-84f6-f073befb87bd:milestone-1:90% -->

- 2026-12-20T20:01:57Z: The first focused run passed all 64 tests. A required command was initially invoked from the repository root and failed only because the supplied relative Vitest path requires the package directory; rerunning from `packages/coding-agent` passed. A final review tightened malformed-current-run detection to reject missing run separators without treating prefix-sharing foreign IDs as current markers, and added a regression for that boundary.
- Milestone confidence rationale: 92%. The supplied focused suite passed, and the parser review found and closed a malformed-boundary gap; a final rerun is required after that adjustment.

<!-- implementationsubagent-confidence:31c6d82a-eeb8-4046-84f6-f073befb87bd:milestone-2:92% -->

## Validation and outcomes
- `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts`: passed all 65 tests after the final parser and visible-diagnostic changes.
- An initial command invocation from the repository root used the package-relative Vitest path incorrectly and failed with `MODULE_NOT_FOUND`; rerunning exactly from `packages/coding-agent` passed. This was validation setup, not a product failure.
- Static handoff review confirmed `confidenceError` and `confidenceErrorCode` are emitted through structured state and `formatImplementationConfidenceVerification` is used in visible verification without echoing untrusted marker lines.

## Deviations
- None. Stage 2 and later stages were not touched, and the implementation design remained read-only.

## Remaining work and blockers
- Stage 1 has no remaining work or blockers. Parent-owned integration and root verification remain outside this piece.

- 2026-12-20T20:03:01Z: Final confidence rationale: 94%. All assigned stage-1 behaviors and focused negative paths are implemented and the supplied suite passes 65/65; the only minor evidence gap is that real managed integration remains explicitly parent-owned.

<!-- implementationsubagent-confidence:31c6d82a-eeb8-4046-84f6-f073befb87bd:final:94% -->

## Current piece — stage 2
Stage 2 only: single managed reviewed-retry admission path with focused recovery tests.

## Status
completed

## Run progress
- 2026-12-20T20:04:47Z: Read the complete approved design, the complete cumulative ledger, and the approved stage-2 touchpoints and focused harness. The retry path will be added to the existing managed request admission, preserving rejection as a fence until an explicit reviewed revision targets the native rejected task ID.
- The scope is independently bounded to the five approved stage-2 source files and `test/suite/implementation-decomposition.test.ts` (or one focused new test), plus this ledger. Credible validation is the supplied package-root Vitest command; existing tests already exercise managed foreground, detached reservation, rejection, delivery, partial edits, and clean decomposition boundaries.
- Files changed: this ledger only. No implementation files have been edited yet.
- Initial confidence rationale: 90%. The admission state, foreground and task-start preparation flow, handoff schema, worker guidance, and focused managed harness are clear; implementation and executable reviewed-retry regressions remain pending.

<!-- implementationsubagent-confidence:9f72fbe0-4259-47f2-8b24-c670e8312414:initial:90% -->

- 2026-12-20T20:12:50Z: Implemented the stage-2 admission shape across the approved source files: native `retry` metadata, root pre-hook confirmation, same-run/same-design/revised-assignment checks, retained rejection evidence with the native task ID, rollback-safe provisional admission, one-retry consumption, explicit user-approval fencing, and parent/worker guidance. Rejected handoffs now expose the target and instructions only when the intact normal foreground handoff is retry-eligible.
- Files changed so far: `packages/coding-agent/src/core/subagents/task-manager.ts`, `foreground.ts`, `implementation.ts`, `implementation-prompt.ts`, and `implementation-piece.ts`; plus this ledger. No test file is changed yet.
- Milestone confidence rationale: 88%. The complete admission path is now represented in code and preserves the existing clean-decomposition, loss, delivery and writer fences, but TypeScript and focused managed regressions remain unverified and may expose integration details.

<!-- implementationsubagent-confidence:9f72fbe0-4259-47f2-8b24-c670e8312414:milestone-1:88% -->

- 2026-12-20T20:13:18Z: The first focused compile-and-test run failed before collecting tests because a new worker-instruction string embedded Markdown backticks inside a JavaScript template literal. This is a bounded parse error in the approved prompt file, not an admission-policy failure; the smallest correction is to remove the nested delimiters and rerun the same command.
- Milestone confidence rationale: 86%. A localized source parse error explains the failed check and has an immediate in-scope fix; executable admission behavior is still unverified.

<!-- implementationsubagent-confidence:9f72fbe0-4259-47f2-8b24-c670e8312414:milestone-2:86% -->

- 2026-12-20T20:22:07Z: Added managed-harness regressions for invalid confidence evidence with partial source work, canonical unchanged-assignment rejection, wrong design and native ID, provisional reservation rollback, the direct foreground retry, the same path through `task_start`, one-retry consumption, trusted `rejectedTaskId`, and explicit user approval requiring a fresh prompt. The task-start response flow also verifies terminal retrieval and acknowledgment.
- The initial focused baseline exposed only a parse-only instruction string and two compatibility expectations in old fence guidance; both were corrected locally. The dedicated managed suite now passes 29/29, and the supplied three-file command passed 135/135 after the new tests were introduced. A final static boundary review and one final supplied rerun remain.
- Files changed: the five approved stage-2 source files, `packages/coding-agent/test/suite/implementation-decomposition.test.ts`, and this ledger.
- Milestone confidence rationale: 92%. Executable evidence now covers direct and detached retries, rollback, malformed-marker eligibility, partial edits, invalid request variants, retry-loop prevention and genuine approval; the remaining minor gap is final rerun after review adjustments and parent-owned integration.

<!-- implementationsubagent-confidence:9f72fbe0-4259-47f2-8b24-c670e8312414:milestone-3:92% -->

## Validation and outcomes — stage 2
- `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/implementation-decomposition.test.ts test/subagent-task-manager.test.ts test/implementation-handoff.test.ts`: final rerun passed all 135 tests in 3 files.
- The managed decomposition suite verifies the eligible malformed-confidence foreground rejection, partial source preservation, canonical unchanged assignment, wrong design and task ID, rollback-safe provisional admission, successful direct and `task_start` reviewed retries, one-retry consumption, trusted diagnostic ID, and user approval requiring a fresh prompt.
- Existing supplied task-manager tests still cover live writer fencing, cancellation/draining, lost reports, delivery requirements, clean decomposition and actual failed work.
- Final static review confirmed retry metadata is omitted from assignment equality, the original rejection remains retained after consumption, a reviewed retry commits only with the foreground dispatch or detached reservation, and a retry-chain rejection is ineligible.

## Deviations — stage 2
- None. The approved implementation document remained read-only; no polling, agent-session, docs, dependencies, Git state, or unrelated files were changed.

## Remaining work and blockers — stage 2
- None in this assigned piece. Parent-owned integration, later stages and root verification remain outside scope.

- 2026-12-20T20:23:02Z: Final confidence rationale: 94%. Every in-scope acceptance path has direct executable coverage in the supplied managed suites and the final rerun passes; only explicitly parent-owned integration and repository-wide verification remain.

<!-- implementationsubagent-confidence:9f72fbe0-4259-47f2-8b24-c670e8312414:final:94% -->

## Current piece — stage 3
- Design (read-only): `docs/artifacts/implementationdocs/issue-11-12-implementation-recovery.md`.
- Status: in progress. Only bounded task poll accounting, diagnostic status, and committed reviewed retry (#12), preserving #9 controls.
- 2026-12-20T20:25:30Z: Read the complete design and cumulative ledger, project instructions, task-control implementation, recovery harness and relevant native admission and guard boundaries. Initial changes: ledger only. The existing direct-operation binding and successful commit boundary can distinguish the refused start, terminal lookup and reviewed retry without relying on tool text. The three supplied focused Vitest suites are available for validation.
- Initial confidence: 90%. Scope, authorized edits, native signals and focused success/negative paths are clear. Implementation, stop assertion updates, and focused checks remain; no deviations or blockers. Session final response and root checks remain with later stages/the parent.

<!-- implementationsubagent-confidence:4e33e897-2350-42d3-8403-a36686b5bc48:initial:90% -->

- 2026-12-20T20:28:44Z: Updated `packages/coding-agent/src/core/subagents/task-tools.ts` to bind a direct native refusal and one matching intact terminal status, retain the charge until the matching revised launch actually commits, and accumulate bounded native control counts and a safe `guardExplanation`. Preserved delivery accounting, the foreground error gate, launch digests and reservation rollback. No other source files edited.
- Milestone confidence: 89%. The direct-call and committed-launch checks are in place; executable validation of the full managed sequence, truncation accounting and negative boundaries is pending. No deviations or blockers.

<!-- implementationsubagent-confidence:4e33e897-2350-42d3-8403-a36686b5bc48:milestone-1:89% -->

- 2026-12-20T20:30:29Z: Extended `packages/coding-agent/test/suite/implementation-decomposition.test.ts` with the ledger-only blocked 79% refusal/status/retry path and nine negative paths. Updated `packages/coding-agent/test/suite/agent-session-subagents.test.ts` to check the safe cumulative counts, bounded truncation, and acknowledgment reset. Added issue references by the regressions.
- Milestone confidence: 89%. Positive, negative, and prior #9 gate tests are in place; the supplied focused three-suite run is next. No deviations or blockers.

<!-- implementationsubagent-confidence:4e33e897-2350-42d3-8403-a36686b5bc48:milestone-2:89% -->

- 2026-12-20T20:31:06Z: Unexpected focused result: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/implementation-decomposition.test.ts test/suite/agent-session-subagents.test.ts test/suite/agent-session-foreground-result.test.ts` passed 372/378. Both recovery and foreground suites and all poll assertions passed. Six background-disabled routing assertions in `agent-session-subagents.test.ts` (lines 784 and 2972) received a literal `task_start` in the reviewed-retry guidance. No assertion was weakened or skipped.
- Milestone confidence: 82%. A bounded source check is needed to confirm where the disabled-host guidance originates and whether it can be corrected within the authorized stage. No edits beyond the three assigned files and this ledger.

<!-- implementationsubagent-confidence:4e33e897-2350-42d3-8403-a36686b5bc48:milestone-3:82% -->

- 2026-12-20T20:35:24Z: The bounded debugger investigation reproduced the same six failures. Confirmed the unconditional `task_start` mention in `packages/coding-agent/src/core/subagents/implementation-prompt.ts:18`, attached to the selected specialist by `implementation.ts:198` and rendered by `system-prompt.ts:118-121` independently of task controls. The legacy and managed tests also pin the full prompt and schema digest (`agent-session-subagents.test.ts:789`); the specialist now exposes the retry schema (`implementation.ts:172`).
- Milestone confidence: 79%. A passing focused run requires out-of-scope stage-2 prompt work and a compatibility decision about the pinned surface. Stopped immediately, retaining stage-3 changes and unchanged prompt-gating assertions.

<!-- implementationsubagent-confidence:4e33e897-2350-42d3-8403-a36686b5bc48:milestone-4:79% -->

## Status — stage 3
Blocked. Changes preserved in `packages/coding-agent/src/core/subagents/task-tools.ts`, `packages/coding-agent/test/suite/implementation-decomposition.test.ts`, `packages/coding-agent/test/suite/agent-session-subagents.test.ts`, and this ledger. No design, dependency, session or prompt edits. No implementation deviations; the supplied validation is not green.

## Remaining work and blockers — stage 3
- Parent: correct the shared specialist prompt so hosts without background controls do not see `task_start`. Decide whether the changed schema and reviewed-retry wording should update the full-surface pin or whether disabled surfaces must preserve their baseline. Rerun the supplied three-suite command after correction. Root check and stage 4 remain outside this piece.
- 2026-12-20T20:35:24Z: Final confidence: 79%. All recovery and task guard checks passed, but the six confirmed disabled-host prompt failures cannot be fixed in the authorized stage-3 source. No assertion bypass or out-of-scope correction attempted.

<!-- implementationsubagent-confidence:4e33e897-2350-42d3-8403-a36686b5bc48:final:79% -->

## Parent review — stage 3 remains unaccepted

The installed 1.12.2 manager refused the follow-up worker in the same run (#12). Local corrections made after reviewing the blocked report and diff: restricted the retry declaration to managed parents, preserved the legacy pin and background-tool exclusions, updated the managed-only declaration pin, fixed type/lint errors, and tightened parser and retry safeguards after independent review. The revised tests cover two real managed faux workers sharing one ledger, changed artifacts, filtered reports, partial work, authority and the refusal/status/retry sequence. `npm run check`, `git diff --check` and 630 tests in 9 focused files passed locally. This does not change the blocked worker verdict.

Next user run: first revalidate stage 3 with a fresh worker against the corrected tree (`test/suite/implementation-decomposition.test.ts`, `test/suite/agent-session-subagents.test.ts`, `test/suite/agent-session-foreground-result.test.ts`). No need to change the legacy digest or expose background names. Stage 4 is still outstanding: wire the existing `TaskTools.guardExplanation` to one no-tools final response in `agent-session.ts`, preserve stop and delivery guarantees, and update the guard-stop tests and docs. No design decision or permission expansion is needed.

## Current piece — stage 3 revalidation after parent corrections
- Design (read-only): `docs/artifacts/implementationdocs/issue-11-12-implementation-recovery.md`.
- 2026-12-20T20:54:36Z — In progress. Read the complete design and cumulative ledger. Revalidate the corrected poll guard and reviewed launch sequence in place, including disabled-host and legacy compatibility. Only this ledger changed; no deviations or blockers. Stage 4 is excluded.
- Initial confidence: 94%. The existing managed faux-provider tests explicitly exercise the same-run delivery and refusal matrix; the supplied three-suite check is a focused, executable path to verify them and the parent corrections.

<!-- implementationsubagent-confidence:2d5a80e2-12bc-462d-9af1-769af8211059:initial:94% -->

- 2026-12-20T20:54:59Z — Checked `packages/coding-agent/src/core/subagents/task-tools.ts` and the three focused suites. Only a direct native refusal and intact matching same-run terminal status get the diagnostic turn. The refusal remains charged until a matching committed launch. Tests assert exact tool order, acknowledgment, answer, negative stop counts, truncated counts, and separate legacy/managed surface pins with disabled-host exclusions.
- Milestone confidence: 95%. The guard conditions and existing assertions directly match the revalidation criteria. The fresh focused run remains; no source or test edits needed so far.

<!-- implementationsubagent-confidence:2d5a80e2-12bc-462d-9af1-769af8211059:milestone-1:95% -->

### Fresh validation — stage 3
- 2026-12-20T20:55:29Z — `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/implementation-decomposition.test.ts test/suite/agent-session-subagents.test.ts test/suite/agent-session-foreground-result.test.ts` passed 384/384 tests in 3/3 files (Vitest 4.1.12, 11.77 s).
- Managed faux-provider sequence: the 79% foreground rejection stayed blocked. After the refused `task_start`, `task_status` returned the blocked task with no available result. The revised same-run `task_start` reached `task_wait`, `task_result`, acknowledged delivery, a verified outcome for the revised task only, and the parent answer `done`.
- All nine refusal variants stopped as `not_verified` with `repeated_empty_task_controls`, two or three counted controls and zero committed launches. Counts excluded task IDs and arguments. The truncated wait case counted 65 (one earlier plus 64 sampled), and only post-acknowledgment controls counted after delivery. Foreground and outstanding-report safeguards passed.
- Both declaration pins passed on initial and follow-up requests: legacy `5af820a2…` and managed `194f4451…`. Only managed exposed `existingAuthority`. The disabled SDK, worker, print and JSON host checks excluded background routing and tools.
- Milestone confidence: 98%. The focused executable evidence covers the reviewed delivery, invalid and repeated controls, stop diagnostics and all previously failing routing assertions without changing the tests.

<!-- implementationsubagent-confidence:2d5a80e2-12bc-462d-9af1-769af8211059:milestone-2:98% -->

### Status — stage 3 revalidation
- 2026-12-20T20:55:45Z — Completed. Files changed: `docs/artifacts/implementationdocs/ledgers/issue-11-12-implementation-recovery.ledger.md` only. No deviations, remaining stage 3 work or blockers. Stage 4 was not started; root checks and documentation remain parent-owned.
- Final confidence: 98%. The corrected tree passed every supplied check, including delivery and answer, bounded negative paths, counts, legacy pin and disabled hosts. Minimum confidence this run: 94%.

<!-- implementationsubagent-confidence:2d5a80e2-12bc-462d-9af1-769af8211059:final:98% -->

## Current piece — stage 4
- Design (read-only): `docs/artifacts/implementationdocs/issue-11-12-implementation-recovery.md`.
- 2026-12-20T20:59:22Z — In progress. Read the full design and ledger, project instructions, task guard, controller and faux-session boundaries. Only this ledger changed. Scope: one tool-free final explanation on a genuine repeated-control stop, plus its focused regression tests. No deviations or blockers.
- Initial confidence: 90%. The stop is identifiable by the native poll decision and `guardExplanation`. The request projection, next-turn refresh, settlement and retry paths are available in `packages/coding-agent/src/core/agent-session.ts`; the four assigned faux-provider suites can verify counts, cleanup, delivery, execution, and answer behavior. Implementation and validation remain.

<!-- implementationsubagent-confidence:45011eb1-ff95-4c58-9a22-25619c30bdac:initial:90% -->

- 2026-12-20T21:01:40Z — Added a scoped one-shot boundary in `packages/coding-agent/src/core/agent-session.ts`. The native stop remains sticky; required work drains before the deferred response. Cancellation, goal off and queued input can suppress that request. A response ends the run without compaction, retry, goal review or new work. Only a nonempty text stop with no tool batch counts.
- Implementation detail: the agent loop persists tool declarations and session restoration replays them. To avoid persisting an empty selection, the final request projection sets executable tools to `[]` after declaration replay; the provider projection strips declarations and adds only a private instruction with the native counts. No design deviation or change to settings, task accounting or other stages.
- Milestone confidence: 89%. The execution and declaration paths are both restricted; executable coverage of the one-shot and unchanged safeguards remains to be added and run. No blockers.

<!-- implementationsubagent-confidence:45011eb1-ff95-4c58-9a22-25619c30bdac:milestone-1:89% -->

- 2026-12-20T21:04:38Z — Adapted the four assigned suites under `packages/coding-agent/test/suite/`: `agent-session-subagents.test.ts`, `agent-session-foreground-result.test.ts`, `agent-session-custom-background.test.ts` and `implementation-decomposition.test.ts`. Added #12 checks for safe instructions, drained required tasks, a real answer, unsuccessful outcomes, suppressed tool calls and retries, cleanup interruptions, fresh prompt loadout, outstanding reports and refused launches.
- Milestone confidence: 89%. The native faux-session paths and negative checks are in place. The supplied four-suite command is next; no other validation or project work planned. No deviations or blockers.

<!-- implementationsubagent-confidence:45011eb1-ff95-4c58-9a22-25619c30bdac:milestone-2:89% -->

- 2026-12-20T21:05:10Z — First focused run: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts test/suite/agent-session-foreground-result.test.ts test/suite/agent-session-custom-background.test.ts test/suite/implementation-decomposition.test.ts` passed 434/434 tests, 4/4 files (11.85 s). This includes the revised retry and the nine refusal variants as well as the new explanation boundary and interruption checks.
- Milestone confidence: 93%. Executable evidence covers both the new guarded response and the existing safeguards. Final scoped review of the boundary and ledger remains; no unexpected results, deviations or blockers.

<!-- implementationsubagent-confidence:45011eb1-ff95-4c58-9a22-25619c30bdac:milestone-3:93% -->

- 2026-12-20T21:07:19Z — Scoped review confirmed request-only tool filtering preserves the transcript loadout and native report observation. Extended the interruption check to queued inputs still in flight, added an explicit permission termination on the second poll, and tightened the optional/partial, retryable error and filtered-report cases in `agent-session-subagents.test.ts` and `agent-session-custom-background.test.ts`.
- Milestone confidence: 93%. First focused run was green; only the supplied final rerun after these small boundary refinements and checkpoint verification remain. No deviations or blockers.

<!-- implementationsubagent-confidence:45011eb1-ff95-4c58-9a22-25619c30bdac:milestone-4:93% -->

### Status and validation — stage 4
- 2026-12-20T21:07:49Z — Completed. The final rerun of the supplied four-suite Vitest command passed **435/435 tests in 4/4 files** (11.88 s). The stopped run stayed `not_verified` after a real final answer with no `missing_final_answer`; unacknowledged reports remained outstanding. Empty, aborted, partial, retryable-error and tool-bearing replies did not count as answers. No tool executed on the explanation turn. Permission termination, interruption during drain, subsequent normal tools and reviewed retry passed.
- Files changed: `packages/coding-agent/src/core/agent-session.ts`, `packages/coding-agent/test/suite/{agent-session-subagents,agent-session-foreground-result,agent-session-custom-background,implementation-decomposition}.test.ts` and this cumulative ledger. No changes to task tools, design, settings, dependencies or other stages.
- No deviations, outstanding stage 4 work or blockers. Parent retains integration, docs and root checks. Checked the current run's standalone markers and phase order; minimum score 89%.
- Final confidence: 94%. The supplied faux sessions directly exercised the stop, execution, answer and delivery boundaries. In-flight input handling was also checked in source; integration and repository-wide checks are outside the assigned scope.

<!-- implementationsubagent-confidence:45011eb1-ff95-4c58-9a22-25619c30bdac:final:94% -->

## Parent integration and verification

The fresh stage 3 and stage 4 handoffs were both accepted. The original rejected run remains recorded above. After independent review, bound reviewed retry admission to the report actually sent after context hooks, carried nested approval requirements to the owning job, and kept the private guard instruction inside request tracing so existing delivery evidence survives. Added negative and positive coverage, including a foreground-only retry, a redacted request, nested approval and preservation of previous delivery. Updated `packages/coding-agent/docs/subagents.md` and the Unreleased changelog. `npm run check` passed. All 808 tests in 15 focused files passed with local fixtures, including the managed faux-provider reproductions. The installed harness was not replaced.
