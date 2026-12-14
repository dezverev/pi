# Native custom subagents

Design: `docs/artifacts/implementationdocs/native-custom-subagents.md` (read-only).

## A0 — pre-change request baseline (completed)

2026-12-13 23:37 UTC — Initial. Read design, ledger absent; main baseline 5868bd6b8, v1.9.2. Only this ledger added. 92%: bounded characterization with existing faux and completions controls and a focused Vitest path for isolated Responses captures. Next: verify coverage, add missing tests, run focused files. No blockers or deviations.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:initial:92% -->

2026-12-13 23:38 UTC — Coverage mapped, 92%. `test/suite/agent-session-subagents.test.ts:740–789` pins both specialist surfaces; `test/inherited-destination.test.ts:103–113` covers successful completions retry. Add enabled sidetask faux case and stock Responses negative cases separately. Runtime only binds trusted completions sends (`src/core/model-runtime.ts:1017–1024`); test below fetch to preserve stock dispatch. No implementation files edited yet.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:milestone-1:92% -->

2026-12-13 23:39 UTC — Added `packages/coding-agent/test/suite/agent-session-sidetask-baseline.test.ts` and `packages/coding-agent/test/inherited-openai-responses.test.ts`. 91%: explicit assertions for faux declarations, auth resolution, matched HTTPS sends, response, output field and refusal. Focused execution next.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:milestone-2:91% -->

2026-12-13 23:40 UTC — 87%. First run of new files: 3 fixture failures. MockAgent callback receives a body object, not a JSON string; consume the stream. Bare suite harness constructs AgentSession directly without SDK specialist registration; follow existing SDK setup with harness runtime. Both are localized fixture corrections; rerun before acceptance.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:milestone-3:87% -->

2026-12-13 23:40 UTC — New cases pass (3/3, two files) after SDK setup and streamed body consumption. 94%: matched both stored auth sources, one successful parent dispatch and no inherited dispatch. Final fixture formatting and combined focused validation next.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:milestone-4:94% -->

2026-12-13 23:41 UTC — 86%. Combined check: 321 passed, 1 skipped, 1 unrelated visual-critic picker failure (`agent-session-subagents.test.ts:4868`, unexpected Hugging Face choices). A0 cases passed. Investigate source of extra provider and recheck with process-only isolation, no credential inspection or product edits.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:milestone-5:86% -->

2026-12-13 23:42 UTC — 96%. Debugger identified the ambient provider input; confirmed `packages/ai/src/providers/huggingface.ts:11` and reran with only that variable removed from the test subprocess. From `packages/coding-agent`: `env -u HF_TOKEN node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/inherited-destination.test.ts test/suite/agent-session-subagents.test.ts test/inherited-openai-responses.test.ts test/suite/agent-session-sidetask-baseline.test.ts`. All four passed: 322 tests passed, 1 unrelated rust-analyzer skip. No global setting or test expectation changed for isolation.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:milestone-6:96% -->

2026-12-13 23:42 UTC — Final A0 evidence, 96%: all assigned positive and negative paths exercised. Only the two new test files named above and this ledger changed.

- Existing faux `keeps legacy routing and declarations on first and follow-up requests` passed for legacy and managed. Both pin the same normalized prompt and full declarations for readsubagent, vettingagents, implementationsubagent, debuggersubagent and visual-critic, without sidetask. New faux test checks both requests with sidetask appended, explicit default, context options and specialist precedence.
- Existing `binds inherited requests to the issuing SDK send, including retries and redirect denial` passed: plain configured API key, `openai-completions`, loopback `/v1/chat/completions`, inherited text on both child attempts. Not built-in Responses.
- Stock `openai/gpt-6.3-astra`, `openai-responses`, independent in-memory storage, actual SDK serialization intercepted below fetch: ChatGPT OAuth (`OAuth`) POST `https://api.openai.com/v1/responses`, `max_output_tokens` absent (not zero); API key (`stored credential`) same POST, `max_output_tokens: 128000`. Both successful parents had projected text but no inheritance binding; `streamInherited` returned `Unverified inherited context destination; use explicit context instead` with no further dispatch.
- No A0 blockers. Only validation deviation was subprocess isolation; full root check left to parent under focused-only scope. No paid or live inference. A1/A2 remain separate; missing verified destination and OAuth output bound are not resolved by these captures.
<!-- implementationsubagent-confidence:ec97e778-fc06-4147-8d8c-0b253a882373:final:96% -->

## A1a — standalone Responses text proof (in progress)

2026-12-13 23:46 UTC — Initial, 92%. Read full design and ledger. Single pure positional check and isolated stock wire test are bounded by the adapter shapes and existing intercept precedent. Only ledger changed. Next: implement in packages/coding-agent/src/core/responses-proof.ts and test/responses-proof.test.ts, run assigned Vitest file. No blockers or deviations.
<!-- implementationsubagent-confidence:cb30426b-681f-4110-b3e2-dacbf48d09e6:initial:92% -->

2026-12-13 23:48 UTC — Milestone 1, 91%. Added standalone `packages/coding-agent/src/core/responses-proof.ts`: fresh positional values, exact text and call/output checks, scoped metadata handling. No runtime imports of the proof. Next: real adapter capture and adversarial tests, then focused execution.
<!-- implementationsubagent-confidence:cb30426b-681f-4110-b3e2-dacbf48d09e6:milestone-1:91% -->

2026-12-13 23:49 UTC — Milestone 2, 91%. Added `packages/coding-agent/test/responses-proof.test.ts` with synthetic fetch capture, positive and mutated bodies. Focused Vitest next; no other checks planned.
<!-- implementationsubagent-confidence:cb30426b-681f-4110-b3e2-dacbf48d09e6:milestone-2:91% -->

2026-12-13 23:49 UTC — Milestone 3, 94%. Assigned Vitest passed 5/5 with actual serialized stock input. Final pass: tighten malformed signature coverage and readability, then repeat same focused validation.
<!-- implementationsubagent-confidence:cb30426b-681f-4110-b3e2-dacbf48d09e6:milestone-3:94% -->

2026-12-13 23:49 UTC — Milestone 4, 94%. Added an exact forged thinking-signature negative and split long expressions. Same bounded proof; final focused rerun next.
<!-- implementationsubagent-confidence:cb30426b-681f-4110-b3e2-dacbf48d09e6:milestone-4:94% -->

2026-12-13 23:49 UTC — Final A1a (completed), 94%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/responses-proof.test.ts` passed 6/6. Direct evidence for unchanged stock text and paired outputs, immutable capture, role/metadata separation, positional edits and duplicates, rewritten text, forged reasoning, collisions, prior state and references. Only new `src/core/responses-proof.ts`, `test/responses-proof.test.ts` and this ledger changed. Deliberately refuses images and unsupported call transforms. No deviations or blockers. No broader checks, authority change, real network or credential use. Transport, authentication and integration remain separate.
<!-- implementationsubagent-confidence:cb30426b-681f-4110-b3e2-dacbf48d09e6:final:94% -->

## A1b — stock Responses parent observation (in progress)

2026-12-13 23:52 UTC — Initial 91%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Narrow runtime/SDK observation seam and existing isolated MockAgent captures support assigned three-file Vitest validation. Ledger only so far. Next: pin route and credential resolution, observe actual parent sends, then test delivery separately from candidate authority. No blockers or deviations.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:initial:91% -->

2026-12-13 23:54 UTC — Milestone 1, 89%. Added private candidate/observer to `packages/coding-agent/src/core/model-runtime.ts`, SDK verification before bind in `sdk.ts`, override version in `runtime-credentials.ts` and proxy exclusion in `http-dispatcher.ts`. Existing worker map untouched. Stock SDK request shape, identity and negative paths need controlled captures next. No blockers.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:milestone-1:89% -->

2026-12-13 23:55 UTC — Milestone 2, 92%. Expanded `packages/coding-agent/test/inherited-openai-responses.test.ts` for source/shape, override, replacement, resolver, routing headers, redirect and sanitized text. Assigned three-file Vitest passed 18/18; diff whitespace clean. Next: harden pre-auth and retry continuity and add direct retry controls, then final focused rerun. No blockers or deviations.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:milestone-2:92% -->

2026-12-13 23:56 UTC — Milestone 3, 87%. Added proxy, alternate model and retry controls. 20 passed, all 3 new 429 fixtures lack the second capture. Bounded check of SDK provider retry settings next; existing test disables retries. No production workaround.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:milestone-3:87% -->

2026-12-13 23:56 UTC — Milestone 4, 92%. Confirmed `packages/ai/src/utils/provider-retry.ts:111` defaults provider attempts after failure to zero. Explicit one-retry test configuration fixed all three controls (23/23 assigned tests passed). Unchanged retries retain candidates; changed provider stream or project does not. Next: finish narrow proof hardening and repeat assigned validation.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:milestone-4:92% -->

2026-12-13 23:58 UTC — Milestone 5, 91%. Scoped pre-auth capture to audited requests, pinned resolver and tenant through verification, fail closed on missing observation, checked actual disallowed headers and added custom fetch and missing-observer controls. `git diff --check` clean. Same three-file validation next. No authority or scope changes.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:milestone-5:91% -->

2026-12-13 23:58 UTC — Milestone 6, 93%. All 25 tests passed. One final boundary check: a global fetch replacement can still alter text after the observer; exercise and decline that delivery independently of credentials, and avoid recording a candidate on failed assistant completion. No blockers.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:milestone-6:93% -->

2026-12-13 23:59 UTC — Milestone 7, 92%. Added fetch/dispatcher continuity to text observation, rejected 3xx and unsuccessful completions, and added a global-fetch text rewrite capture. Final three-file validation next.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:milestone-7:92% -->

2026-12-13 23:59 UTC — Final A1b (completed), 93%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/inherited-openai-responses.test.ts test/responses-proof.test.ts test/inherited-destination.test.ts` passed 26/26 across three files; `git diff --check` clean. Controlled Node SDK captures demonstrate single unchanged stock POST, independent stored key/OAuth sources including opposite shapes, delivery refusal on edited/unobserved/redirected sends, candidate rejection for routing, provider, auth, model, proxy and retry drift; no new worker send. Changed only `src/core/{model-runtime,sdk,http-dispatcher,runtime-credentials}.ts`, `test/inherited-openai-responses.test.ts` there and this ledger. No blockers or implementation deviations. Root check deferred to parent per focused-only scope. Bun, worker budget and inheritance are later work; no paid verification. Minimum confidence 87%.
<!-- implementationsubagent-confidence:b173fa1e-9a20-42cd-a90a-a9e25ebdbec1:final:93% -->

## A2a — stored API-key Responses worker wire (in progress)

2026-12-14 00:01 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Existing private observation, SDK bind and MockAgent fixture give a bounded path to enforce issuance and per-fetch checks with four focused Vitest files. Ledger only so far. No deviations or blockers.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:initial:89% -->

2026-12-14 00:03 UTC — Milestone 1, 88%. Added SDK-only post-bind attestation and stored-key per-attempt wire guard in `packages/coding-agent/src/core/{sdk,model-runtime}.ts`. Initial SDK edit matcher missed and was corrected without partial change. Diff whitespace clean. Next: adapt isolated captures, verify positive and refusal paths.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:milestone-1:88% -->

2026-12-14 00:05 UTC — Milestone 2, 85%. Expanded `packages/coding-agent/test/inherited-openai-responses.test.ts`. Focused run: 153 passed, successful worker retry unexpectedly ended in error. Isolate fixture and retry guard, then repeat all four.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:milestone-2:85% -->

2026-12-14 00:07 UTC — Milestone 3, 86%. Debugger confirmed 429 with retry budget but only one attempt; mirroring structured parent error did not correct it (1 failed, 4 passed). `packages/ai/src/utils/provider-retry.ts` requires global Headers identity, while the pinned worker fetch returns Undici headers. Verify class mismatch and normalize error responses without changing transport.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:milestone-3:86% -->

2026-12-14 00:07 UTC — Milestone 4, 92%. Confirmed Undici Headers instanceof global Headers is false. Normalized non-OK responses in `model-runtime.ts`, preserving the pinned fetch. All four focused files passed (154/154), including actual retry and drift controls. Next: direct adversarial header/issuer cases, final verification.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:milestone-4:92% -->

2026-12-14 00:09 UTC — Milestone 5, 91%. Wire allowlist, media headers, retry auth-source and freshness changes, forged/reused public audit cases pass (159/159). Supplemental focused semantic API probe did not start: installed TypeScript lacks getParsedCommandLineOfConfigFile; use existing local compiler interface only. No dependency or config changes.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:milestone-5:91% -->

2026-12-14 00:10 UTC — Milestone 6, 92%. Formatted approved runtime/test files and strengthened second child transmission with a paired synthetic function call and result. Installed compiler CLI probe showed no matching diagnostics on edited paths (not project typecheck). Final four-file run and scoped formatting/whitespace checks next.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:milestone-6:92% -->

2026-12-14 00:10 UTC — Final A2a (completed), 94%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/inherited-openai-responses.test.ts test/responses-proof.test.ts test/inherited-destination.test.ts test/sidetask-selected.test.ts` passed 159/159. Biome check on changed code and git diff --check clean. Changes: `packages/coding-agent/src/core/{model-runtime,sdk}.ts`, `packages/coding-agent/test/inherited-openai-responses.test.ts`, this ledger. Isolated stock Node captures show stored-key worker retry and subsequent tool-result turn, no parent identifiers, zero disallowed transmissions on auth/source/tenant, registry/dispatcher, endpoint, wire, output, budget, stale evidence or public audit substitution, and no redirect replay. OAuth remains refused with explicit alternative; omitted output is not enforceable. No changes needed in selected-context; existing freshness callback retained. No blockers or product deviations. Session end-to-end, Bun and broad review remain separate. No paid calls. Minimum confidence 85%.
<!-- implementationsubagent-confidence:9da32f12-35c8-4a15-9b76-2704d5588e1c:final:94% -->

## A2b — managed Responses sidetask integration (in progress)

2026-12-14 00:12 UTC — Initial 90%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. One isolated SDK test file, existing stock interception and managed fixtures, available focused Vitest command. Ledger only; no blockers or deviations. Next: exercise both synthetic auth paths.
<!-- implementationsubagent-confidence:a0b9214e-877d-4e98-b6d1-d6384743ca47:initial:90% -->

2026-12-14 00:13 UTC — Milestone 1, 89%. Added `packages/coding-agent/test/sidetask-responses.test.ts` with seven simulated wire cases, persisted parent and real child read. Stock output shape and task settlement need focused execution next.
<!-- implementationsubagent-confidence:a0b9214e-877d-4e98-b6d1-d6384743ca47:milestone-1:89% -->

2026-12-14 00:13 UTC — Milestone 2, 84%. Focused run 1 passed, 6 failed. Four successful inherited workers end input with configuration_update; assert exact read output by call identity. Both explicit tasks unexpectedly failed; diagnose with debugger before recheck.
<!-- implementationsubagent-confidence:a0b9214e-877d-4e98-b6d1-d6384743ca47:milestone-2:84% -->

2026-12-14 00:15 UTC — Milestone 3, 88%. Confirmed debugger finding in `profile.ts:160–168`: explicit runtime resolves parent auth.json, not in-memory auth. Switched temporary parent to synthetic auth file and checked paired output by identity. Rerun: all wire checks pass; 4 foreground persistence assertions matched call_read in parent tool-result details.toolCalls metadata. Confirmed by filtered rerun. Check actual transcript messages separately from metadata while retaining read payload and file exclusions.
<!-- implementationsubagent-confidence:a0b9214e-877d-4e98-b6d1-d6384743ca47:milestone-3:88% -->

2026-12-14 00:15 UTC — Milestone 4, 94%. Assigned Vitest passed 7/7 after checking message content and reply identity separately from parent activity metadata. Redaction explicitly removes both first-turn markers. Final check next: confirm manual answer sentinel is present in parent, then repeat focused command.
<!-- implementationsubagent-confidence:a0b9214e-877d-4e98-b6d1-d6384743ca47:milestone-4:94% -->

2026-12-14 00:16 UTC — Final A2b (completed), 96%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/sidetask-responses.test.ts` passed 7/7 including parent answer control. Stock Node adapter, synthetic credentials and intercepted SSE: API-key explicit, selected, manual/model/detached fork; OAuth explicit and refused fork with explicit alternative and zero child dispatch. Both child requests, native read output, cutoff, redaction and sole parent JSONL checked. Only new `packages/coding-agent/test/sidetask-responses.test.ts` and this ledger changed. No blockers or deviations. No paid calls; Bun and broader review separate. Minimum confidence 84%.

## A2c — Responses transport trust (in progress)

2026-12-14 00:21 UTC — Initial 90%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Bounded transport checks and lower-level synthetic interception with four focused Node Vitest files. Bun unavailable; fail closed without positive proof. Ledger only; no blockers or deviations.
<!-- implementationsubagent-confidence:1ccc3c06-7323-4988-a4d7-a60793143e59:initial:90% -->

2026-12-14 00:22 UTC — Milestone 1, 89%. `packages/coding-agent/src/core/{http-dispatcher,model-runtime}.ts` now separate configured Responses text and destination checks, pin dispatch and preserve completions. Scoped whitespace clean. Confirmed installed Undici routes to an inner Agent. Next: lower test intercept and negative controls.
<!-- implementationsubagent-confidence:1ccc3c06-7323-4988-a4d7-a60793143e59:milestone-1:89% -->

2026-12-14 00:23 UTC — Milestone 2, 92%. Added `packages/coding-agent/test/responses-transport{,.test}.ts`, migrated `test/{inherited-openai-responses,sidetask-responses}.test.ts` to CLI configuration and inner-Agent captures with socket denial. All five focused files passed 65/65, including pre-import wrappers, parent and worker dispatch patching and retries. Next: check formatting, harden continuity at final observation and rerun. No blockers.
<!-- implementationsubagent-confidence:1ccc3c06-7323-4988-a4d7-a60793143e59:milestone-2:92% -->

2026-12-14 00:24 UTC — Milestone 3, 91%. Added descriptor-based pinning to reject a dispatch getter, its worker negative control and final text observation recheck. Biome initially flagged formatting in five files; corrected changed lines and confirmed clean on both source and three test files. Left unrelated pre-existing message filter formatting in `test/sidetask-responses.test.ts` untouched. Final five-file run next.
<!-- implementationsubagent-confidence:1ccc3c06-7323-4988-a4d7-a60793143e59:milestone-3:91% -->

2026-12-14 00:24 UTC — Final A2c (completed), 93%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/inherited-openai-responses.test.ts test/sidetask-responses.test.ts test/inherited-destination.test.ts test/http-dispatcher.test.ts test/responses-transport.test.ts` passed 66/66. Scoped source diff whitespace clean. Only `src/core/{http-dispatcher,model-runtime}.ts`, `test/{responses-transport,responses-transport.test,inherited-openai-responses.test,sidetask-responses.test}.ts` and this ledger changed. Node stock, ambient/overridden, patched dispatch, replacement, getter and retry cases verified, including ordinary parent success and completions controls. No live calls. Bun guarded by native identity and no proxy, not executed (no local Bun); standalone validation remains separate. No scope deviations or blockers. Minimum 89%.
<!-- implementationsubagent-confidence:1ccc3c06-7323-4988-a4d7-a60793143e59:final:93% -->
<!-- implementationsubagent-confidence:a0b9214e-877d-4e98-b6d1-d6384743ca47:final:96% -->

## A2d — successful issuer and capability lifecycle (in progress)

2026-12-14 00:27 UTC — Initial 88%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Bounded SDK, provenance and runtime issuer lifecycle; existing isolated Responses and completions captures support four-file validation. Ledger only. Next: gate both bindings on the exact successful stream and current cutoff, then exercise negative paths. No blockers or deviations.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:initial:88% -->

2026-12-14 00:30 UTC — Milestone 1, 86%. Added private pending send and revocable issuer generation in `packages/coding-agent/src/core/request-provenance.ts`. Runtime edit batch rejected overlapping matcher before application; retry with disjoint targets. SDK and tests still pending.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:milestone-1:86% -->

2026-12-14 00:30 UTC — Milestone 2, 87%. Updated `packages/coding-agent/src/core/{model-runtime,sdk}.ts` for private successful result matching, pending stream identity, current checks per fetch, event refusal and sticky rejected-fetch observation. Removed dynamic SDK dependency. Next: issuer regression fixtures and four-file execution.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:milestone-2:87% -->

2026-12-14 00:31 UTC — Milestone 3, 91%. Added issuer cases to `packages/coding-agent/test/{inherited-openai-responses,inherited-destination}.test.ts`. Assigned four-file Vitest passed 174/174, including actual event mutation, cross-API OAuth refusal, successful parent after rejected fetch, replacement stream/result, advancement and invalidation without checkWire on both routes. Next: verify attestation boundaries and formatting, then rerun.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:milestone-3:91% -->

2026-12-14 00:33 UTC — Milestone 4, 87%. Strengthening lifecycle by requiring an opaque stream-result receipt on each generation lookup instead of tracking caller-provided stream objects. Provenance updated; runtime batch rejected a nonunique match before application. Reapply with precise ranges and repeat checks.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:milestone-4:87% -->

2026-12-14 00:34 UTC — Milestone 5, 92%. Opaque successful receipt now required by private, mutually exclusive destination lookup; SDK checks prepared event identity at result. Four-file suite passed 174/174. Scoped Biome check identified wrapping only in four files. Next: ensure pending observations cannot replay and cover callback substitution at dispatch, format changed files, final checks.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:milestone-5:92% -->

2026-12-14 00:34 UTC — Milestone 6, 92%. Made observation single-use, added a late callback swap and a completions stream-replacement control. Biome formatted four touched files; scoped Biome check and tracked diff whitespace clean. Static search found no inline import, legacy SDK attestation or commit call on the three source paths. Final assigned rerun next.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:milestone-6:92% -->

2026-12-14 00:35 UTC — Final A2d (completed), 94%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/inherited-openai-responses.test.ts test/sidetask-responses.test.ts test/inherited-destination.test.ts test/sidetask-selected.test.ts` passed 175/175. Scoped Biome and whitespace checks clean. Changed only `src/core/{model-runtime,request-provenance,sdk}.ts`, `test/{inherited-destination,inherited-openai-responses}.test.ts` and this ledger. Both routes require the matching opaque successful issuer receipt and active generation per transmission. Synthetic captures exercise OAuth cross-API rebind, forged audit, swapped stream/result, event mutation and callback replacement, rejected fetch with successful retry, advancement, invalidation and normal inheritance. No deviations or blockers; no live calls. Mutable text, auth storage and broader release checks remain separate. Minimum 86%.
<!-- implementationsubagent-confidence:ec49832e-4b3a-4433-a48a-94160ca00db6:final:94% -->

## A2e — serialized Responses projection and delivery (in progress)

2026-12-14 00:36 UTC — Initial 88%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. One bounded proof boundary across projection and observation, with four focused Vitest files including controlled SDK task captures. Ledger only; next inspect precise snapshot and delivery contracts. No blockers or deviations.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:initial:88% -->

2026-12-14 00:37 UTC — Milestone 1, 87%. Added descriptor and proxy checks plus restricted background receipt handling in `packages/coding-agent/src/core/request-provenance.ts`. Next: independently compare report batches, route compat through the observer and exercise synthetic checks. No deviations or blockers.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:milestone-1:87% -->

2026-12-14 00:39 UTC — Milestone 2, 86%. `src/core/{responses-proof,model-runtime,request-provenance}.ts` now check digest, unique call and output slot separately, observe Responses regardless of provider and gate destination on full stock proof. Next: adversarial projection, serialized mutations and actual background task captures. No blockers.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:milestone-2:86% -->

2026-12-14 00:41 UTC — Milestone 3, 84%. Added tests in `packages/coding-agent/test/{responses-proof,sidetask-responses}.test.ts` and replaced supplementary literal. Focused Vitest 183 passed, four new SDK background cases lacked `input_image` on third send; all saw one worker. Check image fixture and prompt handling then recheck actual delivery.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:milestone-3:84% -->

2026-12-14 00:41 UTC — Milestone 4, 91%. Used existing one-pixel PNG fixture instead of invalid image bytes. Four focused files pass 187/187, including serialized images plus actual acknowledgment on stock and compat, no acknowledgment after omission/rewrite. Next: check changed code for boundary and typing details, strengthen direct privacy controls and rerun. No blockers.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:milestone-4:91% -->

2026-12-14 00:43 UTC — Milestone 5, 92%. Added direct late-accessor rejection with matching positive provenance control and history-enabled compat/stock captures. Tightened batch checks for argument edits and ID collisions. All four files pass 189/189. Scoped Biome identified formatting in changed code; format approved paths and repeat focused verification. No blockers.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:milestone-5:92% -->

2026-12-14 00:45 UTC — Milestone 6, 92%. Scoped Biome clean on all five files after formatting and adding target call item-ID collision/argument controls. Context fixture filters before installing the accessor. Repeat assigned suite on final state. No blockers or deviations.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:milestone-6:92% -->

2026-12-14 00:45 UTC — Final A2e (completed), 94%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/inherited-openai-responses.test.ts test/responses-proof.test.ts test/sidetask-responses.test.ts test/sidetask-selected.test.ts` passed 189/189. Scoped Biome and tracked diff whitespace checks clean. Only `src/core/{request-provenance,responses-proof,model-runtime}.ts`, `test/{responses-proof,sidetask-responses}.test.ts` and this ledger changed. Verified getter-free projection refusal and ordinary parent inference; exact required scout acknowledgment with image history on stock and compat, negative compat rewrite/omission, no alternate inheritance. Aborted/error and grammar cases covered by focused proof fixtures, not live services. No deviations, remaining A2e work or blockers. Broader release gates separate. Minimum 84%.
<!-- implementationsubagent-confidence:0550479d-91bc-4a4d-a257-0abeec3c5bfa:final:94% -->

## A2f — credential continuity and managed refusal (needs-decomposition)

2026-12-14 00:45 UTC — Initial 79%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Scope bundles two independently testable outcomes: literal-source authority through retries and tool turns, and managed selected/fork OAuth refusal messaging. Focused tests are specified, but the single-outcome requirement prevents combined implementation.
<!-- implementationsubagent-confidence:da9ddc3b-33ba-4197-a730-f6f29b16c3a2:initial:79% -->

2026-12-14 00:45 UTC — Final 79%, needs-decomposition. Ledger only; no implementation edits, tests or deviations. Both outcomes remain. Assign trusted source continuity first with inherited-openai-responses captures, then managed OAuth refusal with sidetask-responses captures using that trusted classification. Blocker: combined scope.
<!-- implementationsubagent-confidence:da9ddc3b-33ba-4197-a730-f6f29b16c3a2:final:79% -->

## A2f-1 — literal source continuity (in progress)

2026-12-14 00:49 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single bounded source gate with storage factories, existing per-send proof and synthetic three-file Vitest checks. Ledger only. Next verify resolver paths and implement; no deviations or blockers.
<!-- implementationsubagent-confidence:4be4f3a9-1560-49fa-9a74-e45881c439e0:initial:89% -->

2026-12-14 00:50 UTC — Milestone 1, 87%. Added factory-only literal stamps in `packages/coding-agent/src/core/{auth-storage,runtime-credentials}.ts` with memory write generations and file content/stat checks. Model-runtime edit matcher rejected a duplicate before application; retry with exact context, then add negative captures. No blockers.
<!-- implementationsubagent-confidence:4be4f3a9-1560-49fa-9a74-e45881c439e0:milestone-1:87% -->

2026-12-14 00:52 UTC — Milestone 2, 88%. Updated `packages/coding-agent/src/core/model-runtime.ts` before/after auth and at dispatch; added negative source cases in `packages/coding-agent/test/inherited-openai-responses.test.ts` including late replacement and same-bearer retry/tool turns. Run supplied three-file check next.
<!-- implementationsubagent-confidence:4be4f3a9-1560-49fa-9a74-e45881c439e0:milestone-2:88% -->

2026-12-14 00:52 UTC — Milestone 3, 92%. Three focused files passed 91/91 and source whitespace clean. Next tighten missing-key handling, preserve existing retry callback coverage and simplify fixture typing, then repeat. No blockers.
<!-- implementationsubagent-confidence:4be4f3a9-1560-49fa-9a74-e45881c439e0:milestone-3:92% -->

2026-12-14 00:52 UTC — Milestone 4, 92%. Pinned backing methods, required resolved key, moved final source checks after other callback-sensitive checks and asserted both late retry checks. Final focused validation next.
<!-- implementationsubagent-confidence:4be4f3a9-1560-49fa-9a74-e45881c439e0:milestone-4:92% -->

2026-12-14 00:52 UTC — Final A2f-1 (completed), 93%. From `packages/coding-agent`, `node "$(git rev-parse --show-toplevel)/node_modules/vitest/dist/cli.js" --run test/inherited-openai-responses.test.ts test/sidetask-responses.test.ts test/inherited-destination.test.ts` passed 91/91; scoped source whitespace clean. Only `src/core/{auth-storage,runtime-credentials,model-runtime}.ts`, `test/inherited-openai-responses.test.ts` and ledger changed. Controlled Node captures verify normal parent answers and no disallowed child dispatch for dynamic sources, untrusted stores, replacements including synchronous late retry, rotation and restored same bearer on tool turn. Conservative whole-store generations can also reject unrelated writes. No live credentials, paid calls, deviations or blockers. OAuth messaging and root check left to parent outside focused scope. Minimum 87%.
<!-- implementationsubagent-confidence:4be4f3a9-1560-49fa-9a74-e45881c439e0:final:93% -->

## A2f-2 — managed ChatGPT refusal (in progress)

2026-12-14 00:53 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single diagnostic scoped to stock parent evidence, with existing intercepted managed requests and focused three-file Vitest validation. Ledger only; no blockers or deviations.
<!-- implementationsubagent-confidence:c12f6ba4-7efe-46ae-8d69-a73dffc150bc:initial:90% -->

2026-12-14 00:55 UTC — Milestone 1, 88%. `packages/coding-agent/src/core/{model-runtime,subagents/selected-context}.ts` now attach a refusal-only flag separately from destinations, checking trusted OAuth, stock send and current issuer. Next add managed positive and generic controls, then execute focused checks.
<!-- implementationsubagent-confidence:c12f6ba4-7efe-46ae-8d69-a73dffc150bc:milestone-1:88% -->

2026-12-14 00:55 UTC — Milestone 2, 83%. Added managed captures in `packages/coding-agent/test/sidetask-responses.test.ts`. Focused check 195 passed, 2 failed: earlier selected and fork guards return distinct generic refusals. Trace guards with debugger and check in-scope runtime seam.
<!-- implementationsubagent-confidence:c12f6ba4-7efe-46ae-8d69-a73dffc150bc:milestone-2:83% -->

2026-12-14 00:56 UTC — Milestone 3, 76%. Confirmed debugger finding at `packages/coding-agent/src/core/agent-session.ts:496`: getIssuedContext drops snapshots without destination authority. Managed fork also checks physical at `subagents/foreground.ts:194`. Cannot broaden issuedForInheritance (also used at model-runtime.ts:1007) or give OAuth a physical destination. Need permission for diagnostic routing before admission outside approved paths. Stopped.
<!-- implementationsubagent-confidence:c12f6ba4-7efe-46ae-8d69-a73dffc150bc:milestone-3:76% -->

2026-12-14 00:56 UTC — Final A2f-2 blocked, 76%. Partial changes retained only in `packages/coding-agent/src/core/{model-runtime,subagents/selected-context}.ts`, `packages/coding-agent/test/sidetask-responses.test.ts` and ledger. Assigned three-file Vitest 195/197 passed including explicit and opposite-shape control; both managed refusals had zero sends but still generic. No additional edits or checks. Parent must approve earlier diagnostic routing, verify actual receipt and rerun focused suite. No authority changes or deviations.
<!-- implementationsubagent-confidence:c12f6ba4-7efe-46ae-8d69-a73dffc150bc:final:76% -->

## Parent checkpoint after A2f-2 — draft, not release approval

The first A2f assignment stopped without source edits (two outcomes). The run fenced subsequent implementation; A2f-1 succeeded on a fresh user turn. A2f-2's handoff remains rejected. Parent reproduced the two generic diagnostics, inspected the partial changes and moved the fixed refusal to `AgentSession.getIssuedContext` before the authority check. No OAuth snapshot becomes a destination. Detached preflight relays only the fixed message; unrelated errors remain sanitized. Removed the unreachable downstream guard. Added manual and detached OAuth refusal cases alongside selected and fork. Fixed temporary fixture paths, directory listing typing, static test imports and the literal environment template fixture.

Parent checks: 15 focused coding-agent Vitest files (HF_TOKEN absent in subprocess), 622 passed and one skipped; `npm run check` and `git diff --check` passed. No live inference. The earlier missing-output guarantee remains unresolved: Sign in with ChatGPT omits `max_output_tokens`, and local model metadata cannot enforce a server cap including reasoning. Explicit worked; inherited requests refused with no child transmission. Stored literal API-key inheritance exercised only in intercepted Node sessions. Standalone Bun, privacy blocker recheck and 2B remain outstanding. Do not mark A2f-2 accepted from these notes. Resume with bounded verification of its earlier admission and refusal paths in a new user-directed run before advancing.

## Owner-directed scope change — 2A deferred, proceed directly to B1

Supersedes the preceding resume instruction. No 2A acceptance or support claimed. Reversed only this session's 2A changes and checked the deferred patch against baseline; retained the independent A0 sidetask prompt test. No new inheritance on either path. Owner prefers explicit context plus fresh read-only research. §1 amended accordingly; no changes to shipped 1.9.2 inheritance controls.

## B1 — inert Markdown definition parser

2026-12-14 01:14 UTC — Initial 92%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single pure parser with installed YAML AST checks and isolated Vitest path; no runtime dependencies needed beyond YAML. Ledger only so far. Next implement parser and tests. No blockers or deviations; reservations deferred to B2.
<!-- implementationsubagent-confidence:e013c43e-3ede-4cd6-bc6d-753eeb36a874:initial:92% -->

2026-12-14 01:15 UTC — Milestone 1, 91%. Added `packages/coding-agent/src/core/subagents/custom-definition.ts` with fatal decoding, strict node allowlist, metadata sanitization and immutable result. Focused boundary, inertness and rejection fixtures next.
<!-- implementationsubagent-confidence:e013c43e-3ede-4cd6-bc6d-753eeb36a874:milestone-1:91% -->

2026-12-14 01:16 UTC — Milestone 2, 92%. Added `packages/coding-agent/test/custom-definition.test.ts` including owner sample, byte and character boundaries, inert Markdown, strict schema and hostile YAML controls. Parser also rejects Windows device basenames across platforms. Ready for supplied focused validation; no blockers or deviations.
<!-- implementationsubagent-confidence:e013c43e-3ede-4cd6-bc6d-753eeb36a874:milestone-2:92% -->

2026-12-14 01:16 UTC — Final B1 completed, 94%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/custom-definition.test.ts` passed 35/35, covering valid and invalid definitions and generic failure messages. No loader, registration or execution code added. Only the two named files and this ledger changed. No deviations or blockers. Stopped at focused test; catalog and reserved native names remain B2. Minimum 91%.
<!-- implementationsubagent-confidence:e013c43e-3ede-4cd6-bc6d-753eeb36a874:final:94% -->

Parent format correction: the worker placed its initial marker after the final marker, causing machine rejection. Moved the existing initial marker to its corresponding entry; no changes to scores or claims. Re-evaluated the recorded completed report with `parseImplementationConfidenceCheckpoints`, `evaluateImplementationConfidence` and `isImplementationHandoffAccepted` from `implementation-piece.ts`: four checkpoints, minimum 91%, corrected handoff accepted. Parent corrected test import extension and fixture lint. `npm run check` passed; five focused files passed 143/143 including parser, cold start, sidetask baseline, selected and inherited-destination tests.

**Resume B2a in a fresh user run.** The original rejection remains in `SubagentTaskManager.rejectedRuns` for this run, despite the corrected ledger. No B2 changes yet. First assign just the bounded catalog loader in `subagents/custom-catalog.ts` plus its tests. Accept effective scope, parent agentDir, optional authorized projectRoot and host reserved names; no project reads without the grant. Separate host trust wiring: `project-model.ts` determines the nearest Git root; `trust-manager.ts` may grant only a descendant. Require root coverage, not just `projectTrusted`. Keep the initial confidence marker before all milestones when appending each new piece.

## B2a — bounded Markdown catalog loader (blocked)

2026-12-14 01:23 UTC — Initial 79%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Loader scope is bounded, but required filesystem validation needs temporary directories outside the checkout (§9 and assignment). Worker instructions prohibit writes outside the repository, including creating those fixtures. No permitted path to the required validation; stopped before code edits.
<!-- implementationsubagent-confidence:82f199fe-5df1-44f8-8e9e-4760708eed6c:initial:79% -->

2026-12-14 01:23 UTC — Final 79%, blocked. Ledger only; no implementation, validation or deviations. Reassign with a worker policy permitting isolated test-owned temporary directories outside the repository and their cleanup. All B2a code and tests remain.
<!-- implementationsubagent-confidence:82f199fe-5df1-44f8-8e9e-4760708eed6c:final:79% -->

Parent inspected the B2a ledger-only stop. Scope correction: **worker validation must use in-memory filesystem mocks only** for B2a. No out-of-repository writes by workers. Parent owns all real filesystem integration checks in §9, including out-of-checkout temporary directories. Same-run retry was fenced before starting. Next fresh run: delegate the B2a loader with mocked unit tests only. Do not require worker to run the isolation test.

Parent added `packages/coding-agent/test/custom-agent-isolation.test.ts` and verified the baseline in temporary roots: the example loader sees only its own two files, with `tools: []` interpreted as defaults, whereas the native parser preserves an empty tool list. 36 tests passed across isolation and definition files, and root `npm run check` passed. The reverse loader isolation check must be added by the parent after B2a; no native discovery code is present yet.

**B2a recovery after source restart:** The owner changed the implementation worker rule to permit isolated test-owned temporary directories with cleanup. This supersedes the mock-only workaround above. Use fresh test fixtures under the OS temp directory outside the checkout per §9. The parent still owns the two-loader integration test.

## B2a — native Markdown catalog (fresh run)

2026-12-14 01:41 UTC — Initial 90%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Standalone loader using the existing frozen parser, isolated temporary roots and two-file Vitest validation now permitted. Ledger only; no deviations or blockers. Next implement scope, file checks and immutable lookup.
<!-- implementationsubagent-confidence:a4e7d9ba-8db4-458f-9910-3388411c773f:initial:90% -->

2026-12-14 01:42 UTC — Milestone 1, 89%. Added `packages/coding-agent/src/core/subagents/custom-catalog.ts` with canonical directory checks, bounded candidate enumeration and descriptor reads, immutable source-qualified entries and sanitized diagnostics. Next exercise real roots and controlled file swaps in Vitest. No blockers.
<!-- implementationsubagent-confidence:a4e7d9ba-8db4-458f-9910-3388411c773f:milestone-1:89% -->

2026-12-14 01:44 UTC — Milestone 2, 90%. Added `packages/coding-agent/test/custom-catalog.test.ts` with isolated OS temp fixtures, case ambiguity simulation, file swap and I/O probes. Ready for supplied two-file command; no blockers or deviations.
<!-- implementationsubagent-confidence:a4e7d9ba-8db4-458f-9910-3388411c773f:milestone-2:90% -->

2026-12-14 01:44 UTC — Milestone 3, 93%. Assigned Vitest passed 44/44 including nine catalog cases. Checked installed Dirent typing for simulated alternate spelling. Next tighten directory snapshot check before enumeration and verify post-open replacement before final rerun.
<!-- implementationsubagent-confidence:a4e7d9ba-8db4-458f-9910-3388411c773f:milestone-3:93% -->

2026-12-14 01:44 UTC — Milestone 4, 93%. Directory snapshot now checked before opening as well as after loading; expanded replacement test to cover a swapped path with the original descriptor open. Final focused rerun next.
<!-- implementationsubagent-confidence:a4e7d9ba-8db4-458f-9910-3388411c773f:milestone-4:93% -->

2026-12-14 01:44 UTC — Final B2a completed, 94%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/custom-catalog.test.ts test/custom-definition.test.ts` passed 45/45. Ten catalog cases cover no-access gates, missing and failed roots, identity, frozen summaries, diagnostics, collisions, links, limits and swaps before and after open. Case collision simulated; no separate Windows execution. Changed only `packages/coding-agent/src/core/subagents/custom-catalog.ts`, `packages/coding-agent/test/custom-catalog.test.ts` and this ledger. No deviations, blockers or remaining B2a work. Host grants/settings and example integration separate. Minimum 89%.
<!-- implementationsubagent-confidence:a4e7d9ba-8db4-458f-9910-3388411c773f:final:94% -->

## B2a hardening — authorized directory snapshot

2026-12-14 01:50 UTC — Initial 89%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. One bounded enumeration boundary; existing synchronous filesystem spies and isolated roots support deterministic swap, ambiguity and limit checks in the assigned three-file run. Ledger only; no blockers or deviations.
<!-- implementationsubagent-confidence:5e65e0b3-433c-449e-871d-88a77b3406ff:initial:89% -->

2026-12-14 01:51 UTC — Milestone 1, 88%. `packages/coding-agent/src/core/subagents/custom-catalog.ts` now pins first directory stats, rechecks around enumeration and file opens, stages diagnostics and entries, bounds all dirents, rejects overflow and detects example profile overlap by identity. Next add deterministic tests and check alias continuity. No blockers.
<!-- implementationsubagent-confidence:5e65e0b3-433c-449e-871d-88a77b3406ff:milestone-1:88% -->

2026-12-14 01:52 UTC — Milestone 2, 89%. Expanded `packages/coding-agent/test/custom-catalog.test.ts` with redirected base, opening, listing, overflow, candidate and late-publication swaps plus exact limits, aliases and profile overlap. Recheck noncanonical base paths in loader. Ready for assigned focused execution; no blockers.
<!-- implementationsubagent-confidence:5e65e0b3-433c-449e-871d-88a77b3406ff:milestone-2:89% -->

2026-12-14 01:53 UTC — Milestone 3, 92%. Assigned Vitest command passed 62/62. Next close the in-place file growth window before publication, simplify base initialization and recheck profile overlap through publication; repeat focused validation.
<!-- implementationsubagent-confidence:5e65e0b3-433c-449e-871d-88a77b3406ff:milestone-3:92% -->

2026-12-14 01:53 UTC — Milestone 4, 91%. Added final bounded regular-file identity verification, sticky chain checks including profile overlap and late growth regression in the two approved files. Final three-file rerun next; no blockers or deviations.
<!-- implementationsubagent-confidence:5e65e0b3-433c-449e-871d-88a77b3406ff:milestone-4:91% -->

2026-12-14 01:53 UTC — Final B2a hardening completed, 93%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/custom-catalog.test.ts test/custom-agent-isolation.test.ts test/custom-definition.test.ts` passed 63/63. Stable paths, exact boundaries, affected-root overflow, swaps, diagnostic suppression and profile aliases exercised in temporary trees. Win32 spelling collisions simulated, not native Windows execution. Revalidation detects observed changes, not atomic isolation. Changed only `packages/coding-agent/src/core/subagents/custom-catalog.ts`, `packages/coding-agent/test/custom-catalog.test.ts` and this ledger. No blockers or deviations. Parent owns example integration, parser and broader checks. Minimum 88%.
<!-- implementationsubagent-confidence:5e65e0b3-433c-449e-871d-88a77b3406ff:final:93% -->

## B2b — global custom agent scope (in progress)

2026-12-14 01:58 UTC — Initial 93%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Existing frozen snapshot validator covers all three boundaries; schema generator and three focused Vitest files give a bounded validation path. Ledger only; no deviations or blockers. Next add preference and fixtures.
<!-- implementationsubagent-confidence:5162915f-3f21-4ed1-8a7f-573d9aa0f4aa:initial:93% -->

2026-12-14 01:58 UTC — Milestone 1, 93%. Updated `packages/coding-agent/src/core/settings-{defaults,schema,manager}.ts`. `npm --prefix packages/coding-agent run generate:schemas` succeeded; only `schemas/settings.schema.json` differs, with the three literals and off default. Next test transaction and schema boundaries.
<!-- implementationsubagent-confidence:5162915f-3f21-4ed1-8a7f-573d9aa0f4aa:milestone-1:93% -->

2026-12-14 01:59 UTC — Milestone 2, 93%. Updated `packages/coding-agent/test/{settings-manager,config-schemas}.test.ts` with custom-only persistence, immutable snapshots, exclusion, invalid inputs, dropped writes and generated schema checks. Ready for focused three-file validation. No blockers or deviations.
<!-- implementationsubagent-confidence:5162915f-3f21-4ed1-8a7f-573d9aa0f4aa:milestone-2:93% -->

2026-12-14 02:00 UTC — Final B2b completed, 94%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/settings-manager.test.ts test/config-schemas.test.ts test/suite/agent-session-runtime.test.ts` passed 123/123. Generated artifact matches. Settings tests verified cold fallback, fresh preflight, saved readback, dormant legacy, independent custom-only scope, project and override exclusion and no default writes. Only six files above and ledger changed. No deviations, blockers or remaining B2b work. Root check left to parent under focused-only scope; no UI, discovery or runtime changes. Minimum 93%.
<!-- implementationsubagent-confidence:5162915f-3f21-4ed1-8a7f-573d9aa0f4aa:final:94% -->

## B2c — generation-bound project authority

2026-12-14 02:05 UTC — Initial 91%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single leaf with existing catalog, reusable Git boundary helper and type-only snapshot; temporary checkout tests and supplied three-file command cover trust and revocation. Ledger only. Next implement generation and tests; no deviations or blockers.
<!-- implementationsubagent-confidence:b87d8788-d586-42b9-bcdf-670addb905ee:initial:91% -->

2026-12-14 02:06 UTC — Milestone 1, 90%. Added `packages/coding-agent/src/core/subagents/custom-generation.ts` and exported unchanged `findProjectRoot` in `project-model.ts`. Checks canonical boundary before loading and on use; revocation replaces the catalog with global entries before aborting. Next exercise no-access, sticky loss and reload paths in isolated fixtures. No blockers.
<!-- implementationsubagent-confidence:b87d8788-d586-42b9-bcdf-670addb905ee:milestone-1:90% -->

2026-12-14 02:07 UTC — Milestone 2, 91%. Added `packages/coding-agent/test/custom-generation.test.ts` with isolated canonical roots, callbacks, abort listener and filesystem probes. Ready for supplied three-file Vitest check. No blockers or deviations.
<!-- implementationsubagent-confidence:b87d8788-d586-42b9-bcdf-670addb905ee:milestone-2:91% -->

2026-12-14 02:07 UTC — Milestone 3, 93%. Supplied three-file Vitest passed 41/41. Next pin a boundary switch during authorization and settings exception in tests and repeat focused validation. No blockers.
<!-- implementationsubagent-confidence:b87d8788-d586-42b9-bcdf-670addb905ee:milestone-3:93% -->

2026-12-14 02:08 UTC — Milestone 4, 93%. Added authorization-time boundary change and throwing settings callback controls, simplified optional project checks in the generation. Final focused rerun next. No deviations or blockers.
<!-- implementationsubagent-confidence:b87d8788-d586-42b9-bcdf-670addb905ee:milestone-4:93% -->

2026-12-14 02:08 UTC — Final B2c completed, 94%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/custom-generation.test.ts test/custom-catalog.test.ts test/custom-agent-isolation.test.ts` passed 43/43. Verified dormant and ungranted I/O gates, canonical Git file/directory and outside-Git boundaries, sticky revocation, immediate signal cancellation, global preservation, no rescans, disposal and fresh generation. Files: `packages/coding-agent/src/core/subagents/{custom-generation,project-model}.ts`, `packages/coding-agent/test/custom-generation.test.ts` and ledger only. Boundary checks detect observed changes, not atomic filesystem isolation. No blockers, deviations or remaining B2c work. Parent owns host integration and root check. Minimum 90%.
<!-- implementationsubagent-confidence:b87d8788-d586-42b9-bcdf-670addb905ee:final:94% -->

## B2d — session catalog lifecycle

2026-12-14 02:10 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Bounded lifecycle integration with existing generation API, managed reload fence and four focused Vitest files using faux. Ledger only; next wire SDK and session lifecycle. No deviations or blockers.
<!-- implementationsubagent-confidence:4ddb0c9e-cf43-4128-b706-773317d6caf3:initial:90% -->

2026-12-14 02:13 UTC — Milestone 1, 89%. Wired explicit grant forwarding, lazy discovery, private generation, single-check safe view, revocation and reload disposal in `packages/coding-agent/src/core/{agent-session,agent-session-services,sdk,settings-manager,subagents/load-managed,subagents/custom-generation}.ts`. Next exercise isolated service sessions, file failures and signal cleanup. No blockers or deviations.
<!-- implementationsubagent-confidence:4ddb0c9e-cf43-4128-b706-773317d6caf3:milestone-1:89% -->

2026-12-14 02:14 UTC — Milestone 2, 89%. Added `packages/coding-agent/test/suite/agent-session-custom-catalog.test.ts` with faux service fixtures, no-access checks, failure injection and grant listener assertions. Ready for assigned four-file validation. No deviations or blockers.
<!-- implementationsubagent-confidence:4ddb0c9e-cf43-4128-b706-773317d6caf3:milestone-2:89% -->

2026-12-14 02:15 UTC — Milestone 3, 92%. Assigned four-file Vitest passed 74/74. Next check synchronous trust loss inside authorization, startup rollback and final formatting before repeating the focused check. No blockers.
<!-- implementationsubagent-confidence:4ddb0c9e-cf43-4128-b706-773317d6caf3:milestone-3:92% -->

2026-12-14 02:16 UTC — Milestone 4, 92%. Rechecked settings trust after the host callback and added callback downgrade and startup failure tests. Final assigned four-file validation next; no blockers or deviations.
<!-- implementationsubagent-confidence:4ddb0c9e-cf43-4128-b706-773317d6caf3:milestone-4:92% -->

2026-12-14 02:17 UTC — Final B2d completed, 94%. From `packages/coding-agent`, `env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-catalog.test.ts test/suite/agent-session-runtime.test.ts test/managed-cold-start.test.ts test/custom-generation.test.ts` passed 76/76. Verified explicit service/SDK grants, disabled and worker isolation, sanitized snapshots, reserved names, immediate sticky revocation, frozen reload, I/O veto, rollback, legacy and shutdown cleanup. Only six core files and one test named above plus ledger changed. No blockers, implementation deviations or remaining B2d work. Parent owns root check outside focused validation; CLI and invocation remain separate. Minimum 89%.
<!-- implementationsubagent-confidence:4ddb0c9e-cf43-4128-b706-773317d6caf3:final:94% -->

## Parent verification — B2a–d, CLI authorization pending

Source restart confirmed fresh test-owned directories work. Reviewed accepted handoffs, ledgers and diffs, repeated each focused run. Integrated both loaders in `test/custom-agent-isolation.test.ts`. Independent review exposed directory-identity, alias, overflow and YAML hazards. After the directory hardening piece, bounded lexer work before composition, rejected YAML debug-output modes, malformed tags and invalid Unicode. The blocker follow-up found a grant/catalog checkout swap, a truthy Promise authorization and example-loader aliases. Bound the first observed directory to the authorization identity before project discovery, required exact boolean approval and excluded resolved native definitions from the example loader. Added regression controls for all three, including a directory swap during global loading and actual aliased example roots. `npm run check` and `git diff --check` passed. Fifteen focused files (custom-* and suite/agent-session-custom-catalog, settings-manager, config-schemas, suite/agent-session-runtime, managed-cold-start, suite/agent-session-subagents, suite/agent-session-sidetask-baseline, readsubagent-mcp, implementation-handoff, inherited-destination, sidetask-selected) passed 743 with 1 skip, HF_TOKEN absent in test subprocess. No Windows or standalone verification yet.

Remaining B2 host decision: existing trust.json booleans cannot distinguish explicit user trust from remembered extension and implicit reload decisions. `main.ts` does not yet supply a CLI/RPC grant. Do not promote projectTrusted or a bare saved true to explicit project role authorization. No dispatcher, manual commands or custom worker yet. 2A remains deferred.

## B2e-1 — Option A project grant adapter

2026-12-14 02:50 UTC — Initial 91%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Owner amendment permits saved trust. Single adapter, generation cleanup seam and isolated four-file Vitest run are bounded and feasible. Ledger only; no blockers or deviations. Next implement read-only checks and live profile notifications.
<!-- implementationsubagent-confidence:cb27eea8-b526-464b-a9cc-3913b86e9393:initial:91% -->

2026-12-14 02:51 UTC — Milestone 1, 90%. Added `createCustomAgentProjectAuthorizer`, strict lock-free snapshot and profile notifications in `packages/coding-agent/src/core/trust-manager.ts`; `src/core/subagents/custom-generation.ts` subscribes only after catalog creation and releases on revoke. Next verify flags, malformed inputs, live signals and cleanup. No blockers.
<!-- implementationsubagent-confidence:cb27eea8-b526-464b-a9cc-3913b86e9393:milestone-1:90% -->

2026-12-14 02:52 UTC — Milestone 2, 91%. Added `packages/coding-agent/test/custom-project-trust.test.ts` with isolated checkout/profile tests including timestamp, veto, alias, withdrawal and cross-instance signal checks. Ready for supplied validation; no blockers or deviations.
<!-- implementationsubagent-confidence:cb27eea8-b526-464b-a9cc-3913b86e9393:milestone-2:91% -->

2026-12-14 02:53 UTC — Milestone 3, 93%. Assigned four files passed 44/44. Next key notifications by canonical profile directory so the first saved denial also reaches a session-only grant through an alias before trust.json exists; add regression and rerun.
<!-- implementationsubagent-confidence:cb27eea8-b526-464b-a9cc-3913b86e9393:milestone-3:93% -->

2026-12-14 02:53 UTC — Milestone 4, 93%. Profile key now resolves the directory independently of trust.json. Added alias first-write signal test. Final focused validation next; no blockers or deviations.
<!-- implementationsubagent-confidence:cb27eea8-b526-464b-a9cc-3913b86e9393:milestone-4:93% -->

2026-12-14 02:53 UTC — Final B2e-1 completed, 94%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/custom-project-trust.test.ts test/custom-generation.test.ts test/trust-manager.test.ts test/suite/agent-session-custom-catalog.test.ts` passed 45/45. Isolated checks cover exact/inherited and session grants, missing, malformed, narrower, unrelated and denied trust, unchanged profile timestamps, immediate sticky project-only revocation across instances, alias first write, external withdrawal and cleanup. Changed only `packages/coding-agent/src/core/{trust-manager,subagents/custom-generation}.ts`, `packages/coding-agent/test/custom-project-trust.test.ts` and ledger. No deviations or blockers. CLI/resolver integration and root check remain with parent; no Windows run. Minimum 90%.

## B2e-2 — CLI/RPC Option A integration

2026-12-14 02:54 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single shared factory, existing grant adapter and isolated source CLI subprocess precedent support focused four-file verification. Ledger only; no blockers or deviations. Next trace trust provenance and wire the factory.
<!-- implementationsubagent-confidence:bfd09376-f466-4a5b-8607-9b2df0c55ca4:initial:90% -->

2026-12-14 02:55 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/{main,core/project-trust}.ts` with a prompt-only notification and separate runtime authorization. Settings reload refreshes global policy; defer default evaluation to generation creation. Next add source probes and resolver controls. No blockers.
<!-- implementationsubagent-confidence:bfd09376-f466-4a5b-8607-9b2df0c55ca4:milestone-1:89% -->

2026-12-14 02:57 UTC — Milestone 2, 89%. Deferred default evaluation, retained canonical session prompt authorizer separately. Added `packages/coding-agent/test/custom-project-trust-cli.test.ts` with isolated print and RPC probes and direct resolver selections. Run assigned four-file validation next. No blockers or deviations.
<!-- implementationsubagent-confidence:bfd09376-f466-4a5b-8607-9b2df0c55ca4:milestone-2:89% -->

2026-12-14 02:57 UTC — Milestone 3, 92%. Assigned four files passed 30/30 including actual RPC get_state and print session_start. Next exercise a session cwd distinct from process cwd, tidy new code formatting and repeat focused run. No blockers.
<!-- implementationsubagent-confidence:bfd09376-f466-4a5b-8607-9b2df0c55ca4:milestone-3:92% -->

2026-12-14 02:59 UTC — Milestone 4, 92%. Bound explicit flag authorizer to runtime cwd without obtaining a grant, added resumed cwd allow and veto cases. Final assigned four-file validation next. No blockers or deviations.
<!-- implementationsubagent-confidence:bfd09376-f466-4a5b-8607-9b2df0c55ca4:milestone-4:92% -->

2026-12-14 02:59 UTC — Final B2e-2 completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/custom-project-trust-cli.test.ts test/project-trust-saved-decision.test.ts test/custom-project-trust.test.ts test/managed-cold-start.test.ts` passed 32/32. Source print/RPC, resumed cwd, saved/inherited, explicit defaults, flags, narrower grants, implicit and extension decisions, dormant scopes, unchanged profile settings and trust verified. Prompt selection tested at resolver, live withdrawal at adapter, not via interactive TUI. Changed only `packages/coding-agent/src/{main,core/project-trust}.ts`, `packages/coding-agent/test/custom-project-trust-cli.test.ts` and ledger. No remaining piece work, deviations or blockers. Root check left to parent per focused scope. Minimum 89%.
<!-- implementationsubagent-confidence:bfd09376-f466-4a5b-8607-9b2df0c55ca4:final:93% -->
<!-- implementationsubagent-confidence:cb27eea8-b526-464b-a9cc-3913b86e9393:final:94% -->

## B2e-3 — same-process automatic trust writes

2026-12-14 03:08 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Two identified automatic writers share one locked persistence path; source CLI probes and isolated generation fixtures support focused validation. Preliminary version probe timed out from redundant version calls; Node and Vitest present. Ledger only. Next preserve previous custom authority separately from ordinary writes. No blockers.
<!-- implementationsubagent-confidence:7b72f13c-e895-4e42-9706-f605817d0444:initial:89% -->

2026-12-14 03:09 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/core/{trust-manager,project-trust}.ts` and only the reload save call in `src/modes/interactive/interactive-mode.ts`. Profile-local exclusions retain prior denial vs absence, published after write before notification. Next test repeated writes, inherited trust, explicit saves and source CLI.
<!-- implementationsubagent-confidence:7b72f13c-e895-4e42-9706-f605817d0444:milestone-1:89% -->

2026-12-14 03:09 UTC — Milestone 2, 90%. Added `packages/coding-agent/test/custom-project-trust{,-cli}.test.ts` cases for CLI remember, cross-process persistence, profile aliases, repeated reloads, explicit decisions and listener timing. Formatted helper signature. First ledger replacement was a no-op, corrected here. Ready for assigned four-file run.
<!-- implementationsubagent-confidence:7b72f13c-e895-4e42-9706-f605817d0444:milestone-2:90% -->

2026-12-14 03:10 UTC — Final B2e-3 completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/custom-project-trust-cli.test.ts test/custom-project-trust.test.ts test/project-trust-saved-decision.test.ts test/trust-manager.test.ts` passed 41/41. Real source CLI respected prior approvals and withheld project discovery on missing or denied trust while saving ordinary true. Equivalent isolated reload writes verified repeated generations, alias notifications and fresh explicit approval, not interactive TUI execution. Only five named files plus ledger changed. No implementation deviations, blockers or remaining piece work. Parent owns root check, default refresh and duplicate inputs. Minimum 89%.
<!-- implementationsubagent-confidence:7b72f13c-e895-4e42-9706-f605817d0444:final:93% -->

Parent correction: the initial 89% entry lacked its machine-readable marker. Restored the marker from that entry; scores and original evidence unchanged. The original automated handoff was rejected for this format error. Re-ran the repository's checkpoint parser, confidence evaluation and handoff acceptance with the corrected entry and original report: 4 markers, minimum 89%, handoffAccepted=true.

## Parent verification — B2e, Option A

The owner chose existing project trust without a second prompt. This supersedes the pending CLI policy decision in B2a–d. Reviewed all three adapter/host handoffs, tests, diffs and ledger and reran their focused checks. Source CLI and RPC probes cover saved, inherited, denied, absent, narrower and remembered decisions with isolated temporary profiles. No model calls or developer profile changes. Corrected review findings: consult the current on-disk global default instead of retaining stale `always` through reload; mask automatic allows before ancestor lookup so subsequent withdrawal still applies; reject conflicting JSON keys on grant and before trust-file rewrites. The narrow review follow-up's unrelated automatic-save bypass now has a passing regression for both ordinary and automatic saves. Documented the policy in `packages/coding-agent/docs/security.md`.

Final validation: root `npm run check`, `git diff --check`, 22 focused coding-agent Vitest files passed (798 tests passed, one skipped; `HF_TOKEN` unset only in the subprocess). Interactive selection and reload evaluated via resolver/session tests; no live TUI or standalone verification yet. B2 discovery is in place. No new inheritance. B3 worker binding/execution, B4–B7 invocation, UI and release gates remain.

## B3a — explicit assignment and advisory contract

2026-12-14 04:08 UTC — Initial 91%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single unregistered contract with existing sidetask schema and report seams, synthetic runner and focused three-file validation. Ledger only; next share literal fields and report helpers. No blockers or deviations.
<!-- implementationsubagent-confidence:5ffbeee0-dade-421c-9c4a-99b391d9745a:initial:91% -->

2026-12-14 04:09 UTC — Milestone 1, 90%. Updated `packages/coding-agent/src/core/subagents/sidetask.ts` and added `custom-agent.ts` beside it. Literal schema, shared report and bounded declaration implemented without host registration. Next cover runner failures, malformed input and boundary behavior in focused tests. No blockers.
<!-- implementationsubagent-confidence:5ffbeee0-dade-421c-9c4a-99b391d9745a:milestone-1:90% -->

2026-12-14 04:11 UTC — Milestone 2, 90%. Added `packages/coding-agent/test/custom-agent.test.ts`, isolated exposed report schemas from validation and handled synchronous as well as rejected runner errors. Ready for assigned three-file Vitest check. No blockers or deviations.
<!-- implementationsubagent-confidence:5ffbeee0-dade-421c-9c4a-99b391d9745a:milestone-2:90% -->

2026-12-14 04:11 UTC — Milestone 3, 93%. Assigned three files passed 20/20, including sidetask worker and baseline. Next tighten exact declaration budget coverage and format the new code before final rerun. No blockers.
<!-- implementationsubagent-confidence:5ffbeee0-dade-421c-9c4a-99b391d9745a:milestone-3:93% -->

2026-12-14 04:12 UTC — Milestone 4, 92%. Added exact combined UTF-8 declaration threshold and one-byte overflow, explicit own-field guard and readability edits. Final supplied three-file check next; no blockers or deviations.
<!-- implementationsubagent-confidence:5ffbeee0-dade-421c-9c4a-99b391d9745a:milestone-4:92% -->

2026-12-14 04:12 UTC — Final B3a completed, 94%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/custom-agent.test.ts test/sidetask-worker.test.ts test/suite/agent-session-sidetask-baseline.test.ts` passed 20/20. Verified explicit assignment and enabled IDs, declaration and report byte boundaries, human truncation, structured blockers, progress, abort, sanitized failures and sidetask baseline. Changed only `packages/coding-agent/src/core/subagents/{sidetask,custom-agent}.ts`, `packages/coding-agent/test/custom-agent.test.ts` and ledger. No deviations or blockers. Synthetic runner only; role body binding, host execution, registration and broader checks remain separate. Minimum 90%.
<!-- implementationsubagent-confidence:5ffbeee0-dade-421c-9c4a-99b391d9745a:final:94% -->

## B3b — physical route and source-bound global overrides

2026-12-14 04:13 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single selection boundary using existing runtime availability and SDK clamping, with isolated temporary profiles and supplied two-file validation. Ledger only; next implement selection and persistence. No deviations or blockers.
<!-- implementationsubagent-confidence:8cba0987-2c3b-4880-b857-23b302ecdbe4:initial:90% -->

2026-12-14 04:15 UTC — Milestone 1, 89%. Added `packages/coding-agent/src/core/subagents/custom-model.ts` using parent availability, source-hashed bounded profiles and atomic replacement. Next test independent field selection, stale records and filesystem negatives; no blockers.
<!-- implementationsubagent-confidence:8cba0987-2c3b-4880-b857-23b302ecdbe4:milestone-1:89% -->

2026-12-14 04:16 UTC — Milestone 2, 90%. Added `packages/coding-agent/test/custom-model.test.ts` with isolated catalogs, synthetic availability, redirected files and failed publication cases. Ready for assigned two-file Vitest run. No deviations or blockers.
<!-- implementationsubagent-confidence:8cba0987-2c3b-4880-b857-23b302ecdbe4:milestone-2:90% -->

2026-12-14 04:16 UTC — Milestone 3, 92%. Assigned two-file Vitest passed 36/36. Next guard creation under redirected ancestors and cleanup identity, exercise both, and rerun focused checks. No blockers.
<!-- implementationsubagent-confidence:8cba0987-2c3b-4880-b857-23b302ecdbe4:milestone-3:92% -->

2026-12-14 04:17 UTC — Milestone 4, 92%. Guarded missing-base creation and temporary-file cleanup, with redirected ancestor and replacement tests. Final assigned two-file rerun next. No deviations or blockers.
<!-- implementationsubagent-confidence:8cba0987-2c3b-4880-b857-23b302ecdbe4:milestone-4:92% -->

2026-12-14 04:17 UTC — Final B3b completed, 93%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/custom-model.test.ts test/custom-catalog.test.ts` passed 38/38. Verified physical selection, clamping, unavailable/virtual refusal, independent fields and resets, scope/checkout/digest isolation, malformed or redirected profiles, atomic failure cleanup and no default writes. Only `packages/coding-agent/src/core/subagents/custom-model.ts`, `packages/coding-agent/test/custom-model.test.ts` and this ledger changed. Synthetic runtime snapshot; filesystem checks detect observed changes, not atomic isolation from concurrent directory replacement. No deviations or blockers. Host capture, CLI, Windows verification and root check separate. Minimum 89%.
<!-- implementationsubagent-confidence:8cba0987-2c3b-4880-b857-23b302ecdbe4:final:93% -->

## B3c — explicit custom research worker

2026-12-14 04:19 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single execution boundary with shared cleanup, existing SDK worker override and isolated faux fixture supports assigned four-file validation. Ledger only; next bind admission and worker checks. No blockers or deviations.
<!-- implementationsubagent-confidence:65f69b3b-e55e-4fbe-8c6b-bd9c0fe308fe:initial:89% -->

2026-12-14 04:20 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/core/{sdk,subagents/{profile,activity,task-manager}}.ts` for worker-only stream and execution hook, shared restricted loader with optional sidetask files, managed role and receipt label only. Next bind custom selection and per-effect guard in child.ts. No blockers.
<!-- implementationsubagent-confidence:65f69b3b-e55e-4fbe-8c6b-bd9c0fe308fe:milestone-1:89% -->

2026-12-14 04:21 UTC — Milestone 2, 88%. Updated `packages/coding-agent/src/core/subagents/child.ts` to pin route/provider and ceiling, use fresh in-memory services, combine revocation and execution signals, and revalidate on tool and model effects without installing a parent runtime guard. Next exercise real manager and faux sends, including negative cases. No blockers.
<!-- implementationsubagent-confidence:65f69b3b-e55e-4fbe-8c6b-bd9c0fe308fe:milestone-2:88% -->

2026-12-14 04:23 UTC — Milestone 3, 88%. Added `packages/coding-agent/test/custom-worker.test.ts` for faux requests, queue changes, revocation at tool start, usage, no history/persistence, deadline and restrictions. Ready for assigned focused validation; no blockers or deviations.
<!-- implementationsubagent-confidence:65f69b3b-e55e-4fbe-8c6b-bd9c0fe308fe:milestone-3:88% -->

2026-12-14 04:23 UTC — Milestone 4, 92%. Assigned four-file Vitest passed 60/60. Next strengthen queue evidence with independent first worker and same-ID registry/override negatives, check changed lines and repeat focused suite. No blockers.
<!-- implementationsubagent-confidence:65f69b3b-e55e-4fbe-8c6b-bd9c0fe308fe:milestone-4:92% -->

2026-12-14 04:25 UTC — Milestone 5, 91%. Added live registry comparison and sticky denial in child.ts, real override and same-ID drift checks, and required the first queued-control worker to finish successfully. Scoped source diff whitespace clean. Final focused validation next. No blockers or deviations.
<!-- implementationsubagent-confidence:65f69b3b-e55e-4fbe-8c6b-bd9c0fe308fe:milestone-5:91% -->

2026-12-14 04:25 UTC — Final B3c completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/custom-worker.test.ts test/custom-agent.test.ts test/sidetask-worker.test.ts test/subagent-task-manager.test.ts` passed 61/61. Real managed session with faux provider verified explicit-only prompts, text/empty tool ceilings, no delegation or persistence, physical model, override and registry drift, deadline, queue cancellation, tool and later-request withdrawal, one receipt and drain. Sidetask and manager controls passed. Only `packages/coding-agent/src/core/{sdk,subagents/{child,profile,activity,task-manager}}.ts`, `packages/coding-agent/test/custom-worker.test.ts` and ledger changed. No deviations or blockers. Parent owns host bridge, root check and broader specialist tests. No external inference. Minimum 88%.
<!-- implementationsubagent-confidence:65f69b3b-e55e-4fbe-8c6b-bd9c0fe308fe:final:93% -->

## B3d — authenticated custom-agent issuer

2026-12-14 04:29 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single scoped request/result binding, with SDK stream and session rotation seams and existing faux router for focused three-file verification. Ledger only; no blockers or deviations. Next pin the request and verify lookup timing.
<!-- implementationsubagent-confidence:6876cf04-0fea-467d-8c6e-ef3fdde9afff:initial:89% -->

2026-12-14 04:30 UTC — Milestone 1, 88%. Added `packages/coding-agent/src/core/subagents/custom-issuer.ts` and wired `sdk.ts`, `agent-session.ts`: per-owner weak lookup, route snapshots, independent result observer and lifecycle rotation. Next test virtual routing and mutation boundaries with faux. No blockers.
<!-- implementationsubagent-confidence:6876cf04-0fea-467d-8c6e-ef3fdde9afff:milestone-1:88% -->

2026-12-14 04:31 UTC — Milestone 2, 88%. Added `packages/coding-agent/test/suite/agent-session-custom-issuer.test.ts` with alternating virtual dispatch, mutable message and lifecycle controls. Ready for assigned focused validation. No blockers.
<!-- implementationsubagent-confidence:6876cf04-0fea-467d-8c6e-ef3fdde9afff:milestone-2:88% -->

2026-12-14 04:32 UTC — Milestone 3, 92%. Assigned three-file suite passed 27/27, including issue availability at tool start and both physical routes. Next strengthen nested argument and non-session controls and verify final state. No blockers.
<!-- implementationsubagent-confidence:6876cf04-0fea-467d-8c6e-ef3fdde9afff:milestone-3:92% -->

2026-12-14 04:33 UTC — Milestone 4, 91%. Kept only tool type, ID, name and arguments, refused model headers and potentially credential-bearing URL components, added summary, nested assignment and renamed-call controls. Final assigned suite next. No blockers.
<!-- implementationsubagent-confidence:6876cf04-0fea-467d-8c6e-ef3fdde9afff:milestone-4:91% -->

2026-12-14 04:33 UTC — Final B3d completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-issuer.test.ts test/suite/agent-session-custom-catalog.test.ts test/managed-cold-start.test.ts` passed 28/28. Verified custom-only physical routing, thinking, tool-start lookup and fresh snapshots, no history capture, rejection of script/argument/name edits, clones, duplicates, truncated and summary responses, branch/reload/shutdown invalidation, worker and dormant hosts. Only `packages/coding-agent/src/core/{sdk,agent-session,subagents/custom-issuer}.ts`, `packages/coding-agent/test/suite/agent-session-custom-issuer.test.ts` and ledger changed. No blockers or scope deviations. Conservative limitation: no issue for nonempty model headers or userinfo/query/fragment URLs. Parent owns root checks and subsequent dispatch integration. Minimum 88%.
<!-- implementationsubagent-confidence:6876cf04-0fea-467d-8c6e-ef3fdde9afff:final:93% -->

## B4a — direct foreground custom dispatch

2026-12-14 04:35 UTC — Initial 88%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. One direct path via existing managed registration, authenticated issuer and worker with isolated faux five-file verification. Ledger only; no deviations or blockers. Next inspect exact integration seams.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:initial:88% -->

2026-12-14 04:37 UTC — Milestone 1, 87%. Updated `packages/coding-agent/src/core/subagents/{foreground,load-managed,native-loadout}.ts`: host admission, checked one-use direct issuance and manager target, loadout name ownership. Next session wiring, revocation and faux controls; no blockers.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:milestone-1:87% -->

2026-12-14 04:38 UTC — Milestone 2, 86%. Wired registration, strict hooks, candidate publication, refresh and branch exclusions in `packages/coding-agent/src/core/agent-session.ts`. Scoped whitespace check flagged one trailing space in foreground.ts; remove and keep removal references name-only. Next add focused session checks.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:milestone-2:86% -->

2026-12-14 04:40 UTC — Milestone 3, 87%. Added `packages/coding-agent/test/suite/agent-session-custom-foreground.test.ts` for direct SDK provider, ceiling, mutation, collision, reload and grant withdrawal. Scoped source whitespace clean. Ready for supplied five-file check.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:milestone-3:87% -->

2026-12-14 04:40 UTC — Milestone 4, 83%. First check 54/59 passed. Custom worker refused physical model on direct faux requests; startup disposal refresh hit an uninitialized runner. Bounded debugger check of route identity next; guard startup disposal and rerun without weakening source checks.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:milestone-4:83% -->

2026-12-14 04:42 UTC — Milestone 5, 88%. Confirmed debugger finding: harness registers a separate model and `custom-model.ts:193–197` requires the exact snapshot. Used runtime-resolved faux model, cleared failed startup generation before disposal. Rerun 58/59 passed, no unhandled errors; actual worker and parent report now reached. `agent-loop.ts:967–989` emits structuredContent on execution end, not the transcript; assert each at its actual boundary. Next check replay and branch restoration.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:milestone-5:88% -->

2026-12-14 04:43 UTC — Milestone 6, 91%. Five files passed 60/60. Confirmed structured end event, transcript report, one charge, replay refusal and historical read exclusion at resume and navigation. Next cover failed candidate visibility and final focused checks. No blockers.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:milestone-6:91% -->

2026-12-14 04:44 UTC — Milestone 7, 91%. Hardened stale transcript projection and late failed-reload cleanup with a regression fixture. Scoped compiler diagnostics empty before this cleanup; corrected Biome wrapping, all five edited files now clean. Repeat supplied five-file validation and scoped checks.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:milestone-7:91% -->

2026-12-14 04:45 UTC — Final B4a completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-foreground.test.ts test/suite/agent-session-custom-issuer.test.ts test/suite/agent-session-custom-catalog.test.ts test/custom-worker.test.ts test/managed-cold-start.test.ts` passed 61/61. Scoped Biome and whitespace clean, no matching compiler diagnostics on edited paths. Verified custom-only SDK provider declaration, native specialist guidance, worker ceiling, single usage, advisory report, forged/replayed/mutated refusals, exclusion, collision, branch, resume, same-stem revocation and reload boundaries. Changed only `packages/coding-agent/src/core/{agent-session,subagents/{foreground,load-managed,native-loadout}}.ts`, `packages/coding-agent/test/suite/agent-session-custom-foreground.test.ts` and this ledger. No paid inference, scope deviations or blockers. Nested calls denied in this piece; B4b script transport, detached, commands and parent root checks remain separate. Minimum 83%.
<!-- implementationsubagent-confidence:947e5992-1ce8-49a4-a62d-51959f3fbaed:final:93% -->

## B4b — authenticated foreground codemode

2026-12-14 04:46 UTC — Initial 88%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. One nested invocation path with existing source and issuer seams and focused four-file faux validation. Ledger only. Next bind issue and check visibility. No blockers or deviations.
<!-- implementationsubagent-confidence:ffd95e7c-58bc-404b-bec7-d3b2010fe052:initial:88% -->

2026-12-14 04:50 UTC — Milestone 1, 87%. Updated `packages/coding-agent/src/{core/{agent-session,nested-tool-calls,subagents/foreground},extensions/codemode/{identity,execute}}.ts` for script identity, issuer rechecks, one-use route and refreshed projection. Existing inline budget and discovery fallback retained. Next exercise faux nested calls and negative controls. No blockers.
<!-- implementationsubagent-confidence:ffd95e7c-58bc-404b-bec7-d3b2010fe052:milestone-1:87% -->

2026-12-14 04:51 UTC — Milestone 2, 87%. Added `packages/coding-agent/test/suite/agent-session-custom-codemode.test.ts` with both transports, replay, hook mutations, exclusion, revocation and budget discovery. Scoped whitespace clean. Run supplied checks next.
<!-- implementationsubagent-confidence:ffd95e7c-58bc-404b-bec7-d3b2010fe052:milestone-2:87% -->

2026-12-14 04:51 UTC — Milestone 3, 91%. Assigned four files passed 165/165. Tighten execution identity to a private per-execution object rather than retained hook input, add nested and outer ID rewrite cases and verify formatting before final focused rerun. No blockers.
<!-- implementationsubagent-confidence:ffd95e7c-58bc-404b-bec7-d3b2010fe052:milestone-3:91% -->

2026-12-14 04:53 UTC — Milestone 4, 91%. Added per-execution key, live task transport check and expanded mutation tests across both configurations. Scoped Biome clean after formatting, scoped compiler diagnostics empty and source whitespace clean. Repeat assigned check next. No blockers or deviations.
<!-- implementationsubagent-confidence:ffd95e7c-58bc-404b-bec7-d3b2010fe052:milestone-4:91% -->

2026-12-14 04:53 UTC — Final B4b completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-codemode.test.ts test/suite/agent-session-custom-foreground.test.ts test/suite/agent-session-codemode.test.ts test/sidetask-selected.test.ts` passed 176/176. Real sandbox and faux worker exercised custom-only and background-enabled foreground calls, permission intersection, report, replay denial, rewritten script, assignment, identity, fake nesting and direct bypass refusals, dormant catalogs, budget fallback and revocation. Changed only `packages/coding-agent/src/{core/{agent-session,nested-tool-calls,subagents/foreground},extensions/codemode/{identity,execute}}.ts`, `packages/coding-agent/test/suite/agent-session-custom-codemode.test.ts` and ledger. No paid calls, deviations, blockers or remaining B4b work. Detached dispatch and parent root check separate. Minimum 87%.
<!-- implementationsubagent-confidence:ffd95e7c-58bc-404b-bec7-d3b2010fe052:final:93% -->

## B4c — issue authorization hardening (needs-decomposition)

2026-12-14 05:00 UTC — Initial 79%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Three independently testable outcomes: issuing tool ceiling and visibility (`child.ts:247–283`), provider and effective endpoint continuity (`model-runtime.ts:998–1032`), and turn-bound unused grant invalidation (`foreground.ts:140–153,214–218`). Focused tests supplied, but combined assignment exceeds one bounded piece. Stopped before implementation.
<!-- implementationsubagent-confidence:2b8d2dec-aa42-494a-a523-fbe66e8ff213:initial:79% -->

2026-12-14 05:00 UTC — Final 79%, needs-decomposition. Ledger only; no code edits, validation runs or deviations. All three outcomes remain. Assign tool ceiling/visibility first with issuer, foreground, codemode and worker tests, then route continuity with issuer/worker/model tests, then grant lifetime with direct and script replay tests. Blocker: bundled scope.
<!-- implementationsubagent-confidence:2b8d2dec-aa42-494a-a523-fbe66e8ff213:final:79% -->

## B4c-1 — issuing tool permissions (in progress)

2026-12-14 05:04 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. SDK begin and checked foreground admission provide a bounded snapshot path with three focused faux suites. Ledger only; next pin visibility and native names, then exercise hook changes. No deviations or blockers.
<!-- implementationsubagent-confidence:4491dd42-89fc-49fe-b325-66e95583f424:initial:90% -->

2026-12-14 05:05 UTC — Milestone 1, 89%. `packages/coding-agent/src/core/{sdk,agent-session,subagents/{custom-issuer,foreground}}.ts` now capture immutable native names and direct visibility at begin and intersect current authority at admission and rechecks. Existing child ceiling unchanged. Next add live mutation tests. No blockers.
<!-- implementationsubagent-confidence:4491dd42-89fc-49fe-b325-66e95583f424:milestone-1:89% -->

2026-12-14 05:06 UTC — Milestone 2, 89%. Added message_end loadout mutations in `packages/coding-agent/test/suite/agent-session-custom-{foreground,codemode}.test.ts` with child tools and direct denial checks. Ready for focused execution; no blockers.
<!-- implementationsubagent-confidence:4491dd42-89fc-49fe-b325-66e95583f424:milestone-2:89% -->

2026-12-14 05:06 UTC — Milestone 3, 94%. Assigned three files passed 56/56, including the two live mutations and existing nested dispatch. Next wrap changed long lines and repeat focused validation. No deviations or blockers.
<!-- implementationsubagent-confidence:4491dd42-89fc-49fe-b325-66e95583f424:milestone-3:94% -->

2026-12-14 05:06 UTC — Milestone 4, 94%. Split long conditions and SDK arguments, scoped the authority closure to the frozen names rather than the entire issue. Final three-file validation next. No blockers.
<!-- implementationsubagent-confidence:4491dd42-89fc-49fe-b325-66e95583f424:milestone-4:94% -->

2026-12-14 05:07 UTC — Final B4c-1 completed, 96%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-foreground.test.ts test/suite/agent-session-custom-codemode.test.ts test/suite/agent-session-custom-issuer.test.ts` passed 56/56 again. Faux captures verified newly callable read absent from child and formerly hidden direct call denied despite later visible declaration. Existing direct and script controls passed. Only four core files, two tests named above and ledger changed. No deviations or blockers. Provider continuity, grant lifetime and root check remain separate. Minimum 89%.
<!-- implementationsubagent-confidence:4491dd42-89fc-49fe-b325-66e95583f424:final:96% -->

## B4c-2 — custom provider continuity

2026-12-14 05:09 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single dispatch boundary with issuer and prepared request seams and six focused faux suites available. Ledger only; next bind issuing identities and recheck before dispatch. No deviations or blockers.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:initial:89% -->

2026-12-14 05:12 UTC — Milestone 1, 87%. Added issuance and per-request checks in `packages/coding-agent/src/core/{agent-session,sdk,model-runtime,subagents/{child,custom-issuer,foreground}}.ts`. Next keep catalog access private, preserve fail-closed cloning and add live mutation tests. No blockers.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:milestone-1:87% -->

2026-12-14 05:14 UTC — Milestone 2, 87%. Catalog access now private through owner rotation. Added six cases in `packages/coding-agent/test/suite/agent-session-custom-foreground.test.ts` including alternate registration and async auth drift. Run supplied six files next.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:milestone-2:87% -->

2026-12-14 05:14 UTC — Milestone 3, 92%. Assigned six-file Vitest passed 97/97 including the new provider mutation cases and existing nested and sidetask controls. Next check scoped types and formatting and strengthen alternate dispatch evidence before final rerun. No blockers.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:milestone-3:92% -->

2026-12-14 05:14 UTC — Milestone 4, 92%. No compiler diagnostics matching edited paths. Scoped Biome found formatter-only differences in five paths. Next apply formatting only to those paths, assert actual alternate dispatch and repeat focused validation.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:milestone-4:92% -->

2026-12-14 05:14 UTC — Milestone 5, 92%. Added direct alternate stream invocation assertions. Scoped Biome clean on all seven paths and tracked source whitespace clean. Final assigned six-file verification next. No blockers.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:milestone-5:92% -->

2026-12-14 05:15 UTC — Milestone 6, 84%. 96/97 passed; new alternate stream spy saw zero calls despite earlier successful body capture. Bounded debugger investigation of fixture and dispatch followed by recheck next.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:milestone-6:84% -->

2026-12-14 05:16 UTC — Milestone 7, 89%. Confirmed debugger evidence at `model-runtime.ts:1149–1156,1249`: registration schedules refresh which rebuilds the spied instance before issuance. Synchronize alternate fixture on that refresh and repeat original validation. No runtime workaround.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:milestone-7:89% -->

2026-12-14 05:17 UTC — Final B4c-2 completed, 94%. Synchronized the alternate fixture on registration refresh. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-foreground.test.ts test/suite/agent-session-custom-codemode.test.ts test/suite/agent-session-custom-issuer.test.ts test/custom-worker.test.ts test/custom-model.test.ts test/sidetask-worker.test.ts` passed 97/97, final fixture Biome clean. Same-label registration during message_end, tool_call and auth, stream replacement and auth endpoint changes denied without custom transmission. Stable alternate dispatched once, direct, nested and sidetask controls passed. Only six source paths, one test above and ledger changed. No new inheritance or shared guard, deviations or blockers. Root check and grant lifetime separate. Minimum 84%.
<!-- implementationsubagent-confidence:7553c4df-7de9-49e6-a9c1-0ebf9801332b:final:94% -->

## B4c-3 — unconsumed custom grants (in progress)

2026-12-14 05:18 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single lifetime boundary, identifiable request signal and turn hooks, three faux suites available for regression checks. Ledger only; no deviations or blockers.
<!-- implementationsubagent-confidence:02da6387-be1c-40b2-a7bf-1c61c59c28b9:initial:89% -->

2026-12-14 05:21 UTC — Milestone 1, 88%. Changed `packages/coding-agent/src/core/{agent-session,subagents/{custom-issuer,foreground}}.ts` to expire admission separately from route evidence at turn/run boundaries, check caller and request abort and exclude base overrides. Next verify replay with retained inputs and skipped execution. No blockers.
<!-- implementationsubagent-confidence:02da6387-be1c-40b2-a7bf-1c61c59c28b9:milestone-1:88% -->

2026-12-14 05:21 UTC — Milestone 2, 89%. Added abort and post-authorization skip controls to `packages/coding-agent/test/suite/agent-session-custom-{foreground,codemode}.test.ts`. Ready for assigned three-suite verification. No blockers.
<!-- implementationsubagent-confidence:02da6387-be1c-40b2-a7bf-1c61c59c28b9:milestone-2:89% -->

2026-12-14 05:22 UTC — Milestone 3, 92%. Assigned Vitest passed 66/66. Next verify the settled turn before another request and an abort after publication while the turn is still open. No blockers.
<!-- implementationsubagent-confidence:02da6387-be1c-40b2-a7bf-1c61c59c28b9:milestone-3:92% -->

2026-12-14 05:22 UTC — Milestone 4, 92%. Added independent caller abort control and finishTurn assertion for inactive but readable script evidence. Wrapped long line in session. Final focused validation next. No deviations or blockers.
<!-- implementationsubagent-confidence:02da6387-be1c-40b2-a7bf-1c61c59c28b9:milestone-4:92% -->

2026-12-14 05:22 UTC — Final B4c-3 completed, 94%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-foreground.test.ts test/suite/agent-session-custom-codemode.test.ts test/suite/agent-session-custom-issuer.test.ts` passed 67/67. Direct and script replay refused on abort and skipped execution after settlement, caller abort after publication refused, closed-turn evidence readable and active calls preserved. Changed only three source and two test paths above and ledger. Base override exclusion checked by inspection; no worker lifecycle changes. No deviations, remaining piece work or blockers. Parent owns root check and B5. Minimum 88%.
<!-- implementationsubagent-confidence:02da6387-be1c-40b2-a7bf-1c61c59c28b9:final:94% -->

## B5a — direct custom task_start

2026-12-14 05:42 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. One direct launch path, existing issuer, detached lease and four focused faux/manager suites give a bounded implementation and validation path. Ledger only; no deviations or blockers.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:initial:89% -->

2026-12-14 05:44 UTC — Milestone 1, 87%. Wired direct visibility capture, issuer checks through reserve, target validation and entry identity in `packages/coding-agent/src/core/{agent-session,subagents/{custom-issuer,detached,foreground,task-manager,task-tools}}.ts`. Script catalog intentionally excludes unsupported detached custom launches. Next add live faux controls and run the assigned suite. No blockers.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:milestone-1:87% -->

2026-12-14 05:46 UTC — Milestone 2, 87%. Added `packages/coding-agent/test/suite/agent-session-custom-background.test.ts` covering direct SDK child, receipts, visibility, mutations and unsupported script denial. Ready for four-file focused validation; no blockers.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:milestone-2:87% -->

2026-12-14 05:46 UTC — Milestone 3, 84%. 88/89 passed; early tool_execution_start fixture saw one child despite subscriber mutation. Bounded debugger check of event timing and actual changed input next, then rerun.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:milestone-3:84% -->

2026-12-14 05:47 UTC — Milestone 4, 89%. Confirmed debugger finding in `agent-session.ts:5691` and `packages/agent/src/agent-loop.ts:570`: managed event arguments are an isolated clone. Change observer test to assert original optional launch, add real message_end mutation denial. No runtime workaround.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:milestone-4:89% -->

2026-12-14 05:48 UTC — Milestone 5, 92%. Assigned four files passed 90/90, including the real message_end edit and isolated event control. Next check scoped types, formatting and stale declarations, then repeat validation.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:milestone-5:92% -->

2026-12-14 05:48 UTC — Milestone 6, 89%. Scoped compiler output found union narrowing in `task-tools.ts` and faux JSON envelope typing in the new fixture. Biome reported formatting only. Use already validated role and faux argument type; check again after corrections.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:milestone-6:89% -->

2026-12-14 05:49 UTC — Milestone 7, 93%. Corrected types and formatting, verified unknown agent denied before launcher hooks by checking native parameters. Assigned four files passed 91/91. No matching compiler diagnostics, scoped Biome and source whitespace clean. Final verification next; no blockers.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:milestone-7:93% -->

2026-12-14 05:49 UTC — Final B5a completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-background.test.ts test/suite/agent-session-custom-foreground.test.ts test/subagent-task-tools.test.ts test/subagent-task-manager.test.ts` again passed 91/91. Real SDK faux child, optional and required receipt, status, repeated result, acknowledgment, protected observer, malformed, mutated, unsupported, hidden and disabled controls verified. Changes limited to six source files named above, one new test and ledger. No deviations or blockers; direct only. Authenticated script launch, goal/overlap checks and parent root validation separate. Minimum 84%.
<!-- implementationsubagent-confidence:6fa581a0-c597-4457-b78e-6a1b45d0461a:final:93% -->

## B5b — detached custom codemode bridge (in progress)

2026-12-14 05:51 UTC — Initial 89%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single bridge with existing private script identity, launcher and exact export checks plus three focused faux suites. Ledger only; next verify authority seams. No deviations or blockers.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:initial:89% -->

2026-12-14 05:54 UTC — Milestone 1, 87%. Updated `packages/coding-agent/src/{core/{agent-session,subagents/{custom-issuer,foreground,task-tools}},extensions/codemode/execute}.ts`. Private key and exact inputs rechecked through settlement; closeTurn ends admission separately from permission to commit existing reservations. Next exercise real sandbox export and mutation controls. No blockers.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:milestone-1:87% -->

2026-12-14 05:55 UTC — Milestone 2, 87%. Updated `packages/coding-agent/test/suite/agent-session-custom-background.test.ts` with real token round-trip and rejection fixtures. Ready for focused checks; no blockers.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:milestone-2:87% -->

2026-12-14 05:55 UTC — Milestone 3, 91%. Assigned Vitest passed 67/67 including required scripted start, retrieval and late mutations. Next verify types and formatting, cover explicit forgery and static controls and tighten exact receipt checks. No blockers.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:milestone-3:91% -->

2026-12-14 05:56 UTC — Milestone 4, 91%. No matching compiler diagnostics. Scoped Biome reported formatting only in agent-session, task-tools and fixture; correct before final validation. Next exercise hook-added output, edited issuing assistant and static launch.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:milestone-4:91% -->

2026-12-14 05:57 UTC — Milestone 5, 90%. Tightened scripted receipt equality across outer hooks, separated direct from script eligibility, added fake executor, assistant edit, mixed hook, custom-only and disabled/static controls and formatted changed code. Repeat focused checks next. No blockers.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:milestone-5:90% -->

2026-12-14 05:58 UTC — Milestone 6, 93%. Assigned Vitest 73/73 passed; Biome and source whitespace clean with no matching compiler diagnostics. Strengthen fixture to consume ID from exported start, assert rollback leaves no manager entries, then repeat. No deviations or blockers.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:milestone-6:93% -->

2026-12-14 05:58 UTC — Final B5b completed, 94%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-background.test.ts test/suite/agent-session-custom-codemode.test.ts test/subagent-task-tools.test.ts` passed 73/73 again using exported ID and explicit rollback assertions. Scoped Biome clean, no matching compiler diagnostics. Verified custom-only and shared catalogs, one actual faux worker, exact acknowledged result, direct launcher, forged and changed calls, failed/discarded/mixed/rewritten exports without retained jobs and static launch through intentional target denial with custom enabled and disabled. Changes limited to five source paths and one test above plus ledger. No paid calls, implementation deviations, blockers or remaining B5b work. Parent owns broader root checks and later B5 pieces. Minimum 87%.
<!-- implementationsubagent-confidence:d45e89da-08bb-49d7-a5fa-1900ff414ba4:final:94% -->

## B5c — project grant cancellation (in progress)

2026-12-14 06:01 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single cancellation lifetime with identified admission and cleanup seams, manager and faux fixtures and supplied three-file validation. Ledger only; no blockers or deviations.
<!-- implementationsubagent-confidence:a9d4c791-09f6-4525-8185-4f142e5485c5:initial:90% -->

2026-12-14 06:02 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/core/subagents/{task-manager,foreground}.ts` with project-only grant binding independent of launcher, rollback and terminal unlink, and late report suppression. Existing detached request spread carries the binding. Next manager and session controls; no blockers.
<!-- implementationsubagent-confidence:a9d4c791-09f6-4525-8185-4f142e5485c5:milestone-1:89% -->

2026-12-14 06:03 UTC — Milestone 2, 89%. Added `packages/coding-agent/test/{subagent-task-manager,suite/agent-session-custom-background}.test.ts` coverage for listener lifetimes, held descendant receipt and a mixed limit-one SDK queue. Ready for assigned focused validation; no blockers.
<!-- implementationsubagent-confidence:a9d4c791-09f6-4525-8185-4f142e5485c5:milestone-2:89% -->

2026-12-14 06:04 UTC — Milestone 3, 93%. Assigned three-file Vitest passed 79/79. Mixed SDK queue verified immediate cancellation and unverified outcome despite acknowledgment, one global charge. Next add live SDK project withdrawal after launcher return and repeat focused validation.
<!-- implementationsubagent-confidence:a9d4c791-09f6-4525-8185-4f142e5485c5:milestone-3:93% -->

2026-12-14 06:04 UTC — Milestone 4, 92%. Added held optional project response and draining assertions in the background suite. Final assigned three-file rerun next; no deviations or blockers.
<!-- implementationsubagent-confidence:a9d4c791-09f6-4525-8185-4f142e5485c5:milestone-4:92% -->

2026-12-14 06:05 UTC — Final B5c completed, 94%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-background.test.ts test/subagent-task-manager.test.ts test/subagent-task-tools.test.ts` passed 80/80. SDK grant loss after prompt return and in a limit-one mixed queue, sticky required failure, isolated global completion and billing, manager rollback/expiry/listener cleanup, descendant drain and late success suppression verified. Only `packages/coding-agent/src/core/subagents/{foreground,task-manager}.ts`, `packages/coding-agent/test/{subagent-task-manager,suite/agent-session-custom-background}.test.ts` and ledger changed. No blockers, deviations or remaining B5c work. Root check left to parent under focused scope. Minimum 89%.
<!-- implementationsubagent-confidence:a9d4c791-09f6-4525-8185-4f142e5485c5:final:94% -->

## B5d — managed custom worker parallelism

2026-12-14 06:06 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single scheduling trace with two concurrency settings, real SDK session APIs and existing faux fixtures support deterministic barriers and focused two-suite validation. Ledger only; no blockers or deviations.
<!-- implementationsubagent-confidence:9ee89566-d4c1-49de-8c5a-b4c09ccbbe94:initial:90% -->

2026-12-14 06:09 UTC — Milestone 1, 88%. Added `packages/coding-agent/test/suite/agent-session-custom-parallel.test.ts` with held faux sends, parent read, cancellation, duplicate retrieval and alternating-route queue. Ready for two-file execution; no product edits.
<!-- implementationsubagent-confidence:9ee89566-d4c1-49de-8c5a-b4c09ccbbe94:milestone-1:88% -->

2026-12-14 06:09 UTC — Milestone 2, 84%. 37/38 passed including overlap. FIFO saw only A running and B queued after three launch turns. Bounded debugger check of admission limits next, then recheck the supported fixture.
<!-- implementationsubagent-confidence:9ee89566-d4c1-49de-8c5a-b4c09ccbbe94:milestone-2:84% -->

2026-12-14 06:11 UTC — Milestone 3, 89%. Debugger captured repeated_empty_task_controls after B; confirmed stop path at `agent-session.ts:1707–1709`. Use useful parent read alongside B to preserve alternating turns without a controls-only loop. Correct virtual route thinking type and repeat focused validation.
<!-- implementationsubagent-confidence:9ee89566-d4c1-49de-8c5a-b4c09ccbbe94:milestone-3:89% -->

2026-12-14 06:11 UTC — Milestone 4, 92%. Assigned two files passed 38/38 after adding the neutral schedule read alongside B. Both real queued workers dispatched in order on the expected models. Next simplify scripted turns and pin the provider counter on inspection and final settlement before final rerun.
<!-- implementationsubagent-confidence:9ee89566-d4c1-49de-8c5a-b4c09ccbbe94:milestone-4:92% -->

2026-12-14 06:12 UTC — Final B5d completed, 94%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-parallel.test.ts test/suite/agent-session-custom-background.test.ts` passed 38/38 again with exact faux counters (6 overlap, 7 FIFO). Verified both workers active across parent read, local inspection without dispatch, optional cancellation, required report twice on next request, one verified outcome, actual starts A/B/C on alternating routes and nonzero usage entries per worker. Only new `packages/coding-agent/test/suite/agent-session-custom-parallel.test.ts` and this ledger changed. No product edits, live calls, deviations, blockers or remaining B5d work. Root checks left to parent under focused scope. Minimum 84%.
<!-- implementationsubagent-confidence:9ee89566-d4c1-49de-8c5a-b4c09ccbbe94:final:94% -->

## B5e — scoped custom task identity

2026-12-14 06:16 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single projection of bound identity, existing role and evidence seams and four focused suites support isolated verification. Ledger only; no deviations or blockers.
<!-- implementationsubagent-confidence:f03c0435-001b-4393-9c66-8e7119301176:initial:90% -->

2026-12-14 06:18 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/{core/{agent-session,subagents/{goal,task-tools,task-manager}},modes/interactive/components/task-browser}.ts`. RPC passes through summary and detail, stripping local calls, so no RPC edit. Custom goal gate limited to identity, state and advisory marker; foreground raw report excluded. Next test same-text identity and review projections.
<!-- implementationsubagent-confidence:f03c0435-001b-4393-9c66-8e7119301176:milestone-1:89% -->

2026-12-14 06:19 UTC — Milestone 2, 88%. Added scoped list/detail, event and goal controls in `packages/coding-agent/test/{task-browser,suite/agent-session-custom-parallel}.test.ts`. Same assignment and report for two jobs, repeated retrieval, foreground and detached reviews. Ready for assigned four-file validation.
<!-- implementationsubagent-confidence:f03c0435-001b-4393-9c66-8e7119301176:milestone-2:88% -->

2026-12-14 06:19 UTC — Milestone 3, 85%. 59/61 passed. Both new /goal checks reached vetting but fixture lacks a configured vettingagents model. Existing `agent-session-subagents.test.ts:80–112` supplies synthetic models.json and role settings. Add equivalent temporary faux fixture, then recheck.
<!-- implementationsubagent-confidence:f03c0435-001b-4393-9c66-8e7119301176:milestone-3:85% -->

2026-12-14 06:20 UTC — Milestone 4, 92%. Assigned four files passed 61/61 with temporary faux vetting profile. Both scoped advisory identities reach independent review, with exactly two detached gates. Next assert notice contents and repeated delivery directly, then final focused validation.
<!-- implementationsubagent-confidence:f03c0435-001b-4393-9c66-8e7119301176:milestone-4:92% -->

2026-12-14 06:21 UTC — Milestone 5, 92%. 61/61 passed including exact notice payload, three deliveries and two acknowledgments. Scoped Biome reported wrapping only in goal and parallel test. Use returned foreground identity instead of parsing raw call arguments for labels; retain original hashes. Final focused rerun after formatting.
<!-- implementationsubagent-confidence:f03c0435-001b-4393-9c66-8e7119301176:milestone-5:92% -->

2026-12-14 06:21 UTC — Final B5e completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-parallel.test.ts test/suite/agent-session-custom-background.test.ts test/subagent-task-tools.test.ts test/task-browser.test.ts` passed 61/61 after switching to bounded returned foreground identity. Scoped Biome clean. Verified role-preserving list/detail, state, notices, same-stem browser, two advisory goal labels, duplicate retrieval and no private assignment or native gate fields. RPC forwarding inspected, not separately run. Only five source and two test files above plus ledger changed. No deviations, remaining B5e work or blockers. Root checks left to parent under focused scope. Minimum 85%.
<!-- implementationsubagent-confidence:f03c0435-001b-4393-9c66-8e7119301176:final:93% -->

## B6a — interactive custom scope (in progress)

2026-12-14 06:23 UTC — Initial 91%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single preference with existing verified transaction, selector fixtures and focused faux validation. Ledger only; next wire saved scope and reload status. No deviations or blockers.
<!-- implementationsubagent-confidence:77f3ca08-08fb-4d71-a82a-7d5c3fcee67b:initial:91% -->

2026-12-14 06:24 UTC — Milestone 1, 90%. Updated `packages/coding-agent/src/{core/agent-session,modes/interactive/components/settings-selector}.ts` for managed visibility, trust and read warning, single verified patch and differing scopes. Existing interactive-mode callback forwards the change and handles errors. Scoped whitespace clean. Next exercise UI and session save/reload.
<!-- implementationsubagent-confidence:77f3ca08-08fb-4d71-a82a-7d5c3fcee67b:milestone-1:90% -->

2026-12-14 06:25 UTC — Milestone 2, 90%. Added `packages/coding-agent/test/{settings-selector,suite/agent-session-custom-settings}.test.ts` coverage for scope cycling, failed write, legacy visibility and isolated service reload. Ready for four focused files; no blockers.
<!-- implementationsubagent-confidence:77f3ca08-08fb-4d71-a82a-7d5c3fcee67b:milestone-2:90% -->

2026-12-14 06:25 UTC — Milestone 3, 87%. 92/93 passed, including service test. Last row no longer visible from mode selection in bounded selector viewport. Select the limit before asserting visibility and rerun; no product layout change.
<!-- implementationsubagent-confidence:77f3ca08-08fb-4d71-a82a-7d5c3fcee67b:milestone-3:87% -->

2026-12-14 06:26 UTC — Milestone 4, 93%. All four focused files passed 93/93 after selecting the limit explicitly. Scoped Biome flagged one long type expression in settings-selector. Use local scope type alias and repeat focused checks.
<!-- implementationsubagent-confidence:77f3ca08-08fb-4d71-a82a-7d5c3fcee67b:milestone-4:93% -->

2026-12-14 06:26 UTC — Final B6a completed, 94%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/settings-selector.test.ts test/settings-manager.test.ts test/suite/agent-session-custom-catalog.test.ts test/suite/agent-session-custom-settings.test.ts` passed 93/93 again. Scoped Biome clean. Verified managed-only selector, warning, all scopes, failed saves, effective vs saved status, independent custom-only enable and disable on reload. Busy guard and interactive forwarding unchanged, inspected rather than live TUI tested. Only two source and two test files above plus ledger changed. No deviations, remaining B6a work or blockers. Root gates left to parent. Minimum 87%.
<!-- implementationsubagent-confidence:77f3ca08-08fb-4d71-a82a-7d5c3fcee67b:final:94% -->

## B6b — local /agents controls (needs-decomposition)

2026-12-14 06:29 UTC — Initial 79%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Focused faux validation supplied, but two independently testable outcomes are bundled: read-only routing and authorized inspection through `agent-session.ts:3301,3620–3652`, and persistent override selection/reset through `custom-model.ts` with separate post-picker authorization and busy checks. Single-outcome constraint prevents proceeding together. Stopped before code edits.
<!-- implementationsubagent-confidence:d9bb7fea-eabe-4d15-9253-fc4653ab5ca5:initial:79% -->

2026-12-14 06:29 UTC — Final 79%, needs-decomposition. Ledger only; no code changes, tests or deviations. Assign B6b-1 command ownership, unsupported input gates and list/show first, then B6b-2 direct/picker profile updates and reset with stale grant, generation and busy refusal tests. Both remain; manual execution stays separate. Blocker: bundled outcomes.
<!-- implementationsubagent-confidence:d9bb7fea-eabe-4d15-9253-fc4653ab5ca5:final:79% -->

## Parent release checkpoint after B6a — B6b requires a new run

Reviewed each accepted B3–B6a handoff, ledger, changed source and targeted checks. B4c was split as requested after the rejected combined assignment; all three narrower pieces accepted. Parent corrected remaining review issues: progress/report details no longer expose live child arguments, recheck grant after usage, preserve active subset and cancel warm replay on revocation, and reject stale codemode discovery. B5 review fixes include exact direct custom launch revalidation through batch commit, post-filter revocation, accounting for failed control filters, successful wait then retrieval, and actual independent script work resetting the empty-control guard. Added regression cases. All 42 focused coding-agent test files passed, 1195 passed, 1 skipped (HF_TOKEN removed only for the subprocess). Root `npm run check` and `git diff --check` passed. Offline build and Darwin arm64 standalone compilation passed. In isolated tmux with loopback scripted completions, both source and standalone ran the real clean-decomposition retry followed by one trusted project custom role, no child tools, no parent sentinel and returned its valid report. Not a live-provider or autonomous selection test. Temporary smoke fixtures removed. Local tools: /tmp/zzpi-prep.vWJHIy/tools/bin/bun and tmux (invoke tmux with DYLD_LIBRARY_PATH=/tmp/zzpi-prep.vWJHIy/tools/lib only). No commits or publishing. Release tag reachable from HEAD is v1.9.2, only release housekeeping since then. Initial discovery docs and unreleased entries in place.

Inspected B6b: ledger-only, needs-decomposition. Split B6b-1 retry blocked by the already running older task manager. Fresh source process must resume at B6b-1, read-only local `/agents` list/show, no writes or run; B6b-2 model/thinking picker plus resets; B6c manual execution with RPC receipt; B6d TUI autocomplete/routing; finish B7 docs, local release validation and review. No network model calls or version/tag/commit/push. Keep inheritance deferred. New retry rule was verified on both freshly launched binaries and cannot change the old process. Owner requested continuing without interruptions except real blockers.

## B6b-1 — read-only local /agents inspection (in progress)

2026-12-14 07:02 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. One local command boundary, existing classifier, generation lookup and faux session harness support assigned three-suite validation. Ledger only; preserve prior agent-session changes. No blockers or deviations.
<!-- implementationsubagent-confidence:9c498be3-fe0b-4761-9656-76eb562b75a1:initial:90% -->

2026-12-14 07:04 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/{core/agent-session,core/subagents/custom-command,modes/print-mode}.ts` for local inspection, trust recheck and input gates. First ledger append attempt was a no-op, corrected here. Next exercise faux sessions and print batches. No blockers.
<!-- implementationsubagent-confidence:9c498be3-fe0b-4761-9656-76eb562b75a1:milestone-1:89% -->

2026-12-14 07:06 UTC — Milestone 2, 89%. Added `packages/coding-agent/test/suite/agent-session-custom-controls.test.ts` with persisted faux sessions, frozen catalog and withdrawal, extension and print controls. Ready for assigned focused validation. No deviations or blockers.
<!-- implementationsubagent-confidence:9c498be3-fe0b-4761-9656-76eb562b75a1:milestone-2:89% -->

2026-12-14 07:06 UTC — Milestone 3, 86%. 39/40 passed. Fixture expected grep after read exclusion but default coding tools omit grep (`core/tools/index.ts:164–171`). Select grep explicitly and repeat assigned check; no product workaround.
<!-- implementationsubagent-confidence:9c498be3-fe0b-4761-9656-76eb562b75a1:milestone-3:86% -->

2026-12-14 07:06 UTC — Milestone 4, 93%. Explicit grep selection and exact thinking check passed; supplied three suites 40/40 green. Next check changed lines and verify final state. No blockers.
<!-- implementationsubagent-confidence:9c498be3-fe0b-4761-9656-76eb562b75a1:milestone-4:93% -->

2026-12-14 07:07 UTC — Milestone 5, 92%. Scoped Biome flagged only a long return expression in custom-command.ts. Simplify by sanitizing the joined notification, then repeat the focused checks.
<!-- implementationsubagent-confidence:9c498be3-fe0b-4761-9656-76eb562b75a1:milestone-5:92% -->

2026-12-14 07:07 UTC — Final B6b-1 completed, 93%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-controls.test.ts test/suite/agent-session-custom-catalog.test.ts test/suite/agent-session-queue.test.ts` passed 40/40 again. Scoped Biome clean. Verified frozen list/show, sanitized local output, tool exclusion, active parent selection, grant withdrawal, disabled routing, collisions, unsupported hosts and queue/expansion refusals without dialogue or faux dispatch. Only the three source files and test above plus ledger changed. No blockers or deviations. Root check deferred to parent; override editing, runs and TUI routing separate. Minimum 86%.
<!-- implementationsubagent-confidence:9c498be3-fe0b-4761-9656-76eb562b75a1:final:93% -->

## B6b-2 — source-bound override editing (in progress)

2026-12-14 07:09 UTC — Initial 90%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. One local editing path with existing selection, persistence and owner checks and three focused faux suites. Ledger only; preserve existing changes. Corrected inventory command quoting; no blockers or deviations.
<!-- implementationsubagent-confidence:12a4ee5a-2c9c-442d-bcff-aa38c84925a0:initial:90% -->

2026-12-14 07:11 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/core/{agent-session,subagents/custom-command}.ts` with direct and picker selection, exact generation and owner, edit epoch, shared idle checks and effective route display. Existing custom-model persistence unchanged. Next exercise isolated session and stale UI paths. No blockers.
<!-- implementationsubagent-confidence:12a4ee5a-2c9c-442d-bcff-aa38c84925a0:milestone-1:89% -->

2026-12-14 07:12 UTC — Milestone 2, 89%. Added `packages/coding-agent/test/suite/agent-session-custom-controls.test.ts` cases for direct and picker edits, resets, invalid values, publication failure and pending picker invalidation. Ready for assigned three-file Vitest check.
<!-- implementationsubagent-confidence:12a4ee5a-2c9c-442d-bcff-aa38c84925a0:milestone-2:89% -->

2026-12-14 07:12 UTC — Milestone 3, 92%. Three focused files passed 43/43. Scoped Biome reported formatting only on all three edited paths. Next verify stale physical availability and same-reference continuity at save, format edited lines and repeat focused validation.
<!-- implementationsubagent-confidence:12a4ee5a-2c9c-442d-bcff-aa38c84925a0:milestone-3:92% -->

2026-12-14 07:14 UTC — Milestone 4, 92%. Added final model reference and registry identity recheck plus withdrawn model and superseding reset tests. Scoped Biome clean after formatting. Final supplied validation next; no blockers.
<!-- implementationsubagent-confidence:12a4ee5a-2c9c-442d-bcff-aa38c84925a0:milestone-4:92% -->

2026-12-14 07:14 UTC — Final B6b-2 completed, 93%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-controls.test.ts test/custom-model.test.ts test/suite/agent-session-custom-catalog.test.ts` passed 44/44. Direct and UI edits, independent defaults, full reset, effective sources, clamping, no submission, failed publication and stale guards passed. RPC-mode UI fixture, simulated busy state, real navigation and reload; no live TUI or RPC transport. Only `packages/coding-agent/src/core/{agent-session,subagents/custom-command}.ts`, `packages/coding-agent/test/suite/agent-session-custom-controls.test.ts` and ledger changed. No blockers or product deviations. Parent owns root check and later manual execution. Minimum 89%.
<!-- implementationsubagent-confidence:12a4ee5a-2c9c-442d-bcff-aa38c84925a0:final:93% -->

## B6c-1 — foreground manual custom agent (in progress)

2026-12-14 07:17 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single foreground outcome with existing shared manual ownership, one-shot authorization and four focused faux/selected suites. Ledger only; preserve prior changes. No deviations or blockers.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:initial:89% -->

2026-12-14 07:19 UTC — Milestone 1, 88%. Updated `packages/coding-agent/src/core/{agent-session,subagents/custom-issuer}.ts` and malformed sentinel in `test/suite/agent-session-custom-controls.test.ts`. Common lifecycle and private scoped lookup use existing strict foreground grant and child rechecks. Next verify with faux and sidetask controls. No blockers.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:milestone-1:88% -->

2026-12-14 07:21 UTC — Milestone 2, 88%. Added `packages/coding-agent/test/suite/agent-session-custom-manual.test.ts` with faux sends, receipt, live hook mutations, replay, virtual route and host gates. Ready for assigned four-file validation. No blockers.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:milestone-2:88% -->

2026-12-14 07:21 UTC — Milestone 3, 87%. 166/167 passed. Disabled tool replay rejected at the earlier stale registration guard (`agent-session.ts:5859`), not the expected missing authorization. Correct that expectation, add pinning checks and repeat validation. Scoped Biome reported wrapping in session and manual test.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:milestone-3:87% -->

2026-12-14 07:22 UTC — Milestone 4, 88%. Corrected replay expectation and added native ceiling and actual alternate model capture. Formatted changed paths. Scoped compiler output showed inferred union with optional undefined field incompatible with ToolCall JSON arguments. Contextually type the shared call and recheck.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:milestone-4:88% -->

2026-12-14 07:23 UTC — Milestone 5, 92%. Assigned four files passed 168/168. No matching compiler diagnostics after explicitly typing ToolCall. Biome flagged only import wrapping. Add post-worker abort through filtered result and check single charge, then repeat focused validation.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:milestone-5:92% -->

2026-12-14 07:24 UTC — Milestone 6, 93%. Added post-worker result hook hold, charge and cancellation checks, consolidated background refusal before ownership. Four focused files passed 169/169. Scoped Biome clean and no matching compiler diagnostics. No blockers.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:milestone-6:93% -->

2026-12-14 07:24 UTC — Final B6c-1 completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-manual.test.ts test/suite/agent-session-custom-controls.test.ts test/suite/agent-session-custom-foreground.test.ts test/sidetask-selected.test.ts` passed 169/169. Verified foreground explicit report, sole worker send and usage, no transcript command, empty persisted guard, no-session, RPC preflight and settlement, hook cancellation and cleanup, overrides, tool ceiling, mutations, stale grant, replay, unsupported hosts and virtual refusal with previous route. Only `packages/coding-agent/src/core/{agent-session,subagents/custom-issuer}.ts`, `packages/coding-agent/test/suite/agent-session-custom-{manual,controls}.test.ts` and ledger changed. Faux and SDK UI fixtures, no live provider or RPC transport. No blockers or implementation deviations. Root check left to parent; detached receipt is B6c-2. Minimum 87%.
<!-- implementationsubagent-confidence:a138085e-dab6-42e9-ac54-eacfeef1add6:final:93% -->

## B6c-2 — detached manual custom receipt (in progress)

2026-12-14 07:27 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single reservation lifecycle using existing manual issuer, target, receipt and four focused suites. Ledger only; preserve prior implementation changes. No deviations or blockers.
<!-- implementationsubagent-confidence:7e2c9867-5e5d-4961-a77d-1015c0f0b779:initial:89% -->

2026-12-14 07:28 UTC — Milestone 1, 88%. Updated `packages/coding-agent/src/{core/{agent-session,subagents/{foreground,task-tools,detached}},modes/rpc/rpc-mode}.ts` to reserve through the manual issuer, bind independent identity and recheck target and controls on receipt. RPC failure label distinguishes custom launches. Next exercise held and failed receipts with faux. No blockers.
<!-- implementationsubagent-confidence:7e2c9867-5e5d-4961-a77d-1015c0f0b779:milestone-1:88% -->

2026-12-14 07:29 UTC — Milestone 2, 88%. Updated `packages/coding-agent/test/suite/agent-session-custom-manual.test.ts` with UI/RPC receipt barriers, missing controls and rollback cases. Four-file validation next; no blockers.
<!-- implementationsubagent-confidence:7e2c9867-5e5d-4961-a77d-1015c0f0b779:milestone-2:88% -->

2026-12-14 07:30 UTC — Milestone 3, 92%. Assigned Vitest passed 210/210. Scoped Biome clean. Next assert independent run ID, late trust loss without abort notification and detached target mutation, then repeat focused checks. No blockers.
<!-- implementationsubagent-confidence:7e2c9867-5e5d-4961-a77d-1015c0f0b779:milestone-3:92% -->

2026-12-14 07:31 UTC — Milestone 4, 92%. Pinned session task controls identity and added manual run, target mutation and live trust checks. Scoped Biome clean and no matching compiler diagnostics. Final four-file validation next; no blockers.
<!-- implementationsubagent-confidence:7e2c9867-5e5d-4961-a77d-1015c0f0b779:milestone-4:92% -->

2026-12-14 07:31 UTC — Final B6c-2 completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-manual.test.ts test/suite/agent-session-custom-background.test.ts test/sidetask-selected.test.ts test/rpc-prompt-response-semantics.test.ts` passed 212/212. UI and RPC-compatible barriers verified independent optional identity, one target pair, pinned override and ceiling, one charge and no parent dialogue. Notification/transport failure, cancellation, controls, grant/trust loss, profile drift and hook mutation prevented worker sends. Foreground and sidetask controls green. RPC rejection label inspected, not exercised over live transport. Only five source files and manual test above plus ledger changed. No deviations, remaining piece work or blockers. Parent owns root check under focused scope. Minimum 88%.
<!-- implementationsubagent-confidence:7e2c9867-5e5d-4961-a77d-1015c0f0b779:final:93% -->

## B6d — interactive /agents routing (in progress)

2026-12-14 07:35 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. Single editor boundary with existing classifier, session collision guards, provider rebuild and three focused fixture suites. Ledger only; preserve existing interactive-mode changes. No blockers or deviations.
<!-- implementationsubagent-confidence:ac9824c6-4c7b-43a3-9846-949c19366715:initial:90% -->

2026-12-14 07:36 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/modes/interactive/interactive-mode.ts` for classifier-gated autocomplete, collision filtering and single direct dispatch before either queue path. Shared manual owner already drives streaming and Escape. Next exercise editor and provider fixtures and check disabled sidetask status while custom work runs.
<!-- implementationsubagent-confidence:ac9824c6-4c7b-43a3-9846-949c19366715:milestone-1:89% -->

2026-12-14 07:37 UTC — Milestone 2, 89%. Added `packages/coding-agent/test/interactive-mode-startup-input.test.ts` routing, provider rebuild and conflict fixtures. Gated manual sidetask status exception on native ownership to avoid forwarding dormant text during custom runs. Scoped whitespace clean. Ready for assigned validation.
<!-- implementationsubagent-confidence:ac9824c6-4c7b-43a3-9846-949c19366715:milestone-2:89% -->

2026-12-14 07:37 UTC — Milestone 3, 93%. Assigned three files passed 53/53, including both submission routes. Scoped Biome reported one test assertion needing wrapping only. Correct formatting then rerun focused checks. No blockers.
<!-- implementationsubagent-confidence:ac9824c6-4c7b-43a3-9846-949c19366715:milestone-3:93% -->

2026-12-14 07:38 UTC — Final B6d completed, 94%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/interactive-mode-startup-input.test.ts test/suite/agent-session-custom-controls.test.ts test/suite/agent-session-custom-manual.test.ts` passed 53/53 again. Scoped Biome clean. Fixtures verified one gated declaration after provider rebuild, dormant restoration, direct Enter and follow-up routing, busy inspection, refusals before history and queueing, conflicts and sidetask preservation. Shared Escape path inspected; live tmux and root check left to parent. Only `packages/coding-agent/src/modes/interactive/interactive-mode.ts`, `packages/coding-agent/test/interactive-mode-startup-input.test.ts` and ledger changed. No blockers, deviations or remaining B6d work. Minimum 89%.
<!-- implementationsubagent-confidence:ac9824c6-4c7b-43a3-9846-949c19366715:final:94% -->

## B6b-3 — stale custom picker writes

2026-12-14 07:46 UTC — Initial 90%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. One picker freshness boundary, existing session epoch and checked profile publication plus isolated RPC UI fixtures support three-file validation. Ledger only; preserve prior edits. No blockers or deviations.
<!-- implementationsubagent-confidence:cd0f6ed8-2eec-4274-aa10-09863881da7a:initial:90% -->

2026-12-14 07:47 UTC — Milestone 1, 91%. Added `packages/coding-agent/test/suite/agent-session-custom-controls.test.ts` regressions. Supplied baseline 54 passed; all six new stale prompts resolved unexpectedly as predicted (both selectors and second-session create, replace, reset, changed digest). Next bind abort signal and profile revision. No blockers.
<!-- implementationsubagent-confidence:cd0f6ed8-2eec-4274-aa10-09863881da7a:milestone-1:91% -->

2026-12-14 07:48 UTC — Milestone 2, 90%. Updated `packages/coding-agent/src/core/{agent-session,subagents/{custom-command,custom-model}}.ts` for abort epoch, selector signal and pre-publication revision comparison over verified bytes and file identity independent of digest match. Next rerun assigned tests. No deviations or blockers.
<!-- implementationsubagent-confidence:cd0f6ed8-2eec-4274-aa10-09863881da7a:milestone-2:90% -->

2026-12-14 07:48 UTC — Milestone 3, 93%. Assigned run passed 60/60. Scoped Biome flagged controller assignment in expression, import order and wrapping. Correct locally, add post-abort recovery and exact-path isolation assertions, then repeat focused checks.
<!-- implementationsubagent-confidence:cd0f6ed8-2eec-4274-aa10-09863881da7a:milestone-3:93% -->

2026-12-14 07:49 UTC — Milestone 4, 93%. Corrected scoped lint and formatting, avoided creating errors on ordinary profile reads, added recovery and unrelated-source controls. Scoped Biome clean on four files. Final supplied run next. No blockers or deviations.
<!-- implementationsubagent-confidence:cd0f6ed8-2eec-4274-aa10-09863881da7a:milestone-4:93% -->

2026-12-14 07:50 UTC — Final B6b-3 completed, 94%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-controls.test.ts test/custom-model.test.ts test/suite/agent-session-custom-manual.test.ts` passed 61/61. Both late abort answers rejected without writes or notifications, fresh picks succeeded, shared create/replace/reset and changed-digest edits preserved, unrelated source independent and inspection write-free. Only three source files, controls test named above and ledger changed. No deviations, remaining piece work or blockers. SDK UI fixtures, not live transport. Optimistic revision check, not an interprocess filesystem lock. Root check and live CLI RPC left to parent. Minimum 90%.
<!-- implementationsubagent-confidence:cd0f6ed8-2eec-4274-aa10-09863881da7a:final:94% -->

## B6c-3 — pending project grant lifetime

2026-12-14 07:51 UTC — Initial 90%. Read full `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. One revocation fence with existing generation, hook signal and notice seams, four focused faux suites. Ledger only. No blockers or deviations.
<!-- implementationsubagent-confidence:48eef437-6907-4641-8728-2af8c667c71b:initial:90% -->

2026-12-14 07:54 UTC — Milestone 1, 89%. Updated `packages/coding-agent/src/core/agent-session.ts` to bind project-only foreground signals, recheck exact entry after filters and omit revoked notice labels. Next exercise held hooks, charges, global isolation and next prompt. No blockers.
<!-- implementationsubagent-confidence:48eef437-6907-4641-8728-2af8c667c71b:milestone-1:89% -->

2026-12-14 07:55 UTC — Milestone 2, 89%. Updated `packages/coding-agent/test/suite/agent-session-custom-manual.test.ts` with held signal, poll-only loss, global, parent report and optional pending notice cases. Ready for four focused suites. No blockers.
<!-- implementationsubagent-confidence:48eef437-6907-4641-8728-2af8c667c71b:milestone-2:89% -->

2026-12-14 07:56 UTC — Milestone 3, 93%. Assigned four suites passed 110/110, including required queued withdrawal and new regressions. Next tighten hook failure sanitization and check the provider-facing result directly, then repeat focused validation.
<!-- implementationsubagent-confidence:48eef437-6907-4641-8728-2af8c667c71b:milestone-3:93% -->

2026-12-14 07:56 UTC — Milestone 4, 92%. Added revoked hook failure sanitization, blocked-call binding cleanup and direct next-provider capture. Final assigned validation next. No blockers or deviations.
<!-- implementationsubagent-confidence:48eef437-6907-4641-8728-2af8c667c71b:milestone-4:92% -->

2026-12-14 07:56 UTC — Final B6c-3 completed, 94%. From `packages/coding-agent`, `node ../../node_modules/vitest/dist/cli.js --run test/suite/agent-session-custom-manual.test.ts test/suite/agent-session-custom-background.test.ts test/suite/agent-session-custom-foreground.test.ts test/suite/agent-session-custom-parallel.test.ts` passed 110/110 again. Verified held hooks observe abort, poll-only denial, manual cleanup, single post-worker charge, withheld UI and provider report, pending optional redaction with opaque retrieval, global isolation and required cancellation. Only session, manual suite named above and ledger changed. No deviations, remaining piece work or blockers. Faux sessions only; root checks left to parent under focused scope. Minimum 89%.
<!-- implementationsubagent-confidence:48eef437-6907-4641-8728-2af8c667c71b:final:94% -->

## B6d-2 — queued command isolation (in progress)

2026-12-14 07:58 UTC — Initial 89%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and cumulative ledger. One queue isolation boundary with reload preflight and editor submission seams plus four focused fixture/faux suites. Ledger only; preserve prior changes. No deviations or blockers.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:initial:89% -->

2026-12-14 08:01 UTC — Milestone 1, 88%. Updated `packages/coding-agent/src/{core/agent-session,modes/interactive/interactive-mode}.ts`: activation-only preflight veto, command lookup race check, consistent queue publication, pending/compaction checks and streaming rejection handling. Next exercise recovery and drain races with faux and editor fixtures. No blockers.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:milestone-1:88% -->

2026-12-14 08:03 UTC — Milestone 2, 89%. Added regressions to `packages/coding-agent/test/{interactive-mode-startup-input,suite/agent-session-custom-controls}.test.ts` for both queues, held transformation, recovery and editor handling. Ready for assigned four-file command. No blockers.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:milestone-2:89% -->

2026-12-14 08:03 UTC — Milestone 3, 87%. First assigned check 96 passed, 3 failed: successful activation appends expected `native-task-tool-selection` metadata. Move exact unchanged-session assertions to immediately after dequeue before activation, then verify faux request separately. No runtime workaround.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:milestone-3:87% -->

2026-12-14 08:04 UTC — Milestone 4, 85%. Rerun 97/99 passed including simulated streaming transformations. New post-reload faux counter saw no sends for safe input. Bounded debugger investigation of harness refresh next, then recheck.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:milestone-4:85% -->

2026-12-14 08:05 UTC — Milestone 5, 89%. Confirmed debugger evidence: `agent-session.ts:6111` resets API providers at reload. Follow `agent-session-subagents.test.ts:674` by registering a fresh test transport on the same faux API after activation. Repeat original validation.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:milestone-5:89% -->

2026-12-14 08:06 UTC — Milestone 6, 92%. Assigned four suites passed 99/99 with refreshed faux API. Both recovery cases captured only safe input. Next check a reload during async compaction drain and prevent stale dispatch from clearing unrelated messages. No blockers.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:milestone-6:92% -->

2026-12-14 08:07 UTC — Milestone 7, 92%. Compaction drain now retains the undelivered suffix after a mid-drain activation without clearing session queues. Added both retry cases and synchronous queue notification dequeue checks. Final focused validation next. No blockers or deviations.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:milestone-7:92% -->

2026-12-14 08:08 UTC — Final B6d-2 completed, 93%. `cd packages/coding-agent && env -u HF_TOKEN node ../../node_modules/vitest/dist/cli.js --run test/interactive-mode-startup-input.test.ts test/suite/agent-session-custom-controls.test.ts test/suite/agent-session-queue.test.ts test/suite/agent-session-runtime.test.ts` passed 101/101. Verified activation veto before teardown, both queues, held transform, dequeue and safe faux send, ordinary and disabled controls, Enter/Alt+Enter rejection handling, pending and mid-compaction activation. Editor fixtures and simulated streaming, not live TUI. Only the two source and two test files above plus ledger changed. No deviations, blockers or remaining piece work. Parent owns root check and receipt rendering. Minimum 85%.
<!-- implementationsubagent-confidence:2674d8d1-bb66-4d0a-8b1d-26079d58885c:final:93% -->

## B6d-3 — retain local manual research notifications

2026-12-14 08:10 UTC — Initial 91%. Read complete `docs/artifacts/implementationdocs/native-custom-subagents.md` and ledger. Single rendering branch, existing manual ownership and themed chat components support focused container rendering and two regression suites. Ledger only; preserve prior interactive-mode edits. No deviations or blockers.
<!-- implementationsubagent-confidence:eb76e161-1c53-4213-ac60-6d7e4de352d1:initial:91% -->

2026-12-14 08:11 UTC — Milestone 1, 92%. Updated `packages/coding-agent/src/modes/interactive/interactive-mode.ts` and added `packages/coding-agent/test/interactive-mode-manual-notify.test.ts`. Manual info gets sanitized independent themed lines, ordinary info retains existing coalescing. Session ownership spans both notifications. Ready for focused validation; no blockers.
<!-- implementationsubagent-confidence:eb76e161-1c53-4213-ac60-6d7e4de352d1:milestone-1:92% -->

2026-12-14 08:12 UTC — Final B6d-3 completed, 94%. `cd packages/coding-agent && node ../../node_modules/vitest/dist/cli.js --run test/interactive-mode-startup-input.test.ts test/suite/agent-session-custom-manual.test.ts test/interactive-mode-manual-notify.test.ts` passed 50/50. Real container render and invalidation retained both manual output types across listing and ordinary status replacement, neutralized terminal controls and coalesced receipt-like transient text. Separate faux suite covers session isolation. Only the two files above and ledger changed. No deviations, blockers or remaining piece work. Live tmux and root checks left to parent. Minimum 91%.
<!-- implementationsubagent-confidence:eb76e161-1c53-4213-ac60-6d7e4de352d1:final:94% -->

## Parent checkpoint — B6 complete, B7 local release gates passed, not published

After the fresh source restart, reviewed the accepted B6b-1/2, B6c-1/2, B6d, B6b-3, B6c-3, B6d-2/3 handoffs, source/test deltas and ledger. Reran the focused suites. `/agents` inspection, per-source model and thinking overrides, manual foreground and optional detached execution, receipts, abort and interactive controls are implemented. Review fixes include signal/epoch and profile revision checks, revocation across async hooks and pending notices, queue isolation on activation, and separately rendered receipts. A subsequent parent fix preserves an empty keyed record after resetting an existing override, preventing a late picker from undoing another session's create/reset. Revocation while preparing multi-notice batches now hides all withdrawn project labels. Added SDK, RPC, settings, slash command and authoring docs and Unreleased entries.

B7 final review found historical `read` restored during navigation with an empty enabled catalog and retained `task_*` controls publishing withdrawn project names. Reproduced both in failing tests. Fixed navigation and native permission intersection plus all model-facing status/wait/cancel/result views while preserving opaque retrieval. Both regressions passed; the narrow follow-up found no further blockers in these traces. Eight focused suites passed 165/165. Root `npm run check` and `git diff --check` passed.

The first local release test failed two Rust tests because the isolated HOME could not select a rustup toolchain. Direct installed stable toolchain bin on PATH fixed both, no test bypass. Rebuilt after the final corrections: `npm run release:local -- --out /tmp/zzpi-rc.CJNaFE/final` passed, including pinned catalog hydration, root checks, full isolated `./test.sh`, tarball consumers and Darwin arm64 standalone build. 4,320 coding-agent tests passed, 53 skipped. Verified `--help`, version, fixture model listing, print prompt, tmux and JSONL RPC on source, packed Node and standalone Bun against local scripted HTTP SSE. Both synthetic OAuth and API-key stock OpenAI Responses explicit custom calls sent parent → isolated worker → parent, with one usage receipt. No real provider credentials/inference or sibling trial. The working-tree build reports 1.9.2; no release commit, version bump, tag, push, installation or publication. See `docs/artifacts/implementationdocs/native-custom-subagents-handoff.md` for next-session release gates and instructions.
