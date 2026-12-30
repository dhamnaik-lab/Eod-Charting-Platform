# Drawing settings and data you can trust — 30 December 2026 IST

The owner asked for a read-only audit of every drawing tool and setting on `main @ 6ab1f77`. It lists 64 faults in 8 batches. On 30 December the owner agreed to the plan, and this is batch 1: the ten faults that lose work or change a drawing that was not touched. On the branch `claude/drawing-settings-batch1`. **Not merged, not built, not looked at in the application.**

## What is different

| Before | Now | Audit |
| --- | --- | --- |
| With several charts in a tab, Drawing Properties closed at once, or when another chart was clicked | It belongs to the chart of its drawing. It stays while you work on another chart, and closes when its drawing or its chart goes | C-01 |
| A change of colour on a W chart moved the points of a daily drawing, or gave them other dates | Only a value that you typed is written. Everything else of the drawing stays exactly as it was | C-03 |
| A Fibonacci level could be changed once. A second change did nothing, or changed another level | Every level of the nine Fibonacci tools can be changed as often as you like. Each row shows the style that the chart draws | C-04, H-15, M-06 |
| A new candle threw away what was typed in the open window | It stays. Only a typed bar number goes, when older bars or another time frame give the bars other numbers | H-16 |
| Delete selected the next drawing, so Delete held down took off all of them | Nothing is selected after Delete | H-17 |
| A locked drawing could be moved from Drawing Properties | Its place cannot be changed until it is unlocked. Its style can | M-12 |
| A wrong value closed the window and saved nothing, or something else, without a word | A message says what is wrong, and the window stays open | part of M-09 |
| Clear All said nothing | It says how many were cleared, how many locked ones stay, and that Ctrl+Z brings them back | M-14 |
| A saved drawing without its points stopped the whole chart from drawing | It is left out when the layout is read. The layout is kept as a copy first, and a message says so, as before for other damaged items | M-18 |
| A copied chart had drawings with the ids of the first, so moving a line on the copy moved the alert of the first | Every copy has drawings of its own | M-19 |
| A change in the last quarter second before closing was lost | It is saved first, for two seconds at most | L-08 |

## How it works

- `src/features/drawings/drawingPropertiesForm.ts` is new. It holds what was in `ChartCanvas.tsx`: what the window shows for a drawing, and the drawing after Save. It keeps three states: as opened, as typed, and as the drawing is now. Save writes the difference between the first two.
- A Fibonacci level has a name (`level:retracement-02`) and had an older one by its number (`level:0.236`). The window wrote the older one and the renderer read the newer one first. The older names are still read, from drawings and from templates, and are never written.
- `uiStore` has `drawingPropertiesTabId`: only that chart shows, saves and closes the window.
- An alert follows its drawing only when the line changed. A new colour, saved on a W, M, Q or Y chart, gave the alert dates that daily bars do not have.
- `saveOnLeave.ts` is new: it saves a waiting change when the window loses the focus and when Alt is pressed. The close button in the title bar waits for the save. No Rust file changed.

## Checks

| Check | Result |
| --- | --- |
| A save that changes the colour leaves every point as it was: all 56 kinds of drawing, on D, saved on W and back on D, and made on 5 minutes and saved on D | PASS |
| Every level of the nine Fibonacci tools: two changes of colour, off, on. Looked at in what the real renderer draws | PASS |
| Undo, the open window beside another chart, copies with sheets, damaged layouts, the last save, alerts on W | PASS |
| `ChartCanvas` itself with two charts in a simulated page: open, type, a new candle, click and work on the other chart, save, undo, close a chart | PASS (not kept in the repository, it needs a package that the project does not have) |
| All renderer tests: 5,475 passed, 1 skipped, 273 of them new | PASS |
| Type check | PASS |

**A second read** of the whole change by a fresh pair of eyes found six points. All are corrected, each with a test: the alert dates above, typed bar numbers after older bars were loaded, templates made from old Fibonacci drawings, the size of a text that fits its words, two older names of the Fib Wedge, and a close while a save was running.

## To look at in the application

1. Two charts in one tab: open Properties of a line on the left one, click the right one, type, save.
2. A daily trendline with an alert: go to W, change its colour, come back to D.
3. A Fib Retracement: change the colour of 0.618 twice.
4. Draw something, close the app at once with the X, open it again.

## Remaining

- Merge on the owner's word.
- Not part of this batch, seen on the way: a line that is really moved on a W, M, Q or Y chart, or gets its alert there, gives the alert the dates of those bars. On M and Q the daily check may find no such day. It is older than this change.
- Next: smaller, classic settings windows for indicators and drawings, with the options that are missing. The owner has seen a working picture and said yes.
