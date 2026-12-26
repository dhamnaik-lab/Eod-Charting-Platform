# A time frame works only when the symbol has the data (UX-26) — 26 December 2026 IST

On the branch `claude/time-frame-by-symbol-ux-26`, in one draft pull request. Not merged and not built when this was written. TypeScript only; no Rust was changed. On 27 December 2026 it was joined with several charts in one tab; see the section on that below. It was then merged as pull request #411 (`main @ 60bab95d`) and tested in the application, build `20261227.024253`: the ten checks at the end of this record pass ([results](2026-12-27_IST_MULTI_CHART_APP_TEST_RESULTS.md)).

**The branch stands on the small fixes.** It was started from `claude/small-fixes-ux-21-24` at `a673d744` (UX-21 to UX-24, [change record](2026-12-26_IST_SMALL_FIXES_UX_21_TO_24.md)), because it takes a button of UX-23 away again. The small fixes are merged first.

## Why

The owner found this in the test of the build: with a database of daily data open, a click on 5m gave an empty chart that asked for an import. The owner's rule, taken on 26 December 2026: **a time frame works only if that symbol has data fine enough for it.** Otherwise the click does nothing, as in AmiBroker, where a database shows its own interval and coarser ones only. The rule goes by symbol, not by database, so a database with both kinds of data works for each symbol as its data allows.

## What changed

### A click that the data cannot answer does nothing

- **Before:** only the entries of the time frame menu knew what a symbol's data can build. The header buttons, a typed time frame, the letter keys, the command palette and the application menu changed the chart without asking.
- **Now:** every one of these goes through one gate, `requestTimeframe` (new file `timeframeGate.ts`). It asks the database for the finest data stored for the symbol, and uses the rule the menu always had, `chartTimeframeAvailability`.
  - No intraday data: every intraday time frame is ignored.
  - 1-minute bars only: minutes and hours work; seconds, ticks and ranges are ignored.
  - Ticks: every time frame works.
  - Day and longer always work, and the database is not asked.
- **When the stored data cannot be found out,** nothing is held back, as in the menu.
- **An answer that comes late is dropped:** when another symbol, chart or database is shown by then, nothing changes.
- **A chart without a symbol** takes any time frame, as before. It only remembers it.

### A header button the symbol has no data for looks unavailable

It is dimmed, and its tooltip says why, for example "ABC has no intraday data; 5 minutes needs 1-minute bars or ticks". The stored data is read for the symbol shown, and again after an import and when the menu opens. It is one read of file names for each symbol shown.

### A chart whose symbol lacks the data goes back to Daily

A click can be ignored. A change of symbol cannot. So when a chart is on an intraday time frame and its symbol has no data fine enough for it, the chart shows that symbol on Daily, and a message says why: "ABC has no intraday data; 5 minutes needs 1-minute bars or ticks. Its daily chart is shown."

This is so for a symbol picked from the watchlist or the Symbols panel, a scanner result, a tab copied with +, a layout saved with such a chart, and a restart.

- **While a feed is running** the chart waits instead and says that it has no data yet, because the data is on its way.
- **A chart whose symbol has the data** but no bars in what is shown stays as it is, and so does a chart whose read failed.

### The chart no longer asks for data

The notice on an empty intraday chart has no "Import data" button any more, and the "Show daily chart" button of UX-23 is taken away again. That screen is no longer reached for a symbol without data. The line in the time frame menu, "ABC has no intraday data. Import data", stays, because it explains the dimmed entries.

## Joined with several charts in one tab (27 December 2026)

The branch was joined with `main @ a7f4804d`, which holds the tabs with several charts (UX-25 to UX-28). Three things are new where the two meet:

- **The Time frame link.** A click asks for the data of the selected chart, and of each linked chart. When the selected chart lacks the data, nothing in the tab changes. When it has the data, the linked charts that have it follow, and a chart whose own symbol lacks it keeps its time frame.
- **"1m, 5m, 15m, 1h" in the menu beside +.** For a symbol without minute data no tab is opened, because all four charts would be daily ones. A message says why. This replaces check 9 of the [record of step 3](2026-12-26_IST_MULTI_CHART_STEP3_LINKS_UX_27.md).
- **One message for a tab.** When charts of a tab with several charts go back to Daily, for example a watchlist opened as one tab on 5m, one message says so for all of them, and not one for each.

The Intraday Arrangement still opens for a symbol without minute data, and its charts go to Daily.

Checks on the owner's PC: renderer typecheck PASS; whole renderer suite PASS, 526 files and 5,012 tests, 1 skipped, run in two halves. Five tests are new. One test of step 3 was changed, because it asked for the "Show daily chart" button. Not run: the application, and Rust, which the join does not change.

## Not changed

- The app's own steps still set a time frame without asking: a scanner result opened on its time frame, the Live window's chart, the Backtester, arrangements. When the symbol lacks the data, the fallback to Daily above takes over.
- The rule itself, the time frame menu, saved layouts, stored data, drawings, alerts. No new packages.
- `IntradayChartNotice` keeps its `onImport` prop for its existing tests; the chart no longer passes it.

## Files

- New: `src/features/charts/timeframeGate.ts`, `src/features/charts/__tests__/timeframeBySymbolUX26.test.ts`.
- Changed: `src/store/chartStore.ts`, `src/store/chartStoreTypes.ts`, `src/features/charts/chartIntradayBarsService.ts`, `src/features/app/menuCommandRouter.ts`, `src/components/ChartHeader.tsx`, `src/components/ChartCanvas.tsx`, `src/components/CommandPalette.tsx`, `src/components/FeedbackStates.tsx`.
- Changed tests:
  - `src/components/__tests__/newTabButtonUX23.test.tsx`: the test of the "Show daily chart" button now checks that the button is gone.
  - `src/features/charts/__tests__/openIntradayMatch.test.ts`: one line. A scan match on a symbol without intraday data used to end with a failure message. Now the chart is on Daily and the message says why.

## Checks

Run on the owner's PC on 26 December 2026, in the worktree of the branch, with the packages of the main folder.

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite (`vitest run --exclude tmp/**`) | PASS: 515 files and 4,730 tests passed, 1 skipped |
| Rust checks | Not run: no Rust was changed |
| In the application | Not run; needs a rebuild |
| AmiBroker | Not looked at: its window was minimized. The rule is the owner's own description of it |

The 12 new tests cover: daily data only, 1-minute bars, ticks, day and longer, stored data that cannot be found out, a chart without a symbol, a late answer after another symbol, chart or database is shown, every way of choosing a time frame, the header buttons, the fallback to Daily and when it does not happen, and the removed buttons.

## Backups

In the worktree, `backups/`: `pre_opencode_changes_20261226_201501_ux26_time_frame_by_symbol` and `pre_opencode_changes_20261226_201959_ux26_time_frame_by_symbol_tests`.

## Risks to watch

- **A live feed on a new symbol.** Before the feed's first save the symbol has no stored data, so a click on an intraday time frame is ignored. The Live window's own "open chart" still opens the chart, and it fills at the first save.
- **A layout with intraday charts opened in a database without that data.** Those charts go to Daily, and the next autosave keeps them on Daily.
- **Each symbol shown costs one more small read** of file names for the header buttons.
- **A dimmed button can be out of date for a moment** after data arrives in a way that sends no import event. Opening the time frame menu reads it again. The click itself always asks the database, so it is never wrong.

## To check in the application after a rebuild

1. Open a database with daily data only. Click 5s, 1m, 5m, 1h and 4h: nothing happens, and the buttons are dimmed with a tooltip that says why.
2. On the same chart, type `5` and Enter, and choose 5 minutes from Ctrl+K: nothing happens.
3. Click W, M and D: they work as before.
4. Open the intraday test database, on a symbol with 1-minute bars: 5m and 1h work; 5s does nothing.
5. On a symbol with ticks: every time frame works.
6. On a 5m chart, pick a symbol without intraday data from the watchlist: the chart shows it on Daily, and a message says why.
7. Start a replay or feed and open its chart from the Live window before the first save: the chart waits and fills, and does not jump to Daily.
8. In a tab with several symbols, switch the Time frame link on, select a chart with minute data and click 5m: the charts with minute data change, the others stay. Select a chart without minute data and click 5m: nothing changes.
9. In a database with daily data only, choose "1m, 5m, 15m, 1h" beside +: no tab opens, and a message says why.
10. On a 5m chart, open a watchlist without minute data as one tab: every chart is daily, and one message says so.
