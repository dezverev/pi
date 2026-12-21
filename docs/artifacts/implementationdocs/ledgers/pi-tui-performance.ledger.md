# TUI performance implementation ledger

Design (read-only): `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-tui-performance.md`

## Stage 1 — Streaming Markdown inline lex reuse

### 2026-12-21T01:47:46Z — Initial, in progress

<!-- implementationsubagent-confidence:be713022-0138-432a-83ea-623bd39364c6:initial:93% -->

Read the complete design, scoped source/tests and `f42e28a06d` diff. No previous ledger. The installed Marked lexer exposes the block pass, inline queue and state; the change is local to Markdown and observable via inline call counts and fresh-render comparisons. Context-sensitive block types and HTML state need guards in both parsing and reuse of rendered lines.

- Files changed: this ledger only.
- Remaining: adapt `packages/tui/src/components/markdown.ts`, add focused tests in `packages/tui/test/markdown.test.ts`, run `node --test test/markdown.test.ts test/markdown-large-links.test.ts` from `packages/tui`.
- Validation: not yet run. No deviations or blockers.

### 2026-12-21T01:52:28Z — Lexer adaptation, in progress

<!-- implementationsubagent-confidence:be713022-0138-432a-83ea-623bd39364c6:milestone-1:92% -->

`packages/tui/src/components/markdown.ts` now runs Marked's normalized whole block pass and reuses only matching inline arrays from the previous weakly held result. Block kind, queue destinations and sources are checked; references, HTML state and the final block constrain reuse. The display-math start scan stops at blank lines. Rendered lines also respect block kind and cross-block HTML state.

Adaptation from upstream: retain the new block structure rather than transplant entire blocks; unmatched queue work falls back to normal lexing. Installed API and cleanup paths inspected; executable verification still pending. Remaining: targeted tests and focused run. No scope deviations or blockers.

### 2026-12-21T01:54:01Z — Tests added, ready for focused validation

<!-- implementationsubagent-confidence:be713022-0138-432a-83ea-623bd39364c6:milestone-2:90% -->

Added inline-call, generation, garbage-collection, streamed-prefix and context-boundary checks in `packages/tui/test/markdown.test.ts`. Tests cover different chunk sizes and widths, reference links, HTML, LaTeX, CJK, image syntax, lists, tables, fences and line endings. An explicit final-quote case checks whether removing a trailing HTML comment masks a change in partial-fence cleanup. The focused run can distinguish cached lines from a fresh lex at that boundary. No deviations or blockers; test execution next.

### 2026-12-21T01:54:24Z — First focused run, correction pending

<!-- implementationsubagent-confidence:be713022-0138-432a-83ea-623bd39364c6:milestone-3:89% -->

From `packages/tui`, `node --test test/markdown.test.ts test/markdown-large-links.test.ts` passed 116/117, including work counts, weak release and large links. The anticipated quote/comment boundary exposed stale rendered lines: fence trimming runs before HTML removal, so the same quoted partial fence can cease to be last during cleanup while still appearing last at render time. The line cache compared only the post-cleanup next type. The failure is explained and local: distinguish pre-cleanup last-block status when reusing lines, keeping highlighting intact, then rerun both suites. No external blockers or scope changes.

### 2026-12-21T01:56:53Z — Correction applied, recheck pending

<!-- implementationsubagent-confidence:be713022-0138-432a-83ea-623bd39364c6:milestone-4:91% -->

`packages/tui/src/components/markdown.ts` now records which token was last before trimming and comment cleanup, and checks this status before reusing rendered lines without discarding highlighting. Queue bounds are explicit and an empty render clears the weak lex cache. Extended `packages/tui/test/markdown.test.ts` with empty-frame eviction, removed reference definitions, lazy list/quote continuation and both steady and varying widths. The cache condition now distinguishes the failing pair directly. Remaining: rerun the original focused command. No deviations or blockers.

### 2026-12-21T01:57:18Z — Focused validation passed

<!-- implementationsubagent-confidence:be713022-0138-432a-83ea-623bd39364c6:milestone-5:94% -->

Reran `node --test test/markdown.test.ts test/markdown-large-links.test.ts` from `packages/tui`: 117 passed, 0 failed, 0 skipped. The previous quote/comment failure passed in both directions. Call counts, generation and GC tests verified that unchanged blocks skip inline work and stale entries are not reused. Oversized-link tests passed unchanged.

### 2026-12-21T01:57:18Z — Stage 1 completed

The focused checks exercise the required reuse and correctness paths; equivalence coverage uses selected fixtures, not exhaustive inputs. Changed only `packages/tui/src/components/markdown.ts`, `packages/tui/test/markdown.test.ts` and this ledger. No scope deviations, remaining Stage 1 work or blockers. Integration checks and benchmarks remain with the parent by design.

<!-- implementationsubagent-confidence:be713022-0138-432a-83ea-623bd39364c6:final:94% -->

## Stage 2 — Shared editor visual layout and wrap cache

Design (read-only): `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-tui-performance.md`

### 2026-12-21T02:00:52Z — Initial, in progress

<!-- implementationsubagent-confidence:a7e64be5-3b76-4b22-900d-83858d6a7bbd:initial:94% -->

Read the complete design, existing ledger, target files and repository instructions. Inspected `771646c50f` and the fork's editor diff against its parent. The two wrapping paths and their consumers are local to the editor. The fork has a separate private-draft reset, history semantics and trigger checks that can remain intact. Cache identity, rendered rows and cursor coordinates provide deterministic regression checks without timing limits.

- Files changed: ledger only. Remaining: adapt `packages/tui/src/components/editor.ts`, add coverage in `packages/tui/test/editor.test.ts` and verify the fork-specific paths.
- Validation pending from `packages/tui`: `node --test test/editor.test.ts test/editor-history-keybindings.test.ts test/editor-path-boundaries.test.ts test/autocomplete.test.ts test/undo-stack.test.ts` (Node v26.7.0). No deviations or blockers.

### 2026-12-21T02:02:58Z — Layout adapted, in progress

<!-- implementationsubagent-confidence:a7e64be5-3b76-4b22-900d-83858d6a7bbd:milestone-1:94% -->

`packages/tui/src/components/editor.ts` now shares the latest visual rows and logical-line offsets across rendering, cursor/page movement, history boundaries and mouse clicks. Rebuilds retain only current text chunks and compare width and registered paste IDs. Reset and invalidate drop the cache. Adaptation: render directly from visible rows and reuse the paste ID snapshot for segmentation. Compared against `771646c50f`: the history, private reset, three `forgetExitedCompletion()` calls and stale suggestion/token guards remain in place. Remaining: add focused tests and run the five suites. No scope deviations or blockers.

### 2026-12-21T02:05:27Z — Regression coverage added, ready for focused validation

<!-- implementationsubagent-confidence:a7e64be5-3b76-4b22-900d-83858d6a7bbd:milestone-2:93% -->

`packages/tui/test/editor.test.ts` now checks distant-line segmentation and layout identity over 200 Up presses, current-generation chunk reuse after editing, undo and reordering, scrolled mouse/page geometry, resize, paste IDs, immediate release and an out-of-range completion cursor. The virtual trigger test exercises both ordinary and grapheme-snapped vertical exits. These deterministic checks cover the changed paths directly; execution of the supplied five-suite command is next. No deviations or blockers.

### 2026-12-21T02:06:01Z — Focused validation passed

<!-- implementationsubagent-confidence:a7e64be5-3b76-4b22-900d-83858d6a7bbd:milestone-3:96% -->

From `packages/tui`, ran `node --test test/editor.test.ts test/editor-history-keybindings.test.ts test/editor-path-boundaries.test.ts test/autocomplete.test.ts test/undo-stack.test.ts`: 273 passed across 25 suites, 0 failed, 0 skipped. All seven new cases passed. The 1,000-line test confirmed that navigation retained the same layout and stopped segmenting the distant first line. Reuse, eviction, changed geometry, submit/private reset, provider cursor handling and both vertical trigger exits passed alongside existing history, sticky, paste, stale-completion and undo cases. Reviewed the scoped diff; the boundary suite needed no changes.

### 2026-12-21T02:06:29Z — Stage 2 completed

Changed only `packages/tui/src/components/editor.ts`, `packages/tui/test/editor.test.ts` and this ledger. The focused run directly exercised layout sharing and invalidation, including private reset without a redraw; the fork comparison and passing boundary cases verify preservation of the separate zzpi behavior. No scope deviations, remaining Stage 2 work or blockers. Integration checks and benchmarks remain with the parent.

<!-- implementationsubagent-confidence:a7e64be5-3b76-4b22-900d-83858d6a7bbd:final:96% -->

## Stage 3 — Adaptive frame scheduling

Design (read-only): `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-tui-performance.md`

### 2026-12-21T02:09:13Z — Initial, in progress

<!-- implementationsubagent-confidence:b98ce00f-e05b-4323-b7f8-ddf9ccf7c241:initial:94% -->

Read the complete design, ledger, repository instructions, both source targets and `packages/tui/test/tui-render.test.ts`. Inspected `daedfce412`, `b7bb7ca905` and the fork's ScrollView/layout callbacks. Both render modes use the same scheduler. Scrollbar and scroll movement already notify a callback supplied by fullscreen layout, so scheduling can change without caching layout or changing the terminal paths. Node v26.7.0 supports controlled timers and method mocks for deterministic checks.

- Files changed: ledger only. Remaining: adapt `packages/tui/src/tui.ts` and `packages/tui/src/tui-alt-screen.ts`, then add focused coverage for both modes in `packages/tui/test/tui-render.test.ts`.
- Validation pending: `node --test test/tui-render.test.ts test/tui-alt-screen.test.ts test/sixel.test.ts` from `packages/tui`. No deviations or blockers.

### 2026-12-21T02:12:08Z — Scheduler and priority routing adapted, in progress

<!-- implementationsubagent-confidence:b98ce00f-e05b-4323-b7f8-ddf9ccf7c241:milestone-1:93% -->

`packages/tui/src/tui.ts` now measures content frames at a shared dispatch point, keeps five costs, and separates view priority from pending content. Requests are consumed before drawing, and a synchronous render or stop clears the queued timer and immediate request. `packages/tui/src/tui-alt-screen.ts` routes viewport changes, scrollbar callbacks, selection, flashes and search at interactive priority. Component mouse redraws still count as potential content changes. Reviewed the scoped diff: both layout passes still run normally and terminal handling is unchanged. Remaining: exercise timing, coalescing and lifecycle with controlled clocks, then run the supplied suites. No deviations or blockers.

### 2026-12-21T02:15:15Z — Scheduler tests added, ready for focused validation

<!-- implementationsubagent-confidence:b98ce00f-e05b-4323-b7f8-ddf9ccf7c241:milestone-2:92% -->

`packages/tui/test/tui-render.test.ts` now uses Node test timers and a controlled monotonic clock to model frame costs, checking immediately before and at each expected deadline. Cases cover both modes, five-sample turnover, outlier and clamps, mixed requests in either order, re-entrant scheduling, scroll/selection/scrollbar layout, search, input, force, renderNow and stop/restart. The fixture exercises actual renderers and input dispatch, without waiting for real frame durations. No deviations or blockers. Remaining: run the three supplied suites and inspect outcomes.

### 2026-12-21T02:15:52Z — First focused run, test correction pending

<!-- implementationsubagent-confidence:b98ce00f-e05b-4323-b7f8-ddf9ccf7c241:milestone-3:89% -->

Ran `node --test test/tui-render.test.ts test/tui-alt-screen.test.ts test/sixel.test.ts` from `packages/tui`: 123 passed, 1 failed. The new search test reached the expected 16 ms draw, but its plain-text regex read raw screen output. The captured row contains the expected placeholder with normal cursor styling between `F` and `ind in transcript`. This is a test assertion issue: strip terminal sequences for the text comparisons and rerun the same command, including the later navigation assertions. All other scheduler, fullscreen, image and Sixel cases passed. No scope deviations or external blockers.

### 2026-12-21T02:16:19Z — Search assertion adjusted, recheck pending

<!-- implementationsubagent-confidence:b98ce00f-e05b-4323-b7f8-ddf9ccf7c241:milestone-4:92% -->

`packages/tui/test/tui-render.test.ts` now compares the visible text of the search overlay via the existing `stripTerminalSequences` helper. The correction leaves the timing checks and application code intact. Reviewed the scoped test diff. Next: repeat the original three-suite run. No deviations or blockers.

### 2026-12-21T02:16:43Z — Focused validation passed

<!-- implementationsubagent-confidence:b98ce00f-e05b-4323-b7f8-ddf9ccf7c241:milestone-5:96% -->

Reran `node --test test/tui-render.test.ts test/tui-alt-screen.test.ts test/sixel.test.ts` from `packages/tui`: 124 tests passed across 12 suites, 0 failed, 0 skipped. All 11 new scheduler cases passed, including search open, immediate query, result navigation and close. The timing checks confirmed the clamped twice-median interval, mixed versus view-only sampling, live layout, queued work, immediate updates and cancellation across restart. Existing fullscreen interactions, regular rendering, Kitty and Sixel checks passed unchanged.

### 2026-12-21T02:16:43Z — Stage 3 completed

Changed only `packages/tui/src/tui.ts`, `packages/tui/src/tui-alt-screen.ts`, `packages/tui/test/tui-render.test.ts` and this ledger. Controlled tests exercise both renderers and negative scheduling paths directly, with existing terminal regression coverage. No layout caching, terminal protocol changes, scope deviations, remaining Stage 3 work or blockers. Parent owns integration checks and benchmarking.

<!-- implementationsubagent-confidence:b98ce00f-e05b-4323-b7f8-ddf9ccf7c241:final:96% -->

## Stage 4 — Safe message and selector decoration

Design (read-only): `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-tui-performance.md`

### 2026-12-21T02:19:13Z — Initial, in progress

<!-- implementationsubagent-confidence:4b5b172b-d027-47df-8220-259784a42db9:initial:94% -->

Read the complete design, prior ledger, repository instructions, three source targets and two message tests. Inspected the `b7bb7ca905` diff. All three writes to borrowed output are local. The message tests can supply stable sources to verify identity, marker order and cache eviction independently of Stage 5. The Radius suite covers provider behavior, so a direct selector check is also warranted.

- Files changed: this ledger only. Remaining: adapt `packages/coding-agent/src/modes/interactive/components/{assistant-message,user-message,radius-login-selector}.ts` and `packages/coding-agent/test/{assistant-message,user-message}.test.ts`, retaining `string[]` signatures.
- Validation pending from `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/assistant-message.test.ts test/user-message.test.ts test/radius.test.ts` and a focused check of animated output. No deviations or blockers.

### 2026-12-21T02:20:00Z — Decoration adapted, in progress

<!-- implementationsubagent-confidence:4b5b172b-d027-47df-8220-259784a42db9:milestone-1:94% -->

Reviewed the scoped source diff. `assistant-message.ts` and `user-message.ts` still call `super.render` on each draw, retain only the latest source and marked copy, and drop both on empty output or tool-call bypass. The original order of writes preserves the one-line marker order. `radius-login-selector.ts` now copies only when replacing a selected line; the timer and shimmer computation are unchanged. No TUI changes. Next: add controlled-source regression tests and execute focused validation. No deviations or blockers.

### 2026-12-21T02:21:28Z — Regression coverage added, ready for focused validation

<!-- implementationsubagent-confidence:4b5b172b-d027-47df-8220-259784a42db9:milestone-2:93% -->

`packages/coding-agent/test/{assistant-message,user-message}.test.ts` now supply shared Container rows, including frozen single rows, to check exact OSC 133 order, stable copy identity, changed input, empty-frame eviction and tool-call transitions. Existing tests also exercise real rendering and updates. Prepared an isolated temporary selector test using frozen rows from the actual base selector and controlled animation time, since `test/radius.test.ts` does not render the menu. Next: run both focused checks. No deviations or blockers.

### 2026-12-21T02:21:55Z — Focused validation passed

<!-- implementationsubagent-confidence:4b5b172b-d027-47df-8220-259784a42db9:milestone-3:96% -->

From `packages/coding-agent`, ran `node ../../node_modules/vitest/dist/cli.js --run test/assistant-message.test.ts test/user-message.test.ts test/radius.test.ts`: 28/28 tests passed across all three files. The isolated Vitest selector check also passed (1/1): the selected row changed color over time, retained its text, and left the frozen source and other rows untouched. Moving selection returned the unmodified base rows and stopped animation redraws. Confirmed temporary files were removed.

### 2026-12-21T02:21:55Z — Stage 4 completed

Changed only `packages/coding-agent/src/modes/interactive/components/{assistant-message,user-message,radius-login-selector}.ts`, `packages/coding-agent/test/{assistant-message,user-message}.test.ts` and this ledger. Direct checks verified shared and changed sources, both bypass paths, real message updates and animation without a shared-output TUI implementation. No deviations, remaining Stage 4 work or blockers. Stage 5 and integration checks remain separate as designed.

<!-- implementationsubagent-confidence:4b5b172b-d027-47df-8220-259784a42db9:final:96% -->

## Stage 5 — Reuse unchanged child output

Design (read-only): `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-tui-performance.md`

### 2026-12-21T02:25:24Z — Initial, in progress

<!-- implementationsubagent-confidence:98cf54ef-745f-45d1-9890-f7aa3f43f2f3:initial:93% -->

Read the complete design, prior ledger, repository instructions, source targets and mouse tests. Inspected `b7bb7ca905`, `cd45ff1aa1` and the reference container tests. The joining and event paths are local to Container and Box. A prior joined snapshot and independently saved heights can handle mutable extension arrays without rebuilding unchanged output. Render calls, array identity, row reads, mouse coordinates and focus are directly testable.

- Files changed: ledger only. Remaining: adapt `packages/tui/src/tui.ts` (Component and Container only), `packages/tui/src/components/{box,spacer}.ts` and add `packages/tui/test/container.test.ts`. Preserve Stage 3 scheduling and `string[]` signatures.
- Validation pending from `packages/tui`: `node --test test/container.test.ts test/mouse-components.test.ts test/layout.test.ts test/tui-render.test.ts test/tui-alt-screen.test.ts test/sixel.test.ts` (Node v26.7.0). No deviations or blockers.

### 2026-12-21T02:31:11Z — Source adaptation, in progress

<!-- implementationsubagent-confidence:98cf54ef-745f-45d1-9890-f7aa3f43f2f3:milestone-1:92% -->

`packages/tui/src/tui.ts` now documents borrowed rows and shares joining and mouse dispatch with `packages/tui/src/components/box.ts`. The layout saves drawn heights separately, reuses parts storage, and compares potentially mutable output to the joined rows. Only known render functions are weakly registered for identity comparisons; there is no global array cache. Box preserves padding and background sampling. `packages/tui/src/components/spacer.ts` reuses the prior row count's array. Overrides do not get the trusted shortcut for mutable output. Reviewed the source diff; no scheduling changes. Remaining: tests including mutable output and subclass behavior, then the six-suite command. No scope deviations or blockers.

### 2026-12-21T02:34:05Z — Regression tests added, ready for focused validation

<!-- implementationsubagent-confidence:98cf54ef-745f-45d1-9890-f7aa3f43f2f3:milestone-2:92% -->

Added `packages/tui/test/container.test.ts` with nested identity, render order and counts, equal replacement array reads, mutable content and heights, child changes, large joins, in-place overrides, spacer counts, Box padding/background and mouse/focus checks. The identity-read test uses a known stable built-in rather than assuming that arbitrary extension arrays are immutable. Remaining: execute the supplied focused command and review the results. No scope deviations or blockers.

### 2026-12-21T02:35:02Z — First focused validation passed, mutable-output review

<!-- implementationsubagent-confidence:98cf54ef-745f-45d1-9890-f7aa3f43f2f3:milestone-3:91% -->

From `packages/tui`, ran `node --test test/container.test.ts test/mouse-components.test.ts test/layout.test.ts test/tui-render.test.ts test/tui-alt-screen.test.ts test/sixel.test.ts`: 162 passed across 16 suites, 0 failed or skipped. All 12 new cases passed. Source review identified two related edge cases to cover before completion: a mutable child buffer used in two positions can be overwritten before the deferred join, and replacing parts on a changed frame before a later render throws can leave an incorrect identity candidate. Both relate to the same last-frame snapshot. Next: preserve the verified current prefix and capture changes as rendered, add checks for both cases and rerun the same suites. No scope deviations or external blockers.

### 2026-12-21T02:38:09Z — Mutable buffer and interrupted-render safeguards, recheck pending

<!-- implementationsubagent-confidence:98cf54ef-745f-45d1-9890-f7aa3f43f2f3:milestone-4:93% -->

`packages/tui/src/tui.ts` now starts a new layout at the first mismatch. It uses only prefix rows confirmed equal this frame and copies subsequent parts as each child renders, before another invocation can overwrite them. The unchanged path still allocates no layout records. Box publishes geometry after padding succeeds. Extended `packages/tui/test/container.test.ts` for shared scratch buffers, recovery after a throwing child, append-only overrides, and mouse widths before and after a draw. This differs from upstream's deferred join to preserve mutable extension output. Remaining: rerun the exact focused command. No scope deviations or blockers.

### 2026-12-21T02:38:46Z — Focused validation passed

<!-- implementationsubagent-confidence:98cf54ef-745f-45d1-9890-f7aa3f43f2f3:milestone-5:94% -->

Reran `node --test test/container.test.ts test/mouse-components.test.ts test/layout.test.ts test/tui-render.test.ts test/tui-alt-screen.test.ts test/sixel.test.ts` from `packages/tui`: 165 passed across 16 suites, 0 failed, 0 skipped. All 15 new cases passed, including the scratch buffer and interrupted render, the 200,000-line join, built-in identity read counts, nested edits and mouse/focus geometry. Reviewed the final reuse branch: unchanged frames return before allocating a replacement layout or appending rows. Existing mouse, layout, regular and alternate renderer, scheduler and image cases passed unchanged.

### 2026-12-21T02:38:46Z — Stage 5 completed

Changed only `packages/tui/src/tui.ts`, `packages/tui/src/components/{box,spacer}.ts`, `packages/tui/test/container.test.ts` and this ledger. The focused execution and source review verify behavior and the unchanged-frame path; no allocation profiler or benchmark was run in this piece. No scope deviations, remaining Stage 5 work or blockers. Integration checks, benchmarks and the separate coding-agent tool cache remain with the parent or subsequent stage as designed.

<!-- implementationsubagent-confidence:98cf54ef-745f-45d1-9890-f7aa3f43f2f3:final:94% -->

## Stage 6 — Reuse self-rendered tool rows

Design (read-only): `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/pi-tui-performance.md`

### 2026-12-21T02:41:25Z — Initial, in progress

<!-- implementationsubagent-confidence:c5e9a291-4a8c-46d8-87c4-edb1fb7b56c5:initial:94% -->

Read the complete design, prior ledger, repository instructions and both target files. Inspected `cd45ff1aa1`, the joined Container output and the package Vitest aliases to workspace sources. The self shell has a local framing step after the live child draw. Its source identity, large result loop and bypass paths can be checked without changing the renderer lifecycle, mouse routing or image handling.

- Files changed: ledger only. Remaining: adapt `packages/coding-agent/src/modes/interactive/components/tool-execution.ts`, add regression coverage in `packages/coding-agent/test/tool-execution-component.test.ts` and run focused validation.
- Validation pending from `packages/coding-agent`: `node ../../node_modules/vitest/dist/cli.js --run test/tool-execution-component.test.ts test/task-browser.test.ts test/subagent-visual-result.test.ts` (Node v26.7.0). No deviations or blockers.

### 2026-12-21T02:41:55Z — Self-render cache adapted, in progress

<!-- implementationsubagent-confidence:c5e9a291-4a8c-46d8-87c4-edb1fb7b56c5:milestone-1:94% -->

Reviewed the source diff in `packages/coding-agent/src/modes/interactive/components/tool-execution.ts`. The self shell now keeps only the latest joined source and framed output. It updates child rendering and height before checking identity, replaces changed output and drops the entry on hidden, empty or image draws. The existing loop still copies large tool results without spread. Pending arguments, invalidation, mouse dispatch and image construction are unchanged. Remaining: targeted regression tests and the three-suite run. No deviations or blockers.

### 2026-12-21T02:44:04Z — Regression coverage added, ready for focused validation

<!-- implementationsubagent-confidence:c5e9a291-4a8c-46d8-87c4-edb1fb7b56c5:milestone-2:93% -->

`packages/coding-agent/test/tool-execution-component.test.ts` now exercises real Container joins, child render counts, in-place text and height changes, mouse coordinates on a reused frame, resizing and identity for a 200,000-line result. A controlled joined source and hidden flag isolate eviction across empty, hidden and real Kitty image draws, including the image-only path. Tests import the source tool component directly and require the workspace Container behavior. Next: execute all three requested suites from the package root. No deviations or blockers.

### 2026-12-21T02:44:23Z — Focused validation passed

<!-- implementationsubagent-confidence:c5e9a291-4a8c-46d8-87c4-edb1fb7b56c5:milestone-3:96% -->

From `packages/coding-agent`, ran `node ../../node_modules/vitest/dist/cli.js --run test/tool-execution-component.test.ts test/task-browser.test.ts test/subagent-visual-result.test.ts`: 92/92 tests passed across all three files. The new checks confirmed stable output identity, live child updates, resizing, mouse dispatch, cache eviction and image bypass. The 200,000-row result retained its order and identity. Existing streaming, async edit, image conversion, task and subagent tests passed. Confirmed direct `../src` imports and the active `vitest.base.ts` alias to `packages/tui/src/index.ts`; reviewed the final scoped diff.

### 2026-12-21T02:44:23Z — Stage 6 completed

Changed only `packages/coding-agent/src/modes/interactive/components/tool-execution.ts`, `packages/coding-agent/test/tool-execution-component.test.ts` and this ledger. Focused source execution verified all required cases, using controlled inputs for the hidden state and repeat-source transitions. No deviations, remaining Stage 6 work or blockers. Integration checks and benchmarks remain with the parent as designed.

<!-- implementationsubagent-confidence:c5e9a291-4a8c-46d8-87c4-edb1fb7b56c5:final:96% -->

## Parent integration and measurements

Kept live child-count and mouse geometry updates during rendering, protected display-math lookahead and paragraph-text cache identity, and bulk-copied the last stable large child to avoid a tail-streaming regression. Review regressions covered identical raw Markdown with different merged text. Compared 514 streaming frames across eight documents with Batch 3 and fresh renders. Regular and fullscreen tmux checks exercised editing, cursor movement, resizing, clear and completion. Focused tests: 682 TUI and 234 coding-agent passed (916 total), including task/subagent and image behavior. `npm run check` and `git diff --check` passed.

Node v26.7.0 medians of five alternating runs against `a91914f5a4`, same dependencies and host. Times in ms except allocations.

| Workload | Baseline | Batch 4 |
|---|---:|---:|
| Markdown streaming, 50,440 characters | 3.544 | 0.504 |
| Editor cursor up + render, 1,000 lines | 58.658 | 0.092 |
| Editor typing + render, 1,000 lines | 14.867 | 0.142 |
| Nested steady, 2,500 messages | 0.286 | 0.147 |
| Nested streaming | 0.338 | 0.172 |
| Fullscreen steady | 0.284 | 0.135 |
| Fullscreen scroll | 0.281 | 0.141 |
| Fullscreen short-tail streaming | 0.317 | 0.322 |
| Fullscreen resize | 54.922 | 55.485 |
| Static frame allocation (KiB) | 48.4 | 18.9 |
| Editor frame allocation (KiB) | 41.2 | 27.6 |

Short-tail streaming and resize were slightly slower. No commit or release.
