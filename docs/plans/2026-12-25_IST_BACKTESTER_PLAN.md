# Backtester: design and build plan

- **Date:** 25 December 2026 IST
- **Status:** the owner took decisions D1 to D8 on 25 December 2026 and E1 to E10 on 27 December 2026. Merged on `main`: B1, the engine ([record](../changes/2026-12-25_IST_BACKTESTER_B1_ENGINE.md)), and B2, the window ([record](../changes/2026-12-26_IST_BACKTESTER_B2_WINDOW.md)). Built, rebuilt (`20261227.110909`), and verified (9/9 application checks PASS) on local branch `antigravity/backtester-b3-b9`: B3, B4, B7, B8, B9, B5, and B6 ([record](../changes/2026-12-27_IST_BACKTESTER_B3_TO_B9.md), [app test results](../changes/2026-12-27_IST_BACKTESTER_B3_TO_B9_APP_TEST_RESULTS.md)), awaiting push/PR/merge. B10 (paper trades) remains out of scope until Bar Replay exists.
- **Project root:** `E:\TA Projects\EOD Charting Platform`
- **Code state it was written against:** `main @ abbec568`. Line numbers will drift; file and function names are the reference.
- **Replaces:** the short text of step 4.3 in `docs/plans/2026-12-24_1225_IST_ADVANCED_CHARTING_PLAN_CORRECTED.html`, and answers its open decision 5.

This document is self-contained. An agent that reads only this file and the files it names can do the work. Do not rely on any earlier chat.

---

## 0. Task prompt to paste

```text
Project: E:\TA Projects\EOD Charting Platform (Tauri 2 + React + TypeScript + Rust).
Read first, in this order: AGENTS.md, then docs/plans/2026-12-25_IST_BACKTESTER_PLAN.md.
Do not rely on earlier chat memory. The plan document is the brief.

Task: build phase <B1 | B2 | B3 | ...> of the Backtester plan, and only that phase.

Rules:
- The engine is Rust. TypeScript is the front end only: it builds the request and shows the result.
  No price, indicator, signal, trade or figure is calculated in TypeScript.
- Follow section 3 (rules that may not be broken) and section 12 (project rules) of the plan.
- Read the "Files to read first" of the phase before editing. Do not scan the whole repository.
- Back up every file before editing it: scripts/create-project-backup.ps1 -ShortName <name> -Paths <paths>.
- Do not change anything listed under "Must not change" in the phase or in section 13.
- Rust: rustfmt --edition 2021 --check <changed files> before publishing; Cargo only through
  scripts/Invoke-EOD-SharedCargo.ps1 (-Mode Preview, then -Mode Run), one command at a time.
- Finish with the phase's "Done when" tests passing, and report each command as PASS, FAIL or incomplete.
- Do not build the application, do not commit and do not open a pull request unless the owner says so.
- Stop at the end of the phase and report: files read, findings, files changed, what changed,
  what was left alone, risks, validation, next step.

If two agents work on it: one builds, the other reviews against the phase's "Reviewer checks".
The reviewer reads the code, not the builder's summary.
```

---

## 1. Goal and scope

**Goal.** A Backtester built into the application. It runs a strategy over past bars and reports a list of trades and honest summary figures. A result must be one that a person could really have had: no value from a later bar may influence an earlier decision.

**In scope, in this order:**

| Phase | What | Where the work is |
|---|---|---|
| B1 | Engine: flags, simulator, figures, a run over a list of symbols | Rust |
| B2 | Backtester window, trade list, trades shown on the chart | TypeScript, one Rust menu entry |
| B3 | Watchlists, a whole exchange, baselines and warnings | Rust and TypeScript |
| B4 | Chart and candlestick patterns as an entry source | Rust |
| B5 | Intraday, same-day trades only | Rust |
| B6 | Saved runs with their symbol list | Rust |
| B7 | More indicators and formula functions in the engine | Rust, with parity fixtures |
| B8 | Delisted symbols and series history | Rust, instrument data |
| B9 | Dividend cash | Rust |
| B10 | Paper trades | Needs Bar Replay first |

B1 to B4 are designed here in full. B5 to B10 are outlined; each needs its own short design and its own approval before work starts.

**Out of scope:** placing orders, broker connections, short selling, options, position sizing by risk, portfolio simulation with shared capital, optimisation of parameters, and any outside engine.

---

## 2. Decisions

### 2.1 Taken by the owner on 25 December 2026

1. **Built in.** The Backtester is part of the application. NautilusTrader (`github.com/nautechsystems/nautilus_trader`) is a reference for ideas only and is not a dependency.
2. **One engine, in Rust.** Rust does all calculation, for speed. TypeScript is the front end only. There is no second engine in TypeScript.
3. **Daily runs use the adjusted prices.** The basis is the canonical one of the adjusted store: Split + Bonus + Demerger + Rights, dividends off.
4. **Intraday bars are not adjusted.** This is the application's existing rule.
5. **Symbols come from watchlists.** The same lists serve the Scanner and the Backtester.
6. **Delisted symbols and the series filters are a later phase.** The symbols are kept in the database; using them correctly in history comes later.

Two corrections were merged on the same day so that this work starts from the right place (pull request 382): the chart's Raw switch lasts only until the database is opened again, and the Custom Formula scan reads adjusted prices.

### 2.2 What "one engine in Rust" costs, stated plainly

- **The engine can use only what Rust calculates.** Today that is SMA, EMA, RSI, ATR and a volume average, crossings, the 61 chart patterns and the 44 candlestick patterns. The chart has 118 indicators in TypeScript.
- **Every further indicator is written again in Rust** and proven equal to the chart's value with a parity fixture, before a strategy may use it (phase B7).
- **A strategy that names an indicator the engine does not have is refused**, with the reason, and is not run.
- **The chart still draws its indicators in TypeScript.** That is drawing, not the engine. The parity fixtures are what keep the two equal.

### 2.3 Also decided by the owner on 25 December 2026: D1 to D8

These were recommendations of this plan. The owner accepted all eight as written.

| No. | Question | Decision |
|---|---|---|
| D1 | Formula text | The front end turns the text the user typed into the request, as the Scanner does today (`src/features/scanner/nativeScanAst.ts`). Rust calculates. A Rust text parser is not needed |
| D2 | Dividends | Not included in B1 to B4. Every result says "price return, dividends not included" |
| D3 | Side | Buy side only |
| D4 | Trade size | A fixed amount for each trade, default ₹1,00,000, with no compounding |
| D5 | Costs | One percentage for each side, default 0.10%, editable. This is a starting value, not a statement of real charges |
| D6 | Entry rule | One entry source. Exits: any of an exit source, a stop, a target and a maximum number of bars |
| D7 | Saved runs | Not saved until B6. A run lives in the engine's memory until the next run or the window is closed |
| D8 | History length | At most the latest 5,000 daily bars of a symbol, which is the limit of the existing reader. The result says how many symbols were cut |

### 2.4 Still open

| No. | Question | What is needed |
|---|---|---|
| D9 | First indicators for B7 | The owner names the order in which further indicators are added to the engine. This is needed only when phase B7 starts |

---

## 3. Rules that may not be broken

These hold in every phase. A reviewer checks each of them.

1. **One engine.** Prices, indicators, flags, trades and figures are calculated in Rust only. TypeScript builds the request and shows the answer.
2. **Two layers inside the engine.** The flag layer turns bars into flags for each bar. The simulator turns bars and flags into trades. The simulator uses nothing from indicators, expressions, patterns, the database or Tauri.
3. **A signal on the close of bar N fills at the open of bar N+1.** Never on bar N.
4. **Cutting the history changes no earlier trade.** For every cut point k, a trade that is closed at or before bar k in the full run is identical in a run on bars 0 to k.
5. **A strategy the engine cannot calculate is refused**, with its reason shown. Nothing is replaced by something similar.
6. **A stop counts before a target** when both lie inside one bar.
7. **No fill on a bar without a range** (high equal to low). The order waits, and the result counts it.
8. **Under 30 closed trades no percentage rate is shown.** The count is shown with "too few to judge".
9. **The price basis is stated on every result**, and adjusted and raw prices are never mixed in one calculation.
10. **The simulator is deterministic.** It reads no clock and uses no random number, and the result does not depend on the number of workers.
11. **A run stops and its output is discarded when the active database changes**, as the Scanner does.
12. **Reading only.** The engine opens the database and the price files for reading and writes to neither.

---

## 4. Measured speed

Measured on 25 December 2026 on the owner's PC: Intel Core i7-6700 (4 cores, 8 threads), 12 GB of memory, database on the SSD. No build was running.

### 4.1 Calculation alone

The same work in each language: EMA 20, SMA 50, RSI 14, two crossing rules and the trade simulator of section 6.5, on made-up bars. Both gave the same number of trades. The totals agree to eleven digits; the rest is the order of adding.

| Work | Rust, 1 thread | Rust, 4 threads | JavaScript, the application's data shapes |
|---|---|---|---|
| 2,000 symbols of 5,000 bars | 0.28 s | 0.23 s with making the bars | 1.5 s |
| 28,525 symbols of 5,000 bars (the size of the adjusted store) | 2.8 s | 1.2 s with making the bars | 20.6 s |

For this work Rust is about 5 to 7 times faster than JavaScript written the way the application's code is written.

### 4.2 The application's own TypeScript code

For one symbol of 5,000 bars:

| Step | Time |
|---|---|
| Three indicators (`buildRenderableIndicators`) | 0.5 ms |
| Three indicators and two signal rules (`evaluateSignalRules`) | 0.6 ms |
| One formula (`evaluateLatest`) | 1.0 ms |
| 5,000 daily rows written as JSON text and read back | 8.8 ms |

The last row is the important one. Calculating in TypeScript means every bar must first travel from Rust to the front end. As JSON text that journey costs about 14 times the calculation. The application also has a binary transport; its cost was not measured, because that needs the running application.

### 4.3 Reading the adjusted store

Reading every file once, with no parsing:

| Folder | Files | Size | First read | Read again |
|---|---|---|---|---|
| `eod_adjusted/NSE` | 5,462 | 506 MB | 8.3 s | 1.0 s |
| `eod_adjusted/BSE` | 22,739 | 1,664 MB | 83.9 s | 4.0 s |

The first read is what the disk gives; the second comes from Windows' memory. This was one thread in a script, not the engine's reader.

### 4.4 Already measured in the Scanner

`docs/changes/2026-12-25_IST_SCN_PROGRESS_AND_STEP_TIMES.md`: 2,525 NSE symbols, all 61 chart and gap patterns, 800 bars, adjusted prices: 47 s with 1 worker, 21 s with 2, 11.5 s with 4. Of the work, reading is about 38% and the rules about 62%.

### 4.5 What the numbers say

- For one symbol both languages take about a millisecond. Speed does not separate them there.
- For a whole exchange the calculation is seconds in Rust. The first read of the files takes longer than the calculation.
- An engine in Rust reads the files where it calculates. Nothing travels to the front end except the result.
- Chart patterns are the slow part: the detector runs again for each bar of history. See B4.

---

## 5. What exists today

All of this was read in the code on 25 December 2026. Nothing below is an assumption, except where it says "not checked".

### 5.1 Prices

- **Adjusted store.** `<database>/eod_adjusted/<EXCHANGE>/<SYMBOL>.eod` is a derived copy of `<database>/eod_data/`. The raw files remain the source and are never changed by reading. Code: `src-tauri-shell/src/database/adjusted_eod.rs`. Basis key: `split_bonus_demerger_rights_v1`.
- **The reader the engine uses.** `ReadOnlyDatabaseSource::load_bars(target, as_of_date, window, price_basis, include_dividend_adjustments, include_rights_adjustments) -> Result<Vec<NativeBar>, String>` in `src-tauri-shell/src/native_scanner/database_source.rs`.
  - It returns bars in rising date order, on the raw basis or the canonical adjusted basis, and refuses any other basis.
  - It returns at most 5,000 bars (`MAX_WINDOW_BARS` in `src-tauri-shell/src/database/binary_eod.rs`).
  - Each worker thread has its own read-only connection.
- **Behind it:** `read_adjusted_scan_bars_for_folder` in `src-tauri-shell/src/database/eod_data.rs` reads the adjusted file when it is fresh. When the file is missing, out of date or damaged, it calculates the same prices from the raw file, writes nothing, and reports `calculated: true`.
- **`NativeBar`** (`src-tauri-shell/src/native_scanner/reader.rs`): `date: u32` as YYYYMMDD, `open, high, low, close: f64`, `prev_close: Option<f64>`, `volume, open_interest: f64`.
- **Daily bars built from intraday data** are never adjusted, even when adjusted prices are asked for.
- **Corporate actions** are in the table `corporate_actions`: `symbol, exchange, effective_date, action_type, factor, adjust_volume, note`. There is no column with a dividend's amount in rupees.

### 5.2 Calculation that exists in Rust

- **Expressions.** `src-tauri-shell/src/native_scanner/ast.rs`.
  - `ExprV1`: a number, a price field with a lookback, a binary operation, an indicator, a crossing, a pattern.
  - `BinaryOpV1`: add, subtract, multiply, divide, the six comparisons, **and, or**. There is no "not".
  - `IndicatorNameV1`: `Sma`, `Ema`, `Rsi`, `Atr`, `VolumeSma`.
  - `pub fn evaluate_expression(expression: &ExprV1, bars: &[EvalBar]) -> Result<EvalValue, String>` gives **a value for every bar**: `EvalValue::Numeric(Vec<Option<f64>>)` or `EvalValue::Boolean(Vec<Option<bool>>)`.
  - A lookback is an unsigned number, so an expression cannot read a later bar.
  - A comparison is a **state**: "greater than" is true on every bar on which it holds.
  - A pattern node inside `evaluate_expression` gives an error.
  - Limits: period 400, lookback 2,000, 512 nodes, depth 24.
- **Signal rules.** `OwnRule` in `src-tauri-shell/src/database/intraday_scan_own_signals.rs`, with sides `Constant`, `Ohlc`, `Ema`, `Sma`, `Rsi`.
  - `pub fn hits(&self, bars: &[NativeBar], judged: Range<usize>, price_scale: f64) -> Vec<Hit>` gives the bar of every crossing.
  - It treats "greater than" like "crosses above", exactly as the chart's `evaluateSignalRules` in `src/engine/Signals.ts` does. A signal rule is a **crossing on one bar**.
  - The front end's `ownIntradayRules` in `src/features/scanner/ownSignalRules.ts` turns the user's rules into this form and gives the reason for each rule it refuses.
- **Indicators.** `sma`, `ema`, `rsi` and `atr` in `ast.rs` return a whole series.
  - **`atr` is a plain average of the true range, not Wilder's.** Compare it with the chart's ATR before a strategy may use it.
  - The expression RSI is not rounded; the chart rounds RSI to 2 decimals (`round_chart_rsi` in `src-tauri-shell/src/native_scanner/custom_signals.rs`).
  - MACD exists only as a private function in `bar_alerts.rs`.
- **Patterns.** 105 identifiers: 61 chart and 44 candlestick. `evaluate_pattern_rule` in `src-tauri-shell/src/native_scanner/patterns.rs` judges the last bar of a slice. `scan_full_pattern_history` in `scan.rs` is private, runs the detector again for each bar on a slice of at most 520 bars, and returns runs of matches grouped together. The record kept for a run is its first bar.
- **No formula text parser in Rust.** `ast.rs` reads the expression as JSON. The front end makes that JSON from the user's formula in `src/features/scanner/nativeScanAst.ts`.
- **The formula language** (`src/modules/formulaEngine/customFormulaEngine.ts`) has sma, ema, rsi, highest, lowest, ref, change, crossover, crossunder, abs, min and max, and no "and" or "or". The Rust expression has no node for highest, lowest, change, abs, min or max.

### 5.3 Running a job in Rust

- **Commands:** `start_native_eod_scan`, `cancel_native_eod_scan`, `native_scanner_capabilities` in `src-tauri-shell/src/native_scanner/ipc.rs`, registered in `src-tauri-shell/src/main.rs`.
- **Events:** `scan:progress`, `scan:match`, `scan:complete`, `scan:error` (`job.rs`). Progress is sent at most every 150 ms and matches in batches of 100.
- **Workers:** half of the logical processors, between 1 and 4 (`effective_worker_count` and `MAX_WORKERS` in `scan.rs`). Results are passed on in the order of the list, so they do not depend on the number of workers.
- **Cancel:** one flag for each run, checked between symbols and between bars. Only one native scan runs at a time.
- **Database in use:** `acquire_use()` in `src-tauri-shell/src/database/database_use.rs` holds a shared lock for the length of the run.
- **Front end side:** `src/platform/nativeScannerBridge.ts` and `src/platform/nativeScanContract.ts`.

### 5.4 Proving Rust equal to TypeScript

- Fixtures are JSON files committed in `src/features/scanner/fixtures/`. TypeScript writes them; Rust reads them with `include_str!` in `src-tauri-shell/src/native_scanner/parity.rs`.
- Tolerances in use: 1e-10 for chart patterns, 1e-9 for alerts and candlesticks.
- **Gap:** the numeric expression test compares only "matched or not" for each bar, not the values. A backtest needs the values compared too.

### 5.5 Symbols

- `getWatchlists(): Promise<Watchlist[]>`; each list carries its `items` (`symbol`, `exchange`, `name`).
- `resolveScannerTargets` in `src/features/scanner/scannerRunConfig.ts` keeps only the items of one chosen exchange. The Backtester needs its own resolver that keeps every exchange.
- The Rust universe (`src-tauri-shell/src/native_scanner/universe.rs`) takes explicit targets, or an exchange with a series list and `active_only`, which defaults to true.
- An instrument has `series` with `series_as_of_date`, `is_active` and `lifecycle_status`. It has no first price date, and the series is today's, not a history.

### 5.6 Figures

- **The honest hit rate is not built.** It is only text in section 6g of `docs/plans/2026-12-24_IST_SCANNER_REMAINING_WORK_PLAN.md`.
- `computePatternOutcomeStats` in `src/features/chartPatterns/outcomeStats.ts` shows a win rate from the first resolved case. Do not copy that behaviour.

### 5.7 Window patterns

- **Scanner window as the model.** State in `src/store/uiStore.ts` (`scannerWindowOpen`, `openScannerWindow`), lazy mount in `src/RootApp.tsx`, menu entry in `src/features/app/appMenuModel.ts`, routing in `src/features/app/menuCommandRouter.ts`, palette entry in `src/components/CommandPalette.tsx`, native menu in `src-tauri-shell/src/main.rs`.
- **Marks on the chart.** `buildScannerOverlayDrawings` in `src/components/ChartCanvas.tsx` turns a Scanner result into drawings that are not saved. The drawing kinds `arrowUp` and `arrowDown` exist. No call takes a list of trades.
- **Settings.** `updateAppSettings(change)` in `src/features/app/appSettingsService.ts` is the writer for a window that stays open. `src/features/signals/signalRules.ts` shows how a feature keeps its data in `pluginConfigurations`.
- **Price basis on a chart.** `getLoadedScannerPriceBasis` and `sameScannerPriceBasis` in `src/features/scanner/scannerChartPriceBasis.ts`.

### 5.8 Intraday

- The backend rule for a price change is `price_change_between` in `src-tauri-shell/src/database/intraday_scan.rs`: a corporate action of the exact symbol with a factor other than 1 between two days.
- The trading day of a time comes from `trading_day` in `src-tauri-shell/src/database/intraday_time.rs`.

---

## 6. Design

### 6.1 Where the code goes

**Rust, new module `src-tauri-shell/src/backtester/`**, declared in `src-tauri-shell/src/lib.rs` beside `native_scanner`:

| File | Purpose | May use |
|---|---|---|
| `contract.rs` | The request and answer types, with a version number | serde only |
| `simulator.rs` | Bars and flags to trades. Pure | its own types only |
| `figures.rs` | Trades to summary figures, with the 30-trade rule | its own types only |
| `admission.rs` | Accept or refuse a request, with reasons | `contract.rs`, expression limits |
| `flags.rs` | Flags from signal rules and from expressions | `native_scanner::ast`, `OwnRule` |
| `run.rs` | One symbol: read, flag, simulate, figures | all of the above, `ReadOnlyDatabaseSource` |
| `job.rs`, `ipc.rs` | Commands, events, workers, cancel, the run's memory | `run.rs`, Tauri |

Widen the visibility of an existing item only as far as the Backtester needs, and change nothing else in `native_scanner`.

**TypeScript, front end only:**

| File | Purpose |
|---|---|
| `src/platform/backtesterContract.ts` | The same request and answer types |
| `src/platform/backtesterBridge.ts` | Start, cancel, listen, ask for trades. Modelled on `nativeScannerBridge.ts` |
| `src/features/backtester/strategyRequest.ts` | The user's strategy to a request; shows refusals |
| `src/features/backtester/strategyStore.ts` | Saved strategies in app settings |
| `src/components/BacktesterWindow.tsx` | The window |

### 6.2 The request (sketch)

```rust
pub struct BacktestRequestV1 {
    pub version: u32,                    // 1
    pub run_id: String,
    pub targets: Vec<Target>,            // exchange + symbol, in the order to report
    pub from_date: Option<u32>,          // YYYYMMDD; earlier bars are warm-up only
    pub to_date: Option<u32>,
    pub entry: SignalSourceV1,
    pub exit: Option<SignalSourceV1>,
    pub rules: TradeRulesV1,
}

pub enum SignalSourceV1 {
    SignalRule(OwnRuleInput),            // prices, fixed numbers, EMA, SMA, RSI
    Expression(serde_json::Value),       // a boolean ExprV1, as the Scanner sends it
    Pattern { id: String },              // B4
}

pub struct TradeRulesV1 {
    pub stop_loss_pct: Option<f64>,      // below the entry fill
    pub target_pct: Option<f64>,         // above the entry fill
    pub max_holding_bars: Option<u32>,
    pub cost_pct_per_side: f64,          // 0.10 means 0.10%
    pub trade_amount: f64,               // fixed amount for each trade
}
```

A request **carries everything the run needs**. It must not depend on which indicators happen to be on an open chart, because the result must be repeatable.

### 6.3 Admission: what a request may use

`admit(request)` returns the request in checked form, or every reason for refusing it. A refused request is not run.

Refuse:

1. A version other than 1, an empty target list, or more targets than the limit of the phase.
2. A signal rule with a side the engine does not calculate. The front end's `ownIntradayRules` already gives the reason in plain words; Rust checks again and does not trust the front end.
3. An expression that the existing validator in `ast.rs` refuses, or whose result is a number where a yes or no is needed.
4. An expression that names `Atr`, until its parity with the chart is proven (section 5.2).
5. A pattern source in a phase before B4.
6. A stop or target that is not above zero, a cost below zero, a trade amount that is not above zero.
7. A start date after the end date.

### 6.4 Flags

For each bar the flag layer gives an entry value and an exit value: yes, no, or not known yet (warm-up).

- **Entry is an event:** the bar on which the condition becomes true.
  - Signal rule: the bars that `OwnRule::hits` returns.
  - Expression: the value is true on this bar and was not true on the bar before. "Not known" counts as not true.
  - Pattern (B4): the first bar of a run of matches.
- **Exit is a state:** the bar's value is true. For a signal rule that is the bar of its hit.
- **Joining conditions.** The Rust expression already has "and" and "or". The formula language does not, so a typed formula cannot join conditions yet. The engine is ready for it; the front end gains it in B7.

### 6.5 Simulator

`simulate(bars, flags, rules, first_entry_index) -> SimResult`. One position at a time, buy side. For each bar `i` in order:

**While there is no position**

1. If an entry is waiting from bar `i-1`:
   - If the bar has no range (`high == low`), drop the entry and count `entries_without_range`.
   - Otherwise fill at `open[i]`. This is the entry bar. Continue with "while in a position" on the same bar, from step 4.
2. Otherwise, if `i >= first_entry_index` and the entry value of bar `i` is yes, an entry waits for bar `i+1`. If `i` is the last bar, count `signal_on_last_bar`; there is no trade.

**While in a position**, with `stop = entry_price * (1 - stop_loss_pct/100)` and `target = entry_price * (1 + target_pct/100)`:

1. If the bar has no range, nothing fills. Add 1 to `waited_bars` if an exit is waiting. Otherwise go on with steps 6 and 7, so an exit can still be decided on the close of such a bar and waits for the next open that can fill. (Decided by the owner on 26 December 2026. Before, this step went to the next bar at once, and an exit by a crossing on a locked day was lost.)
2. If an exit is waiting from an earlier bar, fill it at `open[i]` with its reason (`signal` or `time`). The trade is closed.
3. On a bar after the entry bar: if `open[i] <= stop`, exit at `open[i]`, reason `stop-gap`. Otherwise, if `open[i] >= target`, exit at `open[i]`, reason `target-gap`.
4. If `low[i] <= stop`, exit at `stop`, reason `stop`. This comes before the target.
5. Otherwise, if `high[i] >= target`, exit at `target`, reason `target`.
6. Otherwise, if the exit value of bar `i` is yes, an exit waits for the next bar, reason `signal`.
7. Otherwise, if the position has been held `max_holding_bars` bars, counting the entry bar as 1, an exit waits for the next bar, reason `time`.
8. An entry event on a bar in a position is ignored; count `signals_while_in_position`. A new entry can wait from the bar after the one on which the trade closed, never on the same bar.

**At the end:** a position still open becomes a trade with the reason `open-at-end`, valued at the last close for display, with no return. It is not counted in the figures.

**A trade holds:** the signal bar, the entry bar, date and price; the exit signal bar, exit bar, date and price; the reason; the bars held; the return in percent and the profit; the bars an exit waited.

**Return of a closed trade:**

```text
buy  = entry_price * (1 + cost_pct_per_side / 100)
sell = exit_price  * (1 - cost_pct_per_side / 100)
return_pct = (sell / buy - 1) * 100
profit     = trade_amount * return_pct / 100
```

**Why a bar without a range blocks every fill.** A share locked at its price band cannot be bought or sold, and a bar with one single price is the sign of it. Do not use zero volume for this: index bars may carry no volume.

**Why a fixed amount and a percentage cost.** Both stay correct on adjusted prices. A number of shares and a cost in rupees for each share do not, for dates before a split or bonus.

### 6.6 Prices for a run

- **Flags and simulation:** the canonical adjusted basis, through `load_bars`.
- **Shown beside each trade:** the raw open of the entry date and the raw price of the exit date, from a second `load_bars` on the raw basis, only for symbols that have trades. If the raw bar of that date is missing, the field is empty. Raw prices take no part in any calculation.
- **Count and report** the symbols whose adjusted prices were calculated because the file was not fresh, the symbols on built bars (not adjusted), the symbols with no bars, and the symbols cut at 5,000 bars.
- **Refuse a symbol** with a bar where high is below low or a price is not a finite number, and name the date.
- **Warm-up.** The whole window is read so that indicators can warm up. `first_entry_index` is the first bar on or after the start date.
- **Dividends.** Mark a trade whose holding period contains a dividend's `effective_date` in `corporate_actions`: "a dividend was paid during this trade and is not in the return".

### 6.7 Figures

`figures.rs` takes the trades of a symbol, and of the whole run.

- **Always shown:** closed trades, trades open at the end, wins and losses as counts, entries not filled, exits that waited, signals ignored while in a position, total profit on the fixed amount, average bars held, share of bars in a position.
- **Under 30 closed trades:** the counts above and the words "too few to judge". No win rate, no average return, no expectancy.
- **From 30 closed trades:** win rate with its 95% range, average win and loss in percent, expectancy for each trade in percent, largest fall of the running profit.
- **Range of the win rate:** the Wilson score interval with z = 1.96. The check value is 18 wins of 30: 60%, range 42% to 75%.
- **Beside it, always:** buy and hold of the same symbol from the first possible entry bar to the last bar, after the same costs.
- **Label on every result:** "Adjusted prices (Split + Bonus + Demerger + Rights). Price return, dividends not included."

### 6.8 The job

Model it on the native Scanner's job.

- **Commands:** `start_backtest`, `cancel_backtest`, `backtest_capabilities`, `page_backtest_trades`.
- **Events:** `backtest:progress`, `backtest:symbol` (one symbol's figures and counts), `backtest:complete` (the run's figures), `backtest:error`. Use the Scanner's pacing: progress at most every 150 ms.
- **Workers:** the Scanner's rule, half of the logical processors, between 1 and 4. Symbols are reported in the order of the list.
- **One job at a time.** A backtest does not start while a native scan runs, and the other way round. The message says which one is running.
- **Cancel:** one flag for each run, checked between symbols and between bars. A cancelled run reports what was finished as cancelled, not as a result.
- **Database:** hold the permit of `acquire_use()` for the length of the run. Stop and discard when the active database changes.
- **The trades stay in Rust.** The engine keeps the last run in memory. The front end asks for the trades of one symbol, or for a page of all trades, with `page_backtest_trades`. Trades are not pushed to the front end in bulk.
- **Limit on kept trades.** Figures are always complete. When a run has more trades than the limit (start with 1,000,000), the list is cut and the result says so.

### 6.9 Window (B2)

Model it on `src/components/ScannerWindow.tsx`, much smaller.

- **Sections:** Strategy, Run, Results.
- **Strategy:** name; entry source (one of the user's signal rules, or a formula with its named condition); exit source or none; stop, target, maximum bars; cost; trade amount. Refusals are shown in plain words next to the field.
- **Run:** symbol of the active chart (B2), watchlists or an exchange (B3); start and end date.
- **Results:** the label, the figures of 6.7, the table of symbols, the trade list (entry date, entry price adjusted and raw, exit date, exit price adjusted and raw, reason, bars, return, profit), and "Show on chart".
- **Show on chart.** A new overlay in `uiStore` holds the trades of one symbol. `ChartCanvas.tsx` turns them into `arrowUp` and `arrowDown` drawings that are not saved, the way `buildScannerOverlayDrawings` does. Draw only when the chart's loaded basis equals the canonical adjusted basis; otherwise say why nothing is drawn.
- **Saved strategies.** `strategyStore.ts` keeps `{ version: 1, strategies }` under `pluginConfigurations['eod.backtester']`, written through `updateAppSettings`.
- **Opening the window.** State and actions in `uiStore.ts`, lazy mount in `RootApp.tsx`, entries in `appMenuModel.ts`, `menuCommandRouter.ts`, `CommandPalette.tsx` and the native menu in `main.rs`.
- **The front end calculates nothing.** It formats numbers and dates for display, and that is all.

---

## 7. Phase B1: the engine

**Files to read first**

1. `src-tauri-shell/src/native_scanner/ast.rs`: the types `ExprV1`, `BinaryOpV1`, `EvalBar`, `EvalValue` and the function `evaluate_expression`
2. `src-tauri-shell/src/database/intraday_scan_own_signals.rs`: `OwnRule`, `Side`, `hits`
3. `src-tauri-shell/src/native_scanner/database_source.rs`: `ReadOnlyDatabaseSource` and `load_bars`
4. `src-tauri-shell/src/native_scanner/job.rs` and `ipc.rs`
5. `src-tauri-shell/src/native_scanner/parity.rs`, the first 200 lines

**Steps**

1. `contract.rs`, `simulator.rs`, `figures.rs`, with their tests. No database and no Tauri yet.
2. `admission.rs`, `flags.rs`.
3. `run.rs` for one symbol, on a test database made by the existing test helpers.
4. `job.rs`, `ipc.rs`; register the commands in `main.rs`.
5. A parity fixture, written by TypeScript, that holds bars, a signal rule and the bars on which `evaluateSignalRules` fires. Rust must give the same bars.

**Done when**

1. **Hand-checked trades.** At least six small fixtures of made-up bars, each with a trade list worked out by hand in the test file, match exactly. They cover: a plain entry and signal exit; a stop; a target; stop and target in one bar; a gap through the stop; a bar without a range on entry and on exit; a signal on the last bar; a position open at the end; the maximum number of bars.
2. **Cutting the history.** For made-up bars of at least 400 bars and at least 12 cut points, every trade closed at or before the cut is identical in the cut run and the full run. This runs for a signal-rule strategy and for an expression strategy.
3. **Flags do not change.** For the same cuts, the flags up to the cut are identical.
4. **Refusals.** A request with each refused thing of 6.3 is refused with its reason, and a request without them is accepted.
5. **Parity.** The fixture of step 5 passes: the engine's entry bars equal the chart's signal bars.
6. **Figures.** 29 closed trades show no rate; 30 show one. 18 wins of 30 give 60% with the range 42% to 75%.
7. **Workers.** The same request gives the same answer with 1, 2 and 4 workers.
8. **Reading only.** A test shows that a run leaves the database file and the price files unchanged.
9. `rustfmt --edition 2021 --check` passes on every changed Rust file; the focused tests `backtester::` pass through `scripts/Invoke-EOD-SharedCargo.ps1`; the existing `native_scanner::` tests still pass.

**Reviewer checks**

- Does `simulator.rs` use anything outside its own types?
- Can any fill happen on the signal's own bar?
- Is anything calculated on a basis other than the one the request states?
- Is the RSI a strategy sees the same number the chart shows, including rounding? If not, is that written on the result or fixed?
- Does anything in `native_scanner` behave differently after the change?

**Must not change:** the Scanner's results, the behaviour of `evaluate_expression` and of `OwnRule::hits`, the readers, and the worker rule.

## 8. Phase B2: window and chart marks

**Files to read first:** `src/platform/nativeScannerBridge.ts`, `src/store/uiStore.ts` (the Scanner fields and `ScannerChartOverlay`), `src/RootApp.tsx` (the Scanner mount), `src/features/scanner/ownSignalRules.ts`, and in `src/components/ChartCanvas.tsx` only the function `buildScannerOverlayDrawings` and its two call sites.

**Done when**

1. The window opens from the application menu, the native menu and the command palette, and closes.
2. A strategy can be made, saved, loaded and deleted, and survives a restart of the application (test on the store functions).
3. A refused strategy shows its reasons and cannot be run.
4. A run on the active chart's symbol shows the label, the figures and the trade list.
5. "Show on chart" draws one arrow for each entry and exit on the right bars, draws nothing on a chart in Raw mode and says why, and saves no drawing in the workspace.
6. Changing the database during a run discards the run.
7. A search of `src/features/backtester` and `BacktesterWindow.tsx` finds no indicator, signal or trade calculation.
8. Renderer typecheck passes; the new tests and the tests of `src/features/charts`, `src/features/workspace` and `src/store` pass. Rustfmt passes on `main.rs`.

**Reviewer checks:** no desktop call outside `src/platform`; no drawing reaches the saved workspace; the price-basis check cannot be skipped; nothing is calculated in TypeScript.

**Must not change:** the accepted Fibonacci geometry, the Scanner overlay, the saved workspace format, and `ChartCanvas.tsx` beyond the new overlay input.

## 9. Phase B3: watchlists, a whole exchange, baselines

**Files to read first:** `src-tauri-shell/src/native_scanner/universe.rs`, `src-tauri-shell/src/native_scanner/scan.rs` (the worker and progress parts), `src/features/scanner/scannerRunConfig.ts` (`resolveScannerTargets`), `src/features/scanner/scanDatabaseGuard.ts`.

**Design points**

- **Watchlists.** A front-end resolver takes the chosen lists, keeps every exchange and removes duplicates by `exchange:symbol`. It sends explicit targets.
- **A whole exchange.** The request names an exchange, a series list and whether inactive symbols are included. The engine lists the symbols with the existing universe code.
- **Each symbol is simulated on its own.** There is no shared capital and no limit on positions open at once. The result says so: "a study of trades, not of a portfolio".
- **Baselines, both shown:**
  1. Buy and hold of every symbol of the run over the test period, as an average.
  2. For each trade, the average return of all symbols of the run between the same two dates.
- **Memory.** For baseline 2 keep one array of closes for each symbol, not bars. Say in the design how much memory a whole exchange needs before building it; the owner's PC has 12 GB.
- **Warnings on the result:**
  - For a watchlist: "This list was chosen today. A list of today's good shares tests better on the past than it would have traded."
  - For an exchange with `active_only`: "Shares that stopped trading are left out. That makes results look better than they were."
  - The series filter uses today's series for all past years.
- **Optional filter, off by default:** smallest average turnover (close times volume over 20 bars) on the entry signal bar.

**Done when**

1. A list with NSE and BSE symbols keeps all of them.
2. A run over a list gives the same trades for a symbol as a single run of that symbol.
3. Cancelling stops the run and shows what was finished as cancelled.
4. Both baselines are shown, with a test on made-up bars for each.
5. The warnings are shown in the cases above.
6. The 30-trade rule holds for each symbol and for the whole run.
7. A timing on a marked, disposable copy of the database is recorded in the change document, in the way of `scan_worker_timing_on_marked_copy`.
8. Rustfmt, the focused Rust tests, the renderer typecheck and the new renderer tests pass.

**Reviewer checks:** nothing claims to be a portfolio result; the trade list limit is stated when it is reached; memory does not grow with the number of trades beyond the limit.

## 10. Phase B4: patterns as an entry source

**Files to read first:** `src-tauri-shell/src/native_scanner/patterns.rs`, in `scan.rs` the function `scan_full_pattern_history`, `src-tauri-shell/src/native_scanner/candlestick_patterns.rs` (`CandleProps`, `detect_at`).

**Design points**

- The entry bar is the first bar of a run of matches. Bullish results only.
- Never use the pattern's start and end dates as entry bars; they say where it is drawn.
- Candlestick patterns can be judged at any bar with `detect_at`, which is cheap.
- Chart patterns run the detector again for each bar on up to 520 bars. This is the slow part: the Scanner needed 11.5 s with 4 workers for 2,525 symbols on **one** bar. Measure one symbol's full history first, and decide the limits of a pattern run from that number.
- A pattern's own stop and target are a later choice. B4 uses the strategy's percentages.

**Done when:** the entry bars of a pattern strategy do not change when the history is cut, on at least 12 cuts; no entry uses a pattern's start or end date; the time for one symbol and for 100 symbols is recorded.

---

## 11. Later phases, in outline

Each needs its own short design and approval.

**B5 Intraday, same-day trades.**
- The engine reads the stored 1-minute bars and groups them, as the intraday scan does.
- A signal fills at the next bar's open only inside the same trading day. No entry on the last bar of a day. Every position exits at the open of the day's last bar.
- **Price changes.** Use the same query as `price_change_between`. Cut the bars into parts at each date on which a corporate action with a factor other than 1 took effect, and run each part by itself, warm-up included. Prices from before a change are never compared with prices after it.
- A daily condition may be used only as a yes or no state for the day. A daily adjusted price is never compared with an intraday price.

**B6 Saved runs.** A table or a separate file, holding the request, the exact symbol list, the figures and the trades. Not a database `settings` key: that holds one text value.

**B7 More of the chart's calculation in the engine.** One indicator at a time, in the order the owner gives (decision D9).
- Each comes with a fixture written by TypeScript that holds the **values** for every bar, and a Rust test that compares them. The existing numeric test compares only matched or not.
- State the rounding of each indicator, as the chart shows it.
- An indicator that changes past values (`ICHIMOKU` lagging line, `ZIGZAG`, `FRACTALS`, `AUTO_KEY_LEVELS`, `AUTO_TREND` in `src/indicators/__tests__/prefixStability.test.ts`) is not added, or is added with a delay that is written down.
- Formula functions the expression lacks: highest, lowest, change, abs, min, max, and "and" and "or" in the formula text.

**B8 Delisted symbols and series.**
- A first and last price date for each instrument, so that "was it trading on that day" can be asked.
- A position in a symbol that stops trading closes at its last bar and is marked.
- A series history, because the stored series is today's.
- A check that a renamed company is not counted under both names.

**B9 Dividend cash.** `corporate_actions` stores a factor, not an amount in rupees. Decide where the amount comes from, then credit a holder on the ex-date.

**B10 Paper trades.** After Bar Replay (step 2.3 of the advanced charting plan).

**Not yet placed in the order: full history.** Reading more than 5,000 daily bars of a symbol, by pages.

---

## 12. Project rules for whoever builds this

These come from `AGENTS.md` in the project root, which is the authority. Read it first.

- **Approval.** No file is created, changed, moved or deleted without the owner's approval for that work. Approval of a phase covers that phase only. Report anything else and wait.
- **Backup.** Before editing, back up the files in scope with `scripts/create-project-backup.ps1 -ShortName <name> -Paths <paths>`. Never edit a backup.
- **Small changes.** Patch only what the phase names. Keep working behaviour.
- **Platform boundary.** Calls from the renderer to the desktop stay behind `src/platform/*`.
- **Rust formatting.** `rustfmt --edition 2021 --check <changed files>` with a real toolchain before the source is published. A file formatted by eye has not passed.
- **Cargo.** Only through `scripts/Invoke-EOD-SharedCargo.ps1`, `-Mode Preview` first, then `-Mode Run`. One Cargo command at a time. No separate target folder.
- **Rust tests.** The smallest focused test first. Say the exact command and why before a long run. The whole Rust suite has not always fitted into this PC's memory; GitHub runs it.
- **Renderer checks.** `npm run typecheck:renderer`; focused tests with `npx vitest run <files or folders>`; `scripts/validate-change.ps1 -Profile renderer`, `-Profile tauri` or `-Profile docs`. Report each as PASS, FAIL or incomplete.
- **Tests** sit beside the code: Rust tests in the module, renderer tests in `__tests__` as `*.test.ts` or `*.test.tsx`.
- **Scratch and timings.** A test database or a timing copy goes under `tmp/`, never into the source tree.
- **Documents.** After a phase: an entry at the top of `HANDOFF.md` (resume point, affected paths, backup, checks, what remains); the phase in `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`; the current design in `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md`; and `FILE_INVENTORY.md` and `FEATURE_STATUS_MATRIX_EOD_CHARTING_PLATFORM.md` where they are affected.
- **Builds.** The owner builds the portable application. Do not build a release. Say when a rebuild is needed to use a change.
- **Git.** Work on a new branch from the latest `main`. Commit and open a pull request only when the owner says so. Never merge without the owner's word.
- **Known state of the docs check:** `validate-change.ps1 -Profile docs` fails on one older reference in `HANDOFF.md` to a file under `tmp/`, which git does not track. That failure is not caused by this work.

## 13. Must not change, in any phase

- The raw files in `eod_data/` and the rule that they are the source.
- The basis of the adjusted store, and the exclusion of dividends from it.
- The Corporate Actions workflow and its approval step.
- The Scanner's results, its price basis, its universe rules and its worker rule.
- The series handling: no whitelist that drops equity series.
- The Bhavcopy writing paths and their durability rules.
- The accepted Fibonacci geometry.
- No order placing, and no call to an AI service.

## 14. Risks

| Risk | What guards against it |
|---|---|
| A value from a later bar reaches a decision | Rules 3 and 4 of section 3, unsigned lookbacks, the cut tests |
| The engine's number differs from the chart's | Parity fixtures with values; rounding stated for each indicator |
| Few indicators at the start | Refusal with the reason; B7 adds them in the owner's order |
| A strategy on today's watchlist looks better than it was | The warning and the baselines in B3 |
| Fills that could not have happened | The rule for a bar without a range; the turnover filter |
| A result read as a portfolio result | The words "a study of trades, not of a portfolio" |
| Dividends missing from long trades | The label, the mark on a trade, B9 |
| Built daily bars are not adjusted | The mark on the symbol and the count on the result |
| History cut at 5,000 bars | The count on the result; the full-history item in section 11 |
| Memory on a 12 GB PC | Trades stay in Rust with a limit; closes as arrays; a memory figure before B3 |
| Rust compile time and memory | Focused tests through the shared Cargo wrapper |
| Delisted symbols missing | Stated on the result until B8 |

## 15. What was borrowed from NautilusTrader

Ideas only, no code:

- A bar becomes visible only when it has closed.
- The order in which a bar's prices are reached is written down, because a bar does not say whether its high or its low came first.
- Costs and fills are separate from the loop over bars.

Its own bar rules differ from this plan: it has no fill at the next bar's open, and its default path reaches the high before the low.
