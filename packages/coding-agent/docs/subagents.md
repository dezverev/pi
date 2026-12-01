# Built-in subagents

This fork includes three delegation tools. Ask Pi to use a tool or let it pick the right one for the task. Each call starts a fresh Pi session; the child receives the tool request, not the parent conversation.

| Tool | Use it for | Default child tools |
|---|---|---|
| `readsubagent` | Non-debug codebase scouting, a focused read plan, or a cited factual answer about code, configuration, or docs. Keep debugging and judgment in the parent. | `read`, `grep`, `find`, `ls` |
| `vettingagents` | Independent grounding, live-tree feasibility, and consistency/severity reviews of a plan, document, or completed change. Each lens verifies its own evidence. | Scout tools, `bash`, and `readsubagent` for narrow factual lookups |
| `visual-critic` | A cold review of rendered captures against positive references. | No tools; images are attached directly |

Vetting runs three sessions in parallel. Use one full pass and at most one narrow follow-up for blockers after substantial fixes. Leave `maxReportChars` unset unless you need a smaller report: the default is 100,000 characters combined, up to 32,767 per lens. On truncation, verdicts, blockers, and major findings take priority. If a lens fails, the other reports are still returned and the aggregate is marked incomplete. The reviewer's read-only shell policy is an instruction, not a sandbox.

## Enable and disable

In the terminal, use `/<tool> on`, `/<tool> off`, `/<tool> toggle`, or `/<tool> status`, for example `/readsubagent off`. With no argument, the command shows status. These commands change the current session's tool loadout without making a model call. They cannot bypass `--exclude-tools` or an explicit `--tools` allowlist. Set `"defaultTools": ["-readsubagent", "-vettingagents", "-visual-critic"]` in your ordinary [settings](settings.md#tools) to start new sessions with them off.

The tools work without zz-plugs or extension discovery in the parent. When migrating, disable the old `readsubagent` and `vettingagents` zz-plugs and the `visual-critic` custom plug so their lifecycle hooks and guidance do not also run. The native visual tool takes structured arguments, not a JSON string in `task`. The built-in scout does not intercept direct reads.

## Configure each role

Each role has its own agent directory: `~/.pi/agent/subagents/<tool>/` (under `PI_CODING_AGENT_DIR` when set). Changes apply on the next call. All three vetting lenses use the `vettingagents` profile; a nested scout still uses the `readsubagent` profile.

Use normal Pi configuration files in the role directory:

- `settings.json` for model selection, thinking, tool selection, compaction, retries, and resource paths. `defaultTools` adds to or replaces the role's defaults using the same `+name` and `-name` syntax as the parent. Name the extension or MCP tools you want the role to use. Recursive delegation is disabled except for vetting → scout.
- `models.json` and `auth.json` for [local models and provider credentials](models-configuration.md). If omitted, each file falls back to the parent agent directory. Provider or auth state registered only in the running parent is not copied. If a role has no model configured, it tries the original zz-plugs default (`openai/gpt-6.2-sol`) if available, then the parent's selected model if available. Otherwise set a model explicitly. The critic requires image input.
- `SYSTEM.md` to replace the role's instructions, `APPEND_SYSTEM.md` to add to them, and `AGENTS.md` for role-specific context. The role does not silently inherit the parent's prompt, context files, settings, or discovered resources. Explicitly reference shared resources from the role profile if needed.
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

Scout and vetting runs save separate JSONL transcripts under each role's `sessions/` by default (or its `sessionDir`). Parent `--no-session` also keeps children in memory. The visual critic always runs in memory. Results distinguish child execution failure from the report's verdict and include the child model and any saved transcript path. Repeated identical tool turns or two-turn cycles stop instead of retrying indefinitely.

## Submit a visual review

Give Pi the owner's brief and distinct absolute PNG/JPEG paths (1–12 captures and 1–12 positive references, up to 25 MiB each). List the primary deliverable first and include a motion strip for temporal effects. Do not include source, prior scores, author notes, or debug evidence. A tool call looks like:

```json
{
  "brief": "A cockpit settings menu that matches the main menu and is readable at a glance.",
  "captures": ["/absolute/settings.png", "/absolute/settings-paused.png"],
  "references": ["/absolute/main-menu.jpg"],
  "rubric": "general"
}
```

Use `mech` for hero 3D assets. It requires the Strider and Valkyrie rejected floors from `docs/guidelines/rejected-examples/` in the workspace and fails if they are absent. It applies the stricter ceilings for broken form, pose, and silhouette. The result maps neutral model-visible image labels back to the supplied paths. A completed run is not a visual PASS: check the evidence, mean, primary score, and fatal count.

For a blind review, keep the critic's profile free of extra tools, extensions, and context files; any customized instructions should contain only the reusable rubric, not case-specific evidence. Pi marks results with additional tools, extensions, or context as not blind. Both parent and critic `images.blockImages` are respected.
