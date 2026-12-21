# Issue 13 handoff ledger

Design (read only): `docs/artifacts/implementationdocs/issue-13-handoff.md`

## Stage 1: bind confidence evidence to the worker's appended ledger range

### 2026-12-21T03:12:12Z — In progress, before edits
<!-- implementationsubagent-confidence:43db579d-a7a5-42e7-9a83-add3ae83e9e8:initial:93% -->

Read the design, repository instructions and all four target files in full. No prior ledger existed. Scope is bounded: the existing lease provides both byte snapshots, the keyed parser has reusable sequence checks, and the focused suite exercises cumulative appends and retry guards. Main remaining risk is handling incomplete lines and conflicting markers without crediting prior evidence.

Changed: created this ledger only. Next: implement the native delta parser, handoff and worker prompt in `packages/coding-agent/src/core/subagents/{implementation-piece,implementation,implementation-prompt}.ts`; add #13 cases in `packages/coding-agent/test/implementation-handoff.test.ts`. Validate from `packages/coding-agent` with `node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts test/suite/implementation-decomposition.test.ts`. No deviations or blockers. Retry policy and later integration are outside this stage.

### 2026-12-21T03:15:20Z — Native binding implemented, tests pending
<!-- implementationsubagent-confidence:43db579d-a7a5-42e7-9a83-add3ae83e9e8:milestone-1:93% -->

Changed the three planned source files. The native parser checks the snapshot byte prefix and skips a pre-existing partial line, rejects conflicts and replay, and shares phase/score validation with targeted diagnostics. The prompt now uses literal `current`; the handoff retains its private native ID and can show a correction note. Reviewed the wiring to the existing minimum, decomposition, and retry gates. Confidence rests on the preserved checks and bounded snapshot logic; focused execution and boundary tests remain. No blockers or deviations.

### 2026-12-21T03:17:45Z — Focused cases added, ready for validation
<!-- implementationsubagent-confidence:43db579d-a7a5-42e7-9a83-add3ae83e9e8:milestone-2:93% -->

Updated `packages/coding-agent/test/implementation-handoff.test.ts` and shortened the verification note in `implementation.ts`. Cases target repeated `current`, fresh UUIDv7 and ownerless markers, the unchanged keyed contract, byte boundaries and history preservation, replay/conflict diagnostics, malformed and low evidence, order, and report minimum. The existing managed suite is unchanged and extracts the new literal marker examples. No unexpected results or scope changes. Remaining: run the specified two-file command and record results.

### 2026-12-21T03:18:09Z — Unexpected managed test result, investigating
<!-- implementationsubagent-confidence:43db579d-a7a5-42e7-9a83-add3ae83e9e8:milestone-3:84% -->

The specified two-file Vitest run passed 142 of 143 tests. All focused marker tests passed. The fresh-prompt user approval case at `test/suite/implementation-decomposition.test.ts:840` expected the third result accepted but got blocked. The failure is isolated to a second worker on a shared ledger; bounded diagnosis will check whether the fixture supplies new evidence and whether a correction is possible within Stage 1. No changes to the suite or acceptance guards.

### 2026-12-21T03:20:45Z — Blocked on an out-of-scope fixture correction
<!-- implementationsubagent-confidence:43db579d-a7a5-42e7-9a83-add3ae83e9e8:final:79% -->

The debugger reproduced the 142/143 result. Confirmed from the fixture helper and both writes in `packages/coding-agent/test/suite/implementation-decomposition.test.ts:105-109,805,829`: both use the same literal `current` initial and final examples at 85%. The fresh-prompt write replaces the ledger with identical bytes. It cannot pass the required new-evidence and ledger-update checks. Same-prompt approval denial still passed. The required integration check therefore remains red.

Stopped with the four planned files and this ledger changed. No retry policy changes or deviations from scope. The suite file is not approved for Stage 1 edits. Parent integration needs to make or authorize a fixture-only correction at the second write: preserve the old ledger, add a newline and append `confidenceLedger(ctx, 85)` as in the existing reviewed-retry fixture, then rerun the supplied checks. Do not grant credit for unchanged evidence.

## Stage 1 reviewed retry: fresh evidence in the approval fixture

### 2026-12-21T03:24:50Z — In progress, before edits
<!-- implementationsubagent-confidence:463d07eb-b488-48cb-919d-314efe3e6d82:initial:97% -->

Read `docs/artifacts/implementationdocs/issue-13-handoff.md`, the cumulative ledger, repository instructions and `packages/coding-agent/test/suite/implementation-decomposition.test.ts` in full. The parent authorized the second approval write only. Both workers produce identical markers with no trailing newline; other fixtures already preserve the ledger and append a newline plus fresh markers. The existing two-file check covers both the approval boundary and native append behavior. Changed only this ledger so far. Next: correct that write and run the specified Vitest command. No deviations or blockers.

### 2026-12-21T03:25:08Z — Fixture corrected, ready for focused validation
<!-- implementationsubagent-confidence:463d07eb-b488-48cb-919d-314efe3e6d82:milestone-1:97% -->

Changed only the fresh-prompt worker's ledger write in `packages/coding-agent/test/suite/implementation-decomposition.test.ts` and documented #13 there. Confirmed it uses the prior ledger plus a newline and the worker's markers, with both same-prompt refusal and fresh-prompt acceptance assertions intact. No parser or policy changes. Remaining: run both focused files. No blockers or deviations.

### 2026-12-21T03:25:26Z — Stage 1 fixture correction completed
<!-- implementationsubagent-confidence:463d07eb-b488-48cb-919d-314efe3e6d82:final:99% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts test/suite/implementation-decomposition.test.ts` passed both files, 143/143 tests. This verifies the native append-range cases and the formerly failing approval path: same-prompt review is denied and the newly approved worker succeeds with appended evidence. Only the fixture and this ledger changed in this retry. Minimum confidence 97%. No deviations, blockers or remaining work for this piece; integration and subsequent stages remain with the parent.

## Stage 2: reviewed recovery from the latest foreground rejection

### 2026-12-21T03:28:20Z — In progress, before edits
<!-- implementationsubagent-confidence:d3ab4f69-9cf9-4db7-b161-9f2258685996:initial:94% -->

Read `docs/artifacts/implementationdocs/issue-13-handoff.md`, the cumulative ledger, repository instructions, all four Stage 2 source files and the managed recovery suite. Only this ledger changed so far. The current rejection already has a per-run slot with report visibility, digest and reservation rollback. Two lineage checks and a chained flag limit recovery. The separate clean-decomposition restrictions must stay intact. The managed declaration in `foreground.ts` also names the count; its prompt hash is pinned by `test/suite/agent-session-subagents.test.ts`.

Plan: remove the count restriction, update managed guidance and add a managed faux-provider #13 regression verifying two rejections, latest-only review, stale refusal, rollback and source-preserving evidence correction. Run the supplied two-file Vitest check from `packages/coding-agent` and the affected prompt suite. Scope and validation are bounded; main risk is failing to bind review to the latest visible report and ledger. No deviations or blockers. Stage 1, missing/invalid artifacts and unrelated Batch 4 work remain outside this change.

### 2026-12-21T03:29:40Z — Managed admission and guidance updated
<!-- implementationsubagent-confidence:d3ab4f69-9cf9-4db7-b161-9f2258685996:milestone-1:94% -->

Changed `packages/coding-agent/src/core/subagents/{implementation,task-manager,foreground,implementation-prompt}.ts`. Removed the prior-retry exclusion from native target emission and manager review eligibility, plus chained state and count-based messages. Kept clean decomposition separate, including its existing restrictions on retries. Only managed declarations gain the parent guidance; explicit authority, latest digest, visible delivery, writer and rollback checks are unchanged. The two pinned prompt/declaration tests passed at baseline (`test/suite/agent-session-subagents.test.ts -t 'keeps specialist routing and declarations'`); the managed hash will need refreshing after verifying the changed surface. Confidence rests on reusing the existing per-run rejection slot without changing commit semantics. Next: exercise repeated recovery, verify prompts and run focused suites. No blockers or deviations.

### 2026-12-21T03:30:50Z — Repeated recovery fixture ready for validation
<!-- implementationsubagent-confidence:d3ab4f69-9cf9-4db7-b161-9f2258685996:milestone-2:94% -->

Added #13 coverage to `packages/coding-agent/test/suite/implementation-decomposition.test.ts`. The parent takes native IDs from visible responses, receives two mismatched but valid completion reports, tries stale, missing and unchanged reviews, then requests ledger-only correction. The test checks a single run, retained cumulative evidence and unchanged source. The earlier #11/#12 rollback and review-guard test remains, with the count removed from its title. Read back the handoff branches: prior retry status no longer affects target emission and the clean-decomposition branch is unchanged. Focused execution and managed prompt hash update remain. No deviations or blockers.

### 2026-12-21T03:31:15Z — Managed recovery verified; prompt assertion pending
<!-- implementationsubagent-confidence:d3ab4f69-9cf9-4db7-b161-9f2258685996:milestone-3:95% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts test/suite/implementation-decomposition.test.ts` passed 144/144, including #13 and existing approval, rollback, task_start, delivery and history guards. Rechecking the two declaration snapshots gave the expected managed-only change (old `194f4451…`, new `d31609d4…`); legacy still passed. No unexplained failures. Finish reading the pinned test file before editing, assert the new managed guidance explicitly, refresh that hash only, then run the full affected test file. No blockers or scope changes.

### 2026-12-21T03:33:17Z — Ready for final focused checks
<!-- implementationsubagent-confidence:d3ab4f69-9cf9-4db7-b161-9f2258685996:milestone-4:94% -->

Finished reading `packages/coding-agent/test/suite/agent-session-subagents.test.ts`, refreshed the managed declaration hash and added managed-only prompt checks for the latest ID and bounded evidence-only guidance. Extended the #13 test in `test/suite/implementation-decomposition.test.ts` to check rollback on the second rejection directly: a withheld `task_start` receipt must cancel its reservation and leave the latest review required. This uses the existing redaction fixture and native reservation events; verification of that sequence and the managed snapshot remains. No deviations or blockers.

### 2026-12-21T03:33:53Z — Stage 2 completed
<!-- implementationsubagent-confidence:d3ab4f69-9cf9-4db7-b161-9f2258685996:final:97% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts test/suite/implementation-decomposition.test.ts test/suite/agent-session-subagents.test.ts` passed 484/484 across all three files. The managed faux provider verified two rejected handoffs followed by acceptance in one run using the latest visible native ID, stale and unchanged request denial, reservation rollback, and preserved source and ledger history. Both prompt assertions passed. Existing approval, artifact, delivery, decomposition, writer, task-control and Stage 1 tests remain green.

This stage changed the four listed subagent sources, the two suite files and this ledger only. Minimum confidence 94%. No deviations, blockers or remaining Stage 2 work. Missing or invalid evidence policy, later stages and repository-wide verification remain with the parent.

## Stage 3: reviewed recovery for missing bookkeeping

### 2026-12-21T03:36:11Z — In progress, before edits
<!-- implementationsubagent-confidence:a61874c5-a908-4be3-b16f-c0b7799d8a0a:initial:94% -->

Read `docs/artifacts/implementationdocs/issue-13-handoff.md`, the prior ledger, repository instructions, the implementation and report parser, and the managed recovery suite. Changed only this ledger so far. The existing managed foreground callback and parser's format/semantic distinction allow a bounded change to rejection eligibility and error status, independent of acceptance. The digest currently requires a present ledger; use distinct representations for absence and empty content. The main risk is exposing a target after history loss, approval, execution failure or invisible delivery. Existing manager guards and focused faux-provider scenarios provide an executable check.

Next: finish reading `packages/coding-agent/test/suite/agent-session-subagents.test.ts` before editing, change `src/core/subagents/implementation.ts`, and test reviewed correction and refusals in the two assigned suites. From `packages/coding-agent`, run `node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts test/suite/implementation-decomposition.test.ts test/suite/agent-session-subagents.test.ts`. No deviations or blockers. Integration and repository checks remain with the parent.

### 2026-12-21T03:37:56Z — Target files inspected; ready to implement
<!-- implementationsubagent-confidence:a61874c5-a908-4be3-b16f-c0b7799d8a0a:milestone-1:94% -->

Finished the full session suite read and checked dispatch and manager guards. A native managed foreground implementation gets the lease token and foreground callback; the manager still requires a drained, completed child, handoff rejection and actual provider delivery. The parser already separates semantic failures from formatting. The two managed fixtures that expect a failed job for nonempty format errors should now assert a blocked rejection. Keep legacy and detached errors and clean decomposition unchanged. No code edits yet; next implement and exercise the three-file focused path. No blockers or deviations.

### 2026-12-21T03:38:48Z — Review-only path implemented
<!-- implementationsubagent-confidence:a61874c5-a908-4be3-b16f-c0b7799d8a0a:milestone-2:94% -->

Changed `packages/coding-agent/src/core/subagents/implementation.ts`. The private digest now binds exact artifact bytes and distinguishes null from an empty ledger string. Review eligibility requires completed managed foreground execution, an intact nonempty response, no semantic parse failure, no approval, an unchanged design and no ledger error (including lost history). A reviewable formatting rejection is blocked rather than a tool error; acceptance and clean decomposition were left intact. The correction hint includes report formatting. Verified the rejection path against the existing guards by inspection; the existing parser needed no changes. Next: add managed recovery and refusal checks and adjust the two affected assertions. No deviations or blockers.

### 2026-12-21T03:40:52Z — Focused validation ready
<!-- implementationsubagent-confidence:a61874c5-a908-4be3-b16f-c0b7799d8a0a:milestone-3:94% -->

Updated `packages/coding-agent/test/suite/{implementation-decomposition,agent-session-subagents}.test.ts`. New #13 faux-provider cases exercise reviewed same-prompt correction of absent, empty or unchanged evidence and a malformed heading, both zero-byte presence changes after rejection, failed or blank execution, truncation, semantic failure, explicit approval despite formatting, ledger loss, replacement, snapshot error and detached rejection. The managed rejection assertions now distinguish a blocked review from a legacy error, and still deny an unreviewed split. The positive fixtures take the ID from the delivered tool text and preserve source and earlier markers. Next: run the specified three-file Vitest command. No deviations or blockers.

### 2026-12-21T03:41:57Z — Stage 3 completed
<!-- implementationsubagent-confidence:a61874c5-a908-4be3-b16f-c0b7799d8a0a:final:97% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts test/suite/implementation-decomposition.test.ts test/suite/agent-session-subagents.test.ts` passed all 499 tests in three files. The managed sessions showed non-error blocked rejections followed by accepted corrections within a single prompt, preserved source and earlier evidence, and refused both absent/empty substitutions before a second child ran. Explicit approval, semantic errors, failed execution, invisible or truncated reports, artifact loss and snapshot errors remained fenced. Legacy and detached format errors still failed. Rechecked the acceptance and decomposition branches; neither credits missing or previous-run evidence.

Only the implementation source, both focused suite files listed above and this cumulative ledger changed in Stage 3. Minimum confidence 94%. No deviations, blockers or unfinished Stage 3 work. Parent review, later integration and repository-wide checks remain with the parent.

## Parent integration — #13

The original failure was an exact lookup by a private checkpoint UUID followed by two separate admission checks excluding a reviewed retry. That fence refused new writers, not an explicit parent stop instruction. The native integration now accepts four successive foreground pieces in one prompt with 7, 7, 5 and 5 checkpoints on a shared CRLF ledger. The middle two use unrelated fresh IDs; the second appends with native `edit`. No extra worker, retry arguments or user prompt is needed. Additional tests cover repeated rejection and review, rollback, preserved source and explicit approval.

Independent review prompted fixes for a whitespace/BOM append boundary, malformed wrapped comments, format diagnostics masking contradictory scores, and clean splits on reviewed assignments. The latter still require the latest visible task ID, review and digest so earlier partial edits are not cleared silently. Follow-up review found a break inside the reserved marker name and a second score with whitespace before `%`; both now have regression tests, including every wrap offset in the name. No live provider or native Windows run.

Final local validation: 654 tests passed in `implementation-handoff`, `suite/implementation-decomposition`, `suite/agent-session-subagents`, `subagent-task-manager`, `subagent-task-tools`, `suite/agent-session-custom-background`, `suite/agent-session-foreground-result`, and `readsubagent-mcp`. Root `npm run check` and `git diff --check` passed. Updated `packages/coding-agent/docs/subagents.md` and the unreleased changelog. No commit, release or installed CLI change.
