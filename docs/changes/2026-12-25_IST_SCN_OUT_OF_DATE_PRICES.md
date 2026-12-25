# Scanner: out-of-date adjusted prices no longer stop the fast scan — 25 December 2026 IST

Step 5a, first of two parts, of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md). On the branch `claude/scanner-5a-fast-update-9d0a35`, from `main @ 9f385c9d`, merged on `main @ f677aea9` ([PR #378](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/378), 25 December 2026). The owner approved the design on 25 December 2026. Rust and TypeScript. Not tested in the application.

## Why

One adjusted price file that was not current sent the whole scan to the slow TypeScript scanner. After a daily update every symbol with a new bar is in that state until the background refresh reaches it, which takes 268 to 353 s in all, BSE before NSE. Leaving those symbols out would have left out almost a whole exchange.

## What changed

| Case | Now |
| --- | --- |
| The adjusted file is current | It is read, as before |
| It is missing, out of date or damaged | It is not used. Rust calculates the prices from the raw file, with the calculation that writes the adjusted file |
| No adjusted store, or every file is old | The same, for every symbol |
| A symbol cannot be read at all | Only that symbol is left out, and named under "Needs attention". The rest is scanned |

- **Warnings:** symbols with calculated prices are named in one closed group under "For information".
- **Alerts:** symbols with calculated prices are checked like the others. The line of a symbol that cannot be read also says that the alerts for any scanned symbol were not checked on it. An alert for that one symbol keeps its own line.
- **Scan cache:** a symbol that cannot be read is not stored, so never as "no match". The others are stored now; before, one failed symbol kept the whole run out of the cache.
- **During the refresh:** the sections Daily Scan, Run, Results and Alerts show a line with the count. There is no need to wait.
- **The chart's own pattern scan** uses the same path, so it stays in Rust for such a symbol too.

## How it works

`read_adjusted_scan_bars_for_folder` checks each target when it is read. The check of all targets before the scan is gone; each target was already checked a second time when it was read. For a file that is not current, `calculate_adjusted_price_rows` returns the rows that a refresh would write, rounded the same way. It reads the whole history, because a reviewed date mapping can leave dates out of a shorter read. Nothing is written. The completion event names these targets in the optional field `calculatedAdjustedTargets`.

## Not changed

Raw `.eod` files, adjustment factors, the refresh, database tables, the Intraday and live scan, and the rules. Dividends on or rights off is still another basis and uses TypeScript.

## Limits

- A calculated symbol reads its whole history, so it is slower than a current file. The time is in the [record of the second part](2026-12-25_IST_SCN_PROGRESS_AND_STEP_TIMES.md).
- Ready-made and own signal scans still go to TypeScript as a whole when a symbol cannot be read at all. An out-of-date file no longer causes that.
- A sync does not repair a damaged adjusted file whose size is unchanged. This was so before. The scan and the chart calculate such a symbol each time; "Full Rebuild" writes the file again.

## Tests

- Calculated and stored bars are equal, bar by bar: without a store, after a new corporate action, after a new daily bar, with a damaged file and with dates left out, for several windows and end dates.
- One database with all these cases, an empty and an unreadable symbol gives the same report with 1, 2 and 4 workers.
- The routing, the cache, the alert note, the warning group and the refresh line in TypeScript.

Four older Rust tests expected an error for a file that is missing or out of date. They now expect calculated prices. One of them, for a BSE share with the same split saved under its normal and its T+0 symbol, also said that a scan must not apply both factors. That held only without a current file: the chart, the refresh and the TypeScript scanner apply both, and so do calculated prices. The test now checks that all of them agree. Whether both should count is a separate Corporate Actions question.

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on the nine changed Rust files | PASS |
| `cargo test --lib --locked -- native_scanner adjusted_eod eod_data pattern_scan_cache` | 259 passed, 0 failed, 4 ignored (they need a real database copy) |
| `cargo check --lib --locked` (the normal build) | PASS, with one warning in a file that this change does not touch |
| Renderer typecheck | PASS |
| Whole renderer suite, in four parts | 4,347 passed, 1 skipped, 7 of them new |

## Windows checks for the owner, after a rebuild

1. Run a daily update. As soon as it is complete, open the Scanner and start the Daily Scan. The line "Adjusted prices are being refreshed (X of Y)" counts, and the status does not say "Used the TypeScript scanner backend".
2. Open Warnings. "For information" has a group "... adjusted prices calculated from the raw file" with the names.
3. When the refresh is complete, the line is gone. Press "Clear cache" on the Run tab and run the Daily Scan again: the same matches, and no such group.
4. During a refresh, run one scan with a ready-made signal on the Run tab. It stays in the native scanner too.

- **Backup (in the worktree `.claude/worktrees/scanner-5a-fast-update-9d0a35/backups`):** `pre_opencode_changes_20261225_170503_scanner_5a_out_of_date_symbols`.
- **Recovery:** revert this change. No stored format changed.

## Next

Part two is built: [progress that moves, step times and the worker measurement](2026-12-25_IST_SCN_PROGRESS_AND_STEP_TIMES.md).
