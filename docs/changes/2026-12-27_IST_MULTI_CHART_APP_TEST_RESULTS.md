# Several charts in one tab and the small fixes: test in the application — 27 December 2026 IST

Portable build `20261227.014421` from `f9a5145f` (the last commit of pull request #414). `main @ a7f4804d`, the merge of #409, #410, #412, #413 and #414, holds the same files. On the owner's word the test used the owner's own database and profile, not a copy. Minute data came from the database "Intraday Database Test".

## Results

| Area | Tested | Result |
| --- | --- | --- |
| Existing charts, tabs and the two layouts saved by name | Every chart is there | PASS |
| Restart | Two tabs with different grids and links are as they were | PASS |
| Grids | 2 to 10 charts; a grid with too few places is greyed; a larger one adds a blank chart | PASS |
| Tabs | Drag, rename, empty name, duplicate, close to the right, reopen whole | PASS |
| Charts of a tab | Add, close, maximize, move left, to a new tab, to another tab | PASS |
| A drawing | Is there after its tab is closed and reopened | PASS |
| Links | Symbol, Time frame and Crosshair act in their own tab | PASS |
| A watchlist as one tab | 5 symbols, and the first 10 of 50 | PASS |
| The menu of a chart in the bottom row | All of it is inside the window | PASS |
| A saved layout, and a database opened again | The charts of the tab shown are read first, one after another | PASS |
| Crosshair link switched off | No line stays | PASS |
| Old watchlist prices (UX-22) | One newer day imported for one symbol: the others are dimmed, with their date when the side panel is wide enough. After the undo they are as before, and the price file is the same byte for byte | PASS |
| 1m, 5m, 15m, 1h, and the Intraday Arrangement | Each opens one new tab | PASS |
| New tab from Market Movers, the scanner and a watchlist row | One tab with one chart | PASS |
| A scan cancelled during scoring (UX-24) | Says so, and keeps its matches | PASS |
| Replay at 10x with 10 charts | All charts follow, also after their tab was hidden | PASS |

**Speed:** with 10 daily charts at rest the application used 0% CPU. During the replay it used mostly 0 to 5% of one core, with short peaks to 40%, and 300 to 360 MB of memory.

**Copy of a minute chart that is still loading:** the copy showed its bars. The read was too fast to be sure that it was still running at the click.

## Third round: a time frame only when the symbol has the data (UX-26)

Portable build `20261227.024253` from `e9413db5`, the last commit of pull request #411. `main @ 60bab95d` holds the same files. The checks are those of the [change record](2026-12-26_IST_TIME_FRAME_BY_SYMBOL_UX_26.md).

| Check | Result |
| --- | --- |
| 1. Daily data only: 5s, 1m, 5m, 1h and 4h are dimmed and do nothing. The words of the tooltip were not looked at | PASS |
| 2. `5` and Enter, and 5 minutes from Ctrl+K, do nothing | PASS |
| 3. W, M and D | PASS |
| 4. A symbol with 1-minute bars: 5m and 1h work, 5s does nothing | PASS |
| 5. A symbol with ticks: 5s, 5m, 1h and D work; the other time frames were not tried | PASS |
| 6. A symbol without ticks picked on a 5s chart: Daily, with the message | PASS |
| 7. The chart of a replay opened before its first save waits, and fills | PASS |
| 8. Time frame link: charts with the data change, the others stay; nothing changes when the selected chart lacks it | PASS |
| 9. "1m, 5m, 15m, 1h" for a symbol without minute data: no tab, and a message | PASS |
| 10. Several charts that go back to Daily: one message. Tested with four charts linked by symbol, not with a watchlist | PASS |

## Found, not corrected

1. **The line of a linked crosshair stays** on the other charts when the pointer leaves the chart. When the tab is shown again, its price label can stand in the wrong place. The older code does the same. Corrected later that day, not yet tested in the application: [change record](2026-12-27_IST_LINKED_CROSSHAIR_LEAVES.md).
2. **The import window stays busy** for about 75 seconds after an import of one row that was stored in 94 ms, and as long after its undo. Corrected later that day, not yet tested in the application: [change record](2026-12-27_IST_IMPORT_REFRESHES_CHANGED_SYMBOLS.md).
3. A blank chart of a closed tab does not come back with the tab. A chart with a symbol does.

## Not tested

The one-time takeover of the two old app-wide links (both were off), scrolling a watchlist of 500 symbols, and the menu beside + by keyboard.

## Left behind

Two replay copies, `REPLAY:BTCUSD` and `REPLAY2:BTCUSD` (together under 0.2 MB), in "Intraday Database Test". They can be deleted in Intraday Settings.
