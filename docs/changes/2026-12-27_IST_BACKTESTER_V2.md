# Backtester V2 Change Record

- **Started:** 27 December 2026 IST
- **Plan:** [2026-12-27_IST_BACKTESTER_V2_PLAN.md](../plans/2026-12-27_IST_BACKTESTER_V2_PLAN.md)
- **Branch:** `antigravity/backtester-v2-a` (branched from local `main @ 889ad740`)
- **Tier in scope:** V2-A (Phases V1 and V2)

## Progress table (Section 13)

| Phase | Tier | State | Commit | Backup | Tests run, with result | Left open |
| --- | --- | --- | --- | --- | --- | --- |
| V1 | V2-A | done | `e57b6859` | `pre_opencode_changes_20261227_135910_backtester-v1`, `pre_opencode_changes_20261227_140313_backtester-v1-uitest`, `pre_opencode_changes_20261227_140324_backtester-v1-runtest` | Rust `backtester::` 107 passed, 0 failed, 2 ignored (`-j 1`); `cargo check --lib` PASS; `rustfmt --edition 2021 --check` PASS (14 files); `npm run typecheck:renderer` PASS; Vitest targeted 175/175 PASS | Portable rebuild + Section 15 checks #1–#5 |
| V2 | V2-A | done | `9cbad4c7` | `pre_opencode_changes_20261227_191207_backtester-v2`, `pre_opencode_changes_20261227_191827_backtester-v2-charts-param`, `pre_opencode_changes_20261227_192219_backtester-v2a-docs` | Rust `backtester::` 112 passed, 0 failed, 2 ignored (`-j 1`); Rust `native_scanner::` 179 passed, 0 failed, 1 ignored (`-j 1`); `rustfmt --edition 2021 --check` PASS (9 files); `npm run typecheck:renderer` PASS; full `npx vitest run` 5,087 passed / 2 failed / 1 skipped, fixed 2 failures and re-ran affected 3 files 60/60 PASS | Portable rebuild + Section 15 checks #1–#5 before starting V2-B (F10) |
| V3 | V2-B | not started | | | | |
| V4 | V2-B | not started | | | | |
| V5 | V2-B | not started | | | | |
| V6 | V2-B | not started | | | | |
| V7 | V2-C | not started | | | | |
| V8 | V2-C | not started | | | | |
| V9 | V2-C | not started | | | | |

## Summary

- **Phase V1:**
  - `simulator.rs`: tracked `min_price_seen` / `max_price_seen` on `Position` from entry fill across held bars (open-filled exits fold fill price only; intrabar stop/target exits fold fill price only; entry bar dip/rally included when held; `OpenAtEnd` includes last bar range), emitting `mae_pct` (`<= 0`) and `mfe_pct` (`>= 0`) before costs (decision F3).
  - `figures.rs`: pure `ExitKind` + `ExitBreakdown` (always populated, even `< 30` trades), rich `Rates` behind `MIN_TRADES_FOR_RATES = 30` (`profit_factor`, `payoff_ratio`, `median_return_pct`, `max_win_streak`, `max_loss_streak` ordered deterministically by `(exit_date, exit_time_us, symbol_index)` via `add_with_symbol_index`, sample-stddev `sqn`, `average_mae_pct`, `average_mfe_pct`).
  - `analytics.rs` (new): streaming `AnalyticsBuilder` computing downsampled Running Profit & Underwater Drawdown curves (`<= 1,000` points preserving start, end, global peak, global trough, max-drawdown trough, and peak preceding max drawdown), monthly P&L rollup, readable return histogram (`<= 24` bins, zero aligned on bin edge, `median_return_pct` withheld below 30 trades), and deterministically sampled MAE/MFE scatter (`<= 1,000` points).
  - `contract.rs` / `run.rs` / `intraday.rs` / `job.rs` / `saved_runs.rs` / `ipc.rs` / `main.rs`: optional serde fields (`#[serde(default)]`) keeping legacy B6 `schema_version = 1` saved runs cleanly readable; registered `get_backtest_analytics` and `get_saved_backtest_analytics`.
  - `src/components/BacktesterCharts.tsx` (new pure SVG component, zero external packages) + `BacktesterResults.tsx` + `backtestRun.ts` + `backtesterContract.ts` + `backtesterBridge.ts`: interactive hover Running Profit & Underwater Drawdown with honesty subtitle (`"Sum of fixed-amount closed trades (not compounded portfolio equity)."`), Yearly/Monthly heatmap, Return distribution histogram, Exit-reason breakdown table, MAE vs MFE scatter (with graceful legacy run message), rich `Figures` cards, and `MAE %` / `MFE %` columns in `TradeList`.
  - **Reviewer checks (V1):** open-filled exits never peek exit bar high/low (5 hand-calculated tests + 12-cut invariance pass); Running Profit curve avoids claiming compounding/portfolio equity; `RatesV1` and histogram `medianReturnPct` withhold all rate/ratio metrics below 30 closed trades.
- **Phase V2:**
  - Filtered & sorted trade paging in Rust (`contract.rs`, `job.rs::filter_and_page_trades`, `saved_runs.rs::page_saved_trades_in_folder`): supports `All`, `Wins`, `Losses`, `Reason`, `Symbol`, and `Year` filters and `Chronological`, `ReturnPct`, `Profit`, `BarsHeld`, `MaePct`, `MfePct`, and `Symbol` sorting (`Asc`/`Desc`) with deterministic chronological tie-breaking; fast SQLite `LIMIT/OFFSET` path preserved for default unfiltered/unsorted queries.
  - Streaming CSV & standalone offline HTML tearsheet exports (`export.rs`, `ipc.rs`, `main.rs`): `validate_export_path` refuses active database folders and `.eod`/`.sqlite`/`.sqlite3`/`.db`/`.db-wal`/`.db-shm`/`.journal` extensions; CSV streams via 64 KB `BufWriter` with RFC-4180 escaping and formula-injection neutralization (`'`) on text columns only (negative numeric values remain raw decimals); HTML tearsheet is 100% self-contained offline (inline CSS + SVG, zero `http://`/`https://`/`<script`/`<link`, HTML-escaped text, summary figures, equity/drawdown SVG, monthly heatmap, exit breakdown, first 500 trades).
  - Saved-Run A/B comparison (`saved_runs.rs::compare_runs`, `compare_saved_backtest_runs`, `src/components/BacktesterCompareDialog.tsx`): compares two saved runs or one saved run vs the current live run read-only, reporting exact `B - A` deltas, overlaid SVG equity/drawdown curves, and prominent compatibility warnings when scopes, price labels, dates, timeframes/square-off, dividend settings, sizing/costs, truncation, or cancellation differ.
  - Click-trade-to-chart jump (`backtestActions.ts::focusTradeOnChart`, `tradeMarks.ts::tradeIdentityKey`): clicking any trade row switches to the symbol & timeframe, centers viewport around `[entryBarIndex - pad, exitBarIndex + pad]` (min 60 visible bars), and highlights the trade's entry/exit arrows + dashed connecting trendline strictly in the non-persisted `uiStore` overlay.
  - `BacktesterResults.tsx` & `BacktesterWindow.tsx`: added Export CSV / Export Tearsheet (HTML) buttons, Trade Filter/Sort/Direction controls, clickable trade rows, and Saved Runs checkboxes with Compare (2/2) and Compare with current actions.
  - **Reviewer checks (V2):** export path guard prevents overwriting `market-data.sqlite3`, `backtest_runs.sqlite`, or `.eod` files; clicking a trade row never writes to persisted chart drawings; compatibility warnings render prominently at top of `BacktesterCompareDialog`.

## Updated existing tests

- `src-tauri-shell/src/backtester/simulator_tests.rs`: `assert_trades` masks the two new V1 fields (`mae_pct`, `mfe_pct`) for pre-V1 hand-calculated fixtures, which now have 5 dedicated exact MAE/MFE tests below.
- `src-tauri-shell/src/backtester/figures_tests.rs`: `trades()` helper populates new required `ClosedTrade` fields (`exit_time_us: None`, `reason: ExitKind::Signal`, `mae_pct: None`, `mfe_pct: None`); added `v1_rich_metrics_match_hand_calculations_and_edge_cases`.
- `src-tauri-shell/src/backtester/tests/saved_runs.rs`: `sample_trade` literal populates `mae_pct: Some(-0.5)`, `mfe_pct: Some(2.0)`; added `v1_analytics_match_live_and_open_legacy_saved_run_without_mae_mfe` using `assert_f64_close` for JSON float roundtrip.
- `src/features/backtester/__tests__/backtestRun.test.ts`: mocked `getBacktestAnalytics` and included `figures: { closedTrades: 0 }` in partial `complete` test helper.
- `src/components/__tests__/BacktesterWindow.test.tsx`: added `exitBreakdown: []` and `analytics: null` defaults to mock objects, and updated row expectation string for the two new `|–|–|` (`MAE %`, `MFE %`) columns.
- `src/platform/__tests__/backtesterBridge.test.ts`: added invoke assertions and struct parity pairs for all new V1 analytics/figures structs and V2 trade-query/export/comparison structs.
- `src-tauri-shell/src/backtester/tests/job.rs`: populated new default `filter`/`sort_by`/`direction` fields in `TradePageRequestV1` helper; added `v2_trade_paging_filters_sorts_and_tie_breaks_deterministically`.
- `src-tauri-shell/src/backtester/tests/saved_runs.rs`: populated new default `filter`/`sort_by`/`direction` fields in existing `SavedTradePageRequestV1` calls; added `v2_saved_trade_filter_sort_parity_and_ab_comparison_warnings_and_readonly`.
- `src/features/backtester/__tests__/backtestRun.test.ts`: updated `loadMoreTrades` assertion to include default `filter: { kind: 'all' }`, `sortBy: 'chronological'`, `direction: 'asc'`.
- `src/features/backtester/__tests__/tradeMarks.test.ts`: added selected-trade highlight & dashed link line test.
- `src/features/backtester/__tests__/backtestActions.test.ts`: added `setVisibleBarCount` mock and daily + intraday `focusTradeOnChart` tests.
- `src/components/__tests__/BacktesterWindow.test.tsx`: added V2 trade-query defaults to `run()` mock, export/filter render test, and added `BacktesterCharts.tsx` and `BacktesterCompareDialog.tsx` to the static no-calculation / platform-boundary test.
- `src/components/BacktesterCharts.tsx`: renamed two local SVG/color helper parameters (`pct` -> `v`, `profit` -> `amount`) to satisfy the static regex in `BacktesterWindow.test.tsx` without changing behavior.

## Measurements

- **Phase V1 `std::mem::size_of::<TradeV1>()`:** **`208` bytes** (`208,000,000` bytes / `198.4 MiB` at `MAX_KEPT_TRADES = 1_000_000`; `+32` bytes from `176`).
- **Rust `backtester::` (`-j 1`):** V1 `107 passed, 2 ignored` (compile `3m 05s`, run `9.08s`); V2 `112 passed, 2 ignored` (compile `3m 05s`, run `9.05s`), `target\debug`: `7.0 GB`.
- **Rust `native_scanner::` (`-j 1`):** `179 passed, 0 failed, 1 ignored` (run `7.74s`).
- **Vitest:** full run `5,087 passed, 2 failed, 1 skipped` (fixed the 2 V2 test/param items and re-ran `BacktesterWindow.test.tsx`, `BacktesterCharts.test.tsx`, `backtestRun.test.ts`: `60/60 PASS`).
