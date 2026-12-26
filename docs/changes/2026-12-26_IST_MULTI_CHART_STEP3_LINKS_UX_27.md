# Several charts in one tab, step 3 of 4: links and the time frame tab (UX-27) — 26 December 2026 IST

On the branch `claude/multi-chart-step3-ux-27`, in one draft pull request. Not merged and not built when this was written. TypeScript only; no Rust was changed and no package was added.

**The branch stands on step 2.** It was started from `claude/multi-chart-step2-ux-26` at `21ef56dd` ([change record](2026-12-26_IST_MULTI_CHART_STEP2_TABS_HOLD_CHARTS_UX_26.md)). The order of merging is: the small fixes, step 1, step 2, this step.

## Where this stands

Step 3 is complete: code, tests and notes. Its draft pull request is #413; all its GitHub checks passed. One of them, a Rust test of the sample broker that this step does not touch, failed once and passed when it was run again. Step 4 was built after it, on its own branch; see [its record](2026-12-26_IST_MULTI_CHART_STEP4_TEN_CHARTS_UX_28.md).

**What step 4 changed of this step:** the crosshair of another chart is now followed without drawing the chart again, and the menu of a chart's header is drawn on the page itself. The rest of this record describes step 3 as it was built.

## What changed

### Each tab has three links

- **Before:** two switches for the whole app, in the chart settings menu: "Link symbol across grid" and "Sync crosshairs across charts". With the first one on, a chosen symbol changed every open chart, in every tab.
- **Now:** each tab has its own three links, in the bar above its charts: **Symbol**, **Time frame** and **Crosshair**. A link that is on is shown pressed, and its tooltip says what it does.
- **Symbol:** a symbol chosen on one chart is shown on every chart of the active tab, each on its own time frame. No chart of another tab changes.
- **Time frame:** a time frame chosen on one chart is set on every chart of the active tab. No chart of another tab changes.
- **Crosshair:** the crosshair of one chart shows on the other charts of the same tab. A crosshair of another tab is never followed.
- **Switching a link on changes nothing** until the next symbol or time frame is chosen.
- **A new tab with one chart has no links.** A chart moved to a new tab, and a tab after Reset, have none either. Duplicate tab copies the links. A closed tab comes back with its links.

### The two old switches

- **They are taken over once.** A tab saved without links takes the app-wide symbol link and crosshair sync as its own Symbol and Crosshair links, with Time frame off. This holds for the workspace at startup and for a layout loaded by name.
- **After that a tab has its own links,** saved with it. The app-wide values no longer count for it.
- **The two switches in the chart settings menu now change the tab that is shown.** They are named "Sync crosshairs in this tab" and "Link symbol in this tab", under "Links of This Tab". They are the same links as in the bar.
- The two old settings stay in the app settings (`eod.ui`), unread except for the taking over.

### The time frame tab

- **The menu beside + has a new entry: "1m, 5m, 15m, 1h".** It opens a new 2 × 2 tab with the selected symbol on these four time frames, with Symbol and Crosshair linked.
- **It copies no drawings and no indicators.** The chart it was opened from stays as it is, in its own tab.
- **It is greyed without a symbol,** with the tooltip "Open a symbol first".
- **A symbol without minute data** shows the present notice on each of the four charts, with "Show daily chart". That button changes only the chart it stands on, because the Time frame link of the tab is off.

### How the links are saved

- **With the tab, as an optional field:** `links` on each entry of `chartGroups`, for example `{"symbol":true,"crosshair":true}`. The saved workspace stays version 1, and an older version still opens every chart.
- **The field is written for every tab,** empty (`{}`) when no link is on. That is how a tab saved now is told apart from a tab saved before the links, which takes the two old switches.
- **Damaged link data is read as no links.** It never costs a chart.

## Decisions made while building

1. **In the store a tab has no `links` field when no link is on.** In the saved text every tab has the field. Both forms are normalized by one function, `normalizeChartGroupLinks`.
2. **The labels of the two menu switches were changed** to say "in this tab", and their heading to "Links of This Tab", since they no longer act on the whole app.
3. **The links are shown only in the bar,** which a tab has from two charts on. For a tab with one chart they are in the chart settings menu. They have no effect there until the tab has a second chart.
4. **"Taken once" means once for each saved text.** A workspace that is opened and never changed is not written, so at its next opening its tabs take the two old values again. They are the same values, since nothing can change them any more.
5. **Add chart keeps the links of the tab.** The prompt names new tabs with one chart; a chart added to a linked tab is in that tab.
6. **The scanner's Show, the Backtester and a symbol click still act on the selected chart.** With a link on, the other charts of the tab follow, as for a choice made by hand.
7. **A link or a name that changes leaves the list of charts the same object,** so no chart is drawn again and nothing is read.

## Not changed

- Step 2: tabs, grids, the limit of 6 charts, reopening, loading.
- Stored prices, sheets, alerts, Undo and Redo, scanner results, the Backtester. Drawing ids.
- The notice of an empty intraday chart and its "Show daily chart" button (UX-23).
- Rust. No new packages.

## Files

- **New tests:** `src/features/workspace/__tests__/chartTabLinksUX27.test.ts`, `src/components/__tests__/chartTabLinksBarUX27.test.tsx`.
- **Changed:** `src/features/workspace/` (`chartGroups.ts`, `chartGroupActions.ts`, `workspacePersistence.ts`, `chartSnapshotHydrationService.ts`), `src/features/charts/` (`chartTabSessionController.ts`, `chartInstrumentCompareController.ts`, `closedChartTabs.ts`, `chartArrangement.ts`), `src/store/` (`chartStore.ts`, `chartStoreTypes.ts`, `uiStore.ts`, a comment), `src/features/app/uiPreferences.ts` (comments), `src/components/` (`ChartCanvas.tsx`, `ChartSettingsMenu.tsx`, `ChartGroupBar.tsx`, `ChartTabs.tsx`).
- **Notes:** this record, `HANDOFF.md`, `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`, `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`, `FILE_INVENTORY.md`.

## Existing tests that were changed, and why

| Test file | What changed | Why |
| --- | --- | --- |
| `startupGridUX25.test.ts` | Two checks of the text that counts as stored after startup: each tab now has its empty `links` field. | The links are saved with the tab. |

Every other test file passes unchanged, the tests of step 2 among them.

## Checks

Run on the owner's PC on 26 December 2026, in a worktree of the branch, with the packages of the main folder.

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite (`vitest run --exclude tmp/**`) | PASS: 523 files and 4,930 tests passed, 1 skipped |
| Rust checks | Not run: no Rust was changed |
| The owner's own layouts | PASS: the 29 checks of step 2 again, from the same copy, with the two old switches on and off |
| GitHub checks | PASS: all 8 checks of pull request #413 at `0294bf68`; one Rust job was run twice |
| In the application | Not run; needs a rebuild |

What the 29 new tests cover:

- **The links:** on, off, left out; kept by the rule that repairs the tabs; switched for one tab without a change of any chart; which charts follow a chart.
- **A linked tab changes only itself:** the time frame in the real store, with the link on and off, with two linked tabs side by side; the symbol through the loader, with the link on and off; the crosshair sent and followed only inside one tab.
- **The old settings are taken over once:** a tab without saved links takes them with Time frame off; a tab saved with links keeps its own whatever the old settings say; a layout from before the tabs; a layout loaded by name; damaged link data.
- **Saving:** the field for every tab, last in the tab; the same text after reading and saving again.
- **Tabs:** a copied tab, a new tab, a moved chart, a reset tab, a closed tab that comes back.
- **The time frame tab:** four time frames, 2 × 2, Symbol and Crosshair linked, no drawing or indicator copied, greyed without a symbol.
- **On screen:** the three buttons in the bar, pressed or not, and the two switches of the menu.

## Backup

In the worktree, `backups/`: `pre_opencode_changes_20261226_214844_ux27_links_time_frame_tab` and `pre_opencode_changes_20261226_215536_ux27_startup_test`.

## Risks to watch

- **A symbol link that was on for the whole app.** After this step it links the charts inside each tab only. A person who relied on every open tab following one symbol must now put those charts in one tab.
- **The pull request "A time frame works only when the symbol has the data"** changes how a time frame is chosen and takes the "Show daily chart" button away. It does not stand on this branch. When both are merged, `setTimeframe` in `chartStore.ts` must be joined by hand, and the time frame tab of a symbol without minute data will show four daily charts with a message instead of the notice.
- **A linked time frame on charts of different kinds.** With the Time frame link on, every chart of the tab takes the chosen time frame, also one whose symbol has no data for it. It then shows its notice.
- **Crosshair with many charts.** The crosshair of one chart moves a line on every other chart of the tab. Step 4 measures this with 10 charts.

## To check in the application after a rebuild

1. In a tab with three charts of different symbols, switch **Symbol** on in the bar. Nothing changes. Click a symbol in the watchlist: all three charts show it, each on its own time frame.
2. Switch Symbol off, click another symbol: only the selected chart changes.
3. Switch **Time frame** on and press a time frame button: every chart of the tab takes it. A chart in another tab does not.
4. Switch **Crosshair** on and move the pointer over one chart: the other charts of the tab show the crosshair at the same time. Switch it off: they do not.
5. With two linked tabs, change the symbol in one. The other tab is unchanged when you go to it.
6. Open the chart settings menu: "Sync crosshairs in this tab" and "Link symbol in this tab" show the links of the tab, and change them.
7. In the menu beside +, choose **1m, 5m, 15m, 1h** with a symbol shown: a new tab with four charts, Symbol and Crosshair pressed in its bar, no drawings on them.
8. The same entry on a blank chart is greyed.
9. With a symbol that has no minute data, the four charts show the notice with "Show daily chart". The button changes only its own chart.
10. Close a linked tab and press Ctrl+Shift+T: it is back with its links.
11. Close the app and start it again: each tab has the links it had.
12. If "Link symbol across grid" or "Sync crosshairs across charts" was on before this version: at the first start each tab has that link on.

## What step 4 starts from

- **Branch:** `claude/multi-chart-step4-ux-28`, from `claude/multi-chart-step3-ux-27`.
- **The limit:** `MAX_CHARTS_IN_TAB` in `src/features/workspace/chartGroups.ts` (6). `TAB_FULL_MESSAGE` is built from it.
- **The grids:** `ChartTilePreset`, `CHART_LAYOUT_PRESETS` and `normalizeTilePreset` in `src/features/charts/chartLayoutPresets.ts`; `getPresetTileGeometry` lays a fixed grid out; `getAutoTileGeometry` in `chartAutoTileLayout.ts` caps the automatic grid at 6. The bar lists its grids in `GRIDS` of `src/components/ChartGroupBar.tsx`, and the View menu in `appMenuModel.ts`.
- **The screen:** `RootApp.tsx` draws the charts of the active tab in a CSS grid from that geometry (`getTileGridStyle`), measured by `tileContainerWidth`.
- **The header of a chart:** `src/components/TileHeader.tsx`; its narrow form is a container query on `.eod-tile-header` in `src/styles/global.css`.
- **A tab from given charts:** `openChartGroup({ charts, grid, title, links })` of the store. `buildArrangementCharts` in `chartArrangement.ts` builds charts of one symbol; a watchlist tab needs charts of many symbols on one time frame.
- **Loading one after another:** `queueSequentialTabHydration` in `chartTabSessionController.ts` reads charts in turn. It does not stop when the tab is closed or another tab is selected; step 4 asks for that.
- **Redraws:** `ChartCanvas` is drawn by `RootApp` for each chart of the tab, with props taken from that chart's own object. A scroll replaces only that chart's object in `chartTabs`.
