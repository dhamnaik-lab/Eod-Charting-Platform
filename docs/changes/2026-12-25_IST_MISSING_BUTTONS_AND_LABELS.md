# Missing buttons and wrong labels (UX-05) — 25 December 2026 IST

**Status:** merged on 26 December 2026 with [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393) and tested in the application, build `20261226.034226` ([results](2026-12-26_IST_MERGED_DESIGN_AND_BACKTESTER_APP_TEST_RESULTS.md)). The text below was written before the merge.

On the branch `claude/missing-buttons-labels`, on top of [PR #391](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/391). To be merged after #388, #389, #390 and #391, in that order. Not tested in the application. TypeScript only. Step 5 of the build order of the design audit of 25 December 2026 (findings 8, 10, 11 and 17), approved by the owner.

## What changed

**Buttons where a screen ended without a next step**

- An intraday chart without bars has an "Import data" button below its message, when an import can fill it: the symbol has no intraday data, or has 1-minute bars and the chart needs ticks. While it loads, after an error and when only the shown part is empty there is none.
- The time frame menu above the chart says "… has no intraday data" with an "Import data" link, above the entries it grays out.
- The first step of Getting Started has "New database" beside "Open database". Its text always promised both.
- The toolbar has a "Scanner" button. Settings already said that the Scanner is there.

**Daily tools on an intraday chart**

- **Adj** is dimmed, and its color no longer says that the prices are adjusted. A click still sets the price mode of the daily and longer charts, as its tooltip says.
- **Chart Patterns** is dimmed and cannot be pressed, with the reason below it. When auto-recognize is on, or patterns are drawn, it can still be pressed to turn them off.

**Candlestick Patterns** counted the daily bars and refused a full 5m chart of a symbol with fewer than 5 stored days. It now counts the bars on the chart. So a weekly or longer chart with fewer than 5 bars is refused, also when the symbol has 5 daily bars.

**Help**

- FAQ: a section on intraday charts, the Live, Replay and Stored labels, replay, live scans and the dimmed tools.
- Getting Started names intraday data. What's New has a section on intraday charts, replay and live scans.
- `WHATS_NEW_RELEASE_ID` was raised, as its rule asks for when the highlights change. Everyone sees What's New once more after the update.

## Known limits

- The toolbar is about 65 px wider. In a narrow window its groups wrap to a second row a little earlier.
- Choosing a folder that is no database under "Open database" still gives the message of the backend.
- Auto-recognize, when on, still does nothing on an intraday chart. Patterns on intraday charts are planned step 3.2.

## Files

- Changed: `src/components/Toolbar.tsx`, `ChartCanvas.tsx`, `FeedbackStates.tsx`, `ChartTimeFrameMenu.tsx`, `ChartHeader.tsx`, `OnboardingChecklist.tsx`, `FAQDialog.tsx`; `src/features/app/whatsNew.ts`; `src/features/charts/chartIntradayBarsService.ts`, `intradayChartToolRules.ts`
- New test: `src/components/__tests__/missingButtonsUX05.test.tsx`

No backup under `backups/` was made: the change was written in a fresh clone on Linux, and the branch holds the state before it.

## Checks

The packages of the project were not installed where this was written. The typecheck, the whole renderer test suite and the build run in the Renderer CI of the pull request.

## Windows checks

1. Start the application. Expect What's New once, with the intraday section first.
2. Open a symbol without intraday data on 5m (Chart > Timeframe). Expect the message with "Import data", and the import screen after a click.
3. Open the time frame menu of the same symbol. Expect the line with "Import data" at the top.
4. Help > Getting Started. Expect "Open database" and "New database" in step 1, and the dialog for a new database after a click on the second.
5. Click Scanner in the toolbar.
6. Open a stored 5m chart. Expect Adj dimmed, and under Patterns a dimmed Chart Patterns with the reason. Click Candlestick Patterns and expect markers or a message that the detector was added.
7. Go back to D. Expect Adj and Chart Patterns as before.
8. Look at the toolbar at 150% and in a narrow window.
