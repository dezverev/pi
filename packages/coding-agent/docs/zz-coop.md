# Delegate work to other ZZPi sessions

Use `/zz-coop` in the interactive terminal to link **one controller** (the host) to up to **16 workers**. The workers are already-open ZZPi sessions, not subprocesses launched by the controller. Each keeps its own working directory, conversation, project instructions, model, and tools. Only the controller assigns jobs. Nothing listens or connects until you explicitly host or join.

## Two repositories on one computer

1. Open ZZPi in `frontend/` and run `/zz-coop host 127.0.0.1`. Hosting requires `openssl` on `PATH`.
2. Open ZZPi in `backend/` and run the join command printed by the controller, replacing the description. For example: `/zz-coop join 127.0.0.1:40859 backend API and database migrations`.
3. In the controller, run `/zz-coop members`, then `/zz-coop delegate <member> Check the response fields of GET /orders`. Use the worker's assigned name or ID, not its description. Sessions on the same machine get distinct names.

Or ask the controller in plain language: “Have the backend worker check the response fields of GET /orders, then compare them with the frontend types here.” While hosting, the `zz_coop` tool can list members, delegate a job by member ID, list jobs, get results, cancel queued work, and read or publish reports. Include `zz_coop` if you use an explicit tool allowlist.

**Joining gives the host permission to run tasks unattended with the worker's existing tools**, including shell and file access if enabled. This is not a sandbox. A worker waits for local work and queued input, then runs one visible job at a time. The controller receives the final text, not the full transcript or raw tool calls. This text can still contain information from the worker's workspace or conversation. Choose trusted sessions and avoid sharing secrets.

Workers poll every four seconds. For running jobs, `zz_coop` actions `jobs` and `get` return a `progress` snapshot. For example, `phase: "tool"`, `toolCalls: 3`, `activeTools: 1`, and `lastTool: "read"` mean the session reported three tool starts, one call has not yet reported an end, and `read` started most recently. The other phases are `waiting` (claimed but not yet admitted) and `model` (in the delegated turn with no outstanding tool calls). `turns` counts assistant messages started. Tool names are limited to short identifiers; progress contains no message text, arguments, or tool output.

Compare the job's `updatedAt` with `progress.lastActivityAt` (both in milliseconds since the Unix epoch). Each progress poll refreshes `updatedAt`, but `lastActivityAt` only advances when the host sees new session events, including streaming updates. If `events` stays flat while `updatedAt` advances, the worker is connected but has reported no new activity. Progress disappears when the job ends.

The controller checks for unhandled replies every 30 seconds and reviews them automatically when idle. Only replies to assigned jobs can trigger a review. Worker replies are private to the controller until it chooses to publish a report. Both tasks and reviews use the respective sessions' models and can incur normal provider costs.

## Across machines

On a trusted private network, use `/zz-coop host <local-ipv4> [port]` with the controller's reachable IPv4 address instead of `127.0.0.1`. With no address, `/zz-coop host` uses the single private IPv4 interface or asks you to specify one. Without a port it tries 40859–40868; port `0` asks the OS for an available port. Use the printed address and port on each worker. Only the controller listens.

**Do not expose this service to the public internet.** Anyone who can reach it can join, advertise capabilities and read shared reports. The worker pins the HTTPS certificate it sees on first contact; that first contact does not authenticate the controller. The dashboard has a separate password. Verify its certificate fingerprint against the controller's output before signing in.

## Commands

| Session | `/zz-coop` subcommand | Effect |
|---|---|---|
| Either | `status`, `jobs`, `report` | Show connection state, jobs visible to this session, or the shared report. |
| Either | `overlay` | Toggle the live status pane. |
| Either | `stop` | Shut down the host or leave as a worker. |
| Controller | `members` | List worker names, IDs, online state and descriptions. |
| Controller | `delegate <member> <prompt>` | Queue a job for an online worker. |
| Controller | `result <job-id>` | Read status and final reply without waiting for automatic review. |
| Controller | `cancel <job-id>` | Cancel a queued job. Running jobs are controlled locally on the worker. |
| Controller | `publish <text>` | Add a finding to the shared report. |
| Controller | `dashboard` | Show the read-only dashboard URL, login and certificate fingerprint. The dashboard includes prompts and results. |
| Worker | `cancel [job-id]` | Abort the current delegated job without leaving. |

Membership and the host queue are in memory. Stopping, switching sessions, reloading, or quitting ends that session's role. Stopping the controller does not remotely abort already-running work; use `cancel` or `stop` on that worker. After a host restart, stop and rejoin workers using the new address. A host retains up to 128 jobs and the latest 64 report entries. Prompts are limited to 8,000 characters and returned text to 16,000. Worker jobs time out after one hour.

`builtin:zz-coop` is [loaded by default](settings.md#resources). An installed extension registering the same `/zz-coop` command or `zz_coop` tool replaces the bundled implementation. Disable that copy to use the built-in version.
