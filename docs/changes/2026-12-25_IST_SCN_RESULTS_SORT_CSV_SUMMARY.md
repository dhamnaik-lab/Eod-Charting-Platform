# Scanner: sort, CSV export and a summary line for the results — 25 December 2026 IST

Step 6a, first of two parts, of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md). On the branch `claude/scanner-6a-sort-csv-summary`, from `main @ 6efababe`, in [PR #384](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/384), not merged when this was written. The owner approved the design on 25 December 2026. TypeScript only. Not tested in the application.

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

- **Backup (in the worktree `.claude/worktrees/scanner-5a-fast-update-9d0a35/backups`):** `pre_opencode_changes_20261225_200039_scanner_6a_sort_csv_summary`.
- **Recovery:** revert this change. Nothing stored changed.

## Next

Part two: minimum price and minimum average turnover, the Close and Turnover columns, and "hide symbols on my watchlists".
