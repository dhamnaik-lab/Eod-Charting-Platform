// Tests of the intraday scan (scanner roadmap, phase 7).
//
// All data is made up. It is stored through the app's own imports, so the scan
// reads the same files an import or a live feed leaves behind.

use super::*;
use crate::database::intraday_bar_import::{import_bar_csv, BarImportRequest};
use crate::database::intraday_bar_refresh::SameTimePolicy;
use crate::database::intraday_settings_store::write_intraday_settings;
use crate::database::intraday_tick_csv::TickCsvOptions;
use crate::database::intraday_time::{DailyBarsUse, IntradaySettings, SessionFilter, SessionHours};
use crate::database::live_tick_join::tests::{
    database, feed, import, open, trade, TestDatabase, OCT_1, SECOND,
};
use crate::database::price_store_operation_lock::test_price_store_scope;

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
        opening_range_minutes: 15,
        volume_factor_percent: 200,
        volume_average_bars: 10,
        within_bars,
    }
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
                found.rule_id,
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
        report.not_evaluated[0].rule_id,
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
    assert!(refused(&|input| input.time_frame = "1m".to_string()).contains("5m or 15m"));
    assert!(refused(&|input| input.rules.clear()).contains("at least one"));
    assert!(refused(&|input| input.rules = vec!["close > 5".to_string()]).contains("Unknown"));
    assert!(refused(&|input| input.opening_range_minutes = 0).contains("opening range"));
    assert!(refused(&|input| input.within_bars = Some(0)).contains("newest"));
    // A database without intraday data gives an empty report, not an error.
    let report = scan(&target, &good, OPEN);
    assert_eq!((report.targets, report.scanned), (0, 0));
}

/// Run by hand: `cargo test --release -- --ignored --nocapture measure_a_scan`.
#[test]
#[ignore = "measures time, proves nothing"]
fn measure_a_scan_of_500_symbols() {
    let _scope = test_price_store_scope();
    let target = many_symbols(500);
    for workers in [1, 2, 4, 8] {
        let report = scan_with(
            &target,
            &input("5m", &IntradayRule::ALL, None),
            OPEN + DAY + 200 * MINUTE,
            workers,
        );
        eprintln!(
            "{workers} workers: {} symbols, {} matches, {} ms",
            report.scanned,
            report.matches.len(),
            report.elapsed_ms
        );
    }
}
