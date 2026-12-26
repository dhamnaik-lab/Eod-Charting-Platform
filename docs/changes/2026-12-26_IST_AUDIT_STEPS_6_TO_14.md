# Design audit, steps 6 to 14 (UX-06 to UX-14) — 26 December 2026 IST

**Status:** merged on 26 December 2026: [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393), then [PR #400](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/400) and [PR #404](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/404) for the later points. All 18 checks below pass in the application, the last one in build `20261226.142023` ([results](2026-12-26_IST_MERGED_DESIGN_AND_BACKTESTER_APP_TEST_RESULTS.md)). The text below was written before the merge.

On the branch `claude/audit-steps-6-14`, on top of [PR #392](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/392), as [PR #393](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/393). It holds steps 1 to 5 as well, so it can be built and tested alone. Not tested in the application. TypeScript, and one new read in Rust. The owner asked for all remaining steps of the design audit of 25 December 2026 at once, to test them together.

## What changed

**6. Saved layouts keep their grid.** A named layout stores the grid it was saved with (`tilePreset`, optional) and brings it back. A layout saved earlier has none and keeps the grid on screen, as before. The saved format was only extended.

**7. Arrangements.** View > Arrangement, the Layout Manager and Ctrl+K have Daily (one daily chart; buttons 5m, D, W, M) and Intraday (5m large, 15m and D beside it; buttons 1m, 5m, 15m, 1h, D), and Back to My Arrangement. No open chart is changed or closed. A chart that an arrangement added is closed on the way back only when nothing was drawn on it. New grid preset "1 + 2 (one large)".

**8. Watchlist prices.** Each row shows the last price and the day change, also for a symbol without an open chart. The rows on screen are read in one request, `get_latest_closes`, by the same page read as the daily chart: the same price mode, the same choice of daily file, the same adjustments. They are read again after an import, a sync or a feed's save, at most every 3 seconds. The small change bar needs a sidebar of 310 px now, to make room for the price.

**9. One window for the live feed.** Chart > Live Feed and Replay: how the feed stands, start and stop of a replay, a button for the chart of each symbol, and the live scan with the rules chosen in Scanner > Intraday. The label in the status bar opens it. Intraday Settings and the Scanner link to it in place of a copy of their own.

**10. Time frames and dates.** With the chart focused, `5` and Enter opens 5 minutes, `2h` 2 hours, `3M` 3 months. `0` alone still resets the view. Beside the zoom buttons are date ranges that fit the time frame, and "Go to date", which reads older intraday pages until the day is there. A new tab starts on the time frame of the chart shown before. A new install gets the buttons 5m, 15m, 1h, D and W; a profile that has a database keeps its own.

**11. Text size.** The toolbar, tabs, sheet tabs, tile headers, chart controls and status bar follow View > UI Density. No text there is below 11 px; the smallest was 8.5 px.

**12. One Alerts window** with Daily and Intraday. "Show alerts" on a message opens the intraday list. The Scanner keeps its own view of the same list.

**13. Tabs, windows, menus.**

- Tabs are dragged into order, or moved from their right-click menu. The middle button closes a tab, and every tab has a close button under the pointer.
- A window opens where it was left. Only a move or a resize by hand is remembered (`eod-chart.window-places.v1`, on this PC).
- A scan result has "New tab" beside "Show". A row of Market Movers opens at once; Ctrl+click, the middle button or the "+" opens a new tab, where a double click did.
- The menus show their keys, and the Draw menu ticks the picked tool.

**14. Colors, icons, light themes.**

- Warning text in the light themes is darker (`#92400e`). It had a contrast of 4.1 to 4.5 on the darkest panel and has at least 5.7 now.
- Settings > Chart Colors has "Use Blue and Orange Candles". The colors of today stay the default.
- Drawn icons in the color of the text replace the emoji in Ctrl+K, for minimized windows, in the Scanner presets and on the notification bell. An emoji named by a plugin is drawn too when it is known.
- Classic Light was merged into Classic Light Refined. Step 15 below then left one light theme.

## Four more changes, asked for by the owner on 26 December 2026

**15. One light theme.** Deep Light stays, with its colors, and is called "Light". Its ID in saved settings is still `deep-light`. Whoever used Classic Light or Classic Light Refined gets it, and so does System on a light PC. The special sidebar buttons of Classic Light Refined went with that theme.

**16. Tool dock.** Each of the 55 tools has a drawn icon of 18 px (`DrawingToolIcon.tsx`). 45 were typed characters of 13 px, and Pitchfork and Pitchfan both read "PF". The buttons keep their size. The favorites toolbar and the tool lists show the same icons. After the merge the owner found the lines a little bold: they are now 1.2 px, not 1.4 px, and the points have a radius of 1.5 px, not 1.7 px. The size stays 18 px.

One button holds cursor and crosshair. They differ only in the guide lines, and `X` and `C` work as before. After a drawing, or a change of symbol, the chart goes back to the one used last, where it went to the cursor. Esc puts a tool down first, and turns the crosshair off when no tool is picked. A text can be edited with a double-click in crosshair mode too.

**17. The wheel over a price scale does nothing**, on the price pane and on indicators. Hold and drag stretches a scale, and a double-click resets it, as before. The wheel over the chart still zooms.

**18. Arrow buttons in the tool dock.** Added after the merge, on the owner's word. While the tools do not fit in the height of the window, an arrow button stands above and one below them, as on the chart tabs. A click scrolls by half of the shown tools. A button is grey when there is no more that way. The wheel scrolls as before. The button that collapses the dock now stays in its place while the tools scroll.

**19. Four small faults seen in the application test** of 26 December 2026. In a watchlist nothing is cut at the right edge any more: a row with a long price drops its sparkline and bar first, and then the %. At the usual width of 280 px a price up to 99,999 keeps its %; above that a wider sidebar shows it. The header of a tile narrower than 440 px leaves out the exchange and the change in price, and keeps the symbol, the time frame, the price and the %. The favorites toolbar opens at the top right of the charts when it was never moved, not over the time frame buttons. The count on the bell is 11 px, not 9.5 px.

**20. After the second application test** of 26 December 2026. An open list of the tool dock closes when its button scrolls out of sight. The favorites toolbar goes back to its place when a window that was narrow for a moment is wide again; only a drag changes the place that is kept. The test `intradaySettingsDailyChart.test.ts`, which failed now and then in a run of the whole suite, waited a fixed 25 ms for a read that the store starts by itself. It now waits until the chart shows the expected close, 8 seconds at most, and checks after that that no older one follows. The application code it covers is not changed.

## Decisions taken

The audit left these open. Each keeps today's behavior as the default.

1. "Link symbol across grid" is not switched on by an arrangement, because it changes every open chart.
2. Existing profiles keep their time frame buttons.
3. The Scanner keeps its Alerts view beside the new window.
4. Blue and orange is a choice, and changes the candles only, not the red and green of text.

## Known limits

- The close of a watchlist row is the close of the daily bar. For a symbol that only has imported intraday data it is that of the daily bar built from it, so it moves with the saves of a feed, about once a minute, and not with each tick.
- "Go to date" on a small time frame reads page after page, up to 250,000 bars. If the day is further back, the oldest day held is shown and named.
- A narrow chart leaves the date ranges out below 860 px and "Go to date" below 420 px.
- The live scan started from the new window uses the rules as the Scanner saved them last.

## Files

- New in Rust: `src-tauri-shell/src/database/eod_data/latest_closes.rs`. Changed: `eod_data.rs`, `database.rs`, `main.rs`.
- New in TypeScript: `src/components/` `LiveWindow`, `IntradayAlertsView`, `ChartDateBar`, `TypedTimeframeBox`, `common/LineIcon`, `DrawingToolIcon`; `src/features/charts/` `chartArrangement`, `chartDateNavigation`, `typedTimeframe`, `openInNewTab`, `showIntradayMatch`; `src/features/app/chartArrangementActions.ts`; `src/features/watchlists/watchlistCloses.ts`; `src/store/windowPlaces.ts`.
- Removed: the themes `classic-light` and `classic-light-refined` from `themePalettes.json`, `theme-boot.js` and `index.html`.
- Changed for steps 15 to 17: `ChartToolDock`, `FavoriteToolsToolbar`, `Sidebar`, `ChartCanvas`, `uiStore`, `ChartWheelInput`, `ChartEngine`, `themeService`, `global.css`.
- Tests: new files for UX-06 to UX-16. Tests that pinned a list or a place that changed on purpose were updated: the presets, the theme IDs, the close button of tabs, the target of "Show alerts" and the entry of the live feed.

No backup under `backups/` was made: the change was written in a fresh clone on Linux, and the branch holds the state before it.

## Checks

The packages of the project were not installed where this was written. The typecheck, the renderer test suite, the build and the Rust checks and tests run in the CI of the pull request.

## Windows checks

1. **Layouts:** put four charts in a 2 × 2 grid, save it as a named layout, go to one chart, and load the layout. Expect the grid.
2. **Arrangements:** View > Arrangement > Intraday, then Back to My Arrangement. Expect your charts, grid and buttons as before.
3. **Watchlist:** open a watchlist of more than 50 symbols that have no chart open. Expect a price and a change on every row, also after scrolling. Compare three rows with their daily charts, with Adj on and off.
4. **Live feed:** click the label in the status bar of an intraday chart. Start a replay, open a chart from the window, and start the live scan there.
5. **Typed time frame:** click a chart, type `5` and Enter, then `1`, `5`, Enter. Type `0` and expect the view to reset. Type in the symbol search and expect no time frame box.
6. **Dates:** on 5m press 1D, 5D and 1M, then the calendar button and a day some months back. On D press 1Y and All.
7. **Text size:** View > UI Density > Large, then Compact. Look at the toolbar, tabs, tiles and status bar, also at 150%.
8. **Alerts:** toolbar > Alerts, and switch between Daily and Intraday.
9. **Tabs:** drag a tab, close one with the middle button. Move and resize the Scanner, close the application, start it and open the Scanner again.
10. **Results:** in the Scanner press "New tab" on a result. In Market Movers click a row, then Ctrl+click one.
11. **Menus:** open Draw with the trendline picked. Expect a tick and the keys on the right.
12. **Themes:** look at Light, and at Settings > Chart Colors > Use Blue and Orange Candles, then Reset to Theme.
13. **One light theme:** open the theme menu. Expect one light theme, "Light". If a Classic Light was in use before the update, expect Light on the first start.
14. **Tool dock:** look at each icon, in the dock, in the lists behind the corners and in the favorites toolbar. Draw with the crosshair on. Expect the crosshair again after the drawing.
15. **Price scale:** turn the wheel over the price scale and over an indicator's scale. Expect no change. Hold and drag both, then double-click them.
16. **Arrow buttons of the tool dock:** make the window low. Expect an arrow above and below the tools. Click both, turn the wheel over the tools, open the list behind a corner and scroll with it open. Make the window high again. Expect no arrows.
17. **Small faults:** in a watchlist with prices above 1,000 expect the whole % at the usual width, and the sparklines after dragging the sidebar wider. In a 2 × 2 grid in a narrow window expect the symbol in each tile. Show the favorites toolbar in a profile where it was never moved.
18. **Tool dock and favorites toolbar:** in a low window open the list behind a corner and scroll until its button is gone. Expect the list to close. Put the favorites toolbar at the right side, make the window narrow and wide again. Expect the toolbar at its place.
