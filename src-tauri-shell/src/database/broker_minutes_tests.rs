// Tests of storing the 1-minute bars of a broker beside live ticks and
// imported bars. All prices are made up.

use super::*;
use crate::database::broker_daily::asked_period;
use crate::database::intraday_bar_refresh::refresh_intraday_symbol;
use crate::database::intraday_bar_store::read_bar_partition;
use crate::database::intraday_bar_store::{bar_file_months, bar_partition_path};
use crate::database::intraday_format::BAR_FLAG_BUILT_FROM_TICKS;
use crate::database::intraday_maintenance::{delete_intraday_data, DeleteIntradayDataInput};
use crate::database::live_tick_join::tests::{
    database, feed, stored_files, trade, TestDatabase, OCT_1, SECOND,
};
use crate::database::live_tick_join::{has_open_gap, join_live_log};
use crate::database::live_tick_log::{live_log_directory, GapEvent, LiveLogWriter};
use crate::database::price_store_operation_lock::test_price_store_scope;
use eod_broker_host::TradingSession;
use eod_plugin_sdk::live_feed::LiveTradeV1;

const MINUTE: i64 = MICROS_PER_MINUTE;
const ABC: (&str, &str) = ("X", "ABC");

fn owner() -> DaysOwner {
    DaysOwner {
        broker: "played".to_string(),
        name: "Played broker".to_string(),
        adjusted: true,
    }
}

fn clock() -> DailyBarClock {
    DailyBarClock::neutral(330)
}

/// A bar of the broker. `cents` is its price, and its volume is 1,000.
fn past(minute: i64, cents: i64) -> BarRecord {
    let price = cents * 1_000_000;
    BarRecord {
        start_us: OCT_1 + minute * MINUTE,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: 1_000,
        open_interest: 0,
        trade_count: 0,
        flags: BAR_FLAG_IMPORTED,
    }
}

fn store(target: &TestDatabase, bars: &[BarRecord]) -> Result<bool, String> {
    let period = AskedPeriod {
        from_us: OCT_1 - 60 * MINUTE,
        to_us: OCT_1 + 1_440 * MINUTE,
    };
    store_broker_minutes(
        target.root(),
        &target.connection,
        &owner(),
        ABC,
        bars,
        (period, period),
        &clock(),
    )
}

/// The stored bars, as the minute, the price in cents, the volume, and whether
/// ticks made it.
fn stored(target: &TestDatabase) -> Vec<(i64, i64, u64, bool)> {
    let mut all = Vec::new();
    for month in bar_file_months(target.root(), ABC.0, ABC.1).unwrap() {
        let path = bar_partition_path(target.root(), ABC.0, ABC.1, month).unwrap();
        all.extend(read_bar_partition(&path).unwrap().unwrap().1);
    }
    all.iter()
        .map(|bar| {
            (
                (bar.start_us - OCT_1) / MINUTE,
                bar.close / 1_000_000,
                bar.volume,
                bar.flags & BAR_FLAG_BUILT_FROM_TICKS != 0,
            )
        })
        .collect()
}

/// A live log of one connection.
struct Log(LiveLogWriter);

impl Log {
    fn new(target: &TestDatabase, part: u32) -> Self {
        let directory = live_log_directory(target.root()).unwrap();
        std::fs::create_dir_all(&directory).unwrap();
        let feed = feed(&[ABC, ("X", "XYZ")]);
        Self(LiveLogWriter::create(&directory, 7, part, &feed, &[]).unwrap())
    }

    fn trades(&mut self, trades: &[LiveTradeV1]) {
        self.0.trades(1, trades).unwrap();
    }

    fn join(&self, target: &TestDatabase, ends: bool) {
        let path = self.0.path();
        join_live_log(target.root(), &target.connection, path, 0, None, ends).unwrap();
    }
}

fn tick(minute: i64, second: i64, cents: i64) -> LiveTradeV1 {
    trade(0, OCT_1 + minute * MINUTE + second * SECOND, cents, 2)
}

#[test]
fn bars_of_a_broker_fill_only_what_is_missing() {
    let _scope = test_price_store_scope();
    let live = database();
    assert!(store(&live, &[past(1, 50), past(2, 50)]).unwrap());
    assert_eq!(
        stored(&live),
        [(1, 50, 1_000, false), (2, 50, 1_000, false)]
    );
    let files = stored_files(live.root());

    // The same once more changes nothing, and another price for a bar that is
    // there does not replace it.
    assert!(!store(&live, &[past(1, 50), past(2, 50)]).unwrap());
    assert!(!store(&live, &[past(1, 99)]).unwrap());
    assert_eq!(stored_files(live.root()), files);

    // An older and a newer part, over the end of a month.
    let before = -20 * 1_440;
    assert!(store(&live, &[past(before, 40), past(0, 41), past(3, 42)]).unwrap());
    let minutes: Vec<_> = stored(&live).iter().map(|bar| bar.0).collect();
    assert_eq!(minutes, [before, 0, 1, 2, 3]);
}

#[test]
fn a_minute_with_a_part_of_its_ticks_goes_by_the_broker_and_a_full_one_does_not() {
    let _scope = test_price_store_scope();
    let live = database();
    let mut log = Log::new(&live, 0);
    // Connected in the middle of minute 10, and ended in the middle of 13.
    log.trades(&[tick(10, 40, 100), tick(11, 5, 101), tick(12, 5, 102)]);
    log.join(&live, false);
    log.trades(&[tick(13, 20, 103)]);
    log.join(&live, true);
    let all = [past(9, 90), past(10, 91), past(11, 92), past(12, 93)];
    store(&live, &all).unwrap();
    store(&live, &[past(13, 94), past(14, 95)]).unwrap();
    let expected = [
        (9, 90, 1_000, false),
        (10, 91, 1_000, false),
        (11, 101, 2, true),
        (12, 102, 2, true),
        (13, 94, 1_000, false),
        (14, 95, 1_000, false),
    ];
    assert_eq!(stored(&live), expected);

    // A new connection brings more ticks of the same month, so its bars are
    // built again from all ticks. The broker's minutes stay.
    let mut log = Log::new(&live, 1);
    log.trades(&[tick(20, 30, 110), tick(21, 1, 111)]);
    log.join(&live, false);
    let after = [&expected[..], &[(20, 110, 2, true), (21, 111, 2, true)]].concat();
    assert_eq!(stored(&live), after);
    refresh_intraday_symbol(live.root(), &live.connection, ABC.0, ABC.1, &clock()).unwrap();
    assert_eq!(stored(&live), after);
}

#[test]
fn a_bar_that_was_there_before_the_ticks_does_not_give_way_to_a_part() {
    let _scope = test_price_store_scope();
    let live = database();
    // The save of the ticks was held up, and the broker's bars came first.
    store(&live, &[past(10, 91), past(11, 92)]).unwrap();
    let mut log = Log::new(&live, 0);
    log.trades(&[tick(10, 40, 100), tick(11, 5, 101), tick(12, 5, 102)]);
    log.join(&live, false);
    assert_eq!(
        stored(&live),
        [
            (10, 91, 1_000, false),
            (11, 101, 2, true),
            (12, 102, 2, true)
        ]
    );
}

#[test]
fn without_a_bar_of_the_broker_a_part_is_better_than_nothing() {
    let _scope = test_price_store_scope();
    let live = database();
    let mut log = Log::new(&live, 0);
    log.trades(&[tick(10, 40, 100)]);
    log.join(&live, true);
    store(&live, &[past(9, 90)]).unwrap();
    assert_eq!(stored(&live), [(9, 90, 1_000, false), (10, 100, 2, true)]);
}

#[test]
fn what_was_asked_for_is_noted_and_a_gap_is_filled() {
    let _scope = test_price_store_scope();
    let live = database();
    let mut log = Log::new(&live, 0);
    let (lost, back) = (OCT_1 + 11 * MINUTE, OCT_1 + 12 * MINUTE);
    log.trades(&[tick(10, 40, 100)]);
    log.0.gap(GapEvent::Started { start_us: lost }).unwrap();
    log.0.gap(GapEvent::Ended { end_us: back }).unwrap();
    log.join(&live, true);
    let open = |symbol| has_open_gap(&live.connection, "X", symbol, lost, back).unwrap();
    assert!(open("ABC") && open("XYZ"));
    store(&live, &[past(11, 92)]).unwrap();
    assert!(!open("ABC") && open("XYZ"));
    let asked =
        |broker| asked_period(&live.connection, broker, "X", "ABC", BrokerBars::Minutes).unwrap();
    assert_eq!(asked("played").unwrap().from_us, OCT_1 - 60 * MINUTE);
    // Another broker was not asked for anything.
    assert_eq!(asked("other"), None);

    // After a deletion, everything is asked for again.
    let input = DeleteIntradayDataInput {
        version: 1,
        exchange: "X".to_string(),
        symbol: "ABC".to_string(),
        confirm_symbol: "ABC".to_string(),
    };
    std::fs::remove_file(log.0.path()).unwrap();
    delete_intraday_data(live.root(), &live.connection, &input).unwrap();
    assert_eq!(asked("played"), None);
}

#[test]
fn a_symbol_with_decimals_in_its_volume_is_left_as_it_is() {
    let _scope = test_price_store_scope();
    let live = database();
    let csv_path = live.root().join("bars.csv");
    std::fs::write(
        &csv_path,
        "symbol,date,time,open,high,low,close,volume\nABC,2026-10-01,00:01:00,1,1,1,1,0.5\nABC,2026-10-01,00:02:00,1,1,1,1,0.5\n",
    )
    .unwrap();
    use crate::database::intraday_bar_csv::BarCsvOptions;
    use crate::database::intraday_bar_import::{import_bar_csv, BarImportRequest};
    let request = BarImportRequest {
        csv_path,
        exchange: "X".to_string(),
        options: BarCsvOptions {
            symbol: None,
            file_utc_offset_minutes: 0,
            size_decimals: 3,
        },
        same_time: SameTimePolicy::Skip,
        sparse_minutes_confirmed: false,
    };
    let cancel = std::sync::atomic::AtomicBool::new(false);
    let report = import_bar_csv(
        live.root(),
        &live.connection,
        &request,
        &cancel,
        &mut |_| {},
    )
    .unwrap();
    assert_eq!(report.rows_stored, 2, "{:?}", report.rejected);
    let files = stored_files(live.root());
    let problem = store(&live, &[past(5, 50)]).unwrap_err();
    assert!(problem.contains("decimals in its volume"), "{problem}");
    assert_eq!(stored_files(live.root()), files);
}

fn text_bar(time_us: i64) -> BrokerBarV1 {
    BrokerBarV1 {
        time_us,
        open: "10.5".to_string(),
        high: "11".to_string(),
        low: "10".to_string(),
        close: "10.75".to_string(),
        volume: Some(7),
    }
}

#[test]
fn only_minutes_within_the_hours_are_stored_and_a_sunday_is_whole() {
    // Thursday, 1 October 2026, and the hours from 00:10 to 00:20 in UTC.
    let hours = TradingHours {
        utc_offset_minutes: 0,
        sessions: vec![TradingSession {
            start_minute: 10,
            end_minute: 20,
        }],
    };
    let sunday = OCT_1 + 3 * MICROS_PER_DAY;
    let bars = [
        text_bar(OCT_1 + 9 * MINUTE),
        text_bar(OCT_1 + 10 * MINUTE),
        // No full minute.
        text_bar(OCT_1 + 10 * MINUTE + SECOND),
        text_bar(OCT_1 + 20 * MINUTE),
        text_bar(sunday + 700 * MINUTE),
    ];
    let kept = minutes_to_store(&bars, Some(&hours), true);
    let starts: Vec<_> = kept.iter().map(|bar| bar.start_us).collect();
    assert_eq!(starts, [OCT_1 + 10 * MINUTE, sunday + 700 * MINUTE]);
    assert_eq!((kept[0].close, kept[0].volume), (1_075_000_000, 7));
    // Without hours, every full minute counts. Another unit is no volume.
    let kept = minutes_to_store(&bars, None, false);
    assert_eq!((kept.len(), kept[0].volume), (4, 0));
}

#[test]
fn a_day_has_the_date_of_the_brokers_clock() {
    // Midnight in India is 18:30 of the day before in UTC.
    let midnight = OCT_1 - 330 * MINUTE;
    let bars = [text_bar(midnight), text_bar(midnight + MICROS_PER_DAY)];
    let days = days_to_store(&bars, 330, true);
    let dates: Vec<_> = days.iter().map(|day| day.date).collect();
    assert_eq!(dates, [20261001, 20261002]);
    assert_eq!((days[1].prev_close, days[1].volume), (1_075_000_000, 7));
}
