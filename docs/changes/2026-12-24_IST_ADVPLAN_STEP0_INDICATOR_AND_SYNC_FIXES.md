# Advanced Charting plan, steps 0.1 to 0.4, 0.6 and 0.7 — 24 December 2026 IST

Branch `claude/eod-charting-review-a3a4ec`, from `main @ 03aa89eb`. In [PR #351](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/351) against `main`, merged and [tested in the application](2026-12-24_IST_CHARTS_APP_TEST_RESULTS.md). TypeScript only. Steps of the [corrected plan](../plans/2026-12-24_1225_IST_ADVANCED_CHARTING_PLAN_CORRECTED.html).

## What changed

- **0.1 A test finds indicators that change past values.** Every indicator of the catalog is calculated on the first bars and on the whole history, on daily and on 5-minute bars. Everything up to the cut must be the same: lines, colours, histogram, band, points and markers. Five exceptions are named with a reason: Ichimoku (its lagging line), ZigZag, Fractals, Auto Key Levels and Auto Trend. An exception that is repaired must leave the list, or the test fails.
- **0.2 CM VIX Fix no longer uses later bars.** The upper band stood two bars too early, and was too narrow when a value of 0 lay in its window. It now stands on its own bar, up to the newest bar.
- **0.3 Candlestick settings show what is drawn.** The settings tick all 16 patterns of the default list; before, only Doji had a tick. Without a ticked pattern the chart draws none; before, it drew all 44 (owner's decision, 24 December 2026). New: a filter for bullish, bearish and neutral, "Use defaults", and a line that counts the drawn patterns.
- **0.4 A synced crosshair marks the right day.** A 5-minute bar of 5 October now marks 5 October on the daily chart; before, it marked 6 October. Charts are matched by trading day, also when a session runs past midnight. A chart without a bar for that time shows no crosshair, instead of an old one. "Sync crosshairs across charts" and "Link symbol across grid" are kept after a restart.
- **0.6 Keltner Channel uses the range of its own bar.** It used the range of the next bar, so the newest bar had no channel. The test of step 0.1 found this.
- **0.6 Bollinger Bands on another study are right when the study holds zeros.** Prices are never 0, so Bollinger Bands on prices keep every value.
- **0.6 The message after switching on Candlestick Patterns** counts what the chart draws. Before, it counted all 44 patterns on the daily bars. The chart now goes to the newest pattern that is drawn.
- **0.7 Historical Volatility is right when a close equals the one before.** It was too low for as long as such a close lay in its window: 20.5 instead of 28.8 in a made-up case. Without repeated closes the values stay the same.

## Causes

- `technicalindicators` treats 0 as "no value" in two places. A window whose average is 0 gets no band at the start of a series, which moved all later bands; further on, it repeats the band before. And its standard deviation stops at the first 0 in a window, so it comes out too small. An unchanged close is a daily change of 0, which is why Historical Volatility was hit.
- The first 21 VIX Fix values are 0, so the band moved two bars. The band is now calculated for each bar. It starts at the first window without those filler values, bar 41 with the default settings.
- In `keltner.ts`, the average range starts one bar later than the average price, but both were read from the same position.
- The default pattern list and older workspaces use short names such as `hammer`; the tick boxes use `hammer_bullish`. The settings now translate them with the rule the chart already used.
- The crosshair compared dates as text: `2026-10-05` counts as earlier than `2026-10-05T11:15:00`.

## What you will see

- The orange VIX Fix line and some green bars look different, also on old charts.
- The Keltner channel is slightly different on every bar, starts one bar later and reaches the newest bar. Its middle line is the same.
- Historical Volatility is higher where closes repeat, as in thinly traded stocks and on intraday charts.
- A chart whose pattern list was saved empty shows no patterns now.
- Saving the pattern settings stores the present names. The same patterns are drawn.

## What did not change

All other indicator values, the scanner and its shared test cases, Rust, stored files, Fibonacci shapes and the format of saved workspaces. No dependency was added.

## Found, not changed

- Standard Deviation, Relative Volatility Index, BBTrend, Bollinger %B and BandWidth, Squeeze Momentum and Waddah Attar still use the library's deviation. They use it on prices, which are never 0, so they are right.
- **"Link symbol across grid" changes every open chart tab**, also tabs that are not on the screen. It did so before, but the switch now stays on after a restart.
- `src/store/__tests__/intradaySettingsDailyChart.test.ts` failed once in a full run (81116 instead of 80116) and passed in every later run. It waits a fixed 25 ms, and it can also exceed its time limit on a busy PC with the unchanged code.

## Files

- `src/indicators/community/cm-vix-fix.ts`
- `src/engine/candlestick/index.ts`, `src/components/IndicatorSettingsDialog.tsx`, `src/features/candlestick/candlestickSelection.ts` (new)
- `src/features/charts/drawingTimeframeAnchorService.ts`, `src/components/ChartCanvas.tsx`, `src/store/uiStore.ts`
- `src/features/app/uiPreferences.ts`, `src/components/ChartSettingsMenu.tsx`, `src/features/charts/chartInstrumentCompareController.ts`
- `src/indicators/standard/volatility/keltner.ts`, `src/indicators/standard/volatility/bollinger.ts`, `src/indicators/standard/volatility/historical-volatility.ts`, `src/indicators/bollingerBandAt.ts` (new), `src/components/Toolbar.tsx`
- New tests: `prefixStability.test.ts`, `cmVixFixBand.test.ts`, `volatilityBands.test.ts`, `candlestickSelection.test.tsx`, `crosshairTime.test.ts`. Changed tests: `syncedCrosshair.test.ts`, `uiPreferences.test.ts`, `chartHistoryPreview.test.ts`, `chartRequestConsistency.test.ts`.

Backup, in the worktree `.claude/worktrees/eod-charting-review-a3a4ec/backups`: `pre_opencode_changes_20261224_130601_advplan_step0_indicator_and_sync_fixes`, `pre_opencode_changes_20261224_132511_advplan_step06_keltner_bollinger_toast` and `pre_opencode_changes_20261224_134035_advplan_step07_historical_volatility`.

## Checks, on Windows

- `npm run typecheck:renderer`: PASS.
- Whole renderer test suite after step 0.7, in four parts: PASS (3,932 tests, 1 skipped). Five of the new Historical Volatility tests fail on the old formula, as they should.
- Whole renderer test suite before step 0.6, in two halves: second half PASS (1,766 tests); first half 1 test failed, see above. The first half again, in three parts: PASS (2,155 tests, 1 skipped).
- GitHub, "Renderer tests, typecheck, build" on `2ca021bd`: PASS.
- The settings window was looked at as a still page. The filter buttons were not clicked.
- Not run: the application, a build, Rust checks (no Rust file changed).

## Windows checks

1. Open one symbol on a daily and on a 5-minute chart side by side. Switch on "Sync crosshairs across charts". Expect the same day on both, in both directions, also on the newest day.
2. Restart the app. Expect both sync switches as you left them.
3. Add Candlestick Patterns and open its settings. Expect 16 ticks. Clear Hammer, save, and expect no Hammer on the chart. Clear all, save, and expect no pattern.
4. Add CM VIX Fix and Keltner Channel. Expect the orange line and the channel up to the newest bar.
5. Remove Candlestick Patterns and switch them on again. Expect a message whose count fits the markers, and the newest pattern in view.
