# Sheets: "+" keeps the chart, and a sheet holds the chart alone (audit H1 and H2) — 30 December 2026 IST

On the branch `claude/new-session-80bd28`, from `main @ a50a4735`. Not committed, not merged and not built when this was written. The owner must rebuild the application to see it. TypeScript only, no Rust.

`main` has moved on to `a9830f3d` since (pull requests #455, #457 and #458). They change none of the source files of this change. They do add to the top of `HANDOFF.md` and of the next-thread prompt, as this change does, so those two must be joined by hand at the merge.

The two faults were found by the [audit of 30 December 2026](../audits/2026-12-30_IST_CHART_TABS_SHEETS_GROUPS_AUDIT.md), as H1 and H2. That file has the other findings; all of them are still open.

**Since then, 30 December 2026:**

- **Merged.** Committed, and merged into `main` in [pull request #459](https://github.com/dhamnaik-lab/TickAnvil/pull/459), as merge commit `5d027d69`. GitHub's check "Renderer tests, typecheck, build" had passed before the merge.
- **The two files were joined.** `main @ a9830f3d` was merged into the branch before that, and the top of `HANDOFF.md` and of the next-thread prompt was joined by hand then.
- **#460 came after it.** [Pull request #460](https://github.com/dhamnaik-lab/TickAnvil/pull/460) ([record](2026-12-30_IST_CHARTS_OPEN_ON_SHEET_1.md)) stands on this change and was merged as `1061c45c`. It corrects the second half of H1, so the whole of H1 is corrected now. The other findings of the audit are still open.
- **One rule of this record was replaced by #460:** the rule for a chart with plain candles. Every chart is on the sheet "1" from the start now, so "+" always keeps the chart and always suggests "2". `newSheetKeepsChart` is gone again. The last sheet of a chart can no longer be deleted.
- **Built and seen in the application,** together with #460. The owner built the portable application from `main @ 1061c45c`. The results are in the record of #460, under [Seen in the application](2026-12-30_IST_CHARTS_OPEN_ON_SHEET_1.md#seen-in-the-application-30-december-2026).

## What changed

### H2: a sheet holds the chart alone

- **Before:** each time a sheet was left, by a click on another sheet or by "+", the whole saved chart went into it, and the saved chart names its sheets. So each sheet held every other sheet. Nothing showed in memory, where the nested parts are shared. The saved text grew with each switch: in a line with 2 sheets, and about 1.6 times for each switch with 3 or more.
- **Now:** a sheet takes the content of the chart only: symbol, time frame, chart type, settings, indicators and drawings. It no longer takes the list of sheets, the active sheet or the layout mode of the chart.
- **Measured** (one chart, 20 drawings in each sheet, saved text in characters):

| Sheets | Before, after 10 switches | Before, later | Now, after 40 switches |
|---|---|---|---|
| 2 | 164,388 | 575,148 after 40 | 20,578 |
| 3 | 8,338,512 | 92,612,772 after 15 | 27,380 |
| 4 | 51,153,396 | over 60 MB after 11 | 34,182 |

- **A workspace saved large before this change** becomes small by itself: reading a sheet always kept only the content of the chart, so the next start reads it small and the next save writes it small.
- **A layout saved by name while it was large** stays large in the database until it is saved again under its name, or deleted. The database file does not get smaller by itself after a large value is replaced.

### H1: "+" on a chart without sheets keeps the chart

- **Before:** a chart starts without sheets. The first "+" put a blank candle sheet in its place. Its indicators, its drawings, also those kept for other symbols, its chart type and its settings went into no sheet. There was no Undo, and the autosave wrote the loss about a quarter second later.
- **Now:** when such a chart shows more than a new sheet starts with, "+" first keeps it as a sheet of its own. The new blank sheet is added after it and is shown, as before.
- **What counts as more:** anything that differs from a new sheet. A drawing, on the symbol shown or on any other symbol the chart has shown; an indicator; a compare symbol; another chart type; any other setting, the left axis included.
- **The names:** the kept sheet takes the lowest number that no sheet has, normally "1". The name box of "+" then suggests "2", so the result is "1" (the chart as it was) and "2" (the new blank sheet). When the person types the number of the kept sheet for the new one, the kept sheet takes the next free number.
- **Selecting the kept sheet** brings everything back. It is saved with the workspace like any other sheet.
- **A chart that shows only plain candles** is as before: "+" suggests "1" and adds that one sheet. (Replaced by #460: such a chart is on the sheet "1" too, and "+" keeps it and suggests "2".)
- **A chart that has sheets** is as before: its active sheet takes the chart before the new sheet is added.
- **After the last sheet of a chart was deleted** the chart is without sheets again, so "+" keeps what it shows in the same way. (Since #460 the last sheet cannot be deleted.)

Details:

- The check for "more than a new sheet starts with" compares the saved form of the chart with the saved form of a new sheet, field by field. The order of the fields does not count.
- The Undo history is emptied by "+", as before. It belongs to the sheet that was left.
- For the alerts a drawing in a saved sheet counts as being on a chart (`src/features/alerts/drawingAlertLinks.ts`), so an alert on a kept drawing is not marked as missing. This was read in the code and not tried.

## Not changed

- **After the active sheet is deleted.** The chart still shows what the deleted sheet held, with no active sheet. While other sheets are left, the next click on a sheet or on "+" still discards it, and with it anything drawn since the delete. This is the second half of H1. Keeping it there would bring the deleted sheet straight back. The clean correction is for Delete to show the sheet next to the deleted one, which changes what Delete does. It waits for the owner's word. **Answered since by #460:** Delete of the sheet shown now shows the sheet before it, else the one after it. See the [record of #460](2026-12-30_IST_CHARTS_OPEN_ON_SHEET_1.md).
- **H3, M1 to M7 and the Rust findings R1 to R3** of the audit. The cause of R3 is gone with H2.
- **The help text.** "The + beside them adds one" is still true.

## Files

- `src/features/charts/chartSheetWorkspaceService.ts`: `serializePersistedSheetWorkspace` leaves out the sheets of the chart; new `newSheetKeepsChart`; `buildSaveCurrentAsSheetState` keeps the chart first.
- `src/components/SheetTabs.tsx`: the suggested name counts the kept sheet. Two lines.
- `src/features/charts/__tests__/chartSheetWorkspaceService.test.ts`: 16 new tests in two groups, "a sheet holds the chart alone (audit H2)" and ""+" on a chart without sheets (audit H1)".
- Two existing test files, expectations only. Their fixtures press "+" on a chart that has a drawing, so the chart now has the kept sheet "1" as well:
  - `src/features/workspace/__tests__/chartGroupsUX25.test.ts`: the sheets of the fixture are "1", "First", "Second" (three places), and their count is 3.
  - `src/features/charts/__tests__/tabsHoldChartsUX26.test.ts`: the sheets of chart `c2` are "1", "Kept".

## Checks

Run in the worktree of the branch, with the packages of the main checkout. One after another.

- **Sheet service tests:** `vitest run src/features/charts/__tests__/chartSheetWorkspaceService.test.ts`: PASS, 19 of 19.
- **The areas around it:** `vitest run src/features/charts src/features/workspace src/store src/components src/features/alerts src/features/app`: 196 files, 1,919 tests; 1,918 passed. One ran out of time at the 5 s limit: "sits at multiples of its size and goes on from day to day" in `renkoLive.test.ts`. That test has no sheet code and takes about 3.5 s on its own; alone the file passes, 24 of 24. `HANDOFF.md` records that a test of this file ran out of time in the same way for the change before this one.
- **Nine files together**, among them the import boundary test, `renkoLive.test.ts`, `chartStoreUndo.test.ts`, `closedChartTabsUX21.test.ts` and `sheetTabsKeyboardB15.test.tsx`: PASS, 179 of 179.
- **Renderer typecheck:** `tsc -p tsconfig.json --noEmit` (TypeScript 7.1.2, 1,800 files): PASS. This is the command of the `renderer` profile of `validate-change.ps1`, run directly.
- **The evidence script of the audit,** run again on the changed code: the sizes of the table above; and after "+" on a chart with 20 drawings, 1 indicator and 3 drawings of another symbol, the chart has 2 sheets and both sets of drawings are in the saved text.

Not run: the whole test suite, and the application. The application was run later, see "Since then" at the top. No test covers the suggested name "2" in the dialog itself; the rule behind it (`newSheetKeepsChart`) is tested.

## Backups

In the worktree, `backups/`:

- `pre_opencode_changes_20261230_150928_sheets_h1_h2_keep_chart_flat_sheet`: the service, `SheetTabs.tsx` and the test file of the service.
- `pre_opencode_changes_20261230_151427_sheets_h1_h2_fixture_tests`: the two existing test files.
- `pre_opencode_changes_20261230_151917_sheets_h1_h2_documents`: `HANDOFF.md`, the next-thread prompt and the audit file.

## Risks to watch

- **A sheet "1" for a chart that looks plain.** Any difference from a new sheet counts, a resized indicator pane too. This errs on the safe side: nothing is lost, and a sheet that is not wanted can be deleted.
- **Deleting the kept sheet while it is not shown is not possible**, as for any sheet: only the active sheet has the x. Select it first.
- **A layout saved by name before this change** may be large. See H2 above.

## To check in the application after a rebuild

Seen on 30 December 2026 together with #460, in the owner's build of `main @ 1061c45c`. The list below is as it was written, before #460:

- **1 and 2** passed, with an SMA(20) and one horizontal line on the chart.
- **3** (a drawing on a second symbol) is not among the results recorded. It counts as not tried.
- **4** no longer holds. Since #460 a new chart is on the sheet "1", and "+" suggests "2".
- **5** was done with two sheets and 20 quick switches, not with three sheets: no freeze, and the right content each time. The saved layout, read from the database, had no sheet inside another sheet.
- **6** passed.

1. A chart with a symbol, two drawings and an indicator, and no sheets. Press "+": the name box suggests "2". Create it: the sheets "1" and "2" stand below the chart, "2" is shown and is blank.
2. Select "1": the drawings and the indicator are back. Select "2", then "1" again: the same.
3. Before step 1, put a drawing on a second symbol in the same chart and go back to the first symbol. After step 1, select "1" and change to the second symbol: its drawing is there.
4. A new chart with a symbol only. Press "+": the name box suggests "1", and one sheet is made.
5. A chart with three sheets, each with a drawing. Switch among them about twenty times: no slowing down, and each sheet keeps its own drawing.
6. Close the application and start it again: the sheets and what they hold are as left.
