# Past seconds from the broker — 29 December 2026 IST

The owner on 29 December: "I don't want tick, better we get 1 sec data." On the local branch `claude/past-1-second-data-071a4e`, which stands on `claude/broker-backfill` (`8590a0f1`). **Not pushed.** In the owner's build of 29 December, 11:03, with the Definedge plugin 0.6.0.

## What is different

- **After Connect, each live symbol also gets 1-second bars of the past,** and so does the symbol of a chart that is opened. Definedge has the ticks of the last two sessions. The plugin makes the bars from them, and the ticks are not stored.
- **Charts in seconds show them,** such as 1s, 5s and 30s. Charts in ticks and ranges go on needing live or imported ticks.
- **They are kept for ever,** since the change at the end of this record. At first they were kept for 30 days.
- **Nothing else changes:** no 1-minute bar and no daily bar is made from them, and `eod_data` and `eod_adjusted` are never written.
- "Delete intraday data" of a symbol removes them too, with the note of what was asked for.
- There is no setting. The rules are in the app, and are the same for every broker.

## Rules

1. **A minute comes from one source,** in a chart in seconds as in the 1-minute bars: the live ticks, or the broker's seconds when the minute has no tick, or when the feed began or broke off in it. This is not decided second by second. The volume of a live tick is what was traded since the tick before it, so a quiet second in between is in it already, and would count twice.
2. **Only a plugin that says so is asked:** `secondDays` in its `history`. An older plugin says nothing, and never gets the new size `"1s"`. An older app does not know `secondDays` and does not ask.
3. A symbol gets its newest minutes first, then its days, then its seconds, and then its older minutes. One question has at most 3 days of seconds.
4. **When seconds are refused, minutes and days go on.** The status says it with the symbol. After three symbols in a row, no more seconds are asked for in this round.
5. When a minute comes again, the newer answer replaces it as a whole. Loading twice changes nothing.
6. **A future has only its own seconds,** from the day after the older contract ended, as with minutes.

## The Definedge plugin 0.6.0

- It asks for `/sds/history/{segment}/{token}/tick/{from}/{to}`. Ticks of one second become one bar: the first price, the highest, the lowest, the last, and the sum of the quantities. A second without a tick has no bar. An index has no volume.
- Which days the "last two sessions" are depends on the holidays. So it looks back 7 days, and when Definedge refuses a period, it is asked for again from the next midnight in India on.

## Files

| Part | Change |
| --- | --- |
| `crates/eod-plugin-sdk/src/broker.rs` | The size `"1s"`, `secondDays` |
| `crates/eod-broker-host/src/past.rs` | How far back, and what is missing |
| `crates/eod-broker-check` | Checks 1-second bars of a plugin that names them |
| `broker-plugins/definedge` 0.6.0 | New `ticks.rs` |
| `broker-plugins/sample-broker`, `starter`, `dhamtahub-x` | Know the new size. The sample broker gives 2 days of made-up seconds |
| `src-tauri-shell/src/database`, new | `broker_seconds.rs` (the store), `intraday_history_seconds.rs` (beside ticks in a chart) |
| The same, changed | `broker_backfill.rs`, `broker_minutes.rs`, `broker_daily.rs`, `intraday_format.rs`, `intraday_bar_store.rs`, `intraday_history.rs`, `intraday_history_parts.rs`, `intraday_symbols.rs`, `intraday_maintenance.rs` |
| `src` | A symbol can have `1s` as its finest data: the time frame menu, and the text of an empty chart |

**In a database:** the folder `intraday/bars_1s/<EXCHANGE>/<SYMBOL>/<YYYYMMDD>.ibr`, one file for each UTC day, in the form of the 1-minute files with the bar length 1. A second takes 64 bytes, so a full NSE session is at most about 1.4 MB, and one of MCX 3.4 MB. An older app leaves the folder alone.

## Checks

| Check | Result |
| --- | --- |
| The store, the queue with a played broker, and charts in seconds | PASS, 10 new tests: several bars and a page limit, live ticks beside past seconds with no volume twice, an index, a plugin without seconds, loading twice, old files, a refusal, and deletion |
| Definedge plugin 0.6.0 with a played Definedge | PASS, 6 new tests: several ticks in one second, an index, an answer of another form, the first day that is served, and a future whose series began before the contract |
| The tests of the intraday store that were there before | PASS, but for `symbols_and_months_are_found_from_the_folders`, which makes a folder `CON` that this Windows refuses |
| SDK, broker host, kit, checking tool, and the other three plugins | PASS |
| Whole renderer suite, 5,153 tests, and the type check | PASS |
| `cargo check --tests` of the desktop shell | PASS |
| Plugin folder 0.6.0, `release/broker-plugins/definedge` of the worktree `live-feed-replay-review-b3e485`, program SHA-256 `5E0176D7…5D8D990F` | Built, and installed by the owner |
| `rustfmt --edition 2021 --check` on every changed Rust file | PASS |

As before, the tests of the store were run from the same files in a small program outside the project, because the whole shell is too large for this PC.

## First look with the real account, 29 December, 11:12

Read from the files of the owner's test database.

- **Seconds came for 14 of 16 symbols:** 24, 28 and 29 December (the 25th was a holiday), and the evening of the 23rd for two gold futures. `SILVER-05MAR2027-FUT` and `SILVERM-26FEB2027-FUT` have none, probably because the end of their older contracts is not known yet.
- **The volume is right:** the sum of the seconds is that of the 1-minute bar in nearly every minute, for `NSE:RELIANCE`, `NSE:TCS`, `NSE:HDFCBANK`, `BSE:TCS` and `CRUDEOIL-19JAN2027-FUT`.
- **The prices of these are right,** but for the small errors of unrounded minutes that were there before.
- **`NSE_INDEX:NIFTY` differs:** its last second and the close of its 1-minute bar are mostly less than 1 point apart, and 13.9 at most. The reason is not known.

## Not proven yet

- Why the seconds and the minutes of an index differ. One minute has to be compared with Definedge's own chart.
- Whether a refusal for a holiday looks different from one for the time. If not, the status may show a refusal of seconds on a day without trading. Minutes and days come all the same.

## Not part of it

- **Live prices are still stored as ticks.** Storing them as 1-second bars instead is "Store prices as", step 2 of the [plan](../plans/2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md). It is the next step and needs its own yes.
- Old seconds of a symbol that is not loaded any more stay until its intraday data is deleted.

## Changed the same day: nothing goes by its age

The owner on 29 December: "I do not want to delete any data. you know tick data and 1 sec is very precious", and "Yes, remove it".

- `store_broker_seconds` removes no file any more. The first bars, of 23 December, would have gone in late January 2027.
- **A broker is still asked for at most 30 days back** (`SECONDS_ASKED_DAYS`). Definedge has two sessions, so nothing is missed there. For a broker with more, this is a question for the owner, because of the space.
- "Delete intraday data" and the deletion of a symbol still remove them, on the user's word.
- **Not changed, and noticed:** when a file of 1-second bars is damaged and new bars of that day come, the new ones replace the damaged file. It is not kept under another name, as a damaged live log is.
- **Files:** `broker_seconds.rs`, `broker_backfill.rs` and their tests. The files in a database have the same form as before.
- **Checks:** PASS: the broker storage tests (29) and the other tests of the intraday store (224), one of them with bars of a year ago that stay when new ones are loaded; `rustfmt --edition 2021 --check` on the four Rust files. As before, they ran in a small program outside the project, without `symbols_and_months_are_found_from_the_folders`, which this Windows refuses. **Not run:** `cargo check` of the whole shell, and the application.
- **Backup:** `backups/pre_opencode_changes_20261229_185407_keep-all-seconds` in the worktree `sweet-torvalds-ea95a4`.
- **It counts only from the next portable build on.** The build of 29 December still has the 30 days.
