---
name: release
description: Prepare, publish, verify, and recover pi releases. Use for release preparation, local release smoke tests, publishing, and failed release CI or announcements.
---

# Releasing zzpi

Run repository commands from the repo root (two directories above this skill), unless instructed otherwise.

**Lockstep versioning**: published packages share one version. Releases update their dependents' pins without bumping the versions of apps and example fixtures. `patch` = fixes + additions, `minor` = breaking changes. No major releases.

1. **Update CHANGELOGs**: read and run the `/cl` prompt (`.pi/prompts/cl.md`) yourself on the latest commit on `main`. Audit and update each package's `[Unreleased]` section before releasing.

2. **Local smoke test**: build an unpublished release and smoke test from outside the repo (so it can't resolve workspace files):
   ```bash
   npm run release:local -- --out /tmp/zzpi-local-release --force
   cd /tmp

   # Smoke-test the packed Node install and the Bun standalone binary.
   for bin in /tmp/zzpi-local-release/{node,bun}/zzpi; do
     "$bin" --help
     "$bin" --version
     "$bin" --list-models
     "$bin" -p "Say exactly: ok"
   done
   ```
   Run each `zzpi` in tmux, submit a prompt with the intended default provider, and wait for the reply. Failures are release blockers unless the user explicitly accepts the risk.

   Load and follow [interactive-testing.md](interactive-testing.md) for the tmux workflow. Start each release binary from `/tmp`, not the repo root.

3. **Run the release script**: use an isolated clone and set `origin`'s push URL to a temporary bare repository. The script commits, tags, and pushes without pausing for review.
   ```bash
   PI_ALLOW_LOCKFILE_CHANGE=1 npm_config_min_release_age=0 npm run release:patch    # fixes + additions
   PI_ALLOW_LOCKFILE_CHANGE=1 npm_config_min_release_age=0 npm run release:minor    # breaking changes
   ```
   If the test suite already passed in `npm run release:local` and only fails from machine load, `PI_RELEASE_SKIP_TESTS=1` skips `./test.sh` in the release script; checks and the packed install check still run. Use it only with the user's approval.

   Use `npm_config_min_release_age=0` only for the release command. The repo's normal npm age gate can otherwise block the release lockfile refresh when the current workspace package version was published recently. Review any lockfile or install lock diffs the release creates before push.

   The fork builds with its committed model catalog pins. The script bumps package versions, updates changelogs, regenerates release artifacts, and runs checks, tests, and the packed install check. It makes `Release vX.Y.Z`, tags it, adds fresh `[Unreleased]` sections in a second commit, and pushes both refs to the review remote. Review the release diff and verify the actual fork tag is still unused. Then push the reviewed `main` and `vX.Y.Z` explicitly to `dezverev/pi` without force.

4. **Publish and verify**: the tag starts `.github/workflows/build-binaries.yml`. On this fork it publishes a GitHub Release with binary archives and `SHA256SUMS`, not an npm release or a `pi.dev` announcement. Wait for the workflow to pass. If installing locally, verify the platform archive against the published checksum and verify that the installed `zzpi` reports the new version.

5. **Check Nix**: `.github/workflows/nix.yml` builds the tagged flake on Linux and macOS and advances the fork's `stable` branch after both builds pass. If the builds fail, `stable` stays on the previous release.

6. **If CI publication fails**: inspect the failed job and rerun the failed job or workflow after addressing the cause. Do not move a published tag or rerun the release script for that version.
