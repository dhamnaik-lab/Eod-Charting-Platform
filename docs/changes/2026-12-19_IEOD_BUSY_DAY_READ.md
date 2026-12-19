# IEOD-01 after the design review: a trading day of more than 2,000,000 trades is read in parts (19 December 2026 IST)

## Status

**Merged as PR #286 (`main @ 9a81f1a`; all nine GitHub checks passed).** The owner merged it on 19 December 2026 IST and started his rebuild; what he saw on screen he has not said yet. Built on branch `feat/intraday-busy-day-read`, cut from `main @ d82d785`. The branch was built on the scroll bar fix of PR #285 so that the documents of both agree; the owner merged PR #285 while this pull request was open (`main @ d687f12`), and `main` was then merged into this branch. Owner-approved: on 19 December 2026 IST he was told that this limit is the one item of the design review that is not built, that the busiest day of his BTCUSD sample has 432,767 trades and so does not reach it, and was asked whether to build it anyway. He wrote "Build it".

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` changes only when he merges.

## What was missing

Design section 9: "One request reads at most 2,000,000 ticks (64 MB)." Phase I5 fixed that a request stops between two trading days, so that no bar is ever built from a part of its records. A trading day whose tick files hold more than 2,000,000 records could therefore not be read at all at tick, second or range time frames: the read answered "One read loads at most 2000000, so this time frame cannot be read for that day yet. A longer time frame can." On a clock other than UTC a trading day needs two day files, so two days of a little over 1,000,000 trades each already reached the limit.

## What this changes

### For the user

- A chart of a very busy day opens at tick, second and range time frames like any other day. Nothing is set and nothing looks different.
- Days at or under the limit are read exactly as before. The owner's data is all of that kind.

### In the read

- A trading day whose tick files hold more than 2,000,000 records gets a request of its own. The page before it stops with a continuation, as it did; the next request reads the day **in parts**.
- In parts means: every tick file of the day passes through memory 16,384 records at a time, from its start to its end. The spike filter marks the trades as they pass, the bars are built in time order as their trades arrive, and only the newest bars the page can still take are kept, with one more so the page knows whether an older bar exists. Memory stays at one part of a file and at most 4,097 bars, however many trades the day has.
- The bars, the counts of what the spike filter did, the reason a page stops and the continuation are the ones a read of the whole day gives. A page inside such a day carries the same continuation as before: a bar start for second time frames, the day and a bar number for tick and range time frames.
- Every check a whole read makes is made: the header, the file length, every record's order and flags, and the checksum of the file. The checksum is only known at the end of a file, so a file is always read to its end, also when the page is full earlier; a damaged file gives no page.
- A page inside such a day reads the day's files again from their start, because a tick bar and a range bar are counted from the first trade of the trading day, and the spike filter from the first trade of the UTC day.
- `recordsRead` of such a request is the size of the day, above 2,000,000. Nothing reads it as a limit.
- 1-minute bars are stored a month to a file, at most 44,640 to a month, so a day of them never comes near the limit. Their read is unchanged.

### In the data

Nothing. No file format, table, settings key, command or bridge method changes, and no dependency is added. The read still only reads.

## How it is built

- [intraday_history_parts.rs](../../src-tauri-shell/src/database/intraday_history_parts.rs), a private part of [intraday_history.rs](../../src-tauri-shell/src/database/intraday_history.rs): `read_day_in_parts` builds the bars of one day from a stream of trades and offers them to the page newest first through the same `PageBuilder::offer` the whole read uses, so the counting of left-out trades and dropped bars is shared.
- `load_tick_day` now answers one of three things: the day in memory, "the next request", or "in parts" when the day's files hold more than the limit and the request has read nothing yet.
- [intraday_tick_stream.rs](../../src-tauri-shell/src/database/intraday_tick_stream.rs): `TickFileStream` reads a tick file a part at a time with the checks of `read_tick_partition`.
- Three rules that worked on a whole day got a form that takes trades one after another, and the whole-day form now runs on it or is tested against it:
  - the spike filter: `SpikeMarker` beside `spike_marks` in [intraday_bar_build.rs](../../src-tauri-shell/src/database/intraday_bar_build.rs). `spike_marks` is unchanged, and a test holds the two against each other.
  - the range bar rule: `RangeBarCutter` in [intraday_range.rs](../../src-tauri-shell/src/database/intraday_range.rs); `range_bar_starts` runs on it.
  - the record checks and the checksum: `TickOrderCheck` and `Crc32` in [intraday_format.rs](../../src-tauri-shell/src/database/intraday_format.rs); `validate_ticks` and `crc32` run on them.
- **The checksum is faster.** `Crc32` goes through tables, eight bytes at a time, in place of one bit at a time. The result is the same CRC-32; a test holds it against the bit-by-bit form. This also speeds up every other read and write of an intraday file.

## For the owner to know

1. **Each page of a very busy day costs a read of that whole day.** Measured below: about a third of a second for a day of 10,000,000 trades in the cloud container. On a disk that has not read the file before it will be slower.
2. **Importing and building 1-minute bars still take a day whole.** The tick import and the bar build hold one day of trades in memory, about 32 bytes a trade, as before. This change is about reading for charts.
3. **A day in parts is read alone.** The days before it come in the next request. A chart follows the continuation as it does for any page.

## Tests

- [intraday_history_tests.rs](../../src-tauri-shell/src/database/intraday_history_tests.rs), 5 new tests and 1 rewritten. With the record limit set to 1, 5 and 53 so that the fixture days are read in parts, in parts of 5 records:
  - every fixture case from ticks gives the bars and the spike filter counts that were worked out apart from this code, and the same as a whole read, with pages of 1, 2, 7 and 4,096 bars;
  - four clocks (UTC, +05:30, weekdays only, a day session), three spike filter settings over two data sets, eight time frames and eight ranges cut at trade times read the same whole and in parts;
  - range bars read the same, and the hand-checked `10r` bars come out in parts;
  - page by page inside one day, the whole response is equal: bars, counts, records read, why it stopped and the continuation;
  - a damaged file, a file cut short and another symbol's file are refused.
  - The rewritten test: a day over the limit gets a request of its own and reads the same bars; a day of 1-minute bars over a small test limit is still refused.
- Four deliberate mistakes put into the new read (one bar fewer kept, no spike marks, each range edge off by one) each failed these tests, and were taken out again.
- [intraday_tick_stream_tests.rs](../../src-tauri-shell/src/database/intraday_tick_stream_tests.rs), 4 tests: a file read in parts of any size gives the records of a whole read, a missing file is no file, damaged files are refused with the whole read's words, and a checksum taken in parts is the checksum of the whole.
- One new test each in `intraday_bar_build.rs` (the running spike filter against `spike_marks` on 1,800 generated days) and `intraday_format.rs` (the table checksum against the bit-by-bit form).

## Measured

Run on request (`cargo test --release -- --ignored --nocapture --test-threads 1 benchmark_one_day_of_10_million_trades`), outside the app crate, in the agent's cloud container (4 cores, Linux), on a file the operating system had just written and still held in memory.

**One day of 10,000,000 trades** (one tick file of 320 MB, five times the limit):

| Time frame | Bars | Requests | Time in all | Slowest request |
|---|---|---|---|---|
| `1t`, first page only | 4,096 | 1 | 0.40 s | 0.40 s |
| `1s`, first page only | 4,096 | 1 | 0.32 s | 0.32 s |
| `100t`, the whole day | 100,000 | 25 | 7.6 s | 0.32 s |
| `1s`, the whole day | 86,400 | 22 | 6.7 s | 0.32 s |
| `30s`, the whole day | 2,880 | 1 | 0.3 s | 0.32 s |

Every trade is in exactly one bar. **Memory:** the process held 7 MB before the reads and at most 8 MB during them.

Before the faster checksum the same requests took about 1.6 s each. The phase I5 benchmark of 10 days of 1,000,000 trades, run again: the first page of `1t` takes 0.055 s (0.18 s in the I5 record), and `1s` over all ten days 17.1 s in 211 requests.

**Limits of these figures.** A Linux container, not the owner's Windows PC, and a warm file. They show the shape, not what his PC will do.

## Checks (agent, cloud copy)

| Command | Result |
|---|---|
| `rustfmt --edition 2021 --check` on all 255 Rust files | PASS |
| `cargo test` on the intraday modules compiled outside the Tauri shell | PASS (217 passed, 6 ignored; 11 new) |
| `cargo clippy --all-targets -- -D warnings` on the same | PASS |
| The ignored benchmark above and `the_real_record_limit_stops_a_request_between_two_days`, in a release build | PASS |
| `npm run typecheck:renderer` | PASS |
| `npm test` | PASS (3,167 passed, 1 skipped) |
| `npm run build:renderer` | PASS |
| `git diff --check` | PASS |

No renderer file is changed by this work. The Tauri shell cannot be compiled in the cloud copy; GitHub's workflows compile the app crate with the new modules. Nothing was seen on screen: Windows portable acceptance is not claimed.

## Owner steps

1. Review and merge this pull request. PR #285 (the scroll bar fix) is merged.
2. Pull `main` and rebuild the portable build.
3. On Windows: open an intraday chart of BTCUSD at a tick, a second and a range time frame and check that it reads as before. None of the owner's days is large enough to be read in parts, so the new read cannot be seen with his data; the tests and the benchmark above are the evidence for it.
4. Still open from the design review: whether "Filter weekends" keeps the hours after midnight of a Friday night session, and the design's line that D1-D11 are still to be approved.
