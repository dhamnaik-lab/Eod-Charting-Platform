# Undo and redo for drawings and indicators · design · 24 December 2026 IST

**Status:** approved by the owner on 24 December 2026, with the three recommendations of section 9. All three steps are merged and [pass their 21 checks in the application](../changes/2026-12-25_IST_UNDO_REDO_APP_TEST_RESULTS.md). Steps 1 and 2 are merged in [PR #361](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/361): see the change records of [step 1](../changes/2026-12-24_IST_UNDO_REDO_STEP1_DRAWINGS.md) and [step 2](../changes/2026-12-24_IST_UNDO_REDO_STEP2_ALERTS.md). [Step 3](../changes/2026-12-24_IST_UNDO_REDO_STEP3_INDICATORS.md) is merged in [PR #363](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/363). Section 2 describes the app before step 1.
**Baseline:** the code was read at `main @ fff733d3`. `main` is now `50365b77` (PR #356). Of the files named here, that pull request changed only `menuCommandRouter.ts`.
**Project path:** `E:\TA Projects\EOD Charting Platform`.

**Goal.** Every change you make to a drawing or an indicator can be taken back with Undo and brought back with Redo, one action at a time.

## 1. Short answer

- Each chart keeps a list of its last 100 changes. Undo and Redo walk through that list.
- It covers adding, moving, editing, locking, deleting and clearing drawings, and adding, editing, hiding, moving, removing and clearing indicators.
- It works from two buttons, the Draw menu, the Command Palette, and `Ctrl+Z`, `Ctrl+Y` and `Ctrl+Shift+Z`.
- The list lives in memory only. The saved workspace file does not change, so an old workspace opens as before.
- It is built in three small pull requests. No Rust change and no new dependency.

## 2. What happens today

| Fact | Where |
| --- | --- |
| Undo removes the last unlocked drawing in the list. It is not a history. | `removeLastTabDrawing`, `chartTabStateMutationService.ts:806` |
| It cannot take back a move, an edit, a lock, a delete or "Clear all drawings". | same |
| There is no Redo and no undo for indicators. | no code found |
| Deleting and clearing drawings do not ask first, so a wrong click loses the work. | `ChartToolDock.tsx`, `ChartCanvas.tsx` |
| While a drawing is dragged, the chart sends one update for each mouse movement and no signal at the end. | `ChartEngine.ts:841` |
| All changes already go through a few store actions. This makes the work small. | `chartStore.ts:739-798` |

**A fault found while reading.** When a drawing with an alert is deleted by keyboard, by right-click or in Drawing Properties, its alert is marked "missing" and switched off. When the same drawing is deleted from the Tool Dock or the Draw menu, or removed by "Clear all drawings" or by today's Undo, nothing does that. The alert stays on for a line that is no longer there. This was read in the code, not tried in the application. Step 2 repairs it, because undo needs the same link.

## 3. How it will behave

### What counts as one step

| You do | Steps |
| --- | --- |
| Drag a drawing or one of its points, however long | 1 |
| Save in Drawing Properties or in the indicator settings | 1 |
| Save without a change, or drag something back to where it was | 0 |
| Type a new text on the chart | 1. If you cancel the text: 0 |
| Apply Auto Draw, keep a pattern, or add a Scanner range as drawings | 1 for the whole group |
| Clear all drawings, or clear all indicators | 1 |
| Delete, lock or unlock one drawing | 1 |
| Add, remove, hide, show or move one indicator | 1 |

### Rules

1. **Each chart has its own list.** Undo works on the active chart.
2. **Drawings belong to their symbol, indicators to the chart.** Undo takes the newest step you can see: an indicator step, or a drawing step of the symbol on the chart. A step of another symbol is skipped and waits until you return to that symbol. So Undo never changes something on a symbol that is not shown.
3. **A new change clears Redo**, as in other programs. The Redo steps of other symbols stay.
4. **Other drawings are not touched.** A step stores only the drawings it changed.
5. **A drawing returns to its day.** After a change of time frame, Renko or more loaded bars, it is placed by its saved time (section 4).
6. **An indicator returns complete:** its settings, its position, its pane height, whether the pane was collapsed, and its price range. A study that used it as its source works again.
7. **Selection.** Undo and Redo select the drawing they bring back or change. If they remove it, or if the step is a group, nothing is selected.
8. **Open windows.** If Undo changes the drawing or indicator whose settings window is open, that window closes. Otherwise Save would write old values back.
9. **Busy chart.** Undo does nothing while you drag, while a drawing is half placed, or, for a drawing step, while the chart has no bars yet. `Esc` cancels a half-placed drawing, as today.

### Buttons, menu and keys

- **Tool Dock:** the present button becomes "Undo", with "Redo" beside it. The tooltip names the step, for example "Undo: move Trendline (Ctrl+Z)". A button is grey when there is nothing to do.
- **Draw menu and Command Palette:** "Undo Last Drawing" becomes "Undo", and "Redo" is new. The internal command `menu:undoDrawing` keeps its name, because the macOS menu sends it.
- **Keys:** `Ctrl+Z`, and `Ctrl+Y` or `Ctrl+Shift+Z`. They work in the whole main window, so also after a click in the sidebar. They do not work while you type in a field, where `Ctrl+Z` belongs to the text, or inside a separate window such as the Scanner.

### What will be different from today

- **After a restart the list is empty.** Today's Undo also removes drawings from earlier sessions, one by one. The new Undo takes back only what you did since the chart was opened. To remove old drawings, use Delete or Clear (decision 1).
- **Locked drawings.** Today Undo steps over a locked drawing. The new Undo goes back in order: it first takes back the lock, and only the next Undo takes back the drawing. Redo restores both.

## 4. How it works inside

### The list

It is a new optional field `history` on `ChartTabState`, so a change and its step are saved in the same update and cannot get out of line.

```ts
interface ChartHistoryStep {
  scope: string;            // 'indicators', or the symbol key from getDrawingScopeKey
  label: string;            // 'move Trendline'
  mergeKey?: string;        // joins the updates of one drag or one new text
  drawings?: { id: string; index: number; before: ChartDrawing | null; after: ChartDrawing | null }[];
  indicators?: { before: OverlayIndicator[]; after: OverlayIndicator[]; panes: RemovedPaneState };
}
interface ChartHistory { done: ChartHistoryStep[]; undone: ChartHistoryStep[] }
```

- `before: null` means the drawing was added. `after: null` means it was deleted. `index` keeps the drawing order.
- **Limit:** 100 steps in `done` for each chart. The oldest goes first. Steps point to objects that exist already, so the memory needed is small.
- **Not saved:** `serializePersistedChartContent` writes named fields only, so `history` never reaches the workspace file.

### Recording

- One new file, `src/features/charts/chartHistoryService.ts`, holds pure functions: `recordStep`, `undoStep`, `redoStep` and the two labels for the buttons.
- The store wraps its actions: compare the tab before and after, build the step, add it. The functions in `chartTabStateMutationService.ts` stay as they are, except `removeLastTabDrawing`, which goes.
- Changes the app makes itself are not recorded: a new time frame, Renko, more loaded bars, or a symbol change.
- "No change" is decided by comparing values. Fields that are `undefined` count as absent, because Drawing Properties writes such fields.

### Joining updates

- **Drag:** the engine gives every drag its own number, never used twice in a session, and sends it with each `drawingUpdate`. Updates with the same number become one step, which keeps the first `before` and the last `after`.
- **New text:** adding the empty text and typing it share one key. Add and then edit is one "add". Add and then cancel leaves no step.
- **Groups:** a new action `addDrawings(list, tabId, label)` replaces the three loops in `ChartCanvas.tsx` (lines 639, 684 and 1466).

### Putting a drawing back

The app already saves the time of each point, and places drawings by that time when a symbol is loaded (`bindLoadedInstrumentDrawingScope`). Undo uses the same function:

1. The step remembers the first, middle and last bar it was made on, and their number. If these bars still have the same bar numbers, the drawing is put back unchanged, also with a point ahead of the last bar.
2. If not, `remapDrawingsAcrossTimeframe` places it on the bars shown now.
3. A drawing from an old workspace without saved times gets them when the step is recorded.

**Limit:** in case 2, a point ahead of the last bar goes to the last bar, unless it finds its own Renko brick.

*Not chosen:* moving every stored step along with each change of time frame. It keeps points ahead of the last bar in more cases, but every place in the code that moves drawings, six today, would have to remember to do it.

### When the list is emptied

| Event | Result |
| --- | --- |
| Close, reset, open a layout, load a sheet, change the database | Empty. These build a new tab already |
| **Duplicate a tab** | Must be emptied in code. It copies the whole tab with `structuredClone` |
| **Save as a new sheet** | Must be emptied in code. `applyPlainCandleSheetToTab` keeps the other fields of the tab |
| Another symbol, time frame, chart type or price mode | Stays |

### Alerts on drawings (step 2)

- The three alert functions move from `ChartCanvas.tsx` to one new file, `src/features/alerts/drawingAlertLinks.ts`. The store tells it about every change of drawings through `drawingChangeEvents.ts`, so all ways to delete behave the same.
- **Delete, clear, or an Undo that removes:** the alert becomes "missing" and is switched off, as today for the keyboard. It stays on while another open chart or a saved sheet still has the drawing, as after "Duplicate tab".
- **An Undo or Redo that brings the drawing back:** the alert is linked again. It is switched on only if that same delete had switched it off in this session.
- **An Undo or Redo of a move:** the alert gets the line's new place.
- Writes go through the existing `updateAppSettings`, which runs one after another. Today's functions read and write without that queue, so a quick delete and undo could cross.

## 5. Steps

Each step is one pull request, with a backup first, and needs your approval. All three are built.

| Step | Content | Size | Main files |
| --- | --- | --- | --- |
| 1 | The list, all drawing changes, buttons, menu, keys | M | New `chartHistoryService.ts`; `chartStore.ts`, `chartStoreTypes.ts`, `chartTabWorkspaceService.ts`, `chartSheetWorkspaceService.ts`, `chartTabStateMutationService.ts`, `ChartEngine.ts` (drag number, busy check), `ChartCanvas.tsx`, `ChartToolDock.tsx`, `appMenuModel.ts`, `menuCommandRouter.ts`, `commandPaletteSources.ts`, `KeyboardShortcutsDialog.tsx` |
| 2 | Alerts follow delete, undo and redo; the fault in section 2 | S | New `drawingAlertLinks.ts`; `ChartCanvas.tsx`, `chartStore.ts` |
| 3 | Indicators in the same list | S to M | `chartHistoryService.ts`, `chartStore.ts`, `ChartCanvas.tsx` |

Put steps 1 and 2 in the same build. With step 1 alone, a drawing brought back by Undo could have an alert that is still switched off.

## 6. Tests

**New, on the pure functions**

- Every action: change, undo, redo. The drawings and indicators equal the state before and after.
- A long mixed series of changes, then undo to the start and redo to the end.
- A drag of 200 updates is one step; a drag back to the start is none.
- New text: typed, cancelled, left empty.
- Two symbols with an indicator step between them (rule 2).
- Undo after daily to weekly, daily to 5 minutes, to Renko and back, and after older intraday bars were loaded.
- An indicator that feeds another study is removed and brought back.
- The 100-step limit. Duplicate and new sheet start empty. The saved workspace text contains no `history`.

**Existing tests that must change**

| Test | Why |
| --- | --- |
| `autoDrawBatchUndoRF3.test.ts` | Uses `removeLastTabDrawing`. It must still prove that one Undo removes one Apply |
| `drawingLockProtection.test.ts` | One case describes today's Undo and locked drawings |
| `toolbarToggleStatesB17.test.tsx` | Looks for the label "Undo last drawing" |
| `intradayChartToolRulesIEOD01I7.test.ts` | Reads the alert code in `ChartCanvas.tsx`, which moves in step 2 |

**Checks to run:** the renderer typecheck, the focused tests, then the whole renderer suite. No Cargo run is needed.

**Checks in the application, after your build**

1. Move a trendline, press `Ctrl+Z`, then `Ctrl+Y`.
2. Clear all drawings, then Undo. All return in the same order.
3. Apply Auto Draw, then Undo once.
4. Draw on the daily chart, delete, change to weekly, then Undo. The drawing is on the right week.
5. Draw on one symbol, change to another and add an RSI. The first Undo removes the RSI. The second does nothing until you return to the first symbol.
6. Delete a line with an alert from the Tool Dock, look in the Alert Manager, then Undo and look again.
7. Remove an RSI with a changed pane height, then Undo.
8. Press `Ctrl+Z` while typing in the symbol search. The chart does not change.
9. Restart. The drawings are as you left them, and Undo is grey.

## 7. Not included

- Zoom, time frame, chart type, colours, pane heights and compare lines. They are views, not work that is lost.
- Watchlists, your alert rules, sheets, imports and price data.
- A list that survives a restart.
- A message when the changed drawing is outside the visible part of the chart. The tooltip names the step instead.
- A live Scanner overlay that was cleared together with the drawings, or hidden by "Keep as drawing". Undo brings back or removes the drawings only.

## 8. Risks

| Risk | Protection |
| --- | --- |
| A new way to change drawings is added later and forgets to record | All store actions use one recording function, and a test lists them |
| A drawing returns to the wrong bar | It uses the same placing function as a symbol change; tests for each change of bars |
| Dragging becomes slower | One small comparison for each mouse movement. Measure in step 1 with 200 drawings |
| Undo and open settings windows disagree | The window closes (rule 8) |

**Other plans.** The object list (step 3.4 of the Advanced Charting plan) needs "delete by id". It should use the same recording. Bar Replay (step 2.3) hides later drawings, so its design must say what Undo does during a replay.

## 9. Decisions for the owner

| No. | Decision | Recommendation |
| --- | --- | --- |
| 1 | After a restart, Undo no longer removes older drawings one by one. Is that right? | Yes. It protects old drawings from an extra click |
| 2 | Should `Ctrl+Z` work in the whole main window, or only after a click on the chart? | Whole main window, except while typing |
| 3 | Repair the alert fault together with this work (step 2)? | Yes. Undo needs the same code |

## 10. How sure is this?

- Everything in section 2 was read in the code. The application was not opened and none of its tests were run.
- The order rules (rules 1 to 4) were tried in a small throwaway model outside the project: 3,000 random series of changes on two symbols, with no mismatch. The model does not cover placing a drawing on other bars, or the application's own code.
- The sizes are estimates.
