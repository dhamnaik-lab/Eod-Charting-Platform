//! What crosses between the window and the engine: the request and the answers, version 1.
//!
//! A request carries everything a run needs, so the same request on the same database
//! always gives the same answer. Dates are whole numbers, `YYYYMMDD`.

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const CONTRACT_VERSION: u32 = 1;

/// Stands on every result. The adjusted prices leave dividends out.
pub const ADJUSTED_PRICE_LABEL: &str =
    "Adjusted prices (Split + Bonus + Demerger + Rights). Price return, dividends not included.";
/// Stands on a result when dividend cash is included (Phase B9, decision E7).
pub const ADJUSTED_WITH_DIVIDENDS_PRICE_LABEL: &str =
    "Adjusted prices (Split + Bonus + Demerger + Rights). Dividends included as cash, before tax.";
/// Stands on the result of a symbol whose daily bars are built from its intraday data. Those
/// are never adjusted.
pub const BUILT_PRICE_LABEL: &str =
    "Daily bars built from intraday data, not adjusted. Price return, dividends not included.";
/// Stands on what counts symbols of both kinds together.
pub const MIXED_PRICE_LABEL: &str =
    "Adjusted prices (Split + Bonus + Demerger + Rights), and for some symbols daily bars built \
     from intraday data, not adjusted. Price return, dividends not included.";
/// Stands on every intraday result (Phase B5).
pub const INTRADAY_PRICE_LABEL: &str =
    "Intraday prices, not adjusted. Every trade ends on its day.";
/// Stands where the rates would be when there are fewer than 30 closed trades.
pub const TOO_FEW_TO_JUDGE: &str = "too few to judge";

/// Names of the events.
pub mod events {
    pub const PROGRESS: &str = "backtest:progress";
    pub const COMPLETE: &str = "backtest:complete";
    pub const ERROR: &str = "backtest:error";
}

/// Codes of the errors.
pub mod codes {
    pub const REFUSED: &str = "backtest-refused";
    pub const BACKTEST_RUNNING: &str = "backtest-already-running";
    pub const SCAN_RUNNING: &str = "backtest-scan-running";
    pub const DATABASE_UNAVAILABLE: &str = "backtest-database-unavailable";
    pub const DATABASE_CHANGED: &str = "backtest-database-changed";
    pub const RUN_NOT_FOUND: &str = "backtest-run-not-found";
    pub const SAVED_RUN_NOT_FOUND: &str = "backtest-saved-run-not-found";
    pub const SAVED_RUNS_DAMAGED: &str = "backtest-saved-runs-damaged";
    pub const SAVED_RUNS_NEWER: &str = "backtest-saved-runs-newer";
    pub const FAILED: &str = "backtest-failed";
}

// --- The request -------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BacktestRequestV1 {
    pub version: u32,
    pub run_id: String,
    /// In the order to report them. Give either `targets` or `universe`, not both.
    #[serde(default)]
    pub targets: Vec<TargetV1>,
    /// Instead of `targets`: the engine lists the symbols of an exchange.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub universe: Option<BacktestUniverseV1>,
    /// Entries come from this date on. The bars before it only warm the indicators up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from_date: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to_date: Option<u32>,
    pub entry: SignalSourceV1,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit: Option<SignalSourceV1>,
    /// Optional short entry source (Phase V6; required when `rules.side == Both`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short_entry: Option<SignalSourceV1>,
    /// Optional short exit/cover source (Phase V6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub short_exit: Option<SignalSourceV1>,
    pub rules: TradeRulesV1,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filters: Option<EntryFiltersV1>,
    /// Missing means daily. Intraday accepts 1 minute (`1m`) to 4 hours (`4h`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_frame: Option<String>,
    /// Minutes after midnight on the market's clock, required for intraday runs (E8).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub square_off_minute: Option<u32>,
    /// Optional secondary peer symbol for multi-symbol indicators such as `ict_smt_div` (Phase ICT-4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub secondary_symbol: Option<TargetV1>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BacktestUniverseV1 {
    pub exchange: String,
    /// Empty or missing: every series.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series_in: Option<Vec<String>>,
    /// Include inactive symbols (except `OLD_SYMBOL`), deduplicated by current symbol.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_inactive: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegimeFilterV1 {
    pub benchmark: TargetV1,
    pub expression: Value,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EntryFiltersV1 {
    /// Rupees. The average of close x volume over the 20 bars that end on the signal bar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_average_turnover: Option<f64>,
    /// Market regime gate evaluated once on a benchmark symbol (F5: missing date blocks entry).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub regime: Option<RegimeFilterV1>,
    /// Optional minimum signal-bar close price (rupees, entry only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min_close_price: Option<f64>,
    /// Optional maximum signal-bar close price (rupees, entry only).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_close_price: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TargetV1 {
    pub exchange: String,
    pub symbol: String,
}

/// Where the entries or the exits come from. What is inside is read by `admission`, so that
/// a request is refused with every reason and not only with the first.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum SignalSourceV1 {
    /// One of the user's own signal rules, as the Scanner sends it for an intraday scan:
    /// prices, fixed numbers, EMA, SMA and RSI.
    SignalRule { rule: Value },
    /// A condition as the Scanner sends it.
    Expression { expression: Value },
    /// A chart or candlestick pattern. Phase B4.
    Pattern { id: String },
}

/// Cost model for India statutory presets / custom itemized fees (Phase V4, F4).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum CostModelV1 {
    #[serde(rename_all = "camelCase")]
    Flat { cost_pct_per_side: f64 },
    #[serde(rename_all = "camelCase")]
    Itemized {
        brokerage_pct: f64,
        brokerage_flat_per_order: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        brokerage_cap_per_order: Option<f64>,
        stt_buy_pct: f64,
        stt_sell_pct: f64,
        exchange_txn_pct: f64,
        sebi_pct: f64,
        stamp_buy_pct: f64,
        gst_pct: f64,
        dp_charge_per_sell: f64,
        slippage_pct_per_side: f64,
    },
}

/// Allowed trade direction for a backtest run (Phase V6).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TradeSideV1 {
    #[default]
    Long,
    Short,
    Both,
}

/// Side of an individual executed trade (Phase V6).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PositionSideV1 {
    #[default]
    Long,
    Short,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TradeRulesV1 {
    /// Percent below the price of the entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub stop_loss_pct: Option<f64>,
    /// Percent above the price of the entry.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_holding_bars: Option<u32>,
    /// 0.10 means 0.10%.
    pub cost_pct_per_side: f64,
    /// The same amount for each trade.
    pub trade_amount: f64,
    /// Include dividend cash (before tax, not reinvested) in returns. Off by default (E7).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub include_dividends: Option<bool>,
    /// Optional trailing stop percent below highest high seen through prior bar close (Phase V3, F2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trailing_stop_pct: Option<f64>,
    /// Shared Wilder ATR period for ATR stop/target/trailing rules (`1..=200`, default 14).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atr_period: Option<u32>,
    /// Initial ATR stop multiplier (`entry - mult * atr[signal_bar]`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atr_stop_mult: Option<f64>,
    /// Initial ATR target multiplier (`entry + mult * atr[signal_bar]`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atr_target_mult: Option<f64>,
    /// ATR trailing stop multiplier (`highest_high - mult * atr[i]`, active bar `i + 1`, F2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub atr_trailing_mult: Option<f64>,
    /// Profit % above entry to arm breakeven stop at bar close (active next bar, F2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub breakeven_trigger_pct: Option<f64>,
    /// Offset % from entry price when breakeven stop arms (default 0.0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub breakeven_offset_pct: Option<f64>,
    /// Optional itemized statutory cost model snapshot (Phase V4, F4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cost_model: Option<CostModelV1>,
    /// Optional adverse slippage % per side usable with Flat costs too (Phase V4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slippage_pct_per_side: Option<f64>,
    /// Trade side mode: `long` (default), `short`, or `both` (Phase V6).
    #[serde(default)]
    pub side: TradeSideV1,
    /// The user's word that a daily short is meant where a market allows none, such as on
    /// NSE and BSE (decision F6).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub allow_daily_cash_short: Option<bool>,
}

/// One reason a request is refused for, and the field it is about.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RefusalV1 {
    pub field: String,
    pub code: String,
    pub message: String,
}

// --- The answers -------------------------------------------------------------------------

/// Why a command did not do what it was asked.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestErrorV1 {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub refusals: Vec<RefusalV1>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestStartedV1 {
    pub version: u32,
    pub run_id: String,
    pub database_identity: String,
    pub total_symbols: usize,
    pub worker_count: usize,
    /// What to know about the numbers of this run.
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestCancelledV1 {
    pub run_id: String,
    pub cancel_requested: bool,
    /// Whether the kept trades of the run were let go.
    pub discarded: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestCapabilitiesV1 {
    pub version: u32,
    pub max_targets: usize,
    pub max_chart_pattern_targets: usize,
    pub max_bars: usize,
    pub max_intraday_bars: usize,
    pub max_kept_trades: usize,
    pub max_page_size: usize,
    pub max_symbol_page_size: usize,
    pub min_trades_for_rates: u32,
    pub worker_count: usize,
    /// The sources a strategy can use now.
    pub signal_sources: Vec<String>,
    pub supports_exchange_universe: bool,
    pub supports_turnover_filter: bool,
    /// What is running: `backtest`, `scan`, or nothing.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub running: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExitBreakdownEntryV1 {
    pub reason: ExitReasonV1,
    pub count: u64,
    pub win_count: u64,
    pub total_profit: f64,
    pub average_return_pct: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FiguresV1 {
    pub closed_trades: u64,
    pub open_at_end: u64,
    pub wins: u64,
    pub losses: u64,
    /// Neither a win nor a loss.
    pub unchanged: u64,
    pub entries_without_range: u64,
    pub signals_on_last_bar: u64,
    pub signals_while_in_position: u64,
    /// Exits that had to wait because nothing could be sold, and the bars they waited in all.
    /// One that still waits on the last bar counts too.
    pub exits_that_waited: u64,
    pub waited_bars: u64,
    pub total_profit: f64,
    pub average_bars_held: Option<f64>,
    pub bars_in_position_pct: Option<f64>,
    /// Closed trades grouped by exit reason (always populated, even under 30 trades).
    #[serde(default)]
    pub exit_breakdown: Vec<ExitBreakdownEntryV1>,
    /// From 30 closed trades on.
    pub rates: Option<RatesV1>,
    /// Says why there are no rates.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RatesV1 {
    pub win_rate_pct: f64,
    /// The 95% range of the win rate.
    pub win_rate_low_pct: f64,
    pub win_rate_high_pct: f64,
    pub average_win_pct: Option<f64>,
    pub average_loss_pct: Option<f64>,
    pub expectancy_pct: f64,
    /// How far the running profit fell from its highest point, on the fixed amount.
    pub largest_fall: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profit_factor: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payoff_ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub median_return_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_win_streak: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_loss_streak: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sqn: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub average_mae_pct: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub average_mfe_pct: Option<f64>,
}

/// The same symbol, bought at the first possible entry and held to the last bar, after the
/// same costs.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuyAndHoldV1 {
    pub entry_date: u32,
    pub entry_price: f64,
    pub last_date: u32,
    pub last_close: f64,
    pub return_pct: f64,
    pub profit: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SymbolStatusV1 {
    Tested,
    /// Nothing to test: no bars, or none in the test period.
    NoBars,
    /// Not tested, because a bar is wrong or the bars cannot be read. The message says why,
    /// and for a wrong bar it names the date.
    Refused,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolResultV1 {
    pub exchange: String,
    pub symbol: String,
    pub status: SymbolStatusV1,
    /// Why there is no result, or what is missing beside it.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub price_label: String,
    /// The daily bars are the ones built from intraday data. They are not adjusted.
    pub built_bars: bool,
    /// There are older bars than the 20,000 that were read.
    pub cut: bool,
    /// The symbol's last bar is more than 90 calendar days before its exchange's last date.
    pub stopped_trading: bool,
    /// The first and the last bar that was read.
    pub first_date: Option<u32>,
    pub last_date: Option<u32>,
    /// The bars from the start date on.
    pub test_bars: usize,
    pub trade_count: usize,
    /// Entry signals dropped because the 20-bar average turnover was below the filter.
    pub entries_under_turnover: u64,
    /// Entry signals blocked by the market regime filter (including missing benchmark dates, F5).
    #[serde(default)]
    pub entries_blocked_by_regime: u64,
    /// Entry signals blocked because signal-bar close was outside min/max close price filters.
    #[serde(default)]
    pub entries_outside_price_filter: u64,
    /// Entry signals skipped because an ATR exit rule was active and `atr[signal_bar]` was missing.
    #[serde(default)]
    pub entries_missing_atr: u32,
    /// Bars in `both` mode where long and short entries triggered simultaneously and both were skipped.
    #[serde(default)]
    pub conflicting_long_short_signals: u64,
    /// Intraday entry signals dropped because the bar ended at or after square-off time.
    pub entries_after_square_off: u64,
    /// Intraday positions that could not be closed on their day (not counted in figures).
    pub unclosed_day_trades: u64,
    /// Profit/loss of unclosed intraday positions valued at their day's last close.
    pub unclosed_day_value: f64,
    /// Market UTC offset in minutes for intraday trade time display.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub market_utc_offset_minutes: Option<i16>,
    /// Trades with a dividend while they were held.
    pub trades_with_dividend: usize,
    /// Dividends during closed trades that could not be priced (missing raw bar or cash amount).
    pub dividends_unpriced: usize,
    pub figures: Option<FiguresV1>,
    pub buy_and_hold: Option<BuyAndHoldV1>,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuyAndHoldBaselineV1 {
    pub average_return_pct: f64,
    pub symbol_count: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SameDaysBaselineV1 {
    pub trade_count: u64,
    pub symbol_count: usize,
    /// `None` under 30 closed trades or when omitted for memory.
    pub average_return_pct: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BaselinesV1 {
    pub buy_and_hold: Option<BuyAndHoldBaselineV1>,
    pub same_days: Option<SameDaysBaselineV1>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestProgressEventV1 {
    pub version: u32,
    pub run_id: String,
    pub sequence: u64,
    pub database_identity: String,
    pub completed: usize,
    pub total: usize,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolCountsV1 {
    pub requested: usize,
    pub tested: usize,
    pub no_bars: usize,
    pub refused: usize,
}

/// The end of a run. When it was cancelled, the figures are those of the symbols that were
/// finished, and they are no result of the run.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestCompleteEventV1 {
    pub version: u32,
    pub run_id: String,
    pub sequence: u64,
    pub database_identity: String,
    pub cancelled: bool,
    pub duration_ms: u64,
    pub workers_used: usize,
    pub price_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_frame: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub square_off_minute: Option<u32>,
    pub notes: Vec<String>,
    pub symbols: SymbolCountsV1,
    pub figures: FiguresV1,
    /// `None` when the run was cancelled or intraday.
    pub baselines: Option<BaselinesV1>,
    pub entries_under_turnover: u64,
    /// Entry signals blocked by the market regime filter (including missing benchmark dates, F5).
    #[serde(default)]
    pub entries_blocked_by_regime: u64,
    /// Entry signals blocked because signal-bar close was outside min/max close price filters.
    #[serde(default)]
    pub entries_outside_price_filter: u64,
    /// Entry signals skipped because an ATR exit rule was active and `atr[signal_bar]` was missing.
    #[serde(default)]
    pub entries_missing_atr: u64,
    /// Bars in `both` mode where long and short entries triggered simultaneously and both were skipped.
    #[serde(default)]
    pub conflicting_long_short_signals: u64,
    pub entries_after_square_off: u64,
    pub unclosed_day_trades: u64,
    pub unclosed_day_value: f64,
    pub trades_with_dividend: usize,
    /// Dividends during closed trades that could not be priced (missing raw bar or cash amount).
    pub dividends_unpriced: usize,
    /// Strategy's price-only average return when `include_dividends` is enabled (and >= 30 closed
    /// trades), so Baseline 2 (price-only) can be compared like-for-like.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub price_only_average_return_pct: Option<f64>,
    /// Symbols whose adjusted prices were calculated from the raw prices, because their
    /// adjusted file was missing, out of date or damaged. The prices are the same.
    pub calculated_symbols: usize,
    /// Symbols on daily bars built from intraday data. Those are not adjusted.
    pub built_symbols: usize,
    /// Tested built-bar symbols left out of the run's figures and baselines (decision E1).
    pub built_symbols_excluded: usize,
    pub symbols_without_bars: usize,
    /// Symbols with older bars than the 20,000 that were read.
    pub cut_symbols: usize,
    /// Inactive symbols left out when `include_inactive` and `series_in` were set because they had no series.
    pub inactive_without_series_skipped: usize,
    /// Counted trades that ended because the share stopped trading (more than 90 calendar days before exchange end).
    pub stopped_trading_trades: u64,
    /// Sum of profit of trades that ended with `stopped-trading`, valued at their last close.
    pub stopped_trading_profit: f64,
    /// Total profit if every `stopped-trading` share had become worthless (100% loss of trade amount).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub total_profit_if_stopped_worthless: Option<f64>,
    /// Aggregate gross P&L across closed trades when itemized costs or slippage are active (Phase V4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_gross_profit: Option<f64>,
    /// Aggregate statutory/brokerage charges across closed trades (Phase V4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_charges_paid: Option<f64>,
    /// Aggregate slippage drag across closed trades (Phase V4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub total_slippage_cost: Option<f64>,
    pub trade_count: usize,
    pub kept_trades: usize,
    /// The list of trades was cut at its limit. The figures count every trade.
    pub trades_cut: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestErrorEventV1 {
    pub version: u32,
    pub run_id: String,
    pub sequence: u64,
    pub database_identity: String,
    pub code: String,
    pub message: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum ExitReasonV1 {
    Signal,
    Time,
    Stop,
    StopGap,
    Target,
    TargetGap,
    TrailingStop,
    TrailingStopGap,
    BreakevenStop,
    BreakevenStopGap,
    AtrStop,
    AtrStopGap,
    AtrTarget,
    AtrTargetGap,
    OpenAtEnd,
    StoppedTrading,
    DayEnd,
}

/// Which price of the raw bar stands beside an exit.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RawPriceOfV1 {
    Open,
    Close,
}

/// Prices are on the basis of the result's label, but for the two raw ones. Those are the
/// prices as they were traded on that day. They are there to look at and take no part in
/// any calculation.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TradeV1 {
    pub signal_date: u32,
    pub entry_date: u32,
    pub entry_price: f64,
    /// The raw open of the entry date. `None` when there is no raw bar of that date.
    pub entry_raw_price: Option<f64>,
    pub exit_signal_date: Option<u32>,
    /// For a trade that is still open, the last date and the last close.
    pub exit_date: u32,
    pub exit_price: f64,
    /// The raw open of the exit date for an exit at the open, and the raw close otherwise:
    /// a price inside the bar has no raw price of its own.
    pub exit_raw_price: Option<f64>,
    pub exit_raw_price_of: RawPriceOfV1,
    pub reason: ExitReasonV1,
    #[serde(default)]
    pub side: PositionSideV1,
    pub bars_held: u32,
    pub waited_bars: u32,
    /// `None` while the trade is still open.
    pub return_pct: Option<f64>,
    pub profit: Option<f64>,
    /// Sum of adjusted dividend cash per share added to this trade's return when `include_dividends`
    /// is on (`None` when off, on built bars, while open, or when no priced dividend applied).
    pub dividend_cash: Option<f64>,
    /// A dividend was paid during this trade (`entry_date < effective_date <= exit_date`).
    pub dividend_during_trade: bool,
    /// Intraday bar start timestamps in UTC microseconds (omitted on daily trades).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signal_time_us: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub entry_time_us: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub exit_time_us: Option<i64>,
    /// Worst adverse price excursion from entry fill while held, in percent (before costs, `<= 0`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mae_pct: Option<f64>,
    /// Best favorable price excursion from entry fill while held, in percent (before costs, `>= 0`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mfe_pct: Option<f64>,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum TradeFilterV1 {
    #[default]
    All,
    Wins,
    Losses,
    Reason {
        reason: ExitReasonV1,
    },
    Symbol {
        exchange: String,
        symbol: String,
    },
    Year {
        year: u32,
    },
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum TradeSortByV1 {
    #[default]
    Chronological,
    ReturnPct,
    Profit,
    BarsHeld,
    MaePct,
    MfePct,
    Symbol,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TradePageRequestV1 {
    pub run_id: String,
    /// The trades of one symbol. Without it, those of the whole run in the order of its list.
    #[serde(default)]
    pub target: Option<TargetV1>,
    #[serde(default)]
    pub filter: Option<TradeFilterV1>,
    #[serde(default)]
    pub sort_by: Option<TradeSortByV1>,
    #[serde(default)]
    pub direction: Option<SortDirectionV1>,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TradeRowV1 {
    pub exchange: String,
    pub symbol: String,
    /// The prices are those of daily bars built from intraday data, not adjusted ones.
    pub built_bars: bool,
    #[serde(flatten)]
    pub trade: TradeV1,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TradePageV1 {
    pub run_id: String,
    pub price_label: String,
    /// The kept trades that fit the question, on all pages.
    pub total: usize,
    pub offset: usize,
    pub trades: Vec<TradeRowV1>,
    /// The list was cut at its limit, so it does not hold every trade of the run.
    pub trades_cut: bool,
    /// The run was cancelled, so it does not hold every symbol.
    pub cancelled: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SymbolFilterV1 {
    #[default]
    All,
    Tested,
    NotTested,
    BuiltBars,
    Cut,
    Calculated,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SymbolSortByV1 {
    #[default]
    ListOrder,
    TotalProfit,
    ClosedTrades,
    Name,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SortDirectionV1 {
    #[default]
    Asc,
    Desc,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymbolPageRequestV1 {
    pub run_id: String,
    #[serde(default)]
    pub filter: Option<SymbolFilterV1>,
    #[serde(default)]
    pub sort_by: Option<SymbolSortByV1>,
    #[serde(default)]
    pub direction: Option<SortDirectionV1>,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolPageV1 {
    pub run_id: String,
    /// The symbols that fit the filter, on all pages.
    pub total: usize,
    pub offset: usize,
    pub symbols: Vec<SymbolResultV1>,
    /// The run was cancelled, so it does not hold every symbol.
    pub cancelled: bool,
}

// --- Saved runs (Phase B6) ---------------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveBacktestRunInputV1 {
    pub expected_database_path: String,
    pub run_id: String,
    pub name: String,
    #[serde(default)]
    pub note: Option<String>,
    pub scope_text: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedRunsDatabaseInputV1 {
    pub expected_database_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct OpenSavedBacktestRunInputV1 {
    pub expected_database_path: String,
    pub saved_run_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenameSavedBacktestRunInputV1 {
    pub expected_database_path: String,
    pub saved_run_id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DeleteSavedBacktestRunInputV1 {
    pub expected_database_path: String,
    pub saved_run_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedSymbolPageRequestV1 {
    pub expected_database_path: String,
    pub saved_run_id: String,
    #[serde(default)]
    pub filter: Option<SymbolFilterV1>,
    #[serde(default)]
    pub sort_by: Option<SymbolSortByV1>,
    #[serde(default)]
    pub direction: Option<SortDirectionV1>,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedTradePageRequestV1 {
    pub expected_database_path: String,
    pub saved_run_id: String,
    #[serde(default)]
    pub target: Option<TargetV1>,
    #[serde(default)]
    pub filter: Option<TradeFilterV1>,
    #[serde(default)]
    pub sort_by: Option<TradeSortByV1>,
    #[serde(default)]
    pub direction: Option<SortDirectionV1>,
    pub offset: usize,
    pub limit: usize,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedBacktestRunSummaryV1 {
    pub id: String,
    pub name: String,
    pub note: String,
    pub saved_at_utc: String,
    pub scope_text: String,
    pub engine_version: u32,
    pub last_price_date: Option<u32>,
    pub price_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_frame: Option<String>,
    pub trade_count: usize,
    pub saved_trades_count: usize,
    pub saved_trades_cut: bool,
    pub closed_trades: u64,
    pub total_profit: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenedSavedBacktestRunV1 {
    pub summary: SavedBacktestRunSummaryV1,
    pub request: BacktestRequestV1,
    pub complete: BacktestCompleteEventV1,
    pub database_has_newer_prices: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub database_latest_price_date: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedRunDeletedV1 {
    pub saved_run_id: String,
    pub deleted: bool,
}

// --- Analytics (Backtester V2, Phase V1) -------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CurvePointV1 {
    pub date: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_us: Option<i64>,
    pub value: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MonthlyProfitV1 {
    pub year: u32,
    pub month: u32,
    pub trade_count: u64,
    pub total_profit: f64,
    pub avg_return_pct: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HistogramBinV1 {
    pub low_pct: f64,
    pub high_pct: f64,
    pub count: u64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MaeMfePointV1 {
    pub exchange: String,
    pub symbol: String,
    pub entry_date: u32,
    pub exit_date: u32,
    pub mae_pct: f64,
    pub mfe_pct: f64,
    pub return_pct: f64,
    pub is_win: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestAnalyticsV1 {
    pub run_id: String,
    pub closed_trades: u64,
    pub is_intraday: bool,
    pub equity_curve: Vec<CurvePointV1>,
    pub drawdown_curve: Vec<CurvePointV1>,
    pub max_drawdown: f64,
    pub monthly_returns: Vec<MonthlyProfitV1>,
    pub return_histogram: Vec<HistogramBinV1>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub median_return_pct: Option<f64>,
    pub mae_mfe_points: Vec<MaeMfePointV1>,
    pub mae_mfe_total_count: usize,
    pub mae_mfe_sampled: bool,
    pub trades_cut: bool,
    pub cancelled: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BacktestAnalyticsRequestV1 {
    pub run_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SavedBacktestAnalyticsInputV1 {
    pub expected_database_path: String,
    pub saved_run_id: String,
}

// --- Export & A/B Comparison (Backtester V2, Phase V2) -----------------------------------

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ExportBacktestInputV1 {
    pub expected_database_path: String,
    #[serde(default)]
    pub run_id: Option<String>,
    #[serde(default)]
    pub saved_run_id: Option<String>,
    pub strategy_name: String,
    pub scope_text: String,
    pub suggested_file_name: String,
    /// When omitted, IPC opens a native Save dialog. When provided, validated strictly.
    #[serde(default)]
    pub output_path: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportBacktestResultV1 {
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub exported_rows: usize,
    pub trades_cut: bool,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub enum CompareRunRefV1 {
    #[serde(rename_all = "camelCase")]
    Saved { saved_run_id: String },
    #[serde(rename_all = "camelCase")]
    Current { run_id: String },
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct CompareBacktestRunsInputV1 {
    pub expected_database_path: String,
    pub run_a: CompareRunRefV1,
    pub run_b: CompareRunRefV1,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareRunSideV1 {
    pub label: String,
    pub run_id: String,
    pub is_saved: bool,
    pub scope_text: String,
    pub price_label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub time_frame: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub square_off_minute: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub from_date: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_date: Option<u32>,
    pub include_dividends: bool,
    pub trade_count: usize,
    pub kept_trades: usize,
    pub trades_cut: bool,
    pub figures: FiguresV1,
    pub analytics: BacktestAnalyticsV1,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CompareDeltasV1 {
    pub closed_trades_delta: i64,
    pub total_profit_delta: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub win_rate_pct_delta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expectancy_pct_delta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub largest_fall_delta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub profit_factor_delta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub payoff_ratio_delta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub median_return_pct_delta: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub sqn_delta: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BacktestComparisonV1 {
    pub run_a: CompareRunSideV1,
    pub run_b: CompareRunSideV1,
    pub deltas: CompareDeltasV1,
    pub compatibility_warnings: Vec<String>,
}
