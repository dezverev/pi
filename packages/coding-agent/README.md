# zzpi

zzpi is an opinionated fork of [Pi](https://github.com/earendil-works/pi). It installs as `@dezverev/zzpi` and runs as `zzpi` so it can live alongside upstream `pi`, while keeping Pi's `.pi/` configuration, extensions, and SDK compatibility.

Unlike upstream Pi, zzpi ships with five built-in engineering subagents (`readsubagent`, `vettingagents`, `implementationsubagent`, `debuggersubagent`, `visual-critic`), `/goal` multi-reviewer completion loops, local MCP export for `readsubagent` and optional `implementationsubagent` (`zzpi subagents-mcp`), Pi-only skill/context discovery with a global `disableSkills` switch, Sixel inline images in Windows Terminal, and checksum-verified GitHub Release installers (`zzpi update --self`). It also drops `pi.dev` install pings and removes novelty commands and examples. See [Built-in subagents](docs/subagents.md) and the [root README](https://github.com/dezverev/pi#what-differs-from-upstream-pi) for the full list of differences.

Customize zzpi with [extensions](docs/extensions.md), [skills](docs/skills.md), [prompt templates](docs/prompt-templates.md), and [themes](docs/themes.md), or bundle them as [Pi packages](docs/packages.md). Use it [interactively](docs/usage.md), automate it in [print or JSON mode](docs/cli.md), control it over [RPC](docs/rpc.md), or build apps with the [Pi TypeScript SDK](docs/sdk.md).

## Getting started

Install the standalone GitHub Release from the [fork's install instructions](https://github.com/dezverev/pi#getting-started). No Node.js or npm installation is required.

Run `zzpi` in your project. It uses existing Pi settings, credentials, sessions, and extensions in `~/.pi/agent` and the project's `.pi/` directory. If you don't already have a provider configured, run `/login` to connect one.

See the [Pi documentation](docs/index.md) for usage and configuration. Replace `pi` with `zzpi` in the CLI examples.

## Share your OSS coding agent sessions

If you use Pi for open source work, please share your coding agent sessions.

Public OSS session data helps improve models, prompts, tools, and evaluations using real development workflows.

For the full explanation, see [this post on X](https://x.com/badlogicgames/status/2037811643774652911).

To publish sessions, use [`badlogic/pi-share-hf`](https://github.com/badlogic/pi-share-hf) using a Hugging Face account and the Hugging Face CLI.

- [Demo video](https://x.com/badlogicgames/status/2041151967695634619) on how to publish Pi sessions
- Published Pi development sessions: [`badlogicgames/pi-mono` on Hugging Face](https://huggingface.co/datasets/badlogicgames/pi-mono).

## Development

Clone the repository, install its dependencies, and run Pi from source:

```bash
git clone https://github.com/dezverev/pi
cd pi
npm install --ignore-scripts
./pi-test.sh
```

`pi-test.sh` can be called from any directory and preserves the caller's working directory.

Before submitting changes, run:

```bash
npm run check
./test.sh
```

Read [CONTRIBUTING.md](https://github.com/earendil-works/pi/blob/main/CONTRIBUTING.md) before opening an issue or pull request. It defines the contribution gate, issue quality bar, and required checks. Read [AGENTS.md](https://github.com/earendil-works/pi/blob/main/AGENTS.md) for repository-specific implementation, testing, dependency, and release rules.

## License

MIT
