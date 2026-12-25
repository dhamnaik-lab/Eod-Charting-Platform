# Scanner: progress that moves, step times and the worker measurement — 25 December 2026 IST

Step 5a, second and last part, of the [plan](../plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md). The first part is the [calculation of out-of-date prices](2026-12-25_IST_SCN_OUT_OF_DATE_PRICES.md). On the branch `claude/scanner-5a-progress-and-times`, from `main @ f677aea9`, merged on `main @ e0fba49e` ([PR #381](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/381), 25 December 2026). Rust and TypeScript. Tested in the application on 26 December 2026; the results are below.

## What changed

- **Progress:** with two or more workers the count stood still until all of them had finished. Now it rises with every finished symbol, and the window is updated about 7 times a second.
- **Same results:** symbols finish in any order, but matches are passed on in the order of the list. So the results do not depend on the number of workers.
- **Cancel:** the text "Cancellation requested" stays until the scan has stopped.
- **Step times:** after a scan one line shows the time, for example "Time 3m 8s: reading 24s, rules 2m 15s, scoring 20s, alerts 2s, other 7s (4 workers)." It is in the header of the sections Daily Scan, Run, Warnings and Library. In Results, where space is short, it is in the tooltip of the status line. A scan in TypeScript has one time for reading and rules together.
- **Database switch during a scan:** it is noticed while the scan runs, at most ten checks a second. Before, with two or more workers, it was noticed only at the end.

## How it works

The workers send each finished target to the coordinating thread, which counts it and calls the progress callback. `ProgressTracker` in `scan.rs` holds matches back until every target before them is finished. `StepClock` adds up the time of reading and of bar alerts over the workers; the rest of a target's time is rules. The completion event has the optional field `stepTimes`. The window divides the duration of the scan in proportion to these sums, because workers run side by side.

## Measured: 1, 2 and 4 workers

An optimized test build, on a copy of a test database on this PC (4 cores, 8 threads). All 61 chart and gap patterns, the latest bar, 800 bars, adjusted prices, as in the Daily Scan. The whole list is 2,525 active NSE symbols of series EQ.

| Whole list | First run | Second run |
| --- | --- | --- |
| 1 worker | 47.0 s | 39.2 s |
| 2 workers, the earlier default | 21.1 s | 21.4 s |
| 4 workers | 11.5 s | 11.7 s |

- **Results:** 3,466 matches in every run. For 200 symbols the matches were compared one by one, and they are the same with 1, 2 and 4 workers, and with calculated and stored prices.
- **Steps:** of 100 seconds of work, reading takes about 38 and the rules about 62.
- **Prices that are not refreshed yet:** 200 symbols took 4.3 s instead of 1.8 to 2.1 s with 2 workers, and 2.0 s instead of 1.0 to 1.1 s with 4. So a whole list right after an update should take about twice as long, still well under a minute with 4 workers. That is an estimate from 200 symbols.
- **Not measured:** a scan while the refresh is writing, files that Windows has not read for a long time, memory, and how smooth the window stays during a scan.

**What this means for the next speed step.** The plan names 188 s for a scan of all chart patterns. The Rust part of such a scan takes about 21 s here. The rest is probably the scoring, which reads every symbol again in TypeScript. The new line shows this in the application.

## Default number of workers

4, but never more than half of the logical processors of the PC. The owner decided this on 25 December 2026. On this PC, with 8 logical processors, a scan uses 4 workers; a PC with 4 uses 2, and one with 2 uses 1. Before, it was always 2. The rule is `default_worker_count` in `scan.rs`.

## Tests

- Progress goes on while one worker is still busy, and the matches come in list order, with 2 and 4 workers.
- A cancelled run reports the finished symbols and no others.
- The default number of workers for 1 to 32 logical processors.
- Step times per step, in the event, in the routing and in the text of the line.
- `scan_worker_timing_on_marked_copy` is the measurement. It is ignored by default and refuses a folder without the file `DISPOSABLE_SCAN_TIMING_COPY`.

| Check | Result |
| --- | --- |
| `rustfmt --edition 2021 --check` on the four changed Rust files | PASS |
| `cargo test --lib --locked -- native_scanner adjusted_eod eod_data pattern_scan_cache` | 263 passed, 0 failed, 5 ignored |
| `cargo check --lib --locked` (the normal build) | PASS, with one warning in a file that this change does not touch |
| Renderer typecheck | PASS |
| Whole renderer suite, in four parts | 4,368 passed, 1 skipped, 3 of them new, after the merge of `main @ ed6c4978` |

## Windows checks for the owner, after a rebuild

1. Run tab: press "Clear cache", then start the Daily Scan. The count rises steadily while it scans.
2. When it is finished, open the section Daily Scan. The header has the line "Time ...". Please note the times for reading, rules and scoring: they decide the next speed step.
3. Start a scan again and press Cancel. "Cancellation requested" stays until the scan has stopped, and no new results appear.
4. During a scan, move a chart. It should stay smooth, also with the 4 workers that are used now.

## Tested in the application, 26 December 2026

By the assistant, with the owner's word, in build `20261225.210651` on the owner's actual database and profile. A Daily Scan of the watchlist "NSE Index - NIFTY 500": 500 symbols, "Best setups (quality 75+)", all chart patterns.

| Check | Result |
| --- | --- |
| 1. The count moves | PASS. It showed 1 of 500, then 18 of 500, then the scoring count. |
| 2. The line "Time ..." | PASS. "Time 32s: reading 1s, rules 2s, scoring 29s, alerts <1s (4 workers)." |
| 3. Cancel | PASS for the text. During scoring, "Cancellation requested; stopping the active chart-pattern calculation..." showed at once, and the scan stopped about a second later. What Results shows afterwards is an older fault, see below. |
| 4. A chart stays smooth during a scan | Not tested. |

- **What the times say:** scoring is 29 of the 32 seconds. This supports doing the scoring first in step 5b.
- **Status after the scan:** "Daily Scan: 500 symbols, 23 forming, 18 near breakout, 3 fresh breakouts, 47 alerts. 1,384 lower-quality setups hidden. Scan cache not used: ..."
- **Scan cache:** it was not used because alert rules are on. This is known (DS-3). "Clear cache" removed 893 saved results, and for the same reason they were not filled again.
- **Warnings:** one line under "Needs attention", about alert days that were not checked between 22 and 24 Dec 2026. It is the existing feature, not a fault.
- **Not tested:** the four checks of the [first part](2026-12-25_IST_SCN_OUT_OF_DATE_PRICES.md). They need a daily update, and the owner does them.

**Older fault, open for the owner's decision; not fixed.** Cancel during scoring shows a result as if the scan had finished. The status reads "Daily Scan: 500 symbols, 0 forming ... 0 alerts" without "cancelled", and Results shows 157 matches without a score. In `handleRun` of `ScannerWindow.tsx`, `showDailyScanOutcome(...)` gets only `output.cancelled` and not `enrichmentCancelled`, and `finalResults` falls back to the unscored `output.results`.

- **Backup (in the worktree `.claude/worktrees/scanner-5a-fast-update-9d0a35/backups`):** `pre_opencode_changes_20261225_173938_scanner_5a_progress_and_times`.
- **Timing copy:** `tmp/fixtures/scanner-5a-timing`, only the NSE files. It can be deleted when no more timing is wanted.
- **Recovery:** revert this change. No stored format changed.
