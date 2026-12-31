# A chart opens on the sheet "1", and Delete shows the sheet next to it — 30 December 2026 IST

On the branch `claude/charts-open-on-sheet-1`, from `claude/new-session-80bd28 @ 5c02a4d4`, which is [pull request #459](https://github.com/dhamnaik-lab/TickAnvil/pull/459) with `main @ a9830f3d` merged in. Not pushed, not merged and not built when this was written. The owner must rebuild the application to see it. TypeScript only, no Rust.

It stands on #459 ([record](2026-12-30_IST_SHEETS_KEEP_CHART_FLAT_SAVE.md)) and must be merged after it.

**Since then, 30 December 2026:**

- **Merged.** #459 went into `main` first, as merge commit `5d027d69`. This change followed in [pull request #460](https://github.com/dhamnaik-lab/TickAnvil/pull/460), as merge commit `1061c45c`. GitHub's check "Renderer tests, typecheck, build" had passed on both pull requests before the merge.
- **Built.** The owner built the portable application from `main @ 1061c45c`: `release\tauri-portable-win\TickAnvil Portable\TickAnvil.exe` of the main folder, SHA-256 `4FA83F3B6B3598A8A5ACD9B1815605911800921457D137C8C9EE836031F3B2A8`. The build number was not noted here.
- **Seen working in the application.** The results are in [Seen in the application](#seen-in-the-application-30-december-2026) at the end.

## Why

The owner, 30 December 2026: "Yes chart should open default as sheet one, because when I try to create 2nd sheet I have to create sheet 1 first and then I am able create sheet 2."

Until now a chart had no sheet. The strip under it showed only "+". The first "+" made the sheet 1, and only a second "+" made the sheet 2.

This change also closes the second half of H1 of the [audit of 30 December 2026](../audits/2026-12-30_IST_CHART_TABS_SHEETS_GROUPS_AUDIT.md): what a chart showed after its active sheet was deleted.

## What changed

### A chart always shows a sheet

- **The strip:** a chart without stored sheets shows one sheet, "1", selected. It has no x.
- **"+":** keeps what the chart shows as the sheet "1" and adds a new blank sheet after it, which is shown. The name box suggests "2". This holds for every chart, also one with plain candles.
- **A name for the first sheet:** a double-click on "1" renames it as any sheet. From then on the sheet is stored under that name, with what the chart shows. The chart itself does not change.
- **A click on "1"** while it is the only sheet does nothing.
- **Nothing is stored for the first sheet** until a second sheet is made or the first gets a name. A chart that never has a second sheet is saved exactly as before: no old layout needs converting, the saved text is no larger, and opening a database still writes nothing.

### Delete

- **The last sheet cannot be deleted.** The only sheet of a chart has no x, and the store refuses it too.
- **Deleting the sheet that is shown** shows the sheet before it, else the one after it. What the deleted sheet showed, its indicators and drawings, goes with it at once. Before, it stayed on the chart with no sheet selected, and the next click on a sheet or on "+" discarded it together with anything drawn since.
- **The text of the Delete box** now says so: "Its indicators and drawings are removed with it, and the sheet next to it is shown."
- **The bars are read again** when the sheet shown next has another time frame or chart type, as after a click on a sheet.

### A chart saved by an older version with sheets and none active

This is what a delete of the active sheet left behind before this change. The strip shows its sheets with none selected, as before. At the next click on a sheet, or on "+", what the chart shows is kept as a sheet of its own under the lowest free number, so nothing is lost. A sheet that was deleted under the older version can come back once this way. Reading the workspace alone changes nothing.

### One rule in place of two

What the chart shows is put away before another sheet takes its place: into the active sheet, or, with no active sheet, into a new sheet of its own. "+" and a click on a sheet both use this rule (`sheetsWithChartPutAway`).

The rule of #459, that a chart with plain candles gets only one sheet on its first "+", is gone again, with its three helpers (`newSheetKeepsChart`, `showsOnlyWhatNewSheetStartsWith`, `sameSavedValue`). Every chart is on its first sheet now, so there is no exception.

## Not changed

- **The saved form of a workspace**, and a chart that stays on its first sheet.
- **A click on the sheet that is already shown**, when the chart has stored sheets: it still loads the sheet again (M2 of the audit).
- **H3, M1, M3 to M7 and R1 to R3** of the audit.
- **The names:** two sheets can still have the same name, and the name box still suggests the count of sheets plus one.
- **The help text.** "The numbers below the chart switch between them, and the + beside them adds one" is still true.

## Files

- `src/features/charts/chartSheetWorkspaceService.ts`: `FIRST_SHEET_ID`, `shownSheets`, `sheetsWithChartPutAway`; `buildDeleteSheetState` shows the neighbour and returns null when nothing changes; `buildRenameSheetState` stores the first sheet when it gets a name; `buildLoadSheetState` is split, its second half (`showSheetOnChart`) is also what Delete uses.
- `src/components/SheetTabs.tsx`: the strip shows `shownSheets`; the x only while another sheet is left; the text of the Delete box.
- `src/features/charts/chartTabSessionController.ts`: `deleteSheet` does nothing for the last sheet, and asks for a read when the sheet shown next needs one.
- New tests:
  - `src/components/__tests__/sheetTabsFirstSheet.test.tsx`: the strip, 4 tests.
  - `src/features/charts/__tests__/sheetOneAndDelete.test.ts`: the actions of the store, 6 tests.
  - `src/features/charts/__tests__/chartSheetWorkspaceService.test.ts`: 25 tests now. The group for H2 is as it was; the groups for the first sheet, "+", a name, Delete and the older save are new or written again.
- Existing tests, expectations only. Their fixtures press "+" on a chart with plain candles, which now has the sheet "1" as well:
  - `src/features/charts/__tests__/closedChartTabsUX21.test.ts`: one test; its three sheets are "1", "First", "Second", and its title no longer says "two sheets".
  - `src/features/charts/__tests__/tabsHoldChartsUX26.test.ts`: chart `n3` has three sheets (two places).

## Checks

Run in the worktree of the branch, with the packages of the main checkout. One after another.

- **Renderer typecheck:** `tsc -p tsconfig.json --noEmit`: PASS.
- **Sheet service tests:** PASS, 25 of 25.
- **The new strip and store tests** with the older strip test and the service tests, four files: PASS, 49 of 49.
- **The areas around it:** `vitest run src/features/charts src/features/workspace src/store src/components src/features/alerts src/features/app`: 198 files, 1,936 tests; 1,934 passed. Two ran out of time at the 5 s limit: "sits at multiples of its size and goes on from day to day" in `renkoLive.test.ts`, and "shows the newly imported days after an intraday import" in `intradayImportDailyChart.test.ts`. Neither has sheet code. Run alone, the two files pass, 26 of 26, with those tests at 3.3 s and 3.9 s.
- **One run of the same command before that was not normal:** many test files did not load at all, and only 55 tests were counted. The same code passed when the command was run again at once. The cause was not found.
- **Ten files together**, among them the import boundary test, `chartStoreUndo.test.ts`, `chartGroupsUX25.test.ts`, `closedChartTabsUX21.test.ts` and `tabsHoldChartsUX26.test.ts`: PASS, 171 of 171.

Not run: the whole test suite, and the application. The application was run later; see [Seen in the application](#seen-in-the-application-30-december-2026).

## Backup

In the worktree, `backups/`: `pre_opencode_changes_20261230_161417_sheet1_default_first_sheet`. It holds the three source files and the test files of this change as they were before it.

## Risks to watch

- **Delete is final at once.** What the deleted sheet showed is gone when Delete is pressed, not at the next click. The box says so. There is no Undo for it, as before.
- **After Delete on a minute chart** the wrong bars can show when the sheet shown next has another time frame or chart type. This is H3 of the audit, which is open; it happens after a click on a sheet in the same way.
- **An alert on a drawing of a deleted sheet** is not told that the drawing is gone. This was read in the code and not tried; a change of sheet never told the alerts.
- **A chart with sheets and none active**, from an older save, gets a sheet more at its next click. See above.

## To check in the application after a rebuild

All eight were done on 30 December 2026 and passed. See [Seen in the application](#seen-in-the-application-30-december-2026) below.

1. A new chart with a symbol: the strip shows "1", selected, with no x.
2. Press "+": the name box suggests "2". Create it: "1" and "2" stand in the strip, "2" is shown and is blank, and now "2" has an x.
3. Draw on "2", select "1", select "2": each sheet has its own drawings.
4. On "2", press the x and Delete: "1" is shown with its drawings, the strip shows only "1", and it has no x.
5. Double-click "1" and name it "Swing": the chart does not change. Press "+": the name box suggests "2".
6. A chart with three sheets: delete the middle one while it is shown: the sheet before it is shown.
7. Close the application and start it again: the sheets and what they hold are as left. A chart that was never given a second sheet shows "1".
8. A tab with several charts: each chart shows its own "1".

## Seen in the application, 30 December 2026

Tested by Claude with computer use, about 16:47 to 17:08 IST, in the owner's portable build of `main @ 1061c45c` (the SHA-256 is at the top of this file). On the owner's word it was done on the database "Intraday Database Test" and the owner's profile, with no test copy. Only new test tabs were used, and they were closed again. The owner's four tabs were looked at and not changed.

All PASS:

- **A new chart** shows the sheet "1", selected, with no x. Seen on a blank chart and on one with BANKNIFTY.
- **"+"** suggests "2". Afterwards "1" and "2" stand in the strip, and "2" is shown, blank, with an x.
- **What the chart showed** (an SMA(20) and a horizontal line) is kept on "1" and comes back when "1" is selected.
- **Each sheet** keeps its own indicators and drawings.
- **Delete:** the box has the new text. After Delete of "2" the sheet "1" is shown with its content, and the only sheet has no x.
- **A name:** a double-click renames "1" to "Swing". The chart does not change, and "+" then suggests "2".
- **A name for the first sheet of a chart with nothing stored for it** ("1" to "First") works.
- **Three sheets, the middle one deleted while it is shown:** the sheet before it is shown.
- **20 quick switches between two sheets:** no freeze, and the right content each time.
- **A tab with several charts** ("BANKNIFTY · 4 charts"): each chart shows its own "1".
- **Restart:** a test chart with the sheets "1" (SMA and a line) and "2" (one line, shown) was closed with the application and came back the same. The owner's charts were as before.
- **The saved layout,** read from the database without writing to it, while a test chart was open: no sheet held another sheet. The owner's 12 charts in multi-chart tabs were saved with no sheet at all, as before. The whole layout was 35,664 characters with 14 charts after those 20 switches.

After the test the saved layout was back to 4 tabs and 13 charts, 29,050 characters.

Not tried in the application:

- A chart from an older save that has sheets and none active.
- Delete when the sheet shown next has another time frame or chart type.
- An alert on a drawing of a deleted sheet.

Seen on the way, not part of this change: after the restart Definedge did not reconnect by itself. Connect was not clicked, so no more is known.
