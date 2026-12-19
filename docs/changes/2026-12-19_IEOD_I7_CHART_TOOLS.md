# IEOD-01 phase I7: drawings, indicators, layouts, export and the scanner on intraday charts (19 December 2026 IST)

## Status

**Merged as PR #282 (`main @ 963cc79`; GitHub's check passed).** Built on branch `feat/intraday-i7-chart-tools`, cut from `main @ 0c1ddc8`, which holds phases I1-I6. Owner-approved: after pulling and rebuilding with phase I6, he wrote "We can Move forward to Next Phase" on 19 December 2026 IST. His word covers phase I7 only. Phase I8 (range bars) was started later, on his word of the same day; see its [record](2026-12-19_IEOD_I8_RANGE_BARS.md). Decisions D1-D11 of the [design](../plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md) stand as written.

Phase I6 is merged in full: its first part as PR #280 (`main @ 3dbcde7`) and its second part as PR #281 (`main @ 0c1ddc8`, all nine GitHub checks passed). Its [record](2026-12-19_IEOD_I6_INTRADAY_CHARTS.md) was written while the second pull request was open; this change corrects its status line and the tracking documents.

**Backup:** none. The owner chose a cloud branch and pull request instead of editing on his PC, so `main` changes only when he merges.

## What the design asks of this phase

Section 10: "Drawings, indicators, layouts, export and scanner behaviour on intraday charts", with the checks "Drawings keep their bars across time frame changes; indicator values match a reference; the owner's check on Windows". It also leaves a decision to this phase: "The Scanner, Chart Patterns and alerts keep running on daily data until I7 decides, per feature, what runs on intraday bars."

## The decisions, per feature

| Feature | On an intraday chart |
|---------|----------------------|
| Drawings | Work on the bars shown. A drawing keeps its bars between daily and intraday charts, by trading day |
| Indicators | Work on the bars shown, with the same formulas. VWAP, the central pivot range and the average daily range follow the trading day |
| Signals, Auto Draw | Work on the bars shown, as phase I6 left them |
| Saved workspaces, named layouts, sheets | Keep intraday time frames (since phase I6) and the new marks on drawings |
| Chart image | Saved as before; the file name writes minutes out |
| Scanner | Stays on daily data. "Show on chart" takes an intraday chart to the daily chart |
| Chart Patterns | Stay on daily data. The message of phase I6 stands |
| Alerts | Checked on daily data. An alert for a sloped line or an indicator is made on a daily or longer chart; a horizontal line's alert can be made on any chart |
| Compare | Lines are drawn on daily and longer charts. The dialog says so on an intraday chart |
| Adj (capital adjustment) | Intraday prices are shown as imported (D7). The button's tooltip says so on an intraday chart |

## What this changes

### Drawings keep their bars

- **An anchor goes to the bar of its trading day.** Before, a line drawn on a daily bar went to the first intraday bar of the PC's own day, and a line drawn on an intraday bar went to the daily bar of the PC's day. With a market whose clock differs from the PC's, that could be the day before or after. Now the day is the trading day each intraday bar is marked with, which follows "Daily bars use" and the market time zone of the Intraday settings of the symbol's exchange name.
- **A drawing remembers what its anchor times were taken from**: intraday bars (each time is the start of that bar) or daily and longer bars (each time is a day). So an intraday bar that starts at the PC's midnight is not taken for a day.
- **A drawing whose bars are not loaded is not drawn.** An intraday chart loads its newest bars first. A drawing with an anchor older than the loaded bars, or on a day after the last intraday bar, used to be drawn squeezed onto the first or last bar. It is now left out, keeps its times, and appears when its bars are loaded or the chart goes back to a time frame that has them.
- **A moved pattern drawing stays where it was put.** The engine did not stamp the anchor times of seven drawing kinds when they were made or moved (XABCD, ABCD, head and shoulders, double and triple top or bottom, both Elliott kinds). A moved one kept the times of its old place and went back there at the next change of time frame, also between D and W. Every drawing that holds a list of anchors is stamped now.
- A day with no intraday bars inside the loaded range (a holiday in the data) puts a daily anchor on the last bar before it, as before.

### Indicators

- Indicators are computed on the bars shown, with the same formulas on every time frame. A reference test shows SMA, EMA, RSI and ATR give the same values on intraday bars as on daily bars with the same prices.
- **VWAP** starts again with each trading day on intraday bars. On daily and longer charts it runs from the first bar, as before.
- **Central pivot range (CPR)**: on intraday bars every bar of a day shows the three levels taken from the trading day before. On daily and longer charts the levels come from the bar before, as before.
- **Average daily range (ADR)**: on intraday bars every bar of a day shows the average of high minus low over the trading days before it. On daily and longer charts it is the average bar range, as before.
- **A day loaded in part shows no value that needs the whole day.** The first bar of an intraday chart says when older bars exist that are not loaded. VWAP then shows nothing for that oldest day, and CPR and ADR do not use it. So a value on screen does not change when older bars are read.

### Alerts, the Scanner, compare and Adj

- **Scanner "Show on chart" and an alert result's "show"** take a chart on an intraday time frame to the daily chart first. Before, the chart stayed on its intraday time frame, the status said "Showing", and nothing was drawn.
- **An alert for a sloped line or an indicator** is refused on an intraday chart with "Alerts are checked on daily data. Switch to D, W, M, Q or Y to add this alert." Before, it was stored with intraday dates and bar numbers and then checked against daily bars, which gives a wrong line. A horizontal line is a price level, the same on every time frame, so its alert can be made anywhere.
- **A line that has an alert, moved on an intraday chart:** the alert is updated with the line placed on the daily bars of its trading days. When both ends fall on one day there is no daily line, and the alert keeps the line it had.
- The **compare dialog** adds a note on an intraday chart, and the **Adj** tooltip says that intraday prices are shown as imported and what a click still changes.

### Labels and the chart image

- The **price legend** shows an intraday bar as `2026-10-05 09:15`, not as the stored `2026-10-05T09:15:00`.
- The **measuring tools** give the time between two intraday bars in hours and minutes (`2h 30m`), not as a fraction of a day (`0.1d`), and show their dates the same readable way. Daily ranges read in days, as before.
- The **chart image's file name** writes minutes out (`5min`), because Windows file names do not tell `5m` from `5M`.

**What does not change.** `D`, `W`, `M`, `Q` and `Y` charts: drawings stamped from daily bars are placed by the same rule as before, and VWAP, CPR and ADR keep their daily formulas. The Scanner, Chart Patterns and alert checks read the same daily data. No stored file, table, settings key or dependency is added, and there is no Rust change. No market's hours, holidays or time zone are named: the trading day comes from the Intraday settings.

## How it is built

- [drawingTimeframeAnchorService.ts](../../src/features/charts/drawingTimeframeAnchorService.ts): the one place an anchor's time is turned into a bar. `placeAnchor` tells a day from a moment and intraday bars from daily bars, uses each intraday bar's `dayKey`, and reports an anchor that lies outside the loaded intraday bars. `drawingRemapOptionsForExchange` gives the trading day of a moment from the Intraday settings of an exchange name. Every caller passes it: the time frame change and the week regrouping ([chartTabStateMutationService.ts](../../src/features/charts/chartTabStateMutationService.ts)), the intraday pages ([chartIntradayBarsService.ts](../../src/features/charts/chartIntradayBarsService.ts)) and the drawings of a loaded symbol ([drawingScopeService.ts](../../src/features/charts/drawingScopeService.ts)).
- [drawingAnchorBars.ts](../../src/engine/drawingAnchorBars.ts) and two optional fields on a drawing in `types.ts`: `intradayAnchors` and `offLoadedBars`. A drawing saved before this phase has neither and is read as before. `ChartEngine.ts` sets the first when a drawing is made or moved; `isDrawingVisibleOnTimeframe` in `DrawingStyleSchema.ts` leaves out a drawing with the second. The properties dialog and Auto Draw set the mark where they stamp times themselves.
- [base.ts](../../src/indicators/base.ts): `tradingDayRuns` groups intraday bars by `dayKey`. [vwap.ts](../../src/indicators/standard/volume/vwap.ts), [cpr.ts](../../src/indicators/standard/special/cpr.ts) and [adr.ts](../../src/indicators/standard/volatility/adr.ts) use it and fall back to their daily formulas when the bars carry no day marks. `chartIntradayBarsService.ts` sets `olderBarsNotLoaded` on the first bar while older bars exist.
- [intradayChartToolRules.ts](../../src/features/charts/intradayChartToolRules.ts): the small rules the screens share, as pure functions: the time frame to show a daily result on, the alert refusal, the daily line of a moved alert drawing, the two notes and the file-name part. `ScannerWindow.tsx`, `ChartCanvas.tsx`, `Toolbar.tsx`, `CompareOverlayDialog.tsx` and `chartScreenshotService.ts` call them.
- [IntradayTimeAxis.ts](../../src/engine/IntradayTimeAxis.ts): `formatBarDateForReadout` and `formatIntradayElapsed`, used by the legend and by `Renderer.ts`.

## For the owner to know

1. **Drawings are shared by all time frames of a symbol**, as before. The switch that hides a drawing per time frame still has D, W, M, Q and Y only; an intraday chart follows the D switch. A switch of its own for intraday charts is not built.
2. **A drawing can be absent on an intraday chart** when its bars are not loaded: scroll back to load them, or it is on a day the intraday data does not reach.
3. **VWAP shows nothing for the oldest loaded day** while older bars are not loaded, and CPR and ADR start a day or more later for the same reason.
4. **ADR on an intraday chart leaves the current day out**, because the day's range is not known until it ends. On the daily chart the same date's value includes that day, so the two differ by one day's range.
5. **Other running totals** (TWAP, cumulative volume delta, price volume trend, the Chaikin oscillator) start from the first loaded bar, on daily charts as on intraday charts. Anchored VWAP compares its anchor date with the bar's date on the chart clock. Historical volatility annualises per bar. These are unchanged; say if one should follow the trading day too.
6. **Alerts stay daily.** Intraday alerts would need the alert check to read intraday bars; that is not part of this phase.
7. **Compare lines on intraday charts** would need the second symbol's intraday bars; not part of this phase.
8. **Renko on an intraday chart** keeps the fallback that finds a drawing's brick by the bar's date text, which changes with the chart clock. Not changed here.
9. Open point, unchanged from phase I2: "Filter weekends" hides the hours after midnight of a Friday night session.

## Tests

75 new tests in five files; three older tests changed for the new behaviour.

- [drawingTradingDayIEOD01I7.test.ts](../../src/features/charts/__tests__/drawingTradingDayIEOD01I7.test.ts) (25): with the PC on UTC and a market 5 hours 30 minutes ahead that trades around the clock, a daily anchor goes to the first bar of its trading day and an intraday anchor to the daily bar of its trading day; round trips daily to intraday to daily and intraday to daily to intraday land on the same bars, also between two intraday time frames; an intraday bar at the PC's midnight stays on its bar; a market with a day session and a day without bars; drawings outside the loaded bars are hidden and shown again; the marks; Auto Draw; the settings of an exchange name; and three tests through a chart tab's own time frame changes.
- [drawingAnchorStampIEOD01I7.test.ts](../../src/engine/__tests__/drawingAnchorStampIEOD01I7.test.ts) (2): the engine stamps all seven pattern kinds (this test fails on the code before the fix) and sets and drops the intraday mark.
- [intradayIndicatorsIEOD01I7.test.ts](../../src/indicators/__tests__/intradayIndicatorsIEOD01I7.test.ts) (18): a fixture of three trading days with values worked out by hand: the day grouping; VWAP per day, to nine decimals and as plain figures; CPR from the day before; ADR over whole days; a day loaded in part; the daily formulas unchanged; SMA against hand-worked values, and EMA, RSI and ATR equal on intraday and daily bars.
- [intradayChartToolRulesIEOD01I7.test.ts](../../src/features/charts/__tests__/intradayChartToolRulesIEOD01I7.test.ts) (26): the daily chart for scanner and alert results; the alert refusal and the horizontal line; the daily line of a moved alert drawing; the notes, which name no market; the file name; the legend date and the measured times.
- [intradayLayoutsIEOD01I7.test.ts](../../src/features/workspace/__tests__/intradayLayoutsIEOD01I7.test.ts) (4): a saved workspace, a named layout and a sheet keep an intraday time frame and a drawing's times and marks; a drawing saved before this phase still loads.

The project's tests run without a browser, so clicks and what is drawn are not driven by a test: the decisions live in pure functions, which are tested, and the on-screen behaviour is the owner's Windows check.

## Checks (agent, cloud copy)

- `npm run typecheck:renderer`: PASS
- `npm test`: PASS (392 files passed, 1 skipped; 3,108 tests passed, 1 skipped)
- `npm run build:renderer`: PASS
- `git diff --check`: PASS
- Rust: no Rust file is changed, so `rustfmt` and the Rust tests have nothing new to check; GitHub's workflows still run them on the pull request.
- **Windows portable acceptance: not claimed.** No portable build was made and nothing here was seen on screen. GitHub's checks are not a Windows on-screen acceptance.

## Owner steps

1. Review the pull request and merge it when GitHub's checks pass.
2. Pull `main` and rebuild the portable build.
3. On Windows, with a symbol that has intraday data: draw a line on the daily chart, switch to an intraday time frame and back; draw one on the intraday chart and switch to D and back; add VWAP and CPR on an intraday chart; try "Show on chart" from the Scanner while the chart is on an intraday time frame; look at the legend's date and time.
4. `D`, `W`, `M`, `Q` and `Y` charts should look as before.
5. Say when to start phase I8 (range bars). He did so on 19 December 2026, after importing a one-day BTCUSD tick file and writing that it works.
