# How to not be a retard by rewriting working plugins

## What went wrong

The zzpi port made `readsubagent`, `vettingagents`, and `visual-critic` built-in tools, then retired the legacy copies in `zzRS3D-mech`. The checks proved the tools were registered and callable. They did not prove that the parent was told when to call them, or that the old commands and model selection still worked.

In the first live session examined after the migration, all three tools were exposed through 49 assistant messages and none was called. The parent explored the repository itself. We had shortened the original routing guidance. The owner clarified that the restriction on delegating diagnosis must not also block initial source orientation when the larger task is a bug fix. Having a tool in the request is not the same as preserving the workflow that uses it.

## Rule

When moving a working plugin into the harness, the working source and a real run are the specification. Read the implementation, runtime hooks, settings, commands, and the project's operating rules before writing the replacement. For these tools, start with `zzHostWebsite/clients/pi-plugs/extensions/`, the project's `AGENTS.md`, and `zzRS3D/AGENTICMETHOD.md`. Check the project's own custom plugins as well as the shared catalog.

Preserve when the parent calls each tool, what it passes, what the child may do, what the parent must verify itself, and how the user controls it. Do not condense a required step into a suggestion, silently drop a command, or replace a working convention with a new one just because the native implementation can. If the host genuinely requires a behavior change, explain the difference and get the owner's decision before changing it.

## Verify the workflow, not just registration

- Check the instructions the model actually receives on the first relevant turn. For unfamiliar code, the scout maps files, symbols, and line ranges before broad parent reads. The parent then reads exact evidence and owns diagnosis, judgment, and edits. Do not hand diagnostic artifacts to the scout.
- Preserve the conditions for independent vetting and visual review. Vet consequential work before relying on it. Run the required blind visual review on captures and references before declaring a visual change verified. Do not turn either into a compulsory stage for unrelated work.
- Exercise the old entry points, including the searchable per-role model selector and persisted settings. A model picker test does not test routing, and a test that scripts the model's tool call does not prove a live model will choose it.
- Do not remove the legacy copies until the replacement has been exercised in the project for the workflows it replaces. Keep a verified rollback copy.
