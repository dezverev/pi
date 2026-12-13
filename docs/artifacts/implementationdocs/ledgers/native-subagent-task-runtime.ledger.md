# Native subagent task runtime ledger

Design (read-only): `docs/artifacts/implementationdocs/native-subagent-task-runtime.md`

## 1a — Legacy provider fixture

<!-- implementationsubagent-confidence:d080a71d-4c23-445a-a68c-3707297417f4:initial:91% -->
2026-12-13 02:55 UTC — In progress. Read complete design; no prior ledger. Only this ledger created. Bounded test-only change: existing suite start() and faux callbacks expose provider transcripts; capture first and follow-up prompts/declarations, assert actual command behavior, then run the focused suite with HF_TOKEN unset. No blockers or deviations.

<!-- implementationsubagent-confidence:d080a71d-4c23-445a-a68c-3707297417f4:milestone-1:90% -->
2026-12-13 02:57 UTC — `packages/coding-agent/test/suite/agent-session-subagents.test.ts` now exercises five status commands, catalog, routing and negative task checks. Focused Vitest run: 71 passed, 1 skipped. Reporter suppressed baseline digest output; use assertion diff for capture before pinning and rechecking.

<!-- implementationsubagent-confidence:d080a71d-4c23-445a-a68c-3707297417f4:milestone-2:92% -->
2026-12-13 02:58 UTC — Intentional empty baseline comparison produced only the expected fixture mismatch (70 passed, one conditional Rust skip). Both requests had identical normalized SHA-256, nine tools in order, system/user then system/user/assistant/user. Pin and repeat focused run to confirm cross-session stability.

<!-- implementationsubagent-confidence:d080a71d-4c23-445a-a68c-3707297417f4:final:94% -->
2026-12-13 02:58:27 UTC — 1a completed. Final `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts` from `packages/coding-agent/`: 71 passed, 1 optional rust-analyzer skip. Stable digest across fresh runs covers effective system text and ordered declarations including specialist schemas; explicit assertions cover routing, transcript roles, command status and absence of task surfaces. Scripted faux traffic tests exposure, not model judgment or cross-platform parity.

Complementary existing tests in the changed suite: live scout model/progress and restored result history/usage; failed shutdown and cancelled scout usage; implementation writes, ledger and nested scout usage; debugger evidence isolation and parent scout/shell restrictions; three fresh vetting lenses with nested profile and partial evidence on lens failure; implementation-mode branch restoration and toggle/exclusion commands. Only the suite and this ledger changed. No runtime changes, paid requests, deviations or blockers. Later stages and broader release gates remain outside 1a.

## 1b — Settings authority only

<!-- implementationsubagent-confidence:9e086d76-c1a8-4f44-9472-81911018d558:initial:91% -->
2026-12-13 03:01 UTC — In progress. Read full design and prior ledger. Global accessor, locked storage and scoped errors provide bounded seams for frozen startup, strict reload and verified saves. Plan settings schema/defaults/manager and focused settings-manager tests only; no commands or session changes. No blockers.

<!-- implementationsubagent-confidence:9e086d76-c1a8-4f44-9472-81911018d558:milestone-1:90% -->
2026-12-13 03:03 UTC — Added schema/defaults and manager snapshot, diagnostics, queued readback-verified patch and fresh preflight. Raw merged settings also need project/override filtering; cover that and storage failure paths in tests next. No deviations.

<!-- implementationsubagent-confidence:9e086d76-c1a8-4f44-9472-81911018d558:milestone-2:91% -->
2026-12-13 03:04 UTC — Filtered merged preferences; added file-backed and injected-storage tests to `packages/coding-agent/test/settings-manager.test.ts`. Cases exercise bounds, project isolation, fresh reads, immutable snapshots, save failures and dormant preservation. Ready for focused Vitest.

<!-- implementationsubagent-confidence:9e086d76-c1a8-4f44-9472-81911018d558:final:93% -->
2026-12-13 03:05 UTC — Completed settings authority only. From `packages/coding-agent`, `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/settings-manager.test.ts`: 61 passed. Executable evidence covers cold fallback and reload refusal, verified saves and authority isolation; unreadable storage simulated. Changes: `src/core/settings-{defaults,schema,manager}.ts`, test above and ledger. No blockers or deviations. Session integration, commands and wider release checks remain with parent.

## 1b — Generation activation plumbing

<!-- implementationsubagent-confidence:7338cf3b-869c-4014-8c56-f90421822a67:initial:90% -->
2026-12-13 03:07 UTC — In progress against `docs/artifacts/implementationdocs/native-subagent-task-runtime.md`; read full design and ledger. SDK, child and CLI factories converge on AgentSession; reload can defer UI reset via callback. Runtime suite supports focused replacement and failure tests alongside legacy fixture and root tsc. No code edits or blockers yet.

<!-- implementationsubagent-confidence:7338cf3b-869c-4014-8c56-f90421822a67:milestone-1:89% -->
2026-12-13 03:08 UTC — `packages/coding-agent/src/{main,core/{agent-session,agent-session-runtime,agent-session-services,sdk,subagents/child},modes/interactive/interactive-mode}.ts`: host forwarding, worker legacy defaults, gated reload and deferred UI reset in place. All host reload routes use session.reload. Next: exercise frozen publication, veto, restart and replacement, then tsc.

<!-- implementationsubagent-confidence:7338cf3b-869c-4014-8c56-f90421822a67:milestone-2:89% -->
2026-12-13 03:11 UTC — Added host matrix, verified-save, replacement, preflight, race and failure cases to `packages/coding-agent/test/suite/agent-session-runtime.test.ts`. Duplicate helper edit anchor resolved with unique context. Focused suite and typecheck ready.

<!-- implementationsubagent-confidence:7338cf3b-869c-4014-8c56-f90421822a67:milestone-3:92% -->
2026-12-13 03:11 UTC — Both focused suites passed (94 passed, one skip), root tsc --noEmit passed. Strengthen UI veto coverage via actual interactive handler with stubbed editor host; retain pre-yield editor capture.

<!-- implementationsubagent-confidence:7338cf3b-869c-4014-8c56-f90421822a67:final:93% -->
2026-12-13 03:12 UTC — Completed 1b generation plumbing. Final `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-runtime.test.ts test/suite/agent-session-subagents.test.ts` from `packages/coding-agent`: 95 passed, 1 skipped; root `env -u HF_TOKEN node node_modules/typescript/bin/tsc --noEmit --pretty false` passed. Includes interactive handler veto without terminal, legacy fixture and SDK host matrix; CLI wiring typechecked, not launched. No blockers/deviations. Manager busy checks, cache lifecycle, controls and dispatch remain later pieces.

## 1c — Standalone manager

<!-- implementationsubagent-confidence:e495bd1b-c608-4430-9729-d50d75a99546:initial:90% -->
2026-12-13 03:13 UTC — In progress. Read full design `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. New standalone module and test only; existing role union, injected guard, fake timers and deferred workers provide focused validation. No blockers.

<!-- implementationsubagent-confidence:e495bd1b-c608-4430-9729-d50d75a99546:milestone-1:88% -->
2026-12-13 03:15 UTC — Initial `packages/coding-agent/src/core/subagents/task-manager.ts` lifecycle in place. Review flagged stale fence release and reservation closures retaining execution references; harden before fake-clock checks. No scope change.

<!-- implementationsubagent-confidence:e495bd1b-c608-4430-9729-d50d75a99546:milestone-2:89% -->
2026-12-13 03:17 UTC — Single-use fence and ID-only ticket implemented. Added `packages/coding-agent/test/subagent-task-manager.test.ts` for admission, drain, races, nested workers, events, waits and retention. Ready for supplied checks.

<!-- implementationsubagent-confidence:e495bd1b-c608-4430-9729-d50d75a99546:milestone-3:88% -->
2026-12-13 03:17 UTC — Vitest 13 passed. Root tsc TS1294 at task-manager.ts:170–171: constructor parameter properties incompatible with erasableSyntaxOnly. Use ordinary class fields and repeat both checks.

<!-- implementationsubagent-confidence:e495bd1b-c608-4430-9729-d50d75a99546:milestone-4:90% -->
2026-12-13 03:17 UTC — Replaced parameter properties, kept reservations busy through guard release, limited metadata to reason codes. Added foreground abort vs completed sibling and descendant-held lease test. Ready for final validation.

<!-- implementationsubagent-confidence:e495bd1b-c608-4430-9729-d50d75a99546:final:92% -->
2026-12-13 03:18 UTC — 1c completed. HF_TOKEN unset: from packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/subagent-task-manager.test.ts` passed 14/14; root `node node_modules/typescript/bin/tsc --noEmit` passed. Fake clock and promise checks exercise manager state and negative paths with injected guard, not production adapters. Only two new files above and ledger changed; no deviations/blockers. Owner lease integration, real role guard, hooks and delivery verification remain later pieces.

## 1c.1 — Owner lifecycle scope review

<!-- implementationsubagent-confidence:9072885a-1525-42c2-b803-1a9cadeb0f13:initial:79% -->
2026-12-13 03:20:13 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. Scope exceeds a single medium-to-small piece: raw synchronous SessionManager lease, cache replay cancellation/receipt drain, AgentSession generation publication/navigation and runtime replacement/quit have independently testable state and failure paths. Stopped before implementation under decomposition rule.

<!-- implementationsubagent-confidence:9072885a-1525-42c2-b803-1a9cadeb0f13:final:79% -->
2026-12-13 03:20:13 UTC — Needs decomposition. Only this ledger changed; no implementation or checks run. Request raw lease and movement tests first, then cache drain with fake clock, session generation integration, and runtime transition/quit fences with copy and shutdown tests. All acceptance work remains pending narrower assignment; no other deviations.

## 1c.1 — Raw SessionManager lease

<!-- implementationsubagent-confidence:3b05f10e-4c67-4209-b4a2-16b848769e36:initial:91% -->
2026-12-13 03:30 UTC — In progress. Read full design `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Six movement paths and nested file initialization identified. Private synchronous operations allow capability-only access without ambient authorization. Plan focused in-memory tests and root tsc. No blockers.

<!-- implementationsubagent-confidence:3b05f10e-4c67-4209-b4a2-16b848769e36:milestone-1:90% -->
2026-12-13 03:31 UTC — Edit tool rejected overlapping index anchors without changes. Confirmed all three call sites; merge anchors and proceed with private methods.

<!-- implementationsubagent-confidence:3b05f10e-4c67-4209-b4a2-16b848769e36:milestone-2:91% -->
2026-12-13 03:31 UTC — `packages/coding-agent/src/core/session-manager.ts` now checks per-lease identity at each private operation, including nested new-session paths. No ambient unlock. Next exercise raw, leased, stale and reentrant paths.

<!-- implementationsubagent-confidence:3b05f10e-4c67-4209-b4a2-16b848769e36:milestone-3:91% -->
2026-12-13 03:32 UTC — Added `packages/coding-agent/test/session-manager/movement-lease.test.ts` with all six operations, legacy comparison, revocation and deferred denial. Ready for focused checks.

<!-- implementationsubagent-confidence:3b05f10e-4c67-4209-b4a2-16b848769e36:final:94% -->
2026-12-13 03:32 UTC — Completed raw lease only. HF_TOKEN unset: `node ../../node_modules/vitest/dist/cli.js --run test/session-manager/movement-lease.test.ts` from packages/coding-agent passed 5/5; root `node node_modules/typescript/bin/tsc --noEmit` passed. In-memory tests cover movement and missing-file initialization, not persisted file migration. Only files above and ledger changed; no blockers/deviations. Session integration and cache lifecycle remain separate.

## 1c.1 — Cache replay drain

<!-- implementationsubagent-confidence:b0db52c2-354f-40fb-a812-85b68ce260ea:initial:91% -->
2026-12-13 03:33 UTC — In progress. Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. ActiveRun identity and fakeRuntime support stale callback, delayed response and receipt tests. Only cache-warmer source/test and ledger planned; integration deferred.

<!-- implementationsubagent-confidence:b0db52c2-354f-40fb-a812-85b68ce260ea:milestone-1:89% -->
2026-12-13 03:34 UTC — `packages/coding-agent/src/core/cache-warmer.ts` now fences delayed starts, checks prefix identity and tracks replay completion through accounting. Review concurrent drains and delayed post-response checks in fake-clock tests next.

<!-- implementationsubagent-confidence:b0db52c2-354f-40fb-a812-85b68ce260ea:milestone-2:90% -->
2026-12-13 03:35 UTC — Added abort-aware prefix checks, overlapping drain fence and `packages/coding-agent/test/cache-warmer.test.ts` cases for delayed callbacks, fresh replay, late decisions and racing receipts. Ready for focused validation.

<!-- implementationsubagent-confidence:b0db52c2-354f-40fb-a812-85b68ce260ea:final:93% -->
2026-12-13 03:35 UTC — Completed cache drain API only. HF_TOKEN unset: `node ../../node_modules/vitest/dist/cli.js --run test/cache-warmer.test.ts` from packages/coding-agent passed 16/16; root `node node_modules/typescript/bin/tsc --noEmit` passed. Eligible fake replay and deferred results verify stale suppression and one receipt before drain resolves. No deviations or blockers; lifecycle callers and real provider behavior outside this piece.

## 1c.1 — AgentSession generation ownership

<!-- implementationsubagent-confidence:11a0344d-7f6c-4c2d-9521-d110df3a7635:initial:90% -->
2026-12-13 03:37 UTC — In progress. Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Existing lease, manager fence and replay drain fit session lifecycle and real runtime suite. Plan AgentSession and runtime suite only; runtime caller wiring deferred. No blockers.

<!-- implementationsubagent-confidence:11a0344d-7f6c-4c2d-9521-d110df3a7635:milestone-1:89% -->
2026-12-13 03:39 UTC — First source edit rejected (duplicate cache type anchor); use exact indentation to distinguish config and field. No changes applied. SDK warming starts synchronously; session owns invalidation via drain.

<!-- implementationsubagent-confidence:11a0344d-7f6c-4c2d-9521-d110df3a7635:milestone-2:89% -->
2026-12-13 03:39 UTC — `packages/coding-agent/src/core/agent-session.ts` now leases managed generations, gates navigation/reload and defers disposal through drain. Next test veto, publication, cache invalidation and cleanup with real sessions.

<!-- implementationsubagent-confidence:11a0344d-7f6c-4c2d-9521-d110df3a7635:milestone-3:89% -->
2026-12-13 03:40 UTC — Added host, reservation, veto, generation, stale replay and shutdown receipt cases to `packages/coding-agent/test/suite/agent-session-runtime.test.ts`. Ready for requested suites and root typecheck.

<!-- implementationsubagent-confidence:11a0344d-7f6c-4c2d-9521-d110df3a7635:milestone-4:87% -->
2026-12-13 03:41 UTC — Root tsc passed. Suites: 95 passed, 1 skipped, three new assertions failed: navigation targets user parent (not necessarily null); manager rejects cancelled foreground completion (task-manager.ts:587). Correct test expectations and recheck.

<!-- implementationsubagent-confidence:11a0344d-7f6c-4c2d-9521-d110df3a7635:milestone-5:91% -->
2026-12-13 03:42 UTC — Corrected expectations. 98 passed, 1 skipped; root tsc passed. Review: keep parent abort synchronous as well as task abort during delayed disposal; add immediate assertion and repeat validation.

<!-- implementationsubagent-confidence:11a0344d-7f6c-4c2d-9521-d110df3a7635:final:93% -->
2026-12-13 03:42 UTC — Completed AgentSession ownership only. Immediate parent abort confirmed alongside task abort and delayed accounting. HF_TOKEN unset: from packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-runtime.test.ts test/suite/agent-session-subagents.test.ts` 98 passed, 1 skipped; root `node node_modules/typescript/bin/tsc --noEmit` passed. Real managers and controlled tasks, no paid calls. Only source/test above and ledger changed. No deviations/blockers. Runtime callers must hold beginOwnerTransition through replacement and await shutdown before reuse; dispatch/child accounting deferred.

## 1c.1 — Runtime transition callers

<!-- implementationsubagent-confidence:a4200df0-42a8-4a95-b6a8-750f09321573:initial:90% -->
2026-12-13 03:44 UTC — In progress. Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Existing gate, manager shutdown and movement capability support guarded runtime transitions. Plan `packages/coding-agent/src/core/agent-session-runtime.ts`, runtime suite and ledger only. Deferred hook and task tests plus root check provide focused validation. No blockers.

<!-- implementationsubagent-confidence:a4200df0-42a8-4a95-b6a8-750f09321573:milestone-1:89% -->
2026-12-13 03:46 UTC — Runtime now holds gate across hooks, leases copy targets, drains before teardown and awaits shutdown. Review identified same-path import needs the drain outside copy condition. Next: fix that path and exercise busy/veto/races, generation changes and delayed quit cleanup. Repeated ledger anchor disambiguated.

<!-- implementationsubagent-confidence:a4200df0-42a8-4a95-b6a8-750f09321573:milestone-2:89% -->
2026-12-13 03:46 UTC — Fixed same-path drain. `packages/coding-agent/test/suite/agent-session-runtime.test.ts` covers busy methods, delayed veto, both fork variants and shutdown ordering; typed reload seam replaces prototype indexes. Ready for focused suite and root check.

<!-- implementationsubagent-confidence:a4200df0-42a8-4a95-b6a8-750f09321573:milestone-3:79% -->
2026-12-13 03:46:50 UTC — HF_TOKEN unset: from packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-runtime.test.ts` passed 31/31. Root `npm run check` stopped before tsc at check:ts-imports on pre-existing .js references in `src/core/subagents/task-manager.ts`, `test/session-manager/movement-lease.test.ts`, `test/subagent-task-manager.test.ts` (coding-agent). Fixes outside scope. Biome --write also formatted `packages/coding-agent/test/cache-warmer.test.ts` unexpectedly. Two informational private session index diagnostics remain, not interactive prototype accesses. Stopped per protocol.

<!-- implementationsubagent-confidence:a4200df0-42a8-4a95-b6a8-750f09321573:final:79% -->
2026-12-13 03:47 UTC — Blocked on required root validation. Preserved runtime source, suite, this ledger and root check formatting side effect. Parent must resolve out-of-scope imports, review cache test formatting and rerun checks including typechecking. No Git mutations.

## 1c.1 — Runtime transition validation recovery

<!-- implementationsubagent-confidence:19aaee83-fa5a-4dea-ab24-1fe738e28eb0:initial:92% -->
2026-12-13 03:52 UTC — In progress. Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Two test imports and two private accesses identified. Typed test seam and import fixes are bounded; four focused suites and root check provide direct validation. No implementation changes planned.

<!-- implementationsubagent-confidence:19aaee83-fa5a-4dea-ab24-1fe738e28eb0:milestone-1:92% -->
2026-12-13 03:52 UTC — Fixed `.ts` imports in `packages/coding-agent/test/{session-manager/movement-lease,subagent-task-manager}.test.ts` and typed both accesses in `packages/coding-agent/test/suite/agent-session-runtime.test.ts` preserving method receiver and usage signature. Ready for validation.

<!-- implementationsubagent-confidence:19aaee83-fa5a-4dea-ab24-1fe738e28eb0:milestone-2:94% -->
2026-12-13 03:52 UTC — Supplied HF_TOKEN-unset Vitest command from `packages/coding-agent` passed 66/66 across runtime, movement lease, task manager and cache warmer, including busy gate, fork and quit ordering. Root checks pending.

<!-- implementationsubagent-confidence:19aaee83-fa5a-4dea-ab24-1fe738e28eb0:final:97% -->
2026-12-13 03:53 UTC — Completed transition validation recovery. Root `env -u HF_TOKEN npm run check` exited 0: Biome checked 1,466 files with no fixes or diagnostics, import checks, both typechecks and browser smoke passed. Together with 66/66 focused tests this clears prior blockers. Only three tests above and ledger changed; no deviations, remaining work or blockers for this handoff.

## 1c.1 — Managed child environment and accounting

<!-- implementationsubagent-confidence:f912810f-7dfe-48d3-a9ed-23ee31ba3d2f:initial:79% -->
2026-12-13 03:55 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Blocked before edits: `packages/coding-agent/src/core/agent-session.ts:4163–4176` constructs fresh descendant environments; `sdk.ts:469–484` has no worker context forwarding. Neither bridge file is approved. Shared RustSymbols is not worker-specific; ambient task state would risk unrelated sessions.

<!-- implementationsubagent-confidence:f912810f-7dfe-48d3-a9ed-23ee31ba3d2f:final:79% -->
2026-12-13 03:55 UTC — Blocked pending approval for worker-only forwarding through both files. Corrected ledger anchor case. Ledger only; no tests run. Child cleanup, accounting, propagation and focused verification remain pending. No root dispatch changes.

## 1c.1 — Managed child cleanup and accounting

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:initial:90% -->
2026-12-13 03:57 UTC — In progress. Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Worker bridges authorized. TaskContext scopes, profile acquisition and suite faux fixtures support isolated cleanup, sticky accounting failure and focused validation without root dispatch. No blockers.

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:milestone-1:89% -->
2026-12-13 03:58 UTC — Added worker forwarding and replay drain, pre-refresh runtime ownership callback, independent usage groups and sticky TaskContext accounting state in `packages/coding-agent/src/core/{agent-session,sdk,model-runtime,subagents/{profile,activity,task-manager}}.ts`. Next bind child acquisition, progress and cleanup and test nested failures.

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:milestone-2:88% -->
2026-12-13 03:59 UTC — `subagents/child.ts` now scopes managed execution, inherits cancellation/deadline, maps progress and registers independent finalizers from model creation onward. Direct flow retains former cleanup. Next exercise setup, cancellation, ambiguous transfer and nested worker behavior.

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:milestone-3:88% -->
2026-12-13 04:00 UTC — Added managed faux-provider failure tests in `packages/coding-agent/test/suite/agent-session-subagents.test.ts` including footer and stats. Ready for requested focused suite and root check.

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:milestone-4:92% -->
2026-12-13 04:01 UTC — Suite passed 76, skipped 1; root npm run check passed and formatted four files. Strengthen direct deadline and partial session setup evidence, include final receipt totals in managed progress even after cancellation, then repeat checks.

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:milestone-5:91% -->
2026-12-13 04:02 UTC — Final totals now replace live usage, with undefined vs zero preserved. Added delayed dispatch clock and failing subscription case and shutdown cost assertion. Ready for repeat validation.

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:milestone-6:89% -->
2026-12-13 04:02 UTC — Suite 77 passed, 1 skipped. Root check stopped at Biome noAssignInExpressions in activity.ts:42. Separate totals initialization from accumulation and rerun.

<!-- implementationsubagent-confidence:afd04a53-049a-4f15-950e-099c7b145b68:final:93% -->
2026-12-13 04:03 UTC — Completed managed child cleanup and accounting. Split initialization; root `env -u HF_TOKEN npm run check` passed without fixes. From packages/coding-agent `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts` passed 77, skipped 1. Faux execution confirms nested failure propagation, cancellation, setup and shutdown accounting, observer isolation, progress, stats/footer and legacy fixture. Only seven core files, suite and ledger above changed. No blockers/deviations; root dispatch and live workflows remain separate.

## 1d — Shared implementation reservation

<!-- implementationsubagent-confidence:1e00e0ae-4569-43b5-876b-376f547e15dc:initial:91% -->
04:04 UTC 2026-12-13 — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress: single guard, existing manager injection and MCP contention fixture give a bounded path to transfer and focused tests. No blockers.

<!-- implementationsubagent-confidence:1e00e0ae-4569-43b5-876b-376f547e15dc:milestone-1:89% -->
2026-12-13 04:06 UTC — `packages/coding-agent/src/core/subagents/task-manager.ts` now transfers a symbol, never release authority. Role edit rejected on duplicate anchor; retry with unique finally block. Next wire factory and test real guard.

<!-- implementationsubagent-confidence:1e00e0ae-4569-43b5-876b-376f547e15dc:milestone-2:90% -->
2026-12-13 04:07 UTC — `packages/coding-agent/src/core/{agent-session,subagents/implementation}.ts` wired shared reservation, token consumption, deadline and abort checks. Updated `test/subagent-task-manager.test.ts` for expiry, cancellation and stale release. Next exercise mixed callers.

<!-- implementationsubagent-confidence:1e00e0ae-4569-43b5-876b-376f547e15dc:milestone-3:89% -->
2026-12-13 04:08 UTC — Added mixed real-guard MCP, direct and managed faux execution, rejected handoff, stale/forged/replayed token checks in `packages/coding-agent/test/readsubagent-mcp.test.ts`. Ready for focused validation.

<!-- implementationsubagent-confidence:1e00e0ae-4569-43b5-876b-376f547e15dc:milestone-4:92% -->
2026-12-13 04:08 UTC — Focused Vitest 104/104 and root npm run check passed (Biome formatted four files). Add direct probes for unused tokens invalidated before role start and repeat checks.

<!-- implementationsubagent-confidence:1e00e0ae-4569-43b5-876b-376f547e15dc:final:94% -->
2026-12-13 04:09 UTC — Completed shared reservation seam only. HF_TOKEN unset: root `npm run check` passed (formatted one test); packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/implementation-handoff.test.ts test/readsubagent-mcp.test.ts test/subagent-task-manager.test.ts` passed 107/107 including unused expired, cancelled and released transfers. Real manager/role/MCP with faux provider; session wiring typechecked, foreground adapter deferred as requested. Only three core files, two tests above and ledger changed. No blockers/deviations.

## 1d — Managed foreground dispatch

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:initial:88% -->
2026-12-13 04:12 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Single root registration seam, shared hook context, existing manager and faux scenarios support per-call binding and focused parity checks. In progress; no blockers.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-1:86% -->
2026-12-13 04:14 UTC — Added root-only dispatch, assistant-message identity, role selection checks and result classification in `packages/coding-agent/src/core/{agent-session,subagents/{foreground,child,profile,task-manager,tools}}.ts`. Existing child scopes carry progress. Next exercise both modes, queued changes, generation and hook paths; verify resolved profile consistency.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-2:85% -->
2026-12-13 04:16 UTC — Parameterized seven suite scenarios. Focused Vitest 92 passed, 1 skipped, 7 failed: new fixture saved mode after startup snapshot was frozen (`agent-session.ts:595`). Seed in-memory managed settings at creation and rerun.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-3:83% -->
2026-12-13 04:16 UTC — Corrected fixture. Two runs: 93 passed, 1 skipped, 6 managed failures including `vettingagents profile changed after admission` during ordinary setup. Investigate profile stamp drift with debugger and repeat checks.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-4:89% -->
2026-12-13 04:19 UTC — Confirmed debugger finding in `auth-storage.ts:77` and `models-store.ts:54`: absent stores initialize to `{}`. Normalized only empty auxiliary stores, asserted all five visual invocations. Original focused pair passed 99, 1 skip. Add queue, dedup, gate and generation evidence and run root check.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-5:88% -->
2026-12-13 04:20 UTC — Root check formatted three files then Biome rejected implicit-any `project` in foreground.ts. Use project reader return type and repeat after additional coverage.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-6:86% -->
2026-12-13 04:21 UTC — Fixed lint and added queue drift, handoff failures, dedup and generation tests. 110 passed, 1 skipped, 1 new reload assertion failed: no admissions after `_rebuildForReload` resets API providers. Re-register harness-only faux transport after reload and repeat.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-7:86% -->
2026-12-13 04:22 UTC — Root Biome passed, formatted three files. tsc reported unknown args, missing optionality for pre-existing mock TaskContext, and test provider imported from main rather than compat. Narrow validated object, keep profile observer optional and use harness compat import.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-8:91% -->
2026-12-13 04:23 UTC — Fixed type errors, reload transport confirmed. Focused pair passed 111, 1 skipped. Root check passed (formatted one file). Strengthen managed declaration parity, append failure and project selection assertions and reduce fixture formatting churn before final checks.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:milestone-9:92% -->
2026-12-13 04:25 UTC — Managed digest, project and ambiguous append checks pass (115 passed, 1 skipped); root check passed and formatted suite. Add explicit negative visual verdict, release hook input snapshot on invocation and repeat focused validation.

<!-- implementationsubagent-confidence:df73abc8-6ade-4821-991c-73d87bf6a1a7:final:93% -->
2026-12-13 04:26 UTC — Completed 1d adapter. Retain only hook digest and turn ID; valid negative visual review confirmed completed. HF_TOKEN unset: root `npm run check` passed (formatted suite); packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts test/subagent-task-manager.test.ts` 115 passed, 1 optional skip. Real session/faux evidence covers all five, triple lenses, limit-one nesting, gate outcomes, cancellation, usage, codemode, goal, queued drift, dedup, generation changes and legacy surface. Six core files above, suite and ledger only. Automatic selection binds profile inputs then records resolved model/thinking at worker setup; no live credential/provider tests. No deviations or blockers. Controls and wider release checks remain separate.

## 1b — Stage 1 user activation

<!-- implementationsubagent-confidence:b6668c9e-04ee-4699-ab5c-e102dfb08b4c:initial:91% -->
2026-12-13 04:28 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing verified settings, generation gate and suite fixtures support shared controls and focused validation. No blockers.

<!-- implementationsubagent-confidence:b6668c9e-04ee-4699-ab5c-e102dfb08b4c:milestone-1:89% -->
2026-12-13 04:30 UTC — `packages/coding-agent/src/{core/agent-session,modes/interactive/{interactive-mode,components/settings-selector}}.ts` wired shared readback, busy gate, collision and commands. SettingsList uses live item references. Next exercise selector, commands, rollback and errors and add stage docs.

<!-- implementationsubagent-confidence:b6668c9e-04ee-4699-ab5c-e102dfb08b4c:milestone-2:89% -->
2026-12-13 04:31 UTC — Added selector and suite command tests in `packages/coding-agent/test/{settings-selector,suite/agent-session-subagents}.test.ts`, `docs/{settings,slash-commands,subagents}.md` and `CHANGELOG.md` under that package. Ready for focused tests and root check.

<!-- implementationsubagent-confidence:b6668c9e-04ee-4699-ab5c-e102dfb08b4c:milestone-3:87% -->
2026-12-13 04:31 UTC — Focused tests 113 passed, 1 skipped, 3 fixture failures: selector snapshot omitted visible guidance/queue/transport values; foreground returns ticket with .completion. Correct fixtures and rerun.

<!-- implementationsubagent-confidence:b6668c9e-04ee-4699-ab5c-e102dfb08b4c:milestone-4:92% -->
2026-12-13 04:32 UTC — Corrected fixtures. Root npm run check passed (Biome formatted five files); focused pair 116 passed, 1 skipped including unchanged legacy digest. Add explicit unsupported host and status-no-model assertions before final checks.

<!-- implementationsubagent-confidence:b6668c9e-04ee-4699-ab5c-e102dfb08b4c:final:93% -->
2026-12-13 04:33 UTC — Completed Stage 1 activation. HF_TOKEN unset: root `npm run check` passed (formatted suite); packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/settings-selector.test.ts test/suite/agent-session-subagents.test.ts` 119 passed, 1 skipped. Interactive host, unsupported hosts, no parent prompt, save failure, collision, busy veto, reload/rollback and digest verified. Only files above and ledger changed. No deviations or blockers. Live terminal and broader release gates remain separate.

## Stage 1 review repair — managed parent shutdown

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:initial:90% -->
2026-12-13 04:38 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and prior ledger. In progress. Session start/idle, SDK stream and cache generation seams identified. Deferred extension hooks and runtime suite support focused race checks plus root check. No blockers.

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:milestone-1:88% -->
2026-12-13 04:40 UTC — `packages/coding-agent/src/core/{agent-session,agent-session-runtime,sdk}.ts` now fence runtime quit and direct shutdown, abort and drain parent/preflight before release, capture replay starts before context hooks and check signal at dispatch. Next test delayed input, before-start, transform and independent invalidation.

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:milestone-2:88% -->
2026-12-13 04:40 UTC — Test edit rejected (duplicate mkdir anchor); confirmed unique runtime fixture identifier and retrying. No partial test changes.

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:milestone-3:89% -->
2026-12-13 04:41 UTC — `packages/coding-agent/test/suite/agent-session-runtime.test.ts` now uses managed startup and deferred hooks with real session and stream/start spies. Ready for both supplied checks.

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:milestone-4:92% -->
2026-12-13 04:42 UTC — Focused pair passed 51/51; root npm run check passed (Biome formatted suite). Strengthen runtime quit during transform and retained SDK stream without signal after release; keep legacy abort semantics unchanged.

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:milestone-5:92% -->
2026-12-13 04:42 UTC — Added managed SDK open check, scoped abort check to managed mode and covered retained stream plus runtime invalidation ordering. Shutdown tests now spy on automatic drain without invoking it. Ready for final validation.

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:milestone-6:89% -->
2026-12-13 04:43 UTC — Focused tests 52 passed. Root check stopped at TS2741 in runtime test: retained stream expects branded TranscriptContext. Use normalizeContext per SDK tests and repeat checks.

<!-- implementationsubagent-confidence:7415597a-6635-415f-8979-31db59ba086b:final:94% -->
2026-12-13 04:43 UTC — Completed Stage 1 managed parent shutdown repair. Corrected branded test context. HF_TOKEN unset: root `npm run check` passed with no fixes; from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/cache-warmer.test.ts test/suite/agent-session-runtime.test.ts` passed 52/52. Real SDK hooks with faux transport verify lease retention, abort, zero late stream or warm starts, invalidation and fresh requests; cache tests cover eligible fake replay. No live provider or online build. Only three core files, runtime suite and ledger above changed; no deviations, remaining work or blockers for this piece.

## Stage 1 review repair — foreground terminal behavior scope

<!-- implementationsubagent-confidence:83639826-56b5-4a9e-97af-fac4a8a9494b:initial:79% -->
2026-12-13 04:43:56 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. Scope bundles independent outcomes: cancellation/timeout evidence and nested signal propagation versus receipt observer isolation and persistence error handling. Each has independent negative paths and can ship without the other. Stopped before code edits under the single-piece rule.

<!-- implementationsubagent-confidence:83639826-56b5-4a9e-97af-fac4a8a9494b:final:79% -->
2026-12-13 04:44 UTC — Needs decomposition. Ledger only; no implementation or validation run. Request separate assignments for managed cancellation end-to-end and managed receipt notification isolation. Both repairs and focused checks remain pending; no other blockers or deviations.

## Stage 1 review repair — managed foreground cancellation

<!-- implementationsubagent-confidence:4c37cd0f-b428-4a74-98c4-e064484515ee:initial:90% -->
2026-12-13 04:45 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Runner signal selection and manager finish have bounded seams for managed-only signal composition and opt-in native error retention. Existing faux sessions and manager clocks support supplied checks. Corrected shell quoting during orientation; no blockers.

<!-- implementationsubagent-confidence:4c37cd0f-b428-4a74-98c4-e064484515ee:milestone-1:89% -->
2026-12-13 04:46 UTC — `packages/coding-agent/src/core/{extensions/{runner,types},agent-session,subagents/{foreground,task-manager}}.ts` now compose independent signals in managed sessions and retain opted-in failed native completions only, with terminal state from manager. Next exercise nested parent abort, partial evidence and late success denial.

<!-- implementationsubagent-confidence:4c37cd0f-b428-4a74-98c4-e064484515ee:milestone-2:89% -->
2026-12-13 04:47 UTC — Added deferred implementation, vetting, timeout and late acceptance tests in `packages/coding-agent/test/{suite/agent-session-subagents,subagent-task-manager}.test.ts`. Ready for focused execution and root check.

<!-- implementationsubagent-confidence:4c37cd0f-b428-4a74-98c4-e064484515ee:milestone-3:93% -->
2026-12-13 04:48 UTC — Focused suites passed 126, skipped 1; root check passed and Biome formatted five files. Real session nested implementation abort retained false verification and cancelled vetting kept two completed findings. Repeat focused checks after formatting.

<!-- implementationsubagent-confidence:4c37cd0f-b428-4a74-98c4-e064484515ee:final:93% -->
2026-12-13 04:48 UTC — Completed managed foreground cancellation. HF_TOKEN unset: from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/subagent-task-manager.test.ts test/suite/agent-session-subagents.test.ts` again passed 126, skipped 1. Root `npm run check` passed. Fake-clock timeout, rejected late success, faux nested implementation, partial vetting and legacy fixtures verified; no live provider or online builds. Seven files above and ledger only. No deviations, remaining work or blockers for this piece.

## Stage 1 review repair — managed receipt observers

<!-- implementationsubagent-confidence:7e822ef4-e3d9-4ac6-8cb5-b2f303862cc2:initial:92% -->
2026-12-13 04:49 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Separate append and emit seams plus real root and nested fixtures support focused observer and persistence checks. No blockers.

<!-- implementationsubagent-confidence:7e822ef4-e3d9-4ac6-8cb5-b2f303862cc2:milestone-1:92% -->
2026-12-13 04:50 UTC — `packages/coding-agent/src/core/agent-session.ts` isolates managed usage listeners only after append. `test/suite/agent-session-subagents.test.ts` adds root and nested throw/rejection coverage alongside sticky failure cases. Ready for focused checks.

<!-- implementationsubagent-confidence:7e822ef4-e3d9-4ac6-8cb5-b2f303862cc2:milestone-2:94% -->
2026-12-13 04:50 UTC — Requested HF_TOKEN-unset agent-session-subagents Vitest suite passed 111, skipped 1. Real sessions confirmed continued notification and sticky append errors. Root check next.

<!-- implementationsubagent-confidence:7e822ef4-e3d9-4ac6-8cb5-b2f303862cc2:final:94% -->
2026-12-13 04:50 UTC — Completed. Root `npm run check` passed; Biome formatted the suite. Managed root and nested receipt paths exercised with faux transport, legacy fixture passed; legacy throw semantics preserved by unchanged direct invocation. Only source, suite and ledger above changed. No deviations, remaining work or blockers.

## Stage 1 review repair — worker dispatch scope

<!-- implementationsubagent-confidence:f83ed458-9414-459a-96e3-5e40490341b9:initial:79% -->
2026-12-13 04:52:32 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Two independently shippable outcomes: admission-to-send model/effort binding (`foreground.ts`, `child.ts`, SDK stream) and registration-time nested role permission parity (`agent-session.ts:4318–4328`). The latter changes the child tool set independently of transport and needs distinct before/after reload checks. Stopped under single-piece rule.

<!-- implementationsubagent-confidence:f83ed458-9414-459a-96e3-5e40490341b9:final:79% -->
2026-12-13 04:52:32 UTC — Needs decomposition. Ledger only; no implementation or tests run. Request separate dispatch binding and frozen permission assignments, each with the supplied suite and root check. Both remain pending; no other blockers or deviations.

## Stage 1 review repair — managed worker profile binding

<!-- implementationsubagent-confidence:3944e264-c6b9-4ece-8383-aec15655b475:initial:88% -->
2026-12-13 04:54 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Worker runtime and queue seams support binding before extension changes, comparing prepared requests and testing real faux calls and queued changes. No permission work or blockers.

<!-- implementationsubagent-confidence:3944e264-c6b9-4ece-8383-aec15655b475:milestone-1:86% -->
2026-12-13 04:57 UTC — `packages/coding-agent/src/core/{model-runtime,subagents/{child,foreground,profile,task-manager}}.ts`: wired queued automatic resolution, single-use role runtime transfer and post-header/pre-provider guard for managed workers. Next test actual extension model and effort switches, queue cancellation and unchanged legacy.

<!-- implementationsubagent-confidence:3944e264-c6b9-4ece-8383-aec15655b475:milestone-2:86% -->
2026-12-13 04:58 UTC — Added worker hooks and automatic admission tests to `packages/coding-agent/test/suite/agent-session-subagents.test.ts`, using faux requests and simulated availability change. Ready for focused checks.

<!-- implementationsubagent-confidence:3944e264-c6b9-4ece-8383-aec15655b475:milestone-3:91% -->
2026-12-13 04:58 UTC — Supplied suite 121 passed, 1 skipped; root check passed and formatted six files. Next exercise mismatched prepared requests with unchanged session state, harden callback admission against synchronous throws and rerun.

<!-- implementationsubagent-confidence:3944e264-c6b9-4ece-8383-aec15655b475:milestone-4:91% -->
2026-12-13 04:59 UTC — Added isolated request model and reasoning mismatch probes and async callback capture. Ready for final root and focused checks.

<!-- implementationsubagent-confidence:3944e264-c6b9-4ece-8383-aec15655b475:final:93% -->
2026-12-13 05:00 UTC — Completed managed worker profile repair. Root `env -u HF_TOKEN npm run check` passed (formatted suite); from `packages/coding-agent` `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts` passed 123, skipped 1. Faux provider requests confirm session-start and later switch prevention, second-turn and prepared-request drift denial, automatic fallback, queue cancellation and legacy switching. Five core files, suite and ledger above only. No blockers or deviations. Checks concern worker model/effort selection and simple-stream dispatch, not arbitrary custom wire payloads or live providers. Permission repair remains separate.

## Stage 1 review repair — specialist registration parity

<!-- implementationsubagent-confidence:bf2eeea2-b339-4f93-81f2-c5bafdc42fd3:initial:92% -->
2026-12-13 05:01 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Shared environment and existing permission fixtures support bounded parity changes and supplied checks. No blockers.

<!-- implementationsubagent-confidence:bf2eeea2-b339-4f93-81f2-c5bafdc42fd3:milestone-1:92% -->
2026-12-13 05:02 UTC — `packages/coding-agent/src/core/agent-session.ts` uses registered flags in both modes without changing callable/exclusion guards. `test/suite/agent-session-subagents.test.ts` exercises saved changes before nested calls and reload. Ready for checks.

<!-- implementationsubagent-confidence:bf2eeea2-b339-4f93-81f2-c5bafdc42fd3:milestone-2:93% -->
2026-12-13 05:02 UTC — Supplied Vitest passed 124, skipped 1 including queued callable denial and both nested role calls. Add explicit managed scout hard exclusion alongside legacy then repeat suite and root check.

<!-- implementationsubagent-confidence:bf2eeea2-b339-4f93-81f2-c5bafdc42fd3:milestone-3:93% -->
2026-12-13 05:02 UTC — Added managed debugger exclusion fixture using the same declared tool assertions as legacy. Ready for final checks.

<!-- implementationsubagent-confidence:bf2eeea2-b339-4f93-81f2-c5bafdc42fd3:final:94% -->
2026-12-13 05:02 UTC — Completed. HF_TOKEN unset: root `npm run check` passed (Biome formatted one file); from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts` passed 125, skipped 1. Faux nested calls, reload registration/guidance, hard exclusions and queued revocation verified. Only source, suite and ledger above changed. No deviations, remaining work or blockers.

## Stage 1 review repair — stale SDK specialists

<!-- implementationsubagent-confidence:4ece83c8-b182-40cb-be5c-885c588ec70c:initial:92% -->
2026-12-13 05:04 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Per-build base registration identity and runtime readiness guard support direct and managed revocation. SDK faux suite supports reload, busy and teardown checks plus root check. No blockers.

<!-- implementationsubagent-confidence:4ece83c8-b182-40cb-be5c-885c588ec70c:milestone-1:91% -->
2026-12-13 05:04 UTC — `packages/coding-agent/src/core/agent-session.ts` now checks runtime readiness and per-build registration identity before native dispatch. Direct calls use no manager lookup. Next verify retained and fresh SDK calls.

<!-- implementationsubagent-confidence:4ece83c8-b182-40cb-be5c-885c588ec70c:milestone-2:91% -->
2026-12-13 05:05 UTC — Added both mode directions, pre-teardown, managed busy bypass, fresh report and single receipt, shutdown tests in `packages/coding-agent/test/suite/agent-session-subagents.test.ts`. Ready for focused validation.

<!-- implementationsubagent-confidence:4ece83c8-b182-40cb-be5c-885c588ec70c:milestone-3:94% -->
2026-12-13 05:05 UTC — Supplied HF_TOKEN-unset SDK suite passed 127, skipped 1, including busy owner, retained references, fresh receipts and legacy digest. Root check next.

<!-- implementationsubagent-confidence:4ece83c8-b182-40cb-be5c-885c588ec70c:final:94% -->
2026-12-13 05:05 UTC — Completed stale SDK specialist repair. Root `env -u HF_TOKEN npm run check` passed without fixes. From `packages/coding-agent`, `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts` passed 127, skipped 1. Both reload directions and shutdown verified with faux scout via shared specialist wrapper, not separate stale probes for each role. Only source, suite and ledger above changed. No deviations, remaining work or blockers.

## Stage 1 — Independent cold fallback

<!-- implementationsubagent-confidence:613967fc-85d1-493e-9961-b0a5b2ae0b16:initial:89% -->
2026-12-13 05:08 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Two synchronous construction sites, existing bundle flags and injectable role functions support isolated lazy loading. Plan cold SDK module-denial probe, focused suites, root check and offline build. Bun unavailable locally; use literal bundled require with existing binary flag.

<!-- implementationsubagent-confidence:613967fc-85d1-493e-9961-b0a5b2ae0b16:milestone-1:88% -->
2026-12-13 05:09 UTC — `packages/coding-agent/src/core/{agent-session,subagents/{load-managed,foreground}}.ts` now defer both constructors and inject host role/profile functions. Managed graph has only builtin runtime dependencies. Next add separate-process SDK denial and activation checks.

<!-- implementationsubagent-confidence:613967fc-85d1-493e-9961-b0a5b2ae0b16:milestone-2:91% -->
2026-12-13 05:10 UTC — Added `packages/coding-agent/test/managed-cold-start.test.ts`. Supplied suites plus new test passed 164, skipped 1. Native Node hook blocked managed loads during legacy SDK startup and observed both on reload. Simplify injected type, then run root checks and built SDK probes.

<!-- implementationsubagent-confidence:613967fc-85d1-493e-9961-b0a5b2ae0b16:milestone-3:92% -->
2026-12-13 05:11 UTC — Inferred service type. Root `npm run check` passed (Biome formatted three files), `npm run build:offline` passed. Node 22.22.3 SDK probes on both dist/index.js and dist/bundle/index.js passed managed → legacy → managed. Bundle emits guarded init_foreground(); compiled Bun input retains literal require. Repeat suites after formatting and smoke CLI.

<!-- implementationsubagent-confidence:613967fc-85d1-493e-9961-b0a5b2ae0b16:final:92% -->
2026-12-13 05:11 UTC — Completed independent cold fallback. Final HF_TOKEN-unset Vitest run from `packages/coding-agent` (agent-session-subagents, agent-session-runtime, managed-cold-start) passed 164, skipped 1. Both Node CLIs reported 1.9.1. Managed implementation transfers use the same host reservation and factory. Three source files, one test and ledger above only; no entrypoint, dependency or build changes. No deviations or blockers. Bun path checked statically by worker; parent smoke follows.

### Stage 1 parent verification — 066ee3aaf

- Three-lens review found eager managed imports, retained direct tools, shutdown/warming races, lost cancellation evidence, replacement signals, observer errors and model/permission drift. Repairs: 030578973, 6f654bb2f, 066ee3aaf. Cold SDK test blocks both managed modules before opt-in.
- `npm ci --ignore-scripts`, `npm run build` succeeded but live upstream model IDs diverged from the checkout's tests. Used `node scripts/hydrate-pinned-model-catalog.mjs` and `npm run build:offline`, no tracked catalog changes. `npm run check` passed. With HF_TOKEN unset (otherwise extra picker choices), 16 focused files from §9 including manager, movement, cache and cold-start: 480 passed, one optional Rust skip.
- Darwin 25.5 arm64, Node 22.22.3, Bun 1.3.14, tmux 3.8a (temporary tools). Ran the compile and copy-binary-assets steps from build:binary after offline build. Fresh standalone zzpi 1.9.1 and ./pi-test.sh each ran under isolated tmux with --offline --no-session --no-approve --no-context-files --no-skills --no-prompt-templates --no-themes --model fixture/local. Loopback OpenAI SSE: /subagents mode status, legacy scout, save managed and /reload, managed scout, save legacy and /reload, follow-up. Each: 7 requests, 9 parent tools with routing instructions, 5 scout tools, both reports reached parent and ordinary follow-up succeeded. Scripted selection is not autonomous live-model behavior. Further end-to-end gates remain for later stages.

## 2a — Explicit sidetask role contract

<!-- implementationsubagent-confidence:697d33bf-b216-4575-bec8-402844ecd341:initial:91% -->
2026-12-13 05:16 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. TypeBox, injected ChildResult and renderer label widening support isolated contract tests and root check. No registration or worker changes; no blockers.

<!-- implementationsubagent-confidence:697d33bf-b216-4575-bec8-402844ecd341:milestone-1:90% -->
2026-12-13 05:17 UTC — Added `packages/coding-agent/src/core/subagents/sidetask.ts` and widened display labels only in `src/modes/interactive/components/subagent-tool-renderer.ts`. Next verify validation boundaries, transport rejection and activity details with injected results.

<!-- implementationsubagent-confidence:697d33bf-b216-4575-bec8-402844ecd341:milestone-2:90% -->
2026-12-13 05:18 UTC — Added `packages/coding-agent/test/sidetask.test.ts` including exact UTF-8 ceiling, blocked truncation and cancellation. Ready for supplied checks.

<!-- implementationsubagent-confidence:697d33bf-b216-4575-bec8-402844ecd341:milestone-3:88% -->
2026-12-13 05:19 UTC — Vitest 4 passed; byte fixture exceeded budget by 61 before padding. Root check formatted three files; tsc flagged renderer variance and schema property typing in test. Use native defineTool adapter, schema matcher and smaller fixture, then rerun.

<!-- implementationsubagent-confidence:697d33bf-b216-4575-bec8-402844ecd341:milestone-4:93% -->
2026-12-13 05:19 UTC — Corrected tests. From `packages/coding-agent`, `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/sidetask.test.ts` passed 5/5. Root `env -u HF_TOKEN npm run check` passed without fixes. Native defineTool compatibility typechecked.

<!-- implementationsubagent-confidence:697d33bf-b216-4575-bec8-402844ecd341:final:93% -->
2026-12-13 05:19 UTC — Completed explicit role contract. Injected runner verifies literal assignment, byte and field limits, blocked status, activity, truncation, invalid reports and error propagation. Shared card compatibility typechecked, not live terminal tested. Only source, renderer, test above and ledger changed. No deviations or blockers. Registration, worker and inherited context remain separate.

## 2a — Restricted sidetask profile service

<!-- implementationsubagent-confidence:87f6d5df-20f6-4506-808f-acd19696d945:initial:90% -->
2026-12-13 05:20 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Profile controls and validated storage support a separate restricted loader with file-backed role tests and root check. No registration, dispatch or blockers.

<!-- implementationsubagent-confidence:87f6d5df-20f6-4506-808f-acd19696d945:milestone-1:89% -->
2026-12-13 05:23 UTC — `packages/coding-agent/src/core/subagents/{names,profile,project-model}.ts` now separate role typing, load only trusted prompt files and role runtime, and provide selector/config and parent fallback. Next exercise real profile files, tool ceiling, clamping and failures.

<!-- implementationsubagent-confidence:87f6d5df-20f6-4506-808f-acd19696d945:milestone-2:89% -->
2026-12-13 05:24 UTC — Restricted worker settings use an in-memory allowlist (empty overrides otherwise merge). Added `packages/coding-agent/test/sidetask-profile.test.ts` for selection, controls, discovery and negative cases. Ready for checks.

<!-- implementationsubagent-confidence:87f6d5df-20f6-4506-808f-acd19696d945:milestone-3:82% -->
2026-12-13 05:24 UTC — New tests passed; project suite 3 failed because TMPDIR=$PWD put no-checkout fixtures inside the checkout, resolving to repository .zzpi instead of fixture paths. Inspect test side effect before recheck.

<!-- implementationsubagent-confidence:87f6d5df-20f6-4506-808f-acd19696d945:final:79% -->
2026-12-13 05:24 UTC — Blocked. Confirmed `.zzpi/subagents/readsubagent.json` now contains fixture global-looking/parent; prior contents unknown, outside approved edits, not removed. Parent must restore from trusted source and authorize isolated no-checkout test temp storage. Preserved partial changes above. Focused pair 9 passed, 3 failed; root check not run under stop rule.

## 2a — Restricted sidetask profile validation recovery

<!-- implementationsubagent-confidence:757c14f6-a0b7-46e0-9b1d-a0dc468b7bc2:initial:92% -->
2026-12-13 05:26 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. Parent reports restoration of readsubagent.json and isolated pair passing 12/12. In progress: use OS temp for sidetask fixtures instead of process.cwd(), run only restricted profile suite and root check. Existing fixture covers precedence, reset and discovery denial. No dispatch or checkout settings changes planned.

<!-- implementationsubagent-confidence:757c14f6-a0b7-46e0-9b1d-a0dc468b7bc2:milestone-1:94% -->
2026-12-13 05:27 UTC — `packages/coding-agent/test/sidetask-profile.test.ts` uses mkdtempSync under os.tmpdir() with its own checkout sentinel. From `packages/coding-agent`, `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/sidetask-profile.test.ts` passed 3/3 including unavailable and virtual routes. Root check next.

<!-- implementationsubagent-confidence:757c14f6-a0b7-46e0-9b1d-a0dc468b7bc2:milestone-2:95% -->
2026-12-13 05:27 UTC — Root `npm run check` passed, Biome formatted `packages/coding-agent/src/core/subagents/{profile,project-model}.ts` and the profile test. Recheck both supplied commands for clean post-format evidence.

<!-- implementationsubagent-confidence:757c14f6-a0b7-46e0-9b1d-a0dc468b7bc2:final:97% -->
2026-12-13 05:27:33 UTC — Completed restricted profile recovery. Post-format `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/sidetask-profile.test.ts` from `packages/coding-agent` passed 3/3 (inheritance, overrides/reset, clamping, restricted resources, discovery denial and invalid routes). Root `npm run check` passed with no fixes across 1,472 files, both typechecks and browser smoke. Only test isolation, formatting above and ledger changed; no dispatch or repository `.zzpi` changes, no project suite rerun. No deviations, remaining work or blockers for this piece.

## 2a — Explicit sidetask execution

<!-- implementationsubagent-confidence:62195784-a515-47d6-9d3b-aa37d370a975:initial:90% -->
2026-12-13 05:29 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Managed child cleanup and SDK base override support a restricted runner; OS temp faux requests and root check provide focused proof. No root registration or blockers.

<!-- implementationsubagent-confidence:62195784-a515-47d6-9d3b-aa37d370a975:milestone-1:88% -->
2026-12-13 05:31 UTC — `packages/coding-agent/src/core/{subagents/{activity,child,profile},sdk,tools/read}.ts`: added admission and dispatch intersection, managed worker setup, text-only native tools and role receipt support. Next exercise real child requests, accounting, profile drift and interruption.

<!-- implementationsubagent-confidence:62195784-a515-47d6-9d3b-aa37d370a975:milestone-2:91% -->
2026-12-13 05:33 UTC — Added `packages/coding-agent/test/sidetask-worker.test.ts`. Three supplied/changed suites passed 16/16 with HF_TOKEN unset, including faux tool/image requests, empty tool list, loop and sticky accounting. Root check next.

<!-- implementationsubagent-confidence:62195784-a515-47d6-9d3b-aa37d370a975:milestone-3:92% -->
2026-12-13 05:34 UTC — Root `env -u HF_TOKEN npm run check` passed, formatting five files. Simplify setup result handling, add forced forbidden calls and managed interruption checks, then repeat validation.

<!-- implementationsubagent-confidence:62195784-a515-47d6-9d3b-aa37d370a975:milestone-4:93% -->
2026-12-13 05:35 UTC — Simplified worker setup. Focused tests now 18/18, including setup timeout, nested admission denial and eight unauthorized calls returned as errors in the next actual request. Repeat root and post-format focused checks.

<!-- implementationsubagent-confidence:62195784-a515-47d6-9d3b-aa37d370a975:final:94% -->
2026-12-13 05:35 UTC — Completed explicit execution. Root `env -u HF_TOKEN npm run check` passed (formatted two files); from `packages/coding-agent`, `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/sidetask.test.ts test/sidetask-profile.test.ts test/sidetask-worker.test.ts` passed 18/18. Actual faux requests verify role constraints, model/effort, tool ceiling, image refusal, loop, receipts and no persistent history; native identity sets supplied by test host. Five core files, worker test and ledger above only. No deviations or blockers. Root registration and host identity plumbing remain 2c; no live provider checks.

## 2b — Request-local provenance transport

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:initial:88% -->
2026-12-13 05:38 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Projection, runner clone and SDK converter lead to an identity-preserving normalized array at ModelRuntime. Faux session suite and root check support focused proof. No destination or activation work.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-1:86% -->
2026-12-13 05:40 UTC — Added `packages/coding-agent/src/core/request-provenance.ts` side table, pairing, optional digest and issuance seams. Next wire clone, conversion and pre-send observer, tighten ambiguous block rejection and test real requests.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-2:86% -->
2026-12-13 05:42 UTC — Wired `src/core/{agent-session,extensions/runner,sdk,model-runtime}.ts` and added real faux boundary cases in `test/suite/agent-session-subagents.test.ts` under coding-agent. Existing normalizeContext preserves array identity. Check hook, issuance and final request behavior next.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-3:86% -->
2026-12-13 05:42 UTC — Provenance subset 10 passed, one fixture expected an image placeholder but used top-level blockImages. `settings-manager.ts:1445` requires images.blockImages. Correct fixture and add current-batch coverage.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-4:88% -->
2026-12-13 05:42 UTC — Correct image fixture and issuance passed. 11 passed; new batch example returned error for ls (not a default parent tool). Explicitly select ls and recheck.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-5:90% -->
2026-12-13 05:43 UTC — Provenance tests 12/12 and root npm run check passed (formatted six files). Review found PowerShell is also native; strengthen with positive tool allowlist, identity-only clone mapping and negative proof cases before full suite.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-6:90% -->
2026-12-13 05:44 UTC — Added positive tool scope, duplicate result rejection, late handler/abort fence and same-text proof deletion, replacement, remap, unpair and custom payload tests. Ready for full supplied suite and root check.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-7:92% -->
2026-12-13 05:45 UTC — Supplied suite passed 146, skipped 1. Root npm run check passed (formatted three files). Final review: tie result pairing to the original assistant entry identity as well as the call ID/name, then repeat focused checks.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:milestone-8:92% -->
2026-12-13 05:45 UTC — Bound proof and history results to the same paired assistant origin on both passes. Added same-ID reassignment case. Ready for final validation after formatting.

<!-- implementationsubagent-confidence:08e3589e-4e14-44f3-8d90-048f47472b91:final:93% -->
2026-12-13 05:45 UTC — Completed transport only. Root `env -u HF_TOKEN npm run check` passed (formatted two files); from `packages/coding-agent`, `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts` passed 147, skipped 1. Actual faux sends cover projection, identity, proof-only, refusal and legacy paths. Five core files above, suite and ledger only. No blockers/deviations; no paid calls. Issuance/invalidation seams provided; destination verification, edit-triggered invalidation integration, role activation and delivery settlement remain separate.

## 2b — Effective destination seam

<!-- implementationsubagent-confidence:18f4d161-c0eb-48a1-81f1-6f219e6b4211:initial:88% -->
2026-12-13 05:48 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Models-only configured auth, compat registry identity and injectable fetch support one guarded OpenAI completions path; verify with local SSE captures, SDK suite and root check. No registration or blockers.

<!-- implementationsubagent-confidence:18f4d161-c0eb-48a1-81f1-6f219e6b4211:milestone-1:86% -->
2026-12-13 05:50 UTC — `packages/ai/src/compat.ts` and `packages/coding-agent/src/core/{sdk,request-provenance,model-runtime}.ts` now bind via private WeakMap at fetch and provide streamInherited. Next offline AI build, local SDK test and negative cases. Prior ledger edit was a no-op.

<!-- implementationsubagent-confidence:18f4d161-c0eb-48a1-81f1-6f219e6b4211:milestone-2:89% -->
2026-12-13 05:51 UTC — AI package `npm run build:offline` passed. New `packages/coding-agent/test/inherited-destination.test.ts` passed 1/1 using actual parent SDK, local SSE, retry, 307 and same-label registry replacement. Add auth drift and post-auth override tests; root check next.

<!-- implementationsubagent-confidence:18f4d161-c0eb-48a1-81f1-6f219e6b4211:milestone-3:91% -->
2026-12-13 05:53 UTC — Root check passed (formatted three files). Preserved dynamic SDK hooks and added same-key source change, resolved key rotation, post-auth endpoint and virtual route checks. HF_TOKEN-unset focused pair passed 148, skipped 1. Review final dispatch and rerun checks.

<!-- implementationsubagent-confidence:18f4d161-c0eb-48a1-81f1-6f219e6b4211:milestone-4:92% -->
2026-12-13 05:54 UTC — Root check passed (formatted two files). Added wire tenant binding, forged snapshot, tenant change and re-registration checks; loopback Vitest passed 1/1. Final validation next.

<!-- implementationsubagent-confidence:18f4d161-c0eb-48a1-81f1-6f219e6b4211:final:93% -->
2026-12-13 05:55 UTC — Completed destination seam. Added post-auth provider identity fence. HF_TOKEN unset: root `npm run check` passed (formatted two files); from `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/inherited-destination.test.ts test/suite/agent-session-subagents.test.ts` 148 passed, 1 skipped. Local built-in OpenAI completions with plain models.json API-key auth only; rejects unsupported sources/transforms. Four sources, loopback test and ledger above only. No blockers, deviations or paid calls. Next piece must use issuing parent runtime’s streamInherited for every inherited call; no role activation here.

## 2b — Selected context worker validation scope

<!-- implementationsubagent-confidence:7119fcc5-e582-446b-89df-eeee5f79182e:initial:79% -->
2026-12-13 05:56 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Required loopback validation conflicts with worker prohibition on writes outside repository: `packages/coding-agent/test/inherited-destination.test.ts:21,50–60` creates an OS temp directory and writes models.json there. Parent explicitly requires outside-checkout fixtures. No permitted validation path under current instructions.

<!-- implementationsubagent-confidence:7119fcc5-e582-446b-89df-eeee5f79182e:final:79% -->
2026-12-13 05:56 UTC — Blocked before code edits. Ledger only; no checks run. Require worker scope allowing isolated test-owned OS temp writes. Selected worker implementation and all validation remain pending; no deviations.

## 2b — Selected context worker

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:initial:88% -->
2026-12-13 05:58 UTC — In progress. Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Existing issuer guard, SDK stream and isolated loopback fixture give a bounded worker-only validation path; no registration.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:milestone-1:88% -->
2026-12-13 05:59 UTC — Corrected duplicate printf checkpoint, confirmed isolated TMPDIR sentinel. No source changes yet.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:milestone-2:86% -->
2026-12-13 06:01 UTC — `packages/coding-agent/src/core/{model-runtime,sdk,subagents/{child,profile,sidetask,selected-context}}.ts` implement selected-only parent transport, immutable evidence, conservative budgets and wire guard. Next exercise actual loopback turns and refusal paths.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:milestone-3:86% -->
2026-12-13 06:02 UTC — Disambiguated test edit; added `packages/coding-agent/test/{sidetask,sidetask-selected}.test.ts` bounds, SSE captures, stale and override checks. Ready for supplied checks.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:milestone-4:86% -->
2026-12-13 06:02 UTC — Focused 18 passed, two new assertions read undefined details on manager completion instead of value. Correct fixture and recheck.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:milestone-5:91% -->
2026-12-13 06:03 UTC — Fixed completion access. Four focused suites 20/20; root npm run check passed (formatted eight files, one template info). Add subsequent-turn overrun and stale tests, confirm issuer pin and visibility.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:milestone-6:91% -->
2026-12-13 06:04 UTC — Added early issuer check, restricted SDK stream option, visible size/omission receipt, second-send revocation and budget tests. Rechecking.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:milestone-7:92% -->
2026-12-13 06:05 UTC — Focused 22/22, root check passed (formatted four). Untracked .zzpi files predate run. Strengthen forged-snapshot refusal, inclusive 16k and hidden-parent assertions before final validation.

<!-- implementationsubagent-confidence:59adb7b3-1744-4a16-8597-36c52ceb2553:final:93% -->
2026-12-13 06:06 UTC — Completed selected worker. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted one test); packages/coding-agent Vitest sidetask, sidetask-worker, inherited-destination, sidetask-selected passed 23/23. Loopback verifies quoted evidence on both sends, exclusions, 16k, stale, byte/context refusals and identity. Conservative UTF-8 token estimate plus wire check; no live endpoints. Six core files, two tests above and ledger only. No deviations/blockers. Host registration and edit invalidation remain separate.

## 2b — Host issuance invalidation

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:initial:89% -->
2026-12-13 06:09 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Movement lease, request trace and loopback worker fixture support synchronous revocation and captured snapshot checks. Isolated TMPDIR confirmed. No blockers or activation.

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:milestone-1:88% -->
2026-12-13 06:10 UTC — `packages/coding-agent/src/core/{agent-session,session-manager,request-provenance}.ts` now bind host capability to exact snapshot and generation. Lease callbacks revoke edits and movement; final block prefix digest checks later hook redaction. Next exercise actual sends and stale refusal.

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:milestone-2:88% -->
2026-12-13 06:11 UTC — `packages/coding-agent/test/sidetask-selected.test.ts` uses host capability instead of mock validity; added edit, hook, compaction, navigation, reload and shutdown cases. Ready for focused validation.

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:milestone-3:84% -->
2026-12-13 06:11 UTC — Focused pair 158 passed, one skipped, three failures. Hook fixture assumed scalar user text; both legacy and managed surface digests differ identically under isolated TMPDIR. Investigate fixture/environment before recheck.

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:milestone-4:87% -->
2026-12-13 06:12 UTC — Confirmed debugger lead: resource-loader.ts:281–297 walks ancestors to root including checkout AGENTS.md. Isolated only pinned surface fixture in `test/suite/agent-session-subagents.test.ts` via noContextFiles (digest unchanged), added faux denial and corrected hook to match prompt blocks (agent-session.ts:2290). Recheck original command.

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:milestone-5:91% -->
2026-12-13 06:12 UTC — Focused pair passed 161, skipped one, including both original digest checks, hook redaction and faux denial. Root check next.

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:milestone-6:92% -->
2026-12-13 06:13 UTC — Root check passed, Biome formatted two files. Add in-flight parent redaction case for late response binding and rerun both checks.

<!-- implementationsubagent-confidence:8aa40646-108a-4ee7-9119-8cf68166aea8:final:94% -->
2026-12-13 06:13 UTC — Completed host issuance invalidation. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; from `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/sidetask-selected.test.ts test/suite/agent-session-subagents.test.ts` passed 162, one skipped. Local SSE and faux tests verify exact assistant, immutable earlier capture, manual cutoff, redaction including delayed bind, compaction, movement and shutdown refusal. Three core files, two tests above and ledger only. Test isolation adjustment noted above; no product deviations or blockers. 2c must capture getIssuedContext(assistant) at admission; no role activation or live calls here.

## 2c — Native loadout transaction

<!-- implementationsubagent-confidence:8d27600a-57de-421f-9552-99bedf07559f:initial:88% -->
2026-12-13 06:15 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Registry refresh and transcript replay converge in AgentSession; fixture definitions can exercise candidate selection and rollback without shipping dispatch. Isolated TMPDIR available.

<!-- implementationsubagent-confidence:8d27600a-57de-421f-9552-99bedf07559f:milestone-1:87% -->
2026-12-13 06:16 UTC — Added `packages/coding-agent/src/core/subagents/native-loadout.ts` branch marker and pending reconciliation. Session batch rejected on whitespace anchor; retry with exact filter. Next wire candidate, registry and fixture tests.

<!-- implementationsubagent-confidence:8d27600a-57de-421f-9552-99bedf07559f:milestone-2:87% -->
2026-12-13 06:17 UTC — `packages/coding-agent/src/core/agent-session.ts` now rebuilds with the frozen candidate, reconciles registry/branch and rejects retained or colliding definitions. Private factory empty until actual activation. Next exercise real session reload and late registrations.

<!-- implementationsubagent-confidence:8d27600a-57de-421f-9552-99bedf07559f:milestone-3:88% -->
2026-12-13 06:18 UTC — Added fixture factory, resume, navigation, reload, stale and late registration plus CLI cases in `packages/coding-agent/test/default-tools-setting.test.ts`. Ready for focused checks.

<!-- implementationsubagent-confidence:8d27600a-57de-421f-9552-99bedf07559f:milestone-4:91% -->
2026-12-13 06:19 UTC — Focused suites 182 passed, 1 skipped. Root check passed (formatted three files). Review pending legacy selection across first activation, generation collision scope and codemode-only coverage; recheck after hardening.

<!-- implementationsubagent-confidence:8d27600a-57de-421f-9552-99bedf07559f:milestone-5:91% -->
2026-12-13 06:21 UTC — Prior declaration fallback now covers pending legacy extensions, current registered state takes precedence. Grouped background collision handling and added startup diagnostic, indirect loadout and pending cases. Rechecking.

<!-- implementationsubagent-confidence:8d27600a-57de-421f-9552-99bedf07559f:final:93% -->
2026-12-13 06:21 UTC — Completed loadout transaction only. Isolated TMPDIR and HF_TOKEN unset: root `npm run check` passed (formatted three files); from `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/default-tools-setting.test.ts test/suite/agent-session-subagents.test.ts` passed 185, skipped one. Real session and fixture definitions verify branch, pending, CLI option forwarding target, rollback and collisions; legacy digest unchanged. Three source/test files above and ledger only. No deviations or blockers. Actual factory definitions and dispatch remain next piece; no CLI process or live provider run.

## 2c — Model sidetask activation

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:initial:89% -->
2026-12-13 06:23 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Foreground hook, worker admission and local SSE fixture provide bounded adapter and focused checks. Isolated TMPDIR available.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:milestone-1:87% -->
2026-12-13 06:25 UTC — `packages/coding-agent/src/core/{agent-session,subagents/{foreground,load-managed,child,sidetask}}.ts` wired native permissions, hook identity, admission metadata, guidance and manager outcomes. Next exercise real registrations, require boundary and loopback sends.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:milestone-2:88% -->
2026-12-13 06:27 UTC — `packages/coding-agent/test/default-tools-setting.test.ts` uses real definition, 38/38 passed. Added loopback dispatch, hooks, authority, receipt and codemode checks to `test/sidetask-selected.test.ts`. Running focused checks.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:milestone-3:87% -->
2026-12-13 06:27 UTC — SSE suite 22/22 passed. Root check formatted five files, tsc rejected renderer variance, unknown args and inferred worker mock requiring metadata. Use defineTool and narrow worker fixture callback type, cover admission metadata and custom base then rerun.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:milestone-4:89% -->
2026-12-13 06:29 UTC — Added custom base and unavailable guidance checks plus `test/sidetask-worker.test.ts` admission metadata assertion. Four suites 218 passed, one skipped. Root check formatted one file and tsc requires Agent streamFn in custom base fixture. Add fail-fast stub and dedup proof before repeat.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:milestone-5:86% -->
2026-12-13 06:30 UTC — Selected 22 passed, duplicate-ID test got two HTTP requests not three. Inspect actual session results rather than assuming malformed batch reaches follow-up send.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:milestone-6:89% -->
2026-12-13 06:30 UTC — Actual tool result shows two concatenated JSON objects: OpenAI chunks with same ID merge before validation. Replay actual validated invocation at the tool adapter instead of malformed wire data.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:milestone-7:91% -->
2026-12-13 06:31 UTC — Dedup replay passed: original arguments rejected as duplicate, clone refused authorization, one receipt. Ready for full focused and root validation.

<!-- implementationsubagent-confidence:574b11ff-9913-4317-81ee-22e04d169ac0:final:93% -->
2026-12-13 06:31 UTC — Completed model activation. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two tests); packages/coding-agent Vitest default-tools-setting, suite/agent-session-subagents, sidetask-selected and sidetask-worker passed 219, skipped one. Loopback explicit/selected and codemode-only sends verify structured hooks, blocked state, single receipt, native-only tools, guidance, replacement and dedup. Legacy fixture unchanged. Five core files, three tests above and ledger only. No deviations or blockers. Manual commands and wider release gates remain separate; no live provider or build.

## 2c — Manual sidetask submission

<!-- implementationsubagent-confidence:8a37c89f-e880-4d4e-82f9-4f58b160bcdd:initial:88% -->
2026-12-13 06:33 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Session hook, preflight and idle seams plus existing loopback fixture support a single guarded command across hosts, focused suites and root check. No blockers.

<!-- implementationsubagent-confidence:8a37c89f-e880-4d4e-82f9-4f58b160bcdd:milestone-1:87% -->
2026-12-13 06:36 UTC — `packages/coding-agent/src/{core/agent-session,modes/{interactive/interactive-mode,print-mode}}.ts` now gate manual submission, hook execution, owner/idle/abort and expansion. RPC forwards directly to session. Next exercise loopback, compaction and one-shot rejection.

<!-- implementationsubagent-confidence:8a37c89f-e880-4d4e-82f9-4f58b160bcdd:milestone-2:87% -->
2026-12-13 06:37 UTC — `packages/coding-agent/test/{sidetask-selected,interactive-mode-startup-input,print-mode}.test.ts` now cover delayed hooks, usage, queues, UI, legacy and unsupported hosts. Ready for focused checks with isolated TMPDIR.

<!-- implementationsubagent-confidence:8a37c89f-e880-4d4e-82f9-4f58b160bcdd:milestone-3:92% -->
2026-12-13 06:38 UTC — Four focused suites 58/58; root npm run check passed (formatted four files). Strengthen pending queue input ownership, disabled/denied calls and active parent tests before final validation.

<!-- implementationsubagent-confidence:8a37c89f-e880-4d4e-82f9-4f58b160bcdd:milestone-4:91% -->
2026-12-13 06:39 UTC — Added queue preflight count, bash and run-start guards; new tests cover queue and parent races, disabled, mutated and vetoed manual requests. Ready for repeat checks.

<!-- implementationsubagent-confidence:8a37c89f-e880-4d4e-82f9-4f58b160bcdd:final:93% -->
2026-12-13 06:39 UTC — Completed manual submission. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two files); from `packages/coding-agent` Vitest sidetask-selected, suite/agent-session-queue, interactive-mode-startup-input and print-mode passed 62/62. Loopback verifies literal task, UUID hooks, filtered report, receipt, busy/abort and legacy paths. RPC tested at session entrypoints; UI handlers tested without a live terminal. Six files above and ledger only. No deviations or blockers; controls/settings remain separate.

## 2c — Sidetask user controls

<!-- implementationsubagent-confidence:099df75e-c3f5-4c67-a449-d82765be6cec:initial:90% -->
2026-12-13 06:42 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing restricted profile and verified settings APIs support one control surface; selector, loopback and session tests plus root check with isolated TMPDIR. No blockers.

<!-- implementationsubagent-confidence:099df75e-c3f5-4c67-a449-d82765be6cec:milestone-1:89% -->
2026-12-13 06:43 UTC — `packages/coding-agent/src/{core/agent-session,modes/interactive/{interactive-mode,components/settings-selector}}.ts` wired verified saves, shared controls, restricted config and direct status while busy. Next test picker/reset, exclusion, status, saves and document transport limits.

<!-- implementationsubagent-confidence:099df75e-c3f5-4c67-a449-d82765be6cec:milestone-2:92% -->
2026-12-13 06:44 UTC — Added `packages/coding-agent/test/{settings-selector,sidetask-selected,suite/agent-session-subagents}.test.ts` coverage. Supplied isolated Vitest run passed 197, skipped one; verified saves, picker/reset, busy status, exclusion, typo and legacy paths. Docs and root check next.

<!-- implementationsubagent-confidence:099df75e-c3f5-4c67-a449-d82765be6cec:milestone-3:91% -->
2026-12-13 06:45 UTC — Updated package `docs/{settings,slash-commands,subagents}.md` and `CHANGELOG.md`. Root npm run check passed, formatting six files. Autocomplete fixture lacks classifier and getCommand; add direct TUI completion and busy-submit evidence before final validation.

<!-- implementationsubagent-confidence:099df75e-c3f5-4c67-a449-d82765be6cec:milestone-4:93% -->
2026-12-13 06:46 UTC — Added `packages/coding-agent/test/interactive-mode-{status,startup-input}.test.ts` completion and direct status assertions. Five focused suites passed 243, skipped one. Repeat root check and post-format tests.

<!-- implementationsubagent-confidence:099df75e-c3f5-4c67-a449-d82765be6cec:final:93% -->
2026-12-13 06:46 UTC — Completed user controls. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two tests); packages/coding-agent Vitest settings-selector, sidetask-selected, suite/agent-session-subagents, interactive-mode-status and interactive-mode-startup-input again passed 243, skipped one. Loopback, session and TUI handler evidence, not live terminal or paid providers. Only three sources, five tests, four documentation files above and ledger changed. No deviations, blockers or remaining work for this piece.

## Stage 2 review repair — verified wire transport

<!-- implementationsubagent-confidence:1ee9bd12-50ea-4c1f-89bd-a12a19b1b82a:initial:89% -->
2026-12-13 06:52 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. In progress. Dispatcher installation and verifiedDispatch provide one bounded wire gate; real setupCli and existing local retry fixture support focused checks and root validation with isolated TMPDIR. No blockers.

<!-- implementationsubagent-confidence:1ee9bd12-50ea-4c1f-89bd-a12a19b1b82a:milestone-1:87% -->
2026-12-13 06:53 UTC — `packages/coding-agent/src/core/{http-dispatcher,model-runtime}.ts` bind dispatcher/fetch identity and check SDK headers per attempt. Next exercise setupCli, SDK injection, retry mutation and redirects. Replaced duplicate ledger anchor with exact context.

<!-- implementationsubagent-confidence:1ee9bd12-50ea-4c1f-89bd-a12a19b1b82a:milestone-2:91% -->
2026-12-13 06:54 UTC — `packages/coding-agent/test/inherited-destination.test.ts` exercises real CLI installation, wrong bearer and tenant, unknown headers, fetch wrapper and retry environment change. Isolated supplied Vitest pair passed 39/39. Freeze transport identity and run root checks next.

<!-- implementationsubagent-confidence:1ee9bd12-50ea-4c1f-89bd-a12a19b1b82a:milestone-3:91% -->
2026-12-13 06:55 UTC — Frozen transport; root npm run check passed (formatted one file). Review identified checkWire executes after the environment check. Move final checks after this callback, compare wire tenant to current SDK environment and test the last instant before fetch.

<!-- implementationsubagent-confidence:1ee9bd12-50ea-4c1f-89bd-a12a19b1b82a:milestone-4:91% -->
2026-12-13 06:55 UTC — Final callback mutation test and focused pair passed 39/39. For SDK without setup, use the exact Undici fetch implementation rather than calling an arbitrary pre-import global; keep original identity solely as a replacement fence. Revalidate both startup paths.

<!-- implementationsubagent-confidence:1ee9bd12-50ea-4c1f-89bd-a12a19b1b82a:final:93% -->
2026-12-13 06:56 UTC — Completed verified wire repair. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted one file); from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/inherited-destination.test.ts test/sidetask-selected.test.ts` passed 39/39. Loopback covers setupCli Undici installation and SDK-only startup, retry, changed custom environment at fetch, injected headers, wrong bearer/tenant, wrapper and redirect denial. Shared dispatcher exercised, not a separate RPC process. Two core files, one test and ledger above only; no builds, paid calls, deviations, remaining work or blockers for this piece.

## Stage 2 review repair — native result identity

<!-- implementationsubagent-confidence:87b2326c-8204-4712-8a82-a910592a31f1:initial:89% -->
2026-12-13 06:58 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. In progress. Built-in execution wrapper, post-hook content identity and persisted entry references support session-local proof without legacy changes. Faux and loopback suites plus root check with isolated TMPDIR planned; no blockers.

<!-- implementationsubagent-confidence:87b2326c-8204-4712-8a82-a910592a31f1:milestone-1:87% -->
2026-12-13 06:59 UTC — `packages/coding-agent/src/core/{agent-session,request-provenance}.ts` now track eligible built-in execution results through post-hook content to exact persisted entry and issuing assistant ID. No persisted trust metadata. Next test extension shadow, native reactivation/resume, redaction and separate background proof.

<!-- implementationsubagent-confidence:87b2326c-8204-4712-8a82-a910592a31f1:milestone-2:91% -->
2026-12-13 06:59 UTC — `packages/coding-agent/test/suite/agent-session-subagents.test.ts` added real extension and native calls across reload and persisted resume, including tool and context hook filtering. Focused pair passed 187, one skipped. Root check next.

<!-- implementationsubagent-confidence:87b2326c-8204-4712-8a82-a910592a31f1:milestone-3:92% -->
2026-12-13 07:00 UTC — Root npm run check passed (Biome formatted three files). Add loopback worker request assertions to verify the same native/extension distinction on the wire before final checks.

<!-- implementationsubagent-confidence:87b2326c-8204-4712-8a82-a910592a31f1:milestone-4:93% -->
2026-12-13 07:00 UTC — Added `packages/coding-agent/test/sidetask-selected.test.ts` loopback cases. Focused pair 189 passed, one skipped; actual parent requests contain each result but only native evidence reaches selected worker. Final root and post-format focused checks next.

<!-- implementationsubagent-confidence:87b2326c-8204-4712-8a82-a910592a31f1:final:94% -->
2026-12-13 07:01 UTC — Completed native result identity repair. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted selected test), then from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/sidetask-selected.test.ts test/suite/agent-session-subagents.test.ts` passed 189, one skipped. Real extension, reload, persisted resume, post-hook redaction, separate proof-only path and legacy declarations verified with faux sessions; native vs shadow worker sends verified on loopback. Proof is in memory only: resumed histories without execution proof omit tool evidence. Two core files, two tests and ledger above only. No project-model suite, builds, deviations, blockers or remaining work for this piece.

## Stage 2 review repair — sidetask negative selection

<!-- implementationsubagent-confidence:572b5969-f0b9-40b9-bb6a-6f95303074a9:initial:90% -->
2026-12-13 07:02 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. In progress. One authority invariant across native reconciliation, branch restore and restricted role expansion. Session and worker fixtures plus isolated TMPDIR support supplied validation. No blockers.

<!-- implementationsubagent-confidence:572b5969-f0b9-40b9-bb6a-6f95303074a9:milestone-1:89% -->
2026-12-13 07:03 UTC — Added `packages/coding-agent/test/{default-tools-setting,sidetask-worker}.test.ts` regressions. Supplied isolated Vitest three suites: 89 passed, four expected failures demonstrating native resumption on refresh, branch read resurrection and read on actual worker requests at both selection boundaries. Bounded fixes in native reconciliation, navigation and restricted role only.

<!-- implementationsubagent-confidence:572b5969-f0b9-40b9-bb6a-6f95303074a9:milestone-2:92% -->
2026-12-13 07:04 UTC — `packages/coding-agent/src/core/{agent-session,subagents/{native-loadout,profile}}.ts` honor explicit native off, carry effective CLI removals into sidetask branch replay and reapply exact modifiers after wildcard expansion inside the four-tool ceiling. Supplied Vitest 93/93. Add ordered modifier and legacy comparison before root check.

<!-- implementationsubagent-confidence:572b5969-f0b9-40b9-bb6a-6f95303074a9:milestone-3:92% -->
2026-12-13 07:04 UTC — Added paired managed vs legacy branch fixture with ordered CLI modifiers. Isolated root `env -u HF_TOKEN npm run check` passed without fixes. Final focused validation next.

<!-- implementationsubagent-confidence:572b5969-f0b9-40b9-bb6a-6f95303074a9:final:94% -->
2026-12-13 07:05 UTC — Completed negative selection repair. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/default-tools-setting.test.ts test/sidetask-worker.test.ts test/sidetask-selected.test.ts` passed 95/95. SDK option paths verify refresh, reload, resume, gated reactivation, navigation and legacy parity; actual faux worker sends verify admission and dispatch. No CLI process, project-model suite or build. Three core files, two tests above and ledger only. No deviations, blockers or remaining work for this piece.

## Stage 2 review repair — CLI command composition

<!-- implementationsubagent-confidence:732b2966-17c7-4859-aa33-8d1e3d0a7d3e:initial:91% -->
2026-12-13 07:06 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. First positional is composed after session creation; effective classifier can guard before file processing for all hosts. CLI initial-message and print tests plus isolated root check provide focused proof. No blockers.

<!-- implementationsubagent-confidence:732b2966-17c7-4859-aa33-8d1e3d0a7d3e:milestone-1:91% -->
2026-12-13 07:07 UTC — `packages/coding-agent/src/{main,cli/initial-message}.ts` now check first raw positional before file processing and return a diagnostic before either host starts. Non-task /subagents and extension routing preserved. Next exercise parsed inputs and actual classifier.

<!-- implementationsubagent-confidence:732b2966-17c7-4859-aa33-8d1e3d0a7d3e:milestone-2:93% -->
2026-12-13 07:07 UTC — `packages/coding-agent/test/initial-message.test.ts` covers parsed flags, pipe, real file, mixed inputs, disabled and legacy classifiers. Isolated HF_TOKEN-unset Vitest pair passed 15/15. Root check and post-format rerun next.

<!-- implementationsubagent-confidence:732b2966-17c7-4859-aa33-8d1e3d0a7d3e:final:93% -->
2026-12-13 07:08 UTC — Completed CLI composition repair. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (Biome formatted one file); from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/initial-message.test.ts test/print-mode.test.ts` again passed 15/15. Real parser, classifier with supplied effective settings, file processor and print-mode tests; no separate terminal process or live provider. Two sources, test above and ledger only. No deviations, remaining work or blockers for this piece.

## Stage 2 review repair — manual foreground admission

<!-- implementationsubagent-confidence:94effd34-bc2f-49a4-b642-1c730ff03e39:initial:89% -->
2026-12-13 07:09 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. In progress. Single manual reservation path can bind UI delivery and current parent selection before worker spend and signal RPC admission. Existing loopback and RPC fixtures support focused checks and isolated root check. No blockers.

<!-- implementationsubagent-confidence:94effd34-bc2f-49a4-b642-1c730ff03e39:milestone-1:88% -->
2026-12-13 07:11 UTC — `packages/coding-agent/src/core/agent-session.ts` now requires a bound notification channel, uses current selection without historic route for manual calls and acknowledges RPC before async work, notifying before settlement. Next exercise delayed outcomes, no channel, cancellation and virtual switch.

<!-- implementationsubagent-confidence:94effd34-bc2f-49a4-b642-1c730ff03e39:milestone-2:86% -->
2026-12-13 07:12 UTC — `packages/coding-agent/test/{sidetask-selected,rpc-prompt-response-semantics}.test.ts` added cases. Focused pair 55 passed, four fixture failures: Agent uses state.model assignment and callable registry differs from agent.state.tools. Use actual session seams; RPC harness also warned about accumulated signal listeners.

<!-- implementationsubagent-confidence:94effd34-bc2f-49a4-b642-1c730ff03e39:milestone-3:86% -->
2026-12-13 07:13 UTC — 56 passed including stale route, three RPC fixture failures. Raw AgentSession defaults usesDefaultTools to false (agent-session.ts:659); explicitly activate sidetask in manual fixture and set subagentAgentDir.

<!-- implementationsubagent-confidence:94effd34-bc2f-49a4-b642-1c730ff03e39:milestone-4:92% -->
2026-12-13 07:14 UTC — Explicit activation fixed RPC harness. Focused pair passed 59/59, root npm run check passed (formatted two files). Add busy RPC rejection and cancellation after real loopback accounting, then repeat checks.

<!-- implementationsubagent-confidence:94effd34-bc2f-49a4-b642-1c730ff03e39:final:93% -->
2026-12-13 07:15 UTC — Completed manual foreground admission. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two tests); from `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/sidetask-selected.test.ts test/rpc-prompt-response-semantics.test.ts` passed 60/60. RPC harness with delayed tool and fake clock confirms immediate single started acknowledgment, busy rejection, notify before settlement on success/error/abort. Loopback confirms no silent SDK spend, virtual refusal, filtered UI report and single receipt even on late abort. Nonfatal listener warnings from repeated in-process RPC hosts (rpc-mode.ts:373–393,829). No standalone process, paid provider or build. Source, two tests and ledger above only; no deviations, remaining work or blockers for this piece.

## Stage 2 — RPC test listener cleanup

<!-- implementationsubagent-confidence:8447c6b1-f69f-40d7-bbf6-4344f5cf631d:initial:92% -->
2026-12-13 07:16 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Shared startRpcMode helper and three known event registrations support scoped teardown, isolated trigger delivery and repeated focused tests plus root check. No blockers.

<!-- implementationsubagent-confidence:8447c6b1-f69f-40d7-bbf6-4344f5cf631d:milestone-1:91% -->
2026-12-13 07:17 UTC — `packages/coding-agent/test/rpc-prompt-response-semantics.test.ts` tracks raw event registrations and targets only active RPC callbacks for shutdown tests. Baseline identity asserted per teardown. Next simplify startup cleanup and verify with pre-existing once listeners.

<!-- implementationsubagent-confidence:8447c6b1-f69f-40d7-bbf6-4344f5cf631d:milestone-2:94% -->
2026-12-13 07:17 UTC — Added once-listener regression and shared cleanup including startup timeout. Isolated HF_TOKEN-unset Vitest pair passed 61/61 without warnings. Root check and repeat pair next.

<!-- implementationsubagent-confidence:8447c6b1-f69f-40d7-bbf6-4344f5cf631d:final:96% -->
2026-12-13 07:18 UTC — Completed RPC listener cleanup. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/rpc-prompt-response-semantics.test.ts test/sidetask-selected.test.ts` passed 61/61 twice without warnings. Per-host raw baseline and once-listener checks cover preservation, active callbacks exercise shutdown ordering. Test and ledger only; no runtime changes, warning suppression, deviations, remaining work or blockers.

### Stage 2 parent verification

- Review identified wire header and transport drift, shadowed tool provenance, restored exclusions, manual routing and lost SDK/RPC results. Repaired in 1bd33dd47 and 0bb9fda97. Parent reran isolated project-model and profile tests with TMPDIR=/tmp (12 passed). A worker's earlier checkout-local test had overwritten untracked scout config. Restored openai/gpt-6.2-sol from all five pre-incident scout results in this session using normal project-model serialization. No byte-for-byte backup of the prior file. Subsequent tests use isolated roots.
- 16 focused files: 389 passed, one optional skip. Real tmux on Darwin arm64 as in Stage 1: prior message, /sidetask status, /sidetask run, selected invocation. Node dev succeeded. Fresh standalone initially refused inheritance; debugger and parent reproduced Bun 1.3.14 lacking undici.install and bypassing dispatcher. Pinned native Bun transport; refuse proxy environments, changed global fetch or dispatcher. Parent Bun probe: accepted configured transport, rejected dynamic HTTP_PROXY and fetch replacement. npm run check, build:offline, Bun compile and copy assets passed. Repeated smoke on development and fresh standalone 1.9.1: five SSE requests each, 10 parent tools with guidance, only read in both children, prior marker absent from explicit but present in selected, structured report reached parent. No live provider selection test.

## 3a — Shared role admission seam

<!-- implementationsubagent-confidence:c6758261-ecc6-4872-b578-df860d404a61:initial:89% -->
2026-12-13 07:26 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Registered native factories, manager tickets and existing faux/loopback fixtures support shared preparation, deferred authorization and focused validation. Isolated TMPDIR available. No launcher exposure.

<!-- implementationsubagent-confidence:c6758261-ecc6-4872-b578-df860d404a61:milestone-1:87% -->
2026-12-13 07:28 UTC — Duplicate foreground admission anchor rejected edit without changes. Separate detached filtering from shared preparation, anchor on role-specific fields. Timestamp command also included an invalid empty head probe, no effect.

<!-- implementationsubagent-confidence:c6758261-ecc6-4872-b578-df860d404a61:milestone-2:89% -->
2026-12-13 07:30 UTC — `packages/coding-agent/src/core/subagents/{foreground,detached,child,task-manager}.ts`: shared preparation, deferred callbacks, canonical projection, selected checks and queued binding on commit. Isolated root npm run check passed (formatted four). Next exercise actual session adapters.

<!-- implementationsubagent-confidence:c6758261-ecc6-4872-b578-df860d404a61:milestone-3:87% -->
2026-12-13 07:31 UTC — `packages/coding-agent/test/{suite/agent-session-subagents,sidetask-selected}.test.ts` added bridge tests. Root check passed (formatted two), focused run 215 passed, one skip, one fixture failure: implementation filter assigned after reserve, which captures callback identity. Install before reservation and repeat.

<!-- implementationsubagent-confidence:c6758261-ecc6-4872-b578-df860d404a61:milestone-4:91% -->
2026-12-13 07:32 UTC — Filter fixture corrected. Added debugger, triple vet and visual execution, blind gate projection, failed-filter refusal and selected override check. Supplied isolated Vitest passed 217, one skipped. Strengthen queued binding and callback error isolation before final checks.

<!-- implementationsubagent-confidence:c6758261-ecc6-4872-b578-df860d404a61:milestone-5:92% -->
2026-12-13 07:34 UTC — Added post-hook synchronous recheck/deadline, suppressed unfiltered worker and callback exceptions, extended suite and `packages/coding-agent/test/subagent-task-manager.test.ts` queued bind timing. Isolated root check passed (formatted four) then supplied Vitest 219 passed, one skipped.

<!-- implementationsubagent-confidence:c6758261-ecc6-4872-b578-df860d404a61:final:93% -->
2026-12-13 07:34 UTC — Completed shared role admission. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; from `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/subagent-task-manager.test.ts test/suite/agent-session-subagents.test.ts test/sidetask-selected.test.ts` passed 219, one optional skip. Real session adapters with faux and loopback workers cover six targets, registration, mutation, rollback, transfer, gate filtering, stale selection, queued binding, foreground parity. Four core files, three tests above and ledger only. No deviations or blockers; linked callbacks injected, launcher/receipt integration and actual tool exposure remain later work. No project-model suite, builds or paid calls.

## 3a — Internal task controls

<!-- implementationsubagent-confidence:fb0765e4-3273-4a9a-8b89-1dbb27bcd2ed:initial:90% -->
2026-12-13 07:36 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress; manager tickets and host-injected reserve support standalone controls and focused checks. TMPDIR confirmed despite malformed ls/head probe. No live wiring.

<!-- implementationsubagent-confidence:fb0765e4-3273-4a9a-8b89-1dbb27bcd2ed:milestone-1:88% -->
2026-12-13 07:38 UTC — Added `packages/coding-agent/src/core/subagents/task-tools.ts` and read-only run ID in `foreground.ts`. Host keys, validated inputs, control projections, tickets and single export are isolated from registration. Next exercise with real manager and injected targets.

<!-- implementationsubagent-confidence:fb0765e4-3273-4a9a-8b89-1dbb27bcd2ed:milestone-2:89% -->
2026-12-13 07:39 UTC — Added `packages/coding-agent/test/subagent-task-tools.test.ts` exercising validated calls, reserveTarget, nested operations, failure paths and saturation. Ready for isolated checks.

<!-- implementationsubagent-confidence:fb0765e4-3273-4a9a-8b89-1dbb27bcd2ed:milestone-3:88% -->
2026-12-13 07:40 UTC — Isolated focused pair passed 24/24. Root check formatted two files then tsc rejected unknown args and non-JSON response type at task-tools.ts:138–143. Narrow input and return JSON projection matching text; recheck.

<!-- implementationsubagent-confidence:fb0765e4-3273-4a9a-8b89-1dbb27bcd2ed:milestone-4:92% -->
2026-12-13 07:41 UTC — Root check passed (formatted one), focused pair 24/24. Added pre-hook authority check, dynamic guidance, stale operation guard and JSON projection. Strengthen nested report filtering, stale run and changed cancellation checks before final validation.

<!-- implementationsubagent-confidence:fb0765e4-3273-4a9a-8b89-1dbb27bcd2ed:milestone-5:92% -->
2026-12-13 07:41 UTC — Added nested report suppression, cross-call token denial, unacknowledged export, revoked permission and stale-run rollback cases. Ready for final isolated checks.

<!-- implementationsubagent-confidence:fb0765e4-3273-4a9a-8b89-1dbb27bcd2ed:final:93% -->
2026-12-13 07:41 UTC — Completed internal task controls. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted test); from `packages/coding-agent` `node ../../node_modules/vitest/dist/cli.js --run test/subagent-task-manager.test.ts test/subagent-task-tools.test.ts` passed 25/25. Actual manager, validated ToolDefs and reserveTarget with injected host and worker; no live exposure, project-model suite or builds. Two core files, test above and ledger only. No deviations or blockers. Session hooks, batch disposition, codemode transport, acknowledgment and settlement remain later pieces.

## 3a — Session task hooks

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:initial:88% -->
2026-12-13 07:43 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing per-generation dispatch, hook callbacks and faux suite support private task pipeline and isolated checks. No live exposure.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-1:87% -->
2026-12-13 07:45 UTC — Added opt-in strict emission in `packages/coding-agent/src/core/extensions/runner.ts`, managed export in `subagents/foreground.ts` and codemode executor identity in `src/extensions/codemode/index.ts`. Next bind session before/after, generation and batch keys without eager codemode loading.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-2:86% -->
2026-12-13 07:46 UTC — `packages/coding-agent/src/core/agent-session.ts` now gates controls and links target hooks, projection and outer keys. Lightweight `src/extensions/codemode/identity.ts` avoids eager imports. Typecheck and exercise session path next.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-3:86% -->
2026-12-13 07:47 UTC — Root check formatted three files then TS2322 at agent-session.ts:4703: linked arguments need JsonObject. Use validated toolCall argument type, refresh loadout delegation and add tests.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-4:86% -->
2026-12-13 07:49 UTC — Corrected linked argument type and delegated loadout across generations. Added `packages/coding-agent/test/suite/agent-session-subagents.test.ts` host commit, hooks, retrieval, mutation, shadow and nesting cases. Running focused validation.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-5:85% -->
2026-12-13 07:49 UTC — Isolated focused pair 177 passed, 1 skipped, one shadow test failed. `_refreshToolRegistry` excludes specialist extension candidates before identity checks. Track candidate collision for detached authorization without changing foreground selection.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-6:90% -->
2026-12-13 07:49 UTC — Candidate collisions denied. Isolated root check passed (formatted two); focused Vitest 178 passed, 1 skipped. Review found runner context signal defaults to parent; bind linked hooks and tool execution to manager signal and test directly.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-7:91% -->
2026-12-13 07:51 UTC — Bound target contexts to task signal and asserted hook and execution identity. Root check passed (formatted runner). Add explicit stale generation and launcher veto checks before final repeat.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:milestone-8:92% -->
2026-12-13 07:52 UTC — Focused pair 180 passed, 1 skipped, including retained SDK control refusal after reload and veto. Root npm run check passed (formatted suite); final post-format repeat next.

<!-- implementationsubagent-confidence:4f9db5e9-d5e0-4e27-ab86-0c8f97d2e989:final:92% -->
2026-12-13 07:52 UTC — Completed 3a session hooks. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; from `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/subagent-task-tools.test.ts test/suite/agent-session-subagents.test.ts` again 180 passed, one skipped. Faux managed scout, real extension and codemode paths, private host commit, filtering, stale and denied paths verified. Five sources, suite and ledger above only. No deviations or blockers. Automatic batch commit, export and live activation remain later work.

## 3a.1 — Batch commit barrier

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:initial:89% -->
2026-12-13 07:53 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Loop finish, message persistence and private fixture support one barrier and focused real-session checks. No blockers.

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:milestone-1:90% -->
2026-12-13 07:55 UTC — `packages/agent/src/{types,agent-loop}.ts` carry finalized failure and termination separately. Isolated HF_TOKEN-unset `test/agent-loop.test.ts` 40/40 including terminating success and permission error. Next wire staged session and projected receipt checks.

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:milestone-2:87% -->
2026-12-13 07:56 UTC — `packages/coding-agent/src/core/{agent-session,subagents/task-tools}.ts` now bind original post-message_end append, projected call and result, release pending reservations and retain bounded latest metadata. Next exercise automated commit, rollback and proof-only retrieval.

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:milestone-3:87% -->
2026-12-13 07:58 UTC — Added real-session launch, negative and proof cases in `packages/coding-agent/test/suite/agent-session-subagents.test.ts`. Three suites 210 passed, one skipped, ten fixture assertions expected retained cancellations; manager rollback publishes then deletes (task-manager.ts:458–470). Check events and empty list instead.

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:milestone-4:91% -->
2026-12-13 07:58 UTC — Corrected cancellation assertions. Root npm run check passed (formatted three), isolated coding-agent suites 220 passed, one skipped. Strengthen ambiguous result and altered retrieval rejection, explicit lease evidence and disposition checks before final validation.

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:milestone-5:89% -->
2026-12-13 08:00 UTC — Hardened duplicate checks and added filtered retrieval, termination reasons and real implementation guard test. Root check passed (formatted three), focused suites 221 passed, one skipped; new guard fixture ENOENT before launch, add missing nested directory.

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:milestone-6:93% -->
2026-12-13 08:01 UTC — Corrected fixture. Supplied coding-agent suites passed 222, one optional skip including real shared lease release, duplicate denial and retrieval filtering. Final root and agent checks next.

<!-- implementationsubagent-confidence:84a68344-e51e-42cb-a8cc-c00d2fa489ec:final:93% -->
2026-12-13 08:01 UTC — Completed 3a.1 commit barrier. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; packages/agent Vitest agent-loop 40/40; packages/coding-agent Vitest suite/agent-session-boundaries, suite/agent-session-subagents and subagent-task-tools 222 passed, one skipped. Faux real-session proof through append and active projection, explicit end/error/abort/expiry and lease paths; no live providers. Six files above and ledger only. No deviations or blockers. Private activation only; codemode bridge, acknowledgment and settlement remain separate.

## 3a.1 — Codemode token transport

<!-- implementationsubagent-confidence:c129a9f4-0553-419f-b992-bff49c933f0c:initial:89% -->
2026-12-13 08:03 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing batch keys, sandbox return and real faux session fixtures support invocation-scoped export and isolated checks; guard JSON coercion and spills.

<!-- implementationsubagent-confidence:c129a9f4-0553-419f-b992-bff49c933f0c:milestone-1:88% -->
2026-12-13 08:06 UTC — `packages/codemode/src/{types,runtime/{execution,protocol,vm,prelude-source}}.ts` support opaque return fields by sandbox identity, not JSON coercion. Local workspace codemode tsc build passed for worker execution. Next connect native boundary, catalog and budget.

<!-- implementationsubagent-confidence:c129a9f4-0553-419f-b992-bff49c933f0c:milestone-2:89% -->
2026-12-13 08:09 UTC — Added explicit VM return provenance and `packages/coding-agent/src/{core/{agent-session,subagents/task-tools},extensions/codemode/{identity,execute}}.ts` for per-argument binding, callable catalog, preview/spill protection and post-truncation export. Local worker tsc and isolated root check passed (formatted three). Next real script tests.

<!-- implementationsubagent-confidence:c129a9f4-0553-419f-b992-bff49c933f0c:milestone-3:92% -->
2026-12-13 08:10 UTC — `packages/coding-agent/test/suite/agent-session-subagents.test.ts` real scripts and supplied isolated Vitest trio passed 224, one skip. Both paths verified including inner/outer suppression, mixed, stale and over-budget. Next strengthen sandbox identity tests and verify root.

<!-- implementationsubagent-confidence:c129a9f4-0553-419f-b992-bff49c933f0c:milestone-4:93% -->
2026-12-13 08:13 UTC — Root check passed (formatted suite); `packages/codemode/test/sandbox.test.ts` 159/159 with opaque field identity and forgery checks. Preserved usage on rejected exports, stripped nested result previews including errors and verified ineligible catalog. Isolated coding-agent trio now 225 passed, one skip. Final root and post-format checks next.

<!-- implementationsubagent-confidence:c129a9f4-0553-419f-b992-bff49c933f0c:final:93% -->
2026-12-13 08:14 UTC — Completed single-use transport. Isolated TMPDIR and HF_TOKEN unset: root `npm run check` passed (formatted four); post-format Vitest packages/codemode sandbox 159 passed and packages/coding-agent suite/agent-session-codemode, suite/agent-session-subagents, subagent-task-tools 225 passed, one optional skip. Real QuickJS and faux sessions verify receipt and report, negative paths, legacy and worker isolation. Nine sources, two tests above and ledger only. No deviations or blockers. Private activation; acknowledgment and live rollout separate.

## 3a.1 — Provider acknowledgment

<!-- implementationsubagent-confidence:08de11b2-e739-4f49-bdbe-05d39421d08c:initial:88% -->
2026-12-13 08:16 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing commit, request trace, response binding and faux session fixtures support bounded multi-proof and isolated focused checks. No activation.

<!-- implementationsubagent-confidence:08de11b2-e739-4f49-bdbe-05d39421d08c:milestone-1:87% -->
2026-12-13 08:19 UTC — `packages/coding-agent/src/core/{request-provenance,subagents/task-tools,session-manager}.ts` now track bounded hashes, first exposure and projection revocation. Session edit rejected duplicate anchor; retry unique lease context and wire SDK and tests.

<!-- implementationsubagent-confidence:08de11b2-e739-4f49-bdbe-05d39421d08c:milestone-2:87% -->
2026-12-13 08:20 UTC — Wired `agent-session.ts`, `sdk.ts` and `test/suite/agent-session-subagents.test.ts` direct/nested, multi-proof, removal, failed responses, replay and usage. Ready for isolated validation.

<!-- implementationsubagent-confidence:08de11b2-e739-4f49-bdbe-05d39421d08c:milestone-3:91% -->
2026-12-13 08:21 UTC — Isolated focused Vitest 249 passed, one skipped. Root npm run check passed (formatted three). Add explicit manager implementation fence test, bind pending proof to current run and recheck.

<!-- implementationsubagent-confidence:08de11b2-e739-4f49-bdbe-05d39421d08c:milestone-4:92% -->
2026-12-13 08:22 UTC — Current-run binding and injected implementation with real shared lease passed: same batch, provider callback and length fenced; fresh toolUse released. Focused 250 passed, one skipped; root check passed (formatted suite). Add in-flight edit and replay after temporary redaction before final checks.

<!-- implementationsubagent-confidence:08de11b2-e739-4f49-bdbe-05d39421d08c:final:93% -->
2026-12-13 08:23 UTC — Completed provider acknowledgment. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted suite); packages/coding-agent Vitest subagent-task-tools, suite/agent-session-subagents and sidetask-selected 251 passed, one optional skip. Faux provider-facing sends and real codemode cover exact direct/nested proofs, multiple reports, temporary filtering, replay, in-flight and later edits, unsuccessful responses, fence and single-count progress without new usage. Five core files, suite and ledger above only. No deviations or blockers; no live provider, project-model suite or build. Settlement consumers and activation remain separate.

## 3b — Generation inbox

<!-- implementationsubagent-confidence:5bc0221b-af49-4f45-b1ce-79eaa0bfe726:initial:90% -->
2026-12-13 08:24 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Manager publications, pre-projection request hook and private faux session fixture support bounded notices and isolated validation. No activation or blockers.

<!-- implementationsubagent-confidence:5bc0221b-af49-4f45-b1ce-79eaa0bfe726:milestone-1:88% -->
2026-12-13 08:25 UTC — `packages/coding-agent/src/core/{agent-session,subagents/task-manager}.ts` added rollback flag, isolated typed state and generation inbox flushed before projection. Next exercise actual requests, suppression, stale owners and batch ordering.

<!-- implementationsubagent-confidence:5bc0221b-af49-4f45-b1ce-79eaa0bfe726:milestone-2:88% -->
2026-12-13 08:26 UTC — Added idle, coalescing, observer failure, acknowledgment, rollback ordering, abort, retry and reload probes in `packages/coding-agent/test/suite/agent-session-subagents.test.ts`. Ready for supplied checks.

<!-- implementationsubagent-confidence:5bc0221b-af49-4f45-b1ce-79eaa0bfe726:milestone-3:92% -->
2026-12-13 08:27 UTC — Isolated focused pair 233 passed, one skipped. Root npm run check passed (formatted two). Review generation cleanup and strengthen earliest terminal and suppression evidence before final validation.

<!-- implementationsubagent-confidence:5bc0221b-af49-4f45-b1ce-79eaa0bfe726:milestone-4:91% -->
2026-12-13 08:27 UTC — Suppress stale evicted retrieval hints; added real scout fast-completion probe between launch commit and provider projection with exact receipt count. Rechecking.

<!-- implementationsubagent-confidence:5bc0221b-af49-4f45-b1ce-79eaa0bfe726:milestone-5:93% -->
2026-12-13 08:28 UTC — Fast scout request and single receipt passed; isolated pair 234 passed, one skipped. Root npm run check passed (formatted two). Post-format focused repeat next.

<!-- implementationsubagent-confidence:5bc0221b-af49-4f45-b1ce-79eaa0bfe726:final:93% -->
2026-12-13 08:28 UTC — Completed generation inbox. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; packages/coding-agent Vitest suite/agent-session-subagents and suite/agent-session-boundaries again 234 passed, one optional skip. Faux sessions verify simultaneous idle, event isolation, acknowledgment, launch order, boundary commit, abort, retry, reload and single billing. Compaction/review exclusions guarded, not separately raced. Two core files, suite above and ledger only. No blockers or deviations; settlement and activation remain separate.

## 3b — Low-level polling guard
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:initial:88% -->
2026-12-13 08:30 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing batch summaries, turn hooks, cache drain and faux private fixture support one bounded guard and focused request counts. No activation or settlement changes planned.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:milestone-1:87% -->
2026-12-13 08:32 UTC — `packages/agent/src/{agent,agent-loop,types}.ts` defer input selection through preparation on opt-in turns and expose one-shot wake. Corrected comment anchor. Next bind guard, cache and cancellation; exercise via source-aliased suites.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:milestone-2:86% -->
2026-12-13 08:34 UTC — `packages/coding-agent/src/core/{agent-session,subagents/{task-tools,task-manager}}.ts` integrate run counters, sticky reason, targeted drain, deferred terminal/user wake and cache barrier. Next add request-count probes and check existing fixtures.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:milestone-3:84% -->
2026-12-13 08:36 UTC — Added `packages/coding-agent/test/suite/agent-session-subagents.test.ts` probes. Supplied isolated trio 261 passed, one skipped; new acknowledged-report case counted 3 sends instead of 4. Investigate proof path with debugger then recheck.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:milestone-4:87% -->
2026-12-13 08:39 UTC — Confirmed debugger diagnosis at sdk.ts:485: streamFunction spy invalidated proof. Count at ModelRuntime instead. Root check formatted six, Biome misread second `after` function as duplicate test hook; renamed fixture local. Rechecking.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:milestone-5:91% -->
2026-12-13 08:40 UTC — Original isolated trio now 262 passed, one skipped, including four sends/one acknowledgment. Root check passed. Strengthen launch-cap, mixed evidence, timed wait and post-drain wake coverage and simplify boundary checks.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:milestone-6:92% -->
2026-12-13 08:42 UTC — Supplied trio 265 passed, one skipped; root check passed. Verified 32 rolled-back launches, mixed evidence dedup, timed wait, goal-off and post-drain wake. First truncated direct calls skip tool hooks (agent-loop.ts:506); cover first-stop precedence and exceptional required cleanup before final checks.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:milestone-7:93% -->
2026-12-13 08:43 UTC — Root check passed; 266 passed, one skipped including first truncated task, explicit end, required cancellation and optional sibling preservation. Separate sibling release for direct drain-isolation proof, then final validation.
<!-- implementationsubagent-confidence:c0014a18-cc28-4670-8132-f232f2a17e90:final:93% -->
2026-12-13 08:44 UTC — Completed low-level polling guard. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; packages/coding-agent Vitest suite/agent-session-{subagents,boundaries,queue} passed 266, one skipped. Optional sibling still running after required drain verified. Real codemode, faux sends and delayed cache-drain barrier, not live replay. Seven source/test files above and ledger only. No deviations or blockers; `TaskTools.notVerifiedReason` available for later settlement. No activation, final-answer or goal-receipt work.

## 3b — Required task settlement
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:initial:88% -->
2026-12-13 08:46 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing run loop, poll wake, commit and visible proofs support a single settlement gate with real faux request counts and isolated focused validation. Private activation only.
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:milestone-1:87% -->
2026-12-13 08:48 UTC — `packages/coding-agent/src/core/{agent-session,subagents/task-tools}.ts` track committed IDs through retention, park, remind and gate review/outcome. Next exercise private real-session requests, adapt intentionally cross-run retrieval fixtures to optional launches and verify queue behavior.
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:milestone-2:87% -->
2026-12-13 08:50 UTC — `packages/coding-agent/test/suite/agent-session-subagents.test.ts` added deferred wake, exact send counts, sticky failure and goal probes. Cross-run fixtures now optional; poll wake tests include ignored reminder. Ready for isolated checks.
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:milestone-3:92% -->
2026-12-13 08:50 UTC — Isolated supplied Vitest trio 278 passed, one skipped. Root npm run check passed (formatted three). Strengthen blocked/cancelled mixed-result and ignored-reminder checks, then repeat both.
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:milestone-4:91% -->
2026-12-13 08:51 UTC — Extracted parking loop, denied extension override of unsatisfied obligations and added mixed blocked/cancelled verdicts and transport retry. Rechecking isolated suites and root.
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:milestone-5:92% -->
2026-12-13 08:52 UTC — Isolated trio 281 passed, one skipped. Root check passed (formatted three); injected worker verdicts plus successful scout and retry counts verified. Add queued review invalidation with later redaction for final evidence.
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:milestone-6:93% -->
2026-12-13 08:53 UTC — Isolated trio 282 passed, one skipped including steering during review, subsequent redaction and no stale approval. Root check passed (formatted suite). Final post-format repeat.
<!-- implementationsubagent-confidence:c38e7c0d-2dd7-47b2-a625-ded39f47d9f0:final:93% -->
2026-12-13 08:53 UTC — Completed required settlement. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; packages/coding-agent Vitest suite/agent-session-{subagents,boundaries,queue} again 282 passed, one optional skip. Real sessions with faux sends, deferred hooks and injected blocked/cancelled worker verdicts verify park, queue, retry, drain, visibility, review and outcome ordering. Two sources, suite and ledger only. No deviations/blockers. Role evidence progress and public activation remain separate.

## 3b — Goal evidence integration
<!-- implementationsubagent-confidence:b4b8ffaf-1586-4213-9711-8ec6fc713823:initial:88% -->
2026-12-13 08:55 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing visible proofs, run identity and goal checkpoints support bounded role receipts and review invalidation. Private faux goal fixture and isolated root check available.
<!-- implementationsubagent-confidence:b4b8ffaf-1586-4213-9711-8ec6fc713823:milestone-1:87% -->
2026-12-13 08:57 UTC — `packages/coding-agent/src/core/{agent-session,subagents/{goal,task-tools}}.ts` now scope request digests and outer control entries, project exact receipts, invalidate changed review inputs. Next exercise real goals and reviewer prompts.
<!-- implementationsubagent-confidence:b4b8ffaf-1586-4213-9711-8ec6fc713823:milestone-2:87% -->
2026-12-13 08:58 UTC — `packages/coding-agent/test/suite/agent-session-subagents.test.ts` new subset 10 passed, discard fixture stopped before review: launch+status then discarded retrieval correctly trips second empty poll (task-tools.ts:304). Seed discarded optional report before goal instead.
<!-- implementationsubagent-confidence:b4b8ffaf-1586-4213-9711-8ec6fc713823:milestone-3:87% -->
2026-12-13 08:58 UTC — Adjusted discard fixture. Root check formatted four files; TS2322 at suite:4382 on inferred optional undefined keys in union. Explicitly type fixture JSON record and rerun.
<!-- implementationsubagent-confidence:b4b8ffaf-1586-4213-9711-8ec6fc713823:milestone-4:91% -->
2026-12-13 08:59 UTC — Corrected fixture. Full isolated suite 248 passed, one skip. Strengthen changed-request, optional blocked and no-report coverage, then repeat focused and root checks.
<!-- implementationsubagent-confidence:b4b8ffaf-1586-4213-9711-8ec6fc713823:milestone-5:92% -->
2026-12-13 09:01 UTC — Empty/cancelled outcomes no longer count as reports. Root check passed (formatted three); isolated suite 251 passed, one skip including request identity and blocked markers. Add explicit optional idle-goal regression before final checks.
<!-- implementationsubagent-confidence:b4b8ffaf-1586-4213-9711-8ec6fc713823:final:93% -->
2026-12-13 09:01:50 UTC — Completed goal integration. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted suite); packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-subagents.test.ts` passed 252, one optional skip. Real faux sessions, codemode and injected gate outcomes verify dedup, visibility, review invalidation, off and optional idle, normal goals unchanged. Three core files, suite and ledger above only. No deviations, blockers or remaining work for this piece; activation separate.

## 3c — Detached owner teardown
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:initial:88% -->
2026-12-13 09:04 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing shared owner gate and run drain converge across hosts; private scout fixture and isolated focused trio support teardown race checks. No activation.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:milestone-1:87% -->
2026-12-13 09:07 UTC — `packages/coding-agent/src/core/{agent-session,agent-session-runtime,subagents/{child,task-manager,task-tools}}.ts` now signal detached run work immediately, guard worker sends, warn before retirement and share managed shutdown drain. Next exercise real private launches, replacements and final receipts.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:milestone-2:87% -->
2026-12-13 09:08 UTC — New `packages/coding-agent/test/suite/agent-session-subagents.test.ts` subset 7/7 passed: busy veto, reload, branch, fork, resume, quit/dispose and parked abort with actual scout usage. Root check formatted three, Biome rejected inline assignment in runtime dispose; split and recheck.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:milestone-3:91% -->
2026-12-13 09:10 UTC — Corrected runtime quit dedup; root check passed. Added direct SDK credential drain, branch guard, startup/required-drain abort and `test/suite/agent-session-runtime.test.ts` receipt ordering. Supplied isolated trio 316 passed, one skip. Next strengthen RPC EOF/signal evidence and repeat checks.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:milestone-4:88% -->
2026-12-13 09:11 UTC — `test/rpc-prompt-response-semantics.test.ts` added controlled detached work through real runtime disposal. Root formatted two, TS2339: session.cwd absent. Use sessionManager.getCwd() in fixture and repeat.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:milestone-5:92% -->
2026-12-13 09:13 UTC — Disambiguated cwd anchor, corrected fixture. Supplied isolated trio 318 passed, one skipped; root check passed without fixes. Add next-request checks on resumed handles and repeat validation.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:milestone-6:85% -->
2026-12-13 09:13 UTC — Next-request subset 3 passed; branch task_result returns Stale task control instead of ended runtime. Investigate generation binding with debugger and recheck.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:milestone-7:92% -->
2026-12-13 09:14 UTC — Confirmed `_createTaskTools` repeated the construction-only activation check during navigation. Moved check to definition creation; host guard retained. Original subset now 4/4, including fresh branch lookup and unavailable historical IDs. Final checks next.
<!-- implementationsubagent-confidence:f3419c48-e6e4-437c-83be-8c1195589640:final:93% -->
2026-12-13 09:15 UTC — Completed 3c. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted one); packages/coding-agent Vitest suite/agent-session-runtime, suite/agent-session-subagents and rpc-prompt-response-semantics passed 318, one optional skip. Real faux scouts verified persisted/in-memory receipts and lifecycle races; in-process RPC triggers verified managed drain with controlled worker, not hard kill. Five core files, three tests and ledger above only. No deviations or blockers; public activation remains separate.

## 3c — Required handoff and controls scope
<!-- implementationsubagent-confidence:a24703cc-7041-4b16-b2e2-2912b7310267:initial:79% -->
2026-12-13 09:17 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Scope bundles independently testable outcomes: transactional loadout protection for all required roles (agent-session.ts:2327–2373,5014–5077) and failed implementation recovery/retention across runs (task-manager.ts:276–287,420–430,640–643). Stopped before code edits per decomposition rule.
<!-- implementationsubagent-confidence:a24703cc-7041-4b16-b2e2-2912b7310267:final:79% -->
2026-12-13 09:17 UTC — Needs decomposition. Ledger only; no tests run. Request separate assignments for control availability with refresh/codemode probes and implementation recovery with pre-ack, failed-run and idempotence probes. Both pending; no other blockers or deviations.

## 3c — Control availability
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:initial:88% -->
2026-12-13 09:18 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Shared selection, refresh and manager reservations support one availability invariant and focused private session checks. No activation.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:milestone-1:87% -->
2026-12-13 09:20 UTC — `packages/coding-agent/src/core/{agent-session,extensions/loader,subagents/{task-tools,native-loadout}}.ts` check candidate controls, provisional reservations and registry veto rollback. Next exercise real registrations, hidden declarations and cleanup.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:milestone-2:87% -->
2026-12-13 09:21 UTC — Added `packages/coding-agent/test/suite/agent-session-subagents.test.ts` real delayed hook, veto, codemode and cancellation checks. Running isolated validation.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:milestone-3:86% -->
2026-12-13 09:21 UTC — New subset 1 passed, 2 failed: late hider not vetoed; explicit tools omit hider and safe. Include both names in fixture allowlist, repeat.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:milestone-4:91% -->
2026-12-13 09:21 UTC — Allowlist corrected; original subset passed 3/3 including subsequent safe registration and actual acknowledgment. Check full pair and root next.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:milestone-5:89% -->
2026-12-13 09:22 UTC — Root formatted four files, Biome noVoidTypeReturn at agent-session.ts:4939. Split early return and strengthen hidden control coverage.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:milestone-6:92% -->
2026-12-13 09:22 UTC — Fixed lint; isolated supplied pair passed 273, one skip. Provider catalogs confirm launcher absence with hidden or missing controls and restoration in direct and codemode. Root recheck next.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:milestone-7:93% -->
2026-12-13 09:23 UTC — Root check passed (formatted suite). Private activation only; repeat focused pair after formatting.
<!-- implementationsubagent-confidence:a0b3d4cb-9ba5-42c4-b3d7-855cf7f58f0a:final:93% -->
2026-12-13 09:23 UTC — Completed control availability. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; packages/coding-agent Vitest subagent-task-tools and suite/agent-session-subagents again passed 273, one optional skip. Real faux sessions verify provisional/terminal veto, late rollback, direct and codemode delivery, role removal, independent manager inspection/cancel and cleanup receipt. Four sources, suite above and ledger only. No deviations or blockers. Public activation and UI remain separate.

## 3c — Trusted implementation recovery
<!-- implementationsubagent-confidence:131a277d-099f-41af-8f95-38e87d85922d:initial:89% -->
2026-12-13 09:26 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Manager retention, filter and session prompt-source seams support separate recovery and delivery state; real manager and faux session tests available. Corrected shell quoting on initial size probe.
<!-- implementationsubagent-confidence:131a277d-099f-41af-8f95-38e87d85922d:milestone-1:88% -->
2026-12-13 09:27 UTC — `packages/coding-agent/src/core/{agent-session,subagents/{task-manager,detached}}.ts` separate lost reports and inspection from delivery, bind recovery to active fresh user run. Next verify manager fences and session source/idle guards.
<!-- implementationsubagent-confidence:131a277d-099f-41af-8f95-38e87d85922d:milestone-2:88% -->
2026-12-13 09:28 UTC — Added `packages/coding-agent/test/{subagent-task-manager,suite/agent-session-subagents}.test.ts` oversized, healthy, spoofed reason, confirmation and fresh-source cases. Ready for isolated checks.
<!-- implementationsubagent-confidence:131a277d-099f-41af-8f95-38e87d85922d:milestone-3:87% -->
2026-12-13 09:28 UTC — Isolated trio 293 passed, one skip; suppressed scout report exposed internal reportLost field in canonical result. Exclude internal flag before serialization, preserve native shape and repeat.
<!-- implementationsubagent-confidence:131a277d-099f-41af-8f95-38e87d85922d:milestone-4:93% -->
2026-12-13 09:30 UTC — Excluded internal loss flag from canonical result; added actual filtered implementation proof. Root npm run check passed (formatted four); isolated Vitest trio passed 294, one optional skip including original scout shape.
<!-- implementationsubagent-confidence:131a277d-099f-41af-8f95-38e87d85922d:final:93% -->
2026-12-13 09:30 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; packages/coding-agent Vitest subagent-task-manager, subagent-task-tools and suite/agent-session-subagents 294 passed, one skipped. Real manager and faux sessions verify active user run only, idle confirmation, sticky failure, unchanged retention and acknowledgment. Three core files, two tests above and ledger only. No deviations/blockers; TUI/RPC callers separate.

## 3d — Background model activation
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:initial:88% -->
2026-12-13 09:31 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing generation gate, declarations and faux host fixture support one activation path and focused validation. Isolated TMPDIR confirmed.
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:milestone-1:87% -->
2026-12-13 09:33 UTC — `packages/coding-agent/src/{core/{agent-session,subagents/task-tools},modes/interactive/components/settings-selector}.ts` wired real gate, candidate roles, prompt/catalog and saved toggle. Next replace test activation and capture actual requests.
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:milestone-2:87% -->
2026-12-13 09:34 UTC — Removed bypasses in `test/{suite/agent-session-subagents,default-tools-setting}.test.ts`, extended host, routing, budget, exclusion and `test/settings-selector.test.ts` checks. Isolated trio 331 passed, one skip, stale-control fixture expected disabled reload after mock removal. Explicitly disable before reload; add public trace.
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:milestone-3:84% -->
2026-12-13 09:36 UTC — Explicit reload disable passed; new two-scout SDK trace timed out at 30s. Investigate callback ordering and park with debugger then repeat.
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:milestone-4:87% -->
2026-12-13 09:38 UTC — Confirmed debugger finding at task-tools.ts:325 and agent-session.ts:1495: cancellation parks before fourth request. Release workers on draining instead. Trace now reaches retrieval, two receipts not one (both scouts sent). Verify each independently and no retrieval charges.
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:milestone-5:91% -->
2026-12-13 09:39 UTC — Trace and reload now pass 2/2; per-worker output charges 1 and 4 confirmed before/after retrieval. Root npm run check passed (formatted five). Add MCP absence and dynamic role schema probes before final validation.
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:milestone-6:90% -->
2026-12-13 09:41 UTC — New `test/readsubagent-mcp.test.ts` listing/denial passed in isolation (avoid project-model tests). Dynamic role probe expected const but TypeBox emitted singleton anyOf. Match actual schema and repeat.
<!-- implementationsubagent-confidence:610789fd-0c54-4556-a5b6-1202c09330f8:final:93% -->
2026-12-13 09:42 UTC — Completed background model activation. Matched singleton anyOf and shared final role descriptions with catalog. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two); packages/coding-agent requested Vitest trio passed 334, one optional skip; changed MCP case passed separately via `-t "fully opted-in MCP"` to avoid project-model cases. Real faux SDK, codemode and MCP evidence, not live provider choice. Three sources, four tests above and ledger only. No blockers or product deviations; /tasks, manual detachment and RPC handlers separate.

## 3d — Manual background transfer
<!-- implementationsubagent-confidence:2e795d2b-2fca-4205-af5f-faa4f2dcb05b:initial:89% -->
2026-12-13 09:45 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing reserveTarget, linked hooks, RPC write barrier and loopback fixtures support one receipt-gated transfer and focused checks. Corrected shell quoting during orientation. No blockers.
<!-- implementationsubagent-confidence:2e795d2b-2fca-4205-af5f-faa4f2dcb05b:milestone-1:87% -->
2026-12-13 09:47 UTC — `packages/coding-agent/src/{core/{agent-session,subagents/{foreground,detached,task-tools}},modes/rpc/{rpc-mode,rpc-types}}.ts` bind manual UUID, explicit authority, linked reservation and awaited UI/RPC receipt. Next exercise delayed delivery, cancellation, controls and actual worker requests.
<!-- implementationsubagent-confidence:2e795d2b-2fca-4205-af5f-faa4f2dcb05b:milestone-2:87% -->
2026-12-13 09:48 UTC — Added `packages/coding-agent/test/{sidetask-selected,rpc-prompt-response-semantics}.test.ts` loopback and controlled RPC flush cases. Ready for isolated checks.
<!-- implementationsubagent-confidence:2e795d2b-2fca-4205-af5f-faa4f2dcb05b:milestone-3:92% -->
2026-12-13 09:49 UTC — Supplied isolated Vitest trio 352 passed, one optional skip. Root npm run check passed (formatted four files). Strengthen provider task_result, expiry and task-local cancellation evidence before final repeat.
<!-- implementationsubagent-confidence:2e795d2b-2fca-4205-af5f-faa4f2dcb05b:milestone-4:93% -->
2026-12-13 09:50 UTC — New manual UI subset 8/8 passed including follow-up task_result on loopback, injected expiry and post-transfer cancellation. Final root and focused validation next.
<!-- implementationsubagent-confidence:2e795d2b-2fca-4205-af5f-faa4f2dcb05b:final:94% -->
2026-12-13 09:51 UTC — Completed manual transfer. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted one test); packages/coding-agent Vitest sidetask-selected, rpc-prompt-response-semantics and suite/agent-session-subagents passed 354, one optional skip. Real manager and loopback with UI callback plus in-process RPC with controlled stdout flush, not standalone hosts. Six sources, two tests above and ledger only. No deviations or blockers; fork and user inspection surfaces remain separate.

## 3d — Local task inspection
<!-- implementationsubagent-confidence:e069ff63-bf63-4391-9500-fe357d0e23d2:initial:89% -->
2026-12-13 09:52 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Child snapshots, manager publication and session generation allow separate safe history with focused manager and faux checks. Corrected malformed directory probe; isolated TMPDIR present.
<!-- implementationsubagent-confidence:e069ff63-bf63-4391-9500-fe357d0e23d2:milestone-1:87% -->
2026-12-13 09:55 UTC — `packages/coding-agent/src/core/{agent-session,subagents/{child,tools,task-manager}}.ts` now project bounded private call labels and host snapshots. Next verify real lenses, omissions, cancellation and stale IDs; update budget stress to use valid model identifiers.
<!-- implementationsubagent-confidence:e069ff63-bf63-4391-9500-fe357d0e23d2:milestone-2:88% -->
2026-12-13 09:56 UTC — `packages/coding-agent/test/{subagent-task-manager,suite/agent-session-subagents}.test.ts` exercise expanded and evicted activity, receipt replacement, real lenses, disabled controls and reload. Running supplied checks.
<!-- implementationsubagent-confidence:e069ff63-bf63-4391-9500-fe357d0e23d2:milestone-3:87% -->
2026-12-13 09:56 UTC — Isolated Vitest trio 307 passed, one skip. Root check formatted five files then TS4053: public session return types reference private Child. Name public snapshot types, refine renderer projection and recheck.
<!-- implementationsubagent-confidence:e069ff63-bf63-4391-9500-fe357d0e23d2:milestone-4:89% -->
2026-12-13 09:57 UTC — Named TaskSummary/TaskInspection and exposed ChildUsage, duration and native worker outcome directly in inspection. Rechecking both commands.
<!-- implementationsubagent-confidence:e069ff63-bf63-4391-9500-fe357d0e23d2:milestone-5:92% -->
2026-12-13 09:58 UTC — Root check passed (formatted four); isolated trio 307 passed, one skip. Add explicit nested budget, malformed model and cross-worker eviction evidence before final checks.
<!-- implementationsubagent-confidence:e069ff63-bf63-4391-9500-fe357d0e23d2:final:93% -->
2026-12-13 09:59 UTC — Completed local inspection. Bounded scratch previews, protected model labels and verified nested oldest-first eviction. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two); packages/coding-agent Vitest subagent-task-manager, subagent-task-tools and suite/agent-session-subagents passed 308, one optional skip. Manager and faux session checks verified private history isolation, active/terminal usage, stale owners and cancellation without model tools. Four core files, two tests above and ledger only. No deviations/blockers; UI/RPC callers remain separate.

## 3d — Typed RPC task management
<!-- implementationsubagent-confidence:5682d3b3-8621-4c31-bff1-b30c7286cccc:initial:90% -->
2026-12-13 10:00 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Session APIs, JSONL dispatch and controlled RPC host support focused workflow and root checks. Corrected shell quoting on orientation probe; isolated TMPDIR present.
<!-- implementationsubagent-confidence:5682d3b3-8621-4c31-bff1-b30c7286cccc:milestone-1:89% -->
2026-12-13 10:03 UTC — `packages/coding-agent/src/modes/rpc/{rpc-client,rpc-mode,rpc-types}.ts` wired gated commands, history-free detail, recovery and promptWithReceipt. Existing JsonAgentSessionEvent includes task events. Next verify client and actual wire records with controlled tasks.
<!-- implementationsubagent-confidence:5682d3b3-8621-4c31-bff1-b30c7286cccc:milestone-2:92% -->
2026-12-13 10:04 UTC — Added JSONL client bridge and workflow, unsupported, malformed, stale, recovery and poll probes in `packages/coding-agent/test/rpc-prompt-response-semantics.test.ts`. Isolated supplied suite passed 29/29. Root check and docs next.
<!-- implementationsubagent-confidence:5682d3b3-8621-4c31-bff1-b30c7286cccc:milestone-3:89% -->
2026-12-13 10:04 UTC — Root check formatted four files, TS2322 fixture: broad StopReason invalid for done event. Use literal stop/toolUse and recheck; improve controlled parent timing.
<!-- implementationsubagent-confidence:5682d3b3-8621-4c31-bff1-b30c7286cccc:milestone-4:92% -->
2026-12-13 10:06 UTC — Narrowed done reason, gated parent, covered handled promptAndWait and updated `packages/coding-agent/docs/{rpc,rpc-commands}.md`. Isolated root check passed (formatted two), focused suite 30/30. Correct run-lifecycle link and strengthen delivery boundary before final verification.
<!-- implementationsubagent-confidence:5682d3b3-8621-4c31-bff1-b30c7286cccc:milestone-5:93% -->
2026-12-13 10:06 UTC — Corrected docs anchor. Required model launch probe passed: real task_start, target veto, matching ID, unacknowledged failed detail, not_verified before settlement and one prompt response. Final checks next.
<!-- implementationsubagent-confidence:5682d3b3-8621-4c31-bff1-b30c7286cccc:final:94% -->
2026-12-13 10:07 UTC — Completed typed RPC management. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted one test); from packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/rpc-prompt-response-semantics.test.ts` 31/31. Real in-process client/host with controlled JSONL, scripted parent and injected failed handoff, not standalone or paid providers. Three RPC sources, test, two docs and ledger above only. No deviations, blockers or remaining work for this piece.

## 3d — TUI /tasks
<!-- implementationsubagent-confidence:021de1fe-a6fc-42eb-ba4e-4f645b5a06c3:initial:89% -->
2026-12-13 10:09 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing local APIs, classifier and overlay lifecycle support one command with focused UI and routing checks. No blockers.
<!-- implementationsubagent-confidence:021de1fe-a6fc-42eb-ba4e-4f645b5a06c3:milestone-1:88% -->
2026-12-13 10:11 UTC — `packages/coding-agent/src/{core/agent-session,modes/{print-mode,interactive/interactive-mode}}.ts` route before queue/expansion, suppress collisions and reject non-UI prompts. Next wire overlay and verify live, terminal and unsupported paths.
<!-- implementationsubagent-confidence:021de1fe-a6fc-42eb-ba4e-4f645b5a06c3:milestone-2:87% -->
2026-12-13 10:12 UTC — Added `components/{task-browser,subagent-tool-renderer}.ts` overlay and shared worker card. Root check formatted three then TS2304: browser footer references content-local wrap. Correct scope, strengthen narrow confirmation and add tests.
<!-- implementationsubagent-confidence:021de1fe-a6fc-42eb-ba4e-4f645b5a06c3:milestone-3:91% -->
2026-12-13 10:15 UTC — Corrected footer and added visible confirmation guard. `test/{interactive-mode-startup-input,interactive-mode-status,print-mode,task-browser}.test.ts` and requested queue suite passed 78/78 with isolated TMPDIR and HF_TOKEN unset. Real manager, overlay handle and remapped input exercised. Root recheck next.
<!-- implementationsubagent-confidence:021de1fe-a6fc-42eb-ba4e-4f645b5a06c3:milestone-4:89% -->
2026-12-13 10:15 UTC — Root check formatted five files, TS2322 on widened cache action at task-browser.ts:220. Preserve literal types and recheck.
<!-- implementationsubagent-confidence:021de1fe-a6fc-42eb-ba4e-4f645b5a06c3:milestone-5:92% -->
2026-12-13 10:16 UTC — Preserved cache literal, showed newest 30 history entries per worker and navigation hints. Isolated root check passed (formatted one); five focused suites 78/78. Strengthen truncation, stale ID and confirmation refusal evidence before final checks.
<!-- implementationsubagent-confidence:021de1fe-a6fc-42eb-ba4e-4f645b5a06c3:final:93% -->
2026-12-13 10:17 UTC — Completed local /tasks. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted test); packages/coding-agent Vitest interactive-mode-startup-input, print-mode, suite/agent-session-queue, interactive-mode-status and task-browser passed 79/79 including truncation, stale handle, decline, width and cleanup. Real session/manager and simulated terminal with controlled workers; not standalone. Five sources, four tests above and ledger only. No deviations/blockers; activity indicator separate.

## 3d — TUI task activity and usage docs
<!-- implementationsubagent-confidence:36d90278-0e39-465f-a9af-be8de113dd4f:initial:89% -->
2026-12-13 10:18 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Session events, local summaries and TUI fixtures support a bounded generation-aware indicator, matching docs and isolated focused checks. No blockers.
<!-- implementationsubagent-confidence:36d90278-0e39-465f-a9af-be8de113dd4f:milestone-1:88% -->
2026-12-13 10:20 UTC — Added `packages/coding-agent/src/modes/interactive/{components/task-activity,interactive-mode}.ts` status sibling, 150ms coalescing and owner guard. Next verify disabled, burst, settlement and reset paths and document usage.
<!-- implementationsubagent-confidence:36d90278-0e39-465f-a9af-be8de113dd4f:milestone-2:87% -->
2026-12-13 10:21 UTC — Added `test/interactive-mode-status.test.ts` fake-clock coverage. Isolated trio 58 passed, one width-1 assertion failed: truncateToWidth adds ANSI reset. Slice only the plain ASCII compact fallback; repeat checks.
<!-- implementationsubagent-confidence:36d90278-0e39-465f-a9af-be8de113dd4f:milestone-3:92% -->
2026-12-13 10:22 UTC — Width fallback corrected; updated package `docs/{subagents,settings,slash-commands}.md` and `CHANGELOG.md`. Isolated focused trio 59/59; root npm run check passed (formatted two). Add explicit old-row invalidation without pending timers and repeat validation.
<!-- implementationsubagent-confidence:36d90278-0e39-465f-a9af-be8de113dd4f:final:93% -->
2026-12-13 10:23 UTC — Completed. Corrected test anchor after formatting. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; packages/coding-agent Vitest interactive-mode-status, task-browser and interactive-mode-startup-input 60/60. Fake-clock and TUI fixtures verify burst coalescing, narrow widths, inactive settings, sanitized outcomes, idle, generation, rollback and reset; docs checked against source. Two sources, one test, four docs above and ledger only. No deviations or blockers; live terminal and standalone release checks separate.

## Stage 3 review — Lost implementation fence
<!-- implementationsubagent-confidence:465b5b72-7386-4699-9d4b-7ee73887c03b:initial:90% -->
2026-12-13 10:28 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Manager admission/eviction and browser confirmation share loss flags; provider acknowledgment fixture, manager races and isolated checks give a bounded validation path. No blockers.
<!-- implementationsubagent-confidence:465b5b72-7386-4699-9d4b-7ee73887c03b:milestone-1:89% -->
2026-12-13 10:30 UTC — `packages/coding-agent/src/{core/subagents/task-manager,modes/interactive/components/task-browser}.ts` separate delivery from inspection and guard late positive flags. Next verify actual provider acknowledgment, goal refusal, saturation, cancellation and browser confirmation.
<!-- implementationsubagent-confidence:465b5b72-7386-4699-9d4b-7ee73887c03b:milestone-2:89% -->
2026-12-13 10:31 UTC — `packages/coding-agent/test/{subagent-task-manager,task-browser,suite/agent-session-subagents}.test.ts` cover acknowledgment before fresh user input, goal loss, pinned retention and late cancellation. Ready for focused validation.
<!-- implementationsubagent-confidence:465b5b72-7386-4699-9d4b-7ee73887c03b:milestone-3:93% -->
2026-12-13 10:31 UTC — Isolated Vitest four suites 344 passed, one skipped. Root npm run check passed (formatted four). Strengthen goal case with contradictory completed native state and recheck after formatting.
<!-- implementationsubagent-confidence:465b5b72-7386-4699-9d4b-7ee73887c03b:final:94% -->
2026-12-13 10:32 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; from packages/coding-agent Vitest subagent-task-manager, suite/agent-session-subagents, rpc-prompt-response-semantics and task-browser again 344 passed, one optional skip. Real faux request acknowledgment before fresh user denial, explicit inspection, retention exhaustion, late success and injected contradictory goal result verified; sticky not_verified with no reviewer. Browser and RPC harnesses, no live hosts. Two source files, three tests above and ledger only; no deviations, remaining work or blockers.

## Stage 3 — Authorization repair scope
<!-- implementationsubagent-confidence:69dbdf6b-f259-4244-9d18-1b223ef1762f:initial:79% -->
2026-12-13 10:34 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Two independently testable outcomes: prompt source authority for settings saves (`packages/coding-agent/src/core/agent-session.ts:3089–3141,3896–3901`) and outer codemode authorization through mutable tool hooks (:1062–1117,1246). Neither depends on the other. Stopped under single-piece rule.
<!-- implementationsubagent-confidence:69dbdf6b-f259-4244-9d18-1b223ef1762f:final:79% -->
2026-12-13 10:34 UTC — Needs decomposition. Ledger only; no code edits or checks. Request separate prompt-origin/legacy routing and codemode mutation/side-effect assignments with real session regressions. Both pending; no other blockers or deviations.

## Stage 3 — Extension prompt authority
<!-- implementationsubagent-confidence:168b17a8-4c37-44d5-9ef2-4f9015774825:initial:93% -->
2026-12-13 10:35 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Native classifier precedes expansion and excludes legacy collisions; real session tests and isolated root check available.
<!-- implementationsubagent-confidence:168b17a8-4c37-44d5-9ef2-4f9015774825:milestone-1:92% -->
2026-12-13 10:36 UTC — `packages/coding-agent/src/core/agent-session.ts` rejects native extension input before dispatch. `test/suite/agent-session-subagents.test.ts` covers both directions, user saves and legacy collisions. Ready for isolated validation.
<!-- implementationsubagent-confidence:168b17a8-4c37-44d5-9ef2-4f9015774825:milestone-2:95% -->
2026-12-13 10:36 UTC — Isolated HF_TOKEN-unset agent-session-subagents Vitest passed 283, one skipped. No save or agent prompt on denied requests; user and legacy routes verified. Root check next.
<!-- implementationsubagent-confidence:168b17a8-4c37-44d5-9ef2-4f9015774825:final:96% -->
2026-12-13 10:36 UTC — Completed. Root `npm run check` passed (Biome formatted one file); focused suite above verifies real prompt and sendUserMessage with expansion on/off and collision ownership. Two files above and ledger only. No deviations, remaining work or blockers for this piece.

## Stage 3 — Codemode transaction repair
<!-- implementationsubagent-confidence:1a67a687-b84a-446d-a29a-46aaf00cf836:initial:90% -->
2026-12-13 10:37 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. One outer transport governs script binding and export selection; real script fixtures and supplied checks available.
<!-- implementationsubagent-confidence:1a67a687-b84a-446d-a29a-46aaf00cf836:milestone-1:89% -->
2026-12-13 10:39 UTC — `packages/coding-agent/src/{core/{agent-session,subagents/task-tools},extensions/codemode/{execute,identity}}.ts` gate nested controls on actual parsed source and bound export attempts before dispatch/retention. Next exercise real scripts and manager.
<!-- implementationsubagent-confidence:1a67a687-b84a-446d-a29a-46aaf00cf836:milestone-2:89% -->
2026-12-13 10:40 UTC — `packages/coding-agent/test/{subagent-task-tools,suite/agent-session-subagents}.test.ts` cover changed hooks, repeated caught attempts, rollback and independent invocation. Ready for isolated checks.
<!-- implementationsubagent-confidence:1a67a687-b84a-446d-a29a-46aaf00cf836:milestone-3:92% -->
2026-12-13 10:40 UTC — Supplied isolated Vitest trio 318 passed, one skipped. Real script denial, one manager call and ordinary mutation verified. Root check next.
<!-- implementationsubagent-confidence:1a67a687-b84a-446d-a29a-46aaf00cf836:milestone-4:93% -->
2026-12-13 10:41 UTC — Root npm run check passed (formatted two). Add interleaved mixed export before first execution, then final verification.
<!-- implementationsubagent-confidence:1a67a687-b84a-446d-a29a-46aaf00cf836:final:94% -->
2026-12-13 10:41 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; packages/coding-agent Vitest subagent-task-tools, suite/agent-session-subagents and suite/agent-session-codemode passed 319, one optional skip. Real QuickJS/faux sessions and interleaved manager calls cover mutation, repeated and mixed exports, exact token, discard and spill paths. Four sources, two tests above and ledger only. No activation changes, deviations, remaining work or blockers.

## Stage 3 — Parent prompt preflight race
<!-- implementationsubagent-confidence:96d02231-28a5-4812-be8d-aa048e16cf16:initial:91% -->
2026-12-13 10:43 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Shared prompt admission can recheck after async auth before run mutation. Controlled RPC session supports deferred auth and a real required launch, plus supplied isolated checks. No blockers.
<!-- implementationsubagent-confidence:96d02231-28a5-4812-be8d-aa048e16cf16:milestone-1:90% -->
2026-12-13 10:44 UTC — `packages/coding-agent/src/core/agent-session.ts` rechecks managed ownership synchronously before _startRun and shares already-expanded queue handling with the streaming path. RPC maps existing preflight callback/errors directly. Next exercise delayed authentication and run abort.
<!-- implementationsubagent-confidence:96d02231-28a5-4812-be8d-aa048e16cf16:milestone-2:90% -->
2026-12-13 10:44 UTC — Added real in-process RPC race cases in `packages/coding-agent/test/rpc-prompt-response-semantics.test.ts` with deferred auth and target hook, both queues and default rejection. Ready for focused validation.
<!-- implementationsubagent-confidence:96d02231-28a5-4812-be8d-aa048e16cf16:milestone-3:89% -->
2026-12-13 10:45 UTC — Isolated trio 331 passed, one skipped, three new fixture failures: session summary omits runId, unlike manager.list() TaskStatus. Aborted IDs and settlement matched. Capture original manager identity and recheck.
<!-- implementationsubagent-confidence:96d02231-28a5-4812-be8d-aa048e16cf16:milestone-4:92% -->
2026-12-13 10:45 UTC — Captured original TaskStatus. Root `npm run check` passed (formatted two files), including types. Ready for final isolated trio.
<!-- implementationsubagent-confidence:96d02231-28a5-4812-be8d-aa048e16cf16:final:94% -->
2026-12-13 10:46 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; packages/coding-agent Vitest rpc-prompt-response-semantics, suite/agent-session-queue and suite/agent-session-subagents passed 334, one optional skip. In-process RPC through shared SDK prompt path verified delayed rejection or queued delivery, one parent start, original run and required ID on abort, worker drain, one settlement and successful fresh submission. No separate live host. Source, test above and ledger only; no deviations, remaining work or blockers.

## Stage 3 — Mixed termination precedence
<!-- implementationsubagent-confidence:e0b50654-fd66-4249-aa56-e836540c8ece:initial:90% -->
2026-12-13 10:47 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Both execution modes finalize calls before shared session disposition; real faux polls and launch fixtures plus isolated checks support focused validation. No blockers.
<!-- implementationsubagent-confidence:e0b50654-fd66-4249-aa56-e836540c8ece:milestone-1:89% -->
2026-12-13 10:48 UTC — `packages/agent/src/{types,agent-loop}.ts` capture any termination before result hooks and event mutation, retaining all-final legacy decision. `packages/coding-agent/src/core/agent-session.ts` checks captured disposition before commit. Next exercise permission, success and mutable hooks in both suites.
<!-- implementationsubagent-confidence:e0b50654-fd66-4249-aa56-e836540c8ece:milestone-2:85% -->
2026-12-13 10:49 UTC — `packages/agent/test/agent-loop.test.ts` passed 41/41. New `packages/coding-agent/test/suite/agent-session-subagents.test.ts` mixed subset: two failures, terminated disposition but two stream calls instead of one. Investigate shared spy or continuation with debugger; bounded recheck available.
<!-- implementationsubagent-confidence:e0b50654-fd66-4249-aa56-e836540c8ece:milestone-3:92% -->
2026-12-13 10:50 UTC — Confirmed debugger finding: harness.session.modelRuntime shared at suite:161. Parameterized control and mode independently. Original subset now passes 8/8 with one stream and zero dispatch each. Root check next.
<!-- implementationsubagent-confidence:e0b50654-fd66-4249-aa56-e836540c8ece:milestone-4:93% -->
2026-12-13 10:51 UTC — Isolated root npm run check passed (formatted two tests). Add managed mixed non-control permission regression for legacy continuation, then final validation.
<!-- implementationsubagent-confidence:e0b50654-fd66-4249-aa56-e836540c8ece:final:94% -->
2026-12-13 10:52 UTC — Completed mixed termination precedence. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted suite); packages/agent Vitest agent-loop 41/41 and packages/coding-agent Vitest suite/agent-session-subagents and suite/agent-session-boundaries 322 passed, one skipped. Real faux sessions verified successful, denied, cleared and added termination alongside start/status, no commit, dispatch, continuation or verification, plus ordinary mixed permission continuation and existing goal coverage. Three sources, two tests above and ledger only. No deviations, remaining work or blockers.

## Stage 3 — Malformed control polling repair
<!-- implementationsubagent-confidence:1c8c567e-25e8-4b44-9199-00456bddb001:initial:90% -->
2026-12-13 10:53 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Shared validation and existing batch keys offer a bounded path; faux request counts and QuickJS fixtures plus isolated root check available.
<!-- implementationsubagent-confidence:1c8c567e-25e8-4b44-9199-00456bddb001:milestone-1:89% -->
2026-12-13 10:55 UTC — `packages/agent/src/{agent,agent-loop,types}.ts` observe validation failure independently of hooks; `packages/coding-agent/src/core/{agent-session,subagents/task-tools}.ts` record failed direct/nested operations without binding arguments. Next exercise actual scripts, goal exclusion and unchanged errors.
<!-- implementationsubagent-confidence:1c8c567e-25e8-4b44-9199-00456bddb001:milestone-2:88% -->
2026-12-13 10:56 UTC — Added `packages/coding-agent/test/suite/agent-session-subagents.test.ts` cases. Isolated supplied pair 321 passed, one skip, two fixture failures: both polls stopped after two sends and excluded both entries, but task-tools.ts:802 deletes completed call records. Assert retained lastBatch summary instead.
<!-- implementationsubagent-confidence:1c8c567e-25e8-4b44-9199-00456bddb001:milestone-3:89% -->
2026-12-13 10:57 UTC — Switched to lastBatch. Root npm run check formatted suite, TS2339 suite:1600: AgentMessage includes messages without content. Narrow by role and repeat checks.
<!-- implementationsubagent-confidence:1c8c567e-25e8-4b44-9199-00456bddb001:milestone-4:92% -->
2026-12-13 10:57 UTC — Narrowed result. Supplied isolated Vitest pair passed 323, one optional skip. Both malformed waits recorded once with zero control hooks; changing successful script returns excluded. Add mixed valid status and malformed launch, then final isolated checks.
<!-- implementationsubagent-confidence:1c8c567e-25e8-4b44-9199-00456bddb001:final:94% -->
2026-12-13 10:58 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted suite); packages/coding-agent Vitest suite/agent-session-subagents and suite/agent-session-codemode passed 324, one optional skip. Faux sessions and QuickJS verify two sends, no launch, goal exclusion, single authorized status beside invalid launch, ordinary validation errors and legacy fixtures. Five sources, suite above and ledger only. No live providers, deviations, remaining work or blockers.

## Stage 3 — Auditable required delivery
<!-- implementationsubagent-confidence:83105a31-8aa8-426c-80f9-48c3aa023ce8:initial:90% -->
2026-12-13 11:00 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Single issuing-request proof lifecycle with SDK bind, repeated preparation and launcher checks; faux session fixtures and isolated focused checks available. No blockers.
<!-- implementationsubagent-confidence:83105a31-8aa8-426c-80f9-48c3aa023ce8:milestone-1:88% -->
2026-12-13 11:03 UTC — `packages/coding-agent/src/core/{sdk,request-provenance}.ts` bind live capability to audited response even before first target. TaskTools edit rejected duplicate pending anchor; retry exact summary context. Raw RPC test launch fixture also needs audited SDK path.
<!-- implementationsubagent-confidence:83105a31-8aa8-426c-80f9-48c3aa023ce8:milestone-2:91% -->
2026-12-13 11:03 UTC — `packages/coding-agent/src/core/{agent-session,subagents/task-tools}.ts` and `test/subagent-task-tools.test.ts` wired issuer checks and request-keyed re-projection. Supplied isolated Vitest trio passed 357, skipped one. Add direct regressions and migrate RPC launch test transport next.
<!-- implementationsubagent-confidence:83105a31-8aa8-426c-80f9-48c3aa023ce8:milestone-3:91% -->
2026-12-13 11:04 UTC — `packages/coding-agent/test/{suite/agent-session-subagents,rpc-prompt-response-semantics}.test.ts` now cover admission, commit drift, optional, virtual compaction with edit and SDK-backed required RPC. Isolated subset passed 8/8. Root check next.
<!-- implementationsubagent-confidence:83105a31-8aa8-426c-80f9-48c3aa023ce8:milestone-4:93% -->
2026-12-13 11:05 UTC — Root npm run check passed (formatted three). Supplied isolated trio plus changed RPC suite passed 398, one skip. Strengthen issuer negative by restoring adapters during launcher hook, then repeat both checks.
<!-- implementationsubagent-confidence:83105a31-8aa8-426c-80f9-48c3aa023ce8:final:94% -->
2026-12-13 11:06 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed without fixes; from packages/coding-agent Vitest subagent-task-tools, suite/agent-session-subagents, sidetask-selected and rpc-prompt-response-semantics again 398 passed, one optional skip. Faux SDK sends verify restored adapters cannot authorize an unaudited issuer, commit rollback, optional dispatch, first launch and legacy surface. Controlled route/threshold and real compaction entry verify surviving and removed evidence. Four core files, three tests above and ledger only. No deviations, blockers or remaining work; no live providers or builds.

## Stage 3 — Detached exception privacy
<!-- implementationsubagent-confidence:28fcece6-d0c9-4069-9af9-f014448d3d93:initial:90% -->
2026-12-13 11:08 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Manager start/finish and linked authorization offer a bounded effect boundary; manager, control and RPC fixtures support sentinel tests and isolated checks. Corrected malformed head probe. No blockers.
<!-- implementationsubagent-confidence:28fcece6-d0c9-4069-9af9-f014448d3d93:milestone-1:89% -->
2026-12-13 11:09 UTC — `packages/coding-agent/src/core/subagents/{task-manager,detached}.ts` now suppress raw throws with phase-specific failures and separate linked pre-effect refusals from lost implementation reports. Next test manager, model and RPC paths, including foreground identity and cleanup.
<!-- implementationsubagent-confidence:28fcece6-d0c9-4069-9af9-f014448d3d93:milestone-2:89% -->
2026-12-13 11:10 UTC — Added sentinel, phase, no-retry and recovery checks in `packages/coding-agent/test/{subagent-task-manager,subagent-task-tools,rpc-prompt-response-semantics}.test.ts`. Ready for supplied isolated checks.
<!-- implementationsubagent-confidence:28fcece6-d0c9-4069-9af9-f014448d3d93:milestone-3:92% -->
2026-12-13 11:11 UTC — Isolated four suites passed 381, one skip; root npm run check passed (formatted three). Harden synchronous implementation reservation and rollback cleanup exceptions too, then recheck. Prior ledger replacement was a no-op.
<!-- implementationsubagent-confidence:28fcece6-d0c9-4069-9af9-f014448d3d93:milestone-4:88% -->
2026-12-13 11:12 UTC — Added lease error isolation and tests. Root check passed (formatted one); four suites 381 passed, one skip, rollback test read events synchronously before `task-manager.ts:410` queueMicrotask notification. Await microtask then repeat checks.
<!-- implementationsubagent-confidence:28fcece6-d0c9-4069-9af9-f014448d3d93:final:94% -->
2026-12-13 11:13 UTC — Completed. Awaited observer notification. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed with no fixes; packages/coding-agent Vitest subagent-task-manager, subagent-task-tools, suite/agent-session-subagents and rpc-prompt-response-semantics 382 passed, one optional skip. Manager, repeated model retrieval and controlled JSONL RPC tests verify stable failures, sentinel suppression, no retry, foreground errors and pre/post-effect recovery. Two sources, three tests above and ledger only. No live providers, builds, deviations, remaining work or blockers.

## Stage 3 — RPC shutdown repair scope
<!-- implementationsubagent-confidence:3546ae87-3f95-4782-9aee-d8ed28eee828:initial:79% -->
2026-12-13 11:14 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. Two independent outcomes in `packages/coding-agent/src/modes/rpc/rpc-mode.ts`: disconnected UI cancellation before shutdown drain (:101–131,797–818) and connected client inspection authorization for cancelled lost reports (:437,864–870). Separate tests in `test/rpc-prompt-response-semantics.test.ts` at :1056 and :372. Stopped under single-piece rule.
<!-- implementationsubagent-confidence:3546ae87-3f95-4782-9aee-d8ed28eee828:final:79% -->
2026-12-13 11:14 UTC — Needs decomposition. Ledger only; no implementation or validation run. Request shutdown and pending authorization regression alone, with cancelled report inspection and recovery regression separate. Both pending; no other blockers or deviations.

## Stage 3 — RPC disconnected authorization
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:initial:91% -->
2026-12-13 11:16 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Pending map and common shutdown path plus existing managed cleanup fixture support isolated focused checks. Malformed optional status probe; no edits yet.
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:milestone-1:90% -->
2026-12-13 11:16 UTC — `packages/coding-agent/src/modes/rpc/rpc-mode.ts` unifies editor with dialogs, routes shutdown through cancellation responses before dispose and fences new UI output. Next exercise live and disconnected dialogs with managed drain.
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:milestone-2:89% -->
2026-12-13 11:17 UTC — `packages/coding-agent/test/rpc-prompt-response-semantics.test.ts` adds connected replies, pending and late UI decisions, simulated cleanup receipt and shutdown ordering. Ready for isolated checks.
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:milestone-3:84% -->
2026-12-13 11:18 UTC — Focused Vitest 34 passed, connected test references out-of-scope managed, both shutdown cases timed out. Bounded debugger investigation and recheck next.
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:milestone-4:89% -->
2026-12-13 11:19 UTC — Confirmed debugger finding: agent-session.ts:2303 startup setStatus precedes dialogs; exact assertion before trigger strands authorization during finally. Clear startup output and trigger before assertions; correct connected options.
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:milestone-5:92% -->
2026-12-13 11:20 UTC — Corrected startup and connected fixture. Original isolated RPC suite now 37/37 including both drain paths, no late grants and one accounting receipt. Root check next.
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:milestone-6:93% -->
2026-12-13 11:20 UTC — Root npm run check passed (formatted one file). Repeat focused suite post-format.
<!-- implementationsubagent-confidence:ffa09717-d8bd-469a-a712-0e4849f11c94:final:94% -->
2026-12-13 11:20 UTC — Completed disconnected authorization repair. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/rpc-prompt-response-semantics.test.ts` again 37/37. In-process EOF/SIGTERM, controlled detached execution and simulated receipt verified denial, no new UI, cleanup before credential settlement and single exit; connected replies and prompt tests passed. RPC source, test and ledger only. No deviations, remaining work or blockers for this piece.

## Stage 3 — RPC cancelled implementation recovery
<!-- implementationsubagent-confidence:763521c0-aa6f-4d48-9c1c-da8a01fd279b:initial:93% -->
2026-12-13 11:22 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. RPC detail marker is the isolated mismatch; controlled manager and client fixture support cancellation, delivery and sticky admission checks plus isolated root validation. No blockers.
<!-- implementationsubagent-confidence:763521c0-aa6f-4d48-9c1c-da8a01fd279b:milestone-1:92% -->
2026-12-13 11:23 UTC — `packages/coding-agent/{src/modes/rpc/rpc-mode.ts,test/rpc-prompt-response-semantics.test.ts,docs/rpc-commands.md}` updated. Real RPC cancellation with injected worker and trusted delivery seam tests both loss states, flags and recovery runs. Ready for isolated checks.
<!-- implementationsubagent-confidence:763521c0-aa6f-4d48-9c1c-da8a01fd279b:milestone-2:89% -->
2026-12-13 11:23 UTC — Root check formatted test then TS2322: reportLost accepts true or undefined. RPC suite 38 passed, one new same-run probe reused original admission ID and hit duplicate guard. Correct optional flag and use distinct call IDs before rechecking.
<!-- implementationsubagent-confidence:763521c0-aa6f-4d48-9c1c-da8a01fd279b:milestone-3:94% -->
2026-12-13 11:24 UTC — Corrected both fixture issues. Root npm run check passed without fixes and isolated RPC suite 39/39, including same-run denial with distinct calls and fresh recovery reservation.
<!-- implementationsubagent-confidence:763521c0-aa6f-4d48-9c1c-da8a01fd279b:final:94% -->
2026-12-13 11:24 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/rpc-prompt-response-semantics.test.ts` passed 39/39. In-process RPC verifies terminal inspection, explicit flags, ordinary cancellation denial and sticky failure. Model delivery simulated at manager acknowledgment seam, not live provider. Three files above and ledger only; no deviations, blockers or remaining work for this piece.

### Stage 3 parent verification — bd4a67031

- Three-lens blockers and majors addressed in d555be48c, 3746a6db3 and bd4a67031: lost handoff recovery, mode and codemode authority, overlapping preflight, any-termination precedence, malformed control attempts, bounded exports, delivery capability across repeated preparation, exception privacy and RPC UI shutdown. Parent ran all 37 MCP tests with TMPDIR=/tmp.
- Rebuilt offline and compiled standalone as in Stage 1. Ran real isolated tmux and JSONL RPC processes for both ./pi-test.sh and packages/coding-agent/dist/zzpi 1.9.1 (Darwin arm64). All four loopback SSE runs: 15 parent tools with guidance, two concurrent sidetask workers each with read only, parent read sample.txt before completion, no extra model calls while parked, list/detail and independent optional cancellation, required report retrieved twice, same evidence in both, final answer. Exactly 9 provider requests per run. Tmux showed 2 active / 0 ready, expanded read history, cancellation and completion, then 0 active / 1 ready (uncollected cancellation). RPC verified task outcome, one settlement, EOF exit 0. Scripted calls only; no live model choice or forced kill guarantees.

## 4a — Fork worker policy
<!-- implementationsubagent-confidence:df23cc67-bec2-4948-90b1-db53f6f54f37:initial:90% -->
2026-12-13 11:28 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Shared worker stream, schema factory and isolated loopback fixture support bounded opt-in and focused checks. No host activation.
<!-- implementationsubagent-confidence:df23cc67-bec2-4948-90b1-db53f6f54f37:milestone-1:89% -->
2026-12-13 11:29 UTC — `packages/coding-agent/src/core/subagents/{sidetask,child,selected-context}.ts` now support opt-in indivisible evidence via inherited guards. Next verify schema, worker captures and refusals.
<!-- implementationsubagent-confidence:df23cc67-bec2-4948-90b1-db53f6f54f37:milestone-2:88% -->
2026-12-13 11:30 UTC — Added `packages/coding-agent/test/{sidetask,sidetask-selected}.test.ts` cases. Isolated four suites 76 passed, two fixture failures: redacted user leaves eligible assistant fragment; specialist factory reads environment at construction. Assert fragment and supply real fixture env.
<!-- implementationsubagent-confidence:df23cc67-bec2-4948-90b1-db53f6f54f37:milestone-3:93% -->
2026-12-13 11:31 UTC — Corrected fixtures. Isolated four suites 78/78; root npm run check passed (formatted four, template suggestion). Add exact inclusive byte boundary, address template and recheck.
<!-- implementationsubagent-confidence:df23cc67-bec2-4948-90b1-db53f6f54f37:final:94% -->
2026-12-13 11:31 UTC — Completed worker policy. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two); packages/coding-agent Vitest sidetask-selected, sidetask, sidetask-worker, inherited-destination passed 80/80. Loopback verified immutable quoted summary and full history, exclusions, stale/unbound refusal, 256 KiB vs +1, follow-up limits, tools and no transcript. Default and specialist schemas checked. Three sources, two tests above and ledger only. No deviations/blockers; host activation separate.

## 4a — Fork dispatch activation
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:initial:89% -->
2026-12-13 11:33 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing worker flag, generation factory and loopback harness support a single opt-in activation and focused checks. No blockers.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:milestone-1:87% -->
2026-12-13 11:36 UTC — `packages/coding-agent/src/{core/{agent-session,model-runtime,subagents/{foreground,detached,task-tools}},modes/interactive/{interactive-mode,components/settings-selector}}.ts` wired candidate, issuer physical binding, warning and toggle. Next exercise actual loopback calls and rollback.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:milestone-2:87% -->
2026-12-13 11:36 UTC — `packages/coding-agent/test/{settings-selector,sidetask-selected}.test.ts` now cover live opt-in, rollback, manual and model dispatch including nested/held tasks. Ready for focused checks.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:milestone-3:86% -->
2026-12-13 11:36 UTC — Isolated pair 81 passed, two codemode fixtures failed with no worker. Existing selected fixture explicitly activates codemode. Include callable set and recheck.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:milestone-4:91% -->
2026-12-13 11:36 UTC — Explicit activation corrected both cases: isolated pair passed 83/83, root npm run check passed (formatted five). Review disabled and hook gates then full focused checks.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:milestone-5:89% -->
2026-12-13 11:38 UTC — Guarded foreground nested forks against rewritten outer source via `src/extensions/codemode/{identity,execute}.ts` and session, including foreground-only hosts. Added rewrite and disabled probes. Ready for root and full focused validation.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:milestone-6:92% -->
2026-12-13 11:38 UTC — Root check passed (formatted two), isolated four supplied suites 430 passed, one optional skip. Final review: verify explicit rejection messages, active queue guard and persistence.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:milestone-7:92% -->
2026-12-13 11:39 UTC — Unified manual precheck before reserve, no issuer fallback; added enabled queue, no command history and direct legacy rollback with dormant preference assertions. Final checks next.
<!-- implementationsubagent-confidence:7e728ef7-ca05-4f51-89da-6b9b54893d83:final:93% -->
2026-12-13 11:39 UTC — Completed 4a dispatch. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two); packages/coding-agent Vitest sidetask-selected, settings-selector, suite/agent-session-subagents and rpc-prompt-response-semantics passed 430, one optional skip. Loopback, real codemode and session tests verified foreground/background, issuer and manual cutoff, denial, cancellation, redaction, rollback and legacy baseline; no standalone hosts or paid calls. Nine sources, two tests above and ledger only. No deviations or blockers. Docs and release checks separate.

## Final review — inherited codemode source authorization
<!-- implementationsubagent-confidence:a31a420d-8fba-4e79-8707-0d68715d0812:initial:92% -->
2026-12-13 11:48 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Existing native script and task keys cover both hosts; loopback rewrite fixture and isolated checks available. No blockers.
<!-- implementationsubagent-confidence:a31a420d-8fba-4e79-8707-0d68715d0812:milestone-1:91% -->
2026-12-13 11:50 UTC — `packages/coding-agent/test/sidetask-selected.test.ts` loopback regression before fix: ten selected cases sent three requests instead of two; six launcher assertions expected internal error but codemode reports task_start (error); five passed. Adjust assertion and enable shared source guard.
<!-- implementationsubagent-confidence:a31a420d-8fba-4e79-8707-0d68715d0812:milestone-2:94% -->
2026-12-13 11:50 UTC — `packages/coding-agent/src/{core/agent-session,extensions/codemode/identity}.ts` bind inherited source whenever managed sidetask is enabled. Corrected launcher assertion. Loopback subset 33/33 including native success, injection, redirect and fake executor denial. Root and full pair next.
<!-- implementationsubagent-confidence:a31a420d-8fba-4e79-8707-0d68715d0812:milestone-3:94% -->
2026-12-13 11:51 UTC — Isolated root `npm run check` passed (formatted one file). Final post-format focused pair next.
<!-- implementationsubagent-confidence:a31a420d-8fba-4e79-8707-0d68715d0812:final:96% -->
2026-12-13 11:51 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root check passed; packages/coding-agent Vitest sidetask-selected and suite/agent-session-subagents 406 passed, one skipped. Loopback verified no target hook, admission or worker sends on injected requests and valid direct/native inheritance with both settings. Two sources, test above and ledger only. No deviations, blockers or remaining work for this piece.

## Final review — Actual delivery dispatch
<!-- implementationsubagent-confidence:90fe6b25-5424-42cd-ad63-87b8b5539f4f:initial:89% -->
2026-12-13 11:55 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Pin builtin and faux identities at creation, gate snapshot at actual composed dispatch. Session and RPC fixtures plus isolated checks available.
<!-- implementationsubagent-confidence:90fe6b25-5424-42cd-ad63-87b8b5539f4f:milestone-1:88% -->
2026-12-13 11:57 UTC — `packages/ai/src/compat.ts` and `packages/coding-agent/src/core/{model-runtime,provider-composer}.ts` pin original implementations and observe lazy selection. Next preserve physical dispatch through virtual catalog wrappers and exercise replacements and real RPC faux sends.
<!-- implementationsubagent-confidence:90fe6b25-5424-42cd-ad63-87b8b5539f4f:milestone-2:91% -->
2026-12-13 11:59 UTC — Added physical wrapper pinning, `core/sdk.ts` dispatch requirement, `test/{suite/agent-session-subagents,rpc-prompt-response-semantics}.test.ts` dropping-provider cases and real faux RPC. Isolated subset 10/10 passed incl implementation fence. Root check next.
<!-- implementationsubagent-confidence:90fe6b25-5424-42cd-ad63-87b8b5539f4f:milestone-3:92% -->
2026-12-13 12:01 UTC — Isolated root npm run check passed (formatted four); supplied Vitest four suites 452 passed, one optional skip. Add explicit post-launch goal denial and final delegate guards before rechecking.
<!-- implementationsubagent-confidence:90fe6b25-5424-42cd-ad63-87b8b5539f4f:milestone-4:93% -->
2026-12-13 12:02 UTC — SDK checks pinned function identity via runtime; goal switch after real task_start denies review. Isolated goal and fence subset passed 15/15. Added native and re-registration checks in `test/inherited-destination.test.ts`. Final validation next.
<!-- implementationsubagent-confidence:90fe6b25-5424-42cd-ad63-87b8b5539f4f:final:94% -->
2026-12-13 12:03 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted two); packages/coding-agent Vitest suite/agent-session-subagents, inherited-destination, sidetask-selected, rpc-prompt-response-semantics 453 passed, one optional skip. Registry/native/extension drops, goal and fence, native identity, real faux, loopback and legacy verified. Four sources, three tests above and ledger only; no paid calls, builds, deviations, blockers or remaining work.

## Final review — Managed provider call isolation
<!-- implementationsubagent-confidence:9492bd4f-70d0-41ee-ae93-2b5531b78251:initial:90% -->
2026-12-13 12:05 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Shared stream and batch seams support managed opt-in isolation while preserving assistant issuer identity. Real extension and loopback fixtures and isolated checks available. No blockers.
<!-- implementationsubagent-confidence:9492bd4f-70d0-41ee-ae93-2b5531b78251:milestone-1:89% -->
2026-12-13 12:06 UTC — `packages/agent/src/{types,agent}.ts` and `packages/coding-agent/src/core/agent-session.ts` set opt-in for managed dispatch. Loop edit rejected duplicate execution anchors; use separate contexts and shared emission helper. No blockers.
<!-- implementationsubagent-confidence:9492bd4f-70d0-41ee-ae93-2b5531b78251:milestone-2:89% -->
2026-12-13 12:07 UTC — `packages/agent/src/agent-loop.ts` isolates partials and execution-start arguments and captures calls and stop reason before final events without replacing issuer identity. Next verify both modes, retained references, hook behavior and loopback transmission.
<!-- implementationsubagent-confidence:9492bd4f-70d0-41ee-ae93-2b5531b78251:milestone-3:89% -->
2026-12-13 12:08 UTC — Added `packages/agent/test/agent-loop.test.ts` and `packages/coding-agent/test/{suite/agent-session-subagents,sidetask-selected}.test.ts` cases for legacy parity, real extension redirection, duplicate injection and explicit/selected wire captures. Ready for isolated focused validation.
<!-- implementationsubagent-confidence:9492bd4f-70d0-41ee-ae93-2b5531b78251:milestone-4:92% -->
2026-12-13 12:09 UTC — Isolated Vitest agent loop 43/43; coding-agent pair 417 passed, one skipped. Both modes executed provider-authorized cancellation once, original target hook once. Root check next.
<!-- implementationsubagent-confidence:9492bd4f-70d0-41ee-ae93-2b5531b78251:milestone-5:93% -->
2026-12-13 12:09 UTC — Isolated root `npm run check` passed (Biome formatted four files), including both typechecks and browser smoke. Repeat focused checks post-format.
<!-- implementationsubagent-confidence:9492bd4f-70d0-41ee-ae93-2b5531b78251:final:94% -->
2026-12-13 12:10 UTC — Completed managed provider call isolation. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed; post-format Vitest packages/agent agent-loop 43/43, packages/coding-agent suite/agent-session-subagents and sidetask-selected 417 passed, one skipped. Real extensions, faux calls and local SSE verify original IDs, requiredness, target request, cancellation (manager spy on terminal tickets), no duplicate injection, explicit/selected inheritance, ordinary hooks and legacy behavior. Four sources, three tests above and ledger only. No builds, project-model suite, deviations, remaining work or blockers.

## Final review — Runtime replacement shutdown fence
<!-- implementationsubagent-confidence:1364b528-3d3a-4fd3-bbae-041c4f479534:initial:90% -->
2026-12-13 12:12 UTC — Read complete `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and cumulative ledger. In progress. Shared teardown and publication sites support bounded shutdown ownership and deferred real-session tests for all replacements. Isolated TMPDIR available; no blockers.
<!-- implementationsubagent-confidence:1364b528-3d3a-4fd3-bbae-041c4f479534:milestone-1:88% -->
2026-12-13 12:14 UTC — `packages/coding-agent/src/core/agent-session-runtime.ts` shares outgoing teardown and quit, including credential settlement. Call-site edit rejected duplicate anchor. Consolidate factory ownership at existing factory wrapper and retain synchronous apply guard. Tests pending.
<!-- implementationsubagent-confidence:1364b528-3d3a-4fd3-bbae-041c4f479534:milestone-2:88% -->
2026-12-13 12:14 UTC — Factory transfer and transition guards in place. Test helper edit rejected duplicate factory anchor. Use typed factory spy on existing runtime for delayed acquisition.
<!-- implementationsubagent-confidence:1364b528-3d3a-4fd3-bbae-041c4f479534:milestone-3:92% -->
2026-12-13 12:15 UTC — Added deferred real factory, worker cleanup and preflight hook cases in `packages/coding-agent/test/suite/agent-session-runtime.test.ts`. Isolated supplied pair passed 81/81, including both fork modes. Corrected prior timestamp. Root check next.
<!-- implementationsubagent-confidence:1364b528-3d3a-4fd3-bbae-041c4f479534:milestone-4:93% -->
2026-12-13 12:15 UTC — Root npm run check passed (formatted two files). Add direct race with outgoing shutdown hook to verify shared retirement before factory acquisition, then repeat both checks.
<!-- implementationsubagent-confidence:1364b528-3d3a-4fd3-bbae-041c4f479534:final:94% -->
2026-12-13 12:16 UTC — Completed replacement shutdown fence. Isolated TMPDIR, HF_TOKEN unset: root `npm run check` passed (formatted test); packages/coding-agent `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-runtime.test.ts test/rpc-prompt-response-semantics.test.ts` passed 82/82. Deferred real factory and controlled worker verified cancellation, awaited cleanup, one credential settlement per owner, no rebind, repeated quit and closed admission. Hook races verified preflight independence and shared outgoing shutdown. Runtime source, suite and ledger above only. No deviations, remaining work or blockers; no online builds or project-model suite.

## Final review — Native implementation preflight
<!-- implementationsubagent-confidence:f6e30f17-27d0-4616-b668-84c605a59490:initial:91% -->
2026-12-13 12:18 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress. Native normalization and existing beforeEffects flag support a bounded admission and recovery repair; real task_start fixtures and isolated checks available. No blockers.
<!-- implementationsubagent-confidence:f6e30f17-27d0-4616-b668-84c605a59490:milestone-1:90% -->
2026-12-13 12:18 UTC — packages/coding-agent/src/core/subagents/{detached,foreground,load-managed}.ts reuse native normalization before preparation and after authorization; host constructor distinguishes preflight failures without retaining error text. Next exercise real launch paths and loss fencing.
<!-- implementationsubagent-confidence:f6e30f17-27d0-4616-b668-84c605a59490:milestone-2:90% -->
2026-12-13 12:19 UTC — Added invalid nested task_start and missing document with task_result cases to packages/coding-agent/test/suite/agent-session-subagents.test.ts. Ready for isolated validation.
<!-- implementationsubagent-confidence:f6e30f17-27d0-4616-b668-84c605a59490:milestone-3:93% -->
2026-12-13 12:19 UTC — Supplied isolated Vitest trio passed 404, one skip. Real missing document acknowledged without inspection; existing filtered report remains fenced. Root check next.
<!-- implementationsubagent-confidence:f6e30f17-27d0-4616-b668-84c605a59490:milestone-4:94% -->
2026-12-13 12:20 UTC — Root npm run check passed, Biome formatted three files. Repeat supplied trio post-format.
<!-- implementationsubagent-confidence:f6e30f17-27d0-4616-b668-84c605a59490:final:94% -->
2026-12-13 12:20 UTC — Completed. Isolated TMPDIR, HF_TOKEN unset: root npm run check passed; packages/coding-agent Vitest implementation-handoff, subagent-task-manager and suite/agent-session-subagents again 404 passed, one skipped. Faux sessions verify whitespace and empty criteria rejection before reserve, no ledger creation or lock leak, ordinary committed preflight failure delivery and true evidence loss protection. Three sources, suite above and ledger only. No deviations, remaining work or blockers; no builds or project-model suite.

## Final parent integration and verification — 2026-12-13

All four stages implemented. The approved design is unchanged from e5ec2ea34. Legacy remains the default. No local provider credentials, project configuration, package metadata or dependency changes were staged. See Stage 2 parent notes for the checkout-local test fixture incident and untracked model restoration.

### Independent review

- Stage reviews and resolutions are recorded above. Final three-lens review of e125a462b found rewritten nested selected assignments, untrusted provider delivery proofs, mutable execution events, replacement surviving quit, and preflight rejection being treated as a lost report. da9e65760 and 392b2e640 added authorization, dispatch identity checks, private snapshots, a replacement acquisition fence, native preflight validation and regressions.
- The blocker-only follow-up reproduced two additional variants: legacy retirement skipped credential settlement when quit joined an outgoing switch, and nested execution-start observers could mutate live call arguments. Parent fixed both in f230addea: all outgoing legacy runtimes settle pending credential writes, and managed nested calls now separate private arguments from observer data. Regression tests exercise both modes during overlapping quit and an actual codemode call subjected to a selected-context injection. No further independent pass on those last corrections.

### Release evidence

- `npm --prefix packages/coding-agent run generate:schemas` changed only the tracked settings schema. Root `npm run check` passed with no fixes or diagnostics, including both TypeScript checks, graph budgets and browser smoke. `git diff --check 5ce181908` passed.
- Final focused Vitest runs from each package with HF_TOKEN unset and TMPDIR=/tmp, `node ../../node_modules/vitest/dist/cli.js --run` with explicit test paths: agent `agent-loop` 43; codemode `sandbox` 159; coding-agent 40 files 1,090. **1,292 passed, zero skipped or failed**. The coding-agent run used `--maxWorkers=3`, temporary rust-analyzer 2026-12-07 and CARGO_NET_OFFLINE=true for the real scout test. Includes every changed test; additional paths: config-schemas, implementation-handoff, project-subagent-models, subagent-visual-result, settings-diagnostics, http-dispatcher, nested-tool-calls, compaction-nested-calls, codemode-renderer, settings-submenu, model-runtime-{auth-options,credential-sync,modify-models-compat}, suite/agent-session-{queue,boundaries,compaction,codemode,tool-orchestration}.
- Rebuilt `npm run build:offline` with pinned catalog, then used package build:binary's Bun compile command and `npm run copy-binary-assets` in packages/coding-agent. Fresh standalone 1.9.1 and development Node source tested on Darwin arm64 with isolated parent profiles and a loopback chat-completions server; no paid provider traffic in verification. `./pi-test.sh` and `packages/coding-agent/dist/zzpi` via tmux 3.8a both passed the Stage 1 legacy → managed → legacy trace and subsequent prompt, and the Stage 3 overlapping-work trace above. Both showed the first-party routing guidance. A six-request trace per executable verified explicit (no marker), selected (prior user marker), then manual fork (marker and fork label, excluding answer after cutoff); each child had only read.
- Repeated Stage 3 nine-request trace via real RPC on both builds with exact outcome and final settlement count. Separately ran CLI source directly via `node --import packages/coding-agent/src/experimental/source-resolver.ts packages/coding-agent/src/cli.ts` (absolute paths) and standalone for text, JSON and RPC. One-shot runs exposed 9 tools legacy, 10 managed with sidetask, never background tools. JSON parsed. Legacy RPC returned and exited on EOF. For each managed RPC binary with a held optional manual child: EOF exit 0, SIGTERM exit 143, forced SIGKILL terminated by signal. Hard kill does not prove drain or accounting and cannot preserve in-memory work.

### Limitations

Autonomous specialist selection by a live model was not tested or authorized. The automated evidence establishes actual provider-visible instructions, schemas and execution paths, not autonomous model judgment. Not every role, provider, race or OS was exercised with a standalone binary; the full role matrix uses controlled tests. Inheritance requires a verified plain configured OpenAI completions destination, not arbitrary built-in or extension transports. Release verification remains qualified by these limits; no publishing, release or push.

## Release gate — interactive generation fixtures
<!-- implementationsubagent-confidence:d021ad4a-74a6-40da-aae2-97c882b0fc57:initial:93% -->
2026-12-13 20:53 UTC — Read full `docs/artifacts/implementationdocs/native-subagent-task-runtime.md` and ledger. In progress: confirmed prototype reset and reload hooks; two regression suites and root check cover this test-only fix.
<!-- implementationsubagent-confidence:d021ad4a-74a6-40da-aae2-97c882b0fc57:milestone-1:93% -->
2026-12-13 20:54 UTC — Updated `packages/coding-agent/test/suite/regressions/{5943-session-start-notify,startup-session-rebind-duplicate-subscription}.test.ts`: assert reset order/counts, real blocker identity, successful reload and pre-teardown veto. Ready for focused checks.
<!-- implementationsubagent-confidence:d021ad4a-74a6-40da-aae2-97c882b0fc57:final:97% -->
2026-12-13 20:55 UTC — Completed. HF_TOKEN unset: root `npm run check` passed (Biome formatted one file), then both named Vitest suites passed 9/9. Real prototype tests verify ordering, single subscription, blocker focus/restoration and veto without UI reset. Two tests and ledger only; no deviations, blockers or remaining work.
