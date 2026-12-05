# Goblin Wizard

Electron app for managing an MTG collection: ManaBox CSV import/export, Scryfall price refresh, Mana Pool order sync.

- Main process: `src/main/` · Renderer: `src/renderer/` · Tests: `test/*.test.js`, run them with `npm test` (Node's built-in test runner).
- Commit subjects use conventional prefixes (`feat:`, `fix:`, `chore:` …). `tools/release-notes.js` groups the release notes by them.

## Releasing: every commit to `main` ships

Every commit pushed to `main` goes out as a new release, in the same turn, without asking again.
**Pushing a commit does not release anything.** The `Release` workflow (`.github/workflows/release.yml`) runs only when a `v*` tag is pushed.

1. Pick the semver bump: **patch** for fixes, **minor** for new features or behavior changes (pre-1.0), **major** only when the user asks.
2. `git pull --ff-only`, then `npm version <patch|minor|major> --no-git-tag-version` (updates `package.json` and `package-lock.json`).
3. `npm test`. All tests must pass.
4. Commit only those two files as `chore: vX.Y.Z`, then `git push origin main`.
5. `git tag vX.Y.Z && git push origin vX.Y.Z`. This starts the build. The tag must equal the `package.json` version, or the workflow fails on purpose.
6. Check the result with `gh run list --workflow release.yml` and `gh release view vX.Y.Z`. A good release has 7 files: two Mac `.dmg`s, the Windows `-nsis.exe`, its `.blockmap`, the `-portable.exe`, `latest.yml` and `SHA256SUMS.txt`.

**Expected noise:** the tag push and the release event both start a run, and the workflow's concurrency group cancels one on purpose. One **cancelled** run per tag is normal. Judge the release by the run that **succeeded** and by the files on the release page.

If a build failed, rebuild an existing tag with **Actions → Release → Run workflow** and the tag (e.g. `v0.3.0`) as input. Leaving the tag empty does a dry run that publishes nothing.

If any step needs the user (for example missing permissions), tell them exactly what to run or click.
