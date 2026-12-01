# How to not be a retard by dropping working functionality

## The failure

Taking the easiest implementation path is not permission to narrow the task. In the zzpi port, the subagents still returned reports, but the port dropped the existing call and result renderers, live progress, expandable tool history, and token usage. The old implementation already showed how those features worked. A test that only checked the returned report let an incomplete port look done.

## Research before choosing an approach

Read the working implementation and the code that uses it. Trace what the user does, what happens automatically, what state is saved, what information is shown, and what happens on errors or cancellation. Check settings, hooks, commands, and tests against actual behavior. If another repository provides a working reference, inspect it instead of guessing from its README or copying only the easiest parts.

Choose the simplest approach that preserves the requested behavior and existing functionality outside the requested change. Adapt the implementation to the new host; do not cut features to fit the first design you try. If there is a genuine conflict, show what works today, what would change, and why. Get explicit approval before dropping or deferring anything. Silence and passing tests are not approval.

## Verify the whole requested behavior

Exercise the same user workflow before and after the change. Check entry points, automatic behavior, settings and persistence, user-visible feedback, and relevant failure paths. Verify the feature through the path people actually use, not just through a helper or an API result. If a behavior was not verified, say so rather than treating the job as complete.
