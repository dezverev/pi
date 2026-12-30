# Stalled response retry

## Stage 1 — AgentSession idle retry and focused regression tests

2026-12-30T01:26:54.718Z — In progress. Read the complete read-only design `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md`; ledger absent, created here. Scope: `packages/coding-agent/src/core/agent-session.ts` and `packages/coding-agent/test/suite/response-watchdog.test.ts` only, plus this ledger. Located the watchdog tag, shared prediction/decision, continuation, projection and cancellation paths. The existing SDK fixture and fake clock support deterministic validation in the three assigned Vitest files. 92%: one bounded change with a direct execution path; implementation and checks pending. No deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:92% -->

2026-12-30T01:26:54.718Z run — Stage 1 implementation in progress. Inspected both approved files in full. Changed `agent-session.ts`: prediction and post-run continuation now use the same tag/empty-error check; backoff is cancellable before start listeners and uses the existing stop description. Cancelled responses finalize as failures. Retained normal transient classification, context omission, routing, guard and terminal task handling. 92%: inspected the abortable sleep helper and session lifecycle; focused regression edits and execution remain. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:92% -->

2026-12-30T01:26:54.718Z run — Focused coverage prepared in `response-watchdog.test.ts`: replaced manual continuation with the SDK tool fixture and a late tool completion. Added fake-clock mixed exhaustion, cancellation, policy, repetition and tag/content cases. 91%: the checks exercise the actual session and watchdog paths; executing the assigned Vitest command next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:91% -->

2026-12-30T01:26:54.718Z run — Assigned validation from `packages/coding-agent`: `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/suite/response-watchdog.test.ts test/suite/agent-session-retry-events.test.ts test/agent-session-retry.test.ts` passed (3 files, 41 tests). 94%: real session continuation and negative paths passed with controlled streams. Final line wrapping and recheck remain; global checks belong to parent. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:94% -->

2026-12-30T01:26:54.718Z run — Stage 1 completed. Wrapped test assertions and reran the same focused command: 3 files, 41 tests passed. 94%: verified continuation context, raw usage preservation, single tool execution, backoff/exhaustion, opt-outs, repetition and cancellation. Guard and virtual-route paths inspected but not separately exercised. Only the two assigned files and this ledger changed by this worker. No deviations, blockers or remaining stage 1 work. Parent owns global checks and integration; stages 2–3 remain separate.
<!-- implementationsubagent-confidence:current:final:94% -->

## Stage 2 — terminal worker stop reporting

2026-12-30T01:33:14.099Z — In progress. Read complete design `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md` and prior ledger. Inspected `packages/coding-agent/src/core/{sdk.ts,agent-session.ts,subagents/child.ts}` and `packages/coding-agent/test/suite/agent-session-subagents.test.ts` around stop handling, cleanup, role settings and warning fixtures. 92%: bounded notification change with established managed terminal session branch, legacy prompt boundary and faux foreground worker fixture; fake-time tests and the assigned two-suite run remain. No code changes yet, deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:92% -->

2026-12-30T01:33:14.099Z run — Changed `sdk.ts` to retain immediate cache cancellation and non-turn/repetitive reporting, `agent-session.ts` to publish managed idle stops after retries, and `subagents/child.ts` to defer legacy idle notices until prompt settlement and discard cancelled idle metadata. 92%: lifecycle and task callback paths inspected; focused worker tests and execution next. A duplicate prior ledger marker made a marker-only edit ambiguous; no change from that attempt, using section context. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:92% -->

2026-12-30T01:33:14.099Z run — Added #20 suite coverage in `agent-session-subagents.test.ts` for both worker modes, checking recovery, exhaustion, disabled retry and cancellation with fake time and controlled faux streams. 90%: tests drive the existing real worker fixture and observe warning timing, stop events, results and disposal; validating exact result shapes and timing next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:90% -->

2026-12-30T01:33:14.099Z run — From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/suite/response-watchdog.test.ts test/suite/agent-session-subagents.test.ts` passed (2 files, 377 tests), including previous foreground and detached warning fixtures. 94%: both modes exercised under the fake clock; refining test formatting, cancellation status and warning-specific timing assertions before final recheck. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:94% -->

2026-12-30T01:33:14.099Z run — Updated the test only: compare the idle warning itself to disposal, check aborted status explicitly and wrap long statements. 93%: prior run passed and new assertions are bounded to the same outcome paths. Used section context again after an ambiguous ledger match. Re-running both focused files next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-4:93% -->

2026-12-30T01:33:14.099Z run — Stage 2 completed. Final repeat of the assigned Vitest command passed both files, 377 tests. 94%: managed and legacy workers showed no idle warning or stop metadata on recovery or backoff cancellation, one warning before disposal on exhaustion or disabled retry, and prior repetitive warning fixtures passed. Cache cancellation and non-turn handling retained by inspection, not separately simulated. Changes limited to `src/core/sdk.ts`, `src/core/agent-session.ts`, `src/core/subagents/child.ts`, `test/suite/agent-session-subagents.test.ts` under `packages/coding-agent` and this ledger. No deviations, remaining stage 2 work or blockers. Global checks and other stages remain with parent.
<!-- implementationsubagent-confidence:current:final:94% -->

## Stage 3 — interactive idle retry preview cleanup

2026-12-30T01:39:15.583Z — In progress. Read the complete design `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md` and prior ledger. Inspected the event handlers and test fixtures. Scope: `packages/coding-agent/src/modes/interactive/interactive-mode.ts` and `packages/coding-agent/test/interactive-tui.test.ts` (existing `liveTranscript` retry fixture), plus this ledger. 93%: bounded cleanup using the watchdog identity tag and preview lifecycle; fake-clock watchdog, rendered transcript and escape controls can be tested without providers. Assigned status/watchdog command plus changed interactive test pending. No code edits yet, deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:93% -->

2026-12-30T01:39:15.583Z run — Changed `interactive-mode.ts` to track current-stream previews until execution or message completion. Only empty errors tagged `no_response_progress` remove previews rather than marking tools failed; pending failure and retry status paths unchanged. 92%: component lifecycle, fallback tool output and fake model API inspected. Focused #20 regression and execution next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:92% -->

2026-12-30T01:39:15.583Z run — Added #20 regression in `interactive-tui.test.ts` using `liveTranscript`, a real watchdog over a faux stream and fake timers. Covers recovery after multiple previews, preservation of a prior tool result, countdown, Escape cancellation and an identical untagged failure. 91%: focused event paths in place, rendered assertions and two assigned package-specific Vitest runs pending. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:91% -->

2026-12-30T01:39:15.583Z run — From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/interactive-tui.test.ts` passed all 34 tests. 94%: verified rendered previews, prior real result, retry and cancellation status, untagged error handling. Assigned status/watchdog run and final inspection remain. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:94% -->

2026-12-30T01:39:15.583Z run — Stage 3 interactive cleanup completed. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/interactive-mode-status.test.ts test/suite/response-watchdog.test.ts` passed 68 tests in 2 files (102 tests total with the changed interactive suite). Rechecked both edited files. 94%: successful retry, cancellation and ordinary same-text error directly exercised with a prior executed row; protection of an overlapping execution inspected, not separately simulated. Only `src/modes/interactive/interactive-mode.ts`, `test/interactive-tui.test.ts` and this ledger changed by this worker. No deviations, blockers or remaining work in this piece. Docs, integration and broader checks stay with parent.
<!-- implementationsubagent-confidence:current:final:94% -->

## Review correction 4 — fresh required-report proof after an idle retry

2026-12-30T01:53:20.358Z — In progress. Read the complete read-only design `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md` and ledger. Inspected the five approved files (full reads including readsubagent coverage, direct checks of edit sites), SDK send path, watchdog predicate and faux fixtures. Scope under `packages/coding-agent`: `src/core/request-provenance.ts`, `src/core/subagents/{task-tools,task-manager}.ts`, `src/core/agent-session.ts` watch call only and `test/suite/agent-session-subagents.test.ts`, plus ledger. 93%: exact failed-message identity survives to the next projection; the trusted faux callback can stall after send and the existing managed reminder fixture can exercise settlement. No code changes yet. Implementation, regression and two focused suites remain; no deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:93% -->

2026-12-30T01:53:20.358Z run — Changed `request-provenance.ts`, `subagents/task-manager.ts`, `subagents/task-tools.ts` and the single `agent-session.ts` watch call. A verified snapshot bind forwards the tagged idle message; only proven candidates can wait for that exact retry. New request identity replaces it on re-projection, and only fresh successful evidence reaches acknowledgment. 92%: existing proof matching, run/status and rejection checks retained; managed regression and focused execution next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:92% -->

2026-12-30T01:53:20.358Z run — Added #20 managed reminder regression to `test/suite/agent-session-subagents.test.ts` with a blocked faux callback, fake time, acknowledgment and settlement checks, plus altered send, altered retry and ordinary transient error controls. 91%: fixture uses existing request instrumentation and managed drain sequence without replacing transport; assigned two-suite validation next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:91% -->

2026-12-30T01:53:20.358Z run — From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/suite/agent-session-subagents.test.ts test/suite/response-watchdog.test.ts` passed 381 tests in 2 files, including all four new cases and existing delivery rejection coverage. 94%: real managed session and trusted fake transport exercised; final guard and edit inspection remains. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:94% -->

2026-12-30T01:53:20.358Z run — Review correction 4 completed. Rechecked all five edited code/test sites. 94%: the focused 381 tests passed; one completed worker and one retrieval led to exactly one acknowledgment on intact retry only, with altered attempts and ordinary errors unverified. Unrelated-request rejection follows the exact identity guard plus existing replay checks; no separate cancelled-stall replay fixture. Only the five scoped files and this ledger changed by this worker. No deviations, blockers or remaining correction 4 work. Parent owns stage 5 and repository-wide checks.
<!-- implementationsubagent-confidence:current:final:94% -->

## Review correction 5a — selected worker snapshot isolation

2026-12-30T02:02:28.229Z — In progress. Read complete `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md` and prior ledger. Inspected approved files in full with readsubagent coverage and direct checks of lease, omission, watchdog, provenance and loopback fixture paths. Scope: `packages/coding-agent/src/core/{session-manager,agent-session}.ts` (only assigned sites), `packages/coding-agent/test/sidetask-selected.test.ts` and ledger. 92%: synchronous append notification exposes the just-persisted edit and original message identity; the local fixture and fake clock can drive a production watchdog timeout and both selected sends. No code edits yet; implementation and assigned two-suite run remain. No deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:92% -->

2026-12-30T02:02:28.229Z run — Updated `session-manager.ts` and `agent-session.ts` to append the optional retry display annotation, pass newly persisted edits to the lease and preserve prior provenance only on a retry omission directly following the live final watchdog-tagged message. Recall, learning, evidence updates and navigation/compaction notifications retained. 91%: guard and persistence paths inspected; loopback regression and focused execution next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:91% -->

## Review correction 5a — remaining #20 bound-worker regression

2026-12-30T02:14:50.248Z — In progress. Read complete `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md` and prior ledger. Scope: only `packages/coding-agent/test/sidetask-selected.test.ts` and this ledger; preserving existing production changes. Inspected the loopback fixture, selected binding, two-send and revocation controls and fake-clock examples. 93%: a one-shot unanswered local request can trigger the real watchdog before the normal retry, subsequent parent turn and bound worker sends. Test edit and assigned two-file validation pending. No deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:93% -->

2026-12-30T02:14:50.248Z run — Edited `test/sidetask-selected.test.ts` under `packages/coding-agent` to leave one loopback request unanswered, advance the watchdog and backoff only after receipt, assert the idle omission and successful retry, then exercise the original binding after another parent turn. 91%: both worker bodies and second-send read result are checked; focused execution next to verify the local transport with fake time. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:91% -->

2026-12-30T02:14:50.248Z run — From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/sidetask-selected.test.ts test/suite/response-watchdog.test.ts` passed both files, 151 tests (150 prior plus the #20 regression). 96%: real session retry via loopback and both bound sends passed alongside existing pre-dispatch and follow-up revocation controls. Final edit inspection remains; no deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:96% -->

2026-12-30T02:14:50.248Z run — Remaining correction 5a regression completed. Rechecked the one-shot loopback stall, timer restoration, pre-stall binding and both worker request assertions in `packages/coding-agent/test/sidetask-selected.test.ts`. 96%: 151 tests passed; the original snapshot remained valid after recovery and the next parent prompt, neither later prompt appeared on either worker send, and the second carried the read result. Only this test and ledger changed in this run. No deviations, blockers or remaining assigned work. Future timeout integration stays with parent.
<!-- implementationsubagent-confidence:current:final:96% -->

## Stage 6 — two-stage per-response watchdog

2026-12-30T02:18:04.043Z — In progress. Read complete `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md`, prior ledger, project rules, `packages/coding-agent/src/core/response-watchdog.ts` and `packages/coding-agent/test/suite/response-watchdog.test.ts`. Scope: these two code/test files, a small provider progress helper if useful and this ledger. 92%: one per-response state machine with an existing fake clock, faux streams and session retry fixtures; local wire types identified. Wire checks, implementation and assigned two-suite validation pending. No edits to code yet, deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:92% -->

2026-12-30T02:18:04.043Z run — Verified raw callback shape and normalized thinking/tool events in `packages/ai/src/api/{openai-responses-shared,openai-codex-responses,anthropic-messages}.ts`, installed OpenAI Responses and Anthropic beta declarations and transport error classifier. 93%: item IDs, hosted status names, Anthropic result IDs and signature fields support per-response deduplication without retaining payloads. Implementing the watchdog and provider helper next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

2026-12-30T02:18:04.043Z run — Changed `src/core/response-watchdog.ts` and added `src/core/provider-progress.ts` under `packages/coding-agent`: reversible soft notice, buffered-event deadlines, normalized transitions and bounded allowlisted wire deduplication. 91%: inspected timer re-arming and cleanup, cancellation grace, stop and progress paths; focused fake-time cases and two-suite execution remain. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:91% -->

2026-12-30T02:18:04.043Z run — Updated `test/suite/response-watchdog.test.ts` with #20 fake-clock coverage of both thresholds, re-arming, wire transitions and duplicates, buffered events, cancellation, long local tools, connection backoff and session timing. 91%: controlled streams expose both callbacks and the existing session fixture covers retry behavior. Assigned two-suite Vitest run next; no deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:91% -->

2026-12-30T02:18:04.043Z run — From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/suite/response-watchdog.test.ts test/suite/agent-session-retry-events.test.ts` passed 42 tests in 2 files. 94%: both deadlines and resumed/late paths passed with faux streams, including tool execution without a pending timer. Final inspection of in-scope guards and regressions remains. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-4:94% -->

2026-12-30T02:18:04.043Z run — Refined both watchdog modules and the focused regression file: reject inconsistent hosted item statuses, preserve argument scans across duplicate block boundaries and suppress identical chunks longer than the short-period window with a fixed-size digest. Added repeated long text, listener failure and cross-event status deduplication assertions. 92%: prior focused run passed; these bounded refinements require the same two-suite recheck next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-5:92% -->

2026-12-30T02:18:04.043Z run — Stage 6 completed. Final rerun of the assigned Vitest command passed 43 tests in 2 files. 94%: fake-time boundaries, re-arming, cleanup, cancellation, repetitive and buffered streams, representative provider transitions, duplicate noise, long tools and immediate connection-error backoff passed. Wire declarations checked locally; real provider and SDK/UI integration deliberately not exercised here. Only `packages/coding-agent/src/core/{response-watchdog,provider-progress}.ts`, `packages/coding-agent/test/suite/response-watchdog.test.ts` and this ledger changed in this run. No deviations, remaining stage 6 work or blockers. Other suite timings and repository checks stay with parent, SDK/UI with stage 7.
<!-- implementationsubagent-confidence:current:final:94% -->

## Stage 7 — SDK watchdog activity and transient working label

2026-12-30T02:25:52.933Z — In progress. Read complete `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/stalled-response-retry.md`, prior ledger and project instructions. Inspected the five scoped files under `packages/coding-agent` (full reads with readsubagent coverage and direct edit-site checks): `src/core/{sdk,agent-session}.ts`, `src/modes/interactive/interactive-mode.ts`, `test/{sdk-stream-options,interactive-tui}.test.ts`. 93%: one bounded signal path; actual turn signal and session ID, isolated fan-out, existing label setters and local mock fixtures support focused testing. No code edits yet. Implementation and assigned four-file Vitest run remain; no deviations or blockers.
<!-- implementationsubagent-confidence:current:initial:93% -->

2026-12-30T02:25:52.933Z run — Changed `src/core/sdk.ts`, `src/core/agent-session.ts` and `src/modes/interactive/interactive-mode.ts`: dispatch-only option copy for all three paths, raw observer before returning the original callback result, turn signal plus session ID gating, isolated session event, temporary working label preserving extension text. 92%: checked signal forwarding, indicator redraw and unrelated status paths. Local mock regressions and assigned validation next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-1:92% -->

2026-12-30T02:25:52.933Z run — Added #20 regressions in `test/sdk-stream-options.test.ts` and `test/interactive-tui.test.ts` and updated the preview hard stop to 600,000 ms. 91%: local mock turns, direct dispatch, original promise identity, resumed progress through the original deadline, rendered labels, extension updates, visibility and retry controls covered in fixtures. Executing assigned focused suites next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:91% -->

2026-12-30T02:25:52.933Z run — Assigned four-file Vitest run: 128 passed, one fixture failure in `interactive-tui.test.ts` (recover). 89%: adding visible working defaults to the shared stub exposed a Working row during the prior retry fixture’s unfinished turn; that fixture checks empty status before agent_end. All new tests and other suites passed. Scope visible working setup to the new tests and rerun; no production change needed for this result, no deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-3:89% -->

2026-12-30T02:25:52.933Z run — Restored hidden-by-default behavior of `interactive-tui.test.ts`’s live transcript stub, explicitly enabling visibility in the working-label test. Added SDK route call counts and message history checks, wrapped long production lines. 92%: isolated the fixture-only difference and reviewed all edited sites; repeating the original four-file command next. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-4:92% -->

2026-12-30T02:25:52.933Z run — Rerun: interactive recovery fixed; 126 passed, 3 new SDK assertion failures. 89%: routine test assumptions confirmed by actual system-message prefix and installed `@vitest/spy` lines 179–184 (`vi.fn(mock)` returns its input). Use an independent provider wrapper and check only history appended after dispatch. No production changes, deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-5:89% -->

2026-12-30T02:25:52.933Z run — Updated `test/sdk-stream-options.test.ts` to separate provider spy from dispatch spy and compare post-dispatch messages. 92%: both failed assumptions addressed with focused test-only edits; rerunning the four files. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-6:92% -->

2026-12-30T02:25:52.933Z run — Stage 7 completed. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/sdk-stream-options.test.ts test/interactive-mode-status.test.ts test/interactive-tui.test.ts test/suite/response-watchdog.test.ts` passed 129 tests in 4 files. Rechecked all five edited code/test files. 94%: local SDK turns and rendered UI tested separately, including raw-only recovery, callback promise and count, observer failure, no retry, direct-request silence, visibility, label restoration and Escape. No provider network, deviations, blockers or remaining stage 7 work. Only the five listed files and this ledger changed by this worker; broader checks and other stages stay with parent. Run minimum 89%.
<!-- implementationsubagent-confidence:current:final:94% -->

## Parent integration and verification

The approved 3-minute waiting notice and 10-minute no-progress fallback replace the original 180-second stop. Updated all integration timings, `packages/coding-agent/docs/settings.md`, and the selected-worker loopback fixture (only that test overrides its independent HTTP timeout). Reviewed the two-stage watchdog, request wiring, UI and worker behavior. Corrected terminal cancellation with queued input, including mixed transient failures, cleanup after persistence failure, restored transcript suppression, worker loop detection across discarded attempts, repeated text with separate line breaks, and snapshot preservation across intervening audit metadata. The required-report proof still requires a fresh successful send with unaltered evidence.

Final verification: 745 tests passed in 21 focused coding-agent suites, including all changed tests. `npm run check`, `npm run build:offline`, and `git diff --check` passed. Used deterministic clocks, faux streams and local loopback fixtures, not live providers. The combined branch remains uncommitted and unpublished.
