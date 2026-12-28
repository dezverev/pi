# Parallel task reservations ledger

## 2026-12-28T23:19:49.772Z — Piece 1: generic parallel deferral (in progress)

Design: `docs/artifacts/implementationdocs/parallel-task-reservations.md` (read in full, read-only). Ledger previously absent. Read `AGENTS.md`, `packages/agent/src/{types,agent-loop}.ts` and `packages/agent/test/agent-loop.test.ts` in full; initial scoped diff empty.

Initial confidence 95%: bounded change to the existing parallel scheduler, with shared abort and finalization path and mock loop fixtures for deterministic focused checks. Only this ledger created so far. Next: group prepared work, preserve source-indexed outcomes, add regressions and run package-local Vitest on `test/agent-loop.test.ts`. No deviations or blockers. Parent owns integration and repo checks.
<!-- implementationsubagent-confidence:current:initial:95% -->

2026-12-28T23:21:20Z — Piece 1 in progress. Added `AgentTool.deferInParallel` in `packages/agent/src/types.ts` and grouped prepared closures in `packages/agent/src/agent-loop.ts`. Scoped diff confirms shared execution/abort handling, indexed outcomes for all paths and no change to sequential dispatch or aggregation. Confidence 95%: ordering is explicit and both groups await end events. Focused regression tests and execution remain; no blockers or deviations.
<!-- implementationsubagent-confidence:current:milestone-1:95% -->

2026-12-28T23:22:33Z — Piece 1 validating. `packages/agent/test/agent-loop.test.ts` now covers mixed and deferred-only concurrency, lifecycle/result order, cancellation, failed siblings with an immediate error, termination and both sequential modes. Scoped `git diff --check` passed; diff limited to these tests and scheduler/type edits. Confidence 95%: tests exercise the loop with deterministic microtask boundaries, no external provider. Next: requested Vitest run. No deviations or blockers.
<!-- implementationsubagent-confidence:current:milestone-2:95% -->

2026-12-28T23:22:46Z — Piece 1 completed. From `packages/agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/agent-loop.test.ts` passed 49/49 tests, including six new cases. Final confidence 97%: focused executable checks cover both concurrent groups, execution once, source order, abort, error, termination and sequential paths; scoped diff confirms generic core-only behavior. Minimum 95%. No deviations, blockers or remaining piece 1 work. Pieces 2–3 and repository checks remain with parent.
<!-- implementationsubagent-confidence:current:final:97% -->

## 2026-12-28T23:23:20.238Z — Piece 2: native direct launcher and session regressions (in progress)

Read `docs/artifacts/implementationdocs/parallel-task-reservations.md` in full (read-only), prior ledger, project rules, `packages/coding-agent/src/core/subagents/task-tools.ts`, suite harness and focused session fixture/expiry examples. Initial confidence 94%: direct launcher accepts the existing hint; the faux session, manager events and controlled Date clock provide a bounded way to verify timing, dispatch, retrieval and cancellation. Scoped status clean; only ledger changed. Next: edit launcher/guidance and add focused suite coverage, then run the three assigned Vitest files. No blockers or deviations; parent owns docs and full checks.
<!-- implementationsubagent-confidence:current:initial:94% -->

2026-12-28T23:27:12Z — Piece 2 in progress. Added `deferInParallel` and launch-only advice in `packages/coding-agent/src/core/subagents/task-tools.ts`; scoped `git diff --check` passed. Confidence 94%: the diff leaves reservation, transaction, manual and script execution paths untouched. Read the small existing `packages/coding-agent/test/suite/agent-session-foreground-result.test.ts` in full: its harness already exercises both foreground and direct launches. Reuse this focused fixture instead of duplicating setup in a new file and include it in the requested Vitest run. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:94% -->

2026-12-28T23:28:37Z — Piece 2 validating. Added mixed-launch success and parent-abort tests in `packages/coding-agent/test/suite/agent-session-foreground-result.test.ts`. Confidence 93%: tests drive native tools via the existing faux harness, advance `Date.now()` 92s during the foreground worker, track manager reservations, child counts and report acknowledgment, and check cancellation before any reserve call. Scoped `git diff --check` passed. Next: focused Vitest run including the two existing rollback/expiry suites. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:93% -->

2026-12-28T23:29:05Z — Piece 2 completed. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/suite/agent-session-subagents.test.ts test/subagent-task-tools.test.ts test/suite/agent-session-foreground-result.test.ts` passed 375/375 tests across all three files. Final scoped diff reviewed: only launcher/guidance and two faux session cases changed. Final confidence 97%: direct execution checks cover the long foreground sibling, zero early reserves, two distinct single-child completions, retrieval and acknowledgment, and cancellation without any reserve; existing invalid-batch, expiry and hook tests passed. Minimum 93%. No blockers or remaining piece 2 work. Parent retains integration, docs, changelogs and full checks.
<!-- implementationsubagent-confidence:current:final:97% -->
