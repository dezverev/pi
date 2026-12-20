# Native zz-coop implementation ledger

## Piece 1 — pure bounded host state

- Design document: `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/native-zz-coop.md`
- Current status: completed
- Scope: implement only `packages/coding-agent/src/extensions/zz-coop/state.ts` and `packages/coding-agent/test/zz-coop-state.test.ts`; no transport, UI, or registration.

### 2026-12-19T23:54:22Z — initial checkpoint

<!-- implementationsubagent-confidence:a8c93972-5870-46e4-9d0a-bf0b7c40d504:initial:94% -->

- Confidence rationale: the complete design and reference state/tests were read; the target files are absent, scope is independently vettable, and the supplied Vitest/Biome commands provide a credible focused validation path. Repository TypeScript and Vitest conventions are clear.
- Files changed: none before this checkpoint; ledger created.
- Validation/outcomes: complete reference review completed; implementation checks not yet run.
- Deviations: none.
- Remaining work: port state API and reference-derived tests to repository conventions, run focused validation, and address only in-scope failures.
- Blockers: none.

### 2026-12-19T23:55:51Z — milestone 1: state and focused tests implemented

<!-- implementationsubagent-confidence:a8c93972-5870-46e4-9d0a-bf0b7c40d504:milestone-1:92% -->

- Confidence rationale: the reference public state API is ported without transport/UI/registration dependencies, and the six reference state scenarios are represented in Vitest. Focused execution has not yet verified TypeScript/Biome behavior, so the score remains below final certainty.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/state.ts` and `packages/coding-agent/test/zz-coop-state.test.ts`.
- Validation/outcomes: implementation review completed; supplied checks pending.
- Deviations: no protocol/state behavior changes; TypeScript syntax and Vitest assertions adapted to repository conventions.
- Remaining work: run the exact focused Vitest and Biome validation commands, resolve in-scope failures, then record final evidence.
- Blockers: none.

### 2026-12-19T23:56:08Z — milestone 2: first focused-check results

<!-- implementationsubagent-confidence:a8c93972-5870-46e4-9d0a-bf0b7c40d504:milestone-2:88% -->

- Confidence rationale: Biome reached both files and reported only deterministic formatter deltas. The Vitest command was launched from the repository root instead of `packages/coding-agent`, so its relative module path resolved incorrectly; no product/test failure occurred. Both corrections are bounded and directly recheckable.
- Files changed: none since milestone 1.
- Validation/outcomes: Biome failed on two formatting regions; Vitest could not start because of the incorrect working directory and missing `/Users/dz/node_modules/vitest` path.
- Deviations: none.
- Remaining work: apply the exact formatter deltas and rerun Biome plus Vitest from the required directory.
- Blockers: none.

### 2026-12-19T23:56:42Z — final checkpoint

<!-- implementationsubagent-confidence:a8c93972-5870-46e4-9d0a-bf0b7c40d504:final:97% -->

- Confidence rationale: all six focused state tests pass, including capacity, stale heartbeat, credential revocation, ownership, serialized claiming, transition retries, boundary validation, and copy isolation; Biome passes both approved implementation files with no fixes.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/state.ts` and `packages/coding-agent/test/zz-coop-state.test.ts`; added the derived progress ledger.
- Validation/outcomes: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/zz-coop-state.test.ts` passed 1 file/6 tests. `node_modules/.bin/biome check packages/coding-agent/src/extensions/zz-coop/state.ts packages/coding-agent/test/zz-coop-state.test.ts` passed 2 files with no fixes.
- Deviations: none to state or wire behavior; only repository-style tabs, `.ts` imports, and Vitest assertions.
- Remaining work: none for assigned piece 1; transport, UI, registration, and integration remain separate implementation pieces.
- Blockers: none.

## Piece 2 — bounded HTTPS host/client transport and dashboard

- Design document: `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/native-zz-coop.md`
- Current status: completed
- Scope: implement only `packages/coding-agent/src/extensions/zz-coop/transport.ts` and `packages/coding-agent/test/zz-coop-transport.test.ts`; no UI, controller, registration, dependency, or configuration changes.

### 2026-12-19T23:58:37Z — initial checkpoint

<!-- implementationsubagent-confidence:700804b7-7e16-4136-8bf9-c54d52c94b40:initial:90% -->

- Confidence rationale: the complete design, accepted state implementation, reference transport, and all reference transport tests were read; the piece is independently bounded and the supplied real-socket Vitest/Biome commands provide a credible focused validation path. The transport requires strict abort/truncation handling beyond static typing, so execution remains necessary.
- Files changed: none before this checkpoint; this ledger section was appended.
- Validation/outcomes: complete reference and repository-style review completed; implementation and focused checks pending.
- Deviations: none planned; protocol behavior will be preserved while adapting to tabs, top-level-only imports, and Vitest.
- Remaining work: port the transport and reference-derived real-socket tests, add focused abort/partial/certificate coverage, run both exact checks, and address only in-scope failures.
- Blockers: none.

### 2026-12-20T00:03:25Z — milestone 1: transport and real-socket tests implemented

<!-- implementationsubagent-confidence:700804b7-7e16-4136-8bf9-c54d52c94b40:milestone-1:88% -->

- Confidence rationale: the reference protocol, bounded request/response handling, scoped credentials, leaf pinning, dashboard, and teardown were ported, with real loopback coverage for every required lifecycle plus abort, truncation, identity mismatch, and port reuse. Type and socket behavior are not yet executable-verified, including subtle Node HTTPS event ordering.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/transport.ts` and `packages/coding-agent/test/zz-coop-transport.test.ts`.
- Validation/outcomes: implementation and test review completed; the supplied Vitest and Biome commands have not yet run.
- Deviations: no protocol changes; `node:net` socket typing is top-level, and tests use Vitest plus controlled loopback HTTPS servers for paths the reference suite did not directly exercise.
- Remaining work: run the exact focused commands, classify any failures, make only in-scope corrections, and re-run.
- Blockers: none.

### 2026-12-20T00:04:48Z — milestone 2: first focused-check results and bounded corrections

<!-- implementationsubagent-confidence:700804b7-7e16-4136-8bf9-c54d52c94b40:milestone-2:86% -->

- Confidence rationale: eight real-socket tests passed. Two bounded issues remained: a reset during a truncated response surfaced as a raw `ECONNRESET` rather than a controlled 502, and OpenSSL replaced the caller's abort reason with a generic abort error. Both paths now have localized normalization/cleanup fixes; deterministic Biome formatting and import issues remain before recheck.
- Files changed: corrected `transport.ts` client error normalization and abort-reason preservation; tightened controlled-server types/test error handling in `zz-coop-transport.test.ts`.
- Validation/outcomes: focused Vitest ran 10 tests with 8 passing and 2 failing as described; Biome reported formatting/import-order deltas only, not a protocol lint error.
- Deviations: response resets are normalized to `CoopError(502, ...)` to make truncation deterministic while preserving other connection and certificate errors.
- Remaining work: apply the exact Biome formatting/import fixes, rerun both supplied commands, and investigate only persistent in-scope failures.
- Blockers: none.

### 2026-12-20T00:05:57Z — milestone 3: focused checks pass and abort teardown review

<!-- implementationsubagent-confidence:700804b7-7e16-4136-8bf9-c54d52c94b40:milestone-3:90% -->

- Confidence rationale: all ten focused tests and Biome now pass. Final source review found one worthwhile teardown hardening gap not exposed by the first startup-abort test: always invoke server close during a pre-listen abort instead of returning when `listening` is false, and directly verify abort after a host has returned closes an open socket and releases the port.
- Files changed: none since the last milestone; this checkpoint records the review decision before the final narrow hardening edits.
- Validation/outcomes: exact Vitest command passed 1 file/10 tests; exact Biome command passed 2 files with no fixes.
- Deviations: none planned beyond the narrow abort teardown hardening inside the approved transport/test files.
- Remaining work: apply and revalidate the two abort teardown adjustments, then record final evidence.
- Blockers: none.

### 2026-12-20T00:07:00Z — milestone 4: targeted TypeScript check found type-level gaps

<!-- implementationsubagent-confidence:700804b7-7e16-4136-8bf9-c54d52c94b40:milestone-4:87% -->

- Confidence rationale: the post-hardening real-socket and Biome checks still pass. A targeted package `tsc --noEmit` check found three implementation typing gaps that runtime tests cannot expose: HTTPS `connection` is typed as `Duplex`, and this Node type version does not expose `signal` on `tls.connect` options. The fixes are bounded to top-level stream typing and an explicit abort listener that still destroys the discovery socket.
- Files changed: none since milestone 3; this checkpoint records the static-check result before correction.
- Validation/outcomes: exact Vitest passed 10/10 and exact Biome passed; targeted TypeScript failed only at `transport.ts` connection socket types and the TLS `signal` option (lines 399, 400, 502).
- Deviations: no runtime protocol change; cancellation remains signal-driven through an explicit listener instead of the unsupported typed option.
- Remaining work: correct those type gaps, re-run TypeScript plus both exact supplied checks, and finalize.
- Blockers: none.

### 2026-12-20T00:07:48Z — final checkpoint

<!-- implementationsubagent-confidence:700804b7-7e16-4136-8bf9-c54d52c94b40:final:97% -->

- Confidence rationale: all required lifecycle and negative paths are directly covered by real loopback HTTPS sockets, including join/poll/claim/reject/result/leave, isolation, reports, dashboard authentication/escaping, leaf pinning, maximum payloads, cancellation, truncated requests/responses, invalid identity, open-socket shutdown, repeated close, and listener reuse after abort. Final focused tests, Biome, and package source TypeScript all pass.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/transport.ts` and `packages/coding-agent/test/zz-coop-transport.test.ts`; updated this derived ledger only.
- Validation/outcomes: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/zz-coop-transport.test.ts` passed 1 file/10 tests. `node_modules/.bin/biome check packages/coding-agent/src/extensions/zz-coop/transport.ts packages/coding-agent/test/zz-coop-transport.test.ts` passed 2 files. `node_modules/.bin/tsc --noEmit -p packages/coding-agent/tsconfig.build.json` passed with no output.
- Deviations: protocol behavior matches the reference; truncated reset errors are normalized to controlled 502 errors, and TLS discovery uses an explicit abort listener because the installed Node TLS typings do not support a `signal` option. No inline imports, new dependencies, Git operations, UI, or controller wiring were added.
- Remaining work: none for assigned piece 2; overlay, controller/worker integration, registration, and wider packaging remain separate pieces.
- Blockers: none.

## Piece 3 — native passive right-side status overlay

- Design document: `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/native-zz-coop.md`
- Current status: in progress
- Assigned run scope: implement only the native overlay lifecycle/rendering and narrowly suppress extension prompt state for statically non-capturing overlays; no controller, registration, transport, dependency, index, or network changes.

### 2026-12-20T00:10:00Z — initial checkpoint

<!-- implementationsubagent-confidence:bd0c111c-b380-447e-ad52-3ad1c1ffb3ff:initial:85% -->

- Confidence rationale: the complete design and cumulative ledger are read, the piece is independently bounded, and the supplied Vitest and package TypeScript commands provide a credible focused validation path. The native custom UI lifecycle and runner prompt-event paths require source tracing and execution before confidence can rise because pending creation, re-entry, and replacement disposal have timing-sensitive negative paths.
- Files changed: none before this checkpoint; this run's ledger section was appended without altering prior history.
- Validation/outcomes: complete design and ledger review; implementation checks pending.
- Deviations: none planned.
- Remaining work: inspect the approved reference and native UI/runner paths, implement overlay plus lifecycle/rendering tests and the narrow prompt bypass, run exact focused validation, and update this ledger.
- Blockers: none.

### 2026-12-20T00:12:00Z — milestone 1: native lifecycle and prompt-bypass paths traced

<!-- implementationsubagent-confidence:bd0c111c-b380-447e-ad52-3ad1c1ffb3ff:milestone-1:87% -->

- Confidence rationale: source tracing established that `ctx.ui.custom` defers overlay installation through a promise, `InteractiveMode` removes the runtime map entry before external component disposal, and the TUI supports static `nonCapturing`, anchor/visibility, and width clamping. A generation token can therefore cancel pending factories, complete the matching `done`, and prevent stale rejection/disposal cleanup from affecting a replacement. Execution is still needed for timer and fake-UI lifecycle timing.
- Files changed: none since initial checkpoint; ledger progressed only.
- Validation/outcomes: complete approved-file and native API review, including the reference rows, runtime reset/dispose behavior, overlay option resolution, and runner prompt wrapping.
- Deviations: none; implementation will be native `ctx.ui.custom` rather than the reference tiler, as required by the design.
- Remaining work: add `overlay.ts` and focused tests, add the runner's static-passive bypass, then run exact Vitest and TypeScript checks.
- Blockers: none.

### 2026-12-20T00:14:00Z — milestone 2: overlay, prompt bypass, and focused tests implemented

<!-- implementationsubagent-confidence:bd0c111c-b380-447e-ad52-3ad1c1ffb3ff:milestone-2:85% -->

- Confidence rationale: the native component and static non-capturing options now preserve the required rows and fit logic; generation-scoped lifecycle state handles pending factories, stale settlement, disposal, and timers. Focused tests cover the key positive and replacement races plus runner prompt events. Confidence remains at the initial baseline until Vitest and TypeScript expose any type or fake-UI timing defects.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/overlay.ts` and `packages/coding-agent/test/zz-coop-overlay.test.ts`; narrowly updated `packages/coding-agent/src/core/extensions/runner.ts`; appended ledger progress only.
- Validation/outcomes: implementation and test review complete; exact focused validation pending.
- Deviations: no controller, index, registration, transport, network, dependency, or configuration changes; the overlay is independent and uses a native static passive custom overlay.
- Remaining work: run the exact focused Vitest command and package TypeScript build check, correct only bounded in-scope failures, and re-run.
- Blockers: none.

### 2026-12-20T00:15:35Z — milestone 3: focused validation and TypeScript correction

<!-- implementationsubagent-confidence:bd0c111c-b380-447e-ad52-3ad1c1ffb3ff:milestone-3:90% -->

- Confidence rationale: all ten focused fake-UI tests passed on the first run, directly covering rendering, width fitting, prompt suppression, rapid toggle, deferred creation, external disposal, rejection, replacement, and timer cleanup. TypeScript initially rejected constructor parameter properties under `erasableSyntaxOnly`; the localized fields-only rewrite is a style-compatible fix, after which both focused commands passed.
- Files changed: rewrote the `CoopOverlayComponent` constructor in `packages/coding-agent/src/extensions/zz-coop/overlay.ts` without parameter properties; all other in-scope files remained unchanged.
- Validation/outcomes: exact focused Vitest passed 1 file/10 tests. `node_modules/.bin/tsc --noEmit -p packages/coding-agent/tsconfig.build.json` passed with no output after the correction; Vitest still passed 10/10 on re-run.
- Deviations: none to behavior or protocol; only TypeScript syntax adaptation required by the package compiler setting.
- Remaining work: record the completed final checkpoint and return the scoped report.
- Blockers: none.

### 2026-12-20T00:15:42Z — final checkpoint

<!-- implementationsubagent-confidence:bd0c111c-b380-447e-ad52-3ad1c1ffb3ff:final:94% -->

- Confidence rationale: the exact focused suite and package TypeScript check pass. Executable tests directly verify native static-passive options, prompt-event suppression and preservation for non-passive cases, host/worker status rows including three reply timestamps, width bounds, pending creation, rapid toggle, external dispose, shutdown rejection, failed setup, stale replacement races, completion calls, and timer release. The remaining minor evidence gap is no physical terminal smoke session, which is outside this focused piece.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/overlay.ts` and `packages/coding-agent/test/zz-coop-overlay.test.ts`; updated `packages/coding-agent/src/core/extensions/runner.ts`; appended this run's derived ledger history only.
- Validation/outcomes: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/zz-coop-overlay.test.ts` passed 1 file/10 tests. `node_modules/.bin/tsc --noEmit -p packages/coding-agent/tsconfig.build.json` passed with no output.
- Deviations: no index/registration/network/dependency/controller changes; `interactive-mode.ts` required no modification because its existing map-first disposal and static `nonCapturing` support already provide the needed native lifecycle behavior.
- Remaining work: none for assigned piece 3; controller integration, stop wiring, registration, and wider packaging remain separate pieces.
- Blockers: none.

## Piece 4 — awaited idle custom turn submission and scoped cancellation

- Design document: `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/native-zz-coop.md`
- Current status: completed
- Scope: implement only the command-context `tryRunIdleMessage` admission/await/cancellation plumbing, the interactive compaction-queue predicate, focused faux-provider tests, and a straightforward command-context documentation update if an existing in-repo location is evident; no transport, overlay, controller, registration, or dependency/config changes.

### 2026-12-20T00:20:00Z — initial checkpoint

<!-- implementationsubagent-confidence:3a090cce-8f34-4db3-b2a3-c5095bd45918:initial:85% -->

- Confidence rationale: the complete design and cumulative ledger are read, the assigned piece is independently bounded to the session/extension command path, and the supplied focused Vitest plus package TypeScript commands provide a credible validation path. The cancellation race between settled emission, session-level abort, and later turns is timing-sensitive and requires direct source tracing and tests before confidence can rise.
- Files changed: none before this checkpoint; this run's section was appended without altering prior history.
- Validation/outcomes: complete design and ledger review completed; source tracing and focused checks pending.
- Deviations: none planned; normal `sendMessage` behavior and extension-context abort UI plumbing will remain unchanged.
- Remaining work: trace session admission/settlement/abort races and extension runtime binding, implement the narrow API and interactive guard, add focused faux-provider coverage, run the exact supplied checks, and document the method if straightforward.
- Blockers: none.

### 2026-12-20T00:28:00Z — milestone 1: admission, runtime binding, and cancellation race traced

<!-- implementationsubagent-confidence:3a090cce-8f34-4db3-b2a3-c5095bd45918:milestone-1:87% -->

- Confidence rationale: source tracing identified a credible narrow path: a session method performs all admission guards and marks `_startRun` active before its first await; the runner/runtime exposes only the command-context method; an optional interactive predicate observes its private compaction queue; and a settlement callback removes the abort listener before `_emitAgentSettled`. Early `_prepareRun` failure still reaches the caller through rejection and leaves the session active state cleared. Focused race tests remain necessary.
- Files changed: none since the initial checkpoint; ledger progressed only.
- Validation/outcomes: exact ownership and settlement/deferred-action paths reviewed in `agent-session.ts`, runner command-context construction/binding, types, interactive queue storage, and existing queue tests. Execution pending.
- Deviations: the implementation will add one runner runtime action and internal pre-settlement callback rather than reuse the UI-restoring extension abort path or alter normal `sendMessage` behavior.
- Remaining work: implement the guarded session method and runner binding/types, wire the optional interactive queue predicate, add the focused test file and method documentation, then execute the supplied validation commands.
- Blockers: none.

### 2026-12-20T00:39:00Z — milestone 2: guarded API, runtime binding, predicate, tests, and docs implemented

<!-- implementationsubagent-confidence:3a090cce-8f34-4db3-b2a3-c5095bd45918:milestone-2:85% -->

- Confidence rationale: the implementation now has synchronous admission guarding all identified session, agent, pending-input, manual, goal/review, settlement, and frontend-predicate states; `_startRun` receives an internal pre-settlement cleanup callback; command contexts expose the awaited runtime action with stale-runner checks; and focused tests cover positive admission, busy/preflight/predicate failure, cancellation, deferred-settlement replacement, and stale contexts. Execution is still required for race and type behavior, so confidence remains at the credible-path baseline.
- Files changed: updated `agent-session.ts`, extension `types.ts` and `runner.ts`, extension runtime loader, `interactive-mode.ts`, the extension runner test fixture, and `docs/extensions.md`; added `test/suite/agent-session-idle-message.test.ts`.
- Validation/outcomes: implementation and test code review complete; exact focused Vitest and TypeScript checks pending.
- Deviations: no transport, overlay, controller, registration, dependency/config, or RPC changes; the command API is in-process through the existing runtime, and the extension abort handler is untouched.
- Remaining work: run the exact focused Vitest command, address only in-scope failures, run package TypeScript, and revalidate final evidence.
- Blockers: none.

### 2026-12-20T00:45:00Z — milestone 3: first focused run exposed preflight and wrapper gaps

<!-- implementationsubagent-confidence:3a090cce-8f34-4db3-b2a3-c5095bd45918:milestone-3:82% -->

- Confidence rationale: 23 of 26 focused tests passed, including synchronous exclusion, busy non-mutation, frontend and next-turn guards, pre-abort rejection, and the newer-turn cancellation race. Three bounded issues remain: custom turns need an owned model/auth preflight instead of relying only on `before_agent_start` events (which intentionally swallow handler errors), the runner wrapper must convert stale synchronous guards to a rejected Promise, and one cancellation recovery test incorrectly expected a response already consumed during abort settlement. The path to each correction is directly in scope and recheckable.
- Files changed: none since milestone 2; this checkpoint records the test outcomes before correction.
- Validation/outcomes: exact focused Vitest command passed the existing queue suite and 10/13 idle-message tests; failures were the preflight fixture, abort recovery fixture, and stale-context rejection shape described above.
- Deviations: no product behavior deviation was found in queue preservation or settled-run ownership; the owned preflight will be implemented only for `tryRunIdleMessage`, leaving `pi.sendMessage()` unchanged.
- Remaining work: add a custom-run preflight callback shared with prompt model/auth validation, make the runner command wrapper async-reject stale contexts, correct the abort test's fresh response, rerun focused Vitest, then run TypeScript.
- Blockers: none.

### 2026-12-20T00:53:00Z — milestone 4: bounded failures corrected and explicit queue-preflight coverage added

<!-- implementationsubagent-confidence:3a090cce-8f34-4db3-b2a3-c5095bd45918:milestone-4:90% -->

- Confidence rationale: the corrected design now reserves `_startRun` before owned model/auth preflight, shares prompt validation without changing ordinary custom-message behavior, converts stale-context guards to Promise rejection, and handles a second abort check immediately before start. The original 26 focused tests already passed after the first corrections, and a direct in-flight queue-input test was added to verify the explicitly required guard. Final reruns remain before maximum confidence.
- Files changed: corrected `agent-session.ts` preflight timing and validation reuse, made `runner.ts`' command method async, adjusted `agent-session-idle-message.test.ts` fixtures and added queue-in-flight coverage, and corrected one documentation sentence.
- Validation/outcomes: exact focused Vitest passed 2 files/26 tests after the first bounded corrections; package TypeScript also passed. The new queue-in-flight test and pre-start recheck are not yet rerun.
- Deviations: normal `sendMessage` and other custom submissions still do not use the new owned preflight; only `tryRunIdleMessage` passes the callback into `_startRun`.
- Remaining work: rerun the exact focused Vitest and package TypeScript commands after the final narrow additions, inspect the final source ranges, and record the final checkpoint.
- Blockers: none.

### 2026-12-20T00:58:00Z — final checkpoint

<!-- implementationsubagent-confidence:3a090cce-8f34-4db3-b2a3-c5095bd45918:final:96% -->

- Confidence rationale: all assigned criteria have direct executable evidence: 27 focused faux-provider/queue tests pass, including awaited visible submission, false busy and queue/preflight admission, pending next-turn/frontend queue exclusion, owned model/auth rejection with subsequent retry, pre-abort rejection, Session.abort queue preservation without the TUI abort handler, and stale-listener isolation from a newer deferred turn. The package TypeScript build passes, and final source review confirms cleanup occurs before `agent_settled` and early failure cleanup is in `finally`.
- Files changed: updated `packages/coding-agent/src/core/agent-session.ts`, `core/extensions/types.ts`, `core/extensions/runner.ts`, `core/extensions/loader.ts`, `modes/interactive/interactive-mode.ts`, `test/extensions-runner.test.ts`, and `docs/extensions.md`; added `test/suite/agent-session-idle-message.test.ts`; appended this run's ledger section only.
- Validation/outcomes: exact `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-idle-message.test.ts test/suite/agent-session-queue.test.ts` passed 2 files/27 tests. Exact `node_modules/.bin/tsc --noEmit -p packages/coding-agent/tsconfig.build.json` passed with no output. Final modified-range review completed.
- Deviations: ordinary `sendMessage`/`sendUserMessage`, TUI abort behavior, transport, overlay, controller, registration, dependency/configuration, and RPC behavior remain unchanged; the owned model/auth preflight callback is used only by `tryRunIdleMessage`.
- Remaining work: none for assigned piece 4; controller/worker integration, registration, and wider packaging/real-session verification remain later implementation pieces.
- Blockers: none.

## Piece 5 — bundled interactive role engine and controller tool

- Design document: `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/native-zz-coop.md`
- Current piece/status: piece 5, in progress
- Scope: implement only `packages/coding-agent/src/extensions/zz-coop/index.ts` and its focused lifecycle/behavior tests; connect the completed state, transport, overlay, and guarded turn API without registration, docs, dependency, or real-session-integration work.

### 2026-12-20T00:00:00Z — initial checkpoint

<!-- implementationsubagent-confidence:f9cb81f0-138f-4a29-9ac4-5d71999577f7:initial:85% -->

- Confidence rationale: the complete design and cumulative ledger are read; pieces 1–4 exist as the required foundations, and the supplied reference, focused Vitest, TypeScript, and Biome commands provide a credible validation path. The controller/worker lifecycle has timing-sensitive races across polling, retries, cancellation, prompt pairing, stop, and replacement, so executable focused coverage is required before confidence can rise.
- Files changed: this derived ledger section was appended only; prior history is preserved.
- Validation/outcomes: complete design and ledger review; implementation checks pending.
- Deviations: none planned; all role behavior will be restricted to the approved native extension and focused test files.
- Remaining work: trace the legacy role engine and current native extension APIs, implement `index.ts` plus focused simulated-Pi tests, run all three exact validation commands, and address only bounded in-scope failures.
- Blockers: none.

### 2026-12-20T00:31:17Z — milestone 1: legacy behavior and native lifecycle paths mapped

<!-- implementationsubagent-confidence:f9cb81f0-138f-4a29-9ac4-5d71999577f7:milestone-1:87% -->

- Confidence rationale: the source-port lifecycle, command and tool surfaces, prompt-pairing behavior, and host/worker failure paths are mapped against the completed native state, HTTPS, overlay, guarded-turn, active-tool, and structured-prompt APIs. The implementation path is bounded and credible; prompt supersession and stop/retry races still require executable evidence.
- Files changed: updated the derived ledger only; no approved source/test file has been edited yet.
- Validation/outcomes: complete reference test and implementation review; native API and session replacement lifecycle tracing completed; focused checks pending.
- Deviations: the host inbox and worker jobs will use `tryRunIdleMessage` and dynamic message observers, with host-only `zz_coop` activation and a structured `zz_coop` prompt section, as required by the design rather than the source's fire-and-forget path.
- Remaining work: add `index.ts`, add focused simulated-Pi lifecycle tests, run Vitest/TypeScript/Biome, and correct only in-scope failures.
- Blockers: none.

### 2026-12-20T00:39:18Z — milestone 2: controller, worker engine, and lifecycle tests implemented

<!-- implementationsubagent-confidence:f9cb81f0-138f-4a29-9ac4-5d71999577f7:milestone-2:84% -->

- Confidence rationale: the native controller/worker engine and seven focused loopback lifecycle tests are implemented, and package TypeScript passes. The first Vitest run passed five scenarios; its two failures are bounded harness assertions (the fake context froze `mode`, and compact JSON lacked pretty-print spaces), while Biome reports deterministic formatting/import cleanup only. No product protocol failure has surfaced.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/index.ts` and `packages/coding-agent/test/zz-coop-extension.test.ts`; appended ledger progress.
- Validation/outcomes: exact focused Vitest ran 7 tests with 5 passing; TypeScript passed with no output; Biome identified formatting/import order and one unused test import, all localized to the approved files.
- Deviations: controller role setup now dynamically enables only `zz_coop`, uses structured host prompt sections, and limits message observers to active role work; no registration, docs, dependency, or configuration changes.
- Remaining work: correct the two fixture assertions, apply approved-file formatting/import fixes, rerun the exact three commands, then inspect and harden any remaining race evidence.
- Blockers: none.

### 2026-12-20T00:40:01Z — milestone 3: focused checks pass and lifecycle hardening applied

<!-- implementationsubagent-confidence:f9cb81f0-138f-4a29-9ac4-5d71999577f7:milestone-3:89% -->

- Confidence rationale: the corrected seven-scenario suite passed with real loopback transport, and both package TypeScript and Biome passed. Final lifecycle review identified and fixed one narrow startup-401 deadlock by releasing startup ownership before the worker's initial refresh, and attached handlers to background refresh/job promises; expanded slash-command/tool-action assertions are ready for recheck.
- Files changed: updated `index.ts` startup release/background promise handling and expanded `zz-coop-extension.test.ts` slash `delegate`/`cancel` plus tool cancellation and worker status/jobs/report coverage; ledger appended.
- Validation/outcomes: prior exact Vitest passed 1 file/7 tests, prior exact TypeScript passed, and prior exact Biome passed. Current hardening/test additions have not yet been rerun.
- Deviations: no protocol or command-surface changes; startup ownership now ends once role setup completes, before any initial worker poll can call teardown.
- Remaining work: rerun all exact validations after the final hardening, inspect timer/observer cleanup evidence, and record final status.
- Blockers: none.

### 2026-12-20T00:42:04Z — final checkpoint

<!-- implementationsubagent-confidence:f9cb81f0-138f-4a29-9ac4-5d71999577f7:final:94% -->

- Confidence rationale: all exact supplied checks pass. Eight focused simulated-Pi/real-loopback tests directly cover idle startup and stale-tool cleanup, RPC and host-only closure, all slash and tool actions, multi-worker unattended execution, private report separation, host structured prompting, host retry/non-repetition, false-admission retry after claim, transient finish retry without rerun, supersession without result leakage, scoped cancellation, unrelated local-turn preservation, and owned in-flight stop cleanup. Minor remaining evidence is intentionally outside this piece: real terminal, built-in registry/replacement packaging, docs, and multi-root real-session integration.
- Files changed: added `packages/coding-agent/src/extensions/zz-coop/index.ts`; added `packages/coding-agent/test/zz-coop-extension.test.ts`; appended this run's derived ledger history only.
- Validation/outcomes: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/zz-coop-extension.test.ts` passed 1 file/8 tests. `node_modules/.bin/tsc --noEmit -p packages/coding-agent/tsconfig.build.json` passed with no output. `node_modules/.bin/biome check packages/coding-agent/src/extensions/zz-coop/index.ts packages/coding-agent/test/zz-coop-extension.test.ts` passed 2 files with no fixes.
- Deviations: none to commands, statuses, warnings, protocol, or timing defaults; `tryRunIdleMessage` replaces the legacy fire-and-forget submission, `zz_coop` is inactive outside host role, active observers exist only for active host/worker work, and startup ownership is released before the worker's initial refresh to avoid teardown deadlock.
- Remaining work: none for assigned piece 5; built-in registration, docs, packaging, and real-session/terminal integration remain separate implementation pieces.
- Blockers: none.

## Piece 6 — focused cross-repository live-session integration test

- Design document: `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/native-zz-coop.md`
- Current piece/status: piece 6, in progress
- Scope: write only `packages/coding-agent/test/suite/agent-session-zz-coop.test.ts` for the already registered bundled extension; no production or documentation edits.

### 2026-12-20T00:44:47Z — initial checkpoint

<!-- implementationsubagent-confidence:227bb45d-6ad7-4788-8ea9-0e566ac2e1da:initial:85% -->

- Confidence rationale: the complete design and cumulative ledger are read, the registry and role engine are already implemented, and the supplied Vitest/Biome commands plus the existing suite harness provide a credible focused validation path. The test must coordinate two real sessions, faux-model tool/answer sequencing, private idle review, active-tool routing, and shutdown/reload cleanup, so executable timing and fixture inspection remain necessary.
- Files changed: none before this checkpoint; this run's ledger section was appended without altering prior history.
- Validation/outcomes: complete design/ledger and targeted harness/source-map review completed; implementation and focused checks pending.
- Deviations: none planned; production and docs are read-only for this assignment.
- Remaining work: implement the single approved suite test using `harness.ts` and the faux provider, run the exact Vitest and Biome commands, resolve only test-file failures, and record final evidence.
- Blockers: none.

### 2026-12-20T00:47:02Z — milestone 1: live-session scenario and teardown path traced

<!-- implementationsubagent-confidence:227bb45d-6ad7-4788-8ea9-0e566ac2e1da:milestone-1:87% -->

- Confidence rationale: the test can use two separate harness-owned faux providers and resource loaders, construct explicit real SDK sessions in distinct cwd fixtures, and map the built-in registry entry to a short-interval `createCoopExtension`. The registered slash command, active tool state, provider transcript/system/tool helpers, and reload/shutdown extension hooks provide direct assertions for the required public path and cleanup. Executable TLS/tool sequencing remains unverified.
- Files changed: none since initial checkpoint; ledger progressed only.
- Validation/outcomes: complete approved-file inspection; identified exact command, model-context, relative-read, provider isolation, and listener-release assertions. Focused checks remain pending.
- Deviations: none; the registry entry will be proven and its factory substituted only inside the test for deterministic polling intervals.
- Remaining work: add the single approved suite test, execute the exact Vitest/Biome commands, and correct only bounded test-file failures.
- Blockers: none.

### 2026-12-20T00:48:16Z — milestone 2: real-session integration test implemented

<!-- implementationsubagent-confidence:227bb45d-6ad7-4788-8ea9-0e566ac2e1da:milestone-2:85% -->

- Confidence rationale: the new test now uses two harness-created faux providers and real SDK sessions in explicit sibling project roots, loads the built-in registry with only the zz-coop factory interval substituted, and covers relative read, unattended completion, private host review, prompt/tool routing, transcript isolation, reload/shutdown, port release, and fixture cleanup. Confidence remains at the credible-path baseline until Vitest exposes lifecycle/type timing and Biome verifies the test style.
- Files changed: added only `packages/coding-agent/test/suite/agent-session-zz-coop.test.ts`; no production or documentation files changed.
- Validation/outcomes: implementation review completed; exact focused Vitest and Biome commands pending.
- Deviations: none to scope or public behavior; test-only polling/review intervals are injected through the registry entry's factory.
- Remaining work: run the exact focused commands, remove only bounded test-file defects, and rerun to completion.
- Blockers: none.

### 2026-12-20T00:51:54Z — milestone 3: graceful SDK teardown correction identified

<!-- implementationsubagent-confidence:227bb45d-6ad7-4788-8ea9-0e566ac2e1da:milestone-3:84% -->

- Confidence rationale: all live-session delegation, relative-read, automatic review, routing, and history assertions executed successfully before teardown. The first failure was a bounded test misuse: raw `AgentSession.shutdown()` skips the runtime's `session_shutdown` hook, leaving the host inbox interval alive with a stale context and retaining the old active tool list. Direct source confirmation and the existing suite precedent show a test-only hook-then-shutdown correction; Biome also found one unused import. Rerunning remains necessary to verify the corrected lifecycle and zero unhandled timers.
- Files changed: none since milestone 2; ledger records the failed check and confirmed diagnosis.
- Validation/outcomes: exact Vitest reached and passed the delegation/review/body-isolation assertions, then failed only at raw host shutdown tool retention and reported the stale inbox tick; exact Biome found one unused import warning.
- Deviations: no production behavior change is planned; the test will emulate runtime quit by emitting `session_shutdown` before SDK shutdown instead of manually clearing tool state.
- Remaining work: apply the two bounded test-file corrections, rerun exact Vitest/Biome, then inspect and finalize.
- Blockers: none.

### 2026-12-20T00:52:44Z — final checkpoint

<!-- implementationsubagent-confidence:227bb45d-6ad7-4788-8ea9-0e566ac2e1da:final:95% -->

- Confidence rationale: the exact focused integration test and Biome check both pass with no unhandled errors. The executable scenario directly verifies the default registry entry and test-only interval substitution, two independent real cwd/session/provider fixtures, same-named relative read resolution in the worker, registered host/join/members/delegate commands, no post-delegation user input, automatic private host review, host-only prompt/tool routing, worker/custom transcript placement, unrelated answer/tool-output isolation, reload role reset, graceful shutdown tool removal, port reuse, and fixture removal. The small remaining evidence gap is intentionally outside this test-only assignment: no physical terminal or LAN smoke run.
- Files changed: added only `packages/coding-agent/test/suite/agent-session-zz-coop.test.ts`; appended this run's progress ledger. No production or documentation files changed.
- Validation/outcomes: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-zz-coop.test.ts` passed 1 file/1 test with no unhandled errors. `node_modules/.bin/biome check packages/coding-agent/test/suite/agent-session-zz-coop.test.ts` passed 1 file with no fixes.
- Deviations: none. The test emits the same `session_shutdown` hook as runtime quit before direct SDK session disposal; it does not mutate production teardown behavior or manually clear tools.
- Remaining work: none for assigned piece 6 focused live-session test; physical terminal/physical-LAN verification remains a separate design-report item.
- Blockers: none.

## Piece 7 — turn ownership follow-up: queued custom prompt provenance and owned-turn cleanup

- Design document: `/Users/dz/zzs/pi/docs/artifacts/implementationdocs/native-zz-coop.md`
- Current piece/status: piece 7, completed
- Scope: implement only queued-input identity marking for custom follow-up/steering submissions and owned-turn preflight cleanup in the approved session/types/idle-message test files.

### 2026-12-20T01:00:00Z — initial checkpoint

<!-- implementationsubagent-confidence:b68d5dc4-b422-4e7f-9b73-381bb70c83e3:initial:85% -->

- Confidence rationale: the complete design and cumulative ledger are read; the assigned follow-up is independently bounded to three approved files, and the supplied two-file Vitest plus Biome commands provide a credible focused path. The key remaining risk is source-level identity and settlement ordering, which direct faux-session negative paths can verify.
- Files changed: none before this checkpoint; this run's section was appended without altering prior history.
- Validation/outcomes: complete design and ledger review completed; source tracing and focused checks pending.
- Deviations: none planned; visible/hide display state will remain independent of provenance, and normal ordinary runs will not await an absent preflight.
- Remaining work: trace the custom enqueue/start paths and existing idle-message cleanup, implement the marker and cleanup in the approved source/types/test files, run both exact checks, and finalize.
- Blockers: none.

### 2026-12-20T01:03:00Z — milestone 1: identity and cleanup paths traced

<!-- implementationsubagent-confidence:b68d5dc4-b422-4e7f-9b73-381bb70c83e3:milestone-1:85% -->

- Confidence rationale: exact source anchors confirm that queued custom messages retain object identity through `agent.steer`/`agent.followUp` and reach extension `message_start` through `_emitExtensionEvent`; initial/`before_agent_start` custom messages take separate construction paths. `_startRun` also has the exact early-prepare catch and `onSettling` hook needed for cleanup ordering, leaving a bounded implementation and direct test path.
- Files changed: none since the initial checkpoint; only this ledger section progressed.
- Validation/outcomes: approved source/type/test paths and existing queue fixtures reviewed; implementation checks pending.
- Deviations: no display flag will be reused for provenance; the marker will be optional and emitted only on extension events.
- Remaining work: make the narrow source/type/test edits, run both supplied checks, and address only bounded in-scope failures.
- Blockers: none.

### 2026-12-20T01:08:00Z — milestone 2: marker, cleanup ordering, and faux test implemented

<!-- implementationsubagent-confidence:b68d5dc4-b422-4e7f-9b73-381bb70c83e3:milestone-2:85% -->

- Confidence rationale: the narrow implementation now consumes a per-session object-identity WeakSet at extension `message_start`, marks only actual custom steering/follow-up objects, avoids an await for absent preflight, and invokes owned cleanup in the preparation catch before clearing run admission. The combined faux test directly exercises hidden queued inputs alongside an initial custom trigger and visible before-agent context; execution is still pending.
- Files changed: updated the approved `agent-session.ts`, `extensions/types.ts`, and `agent-session-idle-message.test.ts`; appended ledger progress only.
- Validation/outcomes: code and test review complete; exact Vitest and Biome checks pending.
- Deviations: none; `display` is not consulted for provenance, and no provider-context or persistence field was added.
- Remaining work: run the exact focused Vitest and Biome commands, correct only bounded in-scope failures, rerun, and finalize.
- Blockers: none.

### 2026-12-20T01:10:00Z — final checkpoint

<!-- implementationsubagent-confidence:b68d5dc4-b422-4e7f-9b73-381bb70c83e3:final:85% -->

- Confidence rationale: the exact focused suite and Biome check pass. Executable faux coverage verifies hidden queued steering/follow-up `queuedInput: true`, absence on an initial custom trigger and visible before-agent context, retry after failed preflight, and removal of the owned abort listener before the first idle-state release. Final source review confirms the marker is consumed from a per-session WeakSet without provider/persistence changes and absent preflight no longer introduces an unconditional await; only wider coop integration remains outside this piece.
- Files changed: updated `packages/coding-agent/src/core/agent-session.ts`, `packages/coding-agent/src/core/extensions/types.ts`, and `packages/coding-agent/test/suite/agent-session-idle-message.test.ts`; appended this run's derived ledger history only.
- Validation/outcomes: `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-idle-message.test.ts test/suite/agent-session-queue.test.ts` passed 2 files/28 tests. `node_modules/.bin/biome check packages/coding-agent/src/core/agent-session.ts packages/coding-agent/src/core/extensions/types.ts packages/coding-agent/test/suite/agent-session-idle-message.test.ts` passed 3 files with no fixes.
- Deviations: none. Display is independent from provenance, initial/next-turn/context custom messages are unmarked, and ordinary runs use only the conditional preflight await.
- Remaining work: none for this assigned follow-up; coop engine consumption of `queuedInput` remains a separate parent-owned integration piece.

## Parent integration and verification

- Registered the replaceable built-in, documented the commands and trust model, and corrected test-only typings. Connected the queued-input marker to reply handling: local follow-ups release cancellation ownership and do not overwrite the delegated answer. Resynchronized the tool after tree navigation, guarded host replacement during a live turn and retained local cancellation after a lost claim acknowledgment.
- `npm run build` succeeded; rebuilt the coding-agent bundle after final fixes. 218 focused tests in 10 files passed, including real loopback sockets, worker/control isolation, cancellation, queue behavior and two live SDK sessions with separate cwd fixtures and faux providers. `git diff --check` passed.
- Two independent Node processes running the bundled ZZPi CLI in tmux passed the loopback workflow with an isolated local fixture model: host, join, overlay, delegate, relative-path worker read, automatic delivery, one idle host review, and stop. Only the worker saw the raw file contents, and only the controller received the controller tool.
- `npm run check` passed through the install-lock check, then stopped at root TypeScript with 137 diagnostics. An isolated `HEAD` archive with the same provider data and dependencies produced the identical 137 diagnostics. No catalog or unrelated test changes made. Physical LAN and standalone binary execution were not tested at this stage.
- Release validation: hydrated the fork's committed model pins with `node scripts/hydrate-pinned-model-catalog.mjs`. `npm run check` then passed in full, including the browser smoke check.
- Blockers: none.
