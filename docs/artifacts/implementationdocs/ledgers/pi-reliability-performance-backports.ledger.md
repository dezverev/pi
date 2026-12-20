# Pi reliability and immediate performance backports — progress ledger

Design (read-only): `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md`

## Piece 1 — OpenAI Responses tool-call replay

### 2026-12-20T23:23:31Z — Initial, in progress
<!-- implementationsubagent-confidence:566ec7e3-826e-40b7-b77f-3fcd43880013:initial:94% -->

Read the complete design; no prior ledger existed. Reviewed `69a6993486` and local replay construction. Both call kinds share a bounded rendering path, the length exception is explicit, and the requested local Vitest runner is present. Only this ledger changed so far. Next: cover completed and truncated calls, implement conditional replay status in `packages/ai/src/api/openai-responses-shared.ts`, then run the four assigned test files from `packages/ai`. No deviations or blockers.

### 2026-12-20T23:24:53Z — Regression reproduced, in progress
<!-- implementationsubagent-confidence:566ec7e3-826e-40b7-b77f-3fcd43880013:milestone-1:95% -->

Added `packages/ai/test/openai-responses-tool-call-replay.test.ts` and updated `packages/ai/test/constrained-sampling.test.ts`. Ran the assigned four-file Vitest command before the fix: 11 passed, 4 failed as expected, all on missing completed status. Strict comparison confirms the length-limited case already omits status. The local `stopReason` distinguishes `stop` and `toolUse` from non-complete turns. Next: share fields across both replay items and mark only those two completed turn types. No blockers.

### 2026-12-20T23:25:29Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:566ec7e3-826e-40b7-b77f-3fcd43880013:milestone-2:96% -->

Updated `packages/ai/src/api/openai-responses-shared.ts` in `renderResponsesTranscript`. The shared fields now include status only for `toolUse` or `stop`, unlike the unconditional upstream patch, as required by the local design. Reviewed the diff and new test: ID and namespace filtering and each input serializer remain intact. Scoped `git diff --check` passed for the tracked files. The failing assertions directly cover the change; rerun the focused command next. No deviations or blockers.

### 2026-12-20T23:25:58Z — Piece 1 completed
<!-- implementationsubagent-confidence:566ec7e3-826e-40b7-b77f-3fcd43880013:final:98% -->

From `packages/ai`: `node ../../node_modules/vitest/dist/cli.js --run test/openai-responses-tool-call-replay.test.ts test/constrained-sampling.test.ts test/openai-responses-message-id.test.ts test/openai-responses-foreign-toolcall-id.test.ts` — 4 files, all 15 tests passed. The pre-fix failures are resolved. Both replay forms retain their payloads and completion status even with a tool execution error, omit status on length limits, and preserve same-model and cross-model ID/namespace handling. Minimum confidence: 94%. No deviations, remaining Piece 1 work, or blockers. Integration and changelogs remain with the parent.

## Piece 2 — Excluded shell command accounting

### 2026-12-20T23:27:09Z — Initial, in progress
<!-- implementationsubagent-confidence:1f9dd147-95df-4915-b74a-a9dd9bee9fd6:initial:96% -->

Read the full design at `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md` and the prior ledger. Reviewed `e73029b8e4` and the local files. The optional flag already controls `convertToLlm`; a single `estimateTokens` branch handles the matching context estimates. The focused Vitest CLI is present. Only the ledger changed so far. Next: reproduce the discrepancy with an anchored estimate, apply the guard, and rerun `test/compaction.test.ts` without live services. No deviations or blockers.

### 2026-12-20T23:27:31Z — Regression reproduced, in progress
<!-- implementationsubagent-confidence:1f9dd147-95df-4915-b74a-a9dd9bee9fd6:milestone-1:97% -->

Added the regression in `packages/coding-agent/test/compaction.test.ts`. Pre-fix focused run: 26 passed, 2 live tests skipped, 1 expected failure. Both ordinary cases (flag omitted and false) correctly added 202 trailing tokens; the excluded case also added 202 instead of 0. The failure isolates the unguarded shell branch. Next: return zero there when the flag is true. No blockers.

### 2026-12-20T23:27:49Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:1f9dd147-95df-4915-b74a-a9dd9bee9fd6:milestone-2:97% -->

Updated `packages/coding-agent/src/core/compaction/compaction.ts` to skip excluded `bashExecution` messages before measuring command and output. The scoped diff matches the upstream behavior, leaves the ordinary calculation unchanged, and passes `git diff --check`. Next: rerun the focused test file. No deviations or blockers.

### 2026-12-20T23:28:02Z — Piece 2 completed
<!-- implementationsubagent-confidence:1f9dd147-95df-4915-b74a-a9dd9bee9fd6:final:99% -->

From `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/compaction.test.ts` — 27 passed, 2 live-service tests skipped by design. The pre-fix failure is resolved: excluded output adds 0 trailing tokens and ordinary messages still add 202 with either an omitted or false flag. Minimum confidence: 96%. No deviations, remaining Piece 2 work, or blockers. Parent owns integration checks and changelogs.

## Piece 3 — Large self-rendered tool results

### 2026-12-20T23:29:18Z — Initial, in progress
<!-- implementationsubagent-confidence:33077fb7-815b-442c-bb18-461dfc844060:initial:96% -->

Read the full design at `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md` and prior ledger. Reviewed `5b5be2c316` and both local files. The unbounded content spread matches upstream, and the existing self-rendered fixture and available Vitest CLI provide a focused regression path. Only the ledger changed so far. Next: reproduce the overflow with 200,000 numbered result rows, verify spacer and call placement, then replace the spread and rerun the assigned test file. No deviations or blockers.

### 2026-12-20T23:29:41Z — Regression reproduced, in progress
<!-- implementationsubagent-confidence:33077fb7-815b-442c-bb18-461dfc844060:milestone-1:98% -->

Added the self-rendered regression in `packages/coding-agent/test/tool-execution-component.test.ts`. Pre-fix focused Vitest run: 41 passed, only the new test failed as expected with `RangeError: Maximum call stack size exceeded` at `ToolExecutionComponent.render` line 252, `lines.push(...contentLines)`. The test exceeds the engine limit on this runner. Next: append each content line individually, leaving layout and image handling intact. No deviations or blockers.

### 2026-12-20T23:29:56Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:33077fb7-815b-442c-bb18-461dfc844060:milestone-2:98% -->

In `packages/coding-agent/src/modes/interactive/components/tool-execution.ts` replaced only the self-rendered content spread with a single-line-at-a-time loop. The diff preserves the leading spacer, content height, empty case and image layout. Scoped `git diff --check` passed. The pre-fix failure directly exercises this loop's location. Next: rerun the assigned Vitest file. No deviations or blockers.

### 2026-12-20T23:30:06Z — Piece 3 completed
<!-- implementationsubagent-confidence:33077fb7-815b-442c-bb18-461dfc844060:final:99% -->

From `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/tool-execution-component.test.ts` — all 42 tests passed. The formerly crashing path rendered the leading blank row, call, and all 200,000 result rows in exact order. Existing empty self-rendered output still takes no space. Minimum confidence: 96%. No deviations, remaining Piece 3 work, or blockers. Parent owns integration checks and changelogs.

## Piece 4 — Terminal hyperlink growth

### 2026-12-20T23:31:46Z — Initial, in progress
<!-- implementationsubagent-confidence:ec0cf75e-d1f0-4b96-a631-278a996912b4:initial:96% -->

Read the complete design at `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md`, prior ledger, `6ca01d1e93` and all four assigned TUI files. The OSC 8 builder is isolated from Sixel; Markdown already has a non-clickable fallback for distinct labels. Node is available, and the assigned tests cover both paths with controllable capabilities. Only the ledger changed so far. Next: reproduce oversized bare and labeled links, check the 8192/8193 boundary, apply the cap and reuse the Markdown fallback, then run both focused files. No deviations or blockers.

### 2026-12-20T23:32:25Z — Regression reproduced, in progress
<!-- implementationsubagent-confidence:ec0cf75e-d1f0-4b96-a631-278a996912b4:milestone-1:97% -->

Added enabled-hyperlink tests in `packages/tui/test/markdown.test.ts` and the exact boundary test in `packages/tui/test/terminal-image.test.ts`. Pre-fix focused run: 190 passed and only the 3 new tests failed as expected. Both giant links emitted OSC 8; the builder wrapped 8192 correctly but also emitted OSC 8 at 8193. Next: share a length predicate between the builder and Markdown to preserve distinct destinations via the existing fallback. No deviations or blockers.

### 2026-12-20T23:32:47Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:ec0cf75e-d1f0-4b96-a631-278a996912b4:milestone-2:97% -->

Updated `packages/tui/src/terminal-image.ts` to return the original styled text above the limit and `packages/tui/src/components/markdown.ts` to use the same inclusive length check before hiding the destination. This adapts upstream to the design's labeled-link requirement. Scoped `git diff --check` passed; the diff leaves Sixel and all other image code unchanged. The three failures exercise the affected branches. Next: rerun the two focused files. No deviations or blockers.

### 2026-12-20T23:33:03Z — Piece 4 completed
<!-- implementationsubagent-confidence:ec0cf75e-d1f0-4b96-a631-278a996912b4:final:98% -->

From `packages/tui`: `node --test test/markdown.test.ts test/terminal-image.test.ts` — all 193 tests passed, none skipped. Verified normal and 8192-character destinations remain clickable, 8193 returns unchanged styled text, and giant Markdown links emit no OSC 8. The bare URL appears once with bounded output; the distinct label retains the full parenthesized destination. Sixel preservation was verified by diff, not a separate runtime test. Minimum confidence: 96%. No deviations, remaining Piece 4 work, or blockers. Parent owns integration checks and changelogs.

## Piece 5 — MCP numeric response and progress echoes

### 2026-12-20T23:34:26Z — Initial, in progress
<!-- implementationsubagent-confidence:755927f2-ad97-4d09-a6bb-f41b879e5870:initial:95% -->

Read the complete design at `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md`, prior ledger, `c717e647d1` and all five assigned MCP files. The client generates integer IDs; only the response and progress lookups and the SSE completion check need adapted matching. The two focused suites have in-memory fixtures and the Vitest CLI is present. Only the ledger changed so far. Next: reproduce canonical echoes and test noncanonical, unsafe and exact string IDs, then implement and rerun. No deviations or blockers.

### 2026-12-20T23:36:12Z — Regression reproduced, in progress
<!-- implementationsubagent-confidence:755927f2-ad97-4d09-a6bb-f41b879e5870:milestone-1:97% -->

Added regressions in `packages/mcp/test/client.test.ts` and `packages/mcp/test/streamable-http.test.ts`. Pre-fix focused run: 42 passed, 4 expected failures. The client used the later numeric duplicate instead of the string response; numeric SSE requests for 0, 1 and the maximum safe integer all resumed with GET. The deterministic fake-timer checks passed for exact string matches and for real mismatches requiring GET and a synthetic failure. Next: normalize only canonical safe nonnegative integer echoes for lookup and removal, and retain exact transport matching. No deviations or blockers.

### 2026-12-20T23:36:39Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:755927f2-ad97-4d09-a6bb-f41b879e5870:milestone-2:97% -->

Updated `packages/mcp/src/protocol/jsonrpc.ts` with a safe integer and decimal round-trip check. `packages/mcp/src/client.ts` uses it for pending lookup, cleanup and progress, and `packages/mcp/src/transports/streamable-http.ts` checks the exact ID before accepting a numeric echo. The scoped diff leaves outgoing IDs and incoming server requests unchanged; `git diff --check` passed. The safe range and exact-match guards adapt upstream as required. Next: rerun the assigned suites. No deviations or blockers.

### 2026-12-20T23:36:51Z — Piece 5 completed
<!-- implementationsubagent-confidence:755927f2-ad97-4d09-a6bb-f41b879e5870:final:98% -->

From `packages/mcp`: `node ../../node_modules/vitest/dist/cli.js --run test/client.test.ts test/streamable-http.test.ts` — both files passed, all 46 tests. Verified canonical response and progress echoes, pending cleanup, unchanged outgoing IDs, and rejection of noncanonical and unsafe aliases. Numeric 1 and exact string `"1"` each received only their SSE answer with no GET or synthetic failure; mismatched IDs exercised both failure signals. Minimum confidence: 95%. No deviations, remaining Piece 5 work, or blockers. Parent owns integration checks and changelogs.

## Piece 6 — Mermaid lexer fast path

### 2026-12-20T23:37:57Z — Initial, in progress
<!-- implementationsubagent-confidence:19628fd2-65d3-4e70-a242-74bea1eb7610:initial:97% -->

Read the full design at `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md`, prior ledger, `06e5d1f818` and both assigned files. The transformer has one lexer call behind existing mode and surface checks. The upstream prototype spy, local streaming helper and available Vitest CLI provide focused verification of skipped work and preserved rendering. Only the ledger changed so far. Next: reproduce the unnecessary call, add the case-insensitive guard and rerun the assigned test file. No deviations or blockers.

### 2026-12-20T23:38:20Z — Regression reproduced, in progress
<!-- implementationsubagent-confidence:19628fd2-65d3-4e70-a242-74bea1eb7610:milestone-1:98% -->

Added the lexer spy regression in `packages/coding-agent/test/mermaid.test.ts`. Pre-fix focused run: 11 passed, only the new test failed as expected. Streaming prose with a TypeScript fence was returned unchanged but passed to `Marked.prototype.lexer` once. The same test checks for an actual lexer call and diagram output on an uppercase fence. Next: guard the lexer with the case-insensitive language check. No deviations or blockers.

### 2026-12-20T23:38:34Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:19628fd2-65d3-4e70-a242-74bea1eb7610:milestone-2:98% -->

In `packages/coding-agent/src/modes/interactive/components/mermaid.ts`, extended the early return with `!/mermaid/i.test(markdown)` after the existing mode and surface checks. The diff preserves the token checks and renderer for all candidates, including uppercase names, and `git diff --check` passed for both assigned files. Next: rerun the focused test. No deviations or blockers.

### 2026-12-20T23:38:44Z — Piece 6 completed
<!-- implementationsubagent-confidence:19628fd2-65d3-4e70-a242-74bea1eb7610:final:99% -->

From `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/mermaid.test.ts` — all 12 tests passed. The regression verifies zero lexer calls and unchanged output for streaming text without the name, and a lexer call with the uppercase `MERMAID` block that renders the expected Start-to-Done diagram. Minimum confidence: 97%. No deviations, remaining Piece 6 work, or blockers. Parent owns integration checks and changelogs.

## Piece 7 — Per-frame session-name and visible-width caches

### 2026-12-20T23:40:04Z — Initial, in progress
<!-- implementationsubagent-confidence:c352d9b4-bc55-48b3-b806-6df8ed19879d:initial:95% -->

Read the complete design at `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md`, prior ledger, `8577533cf1` and the existing assigned files. The fork replaces the entry array on load, new session and branch extraction; its only in-place removal is the failed-write pop. The shared TUI segmenter and session entry reads can expose skipped work in the two requested local test runners. Only this ledger changed so far. Next: add the missing session-name test and a width-cache boundary test, reproduce the costs, implement and rerun. No deviations or blockers.

### 2026-12-20T23:41:11Z — Repeated work reproduced, in progress
<!-- implementationsubagent-confidence:c352d9b4-bc55-48b3-b806-6df8ed19879d:milestone-1:97% -->

Added `packages/coding-agent/test/session-manager/session-name.test.ts` and extended `packages/tui/test/visible-width.test.ts`. Each assigned command passed 4 tests with 1 expected pre-fix failure: the covered entry was visited 3 times instead of 1, and the first of 4096 lines needed fresh segmentation. The clear, rename, failed-write slot reuse, file switch, new session and branch cases passed before the optimization. Next: cache by array identity and covered length, drop the answer on rollback and raise the width capacity without changing eviction. No deviations or blockers.

### 2026-12-20T23:41:50Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:c352d9b4-bc55-48b3-b806-6df8ed19879d:milestone-2:97% -->

Updated `packages/coding-agent/src/core/session-manager.ts` to return a cached name immediately for unchanged entries, search just the new suffix in reverse and invalidate on rollback, array replacement or shrinkage. Updated `packages/tui/src/utils.ts` to allow 4096 entries with the FIFO logic untouched. Reviewed the diff and new test; scoped `git diff --check` passed for tracked files. Both reproduced failures exercise the changed paths. Next: rerun both focused files. No deviations or blockers.

### 2026-12-20T23:42:13Z — Piece 7 completed
<!-- implementationsubagent-confidence:c352d9b4-bc55-48b3-b806-6df8ed19879d:final:98% -->

From `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/session-manager/session-name.test.ts` — all 5 passed. Verified one read of the covered entry across three lookups, latest rename and clear, same-length file replacement, new session, branch extraction and failed-write slot reuse. From `packages/tui`: `node --test test/visible-width.test.ts` — all 5 passed. The oldest of 4096 non-ASCII lines hits without segmentation, then insertion evicts it rather than the second line. Both pre-fix failures resolved. Minimum confidence: 95%. No deviations, remaining Piece 7 work, or blockers. Parent owns integration checks and changelogs.

## Piece 8 — Shared Editor and Input undo retention

### 2026-12-20T23:43:48Z — Initial, in progress
<!-- implementationsubagent-confidence:b78179a8-681b-4965-be2e-383131f4cbb7:initial:97% -->

Read the full design at `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-reliability-performance-backports.md` and prior ledger. Reviewed `0bad8ee514`, `packages/tui/src/undo-stack.ts` and both consumers. One shared push path owns snapshot cloning; Node is available to check the exact count, order, state isolation and reset alongside the existing component suites. Only the ledger changed so far. Next: reproduce unbounded retention, cap successful pushes and rerun the assigned tests. No deviations or blockers.

### 2026-12-20T23:44:19Z — Regression reproduced, in progress
<!-- implementationsubagent-confidence:b78179a8-681b-4965-be2e-383131f4cbb7:milestone-1:98% -->

Added `packages/tui/test/undo-stack.test.ts`. Pre-fix focused run: 239 passed, only the overflow test failed as expected, with 1001 retained instead of 1000. Deep detachment, failed clone at capacity, clear and reuse, Editor and Input passed. Next: remove the oldest snapshot after a successful push so a failed clone cannot discard history. No blockers.

### 2026-12-20T23:44:35Z — Implementation complete, validation pending
<!-- implementationsubagent-confidence:b78179a8-681b-4965-be2e-383131f4cbb7:milestone-2:98% -->

Updated `packages/tui/src/undo-stack.ts` to shift the oldest entry only when the cloned push exceeds the module-local 1000 limit. Unlike upstream's pre-push eviction, this preserves the verified behavior on clone failure. Reviewed the source diff and new test; scoped `git diff --check` passed for the tracked source. Pop and clear are unchanged. Next: rerun the three assigned test files. No design deviations or blockers.

### 2026-12-20T23:44:48Z — Piece 8 completed
<!-- implementationsubagent-confidence:b78179a8-681b-4965-be2e-383131f4cbb7:final:99% -->

From `packages/tui`: `node --test test/undo-stack.test.ts test/editor.test.ts test/input.test.ts` — all 240 tests passed, none skipped. The regression now retains exactly 1000 snapshots after each overflow and returns every step from 1004 down to 5, then `undefined`. Deep cloning, failed-clone state preservation, clear and reuse, Editor submit reset and both component undo suites passed. Minimum confidence: 97%. No design deviations, remaining Piece 8 work or blockers. Parent owns integration checks and changelogs.
