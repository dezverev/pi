# zzpi

zzpi is an opinionated fork of [Pi](https://github.com/earendil-works/pi). It keeps Pi's extensible terminal agent harness, shared `.pi/` configuration, and SDK compatibility, while adding built-in engineering subagents, `/goal` review loops, local MCP export for `readsubagent` and optional `implementationsubagent`, stricter skill/context isolation, and standalone GitHub Release installers.

It installs as `@dezverev/zzpi` and runs as `zzpi`, leaving any existing `pi` command in place.

Customize zzpi with [extensions](packages/coding-agent/docs/extensions.md), [skills](packages/coding-agent/docs/skills.md), [prompt templates](packages/coding-agent/docs/prompt-templates.md), and [themes](packages/coding-agent/docs/themes.md), or bundle them as [Pi packages](packages/coding-agent/docs/packages.md). Use it [interactively](packages/coding-agent/docs/usage.md), automate it in [print or JSON mode](packages/coding-agent/docs/cli.md), control it over [RPC](packages/coding-agent/docs/rpc.md), or embed it with the [Pi TypeScript SDK](packages/coding-agent/docs/sdk.md).

## What differs from upstream Pi

Upstream Pi deliberately leaves subagents and review loops to external packages. zzpi builds those workflows into the CLI and trims parts of the repo unrelated to it:

- **Five built-in engineering subagents** ([docs](packages/coding-agent/docs/subagents.md)):
  - `readsubagent` — read-only scout for source orientation, focused read plans, and cited factual lookups. Uses restricted [codemode](packages/coding-agent/docs/codemode.md) batching by default and supports opt-in per-checkout Rust symbol lookup via `rust-analyzer` (`/readsubagent rust on`).
  - `vettingagents` — runs three independent review sessions in parallel (grounding, live-tree feasibility, and consistency/severity) and returns structured verdicts and findings.
  - `implementationsubagent` — implements one bounded design piece at a time under `docs/artifacts/implementationdocs/`, maintains a persistent progress ledger, and verifies confidence checkpoints before handoff (`/implementation-mode` or `Ctrl+Alt+I`).
  - `debuggersubagent` — investigates one scoped unexplained failure with read-only shell/code checks and proposes the smallest fix without editing files.
  - `visual-critic` — blind review of rendered screenshots against positive (and optional rejected) references with a general default rubric or repo-supplied structured rubrics (custom instructions, passing score thresholds, and fatal-defect caps).
- **Per-role configuration and cost tracking**: Each subagent has its own profile directory (`~/.pi/agent/subagents/<tool>/`), independent `/<tool> model` and `/<tool> thinking` controls, session/startup toggles (`/<tool> on|off|toggle|status` and `/settings`), and reported token/cost usage folded into parent session totals.
- **Goal mode (`/goal`)** ([docs](packages/coding-agent/docs/subagents.md#goal-mode)): Run `/goal <prompt>` or `/goal @file` to keep working until three independent `vettingagents` confirm the goal is verified and ready to hand over, with adaptive retry guidance and stall detection.
- **Expose subagents over local MCP** ([docs](packages/coding-agent/docs/subagents.md#use-the-scout-from-another-mcp-client)): Run `zzpi subagents-mcp --cwd <dir>` so other MCP clients (such as Claude Code) can call zzpi's `readsubagent` profile by default, or pass `--implementation` (when enabled in zzpi settings) to also opt into `implementationsubagent` with verified handoff metadata and usage totals.
- **Isolated skill and context discovery**: Automatically discovers skills only in Pi's own configuration directories (not `.agents/skills/`), removes the `CLAUDE.md` fallback context file (`AGENTS.md` and `AGENTS.override.md` still load), and adds a global `disableSkills` setting.
- **Windows Terminal inline images**: Renders inline image previews via Sixel in Sixel-capable Windows Terminal sessions without extra setup.
- **Standalone GitHub Release installers and side-by-side updates**: Ships checksum-verified `zzpi` binaries for macOS, Linux, and Windows from `dezverev/pi` with `zzpi update --self` (ignoring upstream `selfUpdateCommand` / `PI_SELF_UPDATE_COMMAND` in favor of `ZZPI_SELF_UPDATE_COMMAND`).
- **Leaner fork surface**: Stops sending install/update pings to `pi.dev`, drops unused non-CLI workspaces (`p2`, `chord`, `durable`, `env`), and removes novelty commands and game/gimmick examples (`/arminsayshi`, `/dementedelves`, Snake, tic-tac-toe, DOOM, rainbow editor, pirate prompt).

Note: Capabilities such as MCP client support, codemode, deferred tool search, `llama.cpp` management, extensions, and the SDK come from upstream Pi and continue to work as documented in the [Pi documentation](packages/coding-agent/docs/index.md).

## Getting started

Install the latest standalone release on macOS or Linux:

```bash
curl -fsSL https://raw.githubusercontent.com/dezverev/pi/main/install.sh | sh
```

On Windows PowerShell:

```powershell
irm https://raw.githubusercontent.com/dezverev/pi/main/install.ps1 | iex
```

The installer verifies the matching GitHub Release archive against `SHA256SUMS`. No Node.js or npm installation is required. By default it installs under `~/.local/share/zzpi` and adds a launcher to `~/.local/bin` on Unix, or under `%LOCALAPPDATA%\Programs\zzpi` on Windows and adds that launcher's `bin` directory to the user `PATH`.

Run `zzpi --version`. To repair or update the standalone installation, run the installer again or use `zzpi update --self`.

Then run `zzpi` in your project. Use `/login` to connect a provider if you don't already have one configured. For development from source, continue using the workspace build and local tarball workflow. The pi.dev installer installs **upstream Pi**, not zzpi.

### Using an existing Pi setup

Both commands use `~/.pi/agent` and project `.pi/` files by default. Settings, credentials, sessions, and extensions are shared, not copied. Existing `PI_CODING_AGENT_DIR` and `PI_CODING_AGENT_SESSION_DIR` overrides still work, and extensions can keep their Pi SDK imports. To use a separate global profile for one invocation, run `PI_CODING_AGENT_DIR="$HOME/.pi/zzpi" zzpi`; project `.pi/` files still apply.

`zzpi update --self` checks GitHub Releases from `dezverev/pi`, not npm or the upstream Pi release feed. It ignores the shared `selfUpdateCommand` setting and `PI_SELF_UPDATE_COMMAND`; use `ZZPI_SELF_UPDATE_COMMAND` for a fork-specific updater.

The [Pi documentation](packages/coding-agent/docs/index.md) covers usage and configuration. Use `zzpi` in place of `pi` in CLI examples.

## Run with Nix

```bash
nix run .
nix profile install .
```

The profile install exposes `zzpi`. Use `nix build .` to produce `result/bin/zzpi`. The flake supports ARM64 and x86-64 on Linux and macOS.

Nix and GitHub release builds use two reviewed pi.dev catalog revisions. `nix/model-catalog.json` supplies the base; `nix/openai-model-catalog.json` supplies only the backported GPT-6 Responses models. This keeps unrelated providers on metadata compatible with the fork. At runtime, Pi still overlays newer catalog data from pi.dev as usual. To evaluate a newer base pin by hand:

```bash
npm run update:model-catalog-pin
```

## Packages

This monorepo contains the Pi CLI and its supporting libraries.

| Package | Description |
|---------|-------------|
| **[@earendil-works/pi-telemetry](packages/telemetry)** | Vendor-neutral telemetry contracts, reference adapter, conformance tests, and typed schemas |
| **[@earendil-works/pi-ai](packages/ai)** | Unified multi-provider LLM API (OpenAI, Anthropic, Google, etc.) |
| **[@earendil-works/pi-agent-core](packages/agent)** | Agent runtime with tool calling and state management |
| **[@dezverev/zzpi](packages/coding-agent)** | Interactive coding agent CLI |
| **[@earendil-works/pi-tui](packages/tui)** | Terminal UI library with differential rendering |

For Slack/chat automation and workflows see [earendil-works/pi-chat](https://github.com/earendil-works/pi-chat).

## Permissions & Containerization

Pi does not include a built-in permission system for restricting filesystem, process, network, or credential access. By default, it runs with the permissions of the user and process that launched it.

If you need stronger boundaries, containerize or sandbox Pi. See [packages/coding-agent/docs/containerization.md](packages/coding-agent/docs/containerization.md) for three patterns:

- **Gondolin extension**: keep `pi` and provider auth on the host while routing built-in tools and `!` commands into a local Linux micro-VM.
- **Plain Docker**: run the whole `pi` process in a local container for simple isolation.
- **OpenShell**: run the whole `pi` process in a policy-controlled sandbox.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines and [AGENTS.md](AGENTS.md) for project-specific rules (for both humans and agents).  Longer term plans for Pi can also be found in [RFCs](https://rfc.earendil.com/keyword/pi).

## Development

```bash
npm install --ignore-scripts  # Install all dependencies without running lifecycle scripts
npm run build         # Refresh model data, then build all packages
npm run build:offline # Rebuild using existing model data without network access
npm run check         # Lint, format, and type check
./test.sh            # Run tests (skips LLM-dependent tests without API keys)
./pi-test.sh         # Run zzpi from source (can be run from any directory)
```

### Using local packages outside the monorepo

Build every public package into one coherent local artifact set:

```bash
npm run pack:packages -- --out .artifacts/pi-packages
```

This refreshes model data before building `pi-ai`. To avoid network access when
model data is already hydrated, pass `--offline-model-data`.

Then configure an external project to consume one package and resolve all of
its Pi dependencies from the same artifact set. npm is the default:

```bash
node scripts/use-local-packages.mjs \
  --manifest .artifacts/pi-packages/manifest.json \
  --consumer ../my-project \
  --package @earendil-works/pi-agent-core
cd ../my-project
npm install --ignore-scripts
```

For a pnpm project, point `--consumer` at the workspace root:

```bash
node scripts/use-local-packages.mjs \
  --manifest .artifacts/pi-packages/manifest.json \
  --consumer ../my-project \
  --package @earendil-works/pi-agent-core \
  --package-manager pnpm
cd ../my-project
pnpm install --ignore-scripts
```

Repeat `--package` for each direct dependency. The command updates the
consumer's `package.json` with content-addressed local `file:` references. It
writes transitive overrides to `package.json` for npm or `pnpm-workspace.yaml`
for pnpm. Keep the artifact directory available while installing or updating
the consumer. Re-run both commands after changing Pi source.

## Building standalone binaries from release source

GitHub releases include a versioned source archive covered by the release's `SHA256SUMS` file. Extract it and run the same build script used for the official standalone binaries:

```bash
VERSION="<release-version>"
tar -xzf "pi-${VERSION}-source.tar.gz"
cd "pi-${VERSION}"
./scripts/build-binaries.sh --offline-model-data --platform linux-x64 --out "$PWD/out"
```

The archive includes release model data and native prebuilds. `--offline-model-data` uses that model data without refreshing provider catalogs. The script installs dependencies and builds the executable with its runtime assets; pass `--skip-install` if dependencies are already provided.

## Supply-chain hardening

We treat npm dependency changes as reviewed code changes.

- Direct external dependencies are pinned to exact versions. Internal workspace packages remain version-ranged.
- `.npmrc` sets `save-exact=true` and `min-release-age=2` to avoid same-day dependency releases during npm resolution.
- `package-lock.json` is the dependency ground truth. Pre-commit blocks accidental lockfile commits unless `PI_ALLOW_LOCKFILE_CHANGE=1` is set.
- `npm run check` verifies pinned direct deps, native TypeScript import compatibility, and the generated coding-agent install lock.
- The Nix build uses `packages/coding-agent/install-lock/`, generated from the root lockfile, to pin transitive deps. The npm package does not pin transitive deps.
- Local release smoke tests and npm publication use the same tarball packer; npm publishes the validated tarballs rather than repacking workspace directories.
- Local release installs, documented npm installs, and `pi update --self` use `--ignore-scripts` where supported.
- CI installs with `npm ci --ignore-scripts`, and a scheduled GitHub workflow runs `npm audit --omit=dev` plus `npm audit signatures --omit=dev`.
- Install lock generation has an explicit allowlist for dependency lifecycle scripts; new lifecycle-script deps fail checks until reviewed.

## Share your OSS coding agent sessions

If you use Pi or other coding agents for open source work, please share your sessions.

Public OSS session data helps improve coding agents with real-world tasks, tool use, failures, and fixes instead of toy benchmarks.

For the full explanation, see [this post on X](https://x.com/badlogicgames/status/2037811643774652911).

To publish sessions, use [`badlogic/pi-share-hf`](https://github.com/badlogic/pi-share-hf). Read its README.md for setup instructions. All you need is a Hugging Face account, the Hugging Face CLI, and `pi-share-hf`.

You can also watch [this video](https://x.com/badlogicgames/status/2041151967695634619), where I show how I publish my `pi-mono` sessions.

I regularly publish my own `pi-mono` work sessions here:

- [badlogicgames/pi-mono on Hugging Face](https://huggingface.co/datasets/badlogicgames/pi-mono)

## License

MIT

<p align="center">
  <a href="https://pi.dev">pi.dev</a> domain graciously donated by
  <br /><br />
  <a href="https://exe.dev"><img src="packages/coding-agent/docs/images/exy.png" alt="Exy mascot" width="48" /><br />exe.dev</a>
</p>
