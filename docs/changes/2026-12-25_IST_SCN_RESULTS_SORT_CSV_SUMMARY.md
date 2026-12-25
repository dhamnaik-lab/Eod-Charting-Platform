# Scanner: sort, CSV export and a summary line for the results — 25 December 2026 IST

Step 6a, first of two parts, of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md). On the branch `claude/scanner-6a-sort-csv-summary`, from `main @ 6efababe`, merged on `main @ 1d529a24` ([PR #384](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/384), 25 December 2026). The owner approved the design on 25 December 2026. TypeScript only. Tested in the application on 26 December 2026; the results are below. Three faults found there are fixed in a [later change](2026-12-26_IST_SCN_RESULTS_APP_TEST_FIXES.md).

## What changed

- **Sort.** The Results toolbar has a Sort choice: Symbol, Scanner, Direction, Score, Quality, Date or Stage. A button beside it turns the order around. In the table a click on a column heading does the same.
- **One order.** A chosen sort is the order of the table, the cards and the export. "Sort: default" keeps what each layout always had: the table as scanned, the cards best quality first.
- **Export CSV.** A button in the Results toolbar saves the rows you see, in the order you see them, as `scanner-results-<date>-<time>.csv` in the Downloads folder.
- **Summary line** at the top of Results, for example "2,525 scanned, 41 matches on 37 symbols, 2 skipped, data of 23 Dec 2026." It adds "5 hidden by filters." when filters hide rows. The status line and the Daily Scan summary are unchanged.
- **Priority badge removed** (audit finding S-08), with its filter and its sort, from the Run tab and the Library. Almost every scanner was "High", so they said nothing.

## Details

- **A result without a value** for the sorted column comes last in both directions. Equal values keep their earlier order.
- **The sort is not saved.** It lasts until the window is closed, also over a new scan.
- **A new sort** shows the first page of the cards.
- **Skipped** in the summary counts the symbols without an answer: too few bars, or not readable. The Warnings section names them.
- **Scanned** counts every symbol of the scan, also those whose results came from the scan cache.
- **Formula scans** have the sort, the export and the summary too.
- **A saved workspace** keeps its two priority values and still loads. They are no longer used.

## The CSV file

The top has one name and one value per line: kind of scan, scan time, summary, data date, price basis, symbols, look-back, rules, filters, sort and number of rows. A Daily Scan also names its quality setting and how many setups it left out. Then comes an empty line, then the table:

`Exchange, Symbol, Scanner, Group, Direction, Score, Date, Stage, Quality, Breakout level, Target, Stop, Matches in history, Last matched, Built bars, Reasons, Values`

- Dates are `YYYY-MM-DD`, and numbers have no thousands separators.
- The file is UTF-8 with a mark at the start, so that a spreadsheet reads it correctly.
- A text that starts with `=`, `+`, `-` or `@` gets a `'` in front, so that a spreadsheet does not take it for a formula.

## Not changed

Scan results, alerts, the scan cache, Rust, the Intraday and Alerts tables, Market Movers, and the Daily Scan's quality setting. The file `scannerPriority.ts` and its test stay; the window no longer uses them.

## Files

- New: `src/features/scanner/resultSort.ts`, `src/features/scanner/resultsCsv.ts`, `src/features/scanner/__tests__/resultSortAndCsv.test.ts`.
- Changed: `src/components/ScannerWindow.tsx`.

## Checks

| Check | Result |
| --- | --- |
| Renderer typecheck | PASS |
| Whole renderer suite, in four parts | 4,382 passed, 1 skipped, 13 of them new |

One test builds a file with commas, quotes, a line break and formula-like texts, reads it back, and compares rows and order. No Rust changed.

## Windows checks for the owner, after a rebuild

1. Run a Daily Scan and open Results. The first line is the summary, and its numbers agree with the status line.
2. Choose "Sort: Symbol". The cards and the table are both A to Z. Press the button beside it: both turn around. Choose "Sort: default": the cards are best quality first again.
3. In Table View, click the heading "Date" twice. The arrow turns, and the Sort choice follows.
4. Press "Export CSV". The status names the file. Open it from the Downloads folder in a spreadsheet: the top lines describe the scan, and the rows are in the order of the window.
5. Set a filter, for example Direction, and export again. The file has fewer rows and names the filter.
6. Run tab and Library: there is no H, M or L badge and no Priority choice.

Check 4 also shows whether the application's web view saves the file without asking. If it does not, tell me what happens.

## Tested in the application, 26 December 2026

By the assistant, with the owner's word, in build `20261225.210651` on the owner's actual database and profile. A Daily Scan of the watchlist "NSE Index - NIFTY 500": 500 symbols, "Best setups (quality 75+)", all chart patterns.

| Check | Result |
| --- | --- |
| 1. Summary line | PASS, with fault 1. It agreed with the status line: 500 symbols, 54 matches. |
| 2. Sort from the Sort choice | PASS. "Sort: Quality" gave high to low. "Sort: default" gave the old order, and the direction button went away. |
| 3. Sort from a column heading | PASS. "Symbol" gave A to Z with an arrow, the button turned it to Z to A, and the cards followed. "Date" twice gave newest first, then oldest first. |
| 4. Export CSV | PASS, with fault 2. `scanner-results-20261226-0134.csv`, 54 rows, saved to Downloads without a dialog. The UTF-8 mark is there, the top lines are correct, and the rows are in the order of the window. |
| 5. Export with a filter | PASS. With the stage filter "Near Breakout": `scanner-results-20261226-0135.csv`, 18 rows, "Filters: Stage: near-breakout", and the summary has "36 hidden by filters". |
| 6. No priority badge | PASS. Run tab and Library have no H, M or L badge and no Priority choice. |

**Faults found, fixed in the [later change](2026-12-26_IST_SCN_RESULTS_APP_TEST_FIXES.md):**

1. The summary line named an exchange that was not scanned: "500 scanned, 54 matches on 53 symbols, data of NSE 24 Dec 2026 and NSE_INDEX 24 Dec 2026."
2. The CSV columns "Target" and "Stop" were empty in all 54 rows, while a chart card showed a target ("T 377.56").
3. In Chart Cards the Results toolbar took two rows: "Statistics" and the warnings button fell to a second row, and the cards lost height.

**Not explained:** the file of check 5 appeared about 20 seconds after the click, and another window came to the front. The cause is not known.

**Older faults, open for the owner's decision.** They are not part of step 6a and are not fixed:

- Cancel during scoring shows a result as if the scan had finished. The status reads "Daily Scan: 500 symbols, 0 forming ... 0 alerts" without "cancelled", and Results shows 157 matches without a score. In `handleRun`, `showDailyScanOutcome(...)` gets only `output.cancelled` and not `enrichmentCancelled`, and `finalResults` falls back to the unscored `output.results`.
- Library: the second header line runs into the line "Selected 5: ..." below it. Probable cause: `workspaceHeaderStyle` has `minHeight: 20`, so the header can shrink when the Library content is long.

- **Backup (in the worktree `.claude/worktrees/scanner-5a-fast-update-9d0a35/backups`):** `pre_opencode_changes_20261225_200039_scanner_6a_sort_csv_summary`.
- **Recovery:** revert this change. Nothing stored changed.

## Next

Part two: minimum price and minimum average turnover, the Close and Turnover columns, and "hide symbols on my watchlists".
