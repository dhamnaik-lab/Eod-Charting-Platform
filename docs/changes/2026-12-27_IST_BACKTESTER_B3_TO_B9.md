# Backtester: remaining phases B3 to B9 — 27 December 2026 IST

Branch: `antigravity/backtester-b3-b9` (from `origin/main @ 231b44f9`).
Plan: [2026-12-27_IST_BACKTESTER_REMAINING_PHASES_PLAN.md](../plans/2026-12-27_IST_BACKTESTER_REMAINING_PHASES_PLAN.md) and [2026-12-25_IST_BACKTESTER_PLAN.md](../plans/2026-12-25_IST_BACKTESTER_PLAN.md).

## Progress

| Phase | State | Commit | Backup | Tests run, with result | Left open |
| --- | --- | --- | --- | --- | --- |
| B3 | done | `5f3cad1e` | `pre_opencode_changes_20261227_034049_backtester_b3_lists_baselines` | Rust `backtester::` 79 passed (1 ignored); NSE timing benchmark PASS (54.8s, 210.8 MiB peak WS); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest backtester/window/bridge 137/137 PASS | None |
| B4 | done | `c75e96f5` | `pre_opencode_changes_20261227_035948_backtester_b4_patterns`, `pre_opencode_changes_20261227_040004_backtester_b4_parity` | Rust `backtester::` 81 passed (2 ignored); B4 timing benchmark PASS (1 sym 3.34s, 100 sym 52.16s); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest 143/143 PASS | None |
| B7 | done | `febb0fc8` | `pre_opencode_changes_20261227_041141_backtester_b7_formulas_indicators` | Rust `backtester::` 82 passed (2 ignored); Rust `native_scanner::` 179 passed (1 ignored); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest backtester/window/bridge/parity 151/151 PASS; Vitest `src/features/scanner` 443/443 PASS | None |
| B8 | done | `561d7555` | `pre_opencode_changes_20261227_043041_backtester_b8_stopped_history` | Rust `backtester::` 85 passed (2 ignored); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest backtester/window/bridge 148/148 PASS | None |
| B9 | done | `424183dd` | `pre_opencode_changes_20261227_044755_backtester_b9_dividends` | Rust `backtester::` 88 passed (2 ignored); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest backtester/window/bridge 148/148 PASS | None |
| B5 | done | `953e500d` | `pre_opencode_changes_20261227_050136_backtester_b5_intraday` | Rust `backtester::` 92 passed (2 ignored); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest backtester/window/bridge 150/150 PASS | None |
| B6 | done | `77f00011` | `pre_opencode_changes_20261227_052305_backtester_b6_saved_runs`, `pre_opencode_changes_20261227_053518_backtester_b6_job_test` | Rust `backtester::` 97 passed (2 ignored); `rustfmt --check` PASS; `typecheck:renderer` PASS; Vitest backtester/window/bridge 163/163 PASS | None |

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

## Phase B4 — Patterns as an entry source

- **Built:**
  - `admission.rs`, `ipc.rs`, `contract.rs`: admitted `SignalSourceV1::Pattern { id }` as an entry source for `NATIVE_PATTERN_IDS`, refused patterns as exits (E4), refused non-bullish candlesticks and unknown ids, enforced `MAX_CHART_PATTERN_TARGETS = 1_500` on chart/gap patterns (both explicit targets and exchange universes) while leaving candlestick patterns uncapped beyond the general limit, and updated `BacktestCapabilitiesV1`.
  - `flags.rs`, `run.rs`: added `FlagContext` (`exchange`, `symbol`, `first_entry_index`, `cancel`), evaluated candlestick patterns with one `CandleProps::compute` + per-bar `detect_at` and chart/gap patterns with `evaluate_pattern_rule` on up to `PATTERN_MAX_WINDOW_BARS` (520) bars up to each bar, starting at `first_entry_index.saturating_sub(1)`, checking cancellation on every bar, counting bullish results only, and using the first bar of each match run via `becomes_true`.
  - Frontend: `src/features/backtester/patternCatalog.ts` (bullish-capable patterns from `NATIVE_SUPPORTED_PATTERN_IDS` with Scanner display names, excluding bearish/neutral-only patterns), updated `backtesterContract.ts`, `strategyRequest.ts`, `strategyStore.ts`, and `BacktesterWindow.tsx` (searchable Pattern entry source).
- **Tests changed to match B4 behaviour:**
  - `src-tauri-shell/src/backtester/tests/admission.rs`: updated `atr_and_patterns_are_not_supported_yet` (renamed `atr_and_disallowed_patterns_are_refused`) and `every_reason_is_given_and_not_only_the_first` because bullish patterns are now admitted as entries while bearish/neutral candlesticks, unknown ids, patterns as exits, and patterns inside expressions remain refused.
  - `src-tauri-shell/src/backtester/tests/parity.rs` and `tests/run.rs`: passed `FlagContext` to `flags_for`.
  - `src/features/backtester/__tests__/strategyStore.test.ts`: replaced `{ kind: 'pattern', id: 'z' }` in the unknown-kind `damaged` fixture with `{ kind: 'script', text: 'buy()' }` because pattern entries are now valid stored strategies.
- **Measured numbers (marked disposable copy `tmp/fixtures/backtester-timing`, debug test build, 4 workers, `chart_double_bottom`):**
  - 1 symbol (`RELIANCE`, 5,000 bars): **3,341 ms** (3.34 s), 27 trades.
  - 100 symbols (NSE EQ spread, 100 tested): **52,160 ms** (52.16 s; 0.522 s/symbol), 1,872 trades.
  - **Derived limit:** `MAX_CHART_PATTERN_TARGETS = 1_500` (~13.0 min at measured EQ average, ~20.9 min even if all 1,500 symbols had 5,000 bars at `RELIANCE`'s rate, safely under 30 minutes).
- **Self-review checks:** Entry bars never read `pattern_start_date`/`pattern_end_date`; `native_scanner/scan.rs` was not modified at all.

## Phase B7 — Formulas and indicators

- **Built:**
  - `src-tauri-shell/src/native_scanner/ast/backtester_ext.rs`: chart-matching evaluators for `abs`, `ref(x, n)` (`n >= 1`), `change(x, n)` (`n >= 1`), `highest`/`lowest`/`highest_high`/`lowest_low`, pointwise `min`/`max`, and chart indicators `atr` (Wilder ATR skipping bar 0), `macd` / `macdsignal` / `macdhist`, `bollupper` / `bollmid` / `bolllower` (population stddev), `adx` / `plusdi` / `minusdi` (Wilder smoothing, all three emitting from `2 * period - 1`), `supertrend` / `supertrenddir`, and `stochk` / `stochd` (50 when `highN == lowN`).
  - `src-tauri-shell/src/native_scanner/ast.rs` & `ast/forward.rs`: gated all new AST nodes behind `allow_backtester_ext` (`false` for Scanner, `true` only via `parse_backtester_expression_request`), rejected them in `ast/forward.rs`, and verified `parse_native_scan_request` still refuses every new node.
  - `src-tauri-shell/src/backtester/admission.rs`: switched expression parsing to `parse_backtester_expression_request`, kept Scanner's plain `IndicatorNameV1::Atr` refused, and walked new nodes in `names_indicator` so RSI notes and ATR checks apply inside nested formulas.
  - Frontend: `src/platform/nativeScanContract.ts`, `src/features/scanner/nativeScanAst.ts` (`allowBacktesterExt?: boolean`, default `false`), `src/features/backtester/strategyFormula.ts` (enabled `and`/`or`, refused lookahead indicators `ICHIMOKU`/`ZIGZAG`/`FRACTALS`/`AUTO_KEY_LEVELS`/`AUTO_TREND`, listed supported functions on unknown-function errors, exported `BACKTEST_FORMULA_HINT`), and `src/components/BacktesterWindow.tsx` (formula hint display).
  - Parity tests: `src/features/scanner/__tests__/backtesterIndicatorParity.test.ts` + `src/features/scanner/fixtures/backtesterIndicatorParityFixtures.v1.json` verified bar-by-bar by `b7_indicators_and_formulas_match_chart_bar_by_bar_and_across_cuts` in `src-tauri-shell/src/backtester/tests/parity.rs` (420 normal bars + 100 equal-H/L bars, 2 parameter sets each, `1e-9` relative tolerance, exact first known bar, 12-cut invariance, plus `BUY = close > sma(close, 50) and rsi(close, 14) < 40`).
- **Indicator rounding audit (`src/indicators/taLibIndicators.ts` & `technicalindicators@3.1.0`):**
  - None of the six B7 indicators (`ATR`, `MACD`, `BOLL`, `ADX`/`+DI`/`-DI`, `Supertrend`, `Stoch %K`/`%D`) round their outputs in the chart code (unlike chart `RSI`, which rounds to 2 decimals); all keep full IEEE-754 `f64` values, matching Rust directly with no extra rounding notes needed.
- **Tests changed to match B7 behaviour:**
  - `src-tauri-shell/src/backtester/tests/admission.rs`: kept Scanner's `IndicatorNameV1::Atr` refusal while verifying `ChartIndicator` B7 nodes are admitted via `parse_backtester_expression_request`.
  - `src/features/backtester/__tests__/strategyRequest.test.ts`: updated formula tests because `and`/`or` and B7 functions/indicators are now accepted in backtest formulas while lookahead indicators and unknown functions remain refused.
- **Self-review checks:** Every new indicator and function is compared numerically bar-by-bar (not only boolean match); no lookahead function or zero/negative offset can pass; Scanner language and all 179 Rust + 443 TypeScript Scanner tests are unchanged.

## Phase B8 — Symbols that stopped trading, and full history

- **Built:**
  - `src-tauri-shell/src/database/eod_data/backtest_facts.rs` & `database.rs`: added `read_exchange_last_trade_date` (`MAX(last_trade_date)` from `adjusted_eod_sync_state` capped at `to_date`) and `resolve_backtest_universe_with_inactive` (Backtester's own query leaving `universe.rs` untouched: excludes `lifecycle_status = 'OLD_SYMBOL'`, resolves canonical `current_symbol` via `resolve_instrument_context` so renamed companies count once, and counts inactive symbols skipped when `series_in` is chosen because they have no stored series).
  - `src-tauri-shell/src/backtester/run.rs`, `contract.rs`, `admission.rs`, `job.rs`, `ipc.rs`: added `BacktestUniverseV1::include_inactive` (default off), `ExitReasonV1::StoppedTrading` (`stopped-trading`), `read_full_history` paging in `MAX_WINDOW_BARS` (5,000) slices up to `MAX_FULL_HISTORY_BARS = 20_000` with exact shared overlap-bar verification for both adjusted and raw prices (leaving `MAX_WINDOW_BARS`, existing readers, and `simulator.rs` untouched), 90-calendar-day stopped-trading detection capped at `to_date`, `stopped_trading_trades` / `stopped_trading_profit` / `total_profit_if_stopped_worthless` on `BacktestCompleteEventV1`, and `inactive_without_series_skipped`.
  - Frontend: updated `backtesterContract.ts`, `runScope.ts` (`EXCHANGE_STOPPED_INCLUDED_WARNING`), `strategyRequest.ts`, `formatBacktest.ts`, `BacktesterWindow.tsx` ("Include stopped shares" checkbox on exchange scope), and `BacktesterResults.tsx` (20,000-bar cut copy, stopped-trading summary + worthless-shares profit + warning, inactive-without-series count).
- **Tests changed to match B8 behaviour:**
  - `src-tauri-shell/src/backtester/tests/run.rs`: updated `a_symbol_with_more_than_5000_bars_is_marked_as_cut` -> `a_symbol_with_more_than_20000_bars_is_marked_as_cut` because B8 raises the per-symbol history limit from 5,000 to 20,000 bars.
  - `src-tauri-shell/src/backtester/tests/job.rs` & `tests/database.rs`: updated `resolve_universe_targets` callers for the added `skipped` count and added `stoppedTrading` / B8 complete-event field assertions.
  - `src/components/__tests__/BacktesterWindow.test.tsx`: updated expected cut copy from 5,000 to 20,000 bars and updated mock fixtures for B8 fields.
- **Self-review checks:** Stopped symbols are recognized strictly from dates up to `to_date`; renamed companies (`OLD_SYMBOL` or inactive predecessor) resolve to one current symbol with combined history; `simulator.rs` and `universe.rs` were not modified.

## Phase B9 — Dividends in the return

- **Built:**
  - `src-tauri-shell/src/database/eod_data/backtest_facts.rs` & `database.rs`: added `DividendFact { date, cash_amount }`, summing valid positive cash amounts for multiple dividends on the same effective date while preserving missing/invalid entries so they are counted as unpriced rather than silently dropped.
  - `src-tauri-shell/src/backtester/contract.rs`, `admission.rs`, `run.rs`, `job.rs`: added `TradeRulesV1::include_dividends` (default off, E7), `ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL`, `TradeV1::dividend_cash`, `SymbolResultV1::dividends_unpriced`, `BacktestCompleteEventV1::dividends_unpriced` & `price_only_average_return_pct`. Calculated `adjusted_cash = cash_amount * adjusted_close(before) / raw_close(before)` after the simulator and before the tally for closed trades (`entry_date < effective_date <= exit_date`) and `buy_and_hold`, excluding built bars, counting missing raw bars or amounts without adding them, and leaving `simulator.rs` and the canonical adjusted store untouched.
  - Frontend: updated `backtesterContract.ts`, `strategyRequest.ts`, `strategyStore.ts` (defaults missing `includeDividends` on older saved strategies to `false`), `BacktesterWindow.tsx` ("Include dividends as cash (before tax)" checkbox), and `BacktesterResults.tsx` (shows price-only strategy average beside Baseline 2 when dividends are on, unpriced dividend count, and per-trade included dividend cash note).
- **Tests changed to match B9 behaviour:**
  - `src-tauri-shell/src/backtester/tests/job.rs`: updated `the_answers_are_written_as_the_window_reads_them` with `dividendsUnpriced` and `dividendCash` contract fields.
  - `src/components/__tests__/BacktesterWindow.test.tsx`: updated mock trade/symbol/complete fixtures with `dividendCash` and `dividendsUnpriced`.
  - `src/features/backtester/__tests__/strategyStore.test.ts`: extended pattern reload test to verify `includeDividends` persistence and legacy strategy backward compatibility.
- **Self-review checks:** Dividends are never double-counted (adjusted store keeps `CANONICAL_INCLUDE_DIVIDENDS = false` and bytes unchanged); raw and adjusted prices meet only in `cash_amount * adjusted_close(before) / raw_close(before)`.

## Phase B5 — Intraday, same-day trades

- **Built:**
  - `src-tauri-shell/src/backtester/intraday.rs`: second source `DatabaseIntradayBacktestSource` beside `DatabaseBacktestSource` reading stored intraday bars in pages of at most 4,096 via `next_before` up to `MAX_INTRADAY_BARS = 200_000` (reporting `cut`), scaling integer prices as in `History::new`, setting `NativeBar.date` to the market-clock `trading_day`, refusing symbols with `bar_months_not_current > 0` using Scanner's Rebuild bars wording, splitting bars into independent segments at every `corporate_actions` date with `factor <> 1`, and simulating each trading day in isolation through the untouched `simulator::simulate_unless` using the `square_off_minute` clock (dropping signals on/after square-off into `entries_after_square_off`, setting exit on the first bar ending at/after square-off to exit at next bar open with `ExitReasonV1::DayEnd`, and tracking unclosed day trades + mark-to-market value at day's last close without counting them in closed figures).
  - `contract.rs`, `admission.rs`, `run.rs`, `job.rs`, `ipc.rs`, `mod.rs`: added `time_frame` (`1m`..`4h`, normalized as in `Plan::new`) and `square_off_minute` (market clock, E8), refused exchange universe / patterns / dividends / turnover filter with intraday, added `INTRADAY_PRICE_LABEL`, `ExitReasonV1::DayEnd`, optional `signal_time_us` / `entry_time_us` / `exit_time_us` on `TradeV1`, omitted raw prices / buy & hold / baselines on intraday, and exposed `max_intraday_bars = 200_000`.
  - Frontend: updated `backtesterContract.ts`, `formatBacktest.ts` (`dateTimeText`, `minuteText`, `parseMinuteInput`, `'day-end'`), `runScope.ts` (`INTRADAY_TIMEFRAMES`, `defaultSquareOffMinuteForExchange` E8 = 15 min before day session end), `strategyRequest.ts`, `tradeMarks.ts` (intraday timestamp bar matching + wrong-timeframe refusal), `backtestActions.ts` (opens intraday timeframe on chart), `BacktesterWindow.tsx` (Time frame & Square off at inputs), and `BacktesterResults.tsx` (intraday market-clock trade times, unclosed day trades & skipped-after-square-off notices, 200,000-bar cut copy).
- **Measured memory at 1,000,000 trades:** `std::mem::size_of::<TradeV1>() = 176 bytes` -> **176,000,000 bytes (167.8 MiB / 176.0 MB)** for 1,000,000 kept trades.
- **Tests changed to match B5 behaviour:**
  - `src-tauri-shell/src/backtester/tests/job.rs`: added `entriesAfterSquareOff`, `unclosedDayTrades`, and `unclosedDayValue` to `the_answers_are_written_as_the_window_reads_them`.
  - `src/components/__tests__/BacktesterWindow.test.tsx`: updated mock symbol/complete fixtures and `RunSection` props with `timeFrame`, `squareOffText`, and B5 counters.
- **Self-review checks:** No decision depends on knowing which stored bar is the day's last (12-cut test includes mid-day cuts); no price before a corporate action with `factor <> 1` is ever compared with one after it; `simulator.rs` was not modified.

## Phase B6 — Saved runs

- **Built:**
  - `src-tauri-shell/src/database/storage_paths.rs`: added `backtests_runs_path(root)` -> `<database>/backtests/backtest_runs.sqlite` (outside `cache/`, created only on the first explicit Save command).
  - `src-tauri-shell/src/backtester/saved_runs.rs`: SQLite persistence (`meta`, `runs`, `run_symbols`, `run_trades`) storing versioned JSON requests, symbol results, trades, and end events; strictly read-only inspection (`open_verified_read_only`) before any write open so damaged or newer-schema files are never emptied or altered byte-for-byte; `MAX_SAVED_TRADES = 200_000` (decision E9) with figures retaining all trades and `saved_trades_cut` flagged; single-transaction atomic save with rollback on mid-save error; refusal to save cancelled runs; read-only check of `market-data.sqlite3` latest price date (`database_has_newer_prices`) on open; `verify_database_path` guard on every command; list, open, rename, delete, and paged symbol/trade reads.
  - `admission.rs`, `job.rs`, `contract.rs`, `ipc.rs`, `mod.rs`, `main.rs`: stored `request` and `complete` on `KeptRun`; registered 7 Tauri commands (`save_backtest_run`, `list_saved_backtest_runs`, `open_saved_backtest_run`, `rename_saved_backtest_run`, `delete_saved_backtest_run`, `page_saved_backtest_symbols`, `page_saved_backtest_trades`).
  - Frontend: `backtesterContract.ts`, `backtesterBridge.ts`, `strategyRequest.ts` (`strategyFromRequest` to load a saved run's strategy into the form as unsaved, warning cleanly when a compiled formula AST cannot be turned back into original text), `backtestRun.ts` (`SavedRunMeta`, `openSavedRun`, saved-run symbol/trade paging, live runs still discarded on window close), `backtestActions.ts` (chart marks for opened saved runs), `BacktesterResults.tsx` ("Save run" bar on ended non-cancelled live runs; `"Saved on …, prices up to …"` banner, newer-prices notice, and `"Load its strategy"` button on opened saved runs), and `BacktesterWindow.tsx` (`SavedRunsSection` with Open, inline Rename, and confirm-gated Delete).
- **Tests changed to match B6 behaviour:**
  - `src-tauri-shell/src/backtester/tests/job.rs`: in `the_answer_does_not_depend_on_the_number_of_workers`, zeroed `kept.complete.workers_used` and `kept.complete.duration_ms` alongside `complete` because `KeptRun` now retains `complete` for Phase B6 saving.
  - `src/platform/__tests__/backtesterBridge.test.ts`: added all 10 B6 Rust↔TS contract pairs to the parity check.
- **Self-review checks:** Verified no code path deletes saved runs without explicit user Delete + confirmation dialog; `market-data.sqlite3` is opened strictly read-only (`open_read_only_connection_for_folder`) and verified byte-for-byte unchanged in tests.

## Final end-to-end validation (branch `antigravity/backtester-b3-b9` after B6 `77f00011`)

- `rustfmt --edition 2021 --check` on all 25 changed Rust files (`origin/main..HEAD`): **PASS** (exit 0).
- `Invoke-EOD-SharedCargo.ps1 -Mode Preview/Run -CargoAction test -CargoArguments @('--lib','backtester::')`: **PASS** (97 passed, 0 failed, 2 ignored timing benchmarks).
- `Invoke-EOD-SharedCargo.ps1 -Mode Preview/Run -CargoAction test -CargoArguments @('--lib','native_scanner::')`: **PASS** (179 passed, 0 failed, 1 ignored timing benchmark).
- `npm run typecheck:renderer`: **PASS** (0 errors).
- `npx vitest run` (full renderer suite): **PASS** (530 passed, 1 pre-existing skipped; 5,064 tests passed, 1 skipped).
- `scripts/validate-change.ps1 -Profile docs`: **PASS** (Live documentation references PASS; Whitespace check PASS; backups `pre_opencode_changes_20261227_054439_backtester_b3_b9_docs`, `pre_opencode_changes_20261227_110809_backtester_b3_b9_remaining_docs`, `pre_opencode_changes_20261227_114250_backtester_b3_b9_app_results_docs`).
- **Windows portable rebuild & Section 13 application checks:** **PASS (9/9 + Help FAQ)** on rebuilt portable build `20261227.110909` (`EOD Chart.exe` SHA-256 `157D18EA9CC71E768BD37DC82F3D6FA918871EF5800BDB9CA0BCD92412B09A77`, isolated database copies, 0 diffs on real databases/profile). Full details: [2026-12-27_IST_BACKTESTER_B3_TO_B9_APP_TEST_RESULTS.md](2026-12-27_IST_BACKTESTER_B3_TO_B9_APP_TEST_RESULTS.md).
- **Temporary folders left for owner deletion:** `tmp/fixtures/backtester-timing/`, `tmp/fixtures/backtester-b3-b9-app-test/`, and preserved prior portable `release/tauri-portable-win/EOD Chart Portable before backtester-b3-b9/`.
