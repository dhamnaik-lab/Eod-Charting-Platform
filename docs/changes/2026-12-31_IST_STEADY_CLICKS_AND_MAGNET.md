# Steady clicks and a better magnet — 31 December 2026 IST

On 31 December at 09:52 the owner wrote: "Start Batch 3". This is batch 3 of the drawing tools audit, the handling of drawings with the mouse (H-05, H-06, H-08, H-11, M-15, M-20, M-21, L-04, L-06, L-12, L-16), on the branch `claude/drawing-batch3-clicks-magnet`, from `main @ f41bc4c1` (with pull request 466), later joined with `main @ 749c38a6`.

**State on 31 December, 14:20 IST: merged on the owner's word "merge 470" as [PR #470](https://github.com/dhamnaik-lab/TickAnvil/pull/470) (`main @ 6e4e9b53`, 14:18 IST). Built by the owner from `cc9576b0` (build `20261231.130750`, EXE SHA-256 `CA3E0AFD4BDBF250E414C2B313A2E553A285650B9435E3D570A5072769F7219C`) and tested in the application by Claude: 21 checks pass, none failed, Esc during a drag not tested. `main` has no file that differs from the built commit.**

## What is different

| Before | Now |
| --- | --- |
| A click with a small shake of the hand moved a drawing (H-05) | A press that moves less than 4 pixels is a click. It selects and changes nothing. A drag starts at 4 pixels and follows the pointer from the place of the press |
| An arrow, a text, a horizontal ray, a cross line, a horizontal or vertical line jumped to the pointer when it was dragged (H-06) | It goes as far as the pointer goes |
| The magnet took every point to the high or low of the candle, however far away, and changed the prices of a whole drawing that was moved (H-08) | It takes a point to the open, high, low or close. Weak, the start value, reaches 10 pixels; strong takes every point. A whole drawing of two or more points keeps its shape while it is moved |
| Nothing turned the magnet round for a moment | Ctrl, held, turns it off, or on when it is off |
| Shift worked for Fib Circles only (M-20) | Shift, held: a line is level or rises at 45 degrees, a Rectangle, Ellipse, Gann Box or Fib Circles is as wide as it is high, while it is drawn and while an end is dragged. A whole drawing goes only sideways, or only up and down |
| Esc did nothing during a drag | Esc puts the drawing back, and no undo step stays |
| The price scale could not be dragged while a drawing tool was chosen | It can. A click on the scale puts no point |
| Tools with two points needed two clicks, and a double click drew a line of one bar (M-21) | Press, drag and release draws them, also the first line of a Parallel Channel. Two clicks work as before. The second press of a double click puts no point |
| The empty inside of a Rectangle, and the whole box around a sloping channel, blocked the chart: it could not be moved from there (M-15, H-11) | The inside counts only when it is filled, or when the drawing is selected. From the inside of a drawing that is not selected the chart is moved; a click there selects the drawing |
| Measure was clicked where a Gann Fan would be. The label of an Info Line, Trend Angle or Measure, the base line of a pitchfork and the box of a Projection took no click (L-04) | What is seen can be clicked |
| A line or level that was hidden still took clicks (L-16) | It takes none. When all of a drawing is hidden, its points can still be clicked |
| The cursor was a hand everywhere (L-06) | It says what a press does: move, take hold of a point, or change the size |
| After a click on the Favorites toolbar, Esc did not put the tool down (L-12) | It does |

**Where the magnet is set:** the magnet button at the right turns it on and off. The small corner of the button opens "Weak magnet" and "Strong magnet"; the menu Draw has both too. The choice is kept in this app (`eod-chart.magnet.strength.v1`). A magnet that was on before is on and weak now.

**Decided while writing:** the colours between the levels of a Fibonacci tool take no click, only its lines do, because they cover a great part of the chart. The small letters of a chart pattern and the labels of a Long or Short Position take none either.

## Limits

- Esc during a drag takes the drawing back, but the Redo list from before the drag is empty.
- On a log scale the gap between the lines of a Parallel Channel changes when it is moved up or down, because the gap is saved as a price (M-04, a later batch).
- With a small filled shape on top of a selected one, a press inside both goes to the upper one.
- Copying a drawing with Ctrl and a drag, as TradingView does, is not in this batch.

## How it works

- `src/engine/drawingPointerRules.ts` is new: the distances, `resolveMagnetPrice` and `alignSecondPoint` (Shift).
- `ChartEngine.ts`: `pointAt` turns every place under the pointer into a point, for the preview, the click and a dragged end. `hitTestDrawing` keeps a pointer inside a shape back until no line is found. `setMagnet` takes the place of `setMagnetEnabled`.
- `Renderer.ts` tells which lines are shown (`isDrawingLineShown`, `isFibonacciLevelShown`) and where a label stands (`getDrawingLabelBox`), with the same code that paints them.
- `distanceToEllipseBoundary` measures the real distance. Before, a flat ellipse was clicked up to 80 pixels beside its end.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests: 7,232 pass, 1 skipped as before. `renkoLive.test.ts` "sits at multiples of its size" went over its 5 second limit in one full run on a busy computer, and passes alone | PASS |
| Type check | PASS |
| For each of the 56 kinds: a grid of 5,800 places over the chart, what is painted against what takes a click, plain, selected, and with lines and fills hidden | PASS |
| For each of the 56 kinds: clicks with a shaking hand change nothing; dragged from four places, it goes as far as the pointer | PASS |
| In a real browser: draw by dragging, a shaking click, a drag with Esc, Shift, the magnet and its list, Ctrl, Esc on the Favorites toolbar, moving the chart from inside a Rectangle. No error on the page | PASS |
| Rust | Not run, no Rust file is changed |
| The check "Renderer tests, typecheck, build" of the pull request on `cc9576b0` | PASS |
| In the application on the owner's databases, build 20261231.130750: 21 checks, see below | PASS |
| Esc while a drawing is held, in the application | Not tested, see below |

**A second read** by a fresh pair of eyes found 13 points. 11 are corrected, among them the middle line of a Parallel Channel on a log scale, hidden lines that still took clicks, the flat ellipse, and an undo step that stayed after Esc on Renko. Two are left as they are, see the first and the third of the limits.

Older tests changed with the rules: the magnet (`DrawingMagnet.test.ts`), a drag from inside a locked box (`lockedDrawingPanReview9.test.ts`), the order of the inside of a box and a line (`patternDrawingMouse.test.ts`), and the words of the magnet button.

## To look at in the application

1. A trendline: click it with a small shake. It is selected and stands where it was. Undo has no new step.
2. An arrow, a text and a horizontal ray: drag each by its edge. None jumps.
3. Magnet weak: a point near a low goes to the low, a point in the empty part stays. Strong: every point goes to a price. Hold Ctrl: the magnet is off.
4. Magnet strong, and a whole trendline moved: both ends keep their distance.
5. Shift while a trendline and a Rectangle are drawn, and while a drawing is moved.
6. Drag a drawing and press Esc before the release.
7. Press, drag and release with Trend Line and with Rectangle.
8. A Rectangle that is not selected: the chart can be moved from its inside. Click its edge: it is selected, and can be moved from its inside.
9. Hide one level of a Fibonacci Retracement: a click where it was selects nothing.
10. A 5m chart, the RSI pane and a Renko chart: the same with a trendline.

## Seen in the application

Build 20261231.130750 from `cc9576b0`, 31 December 2026, 13:19 to 14:16 IST, by Claude with computer use, on the owner's profile and both real databases, in copies of the owner's tabs: BANKNIFTY 5m in "Intraday Database Test" with the Definedge feed running, and HDFCBANK D in "EOD DATABASE". The report with all numbers and 249 screenshots is `tmp/batch3-test-20261231/report.md` in the main folder; it is not in the repository.

| Test | Result | What was seen |
| --- | --- | --- |
| Click with a shake of 2 pixels, five on the middle and two on an end of a trend line (5m, RSI pane, Renko, D) | PASS | Selected; bar and price of both points the same; tooltip of Undo the same |
| Arrow Up, Text, Horizontal Ray, Cross Line, Vertical Line dragged 100 right and 50 down from beside their point; Arrow Up also on Renko | PASS | Each goes as far as the pointer, to the bar; none jumps |
| Weak magnet (5m and D) | PASS | 4 pixels from a low: the low (62398.15, 669.2). 37 to 47 pixels from every price of the candle: the ray stays at the click |
| Strong magnet, and Ctrl | PASS | About 345 pixels above a candle: its high (62479.85). With Ctrl held: the ray stays at the click |
| Whole trend line moved with the strong magnet (5m and D) | PASS | 34 bars and 156.7992 points between the ends before and after; on D 40 bars and 34.538635 |
| Shift | PASS | Level line (both ends 63109.2305); 45 degrees (229 x 228 screen pixels); Rectangle 169 x 169 |
| Press, drag and release with Trend Line and Rectangle; Trend Line and a double click | PASS | Drawn from the press to the release; the double click draws nothing |
| Inside of a Rectangle and a Circle (5m and D) | PASS | Not selected: the chart is moved and the shape stays on its candles; a click inside the Circle selects it; selected, the Rectangle is moved |
| Fibonacci Retracement with the 0.5 level hidden | PASS | A click where it was selects nothing; a click on 0.618 selects the tool |
| Price scale dragged with Trend Line chosen | PASS | The chart is squeezed and stretched; no point is placed |
| Favorites toolbar: click a tool, then Esc | PASS | The tool is put down |
| Log scale: Parallel Channel with a drag and one click, then a click on its middle line | PASS | Selected |
| Strong magnet, close and start again | PASS | The magnet is on and strong |
| The owner's own charts in both databases | PASS | Every drawing stands where it was; dates and prices in the saved layout are the same |
| Esc while a drawing is held (price pane, RSI pane, Renko) | Not tested | The computer-use tool presses no key while the mouse button is held; an Esc from a script is taken by the Claude app as "stop" |

**Seen in the same test, not acted on:**

1. With the feed running, "Chart Load Failure: Failed to load NSE_INDEX:BANKNIFTY. Chart data changed repeatedly during refresh" came up once, and the view of the chart changed during a drag.
2. The chart moves farther than the pointer when it is dragged: 130 to 132 pixels for 80, 90 to 93 for 60. At its newest candle it cannot be dragged to the left.
3. The context menu of a drawing in the lowest pane is cut off at the bottom of the chart.
4. The Properties window stays on the drawing it was opened for when another drawing is selected.
5. The number in the title "Renko [ATR, 84.90]" changes as the pointer moves.
6. A Circle has a light fill also when it is not selected, a Rectangle only while selected.
7. "Strong magnet" in the list of the magnet button also turns the magnet on.
8. After the restart TickAnvil did not connect to Definedge by itself; at the first start of that build it did.
