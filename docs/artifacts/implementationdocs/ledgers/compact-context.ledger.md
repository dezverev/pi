# Compact context progress

## 2026-12-28T10:24:27.909Z — Stage 1, in progress
Design: `docs/artifacts/implementationdocs/compact-context.md` (read in full, read-only). Ledger previously absent. One session policy covers trigger checks, associated effective request sizing and faux regression tests. Scope: `packages/coding-agent/src/core/agent-session.ts`, `src/core/compaction/compaction.ts` and focused `test/suite` tests in that package. No implementation edits yet. Confidence 90%: bounded policy and identified projection, compaction and overflow paths with a named faux validation command. Next: inspect target files in full, implement and run the three requested suites. No deviations or blockers. Parent owns integration check.
<!-- implementationsubagent-confidence:current:initial:90% -->

### 2026-12-28T10:28:13Z — Source inspection complete
Read all three edit targets in full, checked settings key and reserve resolution, faux usage, overflow, and routing. Confidence 92%: both threshold paths share `shouldCompact`; both built-in compactions share `_runDefaultCompaction` separately from branch summaries. Faux usage is estimated by the provider, so boundary tests can use seeded usage and message hooks. No code changes or checks yet. Next: implement policy and focused tests. No blockers or deviations.
<!-- implementationsubagent-confidence:current:milestone-1:92% -->

### 2026-12-28T10:29:05Z — Policy implemented
Edited `packages/coding-agent/src/core/agent-session.ts` and `packages/coding-agent/src/core/compaction/compaction.ts` for per-selection trigger storage, strict shared comparison, effective window in requests, overflow checks, compaction summaries and usage. Confidence 91%: request sizing follows physical routing and keeps captured selection for summary auth; focused execution still pending. Read `test/suite/virtual-models.test.ts` in full to reuse its routed faux setup. Next: test paths and run requested validation. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:91% -->

### 2026-12-28T10:30:50Z — Faux checks prepared
Added regression cases in `packages/coding-agent/test/suite/agent-session-compaction-model-overrides.test.ts` and `packages/coding-agent/test/suite/virtual-models.test.ts`. Confidence 90%: fixtures cover pre/post and projected checks, exact 500k boundary, disabled/manual, selection isolation, validation, provider errors, length and routed summary budgets. Next: run supplied focused Vitest command and verify results. No blockers or deviations.
<!-- implementationsubagent-confidence:current:milestone-3:90% -->

### 2026-12-28T10:31:12Z — Focused run, fixture correction needed
Requested Vitest run: 54 passed, 2 skipped, both new recovery cases failed. The returned split-turn summary included the queued retry answer as its prefix summary: `compact` makes two summary calls for that cut. Confidence 88%: routine faux queue mismatch with an explicit trace, remaining checks passed. Next: queue both summaries and recheck; no production workaround, deviation or blocker.
<!-- implementationsubagent-confidence:current:milestone-4:88% -->

### 2026-12-28T10:31:48Z — Focused validation passed
Corrected the faux queue for history and turn-prefix calls only in `test/suite/agent-session-compaction-model-overrides.test.ts`. From `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-compaction-model-overrides.test.ts test/suite/virtual-models.test.ts test/compaction.test.ts` passed 3 files, 56 tests; 2 live summarization cases skipped. Confidence 94%: all assigned paths exercised through local faux calls, actual summary and retry flow verified. No remaining implementation work, deviations or blockers. Parent runs repository check.
<!-- implementationsubagent-confidence:current:milestone-5:94% -->

### 2026-12-28T10:32:06Z — Stage 1 completed
Final confidence 94%: focused command passed after correcting the split-turn fixture; selected trigger, effective budget, strict boundaries, disabled/manual and recovery paths verified. Unrelated branch-summary isolation checked by source rather than an additional dedicated test. Minimum for this run: 88%. Four implementation/test files listed above plus this ledger changed; design read-only. No deviations or blockers. UI, documentation and root check remain with parent.
<!-- implementationsubagent-confidence:current:final:94% -->

## 2026-12-28T10:32:36.839Z — Stage 2, in progress
Read `docs/artifacts/implementationdocs/compact-context.md` (read-only) and preceding ledger in full. Scope: interactive `/compactcontext` registration, submit routing and feedback with focused tests in `packages/coding-agent/{src/core/slash-commands.ts,src/modes/interactive/interactive-mode.ts,test/interactive-mode-startup-input.test.ts}`. Confidence 91%: one bounded command, existing session API and identified actual submit fixture with focused Vitest command. No source edits or validation yet; next read all targets, implement and verify. Parent owns integration and root checks. No deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:91% -->

### Stage 2 — source inspection (run started 2026-12-28T10:32:36.839Z)
Read all three edit targets in full. Confirmed setter validates the reserve before mutation, and Enter and busy follow-up have separate routing before prompt submission. Confidence 93%: exact command matching, existing feedback methods and real submit fixture cover the required paths. Next: implement and exercise dispatch. No changes beyond ledger, deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

### Stage 2 — UI implemented (run started 2026-12-28T10:32:36.839Z)
Edited `src/core/slash-commands.ts` and `src/modes/interactive/interactive-mode.ts` in `packages/coding-agent`. Exact local handling covers editor submit and follow-up before queueing, reports set/reset and disabled state, and warns above default or for potentially smaller virtual routes. `/compact` remains unchanged. Confidence 92%: control flow inspected; next exercise actual handlers, including invalid and busy inputs, in the focused test. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:92% -->

### Stage 2 — ready for focused validation (run started 2026-12-28T10:32:36.839Z)
Added tests in `packages/coding-agent/test/interactive-mode-startup-input.test.ts` using real submit, follow-up and manual command handlers with stubbed session methods. Adjusted setter error feedback to keep missing-model guidance distinct from usage. Confidence 92%: tests now cover registration, set/reset, disabled, invalid input, setter errors, no forwarding and manual command arguments. Next run assigned Vitest file. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:92% -->

### Stage 2 — validation passed (Vitest start 02:37:00 local, 2026-12-28)
From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/interactive-mode-startup-input.test.ts` passed 1 file and all 33 tests. Confidence 94%: actual submit routing verified against stubbed session boundaries, including negative cases and unchanged manual dispatch. No further Stage 2 edits needed, no deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-4:94% -->

### Stage 2 — completed (2026-12-28, following 02:37 local run)
Final confidence 94%: focused UI criteria passed; virtual-selection warning covered by inspection rather than an additional fixture. Minimum score this run 91%. Changed only the three assigned package files and this ledger. No deviations or blockers. Stage 3 documentation, integration and repository check remain with parent.
<!-- implementationsubagent-confidence:current:final:94% -->

## 2026-12-28T10:48:16.968Z — Integration correction 1, in progress
Read `docs/artifacts/implementationdocs/compact-context.md` (read-only) and prior ledger in full. Scope: canonical SDK model through runtime and learning, provider-only window, isolated selection keys. Confidence 92%: SDK registration and both dispatch paths identified, actual SDK mock fixture and named four-file validation available. No code edits or checks yet. Next: read targets, implement and run focused Vitest. Summary/UI and repo check remain with parent. No deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:92% -->

### Correction 1 — source inspection (run started 2026-12-28T10:48:16.968Z)
Read `packages/coding-agent/src/core/{agent-session,sdk,model-runtime}.ts` and `packages/coding-agent/test/sdk-stream-options.test.ts` in full. Confidence 93%: SDK projects physical models before dispatch, loop signal spans projection and SDK, and runtime observation closures retain `prepared.model` separately from the three provider call sites. Plan: keep the projected selection tied to the request across async context hooks, test managed and legacy SDK dispatch and colliding keys. No other work, deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

### Correction 1 — runtime changes (run started 2026-12-28T10:48:16.968Z)
Updated the three listed core files. SDK projection keeps the physical model and binds the selected pair via the loop signal; ordinary SDK dispatch takes that window, and only the three final dispatch paths receive a larger model copy. Session map keys now encode JSON pairs. Confidence 92%: guards, learning, provenance, non-SDK streams and separate summaries retain their previous checks/paths. Next: exercise identity, sizing and isolation. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:92% -->

### Correction 1 — focused test setup (run started 2026-12-28T10:48:16.968Z)
Added real SDK session tests to `packages/coding-agent/test/sdk-stream-options.test.ts` using a local fake provider, legacy and managed modes and two virtual selections with colliding slash names. Confidence 91%: tests assert runtime, auth and guard identity, provider-only sizing, direct-call exclusion and reset. Next: run the assigned four files. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:91% -->

### Correction 1 — first focused run (2026-12-28, Vitest 02:54:02 local)
Assigned four-file run: 47 passed, one new virtual-route identity assertion failed. The runtime model matches the earlier catalog lookup by value but not by reference. Confidence 87%: both physical modes and all pre-existing checks pass; a focused comparison to the actual route result can distinguish an independent lookup from a lost identity. Next: confirm cause and recheck. No code changes since test setup.
<!-- implementationsubagent-confidence:current:milestone-4:87% -->

### Correction 1 — assertion baseline confirmed (run started 2026-12-28T10:48:16.968Z)
Debugger identified fresh extension model objects per catalog lookup. Confirmed `packages/ai/src/models.ts` looks up via `getModels()` and `provider-composer.ts` spreads each definition anew. Confidence 92%: `resolveModel` returns the actual physical reference; compare runtime to that exact result, not a prior lookup. No runtime change required; next correct the test and rerun the original check.
<!-- implementationsubagent-confidence:current:milestone-5:92% -->

### Correction 1 — validation passed (2026-12-28, Vitest 02:56:58 local)
Corrected virtual identity assertions in `packages/coding-agent/test/sdk-stream-options.test.ts` to compare by reference to each resolved route. From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/sdk-stream-options.test.ts test/suite/agent-session-compaction-model-overrides.test.ts test/suite/virtual-models.test.ts test/learning-destination.test.ts` passed all 48 tests in 4 files. Confidence 94%: managed/legacy SDK, canonical runtime and guard identity, provider-only sizing, reset, non-session calls, virtual pair isolation, learning destination and faux checks passed. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-6:94% -->

### Correction 1 — completed (2026-12-28 following 02:56:58 local check)
Final confidence 94%: focused executable checks passed. Full custom-agent issuance and live lesson recall were not separately exercised; authority checks are unchanged. Minimum this run 87%. Changed `packages/coding-agent/src/core/{agent-session,sdk,model-runtime}.ts`, `packages/coding-agent/test/sdk-stream-options.test.ts` and this ledger only. No remaining work for correction 1, deviations or blockers. Summary/UI corrections and root check remain with parent.
<!-- implementationsubagent-confidence:current:final:94% -->

## 2026-12-28T10:58:02.945Z — Integration correction 2, in progress
Read `docs/artifacts/implementationdocs/compact-context.md` (read-only) and ledger in full. Scope: `packages/coding-agent/src/core/agent-session.ts` and `packages/coding-agent/test/suite/agent-session-compaction-model-overrides.test.ts` only plus this ledger. Confidence 91%: shared built-in summary path, known final-context clamp and focused faux validation cover this bounded correction. A nonunique ledger anchor was rejected without changes; used the preceding section for uniqueness. No source changes or checks yet. Next inspect targets, implement and run assigned four suites; parent owns root check. No deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:91% -->

### Correction 2 — source inspection (run started 2026-12-28T10:58:02.945Z)
Read both edit targets in full. Confirmed separate summary stream receives final transcript; clamp falls back to a fixed 4096-token margin when space is tight. Confidence 93%: snapshot before start events, retain previous budget only for over-window history and consume at successful append; check actual faux request with shared clamp. No changes beyond ledger, no deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

### Correction 2 — implementation (run started 2026-12-28T10:58:02.945Z)
Updated `packages/coding-agent/src/core/agent-session.ts` to snapshot the selection budget before hooks, retain over-window history allowance across lowering/reset until append, and size each serialized summary stream with the adapter estimator. Confidence 92%: default/disabled streams retain physical model, SDK normal request and branch summary paths unchanged. Next: large-text clamp, snapshot, failure and consumption tests. No checks yet, deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:92% -->

### Correction 2 — focused fixtures (run started 2026-12-28T10:58:02.945Z)
Edited `packages/coding-agent/test/suite/agent-session-compaction-model-overrides.test.ts` for large serialized old messages with real clamp, lower/reset and hook paths, manual failure/retry and a reset during auth below the transition threshold. Confidence 91%: assertions distinguish captured budget from later policy and check subsequent ordinary requests. Next run supplied Vitest command. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:91% -->

### Correction 2 — first validation (2026-12-28, Vitest 03:02:17 local)
Assigned four-file command passed all 62 tests. Confidence 94%: real provider clamp on serialized transcript passed, including the 1,820,000-character case; retry and success consumption, normal window, SDK and virtual checks passed. Next strengthen the clamp control and recheck. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-4:94% -->

### Correction 2 — before final validation (run started 2026-12-28T10:58:02.945Z)
Added a control assertion in `test/suite/agent-session-compaction-model-overrides.test.ts`: the identical final payload must clamp to one token under ordinary request sizing, versus at least 16,384 for compaction. Confidence 94%: checks otherwise passed, no production change since first run. Rerunning focused validation. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-5:94% -->

### Correction 2 — completed (2026-12-28, Vitest 03:02:58 local)
From `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-compaction-model-overrides.test.ts test/suite/virtual-models.test.ts test/compaction-summary-reasoning.test.ts test/sdk-stream-options.test.ts` passed all 62 tests across 4 files. Final confidence 94%: verified clamp control, raised/lowered/reset and hook/auth budgets, normal requests, manual failure and consumption; auto consumption checked by source rather than a second compaction. Minimum this run 91%. Only `packages/coding-agent/src/core/agent-session.ts`, `packages/coding-agent/test/suite/agent-session-compaction-model-overrides.test.ts` and this ledger changed. No deviations, blockers or further correction 2 work. Root check remains with parent.
<!-- implementationsubagent-confidence:current:final:94% -->

## 2026-12-28T11:03:49.463Z — Integration correction 3, scope check
Read `docs/artifacts/implementationdocs/compact-context.md` (read-only) and prior ledger in full. Confidence 77%: the assignment bundles two independently testable outcomes. `submitInitialInput` can dispatch to the existing command handler without changing footer caching; the footer can refresh unchanged-leaf renders independently of input routing. The one-piece constraint blocks implementation. Stopped before shell commands or source edits.
<!-- implementationsubagent-confidence:current:initial:77% -->

### Correction 3 — needs decomposition (run started 2026-12-28T11:03:49.463Z)
Final confidence 77%: separate routing and cache acceptance checks require separate assignments. Only this ledger changed; no tests run, no deviations. Remaining in `packages/coding-agent`: (1) `src/modes/interactive/interactive-mode.ts` startup dispatch with `test/interactive-mode-startup-input.test.ts`; (2) `src/modes/interactive/components/footer.ts` policy-aware cache with `test/footer-width.test.ts`. Parent to split and assign one piece at a time. Minimum this run 77%.
<!-- implementationsubagent-confidence:current:final:77% -->

## 2026-12-28T11:05:36.681Z — Correction 3a, in progress
Read `docs/artifacts/implementationdocs/compact-context.md` (read-only) and ledger in full. Scope is startup routing only in `packages/coding-agent/src/modes/interactive/interactive-mode.ts` and `packages/coding-agent/test/interactive-mode-startup-input.test.ts`. Confidence 93%: one dispatch point, existing command matcher, handler and startup fixtures identified; focused Vitest file covers routing. No code edits or validation yet. Next inspect anchors, implement and test. No deviations or blockers; footer excluded.
<!-- implementationsubagent-confidence:current:initial:93% -->

### Correction 3a — source inspection (run started 2026-12-28T11:05:36.681Z)
Confirmed both startup sources call `submitInitialInput`, and the command fixture already provides the real handler and mocked session. Confidence 95%: a trimmed local match before classification can leave all other text and image forwarding intact. Next add the guard and exercise set/reset, invalid input and unrelated startup forwarding. No blockers or deviations.
<!-- implementationsubagent-confidence:current:milestone-1:95% -->

### Correction 3a — before validation (run started 2026-12-28T11:05:36.681Z)
Edited `packages/coding-agent/src/modes/interactive/interactive-mode.ts` and `packages/coding-agent/test/interactive-mode-startup-input.test.ts`. Confidence 95%: dispatch uses the existing command matcher and handler only for matching startup text. Added direct startup tests covering valid and malformed commands, plus a lookalike with whitespace and images. Editor path untouched. Next run the assigned Vitest file. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:95% -->

### Correction 3a — completed (2026-12-28, Vitest 03:06:55 local)
From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/interactive-mode-startup-input.test.ts` passed all 35 tests in 1 file. Final confidence 96%: verified set/reset and malformed startup handling without prompt or compaction, unchanged lookalike text/images and existing editor cases. Minimum this run 93%. Only the two assigned files and ledger changed. No remaining 3a work, deviations or blockers. Footer and integration checks remain separate.
<!-- implementationsubagent-confidence:current:final:96% -->

## 2026-12-28T20:24:55.855Z — Correction 3b, in progress
Read `docs/artifacts/implementationdocs/compact-context.md` (read-only) and latest ledger from line 38. Scope: footer cache identity only, `packages/coding-agent/src/modes/interactive/components/footer.ts` and `packages/coding-agent/test/footer-width.test.ts` plus this ledger. Confidence 93%: bounded cache inputs and real render fixture identified; assigned Vitest file covers routed model and widths. Next inspect getters and fixture, implement and validate fixed-history changes. No code edits, checks, deviations or blockers yet.
<!-- implementationsubagent-confidence:current:initial:93% -->

### Correction 3b — source inspection (run started 2026-12-28T20:24:55.855Z)
Confirmed `AgentSession.getContextUsage()` uses the selected override only while `autoCompactionEnabled`, independent of the footer display flag. Confidence 95%: the existing session/history/model key can add this single effective value. Test will track both scans and rendered context with a stable session fixture. Next edit assigned files; no deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:95% -->

### Correction 3b — before validation (run started 2026-12-28T20:24:55.855Z)
Changed `packages/coding-agent/src/modes/interactive/components/footer.ts` to key stats by the active override alongside existing inputs without altering formatting. Added `packages/coding-agent/test/footer-width.test.ts` coverage for set, change, disable, dormant change, re-enable and reset, checking repeated renders and counting history/context scans. Confidence 95%: fixture keeps model, leaf and session fixed. Next run the assigned Vitest file. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:95% -->

### Correction 3b — completed (2026-12-28, Vitest 12:26:48 local)
From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/footer-width.test.ts` passed all 12 tests in one file. Final confidence 96%: actual footer renders with stubbed session usage verified percent/window changes without history, cache hits on repeated and dormant renders, plus routed-model and width coverage. Minimum this run 93%. Only the two assigned files and this ledger changed. No deviations, blockers or remaining 3b work; integration checks remain with parent.
<!-- implementationsubagent-confidence:current:final:96% -->

## Parent integration on v1.12.12

Resumed on main after #19. Verified 3b and the previous session policy, startup, routing and provider changes. Reproduced four missing summary-headroom cases (reset while disabled, reset at the physical limit, and a larger summary route before and after reset). Fixed summary-only allowance capture and applied it to the final serialized context when needed, leaving normal requests on the current budget. All 16 targeted suites passed: 250 passing, 2 live-provider cases skipped. npm run check and git diff --check passed. Offline source TUI in tmux with openai/gpt-5.4 showed 272k, then 516k after /compactcontext 500000, unchanged after invalid input, and 272k after /compactcontext default. No live API calls.
