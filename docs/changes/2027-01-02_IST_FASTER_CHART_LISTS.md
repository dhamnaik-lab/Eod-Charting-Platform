# Faster chart lists: indicator values as plain numbers — 2 January 2027 IST

The Rust trial of this morning showed that the lists around the indicator formulas take longer than the formulas. The owner chose "Faster chart lists". Branch `claude/faster-chart-lists`, from `claude/rust-indicators-trial` (PR #508), which holds PR #495. **Not merged, and not tested in the application yet. Merge in this order: #495, #508, this one.**

## What is different

- The values of SMA, EMA, RSI, MACD, ATR and Bollinger Bands are kept as plain numbers side by side (`NumberRow`) and no longer as a list with an object for each number. A bar without a value is `NaN` in such a row.
- The indicators of one calculation share the prices that they read, such as the closes. Before, each made its own copy. The lists of highs, lows, closes and volumes are made only when an indicator asks for them.
- The levels of a pane, such as 30 and 70 of RSI, no longer fill a list as long as the chart at each drawing.
- Nothing looks different, and no value changes. It works with the Rust switch on and off.

## Result

One live update of eight charts, each with 22,500 one-second bars and SMA, two EMA, RSI, MACD, Bollinger Bands and ATR. Calculation only, without the drawing. Linux cloud computer, Node 22, made-up prices, all three in one run:

| Version | Middle | Slowest |
| --- | --- | --- |
| `main` | 525 ms | 726 ms |
| PR #495 and #508 | 100 ms | 232 ms |
| This change | 34 ms | 104 ms |

Rust and TypeScript are equally fast now: 36 and 38 ms in a run of their own. Nothing was measured on the owner's PC or in the running app.

## How it works

- `src/indicators/seriesValues.ts`: the row, and the two ways to read values. `valueAt(values, index)` gives a number or `null` for both forms; `listOf(values)` gives a list.
- **Rule for new code:** the values of a line are `SeriesValues`, which is a list or a row. `line.values[index]` does not compile any more, so a gap cannot be taken for a number by mistake.
- All other indicators still give lists. They can move to rows one by one.
- An indicator that takes another one as its source, the smoothing line and the signal rules read a list, made by `listOf`.

## Files

- New: `seriesValues.ts` and its test.
- Changed in `src/indicators/`: `base.ts` (`getSourceRow`, `applyOffset`), `fastFormulas.ts`, `rust/rustIndicators.ts`, `registry.ts`, `chaining.ts`, `indicatorPresentation.ts`, `studySourceChoices.ts`, and the files of the six indicators and MA Cross.
- Changed elsewhere: `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Signals.ts`, `ChartPriceLegendOverlay.tsx`, `CrosshairDataPanel.tsx`.
- 26 test files read values through `listOf`. What they expect is the same.
- Not touched: the Rust formulas, the scanner, the alerts (they calculate by themselves) and the backtester.

## Checks

| Check | Result |
| --- | --- |
| The six on eight charts, against `main`: 1.6 million values | Identical |
| 148 indicators (all but the custom formula), with shifts, smoothing and indicators of indicators, against `main`: 2.8 million values | Identical |
| The chart engine with a recording canvas, against #508: 191 pictures, 1.05 million drawing steps, with the legend, the crosshair and all plot types | Identical |
| All renderer tests (8,768 passed, 1 skipped as before, with `--testTimeout 30000`) | PASS |
| Type check, renderer build and the check of the built page | PASS |
| In the application, on Windows and on a Mac | Not run |

## To look at in the application

1. The six on a daily and on an intraday chart: lines, legend, price scale tags and the data panel at the crosshair.
2. Bollinger Bands of RSI, and MACD with a shift of 5 bars.
3. Scroll to the oldest bars. The lines start where they started before, and no "NaN" shows anywhere.
4. Eight live charts in market hours: smoother than with #495.
