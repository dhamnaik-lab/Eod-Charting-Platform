# Deleting quotations by date refreshes only the symbols that lost one — 27 December 2026 IST

In the draft pull request [#418](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/418), together with the [help texts](2026-12-27_IST_HELP_TABS_AND_LINKS.md). Tested in the application, build `20261227.130028`. Not merged: that waits for the owner's word.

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
| Rust tests, in the checks of [#418](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/418) | PASS: 2,114 passed, 0 failed, 42 ignored; the new test is among them |
| All eight checks of [#418](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/418) | PASS |
| In the application | PASS, see below |

New test: `deleting_a_date_refreshes_only_the_instruments_that_lost_a_quote` in `adjusted_eod.rs`. The test of a delete on all exchanges in `bulk_recovery.rs` also checks the reported instruments.

Backup, in the worktree `new-session-f4aa29`: `backups/pre_opencode_changes_20261227_125253_delete-refresh-changed-symbols`.

## Test in the application — 27 December 2026 IST

Portable build `20261227.130028` from `4b33db09`, on the owner's own database. A delete by date has no undo, so the test used 25 December 2026, a holiday. A read-only look before it found no quotation on that day in any of the 34,192 price files, in their index or in the price table. One made-up row for NSE:AXISBANK was imported, and then deleted in the Quote Editor with NSE and that one date.

| Check | Result |
| --- | --- |
| The editor shows one row for NSE on 2026-12-25, and says "Deleted 1 quote(s) on 2026-12-25 across NSE." | PASS |
| Time | PASS: 0.185 seconds in the log; the window was ready within about 2 seconds. Before, it waited 70 to 77 seconds |
| The raw and adjusted files of AXISBANK, NSE and BSE | PASS: the same SHA-256 as before the import |
| All other price files, 62,776 in all | PASS: none added, removed or written again; only the two NSE files of AXISBANK were written |
| The chart of AXISBANK | PASS: ends on 24 December 2026 |
| Watchlists, saved layouts, settings and profile | PASS: the same as before. Only the visible part of four charts moved, and the times of last opening changed |

**Not tested in the application:** a delete of a whole trading day, of a date range, and on all exchanges. A test in Rust covers the delete on all exchanges.

**Left behind:** one more entry in the import history of the database, 27 December 2026, 1:32 pm. It still says APPLIED, although its row is deleted.

**Found, not changed:** the Quote Editor asks for a confirmation only when the exchange is ALL. With one exchange chosen, Delete removes the date, or a range of dates, for all its symbols at once and without a question. It was so before this change.
