# Charts: results of the 15 checks in the application — 24 December 2026 IST

Portable build `20261224.185110` (`EOD Chart.exe` SHA-256 `BEDF2F61833E006A0194E1026BA0AFCE225402981A5358E8A843B8623A59E16E`), built by the owner from `main @ 60282e31`. Tested on the actual profile. Database `EOD DATABASE`, symbol INFY, for all checks but two; `Intraday Database Test`, symbol BANKNIFTY, for the crosshair and the sync switches. The mouse and keyboard were driven over the debugging port of the app. All 15 checks pass.

The application starts. This also confirms the repair of [PR #357](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/357).

## Drawings on Renko ([PR #354](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/354))

1. **PASS.** A vertical line, a trend line and a triangle went to the brick of their day, or to the last brick before it.
2. **PASS.** Back on candles, every point was on its own day.
3. **PASS.** The same with box sizes 10, 4 and 60, set in Chart Settings, and after all of them back on candles.
4. **PASS.** Moved on Renko, then to candles and back: the same bricks. Moved on candles after that: Renko showed the new dates.
5. **PASS.** After a restart on Renko, the same bricks.

## Pattern drawings ([PR #353](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/353))

1. **PASS.** A kept Double Bottom was selected on its line and in its filled area. It was moved as a whole, one point was moved, it was locked, unlocked and deleted with a right-click. While locked, a drag moved the chart. A Head and Shoulders was not kept in this test.
2. **PASS.** All four tools of the Patterns group draw. XABCD shows its four ratios. Each drawing was selected and moved, and one point of each was moved.
3. **PASS.** The colour of Ratio Labels and of the fill was changed and saved. Ratio Labels were switched off.
4. **PASS.** W and back to D, Renko and back, and a restart: the same dates and style.
5. **PASS, for filled patterns.** A drag inside a live Double Top moved the chart, and the pattern kept its dates. A line across it was found at all 29 places tried. For boxes, see fault 1 below.

## Indicators, candlestick settings and crosshair ([PR #351](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/351))

1. **PASS.** D and 5m side by side mark the same day in both directions, also on the newest day. For a day that the 5m chart has not loaded, it shows no crosshair.
2. **PASS.** Both sync switches were as they were left after a restart, tried with both on, and with one on.
3. **PASS.** 16 ticks. Without Hammer, no Hammer. With no tick, no pattern.
4. **PASS.** The orange line of CM VIX Fix and the Keltner channel reach the newest bar.
5. **PASS.** The message said 1,244 markers, and 1,244 were on the chart. The newest was in view.

## Found, not changed

Faults 1 and 2 were repaired later the same day in [PR #360](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/360), see the [change record](2026-12-24_IST_LIVE_DRAWINGS_AND_WIDTH_FIELD.md).

1. **Live boxes and lines of Chart Patterns lie over the user's drawings.** With all patterns and History switched on, a trend line across a live Rectangle could not be selected at any of 79 places: a click took the box, a level line or a marker. Only the seven filled pattern kinds let the user's drawings through. The box part was already in the [record of step 0.5](2026-12-24_IST_ADVPLAN_STEP05_PATTERN_DRAWINGS.md).
2. **Drawing Properties: the Width field is covered by the colour button.** Only its right edge shows, so a width cannot be read or clicked. Seen on an XABCD. The code of the row is older than these pull requests.
3. **The synced crosshair shows only with the Crosshair tool.** With the Cursor tool, no chart draws a crosshair, so the switch seems to do nothing. This is how the code is written.

## State after the test

The test drawings, the two test tabs and the test indicators were removed. The saved layout of `EOD DATABASE` is the same as before. In `Intraday Database Test` only the zoom of the BANKNIFTY chart differs a little. The app was closed.
