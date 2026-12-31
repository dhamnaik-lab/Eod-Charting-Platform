# Candles drawn by direction, and a "Bar compression" switch — 31 December 2026 IST

On 31 December the owner asked how the chart is drawn next to AmiBroker, and then for two things: candles drawn in batches, always, and a switch in the settings for bar compression, for all charts, off by default. On the branch `claude/new-session-784f2a`, from `main @ 6dfd32c8`. Pushed with a pull request on the owner's word. **Merged** as pull request 467 (`main @ 455ee525`), and tested in the Windows application on 31 December: see "Test in the application" below.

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

## Test in the application, 31 December 2026, 14:30 to 14:34 IST

By Claude with computer use, in build 20261231.130750 (made from `cc9576b0`, which holds this change), on the owner's profile and "Intraday Database Test", with Definedge live.

| Check | Result |
| --- | --- |
| Normal charts, and the GOLDM grid of four charts | PASS |
| The switch is in Chart Settings > Canvas and is off by default | PASS |
| BANKNIFTY 1m with 4,098 and 12,291 bars, switch off and on; 46,754 bars, switch on | PASS: same shape and scale, drawings in place |
| Signal arrows of a temporary rule (close above 64,600), off and on | PASS: same places |
| Renko, 8,740 bricks, off and on | PASS: looks the same |
| Volume profile, GOLDM 1m, 12,297 bars, off and on | PASS: looks the same |
| Live prices with the switch on | PASS |
| Heatmap, background zones | NOT TESTED: nothing in the app turns them on |
| Speed; the switch after a restart | NOT TESTED here; for the restart see the last section |

The temporary rule and two test tabs were removed and the switch was set to off again. In the saved layout only the visible range of a few charts changed.

## Three points found, and fixed on `claude/bar-compression-fixes`

1. **Day gaps (switch on).** A merged bar could hold the end of one day and the start of the next, so a gap was drawn as one long candle. A merged bar now begins at the first bar of an intraday day. It is drawn less than one merged bar away from its true place. Days too narrow to tell apart are still merged.
2. **Volume (switch off).** Volume bars under half a pixel rounded to no width, also before this change. Each pixel column now shows its largest volume, once.
3. **Cancel.** The switch changed all charts at once. It is now kept with OK only.

Left as they were: candle bodies under half a pixel are not drawn, only their wicks, which cover the same prices; and "Floating data panel" still changes at once.

Checks of the fixes: `npm run typecheck:renderer` and the whole renderer suite with `--testTimeout 30000` pass (7,263 tests, 1 skipped).

## Test of the three fixes, 31 December 2026, 15:26 to 15:28 IST

Merged as pull request 474 (`main @ 8e999de0`) and built by the owner (build 20261231.151112). Tested by Claude with computer use on the owner's profile and "Intraday Database Test", with Definedge live, on GOLDM 1m with 12,289 bars.

| Check | Result |
| --- | --- |
| Gaps between days are open, switch on | PASS |
| Volume is there when zoomed far out, switch off | PASS |
| Cancel after a click on the switch: switch and chart as before | PASS |
| OK keeps the switch, off and on | PASS |
| The switch stays as it was after a restart | PASS on the owner's word: turned on before this build was started, and on when the test began |
| Speed | NOT TESTED |

The switch was left on, as the owner had it. In the saved layout only the visible range of some charts changed.
