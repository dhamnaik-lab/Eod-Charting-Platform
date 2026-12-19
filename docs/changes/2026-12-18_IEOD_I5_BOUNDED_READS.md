# IEOD-01 phase I5: bounded history reads and backend aggregation (18 December 2026 IST)

## Status

**Merged: PR #278, `main @ b4a86aa`, all nine GitHub checks passed (the owner merged it on 19 December 2026 IST).** The lines below were written while the pull request was a draft. Built on branch `feat/intraday-i5-bounded-reads` (cut from `main @ e5f7497`, which holds phases I1-I4 and CA-01). Owner-approved ("Implement Intraday IEOD-01 phase I5 only", then "Build it now"), 18 December 2026 IST. His word covers phase I5 only. Phase I6 (charts), the import dialog and phases I7-I8 are not started and each waits for his word. Decisions D1-D11 of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) stand as written.

Phase I4 is merged: PR #276, `main @ 24c0887`. Its [record](2026-12-18_IEOD_I4_MINUTE_BARS.md) was written while its pull request was open; this phase corrects its status line and the tracking documents.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` stays untouched until he merges.

## What this phase adds

One read, as the design's section 9 asks: bars for one symbol, one time frame and one bounded range, built in Rust, in pages.

- **The read:** [intraday_history.rs](../../src-tauri-shell/src/database/intraday_history.rs) reads the tick store and the 1-minute bar store and builds the bars of any tick, second, minute or hour time frame with the rules of phase I2 (`intraday_time.rs`) and the spike filter of phase I4 (`intraday_bar_build.rs`). Its tests are in [intraday_history_tests.rs](../../src-tauri-shell/src/database/intraday_history_tests.rs).
- **The command:** [intraday_history_command.rs](../../src-tauri-shell/src/database/intraday_history_command.rs) adds one Tauri command, `get_intraday_history_raw`, registered in `database.rs` (three lines) and `main.rs` (one line). It reads the active database and never creates one.
- **The bridge:** `getIntradayHistory` in [tauriDesktop.ts](../../src/platform/tauriDesktop.ts), with the types in [desktop.ts](../../src/types/desktop.ts) and [platform/types.ts](../../src/platform/types.ts), and the decoder of the response in [intradayHistoryDecoder.ts](../../src/platform/intradayHistoryDecoder.ts). Tests: [intradayHistoryBridge.test.ts](../../src/platform/__tests__/intradayHistoryBridge.test.ts).
- **Fixture:** [intraday_history_expected.txt](../../src-tauri-shell/src/database/fixtures/intraday_history_expected.txt): 50 cases with 534 expected bars and one whole response in hex, worked out apart from the code.

**Nothing on screen changes.** No chart, menu or dialog calls the new command; that is phase I6. The daily history (`get_eod_data_raw`, `EODI`), the daily store, the stores and imports of phases I3 and I4, and CA-01 are untouched: no existing Rust function is changed, and the five existing files that change only gain lines. No dependency is added. No market is named outside test data: an exchange name is only a folder label.

**One command, not several.** The owner's brief says "versioned read commands". The daily history has a JSON twin of its binary command for old callers; a new read has none, so this phase adds the one binary command and its bridge method. A second command can be added without changing this one.

## The request

`getIntradayHistory(input)` sends one object. A field the contract does not name is refused.

| Field | Meaning |
|---|---|
| `version` | `1`. Any other value is refused. |
| `symbol`, `exchange` | One symbol under one exchange name, as stored. Case is not significant. |
| `timeFrame` | Text as in phase I2: `1t`, `100t`, `1s`, `30s`, `1m`, `5m`, `2h`. `60m` is read as `1h`. Day and longer time frames are refused with a pointer to the daily history. Range bars are refused: they are phase I7. |
| `fromUs`, `toUs` | The range `[from, to)` in whole UTC microseconds. |
| `limit` | The most bars wanted on this page, 1 to 4,096. |
| `before` | Left out on the first request. Afterwards the `nextBefore` of the page before, unchanged. |

## The response

Bytes, like the daily history's `EODI` response, under their own name `IBPI`:

```
offset  size  field
0       4     "IBPI"
4       2     version (1)
6       2     bytes per bar (72)
8       4     number of bars
12      4     header bytes (24)
16      4     metadata bytes
20      4     offset of the first bar
24      ...   metadata, JSON
...     72*n  bars, oldest first
```

One bar is 72 bytes, little-endian: start and end (i64 microseconds), open, high, low, close (i64), volume and open interest (u64), trade count and flags (u32). Prices and sizes are the stored whole numbers; the metadata carries the price scale and the size scale to divide by. The bridge's decoder divides them and returns numbers. Times stay whole microseconds.

The metadata, with the values of the fixture's whole response (3-minute bars of the hand-made day):

```json
{"version":1,"requestedSymbol":"ABC","requestedExchange":"XCH","timeFrame":"3m",
 "source":"minuteBars","barCount":4,"priceScale":100000000,"sizeScale":1000,
 "finestTimeFrame":"1t",
 "spikeFilter":{"setting":"100bp","barsAffected":1,"tradesLeftOut":null,"barsDropped":null},
 "recordsRead":5,"barMonthsNotCurrent":0,
 "historyPage":{"version":1,"nextBefore":null,"stoppedBy":"end"}}
```

- **`source`** is `ticks` for tick and second time frames and `minuteBars` for minute and hour time frames.
- **`finestTimeFrame`** is `1t` when the symbol has any tick file, `1m` when it has only 1-minute bar files, and `null` when it has neither. It describes the symbol, not the range.
- **`spikeFilter`** carries the database's setting and what the filter did to this page: `barsAffected` counts bars on the page with a trade left out of their prices. For tick and second time frames, `tradesLeftOut` counts those trades and `barsDropped` counts bars the page does not hold because every trade in them was left out. For minute and hour time frames these two are `null`: the 1-minute bar file holds a flag, not a count.
- **`recordsRead`** is the number of stored trades or 1-minute bars the request read.
- **`barMonthsNotCurrent`** counts months the page looked at whose 1-minute bar file is missing although the month has ticks, or was not built from today's ticks with today's spike filter. Always zero for tick and second time frames.
- **`historyPage`** says why the page ended: `end` (the range holds no older bar; `nextBefore` is `null`), `bars` (the page is full) or `records` (the request reached its record limit).

## Rules this phase fixes

The design sets the limits and the shape. Where it left a detail open, this phase fixes it as follows.

**Range and bars**

1. **A bar belongs to the range by its start.** A bar whose start is in `[from, to)` is returned, and it is always built from all of its records, also those at or after `to`. No bar is ever cut at an edge of the range, of a page or of a request.
2. **Tick bars** (`Nt`) count trades from the start of each trading day, as phase I2 fixes: the last bar of a day can hold fewer than N trades, and a bar's start and end are the times of its first and last trade.
3. **Second bars** are built from the trades; **minute and hour bars** from the stored 1-minute bars: open of the first minute, highest high, lowest low, close of the last minute, volume and trade count summed, the open interest of the last minute, and the flags of every minute joined.
4. **The spike filter on trades** runs over each whole UTC day, exactly as it does when the 1-minute bars are built, so both mark the same trades. A trade that is left out still counts in a bar's volume and trade count, and the bar is flagged. A bar whose every trade was left out is not returned, and is counted in `barsDropped`.
5. **Settings.** The read uses the day rule the database has stored: midnight to midnight on the stored market time zone, or on UTC when none is stored, with no session filter, as the built daily file of phase I4 does. The full Intraday settings arrive with phase I6; the read's inner function already takes them, and its tests use sessions and other clocks.

**Pages and limits**

6. **Pages go backward, newest first,** like the daily chart history: the first request returns the newest bars of the range, and each `nextBefore` leads to the next older page. Inside a page the bars are in time order.
7. **At most 4,096 bars a page** (`MAX_INTRADAY_PAGE_BARS`), and never more than `limit`.
8. **At most 2,000,000 stored records a request** (`MAX_INTRADAY_REQUEST_RECORDS`): trades for tick and second time frames, 1-minute bars for minute and hour time frames. A record is counted once for each file it is read from.
9. **A page stopped by the bar limit** ends on a whole bar, and its continuation names that bar's start: for a tick time frame, the trading day and the bar's number in it.
10. **A request stopped by the record limit** stops between two trading days. Its page holds the whole bars built so far, which can be none, and a continuation. A chart keeps asking until `stoppedBy` is `end`.
11. **A trading day too large for one request.** When the files of one trading day hold more than 2,000,000 records, a tick or second time frame cannot be read for that day: the request before it stops at the day's edge, and the request that would start with that day is refused with a message that says so. The day is never cut. Minute and hour time frames are not affected.
12. **A continuation belongs to one request.** It carries the version, the time frame and a check value of the symbol, the exchange name and the clock. With another version, time frame, symbol or clock it is refused, as is one that does not stand on a bar or day start. It does not carry the range: a continuation at or after the end of the range is ignored, and the range is read from its end.
13. **Pages join without gaps, duplicates or partial bars.** The same range read with any page size gives the same bars, and a continuation used twice gives the same page.

**Reading only**

14. **Nothing is written.** The read creates no file, folder, table or row, and works on a database opened read-only. A database that never saw an intraday import returns an empty page and stays without an `intraday` folder.
15. **Stored bars are read as stored.** The design's section 4.7 said a 1-minute month whose ticks or filter setting changed "is rebuilt from ticks before it is read". A read that rebuilds would write, so this phase reads the stored month and reports it in `barMonthsNotCurrent`. The rebuild stays with the refresh of phase I4, which every import already runs; the chart of phase I6 can offer it when the count is not zero. The design's sentence is corrected.
16. **Files are checked as they are read:** the format's checksums, and that each file is for the symbol, exchange name and day or month it is stored under. A file that fails is refused with its path. One symbol's files with different price or size decimals are never read together.
17. **Missing data** gives an empty page, not an error: an unknown symbol, a range with no file, a tick time frame for a symbol that has only 1-minute bars. The page still carries the finest time frame and the scales when the symbol has any file.

**For the owner to know**

- **A very busy day at tick or second time frames.** (Lifted on 19 December 2026: such a day is read in parts, see the [record](2026-12-19_IEOD_BUSY_DAY_READ.md).) Rule 11 means a UTC day with more than 2,000,000 trades cannot be charted at tick or second time frames yet. The BTCUSD sample averages about 266,000 trades a day. Lifting this needs a smaller tick file than one UTC day, or a read that works through a day in parts; neither is in this phase.
- **Volume in minute bars and second bars can differ by the trades of a dropped minute.** A second bar counts left-out trades in its volume; a minute whose every trade was left out has no 1-minute bar at all (phase I4, rule 5), so a 5-minute bar built from the minutes lacks that volume. On the BTCUSD sample no minute is dropped at any threshold tried.
- **Each page reads its day or month file again.** A continuation carries a position, not data, so paging back through a busy day at `1t` or `1s` reads that day's file once per page. The benchmarks below measure it.
- **The chart side keeps no cache yet,** and the bridge refuses times beyond what a JavaScript number holds exactly (the year 2255). Both are for phase I6 to decide on.
- **Still open before phase I6:** whether "Filter weekends" should keep the hours after midnight of a Friday night session (see the [phase I2 record](2026-12-18_IEOD_I2_INTRADAY_SETTINGS_TIME_FRAMES.md)).

## Tests

22 new Rust tests and 5 more that run on request (the real record limit and the four benchmarks), and 24 new tests on the chart side.

**Expected bars worked out apart from the code.** A Python script, kept outside the repository, built the bars of 50 cases from the CSV fixtures alone, with `Decimal` and `datetime` and the design's rules: the hand-made day of phase I4, the cut of the BTCUSD sample and the cut of the BANKNIFTY sample; days cut on UTC and on +05:30, a view with weekends filtered out and a view with a session; the spike filter at 1% and off; and 22 time frames from `1t` to `23h`, among them `7t`, `40t`, `15s`, `90s`, `3599s`, `1m`, `3m`, `5m`, `1h` and `4h`. The 534 bars it wrote are the fixture. The Rust read matches every one, field by field, and one whole response matches byte for byte.

**Rust** ([intraday_history_tests.rs](../../src-tauri-shell/src/database/intraday_history_tests.rs)), on data stored through the real imports of phases I3 and I4:

- Exact bars for tick, second, minute and hour time frames (the 50 cases), and the database's own clock and filter setting are the ones used.
- **Paging:** all 50 cases read in pages of 1, 2, 3, 7 and 4,096 bars join into the same bars; a continuation can be used again; a page holds 4,096 bars and no more, checked with 12,000 trades.
- **The record limit,** with small limits set by the tests: a request stops on a whole day, an empty page with a continuation is followed correctly, and a day larger than the limit is refused and never cut. The same with the real limit of 2,000,000 runs on request (below).
- **Range edges:** a bar starting just inside or just outside either edge, a bar that reaches across the end of the range, and records exactly on the edge of a session and of a day.
- **Missing data:** a fresh database, an unknown symbol or exchange name, a range before, between and after the stored days, a tick time frame for a symbol with bars only, and trades whose bars are not built.
- **Spike filter:** the counts of a whole range and of each page, bars dropped, and stored bars built with another filter setting, with other trades or replaced by another file are read as stored and reported.
- **Refusals:** every bad request field, a continuation of another request, a file stored under another symbol, exchange name, day or month, a damaged file, and files with different decimals.
- **The response bytes** follow the layout above, field by field.
- **Read only:** every file and every table row is the same before and after a set of reads, and the reads work on a database opened read-only.

**Chart side** ([intradayHistoryBridge.test.ts](../../src/platform/__tests__/intradayHistoryBridge.test.ts)): the decoder reads the Rust fixture's response bar for bar, with exact microseconds and the continuation; empty pages; a damaged header, wrong offsets and 14 kinds of bad metadata are refused; the bridge sends the one command with the contract's fields only, keeps no cache, and refuses a time that is not a whole number before it calls Rust.

**Planted faults.** 89 faults were put into the read one at a time, among them: a bar cut at a page edge, a page of 4,097 bars, the record limit off by one, a continuation that repeats or skips a bar, the open interest of the first minute instead of the last, a left-out trade used in a price, a dropped bar not counted, a file of another symbol read, and each field of the response written wrongly. The first run caught 66. Tests were added or made stricter for the others, and one of them showed a real fault in the read: a continuation past the end of the range returned different bars than a fresh read. It is fixed (rule 12). In the last run 86 are caught by at least one test. The other three change nothing a caller can see: two are changes without effect, and the third (a file of the other store) is already refused by the file format's own check. The code was restored after each.

## Benchmarks

The roadmap's 1 million and 10 million record benchmarks, run on request (`cargo test --release intraday_history -- --ignored --nocapture --test-threads 1`), outside the app crate, in the agent's cloud container: 4 cores of an Intel Xeon at 2.30 GHz, 15 GB of memory, Linux. Each run writes its store with the real file format, then pages through the whole range with the real limits and checks that every record is in exactly one bar. Times are single runs and include reading and checking the files.

**Trades** (tick store; 1 million as 4 days of 250,000, 10 million as 10 days of 1,000,000):

| Records | Time frame | Bars | Requests | Time in all | Slowest request | Most records in one request |
|---|---|---|---|---|---|---|
| 1,000,000 | `1t` | 1,000,000 | 245 | 10.5 s | 0.083 s | 500,000 |
| 1,000,000 | `100t` | 10,000 | 3 | 0.3 s | 0.126 s | 750,000 |
| 1,000,000 | `1s` | 345,600 | 85 | 3.8 s | 0.086 s | 500,000 |
| 1,000,000 | `30s` | 11,520 | 3 | 0.3 s | 0.091 s | 500,000 |
| 10,000,000 | `100t` | 100,000 | 25 | 6.1 s | 0.412 s | 2,000,000 |
| 10,000,000 | `1s` | 864,000 | 211 | 40.2 s | 0.429 s | 2,000,000 |
| 10,000,000 | `30s` | 28,800 | 8 | 2.7 s | 0.364 s | 2,000,000 |

The first page a chart asks for, 4,096 bars of `1t` or `1s`: 0.040 s from a day of 250,000 trades, and about 0.18 s from a day of 1,000,000 trades.

**1-minute bars** (bar store, month files going back from October 2026; 10 million bars are about 19 years of a 24-hour market):

| Records | Time frame | Bars | Requests | Time in all | Slowest request | Most records in one request |
|---|---|---|---|---|---|---|
| 1,000,000 | `1m` | 1,000,000 | 245 | 3.8 s | 0.030 s | 89,280 |
| 1,000,000 | `5m` | 200,000 | 49 | 1.1 s | 0.040 s | 89,280 |
| 1,000,000 | `1h` | 16,667 | 5 | 0.4 s | 0.100 s | 305,280 |
| 10,000,000 | `1m` | 10,000,000 | 2,442 | 38.4 s | 0.036 s | 89,280 |
| 10,000,000 | `5m` | 2,000,000 | 489 | 10.4 s | 0.042 s | 89,280 |
| 10,000,000 | `1h` | 166,667 | 41 | 3.8 s | 0.106 s | 309,600 |

The first page of 4,096 bars: 0.016 s for `1m` and 0.085 s for `1h`.

**The real record limit** (3 days of 1,000,000 trades): the first request reads exactly 2,000,000 trades, returns the 96 half-hour bars of two whole days and a continuation; the second returns the 48 bars of the third day. Every trade is in one bar. A day of 2,000,001 trades is refused whole, and a day of exactly 2,000,000 is read.

**Limits of these figures.** They were measured in a Linux container, not on the owner's Windows PC, on files the operating system had just written and still held in memory; a first read from a disk will be slower. `1t` over 10 million trades was not paged through whole (2,442 requests that each read a day of 1,000,000 trades again; at the measured 0.18 s a request that is about 7 minutes); its first page is measured above. Memory was not measured: one request holds at most 2,000,000 trades (32 bytes each as stored) and the page being built. The design names these benchmarks and sets no time to meet, so this record reports the measurements and does not call them passed or failed.

## Checks (agent, cloud copy)

The `entire` tool that `.entire/agent-guide.md` asks agents to use is not installed in the cloud copy, so the code was read directly.

- `rustfmt --edition 2021 --check` on every Rust file of the repository (243 files, as GitHub's gate does): PASS
- The new read compiled outside the app crate with warnings as errors (rustc 1.97.0, the app's exact `csv` and `rusqlite` versions), together with the real modules of phases I1-I4: PASS (144 tests passed, 0 failed, 5 run on request)
- `cargo clippy --all-targets` on the same build, warnings as errors: PASS
- The 5 tests that run on request, in release mode: PASS (results above)
- `npx vitest run src/platform/__tests__/intradayHistoryBridge.test.ts`: PASS (24 tests)
- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (372 files passed, 1 skipped; 2,831 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- `cargo check` and `cargo test` inside the app crate: **not run in the cloud copy**, which lacks the system libraries the Tauri shell needs to compile. So `intraday_history_command.rs` and the lines added to `database.rs` and `main.rs` were not compiled here. GitHub's "Rust Compile and Test CI" and "Rust Rustfmt CI" workflows compile and test everything inside the crate, on Linux and on Windows, for this pull request. Do not call them passed until GitHub shows it.
- **Windows portable acceptance: not claimed.** No portable build was made, and GitHub's checks are not a Windows on-screen acceptance. Nothing on screen changes in this phase.

## Owner steps

1. Review the draft pull request. It is not to be merged before his review.
2. After a merge: pull `main`. A rebuild of the portable build is not needed for this phase alone, because nothing on screen calls the new command yet.
3. Say what comes next: phase I6 (charts and the time frame menu), or the import dialog, which no phase of the design names. Neither is started.
