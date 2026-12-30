# Settings Reference

This reference lists user-configurable settings, their types, defaults, and purposes. Project settings override agent-directory settings except where marked **agent-directory only**. Resource lists are combined. See [Configuration](configuration.md) for file locations and trust behavior.

Add `"$schema": "https://pi.dev/schemas/settings.schema.json"` to `settings.json` for editor validation and completion.

## Model and thinking

<a id="model-cycling"></a>

| Setting | Type | Default | Description |
|---|---|---|---|
| `defaultProvider` | string | Automatic | Startup AI provider. |
| `defaultModel` | string | Automatic | Startup model ID. |
| `defaultThinkingLevel` | `"off" \| "minimal" \| "low" \| "medium" \| "high" \| "xhigh" \| "max"` | `"medium"` | Startup thinking level. |
| `modelThinkingLevels` | object | None | Per-model startup thinking levels keyed by exact `provider/modelId`. |
| `thinkingBudgets` | object | Built-in budgets | Token budgets for `minimal`, `low`, `medium`, and `high` thinking levels. |
| `enabledModels` | `string[]` | All available models | Model patterns used for startup selection and model cycling. Uses the same format as `--models`. |
| `hideThinkingBlock` | boolean | `false` | Hide thinking blocks in the transcript. |
| `showCacheMissNotices` | boolean | `false` | Show notices for significant cache misses, successful cache warming, compaction usage, and provider recovery. |
| `cacheWarming` | `"off" \| "streaming" \| "idle"` | `"idle"` | Keep eligible provider prompt caches warm during active runs and, with `"idle"`, for up to 30 minutes between runs. `"streaming"` warms only during active runs. Global setting only. |

Cache warming runs only when the model declares a cache lifetime and Pi estimates at least $0.05 in avoided cache-miss cost. Refresh usage counts toward session totals but does not enter model context. `/session` shows the next decision; extensions can override it with `cache_warming_decision`. See [Prompt Cache Lifetimes](models.md#prompt-cache-lifetimes).

See [Choose a Model](models.md) for model selection and thinking controls.

## Interaction

| Setting | Type | Default | Description |
|---|---|---|---|
| `steeringMode` | `"all" \| "one-at-a-time"` | `"one-at-a-time"` | How queued steering messages are delivered. |
| `followUpMode` | `"all" \| "one-at-a-time"` | `"one-at-a-time"` | How queued follow-up messages are delivered. |
| `externalEditor` | string | `$VISUAL`, `$EDITOR`, then platform default | Command opened by the external-editor keybinding. |
| `doubleEscapeAction` | `"tree" \| "fork" \| "none"` | `"tree"` | Action for double Escape with an empty editor. |
| `treeFilterMode` | `"default" \| "no-tools" \| "user-only" \| "labeled-only" \| "all"` | `"default"` | Initial filter used by `/tree`. |
| `defaultProjectTrust` | `"ask" \| "always" \| "never"` | `"ask"` | Fallback project-trust behavior. **Can only be set in agent-directory settings.** |

## Tools

Open `/settings` and type part of a label to filter the list. Changes to loading and execution take effect on `/reload` or restart. Saving a preference does not turn on its prerequisites.

- Search **Use** to load or unload individual specialists. These switches do not rewrite `defaultTools`, override CLI exclusions or replace session commands like `/debuggersubagent off`.
- Open **Agent models and thinking** and search by role and scope. Choose a project model, global role model or role thinking level for an available native role, or a model or thinking override for a qualified custom definition. Choose the default in that picker to reset only that preference. Escape cancels.
- Choose **Subagent execution mode** → **managed** for **Native session wrap**, **Automatic session wrap** and the four **Learning:** switches. All six are off by default. Their descriptions show saved and effective values. See [local learning](subagents.md#local-learning) for separate trust, grant, review and sharing decisions.

| Setting | Type | Default | Description |
|---|---|---|---|
| `defaultTools` | `string[]` | `read`, `bash`, `edit`, `write`, `readsubagent`, `vettingagents`, `implementationsubagent`, `debuggersubagent`, `visual-critic` | Tools enabled at startup. Plain names replace the defaults; `+name` adds a tool and `-name` removes one. An empty array disables all built-in tools but not extension or SDK tools. |
| `useReadSubagent` | boolean | `true` | Load `readsubagent` at startup and on `/reload`, including for vetting, implementation, and debugging workers. **Agent-directory setting only.** |
| `useVettingAgents` | boolean | `true` | Load `vettingagents` at startup and on `/reload`. **Agent-directory setting only.** |
| `useImplementationSubagent` | boolean | `true` | Load `implementationsubagent` at startup and on `/reload`. **Agent-directory setting only.** |
| `useDebuggerSubagent` | boolean | `true` | Load `debuggersubagent` at startup and on `/reload`. Turning it off also prevents implementation workers from using it, including at `subagents-mcp` startup. **Agent-directory setting only.** |
| `useVisualCritic` | boolean | `true` | Load `visual-critic` at startup and on `/reload`, including for `/asset-review`. **Agent-directory setting only.** |
| `subagentExecutionMode` | `"legacy"` \| `"managed"` | `"legacy"` | Direct calls or [managed execution](subagents.md#execution-mode). Change in `/settings`, then `/reload`. **Agent-directory setting only.** |
| `subagentTasks.customAgents` | `"off"` \| `"global"` \| `"global-and-project"` | `"off"` | Load [custom agents](subagents.md#custom-agents) in managed mode. Project definitions require [project trust](security.md#custom-agent-discovery). Review [role tools and commands](subagents.md#choose-tools-for-a-custom-role): selected native tools can change files and run commands with your permissions. Set **Custom agents** in `/settings`, then `/reload`. **Agent-directory setting only.** |
| `subagentTasks.sidetask` | boolean | `false` | Register [sidetask](subagents.md#sidetask) and `/sidetask` in managed mode. **Use sidetask** in `/settings`, then `/reload`. Allows selected history sharing and reads outside the workspace. **Agent-directory setting only.** |
| `subagentTasks.backgroundExecution` | boolean | `false` | Enable [background tasks](subagents.md#background-tasks) in managed long-lived roots. **Background subagent tasks** in `/settings`, then `/reload`. Wait for or cancel live work and collect reports before switching. **Agent-directory setting only.** |
| `subagentTasks.contextForking` | boolean | `false` | Enable [context forks](subagents.md#share-context-with-a-custom-role) for enabled custom agents or sidetask in managed mode. **Subagent context forking** in `/settings`, then `/reload`. Sharing eligible history can disclose sensitive text and costs input tokens. **Agent-directory setting only.** |
| `subagentTasks.wrapAfterVerifiedTasks` | boolean | `false` | Write a [session wrap](subagents.md#session-wrap) after verified required background work. Requires managed background execution and either native wrap (local receipts) or custom wrap (up to two worker calls). Does not grant learning permission. **Agent-directory setting only.** |
| `subagentTasks.nativeWrap` | boolean | `false` | Use [native wrap](subagents.md#session-wrap) instead of custom roles. Explicit notes go to the selected model once and into two project documents. **Agent-directory setting only.** |
| `subagentTasks.observeLearning` | boolean | `false` | Keep up to 32 native operation outcomes from the current direct run in memory for [local reflection](subagents.md#local-learning). **Agent-directory setting only.** |
| `subagentTasks.reflectAfterRecheck` | boolean | `false` | With observation enabled, reflect locally on a failed check followed by a successful file change and passing matched recheck. **Agent-directory setting only.** |
| `subagentTasks.captureLessons` | boolean | `false` | Allow candidates in the project’s `.zzpi/learning/lessons.json` after explicit saved trust and `/learning grant`. Includes automatic recheck candidates when both reflection settings are on. **Agent-directory setting only.** |
| `subagentTasks.recallLessons` | boolean | `false` | Permit approved matches in a [verified root request](subagents.md#local-learning) after `/learning disclose`. Adds input tokens, not a retrieval call. **Agent-directory setting only.** |
| `subagentTasks.maxConcurrentTasks` | integer (1–16) | `3` | Maximum simultaneous top-level managed calls per session. Preserved but inactive in legacy. **Agent-directory setting only.** |
| `implementationGuidance` | `"low" \| "medium" \| "high"` | `"medium"` | How much implementation detail the parent provides when preparing [implementation documents and handoffs](subagents.md#delegate-an-implementation-piece). Change **Implementation guidance** in `/settings`, then run `/reload`. **Agent-directory setting only.** |
| `allowImplementationDebugging` | boolean | `false` | Let the [implementation worker](subagents.md#delegate-an-implementation-piece) call `debuggersubagent`, fix in-scope failures and rerun checks. Change **Allow implementation agent to debug** in `/settings`, then run `/reload`. **Agent-directory setting only.** |
| `codemode.mode` | `"on"` \| `"only"` | `"on"` | How the `codemode` tool presents tools while it is active. `on`: declared tools get a note on calling them from scripts appended to their description, and `codemode` lists only tools that are not declared. `only`: `codemode` lists every tool scripts can call, and active built-in and extension tools are hidden from the model, so it reaches them through `codemode`. |
| `codemode.inlineBudget` | number | `3000` | Estimated tokens (characters / 4) the `codemode` tool's description may spend on tool declarations. Tools that do not fit are left out and found with `searchTools()`. `0` lists only namespaces. |

In addition to the default tools, `grep`, `find`, `ls`, and `powershell` are built in. See [Built-in Subagents](subagents.md) for configuring the native delegation tools. `defaultTools` can also name `codemode` and `tool_search`, which built-in extensions register inactive, and other extension tools registered inactive.

A list of only `+name` and `-name` entries changes the inherited selection instead of replacing it. For example, this enables `codemode` next to the default tools:

```json
{
  "defaultTools": ["+codemode"]
}
```

This replaces `bash` with `powershell` and enables `grep`: `["-bash", "+powershell", "+grep"]`. Project settings apply on top of user settings: a project list with only `+name` and `-name` entries changes the user's selection, and a project list with a plain name replaces it. In one list, plain names form the selection, and `+name` and `-name` then apply in order.

`/reload` enables tools newly added to `defaultTools`. It does not disable tools removed from it or re-enable unchanged tools you turned off. `--tools` with plain names, `--no-tools`, and `--no-builtin-tools` override `defaultTools`, also on reload.

CLI tool options override this setting for one invocation. `--tools` with only `+name` and `-name` entries changes the resolved `defaultTools` selection instead, for example `pi --tools +codemode`. On `/reload`, these entries apply to the reloaded setting too, so a tool removed with `-name` stays removed. See [Command Line](cli.md#tools).

## Sessions and context

| Setting | Type | Default | Description |
|---|---|---|---|
| `sessionDir` | string | Agent session directory | Session storage directory. Relative paths resolve from the working directory. `PI_CODING_AGENT_SESSION_DIR` and `--session-dir` override this setting. |
| `sessionShareDestination` | `"auto" \| "gist" \| "radius"` | `"auto"` | Destination used by `/share`. `auto` uses Radius when authenticated and otherwise creates a GitHub gist. `gist` always uses a gist. `radius` requires Radius authentication and never falls back to a gist. |

### Compaction

| Setting | Type | Default | Description |
|---|---|---|---|
| `compaction.enabled` | boolean | `true` | Enable automatic compaction. |
| `compaction.reserveTokens` | number | `16384` | Free context tokens below which automatic compaction starts. |
| `compaction.keepRecentTokens` | number | `20000` | Recent tokens retained without summarization. |
| `compaction.modelOverrides` | object | None | Per-model token settings keyed by exact `provider/modelId`. |

<a id="per-model-compaction-overrides"></a>

Compaction token values must be non-negative safe integers. Each value resolves independently from the matching model override, then the ordinary compaction setting, then the built-in default. Project and user objects merge before model lookup.

See [Compaction Reference](compaction.md) for trigger, summarization, and validation behavior.

### Branch summaries

| Setting | Type | Default | Description |
|---|---|---|---|
| `branchSummary.reserveTokens` | number | `16384` | Tokens reserved when summarizing branch history. |
| `branchSummary.skipPrompt` | boolean | `false` | Skip the branch-summary prompt and default to no summary. |

## Terminal and display

| Setting | Type | Default | Description |
|---|---|---|---|
| `theme` | string | `"system"` | Built-in or custom theme name. `system` derives colors from the terminal theme. |
| `quietStartup` | boolean \| `"header"` | `false` | `true` hides the startup header and loaded-resource listing. `"header"` keeps the header (version and key hints) but hides the model scope line and loaded-resource listing. |
| `tuiMode` | `"regular" \| "fullscreen"` | `"fullscreen"` | Interactive terminal UI mode. |
| `fullscreenExitOutput` | `"transcript" \| "resume-hint"` | `"transcript"` | Output printed when fullscreen mode exits. |
| `fullscreenScrollbar` | `"auto" \| "always" \| "hidden"` | `"auto"` | Fullscreen transcript scrollbar behavior. |
| `fullscreenCopyOnSelect` | boolean | `true` | Copy selected text automatically in fullscreen mode. |
| `fullscreenWheelScrollLines` | `"auto"` \| number | `"auto"` | Lines per mouse-wheel event in fullscreen mode, from 1 to 100. `"auto"` moves one line per event in local macOS terminals, which already accelerate wheel and trackpad input; elsewhere, and over SSH, it speeds up fast wheel spins to at most 6 lines per event. Alt+wheel moves five times as far. |
| `editorPaddingX` | number | `0` | Horizontal editor padding from 0 to 3 cells. |
| `outputPad` | `0 \| 1` | `1` | Horizontal transcript padding for messages, tool output, `!` command output, and summary blocks. |
| `autocompleteMaxVisible` | number | `5` | Visible autocomplete entries, from 3 to 20. |
| `showHardwareCursor` | boolean | `false` | Use the terminal cursor instead of Pi's drawn cursor. Pi still positions it for input methods. |
| `terminal.showImages` | boolean | `true` | Display inline images when supported. |
| `terminal.imageWidthCells` | number | `60` | Preferred inline image width in terminal cells. |
| `terminal.clearOnShrink` | boolean | `false` | Clear empty rows when rendered content shrinks. When unset, `PI_CLEAR_ON_SHRINK=1` enables it. |
| `terminal.showTerminalProgress` | boolean | `false` | Show OSC 9;4 progress in the terminal tab. |
| `terminal.hyperlinks` | `boolean \| "auto"` | `"auto"` | Override OSC 8 hyperlink detection. |
| `terminal.images` | `"kitty" \| "iterm2" \| "sixel" \| "auto" \| false` | `"auto"` | Override inline-image protocol detection. |
| `terminal.trueColor` | `boolean \| "auto"` | `"auto"` | Override true-color detection. |
| `images.autoResize` | boolean | `true` | Resize images to at most 2000 by 2000 pixels before sending them to a model. |
| `images.blockImages` | boolean | `false` | Prevent images from being sent to models. |
| `markdown.codeBlockIndent` | string | `"  "` | Prefix used to indent rendered code blocks. |
| `markdown.mermaid` | `"off" \| "final" \| "streaming"` | `"streaming"` | Mermaid rendering mode. |
| `markdown.showLinkUrls` | boolean | `false` | Show link targets after the link text even when links are clickable. Toggle **Show link URLs** in `/settings` to update existing messages. |

See [Themes](themes.md) and [Terminal Setup](terminal-setup.md) for format and platform details.

## Network and retries

| Setting | Type | Default | Description |
|---|---|---|---|
| `transport` | `"auto" \| "sse" \| "websocket" \| "websocket-cached"` | `"auto"` | Preferred transport for AI providers that support multiple transports. |
| `httpProxy` | string | None | Proxy URL applied as `HTTP_PROXY` and `HTTPS_PROXY` for Pi-managed HTTP clients. **Can only be set in agent-directory settings.** |
| `httpIdleTimeoutMs` | number \| `"disabled"` | `300000` | HTTP header and body idle timeout in milliseconds. Set to `0` or `"disabled"` to disable. |
| `websocketConnectTimeoutMs` | number \| `"disabled"` | `15000` | WebSocket connection timeout in milliseconds. Set to `0` or `"disabled"` to disable. |
| `retry.enabled` | boolean | `true` | Enable automatic agent-level retry for transient failures. |
| `retry.maxRetries` | number | `3` | Maximum agent-level retry attempts. |
| `retry.baseDelayMs` | number | `2000` | Initial exponential-backoff delay in milliseconds. |
| `retry.maxAgentDelayMs` | number | `60000` | Maximum agent-level retry delay in milliseconds. |
| `retry.provider.timeoutMs` | number | `httpIdleTimeoutMs` | Provider request timeout in milliseconds. |
| `retry.provider.maxRetries` | number | `0` | Provider-level retry attempts. |
| `retry.provider.maxRetryDelayMs` | number | `60000` | Maximum server-requested delay in milliseconds. Set to `0` to disable the limit. |

After **3 minutes** without model progress, Pi shows a waiting notice and keeps the request open. New text, reasoning, tool arguments or recognized provider-side tool activity clear the notice and restart the timer. Connection keepalives and repeated status updates do not count as progress. The timer does not run while Pi executes a local tool.

After **10 minutes** without progress, Pi discards the incomplete response and, if retries are enabled, continues from the last completed step without replaying completed tools. Network timeouts are independent: a connection can fail earlier and enter backoff immediately. Stalls and other transient failures share the same retry limit (by default, three retries after 2, 4, and 8 seconds). Press Escape during the countdown to cancel. Repetitive tool arguments stop the response without retrying.

Keep `retry.provider.maxRetries` at `0` unless provider-level retries are required. Provider retries can delay Pi from handling quota and usage-limit errors itself.

## Shell

| Setting | Type | Default | Description |
|---|---|---|---|
| `shellPath` | string | Platform default | Custom shell executable path. Supports a leading `~`. |
| `shellCommandPrefix` | string | None | Prefix prepended to every shell command. |
| `npmCommand` | `string[]` | `npm` | Command and arguments used for npm package lookup and installation. |
| `selfUpdateCommand` | `string[]` | None | Command and arguments `pi update` runs to update Pi itself, with `{packageName}`, `{version}`, and `{installSpec}` placeholders. `PI_SELF_UPDATE_COMMAND` takes precedence. **Can only be set in agent-directory settings.** See [Custom update command](cli.md#custom-update-command). |

See [Shell aliases](shell-aliases.md) for shell setup and [Pi Packages](packages.md) for package-manager behavior.

## Resources

Resource paths in user settings resolve from the agent directory. Paths in project settings resolve from the project `.pi` directory. Absolute paths and `~` are supported.

| Setting | Type | Default | Description |
|---|---|---|---|
| `packages` | array | `[]` | npm, git, or local Pi package sources. See [Pi Packages](packages.md). |
| `extensions` | `string[]` | `[]` | Extension files or directories. |
| `skills` | `string[]` | `[]` | Skill files or directories. |
| `prompts` | `string[]` | `[]` | Prompt-template files or directories. |
| `themes` | `string[]` | `[]` | Theme files or directories. |
| `disableSkills` | boolean | `false` | Do not load or advertise any skills, including those requested with `--skill` or provided by extensions. **Agent-directory setting only.** Does not affect context files, prompt templates, or extensions. |
| `enableSkillCommands` | boolean | `true` | Register skills as `/skill:name` commands. Does not control skill loading. |

Resource arrays support glob exclusions with `!pattern`, exact inclusion with `+path`, and exact exclusion with `-path`. Pi loads resources listed in both user-level and project settings.

The built-in extensions are named `builtin:mcp`, `builtin:llama.cpp`, `builtin:codemode`, `builtin:tool-search`, and [`builtin:zz-coop`](zz-coop.md) in `extensions`. They load by default; `-builtin:mcp` disables one. A `+builtin:<name>` or `-builtin:<name>` entry in project settings overrides the user setting. `pi config` lists them under Built-in. `--no-extensions` disables them too, and `-e builtin:<name>` loads one explicitly.

## Updates, telemetry, and warnings

| Setting | Type | Default | Description |
|---|---|---|---|
| `collapseChangelog` | boolean | `false` | Show a condensed changelog after an update. Also condenses extension package changelogs to one line per package. |
| `enableInstallTelemetry` | boolean | `true` | Include Pi attribution headers on requests to supported model providers. Does not control update checks; installs and updates are no longer reported. |
| `enableAnalytics` | boolean | `false` | Opt in to analytics data sharing. Currently used only by the experimental first-run setup. |
| `warnings.anthropicExtraUsage` | boolean | `true` | Warn when Anthropic subscription authentication may use paid extra usage. |
