# Run Pi safely

Treat model-generated commands and code as untrusted. Pi can read, change, and execute files with the permissions of the account that started it, and it does not ask for approval before every tool call. Extensions, package installers, language servers, and other child processes run with those same permissions unless an operating-system or virtualization boundary restricts them.

Files, comments, instructions, command output, and model responses can steer the model through prompt injection. Project trust controls which project resources load at startup, but it does not make that content or the resulting actions safe.

Safety comes from limiting the files, credentials, processes, and network services Pi can access and affect if a generated action is wrong or hostile. Watching the transcript, using project trust, and reviewing changes do not create a security boundary.

## Choose how to run Pi

Different ways of running Pi place different limits on what generated commands can access:

| How Pi runs | What remains protected |
|---|---|
| Directly, with the permissions of its operating-system user | Anything that user cannot access. A dedicated user account can narrow those permissions, but Pi still shares the operating system and network with other users. |
| Entirely inside a container, virtual machine, or sandbox | Host files and processes that you do not expose to the environment. Credentials and network services remain accessible if you make them available inside it. This is usually the strongest practical option. |
| Outside the isolated environment, with only its built-in tools running inside | Host resources are protected from actions performed through those tools. Pi itself and other extensions remain outside the boundary, so this is a narrower form of isolation. |

The working folder controls resource discovery and the default location for tools, but it does not prevent commands from accessing other paths available to the Pi process.

Whichever option you choose, only provide the files and services required for the task. Keep credentials outside the environment where possible, or use narrowly scoped, short-lived credentials. Restrict network access when commands do not need it.

For setup instructions and the limitations of each isolation method, see [Run Pi in an isolated environment](containerization.md).

<a id="project-trust"></a>

## Understand project trust

Project trust controls whether Pi loads most settings and resources supplied by a working folder. It prevents a folder from silently loading executable extensions before you approve it.

Project trust is not a complete startup boundary. Pi reads the project `sessionDir` setting while selecting or creating a session, before it resolves project trust. Declining trust prevents the remaining project settings and protected resources from loading, but it cannot undo that initial session-directory lookup.

Project trust does not limit what tool calls can access or affect. After Pi starts, enabled tools still use the operating-system permissions of the Pi process. Instructions and other content in the folder can also influence the model.

### Resources protected by project trust

Pi requires a project-trust decision when it finds any of these resources from the current working directory:

- `.pi/settings.json`
- `.pi/mcp.json`
- `.pi/extensions`, `.pi/skills`, `.pi/prompts`, or `.pi/themes`
- `.pi/SYSTEM.md` or `.pi/APPEND_SYSTEM.md`

A bare `.pi` directory does not require project trust.

Granting project trust allows Pi to load:

- project settings
- project MCP servers from `.pi/mcp.json`
- extensions, skills, prompt templates, themes, and system-prompt files under `.pi`
- missing packages configured through project settings
- project-local and project-package extensions

Declining project trust skips those protected resources, except for the initial `sessionDir` lookup described above.

Context files such as `AGENTS.override.md` and `AGENTS.md` load regardless of project trust unless you disable context loading. Treat instructions in a folder as untrusted input even when you decline project trust.

### How Pi chooses a trust decision

A command-line `--approve` or `--no-approve` override applies first. When protected resources exist and there is no command-line override:

1. User-level and command-line extensions can handle the `project_trust` event. The first extension that returns yes or no owns the decision.
2. If no extension decides, Pi looks for a saved decision for the current directory or one of its parents. The closest decision applies.
3. If no saved decision applies, Pi follows the global `defaultProjectTrust` setting, whose default is `"ask"`.

Saved decisions use canonical directory paths and live in:

```text
~/.pi/agent/trust.json
```

Use `/trust` to save a decision for future Pi processes.

### Custom agent discovery

In managed mode, `subagentTasks.customAgents: "global-and-project"` in the agent directory's `settings.json` opts into project definitions under `.zzpi/agents/`. The CLI and RPC reuse existing trust without another prompt. A saved approval must cover both the nearest Git checkout root and the current directory. Outside Git, the current directory is the root. For example, trusting only `repo/src` does not authorize `repo/.zzpi/agents/`.

A saved denial or `--no-approve` blocks project discovery. With no saved decision, `--approve`, a session-only user approval, or the global `defaultProjectTrust: "always"` can authorize the current directory, not a higher checkout root. The absence of `.pi` resources is not an approval. Automatic or extension-only approvals don't unlock new catalogs in the process that records them. Removing trust withdraws project entries; restoring them requires a successful reload or restart.

The default scope is `"off"`. The `"global"` scope reads only `<agent-dir>/custom-agents/`. Neither scope reads project definitions. SDK hosts must authorize the canonical project root explicitly.

Review [custom role tools](subagents.md#choose-tools-for-a-custom-role) before enabling either catalog. Roles can read and change files outside the checkout and run commands with your permissions. `commands` checks only the role's direct shell requests, not what an allowed script or delegated specialist does. For example, a role with `edit` could change a script before running it. Project trust and command lists are not a sandbox.

A custom `command` binds a direct shortcut to one role. Check its qualified ID, model and tools in `/agents` before dispatch. Only the caller can request [selected or fork context](subagents.md#share-context-with-a-custom-role); project definitions cannot grant themselves history. The eligible text can still contain secrets. Inherited workers retain ordinary tool permissions, including shell and file access when enabled. Use explicit assignments to minimize disclosure.

[Session wrap](subagents.md#session-wrap) saves supplied notes in **both project documents**. With `subagentTasks.nativeWrap` enabled it sends notes to the selected physical model in one tool-free request. Otherwise it can send them to both configured custom roles. Review those bindings before use. Receipt-only native wraps stay local. `wrapAfterVerifiedTasks` permits file creation after verified delivery, not lesson capture or an assertion of project success. Omit credentials and private material. Exclusive creation does not protect against hostile directory replacement.

### Local lessons

[Learning](subagents.md#local-learning) requires independent permissions for observation, automatic reflection, capture and disclosure. It never edits your instructions, project configuration or code to apply a lesson. Use a private parent agent directory outside the checkout. Project files cannot opt you in. A grant is scoped to the canonical checkout identity (or working directory outside Git), not its name or branch. The nearest saved decisions must explicitly trust both root and working directory. Implicit trust, extension approval, `--approve` and `defaultProjectTrust: "always"` alone are insufficient. `--no-approve` blocks use.

After enabling capture or recall, save trust explicitly with `/trust` in a saved terminal session. `learning-trust.json` records hashed proof of explicit approvals tied to `trust.json`. Older, automatic or unverifiable decisions require re-confirmation. An ephemeral trust save cannot add approvals; it can update the fingerprint protecting existing trust decisions. `--no-session` cannot grant, capture, change or recall lessons.

Use `/settings` to choose the learning features, then `/reload`. These switches are not trust, a checkout grant, approval of a lesson or consent to disclose it. Lesson storage is **plaintext**:

- `<project-root>/.zzpi/learning/lessons.json` holds the project records, including observations, recommendations, evidence hashes and review state. The nearest Git root is shared by its subdirectories; outside Git, the working directory is the root. Reading, changing preferences and granting do not create this file. The first lesson write installs `.zzpi/learning/.gitignore` containing `*` before staging any text. Pi leaves the root ignore rules alone and refuses tracked paths in the learning directory, even if missing on disk. Ignore rules do not prevent forced adds, backups or other programs from reading the file.
- `<agent-dir>/learning/<scope>.json` holds the checkout grant, consent revision and account binding, not the records. `<scope>.seal` holds the checkout identity and SHA-256 digest of the exact project bytes. Copying, editing or rolling back project data cannot authorize advice. A different profile cannot adopt it. Pi refuses mismatched or incomplete pairs and does not migrate or overwrite older combined profile documents. Forgetting the last record leaves a sealed empty collection.
- `<agent-dir>/learning/global.json` holds only independently promoted global lessons. Promotion requires fresh project-independent wording and separate approval. Each receiving checkout still needs its own consent.

Both learning directories must be owner-only (`0700`), with single-link owner-only files (`0600`). The checkout root and `.zzpi` must belong to you and not allow group or other writes. Pi refuses unsafe links, unverifiable Git state and unsupported ownership checks. Each collection is bounded to 1 MiB, 128 lessons and 32 evidence hashes per lesson. Use `/learning forget ID` to free space; there is no automatic eviction. These checks assume an owner-controlled local filesystem. They do not defend against a process with access to your private profile.

#### Interrupted lesson writes

Stop all writers to the profile and checkout before inspecting any leftover `.write` files. The private lock is acquired first. The checkout lock remains in place while Pi replaces `lessons.json` and then the private seal. A pending checkout lock blocks project reads. Once the private lock is free, `/learning silence` and `/learning revoke` still work with damaged or missing project data.

1. Identify the original checkout and profile. If the published seal already matches the exact bytes and scope, keep it. Both content and seal absent is valid before the first publication.
2. If the project rename succeeded but the seal rename did not, use **only** the original private `<scope>.seal.<uuid>.prepared` for that interrupted write. Verify its scope and SHA-256 against the exact file bytes before renaming it to `<scope>.seal`. Never generate a seal from checkout data or restore an older grant file. If the correct generation cannot be established, leave the files untouched.
3. Only after verifying the pair and confirming no writer is active, remove the abandoned checkout and private `.write` locks, if present. Check `/learning status` and `/learning list` before continuing.

Use explicit safe notes only. Text filters cannot identify every secret or verify factual accuracy. `/learning disclose` binds sharing to a specific destination and account fingerprint. It does not authorize a different account, automatic global promotion or worker sharing. Recall adds input tokens and the provider can retain sent data under its policies. `/learning silence`, corrections and deletion affect future requests only. Local notifications and command arguments can still be visible to your terminal, RPC client and trusted in-process code.

### Project trust without an interactive prompt

Print, JSON, and RPC modes cannot show the built-in trust prompt. If no command-line override, extension, or saved decision applies:

- `defaultProjectTrust: "always"` loads protected project resources.
- `defaultProjectTrust: "ask"` or `"never"` skips them.

Use `--approve` or `--no-approve` when an automated run needs an explicit one-time decision.

## Reduce impact and improve recovery

These practices do not replace isolation, but they reduce exposure or make recovery easier:

- Give Pi access only to files and services required for the task.
- Use snapshots, backups, or version control before substantial changes.
- Review extensions and packages before loading them. Extensions execute inside the Pi process.
- Prefer narrowly scoped, short-lived credentials.
- Review diffs and generated output before applying results to another system.
- Review sessions before exporting or sharing them. They can contain prompts, tool arguments, command output, file contents, and credentials exposed during the conversation.

## Report a security issue

Follow the repository [Security Policy](https://github.com/earendil-works/pi/blob/main/SECURITY.md). Do not open a public issue for a security-sensitive report.

Expected local-agent behavior, prompt injection from untrusted content, lack of a built-in sandbox, and behavior from user-installed extensions or skills are generally outside the security boundary unless the report demonstrates a privilege-boundary bypass or access that the local user did not already have.
