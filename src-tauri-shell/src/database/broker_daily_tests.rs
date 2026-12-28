// Tests of the daily bars of a broker. All prices are made up.

use super::*;
use crate::database::intraday_bar_refresh::refresh_intraday_symbol;
use crate::database::intraday_daily_build::daily_built_path;
use crate::database::intraday_format::{BarRecord, BAR_FLAG_IMPORTED, MICROS_PER_MINUTE};
use crate::database::live_tick_join::tests::{database, TestDatabase, OCT_1};
use crate::database::price_store_operation_lock::test_price_store_scope;

const ABC: (&str, &str) = ("X", "ABC");
const PERIOD: AskedPeriod = AskedPeriod {
    from_us: 1,
    to_us: OCT_1,
};

fn owner(broker: &str) -> DaysOwner {
    DaysOwner {
        broker: broker.to_string(),
        name: format!("The {broker}"),
        adjusted: true,
    }
}

fn day(date: u32, close: i64) -> DailyRecord {
    DailyRecord {
        date,
        open: close,
        high: close + 1,
        low: close - 1,
        close,
        prev_close: 0,
        volume: 5,
        open_interest: 0,
    }
}

fn store(target: &TestDatabase, broker: &str, days: &[DailyRecord]) {
    store_broker_days(
        target.root(),
        &target.connection,
        &owner(broker),
        ABC,
        days,
        PERIOD,
        &DailyBarClock::neutral(0),
    )
    .unwrap();
}

/// One 1-minute bar on each of these days of October 2026, in UTC.
fn minutes(target: &TestDatabase, days: &[(i64, i64)]) {
    let bars: Vec<_> = days
        .iter()
        .map(|(day, close)| BarRecord {
            start_us: OCT_1 + ((day - 1) * 1_440 + 600) * MICROS_PER_MINUTE,
            open: *close,
            high: *close,
            low: *close,
            close: *close,
            volume: 1,
            open_interest: 0,
            trade_count: 0,
            flags: BAR_FLAG_IMPORTED,
        })
        .collect();
    crate::database::broker_minutes::store_broker_minutes(
        target.root(),
        &target.connection,
        &owner("one"),
        ABC,
        &bars,
        (PERIOD, PERIOD),
        &DailyBarClock::neutral(0),
    )
    .unwrap();
}

/// The dates, closes and previous closes of the built daily file.
fn built(target: &TestDatabase) -> Vec<(u32, i64, i64)> {
    let path = daily_built_path(target.root(), ABC.0, ABC.1).unwrap();
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    let (_, _, _, days) = decode_daily_file(&bytes).unwrap();
    days.iter()
        .map(|day| (day.date, day.close, day.prev_close))
        .collect()
}

#[test]
fn a_daily_file_is_read_as_it_was_written() {
    let days = [day(20260929, 100), day(20260930, 101)];
    let bytes = encode_daily_file("ABC", "X", 100, &days).unwrap();
    let read = decode_daily_file(&bytes).unwrap();
    assert_eq!(
        read,
        ("ABC".to_string(), "X".to_string(), 100, days.to_vec())
    );
    for wrong in [
        &bytes[..bytes.len() - 1],
        &bytes[..100],
        &bytes[1..],
        &[][..],
    ] {
        assert!(decode_daily_file(wrong).is_err());
    }
}

#[test]
fn the_days_of_a_broker_join_those_from_the_minutes() {
    let _scope = test_price_store_scope();
    let live = database();
    // Only days, as for a contract that was just added.
    store(&live, "one", &[day(20260929, 100), day(20261001, 101)]);
    assert_eq!(built(&live), [(20260929, 100, 0), (20261001, 101, 100)]);
    // The broker's day counts, and after its last one the minutes do.
    minutes(&live, &[(1, 500), (2, 501), (5, 502)]);
    let joined = [
        (20260929, 100, 0),
        (20261001, 101, 100),
        (20261002, 501, 101),
        (20261005, 502, 501),
    ];
    assert_eq!(built(&live), joined);
    let clock = DailyBarClock::neutral(0);
    let again = refresh_intraday_symbol(live.root(), &live.connection, ABC.0, ABC.1, &clock);
    assert_eq!(again.unwrap().daily_files_built, 0);

    // Another broker takes the place of all days. The minutes stay.
    store(&live, "two", &[day(20260930, 70)]);
    let owner = broker_days_owner(live.root(), &live.connection, ABC.0, ABC.1).unwrap();
    assert_eq!(owner.unwrap().broker, "two");
    let dates: Vec<_> = built(&live).iter().map(|day| day.0).collect();
    assert_eq!(dates, [20260930, 20261001, 20261002, 20261005]);
    let asked = asked_period(&live.connection, "one", ABC.0, ABC.1, BrokerBars::Days);
    assert_eq!(asked, Ok(None));

    // A damaged file counts as none, and the minutes are used.
    let path = broker_daily_path(live.root(), ABC.0, ABC.1).unwrap();
    fs::write(&path, b"EOD1").unwrap();
    refresh_intraday_symbol(live.root(), &live.connection, ABC.0, ABC.1, &clock).unwrap();
    assert_eq!(built(&live).len(), 3);
}

#[test]
fn an_official_daily_file_comes_first_and_is_never_changed() {
    let _scope = test_price_store_scope();
    let live = database();
    let own = storage_paths::eod_path(live.root(), ABC.0, ABC.1).unwrap();
    fs::create_dir_all(own.parent().unwrap()).unwrap();
    fs::write(&own, b"the official file").unwrap();
    store(&live, "one", &[day(20260929, 100)]);
    minutes(&live, &[(1, 500)]);
    assert_eq!(built(&live), []);
    assert_eq!(fs::read(&own).unwrap(), b"the official file");
    assert!(!live.root().join("eod_adjusted").exists());
    // Its days are kept, for the time when the official file is gone.
    fs::remove_file(&own).unwrap();
    let clock = DailyBarClock::neutral(0);
    refresh_intraday_symbol(live.root(), &live.connection, ABC.0, ABC.1, &clock).unwrap();
    assert_eq!(built(&live).len(), 2);
}

#[test]
fn newer_days_are_added_and_adjusted_ones_are_loaded_again() {
    let stored = [day(1, 100), day(2, 101), day(3, 102)];
    let came = [day(2, 101), day(3, 102), day(4, 103)];
    let joined = joined_days(&stored, &came).unwrap();
    let dates: Vec<_> = joined.iter().map(|day| day.date).collect();
    assert_eq!(dates, [1, 2, 3, 4]);
    // Nothing new is good too.
    assert_eq!(joined_days(&stored, &came[..2]).unwrap(), stored);
    for (what, came) in [
        ("a split", vec![day(2, 50), day(3, 51), day(4, 52)]),
        ("another day", vec![day(3, 102), day(4, 103)]),
        ("a hole", vec![day(1, 100), day(3, 102)]),
        ("without the last one", vec![day(2, 101)]),
        ("nothing", vec![]),
    ] {
        let expected = what == "another day";
        assert_eq!(joined_days(&stored, &came).is_some(), expected, "{what}");
    }
}
