# Indicators in the same undo and redo list (step 3 of the undo design) — 24 December 2026 IST

Branch `claude/undo-redo-indicators`, from `main @ aa83eeb5`, which holds [step 1](2026-12-24_IST_UNDO_REDO_STEP1_DRAWINGS.md) and [step 2](2026-12-24_IST_UNDO_REDO_STEP2_ALERTS.md). Merged on 25 December 2026 in [PR #363](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/363) (`main @ 13ebfebe`) and [tested in the application](2026-12-25_IST_UNDO_REDO_APP_TEST_RESULTS.md), build `20261225.001259`. TypeScript only. It is the last step of the [design](../plans/2026-12-24_IST_UNDO_REDO_DESIGN.md).

## What changed

1. **Undo and Redo cover indicators:** add, edit, hide, show, move a pane up or down, remove, and "Clear Indicators". A custom formula counts too. Before, none of these could be taken back.
2. **One list for drawings and indicators.** Undo takes back what you did last, whichever it was. The same buttons, menu entries and keys are used, and the tooltip names the step, for example "Undo: remove RSI(14)".
3. **An indicator comes back complete:** its settings, its place, the height of its pane, whether the pane was collapsed, and its price range. A study that is calculated from it works again.
4. **Indicators belong to the chart, not to a symbol.** So an indicator step can be undone on any symbol. A step for a drawing of another symbol still waits until that symbol is shown.
5. **An open settings window closes** when Undo or Redo changes or removes its indicator. Other settings windows stay open.

## Good to know

- A new change, of a drawing or an indicator, clears Redo for both.
- Pane heights, collapsed panes and price ranges are not steps of their own. They only come back together with their indicator.
- Indicator steps also work on a chart without a symbol. A drawing step still waits for the bars, and Undo does not jump over it.
- Alerts on indicators do not change, as before. An alert stays when its indicator is removed.

## How it works

- In the store, every action that changes the list of indicators goes through `changeIndicators`. A test fails when a new one has no undo test.
- An indicator step in `chartHistoryService.ts` stores the whole list before and after, because the order counts. The lists exist already, so this costs almost no memory.
- The settings of a pane are kept with the step when the pane goes, also when it goes through Undo. Panes that stay keep what you set on them in the meantime.
- After Undo or Redo the store names the changed indicators (`indicatorStepEvents.ts`), and the chart closes their settings window.

## Files

- New: `src/features/charts/indicatorStepEvents.ts`.
- Changed: `src/features/charts/chartHistoryService.ts`, `src/store/chartStore.ts`, `chartStoreTypes.ts`, `src/components/ChartCanvas.tsx`, `KeyboardShortcutsDialog.tsx` (one text).
- Tests added to `chartHistoryService.test.ts` (15) and `chartStoreUndo.test.ts` (11).

Not changed: how indicators are calculated or look, the format of saved workspaces, alerts, Rust. No dependency was added.

Backup, in the worktree `.claude/worktrees/scanner-slice-a-layout-46b439/backups`: `pre_opencode_changes_20261224_233639_undo_redo_step3_indicators`.

## Checks, on Windows

- Typecheck of the renderer: PASS.
- Whole renderer test suite, in four parts at the same time: 4,255 tests pass, 1 skipped.
- The code was broken on purpose in 12 places, one at a time. The tests noticed every one.
- Not run: the application, a build of the renderer, Rust checks (no Rust file changed). The renderer CI checks that the built page loads.

## Windows checks

1. Add an RSI, make its pane taller, remove it, then Undo. Expect the RSI with the same height. Redo. Expect it to go.
2. Change the RSI period and save, then Undo. Expect the old period.
3. Use "Clear Indicators" in the Chart menu with three indicators, then Undo once. Expect all three in the same order.
4. Draw a line, add a MACD, draw a second line. Press `Ctrl+Z` three times. Expect the second line, the MACD and the first line to go, in this order.
5. Draw on one symbol, change to another and add an RSI. Undo. Expect the RSI to go. Undo is then grey until you return to the first symbol.
6. Open the settings of an indicator that you changed before, click on the chart and press `Ctrl+Z`. Expect the settings window to close.
7. Move a pane down, then Undo. Expect the old order.
