# Built-in subagents

Pi has five built-in specialists, an optional [sidetask](#sidetask), and opt-in [custom agents](#custom-agents). Ask Pi to use one or let it pick the right tool for the task. Each specialist starts a fresh Pi session with the tool request, not the parent conversation.

| Tool | Use it for | Default child tools |
|---|---|---|
| `readsubagent` | Initial source orientation before broad reads, a focused read plan, or a cited factual answer about code, config, or docs. This includes finding relevant files at the start of a bug fix. Do not use the scout for diagnosis or judgment. | `read`, `grep`, `find`, `ls`, `codemode` |
| `vettingagents` | Independent grounding, live-tree feasibility, consistency/severity, and architecture/maintainability reviews of a plan, document, or completed change. Each lens verifies its own evidence. | `read`, `grep`, `find`, `ls`, `bash`, `readsubagent` |
| `implementationsubagent` | Implement one already-designed, independently vettable piece. It can edit code and tests and must maintain a progress ledger. | `read`, `bash`, `edit`, `write`, `grep`, `find`, `ls`, `readsubagent` |
| `debuggersubagent` | Investigate one substantial unexplained failure, cite the evidence, and recommend a fix without applying it. | `read`, `bash`, `grep`, `find`, `ls`, `readsubagent` |
| `visual-critic` | A cold review of rendered captures against positive references. | No tools; images are attached directly |

The default parent prompt tells Pi to call these tools when the task calls for them; the user does not have to name them. For unfamiliar code, start by asking the scout where the subsystem lives and which exact slices to read. Do not ask it what caused the bug or send it diagnostic evidence. Use independent vetting for consequential work, and visual review when the project requires a blind review of rendered changes. These rules do not force every request through every tool.

Vetting runs four sessions in parallel. Use one full pass and at most one narrow follow-up for blockers after substantial fixes. Even a small change merits review if it gives a monolith another responsibility or couples previously independent systems.

The **architecture and maintainability** reviewer traces a likely extension through the proposed design or actual code. For example, would adding a render pass require editing simulation logic? A large file is a reason to inspect ownership, not a failure by itself. Findings should cite the coupling, explain what it costs to change or test, and propose the smallest fix and a way to verify it. The reviewer stays read-only. The main agent should resolve confirmed in-scope blockers and major findings before accepting implementation work, even if tests pass.

Each reviewer gets **100,000 Markdown characters** independently, up to 400,000 across the four reports plus headings. Set `maxReportChars` to lower the limit for each reviewer. A long report never reduces another reviewer's space. Each report prioritizes verdicts, blockers and major findings when truncated. Background tasks still have a separate 960 KiB storage limit for the serialized result, including structured data. If a lens fails, the other reports are still returned and the aggregate is marked incomplete. The reviewer's read-only shell policy is an instruction, not a sandbox.

## Delegate an implementation piece

When implementation mode is on, the parent is instructed to delegate each eligible piece of approved implementation work before editing it directly, including in `/goal` and resumed sessions. You do not need to request delegation. The parent still handles tiny edits, design, integration, reviews, Git, and subtle fixes missed by a worker. If an implementation worker stops on an unexplained failure, the parent can investigate or use the debugger. Resolve any required approval before delegating affected work.

Use an existing approved design or write it in a non-empty Markdown file under `docs/artifacts/implementationdocs/`, outside `ledgers/`. Cover the problem, constraints, touchpoints, stages, acceptance criteria, risks, and verification. Call `implementationsubagent` with the repo-relative `implementationDoc`, one bounded `task`, `acceptanceCriteria`, and `focusedValidation`. Include `context` or `relevantPaths` only when useful. The child reads the document from disk and maintains its matching ledger; for example, `exports/csv.md` maps to `ledgers/exports/csv.ledger.md` under the document directory.

The worker starts in the parent’s working directory, but the approved design or assignment can authorize edits elsewhere. For example, set `context` to `Edit ../client/src/parser.ts and ../client/test/parser.test.ts only. Run validation from ../client.` The worker follows the target project’s instructions. Listing a repository for reference does not authorize edits. The design and ledger stay in the launch repository.

Focused tests can create temporary files and directories outside the repository without separate approval. The worker must use fresh paths and clean up its own fixtures even on failure.

Set **Implementation guidance** in `/settings`, then run `/reload`. You can also set `implementationGuidance` in the parent agent directory’s `settings.json`, not in the worker profile or project settings. It controls how much the parent decides before handing off work, independently of the worker model and thinking level:

| Level | What the parent provides | When to use it |
|---|---|---|
| `low` | Outcome, constraints, relevant code areas, and verification. The worker makes local implementation decisions. | A capable worker on a bounded change with room for judgment. |
| `medium` (default) | Recommended approach, key files or symbols, and decisions about behavior-affecting edge cases. | A typical change where a few design choices matter. |
| `high` | A file-by-file plan, interface contracts, tricky cases, and focused checks. | A fragile change such as an ordered migration, or a worker that needs more explicit direction. |

Every level requires an approved design, a bounded piece, observable acceptance criteria, and focused validation. Lower guidance gives the worker more discretion; it does not relax the handoff checks.

Pi applies the setting through the implementation tool’s guidelines in its default system prompt. A replacement `SYSTEM.md` must supply its own guidance. In `codemode.mode: "only"`, the guidance is available through the tool catalog and may not be shown up front, depending on `codemode.inlineBudget`. External MCP clients prepare their own designs.

The child checks its confidence before edits, after significant milestones or unexpected results, and before returning. It records machine-readable checkpoints in the ledger, stops below 80%, and reports the lowest score. Pi accepts a handoff only when the child and piece completed, the ledger changed, the design stayed unchanged, and the report matches a valid checkpoint sequence at or above 80%. The parent must still inspect the report, diff, checks, and cumulative ledger before moving on. Each worker must append to the ledger without changing the earlier bytes. Split a `needs-decomposition` result; resolve blockers or clarify the design before redispatching a `blocked` piece. Use vetting when the stakes warrant it.

Pi streams the ledger before and after the worker runs to verify that the original bytes are unchanged. There is no 250,000-character cutoff. Workers can read the latest section of a long ledger and consult older entries as needed. `confidence-history-replaced` means the original bytes changed or disappeared; `confidence-history-unreadable` means Pi could not verify them. Both reject the handoff. Check the report for a native retry target before repairing history.

Only new standalone lines count. Use the literal label `current`, for example `<!-- implementationsubagent-confidence:current:initial:85% -->`. Append `initial`, zero or more sequential `milestone-1`, `milestone-2`, …, then `final`, each with its actual score. No UUID lookup is needed. If the worker omits the label or uses a different, fresh ID consistently, Pi binds the scores to this run without changing the file or repeating work. Earlier checkpoints never count. A reused explicit ID, conflicting labels, missing checkpoints or a mismatched minimum produce a diagnostic in the verification and in `confidenceErrorCode` and `confidenceError`.

### Recover a rejected implementation

In managed mode, the parent can correct routine errors in the same turn under existing user authority. Wait for the writer and its children to finish cleanup. Keep the original foreground response intact in context. For a detached worker started directly with `task_start`, retrieve `task_result` and confirm intact delivery. A status lookup cannot replace a missing, filtered or truncated report. Inspect the report, partial edits, ledger, diff and focused checks before continuing.

For a managed foreground call through an extension, return the native report unchanged as the wrapper's only content. In codemode, use `return await tools.implementationsubagent(request)` as the only call and output. Return the actual handoff, not a copy. This lets Pi forward an intact reviewable rejection within the output budget. A filtered report or a summary cannot authorize a retry. Submit the reviewed correction as a direct parent call.

**With a native retry target:** revise the assignment for the same design. For example, a worker stopped at 79% because two adapter files were outside its assigned scope. If the original request covers them, name the files in the revised assignment. Include this field in the direct `implementationsubagent` arguments or the direct `task_start` request object:

```json
{
  "retry": {
    "taskId": "<native retry target from the rejected handoff>",
    "review": "Reviewed the report, ledger and diff. Only the ledger changed; the existing request covers both adapters. Added both paths and their focused tests.",
    "existingAuthority": true
  }
}
```

Changing only `retry` is not a revision. Review each new rejection and use only the latest native target. Keep the design and ledger unchanged between attempts except for the verified repair or rotation below. For a bookkeeping error alone, ask for an evidence-only correction, not a redo. Every worker needs fresh evidence. There is no retry count limit. Pi never retries automatically.

**Without an eligible target:** after inspection, preserve partial work, resolve the execution, format or scope issue and submit a corrected assignment **without** `retry`. This does not clear a failed required result. Missing delivery, lost reports and explicit approval requirements are not routine errors.

**Damaged ledger history.** If the rejected report requests repair, restore the exact pre-worker ledger prefix, including line endings and archive links. Preserve the rejected work and subsequent entries. If verification reports a mismatching byte or range, no worker starts. Correct the prefix and use the original target again in this turn. For a detached refusal, retrieve its result too. All bytes present after repair count as previous history, not new evidence.

**Optional ledger rotation.** You do not need to rotate a long ledger. If you want to archive completed history, wait until the worker and its children have finished. Compute the SHA-256 of the exact ledger bytes, including the original line endings. Move the file without modifying it to `ledger-<sha256>.archive.md` in the same directory. At the original ledger path, write exactly this line followed by one LF or CRLF, replacing `<sha256>` with the 64 lowercase hexadecimal digits:

```text
[Previous ledger](ledger-<sha256>.archive.md)
```

Pi verifies every linked archive. Keep them as regular, unmodified files, not symlinks or hard links. A reviewed retry after rotation requires the exact rejected ledger as the immediate archive and no extra text in the new ledger. Use it only to verify existing work and append fresh evidence. Rotation does not grant a retry target, restore a lost report or authorize new work.

After verified repair or rotation the retry is **evidence-only**. Preserve implementation edits. Inspect the work, verify checks and append fresh checkpoints to the active ledger only. List authorized shell commands verbatim in `focusedValidation` (one command per entry). If the checks are descriptive, the parent can supply the results instead. These commands are not sandboxed.

If the worker reports `## User approval required`, ask the user the specific question and wait for their decision in a new prompt. Do not claim existing authority. For irreversible report loss, follow the inspection procedure under [required results](#model-calls-and-required-results).

### Split a piece

A managed foreground `needs-decomposition` result is **not** an accepted handoff. A valid 79% scope stop can still be a `clean_decomposition`. After reviewing the report, ledger and changes, the parent can submit a smaller piece in the same run, including `/goal`. If the split arose on a reviewed retry, the smaller assignment still needs `retry` referencing the split's task ID because earlier partial edits need review. Pi never retries the assignment automatically.

For a clean split, the worker must finish successfully with valid confidence evidence, no pending approval, an unchanged design and an updated ledger. Pi checks the actual destinations of native `edit` and `write` calls, not just the spelling of the requested paths. Only the worker's own ledger can change. Use native reads (`read`, `grep`, `find`, `ls`) for inspection. A nested `readsubagent` can qualify if Pi verifies its reads, including reads batched by the default scout `codemode`, and successful cleanup.

The handoff verification and `task_status` explain whether the parent can continue. For example, `split_shell` means a shell call prevented Pi from verifying the worker's effects, even if the command was intended only for inspection. When Pi cannot verify a clean split, inspect the effects, preserve partial work and resolve the failed check before submitting a smaller corrected piece. Do not replay the original assignment or attach `retry` without a target.

By default, the worker stops when a failure needs diagnosis. To let it continue, turn on **Allow implementation agent to debug** in `/settings` and run `/reload`, or set `"allowImplementationDebugging": true` in the parent agent directory’s `settings.json`. The worker handles routine errors itself and calls `debuggersubagent` for substantial unexplained failures. It checks the diagnosis, applies an in-scope fix and reruns the failing check in the same piece. A first failure alone no longer forces a stop. The worker still stops if it cannot resolve or verify the fix, needs work outside the piece, or falls below 80% confidence.

The setting adds `debuggersubagent` to the worker’s default tools independently of `/debuggersubagent off` in the parent. Turning off **Use debuggersubagent** in `/settings` prevents nested use too, even if **Allow implementation agent to debug** stays on. If `--exclude-tools` or the worker’s `defaultTools` removes it, the worker still stops for diagnosis. The same setting applies to workers started through `subagents-mcp --implementation` after restarting the server. MCP clients cannot call the debugger directly.

Only one implementation child runs at a time per Pi process. Do not target the same document or ledger from another session concurrently. The worker inherits the parent's `--exclude-tools` and cannot delegate implementation or vetting. Its restrictions on file edits, shell commands, Git, and installs are workflow rules, not an OS sandbox. An implementation run has a 45-minute deadline.

## Diagnose a failure

When active, `debuggersubagent` is intended for substantial unexplained failures, such as a test that passes alone but fails in the suite. Send one diagnostic `task` and focused `evidence`: a sanitized excerpt or the exact diagnostic paths. Add a known local reproduction `command` and repository-relative source `paths` when available. The debugger investigates and reports whether the cause was confirmed, narrowed, or remains unresolved, with evidence, a proposed fix, a verifying check, and blockers. The parent decides what to change and verifies the original failing path.

The child can run bounded local checks, which may produce disposable test or build outputs. It cannot use the built-in `edit` or `write` tools, even if its role profile requests them. The rules against edits through shell commands, dependency installs, configuration changes, and Git or remote mutations are instructions, not an OS sandbox. The debugger and its nested scout inherit the parent's `--exclude-tools`. The debugger can ask the scout for factual source anchors but must not share diagnostic evidence or delegate diagnosis. A debugger run has a 30-minute deadline.

## Goal mode

Start from an idle session with `/goal Add CSV export and test empty input` or `/goal @docs/export design.md`. The file path is relative to the session's working directory unless absolute. Pi reads the text once; editing the design later does not change the goal for that run.

The current session does the work. When it would otherwise stop, Pi starts one fresh `goalanalyzer` to check the requested outcome. It works in both execution modes, even with `vettingagents` disabled. The four vetting reviewers run separately from goal checks.

- **Done:** The analyzer explains what evidence shows the result is ready to hand over. The worker's answer stays the final answer. Optional polish and the user's later acceptance are not requirements.
- **Continue:** The analyzer identifies a missing requirement and gives the same worker one concrete action with an observable success condition. For example, if a CSV export works but empty input is untested, the next step might be to add and run an empty-input regression test.
- **Blocked or stalled, not verified:** Pi stops if a required decision, permission or resource is missing, no useful authorized action remains, or two consecutive retries make no material progress. Workspace progress requires a fresh worker result that changes the assessment, not just another tool call. A substantive revision to a requested text answer can count without tools. Failed or malformed analyses never approve the result.

Run `/goalanalyzer model` to pick a project model and `/goalanalyzer thinking` to pick the role's thinking level. Use `/goalanalyzer globalmodel` for a default across projects. As with [other profiles](#configure-each-role), append a value to set it directly or `default` to reset that setting. `/goalanalyzer` shows the current configuration. The analyzer has its own profile, not the vetters' settings. Each check incurs one analyzer run, which can make multiple model requests. Usage counts toward the session total.

The analyzer receives the goal, scoped progress, latest answer, recent attempts, new tool result labels, background task status, recent visual reviews with image paths, and receipts for shell commands cited in the goal or progress. It does not receive the full transcript or raw shell logs. It runs in memory and can inspect text with `read`, `grep`, `find` and `ls`. These reads are not confined to the workspace. Its profile can narrow those tools but cannot enable shell, edits, delegation, image input, extensions or MCP. Goal mode does not grant additional permissions or waive required project checks.

`goalanalyzer` is internal to `/goal`, not a tool the worker can call or launch in the background. If you use an explicit `--tools` allowlist, include `goalanalyzer`. `--exclude-tools goalanalyzer` disables automatic goal checks. Extensions observing `tool_call` and `tool_result` see `goalanalyzer` for these checks.

`/goal` shows whether goal mode is on. `/goal off` cancels pending review and prevents another automatic turn without interrupting work already underway. Escape aborts the run. Goals do not restart when a session is resumed.

## Execution mode

By default (`legacy`), Pi calls each specialist directly. To limit concurrent work, choose **Subagent execution mode** in `/settings` or enter `/subagents mode managed`, then run `/reload`. Calling a specialist by name still returns its result in the foreground. The same five tools, model settings and exclusions apply.

In managed mode, **Max concurrent subagent tasks** in `/settings` limits top-level invocations per session (1–16, default 3), not model connections. A vetting call uses one slot for all four parallel reviewers, and nested workers share their parent's slot. Up to 32 calls can wait for up to five minutes. The earliest runnable job starts first. An independent reader can pass a writer waiting for a resource, but a later conflicting job cannot. Implementation work requires immediate capacity and the process-wide implementation lock; it never queues.

`/subagents mode` or `/subagents mode status` shows the effective and saved settings without calling a model. If an extension owns `/subagents`, legacy mode runs the extension; use `/settings` instead. Changes are saved in the parent agent directory, not the project, and apply together on successful `/reload` or startup. Wait for active work to finish or cancel it and wait for cleanup before changing settings or reloading.

To switch back, enter `/subagents mode legacy` and `/reload`. The saved limit stays available for next time. A failed managed call is never retried automatically in legacy mode.

## Background tasks

After switching to managed mode, enable **Background subagent tasks** in `/settings` and `/reload`. This is off by default and independent of **Use sidetask**. For example, to enable both in the parent agent directory's `settings.json`:

```json
{
  "subagentExecutionMode": "managed",
  "subagentTasks": { "backgroundExecution": true, "sidetask": true }
}
```

Try `/sidetask run Compare the configuration formats in docs/formats.md` while idle. With both settings enabled, this starts **optional** work after the launch receipt. Keep working once you have the ID. Optional completion doesn't start a new parent turn. Ask Pi to retrieve and use the report if needed.

- `/tasks` opens the local browser, even during a run. Select a task or use `/tasks <id>` for progress, cost, available history and a report preview. Inspection makes no model call and doesn't acknowledge delivery. The status row counts active background roots (including queued and draining work) and ready results (terminal, not yet acknowledged by the parent model), not individual reviewers. A ready result can be a failure.
- Use the browser's cancel action or `/tasks cancel <id>` to stop just that task and its descendants. Cancellation is cooperative: wait for draining to finish. Aborting the parent cancels its outstanding work. Quitting cancels all work. **Cancellation does not undo edits or charges.**
- Collect reports before reloading, changing branches, switching sessions or rolling back to legacy. Wait for live work or explicitly cancel it first. Reports and IDs belong to one runtime generation. At most 32 background roots are retained; older optional or acknowledged results can expire. History isn't a live handle. Restarting won't recover workers or reports, and a hard kill can lose final usage and interrupt cleanup.

### Model calls and required results

Pi shows a waiting notice after three minutes without meaningful model progress. It interrupts the response after ten minutes without progress, or if one unfinished tool argument stream repeats a pattern of 1–16 characters for 4,096 consecutive characters. Repetition counts across chunks. For `edit` and `write`, a half-second grace period lets a repeated section finish or give way to new content. This is not a size limit on edits or a time limit on a running tool. Pi discards all calls from that response and does not replay earlier tools.

If a background worker cannot recover, the UI shows the task ID, reason and response duration. The parent receives a `task_state` event with `responseStop` and a notice on its next request, without polling. A required worker can wake a parked parent before cleanup finishes. An optional worker does not start a new parent turn. Use `/tasks` to inspect or cancel remaining work. Once the task ends, collect `task_result` and review earlier edits and the ledger. Follow [implementation recovery](#recover-a-rejected-implementation) for a stopped implementation.

Direct role calls still wait. For independent work the model can call `task_start` with a callable role and its normal request, for example `{"role":"sidetask","request":{"task":"Compare both formats"},"required":true}`. Tool selections, `--tools` and `--exclude-tools` still apply. Launch requires an eligible role and all four controls. A reserved receipt is provisional until its successful tool batch commits. In a later batch use `task_status`, `task_wait` (1–16 IDs, any or all, default 30 seconds, maximum 120), `task_result` or `task_cancel`. A wait timeout doesn't cancel work. Repeated retrieval doesn't rerun or rebill the worker.

To overlap background and foreground work, send the `task_start` calls together, then call the foreground tool in the next turn. In a mixed parallel batch, direct `task_start` calls reserve only after ordinary tools finish, so a slow foreground call doesn't consume the 30-second reservation window. Sequential batches and calls inside scripts keep their own ordering. A failed or cancelled batch still cannot launch workers.

There is no cumulative launch limit per prompt or `/goal`. The 32 background slots limit simultaneous live tasks and retained reports, not completed work over time. Collect required results as they finish. If all slots are occupied by live or unacknowledged required work, wait or retrieve those reports before launching more.

You can launch distinct tasks on consecutive turns. Repeating the same request without intervening progress returns the existing task ID instead of starting another worker. A list followed by individual status checks, new task states, and genuine new tool work are distinct from repeated empty polling. `task_wait` with `mode: "any"` returns when one requested worker finishes. After a repeated timeout Pi can wait for required work without making more model calls.

When repeated controls trigger a system stop, Pi cancels outstanding required work, waits for cleanup, then gives the parent one tool-free response to explain progress and what still needs attention. A final answer does not verify the run or acknowledge missing reports. User interruption, a permission stop or turning off the goal can prevent this response.

`task_status` and `task_wait` distinguish foreground calls (`detached: false`) from background tasks. A foreground report comes back in the original role response; there's no second copy for `task_result`. Retrieve a background report directly on a completion notice, a retrieval reminder or `resultAvailable: true`. A mistaken foreground lookup after checking its status gets one explanatory turn per run when no required delivery is pending. It doesn't count as delivery or reset the polling limit.

In codemode, return the exact single-use token as the **sole** script result. Use separate calls for launch and retrieval:

```js
return (await tools.task_start({role: "sidetask", request: {task: "Compare both formats"}})).deliveryToken
```

```js
return (await tools.task_result({id})).deliveryToken
```

Use the committed receipt's ID for `id`. Printing, wrapping, saving for another call or discarding the token doesn't export the receipt or report. Only one export per outer call is supported. Failed, truncated or filtered exports don't count.

Tasks are **required by default**. Set `required: false` only for research that cannot affect completion. The parent can park without model calls until required work finishes. Each required report must survive retrieval, hooks, persistence and projection intact into the next parent request, followed by a successful, non-truncated response. Status, notices and user inspection aren't enough. A retry must prove delivery again on the successful request. If compaction removes an already acknowledged report, Pi remembers its delivery and outcome for this run, not its text or permission to retry. Explicitly removing the evidence is different from compaction. The parent must finish with a nonempty stop answer. The run is **not verified** if the parent ignores the bounded retrieval reminder or a required failure, rejection, cancellation or oversized result remains unresolved. A verified task outcome isn't project approval or a favorable review.

`resultAvailable: true` means the report can be read. `acknowledged: true` means the parent received it on a successful request. Acknowledgment is automatic. There is no acknowledgment call, and a different `deliveryToken` on a second read does not mean a second worker ran.

If delivery fails, `task_status` and `task_wait` show `deliveryIssue` and `deliveryGuidance`. A dropped result needs a separate successful `task_result` call. An interrupted response needs a successful response after recovery. If the request cannot be audited or the report no longer matches, check provider and context hooks before trying again. Repeating an altered result cannot clear the fence.

For a completed, accepted background implementation with failed delivery, Pi allows one diagnostic (a refused direct implementation launch or a direct `task_status` for that ID) and one fresh direct `task_result` in the same run. Neither counts as progress until the report reaches the parent intact. Repeated unsuccessful attempts still stop.

Background implementation is always required. Avoid conflicting edits, Git operations and dependent work. Before advancing, require delivery acknowledgment and review the handoff, diff, ledger and validation. If another implementation is blocked, follow the instructions for the task ID in the error. Wait for a running or draining writer to finish. Even for cancellation before worker dispatch, retrieve `task_result` and confirm delivery before assigning corrected work.

An accepted [reviewed retry](#recover-a-rejected-implementation) satisfies only the linked required results in that review chain, including a delivered detached prefix mismatch. The original failures and reports remain in history. A failed revision, an unlinked assignment or success on a different task cannot satisfy those requirements. Unrelated failures still prevent verification.

If a failed implementation's report is irrecoverably lost, inspect partial files and the ledger first. While idle, open its `/tasks` detail and confirm failure and artifact inspection if offered. This permits recovery on a new user-directed run, not acceptance of the failed piece.

### Host limits

Print and JSON one-shot modes support foreground role calls only, not manual task commands or detached IDs. In long-lived RPC use [typed task commands](rpc-commands.md#subagent-tasks), not `/tasks` as a prompt. Submit manual `/agents run`, `/sidetask run` or `/sidetask fork` via idle `prompt`, never `steer` or `follow_up`. Watch `task_state` and `task_run_outcome` before `agent_settled`; parent idle doesn't imply optional work has ended. Embedded SDK sessions default to foreground; background hosting requires `subagentHost: "sdk-long-lived"` and awaited `session.shutdown()`. `subagents-mcp` stays direct with no task tools or sidetask export. Workers can't launch background tasks.

## Custom agents

Enable managed execution and set **Custom agents** in `/settings` to `global` or `global-and-project`. The default is `off`. Run `/reload` after saving preferences or editing definitions. You can also set the scope in the **parent agent directory's** `settings.json`:

```json
{
  "subagentExecutionMode": "managed",
  "subagentTasks": { "customAgents": "global-and-project" }
}
```

Put one Markdown file per role directly under `<agent-dir>/custom-agents/` (normally `~/.pi/agent/custom-agents/`) or, with project discovery enabled, `<checkout>/.zzpi/agents/`. Project roles reuse [project trust](security.md#custom-agent-discovery). No other agent directories are imported.

For example, save `.zzpi/agents/performance-auditor.md`:

```markdown
---
name: performance-auditor
description: Compare rendering and simulation costs using existing source and measurements.
command: perf-audit
tools: [read, grep, find, ls]
---
Cite file and line evidence, distinguish measured costs from estimates, and recommend the next measurement. Do not run a benchmark.
```

Ask Pi to use `project:performance-auditor` on a specific question. The model calls `custom_agent` with the source-qualified ID in `agent`, a `task` and optionally `title`, `context`, `relevantPaths` or `expectedOutcome`. For a global file the ID is `global:performance-auditor`. There is no bare-name lookup or fallback between scopes. With [background execution](#background-tasks) enabled, `task_start` accepts `role: "custom_agent"` and the same assignment in `request`. Neither path requires sidetask.

To use this example directly, run these commands in the interactive editor:

```text
/agents
/agents show project:performance-auditor
/agents run project:performance-auditor Compare the hot paths in src/water.ts and src/hull.ts
```

The optional `command` field gives this exact definition a shortcut: `/perf-audit Compare the hot paths` is equivalent to `/agents run project:performance-auditor Compare the hot paths`. Use the lowercase role-name grammar below, without `/`. This is separate from the `commands` shell allowlist. Built-ins, extensions, templates, skills and workflow commands keep their names. A duplicate or reserved shortcut is disabled; `/agents` shows why. The qualified role remains available. Reload after changing definitions. Submit shortcuts directly while idle, not via startup text, queued input or templates.

List and show are local operations. Use `/agents show <id>` to check effective tools and shell restrictions. Run requires an idle session, a callable native `custom_agent` and a result channel. In a saved session, send one conversation message first so usage can be recorded. With `--no-session` usage stays in memory. If background tasks are enabled the command returns an optional task ID before launch. This optional run cannot launch `implementationsubagent`. Use `/tasks` to inspect or cancel it. Otherwise wait for the report or press Escape to abort. The command text is not added to parent dialogue.

In `/settings` → **Agent models and thinking**, search for a qualified ID and choose **Custom model** or **Custom thinking**. Alternatively, use `/agents model <id>` or `/agents thinking <id>` for a picker. Append a configured `provider/model` or thinking level to set it directly. Append `default` to clear one field, or use `/agents reset <id>` to clear both. Overrides are stored in `<agent-dir>/custom-agent-profiles/`, not in the definition. They apply only to that source, root, name and definition digest. A changed definition requires a new selection. Thinking is clamped to the selected model. For manual runs select a physical parent model, not an unresolved virtual route. Custom dispatch refuses a changed provider or endpoint, model-level headers and URLs containing credentials, a query or a fragment. A reset clears the selections but can leave an empty profile record so an older open picker cannot undo the reset.

By default custom agents receive the explicit assignment and their role instructions, not conversation history. File paths are hints, not attachments. Workers run in memory and return advisory reports, not specialist reviews or approvals. They inherit the issuing physical model and thinking level unless the user has selected an override. Files may specify only `model: inherit`, `thinking: inherit` and `context: explicit` for these optional fields.

### Share context with a custom role

Only a root caller can request history. `/agents selected project:performance-auditor Compare the alternatives` quotes the last three eligible turns. `/agents fork project:performance-auditor Compare the alternatives` requests all eligible text, including labelled compaction background, and requires the global `subagentTasks.contextForking: true` setting. Neither requires sidetask. The manual cutoff is the last eligible parent request, excluding its answer. `/agents run` and shortcuts never opt in.

For direct `custom_agent` calls or a `task_start` request, set `contextMode` to `selected` (optional `recentTurns`: 1–8, default 3) or `fork`. The snapshot belongs to the issuing request. Selected can omit older whole turns to fit 16,000 characters and the input budget, reporting the omissions. Fork refuses rather than truncating at 256 KiB of quoted evidence or the input budget. Edits or compaction may invalidate a snapshot.

**Copied text can contain secrets and costs input tokens.** The [sidetask evidence and verified destination restrictions](#sidetask) apply, including the same physical model, endpoint and credential source on every send. Use a plain configured-key `openai-completions` provider in `models.json`, without role overrides or session-affinity routing. Stock OpenAI Responses (both API key and Sign in with ChatGPT) is not supported for inheritance. Use explicit assignments instead. Inherited workers cannot delegate to specialists or send image follow-ups. A specialist calling a custom agent always supplies an explicit assignment. Ordinary tools can still read and change files as allowed below.

### Choose tools for a custom role

For a project with a `check:docs` script, save `.zzpi/agents/docs-author.md`:

```markdown
---
name: docs-author
description: Write and check project guides.
tools: [read, write, edit, bash, readsubagent]
commands: ["npm run check:docs"]
---
Ask the scout where the feature is implemented. Write the requested guide,
edit the docs index, run npm run check:docs and report changes and results.
```

- Omit `tools` for `[read]`, use `tools: []` for no tools, or use `tools: "*"` for all eligible native tools. Only tools the parent can call are available. Exclusions and image settings still apply.
- List `read`, `write`, `edit`, `grep`, `find`, `ls`, `bash`, `powershell` or, for parent-launched roles, any of the five built-in specialists above. Task controls, `sidetask`, `custom_agent` and custom role names (including scoped IDs) are not valid. Custom agents cannot call other custom agents, even through a specialist.
- `commands` optionally limits direct `bash` and `powershell` requests. The entire string, including arguments, must match one entry exactly. No globs: the example rejects `npm run check:docs && npm test`. Omit `commands` for no command filter or set `commands: []` to deny all direct shell calls. Listing commands does not enable a shell.

**Review definitions before enabling them.** Tools can change files outside the checkout and execute code with your permissions. A command list is [not a sandbox](security.md#custom-agent-discovery).

A managed specialist called directly by the root session can opt in by setting `"defaultTools": ["+custom_agent"]` in its [role profile](#configure-each-role), for example `~/.pi/agent/subagents/readsubagent/settings.json`. This is off by default and unavailable to the blind visual critic and sidetask. The custom worker shares the same task slot, not a new root. It inherits the specialist's model and thinking by default and can use only ordinary native tools available to **both** the specialist and the root, not further specialists.

Use a lowercase ASCII name starting with a letter, with letters, digits and single separating hyphens, at most 48 characters, matching the filename stem. Native names are reserved. Provide a one-line description (up to 240 characters) and nonempty body (up to 16,000 characters). Keep each catalog directory to 32 entries and each Markdown file to 32 KiB of UTF-8. Links, conflicting spellings and unknown or duplicate YAML fields are rejected. Overflow disables the affected catalog rather than publishing a subset. The combined tool declaration must fit 32 KiB. A catalog that exceeds this budget is not advertised; shorten descriptions or reduce the number of definitions.

## Parent workflows

In a managed session with custom agents enabled, submit a workflow directly while idle in the terminal or via RPC `prompt`. Bind the indicated shortcuts with `command` on trusted custom definitions. These are **foreground** commands even when background execution is enabled. They do not start parent dialogue. In saved sessions send a conversation message first so Pi can record usage. Use `/tasks` or RPC task controls during the group to inspect or cancel one job; abort cancels the group. Wait for the combined report, including any failed, cancelled, skipped or unresolved checks. Reports are private UI notifications, not acknowledgments of model-launched tasks. They do not survive restart.

- `/fanout global:docs,perf -- Compare the two implementations` shares a literal task across up to 16 qualified roles or active shortcuts. For different assignments use `/fanout global:docs: Check links ;; perf: Review costs`. Without a task, roles run their standard audit.
- `/closeout-audit [scope]` uses `engine` for boundaries and related proposals and `perf` for performance and budgets. It adds `asset` for mechanical checks when `assets/` contains a GLB or you pass `--with-assets`. Use the flag for trees exceeding the 4,096-entry scan limit.
- `/asset-review model.glb | front.png,side.png | reference.png -- Owner's visual target` first uses a read-only `asset` definition. Report a named finite observation such as `measurement: width=3 m` as an evidence item. Missing measurements, blocked or unresolved reports stop the workflow. The isolated native `visual-critic` then receives only the owner's brief, captures and positive references. Use comma-separated PNG/JPEG paths. No first report goes to the critic. A non-blind or non-passing verdict cannot clear the check.

The parent coordinates jobs; grouped custom agents use ordinary native tools only. Custom workers with shell access share a single Cargo/GPU lane. Unconfined writers serialize with other writers; host-owned disjoint outputs and independent reads can overlap. This scheduling is per session, not a sandbox or cross-process lock. The process-wide single implementation worker rule still applies.

### Session wrap

In `/settings`, set **Subagent execution mode** to **managed**, choose a route below and run `/reload`. Check `/subagents mode status`. Wrap is independent of [local learning](#local-learning); neither a manual nor an automatic wrap grants permission to remember anything.

- **Native:** Turn on **Native session wrap** (`subagentTasks.nativeWrap`). No role files, custom discovery or background tasks are required. Use a trusted project and a physical model. With explicit notes, Pi makes up to one additional billable, tool-free request to that model, without the parent transcript or project role instructions. It requests at most 2,048 output tokens where supported and times out after 90 seconds. The ChatGPT subscription route can omit the token limit. Pi renders your numbered notes as observations, the model's line classifications as interpretation, and prevention and continuation ideas as suggestions. Unreported facts stay unknown. With receipts alone, rendering is local.
- **Custom:** With native wrap off (the default), enable managed custom agents and bind `retro` and `handoff` to two distinct read-only definitions (`tools: []` is sufficient). Pi asks them independently and checks their evidence excerpts. The two roles can incur two calls. Native opt-in takes priority over these bindings. No failure switches routes. Conflicting command owners block execution.

Submit `/session-wrap parser-fix Fixed the parser. Unicode input remains untested.` directly while idle in the terminal or RPC `prompt`. In saved sessions send a conversation message first for usage accounting. Pi creates two documents relative to the working directory (UTC date):

- `docs/architecture/retrospectives/YYYY-MM-DD-parser-fix.md`
- `docs/handoffs/YYYY-MM-DD-parser-fix.md`

Use 1–64 lowercase letters or digits separated by single hyphens and up to 12,000 characters of notes. Explicit notes replace receipts, go to the selected route and are included in both files. Do not include secrets. Without notes Pi can use recent retained task receipts (role, status and delivery only), not the transcript. Receipts don't establish project results. Include notes for specific decisions, failures, artifacts and next steps. Work must be drained and required reports delivered. Check the summary and paths: existing outputs are never replaced, and retrying on the same date asks for missing files only. A partial run leaves successful files in place. These documents are advisory, not proof of project completion.

To opt into automatic close-out, enable **Automatic session wrap** (`subagentTasks.wrapAfterVerifiedTasks`) and **Background subagent tasks** separately in `/settings`, then `/reload`. Once a directly prompted parent run verifies delivery of required tasks and produces an answer, Pi uses those task receipts for a `tasks-<digest>` wrap before settlement. It writes project files; the custom route can incur two additional worker calls. It skips busy or ineligible runs; ordinary turns, manual workflows, restart, reload and shutdown do not trigger it. A failed wrap does not change the original task outcome. Disable the setting and reload to stop automatic wraps.

## Local learning

Pi can remember a specific lesson for later sessions. This is local storage and retrieval, not training. All four **Learning:** [settings](settings.md#tools) default to off. `/learning` controls are local, not model calls. Project records are plaintext in `<project-root>/.zzpi/learning/lessons.json`. Subdirectories share the nearest Git root; outside Git the working directory is the root. The private agent directory holds consent and a digest of the project file, not a copy of its records. Only explicit promotion creates a separate global record. Recall adds input tokens to a matching request and shares the observation, advice and uncertainty with the approved provider. Review [privacy and trust](security.md#local-lessons) before enabling either.

### Try one lesson

Open `/settings`. Set **Subagent execution mode** to **managed**, then search for **Learning: capture lessons** and **Learning: recall lessons** and enable each. Leave observation, reflection and wrap off for this example. Saving preferences does not grant permission, approve a lesson or authorize disclosure.

1. `/reload` or restart. In a saved session, explicitly confirm `/trust` for the checkout root and working directory **after** opting in, even if the project was trusted before. Restart if needed for the decision to take effect. Check `/learning status` and run `/learning grant` in the checkout.
2. Submit `/learning capture asset scale | Export bounds differed | Check decoded asset bounds before debugging shading | Cause uncertain`. Nothing is shared yet. Use the `p-…` ID from the private notice in `/learning show ID`, then `/learning accept ID` or `/learning reject ID`.
3. Select the intended model and account. Run `/learning disclose` to authorize relevant, approved project and global advice for this checkout on that destination. `/learning silence` stops disclosure. `/learning revoke` withdraws both the grant and disclosure without deleting the lessons.
4. In a fresh saved session here, ask `Inspect the asset-scale mismatch`. The first eligible root request can include the advice. The private notice shows the matching keywords, advice, basis and review command. `Check dependency versions` does not match these keywords.

Use `/learning list` and `/learning show ID` to inspect local records. Do not hand-edit or commit the project file. Pi checks it against the private digest and refuses unbound, edited or superseded content. You can still silence or revoke sharing when the project file is damaged. See [interrupted lesson writes](security.md#interrupted-lesson-writes) for recovery. A lesson needs 2–6 distinct specific keywords, followed by three single-line plain-text fields separated by `|` (at most 320 characters per field). Use short sanitized English text, not paths, commands, credentials or copied output. Observation and proposed change are separate; a recommendation is not a verified fact.

- `/learning correct ID keywords | observed | change | uncertainty` immediately withdraws the old version. The replacement needs fresh approval. Accept only after reviewing the current version in this session. Supplying a new owner note counts as review; for an automatic candidate or changed evidence, run `/learning show ID` first.
- `/learning reinforce ID another distinct observation` records another owner validation of active advice. Duplicate evidence or seeing the lesson again does not add confidence. After 90 days without validation advice stops matching. `/learning retire ID` stops use but keeps the record; `/learning forget ID` deletes it. Rejected advice cannot be recaptured from the same evidence while its record remains.
- `/learning promote ID keywords | observed | change | uncertainty` requires active project advice and fresh, sanitized, project-independent wording. It creates a separate pending `g-…` record. Approve it separately. Each receiving checkout needs its own trust, grant and disclosure. Correct or forget promoted copies separately.

### Observe a run

In `/settings`, **Learning: observe checks** (`subagentTasks.observeLearning`) keeps up to 32 typed outcomes from one directly prompted run in memory. `/learning reflect` shows that chronology, including failed attempts and omissions. The check allowlist is exact: `npm run check`, `npm test`, `npm run test`, `cargo check`, `cargo test`. This records outcomes only if the agent actually ran those tools; enabling observation **does not run checks**. Shell composition, extra arguments, replaced tools, nested calls, overlapping operations and redacted or modified contexts cannot establish a matched retry.

Separately enable **Learning: reflect after recheck** (`subagentTasks.reflectAfterRecheck`) and run `/reload` for one local reflection after a completed foreground run with a failed check, successful native edit or write, then the same check passing. This shows sequence, not causation. Incomplete runs or outstanding work can skip it. With prior capture consent this also proposes a generic pending lesson. Use `@last` as the observation in a project note to cite a current matched recheck under the same grant. No dialogue, source, shell output or previous lesson is used as automatic evidence. Reflection alone makes no provider call, acknowledges no task and writes no files. With capture enabled and granted, the pending candidate goes into the project lesson file.

### Recall limits

Only the first eligible request of a direct, unchanged text prompt is considered. All keywords must match whole words. Project lessons take priority; Pi adds at most two records and 2,048 UTF-8 bytes of labelled, untrusted assistant-side evidence, not user instructions or system policy. There is no separate retrieval service. The item is not added to the transcript, cache-warming replay, summaries, task evidence or specialist context. Retries do not replay it. This cannot retract earlier requests or stop a model quoting the advice in a reply.

Supported destinations are the stock `openai` Responses route with a literal stored key or current Sign in with ChatGPT credential, and plain `models.json` OpenAI Chat Completions routes with a literal configured key, HTTPS or loopback HTTP, and no routing, header, compatibility or arbitrary body overrides. Not `openai-codex`. Stock Responses still does **not** support selected/fork inheritance. Changing model, URL, tenant or credential (including a refreshed access token) requires `/learning disclose` again. Disabled context, virtual models, provider payload/header hooks, unverified routes and ephemeral sessions skip recall.

## Sidetask

For an independent comparison or recommendation, enable **Use sidetask** in `/settings` after switching to managed mode, then `/reload`. This registers the tool and its command. [Background tasks](#background-tasks) require a separate opt-in. `/sidetask on`, `off` and `toggle` change only the current branch's active selection, subject to tool restrictions. `/sidetask status` shows that selection even during a manual call. To unregister, turn off the setting and `/reload`.

Try `/sidetask run Compare the two formats in docs/formats.md and recommend one`. Submit directly when idle, after a conversation message in saved sessions. `--no-session` keeps usage in memory. Only `run` and the separately enabled `fork` start work. Both take literal assignment text, not a parent prompt or an `@file` attachment. Without background execution, wait for the report or abort and wait for cleanup. Print and JSON modes do not accept manual commands.

The model can call `sidetask` with a `task`, optional title, context, relevant path hints and expected outcome. Review the `completed` or `blocked` report and verify its evidence. Keep using the specialists for orientation, implementation, diagnosis and review. The worker cannot grant approvals or change files. It can use only callable native `read`, `grep`, `find` and `ls` tools also allowed by its profile (normally just `read`; `--tools sidetask` allows reasoning only). **Reads are not confined to the workspace** and may send sensitive file contents to the model. No tool images, shell, writes, codemode, delegation, skills, extensions, packages or MCP discovery are available to the worker.

`/sidetask config` shows the restricted profile path, model, source and thinking. Use the [role pickers](#configure-each-role) or pass `default` to reset each scope. Explicit assignments use the project model, then the global role model, then the parent's resolved model, without automatic specialist fallback. Check project overrides before sharing data. Role-specific `models.json` and `auth.json` may supply explicit destinations. Thinking uses the role's per-model override, role default or parent level, clamped to model support. Trusted prompt text under `subagents/sidetask/` cannot remove the restrictions.

- `contextMode: "explicit"` (default and `/sidetask run`) copies no conversation history.
- `contextMode: "selected"` shares recent dialogue from the issuing request. Only this mode accepts `recentTurns` (1–8, default 3). Older whole turns can be omitted to fit 16,000 characters and the input budget. The report shows omissions.
- `contextMode: "fork"` shares all eligible text from the issuing request, including the current compaction summary as labelled background. It requires **Subagent context forking** in `/settings` (`subagentTasks.contextForking: true`) and `/reload`. A fork must fit both 256 KiB of quoted evidence and the target input budget with room for the answer. If it doesn't fit, ask for selected or explicit context instead. Pi won't truncate the fork or start a paid summarization.

For example, after discussing a design, enter `/sidetask fork Find a competing approach and compare its costs`. The cutoff is the **last eligible parent request**, not its answer or later unsent messages. Without an eligible request, use `/sidetask run`. This is not `/fork`: it creates no conversation branch and grants no additional tools. The child sees a fixed snapshot, not live updates. With background execution enabled the assignment is optional and returns an ID.

**Copied text may contain secrets and costs additional input tokens.** Only proven user and completed assistant text and eligible paired native tool results are shared, not raw shell results, task controls, hidden messages, images, tool arguments or private reasoning. Old tool results without proof of native execution are excluded. A summary can itself describe past work. Edits or compaction can invalidate a pending snapshot; they cannot recall text already sent. The child runs in memory without a child transcript. Reports returned to the parent remain ordinary history.

Selected and fork context require the same verified physical parent model, endpoint and credential source on every send. Currently only the stock `openai-completions` HTTP(S) transport for a plain parent `models.json` provider with a configured API key is supported. Built-in provider registrations, custom transports or headers, compatibility overrides, redirects, unverified transforms, project or role model overrides and role `auth.json` or `models.json` prevent sharing. The standalone Bun transport also refuses inheritance when an HTTP, HTTPS or all-protocol proxy is configured. If destination, provenance or context budget checks fail, use a new explicit assignment with only the information you intend to share.

## Enable and disable

In the terminal, use `/<tool> on`, `/<tool> off`, `/<tool> toggle`, or `/<tool> status`, for example `/readsubagent off`. With no argument, the command shows status. These commands change the current session's tool loadout without making a model call. They cannot bypass `--exclude-tools` or an explicit `--tools` allowlist. Set `"defaultTools": ["-readsubagent", "-vettingagents", "-implementationsubagent", "-debuggersubagent", "-visual-critic"]` in your ordinary [settings](settings.md#tools) to start new sessions with them off.

Use `/implementation-mode on|off|toggle|status` or `Ctrl+Alt+I` (configurable as `app.implementation.toggle`) to control the implementation worker without a model call. Pi saves the implementation mode on the current session branch.

For a persistent change in either execution mode, open `/settings` and search for **Use readsubagent**, **Use vettingagents**, **Use implementationsubagent**, **Use debuggersubagent** or **Use visual-critic**. Toggle the role and run `/reload`. These agent-directory preferences default to on. An unloaded role cannot be enabled by its slash command or called from a workflow. Reloading it does not rewrite `defaultTools` or override CLI exclusions.

Unloading the scout removes it from vetting, implementation and debugging workers. Unloading the debugger prevents implementation workers from calling it. Turning off only the parent's active role does not change those workers' tools.

The tools work without zz-plugs or extension discovery in the parent. When migrating, disable the old `readsubagent`, `vettingagents`, and `implementationsubagent` zz-plugs and the `visual-critic` custom plug so their lifecycle hooks and guidance do not also run. The native visual tool takes structured arguments, not a JSON string in `task`. The built-in scout does not intercept direct reads.

## Read a run

Tool cards show the request scope and the child model once it is resolved. While the child runs, the card shows turns, tool calls, and output size; each vetting lens has its own status. Finished cards show the Markdown report, completion status, and reported token usage and cost when available. The captured-exchange token estimate is labeled separately. Use the configured expand key to see the full report and saved child tool history. That history is not added to the parent model's report. The parent footer and session statistics include reported usage from all child runs, including nested scouts and runs that fail or are cancelled. Usage records do not enter the model's context.

`vettingagents`, `implementationsubagent`, and `visual-critic` also declare an `outputSchema`. Implementation returns `handoffAccepted`, separate execution and piece statuses, and document, ledger, and confidence evidence. Codemode receives the full `structuredContent`; the parent model sees a bounded Markdown report. Vetting returns `complete` and one result per lens. Completed lenses include a verdict, findings (`severity`, `citation`, `evidence`), and `verificationGaps`. A failed lens or malformed report makes `complete` false without dropping the other lenses. `complete` does not mean the change passed review.

The critic returns `blind`, the labeled image paths, and `review`. Pi checks for one assessment per candidate and one receipt per attached positive or rejected reference image. A title after a spaced dash (such as `Candidate 1 — Blue AI`) does not change the attachment label. Pi matches by label, not reply order. Missing evidence, a duplicate label or an invalid reply produces `incomplete` without scores; there is no correction turn. The parent sees the reason. Expand the tool card to inspect the original rejected reply, which is kept in tool details rather than appended to the model-visible report. For a complete review Pi applies the rubric's fatal-defect caps, computes the mean, and returns `pass` only if the mean meets `passScore` (default `7.5`), the primary meets `primaryPassScore` (default `passScore`), and there are no fatal defects. The primary does not have to be the highest-scoring view. A `fail` verdict is a valid review, not a tool execution error. For a blind gate require both `blind: true` and `review.verdict: "pass"`.

## Use the scout from another MCP client

Add a local stdio server entry in the MCP client. By default, `zzpi subagents-mcp` advertises only `readsubagent`. For example, a Claude Code `.mcp.json` entry can look like this:

```json
{
  "mcpServers": {
    "zzpi-scout": {
      "command": "zzpi",
      "args": ["subagents-mcp", "--cwd", "F:/work/my-repo"]
    }
  }
}
```

To also expose `implementationsubagent` (write/shell capable), pass `--implementation` explicitly at launch:

```json
{
  "mcpServers": {
    "zzpi-subagents": {
      "command": "zzpi",
      "args": ["subagents-mcp", "--cwd", "F:/work/my-repo", "--implementation"]
    }
  }
}
```

Use the absolute path to the executable if the client cannot find `zzpi` on its `PATH`, and replace the example workspace. Adding or removing the client entry enables or disables this connection; there is no separate server setting or per-call approval in zzpi. At launch, the server honors zzpi's saved **Use readsubagent** setting for `readsubagent`, and requires both `--implementation` and **Use implementationsubagent** for `implementationsubagent`. The client may apply its own tool approval rules.

Call `readsubagent` with a `question` and optional source scope such as `paths` or `symbols`. When enabled, call `implementationsubagent` with `implementationDoc`, `task`, `acceptanceCriteria`, `focusedValidation`, and optional `context` or `relevantPaths` (one active implementation piece at a time; concurrent `readsubagent` calls remain allowed). Tool calls cannot change the `--cwd` workspace directory selected at launch. Each role uses its normal zzpi profile and stores sessions locally; nested `readsubagent` inside `implementationsubagent` also follows **Use readsubagent**. Each call checks for a [project model override](#configure-each-role) in the workspace selected by `--cwd`, then the role's global default. There is no interactive parent model to fall back to. Replies include the capped report as text and in `structuredContent`, alongside status, model, timing, and token and estimated cost totals by provider and model when available (plus the verified `handoff` summary for `implementationsubagent`).

Only enable this server for clients you trust to run those role profiles and spend their provider budget. `--cwd` sets the default directory, not a filesystem sandbox: tools can access files outside it, trusted local profile customizations can grant additional capabilities, and `--implementation` grants code/test editing and shell execution with your user permissions. Rust-analyzer lookup is not enabled in this headless mode. No vetting, debugging, or visual-critic tool is exported.

## Batched scout lookups

The scout can use [codemode](codemode.md) by default, including when called by a vetting lens. For overlapping searches it can run `tools.grep` calls in parallel, deduplicate `path:line` hits, and return only the relevant anchors and snippets. Direct `read` and `grep` are still available for focused lookups. Batching can reduce the tool output sent back to the scout; it does not necessarily save a turn compared with parallel direct calls.

The default scout script has no `models` API, shell, or editing tools. To batch a particular MCP lookup, configure its server in the scout profile and add `+mcp__<server>__<tool>` to that profile's `defaultTools`. Configuring the connection alone does not grant the default batching script its tools. An explicit `codemode` selection in the role profile retains normal Pi codemode behavior, including `models` and its ordinary MCP discovery rules. To turn batching off, use `"defaultTools": ["-codemode"]` in `~/.pi/agent/subagents/readsubagent/settings.json` (or omit it from an explicit allowlist). The parent, vetters, and critic keep their own tool selections.

## Rust symbol lookup for the scout

Rust lookup is **off by default**. Search for **Rust symbols** in `/settings` for the per-checkout commands. Browsing settings does not start the analyzer. In a trusted checkout with a root `Cargo.toml`, run `/readsubagent rust on` to start `rust-analyzer` and index the workspace. `rust-analyzer` and Cargo must already be on `PATH` (with rustup, install the `rust-analyzer` component). The command waits for initial indexing and saves the opt-in only on success. `/readsubagent rust status` reports the current checkout's setting without starting anything. `/readsubagent rust off` forgets the opt-in and stops this session's server.

Pi stores the choice in the agent directory, keyed by the checkout's canonical path, not in the repository. Pi uses the outermost ancestor `Cargo.toml` up to the Git boundary. If Rust is in a subdirectory of a mixed-language repo, run the command from that Cargo workspace. Separate worktrees need separate opt-ins. On later sessions the first lookup starts the server; subsequent scouts (including those called by vetting) reuse it until the parent session closes. Separate running Pi processes do not share a server.

Only the scout gets `rust_symbol` (include it if the scout profile uses an explicit `defaultTools` allowlist): definition, references, or implementation at a **1-based line and UTF-16 column** in an on-disk `.rs` file. It returns workspace-relative locations, not file contents. No project plugin or MCP configuration is needed. The server watches saved files; immediately after an edit, results can briefly reflect the previous index. Pi disables build-script execution, procedural macros, and check-on-save in its analyzer settings; generated symbols may be missing. Use ordinary source search where semantic lookup cannot resolve a symbol.

## Configure each role

While idle, open `/settings` → **Agent models and thinking**. Search by role and setting. Available specialists, the goal analyzer and enabled sidetask offer **Project model**, **Global role model** and **Role thinking**. Trusted custom definitions use their qualified IDs and per-definition overrides. Choosing a row closes settings and opens that picker. Escape cancels without saving. Choose its default option to clear that scope only. If the session, checkout or catalog changes during selection, reopen `/settings`.

The native settings picker reads local model configuration, cached catalogs and available credentials without starting the child or installing packages. For a provider registered only by a child extension, use the role's slash command instead.

Run `/<tool> model` to pick a model **for this project**, or `/<tool> globalmodel` to pick the **default across projects**. For example, `/readsubagent model` changes the scout in this checkout, while `/readsubagent globalmodel` changes the default for checkouts without an override. Both commands also accept `<provider/model>` to select directly and `default` to clear only that scope. Neither changes the main session's model. The picker filters by provider, model ID, or display name and only shows image-capable models for `visual-critic`.

Project overrides are saved in `.zzpi/subagents/<tool>.json` at the nearest Git checkout root (including a linked worktree), or in the current directory when outside Git. Only the model selection is stored there. For example, `.zzpi/subagents/readsubagent.json` might contain:

```json
{
  "provider": "openai",
  "model": "gpt-6.2-sol"
}
```

The project override takes precedence over the existing global role default, then automatic model selection applies if neither is set (except [sidetask](#sidetask), which inherits the parent model). An invalid override or an unavailable configured model causes an error instead of silently choosing another model. MCP returns recovery instructions for model configuration errors without exposing raw diagnostics. Changes apply on the next call, including over MCP; `--cwd` selects the project, not the model directly.

Review `.zzpi` model selections in unfamiliar checkouts: they can select a different available provider or model, but cannot load project credentials, provider definitions, or extensions. The files are limited to 16 KiB, and Pi rejects symbolic links in the configuration path during validation. This is not a filesystem sandbox: saving or resetting assumes no untrusted process is concurrently replacing the configuration directories.

Use `/<tool> thinking` to pick a role's default thinking level, `/<tool> thinking high` to set it directly, or `/<tool> thinking default` to clear it. This changes only `defaultThinkingLevel` in that role's profile and takes effect on the next call. A per-model override in that profile still takes precedence, and Pi clamps the requested level to what the selected model supports.

Each role has its own global agent directory: `~/.pi/agent/subagents/<tool>/` (under `PI_CODING_AGENT_DIR` when set). The `globalmodel` picker saves `defaultProvider` and `defaultModel` there. All four vetting lenses use the `vettingagents` profile; a nested scout still uses the `readsubagent` profile. `/implementationsubagent config` shows the implementation profile path, configured model and scope (or `automatic`), and thinking default. If migrating custom model or prompt settings from the zz-plug, set them in this profile; Pi does not load the legacy JSONC config.

For the five specialists only, use normal Pi configuration files in the role directory:

- `settings.json` for model selection, thinking, tool selection, compaction, retries, and resource paths. `defaultTools` adds to or replaces the role's defaults using the same `+name` and `-name` syntax as the parent. Name the extension or MCP tools you want the role to use. Among built-in specialists, only vetting, implementation, and debugging workers can call the scout. Only an implementation worker with **Allow implementation agent to debug** enabled can call the debugger. For `+custom_agent`, see [custom role tools](#choose-tools-for-a-custom-role).
- `models.json` and `auth.json` for [local models and provider credentials](models-configuration.md). If omitted, each file falls back to the parent agent directory. Provider or auth state registered only in the running parent is not copied. If a role has no model configured in either scope, it tries the original zz-plugs default (`openai/gpt-6.2-sol`) if available, then the parent's selected model if available. Otherwise set a model explicitly. The critic requires image input.
- `SYSTEM.md` to replace the role's default prompt, `APPEND_SYSTEM.md` to add to it, and `AGENTS.md` for role-specific context. The scout, implementation, and debugger contracts are appended even with a custom prompt. The role does not silently inherit the parent's prompt, context files, settings, or discovered resources. Explicitly reference shared resources from the role profile if needed.
- `skills/`, `extensions/`, `mcp.json`, and [packages](packages.md) as in a normal Pi profile. Use `mcp-auth.json` in the role directory for its MCP credentials. Children run headlessly in the parent process: terminal UI features and process-wide environment settings are not separate per role.

Example `~/.pi/agent/subagents/readsubagent/settings.json`:

```json
{
  "defaultProvider": "openai",
  "defaultModel": "gpt-6.2-sol",
  "defaultThinkingLevel": "low",
  "defaultTools": ["-ls"]
}
```

Scout, vetting, implementation, and debugging runs save separate JSONL transcripts under each role's `sessions/` by default (or its `sessionDir`). Parent `--no-session` also keeps children in memory. The visual critic always runs in memory. Results distinguish child execution failure from the report's verdict and include the child model and any saved transcript path. Repeated identical tool turns or two-turn cycles stop instead of retrying indefinitely. Changing native file observations count as progress even when the worker repeats the same read, directly or in codemode.

## Submit a visual review

Give Pi the owner's brief and distinct absolute PNG/JPEG paths (1–12 captures and 1–12 positive references, up to 25 MiB each). List the primary deliverable first and include a motion strip for temporal effects. Do not include source, prior scores, author notes, or debug evidence. Omit `rubric` to use the general default (`passScore: 7.5`, `primaryPassScore: 7.5`, `fatalCap: 6.5`):

```json
{
  "brief": "A cockpit settings menu that matches the main menu and is readable at a glance.",
  "captures": ["/absolute/settings.png", "/absolute/settings-paused.png"],
  "references": ["/absolute/main-menu.jpg"]
}
```

When a repository defines its own visual rubric, pass it directly in the optional `rubric` object. Every field is optional:

- `name` — short domain label included in the review header and structured output.
- `instructions` — reusable domain evaluation standards appended to the general critic role (never source code, paths, prior scores, or author notes).
- `passScore` — minimum passing mean score (`0`–`10`, default `7.5`).
- `primaryPassScore` — minimum passing score for `Candidate 1` (`0`–`10`, defaults to `passScore`).
- `fatalCap` — default score ceiling when a candidate has a fatal defect (`0`–`10`, default `6.5`).
- `fatalCaps` — up to 12 `{ kind, cap }` entries mapping custom fatal-defect kinds (`^[a-z0-9][a-z0-9_-]{0,47}$`, excluding `"other"`) to custom score ceilings (`0`–`10`).
- `rejectedReferences` — 1–12 absolute PNG/JPEG paths for negative/rejected examples, attached neutrally as `Rejected reference 1`, `Rejected reference 2`, … and verified by mandatory receipts.

Example call with a repository-defined rubric:

```json
{
  "brief": "HUD status layout matching the target visual hierarchy and readability.",
  "captures": ["/absolute/hud-main.png", "/absolute/hud-compact.png"],
  "references": ["/absolute/style-target.jpg"],
  "rubric": {
    "name": "hud",
    "instructions": "Prioritize legible telemetry at a glance, clean spacing, and zero overlapping controls.",
    "passScore": 8,
    "primaryPassScore": 8.2,
    "fatalCap": 6,
    "fatalCaps": [
      { "kind": "overlapping_ui", "cap": 3.5 },
      { "kind": "unreadable_text", "cap": 4 }
    ],
    "rejectedReferences": ["/absolute/repo/docs/rejected/example-1.jpg"]
  }
}
```

The critic scores only the subject in the brief. Its report lists a score, status and visual read per candidate, the overall gate and thresholds, localized fatal defects, ranked improvements, strengths, and reference observations. The result maps neutral model-visible image labels back to the supplied paths. A completed run is not a visual PASS: check the evidence, mean, primary score, and fatal count.

For a blind review, keep the critic's profile free of extra tools, extensions, and context files; any customized instructions should contain only the reusable rubric, not case-specific evidence. Pi marks results with additional tools, extensions, or context as not blind. Both parent and critic `images.blockImages` are respected.
