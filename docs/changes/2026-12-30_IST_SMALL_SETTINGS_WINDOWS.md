# Small settings windows for indicators and drawings — 30 December 2026 IST

On 30 December the owner wrote: "Indicator settings windows doesn't have enough options. and Too large windows, I prefer modern classic window style for charting and trading platform while watching the charts." The owner saw a working picture and said yes. On the branch `claude/small-settings-windows`, on top of batch 1 of the drawing tools audit (pull request 454). Pushed with a pull request on the owner's word. **Not merged, not built.** Looked at in a real browser with the project's own chart, not in the Windows application.

## What is different

| Before | Now |
| --- | --- |
| Indicator settings opened 460 × 560, Drawing Properties 720 × 620, in the middle of the chart | Both are 360 wide and as tall as the open tab, 140 to 480 pixels. They open at the left of the chart, over the oldest candles, and remember where they were moved |
| The chart changed only after Save | The chart follows each change. OK keeps it as one undo step. Cancel or Escape puts the chart back, and an indicator asks first when something was changed |
| 88 indicator controls did nothing, such as Opacity, Plot Type or the levels of most kinds | Every control that is shown changes the chart. A test tries every input, colour, width, line style, plot type and level of all 119 kinds |
| Only some lines had a colour, few had a width | Every line, band, column and dot has one line in Style: shown or not, colour, width, line style, plot type. Fills have an opacity |
| Levels could be changed for RSI, CCI and Stochastic. Five more kinds had a Levels tab that did nothing | Every pane has a Levels tab: shown or not, value, colour, width, line style, remove, add. A fill between levels |
| No smoothing, shift, decimals, defaults or templates | Smoothing (SMA, EMA, WMA) for indicators of one line, Shift in bars, decimals, name and inputs in the legend, last value on the price scale, time frames on which the indicator is shown, a default for new indicators and named templates |
| Anchored VWAP always began at the first loaded bar | "Starts on" takes a date |
| An indicator pane that was hidden left its buttons on another pane | The buttons stand on the panes that are drawn. A hidden pane keeps a small line with Show, settings and remove |
| Opening another indicator's settings threw unsaved ones away | It asks first |
| Settings that were open when the chart went to another sheet opened again on the way back | They stay closed. What was not kept with OK is dropped, as for Drawing Properties |
| The legend on the chart lost an indicator's name when three or more lines showed values, as for Ichimoku | The name stays, and the values use the width of the chart |

New price sources: KAMA, HMA, CMO, TRIX, DPO, Coppock, ALMA, APO, PPO, MA Cross, MA Ribbon, Stochastic RSI. Bollinger Bands has a choice of average.

## What looks different on a chart that was saved before

- **QQE Mod:** the strong and weak columns now follow the published script. **Squeeze Momentum** shows its squeeze dots on the zero line. **ZigZag** joins its swings and **Fractals** show dots; both drew nothing before. **SuperTrend AI** uses its down colour.
- **Ichimoku:** the cloud is green and red at 20 %. Before, its colour was not valid and the canvas used the last one it had.
- **McGinley:** the K factor did nothing. A K other than 0.6 that was typed in the old window now moves the line.
- **Donchian Ribbon, Vix Fix, BBTrend:** the saved colours of their columns are used.
- Everything else draws as before. That was compared for all kinds with the version before, and for the line that a signal rule reads when it names only the indicator.
- A plot type or an opacity that the old window saved for ADX, Bollinger, Ichimoku or MACD, where the chart did not follow it, still does nothing.

## How it works

- `src/indicators/indicatorPlotRows.ts` lists what each kind draws. `indicatorPresentation.ts` puts the style on a finished calculation, so a new colour calculates nothing again, and alerts and signal rules read the calculated values. `indicatorInputFields.ts` lists the inputs. A field that a kind does not know is a type error.
- `indicatorSettingsDraft.ts` changes the window's copy. What goes back to its default is taken out again, so an indicator that was put back is the same as before. `indicatorTemplates.ts` keeps defaults and templates on this PC (`eod-chart.indicator-templates.v1`).
- `src/components/common/CompactSettings.tsx` has the parts of both windows. `FloatingWindow` has `autoHeight`. All other windows are unchanged.
- `ChartCanvas.tsx` draws `chartOverlays` and `drawingPreview`, the stored ones with the open edits. The store is not written before OK. When a drawing is dragged while its window is open, its place is saved and the open edits are not (`withoutPreviewEdits`).

## Checks

| Check | Result |
| --- | --- |
| Every window opened in Chrome 158 with the real chart: 118 indicators and 56 kinds of drawing, every tab. No text is cut off, no control sticks out, no error | PASS |
| In the same browser: preview, Cancel, OK as one undo step, templates, defaults, hidden panes, a drag while the window is open, the palette and the menus from the keyboard | PASS |
| Every input of every indicator changes what is drawn (names left out); every row and level can be put back | PASS |
| The line that a signal rule reads, for all kinds, compared with the version before | PASS |
| All renderer tests: 6,555 pass, 1 skipped as before, with pull requests 453 to 460 brought in | PASS |
| Type check | PASS |

**A second read** by two fresh pairs of eyes found 17 points. All are corrected, each with a test. The serious one: a signal rule on Bollinger, Keltner or Donchian that names only the indicator would have read the lower band instead of the middle line.

Older tests that looked for the words and sizes of the old windows were changed to look for the same rule in the new ones. The rules they checked are all still checked.

## To look at in the application

1. A chart with RSI and MACD: open the settings from the pane, change the period, the colour and a level while you watch. Cancel, then again with OK, then Ctrl+Z.
2. Bollinger Bands: show the upper and lower line, change the opacity of the fill.
3. Save an EMA as "my default", add another EMA.
4. A trendline: open Properties, change the width, drag the line, press OK.
5. A chart with signal rules: the marks are where they were.
6. Two charts in one tab, and a light theme.

## Remaining

- The owner's build and the looks above, then the merge on the owner's word. This branch holds pull request 454 too.
- Seen on the way, not changed: QQE's signal line is drawn around 50 while its columns stand around 0. Chart Settings and the formula editor keep their size.
