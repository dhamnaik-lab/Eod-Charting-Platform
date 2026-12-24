# Alerts follow delete, undo and redo (step 2 of the undo design) — 24 December 2026 IST

Branch `claude/reference-apps-review-ee5e60`, from `main @ 50365b77`, on top of [step 1](2026-12-24_IST_UNDO_REDO_STEP1_DRAWINGS.md). Merged on 24 December 2026 in [PR #361](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/361) (`main @ aa83eeb5`) and [tested in the application](2026-12-25_IST_UNDO_REDO_APP_TEST_RESULTS.md), build `20261225.001259`. TypeScript only. [Design](../plans/2026-12-24_IST_UNDO_REDO_DESIGN.md), section 4.

## What was wrong

An alert was switched off only when its drawing was deleted by keyboard, by right-click or in Drawing Properties. After a delete from the Tool Dock or the Draw menu, "Clear all drawings" or Undo, the alert stayed on for a line that was no longer there. This was found by reading the code.

## What changed

1. **Every way to remove a drawing now switches its alert off** and marks it "missing": Tool Dock, Draw menu, keyboard, right-click, Drawing Properties, Clear, Undo and Redo.
2. **When Undo or Redo brings the drawing back, its alert is linked again.** It is switched on if the removal had switched it off. An alert that you had switched off yourself stays off.
3. **When Undo or Redo moves a drawing, its alert gets that line.**
4. **A copy counts.** While another open chart, or a saved sheet, still has the same drawing, the alert stays on. Before, a delete by keyboard on a copied tab switched it off.
5. Two small timing faults are gone. A line that was moved and deleted within a quarter of a second no longer comes back as "linked". A move followed at once by a symbol change is read on the bars it was made on.

## How it works

- The chart store says "the drawings of this chart changed" after every change, undo and redo (`drawingChangeEvents.ts`). `drawingAlertLinks.ts` listens and changes the alerts. The main window starts it once. The store does not import the alerts, so the load order of the start files stays as it was.
- The three alert functions in `ChartCanvas.tsx` are gone. The chart itself no longer changes an alert when a drawing changes.
- Moves are saved once the drawing has been still for 250 ms, as before.
- Writes go through `updateAppSettings`, one after another, so a quick delete and undo cannot cross. Nothing is written when no alert changes.
- Which alerts a removal switched off is kept in memory only, like the undo list.

## Limits

- When a move was made on a daily chart and is undone on a weekly or longer chart, the alert takes its line from the bars of that chart. This is how the app already reads a line that is moved on a weekly chart. The ends can then be some days off.
- Closing or resetting a chart, or deleting a sheet, does not change alerts, as before.

## Files

- New: `src/features/alerts/drawingAlertLinks.ts`, `src/features/charts/drawingChangeEvents.ts`, `src/features/alerts/__tests__/drawingAlertLinks.test.ts`.
- Changed: `src/store/chartStore.ts`, `src/components/ChartCanvas.tsx`, `src/RootApp.tsx`, `src/features/alerts/eodAlerts.ts` (one function exported), `ScannerOverlayRemoval.test.ts`, `intradayChartToolRulesIEOD01I7.test.ts`.

Not changed: how alerts are checked, the format of alerts and settings, indicators and their alerts, Rust. No dependency was added.

Backup, in this worktree's `backups`: `pre_opencode_changes_20261224_231628_undo_redo_step2_alerts`.

## Checks, on Windows

- Typecheck of the renderer: PASS.
- Whole renderer test suite with steps 1 and 2, in four parts at the same time: 4,229 tests pass, 1 skipped. 16 of them are new for this step. They run the real chart store and the real settings service on made-up settings.
- The code was broken on purpose in 11 places, one at a time. The tests noticed every one.
- Not run: the application, a build of the renderer, Rust checks (no Rust file changed). The renderer CI checks that the built page loads.

## Windows checks

Use a line with an alert on a daily chart, and keep the Alert Manager open.

1. Delete the line with the Tool Dock. Expect the alert to be off, with "Missing drawing". Undo. Expect the alert to be on again.
2. Do the same with Draw > Delete Selected Drawing, and with "Clear all drawings".
3. Switch the alert off yourself, delete the line, then Undo. Expect the alert to stay off.
4. Move the line, then Undo. Expect the price of a horizontal line in the Alert Manager to go back.
5. Duplicate the tab and delete the line on the copy. Expect the alert to stay on.
6. The nine checks of [step 1](2026-12-24_IST_UNDO_REDO_STEP1_DRAWINGS.md).
