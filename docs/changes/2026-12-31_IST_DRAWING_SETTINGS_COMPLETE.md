# The missing drawing settings, and three older faults of the chart — 31 December 2026 IST

On 31 December at 14:27 the owner wrote: "Fix them, start Batch 4". This is batch 4 of the drawing tools audit, the settings of the drawings (H-13, H-14, H-15, M-06, M-07, M-08, M-09, M-10, M-13, L-05, L-09), and three faults that the test of pull request 470 showed and that are older than it. Branch `claude/drawing-batch4-settings`, from `main @ 08b55abb`, joined with `main @ 8e999de0` (pull request 474).

**State: merged on the owner's word "Merge 475" on 31 December, 16:50 IST (`main @ 87aef1f2`). Pushed as [PR #475](https://github.com/dhamnaik-lab/TickAnvil/pull/475), built (build 20261231.154420, from `d4936cf0`) and tested in the Windows application by Claude. The test found two faults, both corrected on the branch after that build (see "What the test in the application found"). A second build with them (build 20261231.163357, from `896e142a`, EXE SHA-256 `48885CAC0150A1A68F3E42961CD38D8FF82267F4DFE452C78CE2F2B59CAD2B87`) was checked by Claude in the application: both are right. `main @ 87aef1f2` differs from `896e142a` in documents only, so that build holds all of its code.**

## The three faults

| Before | Now |
| --- | --- |
| A chart that was dragged slid on after the mouse was let go: 130 pixels for a drag of 80 | It stops where it is let go. The sliding is taken out |
| "Chart Load Failure: Chart data changed repeatedly during refresh" while past prices were being saved | A chart that is read while its data change waits and reads again, up to 8 times in 9.5 seconds, before it says so. Every save made the running read old, and the second such save was already an error |
| The menu of a drawing near the bottom of the chart was cut off | The menu is measured and put wholly inside the chart |

## What is different in Drawing Properties

| Before | Now |
| --- | --- |
| A template that was made the default was only shown as chosen. No new drawing had it (H-13) | A new drawing of that tool begins with it, and its preview shows it while you draw. The Templates menu has "Save as my default", "Remove my default" and "Reset to default" (the style TickAnvil gives). Drawings of the Scanner and of Auto Draw keep their own style |
| The ratios of the Fibonacci tools could not be changed (H-14, H-15, M-06) | Every tool with levels has a row for each of them: number, colour, width, line type and opacity. A number can be typed over, a level added or taken away, up to 24 in a tool. A level keeps its colour when its number changes. Retracement and Trend-Based Extension also have Reverse, Prices and Log, and all can show percent |
| A click ignored the log levels (L-05) | It takes the level where it is painted |
| 25 tools had only colour, line type and width (M-07) | Opacity for each line. Shapes and ranges have Border and Fill with their own colour and opacity. Cross Line has a row for each of its two lines, Projection one for each part and one for its fill |
| Controls that did nothing (M-08) | They are gone, or they work: the label size now works for Regression Trend, Fib Fan, Info Line, Trend Angle, the ranges, Measure, Forecast and Projection |
| A point was typed as a bar number (M-09) | It is typed as a date, and as date and time on an intraday chart. A date without a bar goes to the bar that holds it, and a time before the first bar of its day goes to that first bar, so the typed day stays. A date the chart has no place for gets a red border and is not taken. Long and Short Position have From and To. Renko, tick and range charts keep the bar number, because there several bars can have one time |
| Tick, second, minute, hour and range charts all followed the choice for D (M-10) | Each group has its own choice. One that was never set still follows D |
| A Text was one line, cut at its box (M-13) | It takes several lines: Shift+Enter in the field on the chart, Enter in the window. The box grows with the words. It can have a background and a border |
| "(Custom / None)" did nothing and a default could not be taken back (L-09) | See the Templates menu above. A template is deleted only after a second press, as since pull request 456 |

## To know

- Drawings that were saved before look the same, with three exceptions. The lines between the parts of a Projection were dashed and are plain now, as the owner asked for every tool on 31 December. An older Text whose words did not fit its box now shows all of them, so its box is higher. While a filled shape is being drawn its preview is see-through, where it was a solid blue.
- Not tried: a workspace with the new settings opened in an older build.
- A line of a tool that is only a line goes down to 5 percent opacity, not to 0. It could be clicked where nothing is seen.
- A point can now be typed up to 5,000 bars after the last one, about three months of 5 minute bars; it was 500.

## Limits

- Gann Fan and Gann Box keep their fixed ratios; each line can be coloured and hidden as before (part of H-14). The old two-point Fib Projection, which is no longer in the menu, too.
- A new drawing takes the default you keep, not the style you used last (part of H-13).
- Templates and defaults are kept in this application on this computer, not in the database and not in its backups (part of L-09).

## How it works

- `src/engine/newDrawingStyle.ts` is new: the style TickAnvil gives to each tool, in one place for the drawing, its preview and "Reset to default". `ChartEngine.setNewDrawingStyler` lets the page put the default of the user over it (`withMyDefaultStyle`).
- `DrawingStyleSchema.ts` says which lines, border and fills a tool has. `Renderer.ts` paints them (`strokeOwnLine`, `fillOwnArea`) and `hitTestDrawing` asks the same functions, so what is not painted takes no click.
- `src/features/drawings/barDates.ts` is new: from a bar to its date and back, on `barTimes.ts` of batch 2.
- `drawingPropertiesForm.ts` holds what the window shows and what OK writes: levels, templates, defaults, reset.
- `chartTimeframeKind.ts` holds the groups of time frames, for drawings and indicators.
- `chartRequestErrors.ts`: the pauses between the reads of a chart.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests, joined with `main @ 8e999de0` (#474): 7,485 pass, 1 skipped as before, with `--testTimeout 30000`. With the usual limits two slow tests can go over them when everything runs at once on a busy computer (`renkoLive.test.ts` "sits at multiples of its size", `toolbarChartPatternWorkerCHIP01.test.ts` "produces exact result parity"); both pass alone | PASS |
| Type check | PASS |
| For each of the 56 kinds: every control of the window changes what is painted; the default, the reset, levels, dates, time frames (`drawingSettings.test.ts`) | PASS |
| For each of the 56 kinds: painted by the code of `main` and by this branch, in several styles. Only the lines of the Projection and the preview of filled shapes differ | PASS |
| In a real browser: the windows of all 56 kinds on every tab, dark and light, down to the least width of 340 pixels, with nothing cut; levels, defaults, reset, dates on D, 5m and 30s, a Text of three lines, the menu at the bottom edge, a drag of the chart. No error on the page | PASS |
| Rust | Not run, no Rust file is changed |
| All renderer tests with the two corrections: 7,487 pass, 1 skipped as before; type check | PASS |
| In the application | Build 20261231.154420: 18 of 19 tests pass. Build 20261231.163357, only the two corrections: PASS. The other 18 tests were not repeated on it |

**A second read** by a fresh pair of eyes found 5 points, all corrected, each with a test that fails without the correction: "Reset to default" was partly undone when a candle came while the window was open; older templates did not colour a Cross Line or a Projection; a date far ahead was saved as another date; a Date Range without a border could not be taken by its dots; a line of 0 percent took clicks.

Older tests changed with the rules: `DrawingF1ACoordinatesContracts`, `DrawingF1B5PlotStyle`, `DrawingS21Contracts`, `DrawingS22Contracts`, `DrawingS23Contracts`, `DrawingStyleSchema`, `ScannerOverlayGeometry`, `compactSettingsWindows`, `patternDrawingProperties`, `patternDrawingPlaces`, `drawingPropertiesForm`, `drawingTemplates`. The test of the clicked places has 20 seconds for a tool instead of 5, because a Fib Spiral has thousands of short lines.

## What the test in the application found

Claude tested build 20261231.154420 with computer use on 31 December, 15:57 to 16:21 IST, on the owner's two databases, with the feed not connected. 18 of 19 tests passed; one part of the test of the dates failed. "Chart Load Failure" did not come up, but no past prices were being saved, so that case is not tested.

| Found | Cause | Now |
| --- | --- | --- |
| A Vertical Line typed at 14-01-2027 09:15 on 5m was saved at 13-01-2027 15:40 | The broker's bars carry the time they end, so the first one of a day is 09:20. A time before it was given to the last bar of the day before. The same held for a day that is already on the chart | A typed time before the first bar of its day goes to that first bar: 14-01-2027 09:20. Only typed dates are changed, in `barDates.ts`; how a drawing finds its place on another time frame is as before |
| In Drawing Properties of a Text, the Font line lay over the lower part of the text field | The part of the window that scrolls was the column of the lines too. When the window reached the bottom of the screen it pressed the lines together before it scrolled, and the text field is the only one higher than its line | The lines have a column of their own inside the part that scrolls, as in Indicator Settings |

Each has a test that fails without its correction. In a real browser, the Style tab of all 56 kinds and of a Text of 1, 3 and 8 lines, at full height and limited to 260 and 200 pixels: before, the text field lay 12 to 77 pixels over the next lines at 260; now nothing overlaps.

**The corrections in the application.** Build 20261231.163357, 31 December, 16:42 to 16:44 IST, on a copy of the BANKNIFTY tab on 5m, with the feed not connected:

- PASS: a Vertical Line typed at 14-01-2027 09:15 shows 14-01-2027 09:20 when it is opened again.
- PASS: one typed at 31-12-2026 09:15, a day that is on the chart, stands on the first candle of that day and shows 09:20.
- PASS: the Style tab of a Text of three lines shows all three, with the Font and Format lines below the field, in a small and in the maximised window.

Also seen, and not changed: after Cancel in Properties the Delete key did nothing until the chart was clicked (once); the line of a colored Fib Fan level stays in the color of the grid inside the grid; with Bar compression off, one very large minute makes the other volume bars almost flat.

## To look at in the application

1. Drag a chart and let go: it stops there.
2. Right-click a drawing in the lowest pane: the whole menu is seen.
3. With the feed running and past prices being saved: no "Chart Load Failure".
4. Trend Line: red, 3 wide, dashed, "Save as my default". Draw a new one: the preview and the line are red. Restart the application and draw another. "Remove my default" gives the usual one again.
5. "Reset to default" on a drawing with many changes, then Cancel, then again with OK.
6. Fibonacci Retracement: type 0.65 over 0.618, add 0.886, take 4.236 away, Reverse, Prices off, Percent. The chart follows each change.
7. Rectangle: Fill at 40 percent, Border off. A click on the inside selects it.
8. A point typed as a date, a Saturday and a day in 1999; date and time on 5m; From and To of a Long Position.
9. Visibility: minutes off, D on. The drawing is gone on 5m and stays on D and 1h.
10. A Text of three lines with a background and a border.
11. Your own charts in both databases: every drawing looks as before.
