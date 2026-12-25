# Scanner: three fixes after the application test of step 6a — 26 December 2026 IST

Follows [step 6a, part one](2026-12-25_IST_SCN_RESULTS_SORT_CSV_SUMMARY.md), merged on `main @ 1d529a24` ([PR #384](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/384), 25 December 2026). On the branch `claude/scanner-6a-app-test-fixes`, from `main @ 50f0e41b`, merged on `main @ ef42ce5d` ([PR #397](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/397), 26 December 2026). TypeScript only. The fixes are not tested in the application.

## Why

On 26 December 2026 the assistant tested steps 5a and 6a in the application, build `20261225.210651`, on the owner's actual database and profile. The results are in the change records of [6a, part one](2026-12-25_IST_SCN_RESULTS_SORT_CSV_SUMMARY.md) and of the [progress and step times](2026-12-25_IST_SCN_PROGRESS_AND_STEP_TIMES.md). The test found three faults in the code of 6a. This change fixes them.

## What changed

1. **The summary line named an exchange that was not scanned.** A Daily Scan of 500 NSE symbols said "data of NSE 24 Dec 2026 and NSE_INDEX 24 Dec 2026". Now it says "data of 24 Dec 2026".
   - Only exchanges that have a symbol in the scan are named. The latest trading days are read for a stock exchange together with its index exchange, and the line took both.
   - When all the dates are the same, the line gives one date without exchange names. Different dates are still named by exchange.
   - The CSV lines "Summary" and "Data date" use the same text.
2. **The CSV columns "Target" and "Stop" were empty in every row.** The export read only the two values at the top of a pattern. Now it reads them as the chart cards do: the pattern's own value first, then the target and stop inside the pattern's drawing data.
   - Seven scanners hold a target and a stop of their own: VCP, Base-on-Base, Breakout-Retest, Flat Base, Tight Consolidation, Failed Breakout (Bull Trap) and Failed Breakdown (Bear Trap). Their rows are now filled.
   - **Still empty, on purpose:** all other patterns. For a forming or near-breakout setup of these, a card draws a "T" line with a measured target. The card works it out from its own price bars; it is not part of the scan result. The export has no price bars, so it leaves these cells empty and does not invent a value.
   - In the test file of 54 rows this fills one row (Flat Base). The "T 377.56" seen on a card was a measured target.
3. **The Results toolbar took two rows.** The Sort choice, its direction button and "Export CSV" are now at the right end of the summary line, above the toolbar. The toolbar holds what it held before step 6a, so it takes the room it took before.
   - The three controls are a little lower (24 instead of 30 pixels), so that the summary line stays thin.
   - The summary line is always there. Before a scan it shows only the three controls.
   - Every control and every test id is kept.

## Not changed

The order of the results, the sort itself, the rows and columns of the CSV file, scan results, alerts, the scan cache and Rust. With no sort and no filter the results are as before.

## Open, for the owner's decision

These were found in the same test. They are older than step 6a and are **not** fixed here.

- **Cancel during scoring shows a result as if the scan had finished.** The status reads "Daily Scan: 500 symbols, 0 forming ... 0 alerts" without "cancelled", and Results shows 157 matches without a score. Cause: in `handleRun` of `ScannerWindow.tsx`, `showDailyScanOutcome(...)` gets only `output.cancelled` and not `enrichmentCancelled`, and `finalResults` falls back to the unscored `output.results`.
- **Library: the second header line runs into the line "Selected 5: ..." below it.** Probable cause: `workspaceHeaderStyle` has `minHeight: 20`, so the header can shrink when the Library content is long.
- **Measured target in the export.** To fill "Target" for forming setups of the other patterns, the export would have to read the price bars of each such row, as the cards do. This is a new piece of work.
- **Second export came late.** The file with the stage filter appeared about 20 seconds after the click, and another window came to the front. The cause is not known.

## Files

- Changed: `src/features/scanner/resultsCsv.ts` (new `scanDataDates`), `src/components/ScannerWindow.tsx`, `src/features/scanner/__tests__/resultSortAndCsv.test.ts`.

## Checks

| Check | Result |
| --- | --- |
| Renderer typecheck | PASS |
| Whole renderer suite, in four parts | 4,386 passed, 1 skipped, 3 of them new |

New tests: one date without exchange names, only scanned exchanges named, target and stop from the pattern's drawing data, empty cells for a forming setup without its own target, and the place of the three controls. No Rust changed.

## Windows checks for the owner, after a rebuild

1. Run a Daily Scan of an NSE watchlist and open Results. The summary line ends with "data of" and one date, with no exchange name.
2. Chart Cards, at the usual size of the Scanner window: "Sort" and "Export CSV" are at the right end of the summary line. The toolbar below is one row, with "Statistics" and the warnings button on it.
3. Choose "Sort: Symbol". The direction button appears beside it and turns the order around, for the cards and the table.
4. Press "Export CSV" and open the file. "Summary" and "Data date" give the same date as the window. A row of one of the seven scanners above has "Target" and "Stop", the same values as "Tgt" and "SL" on its card. Rows of other forming patterns are empty there.

- **Backup (in this worktree, `backups/`):** `pre_opencode_changes_20261226_020523_scanner_6a_app_test_fixes`.
- **Recovery:** revert this change. Nothing stored changed.

## Next

Step 6a, part two (design approved): price and turnover filters, the Close and Turnover columns, and "hide symbols on my watchlists". Then 5b.
