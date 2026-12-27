# Deleting quotations by date refreshes only the symbols that lost one — 27 December 2026 IST

On the branch `claude/help-tabs-and-links`, together with the [help texts](2026-12-27_IST_HELP_TABS_AND_LINKS.md). Not merged, not built and not tested in the application when this was written.

## Why

Deleting quotations by date in the Quote Editor ended with a check of the whole adjusted store, about 28,500 instruments and 70 to 77 seconds, while the window waited. A manual import did the same until the [change of the same day](2026-12-27_IST_IMPORT_REFRESHES_CHANGED_SYMBOLS.md).

## What changed

- The delete now reports which instruments lost a quotation, from the price files and from the price table.
- Only the adjusted files of those instruments are refreshed, with the step that a manual import uses. When they are not known, the whole store is checked, as before.
- An instrument that has no quotation left loses its adjusted file, as before.

Files: `src-tauri-shell/src/database.rs`, `database/quotes.rs`, `database/quotes/bulk_recovery.rs` and `database/adjusted_eod.rs`. `imports.rs` only follows a new function name.

## What it saves

The check of the instruments that did not change. It helps most when few symbols have a quotation on the date.

**A whole trading day still takes minutes.** The adjusted file of each symbol that lost a quotation must be written again. After the daily update of 25 December 2026 that took 356 seconds for 8,934 files. Moving this work to the background, as the daily update does, would free the window at once, but downloads and imports would be refused until it ends. The owner has not decided on that.

## Not changed

What is deleted, the recovery of an interrupted delete, the raw `.eod` files, the deletion of one symbol's quotations, the daily update and Sync.

## Checks

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on the five Rust files | PASS |
| Rust tests | Not run yet; the checks of a pull request run them |
| In the application | Not run; needs a rebuild |

New test: `deleting_a_date_refreshes_only_the_instruments_that_lost_a_quote` in `adjusted_eod.rs`. The test of a delete on all exchanges in `bulk_recovery.rs` also checks the reported instruments.

Backup, in the worktree `new-session-f4aa29`: `backups/pre_opencode_changes_20261227_125253_delete-refresh-changed-symbols`.

## To check in the application after a rebuild

A delete by date has no undo. Test it on a database where the quotations can be lost, or on a date that a manual import has just added.
