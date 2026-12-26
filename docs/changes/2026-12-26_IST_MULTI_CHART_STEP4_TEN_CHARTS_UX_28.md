# Several charts in one tab, step 4 of 4: up to 10 charts, and a watchlist as one tab (UX-28) — 26 December 2026 IST

On the branch `claude/multi-chart-step4-ux-28`, in one draft pull request. Not merged and not built when this was written. TypeScript and one CSS rule; no Rust was changed and no package was added.

**The branch stands on step 3.** It was started from `claude/multi-chart-step3-ux-27` at `0294bf68` ([change record](2026-12-26_IST_MULTI_CHART_STEP3_LINKS_UX_27.md)). The order of merging is: the small fixes, step 1, step 2, step 3, this step. This branch holds all of them, so one build from it shows everything.

## Where this stands

Step 4 is complete: code, tests and notes. Its draft pull request is #414; all its GitHub checks passed. With it the four steps of "several charts in one tab" are built. None is merged. Steps 2 to 4 were not tried in the application.

**What to build:** the last commit of this branch. It holds the small fixes and all four steps. In the main folder: `git fetch origin`, `git checkout --detach origin/claude/multi-chart-step4-ux-28`, `npm run tauri:portable:win`, and afterwards `git checkout main`. `--detach` is needed while a worktree holds the branch.

## Corrections after review (27 December 2026)

A review by reading found five faults. None loses a chart, a drawing or a sheet. The first is corrected on the small fixes branch and merged up; the other four are corrected on this branch only, so a build of an earlier step still has them.

1. **Old watchlist prices after a CSV import (UX-22):** see the [record of the small fixes](2026-12-26_IST_SMALL_FIXES_UX_21_TO_24.md).
2. **The menu of a chart low on the screen ran below the window.** It was placed as if it were 40 px high. It is now moved up or left by its real size once it is drawn (`TileHeader.tsx`, `chartTabContextMenuLayout.ts`).
3. **Opening a saved layout read the daily bars of every chart of every tab at once.** Now, as at startup, only the charts of the tab shown are read, one after another, the selected one first. The other tabs are read when they are selected (`chartTabSessionController.ts`).
4. **A copy of a minute chart that was still loading stayed on "Loading".** The running read belongs to the original. The copy now reads its bars itself (`copyChartTab` in `chartTabWorkspaceService.ts`). This fault is older than the four steps.
5. **Switching the Crosshair link off left the last followed line** on the other charts. It is now taken away (`ChartCanvas.tsx`).

Tests were added to `chartTabContextMenuLayout.test.ts`, `tabsHoldChartsUX26.test.ts` and `chartTabLinksUX27.test.ts`. They run in the checks of the pull request; nothing was tried in the application.

To check in the application, beside the list below:

- In a tab with 10 charts, open the menu of a chart in the last row: all of it is inside the window.
- Open a saved layout with several tabs of several charts: the tab shown loads first, and another tab loads when it is selected.
- Choose 1m on a chart and press + at once: the copy loads too.
- Link the crosshair, move over one chart, then switch the link off: no line stays on the other charts.

## What changed

### A tab holds up to 10 charts

- **The limit is 10** (was 6). "Add chart" is greyed at 10 and says "A tab holds at most 10 charts."
- **Four new grids:** 3 × 2, 4 × 2, 3 × 3 and 5 × 2, named columns by rows, for 6, 8, 9 and 10 charts. They are in the bar of a tab, in View > Layout Mode and in Chart Layouts.
- **Auto-Tile goes up to 10:** 7 charts as four above and three below, 8 as 4 × 2, 9 as 3 × 3, 10 as 5 × 2.
- **A narrow window gets fewer columns.** No chart is made narrower than 240 px: a grid takes fewer columns instead, down to one. With fewer columns than the grid asks for, or with more than 6 charts, a row is at least 200 px high and the grid scrolls. So a chart never gets unusably small.
- The grids and the automatic grid for up to 6 charts are laid out as before at the widths of before.

### The header of a small chart

- **A chart narrower than 320 px** shows only the symbol, the time frame, the change in percent and one menu button (⋯). The price, maximize and close give way.
- **The menu holds the rest:** Maximize chart (or Restore tiled charts), Close this chart, Move left, Move right, Move to a new tab, and the other tabs under "Move to another tab". It has these entries at every width.
- It goes by the width of the header itself, as the narrower form of UX-19 does (a CSS container query on `.eod-tile-header`).

### A watchlist as one tab

- **"Open as one tab"** is a button in the header of the watchlist panel, and "Open Watchlist as One Tab" is in the right-click menu of a watchlist row.
- It opens the **first 10 symbols in the order shown** (the sorting of the panel counts), each as a chart of one new tab.
- The charts are on the **time frame of the selected chart**. The tab is **named after the watchlist**, with **Time frame and Crosshair linked** and the automatic grid.
- **With more than 10 symbols** a message says, for example, "NIFTY 50 has 50 symbols. The first 10 were opened as one tab."
- **An empty watchlist:** the button is greyed, and its tooltip says that there are no symbols to open.

### Loading

- **The charts of a tab are read one after another,** the selected one first.
- **Reading stops when the tab is closed or another tab is selected.** The charts that were not read yet are read when their tab is shown again.
- **Minute charts too.** Before, every minute chart on screen started its first read at once. Now they read their first bars one after another, the selected chart first.

### Speed: no chart is drawn again without need

- **Scrolling or zooming one chart draws only that chart again.** Before, the whole row of charts was drawn again by React on every step of a scroll, because the screen drew all charts in one piece. Each chart of a tab is now its own piece (`ChartTile`), drawn again only when something it shows has changed.
- **Moving the crosshair draws no chart again,** with the Crosshair link off or on. With the link on, each other chart only moves its crosshair line, through its engine. Before, a linked crosshair made every chart's React tree draw again on each bar the pointer passed.

### Corrected from step 2

- **The menu of a chart's header is now drawn on the page itself** (a portal), as the other menus inside charts are. In step 2 it was drawn inside the header. The header is a size container and a chart cuts off what stands outside it, so that menu could have been placed wrongly or cut off. This was found by reading the code; it was not seen in the application, because no build of step 2 was tried.

## Decisions made while building

1. **A grid is named columns by rows,** as 2 × 1 (side by side) and 1 × 2 (stacked) already are. So 5 × 2 is five columns and two rows.
2. **Auto-Tile shows 9 charts as 3 × 3,** not as five above and four below.
3. **The least width of a chart is 240 px and the least row height 200 px.** They are two constants in `chartAutoTileLayout.ts`.
4. **The small header starts below 320 px.** The narrower form of UX-19 still starts below 440 px.
5. **The menu of a chart has Maximize and Close at every width,** not only in a small chart. A menu drawn on the page cannot follow the width of the header.
6. **The grid preference of before the tabs still knows only its five grids** (`normalizeTilePresetBeforeTabs`). It could never hold one of the new ones.
7. **A workspace from before the tabs is still read with six charts on screen for Auto-Tile.** That is what was on screen then.
8. **Reading one after another holds for every tab,** not only for a watchlist tab. A tab of four minute charts also reads them in turn.
9. **The message for more than 10 symbols** names the watchlist and its number of symbols.
10. **The button is "Open as one tab"; the menu entry is "Open Watchlist as One Tab",** because the menu belongs to one symbol.

## Not changed

- Steps 2 and 3: tabs, links, reopening, saving. The saved workspace stays version 1; a new grid is one more value of the field `grid` of a tab.
- Stored prices, sheets, alerts, Undo and Redo, scanner results, the Backtester. Drawing ids.
- Rust. No new packages. No scalping tab, option contracts or broker work.

## Files

- **New:** `src/components/ChartTile.tsx`, `src/features/watchlists/watchlistTab.ts`.
- **New tests:** `src/features/charts/__tests__/tenChartsUX28.test.ts`, `src/components/__tests__/chartTileDrawsUX28.test.ts`.
- **Changed:** `src/features/workspace/chartGroups.ts`, `src/features/charts/` (`chartAutoTileLayout.ts`, `chartLayoutPresets.ts`, `chartTabSessionController.ts`), `src/features/app/` (`appMenuModel.ts`, `uiPreferences.ts`), `src/store/chartStore.ts`, `src/RootApp.tsx`, `src/components/` (`ChartCanvas.tsx`, `ChartGroupBar.tsx`, `TileHeader.tsx`, `Sidebar.tsx`), `src/styles/global.css`.
- **Notes:** this record, `HANDOFF.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`, `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`, `FILE_INVENTORY.md`.

## Existing tests that were changed, and why

| Test file | What changed | Why |
| --- | --- | --- |
| `chartLayoutPresetsD1.test.ts` | The list of presets has the four new grids. | New grids. |
| `chartTabRowUX26.test.tsx` | The limit message says 10. The menu of a chart starts with Maximize and Close. The click rule of a chart is read from `ChartTile.tsx`. | The limit is 10; the small header's menu; each chart is its own piece. |
| `tabsHoldChartsUX26.test.ts` | "Add chart up to the limit" fills the tab to whatever the limit is. The minute chart test waits between reads. | The limit is 10; charts read one after another. |
| `chartTabLinksUX27.test.ts` | One line of source text of the crosshair that is followed. | The crosshair is followed without a draw. |

`uiPreferences.test.ts` and `chartAutoTileLayout.test.ts` pass unchanged: the old grid preference still refuses `3x3`, and up to six charts Auto-Tile is as before.

## Checks

Run on the owner's PC on 26 December 2026, in a worktree of the branch, with the packages of the main folder.

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite (`vitest run --exclude tmp/**`) | PASS: 525 files and 4,992 tests passed, 1 skipped |
| Rust checks | Not run: no Rust was changed |
| The owner's own layouts | PASS: the 29 checks again, from the same copy |
| GitHub checks | PASS: all 8 checks of pull request #414 at `c70fa451` |
| In the application | Not run; needs a rebuild |
| Speed in the application | Not measured; how to measure is below |

What the 62 new tests cover:

- **7, 8, 9 and 10 charts in each of the nine grids:** a grid without a place for each chart is refused; the others are taken, filled with blank charts, and every chart has a place at five window widths from 1920 px down to 300 px, never narrower than the least width; the grid is saved and read back.
- **The limit of 10,** the four new grids, the View menu, Auto-Tile for 7 to 10 charts at three widths, and that up to six charts everything is as before.
- **A watchlist with 0, 3, 10 and 50 symbols:** the order, the time frame, the name, the links, the message for more than 10, nothing for none.
- **Loading:** one read at a time, the first chart first; a tab closed while it loads; another tab selected while it loads, and the rest read when the tab is shown again; the same for minute charts in the real store.
- **The small header:** what gives way, what stays, and the menu that holds the rest.
- **The count of draws,** below.

### The test that counts draws

`chartTileDrawsUX28.test.ts` puts 10 charts in one tab of the real store and counts, for each chart, how often React would draw it again. It uses the same two functions as the screen: `buildChartTileProps` builds what a chart is given, and `chartTilePropsEqual` decides whether it is drawn again.

| What is done | Charts drawn again |
| --- | --- |
| 60 steps of a scroll on one chart | That chart 60 times, the other nine 0 times |
| 20 steps of a zoom on a chart that is not selected | That chart 20 times, the other nine 0 times |
| 80 moves of the crosshair, Crosshair link off | No chart |
| 80 moves of the crosshair, Crosshair link on | No chart |
| Another chart of the tab is selected | The two charts whose selection changes, once each |
| A drawing and an indicator are added | The one or two charts they are added to, once each |

**What it does not measure:** the time a frame takes, and what the chart engine paints on its canvas. The project has no browser in its tests. That is measured in the application, as follows.

### How to measure the speed with 10 charts and a replay

On the owner's PC, with a build of this branch and a **copy** of a database that has minute data.

1. Open Task Manager (Ctrl+Shift+Esc), tab Details. Add the column "CPU". The app is `EOD Chart` and its helper processes named `msedgewebview2`.
2. **One chart, at rest.** Open one minute chart. Note the CPU of the app and its helpers over 20 seconds without touching it.
3. **Ten charts, at rest.** Open a watchlist with "Open as one tab" while a 5m chart is selected. Wait until all ten charts show their bars. Note the CPU again over 20 seconds. It should be close to the first number.
4. **The crosshair.** Switch the Crosshair link of the tab off. Move the pointer back and forth over one chart for 20 seconds. Note the CPU, and whether the crosshair follows the pointer without lag. Switch the link on and repeat: the other nine charts now move their line, so the CPU is higher, but the crosshair under the pointer must still follow without lag.
5. **The scroll.** Drag one chart left and right for 20 seconds. Note the CPU and whether the drag is smooth. Compare with the same drag on the single chart of step 2: it should feel the same, because the other nine charts are not drawn again.
6. **A replay.** Open Live Feed and Replay and start a replay of a day at a fast speed, with the ten-chart tab shown. Note the CPU over one minute and whether the charts keep up. Then show a tab with one chart and note the CPU again: the ten charts in the hidden tab read nothing while they are hidden.
7. Write the numbers down beside the build they were measured on. The same seven steps on a build of `main` give the numbers to compare with.

A frame time can also be read with the developer tools of the web view, where a build has them: Performance, record 10 seconds of step 4 or 5, and read the length of the longest tasks. Under 16 ms for each frame is smooth.

## Backups

In the worktree, `backups/`: `pre_opencode_changes_20261226_223143_ux28_ten_charts_watchlist_tab` and `pre_opencode_changes_20261226_223702_ux28_preferences_sidebar`.

## Risks to watch

- **Ten minute charts in memory.** Each holds its own bars. A tab that is not shown reads nothing new, but keeps what it read.
- **One slow read holds the others back.** Minute charts read their first bars in turn. If one read took very long, the charts after it would wait. A read that fails does not block the next one.
- **A crowded bar.** With nine grids, three links and Add chart, the bar of a tab takes a second line on a narrow window.
- **The watchlist header.** The new button stands beside Compact and Comfortable. On a side panel of the usual width the header takes a second line.
- **Small charts.** At 240 px a chart is small. The least sizes are two constants and easy to change after a look in the app.
- **The draw count is a count, not a time.** The speed is not measured yet.

## To check in the application after a rebuild

1. Add charts to a tab up to 10. The eleventh is refused, and the button says why.
2. With 7, 8, 9 and 10 charts, choose each grid in the bar: Auto, 3 × 2, 4 × 2, 3 × 3, 5 × 2. A grid with too few places is greyed. Every chart shows its bars.
3. Make the window narrow, and drag the side panel wide. The grid takes fewer columns and scrolls; no chart is too small to read.
4. In a small chart the header shows the symbol, the time frame, the change in percent and ⋯. The ⋯ menu maximizes, closes and moves the chart, and is never cut off.
5. In the watchlist panel, press "Open as one tab" on watchlists with 3, 10 and more than 10 symbols, and on an empty one. Check the order, the name of the tab, the time frame, the two pressed links, and the message.
6. The same from the right-click menu of a watchlist row.
7. Open a watchlist of 10 as one tab on a minute time frame, and at once select another tab. Go back: the charts that were empty load now.
8. Open such a tab and close it while it loads. Nothing goes on loading; Ctrl+Shift+T brings the tab back.
9. With the Time frame link of a watchlist tab on, press a time frame button: all ten charts change.
10. The seven steps of "How to measure the speed" above.
11. Close the app with a tab of 10 charts on the 5 × 2 grid and start it again: the tab is as it was.

## Where the four steps stand, for a new session

- **Branches, each from the one before:** `claude/small-fixes-ux-21-24`, `claude/multi-chart-step1-ux-25`, `claude/multi-chart-step2-ux-26`, `claude/multi-chart-step3-ux-27`, `claude/multi-chart-step4-ux-28`. Each has a draft pull request to `main`.
- **Not in this stack:** the pull request "A time frame works only when the symbol has the data". It stands on the small fixes only. It changes `chartStore.ts` (how a time frame is set), `chartStoreTypes.ts`, `chartIntradayBarsService.ts`, `menuCommandRouter.ts`, `ChartCanvas.tsx` and `CommandPalette.tsx`, which this stack changes too. Joining the two needs care.
- **Open from the app test of step 1:** after a manual CSV import of one newer day, the other watchlist rows of that exchange show no dimmed price with a date (UX-22). It belongs to the small fixes.
- **Next after the merges:** the scalping tab, after the live broker work.
