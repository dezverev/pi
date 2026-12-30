# zzpi

**An agentic fork of [Pi](https://github.com/earendil-works/pi) for software engineering.** You work with one coding agent in the terminal. It can delegate research, hand off a bounded change, ask four independent reviewers to challenge the result, and use their findings to decide what to fix next.

The idea is simple: **parallelize investigation and review, keep implementation focused, and make the main agent responsible for the result.** All five specialists are enabled by default. You don't need an orchestration plugin or custom agent files.

[Install](#getting-started) · [Choose a mode](#choose-a-mode) · [Goal mode](#goal-mode--ask-for-a-verified-outcome) · [Configure agents](#configure-your-agents) · [Project lessons](#project-lessons) · [Documentation](packages/coding-agent/docs/index.md) · [Releases](https://github.com/dezverev/pi/releases)

## What differs from upstream Pi

Upstream Pi gives you a small, extensible coding agent and leaves workflows like subagent delegation to extensions. zzpi keeps the terminal, model support, sessions and extension system, but builds an engineering workflow into the agent itself.

For example, suppose you ask for CSV export. The code works on a sample file, but what happens when a field contains a newline? In zzpi, a scout can locate the existing serializer, an implementation worker can add the export and tests, and fresh reviewers can compare the diff against your requirements and point out the untested case. In `/goal` mode, a separate goal analyzer checks whether the requested cases are covered and can send the main agent back to work.

| Built-in specialist | What it contributes |
|---|---|
| `readsubagent` | Maps unfamiliar code and returns relevant files, symbols and line numbers rather than a dump of everything it read. |
| `implementationsubagent` | Implements one approved piece, runs focused checks and records progress and evidence in a project ledger. |
| `debuggersubagent` | Investigates a specific failure and recommends the smallest fix without editing the code. |
| `vettingagents` | Runs four reviews in parallel: do the claims match the evidence, does the change work in this checkout, how serious are any inconsistencies, and can you extend it without changing unrelated systems? |
| `visual-critic` | Compares rendered captures with reference images and your brief, without seeing the author's explanation. Requires an image-capable model and unblocked images. |

The main agent chooses specialists as needed. It still handles small edits, design decisions, integration and final verification. **Only one implementation worker runs at a time per zzpi process.** Independent checks can run in parallel without several implementation workers editing the same project.

Choose zzpi if you want repeatable delegation and a second opinion without assembling your own plugins. Choose upstream Pi if you prefer to build your own workflow around a minimal core. Specialist calls use additional tokens and take time. Check `/session` for reported usage and cost.

## Getting started

The standalone installers support **macOS, Linux and Windows** on x64 and ARM64. They verify the archive against `SHA256SUMS` from the [latest GitHub release](https://github.com/dezverev/pi/releases/latest). You don't need Node.js, npm or an existing Pi installation.

**macOS or Linux** — requires `curl`, `tar`, `awk` and either `sha256sum` or `shasum`.

```sh
curl -fsSL https://raw.githubusercontent.com/dezverev/pi/main/install.sh | sh
```

**Windows PowerShell** — if your Windows profile path contains non-ASCII characters, set `$env:ZZPI_INSTALL_ROOT` to a writable ASCII-only path before installing.

```powershell
irm https://raw.githubusercontent.com/dezverev/pi/main/install.ps1 | iex
```

Open a new terminal if `zzpi` isn't found. On macOS or Linux, check that `~/.local/bin` is on your `PATH`. From your project directory, run:

```sh
zzpi --version
zzpi
```

1. Run `/login` to connect a [provider](packages/coding-agent/docs/providers.md) if you haven't configured one. Choose the model with `/model` and its reasoning level with `/thinking`.
2. Try a read-only first request: `Map the main entry points in this project. Show me where to add a test and cite the files and lines. Don't edit anything.`
3. Open `/settings` and type part of a setting's name to filter the list. [Choose a mode](#choose-a-mode) below, or keep the defaults and start coding.

Run `zzpi update --self` to update a standalone install, or rerun the installer to repair it. The `pi.dev` installer installs **upstream Pi**, not zzpi.

### Using an existing Pi setup

`zzpi` installs alongside `pi` without replacing it. By default they **share** settings, credentials, sessions and extensions in `~/.pi/agent` and use the project's `.pi/` files. Nothing is copied. To try zzpi with a separate global profile on macOS or Linux:

```sh
PI_CODING_AGENT_DIR="$HOME/.pi/zzpi" zzpi
```

Project configuration still applies. `PI_CODING_AGENT_SESSION_DIR` can override session storage. The standalone updater uses `dezverev/pi` releases and `ZZPI_SELF_UPDATE_COMMAND`, not Pi's shared `selfUpdateCommand` or `PI_SELF_UPDATE_COMMAND`.

<details>
<summary>Install paths</summary>

The Unix installer puts versions in `~/.local/share/zzpi` and the launcher in `~/.local/bin`. The Windows installer uses `%LOCALAPPDATA%\Programs\zzpi` and adds its `bin` directory to your user `PATH`.

If you previously installed zzpi from our Nix flake, switch to the standalone installer above. The `stable` branch no longer receives releases. Check `zzpi --version` and make sure the new launcher comes first on your `PATH`.

</details>

## Choose a mode

**Legacy and managed control how specialists run.** Implementation mode controls who writes the code. Goal mode controls when the main agent stops. You can use implementation and goal mode with either execution mode.

### Direct calls — the default

Leave **Subagent execution mode** on `legacy`. The main agent calls specialists directly and waits for their reports. All five are loaded by default, including the four-way parallel review. Try `Review my current diff for regressions and missing tests. Don't change any files.`

### Managed execution — recommended for multi-step work

In `/settings`, change **Subagent execution mode** to `managed`, then run `/reload`. Or enter these commands one at a time:

```text
/subagents mode managed
/reload
/subagents mode status
```

Reopen `/settings` to see the managed controls. **Max concurrent subagent tasks** defaults to `3` (range `1`–`16`). All four reviewers in a vetting call share one task slot. Managed mode alone doesn't start background work, enable custom agents or save lessons.

**Suggested setup:** start with managed execution, the default concurrency limit and **Implementation guidance** set to `medium`. Leave background tasks off until you have independent work you want to overlap. To go back, run `/subagents mode legacy` and `/reload` after outstanding work finishes.

### Implementation mode — delegate one piece at a time

```text
/implementation-mode status
/implementation-mode on
```

Ask zzpi to write a design and review it with you before implementation. For example:

> Design CSV export for the existing reports page. Cover empty reports, quoting and embedded newlines. Write the plan under `docs/artifacts/implementationdocs/` and wait for my approval.

Once approved, ask zzpi to implement the plan one piece at a time. Each worker gets acceptance criteria and focused checks. It records progress in `docs/artifacts/implementationdocs/ledgers/`. The main agent checks the diff, test results and ledger before moving on. A worker's confidence score alone isn't proof.

Use `/implementation-mode off` to keep implementation with the main agent on this branch. This is **not** a read-only mode. To let a worker investigate failures and retry fixes within its assignment, enable **Allow implementation agent to debug** in `/settings`, keep **Use debuggersubagent** on and run `/reload`.

### Goal mode — ask for a verified outcome

Start from an idle session and name the evidence you want:

```text
/goal Implement the approved CSV export plan. Prove that empty reports, quotes and embedded newlines work.
```

You can also point to a brief with `/goal @docs/export.md`. When the main agent would normally finish, one fresh `goalanalyzer` checks the result against the goal. It confirms completion, gives the same agent one concrete next step, or explains why work is blocked. Automatic continuation stops after two retries without material progress.

The analyzer has its own settings. Changing them leaves the main agent and `vettingagents` alone.

| Command | Effect |
|---|---|
| `/goalanalyzer` | Show the analyzer's model, where it was set and its thinking level. |
| `/goalanalyzer model` | Pick a model for this project. Use `/goalanalyzer globalmodel` for the default across projects. |
| `/goalanalyzer thinking` | Pick a reasoning level, or set it directly with `/goalanalyzer thinking high`. |
| `/goal` or `/goal off` | Check status or stop automatic checks without interrupting the worker. Press `Escape` to abort the run. |

**Upgrading from three-reviewer goal mode?** You no longer need to enable `vettingagents` for `/goal`. If you use an explicit `--tools` list, include `goalanalyzer`. [Goal mode details](packages/coding-agent/docs/subagents.md#goal-mode)

## Configure your agents

Open `/settings` and search for **Agent models and thinking**. For example, you can use a fast model for source lookups and a stronger reasoning model for review without changing the main conversation's model.

- **Project model** applies to this checkout and takes precedence over **Global role model**. **Role thinking** sets that role's default reasoning level. Choose the default option in a picker to reset just that preference.
- Search **Use** to load or unload a specialist across sessions, then `/reload`. A command such as `/readsubagent off` changes the active selection instead. It doesn't unload the role from other workers.
- The scout can batch lookups with restricted [codemode](packages/coding-agent/docs/codemode.md). For Rust, install `rust-analyzer` and Cargo, then use `/readsubagent rust on` in a trusted Cargo workspace. This is a separate per-checkout opt-in.

See [role profiles](packages/coding-agent/docs/subagents.md#configure-each-role) for model selection, credentials, tools and instructions.

## Optional managed workflows

Enable only the controls you need in `/settings`, then `/reload`. In a saved session, send one ordinary message before starting a manual sidetask, custom agent run or wrap. Submit each command while idle.

### Background tasks and second opinions

Enable **Background subagent tasks** to let the main agent launch independent jobs while it keeps working. Enable **Use sidetask** separately if you want a read-only second opinion:

```text
/sidetask run Compare streaming CSV output with building the entire file in memory. Recommend one for large reports.
```

With both settings on, the command returns a task ID. Without background execution it waits for the report. Use `/tasks` to inspect progress, `/tasks <id>` to view a job and `/tasks cancel <id>` to cancel it. Cancellation doesn't undo changes or charges. Collect reports before reloading or quitting.

### Custom agents and review panels

Set **Custom agents** to `global` for roles in `~/.pi/agent/custom-agents/`. For the project example below, choose `global-and-project` and ensure [trust](packages/coding-agent/docs/security.md#custom-agent-discovery) covers both the checkout root and working directory. Save this as `.zzpi/agents/test-reviewer.md` at the checkout root:

```markdown
---
name: test-reviewer
description: Find gaps in test coverage.
tools: [read, grep, find, ls]
---
Compare the implementation with its tests. Cite the uncovered branch and suggest the smallest test that would exercise it.
```

Run `/reload`, then `/agents` to see the available IDs. Try `/agents run project:test-reviewer Check the CSV export tests`. Custom roles receive the assignment, not your conversation history, by default.

If you also define `project:api-reviewer`, run both with one manual command:

```text
/fanout project:test-reviewer,project:api-reviewer -- Review CSV export for compatibility risks
```

`/fanout` returns a combined foreground report. You don't need it for built-in vetting. See [custom agents](packages/coding-agent/docs/subagents.md#custom-agents) and [parent workflows](packages/coding-agent/docs/subagents.md#parent-workflows) for shortcuts, context sharing, `/closeout-audit` and `/asset-review`.

### Session wrap

Enable **Native session wrap** to write a retrospective and a handoff without defining custom roles. In a trusted project, select a provider model and run:

```text
/session-wrap csv-export Quoting tests pass. Large reports still need a memory benchmark.
```

Explicit notes go to the model in one tool-free request and into both files under `docs/architecture/retrospectives/` and `docs/handoffs/`. Omit notes to use available task receipts locally. **Automatic session wrap** requires background execution and verified delivery of required tasks. It doesn't run on every exit. [Wrap options](packages/coding-agent/docs/subagents.md#session-wrap)

### Project lessons

zzpi can bring an approved lesson into a future request without training the model. Use a saved session, a private profile outside the checkout and a filesystem that supports POSIX ownership and owner-only permissions.

1. In `/settings`, set **Subagent execution mode** to `managed` and enable **Learning: capture lessons** and **Learning: recall lessons**. Run `/reload`.
2. Confirm `/trust` for the project root and working directory after opting in. Check `/learning status`, then run `/learning grant`.
3. Propose a lesson: `/learning capture csv export | Quoted fields lost newlines | Test multiline fields on round trip | Other formats untested`.
4. Use the returned ID with `/learning show <id>`. If the wording is right, run `/learning accept <id>`.
5. Select the intended model and account. Only if you want to share approved matches, run `/learning disclose`. A later prompt like `Review CSV export` can now receive this advice on a [supported destination](packages/coding-agent/docs/subagents.md#recall-limits).

Project records live in the Git-ignored plaintext file `.zzpi/learning/lessons.json` at the checkout root, or in the working directory outside Git. Consent and the file digest stay in your private profile. `/learning silence` stops future disclosure. `/learning revoke` also withdraws the checkout grant without deleting records.

**Learning: observe checks** and **Learning: reflect after recheck** are separate switches. They can show a failed check, an edit and a successful rerun in memory. With capture enabled and granted, that sequence can propose a lesson, never approve one. [Learning and privacy](packages/coding-agent/docs/security.md#local-lessons)

## Other ways to run zzpi

| Interface | Command |
|---|---|
| Interactive terminal | `zzpi` |
| Continue the last session in this directory | `zzpi --continue` |
| One-shot text response | `zzpi -p "Summarize this repository"` |
| JSON event stream | `zzpi --mode json "Summarize this repository"` |
| [RPC subprocess](packages/coding-agent/docs/rpc.md) | `zzpi --mode rpc` |
| [Local MCP server](packages/coding-agent/docs/subagents.md#use-the-scout-from-another-mcp-client) | `zzpi subagents-mcp --cwd /absolute/project/path` exposes the scout. Add `--implementation` to expose the enabled implementation worker too. |

zzpi retains Pi's [extensions](packages/coding-agent/docs/extensions.md), [skills](packages/coding-agent/docs/skills.md), [prompt templates](packages/coding-agent/docs/prompt-templates.md), [themes](packages/coding-agent/docs/themes.md), [packages](packages/coding-agent/docs/packages.md) and [TypeScript SDK](packages/coding-agent/docs/sdk.md). Use `zzpi` instead of `pi` in the [CLI examples](packages/coding-agent/docs/cli.md).

Automatic skill discovery is limited to Pi's own configuration directories. zzpi reads `AGENTS.md` and `AGENTS.override.md` without falling back to `CLAUDE.md`. It also supports inline previews in Sixel-capable Windows Terminal sessions.

## Permissions and isolation

zzpi runs with your operating-system permissions. Tools can read and change files outside the project, execute commands and send data to providers. **Project trust and role instructions are not a sandbox.** Review unfamiliar projects and custom agents before enabling them. Use [a container or VM](packages/coding-agent/docs/containerization.md) for stronger isolation. See the [security guide](packages/coding-agent/docs/security.md).

## Development

From the repository root with Node.js 22.19 or newer:

```sh
npm ci --ignore-scripts
npm run build
./pi-test.sh
```

`./pi-test.sh` launches zzpi from source in the caller's working directory. Run `npm run check` for formatting, lint and types, and `./test.sh` for the isolated test suite. The release workflow tests use Bash, `jq` and `sha256sum` (or `shasum` on macOS). See [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md) before contributing.

<details>
<summary>Packages, local installs and release builds</summary>

The [zzpi CLI](packages/coding-agent) uses Pi's [agent runtime](packages/agent), [provider API](packages/ai), [terminal UI](packages/tui) and [telemetry contracts](packages/telemetry). Direct registry dependencies and internal workspace pins use exact versions. Install with `--ignore-scripts`. The root `package-lock.json` pins the build dependencies. Local tarballs are for development, not release assets.

### Using local packages outside the monorepo

Build one set of local tarballs. Add `--offline-model-data` to reuse already generated data instead of rebuilding it from the checked-in snapshots.

```sh
npm run pack:packages -- --out .artifacts/pi-packages
node scripts/use-local-packages.mjs \
  --manifest .artifacts/pi-packages/manifest.json \
  --consumer ../my-project \
  --package @earendil-works/pi-agent-core
cd ../my-project
npm install --ignore-scripts
```

For pnpm, add `--package-manager pnpm` to the `node` command from the workspace root and use `pnpm install --ignore-scripts` in the consumer. Repeat `--package` for additional direct dependencies. Keep the artifact directory available: the consumer's overrides point to local tarballs.

### Building standalone binaries

From a checkout of the desired tag, use Node.js 22.19+, npm and Bun 1.4.4. For a local build of the host platform:

```sh
npm ci --ignore-scripts
npm run release:local
```

This prints the archive and executable paths after checking the extracted binary outside the checkout. To build all six archives instead, run `./scripts/build-binaries.sh` in a clean checkout.

Development builds, CI and releases verify the [local model snapshots](packages/ai/catalog/README.md) and generate the bundled model data without contacting upstream catalogs. To regenerate just that data, run `npm run hydrate:model-data`. `npm run build:offline` expects the generated data to exist already. [Import and review catalog changes](packages/ai/catalog/README.md#reviewing-a-snapshot-update) separately from releases. Runtime model refresh is independent and can still contact `pi.dev`.

[Release instructions](.pi/skills/release.md) cover versioning, smoke tests and publication. GitHub Actions checks the release commit and tests the binaries on macOS, Linux and Windows before publishing the six archives and `SHA256SUMS`.

</details>

## License

[MIT](LICENSE). zzpi is based on [Pi](https://github.com/earendil-works/pi) by Mario Zechner and contributors.
