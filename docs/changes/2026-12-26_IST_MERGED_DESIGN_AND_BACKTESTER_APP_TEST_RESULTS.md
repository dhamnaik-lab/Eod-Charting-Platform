# Results in the application: design audit steps 1 to 17 and the drawn star — 26 December 2026 IST

Portable build `20261226.034226` (`EOD Chart.exe` SHA-256 `DD2E9D733CF516E11EF0461BFB352318C6C090F2A56092B38BA843F7BC761006`), built from `main @ 92b3bbd7`. It holds [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393) (design audit steps 1 to 17, with #388 to #392) and [PR #380](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/380) (drawn star). `main` before the merges was `67d2aadd`.

**The Backtester is not in this build and not in this test.** The owner left [PR #398](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/398) out on 26 December 2026. It is open and its branch is as it was (`30b78e5a`). The file name keeps the words the owner gave for it.

Of 49 checks in the six test lists, 46 pass, 1 fails and 2 were not tested. The one fault has a fix in a draft pull request. The start, the database, the charts, the saved tabs, a drawing and two indicators were the same after a restart.

Tested by Claude on copies only, with a profile of its own. The mouse and keyboard were driven over the debugging port of the app, and each check has a screenshot.

## Merges and checks before the build

- #393 merged as `cc1886fa`. #388 to #392 then showed as merged.
- #380: `main` was merged into its branch first (`1e7c921a`). Only `HANDOFF.md` clashed, and both texts were kept. Merged as `92b3bbd7`.
- Renderer typecheck PASS. Whole renderer suite PASS (4,550 passed, 1 skipped).
- `cargo test --lib -- native_scanner:: latest_closes` through `scripts/Invoke-EOD-SharedCargo.ps1` PASS (180 passed, 1 ignored). The filter `backtester::` was left out with #398.
- `npm run tauri:portable:win` PASS, 7.8 minutes. The portable app before it is kept in `tmp/fixtures/merge-test-20261226/previous-portable` (build `20261225.210651`).

## Start and restart

A copy of `EOD DATABASE` and a copy of the profile, with every database path set to a copy.

- **PASS.** The app starts, opens the database and draws a daily chart. The seven saved tabs are there. A 5m chart draws in the copy of the intraday test database.
- **PASS.** After a restart: the tabs in their new order, the 2 × 2 grid, a trend line, RSI and MACD, and the Scanner window in its place. What's New did not show a second time.
- The saved workspace of the owner held no drawing and no indicator, so one trend line and two indicators were added for this.

## The time frame on Ctrl+K: one fault

- **FAIL**, check 5 of [Time frames](2026-12-25_IST_TIME_FRAME_VISIBLE.md). In the daily database, Ctrl+K, `5m` and Enter opened the BSE symbol 1005MFL30, not a 5-minute chart. Ten symbols that contain "5M" stood above the entry "5 minutes". `> 5m` opened the 5-minute chart. In the intraday test database, which has no such symbol, `5m` and Enter passed. Screenshot `53-ctrl-k-5m.png`.
- **Fix, not merged and not built:** [PR #401](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/401), draft. A time frame typed by its short text stands above the symbols.

## Intraday day change ([change record](2026-12-25_IST_INTRADAY_DAY_CHANGE.md))

1. **PASS.** BAJAJ-AUTO: +51.00 (+0.49%) on D, 5m, 1h, 7m and 1m. NIFTY and BANKNIFTY: the same on D and 5m. BTCUSD: the same on D, 5m, 1h and 100 ticks.
2. **PASS.** The change says "Change since the close of 2026-10-29" for 30 October.
3. **PASS.** NIFTY and BANKNIFTY on 5m show a change.
4. **PASS.** A replayed day that fell 0.24% and ended on a rising 1h bar: the last price tag is red.
5. **NOT TESTED.** No symbol of the test data has a split inside its intraday history.
6. **PASS.** In a 2 × 2 view the tile header, the legend and the crosshair panel show one change for one bar, in three tiles.
7. **PASS.** In a replay the change of the new day was measured from the close of the day before, and the daily chart showed the same.

## A live save keeps the view ([change record](2026-12-25_IST_LIVE_SAVE_KEEPS_VIEW.md))

A 10× replay of BTCUSD of 4 October 2026, saved under the exchange name REPLAY in the copy.

1. **PASS.** 1m, zoomed in and scrolled back: over two saves no "Loading" and the same bars.
2. **PASS.** At the newest bar: new bars came over two saves, with 112 bars on screen each time.
3. **PASS.** A selected trend line stayed on its bars and stayed selected over two saves.
4. **PASS.** Two stored charts in a 2 × 2 view did not change by one pixel over two saves.
5. **PASS.** A match of the live scan, opened with Show, stayed marked and on screen over three saves.
6. **PASS.** Check 1 again on a 100-tick chart and on a 7-minute chart.
7. **NOT TESTED.** Import opens the file window of Windows, which the debugging port cannot drive.

## The data label ([change record](2026-12-25_IST_DATA_STATUS_LABEL.md))

1. **PASS.** D: "End of day" with the newest day in the status bar, nothing new beside the symbol.
2. **PASS.** 5m: "Stored" in both places, with the time of the newest bar.
3. **PASS.** A click on the label opens the Live Feed and Replay window, as step 9 of the audit changed it. The list still says Intraday Settings.
4. **PASS.** "Replay" during the replay, "Stored" after Stop feed.
5. **PASS.** In a 2 × 2 view "Replay" on the replayed chart and "Stored" on the others.
6. **PASS.** Readable in Light and AMOLED Black, at 150% and at 880 px width.

## Time frames ([change record](2026-12-25_IST_TIME_FRAME_VISIBLE.md))

1. **PASS.** One symbol in two tabs shows "5m" and "D".
2. **PASS.** The tab follows the header at once.
3. **PASS.** In a 2 × 2 view each tile names its own time frame, at 100% and 150%.
4. **PASS.** Chart > Timeframe > 15 minutes changes the chart and moves the tick.
5. **FAIL.** See above.
6. **PASS.** With 17 tabs the scroll arrows show. With 11 tabs the names are cut and the time frames stay.

## Missing buttons and labels ([change record](2026-12-25_IST_MISSING_BUTTONS_AND_LABELS.md))

1. **PASS.** What's New shows once, with the intraday section first.
2. **PASS.** A 5m chart without intraday data has the message and "Import data", which opens the import window.
3. **PASS.** The time frame menu has the line with "Import data" at the top.
4. **PASS.** Getting Started has both buttons. "New database" opens the window "Create Database Folder" of Windows, which was closed again.
5. **PASS.** Scanner in the toolbar opens the Scanner.
6. **PASS.** On a stored 5m chart Adj is dimmed, Chart Patterns is dimmed with its reason, and Candlestick Patterns found 1,106 markers.
7. **PASS.** On D both are as before.
8. **PASS.** The toolbar is one row at 150% and wraps at 880 px.

## Design audit steps 6 to 17 ([change record](2026-12-26_IST_AUDIT_STEPS_6_TO_14.md))

1. **PASS.** A layout saved with a 2 × 2 grid brings the grid back from one chart.
2. **PASS.** Intraday and Daily arrangement, then back: charts, grid and buttons as before.
3. **PASS.** NIFTY 500 watchlist: a price and a change on every row, 348 rows seen while scrolling. TRITURBINE, UNIONBANK and VEDL equal their daily charts, with Adj on and off.
4. **PASS.** The label opens the window, a replay starts, "Open BTCUSD" opens its chart, and the live scan starts there.
5. **PASS.** `5` and Enter gives 5m, `1` `5` Enter gives 15m, `0` resets the view, and the symbol search shows no time frame box.
6. **PASS.** 1D, 5D and 1M on 5m, 1Y and All on D, and Go to date. The data hold 26 days, so the day was three weeks back, not months.
7. **PASS.** Large, Compact and Normal at 125% and 150%. One text is smaller than 11 px: the count on the bell, 9.5 px.
8. **PASS.** Alerts opens from the toolbar and switches between Daily and Intraday.
9. **PASS.** A tab is dragged, the middle button closes one, the Scanner opens in its place after a restart.
10. **PASS.** "New tab" on a scan result. In Market Movers a click opens at once, and Ctrl+click, the middle button and "+" open a new tab.
11. **PASS.** Draw shows the tick at Trendline and the keys on the right.
12. **PASS.** Light, then blue and orange candles, then Reset to Theme.
13. **PASS.** The menu has one light theme, "Light". A profile set to `classic-light-refined` started in Light.
14. **PASS.** All 55 tools have a drawn icon, in the dock, the ten lists and the favorites toolbar, sharp at 100% and 125%. After a drawing with the crosshair on, the crosshair is back.
15. **PASS.** The wheel changes nothing over the price scale and over the scales of RSI and MACD. Drag and double-click work on the price scale and on MACD. RSI has a fixed scale of 0 to 100, so a drag does nothing there, as before.

## What the owner asked to look at with care

1. **PASS.** Watchlist prices equal the last close of three daily charts.
2. **PASS.** The change on a 5m chart is measured from the close of the day before.
3. **PASS.** A live save in a replay keeps the zoom and the place.
4. **PASS.** One light theme. No text has a contrast below 3 to 1 in Light and in the four dark themes; the lowest is 3.66, the letters O, H, L, C of the legend.
5. **PASS.** Tool icons at 100% and 125%, and one button for cursor and crosshair. `X` and `C` work.
6. **PASS.** The wheel does nothing on a price scale. Hold and drag works.
7. **NOT TESTED** for the Backtester (left out). **PASS** for the Alerts window.
8. **PASS.** The star in a tool list switches a favourite on and off, and the favorites toolbar follows.

## Seen besides the checks

- In the watchlist at the usual sidebar width the "%" of a change is cut for prices above 1,000.
- In a window of 880 px with the sidebar pinned, a tile header of a 2 × 2 view loses the symbol name.
- The favorites toolbar opens over the time frame buttons in a window that has no saved place for it.
- The indicator window still has the typed stars ★ and ☆ and the 🔍.
- The crosshair panel showed an older bar after a save while the pointer was outside the chart. Seen once.
- A notice "Some 1-minute bars of BTCUSD are out of date with its ticks or the spike filter" stays on a replayed chart.

## Not tested

- The Backtester: its ten checks, and `backtester::` in Cargo.
- A split in intraday history, and an import of intraday data.
- A broker feed, so the labels Live, Delayed, Stale and Feed on.

## The actual data

- `EOD DATABASE` and `Intraday Database Test`: no file differs in size or time from before the test.
- The profile in Documents: `app-settings.json` and `database-registry.json` have the same SHA-256 as before. `logs/app-runtime.log` grew by 8 KB, because a portable build writes its log there, also in a test.

## Evidence

In the main folder: `tmp/fixtures/merge-test-20261226` (210 screenshots in `screens`, the tools, the database copies, the profile, the portable app from before; about 4.9 GB). An alert rule on RSI of VEDL was made by a wrong click, in the copied profile only.

## To go back

- The app: copy `tmp/fixtures/merge-test-20261226/previous-portable` over `release/tauri-portable-win/EOD Chart Portable`.
- A merge: on a branch, `git revert -m 1 92b3bbd7` for #380 or `git revert -m 1 cc1886fa` for #393.
