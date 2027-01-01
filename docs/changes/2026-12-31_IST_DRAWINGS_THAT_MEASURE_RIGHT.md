# Drawings that measure right on every price scale — 31 December 2026 IST

On 31 December at 16:55 the owner wrote: "Start Batch 5". This is batch 5 of the drawing tools audit, the drawings that measure (H-10, M-02, M-03, M-04, M-05, M-22, L-07, L-13, L-14). Branch `claude/drawing-batch5-maths`, from `main @ 87aef1f2`, joined with `main @ a6b21336`.

**State: merged as [PR #482](https://github.com/dhamnaik-lab/TickAnvil/pull/482) (`main @ 0b505c6d`) on 1 January 2027, built and tested in the application.**

## What is different

| Before | Now |
| --- | --- |
| On a log scale a Ray and the lines of a Gann Fan went past their own second point (H-10) | They go through it, on every scale, to the edge of the pane. The other lines of a Gann Fan rise 2, 3, 4 and 8 times slower or faster on the screen, so on a log scale they divide the percent |
| On a log scale the three lines of a Parallel Channel were not parallel (M-04) | They are. The width stays the same on the screen when the channel, or its first point, is moved |
| The width of a Parallel Channel could only be typed (M-22) | A selected channel has a point in the middle of its other line. Dragging it changes only the width |
| Long Position with clicks at 100, 90 and 115 was saved with a target of 110 and a stop of 85 (M-02) | The click on the profit side is the target and the one on the other side the stop, in either order. With both on one side the first keeps its place and the other level is put on the other side, as the preview shows |
| A level that was dragged past the entry jumped to the other side | It stops at the entry. The end of a position can be dragged by the stop too |
| A target or stop typed on the wrong side was moved without a word | It is refused, with the reason. The line "Long: Target > Entry > Stop." is red while a price is on the wrong side |
| A position showed no quantity and no money | Inputs has Account, Risk (percent or rupees), Lot size and Quantity. The quantity follows from the first three in whole lots, or is typed. The label on the chart shows it with the profit and the loss in rupees. Nothing is shown before the owner has filled it in |
| "Schiff Pitchfork" and "Modified Schiff Pitchfork" had each other's name (M-03) | The names are the right way round. A saved one keeps its look and gets the other name |
| The three lines of an Inside Pitchfork met in one point (M-03) | The middle line goes from half way between points 1 and 2 through point 3. The outer lines go through points 1 and 2 and run the same way. **A saved Inside Pitchfork changes its look** |
| On a log scale the arrow of a Projection and its Target were two different prices, and the percent was counted from point A (M-05) | The label gives the price at the tip of the arrow, and the percent from point C, where the arrow begins. On a regular scale the move is the same in price, on a log scale the same in percent |
| Labels showed whole numbers above 10,000, one decimal above 1,000, and Measure always two (L-07) | Two decimals on NSE, BSE, NFO, BFO and MCX, four on the currency markets |
| A clicked point was kept as 3338.785923 | It is kept as it would be typed, 3338.79, and less than a quarter of a pixel from the click. A price that the magnet took from a candle is not changed |
| Circle, Arc and Rotated Rectangle keep their form on the screen, and the angle of a Trend Angle changes with the zoom, and nothing said so (L-13) | They stay so, as in other programs, and the tool tip says it. The tools in the menus of the Tool Dock now show their tip at all: how to click, and what a zoom does |
| A Date Range over very many bars could fail (L-14) | Tried with a million bars |
| The label of a Regression Trend said "2σ" and gave one σ | It gives the distance from the middle line to the outer ones |

## Rules that were chosen

- **Pitchforks.** The help pages of TradingView do not agree with each other. Its newer page for the Modified Schiff Pitchfork, its page for Auto Pitchfork, NinjaTrader and Trendoscope say: a Schiff starts half way in price only, a Modified Schiff half way in price and time. That is used. The outer lines of the Inside Pitchfork are not described there; that they go through points 1 and 2 is our reading, because these lie evenly on both sides of the middle line.
- **The ids stay.** `schiffPitchfork` is now called "Modified Schiff Pitchfork" and `modifiedSchiffPitchfork` "Schiff Pitchfork", so saved drawings, templates, defaults and favorites keep their look.
- **Decimals come from the exchange.** No database holds the tick size of an instrument, and the bars do not tell it: prices that were adjusted for a split, Renko bricks and Heikin Ashi candles have up to four decimals of their own.
- **Quantity.** Risk in rupees, or account × percent, divided by the distance from entry to stop, rounded down to whole lots. Costs are not counted, and there is no limit by the account: the window says so when the position is worth more than it. No order is sent.
- **Templates and "my default"** carry the account, the risk and the lot size to a position that has none, and never a quantity. A position that has its own keeps it, also with "Reset to default".

## To know

- **An alert on a sloped line still counts on a regular scale.** On a log chart it can ring away from the line that is seen, and the difference is larger beyond the second point now that the line is right. Making the alert on a log chart says so. Correcting it needs a change of the saved alert and of the Rust check (`bar_alerts.rs`), and is not part of this batch.
- Auto Draw on a log chart now looks for lines and a channel that are straight there. On a regular scale it finds what it found before. The Scanner's patterns are still found on a regular scale; their lines go through their touches on both.
- Saved drawings look the same on a regular scale, but for the Inside Pitchfork, the decimals of the labels and the percent of a Projection. On a log scale Ray, Gann Fan and Parallel Channel change, as they were wrong there.
- Two points of a Ray that come together on one bar, as after a change from days to weeks, count as one bar apart, as before.
- Not tried: a workspace with the new settings opened in an older build.

## How it works

- `src/engine/DrawingGeometry.ts`: `rayToPaneEdge` (Ray and Gann Fan) and `buildChannelLines`, `channelOffsetThrough`, `channelOffsetAtPrice` work on the screen. `Renderer.ts` and `hitTestDrawing` in `ChartEngine.ts` use the same functions. The saved `offset` of a channel is still a distance in price at its first point.
- `src/engine/DrawingD3CGeometry.ts`: `placePositionAnchors` (three clicks), `movePositionAnchor` (a drag), `calculatePositionSize`. The size is saved in `toolSettings.position`.
- `src/engine/DrawingD3BGeometry.ts`: the pitchforks.
- `src/engine/priceDecimals.ts` is new: `decimalsOfExchange` and `roundToScreen`. `ScaleY.decimals` brings the decimals to the labels of the price pane.
- `src/features/drawings/drawingPropertiesForm.ts`: the size of a position, the refusal of a wrong side, and `savedAfterDrag` (a drag while an entry is only typed).
- `src/features/autoDraw/engine.ts`: `log` for lines that are straight on a log scale.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests: 7,555 pass, 1 skipped as before, with `--testTimeout 30000`; 7,986 pass after the join with `main @ a6b21336` on 1 January 2027 | PASS |
| Type check | PASS |
| `drawingMaths.test.ts`, new: rays, fan, channel and Projection on a regular and a log scale, positions, pitchforks, decimals | PASS |
| Every one of the 56 kinds on a log scale: what is painted is what can be clicked, on a grid over the pane (run once; eight of them stay as a test). The letters of a Text are not seen by this check | PASS |
| Every one of the 56 kinds on a regular scale, painted by the code of `main` and by this branch. Only the Inside Pitchfork, the percent of the Projection, the decimals of the Regression Trend, the end of Ray and Gann Fan (now at the edge, before half a bar short of or past it) and the new point of the channel differ | PASS |
| In a real browser, dark and light: the tools drawn with the mouse on both scales, the windows of all 56 kinds, and the window of a position at 340 pixels. No error on the page | PASS |
| Rust | Not run, no Rust file is changed |
| In the application: build `20270101.131444` from `0394db7a`, which holds #482 and #489 to #492, on the owner's databases and profile, 1 January 2027, 13:28 to 13:59 IST | PASS. Not tested: the levels of a Scanner pattern on the newest candle (the Scanner had no results) |

**A second read** by a fresh pair of eyes found 8 points. Corrected, each with a test: the target and stop lines of the Scanner stood upright on the newest bar; labels had three or four decimals on Renko and on adjusted prices; the channel of Auto Draw missed its swings on a log chart; a colour template took the quantity and the account away; some levels ended in stray digits; the 2σ above; a level dragged against an entry that was only typed was saved on the wrong side. Not corrected: the alert on a log chart, see above.

Older tests changed with the rules: `DrawingD3CGeometry`, `DrawingS23Contracts`, `ScannerOverlayGeometry`, `compactSettingsWindows`, `drawingPointerRules` (a kept price may be a quarter of a pixel away), `drawingPropertiesForm`, `drawingTemplates`.

## To look at in the application

1. A chart with Logarithmic on: a Ray, a Gann Fan and a Parallel Channel. The lines go through their points and the channel is parallel. Turn Logarithmic off: they still go through their points.
2. Click a Parallel Channel and drag the point in the middle of its other line. Only the width changes. Undo.
3. Move the channel up and down on the log scale: its width stays.
4. Long Position: click the entry, then below it, then above it. Entry and levels are where you clicked. The same with Short Position.
5. Drag the stop above the entry: it stops at the entry.
6. Properties of the position: Account 100000, Risk 1 percent. Quantity, profit and loss are in the window and on the chart. Lot size 75, then a quantity of your own, then Risk in rupees.
7. Type a stop above the entry of a Long: the line turns red, and OK gives the reason.
8. "Save as my default" on that position, then draw a new one: account and risk are filled in, the quantity is worked out new.
9. The three Schiff and Inside forks against TradingView with the same three points.
10. Projection on both scales: the Target in the label is the price at the tip of the arrow.
11. NIFTY: labels show two decimals. Properties show prices with two decimals after a click.
12. Hold the mouse on a tool in a menu of the Tool Dock: the tip says how to click.
13. The Scanner with a pattern on the newest candle: its target and stop are level lines.
14. An alert on a trend line on a log chart: the message says how it counts.
15. Your own charts in both databases: drawings look as before.
