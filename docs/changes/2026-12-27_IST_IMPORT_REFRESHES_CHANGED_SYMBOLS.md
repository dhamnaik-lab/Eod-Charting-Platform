# A manual import refreshes only the symbols it changed — 27 December 2026 IST

On the branch `claude/linked-crosshair-leaves`, together with the [linked crosshair](2026-12-27_IST_LINKED_CROSSHAIR_LEAVES.md). Not merged, not built and not tested in the application when this was written.

## Why

The import window stayed busy for about 75 seconds after an import of one row that was stored in 94 ms, and as long after its undo ([test results](2026-12-27_IST_MULTI_CHART_APP_TEST_RESULTS.md)). After the prices were saved, the whole adjusted store was checked, about 28,500 instruments, while the window waited. A Sync with nothing to write takes 70 to 77 seconds on the owner's database. The daily update stopped waiting for this on 23 December 2026 ([record](2026-12-23_IST_ADJUSTED_BACKGROUND_REFRESH.md)); Manual Import and its undo still did.

## What changed

- **After an import, and after its undo,** only the adjusted files of the instruments whose prices changed are refreshed. This is the refresh that a changed quotation and an approved corporate action already use.
- **When the changed instruments are not known,** the whole store is checked, as before.
- The reviewed NIFTY history import uses the same step.

Files: `src-tauri-shell/src/imports.rs`, `manual_import_recovery.rs`, `nifty_history.rs` and `database/adjusted_eod.rs`.

## Not changed

How prices are saved, the import history, the undo and its conflicts, the raw `.eod` files, the daily update and Sync. Deleting quotations by date still checks the whole store.

## Risks to watch

- **Other out-of-date adjusted files** are no longer repaired by an import of another symbol. They are not used while they are out of date, and the daily update and Sync repair them.
- **An import of thousands of symbols** still keeps the window busy, because each of their adjusted files is written again.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on the four Rust files | PASS |
| Rust tests | Run by the checks of the pull request; not run on the owner's PC |
| In the application | Not run; needs a rebuild |

New test: `a_manual_import_and_its_undo_refresh_only_the_changed_adjusted_files` in `imports.rs`. It covers the import, the undo and the check of the whole store when the instruments are not known.

Backup, in the worktree `new-session-f4aa29`: `backups/pre_opencode_changes_20261227_031146_import-refresh-changed-symbols`.

## To check in the application after a rebuild

1. Import a CSV with one newer day for one symbol: the window is ready again soon, and the chart shows the new day with Adj on and off.
2. Undo the import: the window is ready again soon, and the chart is as before.
3. After both, the adjusted file of the symbol is the same as before the import.
