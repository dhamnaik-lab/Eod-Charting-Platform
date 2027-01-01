# Drawings: a drag that does not repaint the candles, sharp lines, no dots at rest — 1 January 2027 IST

On 1 January at 02:45 the owner wrote: "Can you complete all batches at once. Each bach each Git branch, You have my approval for push. Do not merge or delete." This is batch 7 of the drawing tools audit (H-18, M-16, M-17, L-02, L-03). Branch `claude/drawing-batch7-speed`, on top of `claude/drawing-batch6-manage`.

**State: merged as [PR #490](https://github.com/dhamnaik-lab/TickAnvil/pull/490) (`main @ 8d1e2b5e`) on 1 January 2027, built and tested in the application.**

## What is different

| Before | Now |
| --- | --- |
| Each step of a drag painted the whole chart again and wrote to the store (H-18) | The candles are painted once, without the drawing. After that only the upper canvas is painted, with the drawing and its tags on the scales. The chart is saved once, when the button is let go: one step of Undo |
| Esc during a drag wrote the old place back as another change | Nothing was saved, so nothing is written. Undo has no step for it |
| All drawings were painted, also the ones far outside of the view (M-16) | A drawing is left out where nothing of it can be seen. Tools that go on to the edge of the chart are always painted |
| A Regression Trend was worked out again on every frame and twice on a mouse move | Once for the same bars and points |
| Level and upright lines lay between two pixels of the screen: two pale rows instead of one clear one (M-17) | They lie on whole pixels, on a screen with any scale (100, 125, 150 %). Lines of 1.4 are one clear pixel wide at 100 % |
| After moving the window to a screen with another scale the chart could stay blurred until its size changed | It gets the pixels of the new screen at once |
| Small dots stayed on the points of a line that is not selected (L-02) | Dots only while a drawing is selected or placed. When every line and area of it is switched off, the dots stay, or it could not be found again |
| The tint of a selected Rectangle was missing for some colors (L-03) | It is there with every color |

## Found on the way

- The labels of Fibonacci levels, of Projection and of Pitchfan stayed at the edge of the chart when the drawing itself was far outside. A label now goes where its line leaves the chart, and goes away with it.
- A Fib Channel, a Trend-Based Fib Extension and a Fib Time Extension with all levels switched off were invisible, but took clicks. Now their points show.
- Measure shows its two points while it is selected, like the other tools.
- A point that is not painted takes a click only where something else of the drawing is: the third point of a Rotated Rectangle, the corners of an Ellipse and the center of a Circle no longer take a click in an empty place. A press on the center of a filled Circle moves it. Once it is selected, its points work as before.

## Rules that were chosen

- While a drawing is dragged, the prices in Drawing Properties and in the list stay as they were. They follow when the button is let go.
- A drag that is cut off by another symbol, time frame, chart type or tool puts the drawing back. Before, its last step was already saved.
- New bars during a drag (live, or older ones in front) do not end it.
- Slanted lines stay as they are: they have no whole pixels to lie on.
- Nothing new is saved with a drawing.

## How it works

- `src/engine/ChartEngine.ts`: `drawingDragState.shown` is the drawing where the pointer has it. `restingDrawings` are the others, for the lower canvas. `paintLiftedDrawing` paints it on the upper one. `putDraggedDrawingDown` ends the drag and sends one `drawingUpdate`. `watchPixelRatio` listens to the scale of the screen.
- `src/engine/drawingView.ts` (`isDrawingInView`) says whether a drawing can be seen.
- `src/engine/Renderer.ts`: `sharpSegment`, `traceSegments` and `traceBox` for sharp lines, `drawAnchorHandle` for the dots, `labelPlaceInView` for the labels.
- `src/engine/DrawingAdvancedGeometry.ts`: `calculateRegressionChannel` keeps its results for an array of bars.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests (8,156 passed, 1 skipped as before) | PASS |
| Type check | PASS |
| 40 steps of a drag: the lower canvas is painted once | PASS |
| `drawingView.test.ts`, new: every tool, with extensions, long texts and thick lines, at 96 places of the view on a regular and a log scale. Where a drawing is left out, nothing of it would have been seen | PASS |
| `drawingSharpness.test.ts`, new: 13 tools at 6 scales of a screen and 4 widths lie on whole pixels; dots; tint; a change of the scale of the screen | PASS |
| `drawingClickAreas.test.ts`, stricter: a point that is not painted no longer counts as a place where something is seen | PASS |
| In a real browser, dark and light: drag, let go, Esc, Undo, a level and a vertical line with their tags. No error on the page | PASS |
| Rust | Not run, no Rust file is changed |
| In the application: build `20270101.131444` from `0394db7a`, which holds #482 and #489 to #492, on the owner's databases and profile, 1 January 2027, 13:28 to 13:59 IST | PASS for what was tested. A line held for 13 seconds on a live 5s chart did not jump (15:12 IST). Not tested: Esc while the button is held, alone and with another tool after it (the test tool cannot press it), a second screen, and many drawings compared with the build before |

**A second read** by a fresh pair of eyes, with about 4,000 random shapes for each tool, found no drawing that was wrongly left out. It found 5 small faults, all corrected: the price label of the crosshair covered the tag of the dragged line; a few points were clickable where nothing was seen; a Rotated Rectangle took a click at its unseen third point; a drawing was on neither canvas after a change of the tool during a drag; Extended Line, Forecast and the frame of a position were not sharp yet. A release that never came no longer loses the move.

## To look at in the application

1. On a chart with many bars and indicators, drag a trend line for a few seconds. It follows the pointer at once, and its tags on both scales move with it.
2. Let go, then Ctrl+Z once: it is back at its old place. Ctrl+Y: at the new one.
3. Drag it again and press Esc before you let go: it is back, and Ctrl+Z takes back the change before that one.
4. Drag a Horizontal Line, a Vertical Line, and a level in the pane of an indicator (for example 70 in RSI).
5. A Horizontal Line beside a grid line: one clear line, not two pale ones. Again on a second screen with another scale, if you have one: move the window there.
6. Click an empty place: no dots on any drawing. Click a drawing: its dots are there.
7. A Rectangle, an Ellipse, a Fib Retracement: click an edge or a level, drag a dot, drag the inside.
8. A Fib Retracement: scroll the chart until it is far outside on the left. Its labels go with it.
9. During market hours, or while bars load: hold a line for a few seconds while the candles move.
10. Your own charts in both databases: the drawings are where they were, with sharper level lines and without dots.
