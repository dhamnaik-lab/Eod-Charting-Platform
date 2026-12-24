# Advanced Charting plan, steps 0.1 to 0.4 — 24 December 2026 IST

Branch `claude/eod-charting-review-a3a4ec`, from `main @ 03aa89eb`. In a pull request against `main`, not merged and not tested in the application. TypeScript only. Steps of the [corrected plan](../plans/2026-12-24_1225_IST_ADVANCED_CHARTING_PLAN_CORRECTED.html).

## What changed

- **0.1 A test finds indicators that change past values.** Every indicator of the catalog is calculated on the first bars and on the whole history, on daily and on 5-minute bars. Everything up to the cut must be the same: lines, colours, histogram, band, points and markers. Six exceptions are named with a reason: Ichimoku (its lagging line), ZigZag, Fractals, Auto Key Levels, Auto Trend and Keltner. An exception that is repaired must leave the list, or the test fails.
- **0.2 CM VIX Fix no longer uses later bars.** The upper band stood two bars too early, and more after a long flat stretch. It now stands on its own bar, up to the newest bar.
- **0.3 Candlestick settings show what is drawn.** The settings tick all 16 patterns of the default list; before, only Doji had a tick. Without a ticked pattern the chart draws none; before, it drew all 44 (owner's decision, 24 December 2026). New: a filter for bullish, bearish and neutral, "Use defaults", and a line that counts the drawn patterns.
- **0.4 A synced crosshair marks the right day.** A 5-minute bar of 5 October now marks 5 October on the daily chart; before, it marked 6 October. Charts are matched by trading day, also when a session runs past midnight. A chart without a bar for that time shows no crosshair, instead of an old one. "Sync crosshairs across charts" and "Link symbol across grid" are kept after a restart.

## Causes

- `BollingerBands.calculate` of `technicalindicators` gives nothing for a window whose average is 0. The first 21 VIX Fix values are 0, so the rest of the band moved. The band is now calculated for each bar. It starts at the first window without those filler values, bar 41 with the default settings.
- The default pattern list and older workspaces use short names such as `hammer`; the tick boxes use `hammer_bullish`. The settings now translate them with the rule the chart already used.
- The crosshair compared dates as text: `2026-10-05` counts as earlier than `2026-10-05T11:15:00`.

## What you will see

- The orange VIX Fix line and some green bars look different, also on old charts.
- A chart whose pattern list was saved empty shows no patterns now.
- Saving the pattern settings stores the present names. The same patterns are drawn.

## What did not change

All other indicator values, the scanner and its shared test cases, Rust, stored files, Fibonacci shapes and the format of saved workspaces. No dependency was added.

## Found, not changed

- **Keltner Channel uses the average range of the next bar**, so the channel of the newest bar is missing. In `keltner.ts`, the average range starts one bar later than the moving average, but both are read from the same position. Only the drawn channel is affected; the middle line is right.
- **Bollinger Bands on another study** can move in the same way as VIX Fix, for each window whose average is exactly 0. On prices this cannot happen. On made-up CVD values it did.
- **The message after switching on Candlestick Patterns** counts all 44 patterns, although the 16 default ones are drawn.
- **"Link symbol across grid" changes every open chart tab**, also tabs that are not on the screen. It did so before, but the switch now stays on after a restart.
- `src/store/__tests__/intradaySettingsDailyChart.test.ts` failed once in a full run (81116 instead of 80116) and passed in every later run. It waits a fixed 25 ms, and it can also exceed its time limit on a busy PC with the unchanged code.

## Files

- `src/indicators/community/cm-vix-fix.ts`
- `src/engine/candlestick/index.ts`, `src/components/IndicatorSettingsDialog.tsx`, `src/features/candlestick/candlestickSelection.ts` (new)
- `src/features/charts/drawingTimeframeAnchorService.ts`, `src/components/ChartCanvas.tsx`, `src/store/uiStore.ts`
- `src/features/app/uiPreferences.ts`, `src/components/ChartSettingsMenu.tsx`, `src/features/charts/chartInstrumentCompareController.ts`
- New tests: `prefixStability.test.ts`, `cmVixFixBand.test.ts`, `candlestickSelection.test.tsx`, `crosshairTime.test.ts`. Changed tests: `syncedCrosshair.test.ts`, `uiPreferences.test.ts`, `chartHistoryPreview.test.ts`, `chartRequestConsistency.test.ts`.

Backup, in the worktree `.claude/worktrees/eod-charting-review-a3a4ec/backups`: `pre_opencode_changes_20261224_130601_advplan_step0_indicator_and_sync_fixes`.

## Checks, on Windows

- `npm run typecheck:renderer`: PASS.
- Whole renderer test suite, in two halves: second half PASS (1,766 tests); first half 1 test failed, see above. The first half again, in three parts: PASS (2,155 tests, 1 skipped).
- The settings window was looked at as a still page. The filter buttons were not clicked.
- Not run: the application, a build, Rust checks (no Rust file changed).

## Windows checks

1. Open one symbol on a daily and on a 5-minute chart side by side. Switch on "Sync crosshairs across charts". Expect the same day on both, in both directions, also on the newest day.
2. Restart the app. Expect both sync switches as you left them.
3. Add Candlestick Patterns and open its settings. Expect 16 ticks. Clear Hammer, save, and expect no Hammer on the chart. Clear all, save, and expect no pattern.
4. Add CM VIX Fix. Expect the orange line up to the newest bar.
