# IEOD-01 phase I4: 1-minute bars, the bar CSV import and the built daily file (18 December 2026 IST)

## Status

**Merged: PR #276, `main @ 24c0887`, after all nine GitHub checks passed** (this line was corrected with phase I5; the rest of this record is as written while the pull request was open). Built on branch `feat/intraday-i4-minute-bars` (cut from `main @ 911c39e`, which holds phase I3, PR #275). Owner-approved ("Start phase I4"), 18 December 2026 IST. His word covers phase I4 only; phases I5-I8 and the import dialog each wait for his word. Decisions D1-D11 of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) stand as written.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## What this phase adds

The three parts the design gives phase I4 (sections 4.1, 7, 8.2 and 8.3), as backend code with tests:

- **Bars from ticks:** [intraday_bar_build.rs](../../src-tauri-shell/src/database/intraday_bar_build.rs) builds the 1-minute bars of one day of trades, with the spike filter of design section 7. It only computes; it reads and writes no file.
- **Bar store:** [intraday_bar_store.rs](../../src-tauri-shell/src/database/intraday_bar_store.rs) builds the paths of the month files, reads and checks them, and keeps their rows in `intraday_partition_state`.
- **Keeping bars up to date:** [intraday_bar_refresh.rs](../../src-tauri-shell/src/database/intraday_bar_refresh.rs) is the one place that decides what a month file must hold, writes it whole and records it. The tick import, the bar import and a change of the spike filter all go through it.
- **Bar CSV import:** [intraday_bar_csv.rs](../../src-tauri-shell/src/database/intraday_bar_csv.rs) reads the file, and [intraday_bar_import.rs](../../src-tauri-shell/src/database/intraday_bar_import.rs) imports it. Its tests are in [intraday_bar_import_tests.rs](../../src-tauri-shell/src/database/intraday_bar_import_tests.rs).
- **Built daily file:** [intraday_daily_build.rs](../../src-tauri-shell/src/database/intraday_daily_build.rs) builds a daily file from a symbol's 1-minute bars when the symbol has no daily file of its own.
- **Fixture:** [intraday_bars_banknifty_cut.csv](../../src-tauri-shell/src/database/fixtures/intraday_bars_banknifty_cut.csv), 19 rows cut from the owner's BANKNIFTY sample, unchanged.
- **Changes to existing code:** the tick import ([intraday_tick_import.rs](../../src-tauri-shell/src/database/intraday_tick_import.rs)) now builds the bars of the months it touched, as its last step, and its report says what was built. A lock kind `IntradayBarRefresh` is added in [price_store_operation_lock.rs](../../src-tauri-shell/src/database/price_store_operation_lock.rs). Helpers of the tick CSV reader are shared with the bar CSV reader. One test is added to [binary_eod.rs](../../src-tauri-shell/src/database/binary_eod.rs): the app's own daily-file reader opens a built daily file and reads back the same bars.

**Nothing on screen changes.** No command, dialog or menu calls either import yet, and no chart reads the bar store or the built daily file. Reading them is phase I5, and showing them is phase I6. The daily store (`eod_data/`, `eod_adjusted/`), `EOD1`, today's CSV import and every chart are untouched. No dependency is added. No market is named outside test data.

## Where the files are

```
<db>/intraday/bars_1m/<EXCHANGE>/<SYMBOL>/<YYYYMM>.ibr     one file per symbol per UTC month
<db>/intraday/daily_built/<EXCHANGE>/<SYMBOL>.eod          only for a symbol with no daily file
```

**The built daily file has its own folder.** The design left open whether it would live in `eod_data/` or in a new folder, to be settled in this phase before any write. It lives in `intraday/daily_built/`, so that no intraday code ever writes into `eod_data/` or `eod_adjusted/`. A file there can never be taken for a daily file the owner imported, a daily import can never collide with it, and deleting it loses nothing, because it is built again from the bars. The file is in the `EOD1` layout, byte for byte as the daily store writes one.

## How bars are kept up to date

One month file holds every 1-minute bar of a symbol in one UTC month, whether built from ticks or imported. For each month the code works out what the file must hold:

1. The trades of each stored day of the month are turned into bars, with the spike filter that is set.
2. Imported bars already in the file are kept, and bars of the import that is running are added.
3. **Where a minute has both, the bar built from ticks is used** (design section 8.3).
4. The new file is written whole to the staging folder, synced, and then replaces the stored file in one rename. A month with no bars has no file.

A month file is **current** when its row in `intraday_partition_state` matches the file's header, lists the same tick day files (day, record count and checksum of each) and names the same spike filter. A current month is not built again, so a tick import rebuilds only the months it touched, and a refresh with nothing changed writes nothing. A change of the spike filter makes every month with ticks stale, and the next refresh builds them again.

A cancel is honoured while reading and while preparing, and leaves the bar store byte for byte as it was. Every import and refresh holds the price-store operation lock from start to end. A month file that cannot be read is reported as damaged and is never replaced without a word.

## Rules this phase fixes

The design sets the rules of sections 7, 8.2 and 8.3. Where it left a detail open, this phase fixes it as follows.

**Bars and the spike filter**

1. **A bar** holds the trades of one whole UTC minute: open is the first trade, close the last, volume the sum of the sizes, the trade count the number of trades. Minutes without a trade have no bar. A bar built from ticks has no open interest.
2. **The filter setting** is one database setting, `intraday.spikeFilter.v1`: `off`, or a threshold in basis points from `1bp` to `10000bp`. A database without the setting uses `100bp`, which is 1%. A value that cannot be read stops the refresh with a message; it is never taken as "off".
3. **The rule** is the design's: a trade is left out of open, high, low and close when its price is more than the threshold away from the last accepted trade and one of the next five trades is back within the threshold of that last accepted trade. All of it is whole-number arithmetic.
4. **The filter works day by day.** It starts fresh on each UTC day: the first trade of a day is always accepted, and the look ahead stops at the end of the day. So the bars of a day depend on that day's trades and on nothing else, and importing one more day never changes the bars of another.
5. **A trade that is left out** still counts in the bar's volume and trade count, and the bar is flagged. A minute whose every trade was left out gets no bar.
6. **What was used is recorded.** The row of each month file holds the filter text and the list of tick day files the bars were built from.

**1-minute bar CSV import**

7. **Columns** are found by header name, without regard to case: symbol (`ticker`, `symbol`, `product_symbol`), `open`, `high`, `low`, `close`, `volume` and open interest (`openinterest`, `open_interest`, `oi`), and the time as `timestamp` or as `date` and `time`. Volume and open interest are optional. The file's offset from UTC is given by the caller and never guessed.
8. **Prices** keep 8 decimals exactly as written, and volume and open interest keep the size decimals chosen for the import, with the tick import's no-rounding rule. One symbol on one exchange name keeps one number of size decimals over ticks and bars together.
9. **Rejected rows:** a row that cannot be read, a price of zero or below, a negative volume or open interest, a high below the low, or an open or close outside the high and low. They are counted, and the first 200 are listed with line and reason.
10. **Not on a whole minute:** if any row's time is not on a whole minute, the whole file is refused and nothing is imported.
11. **Another bar size:** if no two bars of a symbol anywhere in the file are one minute apart, and every gap is a multiple of the same number of minutes, the file is taken for bars of that size and refused whole. The caller can confirm that the file really holds 1-minute bars with gaps, and then it is imported. A file with a single bar per symbol passes.
12. **The same minute twice in one file:** the later row is kept, and the report counts the earlier one.
13. **A bar at a stored minute:** equal to the stored imported bar, it is a duplicate; different, it replaces the stored bar or is skipped, as the import was told. A minute that has a bar built from ticks keeps that bar, and the report counts the row as covered by ticks.
14. **Limit:** one import holds at most 4,000,000 accepted bars. A larger file is refused with a message to import less at a time. The whole BANKNIFTY sample is 200,000 bars.
15. **Market time zone:** as in phase I3, the first import into a database sets it from the file's offset, and a later import never changes it.

**Built daily file**

16. **Only for a symbol that has bar files and no daily file of its own** in `eod_data/`. When the symbol later gets its own daily file, the built one is removed at the next refresh.
17. **The day** runs from midnight to midnight on the market time zone the database has stored, or on UTC when it has none. Sessions and other day rules of the Intraday settings (design section 5) are not applied yet; they arrive with the settings dialog, and the file is then built again.
18. **The daily bar:** open of the day's first bar, highest high, lowest low, close of the last bar, volume as the sum over the day, open interest of the day's last bar. Volume and open interest are stored in whole units, as `EOD1` requires, rounded half up from the stored decimals.
19. **Current or built again:** the row of the built file lists the bar month files it was built from (month, record count, checksum) and the day rule. When any of them changes, the file is built again; otherwise it is left alone.

**For the owner to know**

- **An imported bar is replaced for good where a tick-built bar takes its minute.** If the ticks of that day are removed later, the imported bar does not come back by itself; importing the bar file again brings it back.
- **The same holds after a filter change.** With the filter off, a minute that held only left-out trades gets a built bar, and that bar replaces an imported bar of the same minute. Switching the filter on again removes the built bar but does not bring the imported bar back.
- **Volume of a minute with no bar.** When every trade of a minute is left out by the filter, the minute has no bar, so its volume is in no bar. On the BTCUSD sample this happens in no minute at any of the thresholds tried.
- **The filter per day** gives the same counts on the BTCUSD sample as the design's figures: 13 trades left out at 1%, 21 at 0.5% and 8 at 2%.
- **Files that only show a sparse symbol.** A file in which a thinly traded symbol happens to have a bar only every 2 or 5 minutes, and no other symbol has bars one minute apart, is refused as another bar size until the import is told it is 1-minute data (rule 11).
- **Symbols with intraday data only** are not yet listed or charted. Reading the built daily file and the bars is phase I5; charts are phase I6.

## Tests

48 new tests outside the app crate and one inside it. Expected month files and daily files of the fixtures (lengths, record checksums, file checksums) were worked out apart from the code, in Python with `Decimal`, `datetime` and `zlib`, from the design's byte tables.

**Imports and refresh**, 17 tests ([intraday_bar_import_tests.rs](../../src-tauri-shell/src/database/intraday_bar_import_tests.rs)):

- The design's three checks. **Exact bars against a hand-checked fixture:** a hand-made day of trades gives the exact expected bar file and daily file. **A cut of the BANKNIFTY sample:** its 19 rows are stored as six month files with the exact expected bytes, and the daily file follows. **Rebuild after a filter change:** off, a wide threshold and back to 1% each give the expected bytes, and the last gives the first file again byte for byte.
- A second import of the same file changes nothing; a different bar at a stored minute replaces or is skipped as told; a file of another bar size, or with a time off the minute, is refused whole; rows out of order are sorted and a repeated minute keeps its later row; rejected rows are listed and the rest is stored.
- A tick import builds the bars and the daily file; a bar built from ticks is used where both exist; bars built from ticks alone go when their ticks go.
- A cancel leaves the bar store as it was, and is checked before each month is prepared; a failure made on purpose while saving leaves whole files and rows that match them; a damaged bar file is reported and never replaced.
- One symbol keeps one number of size decimals; a symbol with its own daily file gets no built one; the daily file follows the stored market time zone; the import holds the lock and keeps within its limits.

**Bar building and the filter**, 9 tests; **bar store**, 7; **built daily file**, 9; **bar CSV reader**, 6.

**Inside the app crate**, 1 test in `binary_eod.rs`: the app's daily-file reader opens a file written by the new builder, accepts its header and identity, and reads back the same daily bars. It can only run where the Tauri shell compiles, so it runs on GitHub, not in the cloud copy.

**Planted faults.** Thirty faults were put into the code one at a time, among them: the filter looking ahead one trade instead of five, a bar not flagged when a trade is left out, an imported bar winning over a tick-built bar, a stale month taken as current after a filter change, the built daily file written for a symbol that has its own, the daily volume rounded down, and a cancel not checked while preparing. Three were not caught at first; the cancel test was made stricter and a test of the daily open interest was added, and then every fault was caught by at least one test. The code was restored after each.

**The whole samples.** Both of the owner's sample files (not in the repository) were run through the same code, built outside the app. Independent Python scripts built the bars and daily bars from the CSV files alone and compared them with what the app stored.

`BANKNIFTY_Intraday.csv`, bar import with size decimals 0 and offset +05:30:

| | Result |
|---|---|
| Rows read, stored, rejected | 200,000 read, 200,000 stored, 0 rejected |
| Month files | 27 (September 2024 to November 2026), 12.8 MB in all |
| Second import | 0 stored, 200,000 duplicates, every file byte for byte the same |
| Built daily file | 538 days |
| Against Python | all 200,000 bars equal; all 538 daily bars equal |
| Time and memory here | about 0.5 seconds, about 30 MB at its peak |

`BTCUSD_2026-10.csv` (364 MB), tick import with size decimals 0 and UTC:

| | Result |
|---|---|
| Trades read and stored | 6,929,012 |
| Bars built | 37,382 in one month file of 2.4 MB |
| Trades left out at 1% | 13, in 12 flagged bars; no minute without a bar |
| Second import | 0 stored, no bar built again, every file byte for byte the same |
| Filter change | 0.5%: 21 left out; 2%: 8; off: 0; back to 1%: 13, and every file byte for byte as after the import |
| Built daily file | 26 days |
| Against Python | all 37,382 bars equal at 1% and with the filter off; left-out counts equal at 0.5%, 1% and 2%; all 26 daily bars equal |
| Time and memory here | about 7 seconds for the import with bars, about 1.2 seconds for a rebuild, about 110 MB at its peak |

## Checks (agent, cloud copy)

- `rustfmt --edition 2021 --check` on every Rust file of the repository (236 files, as GitHub's gate does): PASS
- The new and changed modules compiled outside the app crate with warnings as errors (rustc 1.97.0, the app's exact `csv` and `rusqlite` versions), together with the real modules of phases I1-I3: PASS (122 tests passed, 0 failed)
- `cargo clippy --all-targets` on the same build, warnings as errors: PASS
- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (369 files passed, 1 skipped; 2,799 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- `cargo check` and `cargo test` inside the app crate: **not run in the cloud copy**, which lacks the system libraries the Tauri shell needs to compile. Outside the crate, two small helpers of `settings.rs` and the log function were stood in for by copies, and the new test in `binary_eod.rs` could not be compiled at all. GitHub's "Rust Compile and Test CI" and "Rust Rustfmt CI" workflows compile and test everything inside the crate, on Linux and on Windows, for this pull request. Do not call them passed until GitHub shows it.
- First GitHub run on the pull request (commit `c567cb7`): eight of nine checks passed. The Windows x64 run failed one new test, `symbols_and_months_are_found_from_the_folders`: it made a folder `xch` beside `XCH` to show that a name in small letters is passed over, and on Windows the two are the same folder. The test was wrong, not the code; it now uses names that differ by more than their case. No other file changed.
- On-screen check on Windows: none applies; nothing on screen changes.

## Owner steps

1. Review and merge the pull request once GitHub's checks pass.
2. Pull `main`. A rebuild of the portable build is not needed for this phase alone, because nothing in the app calls the new code yet.
3. Say what comes next: phase I5 (reading bars for a chart and building any time frame from them), or the import dialog (file, exchange name, symbol, time zone, size decimals, preview, progress, cancel and report), which no phase of the design names. Still open before phase I6: whether "Filter weekends" should keep the hours after midnight of a Friday night session (see the [phase I2 record](2026-12-18_IEOD_I2_INTRADAY_SETTINGS_TIME_FRAMES.md)).
