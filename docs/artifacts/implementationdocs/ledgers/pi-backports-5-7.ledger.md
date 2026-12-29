# pi-backports-5-7 progress

## Stage 1 — MCP stdio cleanup

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T00:37:30Z — Initial, in progress. Read the design, project instructions, both target files and the combined upstream diff. No prior ledger. Confidence 91%: bounded change and focused Vitest available on Darwin; Windows native execution unavailable. The four referenced upstream fixtures are absent locally; embed equivalent subprocess scripts in `packages/mcp/test/stdio.test.ts` to stay within scope. Only this ledger created so far. Next: port `packages/mcp/src/transports/stdio.ts`, add regressions and run the assigned test. No blockers.
<!-- implementationsubagent-confidence:current:initial:91% -->

2026-12-29T00:38:07Z — Transport ported, in progress. Confidence 91%: scoped diff against `d5c6ac060b` confirms only adaptation is moving the Windows exited-child check into `killProcessTree` (both exit and signal codes), so already-exited servers still reach pipe destruction without using a stale PID. Normal grace and event paths preserved. Next: add and run regressions. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:91% -->

2026-12-29T00:38:59Z — Tests ported, ready for focused validation. Confidence 92%: comparison to upstream `packages/mcp/test/stdio.test.ts` confirms all three added regressions keep their original assertions; subprocess fixtures now run via Node `-e` instead of separate files. No blockers. Next: run the requested stdio suite.
<!-- implementationsubagent-confidence:current:milestone-2:92% -->

2026-12-29T00:39:16Z — Stage 1 completed. `cd packages/mcp && node ../../node_modules/vitest/dist/cli.js --run test/stdio.test.ts` passed 6/6 on Darwin (Node v26.7.0), including ordinary shutdown, stubborn descendants, exited parent, surviving escaped pipes, host exit and self-exit. Confidence 92%: native Windows taskkill execution not exercised here; host exit handling and tracking match the upstream reference. Changed only `packages/mcp/src/transports/stdio.ts`, `packages/mcp/test/stdio.test.ts` and this ledger. No remaining stage work or blockers. Parent owns integration and final checks.
<!-- implementationsubagent-confidence:current:final:92% -->

## Stage 2 — Safe pre-commit staging

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T00:39:48.194Z — Initial, in progress. Confidence 91%: one bounded hook change with executable upstream Git fixtures and local Biome available. Read the complete design, ledger, project instructions, hook, upstream reference and local check wrappers. Root `npm run check` already includes browser smoke. Unlike upstream, local Biome scans the current folder, uses a Grit plugin and needs Git file discovery on WASM. Adapt the temporary staged-file check accordingly, with no wrapper edits. Ledger only so far; next change `.husky/pre-commit` and add `scripts/pre-commit-stage{,.test}.mjs`, then run the two assigned checks. No blockers.
<!-- implementationsubagent-confidence:current:initial:91% -->

2026-12-29T00:42:05Z — Hook and `scripts/pre-commit-stage.mjs` implemented. Confidence 91%: hook remains executable, preserves the guard, and saves check failure under shell `-e` before restaging. Helper uses NUL records, literal pathspecs, streamed blobs and temporary root Biome settings including local plugins. WASM file discovery uses a temporary index and work tree. A nonunique ledger edit matched an earlier stage and was rejected without changes; used stage-specific context. Next: isolated hook fixtures and validation. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:91% -->

2026-12-29T00:43:36Z — `scripts/pre-commit-stage.test.mjs` added. Confidence 92%: isolated repos run the real hook, lock guard, helper and root formatter with the local plugin. Fixture replaces browser smoke with a counted pass/fail command; positive and negative cases include staged blobs over 1 MB. No project index operations. Next: run the two focused checks. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:92% -->

2026-12-29T00:44:00Z — `sh -n .husky/pre-commit` passed. `node --test scripts/pre-commit-stage.test.mjs` passed 11/12: Biome reported a change to the presumed already-formatted large string fixture on the positive retry. Confidence 86%: failure isolated to the large fixture after enabling Biome's larger file limit, with the negative case passing. Next: bounded diagnosis, confirm formatter output and rerun.
<!-- implementationsubagent-confidence:current:milestone-3:86% -->

2026-12-29T00:45:22Z — Diagnosis confirmed. Confidence 92%: debugger reproduced the formatter's newline and tab after `=` with the exact fixture; local Biome `format --stdin-file-path=packages/tui/test/big.ts` on an over-width assignment independently confirmed the same wrap. Correct only the fixture's baseline, retain the deliberate extra space past 1 MB, and rerun both checks. No product changes or blockers.
<!-- implementationsubagent-confidence:current:milestone-4:92% -->

2026-12-29T00:45:53Z — Stage 2 completed. Corrected only the wrapped assignment in the large fixture. `node --test scripts/pre-commit-stage.test.mjs` passed 12/12 and `sh -n .husky/pre-commit` passed. Confidence 93%: native Biome and isolated Git fixtures verified literal paths, deletions, missing files, partial edits, large staged text with a 2 MiB fixture limit, lock guard and check failure/retry. Real browser smoke is included by the root `check` script and left to parent integration; WASM not exercised. Changes: `.husky/pre-commit`, `scripts/pre-commit-stage.mjs`, `scripts/pre-commit-stage.test.mjs`, this ledger only. No launch-repo Git mutations, outstanding stage work or blockers. Run minimum: 86%.
<!-- implementationsubagent-confidence:current:final:93% -->

## Stage 3 — Bash clock

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T00:46:23.646Z — Initial, in progress. Confidence 92%: read the full design, ledger, project rules, bash implementation, existing #11613 test and upstream `12bc72fe59` timing changes. The local spawn and timeout path matches the reference. Plan: add `packages/coding-agent/test/11613-bash-shell-exit-time.test.ts` outside the suite, simulate tracking time with spies and verify the scheduled delay and reported duration. Update `packages/coding-agent/src/core/tools/bash.ts` and run both requested Vitest files. Ledger only so far, no blockers.
<!-- implementationsubagent-confidence:current:initial:92% -->

2026-12-29T00:48:16Z — New #11613 test reproduced the bug before the fix: `node ../../node_modules/vitest/dist/cli.js --run test/11613-bash-shell-exit-time.test.ts` from the agent package reported exit 3 after 0 seconds rather than 0.4. Confidence 93%: expected failure isolates the old start position. The test uses deterministic clock and timer spies rather than the upstream busy wait; use a bounded POSIX ticker for the sh fallback. Next: move the start, subtract elapsed setup, rerun both tests. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

2026-12-29T00:48:38Z — Implementation ready for validation. Confidence 93%: scoped diff confirms `bash.ts` starts timing on spawn return and subtracts setup time, clamping an exhausted budget to zero instead of passing a negative delay. No abort, exit-code or pipe handling changes. The new test checks for a 600 ms timer after 400 ms simulated tracking and real inherited output. Existing suite test unchanged. Next: both focused Vitest runs. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:93% -->

2026-12-29T00:48:53Z — Stage 3 completed. From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/suite/regressions/11613-bash-timeout-after-shell-exit.test.ts` passed 2/2 (inherited pipes and still-running shell); `node ../../node_modules/vitest/dist/cli.js --run test/11613-bash-shell-exit-time.test.ts` passed 1/1 (exit 3 after 0.4 seconds, 600 ms timer). Confidence 94%: executable regression and timer evidence on Unix; Windows skipped and abort handling unchanged but not directly exercised. Changed only `packages/coding-agent/src/core/tools/bash.ts`, `packages/coding-agent/test/11613-bash-shell-exit-time.test.ts` and this ledger. No remaining stage work or blockers. Parent owns integration checks. Run minimum 92%.
<!-- implementationsubagent-confidence:current:final:94% -->

## Stage 5 — Fullscreen resize anchors

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T00:50:31.765Z — Initial, in progress. Confidence 91%: one bounded behavior with upstream #13255 regression cases and four focused Node suites. Read the design, ledger, project instructions, `07404b38ef`, scoped files and container tests. Local child arrays can be reused in place; use saved heights and joined rows, retaining nested geometry at render time, not live components' later output. Isolate anchor calculations and keep `updateLayout` unchanged. Ledger only so far; next: tests, implementation and focused validation. No blockers.
<!-- implementationsubagent-confidence:current:initial:91% -->

2026-12-29T00:54:43Z — `packages/tui/test/layout.test.ts` now covers upstream cases plus direct Text, mutable output, empty leaf, mouse geometry and an in-place wrapper. Before implementation, `node --test --test-name-pattern='fullscreen resize anchors' test/layout.test.ts` from `packages/tui` passed both fallback tests and failed all nine positive cases as expected (e.g. narrowing showed `five six seven` instead of `message 4 one`). Confidence 92%: reproduced the old row-index and unintended follow behavior; existing layout already supplies the needed rendered lines. Next: use captured child geometry and a private layout handoff; no blockers.
<!-- implementationsubagent-confidence:current:milestone-1:92% -->

2026-12-29T00:57:36Z — Implementation ready for focused validation. Confidence 91%: scoped inspection confirms `packages/tui/src/tui.ts` captures nested plain-container snapshots and original heights without touching mouse dispatch or re-rendering. `src/scroll-anchor.ts` uses saved paths, joined rows and text/blank offsets, with an additional direct Text path using its replaced-on-rewrap arrays. `src/layout.ts` and `src/components/scroll-view.ts` use an internal symbol before `updateLayout`, retaining its signature and the existing scroll translation. Added a stable-frame read-count check in `test/layout.test.ts`. Next: run four assigned suites; no blockers.
<!-- implementationsubagent-confidence:current:milestone-2:91% -->

2026-12-29T00:58:25Z — Stage 5 completed. `cd packages/tui && node --test test/layout.test.ts test/container.test.ts test/wheel-scroll.test.ts test/tui-alt-screen.test.ts` passed 121/121, including 12 resize cases, stable row reads, render counts, mouse translation, follow-end, scrolling and alternate-screen behavior. Confidence 94%: executable coverage of all assigned cases; no live terminal exercise. As upstream, scrolling away from follow-end and resizing before the next layout can fall back to the row index. Files: `packages/tui/src/{components/scroll-view,layout,scroll-anchor,tui}.ts`, `packages/tui/test/layout.test.ts` and this ledger. No remaining stage work or blockers. Parent owns integration and final checks. Run minimum 91%.
<!-- implementationsubagent-confidence:current:final:94% -->

## Stage 6 — Live compaction marker

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T00:58:54.245Z — Initial, in progress. Confidence 93%: read the design, ledger, project instructions, full existing targets and `e700f9933a`. Both live paths match the upstream rendering boundaries; the fork already forwards padding updates. One display-only change with a focused Vitest path. Ledger only so far. Next: add the component, wrap retained-entry rendering only and test actual transcript output, cancellation and full redraws. No blockers.
<!-- implementationsubagent-confidence:current:initial:93% -->

2026-12-29T01:01:27Z — Added `packages/coding-agent/src/modes/interactive/components/compacted-history-notice.ts` and wired both live paths in `interactive-mode.ts`. Confidence 93%: the upstream last-child check drops the spacer and notice if no children render. Summary, cost, post-boundary entries, task handling, cancellation and rebuild paths are unchanged. Next: focused regression tests. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

2026-12-29T01:02:42Z — `packages/coding-agent/test/interactive-mode-compaction.test.ts` updated for both live redraws, output padding changes, empty and context-edit-only history, reopen, rebuild and cancellation. Confidence 92%: scoped source diff matches both upstream call sites and the tests use the real transcript renderer with a stub session, pending execution. Next: assigned Vitest command. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:92% -->

2026-12-29T01:03:02Z — Assigned Vitest run passed 11/11. Confidence 94%: both live events, empty and invisible entries, reopen, rebuild and cancellation exercised via actual components. Before final rerun, make the expected three spaces explicit in the padding assertion and keep the message fixture discriminant narrow across callbacks. No blockers.
<!-- implementationsubagent-confidence:current:milestone-3:94% -->

2026-12-29T01:03:26Z — Stage 6 completed. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/interactive-mode-compaction.test.ts` passed 11/11 again after the test refinements. Confidence 94%: rendered transcript assertions cover notice placement, localized count, `/tree`, live padding, summary and cost, and negative paths with a stub session; no live terminal run. Changed only `packages/coding-agent/src/modes/interactive/{interactive-mode,components/compacted-history-notice}.ts`, `packages/coding-agent/test/interactive-mode-compaction.test.ts` and this ledger. No behavioral deviations, remaining stage work or blockers. Parent owns integration and final checks. Run minimum 92%.
<!-- implementationsubagent-confidence:current:final:94% -->

## Stage 7 — Markdown renderer links

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T01:03:57.177Z — Initial, in progress. Confidence 94%: read the full design, ledger, project rules, renderer, both tests and the TUI diff for `119d5c9e15`. Scope is one renderer behavior with focused Node tests. Apply the fork's 8192 limit to the resolved URL and preserve its bare www check. Only ledger changed so far. Next: update `packages/tui/src/components/markdown.ts`, add cases in `packages/tui/test/markdown.test.ts` and run both assigned suites. No CLI edits or blockers.
<!-- implementationsubagent-confidence:current:initial:94% -->

2026-12-29T01:05:29Z — `packages/tui/src/components/markdown.ts` updated. Confidence 94%: scoped diff confirms optional theme fields, default scheme filter and resolver override, resolved URL length check, distinct original targets and no link styling when unresolved. No cache changes. Next: focused tests including resolver rejection and exact boundary. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:94% -->

2026-12-29T01:06:12Z — Added five tests in `packages/tui/test/markdown.test.ts`. Confidence 94%: assertions cover both capability states, plain fallback, custom rejection, file URLs, target toggle after invalidation, nonduplicated URLs and emails, and resolved lengths 8192/8193. Existing streaming and large-link cases unchanged. Next: run assigned Node tests. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:94% -->

2026-12-29T01:06:29Z — Stage 7 completed. `cd packages/tui && node --test test/markdown.test.ts test/markdown-large-links.test.ts` passed 124/124 with no skips. Confidence 96%: direct OSC 8 and visible text assertions cover resolution, rejection, fallback, target visibility, deduplication and exact limit; streaming, wrapped styling and large-link regressions passed. Changed only `packages/tui/src/components/markdown.ts`, `packages/tui/test/markdown.test.ts` and this ledger. No behavioral deviations, outstanding stage work or blockers. CLI integration deferred to Stage 8 as instructed. Run minimum 94%.
<!-- implementationsubagent-confidence:current:final:96% -->

## Stage 8 — CLI Markdown link integration

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T01:07:00.880Z — Initial, in progress. Confidence 92%: one chat link behavior with upstream `119d5c9e15`, existing nested settings persistence and transcript rebuild paths, and source Vitest coverage available. Read design, ledger, instructions and reference, with full pre-edit file inspection including read helpers for large targets. Adapt the resolver for encoded and malformed paths, check the generated settings artifact only, and exercise the real selector and chat output. Ledger only so far. No blockers.
<!-- implementationsubagent-confidence:current:initial:92% -->

2026-12-29T01:11:39Z — `packages/coding-agent/src/utils/paths.ts` and `test/paths.test.ts` updated. Confidence 93%: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/paths.test.ts` passed 31, skipped 1 Windows-only. Covers encoded spaces, line and column suffixes, absolute paths, file URLs, missing and malformed targets, and unsupported schemes even when a matching name exists. Unlike the reference, check file URLs for existence and catch bad escapes. Next: settings, generated artifact, selector and chat tests. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

2026-12-29T01:12:32Z — Updated `src/core/settings-{defaults,manager,schema}.ts`, `src/modes/interactive/{interactive-mode,components/settings-selector}.ts`, `docs/settings.md`, `test/{settings-manager,interactive-tui}.test.ts` under `packages/coding-agent`. Used the source resolver and `renderConfigSchemas()` to regenerate only `schemas/settings.schema.json`. Confidence 93%: scoped schema diff adds exactly one default-false boolean, toggle reuses the existing chat rebuild, and live transcript fixture supplies the new getter. Next: exercise the real selector against rendered chat and run assigned source tests. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:93% -->

2026-12-29T01:13:23Z — Added `packages/coding-agent/test/settings-selector.test.ts` coverage using the faux harness, a test-owned session directory, actual selector input and rendered transcript assertions. Confidence 92%: checks OSC 8 file URL, original target shown on toggle, non-clickable terminal and missing-path fallback; pending execution. Next: run the settings, selector, live transcript and generated artifact checks. No blockers.
<!-- implementationsubagent-confidence:current:milestone-3:92% -->

2026-12-29T01:13:45Z — Stage 8 completed. From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/settings-manager.test.ts test/settings-selector.test.ts test/interactive-tui.test.ts test/config-schemas.test.ts` passed 137/137; with `test/paths.test.ts` above, 168 passed and one Windows-only skip. Confidence 94%: source tests verify persistence and preserved sibling settings, schema parity, real selector toggles on existing chat, hyperlink targets and fallback with simulated terminal capabilities. Scoped diff confirms Stage 6 compaction intact; no TUI or unrelated generated changes. No native Windows or live terminal exercise. Files listed at milestones 1–3 and this ledger only. No outstanding stage work or blockers. Parent owns full build and checks. Run minimum 92%.
<!-- implementationsubagent-confidence:current:final:94% -->

## Stage 9 — Versioned fuzzy search

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T01:14:17.394Z — Initial, in progress. Confidence 94%: read design, latest ledger, project instructions, both TUI files and both reference diffs. One ranking change with upstream fixtures and focused Node and Vitest checks. Preserve the fork's indexed character iteration during extraction to keep UTF-16 scoring unchanged. Ledger only so far. Next: reproduce the ambiguous rankings, implement the single anchored pass and compare swapped scores. No blockers.
<!-- implementationsubagent-confidence:current:initial:94% -->

2026-12-29T01:15:22Z — Added three cases in `packages/tui/test/fuzzy.test.ts`. Confidence 94%: before implementation, `cd packages/tui && node --test test/fuzzy.test.ts` passed 18/20, failing only the two expected rankings (`opus55` and `55opus` returned Sonnet first). Exact priority over swapped passed. Next: adapt `b60ee7a4c1` and `f2fd9fe4f8` to the scorer. No blockers.
<!-- implementationsubagent-confidence:current:milestone-1:94% -->

2026-12-29T01:15:59Z — `packages/tui/src/fuzzy.ts` ready for validation. Confidence 94%: scoped comparison against `f2fd9fe4f8` confirms the same anchor retries and swapped comparison with +5 and primary ties preserved. Kept local UTF-16 indexing, omitted unrelated upstream penalty API, and asserted actual sorted results in regression tests. Next: both assigned suites. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:94% -->

2026-12-29T01:16:11Z — Stage 9 completed. `cd packages/tui && node --test test/fuzzy.test.ts` passed 20/20; `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/model-search.test.ts` passed 5/5. Confidence 96%: verified Opus ahead of Sonnet for `opus55`, `opus5` and `55opus`, exact over swapped, unchanged swapped cost, contiguous matches, nonmatches, slash tokens and model search. Changed only `packages/tui/src/fuzzy.ts`, `packages/tui/test/fuzzy.test.ts` and this ledger. No policy changes, remaining stage work or blockers. Parent owns integration checks. Run minimum 94%.
<!-- implementationsubagent-confidence:current:final:96% -->

## Stage 10 — Windows shell discovery cache

Design (read-only): `docs/artifacts/implementationdocs/pi-backports-5-7.md`.

2026-12-29T01:16:41.114Z — Initial, in progress. Confidence 93%: read the full design, latest ledger, project rules, `f710a8ba58`, three source targets and alias tests. One bounded change with an existing `shellPathExists` helper and seven focused Vitest files. Plan: cache only built-in Windows discovery per operations instance, keep custom paths/resolvers and Stage 3 execution intact, exercise both tools with simulated platform and real Node child processes, and test aliases with existing filesystem mocks. Ledger only so far; no blockers.
<!-- implementationsubagent-confidence:current:initial:93% -->

2026-12-29T01:18:31Z — Updated `packages/coding-agent/src/utils/shell.ts` and `src/core/tools/{bash,powershell}.ts`. Confidence 93%: scoped diff confirms lazy Windows discovery with `shellPathExists`, eviction before retry and no changes to Stage 3 timing, shared custom resolvers or PowerShell suffix logic. Unlike upstream, explicit Bash paths bypass discovery caching so changed options still take effect immediately. Next: add tool, config and alias regressions; no blockers.
<!-- implementationsubagent-confidence:current:milestone-1:93% -->

2026-12-29T01:19:22Z — Added `packages/coding-agent/test/shell-config-cache.test.ts` and extended `test/shell-path-exists.test.ts`. Confidence 92%: simulated Windows cases cover both operations factories with real Node children, failed lookups, isolation, custom behavior, file removal and recovery. Mocked aliases verify two access checks but only one PATH lookup; Linux and macOS assert resolver identity. Next: assigned seven-file Vitest command. No blockers.
<!-- implementationsubagent-confidence:current:milestone-2:92% -->

2026-12-29T01:19:51Z — Stage 10 completed. From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/shell-config-cache.test.ts test/shell-path-exists.test.ts test/windows-shell-config.test.ts test/powershell-config.test.ts test/powershell-tool.test.ts test/tools.test.ts test/11613-bash-shell-exit-time.test.ts` passed all seven files: 141 passed, three native Windows PowerShell tests skipped. Confidence 94%: executable evidence for both tools, retry, eviction, isolation, custom paths and resolvers, aliases, Unix behavior and Stage 3 clock. Windows simulated; no real MSIX or PowerShell run. Changed only the five source/test files listed above and this ledger. Both tool cache tests live together in the new cache suite. No remaining stage work or blockers. Parent owns integration and final checks. Run minimum 92%.
<!-- implementationsubagent-confidence:current:final:94% -->
