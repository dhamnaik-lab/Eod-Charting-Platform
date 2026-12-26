# Several charts in one tab, step 1 of 4: the foundation (UX-25) — 26 December 2026 IST

On the branch `claude/multi-chart-step1-ux-25`, in one draft pull request. Not merged and not built when this was written. TypeScript only; no Rust was changed.

**The branch stands on the small fixes.** On the owner's word it was started from `claude/small-fixes-ux-21-24` (UX-21 to UX-24, [change record](2026-12-26_IST_SMALL_FIXES_UX_21_TO_24.md)), which was not merged then. The small fixes are merged first; this pull request shows only its own change after that.

Nothing new shows on screen. The app now works out which charts belong together and saves that. Steps 2 to 4 are not started.

## What changed

### Part 1: one rule for which charts are on screen

- **Before:** the screen used the chosen grid. Three loaders always used the automatic rule of six charts. With a grid of four and six charts open, two charts were read that were not on screen.
- **Now:** one function, `getChartsOnScreen` in `chartLayoutPresets.ts`, takes the charts, the active chart, the layout mode, the maximized chart and the chosen grid. The screen (`RootApp.tsx`) and the three loaders (`chartRuntimeController.ts`, `chartSnapshotHydrationService.ts`, `chartTabSessionController.ts`) use it.
- **The three loaders get the grid through their deps** (`getTilePreset`). They do not import the UI preferences.
- **At startup** the app waits for the chosen grid before it chooses which charts to read. When the grid cannot be read, the automatic grid is used.
- **A chart outside a fixed grid is no longer read early.** Every action that brings a hidden chart on screen reads it: another grid, a moved tab (a move read nothing before), a closed tab, a chart restored from maximized, an arrangement, and a grid preference that arrives late.
- **One action reads a chart once.** A layout preset changes the grid and the layout mode together; the charts that wait for their read are remembered, and a second request for the same chart is dropped.

### Part 2: the groups are worked out and saved

- **A group** has an id, an optional title, a grid and an active chart. Links come in step 3.
- **The rule** (`deriveChartGroups` in the new `chartGroups.ts`): in single mode each chart is a group of its own. With a grid, the charts on screen are one group with that grid, and every other chart is a group of its own. A maximized chart changes nothing.
- **The id of a group** is the id of its first chart, so saving twice gives the same text.
- **Worked out again at each save.** The groups are not in the store, and nothing on screen reads them.
- **The saved workspace stays version 1.** Two optional fields are new: `chartGroups` on the workspace and `groupId` on each saved chart. They stand last, so everything before them is as it was.
- **Saved** in the autosaved workspace, with Save, and in a layout saved by name. A sheet and the list of closed tabs have no groups.
- **The autosaved workspace has no top-level `tilePreset`,** as before. The grid stands in the group.
- **A change of grid starts an autosave.** The grid is a UI preference, so the chart store listens for it. In single mode the saved text does not depend on the grid, so nothing is written then.
- **Reading never fails on the new fields.** A group without charts is dropped. A chart with a missing or unknown group gets a group of its own. Damaged group data costs no chart, drawing or sheet.
- **An older version** opens the new text with every chart, each as its own tab as before. It passes over the two new fields.

### Part 3: the old layout is copied first

- **Before the first save in the new form,** the stored old text is copied to the settings key `workspace.chartLayout.v1.before-groups` of the same database. This is done whenever the stored text has no `chartGroups`; a text with groups is left alone.
- **The copy names its database** (`expectedDatabasePath`), so it cannot land in another database.
- **The new key does not clear the price cache** (`NON_PRICE_MUTATING_SETTING_KEYS` in `tauriDesktop.ts`).
- **A copy that fails stops the save.** The save queue reports it and tries again, as for any failed save.
- **Opening a database alone writes nothing.** The text that a save would give, with the same grid, is taken as the stored one.
- **Layouts saved by name are not rewritten.** They get the groups only when they are saved again.
- The stored text is read once for the check, at the first save after a workspace is restored.

## How to bring back the copied layout

The copy is in the database, in the table `settings` of the file `market-data.sqlite3`, under the key `workspace.chartLayout.v1.before-groups`. The layout in use is under `workspace.chartLayout.v1`.

1. Close the application.
2. Make a copy of the database folder.
3. With a SQLite tool, on the file `market-data.sqlite3` of the database, run:

```sql
UPDATE settings
SET value = (SELECT value FROM settings WHERE key = 'workspace.chartLayout.v1.before-groups')
WHERE key = 'workspace.chartLayout.v1'
  AND EXISTS (SELECT 1 FROM settings WHERE key = 'workspace.chartLayout.v1.before-groups');
```

4. Start the application. It opens the layout from before. At its next save the copy is written again from that text.

The copy holds the layout as it was at the first save of this version, not later changes.

## Not changed

- What is seen: tabs, grids, menus, shortcuts, links, arrangements, sheets. Back to My Arrangement stays until step 2.
- `chartTabs` is the flat list of charts, in the same order.
- Drawing ids, alerts, stored prices, Undo and Redo, and the list of closed tabs of UX-21.
- Rust. No new packages.

## Found beside it, not changed

A sheet saved by a version before holds, inside its own saved chart, a second copy of the tab's sheets. When such a text is read, that inner copy is left out, and the next save is shorter. This is how the version before reads and saves too; no sheet, drawing or indicator is lost by it. The test of old layouts therefore compares with what the version before saves after reading the same text.

## Files

- New: `src/features/workspace/chartGroups.ts`.
- New tests: `src/features/charts/__tests__/chartsOnScreenUX25.test.ts`, `src/features/workspace/__tests__/startupGridUX25.test.ts`, `chartGroupsUX25.test.ts` and `layoutCopyBeforeGroupsUX25.test.ts`.
- Changed, part 1: `src/features/charts/chartLayoutPresets.ts`, `src/features/charts/chartTabSessionController.ts`, `src/features/workspace/chartRuntimeController.ts`, `src/features/workspace/chartSnapshotHydrationService.ts`, `src/RootApp.tsx`, `src/store/chartStore.ts`.
- Changed, part 2: `src/features/workspace/workspacePersistence.ts`, `src/components/LayoutManagerDialog.tsx`, `src/store/chartStore.ts`.
- Changed, part 3: `src/features/workspace/workspaceService.ts`, `src/platform/workspaceSettingKey.ts`, `src/platform/tauriDesktop.ts`, `src/store/chartStore.ts`.
- No existing test was changed.

## Checks

Run on the owner's PC on 26 December 2026, in the worktree of the branch, with the packages of the main folder.

| Check | Result |
| --- | --- |
| Renderer typecheck (`tsc -p tsconfig.json --noEmit`) | PASS |
| Whole renderer suite (`vitest run --exclude tmp/**`) | PASS: 518 files and 4,815 tests passed, 1 skipped |
| Every layout test from before, unchanged | PASS |
| Rust checks | Not run: no Rust was changed |
| The owner's own layouts | Not run: they are read only on the owner's word, from a copy |
| In the application | Not run; needs a rebuild |

What the 100 new tests cover:

- **Part 1:** each grid with 1, 3, 6 and 8 charts, the active chart inside and outside the grid: the screen and the loaders give the same list. Single mode and a maximized chart. A hidden tab moved into the grid is read. Another grid, a restore from maximized, a close and an arrangement read the right charts. No chart is read twice for one action. Startup waits for the grid, and uses the automatic grid when the grid cannot be read.
- **Part 2:** single mode, each grid, a maximized chart, the same text when saved twice and after a read, a grid change gives another text, nine kinds of damaged group data, and sheets and closed tabs without groups.
- **Part 3:** the copy is written before the new form, a failed copy stops the save and is tried again, a switch of database in between writes nothing in either database, and opening alone writes and reads nothing.
- **Old layouts:** three old texts with drawings, indicators, two sheets and a grid are read and saved. Everything except the two new fields is, sign for sign, what the version before saves. The new text also opens in an older reader with every chart, drawing, indicator and sheet.

## Backup

In the worktree, `backups/`: `pre_opencode_changes_20261226_170312_ux25_multi_chart_step1`.

## Risks to watch

- **A saved layout that opens wrongly.** The most serious one. The old text is copied in the database before the first new save, the fields before the new ones are unchanged, and reading repairs damaged group data without dropping a chart. Not yet tried on the owner's own layouts.
- **A chart in the grid that stays empty.** The screen and the loaders now use one rule, and every action that brings a chart on screen reads it. To be watched with 6 or more charts: another grid, moved tabs, a restart.
- **More saves than before.** A change of grid in grid mode now starts one save. Looking at charts starts none more than before.
- **Startup waits for the UI preferences.** They are read from the application settings on the same PC. If that read were slow, the charts would appear later.

## To check in the application after a rebuild

1. Open three saved layouts. Compare charts, grid, drawings and indicators with the version before.
2. With 6 or more charts open, change the grid: Auto-Tile, 2 x 1, 1 x 2, 2 x 2, 1 + 2. Every chart in the grid shows its bars.
3. With a 2 x 2 grid and 6 charts, drag a tab from outside the grid into the first four. It shows its bars.
4. Maximize a chart in the grid and restore it. Close a chart in the grid. The chart that takes the free place shows its bars.
5. Restart the application. The same charts, grid, drawings, indicators and sheets are there, and every chart in the grid shows its bars.
6. Open a database and close the application without changing anything, then open it again: nothing differs.
