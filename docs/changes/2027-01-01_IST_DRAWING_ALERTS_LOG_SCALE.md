# Alerts on a sloped line of a log chart — 1 January 2027 IST

On 1 January at 02:45 the owner wrote: "Can you complete all batches at once. Each bach each Git branch, You have my approval for push. Do not merge or delete." This is what batch 5 of the drawing tools audit left open. Branch `claude/drawing-alerts-log-scale`, on top of `claude/drawing-batch8-by-symbol`.

**State: merged with [PR #492](https://github.com/dhamnaik-lab/TickAnvil/pull/492) on 1 January 2027, on the owner's word "merge if it passes", built and tested in the application.**

## What is different

| Before | Now |
| --- | --- |
| On a log chart an alert on a trend line or ray counted the line as on a regular scale. It rang away from the line on the screen, and a message warned of it | The alert counts the line that is seen |
| Changing the chart to a log scale, or back, left the alert as it was | The alert goes with the scale of the chart, also when its line is not shown while the scale changes and comes back later: another symbol, a closed chart, a layout, Undo |
| A line in the pane of an indicator could get an alert, which compared the closing price with, for example, 70 of an RSI | Alerts on drawings are offered in the price pane only |

An example: a line from 220 to 146 four bars later is at 118.94 two bars after that on a log chart, and at 109 on a regular one.

## Rules that were chosen

- A Horizontal Line is the same on both scales. Nothing changes for it.
- **An alert that was made on a log chart before this version** changes too: as soon as its chart has been shown, it counts the line that is seen. Its two points and whether it is on stay as they are.
- A change of the scale leaves the dates and prices of the alert alone. Only an end that lies outside of the bars is worked out again, because the alert keeps the place where the line leaves the bars. This holds also while the chart shows other prices than the alert was made on (Adjusted on or off, Renko, a weekly chart).
- With "Same on All Charts of a Symbol" one line can be on a log chart and on a regular one. The alert then keeps its scale as long as one of them has it. A move of the line, or a change of the scale, takes the scale of that chart.
- At the two ends the price is exact, often a closing price. Through the logarithm it could be off by a hair, and the alert would miss a crossing or ring for a touch.
- With an end at zero or below there is no log scale, and the alert counts on a regular one. In that rare case it can differ from the line on the screen.
- An older version of the application does not know the new field and counts on a regular scale again.

## How it works

- `src/features/alerts/eodAlerts.ts`: `drawingLogScale` on a rule, `linePriceAt` for the price of the line at a bar. A rule for a regular scale is saved as before, without the field.
- `src/features/alerts/drawingAlertLinks.ts`: follows a move and a change of the scale. `setLogScale` in `chartStore.ts` tells it. `followScaleOfCharts` looks when lines come on a chart or the alerts change. `buildDrawingAlertScalePatch` in `eodAlerts.ts` gives what changes.
- `src-tauri-shell/src/native_scanner/bar_alerts.rs`: `logScale` in the drawing condition, and the same formula. It is sent only for a log chart.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests (8,282 passed, 1 skipped as before) | PASS |
| A second read by another reader. Six faults were found and corrected, each with a test: a line that ends on a closing price, prices of the chart instead of those of the alert at a switch, the end of a line on a weekly chart, a line that is not shown at the switch, Renko, and one line on two charts | DONE |
| Type check | PASS |
| The alert against the scale of the chart itself (`buildScaleY`), log and regular, with ends inside and after the last bar | PASS |
| `nativeBarAlertParityFixtures.v1.json`: two new cases with nine lines, read by the TypeScript and the Rust tests | PASS in both |
| GitHub's "Rust Compile and Test CI", started by hand: run 53054248738 on `fa026e1e`, the native scanner tests and the full Rust tests; run 53052954298 on the first commit `16719f58`, all jobs, Windows too | PASS |
| The formula in Rust and in TypeScript, 24 values | PASS, no difference |
| `rustfmt --check` on the changed file | PASS |
| In the application: build `20270101.131444` from `0394db7a`, which holds #482 and #489 to #492, on the owner's databases and profile, 1 January 2027, 13:28 to 13:59 IST | PASS. On BSE Limited, whose close went from 4,312.10 to 4,251.00: with Log on, only the alert on the line crossed on a log scale rang; with Log off, only the one on the line crossed on a regular scale; the one on a line far below never; a Horizontal Line at 4,281.55 rang. Scanned natively, at 15:15 and 15:16 IST, on the owner's word. The message, the list, no alert in an RSI pane and the message on 5m are right too |

## To look at in the application

1. A daily chart with a log scale, over some years. Draw a trend line below the prices, right-click it, create an alert. The message says "Drawing alert created", without a warning.
2. Run the alerts after a day on which the closing price crossed the line that you see: it rings. On a day on which the price only crossed the place where the line would be on a regular scale: it does not.
3. Switch the chart to a regular scale and back with an alert on a line: the alert stays on, and counts the line that is shown.
4. A Horizontal Line with an alert: as before, on both scales.
5. Draw a line in an RSI pane and right-click it: no alert is offered.
6. The alerts you have already: all are there, and on or off as before. One on a sloped line of a log chart now counts the line that you see.
