# Disk growth: `target` cap and `tmp` cleanup · 22 December 2026 IST

Owner-approved. No application behavior, release build setting or `Cargo.lock` changed.

## Cause

`target\debug` had reached 28.4 GB, and none of it came from portable builds, which already remove `target\release`.

- Incremental cache: 20.0 GB. Each build variation had its own folder of up to 1.8 GB (38 for the main crate since 11 December), and Cargo does not remove old ones.
- Old compiled copies of the project crates in `target\debug\deps`: 4.9 GB.

## Fix

- `src-tauri-shell/Cargo.toml`: `[profile.dev]` sets `incremental = false`. The test profile inherits it.
- `scripts/Invoke-EOD-SharedCargo.ps1`: after a successful `-Mode Run`, it runs `Invoke-EOD-CleanDebugCache.ps1 -Mode Run -Scope LocalOnly` when `target\debug` is over 12 GB. It skips this after `--no-run`, because that build exists to leave a test executable in `deps`. A cleanup problem is a warning, not a build failure. If the folder is still over the cap, a warning names the `FullDevProfile` cleanup.
- `scripts/Test-EOD-SharedCargo.ps1`: two tests added.
- `AGENTS.md` (BUILD-01): policy updated.

## Limits

- Cargo run directly, for example from a linked worktree with `--target-dir` set to the shared `target`, does not trigger the cap. The next wrapper run does.
- A branch without this change still writes incremental caches until it takes the change from `main`.
- Debug and test rebuilds after small edits are slower. The difference was not measured.

## Checks

- `Test-EOD-SharedCargo.ps1`: 18 of 18 PASS in a scratch copy with sample folders. In the main project folder, the unchanged script FAILS its third test because six November acceptance folders it expects in `tmp` are missing. They were already gone before this cleanup.
- Cap simulation with a stub Cargo and a 1 MB cap: PASS for over the cap, under the cap, `--no-run`, failed Cargo, a locked file and still over the cap. Third-party artifacts and `target\release` were kept each time.
- Cargo's unit graph, without compiling: incremental is off for all 511 debug units. The release graph also resolves.
- Not run: a real Cargo build with the new setting.

## `tmp` cleanup

Permanently deleted: 1,115 items whose newest file was from before 20 December 2026, 3.8 GB.

- 44 items directly under `tmp/fixtures/`, including `ca-trial-20261217` (trial database), `ca-01a-20261218`, `ca-01b-20261218`, `ca-01-native-20261218-build-140058` and the JOJO, BSE, CA, P4B8, ACP and Phase 4 fixtures of 11 to 18 December.
- 802 old test outputs in `tmp/fixtures/ca-a1-tests/` and `tmp/fixtures/ca-series-admission-tests/`.
- 269 loose items directly under `tmp/`.

Older documents still name these paths as evidence. Their recorded results stand, but the files are gone and replays that need them are no longer possible.

Kept: `tmp/1 Reports Do Not Delete`, everything with a file from 20 December or later, and four older `tmp/disposable/` workspaces (91.5 MB) that the lifecycle helper refused to delete.

## Recovery

Revert the commit to restore the old build behavior. The deleted `tmp` items cannot be recovered.
