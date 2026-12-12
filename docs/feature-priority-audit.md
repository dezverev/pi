# Pi feature priority audit

Initial source snapshot: `d1a1b490f` on `main`, after removal of the p2/Chord/Durable/Env workspaces and the Windows installer fixes. The P4 section below reflects the subsequent user-approved novelty cleanup included with this audit.

## Scope and ranking

This is a source/documentation inventory of feature families, not a runtime certification, usage study, security audit, or removal plan. The baseline product is **an extensible terminal coding assistant that can inspect a repository, change code, run verification, and preserve work across sessions**. Embedded applications, Rust-heavy work, and visual/3D work can justify different priorities.

Priority means closeness to that product, not the severity of a bug or the order in which to delete code:

| Tier | Meaning | Default recommendation |
|---|---|---|
| **P0 — Core** | Removing it breaks the normal coding loop, reliability, supported installation, or Pi's extensible-harness identity. | Protect and simplify internally; maintain strong regression coverage. |
| **P1 — High-value supporting** | Not the absolute minimum, but directly improves ordinary coding effectiveness, control, or recovery. | Keep first-class. |
| **P2 — Workflow-dependent** | Valuable for particular projects, integrations, or deployment models. | Keep configurable and separable; promote when the workflow needs it. |
| **P3 — Convenience** | Primarily presentation, sharing, or administrative polish rather than coding capability. | Review before expanding; plausible simplification candidates. |
| **P4 — Superfluous to coding** | Novelty or entertainment with little direct contribution to coding work. | First candidates to move out of the core, if simplification is authorized. |

The ranking weighs removal impact, applicability across projects, and distinct value versus existing alternatives. It does **not** claim measured usage, token savings, bundle savings, maintenance cost, or actual removability. A P2/P3 capability can depend on a P0 subsystem; its rating is not permission to remove that subsystem.

## What is actually shipped

- The default parent tool set is `read`, `bash`, `edit`, `write`, `readsubagent`, `vettingagents`, and `visual-critic` ([selection](../packages/coding-agent/src/core/settings-manager.ts#L85), [role names](../packages/coding-agent/src/core/subagents/names.ts)).
- `grep`, `find`, `ls`, and `powershell` are also built in, but are not in that default selection. The local `powershell` model tool requires native Windows; selecting it does not change the editor's Bash-based `!`/`!!` commands ([tools](../packages/coding-agent/src/core/tools/index.ts), [Windows guide](../packages/coding-agent/docs/windows.md#let-the-model-use-powershell)).
- The CLI loads the built-in `llama.cpp`, `codemode`, `tool-search`, and `mcp` extensions by default unless disabled. The latter three are also replaceable by another extension claiming their registrations. Loading an extension is not the same as activating its tools or connecting a server ([registration](../packages/coding-agent/src/extensions/index.ts), [resource settings](../packages/coding-agent/docs/settings.md#resources)).
- In the ordinary **parent** session, `codemode` and `tool_search` register inactive. Explicit tool selection or configured MCP tool exposure can activate them. **The native scout already selects restricted codemode by default**, including scouts called by vetting: it batches reads/searches without the `models` API or an implicit grant of MCP tools. MCP otherwise requires configured or extension-registered servers; local models require a server/model setup ([child defaults](../packages/coding-agent/src/core/subagents/child.ts#L45), [scout profile](../packages/coding-agent/src/core/subagents/profile.ts#L113), [codemode](../packages/coding-agent/src/extensions/codemode/index.ts), [MCP](../packages/coding-agent/docs/mcp.md)).
- Bundled extension **examples are not default product behavior**. This matters for plan mode, generic worker subagents, permission prompts, Git checkpoints, SSH execution, and games ([examples index](../packages/coding-agent/examples/extensions/README.md)).

## P0 — Core

| Feature family | Existing capability | Why core / evidence |
|---|---|---|
| Agent execution | Model requests, streaming, conversation state, tool dispatch/results, cancellation, and error handling. | The actual agent loop. [`packages/agent/src`](../packages/agent/src), [`agent-session.ts`](../packages/coding-agent/src/core/agent-session.ts). |
| Repository tools and shell execution | Read files/images, targeted edits, file writes, command execution, output limits, and a native-Windows PowerShell model tool. | Makes this a coding assistant rather than a chat client. Protect correct platform behavior; an alternative shell is not cosmetic. [Tool implementations](../packages/coding-agent/src/core/tools). |
| Model access and credentials | Provider adapters, model metadata, authentication storage, API keys/OAuth, and request configuration. | At least one working provider is essential; Pi's provider abstraction also supports its extensibility. Provider breadth and advanced routing are ranked separately below. [Models](../packages/coding-agent/docs/models.md), [providers](../packages/coding-agent/docs/providers.md). |
| Durable sessions and basic resume | Persisted session history, working-directory identity, new/continue/resume, and ephemeral runs when requested. | Prevents losing work and restores the right project context. [Sessions](../packages/coding-agent/docs/sessions.md), [`session-manager.ts`](../packages/coding-agent/src/core/session-manager.ts). |
| Context management and recovery | Assemble the active conversation, manage context limits, compact history, and retry transient provider failures with cancellation controls. | Long-running coding work must remain usable. Compaction and retry are enabled by default. [Sessions](../packages/coding-agent/docs/sessions.md), [defaults](../packages/coding-agent/src/core/settings-defaults.ts). |
| Instructions and configuration | User/project settings, `AGENTS.md` and same-directory overrides, system-prompt replacement/append, resource discovery, and reload. | Makes behavior project-aware and controllable. [Configuration](../packages/coding-agent/docs/configuration.md), [`resource-loader.ts`](../packages/coding-agent/src/core/resource-loader.ts). |
| Usable terminal interface | Prompt editor, readable streaming transcript, tool/error display, essential keyboard interaction, and session/model/context status. | The main human control surface. This does not make every rendering option core. [Usage](../packages/coding-agent/docs/usage.md), [`src/modes/interactive`](../packages/coding-agent/src/modes/interactive). |
| Extension foundation | Load extensions; register tools, commands, and lifecycle hooks; integrate custom behavior with the agent/session pipeline. The fork also supports existing Pi SDK imports in extensions. | Core to **Pi's identity**, even though a generic minimal agent could omit it. Advanced extension UI and distribution mechanisms are separate. [Extension API](../packages/coding-agent/src/core/extensions/types.ts), [extensions guide](../packages/coding-agent/docs/extensions.md). |
| Trust and credential controls | Project-resource trust decisions, explicit tool selection/exclusion, private credential handling, and clear security boundaries. | Gates most project settings/resources. **Not a per-action permission system or sandbox.** Context files load independently of trust; startup also consults project `sessionDir` before trust resolution unless a CLI/environment override wins. Declining trust does not undo that lookup. [Security](../packages/coding-agent/docs/security.md). |
| Installation, coexistence, and updates | Standalone installers, platform assets, checksums, launcher/PATH setup, self-update, and reproducible packaging. `zzpi` leaves `pi` in place, shares the existing Pi profile by default, and uses a fork-specific updater rather than the shared upstream updater override. | Users need both fresh installation and their existing setup to work. The Windows incident is a concrete example. [`install.ps1`](../install.ps1), [`install.sh`](../install.sh), [coexistence contract](../README.md#using-an-existing-pi-setup). |

## P1 — High-value supporting

| Feature family | Existing capability / status | Why keep first-class |
|---|---|---|
| Model choice and reasoning controls | Multiple providers, `/model`, `/thinking`, per-model defaults, model cycling, compatible endpoints, and catalog refresh. | Practical control over quality, availability, cost, and local/cloud operation. [Models](../packages/coding-agent/docs/models.md). |
| Steering and queued follow-up | Change direction while running; queue subsequent work; retrieve queued input; abort. | Lets the human guide real work without restarting it. [Usage](../packages/coding-agent/docs/usage.md#change-direction). |
| Source-orientation subagent | `readsubagent`, default-enabled; fresh child context for factual file/symbol mapping and focused read plans, with restricted codemode batching enabled by default. | Useful specialization for unfamiliar repositories. Not a general implementation worker or a substitute for parent diagnosis. Its default batching is a P1 consumer of the codemode implementation, even when the parent does not use codemode. [Subagents](../packages/coding-agent/docs/subagents.md). |
| Independent verification | `vettingagents`, default-enabled; three separate review lenses, explicit completeness/verdicts, configurable child model/profile. | Helps challenge consequential plans and changes. Value depends on review quality; presence does not prove correctness. [Subagents](../packages/coding-agent/docs/subagents.md). |
| Session branching and recovery | `/tree`, `/fork`, `/clone`, optional branch summaries, named/searchable sessions. | Preserves alternative approaches and makes recovery practical. These operations have different semantics, not just duplicate names. [Sessions](../packages/coding-agent/docs/sessions.md#choose-how-to-branch). |
| Portable history and usage visibility | JSONL import/export, `/session`, token/cost reporting, including supported child/model usage. | Supports recovery, handoff, and knowing what a run consumed. HTML presentation and hosted sharing rank lower. [Commands](../packages/coding-agent/src/core/slash-commands.ts), [subagent accounting](../packages/coding-agent/docs/subagents.md#read-a-run). |
| Skills and prompt templates | Lazy-loaded workflow instructions and reusable parameterized slash prompts; Pi-scoped automatic discovery. | Reuse reliable workflows without implementing new executable integrations. [Skills](../packages/coding-agent/docs/skills.md), [templates](../packages/coding-agent/docs/prompt-templates.md). |
| Efficient input and inspection | File/path completion, `@` references, configurable keybindings, external editor, copying, image attachments, expandable tool/thinking output. | Reduces routine friction; image input is important for UI work, not just decoration. [Usage](../packages/coding-agent/docs/usage.md), [keybindings](../packages/coding-agent/docs/keybindings.md). |
| Focused read-only tools | Optional built-in `grep`, `find`, `ls`; read-only tool configurations. | Useful structured repository access, including scout workflows. Equivalent shell operations exist, but these are useful interfaces rather than mere duplication. [Tools](../packages/coding-agent/src/core/tools/index.ts). |
| Direct shell interaction | `!command` includes output in context; `!!command` does not. | Bridges manual verification and the agent conversation. [Usage](../packages/coding-agent/docs/usage.md#run-a-terminal-command). |
| Basic automation | Print mode and JSON event output. | Makes the same coding loop useful in scripts and other command-line workflows without requiring an embedded application. [Print implementation](../packages/coding-agent/src/modes/print-mode.ts), [CLI](../packages/coding-agent/docs/cli.md). |
| Local diagnostics | Startup/configuration errors, `/debug`, and inspectable/exportable bug reports. | Helps maintain the core product. Hosted report submission is a separate convenience. [Usage](../packages/coding-agent/docs/usage.md#collect-diagnostic-information), [bug reports](../packages/coding-agent/docs/sessions.md#report-a-bug). |

## P2 — Workflow-dependent, not superfluous

| Feature family | Existing capability / activation | When its priority increases |
|---|---|---|
| MCP integration | Stdio and streamable HTTP servers, OAuth, resources, server management, direct/deferred/codemode/hidden exposure, CLI and `/mcp` controls. | P1 when daily work depends on external tools/services. Not built-in browser automation or a full MCP Apps UI. [MCP](../packages/coding-agent/docs/mcp.md). |
| Parent-facing codemode orchestration | JavaScript tool orchestration in QuickJS, parallel calls, result filtering, bounded output, small branch-persistent state, and non-chat model calls. Inactive in the parent unless selected or activated through MCP. | P1 for tool-heavy workflows with large intermediate results. Restricted scout batching is already a default P1 dependency, not an optional parent workflow. VM restrictions do not sandbox host tools. [Codemode](../packages/coding-agent/docs/codemode.md), [scout batching](../packages/coding-agent/docs/subagents.md#batched-scout-lookups). |
| Deferred tool discovery | `tool_search`; discover and activate tools without declaring every schema initially. | Most useful with large tool inventories. [Registration](../packages/coding-agent/src/extensions/tool-search/index.ts), [MCP exposure](../packages/coding-agent/docs/mcp.md#control-tool-exposure). |
| Visual verification | `visual-critic`, default-enabled; cold comparison of captures to references, general default or caller-supplied rubrics, structured evidence and gates. | **P1 for UI/3D work.** Specialized for visual output, not a necessity for every repository. [Subagents](../packages/coding-agent/docs/subagents.md#submit-a-visual-review). |
| Rust semantic navigation | Scout-only `rust_symbol`: definitions, references, implementations through rust-analyzer; per-checkout trusted opt-in, off by default. | P1 for Rust-heavy work. This is not a general built-in language-server platform. [Implementation](../packages/coding-agent/src/core/subagents/rust-symbols.ts), [guide](../packages/coding-agent/docs/subagents.md#rust-symbol-lookup-for-the-scout). |
| SDK embedding and RPC | `createAgentSession`, programmable sessions, JSON-lines RPC control/events and extension UI requests. | Core for consumers building applications on Pi; P2 only under this audit's terminal-user baseline. [SDK](../packages/coding-agent/docs/sdk.md), [RPC](../packages/coding-agent/docs/rpc.md). |
| Custom providers and virtual routing | Custom model/auth/stream implementations; a selectable virtual model dispatching requests to physical models, with branch-aware route state. | Important for custom deployments and deliberate quality/cost routing. The `jev-router` policy is an example, not a default router. [Virtual models](../packages/coding-agent/docs/virtual-models.md), [provider guide](../packages/coding-agent/docs/custom-provider.md). |
| Classifier and image-generation models | Typed non-chat model APIs exposed through the model registry and codemode. | Important for routing, classification, and asset-generation workflows. Distinct from ordinary image input/vision. [Models](../packages/coding-agent/docs/models.md#use-classifier-models), [codemode models](../packages/coding-agent/docs/codemode.md#models). |
| Dedicated llama.cpp management | Built-in provider and `/llama`; discover/load/unload models and request downloads through the router. | P1 for local-model users. Generic compatible endpoint configuration remains a separate capability. [Local models](../packages/coding-agent/docs/llama-cpp.md). |
| Pi package distribution | npm/git/local packages containing extensions, skills, templates, themes; install/remove/update/config, scopes, resource filtering. | P1 if shared packages are central to the workflow. More machinery than simply loading a local extension. [Packages](../packages/coding-agent/docs/packages.md). |
| Advanced extension UI | Custom editors, widgets, headers/footers, overlays, renderers, shortcuts, and extension messaging. | Useful for genuine integrated workflows; demo uses do not make the API itself frivolous. [Extension types](../packages/coding-agent/src/core/extensions/types.ts). |
| Terminal presentation alternatives | Fullscreen (default) and regular scrollback mode, mouse/selection behavior, inline image protocols and terminal overrides. | Useful for terminal compatibility and different interaction preferences. Do not mistake compatibility/accessibility for decorative polish. [Settings](../packages/coding-agent/docs/settings.md#terminal-and-display). |
| Proactive cache warming and transport tuning | `cacheWarming` defaults to `idle`; eligible-cache refreshes consume provider usage. Configurable streaming/idle/off profiles and transport choices. | Worth retaining when measurements justify latency/cost benefits. Audit the default's economics before calling it essential or wasteful. Basic provider connectivity is P0. [Settings](../packages/coding-agent/docs/settings.md#model-and-thinking), [`cache-warmer.ts`](../packages/coding-agent/src/core/cache-warmer.ts). |

## P3 — Convenience and plausible simplification candidates

| Feature family | Existing capability / status | Assessment |
|---|---|---|
| HTML session presentation and hosted sharing | HTML export, `/share` through Radius or GitHub gist. | Useful for collaboration, not needed to execute coding work. Preserve basic session persistence/JSONL portability independently. Review privacy and service-specific coupling. [Sessions](../packages/coding-agent/docs/sessions.md#export-or-share-a-session). |
| Hosted bug-report submission | Radius upload and account attribution for `/bug`, alongside local zip export. | Local diagnostics are higher priority; remote submission is an integration convenience. [Bug reports](../packages/coding-agent/docs/sessions.md#report-a-bug). |
| Mermaid rendering | Diagram rendering with off/final/streaming settings; streaming is the default. | Nice documentation aid. Not necessary to understand or edit source code. [Settings](../packages/coding-agent/src/core/settings-defaults.ts). |
| Cosmetic customization | Additional/custom themes, padding preferences, startup verbosity, progress indicators. | Useful polish but lower priority than editing/recovery. Basic contrast, readable text, and functioning terminal input remain higher-priority requirements. [Settings](../packages/coding-agent/docs/settings.md#terminal-and-display), [themes](../packages/coding-agent/docs/themes.md). |
| Changelog presentation | `/changelog`, startup update notices, condensed package changelog presentation. | Administrative convenience, distinct from keeping installation/update mechanisms reliable. [Commands](../packages/coding-agent/src/core/slash-commands.ts), [packages](../packages/coding-agent/docs/packages.md#show-a-changelog). |
| Provider attribution | `enableInstallTelemetry`, default true; `PI_TELEMETRY` override; optional Pi attribution on supported provider requests. | Not coding capability. This setting is not the entire telemetry library, and it does not disable the separately constructed detailed user agent. [Identity](../packages/coding-agent/src/core/client-identity.ts), [setting resolution](../packages/coding-agent/src/core/telemetry.ts). |
| Analytics configuration surface | `enableAnalytics`, default false; its setter can generate a tracking ID. The experimental first-run UI calling that setter is gated to the official distribution, not this zzpi fork. | Stored setting/API surface, not a reachable zzpi onboarding opt-in or verified end-to-end analytics product. No separate active sender was found in coding-agent. Merely setting the JSON boolean does not invoke the ID-generating setter. [Startup gate](../packages/coding-agent/src/cli/startup-ui.ts#L125), [`settings-manager.ts`](../packages/coding-agent/src/core/settings-manager.ts#L1072). |

## P4 — Superfluous to the coding product

| Feature family | Status | Assessment |
|---|---|---|
| Pi-logo animation | The shared header-click animation remains for distributions that show the Pi bitmap logo. The zzpi wordmark does not enable that logo. | Preserved because it was outside the requested command removals. [Branding gate](../packages/coding-agent/src/modes/interactive/components/pi-logo.ts), [animation](../packages/coding-agent/src/modes/interactive/components/easter-egg-3d.ts). |
| Space Invaders example | An additional game example remains, loaded only when explicitly selected. | Outside the five examples approved for removal. Educational/demo value rather than default coding behavior. [Example](../packages/coding-agent/examples/extensions/space-invaders.ts). |

**Removed in the approved follow-up:** `/arminsayshi`, `/dementedelves`, their dedicated components and image asset, and the Snake, tic-tac-toe, DOOM overlay, rainbow-editor, and pirate-prompt examples. General editor, prompt-hook, image, and overlay APIs remain intact.

## Examples that should not be mistaken for built-ins

These capabilities are available as bundled examples to explicitly load, not as default features:

- Plan mode and step tracking; todo tools; presets; handoff workflows.
- Generic implementation-worker subagents, distinct from the three specialized native roles.
- Dangerous-command confirmation, protected-path checks, dirty-repo guards, and the example's additional prompts on new/resume/fork actions.
- Gondolin micro-VM tool routing and SSH execution; containerization is an external execution boundary, not an always-on Pi sandbox.
- Git checkpoints and automatic commits.
- Desktop notifications, titlebar spinners, modal editors, and various UI demos.

Their possible value is usually P1/P2 **when adopted**, except novelty/game demonstrations. Some confirmations are already built in, including session deletion in the picker and replacement on import; those are not the example's new/resume/fork hooks. The presence of a permission-gate example does not mean Pi enforces per-tool approval by default. See the [examples index](../packages/coding-agent/examples/extensions/README.md) and [security guide](../packages/coding-agent/docs/security.md).

## Package and infrastructure classification

Do not assign a whole package the priority of its least important feature.

| Area | Role in the current repository | Assessment |
|---|---|---|
| `packages/coding-agent` | CLI, SDK, sessions, tools, resources, modes, integrations. | Houses all tiers; the main product, not a single indivisible feature. |
| `packages/agent` | Stateful agent runtime, loop, tools, queues, hooks. | P0 foundation. |
| `packages/ai` | Provider/model/auth runtime, streaming, catalog, chat/image/classifier APIs. | P0 foundation with P1/P2 capabilities; image/classifier support is not a reason to discard the provider abstraction. |
| `packages/tui` | Terminal rendering, components, editor, keys, layout, images, native helpers. | P0 foundation for the CLI; rich optional presentation sits above it. |
| `packages/schema` | Schema construction and validation; dependency of `ai` and `agent`. | Core supporting infrastructure, not a superfluous end-user feature. |
| `packages/mcp` | Standalone MCP client/transports/OAuth; dependency of coding-agent. | P2 integration/library under this baseline; currently wired into the shipped dependency graph. |
| `packages/codemode` | QuickJS execution, tool declarations, worker/portable/remote runtimes, including Cloudflare support. | Supports default P1 scout batching as well as P2 parent orchestration. Portable deployment APIs are not separate CLI features; the package is not solely an optional parent integration. |
| `packages/telemetry` | Vendor-neutral tracing/metrics contracts, adapters, schemas and testing helpers; direct dependency of `ai`. | Supporting library, **not unused merely because coding-agent does not import it directly**. Instrumentation is separate from provider attribution and analytics settings. |
| `packages/evals` | Private behavioral/docs evaluation tooling, including isolated Docker comparisons. | Developer-quality infrastructure. Evaluate on coverage and usefulness, not whether terminal users see it. |
| `scripts`, CI, model catalog, packaging, install locks | Build/check/test, model-data generation, conformance, binary/native builds, releases, dependency/install verification. | Foundational delivery/quality work; preserve what protects correctness and supported platforms. This audit does not measure individual script value. |
| `apps/p3/docs` | Tracked design/status documents and HTML explanations/mockups; no shipped app/workspace entry. | Not a current runnable Pi feature. Archiving design material would not remove runtime complexity. |
| p2, Chord, Durable, Env | Already removed from tracked workspaces/source in this snapshot. | Do not count ignored local leftovers or old design references as current shipped features or new removal opportunities. |

Evidence: [root build/workspaces](../package.json), [coding-agent dependencies](../packages/coding-agent/package.json), [AI dependencies](../packages/ai/package.json), [agent dependencies](../packages/agent/package.json), [AI telemetry implementation](../packages/ai/src/telemetry.ts), [evals](../packages/evals/README.md), [current removal entry](../packages/coding-agent/CHANGELOG.md#unreleased). Tracked p3/removal status was checked with `git ls-files`.

## Important findings

1. **The top-level and coding-agent READMEs understate the fork.** They still say Pi skips subagents, while the native roles are implemented and in the default tool set. Do not use that sentence as the feature inventory. [Root README](../README.md), [package README](../packages/coding-agent/README.md), [defaults](../packages/coding-agent/src/core/settings-manager.ts#L85).
2. **Default-on is not the same as core.** The visual critic, Mermaid rendering, provider attribution, and idle cache warming are defaults with very different purposes. Conversely, a local-model or MCP workflow can make an otherwise optional integration essential.
3. **Most advanced machinery is useful, not automatically bloat.** MCP, codemode, subagents, routing, SDK/RPC and extension APIs have distinct jobs. Their costs and overlap need measurement before a removal decision.
4. **Safety claims need strict boundaries.** Project trust gates most project settings/resources, not arbitrary filesystem/process/network actions. Context files and the initial project `sessionDir` lookup are exceptions to that gate. Vetter read-only behavior is an instruction, not a sandbox. Codemode's VM limits do not isolate the tools it invokes.
5. **The approved novelty cleanup removed two commands and five examples, not the underlying extension/UI capabilities.** The shared Pi-logo animation and Space Invaders example remain outside that scope. Treat runtime features, examples, and documentation as different cleanup targets with different possible savings.
6. **Telemetry has three different meanings here:** provider attribution, optional library tracing/metrics, and analytics configuration. They should not be ranked or removed as one feature.

## Recommended priority order

1. Protect P0 reliability, installation, state, controls, and the extension foundation.
2. Keep P1 coding/review/recovery workflows first-class. For this fork, scout and vetting deserve that status rather than being dismissed as generic multi-agent complexity.
3. Keep P2 workflows explicit and configurable. Preserve their higher-priority consumers, notably restricted codemode batching in the default scout. Promote visual review for visual/3D projects, Rust lookup for Rust projects, MCP for service-heavy work, and SDK/RPC for embedded consumers.
4. The first approved novelty cleanup is reflected in P4 above. Before further simplification, review the remaining novelty and P3 service-specific sharing/reporting and presentation options. Confirm actual usage and dependencies and obtain authorization before additional removals.
5. Measure P2/P3 startup work, dependency/bundle footprint, provider cost, and maintenance burden before promising savings. No such measurement was performed here.

**Bottom line:** the most defensible distinction is a protected coding/reliability core, a valuable productivity layer, configurable specialist integrations, and a relatively small set of true novelty features—not “everything beyond read/bash/edit/write is superfluous.”
