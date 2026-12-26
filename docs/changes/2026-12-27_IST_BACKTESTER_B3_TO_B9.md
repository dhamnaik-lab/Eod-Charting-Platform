# Backtester: remaining phases B3 to B9 — 27 December 2026 IST

Branch: `antigravity/backtester-b3-b9` (from `origin/main @ 231b44f9`).
Plan: [2026-12-27_IST_BACKTESTER_REMAINING_PHASES_PLAN.md](../plans/2026-12-27_IST_BACKTESTER_REMAINING_PHASES_PLAN.md) and [2026-12-25_IST_BACKTESTER_PLAN.md](../plans/2026-12-25_IST_BACKTESTER_PLAN.md).

## Progress

| Phase | State | Commit | Backup | Tests run, with result | Left open |
| --- | --- | --- | --- | --- | --- |
| B3 | done | (this commit) | `pre_opencode_changes_20261227_034049_backtester_b3_lists_baselines` | Rust `backtester::` 79 passed (1 ignored); NSE timing benchmark PASS (54.8s, 210.8 MiB peak WS); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest backtester/window/bridge 137/137 PASS | None |
| B4 | in work | | | | |
| B7 | not started | | | | |
| B8 | not started | | | | |
| B9 | not started | | | | |
| B5 | not started | | | | |
| B6 | not started | | | | |

## Phase B3 — Lists, whole exchange, baselines, turnover filter

- **Built:**
  - `src-tauri-shell/src/backtester/baseline.rs`: pure Buy-and-Hold baseline and Same-Days baseline with forward-filled `date x symbol` `f32` table, 600 MB limit guard, 30-trade gate, and deterministic worker execution.
  - `contract.rs`, `admission.rs`, `ipc.rs`, `main.rs`: optional `universe` (`BacktestUniverseV1`) and `filters` (`EntryFiltersV1::min_average_turnover`) on `BacktestRequestV1`, `page_backtest_symbols` command (max page 200, filter & sort with list-order tie-breaker), removal of `backtest:symbol` event, count fields on `BacktestCompleteEventV1`, and `BacktestCapabilitiesV1` updates.
  - `run.rs`, `job.rs`: 20-bar adjusted turnover filter before simulation (`entries_under_turnover`), decision E1 built-bar exclusion unless all tested symbols are built bars (`built_symbols_excluded`), and kept symbol results in `KeptRun`.
  - Frontend: `src/features/backtester/runScope.ts` (multi-exchange watchlist merge + dedup + 5,000 cap, profile default series E2, section 4.5 warnings), updated `backtesterContract.ts`, `backtesterBridge.ts`, `strategyRequest.ts`, `backtestRun.ts` (paged symbols), `backtestActions.ts`, `BacktesterWindow.tsx`, and `BacktesterResults.tsx`.
- **Tests changed to match B3 contract changes:**
  - `src-tauri-shell/src/backtester/tests/job.rs`: updated `the_answer_does_not_depend_on_the_number_of_workers`, `the_end_of_a_run_counts_its_symbols_and_names_the_special_ones`, `events_are_numbered_and_progress_is_held_back`, `a_cancelled_run_reports_what_was_finished_as_cancelled`, `the_label_of_a_run_says_what_its_prices_are`, and `the_answers_are_written_as_the_window_reads_them` for removal of `backtest:symbol`, count fields on complete event, and decision E1 built-bar exclusion.
  - `src-tauri-shell/src/backtester/tests/database.rs`: updated `run_all`, `a_symbol_without_an_adjusted_file_has_the_same_result_and_is_named`, and `every_symbol_of_a_run_says_what_it_was_tested_on` for count fields and `KeptRun::symbol_results()`.
  - `src/platform/__tests__/backtesterBridge.test.ts`: removed `backtest:symbol` handler checks and updated Rust↔TS contract pairs for B3 structs.
  - `src/features/backtester/__tests__/strategyRequest.test.ts`, `backtestRun.test.ts`, `backtestActions.test.ts`, `src/components/__tests__/BacktesterWindow.test.tsx`: migrated `target` fixtures to `scope`, symbol paging, baselines, and count fields.
- **Measured numbers (marked disposable copy `tmp/fixtures/backtester-timing`, debug test build, 4 workers, NSE default series EQ/BE/BZ/SM/ST/SZ):**
  - 3,352 targets requested, 3,346 tested, 144,432 trades, duration 55.4 s (cold) / 54.8 s (warm), peak working set **221,069,312 bytes (210.8 MiB / 221.1 MB)**.
  - Buy-and-Hold baseline: 702.56% (3,333 symbols); Same-Days baseline: 0.54% (3,346 symbols, 144,355 closed trades).
- **Self-review checks:** Verified no portfolio claim, no baseline future price access, no unbounded symbol event/row burst (200-row paging enforced).
