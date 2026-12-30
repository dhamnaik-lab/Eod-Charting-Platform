//! Intraday backtesting: reading stored intraday bars in pages, splitting at corporate-action
//! price changes, and running same-day trades via the untouched simulator (Phase B5).

use super::admission::{calendar_date, AdmittedIntraday, AdmittedRequest};
use super::contract::{
    ExitReasonV1, PositionSideV1, RawPriceOfV1, SymbolResultV1, SymbolStatusV1, TradeV1,
    INTRADAY_PRICE_LABEL,
};
use super::figures::{ClosedTrade, Counts, Tally};
use super::flags::{flags_for_with_secondary, wilder_atr_for_bars, FlagContext};
use super::run::{
    exit_kind_from_v1, figures_to_v1, price_passes_filter, what_is_wrong, BacktestSource,
    CostTotals, RegimeSchedule, SecondaryBars, SymbolFacts, SymbolRun,
};
use super::simulator::{
    gain_between_for_side, gain_breakdown_for_side, simulate_unless, ExitReason, PositionSide,
    SimBar, SimFlags, SimRules, Trade,
};
use crate::database::intraday_bar_build::SpikeFilter;
use crate::database::intraday_bar_refresh::read_spike_filter;
use crate::database::intraday_daily_build::DailyBarClock;
use crate::database::intraday_format::{MICROS_PER_DAY, MICROS_PER_MINUTE};
use crate::database::intraday_history::{
    read_intraday_history_with, IntradayHistoryInput, IntradayHistoryLimits,
    INTRADAY_HISTORY_VERSION, MAX_INTRADAY_PAGE_BARS,
};
use crate::database::intraday_settings_store::stored_daily_bar_clock;
use crate::database::intraday_time::{trading_day, TradingDay};
use crate::native_scanner::ast::PriceBasisV1;
use crate::native_scanner::database_source::ReadOnlyDatabaseSource;
use crate::native_scanner::reader::NativeBar;
use crate::native_scanner::scan::ScanTarget;
use chrono::{Days, NaiveTime};
use rusqlite::{params, Connection};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};

/// Maximum intraday bars read per symbol (newest first, paged through `next_before`).
pub const MAX_INTRADAY_BARS: usize = 200_000;

/// Scanner's wording when stored 1-minute bars are not current.
pub const BARS_NOT_CURRENT_MESSAGE: &str =
    "The 1-minute bars are out of date. Use Rebuild bars in File > Intraday Settings.";

/// Upper UTC bound (2100-01-01 00:00:00 UTC) when `to_date` is omitted.
const OPEN_TO_US: i64 = 4_102_444_800_000_000;

/// One intraday bar with its UTC microsecond timestamps and market-clock trading day.
#[derive(Debug, Clone, PartialEq)]
pub struct IntradayBar {
    /// `bar.date` holds the trading day (`YYYYMMDD`), not the UTC calendar date.
    pub bar: NativeBar,
    /// Bar start, inclusive, UTC microseconds.
    pub start_us: i64,
    /// Bar end, exclusive, UTC microseconds.
    pub end_us: i64,
    /// Trading day (`YYYYMMDD`) from `intraday_time::trading_day`.
    pub trading_day: u32,
    /// Whether this bar ends at or after the run's `square_off_minute` on the market's clock.
    pub at_or_after_square_off: bool,
}

/// All intraday data read for one symbol before flagging and same-day simulation.
#[derive(Debug, Clone, PartialEq)]
pub struct IntradaySymbolBars {
    /// Oldest first, at most `MAX_INTRADAY_BARS`.
    pub bars: Vec<IntradayBar>,
    /// True when older stored bars exist beyond `MAX_INTRADAY_BARS`.
    pub cut: bool,
    /// Sorted unique `YYYYMMDD` effective dates of corporate actions with `factor <> 1`.
    pub price_change_dates: Vec<u32>,
    /// Exchange market UTC offset in minutes, used to display trade times on the market's clock.
    pub market_utc_offset_minutes: i16,
}

/// Second source beside `DatabaseBacktestSource`, reading stored intraday bars in pages of at
/// most `MAX_INTRADAY_PAGE_BARS` (4,096) via `next_before`.
pub struct DatabaseIntradayBacktestSource {
    folder: PathBuf,
    source: ReadOnlyDatabaseSource,
    filter: SpikeFilter,
    pc_utc_offset_minutes: i16,
}

impl DatabaseIntradayBacktestSource {
    pub(crate) fn new(folder: PathBuf, source: ReadOnlyDatabaseSource) -> Result<Self, String> {
        let filter = {
            let connection = source.connection_for_current_thread()?;
            let guard = connection
                .lock()
                .map_err(|_| "The database connection is broken.".to_string())?;
            read_spike_filter(&guard)?
        };
        let pc_utc_offset_minutes =
            (chrono::Local::now().offset().local_minus_utc() / 60).clamp(-720, 840) as i16;
        Ok(Self {
            folder,
            source,
            filter,
            pc_utc_offset_minutes,
        })
    }
}

impl BacktestSource for DatabaseIntradayBacktestSource {
    fn database_identity(&self) -> &str {
        self.source.identity()
    }

    fn bars(
        &self,
        _target: &ScanTarget,
        _basis: PriceBasisV1,
        _up_to: Option<u32>,
        _most: usize,
    ) -> Result<Vec<NativeBar>, String> {
        Err("Daily bars are not read through the intraday source.".to_string())
    }

    fn facts(&self, _target: &ScanTarget) -> Result<SymbolFacts, String> {
        Ok(SymbolFacts::default())
    }

    fn calculated_symbols(&self) -> Vec<ScanTarget> {
        Vec::new()
    }

    fn intraday_bars(
        &self,
        target: &ScanTarget,
        time_frame: &str,
        to_date: Option<u32>,
        square_off_minute: u32,
        cancel: &AtomicBool,
    ) -> Result<Option<IntradaySymbolBars>, (SymbolStatusV1, String)> {
        let refused = |message: String| (SymbolStatusV1::Refused, message);
        let connection = self
            .source
            .connection_for_current_thread()
            .map_err(refused)?;
        let guard = connection.lock().map_err(|_| {
            refused("The database connection of this worker is broken.".to_string())
        })?;
        read_intraday_symbol_from_db(
            &self.folder,
            &guard,
            self.filter,
            self.pc_utc_offset_minutes,
            target,
            time_frame,
            to_date,
            square_off_minute,
            cancel,
        )
    }
}

/// Square-off timestamp inside a trading day, in UTC microseconds, matching `opening_start_us`.
pub(crate) fn square_off_us(
    market_utc_offset_minutes: i16,
    day: &TradingDay,
    square_off_minute: u32,
) -> i64 {
    let market_us = i64::from(market_utc_offset_minutes) * MICROS_PER_MINUTE;
    let day_start_time_us = (day.start_us + market_us).rem_euclid(MICROS_PER_DAY);
    let target_time_us = i64::from(square_off_minute) * MICROS_PER_MINUTE;
    let offset = (target_time_us - day_start_time_us).rem_euclid(MICROS_PER_DAY);
    day.start_us + offset
}

fn day_to_u32(day: &TradingDay) -> u32 {
    (day.year as u32) * 10_000 + (day.month as u32) * 100 + (day.day as u32)
}

fn u32_to_iso(date: u32) -> String {
    format!(
        "{:04}-{:02}-{:02}",
        date / 10_000,
        (date / 100) % 100,
        date % 100
    )
}

fn upper_us_for_to_date(to_date: Option<u32>) -> Result<i64, String> {
    let Some(date) = to_date else {
        return Ok(OPEN_TO_US);
    };
    let naive = calendar_date(date).ok_or_else(|| format!("{date} is not a date."))?;
    // Add 2 days to cover any market UTC offset (-12:00..+14:00) and SessionTimes boundary;
    // bars are filtered accurately by `trading_day <= to_date` after reading.
    let bound = naive
        .checked_add_days(Days::new(2))
        .ok_or_else(|| format!("{date} is outside the supported date range."))?;
    let dt = bound.and_time(NaiveTime::MIN);
    Ok(dt.and_utc().timestamp_micros())
}

#[allow(clippy::too_many_arguments)]
pub(crate) fn read_intraday_symbol_from_db(
    folder: &std::path::Path,
    connection: &Connection,
    filter: SpikeFilter,
    pc_utc_offset_minutes: i16,
    target: &ScanTarget,
    time_frame: &str,
    to_date: Option<u32>,
    square_off_minute: u32,
    cancel: &AtomicBool,
) -> Result<Option<IntradaySymbolBars>, (SymbolStatusV1, String)> {
    let refused = |message: String| (SymbolStatusV1::Refused, message);
    let clock: DailyBarClock =
        stored_daily_bar_clock(connection, &target.exchange, pc_utc_offset_minutes)
            .map_err(refused)?;
    let to_us = upper_us_for_to_date(to_date).map_err(refused)?;
    let market_offset = clock.settings.market_utc_offset_minutes;

    let mut pages_newest_first: Vec<Vec<IntradayBar>> = Vec::new();
    let mut total_kept = 0_usize;
    let mut next_before: Option<String> = None;
    let mut cut = false;

    loop {
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let remaining = MAX_INTRADAY_BARS.saturating_sub(total_kept);
        if remaining == 0 {
            break;
        }
        let page = read_intraday_history_with(
            folder,
            connection,
            &IntradayHistoryInput {
                version: INTRADAY_HISTORY_VERSION,
                symbol: target.symbol.clone(),
                exchange: target.exchange.clone(),
                time_frame: time_frame.to_string(),
                from_us: 0,
                to_us,
                limit: MAX_INTRADAY_PAGE_BARS,
                before: next_before.clone(),
                renko: None,
            },
            &clock,
            filter,
            IntradayHistoryLimits::CONTRACT,
        )
        .map_err(refused)?;
        if cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        if page.metadata.bar_months_not_current > 0 {
            return Err(refused(BARS_NOT_CURRENT_MESSAGE.to_string()));
        }
        let price_scale = f64::from(page.metadata.price_scale.unwrap_or(1));
        let size_scale = f64::from(page.metadata.size_scale.unwrap_or(1));
        let mut converted = Vec::with_capacity(page.bars.len());
        for raw in &page.bars {
            let day = trading_day(&clock.settings, clock.pc_utc_offset_minutes, raw.start_us)
                .map_err(refused)?;
            let day_u32 = day_to_u32(&day);
            if to_date.is_some_and(|limit| day_u32 > limit) {
                continue;
            }
            let sq_us = square_off_us(market_offset, &day, square_off_minute);
            converted.push(IntradayBar {
                bar: NativeBar {
                    date: day_u32,
                    open: raw.open as f64 / price_scale,
                    high: raw.high as f64 / price_scale,
                    low: raw.low as f64 / price_scale,
                    close: raw.close as f64 / price_scale,
                    prev_close: None,
                    volume: raw.volume as f64 / size_scale,
                    open_interest: raw.open_interest as f64,
                },
                start_us: raw.start_us,
                end_us: raw.end_us,
                trading_day: day_u32,
                at_or_after_square_off: raw.end_us >= sq_us,
            });
        }

        let has_older_page = page.metadata.history_page.next_before.is_some();
        if converted.len() > remaining {
            let drop_oldest = converted.len() - remaining;
            converted.drain(..drop_oldest);
            total_kept += converted.len();
            pages_newest_first.push(converted);
            cut = true;
            break;
        }
        total_kept += converted.len();
        if !converted.is_empty() {
            pages_newest_first.push(converted);
        }
        if total_kept >= MAX_INTRADAY_BARS {
            cut = has_older_page;
            break;
        }
        match page.metadata.history_page.next_before {
            Some(cursor) => next_before = Some(cursor),
            None => break,
        }
    }

    let mut bars = Vec::with_capacity(total_kept);
    for page in pages_newest_first.into_iter().rev() {
        bars.extend(page);
    }
    let (Some(first), Some(last)) = (bars.first(), bars.last()) else {
        return Err((
            SymbolStatusV1::NoBars,
            "There are no intraday bars.".to_string(),
        ));
    };
    let price_change_dates =
        read_price_change_dates(connection, target, first.trading_day, last.trading_day)
            .map_err(refused)?;
    Ok(Some(IntradaySymbolBars {
        bars,
        cut,
        price_change_dates,
        market_utc_offset_minutes: market_offset,
    }))
}

fn read_price_change_dates(
    connection: &Connection,
    target: &ScanTarget,
    first_day: u32,
    last_day: u32,
) -> Result<Vec<u32>, String> {
    let has_table: bool = connection
        .query_row(
            "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'corporate_actions'",
            [],
            |_| Ok(true),
        )
        .unwrap_or(false);
    if !has_table {
        return Ok(Vec::new());
    }
    let mut statement = connection
        .prepare(
            "SELECT DISTINCT effective_date
             FROM corporate_actions
             WHERE UPPER(TRIM(exchange)) = UPPER(TRIM(?1))
               AND UPPER(TRIM(symbol)) = UPPER(TRIM(?2))
               AND factor <> 1
               AND effective_date > ?3
               AND effective_date <= ?4
             ORDER BY effective_date ASC",
        )
        .map_err(|error| format!("Cannot read the corporate actions: {error}"))?;
    let rows = statement
        .query_map(
            params![
                target.exchange,
                target.symbol,
                u32_to_iso(first_day),
                u32_to_iso(last_day)
            ],
            |row| row.get::<_, String>(0),
        )
        .map_err(|error| format!("Cannot read the corporate actions: {error}"))?;
    let mut dates = Vec::new();
    for row in rows {
        let text = row.map_err(|error| format!("Cannot read the corporate actions: {error}"))?;
        let digits: String = text.chars().filter(char::is_ascii_digit).collect();
        if digits.len() == 8 {
            if let Ok(parsed) = digits.parse::<u32>() {
                dates.push(parsed);
            }
        }
    }
    dates.sort_unstable();
    dates.dedup();
    Ok(dates)
}

/// Runs one symbol on intraday bars (same-day trades only, segmented at corporate-action price
/// changes, calling the untouched `simulator::simulate_unless` once per trading day).
pub(super) fn run_intraday_symbol<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    intraday: &AdmittedIntraday,
    target: &ScanTarget,
    regime: Option<&RegimeSchedule>,
    secondary: Option<&SecondaryBars>,
    cancel: &AtomicBool,
) -> Option<SymbolRun> {
    let mut result = SymbolResultV1 {
        exchange: target.exchange.clone(),
        symbol: target.symbol.clone(),
        status: SymbolStatusV1::Tested,
        message: None,
        price_label: INTRADAY_PRICE_LABEL.to_string(),
        built_bars: false,
        cut: false,
        stopped_trading: false,
        first_date: None,
        last_date: None,
        test_bars: 0,
        trade_count: 0,
        entries_under_turnover: 0,
        entries_blocked_by_regime: 0,
        entries_outside_price_filter: 0,
        entries_missing_atr: 0,
        conflicting_long_short_signals: 0,
        entries_after_square_off: 0,
        unclosed_day_trades: 0,
        unclosed_day_value: 0.0,
        market_utc_offset_minutes: None,
        trades_with_dividend: 0,
        dividends_unpriced: 0,
        figures: None,
        buy_and_hold: None,
    };
    match test_intraday_symbol(
        source,
        request,
        intraday,
        target,
        regime,
        secondary,
        cancel,
        &mut result,
    ) {
        Ok(tested) => tested.map(|(tally, trades, cost_totals)| SymbolRun {
            result,
            tally,
            trades,
            closes: None,
            trade_windows: Vec::new(),
            stopped_trading_trades: 0,
            stopped_trading_profit: 0.0,
            price_only_return_sum: 0.0,
            price_only_closed_count: 0,
            cost_totals,
        }),
        Err((status, message)) => {
            result.status = status;
            result.message = Some(message);
            Some(SymbolRun {
                result,
                tally: Tally::default(),
                trades: Vec::new(),
                closes: None,
                trade_windows: Vec::new(),
                stopped_trading_trades: 0,
                stopped_trading_profit: 0.0,
                price_only_return_sum: 0.0,
                price_only_closed_count: 0,
                cost_totals: CostTotals::default(),
            })
        }
    }
}

fn test_intraday_symbol<S: BacktestSource + ?Sized>(
    source: &S,
    request: &AdmittedRequest,
    intraday: &AdmittedIntraday,
    target: &ScanTarget,
    regime: Option<&RegimeSchedule>,
    secondary: Option<&SecondaryBars>,
    cancel: &AtomicBool,
    result: &mut SymbolResultV1,
) -> Result<Option<(Tally, Vec<TradeV1>, CostTotals)>, (SymbolStatusV1, String)> {
    let refused = |message: String| (SymbolStatusV1::Refused, message);
    let stopped = || cancel.load(Ordering::SeqCst);
    if stopped() {
        return Ok(None);
    }
    let Some(data) = source.intraday_bars(
        target,
        &intraday.time_frame,
        request.to_date,
        intraday.square_off_minute,
        cancel,
    )?
    else {
        return Ok(None);
    };
    let (Some(first), Some(last)) = (data.bars.first(), data.bars.last()) else {
        return Err((
            SymbolStatusV1::NoBars,
            "There are no intraday bars.".to_string(),
        ));
    };
    result.first_date = Some(first.trading_day);
    result.last_date = Some(last.trading_day);
    result.cut = data.cut;
    result.market_utc_offset_minutes = Some(data.market_utc_offset_minutes);

    if let Some(reason) = data.bars.iter().find_map(|b| what_is_wrong(&b.bar)) {
        return Err(refused(reason));
    }

    let first_test_bar = request.from_date.map_or(0, |from| {
        data.bars.partition_point(|b| b.trading_day < from)
    });
    result.test_bars = data.bars.len() - first_test_bar;
    if result.test_bars == 0 {
        return Err((
            SymbolStatusV1::NoBars,
            "There are no intraday bars in the test period.".to_string(),
        ));
    }

    // Split into independent segments at each corporate-action date (factor <> 1).
    let segments = split_by_price_changes(&data.bars, &data.price_change_dates);

    let mut all_trades = Vec::new();
    let mut closed_trades = Vec::new();
    let mut counts = Counts {
        test_bars: result.test_bars as u32,
        ..Counts::default()
    };
    let mut entries_after_square_off = 0_u64;
    let mut unclosed_day_trades = 0_u64;
    let mut unclosed_day_value = 0.0_f64;
    let mut cost_totals = CostTotals::default();

    for segment in segments {
        if stopped() {
            return Ok(None);
        }
        let seg_native: Vec<NativeBar> = segment.iter().map(|b| b.bar.clone()).collect();
        let aligned_secondary = secondary.map(|peer| peer.align_intraday(segment));
        let first_entry_in_seg = request
            .from_date
            .map_or(0, |from| segment.partition_point(|b| b.trading_day < from));
        let flag_context = FlagContext {
            exchange: &target.exchange,
            symbol: &target.symbol,
            first_entry_index: first_entry_in_seg,
            cancel,
        };
        let Some(flags) = flags_for_with_secondary(
            &request.entry,
            request.exit.as_ref(),
            &seg_native,
            aligned_secondary.as_deref(),
            &flag_context,
        )
        .map_err(refused)?
        else {
            return Ok(None);
        };
        let short_flags = match &request.short_entry {
            Some(short_entry) => {
                let Some(sf) = flags_for_with_secondary(
                    short_entry,
                    request.short_exit.as_ref(),
                    &seg_native,
                    aligned_secondary.as_deref(),
                    &flag_context,
                )
                .map_err(refused)?
                else {
                    return Ok(None);
                };
                Some(sf)
            }
            None => None,
        };
        let seg_atr = request.rules.has_atr_rule().then(|| {
            wilder_atr_for_bars(&seg_native, request.rules.atr_period.unwrap_or(14) as usize)
        });

        // Group bars within this segment by trading_day and simulate each day in isolation.
        let mut day_start = first_entry_in_seg;
        while day_start < segment.len() {
            if stopped() {
                return Ok(None);
            }
            let trading_day = segment[day_start].trading_day;
            let mut day_end = day_start + 1;
            while day_end < segment.len() && segment[day_end].trading_day == trading_day {
                day_end += 1;
            }
            let day_bars = &segment[day_start..day_end];
            let mut day_entry = flags.entry[day_start..day_end].to_vec();
            let orig_exit = &flags.exit[day_start..day_end];
            let mut day_exit = orig_exit.to_vec();
            let mut day_short_entry = short_flags
                .as_ref()
                .map(|sf| sf.entry[day_start..day_end].to_vec());
            let mut day_short_exit = short_flags
                .as_ref()
                .map(|sf| sf.exit[day_start..day_end].to_vec());

            // Rule: a signal on a bar ending at or after square-off gives no entry; count it.
            for (index, bar) in day_bars.iter().enumerate() {
                if bar.at_or_after_square_off && day_entry[index] == Some(true) {
                    day_entry[index] = Some(false);
                    entries_after_square_off += 1;
                }
                if let Some(se) = day_short_entry.as_mut() {
                    if bar.at_or_after_square_off && se[index] == Some(true) {
                        se[index] = Some(false);
                        entries_after_square_off += 1;
                    }
                }
            }

            // Phase V5: market regime filter (F5: missing bar blocks entry, never exits).
            if let Some(schedule) = regime {
                for (index, bar) in day_bars.iter().enumerate() {
                    if day_entry[index] == Some(true) && !schedule.allows_intraday(bar.start_us) {
                        day_entry[index] = Some(false);
                        result.entries_blocked_by_regime += 1;
                    }
                    if let Some(se) = day_short_entry.as_mut() {
                        if se[index] == Some(true) && !schedule.allows_intraday(bar.start_us) {
                            se[index] = Some(false);
                            result.entries_blocked_by_regime += 1;
                        }
                    }
                }
            }

            // Phase V5: optional signal-bar close price filter (entry only, never exits).
            if request.min_close_price.is_some() || request.max_close_price.is_some() {
                for (index, bar) in day_bars.iter().enumerate() {
                    if day_entry[index] == Some(true)
                        && !price_passes_filter(
                            bar.bar.close,
                            request.min_close_price,
                            request.max_close_price,
                        )
                    {
                        day_entry[index] = Some(false);
                        result.entries_outside_price_filter += 1;
                    }
                    if let Some(se) = day_short_entry.as_mut() {
                        if se[index] == Some(true)
                            && !price_passes_filter(
                                bar.bar.close,
                                request.min_close_price,
                                request.max_close_price,
                            )
                        {
                            se[index] = Some(false);
                            result.entries_outside_price_filter += 1;
                        }
                    }
                }
            }

            // Rule: on the first bar ending at or after square-off, set the exit flag.
            let first_sq = day_bars.iter().position(|bar| bar.at_or_after_square_off);
            let sq_had_own_exit = first_sq.is_some_and(|sq| orig_exit[sq] == Some(true));
            if let Some(sq) = first_sq {
                day_exit[sq] = Some(true);
                if let Some(sx) = day_short_exit.as_mut() {
                    sx[sq] = Some(true);
                }
            }

            let sim_bars: Vec<SimBar> = day_bars
                .iter()
                .map(|b| SimBar {
                    date: b.trading_day,
                    open: b.bar.open,
                    high: b.bar.high,
                    low: b.bar.low,
                    close: b.bar.close,
                })
                .collect();

            let Some(simulated) = simulate_unless(
                &sim_bars,
                SimFlags {
                    entry: &day_entry,
                    exit: &day_exit,
                    short_entry: day_short_entry.as_deref(),
                    short_exit: day_short_exit.as_deref(),
                    atr: seg_atr.as_deref().map(|s| &s[day_start..day_end]),
                },
                &request.rules,
                0,
                stopped,
            ) else {
                return Ok(None);
            };

            result.entries_missing_atr += simulated.entries_missing_atr;
            result.conflicting_long_short_signals += simulated.conflicting_long_short_signals;
            counts.entries_without_range += simulated.entries_without_range;
            counts.signals_on_last_bar += simulated.signals_on_last_bar;
            counts.signals_while_in_position += simulated.signals_while_in_position;

            let track_costs = request.rules.has_detailed_costs();
            for trade in &simulated.trades {
                if track_costs && trade.gain.is_some() {
                    let bd = gain_breakdown_for_side(
                        trade.side,
                        trade.entry_price,
                        trade.exit_price,
                        &request.rules,
                    );
                    cost_totals.gross_profit += bd.gross_profit;
                    cost_totals.charges_paid += bd.charges_paid;
                    cost_totals.slippage_cost += bd.slippage_cost;
                }
                let described = describe_intraday_trade(
                    trade,
                    day_bars,
                    first_sq,
                    sq_had_own_exit,
                    &request.rules,
                    &mut unclosed_day_trades,
                    &mut unclosed_day_value,
                    &mut counts,
                    &mut closed_trades,
                );
                all_trades.push(described);
            }

            day_start = day_end;
        }
    }

    let tally = Tally::of(closed_trades, counts);
    result.trade_count = all_trades.len();
    result.entries_after_square_off = entries_after_square_off;
    result.unclosed_day_trades = unclosed_day_trades;
    result.unclosed_day_value = unclosed_day_value;
    result.figures = Some(figures_to_v1(&tally.figures()));
    result.buy_and_hold = None;
    Ok(Some((tally, all_trades, cost_totals)))
}

pub(super) fn split_by_price_changes<'a>(
    bars: &'a [IntradayBar],
    price_change_dates: &[u32],
) -> Vec<&'a [IntradayBar]> {
    let mut segments = Vec::new();
    let mut start = 0_usize;
    for &cut_date in price_change_dates {
        let split = bars[start..].partition_point(|bar| bar.trading_day < cut_date) + start;
        if split > start {
            segments.push(&bars[start..split]);
        }
        start = split;
    }
    if start < bars.len() {
        segments.push(&bars[start..]);
    }
    segments
}

#[allow(clippy::too_many_arguments)]
fn describe_intraday_trade(
    trade: &Trade,
    day_bars: &[IntradayBar],
    first_sq: Option<usize>,
    sq_had_own_exit: bool,
    rules: &SimRules,
    unclosed_day_trades: &mut u64,
    unclosed_day_value: &mut f64,
    counts: &mut Counts,
    closed_trades: &mut Vec<ClosedTrade>,
) -> TradeV1 {
    let entry_bar = &day_bars[trade.entry_bar];
    let exit_bar = &day_bars[trade.exit_bar];
    let signal_bar = &day_bars[trade.signal_bar];
    let exit_raw_price_of = if trade.reason.is_at_the_open() {
        RawPriceOfV1::Open
    } else {
        RawPriceOfV1::Close
    };

    let reason = if trade.reason == ExitReason::OpenAtEnd {
        *unclosed_day_trades += 1;
        *unclosed_day_value +=
            gain_between_for_side(trade.side, trade.entry_price, trade.exit_price, rules).profit;
        counts.open_at_end += 1;
        counts.open_bars_held += trade.bars_held;
        if trade.waited_bars > 0 {
            counts.open_exits_waiting += 1;
        }
        counts.open_waited_bars += trade.waited_bars;
        ExitReasonV1::OpenAtEnd
    } else {
        let resolved_reason = if trade.reason == ExitReason::Signal
            && first_sq.is_some()
            && trade.exit_signal_bar == first_sq
            && !sq_had_own_exit
        {
            ExitReasonV1::DayEnd
        } else {
            match trade.reason {
                ExitReason::Signal => ExitReasonV1::Signal,
                ExitReason::Time => ExitReasonV1::Time,
                ExitReason::Stop => ExitReasonV1::Stop,
                ExitReason::StopGap => ExitReasonV1::StopGap,
                ExitReason::Target => ExitReasonV1::Target,
                ExitReason::TargetGap => ExitReasonV1::TargetGap,
                ExitReason::TrailingStop => ExitReasonV1::TrailingStop,
                ExitReason::TrailingStopGap => ExitReasonV1::TrailingStopGap,
                ExitReason::BreakevenStop => ExitReasonV1::BreakevenStop,
                ExitReason::BreakevenStopGap => ExitReasonV1::BreakevenStopGap,
                ExitReason::AtrStop => ExitReasonV1::AtrStop,
                ExitReason::AtrStopGap => ExitReasonV1::AtrStopGap,
                ExitReason::AtrTarget => ExitReasonV1::AtrTarget,
                ExitReason::AtrTargetGap => ExitReasonV1::AtrTargetGap,
                ExitReason::OpenAtEnd => ExitReasonV1::OpenAtEnd,
            }
        };
        if let Some(gain) = trade.gain {
            closed_trades.push(ClosedTrade {
                exit_date: exit_bar.trading_day,
                exit_time_us: Some(exit_bar.start_us),
                reason: exit_kind_from_v1(resolved_reason),
                return_pct: gain.return_pct,
                profit: gain.profit,
                bars_held: trade.bars_held,
                waited_bars: trade.waited_bars,
                mae_pct: trade.mae_pct,
                mfe_pct: trade.mfe_pct,
            });
        }
        resolved_reason
    };

    TradeV1 {
        signal_date: signal_bar.trading_day,
        entry_date: entry_bar.trading_day,
        entry_price: trade.entry_price,
        entry_raw_price: None,
        exit_signal_date: trade.exit_signal_bar.map(|idx| day_bars[idx].trading_day),
        exit_date: exit_bar.trading_day,
        exit_price: trade.exit_price,
        exit_raw_price: None,
        exit_raw_price_of,
        reason,
        side: match trade.side {
            PositionSide::Long => PositionSideV1::Long,
            PositionSide::Short => PositionSideV1::Short,
        },
        bars_held: trade.bars_held,
        waited_bars: trade.waited_bars,
        return_pct: trade.gain.map(|gain| gain.return_pct),
        profit: trade.gain.map(|gain| gain.profit),
        dividend_cash: None,
        dividend_during_trade: false,
        signal_time_us: Some(signal_bar.start_us),
        entry_time_us: Some(entry_bar.start_us),
        exit_time_us: Some(exit_bar.start_us),
        mae_pct: trade.mae_pct,
        mfe_pct: trade.mfe_pct,
    }
}
