# Pi reliability and immediate performance backports

## Problem and scope

The owner approved batches 1 and 2 from the upstream review of zzpi 5183427bae against earendil-works/pi 04dba85ea0. Bring across the eight selected changes only. The fork already has transport continuation and its own agent, task, permission and terminal lifecycle. Do not merge upstream, change providers, dependency metadata, prompts, agent policy, path handling, or later UX/rendering batches. No commits. Use the indicated upstream diffs as references (`git show <sha> -- <paths>`); adapt to local contracts, including regression tests. Workers edit only their assigned code and tests and the derived ledger. Parent handles changelogs and integration.

## Approved design, stages and acceptance criteria

Each numbered item is an independent piece. Preserve existing behavior outside the cases described. Check package-specific test commands from the package root, using repo Vitest CLI with --run and explicit files or node --test for tui. No live services or full-suite commands.

### Batch 1: reliability

1. OpenAI Responses replay (69a6993486). In packages/ai/src/api/openai-responses-shared.ts renderResponsesTranscript, carry status completed on successfully generated function and grammar/custom calls to match the prior server output during full-history replay after reconnect. Keep IDs, names, namespace filtering and serialization. Do not assert completed for length-truncated turns (keep prior omission); a tool execution error alone does not mean the model did not finish generating the call. Adapt upstream test/openai-responses-tool-call-replay.test.ts and constrained-sampling.test.ts, cover truncation, run these and focused Responses ID tests.
2. Excluded shell messages (e73029b8e4). packages/coding-agent/src/core/compaction/compaction.ts estimateTokens must charge zero for bashExecution with excludeFromContext; ordinary ! still counts. Verify trailing estimates in test/compaction.test.ts.
3. Large tool result rendering (5b5be2c316). In packages/coding-agent/src/modes/interactive/components/tool-execution.ts avoid spreading unbounded lines as arguments. Test the self-rendered path with more rows than the engine argument limit, preserving order and layout, in test/tool-execution-component.test.ts.
4. Terminal hyperlink growth (6ca01d1e93). Bound OSC 8 destination length at 8192 in packages/tui/src/terminal-image.ts so wrapping a bare URL in huge pasted content cannot repeat a megabyte href per row. Preserve visible text, including the destination of a labeled Markdown link when the link cannot be emitted (components/markdown.ts); keep ordinary links clickable. Test Markdown rendering with hyperlinks enabled, including labeled and bare, check terminal-image and markdown tests. Preserve Sixel support.
5. MCP response matching (c717e647d1). In packages/mcp/src/client.ts, protocol/jsonrpc.ts and transports/streamable-http.ts handle digit-string echoes of client-issued integer IDs including progress. Preserve exact matches and distinct noncanonical IDs, including a direct transport caller sending and receiving string "1". Do not change outgoing IDs. Verify client and streamable-http tests including SSE termination and progress.

### Batch 2: immediate performance

6. Mermaid fast path (06e5d1f818). In packages/coding-agent/src/modes/interactive/components/mermaid.ts bypass parsing when the language name is absent (case-insensitive); test lexer calls and uppercase blocks in test/mermaid.test.ts.
7. Avoid repeated per-frame work (8577533cf1). Cache SessionManager.getSessionName in packages/coding-agent/src/core/session-manager.ts by fileEntries identity and covered length, scanning only new suffix in reverse and invalidating on rollback or other in-place changes. Preserve clear/rename/session switching semantics. Raise non-ASCII WIDTH_CACHE_SIZE from 512 to 4096 in packages/tui/src/utils.ts, leave eviction behavior intact. Verify session-manager/session-name.test.ts including failed append / replacement as applicable and visible-width.test.ts. This is a count limit, not a byte limit.
8. Undo retention (0bad8ee514). In packages/tui/src/undo-stack.ts keep newest 1000 snapshots, dropping oldest on overflow. Preserve cloning, pop order and reset semantics for Editor and Input. Adapt test/undo-stack.test.ts; run it plus editor and input tests.

## Risks and verification

Applying patches textually is insufficient: guard truncated calls, string transport IDs, huge labeled URLs, session array mutation, and case-insensitive diagram detection. Do not assume upstream dependencies or copy upstream changelogs. No benchmarks required; test skipped work and retained output. Parent reviews handoffs, runs focused tests and npm run check on integration, checks diff and records only verified results. If built packages are required use npm run build from the root. Do not touch unrelated local work.
