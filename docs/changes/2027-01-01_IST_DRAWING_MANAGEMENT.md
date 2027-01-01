# Managing drawings: list, small bar, clone, order, hide, lock and scale tags — 1 January 2027 IST

On 1 January at 02:45 the owner wrote: "Can you complete all batches at once. Each bach each Git branch, You have my approval for push. Do not merge or delete." This is batch 6 of the drawing tools audit (H-12, H-19, H-22, L-01, L-11, L-15) with two small faults of batch 4. Branch `claude/drawing-batch6-manage`, on top of `claude/drawing-batch5-maths` (PR #482).

**State: merged as [PR #489](https://github.com/dhamnaik-lab/TickAnvil/pull/489) (`main @ 34eae184`) on 1 January 2027, built and tested in the application.**

## What is different

| Before | Now |
| --- | --- |
| A drawing that was hidden with "Visible" in its Properties could not be found again (H-12) | **List of drawings**: a small window with every drawing of the active chart, the one in front first. Each has an eye, a lock and a delete. A click selects it and brings it on the screen, a double click opens its Properties. The Tool Dock, the menu Draw, the command palette and a right click on the chart open it. The right click also offers "Show hidden drawings" when there are any |
| No hide all, no lock all | Both in the Tool Dock, in the list and in the menu Draw. "Hide all" is for the drawings of all charts and for now: nothing in the drawings changes, and after a start of the app they are there again. Marks of the Scanner, Auto Draw and the Backtester stay. A new drawing brings the others back |
| The tool was put down after each drawing | It still is. With "Keep drawing" in the Tool Dock it stays picked until Esc |
| Nothing beside a selected drawing | **A small bar** over the chart: color, width, line type, Properties, clone, front, back, lock, hide, delete. It shows only while a drawing is selected, not on hover, and not while its Properties are open. Its grip moves it, and the place is kept. Draw > Selected Drawing > "Show Its Bar on the Chart" switches it off |
| No clone, no order | Clone, Bring to front and Send to back, in the bar, in the menu of a drawing and (order) in the list and in the menu Draw. A clone lies a little to the right and lower, on every scale |
| No drawing showed its place on the scales (H-22) | A selected drawing shows its prices on the price scale and its dates on the time scale. Horizontal Line, Horizontal Ray, Cross Line and Vertical Line show theirs always; "Tag on the scale" in their Properties switches that off |
| Fib Spiral and Measure were called "Tool" in Undo, and several tools had two names (L-01) | One table of names for the dock, the menus, the palette, Properties, the list and Undo |
| The menu Draw had 10 of 53 tools (L-11) | It has all of them, in the groups of the Tool Dock |
| "Remove drawings" listed "Trend Line 1", "Trend Line 2", and a locked one did nothing (L-15) | Each entry has its prices, its date or its words. A locked one is grey and says why, a hidden one is there too |
| After Cancel in Properties the Delete key did nothing until the chart was clicked | The keys belong to the chart again, after the text field too |
| The line of a colored Fib Fan level had the color of the grid inside the grid | It has the color of its level. The other lines have the color of the grid |

Every change of a drawing is one step of Undo, "Hide", "Lock all" and the order too. Undo names it.

## Rules that were chosen

- A drawing that is not on the chart (hidden, or not chosen for this time frame) is not selected, so that Delete never takes off one that nobody sees. Shift+Delete does nothing while all drawings are hidden, and says so.
- The colors that are tried while the palette is open are one step of Undo.
- A Vertical Line is painted after all others, over every pane, so it has no front and back.
- The price scale does not get wider for a tag: the chart would jump at each click. A long number is squeezed.
- Saved with a drawing: `scaleTag: false` when its tag is switched off. Nothing else is new in a saved chart, and an older build ignores it.
- Kept in the profile: "Keep drawing", the switch of the bar and its place.

## How it works

- `src/features/drawings/drawingList.ts` makes the rows; `src/components/DrawingListWindow.tsx` is the window.
- `src/components/DrawingBar.tsx` is the bar. Its changes go through the same code as OK in Drawing Properties.
- `src/features/charts/chartTabStateMutationService.ts` (`deleteTabDrawing`, `setTabDrawingsVisible`, `setTabDrawingsLocked`, `orderTabDrawing`), and four actions in `chartStore.ts`. `chartHistoryService.ts` keeps the order of a step.
- `src/engine/drawingScaleTags.ts` says which prices and bars of a drawing are shown; `ChartEngine.ts` puts them with the other tags. `shiftedCopy` in `ChartEngine.ts` makes a clone with the code that moves a drawing.
- `src/features/app/appMenuModel.ts` builds the menu Draw from `DRAWING_TOOL_GROUPS`, and `menuCommandRouter.ts` accepts every tool of them.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests (8,022 passed, 1 skipped as before) | PASS |
| Type check | PASS |
| `drawingList.test.ts`, `drawingScaleTags.test.ts`, `drawingBar.test.tsx`, new; `tabsWindowsMenusUX13.test.ts` with every tool of the dock | PASS |
| The clone of all kinds, on a regular and on a log scale: it lies as far away on the screen | PASS |
| In a real browser, dark and light, at 1366, 420 and 340 pixels: list, bar, menus, keep drawing, hide all, keys after a window closes. No error on the page | PASS |
| Rust | Not run, no Rust file is changed |
| In the application: build `20270101.131444` from `0394db7a`, which holds #482 and #489 to #492, on the owner's databases and profile, 1 January 2027, 13:28 to 13:59 IST | PASS. Not seen: the tip of the Undo button |

**A second read** by a fresh pair of eyes found 10 points, all corrected: an unseen drawing could be selected by Undo and then deleted; Auto Draw and kept patterns stayed invisible while all was hidden; two color choices could become one step; the tags of a Cross Line had the wrong color; Ctrl+Z did nothing in the list; dates in the list left out the holidays of the exchange; "Line type" for arrows; "Show hidden drawings" while all was hidden; front and back of a Vertical Line; the bar in a chart narrower than itself.

## To look at in the application

1. Draw a trend line and click it: the bar is there, its prices are on the price scale and its dates on the time scale. Click an empty place: all are gone.
2. In the bar: color, width, line type, Clone, Lock, Hide. Ctrl+Z takes back each one. Move the bar by its grip; it stays there after a restart.
3. Tool Dock, "List of drawings": eye, lock, delete, a click, a double click, Front, Back.
4. "Hide all" with two charts side by side: both are clean, marks of the Scanner stay. Draw a line: all are back.
5. "Keep drawing": three trend lines one after the other, then Esc.
6. Properties of a Horizontal Line: untick "Tag on the scale".
7. The menu Draw: each group has its tools. Pick one that was not there before.
8. Lock a line, right click the chart, "Remove drawings": it is grey and says why.
9. Right click a drawing, Properties, Cancel, Delete: the drawing goes. Ctrl+Z.
10. Your own charts in both databases: a Horizontal Line, a Horizontal Ray, a Cross Line and a Vertical Line now have a tag on the scale. Nothing else looks different.
