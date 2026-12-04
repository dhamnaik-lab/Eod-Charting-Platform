# Wave 7c: workspace autosave bound to its database (4 December 2026, IST)

Branch `fix/wave7c-autosave-database-binding-20261205` from `main` `3747ffa` (Wave 7b merged as PR #172). Finding: AUD-E-02 (Medium, Low confidence).

## Problem

A workspace autosave (260 ms debounce) or a queued retry could fire after the backend switched databases but before the renderer restored the new database's layout. The write carried no database name, so the old database's tabs, drawings and indicators were written over the new database's saved layout.

## Changes

- Backend `set_setting` (`src-tauri-shell/src/database/settings.rs`): the input gains an optional `expectedDatabasePath`. For the workspace key `workspace.chartLayout.v1` it is required (`WORKSPACE_DATABASE_REQUIRED`). When it is given, the active folder is resolved once, its use permit is held, the canonical paths are compared (`WORKSPACE_DATABASE_CHANGED` on mismatch or a missing folder), and the write goes to that same folder. Other keys without a path are unchanged; the price-storage-mode path keeps its writer lock.
- Renderer: `writeWorkspaceLayoutSetting(value, expectedDatabasePath)`. `chartStore` records the database path each time a workspace is restored (`setAutosaveSignature`) and sends that path, not the current one, with every autosave and manual save. A refused write during a switch is not shown as an autosave error; the next restore resets the queue.

Unchanged: save format, debounce, retry back-off, `src/platform/*` call path, the 7a backup key (no path needed), Saved Layouts (separate command).

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on `database.rs` and `database/settings.rs` | PASS (after applying its one-line diff) |
| Shared Cargo `test -- er4b_settings_tests` | PASS, 3 passed, 0 failed, 1,583 filtered; 0 compiler warnings |
| `npm.cmd run typecheck:renderer` | PASS |
| Focused Vitest (`src/features/workspace`, `src/platform`, `src/store`, status-bar autosave error) | PASS, 13 files, 82 tests, 1 skipped |
| `npx.cmd vitest run --dir src` (full) | PASS, 300 files passed, 1 skipped; 2,302 tests passed, 1 skipped; no `tmp/` paths |

New tests: `wave7c_workspace_write_must_name_the_active_database` (Rust); `workspaceServiceDatabaseBinding.test.ts`. `chartDataIntegrity.test.ts` updated for the new argument.

Gaps: the full Rust suite was not run locally (CI runs it); desktop check of a database switch right after a chart change is still to do. Logs: `tmp/fixtures/wave7a/cargo-7c.log`, `tmp/fixtures/wave7a/vitest-full-7c.log`.

Backup: `backups/pre_opencode_changes_20261204_170948_wave7c-autosave-db-binding` (5 verified files plus a Git `HEAD` copy of `chartDataIntegrity.test.ts`).

## Acceptance (4 December 2026, 17:35 IST, rebuild of `ca4b9b1`, EXE SHA-256 `95835B1C...B81D1A`)

| Check | Result |
|---|---|
| Owner desktop check: chart change, then an immediate database switch | PASS (owner: "checked no issues") |
| Read-only layout check afterwards | PASS: `New Database` keeps its own 2 tabs (NIFTY, RCOM); `EOD DATABASE` keeps its own 9 tabs (SENSEX, NIFTY, BANKNIFTY, SBIN, ...) |
| PR #173 CI | PASS, 9/9 checks (including full Cargo tests and Rustfmt) |