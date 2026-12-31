# Draw right of the last candle, and four small points from the test — 31 December 2026 IST

On 30 December at 23:50 the owner wrote: "Start both". Both are on the branch `claude/drawing-batch2-pointer`, from `main @ 6dfd32c8`: the four small points that the test of [PR #456](https://github.com/dhamnaik-lab/TickAnvil/pull/456) left open, and batch 2 of the drawing tools audit, "one pointer and one coordinate rule" (C-02, H-01, H-02, H-03, H-04, H-07, H-09, M-01). Tried in a real browser with the project's own chart engine. Pushed as [PR #466](https://github.com/dhamnaik-lab/TickAnvil/pull/466) on the owner's word.

**State on 31 December, 09:50 IST: merged** as `main @ f41bc4c1` on the owner's word, after build 20261231.084426 from `75ee0dad` passed the second test in the application, see [the second test](#the-second-test-in-the-application-31-december-2026-0853-to-0938-ist). Before that, at 02:55 IST: the owner built commit `f19ab050` (build 20261231.005341) and it was tested in the application: 18 of 21 tests passed, see [the test in the application](#the-test-in-the-application-31-december-2026-0111-to-0150-ist). After that `main` with [PR #467](https://github.com/dhamnaik-lab/TickAnvil/pull/467) (`455ee525`) was merged into the branch, and the corrections F1 to F5 and the display points G1 to G6 were added, see [after the test](#after-the-test-five-corrections-and-six-points-of-the-display). **Not merged. The corrections are committed on the branch, not pushed and not built.**

## What is different

| Before | Now |
| --- | --- |
| Nothing could be put right of the last candle. A click there landed on the last candle, and the preview jumped to the far left (C-02, H-01) | A point sits where it is clicked, in the empty part right of the last candle too. It gets the date and time that place will have |
| On an intraday chart, a drawing whose start was older than the loaded bars was hidden until enough history was loaded (H-09) | The part that lies on loaded bars is drawn. The start stands left of the first bar, by its time |
| With the left price scale on, the crosshair and the preview stood right of the pointer, and vertical lines on the wrong bar (H-02, H-03) | They stand under the pointer, with the scale left, right or on both sides |
| In an indicator pane the preview was 28 pixels too high (M-01) | It is under the pointer, and stays inside the pane |
| A half-placed drawing survived another tool, another symbol or a new time frame, and moved when older bars were loaded (H-04) | It ends with another tool, symbol, time frame or type of chart. While older bars are loaded it stays on its bars |
| A drawing that was moved against the first bar was squashed (H-07) | It stops with its shape kept |
| The buttons of an indicator pane were 22 pixels each, in a box with a shadow | They show only with the pointer on their own place at the top right of the pane, as before. They are 16 pixels each, in one thin box without a shadow (G1). The first commits of this branch showed them while the pointer was anywhere in the pane; the owner tried that on 31 December and found it in the way |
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
5. RSI: the buttons show only with the pointer on their place at the top right of the pane, not elsewhere in the pane. Draw a line in the pane.
6. A trendline half placed, then another tool: nothing is left on the chart.
7. An intraday chart with an old drawing: it is there right after opening.
8. A chart with seven indicators: press "+1 more". Settings of Ichimoku: the title shows the chart. Type a Shift of 1000.

## The test in the application, 31 December 2026, 01:11 to 01:50 IST

Claude tested build 20261231.005341 (commit `f19ab050`) with computer use on the owner's profile and the owner's two databases, "Intraday Database Test" and "EOD DATABASE", in copies of the owner's tabs. The report with every number and 140 screenshots is `tmp/batch2-test-20261231/report.md` in the main folder; it is not in the repository.

- **21 tests: 18 PASS, 2 FAIL in one part each, 1 NOT TESTED.** Drawing right of the last candle, the time frames, the other tools, drag, undo, the left scale, the RSI pane, a half-placed line, an old drawing, Renko, a restart, the dates ahead on D, weeks and months, the first candle, "+1 more" and the long title passed.
- **FAIL, A1:** on a 5m chart the axis showed no time under the crosshair right of the last candle. On the daily chart the date showed. Corrected as F1.
- **FAIL, B7:** a Shift of 1000 showed "-500 to 500", made OK grey and left the line alone, but the number was not red and the field had no border. Corrected as F2.
- **NOT TESTED, A10:** no new candles were coming in.
- **Also seen:** a chart drawn four bars further right than its saved place (F3); the label of a Date Range in the picture with its range about 7,500 bars away (F4); on Renko a Date Range that ends ahead named the time of the last brick (F5); prices that jump while a rectangle is dragged with Magnet on; the stop of a Long Position that changed after the click; one zoom from 75 to 65 bars without a cause found; the scroll bar that stopped at June 1996.
- **The owner's tabs, drawings, indicators and data were the same before and after.** The saved scroll position of five of the owner's charts was written again by the app when the tabs were shown.

## After the test: five corrections and six points of the display

On 31 December at 02:44 IST the owner sent the text of this work with the file `466-corrections.patch` (SHA-256 `f104ec9d5e45d8ad4fe3c3b74173cf4162faad15d6261236af54b4384102aded`, 33 files, made in the cloud for `f19ab050`). On Windows, `main @ 455ee525` was merged into the branch first (merge commit `428cd6df`; only `HANDOFF.md` and `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` had a conflict), then the file was applied with `git apply --3way`. Every one of the 33 files applied cleanly.

### F1 to F5: what the test found

| | Seen | Cause | Now |
| --- | --- | --- | --- |
| F1 | No time under the crosshair right of the last candle on an intraday chart | `formatCrosshairLogicalDate` in `ScaleManager.ts` still had the rule "nothing is guessed past the last bar" for intraday time frames | Outside the bars it shows the time that a point placed there gets, so the crosshair and a Date Range name the same time. After the last tick bar, range bar or Renko brick there is still no time |
| F2 | A wrong number was not marked red | The small settings windows used `var(--danger)`, and no theme has a colour of that name | `var(--red-text)`, which every theme has: 3 places in `CompactSettings.tsx`, 2 in `IndicatorSettingsDialog.tsx` |
| F3 | A chart was drawn four bars further right than its saved place, and the status bar did not agree | `ChartCanvas.tsx` made the engine without `futureMarginMode`, so it began with "tight" (4 free bars) and moved a saved view with 8 free bars before the real setting came. Older than this branch | The engine gets `futureMarginMode` when it is made |
| F4 | The label of a Date Range stood in the picture with its range far away | `drawDrawingInfoLabel` in `Renderer.ts` moves every label into the picture. Older than this branch | No label when the whole range is left or right of the picture, also for Info Line and Trend Angle. A range that is partly in the picture keeps its label |
| F5 | On Renko a Date Range that ends after the last brick named the time of that brick as its end | `calculateDrawingRangeMetrics` in `DrawingGeometry.ts` took the time of the point, and on Renko that is the time of the last brick | On Renko a point outside the bricks has no time. The label then shows only the number of bricks |

### G1 to G6: the display, as the owner wants it

| | Before | Now |
| --- | --- | --- |
| G1 | The buttons of an indicator pane showed while the pointer was anywhere in the pane (the first commits of this branch), 22 pixels each | They show only with the pointer on their own place at the top right of the pane, as before this branch. 16 pixels each, icons 11 pixels, one thin box without a shadow |
| G2 | A strip of 28 pixels was kept free at the top of each indicator pane for the name and the values | The name and the values lie over the plot, and the plot has the whole height of the pane. A light veil in the colour of the chart lies behind the text |
| G3 | The labels of the Fibonacci levels were bold (weight 600) with a dark shadow | Normal weight (400), no shadow |
| G4 | The line from anchor to anchor of a Fibonacci tool, and the dots on the anchors, always showed | They show while the tool is placed and when the drawing is selected. The same for the Gann Fan. A hidden line or dot takes no click: the drawing is selected by a click on one of its levels. The two sides of the Fib Wedge always stay. With all levels off the line and the dots stay, so that the drawing can be found |
| G5 | Line types: Solid, Dashed, Dotted | Line, Dashed, Big dash, Dash dot, Dotted, for drawings, Fibonacci levels and indicators. "Line" is saved as `solid` as before; the new ones as `longdash` and `dashdot` |
| G6 | Some tools and plots started dashed or dotted (Horizontal Line, Vertical Line, Cross Line, Date Range, Fib Time Zone, Measure, the middle of a Parallel Channel, the trend line of Fib Circles and Fib Arcs, necklines and ratio lines of patterns, and plots of 10 indicators such as CPR top and bottom) | Every drawing tool and every plot of an indicator starts as "Line". Levels such as 70 and 30 of the RSI stay dashed. The drawings that the Scanner, Auto Draw, chart patterns and the Backtester make keep their dashes. Saved drawings and indicators keep the type they were saved with |

### Limits

- An older build draws "Big dash" and "Dash dot" as a plain line. It does not change the saved value.
- A saved drawing or indicator that has no line type of its own (it was saved with the default of its tool) follows the new default and is drawn as a plain line.
- A Fibonacci tool that is not selected can no longer be picked up at an anchor or at the line between the anchors. Click a level first.
- At the top of an indicator pane the name and the values now cover a part of the plot. The veil lets the plot show through.

### Left alone, for later work

- Prices that jump while a drawing is dragged with Magnet on (H-08 of the audit).
- The stop of a Long Position that changes after the click (M-02).
- The chart that zoomed once by itself, and the scroll bar that stopped at June 1996. Both are looked at again in the next test.
- The rounded scroll positions of five of the owner's charts. The owner wrote that they are fine as they are.

### Added on Windows, not in the patch file

- **Tests for F2 to F5.** The patch file had the test for F1 and the tests for G1 to G6. The tests that the owner's text names for F2 (every `var(--name)` of the two files exists in each of the five themes), F3 (an engine made with "normal" keeps a view that ends 8 bars after the last candle), F4 (Date Range, Info Line and Trend Angle inside, partly outside and fully outside) and F5 (Renko and 5m, each with an end 3 bars ahead) were written here: one in `compactSettingsWindows.test.tsx`, one in `pointerAnchors.test.ts`, the rest in the new `src/engine/__tests__/rangeLabelsAndTimes.test.ts`. That file also has a test for F1 with real times: after Friday 15:25 the crosshair names Monday 09:15, 09:25 and 09:45. Run against the code from before the patch, these tests fail; with the patch they pass.
- **Line ends in one test file.** `compactSettingsWindows.test.tsx` reads source files and looks for text over two lines. On Windows git writes the files with `\r\n`, so two of its tests failed here, one of them older than the patch ("names the chart of a window in full"). The helper that reads the files now gives `\n` everywhere. No expectation was changed.

### Checks on Windows, 31 December 2026

| Check | Result |
| --- | --- |
| `git apply --3way` of the patch file after the merge of `main`: 33 files | PASS, every file applied cleanly |
| `npm run typecheck:renderer` | PASS |
| `npm test` (all renderer tests) with the patch file as it came: 6,890 tests | 6,886 passed, 1 skipped as before, 3 failed: two in `compactSettingsWindows.test.tsx` for the Windows line ends named above, and the Renko test of the next row |
| `npm test` with the added tests and the line-end helper: 6,900 tests | 6,898 passed, 1 skipped as before. 1 stopped by its 5 second limit: `renkoLive.test.ts` "sits at multiples of its size and goes on from day to day", 6.1 seconds in the full run |
| `npx vitest run src/features/charts/__tests__/renkoLive.test.ts`, alone | PASS, 25 of 25 |
| The new tests for F1 to F5 against the code from before the patch | They fail, as they should: 7 tests |
| Rust | Not run, no Rust file is changed |
| The check "Renderer tests, typecheck, build" of the pull request on `75ee0dad` | PASS |
| A build, and a look in the application | Done, see the second test below |

### To look at in the application

The owner builds; then Claude tests R1 to R17 of the owner's text with computer use on the owner's databases: the time ahead on 5m and 15m (F1), no time ahead on Renko, the Date Range labels (F4, F5), the red field in the owner's theme and a light one (F2), the MOTILALOFS tab against its status bar (F3), the pane buttons (G1), the name and values over the plot (G2), thin Fibonacci labels and the hidden guide (G3, G4), the five line types (G5), tools and plots that start as a plain line (G6), and the candles of pull request 467.

## The second test in the application, 31 December 2026, 08:53 to 09:38 IST

Claude built commit `75ee0dad` on the owner's word (build 20261231.084426) and tested it with computer use on the owner's profile and both databases, in copies of the owner's tabs. The report with every number and 326 screenshots is `tmp/batch2-fixes-test-20261231/report.md` in the main folder; it is not in the repository.

| Test | Result | Seen |
| --- | --- | --- |
| R1 time ahead on intraday (F1) | PASS | 5m: 1, 3 and 7 bars ahead "31 Dec 2026 09:20", "09:30", "09:50"; a Date Range that ends there names the same time. Also on 15m, with the left scale on and in the RSI pane |
| R2 Renko | PASS | No time right of the last brick; pointer and preview work |
| R3 Date Range on Renko (F5) | PASS | "36 bars", no time |
| R4 label of a range outside the picture (F4) | PASS | Gone when the range is out, back when it is in |
| R5 new candles | PASS | With Definedge connected by the owner: a 1m line that ended where the axis said 09:36 stood on the 09:36 candle afterwards |
| R6 same four numbers | PASS | Bar 4057 / 62694.75 and bar 4098 / 62877.8229 through 15m, 1h, D and a restart |
| R7 wrong Shift (F2) | PASS | Red border and red text in "Light" and in "Midnight Slate Pro"; OK grey; line unmoved |
| R8 chart at its saved place (F3) | PASS | MOTILALOFS: first candle = first date of the status bar after two tab changes and a restart |
| R9 dates ahead on D | PASS | The same twelve dates as in the first test |
| R10 scroll bar | reported | Reached the oldest candle, 03 Nov 1994, with the handle at its left end |
| R11 pane buttons (G1) | PASS | Only on their own place; every button works |
| R12 name and values over the plot (G2) | PASS | No empty strip; a line in the RSI pane ends where it was clicked, also in the lowest pane |
| R13 Fibonacci labels and guide (G3, G4) | PASS | Five tools, on D and on 5m |
| R14 line types (G5) | PASS | Five names, none cut, each drawn differently, kept after a restart |
| R15 plain line at the start (G6) | PASS | Six drawing tools, STOCH, Supertrend and CPR; 80 and 20 stay dashed |
| R16 another theme, the owner's own tab | PASS | Readable in the dark theme; the owner's dashed line and dashed STOCH are still dashed |
| R17 candles of pull request 467 | PASS | Normal and zoomed far out, with "Bar compression" off |

The owner's tabs and charts were the same before and after; only saved scroll positions moved.

**Seen and not acted on:** an extra tab of the old symbol after a duplicated tab, whose symbol had been changed with the Command Palette, was closed; a Date Range drawn on 5m reads 10 minutes later on 15m ("09:40" on the bar the crosshair calls 09:30); light boxes behind the name and values of a collapsed pane; arrow keys on a list of a settings window also zoom the chart; "All" on a daily chart showed 108 bars; with the left price scale on, the name of a pane stands over the left scale; in R5 two more bars lay between the two points of the line after six minutes of live data.
