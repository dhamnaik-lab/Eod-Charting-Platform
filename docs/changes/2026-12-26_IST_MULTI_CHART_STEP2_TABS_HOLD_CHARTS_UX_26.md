# Several charts in one tab, step 2 of 4: tabs hold charts (UX-26) — 26 December 2026 IST

On the branch `claude/multi-chart-step2-ux-26`, in one draft pull request. Not merged and not built when this was written. TypeScript only; no Rust was changed and no package was added.

**The branch stands on step 1.** It was started from `claude/multi-chart-step1-ux-25` at `feed7e08` ([change record](2026-12-26_IST_MULTI_CHART_STEP1_FOUNDATION_UX_25.md)), which stands on the small fixes UX-21 to UX-24. Neither was merged then. The small fixes are merged first, then step 1, then this step.

**The name UX-26 is used twice.** The owner's prompt names this step UX-26. The pull request "A time frame works only when the symbol has the data" also carries UX-26. This record keeps the name of the prompt; the two are told apart by their titles.

## Where this stands

Step 2 is complete: code, tests and notes. Its draft pull request is #412; all its GitHub checks passed. Steps 3 and 4 were built after it, each on its own branch; see their records.

**What the later steps changed of this step.** The rest of this record describes step 2 as it was built.

- **The limit is 10 charts in a tab,** not 6 ([step 4](2026-12-26_IST_MULTI_CHART_STEP4_TEN_CHARTS_UX_28.md)).
- **Symbol link and crosshair sync are links of each tab,** no longer app-wide ([step 3](2026-12-26_IST_MULTI_CHART_STEP3_LINKS_UX_27.md)).
- **The menu of a chart's header was corrected in step 4.** Here it is drawn inside the header, where it could be cut off or placed wrongly. A build of this branch or of step 3 alone has that fault; a build of step 4 does not.
- **The charts of a tab are read one after another,** and minute charts too (step 4).
- **A layout loaded by name reads only the charts of the tab shown** (corrected in step 4). Decision 9 below was as built here.

## What changed

### A tab holds one or more charts

- **Before:** each chart was a tab. One grid, chosen for the whole app, decided which charts were on screen together.
- **Now:** a tab holds 1 to 6 charts, with its own grid. The tab row shows one entry for each tab. The screen shows every chart of the tab of the selected chart.
- **The list of charts stays flat** (`chartTabs`). The store now also keeps the tabs (`chartGroups`): for each its charts, grid, name and selected chart. The charts of one tab stand next to each other in the list.
- **One rule repairs the tabs after each change** (`repairChartGroups` in `chartGroups.ts`). Every chart is in exactly one tab, no tab is empty, and a chart with a missing tab gets a tab of its own. The store runs it on every change, whoever makes the change, so code that only knows the list of charts still leaves sound tabs.
- **The active tab is the tab of the active chart.** Each tab remembers its selected chart.
- **Every chart of a tab is on screen,** unless one of them is maximized. No chart is hidden inside a tab.

### The tab row

- **Name.** One chart: as before. Several: "NIFTY · 4 charts", with the symbol of the first chart. A double click, F2 or "Rename tab" gives a name of its own; an empty name brings the automatic one back.
- **+ and Same Chart** copy only the selected chart into a new tab. **Duplicate tab** copies the whole tab, with new ids for its charts.
- **Selecting, moving, closing, Close other tabs, Close tabs to the right, a middle click and Reset** work on whole tabs. Reset leaves one blank chart.
- **The right-click menu** of a tab has two new entries: Rename tab and Add chart.
- **The x of a tab with several charts** says how many charts it closes.

### Charts in a tab

- **A slim bar** stands above the charts of a tab that has several. It shows how many charts the tab has, its grid, and "Add chart". A tab with one chart has "Add chart" in its right-click menu.
- **Add chart** copies the selected chart into the same tab, as its last chart, and selects the copy. A tab holds at most 6 charts in this step. At the limit the button is greyed and says "A tab holds at most 6 charts."
- **The header of a chart** has maximize, close, and a menu (⋯) with Move left, Move right, Move to a new tab, and a list of the other tabs under "Move to another tab". A full tab is greyed in that list.
- **The x of a chart closes only that chart.** The last chart of a tab closes the tab. The last chart of the last tab stays.

### The grid

- **Each tab has its own grid:** Auto, 2 × 1, 1 × 2, 2 × 2, 1 + 2.
- **A grid with fewer places than the tab has charts is greyed,** in the bar and in Chart Layouts. Chosen from the View menu or the command palette, it changes nothing and a message says why.
- **A grid with more places is filled with blank charts in this tab.**
- **When a chart is added and the grid is full, the tab goes to Auto-Tile.**
- **Single** in the menus maximizes the selected chart and closes nothing. Auto-Tile or a grid shows every chart of the tab again.
- **The grid preference (`tilePreset`) is no longer used for the screen.** It is read only for a layout saved without tabs.

### Opening a layout

- **A layout saved with tabs** opens with those tabs.
- **A layout saved before** has none. The charts that were on screen together become one tab; every other chart gets a tab of its own. The grid is the one saved in the layout, else the grid that was chosen (`tilePreset`).
- **The saved workspace stays version 1.** It uses the two optional fields of step 1, `chartGroups` and `groupId`. An older version of the app still opens every chart, each as its own tab.
- **A layout saved by name** keeps its tabs. It also names the grid of the tab shown at the top, for a version from before the tabs.
- **Damaged tab data never costs a chart, a drawing or a sheet.** Drawing ids stay, because alerts are linked to them.
- **Opening a database alone writes nothing,** as in step 1.

### Reopen closed tab (UX-21)

- **A closed tab comes back whole:** its charts, their order, its grid and its name, at its old place.
- **The list holds the last 20 closed tabs, with at most 100 charts together.**
- **A single closed chart returns to its tab** when that tab is open and has room, at its old place. Else it gets a tab of its own.
- The messages name what was closed: "Closed NIFTY 5m" for one chart, "Closed NIFTY · 4 charts" or the name of the tab for a whole tab, "Closed 3 tabs" for several.

### Loading

- **Selecting a tab loads all its charts,** the selected one first. Before, only one chart was loaded.
- **Minute charts load only while they are on screen.** Before, every open minute chart loaded its bars, also in hidden tabs. A minute chart in another tab loads when its tab is shown.
- **The same when a live feed saves:** the charts on screen take in the newest bars. A minute chart in another tab is marked, and takes them in when its tab is shown, keeping its place and zoom.

### Arrangements

- **Daily and Intraday Arrangement open one new tab** with their charts, for the symbol shown: one daily chart, or 5m, 15m and daily in the 1 + 2 grid. Nothing that is open is rearranged, moved or closed.
- **"Back to My Arrangement" is gone** from the View menu, the command palette and Chart Layouts. Closing the new tab is the way back.
- **An arrangement no longer changes the time frame buttons.**
- **One-time step at startup:** when an older version kept an arrangement (`eod-chart.own-arrangement.v1` in the app's local storage), its time frame buttons are put back once, and that key is deleted. The open charts stay as they are.

### As before

- A symbol click, the scanner's Show, the Backtester and the drawing tools work on the selected chart.
- New tab from the scanner, the watchlist, the Live window and Market Movers opens a tab with one chart. Market Movers still copies one chart, not a whole tab.
- Symbol link and crosshair sync are app-wide, as before. Step 3 makes them links of a tab.

## Decisions made while building

1. **Store actions keep their names and take the id of a chart.** `closeChartTab`, `closeOtherChartTabs`, `closeChartTabsToRight`, `resetChartTab` and `moveChartTab` now act on the whole tab of that chart. `duplicateChartTab` still copies one chart into a new tab. New actions do the rest: `closeChart`, `duplicateChartGroup`, `addChartToGroup`, `moveChartInGroup`, `moveChartToNewGroup`, `moveChartToGroup`, `setChartGroupGrid`, `renameChartGroup`, `openChartGroup`.
2. **`arrangeCharts` became `openChartGroup`.** It opens given charts as one new tab.
3. **The store repairs the tabs inside its own `setState`.** This is how "one pure function repairs the groups after each change" holds for every caller, also for code and tests that set `chartTabs` directly.
4. **`workspaceLayoutMode` is worked out, not set.** It is `tile` while several charts of the active tab are on screen. The menus read it as before.
5. **The id of a tab is stable.** A new tab takes the id of its first chart, or a new id when that is in use. Step 1 named a tab after its first chart at each save.
6. **A tab of one chart has the grid `single`.** Its grid cannot be kept: when it gets a second chart it starts on Auto-Tile.
7. **"Add chart" is in the right-click menu of every tab,** not only of a tab with one chart.
8. **A maximized chart is not saved,** as before. Selecting another tab ends it.
9. **A layout loaded by name still reads the daily bars of every chart,** as before. The prompt names minute charts; this was left as it was.
10. **A tab in the row may be 190 px wide** (was 168), so that "BANKNIFTY · 6 charts" fits.
11. **The symbol of the automatic name** is that of the first chart; for a chart without a symbol its title ("Chart 3").
12. **Reset keeps the id of the tab.** A tab that comes back after Reset therefore gets a new id.

## Not changed

- Stored prices, sheets, alerts, Undo and Redo, scanner results, the Backtester.
- Drawing ids. A copy of a chart keeps the ids of its drawings, as a duplicated tab always did.
- UX-21 to UX-25 where this record does not name them. The copy of the old layout under `workspace.chartLayout.v1.before-groups` is made as in step 1.
- Rust. No new packages. No scalping tab, option contracts or broker work.

## The files that use the list of charts

The prompt asks to go through all of them. 56 source files name `chartTabs` or `activeChartTabId`.

**Changed (21):** `chartGroups.ts`, `workspacePersistence.ts`, `chartSnapshotHydrationService.ts`, `chartRuntimeController.ts`, `chartTabSessionController.ts`, `chartTabWorkspaceService.ts`, `chartLayoutPresets.ts` (comments), `closedChartTabs.ts`, `chartArrangement.ts`, `chartArrangementActions.ts`, `chartLayoutPresetActions.ts`, `chartIntradayBarsService.ts`, `menuCommandRouter.ts`, `chartStore.ts`, `chartStoreTypes.ts`, `RootApp.tsx`, `ChartTabs.tsx`, `TileHeader.tsx`, `LayoutManagerDialog.tsx`, `AppTitleBar.tsx`, `CommandPalette.tsx`. Two more files were changed that do not name the list: `appMenuModel.ts` and `FAQDialog.tsx`.

**Read and left as they are (35).** Each works on the selected chart, on one chart by its id, or on every chart whatever its tab:

- **The selected chart:** `Toolbar.tsx`, `ChartHeader.tsx`, `ChartToolDock.tsx`, `StatusBar.tsx`, `SettingsDialog.tsx`, `DatabaseToolsDialogs.tsx`, `BacktesterWindow.tsx`, `backtestActions.ts`, `AutoDrawButton.tsx`, `ToolbarPatternsMenu.tsx`, `DrawingToolStatusChip.tsx`, `CompareOverlayDialog.tsx`, `BinaryEodParityDialog.tsx`, `IntradaySettingsDialog.tsx`, `ScannerIntradaySection.tsx`, `LiveWindow.tsx`, `CorporateActionHostDialog.tsx`, `appCommandDispatch.ts`, `openIntradayMatch.ts`, `chartActiveTabUpdateService.ts`, and the scanner's Show in `ScannerWindow.tsx`.
- **One chart by its id:** `ChartCanvas.tsx` (a click on a chart of the tab selects it), `SheetTabs.tsx`, `chartDateNavigation.ts`, `chartSheetWorkspaceService.ts` (a sheet keeps the id of its chart, so the chart stays in its tab).
- **Every chart, whatever its tab:** `chartInstrumentCompareController.ts` (symbol link, app-wide until step 3), `signalIndicators.ts`, `drawingAlertLinks.ts`, `drawingChangeEvents.ts`, `OnboardingChecklist.tsx`, `Sidebar.tsx` (prices of the watchlist rows), `main.tsx` and `types/desktop.ts` (the test hook).
- **A new tab with one chart:** `MarketMoversPanel.tsx`, `MarketMoversFullView.tsx`, and `openInNewTab.ts` for the scanner, the watchlist and the Live window.

## Files

- **New:** `src/features/workspace/chartGroupActions.ts`, `src/components/ChartGroupBar.tsx`.
- **New tests:** `src/features/workspace/__tests__/chartTabsRepairUX26.test.ts`, `src/features/charts/__tests__/tabsHoldChartsUX26.test.ts`, `src/components/__tests__/chartTabRowUX26.test.tsx`.
- **Changed:** the 21 files above, and `src/features/app/appMenuModel.ts` and `src/components/FAQDialog.tsx`.
- **Notes:** this record, `HANDOFF.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`, `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`, `FILE_INVENTORY.md`.

## Existing tests that were changed, and why

Eight test files. Each was changed only where this step changes what it checks.

| Test file | What changed | Why |
| --- | --- | --- |
| `chartsOnScreenUX25.test.ts` | The pure rule for a chosen grid is checked as before. The loader checks were written again: the charts on screen are those of the active tab. | "No longer use tilePreset for the screen", and every chart of a tab is on screen. The store no longer watches the grid preference. |
| `chartGroupsUX25.test.ts` | Four checks that read source text: a save passes the tabs of the store; the dialog saves the tabs; a change of the tabs starts the save; the store types hold the tabs. | The store now keeps the tabs. |
| `chartTileActivationLayoutF52.test.ts` | The three tiled charts stand in one tab. "A new chart tab keeps Auto-Tile" became "a new chart tab leaves the tiled tab as it is". | Charts are tiled when they stand in one tab; a new tab holds one chart. |
| `boundDCacheAndVisibleTabReload.test.ts` | Two tests put their tiled charts in one tab. "Closing a tile brings a seventh chart into the grid" became "one closed chart brings nothing in; a closed tab shows the tab before it". | Every chart of a tab is on screen; no chart waits outside a grid. |
| `chartLayoutPresetsD1.test.ts` | A preset sets the grid of the tab shown and leaves the preference alone. One new check: a grid with fewer places says why. | Each tab has its own grid. |
| `savedGridAndArrangementsUX06.test.ts` | The grid of a saved layout becomes the grid of its tab. An arrangement opens one new tab and changes no button. The way back is replaced by the one-time step. | Arrangements open a new tab; "Back to My Arrangement" goes away. |
| `closedChartTabsUX21.test.ts` | One check that reads source text: the tab row closes a whole tab, and the x of a chart closes that chart. | The x of a chart closes only that chart. |
| `chartTabContextMenuLayout.test.ts` | One line of source text: the spoken name of the x of a tab. | The tab row shows tabs, which can hold several charts. |

Every other test file passes unchanged, and so do the 12 other tests of UX-21.

## Checks

Run on the owner's PC on 26 December 2026, in a worktree of the branch, with the packages of the main folder.

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite (`vitest run --exclude tmp/**`) | PASS: 521 files and 4,901 tests passed, 1 skipped |
| Rust checks | Not run: no Rust was changed |
| The owner's own layouts | PASS, see below |
| GitHub checks | PASS: all 8 checks of pull request #412 at `21ef56dd` |
| In the application | Not run; needs a rebuild |

What the new tests cover:

- **The rule:** no tabs, missing tabs, empty tabs, charts of a tab apart in the list, ten kinds of damaged tab data (no chart, drawing or sheet is lost, and repairing twice changes nothing more), the grid of one and of several charts, a maximized chart, and that a scroll or a drawing passes the rule untouched.
- **The actions:** select, close a tab, close a chart, close others, close to the right, reset, copy a chart, copy a tab, add a chart up to the limit of 6, a full grid going to Auto-Tile, and each way of moving a chart: left, right, to a new tab, to another tab, and not into a full one.
- **The grid and the name:** a larger grid filled with blank charts, a smaller one refused, a name of its own, an empty name.
- **Reopen:** a tab of 4 charts with drawings, indicators and two sheets closed and reopened, with the saved text before and after equal sign for sign; a single chart back into its tab, and into a tab of its own when its tab is full or closed; several tabs of one action; after Reset; after a loaded layout; the limits of 20 tabs and 100 charts.
- **Layouts:** saved with tabs, saved before with each chosen grid, saved by name with a grid, two tabs with different grids over a restart, opening alone writing nothing, the text an older version reads, and damaged tabs.
- **Loading:** a selected tab reads all its charts, the selected one first; the minute charts of the store read only on screen and when their tab is shown; a save of the feed reads the charts on screen and marks the others.
- **On screen:** the tab row with one entry for each tab, the bar with greyed grids and the greyed Add chart, the header of a chart with its menu.

### The owner's own layouts

Done on the owner's word in the prompt. The app was closed (no process). `market-data.sqlite3` and its `-wal` file were copied from the real database into the worktree, under `tmp/fixtures/ux26-own-layouts/`, which git ignores. The real database was only read. Four layouts were found in the copy: the autosaved workspace (saved with tabs by the build of step 1), the copy from before the groups, and two layouts saved by name. Nothing of them is in the repository, and this record gives no detail of them.

Each was read, opened, and saved with the new code, with each of the five grids chosen. 29 checks, all PASS:

- Every chart, and its whole saved content with drawings, indicators and sheets, is the same as a save by the version before gives.
- Every chart is in exactly one tab. The order inside a tab is the old order.
- Saving twice gives the same text.
- The autosaved workspace, which has tabs, is saved as exactly the stored text.
- A layout saved in tile mode opens with the charts that were on screen as one tab, and every other chart as a tab of its own.

One thing seen, not changed: for one layout saved by name, a save writes two fields (`drawingScopes` and `sheets`) again in another form. The version before does exactly the same; it is the open sheet and the drawings of the symbol shown being written back. No drawing, indicator or sheet differs.

## Backup

In the worktree, `backups/`: `pre_opencode_changes_20261226_205750_ux26_tabs_hold_charts`.

## Risks to watch

- **A layout that opens wrongly.** The most serious one. The old text is still copied in the database before the first save in the new form (step 1). Reading repairs damaged tab data without dropping a chart. The owner's four layouts pass. Not yet seen in the running app.
- **A file that still expects one chart in a tab.** All 56 were read; the list is above. What to watch in the app: anything that acts on "the tab" from outside the tab row.
- **Too much loading or memory with many minute charts.** Minute charts now load only on screen. Daily bars of a layout loaded by name are still read for every chart, as before.
- **The order of charts after an old layout is opened.** In a fixed grid of an old layout, the selected chart could stand in the last place although it was later in the row. It now stands in that tab for good, so the saved order of the charts changes once. No chart is lost.
- **More saves.** A change of a tab's grid, name or charts starts one save.
- **The first start of this version.** A kept arrangement from an older version puts its time frame buttons back once.

## To check in the application after a rebuild

1. Open the app on a copy of the database. Every chart, drawing, indicator and sheet is there. Charts that were tiled together are one tab.
2. Open each layout saved by name. The same charts, drawings and indicators as before.
3. In a tab with one chart, right-click the tab and choose Add chart, four times. The tab shows 5 charts, and the bar above them shows the grid and "+ Add chart".
4. Add a sixth chart. "+ Add chart" is greyed and says why.
5. Choose 2 × 2 in the bar with 3 charts: a blank chart fills the fourth place. With 5 charts, 2 × 2 is greyed.
6. In the header of a chart: maximize and restore; ⋯ and Move left, Move right, Move to a new tab, and a tab under "Move to another tab".
7. The x of a chart closes only that chart. The x of the tab closes all its charts. Ctrl+Shift+T brings the tab back whole, with its grid and name.
8. Close one chart of a tab, then Ctrl+Shift+T: it is back in its tab, at its place.
9. Double-click a tab, type a name, Enter. Double-click again, clear the name, Enter: the automatic name is back.
10. + copies only the selected chart into a new tab. Duplicate tab in the right-click menu copies the whole tab.
11. Drag a tab of several charts to another place in the row. Close other tabs and Close tabs to the right close whole tabs.
12. View > Layout Mode > Single maximizes the selected chart; Auto-Tile shows the tab again.
13. View > Arrangement > Intraday Arrangement opens a new tab with 5m, 15m and daily. The time frame buttons do not change. "Back to My Arrangement" is not in the menu.
14. Make two tabs with different grids, close the app and start it again: both tabs are as they were.
15. With a database that has minute data: two tabs with minute charts. Only the tab shown loads; the other loads when it is selected.
16. Market Movers, the scanner, the watchlist and the Live window: "new tab" opens a tab with one chart.
17. Open a database and close the app without a change, then open it again: nothing differs.

## What step 3 starts from

- **Branch:** `claude/multi-chart-step3-ux-27`, from `claude/multi-chart-step2-ux-26`.
- **Where a link of a tab goes:** an optional field on `PersistedChartGroup` and `ChartGroupState` in `src/features/workspace/chartGroups.ts`. `repairChartGroups` must carry it over (it builds each tab anew from `id`, `title`, `grid`, `activeChartId`, `chartIds`), `sameGroup` must compare it, and `toPersistedChartGroups` and `readChartGroups` must write and read it.
- **Symbol link today:** `getUiPreferences().symbolLink` in `loadInstrument`, `src/features/charts/chartInstrumentCompareController.ts` (the line that builds `targetIds`). It takes every open chart; step 3 takes the charts of the active tab (`findChartGroup(state.chartGroups, state.activeChartTabId)`).
- **Time frame today:** `setTimeframe` in `src/store/chartStore.ts` changes the selected chart only.
- **Crosshair sync today:** `useUiPreference('crosshairSync')` in `src/components/ChartCanvas.tsx`, app-wide through `syncedCrosshair` of the UI store.
- **The menu beside +:** `newTabMenuItems` in `src/components/ChartTabs.tsx`. `openChartGroup` of the store opens given charts as one new tab with a grid; `buildArrangementCharts` in `chartArrangement.ts` builds charts of one symbol on several time frames without drawings and indicators.
- **The bar of a tab:** `src/components/ChartGroupBar.tsx`. It is shown only for a tab with several charts.
- **Step 4** raises `MAX_CHARTS_IN_TAB` in `chartGroups.ts`, adds grids to `CHART_LAYOUT_PRESETS` and `normalizeTilePreset` in `chartLayoutPresets.ts`, and lifts the cap of 6 in `getAutoTileGeometry` (`chartAutoTileLayout.ts`).
