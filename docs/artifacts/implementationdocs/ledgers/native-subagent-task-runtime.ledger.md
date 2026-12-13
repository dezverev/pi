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
