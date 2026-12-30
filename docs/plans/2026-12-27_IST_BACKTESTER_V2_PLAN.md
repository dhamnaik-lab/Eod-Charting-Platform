# Backtester V2: analytics, strategy power, portfolio mode, and validation plan

- **Date:** 27 December 2026 IST
- **Status:** Tier **V2-A (Phases V1 and V2)** implemented, `CompareRunRefV1` camelCase serde bug fixed (`113 passed`), and verified **5/5 Section 15 checks PASS** on portable build `20261227.210734` (isolated copies, `0` diffs on real data; **merged in PR #424**). Tier **V2-B (Phases V3–V6)** implemented, `Short only` UI/validation bug fixed (TS-only, `79/79` Vitest PASS), and verified **4/4 Section 15 checks (#6–#9) PASS** (#6–#8 on build `20261227.225805`, #9a/#9b cleanly re-verified on build `20261228.003351`; isolated copies, `0` diffs on real DBs/portable folder; [change record](../changes/2026-12-27_IST_BACKTESTER_V2.md); **merged in PR #425**). **Backtester held per owner instruction before Tier V2-C (`V7–V9`).** Backlog logged for resume: (1) browsable/searchable **Indicator list/picker for strategies**, (2) **External strategy Import/Export** (`.json` outside `app-settings.json`). Decisions F1–F10 remain in effect.
- **Project root:** `E:\TA Projects\EOD Charting Platform`
- **Written against:** `main @ 1bfc453f` (PR #417 merged at `479fa5b2`; Windows portable build `20261227.110909`). Line numbers drift; file and function names are the reference.
- **Belongs to:** the [first Backtester plan](2026-12-25_IST_BACKTESTER_PLAN.md) (sections 3, 6, 12, and 13 remain in force) and the [B3 to B9 plan](2026-12-27_IST_BACKTESTER_REMAINING_PHASES_PLAN.md) ([change record](../changes/2026-12-27_IST_BACKTESTER_B3_TO_B9.md), [app test results](../changes/2026-12-27_IST_BACKTESTER_B3_TO_B9_APP_TEST_RESULTS.md)).
- **Deferred (unchanged):** B10 (Paper trades) remains out of scope until Bar Replay exists.

This document is self-contained together with the two plans above. Do not rely on any earlier chat.

---

## 0. Task prompt template (to paste once approved)

```text
PROJECT
E:\TA Projects\EOD Charting Platform (Tauri 2 + React + TypeScript + Rust, Windows, PowerShell 5.1/7).
Do not rely on earlier chat memory. The files named here are the source of truth.

GOAL
Build <tier V2-A | V2-B | V2-C | phase V1..V9> of docs\plans\2026-12-27_IST_BACKTESTER_V2_PLAN.md.
Build only the requested tier or phase(s), in order.

READ FIRST, IN THIS ORDER
1. AGENTS.md
2. docs\plans\2026-12-27_IST_BACKTESTER_V2_PLAN.md, sections 1 to 3 and the target phase section(s)
3. docs\plans\2026-12-25_IST_BACKTESTER_PLAN.md, sections 3, 6, 12 and 13
4. Only the "Files to read first" listed in the target phase. Do not scan the repository.

MY APPROVAL
I approve implementing <tier/phase> with decisions F1 to F10 (note any edits here).
Back up every edited file first:
  scripts\create-project-backup.ps1 -ShortName <name> -Paths <paths>
Not approved unless explicitly stated: push, pull request, merge, portable/release build,
deleting files you did not create, any write to real databases, new npm packages or crates.

SETUP
1. Work directly in E:\TA Projects\EOD Charting Platform (Invoke-EOD-SharedCargo.ps1 runs nowhere else).
2. Check git status --short. Leave src-tauri-shell/gen/build-info.json untouched and never commit it.
3. Branch: git fetch origin; git switch -c antigravity/backtester-v2-<tier> origin/main.
4. Create or update docs\changes\<today>_IST_BACKTESTER_V2.md using the progress table of section 13.

RULES FOR EVERY PHASE
- All price, indicator, signal, trade, metric, curve, portfolio, Monte Carlo, sweep, and WFA
  calculation runs in Rust. TypeScript builds requests and renders responses only.
- Preserve Scanner behavior untouched (allow_backtester_ext = false for Scanner; all native_scanner::
  and src/features/scanner/ tests must pass unchanged).
- Run Cargo serially via scripts\Invoke-EOD-SharedCargo.ps1 (-Mode Preview, then -Mode Run):
    .\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Preview -CargoAction test -CargoArguments @('--lib','backtester::')
    .\scripts\Invoke-EOD-SharedCargo.ps1 -Mode Run -CargoAction test -CargoArguments @('--lib','backtester::')
- Mandatory before any commit touching Rust:
    rustfmt --edition 2021 --check <changed Rust files>
- Frontend validation:
    npm run typecheck:renderer
    npx vitest run <changed feature folders>
- Never weaken, skip, or delete an existing test to make it pass. Record every updated test and why.
- Check your own diff against the phase's "Reviewer checks" before moving to the next phase.
- Stop and report if a section 3 rule would be broken, a raw/adjusted .eod format would change,
  or the same failure remains after two consecutive fix attempts.

AT THE END OF THE TIER
1. Run once: backtester::, native_scanner::, rustfmt --check on all changed Rust files,
   npm run typecheck:renderer, npx vitest run (full suite), scripts\validate-change.ps1 -Profile docs.
2. Update the documents of section 14.
3. Report: phases completed, files changed, exact command PASS/FAIL results, measured timings/memory,
   updated tests, risks, and section 15 application checks for the portable rebuild.
```

---

## 1. Goal, tiers, scope, and order

**Goal.** Close the highest-value gaps identified against top open-source engines (NautilusTrader, VectorBT, QuantConnect LEAN, Barter-rs, QuantStats) and desktop trading platforms (AmiBroker, TradingView Strategy Tester, RealTest, WealthLab, MultiCharts, NinjaTrader, Streak/Chartink) while keeping the platform's local-first Rust/Tauri architecture, anti-lookahead discipline, and Indian-market honesty intact.

| Order | Phase | Tier | What the user gets | Primary work |
| --- | --- | --- | --- | --- |
| 1 | V1 | V2-A | Profit Factor, Payoff Ratio, Median return, Max win/loss streak, SQN, Exit-reason breakdown, trade-level MAE/MFE, Running Profit + Underwater Drawdown curves, Yearly/Monthly P&L heatmap, Return histogram | Rust + React |
| 2 | V2 | V2-A | Filter/sort Trades table, click-trade-to-chart jump, CSV & HTML tearsheet export, Saved-Run A/B comparison | Rust + React |
| 3 | V3 | V2-B | Dynamic exits: Trailing Stop (%), ATR Initial Stop/Target, ATR Trailing Stop, Breakeven Stop | Rust + React |
| 4 | V4 | V2-B | India statutory cost presets (NSE Equity Delivery & Intraday: STT, txn, SEBI, stamp, GST, brokerage) + separate slippage % | Rust + React |
| 5 | V5 | V2-B | Market Regime Filter (e.g. `NSE:NIFTY` gate), min/max entry price filter, starter strategy templates & formula chips | Rust + React |
| 6 | V6 | V2-B | Short side (`Long | Short | Both`) and 4 chart-matched indicators (`vwap`, `donchian*`, `roc`, `obv`) with `1e-9` parity fixtures | Rust + TS parity + React |
| 7 | V7 | V2-C | Shared-capital Portfolio Mode (`portfolio.rs`) with `PositionScore`, sizing modes, compounding toggle, CAGR / Max DD % / Sharpe / Sortino / Calmar / Ulcer / Exposure %, optional benchmark overlay | Rust + React |
| 8 | V8 | V2-C | Anti-overfitting suite: one-click IS/OOS split, deterministic seeded Monte Carlo reshuffle, bounded 2D Parameter Stability Heatmap + trial-count / Deflated Sharpe warning | Rust + React |
| 9 | V9 | V2-C | Walk-Forward Analysis (rolling/anchored stitching + WFE) and Multi-Timeframe Filter (`weekly` on Daily, `daily` on Intraday, closed-bar aligned) | Rust + React |

**Why this order.**
- **V2-A (`V1–V2`)** gives immediate visual and diagnostic clarity on top of the existing B1–B9 engine with minimal risk and zero change to entry/exit semantics.
- **V2-B (`V3–V6`)** upgrades strategy realism and expressiveness while remaining compatible with the single-symbol study-of-trades architecture.
- **V2-C (`V7–V9`)** introduces portfolio accounting and statistical validation on top of V2-A's curves/metrics and V2-B's exits/costs/filters.

**Out of scope:** B10 Paper trades (blocked on Bar Replay), live broker order placement, options/derivatives chains, tick-level L2 order-book matching, historical `instruments.series` reconstruction (DB stores today's series only), blind genetic/exhaustive optimization beyond `MAX_SWEEP_CELLS`, AI/LLM strategy generation, and external backtest engines.

---

## 2. Owner decisions (F1 to F10)

Recommended defaults are listed below. Edit any row before approving implementation.

| No. | Question | Recommended default |
| --- | --- | --- |
| F1 | Backward compatibility of saved runs & strategies | Every new field on `BacktestRequestV1`, `FiguresV1`, `RatesV1`, `TradeV1`, and `BacktestCompleteEventV1` uses `#[serde(default, skip_serializing_if = "Option::is_none")]`. Existing `SAVED_RUNS_SCHEMA_VERSION = 1` files open cleanly without destructive migration. If V7 needs extra SQLite columns/tables for portfolio curves, bump to schema v2 only with automatic read-only support for v1 files and explicit non-destructive upgrade on save. |
| F2 | Trailing stop & breakeven anti-lookahead rule | Trailing stops and breakeven triggers ratchet **only at bar `i`'s close** (using `bar.high`/`bar.low`/`bar.close` and `atr[i]`) and take effect starting on **bar `i + 1`**. Never use bar `i`'s high to stop out on bar `i`'s low. Preserves 12-cut invariance identically. |
| F3 | MAE / MFE measurement rule | Measured from entry fill price across all bars while held (inclusive of entry bar's low/high after open; for open-filled exits, up to the fill price only, never using exit bar's later high/low). Stored in `%` before costs with a clear UI tooltip. |
| F4 | India statutory cost presets | `Flat %` (existing `cost_pct_per_side`) remains the default so all existing strategies and tests give identical numbers. Selecting `NSE Equity Delivery` or `NSE Equity Intraday` copies an editable statutory rate snapshot into `BacktestRequestV1` so saved runs remain reproducible even if STT/SEBI/stamp rates change later. |
| F5 | Regime filter missing benchmark bar | Evaluate the benchmark expression strictly at the signal bar's close (`benchmark_date == signal_bar.date`). If the benchmark symbol has no bar on that date (holiday mismatch, missing history, or later start), **block entry** conservatively and increment `entries_blocked_by_regime`. |
| F6 | Short selling guardrails | Allowed freely for intraday (`B5`) and F&O/futures symbols. On daily NSE/BSE cash equities, show a prominent warning (`"NSE/BSE cash equity short selling is intraday-only."`) and require an explicit acknowledgement checkbox in the request before running. Short loss is never artificially capped. |
| F7 | Portfolio mode capital & tie-breaking | Separate opt-in mode (`mode: 'tradeStudy' | 'portfolio'`, default `'tradeStudy'`). Portfolio mode starts with `initial_capital` (default `₹10,00,000`), `max_open_positions` (default `10`), `PositionScore` descending ranking with deterministic `(exchange, symbol)` alphabetical tie-breaker, and the same 600 MB dense-matrix memory guard used by `baseline.rs`. |
| F8 | Parameter sweep & overfitting guardrails | Hard cap `MAX_SWEEP_CELLS = 100` (1D or 2D grid only; no blind genetic optimizer). The UI always renders the full grid/heatmap, trial count, plateau stability score, and Deflated Sharpe warning — never an "auto-apply single best peak" button. |
| F9 | Multi-timeframe alignment | Strictly uses the **last completed** higher-timeframe bar strictly preceding the signal bar's period (last completed week for Daily; yesterday's completed daily bar for Intraday). Zero partial-week or partial-day peeking. |
| F10 | Execution & verification order | Build and verify **V2-A (`V1–V2`)** in a rebuilt portable app before starting **V2-B (`V3–V6`)**, and verify **V2-B** before starting **V2-C (`V7–V9`)**. |

---

## 3. Non-negotiable rules and invariants (carried forward + V2 additions)

All rules of section 3 of the [first Backtester plan](2026-12-25_IST_BACKTESTER_PLAN.md) remain strictly binding:

1. **One engine in Rust.** No price, indicator, metric, curve, portfolio allocation, Monte Carlo sample, sweep cell, or WFA stitch is calculated in TypeScript.
2. **Pure two-layer split.** `flags` computes entry/exit/auxiliary series (including precomputed `atr_values` for V3 and `position_score` for V7). `simulator.rs` consumes only `SimBar`, `SimFlags`, and `SimRules` — it never imports indicators, expressions, patterns, SQLite, or Tauri.
3. **Next-bar-open fills.** Signal on close of bar `N` fills at open of bar `N + 1` (never bar `N`). Trailing stop/breakeven updates obey F2.
4. **12-cut invariance.** For every cut point `k`, every trade closed at or before bar `k` in the full run must match a run truncated to bars `0..=k` — tested for V1 MAE/MFE, V3 trailing/ATR/breakeven stops, V5 regime filter, V6 shorting + new indicators, V7 portfolio allocations (per-date causality), and V9 MTF alignment.
5. **Stop before target; zero-range bars never fill.** Carried forward for both long and short positions (for shorts, stop triggers when `bar.high >= stop`, target when `bar.low <= target`; gap-up past stop fills at `bar.open`).
6. **Scanner isolation.** `src-tauri-shell/src/native_scanner/scan.rs` is not modified. New V6 AST indicators sit behind `allow_backtester_ext` (`false` for Scanner) and are rejected in `ast/forward.rs`.
7. **Storage immutability.** Raw and adjusted `.eod` file formats do not change. `market-data.sqlite3` is opened strictly read-only. Saved runs stay in `<database>/backtests/backtest_runs.sqlite`, never in `cache/`.
8. **Backward compatibility.** Existing B1–B9 requests without V2 fields must produce bit-for-bit identical trades, counts, and figures (except newly populated optional fields in V1/V2).
9. **No new npm packages or Cargo crates** unless separately approved. Charts in V2-A/V2-C use clean SVG/Canvas components (no heavy charting dependency required).

---

## 4. Phase V1 — Rich metrics, MAE/MFE, and visual curves/heatmaps (Tier V2-A)

### Files to read first
- `src-tauri-shell/src/backtester/simulator.rs` (`Position`, `Trade`, `SimResult`)
- `src-tauri-shell/src/backtester/figures.rs` (`ClosedTrade`, `Figures`, `Rates`, `Tally`)
- `src-tauri-shell/src/backtester/contract.rs` (`FiguresV1`, `RatesV1`, `TradeV1`, `BacktestCompleteEventV1`, `ExitReasonV1`)
- `src-tauri-shell/src/backtester/run.rs` (`figures_to_v1`, `run_symbol`)
- `src-tauri-shell/src/backtester/job.rs` (`KeptRun`, `MAX_KEPT_TRADES`)
- `src/components/BacktesterResults.tsx`

### Backend (Rust)
- **`simulator.rs`:** Track `min_price_seen` and `max_price_seen` on `Position` from entry open through held bars (decision F3). Emit `mae_pct: Option<f64>` (worst adverse excursion ≤ 0) and `mfe_pct: Option<f64>` (best favorable excursion ≥ 0) on `Trade`. On open-filled exits (`ExitReason::is_at_the_open()`), do not fold the exit bar's high/low into MAE/MFE — only the fill price (`bar.open`) if worse/better. Keep entry-bar low/high inclusive after entry fill.
- **`figures.rs` (or new `analytics.rs` re-exported from `figures.rs`):**
  - Extend `ClosedTrade` with `reason: ExitReasonV1`, `mae_pct: Option<f64>`, `mfe_pct: Option<f64>`.
  - Extend `Rates` (gated behind `MIN_TRADES_FOR_RATES = 30`) with:
    - `profit_factor: Option<f64>` (`gross_profit / gross_loss.abs()`, `None` when gross loss is 0)
    - `payoff_ratio: Option<f64>` (`average_win_pct / average_loss_pct.abs()`)
    - `median_return_pct: Option<f64>`
    - `max_win_streak: u32`, `max_loss_streak: u32` (ordered deterministically by `(exit_date, exit_time_us, symbol_index)`)
    - `sqn: Option<f64>` (`sqrt(N) * mean(return_pct) / stddev(return_pct)`, `None` if `stddev == 0`)
    - `average_mae_pct: Option<f64>`, `average_mfe_pct: Option<f64>`
  - Add `exit_breakdown: Vec<ExitBreakdownEntryV1>` (always populated, even under 30 trades: `reason`, `count`, `win_count`, `total_profit`, `average_return_pct`).
  - Add `BacktestAnalyticsV1` returned by a new read command `get_backtest_analytics` (and `get_saved_backtest_analytics` for B6 saved runs) instead of bloating `BacktestCompleteEventV1` for every symbol row:
    - `equity_curve: Vec<CurvePointV1>` (downsampled deterministically to ≤ 1,000 points preserving running peak and trough points — never dropping max drawdown)
    - `drawdown_curve: Vec<CurvePointV1>` (underwater running profit from peak, in `₹`)
    - `monthly_returns: Vec<MonthlyProfitV1>` (`year`, `month`, `trade_count`, `total_profit`, `avg_return_pct`)
    - `return_histogram: Vec<HistogramBinV1>` (fixed readable buckets, e.g., ≤ 24 bins with count and range)
    - `mae_mfe_summary` (bucketed or capped sample ≤ 1,000 points for scatter plot)
  - Store `analytics` optionally in `KeptRun` (computed on demand or at end of run without keeping a second copy of all trades).
- **`contract.rs` / `ipc.rs` / `main.rs`:** Add `#[serde(default, skip_serializing_if = "Option::is_none")]` fields `mae_pct` / `mfe_pct` on `TradeV1`, new fields on `RatesV1` and `FiguresV1`, and register `get_backtest_analytics` / `get_saved_backtest_analytics`.
- **Parity check:** Add all new Rust↔TS structs to `src/platform/__tests__/backtesterBridge.test.ts`.

### Frontend (TypeScript / React)
- New pure SVG component `src/components/BacktesterCharts.tsx` (zero external dependencies, dark/light CSS variables matching `global.css`):
  - **Running Profit & Underwater Drawdown** dual-panel interactive SVG chart with hover tooltip (date, running profit, drawdown from peak).
  - **Yearly / Monthly P&L Heatmap** table (`Year × Jan..Dec + Total`), color intensity scaled cleanly from zero.
  - **Return Distribution Histogram** SVG bar chart highlighting zero line and median.
  - **Exit-Reason Breakdown** compact table.
  - **MAE vs MFE scatter / summary** (winners vs losers colored cleanly, accessible tooltip).
- Update `src/components/BacktesterResults.tsx` to render new `Figures` rows (Profit Factor, Payoff Ratio, Median, Streaks, SQN, Avg MAE/MFE), optional MAE/MFE columns in `TradeList`, and collapsible `BacktesterCharts` panel (auto-loaded once per completed run or opened saved run).
- Clear honesty subtitle on Running Profit curve in `tradeStudy` mode: `"Sum of fixed-amount closed trades (not compounded portfolio equity)."`

### Memory & performance budget
- Adding two `Option<f64>` fields increases `TradeV1` from `176` bytes to `208` bytes (`+32` bytes -> `208.0 MB` / `198.4 MiB` at `MAX_KEPT_TRADES = 1_000_000`). Measure exact `size_of::<TradeV1>()` in tests and record in change record.
- Curves capped at 1,000 downsampled points (< 64 KB IPC payload). Median/stddev computed in a single streaming-safe sort over trade returns in `Tally` or dedicated `Vec<f64>` freed right after summary (at 1M trades: 8 MB temporary buffer).

### Done when
1. Hand-calculated tests in `figures_tests.rs` verify Profit Factor (including 0-loss and 0-win edge cases), Payoff Ratio, Median (odd & even counts), Win/Loss Streaks, SQN (`stddev == 0` -> `None`), Exit breakdown, Monthly rollup, and Histogram binning.
2. Hand-calculated tests in `simulator` verify MAE/MFE for: immediate stop, gap-down exit (exit bar low ignored), signal exit at open, entry-bar dip then profit, and open-at-end trade.
3. 12-cut invariance passes with MAE/MFE checked on every closed trade.
4. Curve downsampler preserves exact global peak, global trough, max drawdown, start, and end across 50,000 synthetic days.
5. `get_backtest_analytics` and `get_saved_backtest_analytics` return identical results for a B6 saved run and a B1–B9 legacy v1 saved run (no panic on missing `mae_pct`/`mfe_pct`).
6. `BacktesterCharts` renders cleanly with 0 trades, < 30 trades (`too few to judge` still respected), daily runs, and intraday runs.
7. All existing `backtester::` and `native_scanner::` tests pass with zero change to existing entry/exit/profit numbers.

### Reviewer checks
- Does MAE/MFE on an open-filled exit ever peek at the exit bar's `high` or `low`?
- Does Running Profit curve avoid claiming compounding or portfolio equity in `tradeStudy` mode?
- Does `RatesV1` still withhold all rate/ratio metrics below 30 closed trades?

---

## 5. Phase V2 — Trade filtering/sorting, chart jump, CSV/HTML export, and A/B comparison (Tier V2-A)

### Files to read first
- `src-tauri-shell/src/backtester/job.rs` (`filter_and_page_symbols`, `page_trades`, `TradePageRequestV1`)
- `src-tauri-shell/src/backtester/saved_runs.rs` (`page_saved_trades`, `open_saved_run`)
- `src-tauri-shell/src/backtester/ipc.rs`
- `src/features/backtester/backtestRun.ts`, `backtestActions.ts`, `tradeMarks.ts`
- `src/components/BacktesterResults.tsx`, `BacktesterWindow.tsx`

### Backend (Rust)
- **Filtered & sorted Trade paging:** Extend `TradePageRequestV1` and `SavedTradePageRequestV1` with optional `filter` (`all | wins | losses | reason:<ExitReasonV1> | symbol:<EXCH:SYM> | year:<YYYY>`), `sort_by` (`chronological | returnPct | profit | barsHeld | maePct | mfePct | symbol`), and `direction` (`asc | desc`). All filtering/sorting happens in Rust (consistent with B3 symbol paging) with deterministic chronological tie-breaker.
- **New `src-tauri-shell/src/backtester/export.rs`:**
  - `export_backtest_trades_csv(input)` — writes UTF-8 CSV (with explicit formula-injection guard prefixing `'`, matching spreadsheet hygiene, only when leading `=`, `+`, `-`, `@` on text fields; numeric columns stay clean raw decimals) streaming directly from `KeptRun` or `saved_runs.sqlite` (respecting the `200,000` / `1,000,000` kept-trade notice). Uses user-selected path (existing Tauri dialog / safe path validation; never auto-writes into database or `EOD DATABASE`).
  - `export_backtest_tearsheet_html(input)` — writes a self-contained single-file HTML report (summary metrics, warnings, price basis label, SVG equity/drawdown chart, monthly heatmap, exit breakdown, first 500 trades summary; zero external CDN/JS/fonts).
- **Saved-Run A/B comparison command:** `compare_saved_backtest_runs(database_path, run_id_a, run_id_b)` returning side-by-side summaries, delta metrics, aligned curves (both live-in-memory vs saved allowed only if cleanly addressed; start with two saved runs, plus optional `"Compare with current run"`), and explicit compatibility warnings if scopes, price labels, date ranges, or dividend settings differ.

### Frontend (TypeScript / React)
- **`BacktesterResults.tsx`:** Add Filter (`All / Wins / Losses / Exit reason / Year`), Sort By, and Direction controls above `TradeList` (matching B3 Symbols controls).
- **Click-trade-to-chart jump (`backtestActions.ts` + `BacktesterResults.tsx`):** Clicking any trade row calls `focusTradeOnChart(trade)`:
  1. Ensures overlay is active for `trade.exchange:trade.symbol` (loading that symbol's trades on the chart if different from current overlay, and switching chart to `D` or the run's intraday `timeFrame`).
  2. Centers viewport smoothly around `[entryBarIndex - pad, exitBarIndex + pad]` (minimum visible span ~60 bars, max preserving readable candle width) and highlights the selected trade's entry/exit arrows with a crisp selection ring in `tradeMarks.ts` (still non-persisted overlay).
- **Export buttons:** `Export CSV` and `Export Tearsheet (HTML)` buttons in the Results header (disabled while running; shows saved path & error alert on failure).
- **New `src/components/BacktesterCompareDialog.tsx`:** Triggered from `SavedRunsSection` when 2 runs are checked (checkboxes beside Open/Rename/Delete). Shows:
  - Header mismatch warnings (different exchange/list, dates, timeframe, dividend mode, or price basis).
  - Side-by-side metrics table with deltas (`B - A`).
  - Overlaid Running Profit & Drawdown SVG curves from `BacktesterCharts.tsx`.

### Memory & performance budget
- Export streams row-by-row via `BufWriter` (< 1 MB heap overhead even for 1,000,000 trades).
- Trade paging stays capped at `MAX_PAGE_SIZE = 1_000`.
- A/B comparison fetches two downsampled 1,000-point curves (< 130 KB total).

### Done when
1. Rust tests verify trade filter/sort across all variants, deterministic tie-breaks, and identical output between live `KeptRun` and B6 saved run.
2. Export tests verify valid RFC-4180 CSV escaping, exact row count + header match, formula-injection neutralization on text fields, and standalone HTML tearsheet with zero `http://`/`https://` external references.
3. Compare test verifies exact deltas (`B - A`), mismatch warning emission when scopes/dates/dividends differ, and read-only safety on `market-data.sqlite3` and `backtest_runs.sqlite`.
4. TypeScript tests verify `focusTradeOnChart` selects exact daily bar and exact intraday timestamp bar, centers viewport correctly, and clears cleanly when closing the window.
5. `BacktesterCompareDialog` renders clean side-by-side diff and warns clearly when comparing incompatible runs.

### Reviewer checks
- Can CSV/HTML export ever overwrite `market-data.sqlite3`, `backtest_runs.sqlite`, or `.eod` files?
- Does clicking a trade row modify the chart workspace's persisted drawings? (Must stay in `uiStore` overlay only.)
- Are A/B comparison warnings impossible to miss when comparing dividend-ON vs dividend-OFF or different date ranges?

---

## 6. Phase V3 — Trailing stop, ATR stop/target, and breakeven stop (Tier V2-B)

### Files to read first
- `src-tauri-shell/src/backtester/simulator.rs` (`SimRules`, `SimFlags`, `Position`, `ExitReason`)
- `src-tauri-shell/src/backtester/flags.rs` (`flags_for`)
- `src-tauri-shell/src/backtester/admission.rs`, `contract.rs`, `run.rs`, `intraday.rs`
- `src-tauri-shell/src/native_scanner/ast/backtester_ext.rs` (reuse existing Wilder ATR evaluator)
- `src/features/backtester/strategyRequest.ts`, `strategyStore.ts`, `formatBacktest.ts`
- `src/components/BacktesterWindow.tsx`

### Backend (Rust)
- **Preserve pure two-layer split:** Extend `SimFlags<'a>` with optional `atr: Option<&'a [Option<f64>]>` (precomputed in `flags.rs` / `run.rs` / `intraday.rs` using `backtester_ext`'s Wilder ATR). `simulator.rs` still imports nothing.
- **Extend `TradeRulesV1` & `SimRules` (all `Option`, default `None`):**
  - `trailing_stop_pct: Option<f64>` (ratchets stop up from highest close or highest high seen at bar close — decision F2; explicitly document `high` vs `close` anchor; default: highest `high` achieved through bar `i`'s close, active on bar `i + 1`).
  - `atr_period: Option<u32>` (shared period when any ATR rule is set; default `14` in UI, `1..=200` validated in admission).
  - `atr_stop_mult: Option<f64>` (initial stop at `entry_price - k * atr[signal_bar]`; if `atr[signal_bar]` is `None`, skip entry cleanly and count `entries_missing_atr` — never guess!).
  - `atr_target_mult: Option<f64>` (initial target at `entry_price + m * atr[signal_bar]`).
  - `atr_trailing_mult: Option<f64>` (ratchets stop up to `max(current_stop, highest_high_to_bar_i - t * atr[i])` at bar `i`'s close, active on bar `i + 1`).
  - `breakeven_trigger_pct: Option<f64>` (once bar `i`'s high/close reaches `entry_price * (1 + trigger/100)`, stop ratchets to `entry_price * (1 + breakeven_offset_pct/100)` at bar `i`'s close, active on bar `i + 1`).
  - `breakeven_offset_pct: Option<f64>` (default `0.0`, can cover round-trip costs).
- **Precedence rule:** Whenever multiple stops are active, effective stop is the **tightest** (highest for long) stop; new exit reasons on `ExitReasonV1`: `trailing-stop`, `trailing-stop-gap`, `breakeven-stop`, `breakeven-stop-gap`, `atr-stop`, `atr-stop-gap`, `atr-target`, `atr-target-gap`. Gap-past-stop still fills at `bar.open`. Stop still counts before target on the same bar.
- **Intraday CA rule:** On B5 intraday runs, `atr` is computed per corporate-action segment (never across `factor <> 1`), and `entries_missing_atr` is tracked per symbol and overall.
- **Admission validation:** Refuse `<= 0`, non-finite, `trailing_stop_pct >= 100`, `atr_period == 0 || > 200`, or negative `breakeven_offset_pct` beyond reasonable bound, reporting every refusal at once.

### Frontend (TypeScript / React)
- Update `BacktesterWindow.tsx` Exit Rules section with collapsible **Advanced stops (optional)** fields: Trailing stop %, Breakeven trigger % / offset %, ATR period / stop mult / target mult / trailing mult, plus one-line tooltip explaining decision F2 (`"Updated at bar close; active from next bar"`).
- Update `strategyRequest.ts`, `strategyStore.ts` (legacy strategies load with all new fields `undefined`), and `formatBacktest.ts` (`EXIT_REASON_NAMES`).

### Memory & performance budget
- `atr` slice is allocated per symbol only when an ATR exit rule is enabled (`5,000 * 16 B ≈ 80 KB` daily, freed immediately after symbol simulation). Zero impact when unused.

### Done when
1. Hand-calculated tests cover: % trailing stop ratchet + next-bar trigger + gap-below fill; same-bar high-then-low does NOT stop out using same bar's new trail (F2 proof); ATR initial stop/target using `atr[signal_bar]`; missing `atr[signal_bar]` skips entry and increments `entries_missing_atr`; ATR trailing stop never moves downward; breakeven trigger + offset.
2. 12-cut invariance passes with all V3 stops enabled simultaneously (daily and intraday).
3. Request with all V3 fields `None` matches B1–B9 output bit-for-bit.
4. `admission` returns all invalid-parameter refusals together.

### Reviewer checks
- Is `atr[signal_bar]` (not `atr[entry_bar]`, which is unknown at open!) used for initial ATR stop/target?
- Can a bar's own `high` ever tighten the stop evaluated against that same bar's `low`? (Must be strictly false.)
- Does `simulator.rs` remain completely free of indicator math and external imports?

---

## 7. Phase V4 — India statutory cost presets and slippage model (Tier V2-B)

### Files to read first
- `src-tauri-shell/src/backtester/simulator.rs` (`SimRules`, `gain_between`)
- `src-tauri-shell/src/backtester/contract.rs` (`TradeRulesV1`)
- `src-tauri-shell/src/backtester/baseline.rs` (cost application must match)
- `src-tauri-shell/src/backtester/run.rs` (`run_symbol` dividend/cost flow)
- `src/features/backtester/strategyRequest.ts`, `strategyStore.ts`
- `src/components/BacktesterWindow.tsx`, `BacktesterResults.tsx`

### Backend (Rust)
- **New `CostModelV1` (tagged enum, optional on `TradeRulesV1`; absent defaults to legacy flat `%`):**
  - `Flat { cost_pct_per_side: f64 }`
  - `Itemized { brokerage_pct: f64, brokerage_flat_per_order: f64, brokerage_cap_per_order: Option<f64>, stt_buy_pct: f64, stt_sell_pct: f64, exchange_txn_pct: f64, sebi_pct: f64, stamp_buy_pct: f64, gst_pct: f64, dp_charge_per_sell: f64, slippage_pct_per_side: f64 }`
  - Keep optional `slippage_pct_per_side: Option<f64>` usable with `Flat` too (applied adversely to fill price: buy at `open * (1 + s)`, sell at `exit * (1 - s)`).
- **Exact charge calculation in `simulator.rs`:**
  - Compute shares/notional on buy fill (`buy_value = trade_amount` after buy slippage or exact notional from `trade_amount / eff_entry_price`; keep exact parity with `gain_between` when `CostModelV1::Flat` with `slippage == 0`).
  - `GST` applies to `brokerage + exchange_txn + sebi` (standard Indian contract note basis).
  - Return `charges_paid: Option<f64>` and `slippage_cost: Option<f64>` on `TradeV1` / summary `total_charges_paid`, `total_slippage_cost` (aggregated only when itemized/slippage is active so UI clearly separates Gross vs Charges vs Net P&L).
- **Presets catalog (single source of truth in Rust capabilities or shared TS constants copied into request per F4):**
  - `Flat 0.10% / side` (existing default)
  - `NSE Equity Delivery (CNC)` — editable snapshot of statutory rates (verify exact prevailing rates at implementation time before hardcoding defaults; clearly labeled `"Editable preset — confirm against your broker contract note"`).
  - `NSE Equity Intraday (MIS)` — editable snapshot of statutory rates (verify prevailing rates at implementation time; flat ₹20/order cap typical for discount brokers).
- **Baselines (`baseline.rs`):** Apply the same `CostModelV1` (with Buy-and-Hold using delivery costs when intraday is not applicable, or same request cost model with a clear label).

### Frontend (TypeScript / React)
- Add Cost Model selector (`Flat % per side` | `NSE Equity Delivery preset` | `NSE Equity Intraday preset` | `Custom itemized`) + `Slippage % per side` input in `BacktesterWindow.tsx`.
- Show Gross P&L, Statutory Charges/Brokerage, Slippage drag, and Net P&L breakdown inside `BacktesterResults.tsx` whenever itemized costs or slippage are enabled.
- Clearly display the exact rate snapshot used in saved runs and HTML tearsheets.

### Memory & performance budget
- Pure arithmetic in `gain_between`; negligible runtime and memory cost. Two optional `f64` totals on `BacktestCompleteEventV1` and optional `charges_paid` on `TradeV1` (consider computing per-trade charge breakdown on demand in `TradeRowV1` instead of expanding `TradeV1` if staying tight on memory).

### Done when
1. Contract-note hand-check tests verify NSE Delivery and NSE Intraday math (including brokerage cap, GST base = brokerage + txn + SEBI, buy-only stamp duty, sell-only DP charge, asymmetric STT).
2. Slippage-only test proves buy fills worse upward and sell fills worse downward (and reverses cleanly for short side in V6).
3. Legacy `Flat` requests with `slippage = None` match B1–B9 results bit-for-bit.
4. Saving and reloading a preset run preserves the exact snapshot rates in `backtest_runs.sqlite` even after preset defaults change.

### Reviewer checks
- Is GST computed only on brokerage + exchange txn + SEBI (never on STT or stamp duty)?
- Does the UI state that statutory presets are editable approximations and advise checking a real broker contract note?
- Is `Flat %` still default so existing strategies do not silently change returns?

---

## 8. Phase V5 — Market regime filter, price filter, starter templates, and formula chips (Tier V2-B)

### Files to read first
- `src-tauri-shell/src/backtester/admission.rs`, `contract.rs`, `run.rs`, `flags.rs`
- `src-tauri-shell/src/backtester/job.rs` (load benchmark bars once per run before worker fan-out)
- `src/features/backtester/strategyFormula.ts`, `strategyRequest.ts`, `runScope.ts`
- `src/components/BacktesterWindow.tsx`, `BacktesterResults.tsx`

### Backend (Rust)
- **Market Regime Filter (`EntryFiltersV1::regime: Option<RegimeFilterV1>`):**
  - `RegimeFilterV1 { benchmark: TargetV1, expression: Value }` (e.g., `NSE:NIFTY` with `close > sma(close, 200)` — parsed with `parse_backtester_expression_request` so all B7 indicators work!).
  - Loaded **once** in `job.rs` before workers start (shared `Arc<BTreeMap<u32, bool>>` for daily; `Arc<BTreeMap<i64, bool>>` or date map for intraday). Warmed up from the benchmark's full history up to `to_date`.
  - Applied strictly as an entry gate on `signal_bar.date` (never blocks exits!). Per decision F5, if `signal_bar.date` is absent from the benchmark map, block entry and increment `entries_blocked_by_regime` on `SymbolResultV1` and `BacktestCompleteEventV1`.
  - Refused cleanly if benchmark symbol has no bars or invalid expression (with explicit field-level refusal).
- **Price range entry filter (`EntryFiltersV1`):**
  - `min_close_price: Option<f64>`, `max_close_price: Option<f64>` (checked on signal bar's adjusted close — or raw close if unadjusted/intraday; note clearly on UI). Increment `entries_outside_price_filter`.
- **Single-symbol memory safety:** Benchmark boolean map for 20,000 daily bars is ~160 KB (trivial).

### Frontend (TypeScript / React)
- **Regime Filter controls** in `BacktesterWindow.tsx` (toggle, exchange+symbol input defaulting to `NSE:NIFTY`, regime formula input reusing `formulaConditions`).
- **Min / Max price (₹)** inputs next to existing 20-bar turnover filter.
- **Starter Strategy Templates** dropdown (`Load template` -> populates unsaved form, never overwrites saved strategies):
  - `SMA 50/200 Golden Cross`
  - `RSI(14) Mean Reversion (< 30, exit > 60)`
  - `MACD Crossover + Trend`
  - `Supertrend(10, 3) Pullback`
  - `Bollinger Lower Bounce`
  - `Intraday VWAP Reclaim` (enabled once V6 lands)
- **Clickable formula chips / autocomplete bar** beneath formula input listing B7 functions/indicators (`sma`, `ema`, `rsi`, `atr`, `macd`, `boll*`, `adx`, `supertrend`, `stoch*`, `ref`, `change`, `highest`, `lowest`, `abs`, `min`, `max`, `and`, `or`) that insert at cursor with parameter signature tooltip. (Pure UI helper; no parser change.)

### Done when
1. Unit test proves regime filter blocks entries when benchmark is `false`, blocks when benchmark date is missing (F5), allows entries when `true`, and **never** blocks exits.
2. Benchmark loaded once per run (verified via read counter in test across 50 symbols).
3. 12-cut invariance passes with regime filter enabled (benchmark bars after cut `k` cannot alter `regime_map[date <= cut_k]`).
4. Min/max price filter skips out-of-range signal bars and reports exact `entries_outside_price_filter`.
5. Template loader populates valid admitted strategies passing `buildBacktestRequest` + Rust `admit` with zero refusals.

### Reviewer checks
- Does a regime flip to `false` accidentally suppress an exit signal? (Must only gate entries.)
- Is the benchmark's expression warmed up from bars strictly `<= signal_bar.date`?
- Does `entries_blocked_by_regime` warn visibly if a large fraction of signals were blocked due to missing benchmark dates (e.g., wrong benchmark exchange)?

---

## 9. Phase V6 — Short side and 4 chart-matched indicators (`vwap`, `donchian`, `roc`, `obv`) (Tier V2-B)

### Files to read first
- `src-tauri-shell/src/backtester/simulator.rs`, `contract.rs`, `admission.rs`, `run.rs`, `intraday.rs`, `baseline.rs`
- `src-tauri-shell/src/native_scanner/ast.rs`, `ast/backtester_ext.rs`, `ast/forward.rs`
- `src/features/scanner/nativeScanAst.ts`, `__tests__/backtesterIndicatorParity.test.ts`, `fixtures/backtesterIndicatorParityFixtures.v1.json`
- `src/indicators/` (exact implementations of VWAP, Donchian Channels, ROC, OBV)
- `src/features/backtester/strategyFormula.ts`, `strategyRequest.ts`, `tradeMarks.ts`
- `src/components/BacktesterWindow.tsx`, `BacktesterResults.tsx`

### Backend (Rust)
- **Short selling (`TradeSideV1` on `TradeRulesV1`: `Long | Short | Both`, default `Long`):**
  - Extend `SimRules` with `side: TradeSide` (`Long | Short | Both`) and optional `short_entry` / `short_exit` slices on `SimFlags` (plus `position_side: PositionSide` on `Trade` and `TradeV1`).
  - Short profit math: `sell_proceeds = entry_price * (1 - cost_or_slippage)`, `buy_cover = exit_price * (1 + cost_or_slippage)`, `return_pct = (sell_proceeds - buy_cover) / entry_price_eff * 100.0` (exact convention verified and documented with unit tests; **no artificial cap at -100%**).
  - Short stops/targets mirror long exactly: stop at `entry * (1 + stop_pct/100)` triggers when `bar.high >= stop`; target at `entry * (1 - target_pct/100)` triggers when `bar.low <= target`; gap-up past stop fills at `bar.open`. Trailing stop ratchets **down** at bar close (active bar `i + 1`).
  - `Both` mode: still at most one open position per symbol (flat -> accept long or short; deterministic rule when both trigger on the same bar: refuse/skip both with counter `conflicting_long_short_signals` rather than guessing!).
  - Admission guardrail (decision F6): require `allow_daily_cash_short: Some(true)` when `side` includes `Short` on daily NSE/BSE runs; intraday (`B5`) allows `Short` without extra gate.
- **4 new chart-matched indicators in `ast/backtester_ext.rs` (gated behind `allow_backtester_ext`):**
  - Audit exact TypeScript chart formulas first (rounding, zero-volume handling, anchor reset behavior, initial warm-up bar index).
  - `vwap` — session-anchored cumulative `sum(typical_price * volume) / sum(volume)` resetting at each `trading_day` change for intraday (cumulative or clearly documented anchor on daily; warn/refuse if daily volume is 0).
  - `donchianupper(period)`, `donchianmid(period)`, `donchianlower(period)` — rolling highest high / lowest low / midpoint (audit inclusive vs prior-bar offset against chart code so parity is exact!).
  - `roc(series, period)` — `((x[i] - x[i - period]) / x[i - period]) * 100` (match chart zero-denominator handling).
  - `obv` — cumulative signed volume (match chart starting value and equal-close rule).
  - Reject all 4 in `ast/forward.rs` and verify `parse_native_scan_request` still refuses every one of them.

### Frontend (TypeScript / React)
- Update `nativeScanContract.ts`, `nativeScanAst.ts` (behind `allowBacktesterExt`), `strategyFormula.ts` (update `BACKTEST_FORMULA_HINT` + chips), and extend `backtesterIndicatorParity.test.ts` + fixture JSON.
- Update `BacktesterWindow.tsx`: Side selector (`Long only | Short only | Long & Short`), optional Short Entry / Short Exit source panels when `Short` or `Both` is selected, and explicit F6 acknowledgement checkbox for daily NSE/BSE shorting.
- Update `tradeMarks.ts`: distinct marker style/tooltip for Short entries (`▼` purple/magenta or labeled) vs Long entries (`▲` blue) while keeping non-persisted overlay behavior.
- Update `BacktesterResults.tsx`: Side column in `TradeList` when `Short`/`Both` is active; Long vs Short breakdown card in `Figures`.

### Memory & performance budget
- Check `size_of::<TradeV1>()` after adding `side` enum (1 byte + padding; verify exact struct alignment). No extra allocation when `side == Long`.

### Done when
1. Parity test `b7_indicators_and_formulas_match_chart_bar_by_bar_and_across_cuts` (extended for V6) proves `vwap`, `donchian*`, `roc`, and `obv` match chart TypeScript output bar-by-bar within `1e-9` across normal, zero-volume, and multi-day intraday bars, with exact first known bar and 12-cut invariance.
2. Hand-calculated short tests verify: short profit, short loss > 100% (uncapped), short stop/target/gap-up, short trailing stop ratchet-down (F2), short intraday square-off, and `conflicting_long_short_signals` in `Both` mode.
3. Scanner `native_scanner::` (all 179+ tests) and `src/features/scanner/` tests pass unchanged, and Scanner still refuses `vwap`/`donchian*`/`roc`/`obv`.
4. Daily NSE/BSE short run refused without `allow_daily_cash_short: true`.

### Reviewer checks
- Does `vwap` reset cleanly at each intraday `trading_day` boundary and corporate-action segment?
- In `Long & Short`, can a simultaneous long+short signal ever silently pick Long by accident? (Must count and skip.)
- Does `baseline.rs` label Baseline 1/2 clearly as long buy-and-hold benchmarks when comparing a Short strategy?

---

## 10. Phase V7 — Shared-capital portfolio mode with `PositionScore` (Tier V2-C)

### Files to read first
- `src-tauri-shell/src/backtester/baseline.rs` (reuse dense `date x symbol` matrix guard pattern & 600 MB limit)
- `src-tauri-shell/src/backtester/job.rs`, `run.rs`, `contract.rs`, `admission.rs`, `saved_runs.rs`
- `src-tauri-shell/src/native_scanner/ast/backtester_ext.rs`
- `src/components/BacktesterWindow.tsx`, `BacktesterResults.tsx`, `BacktesterCharts.tsx`

### Backend (Rust)
- **New `src-tauri-shell/src/backtester/portfolio.rs` (pure simulator beside `simulator.rs`):**
  - Opt-in via `mode: BacktestModeV1` (`TradeStudy` default | `Portfolio`).
  - `PortfolioConfigV1`:
    - `initial_capital: f64` (default `₹10,00,000`)
    - `max_open_positions: u32` (default `10`, min `1`, max `500`)
    - `sizing_mode: PositionSizingV1`:
      - `EqualWeight` (`equity / max_open_positions`)
      - `PercentEquity { pct: f64 }` (capped by available cash)
      - `RiskPerTradeAtr { risk_pct: f64, atr_period: u32, atr_stop_mult: f64 }` (shares = `(equity * risk_pct/100) / (atr_stop_mult * atr[signal_bar])`, capped by available cash and optional `max_position_pct`)
    - `compounding: bool` (default `true`; when `false`, sizes from `initial_capital`)
    - `position_score_expr: Option<Value>` (evaluated strictly at `signal_bar.close` using `parse_backtester_expression_request`; default when omitted: deterministic alphabetical or prior-bar ROC — better: require explicit choice or default alphabetical with clear note!)
    - `benchmark: Option<TargetV1>` (optional curve overlay, e.g. `NSE:NIFTY`, normalized to `initial_capital`)
    - `risk_free_rate_pct: Option<f64>` (default `6.5%` Indian T-bill editable; used for Sharpe/Sortino)
    - `allow_fractional_shares: bool` (default `false` for Indian equities -> floor integer share quantity; skip entry if quantity == 0 and increment `entries_skipped_insufficient_cash`).
- **Two-pass architecture (strictly causal, zero lookahead):**
  - Pass 1 (parallel workers): for each symbol, read bars, compute `entry`, `exit`, `atr` (if needed), and `position_score` arrays; store compact per-symbol stream of candidate signals + OHLC (or sparse/dense matrix guarded strictly by `MAX_PORTFOLIO_MATRIX_BYTES = 600 * 1024 * 1024`). Refuse cleanly with memory estimate if exceeded.
  - Pass 2 (single deterministic chronological loop over sorted union of trading dates):
    1. Process fills of queued exits from previous close (freeing cash at bar open).
    2. Process intrabar stops/targets on held positions (updating cash for stopped/targeted exits; stop before target; zero-range bars wait).
    3. Rank all queued entry signals from previous close by `position_score` **descending**, tie-broken by `(exchange, symbol)` ascending; fill up to `max_open_positions` while `available_cash` allows; skip excess and count `entries_skipped_max_positions` / `entries_skipped_insufficient_cash`.
    4. Mark open positions to market at today's close (`equity = cash + sum(shares * close)`) and record daily portfolio equity curve point.
    5. Decide close-based exits, trailing-stop ratchets (F2), and new entry signals for tomorrow's open.
- **True portfolio metrics (on `PortfolioSummaryV1`):**
  - `final_equity`, `net_profit`, `total_return_pct`, `cagr_pct`
  - `max_drawdown_pct`, `max_drawdown_amount`, `longest_drawdown_days`
  - `sharpe_ratio`, `sortino_ratio`, `calmar_ratio`, `ulcer_index`
  - `average_exposure_pct`, `peak_concurrent_positions`
  - `entries_skipped_max_positions`, `entries_skipped_insufficient_cash`
  - `benchmark_curve` + `benchmark_cagr_pct` + `benchmark_max_drawdown_pct` (aligned strictly to portfolio dates; cash equity curve + benchmark normalized to `initial_capital`).
- **Saved runs (`saved_runs.rs`):** Decision F1 — store optional portfolio summary/curve JSON inside `runs` metadata or a new optional table `run_portfolio` (bump `SAVED_RUNS_SCHEMA_VERSION` to `2` with non-destructive read support for `schema_version = 1` files; never rewrite a v1 file unless user saves a new v2 run, and verify tests cover v1->v2 upgrade safety + backup note).

### Frontend (TypeScript / React)
- Mode toggle at top of `BacktesterWindow.tsx`: `Study of trades (fixed amount)` | `Portfolio (shared capital)`.
- Portfolio config panel: Initial capital, Max open positions, Sizing mode + params, Compounding checkbox, `PositionScore` formula (with chips), Benchmark symbol (`NSE:NIFTY`), Risk-free rate %.
- `BacktesterResults.tsx` + `BacktesterCharts.tsx`: Portfolio Equity vs Benchmark curve (₹ and `%` toggle), Portfolio Exposure % bar chart, Underwater Drawdown % curve, and Portfolio Metrics card (`CAGR`, `Max DD %`, `Sharpe`, `Sortino`, `Calmar`, `Ulcer Index`, `Avg Exposure %`, `Skipped signals`).
- Refuse intraday mode for V7 initially (`Portfolio mode supports daily runs only`) to keep scope crisp and memory bounded.

### Memory & performance budget
- Strict `600 MB` limit on Pass 1 retained bar/score matrix (same ceiling as B3 `baseline.rs` for 12 GB host RAM). For NSE default series (~3,350 symbols, ~7.2M bars), compact `f32` OHLC + score is ~144–200 MB — well under 600 MB. BSE full exchange refuses cleanly with guidance to filter series/watchlist or date range.

### Done when
1. Hand-calculated 3-symbol test verifies `PositionScore` ranking chooses the top-scoring symbol when `max_open_positions = 1`, tie-breaks alphabetically, respects integer share flooring, cash accounting matches down to `₹0.01` (`cash + sum(pos_value) == equity` every day), and compounding updates sizing only from realized/marked equity available at signal close.
2. 12-cut invariance passes on the full portfolio simulation (every closed trade and daily equity point up to cut `k` is identical).
3. Metrics unit tests verify CAGR, Max Drawdown %, Sharpe, Sortino, Calmar, Ulcer Index, and Exposure % against independent hand calculations.
4. `600 MB` memory guard cleanly refuses an oversized mock universe before allocating.
5. `schema_version = 1` saved runs still open cleanly without alteration.

### Reviewer checks
- Does daily equity mark-to-market include unrealized P&L of open positions (preventing artificially flat drawdown)?
- Can cash ever go negative? (Assert invariant in debug/test mode.)
- Does `PositionScore` ever read bar `i + 1`'s open or future return?
- Are `entries_skipped_max_positions` and `entries_skipped_insufficient_cash` always surfaced prominently?

---

## 11. Phase V8 — Anti-overfitting suite: IS/OOS split, Monte Carlo, and 2D parameter stability heatmap (Tier V2-C)

### Files to read first
- `src-tauri-shell/src/backtester/contract.rs`, `job.rs`, `run.rs`, `figures.rs`, `ipc.rs`, `main.rs`
- `src/components/BacktesterWindow.tsx`, `BacktesterResults.tsx`

### Backend (Rust)
- **New `src-tauri-shell/src/backtester/validation.rs`:**
  1. **One-click IS / OOS Split (`split_date: u32` or `is_pct: f64`):**
     - Runs the strategy cleanly with full warm-up across the whole date range, partitions closed trades/equity into **In-Sample** (`exit_date <= split_date` — document boundary rule clearly: entries `<= split_date` vs separate cut-run mode!) and **Out-of-Sample** (`entry_date > split_date`), or runs two isolated windows (recommended: **two causal passes** where OOS has warm-up bars only and zero IS trade state leakage, reporting IS vs OOS metrics and `decay_ratio = oos_sharpe / is_sharpe` or `oos_expectancy / is_expectancy`).
  2. **Deterministic Seeded Monte Carlo Reshuffle:**
     - Takes a completed run's closed trades (or daily portfolio returns), uses a pure Rust deterministic PRNG (e.g., `SplitMix64` / `XorShift64`, **zero new crate needed**), fixed default seed (editable for reproducibility), `iterations` capped at `1_000..=10_000` (default `2_000`).
     - Supports two modes: **Trade-order reshuffle** (without replacement — measures sequence-of-return drawdown distribution) and **Bootstrap with replacement** (measures expectancy/risk-of-ruin distribution).
     - Returns percentile bands (`p5`, `p25`, `p50`, `p75`, `p95`) for final profit, max drawdown, and probability of losing `>= ruin_threshold_pct` (default `25%`), plus 20 representative sample paths for fan plotting.
  3. **Bounded 2D Parameter Stability Heatmap:**
     - Accepts a base `BacktestRequestV1` plus 1 or 2 parameter axes (`SweepAxisV1`: JSON pointer/enum targeting numeric parameters such as `stop_loss_pct`, `target_pct`, `trailing_stop_pct`, `max_holding_bars`, `atr_stop_mult`, or named indicator periods in entry/exit expression).
     - Hard cap `MAX_SWEEP_CELLS = 100` (decision F8). Uses the shared worker pool + cancellation flag + progress events (`backtest:progress`).
     - Computes each cell's target metric (`expectancy_pct`, `profit_factor`, `sharpe_ratio`, `cagr_pct`, `total_profit`, `max_drawdown_pct`) + **Plateau Stability Score** (fraction of neighboring cells within 80% of cell value, flagging isolated peaks!).
     - Computes **Deflated Sharpe Ratio (DSR) warning** (using `trial_count`, track record length, skewness, kurtosis; pure Rust normal CDF approximation, zero new crate) warning clearly whenever `DSR < 0.95`.
- **IPC commands (`ipc.rs`, `main.rs`):** `run_backtest_monte_carlo`, `start_backtest_sweep` (shares Scanner/Backtester job lock so nothing runs concurrently), `run_backtest_is_oos_split`.

### Frontend (TypeScript / React)
- **New `src/components/BacktesterValidationPanel.tsx`** (tab/drawer inside `BacktesterWindow` alongside Results):
  - **IS / OOS Split:** slider/date picker + side-by-side table + decay ratio badge.
  - **Monte Carlo:** iterations/seed/ruin-threshold controls, percentile table (`p5/p50/p95`), and SVG fan chart + drawdown distribution histogram.
  - **2D Parameter Stability Heatmap:** pick Param X (min/max/step) and optional Param Y (min/max/step), live cell count (`<= 100`), Cancel support, color-coded 2D grid showing both metric value and `"fragile peak"` vs `"stable plateau"` indicator, plus mandatory trial-count + DSR banner. No `"Auto-apply best cell"` button (decision F8); clicking any cell loads its parameters as an unsaved strategy draft for inspection.

### Memory & performance budget
- Monte Carlo: `10,000` iterations over `500` trades takes < 25 ms in Rust release (< 2 MB temp memory).
- Sweep: shares `MAX_SWEEP_CELLS = 100`; retains only summary metrics per cell (never stores 100 copies of all trade lists).

### Done when
1. Monte Carlo with fixed seed produces bit-for-bit identical percentiles across repeated runs; trade-order reshuffle keeps final profit constant on every iteration (only drawdown changes!).
2. Sweep refuses `> 100` cells with explicit refusal message, supports cancellation mid-sweep, and identifies a synthetic spike cell as fragile while scoring a broad plateau high.
3. DSR unit test matches textbook reference values (higher `trial_count` strictly lowers DSR; DSR `< 0.95` triggers warning).
4. IS/OOS split reports exact zero leakage between IS and OOS passes.

### Reviewer checks
- Can a user run a sweep while another backtest or scan is running? (Must share job registry lock.)
- Does Monte Carlo seed reset deterministically so results are reproducible?
- Does the sweep avoid retaining full `Vec<TradeV1>` for each of the 100 cells?

---

## 12. Phase V9 — Walk-Forward Analysis (WFA) and Multi-Timeframe (MTF) filter (Tier V2-C)

### Files to read first
- `src-tauri-shell/src/backtester/validation.rs` (from V8), `portfolio.rs` (from V7), `intraday.rs` (from B5), `run.rs`, `flags.rs`
- `src-tauri-shell/src/native_scanner/ast/backtester_ext.rs`
- `src/components/BacktesterValidationPanel.tsx`, `BacktesterWindow.tsx`

### Backend (Rust)
- **Walk-Forward Analysis (`validation.rs`):**
  - Mode: `Rolling` or `Anchored`. Inputs: `in_sample_months`, `out_of_sample_months`, `min_windows` (e.g., `>= 3`), optimization objective (`expectancy_pct | profit_factor | sharpe_ratio | calmar_ratio`), and bounded parameter grid (`<= MAX_SWEEP_CELLS = 100` per window; total `windows * cells <= 1_000` guard!).
  - For each window `w`:
    1. Run bounded grid strictly on `IS_w` dates (with prior warm-up only; no bars `> IS_w.end`).
    2. Select best plateau-weighted (or top-objective, clearly labeled) parameter set from `IS_w`.
    3. Run that parameter set strictly on `OOS_w` dates (`IS_w.end + 1 ..= OOS_w.end`), with warm-up bars strictly `<= OOS_w.end`.
  - Stitch all `OOS_w` trades/equity points sequentially into a single **Out-of-Sample Equity Curve**, report per-window table (`IS dates`, `Chosen params`, `IS metric`, `OOS metric`, `Window decay`), overall **Walk-Forward Efficiency (`WFE = OOS annualized / IS annualized`)**, and clear honesty warning if `< 3` windows or low trade counts per window.
- **Multi-Timeframe (MTF) Filter (`EntryFiltersV1::mtf_filter: Option<MtfFilterV1>`):**
  - Supports **Weekly** filter on Daily runs (`tf: 'W'`), and **Daily** filter on Intraday runs (`tf: 'D'`).
  - Aggregates lower-timeframe bars into completed higher-timeframe OHLCV bars in Rust (ISO week / exchange week boundary for Weekly; `trading_day` boundary for Daily on Intraday, respecting B5 corporate-action segmentation so no HTF bar spans a `factor <> 1` action).
  - **Strict causal alignment (decision F9):** For every signal bar `i` inside HTF period `P`, the filter reads **only the last completed HTF bar strictly before `P`** (`P - 1`). Never reads the in-progress current week or current day bar!
  - Expression evaluated with `parse_backtester_expression_request` (e.g., `close > ema(close, 20)` on Weekly bars while entries fire on Daily).
  - Optional future indicator check: refuse unsupported pairs (e.g. `1m` inside `D` or `M` on `5m`) cleanly with clear message.

### Frontend (TypeScript / React)
- **WFA section** in `BacktesterValidationPanel.tsx`: Rolling/Anchored toggle, IS/OOS month lengths, parameter grid selector, Cancel support, per-window results table, WFE badge, and stitched OOS equity curve.
- **MTF filter section** in `BacktesterWindow.tsx` (beside Market Regime Filter): toggle, higher timeframe dropdown (`Weekly` on Daily; `Daily` on Intraday), and formula input with hint `"Evaluated on the last completed higher-timeframe bar (zero partial-bar peeking)."`

### Memory & performance budget
- WFA runs windows sequentially (reusing worker pool inside each window) and discards IS trade lists immediately after picking window params.
- MTF aggregation allocates at most `~1,000` weekly bars per daily symbol (~48 KB).

### Done when
1. MTF anti-lookahead test: mutate Friday's close on a Daily series and prove Monday–Friday daily signals of that **same** week are 100% unchanged (only the **next** week changes!). Same proof for intraday day `d` mutated vs day `d` signals.
2. MTF 12-cut invariance passes on both Daily+Weekly and Intraday+Daily (including a corporate-action split mid-series).
3. WFA test proves `IS_w` never reads bars from `OOS_w`, `OOS_w` never re-optimizes, stitched OOS curve dates are strictly non-overlapping and chronological, and `windows * cells > 1_000` is refused cleanly.
4. WFA reports exact `WFE` and warns when any `IS_w` or `OOS_w` window has `< 30` closed trades.

### Reviewer checks
- Can an in-progress Weekly bar's Friday high/close ever leak into Tuesday's Daily entry? (Must be impossible.)
- Does WFA keep parameter selection deterministic on ties?
- Does WFA total-budget cap (`windows * cells <= 1_000`) prevent accidental multi-hour UI lockups?

---

## 13. Change record and progress table template

One file per execution run or tier: `docs/changes/<date>_IST_BACKTESTER_V2.md`.

| Phase | Tier | State | Commit | Backup | Tests run, with result | Left open |
| --- | --- | --- | --- | --- | --- | --- |
| V1 | V2-A | not started | | | | |
| V2 | V2-A | not started | | | | |
| V3 | V2-B | not started | | | | |
| V4 | V2-B | not started | | | | |
| V5 | V2-B | not started | | | | |
| V6 | V2-B | not started | | | | |
| V7 | V2-C | not started | | | | |
| V8 | V2-C | not started | | | | |
| V9 | V2-C | not started | | | | |

States: `not started`, `in work`, `done`, `done with a gap`. Record below the table: built summary, any updated existing tests and why, measured `size_of::<TradeV1>()` / timings / peak working set, and any decision settled beyond this plan.

---

## 14. Documents to update at the end of each tier

- `HANDOFF.md` — new top entry with resume point, affected paths, backups, checks, portable rebuild status, and remaining tiers.
- `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` — update the Backtester section.
- `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md` — update Backtester engine module list (`export.rs`, `portfolio.rs`, `validation.rs`).
- `FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md` and `FILE_INVENTORY.md` — add new files and capabilities.
- `PROJECT_STATE_EOD_CHARTING_PLATFORM.md`, `README.md`, and `src/components/FAQDialog.tsx` — concise user-facing Backtester V2 notes (curves, cost presets, portfolio mode, validation warnings).
- Status line of this plan (`docs/plans/2026-12-27_IST_BACKTESTER_V2_PLAN.md`).

---

## 15. Application checks (after portable rebuild per tier)

Run strictly against isolated copies of databases and profile (never real `EOD DATABASE`, `Intraday Database Test`, or `Documents\EOD Chart Profile`).

### After Tier V2-A (`V1–V2`)
1. Run an existing saved daily strategy on `NSE:TCS`; verify Running Profit + Underwater Drawdown curves, Monthly Heatmap, Histogram, Exit Breakdown, and Profit Factor / Payoff / Streaks / SQN / Avg MAE/MFE render accurately.
2. Filter Trades to `Losses`, sort by `MAE` ascending, and click a trade row — chart loads/jumps directly to that trade's entry–exit range with highlighted markers.
3. Export CSV and HTML tearsheet to `tmp/`; confirm CSV opens cleanly with exact trade count and HTML renders offline with embedded SVG charts.
4. Save two runs with different stop losses, check both in Saved Runs, open **Compare**, and confirm side-by-side deltas + overlaid curves + mismatch warning when comparing dividend-ON vs dividend-OFF.
5. Open a legacy B6 `schema_version = 1` saved run and confirm zero errors and identical B1–B9 figures.

### After Tier V2-B (`V3–V6`)
6. Hand-check one Trailing Stop (%) trade and one ATR stop trade on `NSE:TCS`; confirm the stop never tightened and triggered on the same bar (F2).
7. Run identical trades under `Flat 0.10%` vs `NSE Equity Delivery` vs `NSE Equity Intraday` + `0.05%` slippage; verify Gross / Charges / Slippage / Net math against manual calculation.
8. Enable Market Regime Filter `NSE:NIFTY` `close > sma(close, 200)` on a watchlist; verify entries during bear dates are blocked while existing exits still fire.
9. Run `5m` intraday Short strategy on `NSE:NIFTY` using `vwap` in a formula; verify parity against chart `VWAP`, verify short exit arrow & P&L math, and confirm daily NSE cash short refuses without explicit checkbox acknowledgement.

### After Tier V2-C (`V7–V9`)
10. Run Portfolio Mode on `NSE` watchlist (`₹10,00,000`, max 5 positions, `PositionScore = roc(close, 60)`, benchmark `NSE:NIFTY`); verify daily equity curve, skipped-signal counts, `CAGR / Max DD % / Sharpe / Sortino / Calmar / Ulcer Index`, and `cash + positions == equity` on sampled dates.
11. Run IS/OOS Split and Monte Carlo (2,000 iterations, fixed seed); re-run Monte Carlo and confirm identical percentiles.
12. Run a `5 x 5` 2D Parameter Stability Heatmap; verify full grid + trial count + Deflated Sharpe banner render, cancel works on a larger grid, and clicking a cell loads parameters without overwriting saved strategies.
13. Run a Weekly MTF filter on Daily `NSE:TCS` and Rolling WFA; confirm zero partial-week peeking and non-overlapping stitched OOS dates.
14. Regression check: run pre-V2 saved strategy `"B2 check SMA50"` on `NSE:DMART` and confirm character-for-character match with build `20261227.110909`.

---

## 16. Risks, guardrails, and undo strategy

| Risk | Guardrail |
| --- | --- |
| Silent lookahead in trailing stop, breakeven, regime, or MTF | Decisions F2, F5, F9 + mandatory 12-cut invariance + Friday-mutation MTF test |
| `TradeV1` memory bloat toward 12 GB host ceiling | Keep optional heavy analytics outside `TradeV1`; measure `size_of::<TradeV1>()` after V1 and V6; 1M cap remains |
| Portfolio matrix exhausting RAM on BSE whole exchange | Reuse B3's hard `600 MB` matrix guard with clear refusal before allocation |
| Curve-fitting illusion from parameter sweeps | Hard cap `MAX_SWEEP_CELLS = 100`, plateau stability score, DSR warning, no auto-apply best peak (F8) |
| Wrong India statutory taxes mistaken for broker truth | Editable rate snapshot stored in request (F4) + explicit contract-note disclaimer |
| Breaking Scanner through shared AST | Keep `allow_backtester_ext = false` for Scanner + reject in `ast/forward.rs` + run full `native_scanner::` suite |
| Breaking legacy saved runs or strategies | Optional serde fields with defaults (F1); read-only inspection on damaged/newer SQLite files |
| WFA / sweep hanging UI | Total cell budget cap (`1,000` across WFA), shared job registry lock, per-bar cancel checks, progress events |

**Undo strategy:** Every phase (`V1`–`V9`) lands as its own commit(s) on a tier branch (`antigravity/backtester-v2-a`, `-b`, `-c`). Each tier is merged into `main` only after automated checks, GitHub Actions CI, portable rebuild, and Section 15 application checks pass. No `.eod` file format and no `market-data.sqlite3` schema changes.
