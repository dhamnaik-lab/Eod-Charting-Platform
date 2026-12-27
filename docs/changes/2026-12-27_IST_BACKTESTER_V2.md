# Backtester V2 Change Record

- **Started:** 27 December 2026 IST
- **Plan:** [2026-12-27_IST_BACKTESTER_V2_PLAN.md](../plans/2026-12-27_IST_BACKTESTER_V2_PLAN.md)
- **Branch:** `antigravity/backtester-v2-a` (branched from local `main @ 889ad740`)
- **Tier in scope:** V2-A (Phases V1 and V2)

## Progress table (Section 13)

| Phase | Tier | State | Commit | Backup | Tests run, with result | Left open |
| --- | --- | --- | --- | --- | --- | --- |
| V1 | V2-A | done | (this commit) | `pre_opencode_changes_20261227_135910_backtester-v1`, `pre_opencode_changes_20261227_140313_backtester-v1-uitest`, `pre_opencode_changes_20261227_140324_backtester-v1-runtest` | Rust `backtester::` 107 passed, 0 failed, 2 ignored (`-j 1`); `cargo check --lib` PASS; `rustfmt --edition 2021 --check` PASS (14 files); `npm run typecheck:renderer` PASS; Vitest targeted 175/175 PASS | None |
| V2 | V2-A | in work | | | | |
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

## Updated existing tests

- `src-tauri-shell/src/backtester/simulator_tests.rs`: `assert_trades` masks the two new V1 fields (`mae_pct`, `mfe_pct`) for pre-V1 hand-calculated fixtures, which now have 5 dedicated exact MAE/MFE tests below.
- `src-tauri-shell/src/backtester/figures_tests.rs`: `trades()` helper populates new required `ClosedTrade` fields (`exit_time_us: None`, `reason: ExitKind::Signal`, `mae_pct: None`, `mfe_pct: None`); added `v1_rich_metrics_match_hand_calculations_and_edge_cases`.
- `src-tauri-shell/src/backtester/tests/saved_runs.rs`: `sample_trade` literal populates `mae_pct: Some(-0.5)`, `mfe_pct: Some(2.0)`; added `v1_analytics_match_live_and_open_legacy_saved_run_without_mae_mfe` using `assert_f64_close` for JSON float roundtrip.
- `src/features/backtester/__tests__/backtestRun.test.ts`: mocked `getBacktestAnalytics` and included `figures: { closedTrades: 0 }` in partial `complete` test helper.
- `src/components/__tests__/BacktesterWindow.test.tsx`: added `exitBreakdown: []` and `analytics: null` defaults to mock objects, and updated row expectation string for the two new `|–|–|` (`MAE %`, `MFE %`) columns.
- `src/platform/__tests__/backtesterBridge.test.ts`: added invoke assertions and struct parity pairs for all new V1 analytics/figures structs.

## Measurements

- **Phase V1 `std::mem::size_of::<TradeV1>()`:** **`208` bytes** (`208,000,000` bytes / `198.4 MiB` at `MAX_KEPT_TRADES = 1_000_000`; `+32` bytes from `176`).
- **Rust `backtester::` (`-j 1`):** compile `3m 05s`, run `9.08s`, `target\debug`: `7.0 GB`.
