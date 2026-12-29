// Tests of the intraday scan (scanner roadmap, phase 7).
//
// All data is made up. It is stored through the app's own imports, so the scan
// reads the same files an import or a live feed leaves behind.

use super::*;
use crate::database::intraday_bar_import::{import_bar_csv, BarImportRequest};
use crate::database::intraday_bar_refresh::SameTimePolicy;
use crate::database::intraday_scan_own_signals::tests::{average, close, level, own};
use crate::database::intraday_settings_store::write_intraday_settings;
use crate::database::intraday_tick_csv::TickCsvOptions;
use crate::database::intraday_time::{DailyBarsUse, IntradaySettings, SessionFilter, SessionHours};
use crate::database::live_tick_join::tests::{
    database, feed, import, open, trade, TestDatabase, OCT_1, SECOND,
};
use crate::database::price_store_operation_lock::test_price_store_scope;
use crate::native_scanner::candlestick_patterns::{
    detect_at, CandleProps, SUPPORTED_CANDLESTICK_PATTERN_IDS,
};
use crate::native_scanner::reader::NativeBar;

pub(crate) const MINUTE: i64 = 60 * SECOND;
const DAY: i64 = 1_440 * MINUTE;
/// 09:15 on 1 October 2026 at UTC+5:30.
pub(crate) const OPEN: i64 = OCT_1 + 225 * MINUTE;
const SESSION_MINUTES: i64 = 375;

/// Trading hours of 09:15 to 15:30 at UTC+5:30. The core ships no such hours:
/// here they are settings, as a user would save them.
fn day_session() -> IntradaySettings {
    IntradaySettings {
        filtering: SessionFilter::DaySessionOnly,
        day_session: SessionHours {
            start_minute: 9 * 60 + 15,
            end_minute: 15 * 60 + 30,
        },
        daily_bars_use: DailyBarsUse::ExchangeTime,
        ..IntradaySettings::neutral(330)
    }
}

pub(crate) fn with_hours() -> TestDatabase {
    let target = database();
    write_intraday_settings(&target.connection, None, &day_session()).unwrap();
    target
}

/// One minute of a symbol: `(start, open, high, low, close, volume)`.
type Minute = (i64, i64, i64, i64, i64, u64);

fn import_minutes(target: &TestDatabase, exchange: &str, symbol: &str, minutes: &[Minute]) {
    let mut text = "symbol,timestamp,open,high,low,close,volume\n".to_string();
    for (start_us, open, high, low, close, volume) in minutes {
        let time = chrono::DateTime::from_timestamp_micros(*start_us).unwrap();
        text.push_str(&format!(
            "{symbol},{},{open},{high},{low},{close},{volume}\n",
            time.format("%Y-%m-%d %H:%M:%S")
        ));
    }
    let sources = tempfile::tempdir().unwrap();
    let csv_path = sources.path().join("bars.csv");
    std::fs::write(&csv_path, text).unwrap();
    import_bar_csv(
        target.root(),
        &target.connection,
        &BarImportRequest {
            csv_path,
            exchange: exchange.to_string(),
            options: TickCsvOptions {
                symbol: None,
                file_utc_offset_minutes: 0,
                size_decimals: 0,
            },
            same_time: SameTimePolicy::Replace,
            sparse_minutes_confirmed: true,
        },
        &AtomicBool::new(false),
        &mut |_| {},
    )
    .unwrap();
}

/// Minutes that all trade one price.
fn flat(start_us: i64, count: i64, price: i64, volume: u64) -> Vec<Minute> {
    (0..count)
        .map(|at| (start_us + at * MINUTE, price, price, price, price, volume))
        .collect()
}

/// A made-up walk of one session. The seed names it.
fn walk(start_us: i64, count: i64, mut seed: u64) -> Vec<Minute> {
    let mut random = move |below: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % below
    };
    let mut price = 1_000_i64;
    (0..count)
        .map(|at| {
            let open = price;
            price += random(9) as i64 - 4;
            let high = open.max(price) + random(3) as i64;
            let low = open.min(price) - random(3) as i64;
            // Now and then a minute trades far more than the others.
            let heavy = if random(40) == 0 { 20 } else { 1 };
            (
                start_us + at * MINUTE,
                open,
                high,
                low,
                price,
                (1 + random(900)) * heavy,
            )
        })
        .collect()
}

pub(crate) fn input(
    time_frame: &str,
    rules: &[IntradayRule],
    within_bars: Option<u32>,
) -> IntradayScanInput {
    IntradayScanInput {
        version: INTRADAY_SCAN_VERSION,
        time_frame: time_frame.to_string(),
        targets: None,
        rules: rules.iter().map(|rule| rule.id().to_string()).collect(),
        own_rules: Vec::new(),
        opening_range_minutes: 15,
        volume_factor_percent: 200,
        volume_average_bars: 10,
        within_bars,
    }
}

/// The nine rules and all candle patterns.
pub(crate) fn with_candles(mut input: IntradayScanInput) -> IntradayScanInput {
    input
        .rules
        .extend(SUPPORTED_CANDLESTICK_PATTERN_IDS.map(str::to_string));
    input
}

/// And the four signals.
pub(crate) fn with_signals(mut input: IntradayScanInput) -> IntradayScanInput {
    input
        .rules
        .extend(Signal::ALL.map(|signal| signal.id().to_string()));
    input
}

/// And rules of the user.
pub(crate) fn with_own(mut input: IntradayScanInput, rules: &[OwnRule]) -> IntradayScanInput {
    input.rules.extend(rules.iter().map(|rule| rule.id.clone()));
    input.own_rules.extend_from_slice(rules);
    input
}

/// A few of them: two averages, an RSI, and one that wants 2,000 bars.
pub(crate) fn some_own_rules() -> Vec<OwnRule> {
    vec![
        own(
            "fast",
            "crosses_above",
            average("ema", 9),
            average("ema", 21),
        ),
        own("rsi", "greater_than", average("rsi", 14), level(60.0)),
        own("below", "crosses_below", close(), average("sma", 30)),
        own("long", "less_than", close(), average("ema", 200)),
    ]
}

fn is_own(found: &IntradayScanMatch) -> bool {
    found.rule_id.starts_with(OWN_RULE_PREFIX)
}

fn is_candle(found: &IntradayScanMatch) -> bool {
    found.rule_id.starts_with("candle_")
}

fn is_signal(found: &IntradayScanMatch) -> bool {
    found.rule_id.starts_with("signal_")
}

pub(crate) fn scan(
    target: &TestDatabase,
    input: &IntradayScanInput,
    now_us: i64,
) -> IntradayScanReport {
    scan_with(target, input, now_us, 1)
}

fn scan_with(
    target: &TestDatabase,
    input: &IntradayScanInput,
    now_us: i64,
    workers: usize,
) -> IntradayScanReport {
    let root = target.root().to_path_buf();
    run_intraday_scan(
        &root,
        &|| Ok(open(&root)),
        input,
        ScanClock::Wall(now_us),
        workers,
        &AtomicBool::new(false),
        &mut |_| {},
    )
    .unwrap()
}

/// Symbol, rule and the minute after 09:15 of 1 October at which the bar starts.
fn found(report: &IntradayScanReport) -> Vec<(&str, &str, i64)> {
    report
        .matches
        .iter()
        .map(|found| {
            (
                found.symbol.as_str(),
                found.rule_id.as_ref(),
                (found.bar_start_us - OPEN) / MINUTE,
            )
        })
        .collect()
}

#[test]
fn a_break_of_the_opening_range_is_found_on_the_bar_that_closes_above_it() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    // The range of 09:15 to 09:30 is 98 to 102. At 10:00 price goes to 103.
    let mut minutes: Vec<Minute> = (0..15)
        .map(|at| (OPEN + at * MINUTE, 100, 102, 98, 100, 10))
        .collect();
    minutes.extend(flat(OPEN + 15 * MINUTE, 30, 100, 10));
    minutes.extend(flat(OPEN + 45 * MINUTE, 20, 103, 10));
    import_minutes(&target, "X", "ABC", &minutes);
    // An early trade before the session must not move the range.
    import_minutes(&target, "X", "ABC", &flat(OPEN - 5 * MINUTE, 1, 500, 10));

    let report = scan(
        &target,
        &input(
            "5m",
            &[
                IntradayRule::OpeningRangeHigh,
                IntradayRule::OpeningRangeLow,
            ],
            None,
        ),
        OPEN + 65 * MINUTE,
    );
    assert_eq!(
        found(&report),
        vec![("ABC", "intraday_opening_range_high", 45)]
    );
    let hit = &report.matches[0];
    assert_eq!((hit.close, hit.level), (103.0, Some(102.0)));
    assert_eq!((hit.volume, hit.direction), (50.0, "bullish"));
    assert!(!hit.from_ticks);
    assert_eq!(
        report.exchanges,
        vec![IntradayScanExchange {
            exchange: "X".to_string(),
            trading_day: "2026-10-01".to_string(),
            last_bar_end_us: OPEN + 65 * MINUTE,
        }]
    );
    // Fifteen minutes later it is no longer news.
    for (within, count) in [(3, 0), (4, 1)] {
        let recent = scan(
            &target,
            &input("5m", &[IntradayRule::OpeningRangeHigh], Some(within)),
            OPEN + 65 * MINUTE,
        );
        assert_eq!(recent.matches.len(), count, "within {within} bars");
    }
}

#[test]
fn the_bar_that_is_still_forming_is_never_judged() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    // The last three minutes break the day's high inside an open 5-minute bar.
    let mut minutes = flat(OPEN, 30, 100, 10);
    minutes.extend(flat(OPEN + 30 * MINUTE, 3, 120, 10));
    import_minutes(&target, "X", "ABC", &minutes);
    let request = input("5m", &[IntradayRule::DayHigh], None);
    let forming = scan(&target, &request, OPEN + 33 * MINUTE);
    assert_eq!(found(&forming), vec![]);
    assert_eq!(forming.exchanges[0].last_bar_end_us, OPEN + 30 * MINUTE);
    // The wall clock alone does not close it: the data stops in its middle.
    assert_eq!(found(&scan(&target, &request, OPEN + 50 * MINUTE)), vec![]);
    // A later trade of another symbol of the exchange does.
    import_minutes(&target, "X", "XYZ", &flat(OPEN, 36, 50, 10));
    let closed = scan(&target, &request, OPEN + 50 * MINUTE);
    assert_eq!(found(&closed), vec![("ABC", "intraday_day_high", 30)]);
    // The clock of another exchange name says nothing about this one.
    let other = with_hours();
    import_minutes(&other, "X", "ABC", &minutes);
    import_minutes(&other, "Y", "XYZ", &flat(OPEN, 36, 50, 10));
    assert_eq!(found(&scan(&other, &request, OPEN + 50 * MINUTE)), vec![]);
}

#[test]
fn the_last_bar_of_a_session_is_closed_by_the_clock_on_the_wall() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    let mut minutes = flat(OPEN, SESSION_MINUTES - 5, 100, 10);
    minutes.extend(flat(OPEN + (SESSION_MINUTES - 5) * MINUTE, 5, 90, 10));
    import_minutes(&target, "X", "ABC", &minutes);
    let end_us = OPEN + SESSION_MINUTES * MINUTE;
    let request = input("15m", &[IntradayRule::DayLow], Some(1));
    let report = scan(&target, &request, end_us + SECOND);
    assert_eq!(
        found(&report),
        vec![("ABC", "intraday_day_low", SESSION_MINUTES - 15)]
    );
}

#[test]
fn yesterday_is_the_last_day_with_bars_and_a_split_stops_the_comparison() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    target
        .connection
        .execute_batch(
            "CREATE TABLE corporate_actions (
               symbol TEXT, exchange TEXT, effective_date TEXT, factor REAL
             );
             INSERT INTO corporate_actions VALUES
               ('SPL', 'X', '2026-10-05', 0.5),
               ('ABC', 'X', '2026-10-01', 0.5),
               ('DIV', 'X', '2026-10-05', 1.0);",
        )
        .unwrap();
    // Thursday trades 100 to 110, and Monday, after a weekend, opens at 111.
    let monday = OPEN + 4 * DAY;
    for symbol in ["ABC", "SPL", "DIV"] {
        let mut minutes = flat(OPEN, 10, 100, 10);
        minutes.extend(flat(OPEN + 10 * MINUTE, 10, 110, 10));
        minutes.extend(flat(OPEN + 20 * MINUTE, 10, 105, 10));
        minutes.extend(flat(monday, 10, 111, 10));
        import_minutes(&target, "X", symbol, &minutes);
    }
    let report = scan(
        &target,
        &input(
            "5m",
            &[IntradayRule::PreviousDayHigh, IntradayRule::DayHigh],
            None,
        ),
        monday + 10 * MINUTE,
    );
    let hits: Vec<_> = report
        .matches
        .iter()
        .map(|found| (found.symbol.as_str(), found.level))
        .collect();
    assert_eq!(hits, vec![("ABC", Some(110.0)), ("DIV", Some(110.0))]);
    assert_eq!(report.not_evaluated.len(), 1);
    assert_eq!(report.not_evaluated[0].symbol, "SPL");
    assert_eq!(
        report.not_evaluated[0].rule_id.as_deref(),
        Some("intraday_previous_day_high")
    );
    assert!(report.not_evaluated[0].message.contains("2026-10-05"));
}

#[test]
fn a_symbol_without_todays_trades_is_named_and_never_shown_as_a_match() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    let mut old = flat(OPEN, 10, 100, 10);
    old.extend(flat(OPEN + 10 * MINUTE, 10, 200, 10));
    import_minutes(&target, "X", "OLD", &old);
    import_minutes(&target, "X", "NEW", &flat(OPEN + DAY, 20, 100, 10));
    let mut request = input("5m", &[IntradayRule::DayHigh], None);
    request.targets = Some(
        ["new", "OLD", "NONE", "OLD"]
            .map(|symbol| IntradayScanTarget {
                exchange: "x".to_string(),
                symbol: symbol.to_string(),
            })
            .to_vec(),
    );
    let report = scan(&target, &request, OPEN + DAY + 20 * MINUTE);
    assert_eq!((report.targets, report.scanned), (3, 1));
    assert_eq!(found(&report), vec![]);
    assert_eq!(
        report
            .skipped
            .iter()
            .map(|skip| (skip.symbol.as_str(), skip.reason))
            .collect::<Vec<_>>(),
        vec![
            ("NONE", IntradaySkipReason::NoBars),
            ("OLD", IntradaySkipReason::OlderDay)
        ]
    );
}

#[test]
fn bars_built_from_other_ticks_are_skipped_and_named() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    let feed = feed(&[("X", "ABC")]);
    let trades: Vec<_> = (0..600)
        .map(|index| trade(0, OPEN + index * 2 * SECOND, 10_000 + index, 1))
        .collect();
    import(&target, &feed, &trades);
    let request = input("5m", &[IntradayRule::DayHigh], None);
    let report = scan(&target, &request, OPEN + 20 * MINUTE);
    assert_eq!(report.scanned, 1);
    assert!(!report.matches.is_empty());
    assert!(report.matches.iter().all(|found| found.from_ticks));
    target
        .connection
        .execute(
            "UPDATE intraday_partition_state SET source_fingerprint = 'older' WHERE store = 'bars_1m'",
            [],
        )
        .unwrap();
    let report = scan(&target, &request, OPEN + 20 * MINUTE);
    assert_eq!(report.scanned, 0);
    assert_eq!(report.matches, vec![]);
    assert_eq!(report.skipped[0].reason, IntradaySkipReason::BarsNotCurrent);
}

fn many_symbols(count: u64) -> TestDatabase {
    let target = with_hours();
    for index in 0..count {
        let mut minutes = walk(OPEN, SESSION_MINUTES, 77 + index * 13);
        minutes.extend(walk(OPEN + DAY, 200, 1_077 + index * 13));
        import_minutes(&target, "X", &format!("S{index:03}"), &minutes);
    }
    target
}

#[test]
fn the_report_is_the_same_for_any_number_of_workers_and_progress_moves() {
    let _scope = test_price_store_scope();
    let target = many_symbols(12);
    let request = input("5m", &IntradayRule::ALL, None);
    let now_us = OPEN + DAY + 200 * MINUTE;
    let mut first = scan_with(&target, &request, now_us, 1);
    first.elapsed_ms = 0;
    assert_eq!((first.targets, first.scanned), (12, 12));
    assert_eq!(first.failed, vec![]);
    for rule in IntradayRule::ALL {
        assert!(
            first.matches.iter().any(|found| found.rule_id == rule.id()),
            "{rule:?} never fired"
        );
    }
    for workers in [2, 4, 8] {
        let mut other = scan_with(&target, &request, now_us, workers);
        other.elapsed_ms = 0;
        assert_eq!(other, first, "{workers} workers");
    }
    let root = target.root().to_path_buf();
    let mut steps = Vec::new();
    run_intraday_scan(
        &root,
        &|| Ok(open(&root)),
        &request,
        ScanClock::Wall(now_us),
        3,
        &AtomicBool::new(false),
        &mut |progress| steps.push((progress.done, progress.total)),
    )
    .unwrap();
    assert_eq!((steps[0], steps[steps.len() - 1]), ((0, 12), (12, 12)));
    assert!(steps.windows(2).all(|pair| pair[0].0 < pair[1].0));
}

#[test]
fn a_scan_judges_the_bars_a_chart_shows_and_no_earlier_answer_changes() {
    let _scope = test_price_store_scope();
    let target = many_symbols(3);
    let whole = scan(
        &target,
        &input("15m", &IntradayRule::ALL, None),
        OPEN + DAY + 200 * MINUTE,
    );
    // Every match lies on a bar of the chart's own read, with its close.
    let clock = DailyBarClock {
        settings: day_session(),
        pc_utc_offset_minutes: 0,
    };
    for found in &whole.matches {
        let page = read_intraday_history_with(
            target.root(),
            &target.connection,
            &IntradayHistoryInput {
                version: INTRADAY_HISTORY_VERSION,
                symbol: found.symbol.clone(),
                exchange: found.exchange.clone(),
                time_frame: "15m".to_string(),
                from_us: found.bar_start_us,
                to_us: found.bar_start_us + 1,
                limit: 1,
                before: None,
                renko: None,
            },
            &clock,
            read_spike_filter(&target.connection).unwrap(),
            IntradayHistoryLimits::CONTRACT,
        )
        .unwrap();
        assert_eq!(page.bars[0].end_us, found.bar_end_us);
        let scale = f64::from(page.metadata.price_scale.unwrap());
        assert_eq!(page.bars[0].close as f64 / scale, found.close);
    }
    // Scanned as of any earlier time, the matches up to then are the same.
    for minutes in [45, 100, 137, 180] {
        let now_us = OPEN + DAY + minutes * MINUTE;
        let earlier = scan(&target, &input("15m", &IntradayRule::ALL, None), now_us);
        let expected: Vec<_> = whole
            .matches
            .iter()
            .filter(|found| found.bar_end_us <= now_us)
            .cloned()
            .collect();
        assert_eq!(earlier.matches, expected, "after {minutes} minutes");
    }
}

#[test]
fn a_cancelled_scan_says_so() {
    let _scope = test_price_store_scope();
    let target = many_symbols(1);
    let root = target.root().to_path_buf();
    let report = run_intraday_scan(
        &root,
        &|| Ok(open(&root)),
        &input("5m", &IntradayRule::ALL, None),
        ScanClock::Wall(OPEN + DAY + 200 * MINUTE),
        2,
        &AtomicBool::new(true),
        &mut |_| {},
    )
    .unwrap();
    assert!(report.cancelled);
    assert_eq!((report.targets, report.scanned), (1, 0));
}

#[test]
fn a_wrong_request_is_refused_before_anything_is_read() {
    let target = database();
    let root = target.root().to_path_buf();
    let good = input("5m", &[IntradayRule::DayHigh], Some(1));
    let refused = |change: &dyn Fn(&mut IntradayScanInput)| {
        let mut wrong = good.clone();
        change(&mut wrong);
        run_intraday_scan(
            &root,
            &|| panic!("a wrong request must not open the database"),
            &wrong,
            ScanClock::Wall(OPEN),
            1,
            &AtomicBool::new(false),
            &mut |_| {},
        )
        .unwrap_err()
    };
    assert!(refused(&|input| input.version = 2).contains("version"));
    assert!(refused(&|input| input.time_frame = "30s".to_string()).contains("1 minute to 4 hours"));
    assert!(refused(&|input| input.rules.clear()).contains("at least one"));
    assert!(refused(&|input| input.rules = vec!["close > 5".to_string()]).contains("Unknown"));
    assert!(refused(&|input| input.opening_range_minutes = 0).contains("opening range"));
    assert!(refused(&|input| input.within_bars = Some(0)).contains("newest"));
    // A database without intraday data gives an empty report, not an error.
    let report = scan(&target, &good, OPEN);
    assert_eq!((report.targets, report.scanned), (0, 0));
}

/// `count` days of a made-up symbol from 1 October on, each with its own walk.
fn walked_days(days: std::ops::Range<i64>, seed: u64) -> Vec<Minute> {
    days.flat_map(|day| walk(OPEN + day * DAY, SESSION_MINUTES, seed + day as u64 * 101))
        .collect()
}

/// Every stored bar as a chart holds it, and where each starts.
fn bars_of_a_chart(
    target: &TestDatabase,
    symbol: &str,
    time_frame: &str,
) -> (Vec<i64>, Vec<NativeBar>) {
    let clock = DailyBarClock {
        settings: day_session(),
        pc_utc_offset_minutes: 0,
    };
    let page = read_intraday_history_with(
        target.root(),
        &target.connection,
        &IntradayHistoryInput {
            version: INTRADAY_HISTORY_VERSION,
            symbol: symbol.to_string(),
            exchange: "X".to_string(),
            time_frame: time_frame.to_string(),
            from_us: 0,
            to_us: OPEN + 2_000 * DAY,
            limit: MAX_INTRADAY_PAGE_BARS,
            before: None,
            renko: None,
        },
        &clock,
        read_spike_filter(&target.connection).unwrap(),
        IntradayHistoryLimits::CONTRACT,
    )
    .unwrap();
    let price = |units: i64| units as f64 / f64::from(page.metadata.price_scale.unwrap());
    let bars: Vec<NativeBar> = page
        .bars
        .iter()
        .map(|bar| NativeBar {
            date: 0,
            open: price(bar.open),
            high: price(bar.high),
            low: price(bar.low),
            close: price(bar.close),
            prev_close: None,
            volume: 0.0,
            open_interest: 0.0,
        })
        .collect();
    (page.bars.iter().map(|bar| bar.start_us).collect(), bars)
}

/// The candles and signals a chart with every stored bar has from `from_us` on:
/// rule, start and close.
fn marks_of_a_chart(
    target: &TestDatabase,
    symbol: &str,
    time_frame: &str,
    from_us: i64,
) -> Vec<(String, i64, f64)> {
    let (starts, bars) = bars_of_a_chart(target, symbol, time_frame);
    let day = starts.partition_point(|&start_us| start_us < from_us);
    let props = CandleProps::compute(&bars);
    let mut marks = Vec::new();
    for index in day..bars.len() {
        for id in SUPPORTED_CANDLESTICK_PATTERN_IDS {
            if detect_at(id, &props, &bars, index) == Some(true) {
                marks.push((id.to_string(), starts[index], bars[index].close));
            }
        }
    }
    let signals = Signals::new(&bars);
    for signal in Signal::ALL {
        for hit in signals.hits(signal, day..bars.len(), 1.0) {
            marks.push((
                signal.id().to_string(),
                starts[hit.bar],
                bars[hit.bar].close,
            ));
        }
    }
    marks.sort_by(|left, right| (left.1, &left.0).cmp(&(right.1, &right.0)));
    marks
}

fn marks_found(report: &IntradayScanReport) -> Vec<(String, i64, f64)> {
    let mut found: Vec<_> = report
        .matches
        .iter()
        .filter(|found| is_candle(found) || is_signal(found))
        .map(|found| (found.rule_id.to_string(), found.bar_start_us, found.close))
        .collect();
    found.sort_by(|left, right| (left.1, &left.0).cmp(&(right.1, &right.0)));
    found
}

#[test]
fn a_scan_finds_the_candles_and_signals_a_chart_with_all_bars_has_on_that_day() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    // Sixty days hold 420 bars of an hour, over three months of bar files. The
    // scan reads the 300 bars before the last day.
    import_minutes(&target, "X", "ABC", &walked_days(0..60, 5));
    let day = OPEN + 59 * DAY;
    let now_us = day + SESSION_MINUTES * MINUTE;
    let mut rules = BTreeSet::new();
    for time_frame in ["1m", "3m", "5m", "7m", "15m", "30m", "45m", "1h"] {
        let request = with_signals(with_candles(input(time_frame, &[], None)));
        let report = scan(&target, &request, now_us);
        assert_eq!(report.time_frame, time_frame);
        assert_eq!(report.not_evaluated, vec![], "{time_frame}");
        assert_eq!(report.matches_left_out, 0);
        let marks = marks_of_a_chart(&target, "ABC", time_frame, day);
        assert!(!marks.is_empty(), "{time_frame}");
        assert_eq!(marks_found(&report), marks, "{time_frame}");
        rules.extend(marks.into_iter().map(|mark| mark.0));
    }
    assert!(rules.len() > 20, "only {rules:?}");
    for signal in Signal::ALL {
        assert!(rules.contains(signal.id()), "{signal:?} never came");
    }
}

#[test]
fn any_length_from_a_minute_to_four_hours_is_scanned_on_the_bars_of_the_chart() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    import_minutes(&target, "X", "ABC", &walked_days(0..2, 5));
    let now_us = OPEN + DAY + SESSION_MINUTES * MINUTE;
    for (asked, told) in [
        ("1m", "1m"),
        ("13m", "13m"),
        ("60m", "1h"),
        ("2h", "2h"),
        ("4h", "4h"),
    ] {
        let report = scan(&target, &input(asked, &IntradayRule::ALL, None), now_us);
        assert_eq!(
            (report.time_frame.as_str(), report.scanned),
            (told, 1),
            "{asked}"
        );
        let (starts, bars) = bars_of_a_chart(&target, "ABC", told);
        for found in &report.matches {
            let bar = starts.binary_search(&found.bar_start_us).unwrap();
            assert_eq!(bars[bar].close, found.close, "{asked}");
        }
    }
    for wrong in ["30s", "100t", "10r", "241m", "5h", "D"] {
        let error = check_intraday_scan_input(&input(wrong, &IntradayRule::ALL, None)).unwrap_err();
        assert!(error.contains("1 minute to 4 hours"), "{wrong}: {error}");
    }
}

#[test]
fn a_short_last_bar_of_a_session_counts_as_one_of_the_newest_bars() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    // The price rises all day, so every hour after the first is a new high.
    // The last hour of 09:15 to 15:30 has only 15 minutes.
    let minutes: Vec<Minute> = (0..SESSION_MINUTES)
        .map(|at| {
            (
                OPEN + at * MINUTE,
                100 + at,
                100 + at,
                100 + at,
                100 + at,
                1,
            )
        })
        .collect();
    import_minutes(&target, "X", "ABC", &minutes);
    let now_us = OPEN + SESSION_MINUTES * MINUTE;
    for (within, starts) in [
        (1, vec![360]),
        (2, vec![360, 300]),
        (3, vec![360, 300, 240]),
    ] {
        let report = scan(
            &target,
            &input("1h", &[IntradayRule::DayHigh], Some(within)),
            now_us,
        );
        let found: Vec<_> = found(&report).iter().map(|found| found.2).collect();
        assert_eq!(found, starts, "the newest {within}");
    }
}

#[test]
fn candles_and_signals_change_nothing_for_the_other_rules_and_no_earlier_answer() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    // One symbol with days before it, and one that starts on the scanned day.
    import_minutes(&target, "X", "OLD", &walked_days(0..4, 5));
    import_minutes(&target, "X", "NEW", &walked_days(3..4, 900));
    let day = OPEN + 3 * DAY;
    let now_us = day + SESSION_MINUTES * MINUTE;
    let alone = scan(&target, &input("5m", &IntradayRule::ALL, None), now_us);
    let request = with_signals(with_candles(input("5m", &IntradayRule::ALL, None)));
    let whole = scan(&target, &request, now_us);
    let others: Vec<_> = whole
        .matches
        .iter()
        .filter(|found| !is_candle(found) && !is_signal(found))
        .cloned()
        .collect();
    assert_eq!(others, alone.matches);
    assert!(whole.matches.len() > alone.matches.len() + 60);
    // The new symbol: its first 14 bars have too few before them.
    let notes: Vec<_> = whole
        .not_evaluated
        .iter()
        .filter(|note| note.rule_id.as_deref() == Some("candle_patterns"))
        .collect();
    assert_eq!(notes.len(), 1);
    assert_eq!(notes[0].symbol, "NEW");
    assert!(notes[0].message.starts_with("The first bars"));
    // Each signal says what it needs.
    for (signal, needed) in Signal::ALL.into_iter().zip([50, 50, 15, 15]) {
        let note = whole
            .not_evaluated
            .iter()
            .find(|note| note.rule_id.as_deref() == Some(signal.id()))
            .unwrap();
        assert_eq!(note.symbol, "NEW");
        assert!(note.message.contains(&format!("fewer than {needed} bars")));
    }
    assert!(whole.matches.iter().any(is_signal));
    let first_of = |symbol: &str| {
        let bars = whole
            .matches
            .iter()
            .filter(|found| is_candle(found) && found.symbol == symbol);
        (bars.map(|found| found.bar_start_us).min().unwrap() - day) / (5 * MINUTE)
    };
    assert!(first_of("OLD") < 14);
    assert!(first_of("NEW") >= 14);
    // Scanned as of any earlier time, the matches up to then are the same.
    for minutes in [40, 75, 120, 230, 300] {
        let now_us = day + minutes * MINUTE;
        let expected: Vec<_> = whole
            .matches
            .iter()
            .filter(|found| found.bar_end_us <= now_us)
            .cloned()
            .collect();
        assert_eq!(
            scan(&target, &request, now_us).matches,
            expected,
            "after {minutes} minutes"
        );
    }
}

#[test]
fn a_gap_over_night_is_a_candle_but_a_split_is_not() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    target
        .connection
        .execute_batch(
            "CREATE TABLE corporate_actions (
               symbol TEXT, exchange TEXT, effective_date TEXT, factor REAL
             );
             INSERT INTO corporate_actions VALUES ('SPL', 'X', '2026-10-02', 2.0);",
        )
        .unwrap();
    // A day that rises slowly from 100 to 137, and a next day far above it.
    let mut minutes: Vec<Minute> = (0..SESSION_MINUTES)
        .map(|at| {
            let price = 1_000 + at;
            (
                OPEN + at * MINUTE,
                price,
                price + 1,
                price - 1,
                price + 1,
                10,
            )
        })
        .collect();
    minutes.extend((0..30).map(|at| {
        let price = 2_000 + at;
        (
            OPEN + DAY + at * MINUTE,
            price,
            price + 1,
            price - 1,
            price + 1,
            10,
        )
    }));
    import_minutes(&target, "X", "GAP", &minutes);
    import_minutes(&target, "X", "SPL", &minutes);
    let mut request = input("5m", &[], None);
    request.rules = vec!["candle_rising_window_bullish".to_string()];
    let report = scan(&target, &request, OPEN + DAY + 30 * MINUTE);
    assert_eq!(
        found(&report),
        vec![("GAP", "candle_rising_window_bullish", 1_440)]
    );
    assert_eq!(report.matches[0].direction, "bullish");
    assert_eq!(report.matches[0].level, None);
    assert_eq!(report.not_evaluated.len(), 1);
    let note = &report.not_evaluated[0];
    assert_eq!(
        (note.symbol.as_str(), note.rule_id.as_deref()),
        ("SPL", Some("candle_patterns"))
    );
    assert!(note.message.starts_with("No bar of the day"));
    assert!(note.message.contains("2026-10-02"));
}

#[test]
fn bars_of_an_earlier_month_that_are_out_of_date_stop_only_the_candles() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    let feed = feed(&[("X", "ABC")]);
    // 30 September and 1 October, a trade every 30 seconds.
    let trades: Vec<_> = (0..240)
        .map(|index| trade(0, OPEN - DAY + index * 30 * SECOND, 10_000 + index % 7, 1))
        .chain((0..240).map(|index| trade(0, OPEN + index * 30 * SECOND, 10_010 + index % 9, 1)))
        .collect();
    import(&target, &feed, &trades);
    // Many days on, only October is read for the day and the one before it.
    let later: Vec<_> = (1..9)
        .flat_map(|day| {
            (0..750).map(move |index| {
                trade(
                    0,
                    OPEN + day * DAY + index * 30 * SECOND,
                    10_020 + index % 11,
                    1,
                )
            })
        })
        .collect();
    import(&target, &feed, &later);
    let now_us = OPEN + 8 * DAY + SESSION_MINUTES * MINUTE;
    let request = with_candles(input("15m", &[IntradayRule::DayHigh], None));
    let good = scan(&target, &request, now_us);
    assert_eq!((good.scanned, good.not_evaluated.len()), (1, 0));
    assert!(good.matches.iter().any(is_candle));
    let changed = target
        .connection
        .execute(
            "UPDATE intraday_partition_state SET source_fingerprint = 'older'
             WHERE store = 'bars_1m' AND last_time_us < ?1",
            [OCT_1],
        )
        .unwrap();
    assert_eq!(changed, 1);
    let report = scan(&target, &request, now_us);
    assert_eq!(report.scanned, 1);
    assert_eq!(
        report.matches,
        good.matches
            .iter()
            .filter(|found| !is_candle(found))
            .cloned()
            .collect::<Vec<_>>()
    );
    assert_eq!(report.not_evaluated.len(), 1);
    assert!(report.not_evaluated[0].message.contains("Rebuild bars"));
}

/// Days that trade one minute in every `every`: few minutes, and still every bar
/// of a longer time frame.
fn thin_days(days: std::ops::Range<i64>, every: i64, seed: u64) -> Vec<Minute> {
    let minutes = SESSION_MINUTES / every;
    let count = (days.end - days.start) * minutes;
    walk(0, count, seed)
        .into_iter()
        .enumerate()
        .map(|(at, (_, open, high, low, close, volume))| {
            let (day, minute) = (at as i64 / minutes, at as i64 % minutes);
            let start_us = OPEN + (days.start + day) * DAY + minute * every * MINUTE;
            // Far above zero, however long the walk is.
            let up = 9_000;
            (start_us, open + up, high + up, low + up, close + up, volume)
        })
        .collect()
}

#[test]
fn a_scan_finds_the_crossings_a_chart_with_all_bars_has() {
    let _scope = test_price_store_scope();
    let mut rules = some_own_rules();
    rules.extend([
        own("slow", "crosses_above", close(), average("ema", 200)),
        own("rsi_slow", "less_than", average("rsi", 100), level(50.0)),
        own("price", "crosses_above", close(), level(10_000.0)),
    ]);
    // 2,000 bars before a day: 80 days of 15 minutes, 334 of an hour, and
    // 1,000 of 4 hours, which is more than the 400 days candles look back. The
    // seeds are ones with which every rule matches in the last 40 days.
    for (time_frame, days, every, seed) in [
        ("15m", 125, 15, 9),
        ("1h", 380, 30, 7),
        ("4h", 1_060, 60, 23),
    ] {
        let target = with_hours();
        import_minutes(&target, "X", "ABC", &thin_days(0..days, every, seed));
        let (starts, bars) = bars_of_a_chart(&target, "ABC", time_frame);
        let marks: Vec<Vec<Hit>> = rules
            .iter()
            .map(|rule| rule.hits(&bars, 1..bars.len(), 1.0))
            .collect();
        let request = with_own(input(time_frame, &[], None), &rules);
        let mut seen = vec![0; rules.len()];
        // Nothing is traded after the last day, so its last bar would stay open.
        for day in (0..days - 1).rev().take(40) {
            let day_us = OPEN + day * DAY;
            let first = starts.partition_point(|&start_us| start_us < day_us);
            let end = starts.partition_point(|&start_us| start_us < day_us + DAY);
            assert!(first > 2_000, "{time_frame} has only {first} bars");
            let of_the_day = |marks: &Vec<Hit>| -> Vec<Hit> {
                let marks = marks.iter().filter(|hit| (first..end).contains(&hit.bar));
                marks.copied().collect()
            };
            // To save time, a day is left out when it shows only what others did.
            let is_new =
                |(marks, seen): (&Vec<Hit>, &i32)| *seen < 3 && !of_the_day(marks).is_empty();
            if day % 10 != 0 && !marks.iter().zip(&seen).any(is_new) {
                continue;
            }
            let report = scan(&target, &request, day_us + SESSION_MINUTES * MINUTE);
            assert_eq!(report.not_evaluated, vec![], "{time_frame}");
            for ((rule, marks), seen) in rules.iter().zip(&marks).zip(&mut seen) {
                let expected = of_the_day(marks);
                let mut found: Vec<_> = report
                    .matches
                    .iter()
                    .filter(|found| found.rule_id == rule.id)
                    .collect();
                found.reverse();
                let name = format!("{} on {time_frame}, day {day}", rule.label);
                assert_eq!(found.len(), expected.len(), "{name}");
                for (found, hit) in found.iter().zip(&expected) {
                    *seen += 1;
                    assert_eq!(found.bar_start_us, starts[hit.bar], "{name}");
                    assert_eq!(found.close, bars[hit.bar].close, "{name}");
                    assert_eq!(found.rule_label.as_ref(), Some(&rule.label));
                    // An average that began too late would show it here.
                    match (found.level, hit.level) {
                        (Some(level), Some(expected)) => assert!((level - expected).abs() < 1e-4),
                        levels => assert_eq!(levels, (None, None), "{name}"),
                    }
                }
            }
        }
        assert!(
            seen.iter().all(|&count| count > 0),
            "{time_frame}: {seen:?}"
        );
    }
}

#[test]
fn an_own_rule_changes_no_other_match_and_no_earlier_answer() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    import_minutes(&target, "X", "OLD", &thin_days(0..100, 5, 5));
    import_minutes(&target, "X", "NEW", &thin_days(99..100, 5, 900));
    let day = OPEN + 99 * DAY;
    let now_us = day + SESSION_MINUTES * MINUTE;
    let others = with_signals(with_candles(input("15m", &IntradayRule::ALL, None)));
    let alone = scan(&target, &others, now_us);
    let rules = some_own_rules();
    let request = with_own(others, &rules);
    let whole = scan(&target, &request, now_us);
    let without_own: Vec<_> = whole
        .matches
        .iter()
        .filter(|found| !is_own(found))
        .cloned()
        .collect();
    assert_eq!(without_own, alone.matches);
    assert!(alone.matches.iter().any(is_candle) && whole.matches.iter().any(is_own));
    // Nor does one own rule change another, although one of them reads far more bars.
    for rule in &rules {
        let one = scan(
            &target,
            &with_own(input("15m", &[], None), std::slice::from_ref(rule)),
            now_us,
        );
        let together: Vec<_> = whole
            .matches
            .iter()
            .filter(|found| found.rule_id == rule.id)
            .cloned()
            .collect();
        assert_eq!(one.matches, together, "{}", rule.label);
    }
    // The new symbol has too few bars, and each rule says how many it needs.
    let notes: Vec<_> = whole
        .not_evaluated
        .iter()
        .filter(|note| note.rule_label.is_some())
        .map(|note| (note.symbol.as_str(), note.rule_id.as_deref().unwrap()))
        .collect();
    assert_eq!(
        notes,
        ["own:fast", "own:rsi", "own:below", "own:long"].map(|id| ("NEW", id))
    );
    assert!(whole
        .not_evaluated
        .iter()
        .any(|note| note.message == "No bar of the day has 200 bars before it."));
    // Scanned as of any earlier time, the matches up to then are the same.
    for minutes in [40, 120, 230, 300] {
        let now_us = day + minutes * MINUTE;
        let expected: Vec<_> = whole
            .matches
            .iter()
            .filter(|found| found.bar_end_us <= now_us)
            .cloned()
            .collect();
        assert_eq!(scan(&target, &request, now_us).matches, expected);
    }
}

#[test]
fn a_longer_history_that_cannot_be_read_stops_only_the_rules_that_look_at_it() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    // From October on. The 300 bars before the last day lie in one month, and
    // the 2,000 of the EMA 200 in three.
    import_minutes(&target, "X", "ABC", &thin_days(0..90, 15, 5));
    let now_us = OPEN + 89 * DAY + SESSION_MINUTES * MINUTE;
    let request = with_own(
        with_candles(input("15m", &[IntradayRule::DayHigh], None)),
        &some_own_rules(),
    );
    let good = scan(&target, &request, now_us);
    assert_eq!(good.not_evaluated, vec![]);
    let changed = target
        .connection
        .execute(
            "UPDATE intraday_partition_state SET source_fingerprint = 'older'
             WHERE store = 'bars_1m' AND last_time_us < ?1",
            [OCT_1 + 31 * DAY],
        )
        .unwrap();
    assert_eq!(changed, 1);
    let report = scan(&target, &request, now_us);
    let others = |report: &IntradayScanReport| -> Vec<IntradayScanMatch> {
        let matches = report.matches.iter();
        matches
            .filter(|found| found.rule_id != "own:long")
            .cloned()
            .collect()
    };
    assert_eq!(others(&report), others(&good));
    assert!(report.matches.iter().any(is_own) && report.matches.iter().any(is_candle));
    assert_eq!(report.not_evaluated.len(), 1);
    let note = &report.not_evaluated[0];
    assert_eq!(
        (note.rule_id.as_deref(), note.rule_label.as_deref()),
        (Some("own:long"), Some("My long"))
    );
    assert!(note.message.contains("Rebuild bars"));
}

#[test]
fn a_cross_at_the_open_counts_but_not_after_a_split() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    target
        .connection
        .execute_batch(
            "CREATE TABLE corporate_actions (
               symbol TEXT, exchange TEXT, effective_date TEXT, factor REAL
             );
             INSERT INTO corporate_actions VALUES ('SPL', 'X', '2026-10-02', 2.0);",
        )
        .unwrap();
    for symbol in ["GAP", "SPL"] {
        let mut minutes = flat(OPEN, 30, 100, 10);
        minutes.extend(flat(OPEN + DAY, 30, 120, 10));
        import_minutes(&target, "X", symbol, &minutes);
    }
    let rule = own("gap", "greater_than", close(), level(110.5));
    let request = with_own(input("5m", &[], None), &[rule]);
    let report = scan(&target, &request, OPEN + DAY + 30 * MINUTE);
    assert_eq!(found(&report), vec![("GAP", "own:gap", 1_440)]);
    assert_eq!(report.matches[0].level, Some(110.5));
    assert_eq!(report.not_evaluated.len(), 1);
    assert_eq!(report.not_evaluated[0].symbol, "SPL");
    assert_eq!(
        report.not_evaluated[0].message,
        "The first bar of the day has no bar before it. A split, bonus or other price change took effect on 2026-10-02, and bars from before it are not used."
    );
}

#[test]
fn own_rules_are_described_once_each_and_no_more_than_the_daily_scan_takes() {
    let rules = some_own_rules();
    let good = with_own(input("5m", &[IntradayRule::DayHigh], None), &rules);
    assert_eq!(check_intraday_scan_input(&good), Ok(()));
    let refused = |change: &dyn Fn(&mut IntradayScanInput)| {
        let mut wrong = good.clone();
        change(&mut wrong);
        check_intraday_scan_input(&wrong).unwrap_err()
    };
    assert_eq!(
        refused(&|input| {
            input.own_rules.pop();
        }),
        "The own signal rule own:long was not described."
    );
    assert!(refused(&|input| {
        input.rules.pop();
    })
    .contains("\"My long\" was not chosen"));
    assert!(refused(&|input| input.own_rules.push(rules[0].clone())).contains("described twice"));
    assert!(refused(&|input| input.own_rules[0].label.clear()).contains("no name"));
    let many: Vec<_> = (0..33)
        .map(|index| own(&index.to_string(), "less_than", close(), level(1.0)))
        .collect();
    let request = |count: usize| with_own(input("5m", &[], None), &many[..count]);
    assert_eq!(check_intraday_scan_input(&request(32)), Ok(()));
    let error = check_intraday_scan_input(&request(33)).unwrap_err();
    assert!(error.contains("at most 32 own signal rules. This one has 33."));
}

#[test]
fn a_request_and_a_match_without_own_rules_have_the_form_they_had() {
    let request = serde_json::json!({
        "version": 1, "timeFrame": "5m", "rules": ["intraday_day_high"],
        "openingRangeMinutes": 15, "volumeFactorPercent": 200, "volumeAverageBars": 10,
    });
    let read: IntradayScanInput = serde_json::from_value(request.clone()).unwrap();
    assert_eq!(read, input("5m", &[IntradayRule::DayHigh], None));
    let mut wrong = request;
    wrong["ownRule"] = serde_json::json!([]);
    assert!(serde_json::from_value::<IntradayScanInput>(wrong).is_err());

    let _scope = test_price_store_scope();
    let target = with_hours();
    let mut minutes = flat(OPEN, 10, 100, 10);
    minutes.extend(flat(OPEN + 10 * MINUTE, 10, 120, 10));
    import_minutes(&target, "X", "ABC", &minutes);
    let rule = own("up", "crosses_above", close(), level(110.0));
    let report = scan(
        &target,
        &with_own(input("5m", &[IntradayRule::DayHigh], None), &[rule]),
        OPEN + 20 * MINUTE,
    );
    let matches = serde_json::to_value(&report.matches).unwrap();
    assert_eq!(matches[0]["ruleId"], "intraday_day_high");
    assert!(matches[0].get("ruleLabel").is_none());
    assert_eq!(matches[1]["ruleId"], "own:up");
    assert_eq!(matches[1]["ruleLabel"], "My up");
    let notes = serde_json::to_value(&report.not_evaluated).unwrap();
    assert_eq!(notes[0]["ruleLabel"], "My up");
}

#[test]
fn too_many_matches_leave_out_the_oldest_and_say_how_many() {
    let _scope = test_price_store_scope();
    let target = many_symbols(2);
    let request = with_candles(input("5m", &IntradayRule::ALL, None));
    let whole = scan(&target, &request, OPEN + DAY + 200 * MINUTE);
    let mut short = whole.clone();
    keep_newest(&mut short, 25);
    assert_eq!(short.matches, whole.matches[..25]);
    assert_eq!(short.matches_left_out, whole.matches.len() - 25);
    keep_newest(&mut short, 25);
    assert_eq!(short.matches_left_out, 0);
}

/// Run by hand: `cargo test --release -- --ignored --nocapture measure_a_scan`.
#[test]
#[ignore = "measures time, proves nothing"]
fn measure_a_scan_of_500_symbols() {
    // Five days, so that candles find their 300 bars before the last one.
    measure_a_scan(500, 5);
}

/// Run by hand, as the one above.
#[test]
#[ignore = "measures time, proves nothing"]
fn measure_a_scan_with_a_long_history() {
    // Forty days hold the 2,000 bars that an EMA 200 looks at.
    measure_a_scan(100, 40);
}

fn measure_a_scan(symbols: u64, days: i64) {
    let _scope = test_price_store_scope();
    let target = with_hours();
    for index in 0..symbols {
        let minutes = walked_days(0..days, 77 + index * 1_013);
        import_minutes(&target, "X", &format!("S{index:03}"), &minutes);
    }
    let rules = input("5m", &IntradayRule::ALL, None);
    for (name, request) in [
        ("nine rules", &rules),
        ("and 44 candles", &with_candles(rules.clone())),
        ("and 4 signals", &with_signals(rules.clone())),
        (
            "and 4 own rules",
            &with_own(rules.clone(), &some_own_rules()),
        ),
    ] {
        let report = scan_with(&target, request, OPEN + days * DAY, 4);
        eprintln!(
            "{name}, 4 workers: {} symbols, {} matches, {} left out, {} ms",
            report.scanned,
            report.matches.len(),
            report.matches_left_out,
            report.elapsed_ms
        );
    }
}
