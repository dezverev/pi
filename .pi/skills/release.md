---
name: release
description: Prepare, smoke-test, publish, verify and recover zzpi standalone binary releases.
---

# Releasing zzpi

Run commands at the repository root unless noted. Use Node.js 22.19+, npm, Bash, Bun 1.4.4, `jq` and `sha256sum` (or `shasum` on macOS). The versioned workspaces share one version; dependents' pins follow it. Use `patch` for fixes and additions, `minor` for breaking changes. No major releases.

1. **Review changes.** Start from up-to-date `main`, read and run [the changelog audit](../prompts/cl.md), and include the approved changelog edits in the clean release input. The release verifies both [checked-in model snapshots](../../packages/ai/catalog/README.md) locally. Do not fetch new catalog revisions as part of a release.

2. **Prepare in isolation.** Use a disposable clone on `main`. Before running the script, set `origin`'s sole push URL to the absolute path of a temporary empty local bare repository and verify it with `git remote get-url --push --all origin`. The script refuses a nonlocal destination, commits and tags locally, then pushes both refs atomically for review. Run **one** of:

   ```bash
   PI_ALLOW_LOCKFILE_CHANGE=1 npm_config_min_release_age=0 npm run release:patch
   PI_ALLOW_LOCKFILE_CHANGE=1 npm_config_min_release_age=0 npm run release:minor
   ```

   Limit the npm age exception to that command: a recently published upstream workspace version can otherwise block the lock refresh. Review the root lockfile diff before public push. The script bumps versions, syncs pins, refreshes dependencies, dates changelogs, hydrates model data, builds offline once, runs checks and `./test.sh`, and uses the build to compile the host standalone. It verifies version, help and a codemode worker round trip outside the checkout. `PI_RELEASE_SKIP_TESTS=1` skips only `./test.sh`; use only with explicit user approval after a passing suite and a load-related failure.

   For an independent host smoke **without** version changes or Git writes, use `npm ci --ignore-scripts` and `npm run release:local`. This isn't an extra release step or a substitute for checks and tests. `-- --out <parent>` selects an external directory; `--force` allows an existing parent. Every build prints its own fresh subdirectory.

3. **Test the prepared executable.** Set `bin` to the absolute `bun/zzpi` path printed by the script (`zzpi.exe` on Windows), not an installed copy. From `/tmp`, run:

   ```bash
   (cd /tmp && unset PI_PACKAGE_DIR && "$bin" --list-models && "$bin" -p "Say exactly: ok")
   ```

   Follow [interactive-testing.md](interactive-testing.md) to run the same executable in tmux from `/tmp`. Submit a prompt with the intended default provider and wait for the reply. Failures block publication unless the user explicitly accepts the risk.

4. **Review and push.** Inspect the review remote's `Release vX.Y.Z` commit and tag, and the subsequent changelog-only commit restoring `[Unreleased]`. Only that follow-up carries `[skip ci]` to avoid duplicating the tag checks. Verify the GitHub tag is unused, the release is based on current `main`, and the tag points to the tested release commit. With publication authorized, atomically push the two reviewed refs explicitly from the clone to the GitHub URL, not `origin`'s review push URL. Never force push.

   ```bash
   git push --atomic https://github.com/dezverev/pi.git refs/heads/main refs/tags/vX.Y.Z
   ```

5. **Verify publication.** The tag starts [Build Binaries](../../.github/workflows/build-binaries.yml). It runs reusable CI (including MCP conformance) and builds binaries at the same commit. All checks and the Linux, macOS and Windows smoke jobs must pass before draft staging. Wait for publication, then verify exactly six uploaded archives (x64 and ARM64 for each OS) plus `SHA256SUMS`. GitHub's automatic source links are separate. Verify the downloaded archive's checksum and installed version if installing locally.

6. **Recover safely.** Inspect the failed job. Rerun failed jobs for transient errors; if staging or publication failed and the draft was cleaned up, rerun the whole workflow. If a draft remains, inspect it before retrying; the workflow will not overwrite it. For manual recovery use the existing tag; only specify `source_ref` as the full 40-character SHA of a reviewed recovery commit with the same version. Never move a published tag, replace a public release or rerun version preparation for that version.
