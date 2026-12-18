# IEOD-01 phase I1: the intraday file formats as Rust codecs (18 December 2026 IST)

## Status

**Merged on `main @ f2f4123` (PR #273, 18 December 2026 IST).** All nine GitHub checks passed on the pull request. Built on branch `feat/intraday-i1-file-formats` (cut from `main @ d390726`, which holds the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md), PR #272). Owner-approved ("Start phase I1"), 18 December 2026 IST. His word covers phase I1 only; phases I2-I8 each wait for his word. Starting I1 takes the design's decisions D1-D11 as they stand.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## What this phase adds

One new Rust file, [intraday_format.rs](../../src-tauri-shell/src/database/intraday_format.rs), registered in [database.rs](../../src-tauri-shell/src/database.rs) with one line (`pub mod intraday_format;`). It is the byte layout of section 4 of the design and nothing more:

- **Tick partition (`TKT1`):** 128-byte header, then 32-byte trade records. One file holds one symbol's ticks for one UTC day.
- **1-minute bar partition (`IBR1`):** the same 128-byte header, then 64-byte bar records. One file holds one symbol's bars for one UTC calendar month.
- **CRC-32** (the zip and PNG checksum) over all record bytes, as a small function in the file. No dependency is added.
- **Write side:** `encode_tick_partition` and `encode_bar_partition` take a validated description of the partition and its records and return the file's bytes.
- **Read side:** `decode_intraday_header`, `decode_tick_partition` and `decode_bar_partition` return the data only when every check passes, and otherwise an error that names the first problem.
- **Partition ranges:** `tick_partition_bounds_us` and `bar_partition_bounds_us` give the UTC day and the UTC calendar month that hold a time.

**No app behaviour changes.** Nothing calls the new module yet. It opens no file, builds no path, takes no lock and touches no database table; those arrive with the import phases (I3, I4). The daily format `EOD1` and [binary_eod.rs](../../src-tauri-shell/src/database/binary_eod.rs) are not edited. No market is named outside test data: the files store UTC times and no trading hours, calendar or time zone.

## Rules the codec enforces

The design fixes the byte layout. To refuse damaged files, the codec also enforces these rules, on writing and on reading alike:

1. Magic, version 1, record size (32 or 64), bar length (0 for ticks, 60 for bars) and record kind 1 (trade) must match the store. Reserved header bytes must be zero.
2. Symbol and exchange are not empty, are valid UTF-8 without control characters, fit their 32 and 16 bytes, and are followed only by zero bytes. File-name safety is checked when paths are built, in phase I3.
3. Price scale and size scale are 1 to 1,000,000,000, the bound `EOD1` uses.
4. The partition range is exactly one UTC day (ticks) or one UTC calendar month (bars).
5. A partition holds at least one record, and the file length is exactly the header plus the record count times the record size. A cut-off file, or one with bytes after the last record, is refused.
6. The CRC-32 stored in the header matches the record bytes.
7. Ticks lie inside the partition, are sorted by time, and carry sequence 0 for the first record at a time, then 1, 2 and so on. The price is above zero. Side is 0, 1 or 2 and every other flag bit is zero.
8. Bars lie inside the partition, start on whole minutes, and are in strictly rising order, one per minute at most. A missing minute stays missing: no bar is invented. Prices are above zero, the high and low hold the open and close, and a bar is either built from ticks (trade count 1 or more) or imported (trade count 0, no spike-filter flag). Flag bit 2 stays zero.

**For the owner to know:** as the design said at the time, the CRC-32 covered the records, not the header. A damaged header was caught by the checks in rules 1 to 5 where they apply; a changed price scale that is still a valid scale was not caught. **Settled on 18 December 2026:** the owner chose to cover the header too. Phase I3 stores a CRC-32 of header bytes 0..100 in bytes 100..104 and refuses a file whose header does not match it; see the [phase I3 record](2026-12-18_IEOD_I3_TICK_CSV_IMPORT.md). The description of the header in this record is the form phase I1 merged.

## Tests

17 unit tests in the same file:

- CRC-32 against its published check values.
- Golden bytes, written out as literal arrays and cross-checked with an independent calculation: every field of the tick record, the bar record, the tick header and the bar header.
- Round trips for both stores; the same input gives identical bytes; names that fill their whole field; names outside ASCII.
- Partition ranges: an ordinary day, the last microsecond of a day, a leap-year February, December into January, times before 1970, and times outside the supported range.
- One refusal for each rule above, including: a file cut inside the header, at the header's end, inside a record and at a record boundary; extra bytes and an extra record after the last record; each header field changed; a changed record byte; records that break a rule while the CRC-32 matches; a tick file read as a bar file and the reverse; an `EOD1` file.

## Checks (agent, cloud copy)

- `rustfmt --edition 2021 --check src-tauri-shell/src/database/intraday_format.rs src-tauri-shell/src/database.rs`: PASS
- The module's 17 unit tests, compiled alone with `rustc --edition 2021 --test` and warnings as errors (rustc 1.97.0): PASS (17 passed, 0 failed)
- `clippy-driver` on the same stand-alone build with `clippy::all`: PASS (no warning)
- `npm test`: PASS (367 files passed, 1 skipped; 2,784 tests passed, 1 skipped)
- `git diff --check`: PASS
- `cargo check` and `cargo test` inside the app crate: **not run in the cloud copy**, which lacks the system libraries the Tauri shell needs to compile. The module uses the standard library only, so it was compiled and tested alone. GitHub's "Rust Compile and Test CI" and "Rust Rustfmt CI" workflows compile and test it inside the crate on Linux and Windows for this pull request.
- GitHub on PR #273: PASS. The Linux job ran the 17 tests inside the app crate (full suite: 1,623 passed, 0 failed) and the Windows x64 job ran the full suite too. The macOS and ARM jobs compile the crate and its tests and run one group of scanner tests only.
- On-screen check on Windows: none applies; the app does not change.

## Owner steps

1. Review and merge the pull request once GitHub's checks pass. **Done:** merged as `f2f4123`.
2. Pull `main`. A rebuild of the portable build is not needed for this phase alone, because the app does not change.
3. Say when to start phase I2 (intraday settings and the time frame model as pure functions). **Done:** he said "Start phase I2"; see the [phase I2 record](2026-12-18_IEOD_I2_INTRADAY_SETTINGS_TIME_FRAMES.md).
