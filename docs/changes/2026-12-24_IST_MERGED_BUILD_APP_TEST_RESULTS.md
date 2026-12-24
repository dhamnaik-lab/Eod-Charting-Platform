# Results in the application: drawings, Width field and alerts — 24 December 2026 IST

Portable build `20261224.222935` (`EOD Chart.exe` SHA-256 `08AABB63D32534695921F4D1434AFAC38401864CC819773B140B0F20FDAA0A34`), built by the owner from `main @ 50365b77`. It holds [PR #360](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/360) (drawings and Width field) and [PR #356](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/356) (alerts from the live scan). All five drawing checks and the short alerts check pass. No new fault was found.

Tested by Claude on copies only, each with a profile of its own. The mouse and keyboard were driven over the debugging port of the app. The actual databases and settings were not changed.

## Drawings and the Width field ([change record](2026-12-24_IST_LIVE_DRAWINGS_AND_WIDTH_FIELD.md))

A copy of `EOD DATABASE`, symbol INFY, daily, with all patterns and History: 140 live drawings on the chart.

1. **PASS.** A trend line across live patterns was found at all 79 places tried. Before the repair it was 0 of 79. At 76 of them a live box, level line, trend line, label or map marker lay on top. All 12 real clicks selected the line. A drag moved the line, and the chart stayed.
2. **PASS.** A click on a map marker showed its pattern. Two markers were tried.
3. **PASS.** A drag from inside a live box moved the chart, and the box kept its dates.
4. **PASS.** With the preview of Auto Draw over the whole line, the line was found at all 79 places. All five real clicks selected it. A drag on the preview moved the chart.
5. **PASS.** XABCD, Fibonacci Retracement and trend line: no field is covered, as the window opens and at its narrowest (560 px). A new Width was clicked, typed and saved for each, and shows on the chart.

## Alerts from the live scan ([change record](2026-12-24_IST_SCN_INTRADAY_ALERTS.md))

A copy of the intraday test database, with a 10x replay of BTCUSD of 24 October 2026. A short check, because the five full checks passed before the merge.

- **PASS.** The first pass gave no alert. Three new matches in one pass gave one message and one tone.
- **PASS.** With the Scanner closed, the next alert came, and its button opened the history.
- **PASS.** After a restart, all six alerts were in the history and in the settings file.
- **PASS.** The replayed copy was deleted and the same day was replayed again. Its first three matches came again as "New" and gave no alert.
- **PASS.** Show opened the bar of an alert. The daily alert rules, their history and their record of checked days were the same as before.

## Not tested

A broker feed, withdrawn alerts, and alerts for watchlists.

## Evidence

In the worktree `rights-step-3-complete-notice-7d7be5`: `tmp/fixtures/merged-app-test-20261224` (screens, tools, database copies, profiles; about 750 MB).
