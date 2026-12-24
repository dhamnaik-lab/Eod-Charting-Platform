# Scanner: intraday scan and live scan, backend part — 24 December 2026 IST

Merged on `main @ cd3487f6` ([PR #347](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/347), 24 December 2026), from branch `claude/scanner-intraday-live`. Rust only: this change has no window, so nothing changes on the screen. The window is [part 7b](2026-12-24_IST_SCN_INTRADAY_WINDOW.md). Parts 7a and 10a of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md).

## What it does

**Intraday scan (7a).** Scans the stored 1-minute bars, grouped to 5 or 15 minutes.

| Rule | A bar matches when |
| --- | --- |
| Opening range high, low | it closes beyond the first 15 minutes (1 to 240 can be set) and the close before did not |
| VWAP cross up, down | it closes on the other side of the day's VWAP than the close before. VWAP comes from 1-minute bars |
| Previous day high, low | it closes beyond the last finished day's high or low and the close before did not. A gap counts on the first bar |
| Day high, low | its high or low goes beyond every earlier bar of the day |
| Volume spike | it trades at least 2 times the average of the 10 bars before it, on the same day. Both numbers can be set |

**Live scan (10a).** While a live feed or a replay runs, the feed's symbols are scanned again each time the feed has saved its ticks, about once a minute. Each pass tells which matches are new and which were withdrawn because a late tick changed their bar.

## How it decides

- Bars come from the read the charts use, so a scan sees the bars a chart shows: same sessions, same spike filter.
- Only closed bars are judged. A bar is over when the exchange has a later trade. The last bar of a session is closed by the clock on the wall. During a live scan only the feed's own saved data closes a bar.
- A live pass is a scan of the stored day. There is no second set of rules, so live and stored results cannot drift apart.
- A symbol without bars, without a trade on the latest day or with out-of-date bars is named with the reason. A rule without enough data says so.
- After an approved split or bonus, the previous-day rules are not judged on that day, because intraday prices are not adjusted.
- No exchange or market hours are named in the code. The opening range starts at the day session set in Intraday Settings.

## Commands and events

`run_intraday_scan`, `cancel_intraday_scan`, `start_live_scan`, `stop_live_scan`. Events: `intraday-scan:progress`, `live-scan:update`, `live-scan:end`. Progress moves while symbols finish. Four workers are used.

## What did not change

The daily scanner, its results and its cache; charts; imports; the live feed's saving. Nothing is written by a scan, no database table is new, no dependency was added. Nothing starts by itself.

## Known limits

- No window, no alerts, and no results on a bar that is still forming. These are the next parts.
- A live result comes after the feed's save, so up to about a minute after its bar closes.
- In a live scan the last bar of the session is judged when the feed ends. With a broker feed this needs a rule of its own.
- The opening range needs a trade in every minute of the range. A thinly traded stock is then "not evaluated".
- Results are not kept when the feed ends or the app closes.
- An import cut off in the middle of a day leaves a last bar that counts as closed once that day is over.

## Files

- New in `src-tauri-shell/src/database/`: `intraday_scan.rs`, `intraday_scan_rules.rs`, `intraday_scan_command.rs`, `live_scan.rs`, `intraday_scan_tests.rs`, `live_scan_tests.rs`.
- Changed: `database.rs`, `main.rs` (registration), `live_feed_session.rs` (tells its symbols and database), `live_feed_command.rs`, `intraday_symbols.rs` (one function each made visible inside the module).

Backups, in the worktree `quirky-golick-949d2e`: `pre_opencode_changes_20261224_010659_intraday_scan_core` and `pre_opencode_changes_20261224_012816_intraday_scan_docs`. Recovery: revert the commit; no stored data depends on it.

## Checks, on Windows, with made-up data only

- PASS: 25 new tests. The main ones:
  - A live scan of a made-up day, fed in 14 parts, ends with exactly the matches of a scan of the stored day and of the same day imported from a file. No match was withdrawn, so no bar was judged too early.
  - A day played by the replay feed gives the matches of the day it replays.
  - A late tick withdraws the match it takes away.
  - A scan as of an earlier time gives the same matches up to that time.
  - Every match lies on a bar of the chart's own read, with the same close.
  - 1, 2, 4 and 8 workers give the same report.
- PASS: 82 tests of the live feed, tick log, intraday history, symbols and settings.
- 130 passed and 1 failed in the other intraday tests. The failure is the known `CON` folder test, which also fails on `main`.
- PASS: `cargo check` of the app and `rustfmt --check` of the changed files.
- Time: 500 made-up symbols took 6.0 s with 4 workers and 21 s with 1, in an unoptimized test build with other tests running. A release build was not measured.
- Not run: the application, a real tick file, a broker feed, the full test suite, Linux and macOS.
