// Tests of loading past prices while a broker is connected. The broker's
// program is played by the test, and all prices are made up.

use super::*;
use crate::database::broker_daily::read_broker_days;
use crate::database::broker_seconds::{
    read_second_partition, second_file_days, second_partition_path,
};
use crate::database::intraday_bar_store::{
    bar_file_months, bar_partition_path, read_bar_partition,
};
use crate::database::live_tick_join::tests::{database, TestDatabase};
use crate::database::price_store_operation_lock::{
    test_price_store_scope, try_acquire_price_store_operation, PriceStoreOperationKind,
};
use eod_broker_host::{BrokerEvent, BrokerFeed, BrokerFeedParts, BrokerWire, FeedTimes};
use eod_plugin_sdk::broker::{
    BrokerFoundV1, BrokerHistoryV1, BrokerMessageV1, BrokerReadyV1, BrokerVolumeUnitV1,
    BrokerVolumeV1, HostMessageV1,
};
use eod_plugin_sdk::live_feed::{LiveFeedSinkV1, LiveFeedV1, LiveSymbolV1, LiveTradeV1};
use eod_plugin_sdk::v1::PluginResult;
use std::collections::BTreeMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

const MINUTE: i64 = MICROS_PER_MINUTE;
const DAY: i64 = MICROS_PER_DAY;

type Bars = Result<Vec<BrokerBarV1>, String>;
type Answer = Box<dyn FnMut(&PastBars) -> Bars + Send>;

/// The played program.
struct World {
    waiting: VecDeque<BrokerMessageV1>,
    asked: Vec<PastBars>,
    answer: Answer,
}

struct Played(Arc<Mutex<World>>, BrokerReadyV1);

impl BrokerWire for Played {
    fn ready(&self) -> &BrokerReadyV1 {
        &self.1
    }

    fn send(&self, message: &HostMessageV1) -> Result<(), String> {
        let mut world = hold(&self.0);
        let said = match message.clone() {
            HostMessageV1::Login { .. } => BrokerMessageV1::LoginState {
                logged_in: true,
                ends_at_us: None,
                problem: None,
            },
            HostMessageV1::FindSymbols {
                request_id,
                symbols,
            } => BrokerMessageV1::Symbols {
                request_id,
                symbols: symbols
                    .into_iter()
                    .map(|one| BrokerFoundV1 {
                        exchange: one.exchange,
                        symbol: one.symbol,
                        known: true,
                        name: None,
                    })
                    .collect(),
            },
            HostMessageV1::StartPrices { .. } => BrokerMessageV1::Connected,
            HostMessageV1::History {
                request_id,
                symbol,
                size,
                from_us,
                to_us,
            } => {
                let asked = PastBars {
                    symbol,
                    size,
                    from_us,
                    to_us,
                };
                world.asked.push(asked.clone());
                match (world.answer)(&asked) {
                    Ok(bars) => BrokerMessageV1::Bars {
                        request_id,
                        bars,
                        more: false,
                    },
                    Err(message) => BrokerMessageV1::Failed {
                        request_id: Some(request_id),
                        message,
                    },
                }
            }
            _ => return Ok(()),
        };
        world.waiting.push_back(said);
        Ok(())
    }

    fn next_event(&self, wait: Duration) -> Option<BrokerEvent> {
        let until = Instant::now() + wait;
        while Instant::now() < until {
            if let Some(message) = hold(&self.0).waiting.pop_front() {
                return Some(BrokerEvent::Message(message));
            }
            std::thread::sleep(Duration::from_millis(1));
        }
        None
    }

    fn stop(self: Box<Self>) {}
}

struct Sink(AtomicBool);

impl LiveFeedSinkV1 for Sink {
    fn trades(&self, _: &[LiveTradeV1]) -> PluginResult<()> {
        Ok(())
    }
    fn heartbeat(&self) -> PluginResult<()> {
        Ok(())
    }
    fn delivery_started(&self) -> PluginResult<()> {
        Ok(())
    }
    fn gap_started(&self, _: i64) -> PluginResult<()> {
        Ok(())
    }
    fn gap_ended(&self, _: i64) -> PluginResult<()> {
        Ok(())
    }
    fn gap_filled(&self, _: i64, _: i64) -> PluginResult<()> {
        Ok(())
    }
    fn progress(&self, _: u64, _: u64) {}
    fn stop_requested(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }
}

fn says(minute_days: u32, daily_days: u32) -> BrokerHistoryV1 {
    BrokerHistoryV1 {
        exchange: "X".to_string(),
        kinds: Vec::new(),
        minute_days,
        second_days: 0,
        daily_days,
        daily_adjusted: true,
        expired_contracts: false,
        volume: BrokerVolumeUnitV1::Units,
        live_volume: BrokerVolumeUnitV1::Units,
    }
}

fn bar(time_us: i64, price: i64) -> BrokerBarV1 {
    let text = price.to_string();
    BrokerBarV1 {
        time_us,
        open: text.clone(),
        high: text.clone(),
        low: text.clone(),
        close: text,
        volume: Some(5),
    }
}

/// One minute at noon of every day in UTC, and every day, at this price.
fn quotes(asked: &PastBars, price: i64) -> Bars {
    let place = match asked.size {
        BrokerBarSizeV1::Second => 720 * MINUTE + 1_000_000,
        BrokerBarSizeV1::Minute => 720 * MINUTE,
        BrokerBarSizeV1::Day => 0,
    };
    let days = asked.from_us.div_euclid(DAY)..=asked.to_us.div_euclid(DAY);
    Ok(days
        .map(|day| day * DAY + place)
        .filter(|time| (asked.from_us..asked.to_us).contains(time))
        .map(|time| bar(time, price))
        .collect())
}

/// Connects the played broker with these symbols of `X` and loads their past
/// until nothing is left to do. The answer has the last status, everything
/// that was changed, and what was asked for.
fn load(
    target: &TestDatabase,
    names: &[&str],
    says: Vec<BrokerHistoryV1>,
    answer: impl FnMut(&PastBars) -> Bars + Send + 'static,
) -> (PastPricesStatus, Vec<String>, Vec<PastBars>) {
    let world = Arc::new(Mutex::new(World {
        waiting: VecDeque::new(),
        asked: Vec::new(),
        answer: Box::new(answer),
    }));
    let handle = BrokerFeedHandle::new("played", "Played broker");
    let playing = Arc::clone(&world);
    let parts = BrokerFeedParts {
        id: "played".to_string(),
        name: "Played broker".to_string(),
        symbols: names
            .iter()
            .map(|name| LiveSymbolV1 {
                exchange: "X".to_string(),
                symbol: name.to_string(),
            })
            .collect(),
        codes: Vec::new(),
        saved: BTreeMap::new(),
        start: Box::new(move |_| {
            let ready = BrokerReadyV1 {
                contract_version: 1,
                login_fields: Vec::new(),
                login_help: String::new(),
                max_symbols: 100,
                heartbeat_ms: 1_000,
                utc_offset_minutes: 0,
                time_precision_us: 1,
                volume: BrokerVolumeV1::DayTotal,
                gives_symbol_list: false,
                trading_hours: Vec::new(),
                history: says.clone(),
                history_pause_ms: 1,
            };
            Ok(Box::new(Played(Arc::clone(&playing), ready)) as Box<dyn BrokerWire>)
        }),
        keep: Box::new(|_| Ok(())),
        times: FeedTimes::STANDARD,
        own_hours: BTreeMap::new(),
        clock: now_us,
    };
    let mut feed = BrokerFeed::connect(parts, &handle).unwrap();
    let live = names.iter().map(|name| BrokerSymbolV1::new("X", *name));
    let backfill = Backfill::new(target.root(), "played", handle.clone(), live.collect());
    let sink = Sink(AtomicBool::new(false));
    let (told, changed) = (Mutex::new(PastPricesStatus::default()), Mutex::new(vec![]));
    std::thread::scope(|scope| {
        let running = scope.spawn(|| feed.run(&sink));
        // The test's connection stays on its own thread.
        backfill.run(&target.connection, &|status| {
            let names = status.changed.iter().map(|one| one.symbol.clone());
            hold(&changed).extend(names);
            if status.symbols_total > 0 && !status.loading {
                *hold(&told) = status.clone();
                sink.0.store(true, Ordering::SeqCst);
            }
        });
        let _ = running.join().unwrap();
    });
    let (told, changed) = (hold(&told).clone(), hold(&changed).clone());
    let asked = hold(&world).asked.clone();
    (told, changed, asked)
}

fn stored_minutes(target: &TestDatabase, symbol: &str) -> usize {
    let months = bar_file_months(target.root(), "X", symbol).unwrap();
    let count = |month: &i64| {
        let path = bar_partition_path(target.root(), "X", symbol, *month).unwrap();
        read_bar_partition(&path).unwrap().unwrap().1.len()
    };
    months.iter().map(count).sum()
}

fn stored_seconds(target: &TestDatabase, symbol: &str) -> usize {
    let days = second_file_days(target.root(), "X", symbol).unwrap();
    let count = |day: &i64| {
        let path = second_partition_path(target.root(), "X", symbol, *day).unwrap();
        read_second_partition(&path).unwrap().unwrap().1.len()
    };
    days.iter().map(count).sum()
}

fn stored_days(target: &TestDatabase, symbol: &str) -> Vec<i64> {
    let days = read_broker_days(target.root(), &target.connection, "X", symbol).unwrap();
    let records = days.map(|days| days.records).unwrap_or_default();
    records.iter().map(|day| day.close / 100_000_000).collect()
}

#[test]
fn a_new_symbol_gets_everything_and_the_next_connection_only_what_is_new() {
    let _scope = test_price_store_scope();
    let live = database();
    let history = || vec![says(149, 400)];
    let (told, changed, asked) = load(&live, &["ONE", "TWO"], history(), |asked| quotes(asked, 10));
    assert_eq!((told.symbols_done, told.symbols_total), (2, 2));
    assert!(told.problems.is_empty(), "{told:?}");
    assert!(changed.contains(&"ONE".to_string()) && changed.contains(&"TWO".to_string()));
    // The newest part of both comes before the rest of the first.
    let order: Vec<_> = asked
        .iter()
        .map(|one| (one.symbol.symbol.as_str(), one.size))
        .collect();
    use BrokerBarSizeV1::{Day, Minute};
    let round = |size| [("ONE", size), ("TWO", size)];
    let expected = [round(Minute), round(Day), round(Minute), round(Minute)].concat();
    assert_eq!(order, expected);
    for symbol in ["ONE", "TWO"] {
        assert!((148..=150).contains(&stored_minutes(&live, symbol)));
        assert_eq!(stored_days(&live, symbol).len(), 400);
    }

    // At once again: at most the last minutes, and no day.
    let (told, changed, asked) = load(&live, &["ONE"], history(), |asked| quotes(asked, 10));
    assert_eq!((told.symbols_done, changed.len()), (1, 0));
    assert!(asked.len() <= 1, "{asked:?}");
    assert!(asked.iter().all(|one| one.size == Minute));
    assert!(asked
        .iter()
        .all(|one| one.to_us - one.from_us < 10 * MINUTE));
}

#[test]
fn without_a_limit_it_goes_back_until_nothing_older_comes() {
    let _scope = test_price_store_scope();
    let live = database();
    // The broker names no limit. It has 400 days of minutes and 900 days.
    let first = |days: i64| now_us() - days * DAY;
    let answer = move |asked: &PastBars| {
        let days = match asked.size {
            BrokerBarSizeV1::Second => panic!("nobody said that there are seconds"),
            BrokerBarSizeV1::Minute => 400,
            BrokerBarSizeV1::Day => 900,
        };
        let bars = quotes(asked, 10)?.into_iter();
        Ok(bars.filter(|bar| bar.time_us >= first(days)).collect())
    };
    let history = || vec![says(36_500, 36_500)];
    let (told, _, asked) = load(&live, &["ONE"], history(), answer);
    assert!(told.problems.is_empty(), "{told:?}");
    assert!((398..=401).contains(&stored_minutes(&live, "ONE")));
    assert!((898..=901).contains(&stored_days(&live, "ONE").len()));
    // Seven parts with bars, two without, and the days.
    assert_eq!(asked.len(), 7 + EMPTY_PARTS + 1);
    assert!(asked.iter().all(|one| one.from_us > 0));
    // The way back is not gone again.
    let (_, _, asked) = load(&live, &["ONE"], history(), answer);
    assert!(asked.len() <= 1, "{asked:?}");

    // A database of before, with the limits of an older plugin, gets the rest.
    let live = database();
    load(&live, &["ONE"], vec![says(149, 300)], answer);
    assert!(stored_minutes(&live, "ONE") <= 150);
    load(&live, &["ONE"], history(), answer);
    assert!((398..=401).contains(&stored_minutes(&live, "ONE")));
    assert!((898..=901).contains(&stored_days(&live, "ONE").len()));
}

#[test]
fn a_pause_in_the_trading_is_not_the_end() {
    let _scope = test_price_store_scope();
    let live = database();
    // Nothing between 100 and 170 days ago, as for a share that was suspended.
    let pause = (now_us() - 170 * DAY)..(now_us() - 100 * DAY);
    let (_, _, _) = load(&live, &["ONE"], vec![says(36_500, 0)], move |asked| {
        let bars = quotes(asked, 10)?.into_iter();
        let last = now_us() - 300 * DAY;
        Ok(bars
            .filter(|bar| bar.time_us >= last && !pause.contains(&bar.time_us))
            .collect())
    });
    assert!((227..=232).contains(&stored_minutes(&live, "ONE")));
}

#[test]
fn days_that_were_adjusted_are_all_loaded_again() {
    let _scope = test_price_store_scope();
    let live = database();
    let history = || vec![says(0, 100)];
    load(&live, &["ONE"], history(), |asked| quotes(asked, 10));
    assert_eq!(stored_days(&live, "ONE"), [10; 100]);
    // As if it had been asked two days ago.
    let two_days_ago = |target: &TestDatabase| {
        let sql = format!(
            "UPDATE intraday_broker_history SET to_us = to_us - {}",
            2 * DAY
        );
        target.connection.execute_batch(&sql).unwrap();
    };
    two_days_ago(&live);
    let (_, _, asked) = load(&live, &["ONE"], history(), |asked| quotes(asked, 10));
    assert_eq!(asked.len(), 1);
    assert!(asked[0].to_us - asked[0].from_us < 13 * DAY);
    // A split since then halves every price of the past.
    two_days_ago(&live);
    let (_, changed, asked) = load(&live, &["ONE"], history(), |asked| quotes(asked, 5));
    assert_eq!((asked.len(), changed.len()), (2, 1));
    assert_eq!(stored_days(&live, "ONE"), [5; 100]);
}

#[test]
fn a_refusal_is_said_and_the_others_go_on() {
    let _scope = test_price_store_scope();
    let live = database();
    let names = ["ONE", "TWO", "THREE"];
    let (told, _, _) = load(&live, &names, vec![says(30, 0)], |asked| {
        if asked.symbol.symbol == "TWO" {
            Err("Not today.".to_string())
        } else {
            quotes(asked, 10)
        }
    });
    assert_eq!((told.symbols_done, told.symbols_total), (3, 3));
    assert_eq!(told.problems, ["X:TWO: Not today."]);
    assert_eq!(stored_minutes(&live, "TWO"), 0);
    assert!(stored_minutes(&live, "THREE") > 28);
    // What failed is not taken for asked, so the next time it is there.
    load(&live, &["TWO"], vec![says(30, 0)], |asked| {
        quotes(asked, 10)
    });
    assert!(stored_minutes(&live, "TWO") > 28);

    // The same refusal for each: it does not go through the whole watchlist.
    let names = ["A", "B", "C", "D", "E", "F"];
    let (told, _, asked) = load(&live, &names, vec![says(30, 0)], |_| {
        Err("Too many requests.".to_string())
    });
    assert_eq!(asked.len(), SAME_REFUSALS);
    assert_eq!(told.problems.last().unwrap(), "Too many requests.");
}

fn with_seconds(minute_days: u32, second_days: u32) -> Vec<BrokerHistoryV1> {
    vec![BrokerHistoryV1 {
        second_days,
        ..says(minute_days, 0)
    }]
}

#[test]
fn seconds_come_before_the_older_minutes_and_only_once() {
    let _scope = test_price_store_scope();
    let live = database();
    use BrokerBarSizeV1::{Minute, Second};
    let answer = |asked: &PastBars| quotes(asked, 10);
    let (told, changed, asked) = load(&live, &["ONE"], with_seconds(100, 7), answer);
    assert!(told.problems.is_empty(), "{told:?}");
    assert_eq!((told.symbols_done, changed.is_empty()), (1, false));
    let sizes: Vec<_> = asked.iter().map(|one| one.size).collect();
    assert_eq!(sizes, [Minute, Second, Second, Minute]);
    // One second each day at noon. Its minutes have nothing to do with them.
    assert!((5..=7).contains(&stored_seconds(&live, "ONE")));
    assert!((99..=101).contains(&stored_minutes(&live, "ONE")));

    let (_, changed, asked) = load(&live, &["ONE"], with_seconds(100, 7), answer);
    assert!(changed.is_empty() && asked.len() <= 2, "{asked:?}");
    assert!(asked
        .iter()
        .all(|one| one.to_us - one.from_us < 10 * MINUTE));
}

#[test]
fn seconds_are_asked_for_30_days_back_and_older_ones_stay() {
    let _scope = test_price_store_scope();
    let live = database();
    let answer = |asked: &PastBars| quotes(asked, 10);
    // From a year ago, when another broker was connected.
    let year_ago = (now_us() - 365 * DAY).div_euclid(DAY) * DAY + DAY / 2;
    let period = AskedPeriod {
        from_us: year_ago,
        to_us: year_ago + MINUTE,
    };
    let old = PastBars {
        symbol: BrokerSymbolV1::new("X", "ONE"),
        size: BrokerBarSizeV1::Second,
        from_us: period.from_us,
        to_us: period.to_us,
    };
    let old = bars_to_store(&quotes(&old, 10).unwrap(), MICROS_PER_SECOND, None, true);
    assert_eq!(old.len(), 1);
    let owner = DaysOwner {
        broker: "earlier".to_string(),
        name: "Earlier broker".to_string(),
        adjusted: false,
    };
    let (root, connection) = (live.root(), &live.connection);
    store_broker_seconds(root, connection, &owner, ("X", "ONE"), &old, period).unwrap();
    let path = second_partition_path(root, "X", "ONE", year_ago.div_euclid(DAY)).unwrap();
    let file = std::fs::read(&path).unwrap();

    let (_, _, asked) = load(&live, &["ONE"], with_seconds(0, 36_500), answer);
    assert_eq!(asked.len(), 10);
    let oldest = now_us() - 31 * DAY;
    assert!(asked.iter().all(|one| one.from_us > oldest));
    // The one of a year ago, and those that came now.
    assert!((30..=32).contains(&stored_seconds(&live, "ONE")));
    assert_eq!(std::fs::read(&path).unwrap(), file);
}

#[test]
fn a_program_that_does_not_name_seconds_is_not_asked_for_them() {
    let _scope = test_price_store_scope();
    for history in [with_seconds(30, 0), Vec::new()] {
        let live = database();
        let (told, _, asked) = load(&live, &["ONE"], history, |asked| {
            let bars = quotes(asked, 10)?.into_iter();
            let oldest = now_us() - 20 * DAY;
            Ok(bars.filter(|bar| bar.time_us >= oldest).collect())
        });
        assert!(told.problems.is_empty() && !asked.is_empty());
        assert!(asked.iter().all(|one| one.size == BrokerBarSizeV1::Minute));
        assert_eq!(stored_seconds(&live, "ONE"), 0);
    }
}

#[test]
fn seconds_that_are_refused_do_not_stop_the_minutes() {
    let _scope = test_price_store_scope();
    let live = database();
    let names = ["A", "B", "C", "D", "E"];
    let (told, _, asked) = load(&live, &names, with_seconds(100, 7), |asked| {
        if asked.size == BrokerBarSizeV1::Second {
            return Err("No ticks today.".to_string());
        }
        quotes(asked, 10)
    });
    assert_eq!((told.symbols_done, told.symbols_total), (5, 5));
    let seconds = asked
        .iter()
        .filter(|one| one.size == BrokerBarSizeV1::Second);
    assert_eq!(seconds.count(), SAME_REFUSALS);
    assert_eq!(told.problems[0], "X:A, 1-second bars: No ticks today.");
    assert_eq!(told.problem_count, SAME_REFUSALS as u64);
    for name in names {
        assert!((99..=101).contains(&stored_minutes(&live, name)), "{name}");
    }
}

#[test]
fn what_the_broker_does_not_have_is_not_asked_for() {
    let _scope = test_price_store_scope();
    let live = database();
    live.connection
        .execute_batch(
            "CREATE TABLE market_symbols (exchange TEXT, symbol TEXT, kind TEXT, expiry TEXT);
             INSERT INTO market_symbols VALUES
               ('X', 'OLD-28DEC2020-FUT', 'future', '2020-12-28'),
               ('X', 'NEW-28DEC2090-CE', 'call', '2090-12-28');",
        )
        .unwrap();
    let futures = BrokerHistoryV1 {
        kinds: vec![eod_plugin_sdk::broker::BrokerSymbolKindV1::Future],
        ..says(30, 0)
    };
    let names = ["OLD-28DEC2020-FUT", "NEW-28DEC2090-CE", "SHARE"];
    let (told, _, asked) = load(&live, &names, vec![futures], |asked| quotes(asked, 10));
    assert!(asked.is_empty(), "{asked:?}");
    assert_eq!((told.symbols_done, told.problem_count), (3, 3));
    assert!(told.problems[0].contains("ended on 2020-12-28"));
    assert!(told.problems[1].contains("no past prices for this kind"));
}

#[test]
fn it_waits_while_another_import_saves() {
    let _scope = test_price_store_scope();
    let live = database();
    let (sender, asked) = std::sync::mpsc::channel();
    std::thread::scope(|scope| {
        scope.spawn(move || {
            let import =
                try_acquire_price_store_operation(PriceStoreOperationKind::IntradayImport).unwrap();
            asked.recv().unwrap();
            std::thread::sleep(Duration::from_millis(400));
            drop(import);
        });
        std::thread::sleep(Duration::from_millis(50));
        let (told, _, _) = load(&live, &["ONE"], vec![says(30, 0)], move |asked| {
            let _ = sender.send(());
            quotes(asked, 10)
        });
        assert!(told.problems.is_empty(), "{told:?}");
    });
    assert!(stored_minutes(&live, "ONE") > 28);
}
