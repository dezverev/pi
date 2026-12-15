# zzpi

zzpi is an agentic fork of [Pi](https://github.com/earendil-works/pi) for software engineering. You give one coding agent a task. It can send a scout to map the code, delegate one approved change at a time, and ask three independent reviewers to check the result against the actual project. The main agent integrates the work and verifies the outcome.

Use zzpi if you want that workflow built in, without assembling a collection of extensions. For example, `/goal` lets you specify how a fix should be tested and have an independent goal analyzer check the evidence before the agent declares it done. Specialist calls take time and use additional tokens. See [what differs from upstream Pi](https://github.com/dezverev/pi#what-differs-from-upstream-pi).

## Getting started

Install the [latest standalone release](https://github.com/dezverev/pi/releases/latest) on macOS, Linux or Windows (x64 or ARM64). The installers check the archive against `SHA256SUMS`. No Node.js or npm installation required.

**macOS or Linux** — requires `curl`, `tar`, `awk` and either `sha256sum` or `shasum`.

```sh
curl -fsSL https://raw.githubusercontent.com/dezverev/pi/main/install.sh | sh
```

**Windows PowerShell** — if your Windows profile path contains non-ASCII characters, set `$env:ZZPI_INSTALL_ROOT` to a writable ASCII-only path before installing.

```powershell
irm https://raw.githubusercontent.com/dezverev/pi/main/install.ps1 | iex
```

Open a new terminal if `zzpi` isn't found. On macOS or Linux, check that `~/.local/bin` is on your `PATH`. Run `zzpi --version`, then `zzpi` in your project. Use `/login` to connect a [provider](docs/providers.md), `/model` to choose a model and `/thinking` to set its reasoning level. Update a standalone installation with `zzpi update --self`.

The `zzpi` command leaves `pi` in place. They share `~/.pi/agent` settings, credentials, sessions and extensions by default. See [using an existing Pi setup](https://github.com/dezverev/pi#using-an-existing-pi-setup) to use a separate profile.

## Choose a workflow

Start with an ordinary request, such as `Trace how this project parses CSV files and identify missing tests. Cite files and lines. Don't edit anything.` The main agent can call the built-in scout, implementation worker, debugger, review panel and visual critic without you naming each one. Visual review requires an image-capable model and unblocked images.

| I want to… | What to do |
|---|---|
| Use specialists directly | Keep **Subagent execution mode** on `legacy` (the default). [All five specialists](docs/subagents.md) are available by default. |
| Limit concurrent work | In `/settings`, choose **Subagent execution mode** → `managed`. Run `/reload`, then `/subagents mode status`. The default is three top-level tasks per session. |
| Delegate approved edits | Use `/implementation-mode on`. The worker follows a [written design](docs/subagents.md#delegate-an-implementation-piece), runs checks and records evidence. `/implementation-mode off` leaves edits to the main agent. |
| Verify an outcome | Try `/goal Fix CSV export and test empty input and embedded newlines`. One [goal analyzer](docs/subagents.md#goal-mode) checks each round, even when `vettingagents` is off. Use `/goal off` to stop automatic continuation. |
| Configure goal checks | Use `/goalanalyzer model` and `/goalanalyzer thinking` to open the pickers. `/goalanalyzer` shows the current settings. If you use an explicit `--tools` list, include `goalanalyzer`. |
| Choose a specialist's model | In `/settings` → **Agent models and thinking**, select a role and its project model, global role model or thinking level. [Role configuration](docs/subagents.md#configure-each-role) |

After switching to managed mode, reopen `/settings`. These options are independent and off by default. Run `/reload` after changing them.

- **Background subagent tasks** lets the main agent overlap independent work. Use `/tasks` to inspect or cancel jobs. Enable **Use sidetask** for an additional [read-only second opinion](docs/subagents.md#sidetask).
- **Custom agents** loads [Markdown roles](docs/subagents.md#custom-agents) from your profile or trusted projects. List them with `/agents`. Run several together manually with [`/fanout`](docs/subagents.md#parent-workflows).
- **Native session wrap** lets `/session-wrap` write a retrospective and handoff without custom agents. Explicit notes go to the selected model and into both files. [Automatic wrap](docs/subagents.md#session-wrap) requires verified delivery of required background work.
- **Learning** separates in-memory observation and reflection from project lesson capture and recall. Records live in `.zzpi/learning/lessons.json`. Enabling a setting does not grant trust, approve advice or authorize sharing. Follow [Try one lesson](docs/subagents.md#try-one-lesson) to set up consent.

zzpi runs with your operating-system permissions. Project trust and role instructions are not a sandbox. Read [Run Pi safely](docs/security.md) before enabling tools in an unfamiliar project.

## Documentation

- [Terminal usage](docs/usage.md) · [Settings](docs/settings.md) · [Slash commands](docs/slash-commands.md) · [Subagents](docs/subagents.md)
- [Print and JSON modes](docs/cli.md) · [RPC](docs/rpc.md) · [TypeScript SDK](docs/sdk.md) · [Documentation index](docs/index.md)
- [Extensions](docs/extensions.md) · [Skills](docs/skills.md) · [Prompt templates](docs/prompt-templates.md) · [Themes](docs/themes.md) · [Packages](docs/packages.md)

Use `zzpi` instead of `pi` in CLI examples. For installation, use the fork's instructions above, not the upstream `pi.dev` installer.

## Development

Follow the [source build instructions](https://github.com/dezverev/pi#development) from the repository root. `./pi-test.sh` runs zzpi from source. Before submitting changes, run `npm run check` and `./test.sh`. See [CONTRIBUTING.md](https://github.com/dezverev/pi/blob/main/CONTRIBUTING.md) and [AGENTS.md](https://github.com/dezverev/pi/blob/main/AGENTS.md).

## License

[MIT](https://github.com/dezverev/pi/blob/main/LICENSE)
