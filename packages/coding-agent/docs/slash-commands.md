# Slash commands

Type `/` in Pi's terminal editor to search the commands available in the current session. This page lists the built-in commands in the current Pi release.

Extensions, prompt templates, and skills can add commands. The command menu in Pi is therefore the exact reference for the resources loaded in your session.

## Models and settings

| Command | Description |
|---|---|
| `/settings` | Search preferences, including **Agent models and thinking**, specialist loading, session wrap and learning. Use `/reload` to apply loading and execution changes. |
| `/model [provider/model]` | Select a model |
| `/thinking [level]` | Set the thinking level |
| `/scoped-models` | Configure the models used by interactive cycling |
| `/login [provider]` | Add provider authentication |
| `/logout` | Remove provider authentication |
| `/llama` | Manage models on the configured llama.cpp router |

## Subagents

Use `/settings` for saved defaults. Switching a role on or off here changes its active selection, not whether it loads. Trust, Rust access, checkout grants, lesson approval and disclosure are separate decisions.

| Command | Description |
|---|---|
| `/goal <prompt>` or `/goal @path/to/design.md` | Start [goal mode](subagents.md#goal-mode); `/goal` shows status and `/goal off` stops automatic review and continuation. |
| `/goalanalyzer` | Show the independent goal analyzer's profile, model scope and thinking default. |
| `/goalanalyzer model\|globalmodel\|thinking` | Pick the project model, global model or thinking level for goal checks. Append a value to set it directly or `default` to reset that scope. |
| `/subagents mode [legacy\|managed\|status]` | Show effective and saved [execution mode](subagents.md#execution-mode) or save a choice for `/reload`. Use `/settings` if an extension owns the command. |
| `/agents` or `/agents show <id>` | List [custom agents](subagents.md#custom-agents) or inspect one locally by its `global:name` or `project:name` ID. Requires managed mode and custom agent discovery. |
| `/agents run <id> <task>` | Submit a literal text assignment when idle. Runs in the foreground or as an optional background task when enabled. |
| `/<shortcut> <task>` | Run the exact role declaring `command: shortcut`. Same explicit assignment as `/agents run`. |
| `/agents selected <id> <task>` or `/agents fork <id> <task>` | Share [recent dialogue or a verified text snapshot](subagents.md#share-context-with-a-custom-role). Fork requires context forking. |
| `/fanout <roles> -- <task>` or `/fanout <role>: <task> ;; <role>: <task>` | Coordinate [foreground jobs](subagents.md#parent-workflows) by qualified ID or active shortcut. |
| `/closeout-audit [scope] [--with-assets]` | Run independent `engine`, `perf` and conditional `asset` checks. |
| `/asset-review <asset> \| <captures> \| <references> -- <brief>` | Mechanical inspection then isolated blind image review. |
| `/session-wrap <slug> [notes]` | Write a [retrospective and handoff](subagents.md#session-wrap) via the selected native or custom route. Explicit notes are shared with that route and written into both files. |
| `/learning` or `/learning status` | Show [private lesson controls](subagents.md#local-learning), or inspect trust, capture and disclosure settings. Managed mode, direct idle input only. |
| `/learning reflect` | Show the latest eligible run's observed check and mutation outcomes locally. |
| `/learning grant` or `/learning revoke` | Allow or withdraw learning for this checkout. Revocation also withdraws disclosure. |
| `/learning disclose` or `/learning silence` | Bind sharing to the selected destination and account, or stop sharing. |
| `/learning capture <fields>` | Propose a lesson in the project’s `.zzpi/learning/lessons.json`: `keywords \| observation \| recommended change \| uncertainty`. |
| `/learning list` or `/learning show <id>` | Inspect project and global lessons. Review before accepting. |
| `/learning accept <id>` or `/learning reject <id>` | Approve the reviewed candidate or suppress its evidence. |
| `/learning correct <id> <fields>` or `/learning reinforce <id> <observation>` | Replace with a pending revision or validate with a distinct observation. |
| `/learning promote <id> <fields>` | Create a separate pending global lesson with fresh project-independent wording. |
| `/learning retire <id>` or `/learning forget <id>` | Stop using approved advice or remove the local record. |
| `/agents model <id> [provider/model\|default]` | Pick, set or clear this definition’s model override. |
| `/agents thinking <id> [level\|default]` | Pick, set or clear the thinking level. |
| `/agents reset <id>` | Clear both custom agent overrides. |
| `/sidetask [on\|off\|toggle\|status\|config]` | Change active selection, show status or inspect the restricted profile. Requires [managed sidetask](subagents.md#sidetask). |
| `/sidetask model\|globalmodel\|thinking` | Pick a project model, global model or thinking level. Append a value to set directly or `default` to reset that scope. |
| `/sidetask run <task>` | Run an explicit-text assignment when idle. Optional background work when enabled, otherwise foreground. No conversation history copied. |
| `/sidetask fork <task>` | Share a frozen text snapshot of the last eligible parent request, excluding its answer. Requires [context forking](subagents.md#sidetask). Optional background work when enabled. |
| `/tasks [<id>]` | Browse [background tasks](subagents.md#background-tasks) locally or open a task by ID. Inspect results, cancel work or confirm eligible recovery. Interactive only. |
| `/tasks cancel <id>` | Request cancellation without stopping siblings. Wait for cleanup; edits are not rolled back. |
| `/readsubagent [on\|off\|toggle\|status]` | Control the non-debug scout |
| `/readsubagent rust [on\|off\|status]` | Manage Rust symbol access for this checkout. Enabling it starts rust-analyzer. |
| `/vettingagents [on\|off\|toggle\|status]` | Control the three-lens reviewer |
| `/implementationsubagent [on\|off\|toggle\|status\|config]` | Control the implementation worker or show its profile configuration |
| `/implementation-mode [on\|off\|toggle\|status]` | Toggle the implementation worker on the current session branch |
| `/debuggersubagent [on\|off\|toggle\|status]` | Control the diagnostic specialist |
| `/visual-critic [on\|off\|toggle\|status]` | Control the independent visual reviewer |
| `/<subagent> model [provider/model\|default]` or `/<subagent> globalmodel [provider/model\|default]` | Pick, set or clear the project or global role model. |
| `/<subagent> thinking [level\|default]` | Pick, set, or reset that role’s default thinking level |

See [Built-in Subagents](subagents.md) for defaults, role profiles, and inputs.

## Sessions and context

| Command | Description |
|---|---|
| `/new` | Start a new session |
| `/resume` | Resume another session |
| `/name [name]` | Set the session display name, or show the current name when omitted |
| `/session` | Show current session information and statistics |
| `/tree` | Navigate the session tree |
| `/fork` | Create a new session from an earlier user message |
| `/clone` | Duplicate the current session at its current position |
| `/compact [instructions]` | Compact the current context, optionally with custom instructions |
| `/compactcontext <tokens\|default>` | Set or reset the [auto-compaction threshold](compaction.md#when-it-triggers) for the selected model in this session |
| `/import <path>` | Import a JSONL session, preserving its ID and working directory |

## Export and share

| Command | Description |
|---|---|
| `/copy` | Copy the last assistant message |
| `/export [path]` | Export the session as HTML or JSONL |
| `/share` | Upload the session and return a viewer link |
| `/bug [description]` | Prepare a private bug report for the Pi developers |

Review a session before exporting or sharing it. Sessions can contain prompts, tool arguments, command output, file contents, and credentials exposed during the conversation.

## Runtime and project

| Command | Description |
|---|---|
| `/trust` | Save a project trust decision for future Pi processes |
| `zzpi update --self` | Update a standalone zzpi installation from GitHub Releases |
| `/mcp` | Manage MCP servers: sign in, reconnect, enable or disable, and change exposure |
| `/reload` | Reload keybindings, extensions, skills, templates, themes, and context files |
| `/hotkeys` | Show active keyboard shortcuts |
| `/changelog` | Show changelog entries |
| `/quit` | Quit Pi |

## Commands added by resources

- Extensions can register commands with their own arguments and completion behavior.
- Each prompt template is available under its template name.
- Skills are available as `/skill:name` when skill commands are enabled.

Use `/reload` after adding or changing a discovered command resource. See [Extensions](extensions.md), [Prompt Templates](prompt-templates.md), and [Skills](skills.md) for their loading and naming rules.
