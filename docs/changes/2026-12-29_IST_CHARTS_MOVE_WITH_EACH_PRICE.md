# Charts that move with each price — 29 December 2026 IST

The owner on 29 December: "I am not seeing realtime update", and "Yes, build it". Step 5 of the [plan](../plans/2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md). **Merged on 29 December** in [PR #435](https://github.com/dhamnaik-lab/TickAnvil/pull/435), `main @ d927fa13`. In the owner's build of 29 December from `217f6a25`, `EOD Chart.exe` SHA-256 `2F79BBC0…E07B327A`.

**What it was before.** Prices came and were saved without a hole, but a chart read them only after a save, once a minute. No update had changed that: it was built so.

## What is different

- **An intraday chart on screen moves up to four times a second** while a feed runs, in seconds, minutes and hours. Charts of ticks and ranges move once a second. Each price counts in the open, high, low, close and volume, also when several come between two drawings.
- **Daily, weekly and longer charts move too, up to four times a second.** The owner: "Whatever time frame user select price should update realtime." The plan had left them at once a minute. Their last bar has the prices of today, made from the 1-minute bars of the trading day as the built daily file is. A symbol with an official daily file gets the bar of today after its last official day, on the screen only. An official day is never replaced, and no daily file is written.
- A chart with more than 5,000 bars loaded moves once a second, because its indicators are worked out anew each time.
- **The Watchlist panel** shows live prices and their change once a second.
- The place, the zoom, the drawings and the bar under the pointer stay. Charts in tabs that are not shown do nothing until they are shown.
- **As before, once a minute:** the Scanner and the alerts. Patterns and backtests go by the stored days. A new symbol without any stored price shows its first bars after the first save.

## How no price counts twice

1. The newest ticks are also kept in memory until the second save after them.
2. A chart reads the stored files together with these ticks, by the same code that reads any chart. A tick in both counts once, by the rule of an import. This is done at the start and after each save.
3. In between, only the new ticks are added to the last bar. A tick that comes late, or a save that begins, makes it read again.
4. The answer has whole bars, not changes. So an answer that is lost costs nothing.

**Good to know:** the spike filter needs the next prices to judge one. So a wrong price can be on a live chart for up to a minute, until the next save.

## Files

`src-tauri-shell/src/database`: new `live_ticks_recent.rs` and `live_chart_bars.rs`; changed `live_feed_session.rs`, `intraday_history.rs`, `intraday_history_command.rs`. `src`: new `features/intraday/liveCharts.ts`; changed `chartIntradayBarsService.ts`, `chartStore.ts`, `RootApp.tsx`, `Sidebar.tsx`. Live prices do not count as a change of the workspace: otherwise it would never be saved while a feed runs.

## Checks

| Check | Result |
| --- | --- |
| **The most important one:** after each of 50 parts of a feed, five time frames are the bars that were made one by one by other code, with saves all the time, sometimes and never | PASS |
| No hole between the stored and the live bars, charts of ticks and ranges, no file read between two saves | PASS |
| The tests of the intraday store and the live feed that were there before | PASS, but for the known one with the folder `CON` |
| The bar of today is, after each part, the day made by other code, and at the end the one in the built daily file | PASS |
| The chart, the Watchlist panel and the bridge | PASS, 12 new tests |
| Whole renderer suite and the type check | PASS, 5,169 tests |
| `cargo check --tests` of the desktop shell, `rustfmt --check` | PASS |

Measured with 180,000 ticks of one symbol in a day: about 0.1 seconds after each save, and 0.1 milliseconds between two saves. How quickly the screen draws it was not measured.
