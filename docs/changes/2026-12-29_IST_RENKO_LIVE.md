# Renko, live — 29 December 2026 IST

The owner on 29 December: "Live Renko: bricks show at once and stay, where today they can vanish as the price moves", and "Yes" to building it with four changes. Step 6 of the [plan](../plans/2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md), section 6. Written on the branch `claude/live-renko`. **Merged on 30 December as `3bbd717b` ([PR #449](https://github.com/dhamnaik-lab/TickAnvil/pull/449)) and tested in the application that day, see the end.**

## What is different

- **A new source, "Every price", is the default.** On charts in ticks, seconds and ranges a brick is there as soon as the price has reached it, and it stays. "Close" and "OHLC" are still there.
- **On minutes and longer, and with Close and OHLC,** a brick is finished when its bar is finished. Until then it is drawn in the projection colors, pale with an outline. "Every price" means every finished close there.
- **One size for a whole trading day,** on every intraday chart. Points: as typed. Percent: of the close of the day before. ATR: the average range of the bars of the whole day before.
- **Bricks are at multiples of their size and go on from day to day.** Older days that are loaded later change no brick.
- **Daily and longer charts** keep their rules. The bricks of today are pale while a feed runs, and today is not in the ATR yet.

## The four changes to the plan

| Change | Why |
| --- | --- |
| **Wrong prices wait.** A price more than 1% away makes no brick until the next ones confirm it, at most five | With a month of Bitcoin ticks, 13 wrong prices made 42% to 94% more bricks |
| **The ATR comes from the whole day before,** not from its last bars | After the closing auction the last 14 bars gave 13.9 where the whole day gave 26.2 |
| **Bricks come from every tick, in Rust,** not from the bars of the chart | 1-second bars gave other bricks on 11 of 26 days |
| **On 1-minute charts an unfinished brick stays pale** until the minute is over | On nearly half of the minutes that showed a brick, one went away again |

The spike filter of the database says how far is wrong, 1% unless it was changed. Live candles are as before: a wrong price can be on them until the next save.

## How it works

1. The rule is in `intraday_renko.rs`, in whole numbers. A turn needs two sizes and is one brick.
2. `intraday_history_renko.rs` makes the bricks of a trading day from all its ticks, and on charts in seconds also from the broker's past 1-second bars. Pages go backward, as for any chart.
3. **Where the bricks stand in the morning** comes from the day before. All places where they can stand are followed through that day, and nearly always end in one. If not, one more day is looked at, ten at most. So no history has to be read from its beginning.
4. While a feed runs, the next tick is added to the last brick. After a save the bricks are read again, as other charts are.
5. A brick has its day and its number in it. Live bricks go over the loaded ones by that, and a drawing stays on its brick when the brick is finished.
6. With Close and OHLC the chart makes the bricks from its own bars, by the same rule. It shows none that older bars could still change, and reads older bars until the size is certain.

## Good to know

- **Saved charts:** the old source `close` was the default and was saved for everybody. It becomes "Every price". Who wants closes chooses "Close" once.
- **Anchor** is no longer asked on intraday charts, because bricks are always at multiples of their size there. The ATR length only counts on the first day of a symbol.
- A day of more than 2,000,000 ticks is too large for "Every price". The chart says so, and "Close" works.
- The app draws one brick at a turn. The owner's AmiBroker plugin draws two, the first beside the last one. **To be shown to the owner.**
- An index has no tick for every price: its bricks come from the prices that the broker sends.

## Files

`src-tauri-shell/src/database`: new `intraday_renko.rs` and `intraday_history_renko.rs`; changed `intraday_history.rs`, `intraday_bar_build.rs`, `live_chart_bars.rs`, `intraday_history_command.rs`. `src`: `chartTypeTransformService.ts`, `chartIntradayBarsService.ts`, `chartTabStateMutationService.ts`, `liveCharts.ts`, `intradayHistoryDecoder.ts`, `ChartSettingsDialog.tsx`, `ChartPriceLegendOverlay.tsx`. No file of a database has another form, and nothing is written.

## Checks

| Check | Result |
| --- | --- |
| **The most important one:** after each of 50 parts of a feed, the live bricks are those that other code makes of all ticks at once, with saves all the time, sometimes and never. A brick that was there never changed | PASS |
| Stored bricks of nine days with gaps between them, four ways of the size, two clocks, pages of any size: the same as made by other code | PASS |
| Other history before a day changes no brick of it | PASS |
| **Real ticks:** Bitcoin, October 2026, 6,929,012 ticks. Size 35: 18,557 bricks with 5,585 turns, and a separate C program found 18,556 and 5,584. The same with pages of 700 and of 4,096 | PASS |
| All Rust tests of the application, on Linux: 2,229 passed, 43 ignored. One other fails there and did before, `resolves_standard_archive_paths`, because it checks a Windows path | PASS |
| All renderer tests: 5,196 passed, 1 skipped | PASS |
| Type check, `rustfmt --edition 2021 --check` on the changed files | PASS |

**A second read** of the whole change by a fresh pair of eyes found eight faults. All are corrected, each with a test: an ATR size on hourly charts, a day without any move, repeated reads after an error, a chart that stayed empty after an error, candles in place of bricks before the first price of a session, a wrong price as the last stored one, sizes that changed with older bars, and the end of a drawing ahead of the last bar.

Measured with those ticks and an optimized build: the first page of 4,096 bricks in 0.24 seconds, with 1.8 million ticks read. The last two minutes, as after each save, in 0.05 seconds.

**Not checked:** `npm test` on Windows. The application and a real feed were tested on 30 December, see below.

## Tested in the application, on a trading day

30 December 2026, 10:33 to 11:25 IST, build `20261230.101256`, BANKNIFTY with the live feed. Run by Claude Code on the owner's computer, through the screen. **Ten of ten PASS:** bricks from every price, the unfinished minute, the incomplete brick, older days, close and reopen, ATR, percentage, the sources Close and OHLC, changing the chart type, and speed with indicators.

- **One fault beside the bricks:** the title line lost the brick under the mouse at each live price, on all chart types. Repaired in [PR #453](https://github.com/dhamnaik-lab/TickAnvil/pull/453) and seen working the same day.
- **Found later that day:** a chart in seconds stood still for up to a minute after the broker's past seconds were stored, because the live bricks kept their old numbers. Repaired in [PR #455](https://github.com/dhamnaik-lab/TickAnvil/pull/455) and seen working, build `20261230.143650`.
- **Older behavior, left as it is:** "Reset chart view" does not reset a price scale that was dragged, and the price label shows the end of the last brick when "Include incomplete brick" is off.
- **Not compared:** the bricks beside AmiBroker, 25 and 10 points on 1 minute. The turns are to be the same, with one brick at a turn where AmiBroker draws two.
