# Candles drawn by direction, and a "Bar compression" switch — 31 December 2026 IST

On 31 December the owner asked how the chart is drawn next to AmiBroker, and then for two things: candles drawn in batches, always, and a switch in the settings for bar compression, for all charts, off by default. On the branch `claude/new-session-784f2a`, from `main @ 6dfd32c8`. Pushed with a pull request on the owner's word. **Not merged, not built, not seen in the Windows application.**

## What is different

| Before | Now |
| --- | --- |
| Each candle was one stroke for the wick and one fill for the body | Candles that do not touch another candle are drawn by direction: one stroke for all rising wicks, one fill for all square rising bodies, and the same for the falling ones. The picture is the same |
| | Candles that can share a pixel column are still drawn one by one, in the order of the bars. See "Not "always"" below |
| The code for bar compression was in the engine, but nothing could turn it on | Chart Settings has "Performance (all charts)" with "Bar compression (merge bars narrower than one pixel)". It is one setting for the whole app, kept with the other small UI preferences. Off by default |
| It would have merged 2, 4 or 8 bars above 500, 1,000 and 2,000 bars in view, whatever the width of the chart | It merges only bars narrower than one pixel, by the smallest power of two that makes a merged bar one pixel wide or more, up to 1,024 |
| The merged bars were made for all levels at every load of bars | They are made when a zoom level first needs them, and kept until the bars change |

## Bar compression: what is merged and what is not

- **Merged, for drawing only:** the price series (candles, bars, line, area, baseline, HLC area) and the volume under it. A merged bar has the open of its first bar, the close of its last, the highest high, the lowest low and the sum of the volumes.
- **Never merged:** Renko bricks, indicators, signals, drawings, the crosshair and its readouts, the price scale, the last price, heatmap cells, background zones and the volume profile. They use the bars themselves.
- **Four faults of the old code that are gone.** With compression on, it would have put heatmap cells and background zones at the wrong place, merged Renko bricks, and worked out signals from the merged bars, which gives other signals. The baseline chart would also have taken its base price from a merged bar.

## Not "always": overlapping candles stay one by one

The owner said "batch candles always". A test with a real canvas showed that this changes the picture where candles share a pixel column: with bars narrower than one pixel, and where the body rounds up to more than the width of a bar (1.5 to 2 and 2.5 to 3 pixels a bar). Drawn by direction, the falling candles are always on top there, and 1 % to 14 % of the candle pixels changed colour, most of them from green to red. So those candles keep the old order, one by one, and are not faster than before. With "Bar compression" on, bars narrower than one pixel are merged first and this case is rare.

Asked on 31 December, the owner wrote: "Keep one by one. Leave overlapping candles as now, so the picture stays the same". The condition is in `drawCandles` in [Renderer.ts](../../src/engine/Renderer.ts).

Rounded bodies (bodies 3 pixels wide or more) also keep one fill each: a single path of many rounded bodies is drawn with other corner pixels (differences up to 53 of 255 in the test).

## Measured

In the built-in browser of the Claude app (Chromium, a 1,500 × 600 canvas, random bars, the two versions of `drawCandles` copied into the page). This is not the Windows application.

- **Same picture:** 72 cases, 1 to 20,000 bars, two sets of bars each. In the 46 cases drawn by direction, at most 23 of 900,000 pixels differ, each by 1 of 255. In the 26 cases drawn one by one, no pixel differs.
- **Time of one draw of the candles, median:** 1,500 bars 1.8 ms before, 1.2 ms now. Earlier runs of the same test gave 4.3 and 2.5 ms; the ratio is about 1.5, the times change from run to run.
- Not measured: bar compression in the application, and whole frames with indicators.

## Files

- `src/engine/Renderer.ts`: `drawCandles`.
- `src/engine/DataConflation.ts`: `pickConflationFactor`, `conflateBars`; `precomputeConflation` is gone.
- `src/engine/ChartEngine.ts`: `setBarCompression`, `getActiveConflation`, and the bars used for heatmap, zones, volume profile, baseline and signals.
- `src/features/app/uiPreferences.ts`: `barCompression`.
- `src/features/charts/useChartDisplaySync.ts`, `src/components/ChartCanvas.tsx`: the preference goes to every chart.
- `src/components/ChartSettingsDialog.tsx`: the switch.
- Tests: new `src/engine/__tests__/BarCompressionCandleBatch.test.ts`; changed `src/engine/__tests__/SparseChartPresentation.test.ts` and `src/features/app/__tests__/uiPreferences.test.ts`.
- No Rust file.

## Checks

- PASS: `npx vitest run` of `BarCompressionCandleBatch.test.ts` and `SparseChartPresentation.test.ts` (13 tests).
- `npx vitest run` of `src/engine`, `src/components`, `src/features/charts` and `src/features/app`: 253 of 254 files and 2,186 of 2,187 tests pass. FAIL: `renkoLive.test.ts`, "sits at multiples of its size and goes on from day to day", stopped by the 5 second limit after about 6.5 seconds, also when run alone. It passes with `--testTimeout 30000`. It builds Renko bricks from bars and draws nothing; it was not run on the code before this change.
- PASS: `npm run typecheck:renderer`.
- Not run: the whole renderer suite, and anything in the Windows application.

## Left to do

- The owner's portable build, then a look in the application: a chart with a few hundred bars looks as before; a chart zoomed out until bars are narrower than one pixel, with the switch off and on; a heatmap or background zones, a signal rule and a Renko chart with the switch on.
- OHLC bars and volume are still drawn one by one. The owner's word covered candles.
