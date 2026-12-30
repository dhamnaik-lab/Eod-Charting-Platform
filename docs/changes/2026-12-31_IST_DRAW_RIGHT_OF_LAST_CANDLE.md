# Draw right of the last candle, and four small points from the test — 31 December 2026 IST

On 30 December at 23:50 the owner wrote: "Start both". Both are on the branch `claude/drawing-batch2-pointer`, from `main @ 6dfd32c8`: the four small points that the test of [PR #456](https://github.com/dhamnaik-lab/TickAnvil/pull/456) left open, and batch 2 of the drawing tools audit, "one pointer and one coordinate rule" (C-02, H-01, H-02, H-03, H-04, H-07, H-09, M-01). Tried in a real browser with the project's own chart engine. Pushed as [PR #466](https://github.com/dhamnaik-lab/TickAnvil/pull/466) on the owner's word. **Not merged, not built.**

## What is different

| Before | Now |
| --- | --- |
| Nothing could be put right of the last candle. A click there landed on the last candle, and the preview jumped to the far left (C-02, H-01) | A point sits where it is clicked, in the empty part right of the last candle too. It gets the date and time that place will have |
| On an intraday chart, a drawing whose start was older than the loaded bars was hidden until enough history was loaded (H-09) | The part that lies on loaded bars is drawn. The start stands left of the first bar, by its time |
| With the left price scale on, the crosshair and the preview stood right of the pointer, and vertical lines on the wrong bar (H-02, H-03) | They stand under the pointer, with the scale left, right or on both sides |
| In an indicator pane the preview was 28 pixels too high (M-01) | It is under the pointer, and stays inside the pane |
| A half-placed drawing survived another tool, another symbol or a new time frame, and moved when older bars were loaded (H-04) | It ends with another tool, symbol, time frame or type of chart. While older bars are loaded it stays on its bars |
| A drawing that was moved against the first bar was squashed (H-07) | It stops with its shape kept |
| The buttons of an indicator pane showed only with the pointer exactly on them | They show while the pointer is anywhere in the pane |
| "+1 more" in the list of indicators could not be opened | A click shows all of them, "Show less" closes the list |
| A long title in a settings window cut the name of the chart | The name of the indicator is cut, and the chart stays. The tooltip has both in full |
| A Shift of 1000 left the preview at 100 | With a number that cannot be kept, the chart shows the setting from before the typing. The number stays in the field in red, and OK is off |

## The date of a place without a bar

- **Daily chart:** Monday to Friday, without the holidays that the open database knows for that exchange. NSE and BSE holidays also count for their indices and for futures and options. A Saturday or Sunday counts only when most of those in the newest bars were traded.
- **Weekly and longer:** the next week, month, quarter or year.
- **Intraday:** the bars of the next day follow the pattern of the whole days that are loaded, so 15:15 is followed by 09:15 of the next trading day. Without a whole loaded day the bars follow evenly, and a drawing that begins before them is hidden until they are loaded, as before.
- **Renko:** a place after the last brick has no date, because nobody knows when the next brick comes. The drawing keeps the number of bricks. On candles it goes by its time.

When the real bars arrive, or the time frame changes, the point is placed by its date. If the holidays are changed in the app, open charts read them again. Nothing about this is written to the price tables; only the drawings of a chart are.

## Limits

- The empty part right of the last candle is 4, 8 or 12 bars wide, by the chart setting Tight, Normal or Wide. A bar number up to 500 bars ahead can be typed in Drawing Properties, but the chart cannot be moved that far to look at it.
- A holiday that the database does not know counts as a trading day until the real bars are there. Then the drawing stands on its date.
- MCX closes later in a part of the year. For some days around that change, a place in the evening of a coming day can be off by the bars of that difference.
- An older build shows a point that lies right of the last candle on the last candle. It keeps the date, so in a new build the point stands in its place again, unless the drawing was changed in between.
- Still open, in later batches: the dead zone before a drag (H-05), moving a drawing by one of its points (H-06) and the strength of the magnet (H-08).

## How it works

- `src/engine/barTimes.ts` is new. It says which time a bar number has, before the first bar and after the last one, and which bar number a time has. The chart, the axis, the crosshair, saved drawings, undo and alerts all ask it.
- `src/engine/marketHolidays.ts` and `src/features/charts/marketHolidaysService.ts` are new. The holidays of this year, the year before and the year after are read when a database opens, and again after a change in Market Holiday.
- `ChartEngine.ts` has one way from the pointer to a bar (`anchorIndexAt`, `pointUnderCrosshair`). The preview, the click, a drag and a dropped point use it.
- `drawingTimeframeAnchorService.ts` places a drawing outside the bars instead of holding it at the last one. A drawing that was saved before keeps its place.
- An alert on a line that lies wholly after the last candle gives the same value however many bars are loaded.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests: 6,851 pass, 1 skipped as before | PASS |
| Type check | PASS |
| Every drawing tool placed by clicks right of the last candle, in the price pane and in an indicator pane, with the price scale right, left and on both sides | PASS |
| 3,000 random drawings changed one to five times between 1m, 5m, 15m, 1h, D, 2D, W, M, Q and Y and back to the first: every one is where it was. Done with the clock of the computer set to India, UTC and New York | PASS |
| In a real browser: lines, a long position, a date range, a forecast, Fibonacci and text drawn right of the last candle; W, M and D in turn; the left price scale; the four small points. No error on the page | PASS |
| Rust | Not run, no Rust file is changed |
| In the application on the owner's databases | Not done yet |

**A second read** by a fresh pair of eyes found 13 points, and all are corrected. The worst: a point on the newest intraday bar would have jumped to the bar before the first one when more bars came.

Older tests that expected a point to be held at the last or the first bar now expect the new rule.

## To look at in the application

1. A daily chart: draw a trendline from a low to a place right of the last candle. The preview follows the pointer, and the end stays there. Change to W and back to D.
2. The same on a 5m chart in the intraday database. After the next trading day the end stands on the candle of its time.
3. A long position on the last candle, with its right edge in the empty part.
4. Price scale on the left: the crosshair, a vertical line and a trendline stand under the pointer.
5. RSI: move the pointer into the pane, and the buttons show. Draw a line in it.
6. A trendline half placed, then another tool: nothing is left on the chart.
7. An intraday chart with an old drawing: it is there right after opening.
8. A chart with seven indicators: press "+1 more". Settings of Ichimoku: the title shows the chart. Type a Shift of 1000.
