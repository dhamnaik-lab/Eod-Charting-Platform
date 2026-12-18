# IEOD-01 phase I3: tick CSV import into the tick store (18 December 2026 IST)

## Status

**Merged on `main @ 911c39e` (PR #275, 18 December 2026 IST).** All nine GitHub checks passed on the pull request. Built on branch `feat/intraday-i3-tick-csv-import` (cut from `main @ a3444f1`, which holds phase I2, PR #274). Owner-approved ("Start I3, header covered"), 18 December 2026 IST. His word covers phase I3 only; phases I4-I8 each wait for his word. Decisions D1-D11 of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) stand as written.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## What this phase adds

The import of design sections 8.1 and 8.3 for tick files, as backend code with tests:

- **Reader:** [intraday_tick_csv.rs](../../src-tauri-shell/src/database/intraday_tick_csv.rs) finds the columns by header name, reads each row into a trade or a reason for rejecting it, and gives the preview of the first 100 rows without writing anything.
- **Store:** [intraday_store.rs](../../src-tauri-shell/src/database/intraday_store.rs) builds the paths of design section 4.2, reads and writes whole day files, and keeps the table `intraday_partition_state`.
- **Import:** [intraday_tick_import.rs](../../src-tauri-shell/src/database/intraday_tick_import.rs) reads the file as a stream, merges each UTC day with what is stored, saves the days and returns the import report. Its tests are in [intraday_tick_import_tests.rs](../../src-tauri-shell/src/database/intraday_tick_import_tests.rs).
- **Fixture:** [intraday_ticks_btcusd_cut.csv](../../src-tauri-shell/src/database/fixtures/intraday_ticks_btcusd_cut.csv), 85 rows cut from the owner's BTCUSD sample, unchanged. `.gitattributes` keeps its line endings as they are.
- **Header checksum:** [intraday_format.rs](../../src-tauri-shell/src/database/intraday_format.rs) now also stores a CRC-32 of the header (see below). This is the owner's decision of 18 December ("header covered").
- **Two one-line additions to existing code:** a lock kind `IntradayImport` in [price_store_operation_lock.rs](../../src-tauri-shell/src/database/price_store_operation_lock.rs), and the folder name `intraday` in the list of folders that deleting a database may remove ([database_deletion/windows.rs](../../src-tauri-shell/src/database/database_deletion/windows.rs)). Without the second, a database that holds ticks could not be deleted from the app.

**Nothing on screen changes.** No command, dialog or menu calls the import yet, so the app cannot import a tick file after this phase alone. The design names no phase for the import dialog; that is a question for the owner (see Owner steps). The daily store, `EOD1`, today's CSV import and every chart are untouched. No dependency is added: the reader uses the `csv` crate the app already has. No market is named outside test data.

## The header checksum

Until now the CRC-32 in the header covered the records only. A changed header byte that still gave a valid value, such as another valid price scale, was not caught.

| Bytes | Before | Now |
|-------|--------|-----|
| 96..100 | CRC-32 of all records | unchanged |
| 100..104 | reserved, zero | CRC-32 of header bytes 0..100 |
| 104..128 | reserved, zero | reserved, zero |

The version stays 1, because the app never wrote a file in the old form. A file without the right header checksum is refused. A new test changes each of the first 100 header bytes in turn and confirms that every one is refused.

## How an import runs

1. **Read.** The CSV is read row by row. Each accepted trade goes to the buffer of its symbol and UTC day. Past 2,000,000 buffered trades, the buffers move to files in a staging folder, so a large file is never held in memory.
2. **Prepare.** Day by day, the new trades are sorted by time, merged with the day file that is already stored, checked by reading the result back, and written whole and synced in the staging folder `<db>/intraday/import_staging/`. A day that gains no trade is not written. The tick store itself has not been touched yet.
3. **Publish.** The finished day files are moved into place one by one, and the table is brought in line with them.

A cancel is honoured during steps 1 and 2 and leaves the tick store byte for byte as it was. Once step 3 has started, the import runs to its end. The staging folder is emptied when an import starts and when it ends, so files left by a crash never reach the store.

The import holds the price-store operation lock from start to end, so it never runs beside a download, another import or the Quote Editor. It takes the lock itself; the command a later phase adds must not take it again.

## Rules this phase fixes

The design sets the rules of sections 8.1 and 8.3. Where it left a detail open, this phase fixes it as follows.

1. **Columns.** Header names are matched without regard to case or spaces around them: symbol (`product_symbol`, `symbol`, `ticker`), `price`, size (`size`, `quantity`, `volume`), time (`timestamp`, or `date` and `time`), and side (`buyer_role` or `side`). Two columns for the same field, or a file with both a timestamp and a date or time column, are refused before any row is read.
2. **Time.** `YYYY-MM-DD HH:MM:SS` with zero to six decimals of a second; a `T` between date and time is also accepted. Only real dates are accepted. The file's offset from UTC is given by the caller and never guessed.
3. **Prices** are stored with 8 decimals, exactly as written. A price with more than 8 decimals that are not zeros is rejected; nothing is rounded.
4. **Sizes** keep 0 to 9 decimals, chosen for the import, with the same no-rounding rule. One symbol on one exchange name keeps one choice: an import that asks for another is refused, and nothing is imported.
5. **Side.** `buyer_role`: `taker` is a buy and `maker` is a sell. `side`: `buy` or `sell`. An empty value is stored as unknown. Any other text rejects the row.
6. **Names.** Symbols and the exchange name are trimmed and written in capitals, as today's CSV import does, and must be usable as folder names. A symbol is at most 32 bytes and an exchange name at most 16.
7. **One symbol given.** When the caller names the symbol, every row is stored under it. If the file has a symbol column, a row whose symbol differs from the file's first is rejected, so two instruments are never mixed under one name.
8. **Rejected rows** are counted, and the first 200 are listed with their line number and reason.
9. **The same trade.** As the design says: equal time, price, size and side. A day gains a trade only when the file holds more copies of it than the store does. So a second import of the same file stores nothing, and two files that overlap give the same store as one file with all the rows.
10. **Order.** Trades are stored by time. Trades at the same microsecond keep their order: those already stored first, then new ones in file order.
11. **Market time zone.** When the database has none yet and the import accepts at least one row, the database takes the file's offset, as text like `+05:30` in the settings key `intraday.marketTimeZone.v1`, and the report says so. A later import never changes it. The override per exchange name (decision D8) arrives with the settings dialog.
12. **The table follows the files.** `intraday_partition_state` gets one row per day file: exchange, symbol, store, day, record count, first and last time, CRC-32, and the price and size scale (two columns beyond the design's list, so that the size-decimals rule can be checked without opening files). Each import corrects the row of every day it reads, so a missing or wrong row is put right. A row that is right is not rewritten.
13. **Limits.** One import may touch 20,000 symbol days. A file beyond that is refused with a message to import less at a time.
14. **A failure while saving.** Every day file that was saved is whole, every other day is as it was before, and the table matches the files. The message says how many days were saved. Importing the file again finishes the work, because of rule 9.

**For the owner to know:**

- The bad tick in the sample (143449.0) is stored as it is in the file. Leaving bad ticks out of bars is the spike filter of phase I4; the tick store keeps what was imported.
- Trades at the same microsecond: the store keeps them in the order they arrived. If one day's trades are imported from two files in the wrong order, only trades that share a microsecond can end up in another order than in the source.
- If a file is cut in two between two identical trades of the same microsecond (same price, size and side), and both parts are imported, one copy is taken as a repeat and not stored. The rule that makes a second import change nothing cannot tell the two cases apart.

## Tests

**Import**, 18 tests. The expected day files of the fixture (record counts, first and last times, both checksums, lengths) were worked out apart from the code, from the design's byte tables, with Python's `Decimal`, `datetime` and `zlib`.

- The design's three checks: the cut of the BTCUSD sample is stored as five day files with the exact expected bytes; a second import stores nothing and every file, folder and table row stays as it was; a cancel before reading, in the middle of reading and in the middle of preparing leaves no partial file and an existing store unchanged.
- Rows out of order are sorted and rows at the same time keep their file order; repeated trades in a file are kept; two overlapping files give the store of one whole import.
- The file's time zone decides the UTC day, and only the first import sets the market time zone.
- Rejected rows are counted and listed with their lines; symbols come from the file or from the one name given; size decimals stay the same for a symbol.
- A damaged day file, or one that belongs to another symbol, stops the import and nothing changes.
- A failure made on purpose while saving leaves whole files and a table that matches them, and a new import finishes the work.
- The lock is held during the import and given back after it, also after an error; an import is refused while another price operation runs.
- Progress reports; leftovers of a stopped import, including one that looks like a real trade, never reach the store; a wrong table row is put right; moving trades through staging files gives the same store as keeping them in memory; a request that cannot be stored is refused before anything is read; the merge rule on hand-made days.

**Reader**, 8 tests; **store**, 5 tests; **file format**, 18 tests (17 of phase I1 with the new header checksum, and one new).

**Planted faults.** Eleven faults were put into the code one at a time, among them: duplicates never matched, no cancel check while preparing, a table row written for an unsaved day, the staging folder not cleared at start, the market time zone overwritten by a later import, and `maker` stored as a buy. Two were not caught at first; the cancel test and the leftovers test were made stricter, and then every fault was caught by at least one test. The code was restored after each.

**The whole sample.** The owner's full `BTCUSD_2026-10.csv` (364 MB, not in the repository) was imported twice with the same code, built outside the app:

| | Result |
|---|---|
| Rows read, stored, rejected | 6,929,012 read, 6,929,012 stored, 0 rejected |
| Day files | 26, 221.7 MB in all |
| Second import | 0 stored, 6,929,012 taken as repeats, every file byte for byte the same |
| Against an independent count in Python | rows per day, sum of prices, sum of sizes, buys and sells, first and last time: all equal |
| Time and memory here | about 6 seconds an import, about 110 MB at its peak |

## Checks (agent, cloud copy)

- `rustfmt --edition 2021 --check` on every Rust file of the repository (228 files, as GitHub's gate does): PASS
- The new and changed modules compiled outside the app crate with warnings as errors (rustc 1.97.0, the app's exact `csv` and `rusqlite` versions), together with the real `storage_paths.rs`, `price_store_operation_lock.rs`, `intraday_format.rs` and `intraday_time.rs`: PASS (74 tests passed, 0 failed)
- `cargo clippy --all-targets` on the same build, warnings as errors: PASS
- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (369 files passed, 1 skipped; 2,799 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- `cargo check` and `cargo test` inside the app crate: **not run in the cloud copy**, which lacks the system libraries the Tauri shell needs to compile. Outside the crate, two small helpers of `settings.rs` and the log function were stood in for by copies. GitHub's "Rust Compile and Test CI" and "Rust Rustfmt CI" workflows compile and test everything inside the crate, on Linux and on Windows, for this pull request. **All nine checks passed before the merge.**
- On-screen check on Windows: none applies; nothing on screen changes.

## Owner steps

1. Review and merge the pull request once GitHub's checks pass. **Done:** merged as `911c39e`.
2. Pull `main`. A rebuild of the portable build is not needed for this phase alone, because nothing in the app calls the import yet.
3. Say what comes next: the import dialog (file, exchange name, symbol, time zone, size decimals, preview, progress, cancel and report), which no phase of the design names, or phase I4 (1-minute bars with the spike filter, the 1-minute bar CSV import and the built daily file). **Done:** he said "Start phase I4"; see the [phase I4 record](2026-12-18_IEOD_I4_MINUTE_BARS.md). The import dialog still waits for his word. Still open before phase I6: whether "Filter weekends" should keep the hours after midnight of a Friday night session (see the [phase I2 record](2026-12-18_IEOD_I2_INTRADAY_SETTINGS_TIME_FRAMES.md)).
