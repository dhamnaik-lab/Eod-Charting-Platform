# Drawings: on their candles after a split, kept with their symbol, the same on all its charts if wanted — 1 January 2027 IST

On 1 January at 02:45 the owner wrote: "Can you complete all batches at once. Each bach each Git branch, You have my approval for push. Do not merge or delete." This is batch 8 of the drawing tools audit (H-20, H-21; L-10 is left, see below). Branch `claude/drawing-batch8-by-symbol`, on top of `claude/drawing-batch7-speed`.

**State: merged as [PR #491](https://github.com/dhamnaik-lab/TickAnvil/pull/491) (`main @ 792740ec`) on 1 January 2027, built and tested in the application.**

## What is different

| Before | Now |
| --- | --- |
| A line drawn before a split or bonus was far away from its candles after a change of Adjusted, on an intraday chart (always plain prices), or when a new split came (H-20) | It stays on its candles. The same for bonus, rights, dividend and demerger |
| The drawings of a closed chart were gone after a restart (H-21) | They stay with their symbol. The next chart you open on it has them, until you delete them |
| A second chart of a symbol could not show the drawings of the first (H-21) | A switch: Draw > All Drawings > Same on All Charts of a Symbol. It is off at first. When it is on, a change on one chart is made on all, on every time frame, on candles and Renko, on adjusted and plain prices |

## Rules that were chosen

- **Which prices a drawing belongs to.** Each point remembers the price you set and on which scale that was. That price is never rewritten: what you see is worked out from it, so nothing drifts, however often Adjusted is switched. Prices are rounded to 4 decimals.
- **A level** (Horizontal Line) belongs to the prices of the day it is set on. A level set today at 200 stays at 200 with Adjusted on or off, and becomes 40 after a later 1:5 split.
- **Older drawings** have no such memory. They are taken to be right on the prices their chart shows when it is opened first.
- **Drawings in the pane of an indicator** are on its values: they are not converted, and they stay with their chart.
- **With the switch off** each chart has its own drawings, as before. Only a chart that never had the symbol gets drawings, namely those that are on no open chart. A drawing is given to one chart only.
- **A copied chart** that is closed without a change leaves nothing behind. If a drawing on it was changed, that one is kept. A drawing with an alert is always kept.
- **Turning the switch on** puts the drawings of all charts and their sheets together; the same drawing on two charts becomes one. **Turning it off** leaves each chart what it shows; Undo starts anew on the charts that shared them, except the selected one.
- **A closed chart that is reopened** beside a chart that has its drawings gets copies of its own.
- **A symbol with a new name** takes its drawings along.
- **When the kept drawings cannot be read**, a message says so, each chart has its own drawings only, and the saved text is not written over.

## How it is saved

- With each drawing: `priceBasis`, the days, factors and prices of its points. An older version of the application ignores it.
- The drawings by symbol: one setting per database, `drawings.bySymbol.v1`, saved with the layout. It refuses to be written into another database, as the layout does. The charts keep their own copy in the layout, so an older version still finds them.
- The audit had asked for a table of its own in SQLite. A setting does the same without a change of the database and without Rust.
- Price data is not touched.

## How it works

- `src/features/charts/drawingPriceBasis.ts`: the steps between shown and plain prices (`buildPriceFactors`), and a drawing on another scale (`drawingOnPrices`).
- `src/features/charts/chartDrawingPrices.ts`: which scale a chart has. An adjusted chart reads its plain closes once more, a quarter of a second after it is shown, or together with its bars when it has drawings. A chart that is only passed is not read.
- `src/features/drawings/symbolDrawings.ts`: the lists by symbol, the switch, closed charts, layouts and new names.
- `src/store/chartStore.ts`: `announceDrawings` passes each change on; `toggleSharedDrawings`; a save queue of its own.

## Left as it is

- L-10, unused code: two functions that the application does not call, `collectF1BAutoscalePrices` and `getDrawingCoordinateFields`. They do no harm, and the owner asked to delete nothing.

## Checks

| Check | Result |
| --- | --- |
| All renderer tests (8,266 passed, 1 skipped as before) | PASS |
| Type check | PASS |
| `drawingPriceBasis.test.ts`, new: every tool, before and after a split, there and back 100 times, a new split, one point moved, rounding of cheap shares | PASS |
| `drawingsBySymbolH21.test.ts`, new, on the real store: Adjusted, Undo, restart, sheets, closing, reopening, copies, layouts, another database, a failed save, a new name | PASS |
| The same test in any order: 480 runs of 150 random steps (18 kinds, among them restart, Adjusted and the switch). No drawing lost, no wrong price, no id on two charts. 10 shorter runs are part of the tests | PASS |
| In a real browser: an adjusted and a plain chart of one symbol beside each other, with drawing, moving, deleting and Undo on one of them. No error on the page | PASS |
| Rust | Not run, no Rust file is changed |
| In the application: build `20270101.131444` from `0394db7a`, which holds #482 and #489 to #492, on the owner's databases and profile, 1 January 2027, 13:28 to 13:59 IST | PASS for what was tested, over the bonus of BSE Limited too. Not tested: the switch "Same on All Charts of a Symbol" (it needs the owner's yes), plain minute prices from before a split (none in the database), and a watchlist of 30 symbols (the owner's has 5) |

**A second read** by a fresh pair of eyes found 11 faults, all corrected. The four that mattered: a line in an RSI pane was converted like a price; the first drawing on an adjusted chart was kept without its scale; after a failed save an older list could replace newer drawings; a symbol with a new name brought deleted drawings back.

## To look at in the application

Please keep a copy of the database first, as always before a new build.

1. A share with a split or bonus (EOD database), daily, Adjusted on. Draw a trend line on candles of before the split. Switch Adjusted off: the line is on the same candles, at the traded prices. On again: back.
2. The same symbol on an intraday time frame and back to daily: the line is on its candles.
3. Ctrl+Z after a change of Adjusted: the drawing goes to its older place on the prices of now.
4. A line at 70 in an RSI pane: it stays at 70 with Adjusted on and off.
5. Draw on a chart, close it, open the symbol in a new chart: the drawings are there. Close it again, restart the application, open the symbol: there again.
6. Delete such a drawing, restart: it stays away.
7. Two charts of one symbol, one daily and one 15 minutes. Draw > All Drawings > Same on All Charts of a Symbol: both show the drawings of both. Draw, move, hide, lock and delete on one: the other follows. Ctrl+Z too.
8. Open the symbol in a third chart: it has them at once.
9. Turn the switch off: each chart keeps what it shows. A change on one no longer changes the other.
10. An alert on a trend line, with the switch on: move the line on the other chart. The alert has the new line. Delete the line: the alert says that its drawing is missing.
11. Your own charts in both databases: every drawing is where it was before this build.
12. Hold the arrow key through a watchlist: as fast as before.
