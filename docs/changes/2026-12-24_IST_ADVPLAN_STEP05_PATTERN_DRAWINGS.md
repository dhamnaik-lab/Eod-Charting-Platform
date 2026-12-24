# Advanced Charting plan, step 0.5: pattern drawings — 24 December 2026 IST

Branch `claude/pattern-drawings-selectable-d4454e`, from the branch of [PR #351](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/351). In [PR #353](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/353), merged and [tested in the application](2026-12-24_IST_CHARTS_APP_TEST_RESULTS.md). TypeScript only. Step 0.5 of the [corrected plan](../plans/2026-12-24_1225_IST_ADVANCED_CHARTING_PLAN_CORRECTED.html).

## What changed

- **All seven pattern drawings react to the mouse:** XABCD, ABCD, Head and Shoulders, Double and Triple Top / Bottom, Elliott Impulse and Elliott Correction. You can select, move, lock and delete them, drag one point, and right-click them. They react on their points, their lines, the neckline and the filled area, as far as these are drawn. This also repairs patterns you kept from Chart Patterns before.
- **New group "Patterns" in the Tool Dock:** XABCD, ABCD, Elliott Impulse, Elliott Correction. The four tools are also in the command search, and can be made favourites. The dock now has 53 tools in ten groups. A saved choice of tools still loads.
- **XABCD shows its four ratios:** AB/XA, BC/AB, CD/BC and AD/XA, each on a dotted line between the two outer points. The "Ratio Labels" style sets their colour, width, line style and opacity, and switches them off. A ratio with a leg of no height is left out.
- **Drawing Properties shows every part of a pattern:** lines, neckline, ratios and fill, each with its own colour. A saved drawing looks the same after Save.
- **A pattern keeps its shape at the end of the chart.** It stops as a whole. The Target and Stop of a Head and Shoulders can lie ahead of the last bar; moving the pattern, or saving only a colour, no longer pulls them back.

## Live patterns of the Scanner and Chart Patterns

They use the same kinds and now react to the mouse too, as their other lines and boxes already did. They are locked: dragging the chart across one moves the chart, and it is never changed or saved.

Your own drawings come first. A live pattern, or the filled area of a pattern, is only selected when no other drawing is under the mouse.

## Cause

`isMultiAnchorDrawing` in `ChartEngine.ts` was a list of names written by hand, and the seven pattern kinds were not in it. The check now asks whether a drawing holds a list of points, so a new kind cannot be forgotten. A new kind without a mouse rule of its own reacts on the lines between its points.

The renderer and the mouse now use one description of the neckline, the filled areas and the ratio lines: `src/engine/DrawingPatternGeometry.ts`.

## Found, not changed

1. **Renko shows drawings at wrong dates.** Repaired later the same day in [PR #354](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/354), see [its record](2026-12-24_IST_RENKO_DRAWING_PLACES.md). On a change to Renko, or back, a drawing keeps its bar number, not its date. In a test, a triangle on 2 March stood on 24 May. This is so for every drawing with a place in time, also trend lines, so the seven patterns do not keep their place there either. Cause: `setTabChartType` and `setTabRenkoSettings` in `chartTabStateMutationService.ts` do not place the drawings again, as a change of time frame does. A drawing that was once moved on Renko also returns to that old Renko place later.
2. **Dragging one point on a weekly chart moves the other points on the daily chart.** They go to the first day of their week. In a test, points on days 60, 80 and 100 went to 54, 75 and 96. This is so for every drawing with two or more points.
3. **Target and Stop of a kept Head and Shoulders** go back to the last bar when the chart is loaded or the time frame changes, if they lay ahead of it.
4. **Drawing Properties on a daily chart, for a drawing made on an intraday chart:** the drawing can move one day back at the next change of time frame. Corrected here for the seven patterns only. Other drawings with a list of points, and those with one point, still have it.
5. The chart menu calls a Fib Spiral and a Measure drawing "Tool".

## Good to know

- On a very small XABCD the four ratio labels cover each other. Zoom in, or switch off Ratio Labels.
- A right-click inside a live pattern opens the menu for drawings, not the chart menu. Boxes of live patterns did this before.
- Boxes, level lines, labels and map markers of live patterns still covered the user's drawings. Repaired later the same day, see [its record](2026-12-24_IST_LIVE_DRAWINGS_AND_WIDTH_FIELD.md).
- A style template that was saved for a Head and Shoulders or Double / Triple Top before this change sets only the colour of the handles. Save it again.

## Files

- New: `src/engine/DrawingPatternGeometry.ts`
- `src/engine/ChartEngine.ts`, `src/engine/Renderer.ts`, `src/engine/DrawingStyleSchema.ts`
- `src/components/DrawingToolGroups.ts`, `src/components/ChartToolDock.tsx`, `src/components/ChartCanvas.tsx`
- `src/features/charts/drawingToolLabels.ts`, `src/features/charts/drawingTimeframeAnchorService.ts`, `src/features/app/commandPaletteSources.ts`
- New tests: `patternDrawingMouse.test.ts`, `DrawingPatternGeometry.test.ts`, `patternDrawingPlaces.test.ts`, `patternDrawingProperties.test.tsx`. Changed tests: `DrawingToolGroups.test.ts`, `DrawingStyleSchema.test.ts`, `chartTabStateMutationService.test.ts`, `reversalShapeWM01.test.ts`.

Not changed: all other drawing tools, the Fibonacci shapes, the scanner, Rust, and the format of saved workspaces. No dependency was added.

Backup, in the worktree `.claude/worktrees/modest-clarke-958f76/backups`: `pre_opencode_changes_20261224_135426_advplan-step05-pattern-drawings`.

## Checks, on Windows

- Typecheck of the renderer: PASS.
- Whole renderer test suite, in four parts: PASS (4,021 tests, 1 skipped).
- An earlier run had two failed tests. One checked the text of code that had moved; the test was changed. The other was `intradaySettingsDailyChart.test.ts`, which depends on short waits; it passed alone and in the last run.
- On the old code, 58 of the new and changed tests fail, as they should.
- The drawings were looked at in a picture made with the renderer, outside the application.
- Not run: the application, a build, Rust checks (no Rust file changed). The GitHub checks run only for pull requests to `main`, so not yet for this one.

## Windows checks

1. Keep a Double Bottom or a Head and Shoulders from Chart Patterns. Click its line, then its filled area. Expect it to be selected. Drag it, drag one point, lock it, unlock it, and delete it with a right-click.
2. Open the Patterns group in the Tool Dock. Draw an XABCD, an ABCD and both Elliott drawings. Expect the four ratios on the XABCD.
3. Open Drawing Properties of the XABCD. Change the colour of Ratio Labels and of the fill, and save. Switch Ratio Labels off, and expect the ratios to go.
4. Change to W and back to D, then restart the app. Expect the drawings at the same dates, with the same style.
5. Switch on Chart Patterns, with a filled live pattern on the chart. Drag the chart from inside it. Expect the chart to move and the pattern to stay on its bars. A trend line of yours across the pattern can still be selected.
