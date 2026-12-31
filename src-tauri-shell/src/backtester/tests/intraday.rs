// Phase B5 tests: intraday same-day trades, square-off clock, corporate-action segmentation,
// 12-cut invariance (including mid-day cuts), >4,096 bar paging through `next_before`, and
// admission refusals.

use super::*;
use crate::backtester::contract::{ExitReasonV1, SymbolStatusV1, TradeV1, INTRADAY_PRICE_LABEL};
use crate::backtester::intraday::{
    DatabaseIntradayBacktestSource, IntradayBar, IntradaySymbolBars, BARS_NOT_CURRENT_MESSAGE,
};
use crate::backtester::job::{run_symbols, RunLimits, MAX_KEPT_TRADES};
use crate::backtester::run::run_symbol;
use crate::backtester::simulator::gain_between;
use crate::database::intraday_bar_store::{
    bar_partition_path, bar_partition_state, tick_fingerprint, upsert_sourced_partition_state,
    SourcedPartitionState,
};
use crate::database::intraday_format::{
    bar_partition_bounds_us, decode_intraday_header, encode_bar_partition, BarRecord,
    IntradayPartitionSpec, BAR_FLAG_IMPORTED, MICROS_PER_DAY, MICROS_PER_MINUTE,
};
use crate::database::intraday_settings_store::write_intraday_settings;
use crate::database::intraday_time::{IntradaySettings, SessionFilter, SessionHours};
use crate::native_scanner::database_source::ReadOnlyDatabaseSource;
use rusqlite::{params, Connection};
use std::collections::BTreeMap;
use std::sync::atomic::AtomicBool;

const IST_OFFSET_MIN: i16 = 330;
const IST_OFFSET_US: i64 = (IST_OFFSET_MIN as i64) * MICROS_PER_MINUTE;

/// Creates an `IntradayBar` on trading day `day_index` (0 = 2026-01-05, Mon) with market-clock
/// start/end minutes (e.g., 555..560 for 09:15..09:20 IST) and given `square_off_minute`.
fn mk_bar(
    day_index: i64,
    start_min: u32,
    end_min: u32,
    square_off_min: u32,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
) -> IntradayBar {
    // 2026-01-05 00:00:00 UTC is day number 20_458 (Monday).
    let base_day_num: i64 = 20_458 + day_index;
    let naive = chrono::NaiveDate::from_ymd_opt(2026, 1, 5)
        .unwrap()
        .checked_add_days(chrono::Days::new(day_index as u64))
        .unwrap();
    let day_u32: u32 = naive.format("%Y%m%d").to_string().parse().unwrap();
    let midnight_market_utc = base_day_num * MICROS_PER_DAY - IST_OFFSET_US;
    let start_us = midnight_market_utc + i64::from(start_min) * MICROS_PER_MINUTE;
    let end_us = midnight_market_utc + i64::from(end_min) * MICROS_PER_MINUTE;
    IntradayBar {
        bar: bar(day_u32, open, high, low, close),
        start_us,
        end_us,
        trading_day: day_u32,
        at_or_after_square_off: end_min >= square_off_min,
    }
}

#[derive(Default)]
struct MadeUpIntraday {
    bars: BTreeMap<String, Vec<IntradayBar>>,
    price_changes: BTreeMap<String, Vec<u32>>,
    cut: bool,
}

impl BacktestSource for MadeUpIntraday {
    fn database_identity(&self) -> &str {
        "made-up-intraday#1"
    }

    fn bars(
        &self,
        _target: &ScanTarget,
        _basis: PriceBasisV1,
        _up_to: Option<u32>,
        _most: usize,
    ) -> Result<Vec<NativeBar>, String> {
        Err("daily not supported on intraday mock".to_string())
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
        _time_frame: &str,
        to_date: Option<u32>,
        _square_off_minute: u32,
        _cancel: &AtomicBool,
    ) -> Result<Option<IntradaySymbolBars>, (SymbolStatusV1, String)> {
        let mut bars = self.bars.get(&target.symbol).cloned().unwrap_or_default();
        if let Some(limit) = to_date {
            bars.retain(|b| b.trading_day <= limit);
        }
        if bars.is_empty() {
            return Err((
                SymbolStatusV1::NoBars,
                "There are no intraday bars.".to_string(),
            ));
        }
        Ok(Some(IntradaySymbolBars {
            bars,
            cut: self.cut,
            price_change_dates: self
                .price_changes
                .get(&target.symbol)
                .cloned()
                .unwrap_or_default(),
            market_utc_offset_minutes: IST_OFFSET_MIN,
        }))
    }
}

fn intraday_request(symbols: &[&str], tf: &str, sq_min: u32) -> Value {
    let mut req = request(symbols);
    req["timeFrame"] = json!(tf);
    req["squareOffMinute"] = json!(sq_min);
    req
}

#[test]
fn b5_admission_refuses_disallowed_options_with_intraday() {
    // Missing squareOffMinute, exchange universe, pattern entry, includeDividends, turnover filter.
    let mut bad = request(&[]);
    bad["timeFrame"] = json!("5m");
    bad["universe"] = json!({ "exchange": "NSE" });
    bad["entry"] = json!({ "kind": "pattern", "id": "candle_hammer_bullish" });
    bad["exit"] = Value::Null;
    bad["rules"]["includeDividends"] = json!(true);
    bad["filters"] = json!({ "minAverageTurnover": 1_000_000.0 });
    let err = admit_value(bad).unwrap_err();
    let codes: Vec<&str> = err.iter().map(|r| r.code.as_str()).collect();
    for expected in [
        "missing-square-off",
        "intraday-no-universe",
        "intraday-no-patterns",
        "intraday-no-dividends",
        "intraday-no-turnover-filter",
    ] {
        assert!(codes.contains(&expected), "missing {expected} in {codes:?}");
    }

    // Time frame outside 1m..4h (e.g., 5h or 30s) is refused.
    let mut bad_tf = intraday_request(&["INFY"], "5h", 915);
    assert!(admit_value(bad_tf.clone()).is_err());
    bad_tf["timeFrame"] = json!("30s");
    assert!(admit_value(bad_tf).is_err());

    // Daily request with squareOffMinute is refused.
    let mut bad_daily = request(&["INFY"]);
    bad_daily["squareOffMinute"] = json!(915);
    assert_eq!(
        admit_value(bad_daily).unwrap_err()[0].code,
        "square-off-on-daily"
    );

    // Valid normalized 60m -> 1h intraday request is accepted.
    let ok = admitted(intraday_request(&["INFY"], "60m", 915));
    let id = ok.intraday.unwrap();
    assert_eq!(id.time_frame, "1h");
    assert_eq!(id.square_off_minute, 915);

    // Record exact TradeV1 memory footprint (Plan section 9).
    let trade_bytes = std::mem::size_of::<TradeV1>();
    println!(
        "TRADE_V1_SIZE_BYTES={trade_bytes} AT_1M_BYTES={}",
        trade_bytes * 1_000_000
    );
    assert!(
        trade_bytes > 0 && trade_bytes <= 256,
        "TradeV1 size = {trade_bytes}"
    );
}

/// Phase B5 "Done when" 1: all 6 hand-worked intraday cases:
/// (a) entry and signal exit in one day
/// (b) exit at square-off time (`day-end`)
/// (c) stop hit before square-off
/// (d) signal on/after square-off dropped and counted
/// (e) day ending before square-off -> unclosed day trade (not in figures, value at last close)
/// (f) last bar after square-off without a range (locked) -> unclosed day trade
#[test]
fn b5_hand_worked_intraday_cases() {
    let sq = 915_u32; // 15:15 IST
    let mut req_val = intraday_request(&["INFY"], "5m", sq);
    // Entry when close > 105; exit when close < 95; stop 5%; 0% cost for exact arithmetic.
    req_val["entry"] = expression(compare("gt", price("close"), number(105.0)));
    req_val["exit"] = expression(compare("lt", price("close"), number(95.0)));
    req_val["rules"] = json!({
        "stopLossPct": 5.0,
        "costPctPerSide": 0.0,
        "tradeAmount": 100_000.0
    });
    let req = admitted(req_val);

    let mut bars = Vec::new();
    // Day 0: (a) Entry signal on 09:15..09:20 -> fills 09:20 open (100); exit signal on 09:25..09:30 -> fills 09:30 open (110) -> Signal (+10%).
    bars.push(mk_bar(0, 555, 560, sq, 100.0, 107.0, 99.0, 106.0));
    bars.push(mk_bar(0, 560, 565, sq, 100.0, 102.0, 98.0, 100.0));
    bars.push(mk_bar(0, 565, 570, sq, 100.0, 101.0, 96.0, 94.0)); // exit signal (<95)
    bars.push(mk_bar(0, 570, 575, sq, 110.0, 112.0, 103.0, 104.0)); // exits at 110 open, closes <=105

    // Day 1: (b) Entry fills 09:20 open (100); holds until 15:10..15:15 (ends at sq 915) -> exits 15:15 open (104) with DayEnd (+4%).
    // Also (d) a signal on 15:15..15:20 (ends at 920 >= sq) is dropped and counted!
    bars.push(mk_bar(1, 555, 560, sq, 100.0, 107.0, 99.0, 106.0));
    bars.push(mk_bar(1, 560, 565, sq, 100.0, 102.0, 98.0, 101.0));
    bars.push(mk_bar(1, 910, 915, sq, 102.0, 104.0, 101.0, 103.0)); // ends at 915 -> square off!
    bars.push(mk_bar(1, 915, 920, sq, 104.0, 108.0, 103.0, 107.0)); // exits at 104 open; close 107 becomes >105 -> dropped!
    bars.push(mk_bar(1, 920, 925, sq, 104.0, 105.0, 103.0, 104.0)); // never entered; closes <=105 so Day 2 resets!

    // Day 2: (c) Entry fills 09:20 open (100); stop (95) hit on 10:00..10:05 before square-off -> Stop (-5%).
    bars.push(mk_bar(2, 555, 560, sq, 100.0, 107.0, 99.0, 106.0));
    bars.push(mk_bar(2, 560, 565, sq, 100.0, 102.0, 98.0, 101.0));
    bars.push(mk_bar(2, 600, 605, sq, 99.0, 100.0, 94.0, 96.0)); // hits stop 95!
    bars.push(mk_bar(2, 910, 915, sq, 96.0, 97.0, 95.0, 96.0));

    // Day 3: (e) Early-close day ending at 14:00 (840 < sq 915): enters at 100, day ends at close 103 -> unclosed!
    bars.push(mk_bar(3, 555, 560, sq, 100.0, 107.0, 99.0, 106.0));
    bars.push(mk_bar(3, 560, 565, sq, 100.0, 102.0, 98.0, 101.0));
    bars.push(mk_bar(3, 835, 840, sq, 102.0, 104.0, 101.0, 103.0)); // day ends early at 103

    // Day 4: (f) Square-off bar 15:10..15:15 followed by a last bar with NO range (locked at 98) -> unclosed!
    bars.push(mk_bar(4, 555, 560, sq, 100.0, 107.0, 99.0, 106.0));
    bars.push(mk_bar(4, 560, 565, sq, 100.0, 102.0, 98.0, 101.0));
    bars.push(mk_bar(4, 910, 915, sq, 100.0, 101.0, 99.0, 100.0)); // square off flagged
    bars.push(mk_bar(4, 915, 920, sq, 98.0, 98.0, 98.0, 98.0)); // locked bar: high == low!

    let mut source = MadeUpIntraday::default();
    source.bars.insert("INFY".to_string(), bars);

    let (complete, kept) = run_symbols(
        &source,
        &req,
        RunLimits {
            workers: 1,
            kept_trades: MAX_KEPT_TRADES,
        },
        &AtomicBool::new(false),
        |_| {},
    );
    assert_eq!(complete.price_label, INTRADAY_PRICE_LABEL);
    assert_eq!(complete.baselines, None);
    assert_eq!(complete.time_frame.as_deref(), Some("5m"));
    assert_eq!(complete.square_off_minute, Some(sq));
    assert_eq!(complete.entries_after_square_off, 1);
    assert_eq!(complete.unclosed_day_trades, 2);
    // Unclosed Day 3: +3,000; Unclosed Day 4: -2,000 -> net +1,000 value at last close!
    let expected_unclosed = gain_between(100.0, 103.0, &req.rules).profit
        + gain_between(100.0, 98.0, &req.rules).profit;
    assert!((complete.unclosed_day_value - expected_unclosed).abs() < 1e-9);

    // Closed trades: Day 0 (+10,000), Day 1 (+4,000), Day 2 (-5,000) -> 3 closed, +9,000 profit!
    assert_eq!(complete.figures.closed_trades, 3);
    assert_eq!(complete.figures.open_at_end, 2);
    assert!((complete.figures.total_profit - 9_000.0).abs() < 1e-9);

    let sym = &kept.symbol_results()[0];
    assert_eq!(sym.buy_and_hold, None);
    assert_eq!(sym.market_utc_offset_minutes, Some(IST_OFFSET_MIN));

    let out = run_symbol(&source, &req, &target("INFY"), &AtomicBool::new(false)).unwrap();
    assert_eq!(out.trades.len(), 5);
    assert_eq!(out.trades[0].reason, ExitReasonV1::Signal);
    assert_eq!(out.trades[1].reason, ExitReasonV1::DayEnd);
    assert_eq!(out.trades[2].reason, ExitReasonV1::Stop);
    assert_eq!(out.trades[3].reason, ExitReasonV1::OpenAtEnd);
    assert_eq!(out.trades[3].return_pct, None);
    assert_eq!(out.trades[4].reason, ExitReasonV1::OpenAtEnd);
    assert_eq!(out.trades[4].waited_bars, 1);
    assert!(out.trades.iter().all(|t| {
        t.entry_date == t.exit_date
            && t.entry_raw_price.is_none()
            && t.exit_raw_price.is_none()
            && t.signal_time_us.is_some()
            && t.entry_time_us.is_some()
            && t.exit_time_us.is_some()
    }));
}

/// Phase B5 "Done when" 2, 3, and 4:
/// - 60 trading days: zero overnight trades (every trade has entry_date == exit_date).
/// - Split between two days: flags after the split do not read bars from before it.
/// - 12 cuts (including mid-day cuts): zero change to earlier closed trades.
#[test]
fn b5_sixty_days_same_day_split_isolation_and_twelve_cuts() {
    let sq = 915_u32;
    let mut seed = 1234567_u64;
    let mut next_rand = |m: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        (seed % m) as i64
    };
    let mut bars = Vec::with_capacity(60 * 75);
    let mut price_step = 2_000_i64; // 100.00
    for day in 0..60_i64 {
        for slot in 0..75_u32 {
            let start_min = 555 + slot * 5;
            let end_min = start_min + 5;
            let open = price_step + next_rand(21) - 10;
            let close = (open + next_rand(41) - 20).max(500);
            let high = open.max(close) + 1 + next_rand(15);
            let low = open.min(close) - 1 - next_rand(15);
            price_step = close;
            bars.push(mk_bar(
                day,
                start_min,
                end_min,
                sq,
                open as f64 / 20.0,
                high as f64 / 20.0,
                low as f64 / 20.0,
                close as f64 / 20.0,
            ));
        }
    }

    let req = admitted(intraday_request(&["INFY"], "5m", sq));
    let mut source = MadeUpIntraday::default();
    source.bars.insert("INFY".to_string(), bars.clone());
    let full = run_symbol(&source, &req, &target("INFY"), &AtomicBool::new(false)).unwrap();
    assert_eq!(full.result.status, SymbolStatusV1::Tested);
    assert!(full.trades.len() > 20, "expected trades across 60 days");
    assert!(
        full.trades.iter().all(|t| t.entry_date == t.exit_date),
        "no trade may cross trading days"
    );

    // Done when #4: 12 cuts, mixing between-day boundaries AND mid-day cuts!
    let cuts = [
        40, 75, 112, 225, 340, 500, 937, 1_500, 2_120, 2_880, 3_625, 4_210,
    ];
    for cut in cuts {
        let mut cut_src = MadeUpIntraday::default();
        cut_src
            .bars
            .insert("INFY".to_string(), bars[..cut].to_vec());
        let cut_run = run_symbol(&cut_src, &req, &target("INFY"), &AtomicBool::new(false)).unwrap();
        let cut_last_us = bars[cut - 1].start_us;
        let expected_closed: Vec<&TradeV1> = full
            .trades
            .iter()
            .filter(|t| t.return_pct.is_some() && t.exit_time_us.unwrap() <= cut_last_us)
            .collect();
        let got_closed: Vec<&TradeV1> = cut_run
            .trades
            .iter()
            .filter(|t| t.return_pct.is_some())
            .collect();
        assert_eq!(
            got_closed, expected_closed,
            "closed trades changed at cut {cut}"
        );
    }

    // Done when #3: split between Day 0 (price ~200) and Day 1 (price ~100).
    // With `close < sma(close, 5)`, if Day 1 leaked Day 0's 200 bars into SMA(5), bar 0 of Day 1
    // would immediately have close (100) < sma (~180) and trigger an entry on bar 1 open!
    // With segmentation at the split date, Day 1 starts fresh so bars 0..4 have no SMA(5) -> NO
    // entry on Day 1 at all!
    let mut split_bars = Vec::new();
    for slot in 0..10_u32 {
        split_bars.push(mk_bar(
            0,
            555 + slot * 5,
            560 + slot * 5,
            sq,
            200.0,
            202.0,
            198.0,
            200.0,
        ));
    }
    for slot in 0..10_u32 {
        split_bars.push(mk_bar(
            1,
            555 + slot * 5,
            560 + slot * 5,
            sq,
            100.0,
            102.0,
            98.0,
            100.0,
        ));
    }
    let day1_date = split_bars[10].trading_day;
    let mut split_req_val = intraday_request(&["INFY"], "5m", sq);
    split_req_val["entry"] = expression(compare("lt", price("close"), indicator("sma", 5)));
    split_req_val["exit"] = Value::Null;
    let split_req = admitted(split_req_val);

    let mut split_src = MadeUpIntraday::default();
    split_src
        .bars
        .insert("INFY".to_string(), split_bars.clone());
    split_src
        .price_changes
        .insert("INFY".to_string(), vec![day1_date]);
    let split_run = run_symbol(
        &split_src,
        &split_req,
        &target("INFY"),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert!(
        split_run.trades.is_empty(),
        "flags after split must not read bars before split: {:?}",
        split_run.trades
    );

    // Sanity check: WITHOUT the split date, Day 1 DOES fire immediately on bar 0 -> 1 trade!
    let mut no_split_src = MadeUpIntraday::default();
    no_split_src.bars.insert("INFY".to_string(), split_bars);
    let no_split_run = run_symbol(
        &no_split_src,
        &split_req,
        &target("INFY"),
        &AtomicBool::new(false),
    )
    .unwrap();
    assert_eq!(no_split_run.trades.len(), 1);
}

/// Phase B5 "Done when" 5: a symbol with more than 4,096 stored 1-minute bars is read whole
/// and in strictly ascending order across multiple `next_before` pages through
/// `DatabaseIntradayBacktestSource`.
#[test]
fn b5_database_source_reads_over_4096_bars_in_pages_and_in_order() {
    let dir = tempfile::Builder::new()
        .prefix("backtester_b5_")
        .tempdir()
        .unwrap();
    let conn = Connection::open(dir.path().join("market-data.sqlite3")).unwrap();
    crate::database::prepare_database_connection(&conn).unwrap();
    let mut settings = IntradaySettings::neutral(IST_OFFSET_MIN);
    settings.filtering = SessionFilter::DaySessionOnly;
    settings.day_session = SessionHours {
        start_minute: 555, // 09:15 IST
        end_minute: 930,   // 15:30 IST (375 1m bars/day)
    };
    write_intraday_settings(&conn, Some("NSE"), &settings).unwrap();

    // Write 14 days * 375 1-minute bars = 5,250 bars (> 4,096 page limit!) all in Jan 2026.
    // Days: 2026-01-02 to 2026-01-15 (all within January 2026 UTC partition).
    let jan1_2026_utc_day: i64 = 20_454;
    let mut records = Vec::with_capacity(14 * 375);
    for day in 1..=14_i64 {
        let midnight_ist_utc = (jan1_2026_utc_day + day) * MICROS_PER_DAY - IST_OFFSET_US;
        for m in 555..930_i64 {
            let start_us = midnight_ist_utc + m * MICROS_PER_MINUTE;
            let p = 10_000 + (m - 555) * 2; // scaled by 100 -> 100.00..107.48
            records.push(BarRecord {
                start_us,
                open: p,
                high: p + 20,
                low: p - 20,
                close: p + 5,
                volume: 1_000,
                open_interest: 0,
                trade_count: 0,
                flags: BAR_FLAG_IMPORTED,
            });
        }
    }
    assert_eq!(records.len(), 5_250);
    let (part_start, part_end) = bar_partition_bounds_us(records[0].start_us).unwrap();
    let spec = IntradayPartitionSpec {
        symbol: "INFY".to_string(),
        exchange: "NSE".to_string(),
        price_scale: 100,
        size_scale: 1,
        partition_start_us: part_start,
        partition_end_us: part_end,
    };
    let bytes = encode_bar_partition(&spec, &records).unwrap();
    let header = decode_intraday_header(&bytes).unwrap();
    let path = bar_partition_path(dir.path(), "NSE", "INFY", part_start).unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    // Insert a split action on 2026-01-10 so corporate action lookup is exercised too.
    conn.execute(
        "INSERT INTO corporate_actions
           (symbol, exchange, effective_date, action_type, factor, adjust_volume, source)
         VALUES ('INFY', 'NSE', '2026-01-10', 'SPLIT', 2.0, 1, 'NSE_API')",
        params![],
    )
    .unwrap();

    // Without a current partition state row, bar_months_not_current > 0 refuses the symbol with
    // the Scanner's Rebuild bars wording.
    let stale_db = ReadOnlyDatabaseSource::open(dir.path().to_path_buf()).unwrap();
    let stale_src =
        DatabaseIntradayBacktestSource::new(dir.path().to_path_buf(), stale_db).unwrap();
    let stale_err = stale_src
        .intraday_bars(&target("INFY"), "1m", None, 915, &AtomicBool::new(false))
        .unwrap_err();
    assert_eq!(
        stale_err,
        (
            SymbolStatusV1::Refused,
            BARS_NOT_CURRENT_MESSAGE.to_string()
        )
    );
    drop(stale_src);

    // Register current partition state and read all 5,250 bars across multiple 4,096-bar pages.
    crate::database::intraday_store::ensure_partition_state_table(&conn).unwrap();
    let state = bar_partition_state(&header, &records).unwrap();
    upsert_sourced_partition_state(
        &conn,
        &SourcedPartitionState {
            state,
            source_fingerprint: Some(tick_fingerprint(&[]).unwrap()),
            spike_filter: None,
        },
    )
    .unwrap();
    drop(conn);

    let db_source = ReadOnlyDatabaseSource::open(dir.path().to_path_buf()).unwrap();
    let intraday_source =
        DatabaseIntradayBacktestSource::new(dir.path().to_path_buf(), db_source).unwrap();
    let loaded = intraday_source
        .intraday_bars(&target("INFY"), "1m", None, 915, &AtomicBool::new(false))
        .unwrap()
        .unwrap();

    assert_eq!(loaded.bars.len(), 5_250);
    assert!(!loaded.cut);
    assert_eq!(loaded.price_change_dates, vec![20260110]);
    assert!(loaded
        .bars
        .windows(2)
        .all(|w| w[0].start_us < w[1].start_us));
    assert_eq!(loaded.bars[0].start_us, records[0].start_us);
    assert_eq!(loaded.bars[5_249].start_us, records[5_249].start_us);
    assert!((loaded.bars[0].bar.open - 100.0).abs() < 1e-12);
}

#[test]
fn v3_intraday_atr_stops_are_ca_segmented_and_cut_invariant() {
    let sq = 915_u32;
    let mut bars = Vec::new();
    let mut state = 13_371_u64;
    let mut next_rand = |max: i64| -> i64 {
        state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
        ((state >> 33) as i64) % max
    };
    let mut price_step = 4_000_i64;
    for day in 0..16_i64 {
        for slot in 0..30_u32 {
            let start_min = 555 + slot * 5;
            let end_min = start_min + 5;
            let open = (price_step + next_rand(41) - 20).max(500);
            let close = (open + next_rand(61) - 30).max(500);
            let high = open.max(close) + 1 + next_rand(20);
            let low = open.min(close) - 1 - next_rand(20);
            price_step = close;
            bars.push(mk_bar(
                day,
                start_min,
                end_min,
                sq,
                open as f64 / 20.0,
                high as f64 / 20.0,
                low as f64 / 20.0,
                close as f64 / 20.0,
            ));
        }
    }
    let split_day = bars[240].trading_day;
    let mut req_val = intraday_request(&["INFY"], "5m", sq);
    req_val["rules"]["trailingStopPct"] = json!(3.0);
    req_val["rules"]["atrPeriod"] = json!(5);
    req_val["rules"]["atrStopMult"] = json!(1.5);
    req_val["rules"]["atrTargetMult"] = json!(2.5);
    req_val["rules"]["atrTrailingMult"] = json!(2.0);
    req_val["rules"]["breakevenTriggerPct"] = json!(1.5);
    req_val["rules"]["breakevenOffsetPct"] = json!(0.1);
    let req = admitted(req_val);
    let mut src = MadeUpIntraday::default();
    src.bars.insert("INFY".to_string(), bars.clone());
    src.price_changes
        .insert("INFY".to_string(), vec![split_day]);
    let full = run_symbol(&src, &req, &target("INFY"), &AtomicBool::new(false)).unwrap();
    assert_eq!(full.result.status, SymbolStatusV1::Tested);
    let cuts = [25, 60, 95, 140, 180, 220, 250, 285, 320, 360, 410, 455];
    for cut in cuts {
        let mut cut_src = MadeUpIntraday::default();
        cut_src
            .bars
            .insert("INFY".to_string(), bars[..cut].to_vec());
        cut_src
            .price_changes
            .insert("INFY".to_string(), vec![split_day]);
        let cut_run = run_symbol(&cut_src, &req, &target("INFY"), &AtomicBool::new(false)).unwrap();
        let cut_last_us = bars[cut - 1].start_us;
        let expected: Vec<&TradeV1> = full
            .trades
            .iter()
            .filter(|t| t.return_pct.is_some() && t.exit_time_us.unwrap() <= cut_last_us)
            .collect();
        let got: Vec<&TradeV1> = cut_run
            .trades
            .iter()
            .filter(|t| t.return_pct.is_some())
            .collect();
        assert_eq!(got, expected, "intraday V3 cut {cut}");
    }
}

#[test]
fn ict_smt_div_intraday_aligns_by_start_us_and_skips_missing_peer_bar() {
    let sq = 915_u32;
    let prim_rows = [
        (200.0, 201.0, 198.0, 199.0),
        (199.0, 200.0, 195.0, 196.0),
        (196.0, 197.0, 190.0, 192.0), // low #1 = 190
        (192.0, 198.0, 191.0, 197.0),
        (197.0, 200.0, 196.0, 199.0),
        (199.0, 199.0, 193.0, 194.0),
        (194.0, 195.0, 185.0, 188.0), // low #2 = 185 (LL)
        (188.0, 192.0, 187.0, 191.0), // confirm #2 -> SMT+ fires
        (191.0, 196.0, 190.0, 195.0),
        (195.0, 205.0, 194.0, 204.0),
    ];
    let peer_rows = [
        (100.0, 101.0, 98.0, 99.0),
        (99.0, 100.0, 95.0, 96.0),
        (96.0, 97.0, 88.0, 92.0), // peer low #1 = 88
        (92.0, 98.0, 91.0, 97.0),
        (97.0, 100.0, 96.0, 99.0),
        (99.0, 99.0, 94.0, 95.0),
        (95.0, 96.0, 90.0, 93.0), // peer low #2 = 90 (HL -> bullish SMT!)
        (93.0, 97.0, 92.0, 96.0),
        (96.0, 99.0, 95.0, 98.0),
        (98.0, 103.0, 97.0, 102.0),
    ];
    let prim_bars: Vec<IntradayBar> = prim_rows
        .iter()
        .enumerate()
        .map(|(i, &(o, h, l, c))| {
            let start = 555 + (i as u32) * 5;
            mk_bar(0, start, start + 5, sq, o, h, l, c)
        })
        .collect();
    let peer_bars: Vec<IntradayBar> = peer_rows
        .iter()
        .enumerate()
        .map(|(i, &(o, h, l, c))| {
            let start = 555 + (i as u32) * 5;
            mk_bar(0, start, start + 5, sq, o, h, l, c)
        })
        .collect();

    let mut req_val = intraday_request(&["INFY"], "5m", sq);
    req_val["entry"] = expression(compare(
        "eq",
        json!({ "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 2, "rightLen": 1 }),
        number(1.0),
    ));
    req_val["exit"] = json!(null);
    req_val["secondarySymbol"] = json!({ "exchange": "NSE", "symbol": "BANKNIFTY" });
    req_val["rules"] = json!({ "targetPct": 2.0, "costPctPerSide": 0.1, "tradeAmount": 100_000.0 });
    let req = admitted(req_val);
    let limits = RunLimits {
        workers: 1,
        kept_trades: MAX_KEPT_TRADES,
    };

    let mut full_src = MadeUpIntraday::default();
    full_src.bars.insert("INFY".to_string(), prim_bars.clone());
    full_src
        .bars
        .insert("BANKNIFTY".to_string(), peer_bars.clone());
    let (complete_full, _) = run_symbols(&full_src, &req, limits, &AtomicBool::new(false), |_| {});
    assert_eq!(complete_full.symbols.tested, 1);
    assert_eq!(complete_full.figures.closed_trades, 1);

    // Drop peer bar at index 6 (exact start_us missing): zero forward-fill => 0 trades.
    let mut gap_src = MadeUpIntraday::default();
    gap_src.bars.insert("INFY".to_string(), prim_bars);
    gap_src.bars.insert(
        "BANKNIFTY".to_string(),
        peer_bars
            .into_iter()
            .enumerate()
            .filter(|(i, _)| *i != 6)
            .map(|(_, b)| b)
            .collect(),
    );
    let (complete_gap, _) = run_symbols(&gap_src, &req, limits, &AtomicBool::new(false), |_| {});
    assert_eq!(complete_gap.symbols.tested, 1);
    assert_eq!(complete_gap.figures.closed_trades, 0);
    assert_eq!(complete_gap.figures.open_at_end, 0);
    assert_eq!(complete_gap.unclosed_day_trades, 0);
}
