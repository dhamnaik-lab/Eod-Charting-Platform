# Scanner: the Intraday section, stored and live — 24 December 2026 IST

Branch `claude/scanner-intraday-window`, from `main @ 0cfdf29e`, in [PR #355](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/355) against `main`. Tested in the application on 24 December 2026, see [Result](#result-in-the-application). Not merged. Part 7b of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md); the owner approved the design on 24 December 2026. TypeScript and React only: the [backend](2026-12-24_IST_SCN_INTRADAY_AND_LIVE_SCAN_CORE.md) is not changed.

## What it does

A new section **Intraday** in the Scanner, below Results, with two choices.

- **Stored** scans the stored 5 or 15 minute bars of the latest trading day: all symbols with intraday data, the active chart, or watchlists; the whole day or the newest bars only.
- **Live** scans the symbols of the running feed or replay again after each of its saves. The feed is started in File > Intraday Settings, as before; a button opens that window.

**Results.** Bar, symbol, rule, close, level, volume and volume against the average. Newest bar first; bar, symbol, rule and volume can be sorted, and one exchange can be listed. 500 rows are drawn at a time.

**Live results** say "At start" (the first pass: the day already held it), "New" or "Withdrawn". A withdrawn match stays, crossed out, until the next trading day of its exchange.

**Closing the Scanner** loses nothing. The results and the listeners live in `intradayScanStore.ts`, outside the window. A stored scan goes on too. If a pass was not heard, the section says that matches are missing.

**Show** opens the match on its own 5 or 15 minute time frame, with its bar in the middle. Each save of a feed has open intraday charts read again and jump to the newest bar; a chart that was opened from a match comes back to it, until the user moves it or picks another symbol or time frame. Daily results still go to the daily chart.

**Skipped, not evaluated and failed symbols** are listed in the section, drawn by the Warnings component. The Warnings section and its number stay for daily scans.

**Bar times** are in the market time zone of the Intraday settings of each exchange name, which the column title names.

**Saved** with the Scanner workspace: Stored or Live, time frame, symbols, watchlists, bars, rules and the three numbers. Workspaces from before load as they are and get the defaults: every rule except day high and day low, which match again and again on a day with a trend. Results are not saved.

## What did not change

Daily, Run, Results, Alerts and Warnings; their saved settings, matches, scores and cache; imports, the live feed and its saving, price files, database tables and Rust. No dependency was added. No market is named in the new code.

## Known limits

- No alerts, and no results on a bar that is still forming. These are later parts.
- The chart draws no mark on the bar. Scanner marks are switched off on intraday charts.
- A late tick can change the numbers of a match that still stands. The backend does not tell that, so the live list keeps the first numbers.
- Results of another database can be read, but not shown on the chart.
- A day that is replayed again under the same exchange name is found whole by the first pass. The section says to delete that copy first. At full speed a replay can end before a second pass.
- The rules can be changed for a stored scan while a live scan runs. The live scan goes on with the rules it was started with.

## Files

- New: `src/components/ScannerIntradaySection.tsx`, `src/features/scanner/intradayScan.ts`, `src/features/scanner/intradayScanStore.ts`, `src/features/charts/openIntradayMatch.ts`, and five test files.
- Changed: `src/components/ScannerWindow.tsx`, `src/features/scanner/scannerWorkspace.ts`, `src/types/desktop.ts`, `src/platform/types.ts`, `src/platform/tauriDesktop.ts`, a comment in `src/features/charts/intradayChartToolRules.ts`, and `dailyScanDS1.test.ts`, which fixes the list of sections.

Backup, in the worktree `scanner-intraday-window`: `backups/pre_opencode_changes_20261224_154230_scanner_intraday_window`. Recovery: revert the change. An older version of the app ignores the new saved settings, and opens on Run when Intraday was the last section.

## Automatic checks, on Windows, with made-up data only

- Renderer typecheck: PASS.
- 52 new tests: PASS. The main ones:
  - The bridge sends the exact command names and fields, and hears the three events.
  - Live updates: first pass, new, withdrawn, a match that comes back, last pass, a new trading day of one exchange, a pass that was not heard, and a section that is shown again during a live scan.
  - With the real chart store: a match opens on 5m and on 15m with its bar in the middle, from a daily chart and from another intraday chart. It comes back to the bar after a feed's save, and not once the user has moved the chart.
  - Daily results still go to the daily chart.
  - Saved settings from before load unchanged.
  - Rule names, their order and their limits are the ones in the Rust sources.
- Component, Scanner, alert, signal, chart, intraday, workspace, app, platform and store tests: PASS (222 files, 2,030 tests, 1 skipped).
- The layout was looked at in a browser, with made-up results, at the size the Scanner opens with.
- Documentation references: FAIL on one older entry. `HANDOFF.md` names `tmp/fixtures/smooth-ui-qa-20261222/qa-report.md`, which is not in this worktree. It fails on `main` too.
- GitHub Actions on the pull request: PASS (renderer tests, typecheck, build).
- Not run: a broker feed, the full test suite on this PC. No Rust changed, so no Cargo test was run.

## Result in the application

Run by Claude on 24 December 2026 in build `20261224.161004` from commit `bf758a19` (SHA-256 of `EOD Chart.exe`: `4878F6CAC7722DF0A222B385E0AC40061FA8CE1A108C12DECE545E764781A13E`), on a copy of the intraday test database with a profile of its own. The copy holds 28 days of real BTCUSD ticks and NSE 1-minute bars. The live part was a 10× replay of 24 October 2026, not a broker feed.

| Check | Result |
| --- | --- |
| 1. Stored scan on 5m and 15m, Show | PASS. 100 and 43 matches, each scan in under 0.2 seconds. Show opened the match on its own time frame. The bar in the middle of the chart had the time and the close of the match. Symbols without a bar on the latest day, and rules without enough data, were named with the reason |
| 2. Live scan during a replay | PASS. New matches came with the saves. After the feed was stopped, one last pass was made. The matches are the ones the stored scan of the same day gives |
| 3. Closing the Scanner | PASS. It was closed over several saves. Opened again, it held the earlier matches and the ones found meanwhile |
| 4. Chart during a replay | PASS. The chart stayed on the match over a save. A chart that was moved by hand went to the newest bar at the next save |
| 5. Daily result | PASS. Show went from a 5m chart to the daily chart |

Also seen: settings saved before this section existed loaded; a live scan that is stopped and started again lists the earlier matches as "At start"; bar times and the column title followed a change of the market time zone from UTC to UTC+05:30 at once.

No match was withdrawn, because a replay has no late ticks. That is tested with made-up data only.

**Changed after the test**, not in that build: the Chart column has the color of the rest of the table, and locked number fields look locked.

**Good to know**

- The chart writes times on its own clock, which is the PC's local time unless another is chosen. The Scanner writes them in the market time zone. They differ when the two zones differ.
- A choice made less than about half a second before the Scanner is closed is not saved. This is so for all Scanner settings.

Evidence: `E:\TA Projects\EOD Charting Platform\tmp\fixtures\scanner-intraday-window-acceptance-20261224\` (`screens`, `tools`, the database copy and the profile).
