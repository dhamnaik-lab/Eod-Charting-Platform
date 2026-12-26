# The change on an intraday chart is the change of the day (UX-01) — 25 December 2026 IST

**Status:** merged on 26 December 2026 with [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393) and tested in the application, build `20261226.034226` ([results](2026-12-26_IST_MERGED_DESIGN_AND_BACKTESTER_APP_TEST_RESULTS.md)). One check was not tested: a split inside intraday history. The text below was written before the merge.

On the branch `claude/intraday-day-change`, from `main @ 0ecdf1f8`. Not tested in the application. TypeScript only. Step 1 of the build order of the design audit of 25 December 2026; the owner chose the previous trading day's close as the price to compare with.

## What was wrong

An intraday bar carried no previous close, so each place made up its own:

- The chart legend and the tile header compared the bar's close with the same bar's open. On an index they said "Change unavailable".
- The crosshair data panel compared it with the bar before.
- The last price line and its tag always had the colour of a rise.

## What changed

- Every intraday bar now carries the close of the trading day before it, on all tick, second, minute, hour and range charts and on custom intervals. The rule goes only by the trading day of a bar ("Daily bars use"), so it does not depend on the time frame.
- The legend, the tile header, the crosshair data panel, the last price colour and the optional "PC" label all use it. Pointing at the change in the legend or in the tile header shows the day it is measured from.
- Heikin Ashi and Renko charts on an intraday time frame use it too. On daily and longer charts they still compare with the bar or brick before.
- Daily and longer charts are as they were.

## Where the close comes from

1. The daily bar of that day, with the previous close the daily chart uses.
2. When that day has no daily bar yet, as during trading: the close of the last daily bar before it.
3. When the daily bars end before the day before, or there are none: the last loaded intraday bar of the day before. That is the last trade, which can differ a little from the exchange's official close.
4. A close more than 7 calendar days old is not used, the rule the daily bars of an index already have. Then the legend and the tile header say "Change unavailable" and the crosshair panel shows "—". The last price then takes the colour of its own bar.

When yesterday's daily prices were not downloaded and the chart holds no intraday bars of yesterday either, step 2 takes the last close there is. The date in the tooltip shows it.

## Splits, bonuses and dividends

Intraday prices are not adjusted. The daily chart is, while Adj is on.

- **Adj on:** each close is brought to the prices of the day it is compared with, so an ex-date shows the same change as the adjusted daily chart. This needs the unadjusted daily closes too: one more read of the daily history for an open intraday chart, kept by the bridge.
- **Adj off:** an ex-date shows the full fall, as the daily chart does.
- **An action that is not in the app yet:** its ex-date shows the full fall in both modes, until it is approved.
- **If the unadjusted closes cannot be read:** step 3 above is used, so an ex-date shows the full fall.

## Files

- New: `src/engine/barChange.ts`, `src/features/charts/intradayPreviousClose.ts`
- `src/features/charts/chartIntradayBarsService.ts`, `src/store/chartStore.ts`, `src/store/chartStoreTypes.ts`
- `src/features/charts/chartTypeTransformService.ts`, `src/features/charts/crosshairDataPanel.ts`
- `src/engine/ChartEngine.ts`, `src/engine/types.ts`
- `src/components/ChartPriceLegendOverlay.tsx`, `TileHeader.tsx`, `CrosshairDataPanel.tsx`, `ChartCanvas.tsx`
- New tests: `src/features/charts/__tests__/intradayPreviousCloseUX01.test.ts`, `src/store/__tests__/intradayPreviousCloseStoreUX01.test.ts`

No backup under `backups/` was made: the change was written in a fresh clone on Linux, and the branch holds the state before it.

## Checks

The packages of the project were not installed where this was written. The typecheck, the whole renderer test suite and the build run in the Renderer CI of the pull request. No Rust changed.

## Windows checks

1. Open a stock on D and on 5m side by side. Expect the same change and percentage on the newest day. Repeat with 1h, a tick chart and an own interval.
2. Point at the change on the 5m chart. Expect "Change since the close of" with the right date.
3. Open an index with intraday data. Expect a change in place of "Change unavailable".
4. On a day the stock fell, expect the last price tag in the colour of a fall, also when the last bar rose.
5. Open a stock with a split in its intraday history, with Adj on. Point at a bar of the ex-date and expect the change of the daily chart. Switch Adj off and expect the full fall on both.
6. Open a 2×2 view and the crosshair data panel. Expect one and the same change for one bar.
7. During a replay or live prices, expect the change to follow the day.
