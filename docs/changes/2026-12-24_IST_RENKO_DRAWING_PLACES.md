# Drawings keep their day on Renko — 24 December 2026 IST

Branch `claude/stoic-kowalevski-682cc8`, from the branch of [PR #353](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/353). In [PR #354](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/354), not merged and not tested in the application. Merge #351 first, then #353, then #354. TypeScript only. It repairs the first item under "Found, not changed" in the [record of step 0.5](2026-12-24_IST_ADVPLAN_STEP05_PATTERN_DRAWINGS.md).

## What was wrong

- After a change to Renko, or back, a drawing kept its bar number, not its date. A triangle on 2 March stood on 24 May, because brick 60 belongs to that day.
- A drawing that was once moved on Renko kept that Renko position. When it was moved on a candle chart later, it still went back to the old position on the next change to Renko.

## What changed

- **To Renko:** every drawing goes to the brick of its day. A day with several bricks: the first one. A day without a brick: the last brick before it. A drawing before the first brick goes to the first brick.
- **Back to candles:** every drawing is on its own bar again. Its day is kept while Renko is shown, also when that day has no brick.
- **Another box size:** the drawings are placed again in the same way.
- **A drawing that you put on a later brick of a day** goes back to that brick. If the new box size gives that day fewer bricks, it goes to the nearest one of that day.
- **A drawing moved on candles** forgets its Renko position. An old position in a saved workspace is dropped when it does not fit the date of the drawing.
- **The last day** can have only a brick that still forms. A drawing of that day goes to it.
- **Points ahead of the last bar** (Target and Stop of a kept Head and Shoulders) are ahead of it again after the change back.
- **Intraday charts:** a drawing made on a daily chart goes to the first brick of its trading day. A drawing that is hidden because its bars are not loaded stays hidden.

Changes between candles, bars, line, area and Heikin Ashi do not touch the drawings, as before.

## How it works

- `setTabChartType` and `setTabRenkoSettings` now call `remapDrawingsAcrossTimeframe`, as a change of time frame does, and update `drawingScopes`. The option `sameLoadedBars` tells it that no bars were loaded or dropped.
- The bricks of one day carry the time of the day plus 0, 1, 2 milliseconds. For a daily chart that is a moment after midnight, which can belong to the day before on the clock of the exchange. So a drawing on a brick is placed by the time of the bar the brick was made from.
- The rule that finds a remembered brick moved from `ChartEngine.ts` to `drawingAnchorBars.ts`, unchanged. The chart and the stored drawing now use the same one.

## Time frame changes

The old and the new code gave the same places for 1,043 made-up drawings that were not placed on Renko, over daily, weekly, monthly and hourly bars, with candles and with Renko. Two things differ, both only for Renko:

- A drawing that was put on the second or a later brick of a day on a daily chart is no longer taken for a moment after midnight, so an intraday chart does not show it on the day before.
- A drawing of the last day goes to the brick that still forms, not to the brick before it.

## Found, not changed

1. **Moving a drawing on Renko moves its other points too, when their day has no brick.** From reading the code: they take the day of the brick they stand on, and saving Drawing Properties on a Renko chart does the same. The weekly chart has the same fault (item 2 in the record of step 0.5).
2. **Intraday Renko, for an exchange in another time zone than the PC.** From reading the code: after a change of time frame or symbol while Renko is shown, a drawing made on a daily chart goes by the day of the PC, not by the trading day. If its day is not loaded, it is shown on the first brick and not hidden. A change of the chart type puts it right.
3. **Target and Stop ahead of the last bar are drawn on the last brick** while Renko is shown. From reading the code.

## Files

- `src/features/charts/chartTabStateMutationService.ts`, `src/features/charts/drawingTimeframeAnchorService.ts`
- `src/engine/drawingAnchorBars.ts`, `src/engine/ChartEngine.ts`
- Tests: new `src/features/charts/__tests__/renkoDrawingPlaces.test.ts`; three tests added to `src/engine/__tests__/patternDrawingMouse.test.ts`

Not changed: the format of saved workspaces, how bricks are built, the Fibonacci shapes, the scanner, Rust. No dependency was added.

Backups, in the worktree `.claude/worktrees/eod-charting-ca-windows-acceptance-103338/backups`: `pre_opencode_changes_20261224_142106_renko-drawing-places` and `pre_opencode_changes_20261224_142241_renko-drawing-places-test`.

## Checks, on Windows

- Typecheck of the renderer: PASS.
- Whole renderer test suite, in four parts: PASS (4,048 tests, 1 skipped).
- An earlier run had six timeouts in `intradaySettingsDailyChart.test.ts` and `toolbarChartPatternWorkerCHIP01.test.ts`, which this change does not touch. Both files passed alone and in the last run.
- On the old code, 25 of the 27 new tests fail. The other two check things that were already right.
- The two test files of this change also pass with the PC clock set to UTC, New York and Tokyo.
- Not run: the application, a build, Rust checks (no Rust file changed). The GitHub checks run only for pull requests to `main`, so not yet for this one.

## Windows checks

1. On a daily candle chart, draw a trend line, a vertical line and a triangle on days you can name. Change to Renko. Expect each point on the brick of its day, or on the last brick before it. Point at the brick to read its date.
2. Change back to candles. Expect every point on its own day.
3. On Renko, change the box size in Chart Settings. Expect the drawings at the same dates.
4. Move the trend line on Renko, change to candles, and move it to another date. Change to Renko. Expect it at the new date.
5. Restart the app with the chart on Renko. Expect the drawings at the same dates.
