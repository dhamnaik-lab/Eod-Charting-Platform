# A sheet draws its own bars, and keeps its price scale to its symbol — 2 January 2027 IST

On the branch `claude/wrong-bars-sheet-switching-896114`, from `main @ 4e78bf3a`. Not merged and not built when this was written. The owner must rebuild the application to see it. TypeScript only, no Rust.

On the owner's word of 2 January 2027: "Fix H3, M1, M2 and M7 on this branch with tests; no build". The four are findings of the [audit of 30 December 2026](../audits/2026-12-30_IST_CHART_TABS_SHEETS_GROUPS_AUDIT.md).

## What changed

- **H3, the wrong bars after a switch of sheet.** A sheet with another time frame or chart type makes its bars at once, from the daily and intraday bars that the chart holds. Before, it kept the bars of the sheet before, and the read after the switch left an intraday chart as it was. Delete of the sheet shown uses the same way.
  - While the bars of a time frame are not read yet, the chart is empty and says so. It does not show those of another time frame.
  - The drawings of the sheet go to their bars by their times, also when older bars were loaded meanwhile.
  - The bar of today of a running feed stays on a daily chart.
- **M1, "+" on a Renko or Heikin Ashi chart.** The new sheet draws candles. From Renko, the view goes to the same dates. Bricks made from every price hold no candles, so the candles are read.
- **M2, a click on the sheet that is shown.** It does nothing to the chart: Undo, the selected drawing and a compare symbol stay. A double-click to rename loads nothing for the sheet shown, and loads another sheet once.
- **M7, the price scale of another symbol.** A price scale set by hand is left out when the sheet was saved with another symbol than the chart shows. The scales of the indicator panes stay. On the symbol it was set for, it is used as before.

### A chart left while its bars are read

Added the same day, on the owner's word "Do this task here". It was found during the work above.

- **The fault:** 5m, then D before the first bars had come, then 5m again left the chart on "Loading 5m bars". The page that came while the chart was on D was dropped, but the chart went on waiting for it. The same happened when that read failed, and after a change to Renko made from every price and back. When older bars were being read, the chart kept its bars but never asked for older ones again.
- **Now:** when a page is dropped, or its read fails, and the chart shows something else by then, the chart no longer waits for it. It asks again when it comes back. A page that comes after the return is taken as before, without a second read. This holds for a change by hand and for a switch of sheet.

### A compare symbol keeps its line after a switch of sheet

Added the same day, on the owner's word "Fix the compare symbol fault on this branch too".

- **The fault:** a sheet is saved with its compare symbols, but without their bars. After a switch to a sheet of the same time frame and chart type nothing read them, so the line was gone until the chart was read again.
- **Now:** a switch to a sheet with a compare symbol, and Delete of the sheet next to it, always ask for the read. It comes from memory when the symbol was read before. A sheet without a compare symbol still reads nothing.
- **With it:** a read that ends after the next switch of sheet no longer puts the compare symbols of the sheet before on the sheet shown. A test showed this as soon as the read was asked for.

## Not changed

- The saved form of a workspace and of a sheet.
- The view after a switch of sheet: as wide as before, and as far from the newest bar.
- M3 to M6 and R1 and R2 of the audit.

## Files

- `src/features/charts/chartSheetWorkspaceService.ts`: `withBarsOfSheet`, `asPlainCandles`; the checks for the sheet shown and for the symbol of the price scale.
- `src/features/charts/chartIntradayBarsService.ts`: `withBarsOfHeldData`; `withoutDroppedRead`, used by `applyIntradayPageToTab` and `applyIntradayErrorToTab`.
- `src/features/charts/chartInstrumentHydrationService.ts`: `normalizePersistedViewport` is exported, otherwise as it was.
- `src/features/charts/__tests__/sheetBarsAndScale.test.ts`: new, 18 tests. 15 of them failed before the change; the other 3 guard what was right already.
- `src/features/workspace/chartSnapshotHydrationService.ts`: a read fills the compare symbols that the chart has when it ends.
- `src/features/charts/__tests__/sheetCompareBars.test.ts`: new, 4 tests with the real read. 3 of them failed before the change.
- `src/features/charts/__tests__/intradayReadLeftEarly.test.ts`: new, 7 tests with the real controller. 5 of them failed before the change.

## Checks

- PASS: the type check; all renderer tests (8,316 passed, 1 skipped as before, with `--testTimeout 30000 --maxWorkers 3`). With the normal number of workers Windows could not start the process for 6 test files.
- NOT RUN: Rust (no Rust file is changed). Not seen in the application: it needs a build by the owner.

## To try in the application

1. A 5m sheet and a D sheet: change between them several times, also quickly, and look at the bars.
2. Two 5m sheets, one with candles and one with Heikin Ashi.
3. Delete a D sheet next to a 5m sheet.
4. "+" on a Renko chart.
5. Draw a line, click the sheet that is shown, then Undo.
6. Drag the price scale on one symbol, press "+", change the symbol, go back to the first sheet.
7. On a symbol with many minute bars: 5m, at once D, wait a moment, then 5m again.
8. A compare symbol on the sheet "1", then "+", then back to "1": its line is there.
