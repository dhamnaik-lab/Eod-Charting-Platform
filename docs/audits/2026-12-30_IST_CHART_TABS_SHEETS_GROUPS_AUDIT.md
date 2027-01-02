# Chart Tab, Chart Sheet, Chart Tab Group and chart tile: read-only audit — 30 December 2026 IST

- **Status:** read-only audit; the audit itself changed no source code. **Corrected since, the same day:** H2 and the whole of H1. H2, and H1 for a chart without sheets, in pull request #459 ([change record](../changes/2026-12-30_IST_SHEETS_KEEP_CHART_FLAT_SAVE.md)). The second half of H1, what is on screen after the active sheet was deleted, in pull request #460 ([change record](../changes/2026-12-30_IST_CHARTS_OPEN_ON_SHEET_1.md)). Both are merged into `main` (`5d027d69` and `1061c45c`), built by the owner from `main @ 1061c45c`, and seen working in the application on 30 December 2026. Everything else is open. The text below is as the audit found it, before those corrections. **Corrected on 2 January 2027:** H3, M1, M2 and M7 ([change record](../changes/2027-01-02_IST_SHEETS_DRAW_THEIR_OWN_BARS.md)).
- **Checkout:** branch `claude/new-session-80bd28` at `a50a4735` (the same commit as `main` after pull request #453).
- **Scope:** renderer code (`src/`), and the Rust commands that store settings and named layouts (`src-tauri-shell/src/database/settings.rs`). The Rust part was added later the same day; it is the section [Rust settings and layout storage](#rust-settings-and-layout-storage).
- **Result in one line:** three serious faults, all in Chart Sheets. The tab and tab-group logic is sound; its faults are medium or low. The Rust storage has three medium faults (R1 to R3) and none that blocks a fix of the sheets.

## What the four names mean here

| Name | In the code |
|---|---|
| Chart Tab | An entry of the tab row: one `chartGroups` entry, drawn by `src/components/ChartTabs.tsx` |
| Chart Sheet | The numbered sheets under a chart: `src/components/SheetTabs.tsx`, `src/features/charts/chartSheetWorkspaceService.ts` |
| Chart Tab Group | The charts one tab holds, with its grid and links: `src/features/workspace/chartGroups.ts`, `chartGroupActions.ts`, `src/components/ChartGroupBar.tsx` |
| Chart Tab Group Window | One chart tile inside a tab's grid: `src/components/ChartTile.tsx`, `TileHeader.tsx`. **Inference:** the code has no separate window for a tab group |

## How each finding was checked

- **Run:** the project's own functions were called with small made-up charts, and the result was printed. The runs are listed in [Evidence runs](#evidence-runs).
- **Code:** the auditor read the code path. Not seen in the running application.
- **Delegated:** found by a delegated reviewer and not checked again.

The application itself was not started, and the project's test suite was not run (nothing changed to validate). No Rust was compiled or tested: every Rust finding is "Code".

## High

### H1. "+" (new sheet) erases the chart's indicators and drawings when no sheet is active

- A chart starts with no sheets. The first "+" replaces everything on it with a blank candle sheet. The old content is stored nowhere.
- Drawings kept for other symbols on that chart (`drawingScopes`) are lost too. There is no Undo, and the autosave writes the loss about 260 ms later.
- The same happens after the active sheet is deleted: the content stays on screen with no active sheet, and the next click on another sheet or on "+" discards it.
- **Where:**
  - [chartSheetWorkspaceService.ts:219-223](../../src/features/charts/chartSheetWorkspaceService.ts#L219) and [255-263](../../src/features/charts/chartSheetWorkspaceService.ts#L255) commit the chart only into a sheet whose id is `activeSheetId`.
  - [chartSheetWorkspaceService.ts:104-133](../../src/features/charts/chartSheetWorkspaceService.ts#L104) then clears indicators, drawings, `drawingScopes` and the Undo history.
  - [SheetTabs.tsx:132-139](../../src/components/SheetTabs.tsx#L132) and [176](../../src/components/SheetTabs.tsx#L176) call it with no warning.
- **Checked by:** Run (B and B2).
- **Test:** [chartStoreUndo.test.ts:180-186](../../src/store/__tests__/chartStoreUndo.test.ts#L180) pins that the new sheet is empty. Its title says "the sheet that was saved", but with no active sheet nothing is saved. No test checks that the old content is kept.

### H2. The saved workspace grows with every sheet switch

- Each commit of a sheet stores the whole saved chart, and that includes the chart's list of sheets. So sheets nest inside sheets.
- **Where:** [chartSheetWorkspaceService.ts:51-63](../../src/features/charts/chartSheetWorkspaceService.ts#L51) takes `serialized.chartTabs[0]`. That object comes from `serializePersistedChartTab` ([workspacePersistence.ts:286-312](../../src/features/workspace/workspacePersistence.ts#L286)) and carries `sheets`, `activeSheetId` and `layoutMode` beside the chart content.
- **Measured** (one chart, 20 drawings in each sheet, saved text in characters):

| Sheets | Start | After 10 switches | Later |
|---|---|---|---|
| 2 | 27,468 | 164,388 | 575,148 after 40 switches (linear) |
| 3 | 54,852 | 8,338,512 | 92,612,772 after 15 switches |
| 4 | 109,620 | 51,153,396 | over 60 MB after 11 switches |

- In memory the nested objects are shared, so nothing shows. The full text is built at every autosave ([chartStore.ts:269-295](../../src/store/chartStore.ts#L269)), which runs about 260 ms after any change of a chart, a scroll included. Expect freezes and failed saves in a long session with three or more sheets.
- A restart flattens it, because reading a sheet keeps only the chart content: the 2-sheet text of 575,148 characters read back as 20,578. That helps only if the large text was saved and can be read.
- **Checked by:** Run (A). No test covers the saved size.

### H3. Switching sheets on an intraday chart can leave the wrong bars on screen

- Sheet on 5m, sheet on D, back to the 5m sheet: the 5m chart shows the daily bars.
- Two 5m sheets, candles and Heikin Ashi: the chart keeps the other sheet's bars.
- **Where:**
  - The load copies `displayBars` and `intraday` from the chart as it is ([chartSheetWorkspaceService.ts:293-299](../../src/features/charts/chartSheetWorkspaceService.ts#L293)) and asks for a read when time frame or chart type differ ([302-305](../../src/features/charts/chartSheetWorkspaceService.ts#L302), [326](../../src/features/charts/chartSheetWorkspaceService.ts#L326)).
  - That read returns early for a chart that holds intraday bars of its time frame, without building `displayBars` again ([chartInstrumentHydrationService.ts:289-302](../../src/features/charts/chartInstrumentHydrationService.ts#L289)).
  - `needsIntradayLoad` is false, because the key of the intraday bars is unchanged ([chartIntradayBarsService.ts:650-653](../../src/features/charts/chartIntradayBarsService.ts#L650)).
- **Checked by:** Run (E), at the level of these functions. Not seen in the running application, where a live feed or another rebuild may repair it later.

## Medium

| ID | What happens | Where | Checked by |
|---|---|---|---|
| M1 | "+" on a Renko or Heikin Ashi chart sets the chart type to candles but keeps the old bricks. No read is asked for | [chartSheetWorkspaceService.ts:104-133](../../src/features/charts/chartSheetWorkspaceService.ts#L104), [chartTabSessionController.ts:287-295](../../src/features/charts/chartTabSessionController.ts#L287) | Run (C) |
| M2 | A click on the sheet that is already active loads it again: Undo history and the selection are cleared, and a compare symbol's bars go empty until the tab is shown again. A double-click to rename fires two loads first | [SheetTabs.tsx:119-122](../../src/components/SheetTabs.tsx#L119), [212-214](../../src/components/SheetTabs.tsx#L212), [compareOverlayService.ts:77-89](../../src/features/charts/compareOverlayService.ts#L77) | Run (D) |
| M3 | The loading flag sticks when another chart or tab is selected during a read. The chart then shown has its scrollbar and date bar disabled until a later read of that chart ends. Fast arrow-key movement along the tab row can cause it | [chartSnapshotHydrationService.ts:155-157](../../src/features/workspace/chartSnapshotHydrationService.ts#L155), [186](../../src/features/workspace/chartSnapshotHydrationService.ts#L186), [211](../../src/features/workspace/chartSnapshotHydrationService.ts#L211); [chartInstrumentCompareController.ts:242](../../src/features/charts/chartInstrumentCompareController.ts#L242), [277-278](../../src/features/charts/chartInstrumentCompareController.ts#L277); used at [ChartCanvas.tsx:2674](../../src/components/ChartCanvas.tsx#L2674) and [2719](../../src/components/ChartCanvas.tsx#L2719) | Run (G) for the first path; Code for the second |
| M4 | Dragging a tab in an overflowing row: every reorder runs the effect that scrolls the active tab into view, so the row jumps and the tab lands elsewhere | [ChartTabs.tsx:218-220](../../src/components/ChartTabs.tsx#L218), [261-277](../../src/components/ChartTabs.tsx#L261), [387-401](../../src/components/ChartTabs.tsx#L387) | Code |
| M5 | A double-click inside the tab rename box throws away what was typed: it reaches the tab's own double-click, which starts the rename again | [ChartTabs.tsx:208](../../src/components/ChartTabs.tsx#L208), [484-487](../../src/components/ChartTabs.tsx#L484), [497-513](../../src/components/ChartTabs.tsx#L497) | Code |
| M6 | Only the text line of a tab selects it. The strips above and below the text and the side padding do nothing on a click | [ChartTabs.tsx:515-522](../../src/components/ChartTabs.tsx#L515), [787-803](../../src/components/ChartTabs.tsx#L787) | Code; the size of the dead area needs a look in the application |
| M7 | A manual price scale saved in a sheet is applied to a different symbol, so the candles can be off screen. The check for this runs only at startup | [chartSheetWorkspaceService.ts:173](../../src/features/charts/chartSheetWorkspaceService.ts#L173), [chartSnapshotHydrationService.ts:90-109](../../src/features/workspace/chartSnapshotHydrationService.ts#L90) | Code |

## Low

Checked by Run or Code:

- **Closed tabs:** closing more than 20 tabs at once keeps only the right-most 20, and the message says "Closed 20 tabs" ([closedChartTabs.ts:148-156](../../src/features/charts/closedChartTabs.ts#L148)). Run (F): 25 closed, 20 can come back.
- **Tab limit:** `openChartsAsNewGroup` does not check the limit of 10 charts ([chartGroupActions.ts:333-350](../../src/features/workspace/chartGroupActions.ts#L333)), and `repairChartGroups` keeps a larger tab from saved data. Today's callers stay within 10, so this is latent. Run (H).
- **Grid buttons:** a grid with more places than the tab has charts is filled with blank charts ([chartGroupActions.ts:280-297](../../src/features/workspace/chartGroupActions.ts#L280)); 3 × 3 on a tab of 2 charts adds 7. The tooltip does not say so ([ChartGroupBar.tsx:61-73](../../src/components/ChartGroupBar.tsx#L61)).
- **Sheet load drops fields:** `liveDay`, `brokerDays` and `drawingsFrom` are not carried over ([chartSheetWorkspaceService.ts:275-299](../../src/features/charts/chartSheetWorkspaceService.ts#L275)). The effect on today's bar was not checked in the application.
- **Damaged sheet:** dropped silently, with no notice and no backup copy, unlike damaged drawings ([workspacePersistence.ts:652-680](../../src/features/workspace/workspacePersistence.ts#L652)).
- **Rename box:** a right-click in it opens the tab menu, so there is no Cut, Copy and Paste menu ([ChartTabs.tsx:488-495](../../src/components/ChartTabs.tsx#L488)).
- **Tab drag:** the row does not scroll at its edges while a tab is dragged ([ChartTabs.tsx:390-401](../../src/components/ChartTabs.tsx#L390)).
- **Cost:**
  - "Add chart" and "Duplicate tab" deep-copy all price bars of each chart ([chartTabWorkspaceService.ts:88-95](../../src/features/charts/chartTabWorkspaceService.ts#L88)). Not measured.
  - A price-mode switch reads every open chart, hidden ones too ([chartTabSessionController.ts:223-255](../../src/features/charts/chartTabSessionController.ts#L223)).
  - Each sheet strip listens to all charts ([SheetTabs.tsx:55](../../src/components/SheetTabs.tsx#L55)), so up to 10 strips draw again at any change of any chart.
- **Maximize:** one app-wide value (`maximizedChartTabId`), not kept per tab and not saved.
- **Unused code:** `persistSheets` ([chartStore.ts:224-232](../../src/store/chartStore.ts#L224)), and eight older helpers in `chartTabWorkspaceService.ts` that only tests call: `createChartTabWorkspaceState`, `duplicateChartTabWorkspaceState`, `moveChartTabInList`, `buildActivateChartTabState`, `buildCloseChartTabState`, `buildCloseOtherChartTabsState`, `buildCloseChartTabsToRightState`, `buildResetChartTabState`.
- **To decide:** a copied chart keeps the drawing ids of the original ([chartTabWorkspaceService.ts:87-95](../../src/features/charts/chartTabWorkspaceService.ts#L87)), so an alert linked to a drawing can follow whichever copy is edited. Read only in part (`src/features/alerts/drawingAlertLinks.ts`).

Delegated, not checked again:

- Two menus can be open at once: the menu buttons stop the `mousedown` that closes other menus (`TileHeader.tsx:162`, `ChartTabs.tsx:595`).
- The tab right-click menu takes no focus and has no arrow keys (`ChartTabs.tsx:293-313`, `642-762`).
- A selected chart can be below the fold of a scrolling grid; nothing scrolls a tile into view (`RootApp.tsx:557-570`, `812-825`).
- The position of the tab menu assumes a menu of 166 × 40 (`chartTabContextMenuLayout.ts:1-2`).
- The rename state can outlive its tab after a middle-click on the box (`ChartTabs.tsx:203-207`).
- A chart tile cannot be selected from the keyboard through its header (`TileHeader.tsx:125`, `ChartTile.tsx:91-94`).
- Sheet names can repeat, and there is no limit on length or count (`SheetTabs.tsx:132-139`, `169`).
- Most setters in `chartTabStateMutationService.ts` give a new chart object when the value did not change, which draws again and asks for an autosave (`384-386`, `541-649`, `692-696`, `736-743`).
- In the single view the sheet strip has no `key`, so a dialog left open across a change of chart keeps a sheet of the chart before (`RootApp.tsx:598`).
- Drawings of a loaded sheet may sit on the wrong bars when bar positions moved since the sheet was saved (`chartSheetWorkspaceService.ts:290`). Needs a check in the application.

## Checked and sound

- The one repair rule (`repairChartGroups`) keeps every chart in exactly one tab, keeps the charts of a tab next to each other, and never drops a chart.
- Tab and chart actions pass the right kind of id. The drop place of a dragged tab counts tabs, not charts.
- A reopened tab or chart gets a new id when its old one is in use. Closed tabs are cleared when the database changes.
- The copy of an old layout under `workspace.chartLayout.v1.before-groups` is made before the first save in the new form.
- The charts of a tab are read one after another; a chart no longer on screen is passed over and read when its tab is shown. A stale read is discarded.
- The links Symbol and Time frame never reach a chart of another tab (`linkedChartIds`). The Crosshair link was read only in part.
- All sheet actions use the chart id they are given, never the active chart.
- The last tab cannot be closed: the action does nothing, and the row shows no close button for it.

## Rust settings and layout storage

Added later on 30 December 2026. Read-only, and checked by Code only: nothing was compiled or run.

**How it is stored.** Everything is in the table `settings` (`key`, `value`, `updated_at`) of the open database ([bootstrap.rs:277-281](../../src-tauri-shell/src/database/bootstrap.rs#L277)).

| Key | Holds | Written by |
|---|---|---|
| `workspace.chartLayout.v1` | The autosaved workspace: tabs, charts, sheets | `set_setting`, which must name the database |
| `workspace.chartLayout.v1.backup` | A copy of a layout that could not be read in full | `set_setting`, without a database name |
| `workspace.chartLayout.v1.before-groups` | The layout from before the tabs | `set_setting`, with a database name |
| `chart_layouts` | Every layout saved by name, as one list in one row | `save_layout`, `delete_layout` |

### Medium

**R1. An unreadable list of named layouts is treated as "no layouts", and the next Save or Delete wipes them all.**

- `read_saved_layouts` turns any failure to read the stored list into an empty list ([settings.rs:241-246](../../src-tauri-shell/src/database/settings.rs#L241)).
- `save_layout` and `delete_layout` then write back what they read ([settings.rs:44-60](../../src-tauri-shell/src/database/settings.rs#L44), [94-98](../../src-tauri-shell/src/database/settings.rs#L94)). There is no error and no copy is kept.
- The Layout Manager shows "No saved layouts yet." in that state ([LayoutManagerDialog.tsx:190-191](../../src/components/LayoutManagerDialog.tsx#L190)), so nothing warns the person.
- The autosaved workspace is treated better: an unreadable one is copied to `.backup` before anything replaces it ([workspacePersistence.ts:775-785](../../src/features/workspace/workspacePersistence.ts#L775)).
- It needs a damaged value, or one in another form, in the row `chart_layouts`. Today's code never writes one, so this is latent. One record with a missing field is enough to fail the whole list, because all three fields are required ([database.rs:1826-1832](../../src-tauri-shell/src/database.rs#L1826)).

**R2. The workspace is not saved when the window closes.**

- The autosave waits 260 ms after a change and then writes in the background ([chartStore.ts:269-295](../../src/store/chartStore.ts#L269)).
- The renderer has no close hook. A search of `src/` for `beforeunload`, `pagehide`, `onCloseRequested` and `visibilitychange` found none; only the menu command and the command palette call `saveCurrentActiveDatabase`.
- The Rust close handler waits only for a running price save ([main.rs:1566-1579](../../src-tauri-shell/src/main.rs#L1566)).
- So the last change before closing can be lost: a tab closed just before quitting comes back at the next start.
- The gap grows when the write has to wait. All interface writes share one lock ([ui_thread.rs:15](../../src-tauri-shell/src/ui_thread.rs#L15), [29-43](../../src-tauri-shell/src/ui_thread.rs#L29)). `sync_adjusted_eod_store` and `rebuild_adjusted_eod_store` are among them ([ui_thread.rs:87-108](../../src-tauri-shell/src/ui_thread.rs#L87)); that they can run long is an inference, their length was not measured. SQLite waits up to 15 s when busy ([bootstrap.rs:182](../../src-tauri-shell/src/database/bootstrap.rs#L182)).
- The same holds at a change of database: a write that arrives late is refused, which is right, and what it carried is not saved.

**R3. H2 (the growing save) reaches the disk.**

- No size limit exists on the path: the bridge passes the text as it is, and `write_setting_value` writes it as it is ([settings.rs:221-239](../../src-tauri-shell/src/database/settings.rs#L221)).
- Each autosave sends the full text to Rust and rewrites the row. With the sizes measured under H2 that is tens of megabytes for each save.
- The database runs in WAL mode ([bootstrap.rs:185](../../src-tauri-shell/src/database/bootstrap.rs#L185)). A search of `src-tauri-shell/src` found no `auto_vacuum`, no `VACUUM`, no `wal_autocheckpoint` and no `journal_size_limit`. So a replaced large value leaves the database file at its larger size.
- A layout saved by name in that state keeps the nested text: the same function builds it ([LayoutManagerDialog.tsx:60-62](../../src/components/LayoutManagerDialog.tsx#L60)), and Rust stores it as given. A restart flattens only the autosaved workspace. A stored named layout stays large until it is saved again or deleted.
- While a large write runs, the shared lock holds back the other interface writes, such as a change of a watchlist.

### Low

- **One row for all layouts:** every save, delete, list and load reads and parses every layout ([settings.rs:16-27](../../src-tauri-shell/src/database/settings.rs#L16), [71-82](../../src-tauri-shell/src/database/settings.rs#L71), [248-251](../../src-tauri-shell/src/database/settings.rs#L248)). The list needs only the names and dates.
- **No database name on named layouts or on `.backup`:** only `workspace.chartLayout.v1` must name its database ([settings.rs:140-162](../../src-tauri-shell/src/database/settings.rs#L140), [174](../../src-tauri-shell/src/database/settings.rs#L174)). `save_layout` writes into whichever database is open when the write runs, and the `.backup` write gives no name ([workspaceService.ts:20-25](../../src/features/workspace/workspaceService.ts#L20)). A late write during a change of database could land in the other database. The window is narrow.
- **One backup slot:** the `.backup` copy is overwritten by the next layout that cannot be read in full ([workspacePersistence.ts:775-792](../../src/features/workspace/workspacePersistence.ts#L775)).
- **Layout Manager failures are silent:**
  - Errors of save, load, delete and list go only to the console ([LayoutManagerDialog.tsx:45-47](../../src/components/LayoutManagerDialog.tsx#L45), [66-67](../../src/components/LayoutManagerDialog.tsx#L66), [82-83](../../src/components/LayoutManagerDialog.tsx#L82), [101-102](../../src/components/LayoutManagerDialog.tsx#L101)).
  - Saving under a name that exists replaces that layout without asking ([settings.rs:51-58](../../src-tauri-shell/src/database/settings.rs#L51)).
  - A layout that cannot be read closes the dialog with no message ([chartTabSessionController.ts:491-496](../../src/features/charts/chartTabSessionController.ts#L491)).
- **No Rust test** covers save, load, delete or list of layouts, or a damaged value. The three tests in `settings.rs` cover the refused keys and the database name only ([settings.rs:253-317](../../src-tauri-shell/src/database/settings.rs#L253)).

### Checked and sound

- A workspace write must name its database and is refused otherwise; the folder is held across the check and the write ([settings.rs:174-189](../../src-tauri-shell/src/database/settings.rs#L174)). This is tested.
- Each settings write is one statement (insert or update), runs off the window thread, and never overlaps another interface write ([settings.rs:221-239](../../src-tauri-shell/src/database/settings.rs#L221), [ui_thread.rs:29-43](../../src-tauri-shell/src/ui_thread.rs#L29)).
- The autosave queue sends one write at a time, keeps the newest text, reports a failure once, tries again after 1 s up to 30 s, and never marks a failed write as saved ([workspaceAutosaveQueue.ts:39-180](../../src/features/workspace/workspaceAutosaveQueue.ts#L39)).
- A workspace save does not clear the price cache ([tauriDesktop.ts:198-219](../../src/platform/tauriDesktop.ts#L198)).
- A refresh on the same database leaves the tabs alone; only a change of database restores the workspace ([chartRuntimeController.ts:145-155](../../src/features/workspace/chartRuntimeController.ts#L145)). After a change of prices only the charts on screen read again, and hidden ones are marked ([209-241](../../src/features/workspace/chartRuntimeController.ts#L209)).
- No Rust code reads the content of the saved workspace: the only use of its key is the constant at [settings.rs:136](../../src-tauri-shell/src/database/settings.rs#L136). The form of the saved text lives in the renderer only.
- The interface preferences are not stored through these commands. The renderer writes only the default price mode, the three workspace keys, the plugin settings and one Corporate Actions key with `set_setting`.

## Evidence runs

One script loaded the project's modules through Vite and called them. It wrote nothing into the project. It is not kept in the repository.

| Run | Calls | Input | Result |
|---|---|---|---|
| A | `buildSaveCurrentAsSheetState`, then `buildLoadSheetState` in turn over the sheets; size of `stringifyWorkspaceState` after each | One chart; 2, 3 and 4 sheets with 20 drawings each | The table under H2 |
| B | `buildSaveCurrentAsSheetState` | A chart with 20 drawings, 1 indicator, 3 drawings of another symbol, no sheets | Drawings 20 to 0, indicators 1 to 0, scopes 0. Neither set of drawing ids is in the saved text |
| B2 | `buildDeleteSheetState` on the active sheet, then `buildLoadSheetState` on the other | Two sheets, 20 drawings on the active one | After the delete: 20 drawings on screen, `activeSheetId` null. After the click: 0 drawings, ids not in the saved text |
| C | `buildSaveCurrentAsSheetState` | A Renko chart | `chartType` renko to candles; `displayBars` is the same array of bricks |
| D | `buildLoadSheetState` on the active sheet | A chart with a compare symbol holding 6 bars | `shouldHydrate` false; compare bars 6 to 0; history and selection cleared; `shouldHydrateChartTab` true |
| E | `applyTimeframeToTab`, `setTabChartType`, `buildLoadSheetState`, `applyEodResultToTab` | A 5m chart with intraday bars; sheets on 5m and D; then sheets on candles and Heikin Ashi | Back on the 5m sheet: 6 daily bars shown, `needsIntradayLoad` false. Back on the candle sheet: the Heikin Ashi bars stay |
| F | `rememberClosedChartTabs` | 26 tabs, 25 closed | Message "Closed 20 tabs"; 20 charts kept; the left-most 5 are not kept |
| G | `createChartSnapshotHydrationController().hydrateChartTabData` with a backend call held open | Charts A and B; B selected while A reads | A gets its bars; `isLoadingBars` stays true |
| H | `openChartsAsNewGroup` | 12 charts | The new tab holds 12 charts; the limit is 10 |

## Not covered

- The rest of the Rust side: how connections are opened and shared (`connection_registry.rs`), how the path of the open database is formed, and any limit of the Tauri bridge or of SQLite on the size of one value. Only the commands in `settings.rs` and what they call directly were read.
- The running application: every "Code" finding still needs a look there, the Rust ones included.
- `LayoutManagerDialog.tsx` and `LayoutManagerWindow.tsx` beyond the call that saves a layout.
- The crosshair link in `ChartCanvas.tsx` and `chartHoverStore.ts`, read only in part by the delegated reviewer.
- Whether the existing tests are complete. They were searched for the behaviours above, not read in full.

## Suggested order of work

These are suggestions. None is approved or started.

1. **H1 and H2**, in `chartSheetWorkspaceService.ts`, with tests: keep the chart's content when no sheet is active, and store only the chart content in a sheet.
2. **H3, M1, M2 and M7**, the same file: build the bars again on a sheet load and on "+", do nothing on a click on the active sheet, and check the price scale against the symbol shown.
3. **M3:** clear the loading flag when the chart that set it is no longer the selected one.
4. **M4 to M6**, in `ChartTabs.tsx`.
5. **R1**, a small Rust change in `settings.rs`: refuse to overwrite a list of named layouts that cannot be read, and keep a copy of it. It needs the Rustfmt check and a focused Rust test.
6. **R2**, a renderer change: save the workspace when the window closes.
7. The low items, each on its own decision.

R3 needs no change of its own: the fix of H2 removes its cause. Named layouts that were saved large before that fix stay large until they are saved again or deleted.

## Files read

- **In full by the auditor:** `src/features/workspace/chartGroups.ts`, `chartGroupActions.ts`, `chartSnapshotHydrationService.ts`, `workspaceService.ts`; `src/store/chartStore.ts`, `chartStoreTypes.ts`; `src/features/charts/chartTabSessionController.ts`, `closedChartTabs.ts`, `chartTabWorkspaceService.ts`, `chartSheetWorkspaceService.ts`, `chartAutoTileLayout.ts`.
- **In part by the auditor:** `src/features/workspace/workspacePersistence.ts`, `src/components/ChartTabs.tsx`, `SheetTabs.tsx`, `ChartTile.tsx`, `LayoutManagerDialog.tsx`, `src/features/charts/chartInstrumentHydrationService.ts`, `chartInstrumentCompareController.ts`, `chartIntradayBarsService.ts`.
- **For the Rust part, by the auditor:** in full `src-tauri-shell/src/database/settings.rs`, `src/features/workspace/workspaceAutosaveQueue.ts`; in part `src-tauri-shell/src/ui_thread.rs` (1-135), `database.rs` (the types of the inputs and of a saved layout), `database/bootstrap.rs` (176-200, 277-281), `main.rs` (the close handler, 1563-1590), `src/platform/tauriDesktop.ts` (176-240, 1005-1045), `src/features/workspace/chartRuntimeController.ts` (40-349), `src/components/LayoutManagerDialog.tsx` (14-228).
- **By the delegated reviewers:** `ChartTabs.tsx`, `ChartGroupBar.tsx`, `ChartTile.tsx`, `TileHeader.tsx`, `SheetTabs.tsx`, `chartTabStateMutationService.ts`, `chartActiveTabUpdateService.ts`, `chartLayoutPresets.ts`, `chartTabContextMenuLayout.ts`, `openInNewTab.ts`, `watchlistTab.ts`, `useReopenClosedTabShortcut.ts`, `chartLayoutPresetActions.ts`, `drawingScopeService.ts`, and parts of `RootApp.tsx`, `ChartCanvas.tsx` and `global.css`.
