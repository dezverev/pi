# Architecture review in native vetting

## Problem and design

A change can be correct and consistent yet force future features through a monolith. The requested fourth independent review must evaluate architecture and maintainability on plans and code, without waiting for a caller to mention them. For example, adding a render pass should not require changing simulation internals.

## Stages and touchpoints

1. Reviewer dispatch: move the ordered `VETTING_LENSES` data from `packages/coding-agent/src/core/subagents/tools.ts` into a dependency-free `vetting-lenses.ts` beside it. Derive the label type from that tuple for a type-only import in `task-manager.ts` instead of duplicating labels. Append `Architecture / maintainability` after the three existing entries. Use the existing dispatch and collection paths. Update affected faux runs in `packages/coding-agent/test/suite/agent-session-subagents.test.ts` and check the architecture assignment and findings specifically.
2. Parent integration: surface architecture in tool and parent guidance, including addressing verified material issues within authority before acceptance. Update current user-facing references. Verify both execution modes and checks.
3. Owner revision: each lens gets 100,000 characters independently. Delete shared budgeting from `report.ts` and apply the existing priority clipping separately to each Markdown body. Headings and the report prefix are outside these budgets. Use one 100_000 constant; `maxReportChars` defaults to that and can only lower the independent per-lens limit. Update vetting guidance and parameter description in `tools.ts`, and replace the stale invalid-report 32,767 cap in `vetting-result.ts` with the same full limit. Keep valid structured reviews intact, generic `limitReport`, scout limits and background transport safeguards unchanged. In the existing agent-session-subagents faux tests verify four full 100k budgets and prioritization on overflow, including architecture, and test an explicit lower cap independently. Refresh only the two pinned prompt hashes after checking the intended changes. Parent updates docs and runs root checks.

## Review contract and acceptance

- Inspect the target's resulting design, not just changed lines, including growth of existing monoliths. Trace one plausible extension through actual responsibilities, state ownership and dependency direction. In the verdict name the example and affected boundaries even on a clean review, or explain non-applicability or missing evidence. For plans inspect proposed boundaries against the tree.
- Find unnecessary coupling and code smells such as mixed responsibilities, cycles, hidden mutable state, leaking internals, duplicate policy or edits scattered across unrelated systems. An oversized file/function warrants inspection, not a line-count rule. Do not demand speculative layers or cosmetic file splits.
- In each finding cite concrete evidence, explain the maintenance or independent testing cost and propose the smallest behavior-preserving boundary or ownership fix and how to verify it. Material impediments to routine extension are at least major even when tests pass. Distinguish inherited debt from changes that introduce or deepen it.

## Invariants, risks and verification

Reviewers remain read-only and share the vetting profile; a managed call occupies one root slot. Preserve order, nested scouting, report schema, 100,000 characters per reviewer, prioritization, usage and partial-result semantics. Completion is not approval. No changes to goal analysis or new configuration. Watch for fixed counts in faux queues, card usage, cancellation and codemode. Run the specific agent-session-subagents suite with the faux provider from the package root, then root `npm run check`. Verify docs, the fourth prompt and a cited architecture finding surviving truncation. No real provider calls in tests.
