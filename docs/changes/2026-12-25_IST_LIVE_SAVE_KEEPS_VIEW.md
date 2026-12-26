# A save of the live feed keeps the chart where it is (UX-02) — 25 December 2026 IST

**Status:** merged on 26 December 2026 with [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393) and tested in the application, build `20261226.034226` ([results](2026-12-26_IST_MERGED_DESIGN_AND_BACKTESTER_APP_TEST_RESULTS.md)). One check was not tested: an import of intraday data while charts are open. The text below was written before the merge.

On the branch `claude/live-save-keeps-view`, on top of `claude/intraday-day-change` ([PR #388](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/388)), which is to be merged first. Not tested in the application. TypeScript only. Step 2 of the build order of the design audit of 25 December 2026, approved by the owner. It is a smaller step before the planned "chart that moves with the ticks" (9b), which it does not replace.

## What was wrong

Each time a feed or a replay saved its ticks, about once a minute, every open intraday chart was emptied and read again. It said "Loading", opened on the newest 120 bars, and lost its zoom, its place and the older bars that had been loaded. That also happened to charts of symbols outside the feed.

## What changed

- **The chart stays on screen.** The newest bars are read in the background, back to the ones the chart holds, and joined to them. Older bars stay loaded.
- **Zoom and place stay.** A chart that shows its newest bar goes along with the new ones, with the same zoom. Any other chart stays on the bars it was on.
- **A symbol without new ticks is not drawn again.**
- **The daily bars** are read again after a save, as before. On an intraday chart that no longer rounds the zoom or takes the selection off a drawing.
- **A chart opened from a scan match** still comes back to its match until the user moves it.
- When a read fails, the chart keeps its bars and the next save reads them again.

It works by the start time of a bar, so on every tick, second, minute, hour and range chart and on custom intervals.

## What did not change

- After an import, a change of the Intraday settings or another database, charts read all their bars again and open on the newest, because every bar can be another.
- The same goes once for a feed that also saves the ticks an earlier feed left behind when it was cut off: those can belong to any day.
- The live feed, its saving and the scan. No Rust changed.

## Known limits

- The bars still change at each save, not with each tick. That is step 9b.
- The newest page is 4,096 bars. A trade that comes so late that its bar is older than that, which needs a tick or seconds chart, shows only after the chart is opened again.
- The pointer's readout goes back to the newest bar at a save, until the mouse moves.
- The line about the spike filter keeps the counts of the first read.

## Files

- `src/features/charts/chartIntradayBarsService.ts`, `chartInstrumentHydrationService.ts`, `openIntradayMatch.ts`
- `src/features/intraday/intradayImportEvents.ts`, `liveFeed.ts`
- `src/store/chartStore.ts`, `chartStoreTypes.ts`
- New test: `src/features/charts/__tests__/intradayLiveSaveUX02.test.ts`. More tests in `openIntradayMatch.test.ts` and `liveFeed.test.ts`.

No backup under `backups/` was made: the change was written in a fresh clone on Linux, and the branch holds the state before it.

## Checks

The packages of the project were not installed where this was written. The typecheck, the whole renderer test suite and the build run in the Renderer CI of the pull request.

## Windows checks

1. Start a replay in File > Intraday Settings and open its symbol on 1m. Zoom in and scroll back. Over two saves expect no "Loading" and the same bars on screen.
2. Scroll to the newest bar. Expect new bars to appear with the same zoom.
3. Draw a trend line, keep it selected and wait for a save. Expect it on the same bars and still selected.
4. Keep a chart of another symbol open in a 2×2 view. Expect it not to move or flicker.
5. Open a match of the live scan with Show. Expect the chart to stay on it over several saves.
6. Repeat check 1 on a tick chart and with an own interval.
7. Import a file with intraday data. Expect open charts to read again and open on the newest bar, as before.
