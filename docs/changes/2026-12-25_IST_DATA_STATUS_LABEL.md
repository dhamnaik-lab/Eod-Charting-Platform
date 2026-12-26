# A chart says whether its prices are live, replayed or stored (UX-03) — 25 December 2026 IST

**Status:** merged on 26 December 2026 with [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393) and tested in the application, build `20261226.034226` ([results](2026-12-26_IST_MERGED_DESIGN_AND_BACKTESTER_APP_TEST_RESULTS.md)). The labels Live, Delayed, Stale and Feed on need a broker feed and were not tested. The text below was written before the merge.

On the branch `claude/data-status-label`, on top of `claude/live-save-keeps-view` ([PR #389](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/389)) and `claude/intraday-day-change` ([PR #388](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/388)), which are to be merged first. Not tested in the application. TypeScript only. Step 3 of the build order of the design audit of 25 December 2026, approved by the owner.

## What was missing

Only File > Intraday Settings and the Live view of the Scanner told how a feed stands. The main window did not say whether a chart showed live, replayed or stored prices.

## What changed

A label with a word, a color and the time of the newest bar:

| Label | When |
| --- | --- |
| Live | A live feed runs for this symbol |
| Delayed | Its prices arrive late |
| Stale | The feed gives no sign of life, or its connection is lost |
| Replay | Stored trades are played again |
| Stored | An intraday chart without a feed for its symbol |
| End of day | A daily or longer chart |
| Feed on | A feed of more than 20 symbols runs and does not name this one |

- **Status bar:** for the active chart, beside the symbol. On an intraday chart a click opens Intraday Settings, where the feed is.
- **Chart legend:** beside the symbol on every intraday chart, so in each tile. Daily charts look as they did.
- Pointing at the label explains it and names the feed.

The states are the ones the backend already reports. [liveFeedStore.ts](../../src/features/intraday/liveFeedStore.ts) follows the feed from the start of the app and passes on changes only, not each of its four reports a second. [chartDataStatus.ts](../../src/features/intraday/chartDataStatus.ts) holds the rules.

## Rules

- A feed counts for a chart only when it names its exchange and symbol, and only in the database it saves into.
- A daily chart says End of day. It names the feed only for a replayed symbol, or when its newest day is today on the exchange's clock, because that bar is then built from the feed.
- The time is that of the newest bar on the chart, not of the last tick. The chart takes in new bars at each save, about once a minute.

## Known limits

- The backend names the first 20 symbols of a feed. A chart of another symbol of a larger feed says "Feed on". Before a broker feed is built (step 4 of the broker section), the backend should say for a given symbol whether it is fed.
- No broker gives live prices yet, so Live and Delayed cannot be seen in the application until then. Replay and Stored can.
- In a narrow window the database's date range in the status bar is cut first.
- Chart pictures do not carry the label.

## Files

- New: `src/features/intraday/liveFeedStore.ts`, `src/features/intraday/chartDataStatus.ts`, `src/components/ChartDataStatusTag.tsx`
- Changed: `src/RootApp.tsx`, `src/components/StatusBar.tsx`, `ChartPriceLegendOverlay.tsx`, `ChartCanvas.tsx`
- New tests: `src/features/intraday/__tests__/chartDataStatusUX03.test.ts`, `src/components/__tests__/ChartDataStatusTagUX03.test.tsx`

No backup under `backups/` was made: the change was written in a fresh clone on Linux, and the branch holds the state before it.

## Checks

The packages of the project were not installed where this was written. The typecheck, the whole renderer test suite and the build run in the Renderer CI of the pull request.

## Windows checks

1. Open a stock on D. Expect "End of day" with the newest day in the status bar, and nothing new beside the symbol.
2. Open it on 5m. Expect "Stored" in both places, with the time of the newest bar in the status bar.
3. Click the label in the status bar. Expect Intraday Settings to open.
4. Start a replay and open its symbol. Expect "Replay". Stop it and expect "Stored".
5. In a 2×2 view with the replayed symbol and another one, expect "Replay" on the one and "Stored" on the other.
6. Look at the label in one light and one dark theme, at 150% and in a narrow window.
