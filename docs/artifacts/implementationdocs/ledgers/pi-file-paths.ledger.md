# Literal tool paths and interactive file completion

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

## Stage 1 — shared lookup and read/write semantics

### 2026-12-21T00:11:05Z — initial, in progress

<!-- implementationsubagent-confidence:5b546d28-c1d3-40f2-b012-0b3894977322:initial:94% -->

Read the complete design and four scoped files; no prior ledger existed. Inspected the `ef38d6842d` reference and fork differences. Scope is bounded: read is the sole consumer of the old async helper, write already uses `resolveToCwd`, and the global options can stay in place. The upstream API and available package Vitest runner give a direct implementation and verification path.

- Changed: this ledger only.
- Remaining: port `packages/coding-agent/src/core/tools/path-utils.ts`, adapt `read.ts` without losing worker/image/stream behavior, and add regressions in `packages/coding-agent/test/{path-utils,read-streaming}.test.ts` including CLI parsing. No changes to write or CLI code.
- Validation planned from `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/path-utils.test.ts test/read-streaming.test.ts test/args.test.ts`. Compare the shared helper to the upstream blob and review the scoped diff. Parent owns integration checks.
- Deviations/blockers: none.

### 2026-12-21T00:12:42Z — lookup and read integration, in progress

<!-- implementationsubagent-confidence:5b546d28-c1d3-40f2-b012-0b3894977322:milestone-1:94% -->

`packages/coding-agent/src/core/tools/path-utils.ts` matches `ef38d6842d` (`git diff --exit-code` passed). `read.ts` now uses `findFile` with method-bound access, tracks the chosen spelling for oversized lines and checks abort before new work after MIME detection and image reads. Scoped diff confirms the fork's stream cleanup, text-only filters and non-vision behavior remain in place. No global option changes. Direct reference parity and the scoped changes support the planned regressions; tests and execution remain. No deviations or blockers.

### 2026-12-21T00:15:14Z — shared API regressions, in progress

<!-- implementationsubagent-confidence:5b546d28-c1d3-40f2-b012-0b3894977322:milestone-2:94% -->

Adapted `packages/coding-agent/test/path-utils.test.ts` for literal paths and CLI marker removal, ordered and deduplicated variants, tilde/cwd handling, URLs, first absence vs failure, directories, dangling links, custom checks and cancellation. Temporary directories now clean up nested siblings and links recursively. The tests exercise the exact port and use the installed Vitest matcher API; tool-level regression coverage and focused execution are next. No deviations or blockers.

### 2026-12-21T00:16:50Z — tool regressions, ready for focused validation

<!-- implementationsubagent-confidence:5b546d28-c1d3-40f2-b012-0b3894977322:milestone-3:94% -->

Added real read/write sibling and URL cases plus custom-access, cancellation, oversized-line, text-only and non-vision checks in `packages/coding-agent/test/read-streaming.test.ts`. Inspected both test diffs and `git diff --check` passed for the four scoped files. Tests now exercise the public tools and the ordered lookup independently; focused Vitest execution remains. No deviations or blockers.

### 2026-12-21T00:17:14Z — focused validation passed

<!-- implementationsubagent-confidence:5b546d28-c1d3-40f2-b012-0b3894977322:milestone-4:94% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/path-utils.test.ts test/read-streaming.test.ts test/args.test.ts` passed: 3 files, 146 tests, no skips or failures. Exact upstream comparison and scoped `git diff --check` passed again. The real filesystem, custom operation, cancellation and streaming cases passed on this host; a separate Windows host was not exercised.

### 2026-12-21T00:17:14Z — Stage 1 completed

<!-- implementationsubagent-confidence:5b546d28-c1d3-40f2-b012-0b3894977322:final:94% -->

The shared helper matches the approved reference and all focused tests pass, including failures that must not select a sibling. Evidence is local to the available host. Changes are limited to the four approved files and this ledger. No deviations, blockers or remaining Stage 1 work. Global option cleanup and all other stages remain separate; parent owns repository-wide validation and Git.

## Stage 2 — resource paths

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T00:19:11Z — initial, in progress

<!-- implementationsubagent-confidence:8e6a0b03-c330-4c90-a7d0-baa684b87959:initial:94% -->

Read the complete design, prior ledger and three production files. Scoped upstream diffs (`7d0211f53a`, `74be1a0143`, `0eff2eb149`) match the two obsolete switches, three loader call sites and package-manager regression. The installed Vitest runner and real temporary-file fixtures give a direct validation path for literal Unicode names versus ASCII siblings and outer trimming.

- Changed: this ledger only. Remaining under `packages/coding-agent`: port only normalization removals in `src/utils/paths.ts`, `src/core/extensions/loader.ts`, `src/core/resource-loader.ts`; add regressions in `test/{package-manager,resource-loader}.test.ts`.
- Validation planned: `node ../../node_modules/vitest/dist/cli.js --run test/paths.test.ts test/package-manager.test.ts test/resource-loader.test.ts` from the package root, and check for stale built-in option references. The separate Gondolin example helper is outside this piece.
- Deviations/blockers: none. Parent owns repository-wide checks and later stages.

### 2026-12-21T00:19:36Z — loader and utility changes, in progress

<!-- implementationsubagent-confidence:8e6a0b03-c330-4c90-a7d0-baa684b87959:milestone-1:94% -->

Removed both options, their branches and the unused regex from `src/utils/paths.ts`. The module load, configured discovery and resource path key in `src/core/{extensions/loader,resource-loader}.ts` now resolve literal paths. Scoped diff matches the normalization-only upstream changes, retaining `trim`, Windows, tilde and URL handling. Search found neither option anywhere in `packages/coding-agent/src`. Focused regressions and execution remain. No deviations or blockers.

### 2026-12-21T00:20:53Z — regressions added, ready for focused validation

<!-- implementationsubagent-confidence:8e6a0b03-c330-4c90-a7d0-baa684b87959:milestone-2:94% -->

Read both test files and ported the upstream U+3000 internal versus leading whitespace case into `test/package-manager.test.ts`. In `test/resource-loader.test.ts`, a temporary extension registers a command through both explicit discovery and `DefaultResourceLoader.reload()`, with a throwing ASCII sibling. The same reload checks an internal U+00A0 prompt against an ASCII sibling and passes outer U+3000 around both configured paths. This exercises all three changed calls on real files. Scoped `git diff --check` passed; the three requested test files remain to run. No deviations or blockers.

### 2026-12-21T00:21:18Z — focused validation passed

<!-- implementationsubagent-confidence:8e6a0b03-c330-4c90-a7d0-baa684b87959:milestone-3:94% -->

Ran `node ../../node_modules/vitest/dist/cli.js --run test/paths.test.ts test/package-manager.test.ts test/resource-loader.test.ts` from `packages/coding-agent`: 3 files passed, 223 tests passed, 1 skipped. The skip is the existing Windows-only `runIf` at `test/paths.test.ts:216` on this Darwin host. Both new regressions ran. No `stripAtPrefix` or `normalizeUnicodeSpaces` references remain under `packages/**/src`. Reviewed the scoped diff; all production changes are confined to the obsolete options and their callers. No deviations or blockers.

### 2026-12-21T00:21:31Z — Stage 2 completed

<!-- implementationsubagent-confidence:8e6a0b03-c330-4c90-a7d0-baa684b87959:final:94% -->

Real extension discovery, module execution, resource reload and prompt content confirm literal selection over ASCII siblings while retaining outer configuration trimming. Focused tests and the stale-option search passed; Windows-specific execution remains untested on this host. Only the five Stage 2 files and this ledger changed for this piece. No deviations, blockers or remaining Stage 2 work. Parent owns integration checks and later stages.

## Stage 3 — multi-key file mutation queue

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T00:22:45Z — initial, in progress

<!-- implementationsubagent-confidence:d9e18847-0d64-42a3-b391-57212284d18a:initial:94% -->

Read the complete design, previous ledger, project rules and both scoped files. Compared the queue and tests with `ef38d6842d`. The existing `getPathComparisonKey`, reference registration algorithm and installed Vitest runner provide a bounded path to implementing and exercising the queue without changing edit or public exports.

- Changed: ledger only. Remaining under `packages/coding-agent`: adapt `src/core/tools/file-mutation-queue.ts` while retaining the live guard, and add direct queue regressions to `test/file-mutation-queue.test.ts`.
- Planned validation: `node ../../node_modules/vitest/dist/cli.js --run test/file-mutation-queue.test.ts` from the package root plus scoped diff review. Parent owns repository-wide checks.
- Deviations/blockers: none. Edit wiring and edit-specific regressions remain Stage 4.

### 2026-12-21T00:23:21Z — queue registration implemented, in progress

<!-- implementationsubagent-confidence:d9e18847-0d64-42a3-b391-57212284d18a:milestone-1:94% -->

`packages/coding-agent/src/core/tools/file-mutation-queue.ts` now reserves deduplicated keys in request order and releases the shared wait on settlement. The single-path API delegates to `withFileMutationQueues`. The scoped diff against `ef38d6842d` shows only the retained `AsyncLocalStorage` import and live `mutationGuard` export/comment. Direct queue regressions and focused execution remain. No deviations or blockers.

### 2026-12-21T00:24:18Z — direct queue tests added, ready for focused validation

<!-- implementationsubagent-confidence:d9e18847-0d64-42a3-b391-57212284d18a:milestone-2:94% -->

Added the reference Windows case comparison and overlapping-set tests to `packages/coding-agent/test/file-mutation-queue.test.ts`. Additional direct regressions use a self-link to distinguish a failed registration from a broken alternative, and a real symlink plus a held single-path mutation to exercise live guard revocation across a wait. The order assertions cover duplicate paths, disjoint progress and callback failure release. Scoped diff review and `git diff --check` passed; focused execution remains. No edit changes, deviations or blockers.

### 2026-12-21T00:24:43Z — focused validation passed

<!-- implementationsubagent-confidence:d9e18847-0d64-42a3-b391-57212284d18a:milestone-3:94% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/file-mutation-queue.test.ts` passed: 1 file, 11 tests, no skips or failures. This includes the new queue cases and existing single-path and in-flight abort tests. `git diff --check` passed for both files. The final production diff against `ef38d6842d` still shows only the fork guard and its import. Windows comparison was simulated rather than run on a native Windows host.

### 2026-12-21T00:24:43Z — Stage 3 completed

<!-- implementationsubagent-confidence:d9e18847-0d64-42a3-b391-57212284d18a:final:94% -->

Focused execution and reference parity support ordered overlapping registrations, release after errors, disjoint progress, alias handling and the live guard. Native Windows execution remains untested. Only the queue, its test file and this ledger changed for this piece. No deviations, blockers or remaining Stage 3 work. Edit wiring and edit-specific tests remain Stage 4; parent owns repository-wide checks.

## Stage 4 — edit and local preview

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T00:26:31Z — initial, in progress

<!-- implementationsubagent-confidence:56ceaff9-0d67-4467-a2a2-0401522ed7f6:initial:94% -->

Read the complete design and prior ledger, project rules, edit and preview implementations, lookup/queue APIs and queue test fixtures. The scoped `ef38d6842d` diff fits the existing helpers and isolates the fork's live guard. A held fallback queue, custom operations and real temporary siblings give a direct way to verify ordering, permission revocation and target selection.

- Changed: ledger only. Remaining under `packages/coding-agent`: adapt `src/core/tools/{edit,edit-diff}.ts`, add edit integration cases to `test/file-mutation-queue.test.ts` and create `test/edit-paths.test.ts`. No worker policy changes.
- Validation planned from the package root: `node ../../node_modules/vitest/dist/cli.js --run test/file-mutation-queue.test.ts test/custom-worker.test.ts test/edit-tool-diff-before-write.test.ts test/edit-tool-legacy-input.test.ts test/edit-diff-window.test.ts test/edit-paths.test.ts`. Compare production code to the reference and inspect the scoped diff. Parent owns integration checks.
- Deviations/blockers: none.

### 2026-12-21T00:27:39Z — edit and preview lookup connected, in progress

<!-- implementationsubagent-confidence:56ceaff9-0d67-4467-a2a2-0401522ed7f6:milestone-1:94% -->

`packages/coding-agent/src/core/tools/edit.ts` now registers all candidate paths before `findFile`, binds custom access and passes the chosen spelling to matching, patch and feedback. `edit-diff.ts` uses the same selection and access-error formatting for local preview. Scoped `git diff --check` passed. Comparison to `ef38d6842d` shows exactly the retained guard import and `mutationGuard.getStore()?.()` immediately before `ops.writeFile`. Focused queue/guard and path regressions plus execution remain. No deviations or blockers.

### 2026-12-21T00:28:48Z — edit queue regressions added, in progress

<!-- implementationsubagent-confidence:56ceaff9-0d67-4467-a2a2-0401522ed7f6:milestone-2:94% -->

In `packages/coding-agent/test/file-mutation-queue.test.ts`, added request-order cases for one and multiple spellings and paused a custom lookup while submitting writes to both candidates and an unrelated file. Held the fallback queue and used a disjoint registration as a barrier to test revocation during the wait or a later custom probe. The assertions check probe/read/guard order and unchanged fallback bytes. Scoped `git diff --check` passed; no timing delays were added. Dedicated path cases and focused execution remain. No deviations or blockers.

### 2026-12-21T00:31:13Z — path regressions added, ready for focused validation

<!-- implementationsubagent-confidence:56ceaff9-0d67-4467-a2a2-0401522ed7f6:milestone-3:94% -->

Created `packages/coding-agent/test/edit-paths.test.ts` with real `@` and Unicode siblings, missing-only fallbacks, BOM/newlines, URL forms, broken unused variants, access and matching failures, and custom method binding, probe counts and cancellation. Assertions compare preview with returned details, patch headers, feedback and on-disk contents. Reviewed the test and verified the installed matcher API and scoped whitespace checks. The six requested test files are next. No deviations or blockers.

### 2026-12-21T00:31:45Z — focused validation passed

<!-- implementationsubagent-confidence:56ceaff9-0d67-4467-a2a2-0401522ed7f6:milestone-4:94% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/file-mutation-queue.test.ts test/custom-worker.test.ts test/edit-tool-diff-before-write.test.ts test/edit-tool-legacy-input.test.ts test/edit-diff-window.test.ts test/edit-paths.test.ts` passed: 6 files, 84 tests, no skips or failures. Both revocation timings left the fallback unchanged. Local preview, target selection, ordering, cancellation and existing worker and diff checks passed. Scoped `git diff --check` passed and the only differences from the production reference remain the fork guard import and invocation. Native Windows execution was not tested. No deviations or blockers.

### 2026-12-21T00:32:01Z — Stage 4 completed

<!-- implementationsubagent-confidence:56ceaff9-0d67-4467-a2a2-0401522ed7f6:final:94% -->

The reference comparison and 84 passing focused tests support the selected target, matching preview and feedback, and live permission checks across waits and lookup. Evidence is limited to the available host. This piece changed `packages/coding-agent/src/core/tools/{edit,edit-diff}.ts`, `packages/coding-agent/test/{file-mutation-queue,edit-paths}.test.ts` and this ledger only. No deviations, blockers or remaining Stage 4 work. Parent owns integration checks and later stages.

## Stage 5 — search tool paths

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T00:33:35Z — initial, in progress

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:initial:94% -->

Read the full design, prior ledger, project rules, three tool implementations, shared lookup helpers and existing focused fixtures. Compared `7d0211f53a^..ef38d6842d` and identified the fork-specific glob and search behavior to retain. The shared API, upstream cases, installed Vitest, fd and rg give a bounded implementation and executable validation path.

- Changed: ledger only. Remaining under `packages/coding-agent`: wire `src/core/tools/{ls,grep,find}.ts` to the shared lookup; stop after abort including directory entry and .git checks; add `test/{search-paths,grep-abort-before-spawn}.test.ts` and extend `test/find-abort-before-spawn.test.ts`.
- Planned validation from the package root: `node ../../node_modules/vitest/dist/cli.js --run test/grep-operations.test.ts test/find-abort-before-spawn.test.ts test/tools.test.ts test/search-paths.test.ts test/grep-abort-before-spawn.test.ts`, plus scoped diff review. Parent owns repository checks.
- Deviations/blockers: none.

### 2026-12-21T00:34:49Z — search integration, in progress

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:milestone-1:94% -->

`packages/coding-agent/src/core/tools/{ls,grep,find}.ts` now select candidates with `findExisting`, local `lstat` or bound custom probes and reuse the custom result. Scoped `git diff --check` passed. Comparison to `ef38d6842d` confirms the remaining differences are fork glob/search behavior and additional abort checks around ls directory work, find ancestor checks and grep setup/errors. These checks address the assigned cancellation requirement beyond the reference. Tests and execution remain. No scope deviations or blockers.

### 2026-12-21T00:36:16Z — focused abort tests, in progress

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:milestone-2:94% -->

Added `packages/coding-agent/test/grep-abort-before-spawn.test.ts` for aborted successful and missing directory probes with one or multiple spellings. Extended `test/find-abort-before-spawn.test.ts` to assert exactly one ancestor check, no extra single-spelling probe, and no setup or spawn after abort during a local candidate probe. These isolate child launches with mocks and allow pending continuations to finish before assertions. Reviewed both files and checked the installed Vitest matcher declaration. Cross-tool real/custom regressions and focused execution remain. No deviations or blockers.

### 2026-12-21T00:37:41Z — cross-tool regressions, ready for focused validation

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:milestone-3:94% -->

Added `packages/coding-agent/test/search-paths.test.ts` with independent temporary directories and shared ls/grep/find cases covering `@` siblings, Unicode and URL variants, local probe counts, denied ancestors, dangling links and ENOTDIR, custom methods, successful and failed spellings, missing targets, grep file detection and cancellation between operations. Reviewed the file, checked scoped whitespace and confirmed only the assigned tool and test paths are involved. The five focused Vitest files remain to run. No deviations or blockers.

### 2026-12-21T00:38:04Z — focused validation passed, final cancellation review

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:milestone-4:94% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/grep-operations.test.ts test/find-abort-before-spawn.test.ts test/tools.test.ts test/search-paths.test.ts test/grep-abort-before-spawn.test.ts` passed: 5 files, 174 tests, no skips or failures. Scoped `git diff --check` passed. The scoped diff shows two more synchronous boundaries worth covering in ls: a custom root `isDirectory()` may itself abort before readdir, and a pending entry stat may abort before its `isDirectory()` method runs. Guard those calls, extend the same abort regression and recheck. No scope deviations or blockers.

### 2026-12-21T00:38:40Z — final cancellation guards, ready for recheck

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:milestone-5:94% -->

`src/core/tools/ls.ts` now checks the signal before `readdir` and entry `isDirectory` as well. `test/search-paths.test.ts` records the root and entry method calls and asserts the exact prefix through each cancellation point. The updated ranges and scoped whitespace check are clean; rerun the five focused files to verify all paths together. No deviations or blockers.

### 2026-12-21T00:38:54Z — final focused validation passed

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:milestone-6:94% -->

Reran `node ../../node_modules/vitest/dist/cli.js --run test/grep-operations.test.ts test/find-abort-before-spawn.test.ts test/tools.test.ts test/search-paths.test.ts test/grep-abort-before-spawn.test.ts` from `packages/coding-agent`: 5 files, 176 tests passed, no failures or skips. This includes both additional abort boundaries and the real fd and rg searches. Scoped `git diff --check` passed. No native Windows run on this host. No deviations or blockers.

### 2026-12-21T00:38:54Z — Stage 5 completed

<!-- implementationsubagent-confidence:febf4739-7caf-482c-902c-45cc01f14298:final:94% -->

The reference comparison and focused tests verify literal selection, absence-only fallback, bound probes without repetition, error paths and cancellation before subsequent operations or spawn. This stage changed `packages/coding-agent/src/core/tools/{ls,grep,find}.ts`, `packages/coding-agent/test/{search-paths,grep-abort-before-spawn,find-abort-before-spawn}.test.ts` and this ledger only. The fork's glob/search behavior is retained; evidence is limited to the available host. No deviations, blockers or remaining Stage 5 work. Parent owns repository checks and later stages.

## Stage 6 — interactive file completion

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T00:40:25Z — initial, in progress

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:initial:94% -->

Read the complete design, prior ledger, project rules and the scoped `7d0211f53a^..9a8fec8ade` diff. The fork differs from the starting reference only in history and its shared `resetAfterSubmit()` path within these four files. The bounded diff, installed fd and Node test runner provide a direct implementation and validation path.

- Changed: ledger only. Remaining under `packages/tui`: read and adapt `src/autocomplete.ts`, `src/components/editor.ts`, `test/autocomplete.test.ts` and `test/editor.test.ts` with trigger-aware insertion, stale-list handling and regressions including the non-submitting reset. Retain fork history.
- Planned validation: `node --test test/autocomplete.test.ts test/editor.test.ts` from `packages/tui` and a scoped comparison to the reference. Parent owns integration checks.
- Deviations/blockers: none.

### 2026-12-21T00:41:21Z — provider and regressions, in progress

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-1:94% -->

Read and ported `packages/tui/src/autocomplete.ts` and `packages/tui/test/autocomplete.test.ts`. `git diff --exit-code 9a8fec8ade` passed for both. The provider marks file-search items only, preserves real `@` names and disambiguates `!` and single-segment absolute paths. Reference tests cover these values and unchanged plain Tab. The editor, its tests and focused execution remain. No deviations or blockers.

### 2026-12-21T00:43:17Z — editor port, in progress

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-2:94% -->

Read and ported `packages/tui/src/components/editor.ts` with a provider-only trigger view, shared completion insertion and current-prefix checks. Scoped `git diff --check` passed. Compared to `9a8fec8ade`, only the fork's consecutive-duplicate history rule and reset/submit split differ. Clearing the trigger in `resetAfterSubmit()` covers both normal submission and direct private draft reset. Editor regressions and focused execution remain. No deviations or blockers.

### 2026-12-21T00:44:37Z — acceptance boundary review, in progress

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-3:93% -->

Read all of `packages/tui/test/editor.test.ts`. Comparing input paths to the reference shows several boundary cases not exercised there: a stale menu can have the same start but a missing trigger, a new token after whitespace, or a changed slash command; history can also restore a draft directly rather than via `setTextInternal`. These are bounded by the assigned stale-menu and lifecycle criteria. Add focused coverage and narrow checks alongside the upstream cases, including correct history navigation (first Up moves to start), provider replacement and a direct private reset with matching text inserted atomically. Remaining: editor tests, boundary checks and focused execution. No blockers.

### 2026-12-21T00:47:10Z — editor regressions added, in progress

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-4:93% -->

Ported the upstream `packages/tui/test/editor.test.ts` cases, strengthened submit/history and added provider replacement, private reset, nested quoted paths, draft restoration, separator and slash-menu checks. Scoped diff review confirms the existing fork history tests are unchanged. Tests use the editor API with deterministic request timing and compare the provider input to actual editor text. Remaining: guard stale token boundaries and restored history drafts, then run the focused tests. No blockers.

### 2026-12-21T00:47:40Z — boundary regression reproduction, in progress

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-5:89% -->

From `packages/tui`, `node --test test/autocomplete.test.ts test/editor.test.ts` returned 251 passing and 3 failing tests, no skips. The three planned negative cases reproduce the reference gaps: Tab replaced `see src/m x` with `see src/main.ts`, Enter at column zero inserted `model` before `/mo`, and restoring the prior draft requested `@src/x`. The start-only range check accepts an empty or cross-token prefix, and the draft branch assigns `this.state` directly without clearing the trigger. Private reset and provider replacement already passed. The three failures are explained by these in-scope branches; guard them and recheck both files. No blockers.

### 2026-12-21T00:48:31Z — targeted boundary guards, in progress

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-6:92% -->

`src/components/editor.ts` now also clears the trigger on direct history draft restoration. The list tracks its provider-view trigger and rejects a changed command name, an emptied token or a prefix crossing a separator. These are narrow additions to the reference for the three reproduced cases; an unchanged selection or a continuing path still uses the provider prefix or current text respectively. Reviewed the reference delta and scoped `git diff --check` passed. Add raw typed trigger coverage and rerun both tests. No blockers.

### 2026-12-21T00:49:17Z — ready for focused recheck

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-7:92% -->

`test/editor.test.ts` now also checks final submitted text after dismissing an explicit `@` menu, deleting the trigger or entering a separator before the refresh. Scoped whitespace checks passed. The focused rerun will check the three reproduced failures and new typed-text test alongside all existing cases. No blockers.

### 2026-12-21T00:49:39Z — focused validation passed

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:milestone-8:94% -->

Reran `node --test test/autocomplete.test.ts test/editor.test.ts` from `packages/tui`: 255 tests passed, 0 failures, 0 skipped. The three boundary reproductions, typed-trigger and direct reset checks passed alongside the upstream cases, real fd and existing fork tests. `git diff --exit-code 9a8fec8ade` for both provider files and scoped `git diff --check` passed. Host-local validation only; parent owns integration checks. No blockers.

### 2026-12-21T00:50:14Z — Stage 6 completed

<!-- implementationsubagent-confidence:a3e9da73-fa16-490c-8564-c2299799413c:final:94% -->

The focused tests and reference comparison support trigger-only removal, continued quoted and nested searches, safe command-like paths, stale selection handling and draft isolation. The minimum checkpoint was 89% at the three-case reproduction. Changes are confined to `packages/tui/src/{autocomplete,components/editor}.ts`, `packages/tui/test/{autocomplete,editor}.test.ts` and this ledger. Adaptations beyond the reference are the shared private reset, preserved fork history, direct history draft invalidation and tighter stale-list bounds plus their tests. No remaining Stage 6 work or blockers. Parent owns repository-wide and interactive validation.

## Stage 7 — extension examples and documentation

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T00:51:55Z — initial, in progress

<!-- implementationsubagent-confidence:f2add393-6ed9-40e6-b236-62e4509f2ab2:initial:94% -->

Read the full design, prior ledger, project rules, both extension examples and usage guide. The scoped upstream diffs isolate the path helper and SSH comment from routing. The reference docs, completed implementation and explicit CLI distinction give a bounded documentation target.

- Changed: ledger only. Remaining: port the two example hunks under `packages/coding-agent/examples/extensions`, update `packages/coding-agent/docs/{usage,extensions}.md` and `packages/tui/README.md` for literal paths, missing-only fallback and completion triggers.
- Planned validation: inspect the scoped diff and `git diff --check`, compare examples to `7d0211f53a^..ef38d6842d`, run `node_modules/.bin/tsc --noEmit -p packages/coding-agent/examples/tsconfig.json`. That config excludes Gondolin, so also check its path helper in isolation with Node.
- Deviations/blockers: none. Parent owns repository-wide checks, changelogs and Git.

### 2026-12-21T00:52:54Z — example hunks applied, in progress

<!-- implementationsubagent-confidence:f2add393-6ed9-40e6-b236-62e4509f2ab2:milestone-1:94% -->

Removed `stripAtPrefix` from `packages/coding-agent/examples/extensions/gondolin/index.ts` and added the `test -r` missing/unreadable comment in `packages/coding-agent/examples/extensions/ssh.ts`. Comparing whole files to `ef38d6842d` showed only the fork's pre-existing `matchesToolGlob` difference. Comparing the two patches to `7d0211f53a^..ef38d6842d` excluding blob IDs matched exactly; scoped whitespace checks passed. No routing or glob edits. Documentation and final focused checks remain. No blockers.

### 2026-12-21T00:53:31Z — user and TUI guidance, in progress

<!-- implementationsubagent-confidence:f2add393-6ed9-40e6-b236-62e4509f2ab2:milestone-2:94% -->

Updated `packages/coding-agent/docs/usage.md` and `packages/tui/README.md` to distinguish plain paths from CLI attachments, show literal `@` names, nested search, wrapper preservation and user-facing lookup behavior. Checked wording against `args.ts`, `path-utils.ts`, the TUI provider, editor and `@@types/` fixture. Scoped `git diff --check` passed. Extension author guidance and focused validation remain. No deviations or blockers.

### 2026-12-21T00:54:31Z — extension author guidance, in progress

<!-- implementationsubagent-confidence:f2add393-6ed9-40e6-b236-62e4509f2ab2:milestone-3:94% -->

Read `packages/coding-agent/docs/extensions.md` in full and replaced the obsolete stripping advice. Documented the local and custom checks, including `isDirectory` returning `false` versus rejecting with `ENOENT`, other errors, SSH limits, and provider-only trigger handling. Checked the operations against the tool implementations. The five-file diff and whitespace review showed only scoped hunks. Tighten the wording on preserving `trigger` and distinguishing the typed marker, then run focused validation. No deviations or blockers.

### 2026-12-21T00:55:05Z — ready for focused validation

<!-- implementationsubagent-confidence:f2add393-6ed9-40e6-b236-62e4509f2ab2:milestone-4:94% -->

Clarified the `trigger` wrapper instruction and how dismissing interactive search preserves typed text. Prepared a temporary Node check for the actual Gondolin path functions, without importing the VM dependency. The scoped diff, patch comparison, nine routing checks and TypeScript command cover the assigned piece without starting a VM or remote session. No deviations or blockers.

### 2026-12-21T00:55:26Z — focused validation passed

<!-- implementationsubagent-confidence:f2add393-6ed9-40e6-b236-62e4509f2ab2:milestone-5:94% -->

`node_modules/.bin/tsc --noEmit -p packages/coding-agent/examples/tsconfig.json` passed. All nine isolated `toGuestPath` checks passed, including literal `@` siblings, double `@`, internal Unicode space, trimming, host workspace mapping and external guest paths. Node emitted only its experimental type-stripping notice. The temporary check was removed. The final scoped diff review and `git diff --check` passed, and the example patches match `7d0211f53a^..ef38d6842d` excluding blob IDs.

### 2026-12-21T00:55:26Z — Stage 7 completed

<!-- implementationsubagent-confidence:f2add393-6ed9-40e6-b236-62e4509f2ab2:final:94% -->

Direct helper checks, the example patch comparison and implementation-backed documentation review support the literal-path, lookup and completion contracts. No live VM or SSH session was started. This piece changed only `packages/coding-agent/examples/extensions/{gondolin/index.ts,ssh.ts}`, `packages/coding-agent/docs/{usage,extensions}.md`, `packages/tui/README.md` and this ledger. No deviations, blockers or remaining Stage 7 work. Parent owns changelogs, integration checks and Git.

## Stage 8 — selected path in the displayed edit

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T01:04:27Z — initial, in progress

<!-- implementationsubagent-confidence:ca15e864-dc92-45c3-b8e5-79706e0b4834:initial:94% -->

Read the full design, prior ledger, project rules and five assigned files. Both lookup sites already have the chosen spelling. The live component shares the call box between renderers and exposes completion, settlement and redraw signals, so the change and its tests are bounded. The package Vitest runner is available.

- Changed: ledger only. Remaining under `packages/coding-agent`: carry a fallback-only field through `src/core/tools/{edit,edit-diff,renderers/edit}.ts`, protect settlement from late previews, and exercise details and live headers/links in `test/{edit-paths,tool-execution-component}.test.ts`. Keep the immediate pre-write guard.
- Planned validation from the package root: `node ../../node_modules/vitest/dist/cli.js --run test/edit-paths.test.ts test/tool-execution-component.test.ts test/edit-tool-no-full-redraw.test.ts test/edit-tool-diff-before-write.test.ts` and scoped diff review.
- Deviations/blockers: none. Parent owns integration checks and other stages.

### 2026-12-21T01:05:54Z — fallback spelling and settlement wired, in progress

<!-- implementationsubagent-confidence:ca15e864-dc92-45c3-b8e5-79706e0b4834:milestone-1:94% -->

Updated `packages/coding-agent/src/core/tools/{edit,edit-diff,renderers/edit}.ts`. Both success paths include `selectedPath` only on fallback. The call box uses that spelling for `renderToolPath`, compares it even with identical diff text and line number, and stops accepting local preview callbacks at settlement. Reviewed the scoped diff and call-before-result lifecycle; `git diff --check` passed and the guard still immediately precedes `ops.writeFile`. Remaining: details and live component regressions, then focused execution. No deviations or blockers.

### 2026-12-21T01:07:12Z — regressions added, ready for focused validation

<!-- implementationsubagent-confidence:ca15e864-dc92-45c3-b8e5-79706e0b4834:milestone-2:94% -->

`packages/coding-agent/test/edit-paths.test.ts` now checks exact success object shapes including absence of `selectedPath` on exact hits. In `test/tool-execution-component.test.ts`, real files switch between straight and curly apostrophes in both directions without changing content; the assertions cover visible headers, OSC 8 destinations and one rendered diff. A controlled late preview exercises legacy success and settled failure without invalidation. Reviewed both changes and the installed matcher APIs; scoped `git diff --check` passed. The four focused test files are next. No deviations or blockers.

### 2026-12-21T01:07:45Z — focused validation passed

<!-- implementationsubagent-confidence:ca15e864-dc92-45c3-b8e5-79706e0b4834:milestone-3:96% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/edit-paths.test.ts test/tool-execution-component.test.ts test/edit-tool-no-full-redraw.test.ts test/edit-tool-diff-before-write.test.ts` passed: 4 files, 82 tests, no failures or skips. Both path transitions, late preview success and error races, exact/legacy shape checks, existing redraw, replay and diff-before-write checks ran. Scoped `git diff --check` passed; separately reviewed the previously untracked `test/edit-paths.test.ts` and confirmed the guard at `src/core/tools/edit.ts:213` still directly precedes the write. No deviations or blockers.

### 2026-12-21T01:08:02Z — Stage 8 completed

<!-- implementationsubagent-confidence:ca15e864-dc92-45c3-b8e5-79706e0b4834:final:96% -->

Live component output and link destinations now track the actual preview and edited file, including when only the spelling changed. Settled results ignored a later preview without requesting a redraw. The requested tests passed on this host; the minimum checkpoint was 94%. Stage 8 changed only `packages/coding-agent/src/core/tools/{edit,edit-diff,renderers/edit}.ts`, `packages/coding-agent/test/{edit-paths,tool-execution-component}.test.ts` and this ledger. No deviations, blockers or remaining Stage 8 work. Parent owns integration checks and later stages.

## Stage 10 — displayed read hint

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T01:09:41Z — initial, in progress

<!-- implementationsubagent-confidence:62b8a3a9-1812-48e3-a82d-f0fbf2b3db83:initial:94% -->

Read the full design, prior ledger, project rules and both assigned files. The read tool has the selected spelling and resolved filesystem path when constructing its oversized-line notice. The installed Vitest runner and real temporary files allow exact hint comparisons without running the displayed command.

- Changed: this ledger only. Remaining under `packages/coding-agent`: format the selected path for Bash in `src/core/tools/read.ts` and exercise the generated hints in `test/read-streaming.test.ts`. Leave CLI, worker policy and stream handling unchanged.
- Planned validation from the package root: `node ../../node_modules/vitest/dist/cli.js --run test/read-streaming.test.ts test/tools.test.ts` and scoped diff review.
- Deviations/blockers: none. Parent owns integration checks.

### 2026-12-21T01:10:49Z — hint operand formatted, in progress

<!-- implementationsubagent-confidence:62b8a3a9-1812-48e3-a82d-f0fbf2b3db83:milestone-1:94% -->

`packages/coding-agent/src/core/tools/read.ts` now passes the chosen candidate to `sedFileOperand` only when displaying the oversized-line notice. It uses the resolved path for file URLs and tilde prefixes, protects leading dashes with `./`, and quotes unsafe characters including apostrophes. The safe-name branch preserves `big.log`. Reviewed both ranges and scoped `git diff --check` passed. Remaining: real hint regressions and focused execution. No deviations or blockers.

### 2026-12-21T01:11:24Z — hint regressions added, ready for focused validation

<!-- implementationsubagent-confidence:62b8a3a9-1812-48e3-a82d-f0fbf2b3db83:milestone-2:94% -->

`packages/coding-agent/test/read-streaming.test.ts` now compares actual notices against literal operands for two Unicode-space fallbacks, multiple apostrophes and Bash metacharacters, `-`, `-n` and a leading dash plus space. A file URL test checks the decoded fallback path including `%` and `#` at offset 2. The virtual streaming fixture uses a stable simple name so host temp-path quoting cannot affect its reference hint. The existing `big.log` assertion is untouched. Reviewed the changes and scoped `git diff --check` passed. Remaining: run both focused test files. No deviations or blockers.

### 2026-12-21T01:11:51Z — focused validation passed

<!-- implementationsubagent-confidence:62b8a3a9-1812-48e3-a82d-f0fbf2b3db83:milestone-3:94% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/read-streaming.test.ts test/tools.test.ts` passed: 2 files, 147 tests, no failures or skips. The generated hints, unchanged `big.log` example, streaming and worker restriction tests passed on this host. No shell executed the hints. Scoped `git diff --check` passed and the production diff for this stage changes only operand formatting. No deviations or blockers.

### 2026-12-21T01:12:06Z — Stage 10 completed

<!-- implementationsubagent-confidence:62b8a3a9-1812-48e3-a82d-f0fbf2b3db83:final:94% -->

Real-file notice comparisons verify that the selected name is one literal Bash operand and file URLs become filesystem paths. Evidence is host-local; no Windows run. Minimum checkpoint: 94%. Stage 10 changed only `packages/coding-agent/src/core/tools/read.ts`, `packages/coding-agent/test/read-streaming.test.ts` and this ledger. No CLI, worker or stream behavior changes. No deviations, remaining Stage 10 work or blockers. Parent owns integration checks.

## Stage 9 — editor boundary regression coverage

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T01:17:05Z — initial, in progress

<!-- implementationsubagent-confidence:c0dc8413-ec8e-473f-9793-ceebb5acafdf:initial:94% -->

Read the complete design, prior ledger and project rules. Reviewed the editor's menu, provider prefix, cursor and trigger paths and existing TUI test fixtures. The requested interactions can use real editor and provider instances, test-owned ordinary files, and synthetic fd output without launching commands. Immediate keystrokes before yielding and the Node test runner provide a bounded validation path.

- Changed: ledger only. Remaining: add `packages/tui/test/editor-path-boundaries.test.ts` for forced Tab followed by slash or `@`, `@sr=@b`, multi-segment absolute command-like paths and directory kill/yank. Leave source and existing tests untouched.
- Planned validation from `packages/tui`: `node --test test/editor-path-boundaries.test.ts` and review the new file. Parent owns integration checks.
- Deviations/blockers: none.

### 2026-12-21T01:19:06Z — regressions added, ready for focused validation

<!-- implementationsubagent-confidence:c0dc8413-ec8e-473f-9793-ceebb5acafdf:milestone-1:94% -->

Created and reviewed `packages/tui/test/editor-path-boundaries.test.ts`. The stale cases require an open menu before sending the new keys and Enter in one turn. Other cases check a quoted registered command name at insertion and submission, and ordinary local Tab completion after Ctrl+U / Ctrl+Y restores the directory. Real editor/provider instances use temporary files and a test-scoped mock of fd output with cleanup. No production or existing test edits. Focused execution remains. No deviations or blockers.

### 2026-12-21T01:19:39Z — focused validation passed

<!-- implementationsubagent-confidence:c0dc8413-ec8e-473f-9793-ceebb5acafdf:milestone-2:96% -->

From `packages/tui`, `node --test test/editor-path-boundaries.test.ts` passed all 5 tests with no failures, cancellations or skips. All three stale confirmations preserved the exact draft and submitted nothing. The multi-segment path stayed quoted, and after kill/yank Tab selected the local child without the file-search suffix. No commands were executed by the tests. No deviations or blockers.

### 2026-12-21T01:19:39Z — Stage 9 completed

<!-- implementationsubagent-confidence:c0dc8413-ec8e-473f-9793-ceebb5acafdf:final:96% -->

Direct editor/provider assertions cover all requested boundary interactions with controlled filenames. Minimum checkpoint: 94%. This piece changed only `packages/tui/test/editor-path-boundaries.test.ts` and this ledger. No deviations, remaining Stage 9 work or blockers. Parent owns integration checks.

## Stage 11 — intermediate directory symlinks

Design (read-only): `docs/artifacts/implementationdocs/pi-file-paths.md`

### 2026-12-21T01:26:38Z — initial, in progress

<!-- implementationsubagent-confidence:d5e7c500-7431-4790-9295-e0472865e525:initial:92% -->

Read the complete design, cumulative ledger, project rules and all six assigned files. Both local and CLI probes currently treat a leaf `ENOENT` as sufficient to try a variant. A miss-only walk to the nearest existing ancestor can distinguish a broken link from an absent child. The search tests also assert the local probe takes just the path, including during cancellation; bind the signal for the extra local work without changing that call shape. The installed Vitest runner, fd, rg and real temporary symlink fixtures give a focused validation path.

- Changed: this ledger only. Remaining under `packages/coding-agent`: guard `src/core/tools/path-utils.ts`, wire local cancellation in `{find,ls,grep}.ts` and add `test/{path-utils,edit-paths}.test.ts` regressions. Leave custom callbacks, mutation registration, edit and write unchanged.
- Planned validation from the package root: `node ../../node_modules/vitest/dist/cli.js --run test/path-utils.test.ts test/edit-paths.test.ts test/search-paths.test.ts test/find-abort-before-spawn.test.ts test/grep-abort-before-spawn.test.ts` and scoped review.
- Deviations/blockers: none. Parent owns integration checks.

### 2026-12-21T01:28:27Z — local and CLI lookup guarded, in progress

<!-- implementationsubagent-confidence:d5e7c500-7431-4790-9295-e0472865e525:milestone-1:92% -->

Updated `packages/coding-agent/src/core/tools/{path-utils,find,ls,grep}.ts`. The local and synchronous probes now walk upward only on ENOENT, stat only an intermediate link and stop on dangling links. The async probe retains the leaf absence, uses the bound signal before further filesystem calls and leaves the custom probes unchanged. Added abort checks before the unchecked fast path and on both outcomes of final access. Scoped whitespace and production diff review passed. Remaining: real-link, edit, probe and cancellation regressions, then the five focused tests. No blockers.

### 2026-12-21T01:31:25Z — regressions ready for focused validation

<!-- implementationsubagent-confidence:d5e7c500-7431-4790-9295-e0472865e525:milestone-2:92% -->

Added real direct and nested parent-link cases to `packages/coding-agent/test/path-utils.test.ts` including the original ENOENT after genuine misses, probe counts and cancellation during each upward step and final access. `test/edit-paths.test.ts` checks both the preview and a real edit before and after creating the missing link target, including alternate file contents. Reviewed the test ranges, typed the local stat results and checked scoped whitespace. The five focused tests are next. No scope deviations or blockers.

### 2026-12-21T01:32:07Z — focused validation passed

<!-- implementationsubagent-confidence:d5e7c500-7431-4790-9295-e0472865e525:milestone-3:94% -->

From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/path-utils.test.ts test/edit-paths.test.ts test/search-paths.test.ts test/find-abort-before-spawn.test.ts test/grep-abort-before-spawn.test.ts` passed all 127 tests in 5 files, no skips. The real-link cases, alternate contents, original absence, unchecked and custom paths, call counts and abort checks passed. Scoped `git diff --check` passed. Evidence is host-local, not a native Windows run. No blockers.

### 2026-12-21T01:33:01Z — Stage 11 completed

<!-- implementationsubagent-confidence:d5e7c500-7431-4790-9295-e0472865e525:final:94% -->

Real CLI and local lookups stopped on the broken parent, and the alternate file remained unchanged until the parent link was valid. All 127 focused tests passed. The local callback captures the signal with `bind` to preserve its one-path argument. Only `packages/coding-agent/src/core/tools/{path-utils,find,ls,grep}.ts`, `packages/coding-agent/test/{path-utils,edit-paths}.test.ts` and this ledger changed for Stage 11. No scope deviations, remaining Stage 11 work or blockers. Minimum checkpoint: 92%. Parent owns wider checks and queue integration.

## Final integration and review

- The mutation queue now reserves lexical keys and resolves the nearest existing ancestor of a missing path. A local create through a symlinked directory, a queued fallback edit and a later write through the real directory shared the reservation. A pre-aborted edit rejected before queue key resolution, including on a loop. Kept the pre-write permission check. Replaced the Stage 11 `this` binding with explicit abort-signal arguments to local probes; adjusted spy expectations while preserving custom callbacks.
- Stale file selections cannot switch into command or attachment mode or cross path delimiters. Absolute file-search results are quoted. The follow-up review reproduced two remaining races: a pending single suggestion after kill/yank, and an already-rendered successful preview left on a failed edit. Added trigger-identity validation and cleared speculative previews on failure. Both have focused passing regressions.
- Interactive tmux smoke checks covered relative paths, literal `@types/global.d.ts` and safe `./!date` insertion. Final package runs: 696 coding-agent tests passed across 19 files, 1 Windows-only skip; 261 TUI tests passed across 3 files. Root `npm run check` and `git diff --check` passed. No native Windows, live VM or SSH run. No commit or release.
