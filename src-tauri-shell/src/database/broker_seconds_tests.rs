// Tests of the 1-second bars of a broker, stored and in charts in seconds,
// beside live ticks. All prices are made up.

use super::*;
use crate::database::broker_daily::asked_period;
use crate::database::broker_minutes::bars_to_store;
use crate::database::intraday_bar_build::SpikeFilter;
use crate::database::intraday_bar_store::bar_file_months;
use crate::database::intraday_daily_build::DailyBarClock;
use crate::database::intraday_history::{
    read_intraday_history_with, tick_file_days, IntradayHistoryInput, IntradayHistoryLimits,
};
use crate::database::intraday_maintenance::{delete_intraday_data, DeleteIntradayDataInput};
use crate::database::intraday_renko::{RenkoInput, RenkoSizeMode};
use crate::database::intraday_symbols::{read_intraday_coverage, IntradayCoverageInput};
use crate::database::live_tick_join::join_live_log;
use crate::database::live_tick_join::tests::{database, feed, trade, TestDatabase, OCT_1, SECOND};
use crate::database::live_tick_log::{live_log_directory, LiveLogWriter};
use crate::database::price_store_operation_lock::test_price_store_scope;
use eod_plugin_sdk::broker::BrokerBarV1;

const ABC: (&str, &str) = ("X", "ABC");
const MINUTE: i64 = MICROS_PER_MINUTE;

/// A second of the broker, counted from midnight, with its prices as open,
/// high, low and close. Without a volume, it is one of an index.
fn past(second: i64, prices: [&str; 4], volume: Option<u64>) -> BrokerBarV1 {
    let [open, high, low, close] = prices.map(str::to_string);
    BrokerBarV1 {
        time_us: OCT_1 + second * SECOND,
        open,
        high,
        low,
        close,
        volume,
    }
}

/// Every second of these minutes, with one unit each.
fn whole_minutes(minutes: &[i64]) -> Vec<BrokerBarV1> {
    let seconds = minutes
        .iter()
        .flat_map(|minute| minute * 60..(minute + 1) * 60);
    seconds
        .map(|second| past(second, ["50"; 4], Some(1)))
        .collect()
}

fn store(target: &TestDatabase, bars: &[BrokerBarV1]) -> bool {
    let owner = DaysOwner {
        broker: "played".to_string(),
        name: "Played broker".to_string(),
        adjusted: false,
    };
    let asked = AskedPeriod {
        from_us: OCT_1,
        to_us: OCT_1 + MICROS_PER_DAY,
    };
    let bars = bars_to_store(bars, SECOND, None, true);
    let (root, connection) = (target.root(), &target.connection);
    store_broker_seconds(root, connection, &owner, ABC, &bars, asked).unwrap()
}

/// The ticks of one connection as (minute, second, volume), all at 60.
fn live(target: &TestDatabase, ticks: &[(i64, i64, u64)]) {
    let directory = live_log_directory(target.root()).unwrap();
    std::fs::create_dir_all(&directory).unwrap();
    let mut log = LiveLogWriter::create(&directory, 7, 0, &feed(&[ABC]), &[]).unwrap();
    let trades: Vec<_> = ticks
        .iter()
        .map(|(minute, second, size)| {
            trade(0, OCT_1 + minute * MINUTE + second * SECOND, 6_000, *size)
        })
        .collect();
    log.trades(1, &trades).unwrap();
    let path = log.path();
    join_live_log(target.root(), &target.connection, path, 0, None, true).unwrap();
}

/// A chart, read in pages: the second at which each bar starts, its open, high,
/// low and close, and its volume.
fn chart(
    target: &TestDatabase,
    time_frame: &str,
    (page, max_records): (usize, u64),
) -> Vec<(i64, [i64; 4], u64)> {
    let mut input = IntradayHistoryInput {
        version: 1,
        symbol: ABC.1.to_string(),
        exchange: ABC.0.to_string(),
        time_frame: time_frame.to_string(),
        from_us: 0,
        to_us: OCT_1 + 100 * MICROS_PER_DAY,
        limit: page,
        before: None,
        renko: None,
    };
    let limits = IntradayHistoryLimits {
        max_page_bars: page,
        max_records,
    };
    let mut bars = Vec::new();
    loop {
        let read = read_intraday_history_with(
            target.root(),
            &target.connection,
            &input,
            &DailyBarClock::neutral(330),
            SpikeFilter::Off,
            limits,
        )
        .unwrap();
        let of_page = read.bars.iter().map(|bar| {
            let prices = [bar.open, bar.high, bar.low, bar.close];
            let second = (bar.start_us - OCT_1) / SECOND;
            (second, prices.map(|price| price / 1_000_000), bar.volume)
        });
        bars.splice(0..0, of_page);
        input.before = read.metadata.history_page.next_before;
        if input.before.is_none() {
            return bars;
        }
    }
}

/// The stored files, each with its day.
fn stored(target: &TestDatabase) -> Vec<(i64, Vec<u8>)> {
    let days = second_file_days(target.root(), ABC.0, ABC.1).unwrap();
    days.into_iter()
        .map(|day| {
            let path = second_partition_path(target.root(), ABC.0, ABC.1, day).unwrap();
            (day, fs::read(path).unwrap())
        })
        .collect()
}

const WHOLE: (usize, u64) = (4_096, 2_000_000);

/// The volume of a chart in seconds, for each minute.
fn by_minute(bars: &[(i64, [i64; 4], u64)]) -> Vec<(i64, u64)> {
    bars.chunk_by(|one, next| one.0 / 60 == next.0 / 60)
        .map(|minute| (minute[0].0 / 60, minute.iter().map(|bar| bar.2).sum()))
        .collect()
}

fn finest(target: &TestDatabase) -> Option<String> {
    let input = IntradayCoverageInput {
        version: 1,
        symbol: ABC.1.to_string(),
        exchange: ABC.0.to_string(),
    };
    read_intraday_coverage(target.root(), &input)
        .unwrap()
        .finest_time_frame
}

#[test]
fn a_chart_in_seconds_shows_them_and_nothing_else_is_made_of_them() {
    let _scope = test_price_store_scope();
    let target = database();
    assert_eq!(finest(&target), None);
    let bars = [
        past(600, ["10", "12", "9", "11"], Some(5)),
        past(603, ["11", "11.5", "8", "10"], Some(2)),
        past(605, ["10"; 4], Some(1)),
        // The next UTC day, and the same trading day in India.
        past(86_400 + 60, ["20"; 4], Some(4)),
    ];
    assert!(store(&target, &bars));
    let five = [
        (600, [1_000, 1_200, 800, 1_000], 7),
        (605, [1_000; 4], 1),
        (86_460, [2_000; 4], 4),
    ];
    assert_eq!(chart(&target, "5s", WHOLE), five);
    // One bar a page, and one file a request.
    assert_eq!(chart(&target, "5s", (1, 3)), five);
    assert_eq!(chart(&target, "1s", WHOLE).len(), 4);
    assert_eq!(finest(&target).as_deref(), Some("1s"));
    // No tick and no 1-minute bar comes from them.
    let root = target.root();
    assert!(tick_file_days(root, ABC.0, ABC.1).unwrap().is_empty());
    assert!(bar_file_months(root, ABC.0, ABC.1).unwrap().is_empty());
    for time_frame in ["1t", "1m"] {
        assert!(chart(&target, time_frame, WHOLE).is_empty());
    }
}

/// Inside a second the price goes from the open to the side away from the close
/// first. The ticks of the next minute go on from there.
#[test]
fn bricks_of_a_chart_in_seconds_go_through_them_and_the_ticks() {
    let _scope = test_price_store_scope();
    let target = database();
    let bars = [
        past(600, ["50"; 4], Some(1)),
        // Down to 48 first, and then up to 52.
        past(601, ["50", "52", "48", "51.5"], Some(6)),
        // Up to 54 first, and then down to 50.
        past(602, ["52", "54", "50", "51"], Some(8)),
    ];
    assert!(store(&target, &bars));
    live(&target, &[(11, 0, 0), (11, 5, 2)]);
    let input = IntradayHistoryInput {
        version: 1,
        symbol: ABC.1.to_string(),
        exchange: ABC.0.to_string(),
        time_frame: "1s".to_string(),
        from_us: 0,
        to_us: OCT_1 + MICROS_PER_DAY,
        limit: 100,
        before: None,
        renko: Some(RenkoInput {
            size: RenkoSizeMode::Points,
            value: Some("1".to_string()),
        }),
    };
    let (root, clock) = (target.root(), DailyBarClock::neutral(330));
    let limits = IntradayHistoryLimits::CONTRACT;
    let connection = &target.connection;
    let page =
        read_intraday_history_with(root, connection, &input, &clock, SpikeFilter::Off, limits);
    let page = page.unwrap();
    let whole = |price: i64| price / 100_000_000;
    let bricks: Vec<_> = page
        .bars
        .iter()
        .map(|bar| {
            (
                (bar.end_us - OCT_1) / SECOND,
                whole(bar.open),
                whole(bar.close),
            )
        })
        .collect();
    let second_601 = [(50, 49), (49, 48), (49, 50), (50, 51), (51, 52)];
    let second_602 = [(52, 53), (53, 54), (53, 52), (52, 51), (51, 50)];
    // The ticks are at 60.
    let ticks = (51..60).map(|open| (660, open, open + 1));
    let expected: Vec<_> = second_601
        .map(|(open, close)| (601, open, close))
        .into_iter()
        .chain(second_602.map(|(open, close)| (602, open, close)))
        .chain(ticks)
        .chain([(665, 60, 60)])
        .collect();
    assert_eq!(bricks, expected);
    let volume: u64 = page.bars.iter().map(|bar| bar.volume).sum();
    assert_eq!(volume, 17);
}

#[test]
fn beside_live_ticks_no_volume_counts_twice() {
    let _scope = test_price_store_scope();
    let target = database();
    // The feed begins in minute 10 and ends in minute 12. The first tick has
    // no volume, because what came before it is not known.
    live(
        &target,
        &[
            (10, 20, 0),
            (10, 40, 2),
            (11, 5, 2),
            (11, 50, 3),
            (12, 10, 2),
        ],
    );
    let ticks = [(10, 2), (11, 5), (12, 2)];
    assert_eq!(by_minute(&chart(&target, "1s", WHOLE)), ticks);

    assert!(store(&target, &whole_minutes(&[8, 10, 11, 12, 14])));
    let bars = chart(&target, "1s", WHOLE);
    // Minute 11 was seen as a whole. The volume of its quiet seconds is in the
    // ticks after them, so the broker's seconds do not count there.
    let both = [(8, 60), (10, 60), (11, 5), (12, 60), (14, 60)];
    assert_eq!(by_minute(&bars), both);
    let of_ticks: Vec<_> = bars.iter().filter(|bar| bar.1[3] == 6_000).collect();
    assert_eq!(of_ticks.len(), 2);
    assert_eq!(finest(&target).as_deref(), Some("1t"));
    // In small pages, and with a day that has too many ticks for one request.
    for limits in [(7, 2_000_000), (4_096, 3), (7, 3)] {
        assert_eq!(chart(&target, "1s", limits), bars, "{limits:?}");
    }
    assert_eq!(chart(&target, "1t", WHOLE).len(), 5);

    // Before the broker's seconds are there, such a minute shows its ticks.
    let target = database();
    live(&target, &[(10, 20, 0), (10, 40, 2)]);
    store(&target, &whole_minutes(&[9]));
    let bars = chart(&target, "1s", WHOLE);
    assert_eq!(by_minute(&bars), [(9, 60), (10, 2)]);
}

#[test]
fn loading_twice_changes_nothing_and_a_minute_is_of_one_answer() {
    let _scope = test_price_store_scope();
    let target = database();
    assert!(store(&target, &whole_minutes(&[1, 2])));
    let files = stored(&target);
    assert!(!store(&target, &whole_minutes(&[1, 2])));
    assert!(!store(&target, &whole_minutes(&[2])));
    assert!(!store(&target, &[]));
    assert_eq!(stored(&target), files);
    // Another broker can have other seconds for the same trades.
    assert!(store(&target, &[past(125, ["51"; 4], Some(60))]));
    let bars = chart(&target, "1s", WHOLE);
    assert_eq!(by_minute(&bars), [(1, 60), (2, 60)]);
    assert_eq!(bars.last(), Some(&(125, [5_100; 4], 60)));

    // A damaged file is loaded again.
    let day = OCT_1 / MICROS_PER_DAY;
    let path = second_partition_path(target.root(), ABC.0, ABC.1, day).unwrap();
    fs::write(&path, b"damaged").unwrap();
    assert!(store(&target, &whole_minutes(&[1, 2])));
    assert_eq!(stored(&target), files);
}

#[test]
fn an_index_has_no_volume() {
    let _scope = test_price_store_scope();
    let target = database();
    assert!(store(&target, &[past(60, ["26000.5"; 4], None)]));
    let expected = [(60, [2_600_050; 4], 0)];
    assert_eq!(chart(&target, "1s", WHOLE), expected);
}

#[test]
fn old_seconds_stay_when_newer_ones_come() {
    let _scope = test_price_store_scope();
    let target = database();
    live(&target, &[(10, 20, 0), (11, 5, 2)]);
    store(&target, &whole_minutes(&[1]));
    let first = stored(&target);
    assert_eq!(first.len(), 1);
    // Years later, and then with an answer that has no bar.
    let years = 3 * 365;
    assert!(store(&target, &[past(86_400 * years, ["50"; 4], Some(1))]));
    assert!(!store(&target, &[]));
    let all = stored(&target);
    assert_eq!(all.len(), 2);
    assert_eq!(all[0], first[0]);
    assert_eq!(all[1].0, first[0].0 + years);
    let rows: i64 = target
        .connection
        .query_row(
            "SELECT count(*) FROM intraday_partition_state WHERE store = ?1",
            [PARTITION_STORE_SECONDS],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(rows, 2);
    assert_eq!(
        tick_file_days(target.root(), ABC.0, ABC.1).unwrap().len(),
        1
    );
    assert_eq!(chart(&target, "1t", WHOLE).len(), 2);
}

#[test]
fn deleting_the_intraday_data_of_a_symbol_removes_them() {
    let _scope = test_price_store_scope();
    let target = database();
    store(&target, &whole_minutes(&[1]));
    let asked = |target: &TestDatabase| {
        let seconds = BrokerBars::Seconds;
        asked_period(&target.connection, "played", ABC.0, ABC.1, seconds).unwrap()
    };
    assert!(asked(&target).is_some());
    let input = DeleteIntradayDataInput {
        version: 1,
        exchange: ABC.0.to_string(),
        symbol: ABC.1.to_string(),
        confirm_symbol: ABC.1.to_string(),
    };
    delete_intraday_data(target.root(), &target.connection, &input).unwrap();
    assert_eq!(asked(&target), None);
    assert_eq!(finest(&target), None);
    assert!(!target.root().join("intraday").exists());
    let rows: i64 = target
        .connection
        .query_row("SELECT count(*) FROM intraday_partition_state", [], |row| {
            row.get(0)
        })
        .unwrap();
    assert_eq!(rows, 0);
}
