# Results in the application: undo and redo — 25 December 2026 IST

Portable build `20261225.001259` (`EOD Chart.exe` SHA-256 `0B7EAA8779FA14D5C25E6FC8390335500CFD1C22EF6D476767C7F323BE031AEE`), built by the owner from `main @ 13ebfebe`. It holds [PR #361](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/361) (drawings and alerts) and [PR #363](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/363) (indicators). **All 21 checks pass.** One older fault was found: a text cannot be typed on the chart.

Tested by Claude on the actual profile and `EOD DATABASE`, as the owner asked, in chart tabs of its own, with INFY and TCS. The mouse and keyboard were driven over the debugging port of the app.

## Drawings ([step 1](2026-12-24_IST_UNDO_REDO_STEP1_DRAWINGS.md))

1. **PASS.** A trend line was moved. `Ctrl+Z` put it back, `Ctrl+Y` and `Ctrl+Shift+Z` moved it again.
2. **PASS.** A trend line, a horizontal line and a rectangle were cleared and came back in the same order, with the button and with the Draw menu.
3. **PASS.** Six drawings of Auto Draw went with one Undo. The user's own drawings stayed.
4. **PASS.** A line deleted on the daily chart came back on the weekly chart on its two weeks, and back on daily on its two days.
5. **PASS.** On another symbol Undo and Redo were grey. Back on the first symbol they worked.
6. **PASS, with help.** The text field closes by itself at once (see below). With the focus held in the field: `Esc` left no step, and a typed text was one step with its words.
7. **PASS.** `Ctrl+Z` in the symbol search and in the Scanner window did not change the chart. After a click elsewhere in the main window it worked.
8. **PASS.** With one point of a trend line placed, `Ctrl+Z` did nothing. `Esc` cancelled the line.
9. **PASS.** After a restart the drawings were the same, and Undo and Redo were grey.

## Alerts ([step 2](2026-12-24_IST_UNDO_REDO_STEP2_ALERTS.md))

Read both in the Alert Manager and in the settings file.

1. **PASS.** Deleted from the Tool Dock: off, "Missing drawing". Undo: on. Redo: off.
2. **PASS.** The same with Draw > Delete Selected Drawing, Clear Drawings and "Clear all drawings".
3. **PASS.** An alert switched off by hand stayed off after delete and Undo.
4. **PASS.** The price of a horizontal line, and the two days of a trend line, followed a move and went back with Undo.
5. **PASS.** Cleared on a copied tab, the alerts stayed on. Cleared on the first tab too, they went off.

## Indicators ([step 3](2026-12-24_IST_UNDO_REDO_STEP3_INDICATORS.md))

1. **PASS.** An RSI with a taller pane came back with the same height.
2. **PASS.** Period 14 to 21, and back with Undo.
3. **PASS.** RSI, SMA and MACD were cleared and came back with one Undo, in the same order.
4. **PASS.** Line, MACD, line: three times `Ctrl+Z` took them back in the opposite order.
5. **PASS.** An RSI added on another symbol went with Undo. Undo was then grey until the first symbol was back.
6. **PASS.** The open settings of the RSI closed with `Ctrl+Z`.
7. **PASS.** The RSI pane was moved down and went back.

## Found

The fault below was repaired later the same day, see the [change record](2026-12-25_IST_TEXT_TOOL_FOCUS.md). The repair is not in this build.

**A text cannot be typed on the chart.** The Text tool opens its field, but the chart takes the focus back in the same click. The field then counts as left empty, and the text is removed. The build of 24 December, 10:41, from before the undo work, does the same. The code of the focus is older. Cause: `onMouseDownCapture` in `ChartCanvas.tsx` and the browser itself give the chart the focus after the field has it.

A cancelled text leaves no step, but it does clear Redo, as every new drawing does.

## State after the test

The test tabs, drawings, indicators and both test alerts were removed. The saved layout, all settings of both databases, the app settings with the alerts and their history, and the browser settings are the same as before, compared value by value. The app was closed.

## Evidence

In the worktree `scanner-slice-a-layout-46b439`: `tmp/fixtures/undo-redo-app-test-20261225` (screens, tools, the state before and after; 11 MB).
