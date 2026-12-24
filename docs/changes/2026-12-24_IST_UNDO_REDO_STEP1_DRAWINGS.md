# Undo and redo for drawings (step 1 of the undo design) — 24 December 2026 IST

Branch `claude/reference-apps-review-ee5e60`, from `main @ 50365b77`. Merged on 24 December 2026 in [PR #361](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/361) (`main @ aa83eeb5`) and [tested in the application](2026-12-25_IST_UNDO_REDO_APP_TEST_RESULTS.md), build `20261225.001259`. TypeScript only. It is step 1 of the [design](../plans/2026-12-24_IST_UNDO_REDO_DESIGN.md), approved by the owner on 24 December 2026 with its three recommendations.

[Step 2](2026-12-24_IST_UNDO_REDO_STEP2_ALERTS.md), alerts that follow their drawings, is built on top of this step. Put both in the same build.

## What changed

1. **Undo takes back the last change to a drawing, and Redo brings it back.** Before, Undo removed the last unlocked drawing, and there was no Redo. It covers add, move, edit, lock, unlock, delete and "Clear all drawings".
2. **One action is one step:** a whole drag, one Save in Drawing Properties, a new text with its words, one Auto Draw Apply, one kept pattern, one Scanner range. A drag back to the start, a Save without a change and a cancelled text are no step.
3. **Where:** the buttons Undo and Redo in the Tool Dock, which name the step in their tooltip and are grey when there is none; Undo and Redo in the Draw menu and the Command Palette; `Ctrl+Z`, `Ctrl+Y` and `Ctrl+Shift+Z`.
4. **The keys work in the whole main window**, but not while you type, inside a separate window such as the Scanner, or while a dialog covers the app.
5. **Each chart has its own list of the last 100 steps.** A step of another symbol waits until that symbol is on the chart again.

## Different from before

- After a restart the list is empty. Undo no longer removes drawings of earlier sessions one by one.
- A lock is a step too. Undo first takes back the lock, then the drawing. Before, Undo stepped over a locked drawing. So a locked drawing of an Auto Draw Apply no longer stays when the Apply is undone.
- "Undo Last Drawing" is now called "Undo". The macOS menu keeps its old text; its command does the same as the new Undo.

## How it works

- `chartHistoryService.ts` compares the tab before and after a change and stores only the drawings that changed. The list is the field `history` of the tab. It is in memory only: the workspace file is written from named fields.
- In the store, every action that changes drawings goes through one function, `changeDrawings`. A test fails when a new action for drawings has no undo test.
- The chart engine gives every drag its own number (`dragId`), so that all updates of one drag become one step.
- Each step remembers the first, middle and last bar it was made on, and their number. If they still have the same bar numbers, the drawing goes back exactly as it was. If not, it is placed by its saved times with `remapDrawingsAcrossTimeframe`, as after a symbol change.
- While a drawing is dragged or half placed, or the chart has no bars, Undo and Redo do nothing.
- If the drawing in the open Drawing Properties is changed by Undo or Redo, that window closes.
- A copied tab and a new sheet start with an empty list.

## Files

- New: `src/features/charts/chartHistoryService.ts`, `src/features/charts/drawingActivity.ts`, `src/features/app/useChartHistoryShortcuts.ts`, `src/features/app/editableKeyboardTarget.ts` (moved out of `CommandPalette.tsx`).
- Changed: `src/store/chartStore.ts`, `chartStoreTypes.ts`; `src/features/charts/chartTabStateMutationService.ts`, `chartTabWorkspaceService.ts`, `chartSheetWorkspaceService.ts`; `src/engine/ChartEngine.ts`, `types.ts`; `src/components/ChartCanvas.tsx`, `ChartToolDock.tsx`, `CommandPalette.tsx`, `KeyboardShortcutsDialog.tsx`; `src/features/app/appMenuModel.ts`, `menuCommandRouter.ts`, `commandPaletteSources.ts`; `src/RootApp.tsx`.
- Removed, because nothing uses them any more: `removeLastTabDrawing`, `removeLastDrawing` and `autoDrawBatchKey`.
- Tests: new `chartHistoryService.test.ts`, `chartStoreUndo.test.ts`, `chartHistoryShortcuts.test.ts`; changed `autoDrawBatchUndoRF3.test.ts`, `drawingLockProtection.test.ts`, `toolbarToggleStatesB17.test.tsx`, `AutoDrawAD2.test.tsx`, `patternDrawingMouse.test.ts`.

Not changed: how drawings look, the format of saved workspaces, indicators, alerts, Rust. No dependency was added.

Backups, in this worktree's `backups`: `pre_opencode_changes_20261224_223504_undo_redo_step1`, `pre_opencode_changes_20261224_224310_undo_redo_step1_added_scope_from_head` (three files, taken from the last commit after two of them had been changed) and `pre_opencode_changes_20261224_224751_undo_redo_step1_docs`.

## Checks, on Windows

- Typecheck of the renderer: PASS.
- Whole renderer test suite, in four parts at the same time: 4,212 tests pass, 1 skipped. One more test, for 5-minute charts, was added after that run and passes with its file (27 tests).
- The code was broken on purpose in 11 places, one at a time. The tests noticed every one.
- Speed: with 200 drawings on the chart, a mouse movement during a drag costs 0.06 ms instead of 0.01 ms for changing the list. Drawing the chart is not in this number.
- Not run: the application, a build of the renderer, Rust checks (no Rust file changed). The renderer CI checks that the built page loads.

## Windows checks

1. Move a trend line, press `Ctrl+Z`, then `Ctrl+Y`. Expect one jump back and one forward.
2. Clear all drawings, then Undo. Expect all of them in the same order.
3. Apply Auto Draw, then Undo once. Expect all its drawings to go.
4. Draw on the daily chart, delete the drawing, change to weekly, then Undo. Expect it on the right week. Change back to daily. Expect it on its days.
5. Draw on one symbol and change to another. Expect a grey Undo. Go back. Expect Undo to work.
6. Place a text and press `Esc`. Expect no new step. Place a text, type it, press Enter, then Undo once. Expect it to go.
7. Press `Ctrl+Z` while you type in the symbol search, and with the Scanner window in front. Expect no change on the chart.
8. Click the first point of a trend line and press `Ctrl+Z`. Expect nothing. `Esc` cancels the line.
9. Restart. Expect the drawings as you left them, and a grey Undo.
