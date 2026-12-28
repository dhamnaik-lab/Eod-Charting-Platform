// Tests of a broker as the live feed (Broker section, step 4).
//
// The broker's program is played by the test. What a real program does is
// tested with the sample broker, in broker-plugins/sample-broker/tests.

use super::*;
use std::collections::{BTreeMap, VecDeque};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use eod_broker_host::{
    BrokerEvent, BrokerFeed, BrokerFeedHandle, BrokerFeedParts, BrokerFeedStatus, BrokerWire,
    FeedTimes,
};
use eod_plugin_sdk::broker::{
    BrokerFoundV1, BrokerMessageV1, BrokerPriceV1, BrokerReadyV1, BrokerSecretV1, BrokerVolumeV1,
    HostMessageV1,
};
use eod_plugin_sdk::live_feed::{LiveFeedInfoV1, LiveFeedV1, LiveSideV1, LiveTradeV1};

use crate::database::live_feed_session::{
    run_live_feed, LiveFeedLimits, LiveFeedSession, LiveFeedStatus,
};
use crate::database::live_tick_join::tests::{
    assert_same_store, database, import, imported, open, TestDatabase, OCT_1, SECOND,
};
use crate::database::live_tick_log::live_log_files;
use crate::database::price_store_operation_lock::{
    test_price_store_scope, try_acquire_price_store_operation, PriceStoreOperationKind,
};

const TOKEN: &str = "kept-token-4711";

/// What the played programs do, one after another.
struct Stage {
    /// What each program sends once it is asked for prices. A program that
    /// is followed by another ends after its last message, as if killed.
    programs: VecDeque<Vec<BrokerMessageV1>>,
    waiting: VecDeque<BrokerEvent>,
    ends_when_said: bool,
    running: bool,
}

struct Played {
    stage: Arc<Mutex<Stage>>,
    ready: BrokerReadyV1,
}

impl BrokerWire for Played {
    fn ready(&self) -> &BrokerReadyV1 {
        &self.ready
    }

    fn send(&self, message: &HostMessageV1) -> Result<(), String> {
        let mut stage = self.stage.lock().unwrap();
        let mut say = |message| stage.waiting.push_back(BrokerEvent::Message(message));
        match message {
            HostMessageV1::Login { saved, .. } => say(BrokerMessageV1::LoginState {
                logged_in: saved.get("token").map(BrokerSecretV1::reveal) == Some(TOKEN),
                ends_at_us: None,
                problem: None,
            }),
            HostMessageV1::FindSymbols {
                request_id,
                symbols,
            } => say(BrokerMessageV1::Symbols {
                request_id: *request_id,
                symbols: symbols
                    .iter()
                    .map(|symbol| BrokerFoundV1 {
                        exchange: symbol.exchange.clone(),
                        symbol: symbol.symbol.clone(),
                        known: true,
                        name: None,
                    })
                    .collect(),
            }),
            HostMessageV1::StartPrices { .. } => {
                say(BrokerMessageV1::Connected);
                for message in stage.programs.pop_front().unwrap_or_default() {
                    stage.waiting.push_back(BrokerEvent::Message(message));
                }
                stage.ends_when_said = !stage.programs.is_empty();
            }
            _ => {}
        }
        Ok(())
    }

    fn next_event(&self, wait: Duration) -> Option<BrokerEvent> {
        let until = Instant::now() + wait;
        loop {
            {
                let mut stage = self.stage.lock().unwrap();
                if let Some(event) = stage.waiting.pop_front() {
                    return Some(event);
                }
                if stage.ends_when_said || !stage.running {
                    stage.running = false;
                    return Some(BrokerEvent::Ended(
                        "The broker's program has ended.".to_string(),
                    ));
                }
            }
            if Instant::now() >= until {
                return None;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn stop(self: Box<Self>) {
        self.stage.lock().unwrap().running = false;
    }
}

fn quick() -> LiveFeedLimits {
    LiveFeedLimits {
        queued_calls: 4,
        sync_every: Duration::from_millis(20),
        join_every: Duration::from_millis(15),
        join_rest: 1,
        busy_retry: Duration::from_millis(5),
        last_join_wait: Duration::from_millis(50),
        report_every: Duration::from_millis(5),
        ..LiveFeedLimits::default()
    }
}

struct PlayedRun {
    info: LiveFeedInfoV1,
    status: LiveFeedStatus,
    broker: BrokerFeedStatus,
}

/// Connects the played broker for `ABC` and `INDEX`, feeds it into the live
/// feed of `target`, and disconnects once `ticks` ticks are in the live log.
fn play(target: &TestDatabase, programs: Vec<Vec<BrokerMessageV1>>, ticks: u64) -> PlayedRun {
    let stage = Arc::new(Mutex::new(Stage {
        programs: programs.into(),
        waiting: VecDeque::new(),
        ends_when_said: false,
        running: false,
    }));
    let starting = Arc::clone(&stage);
    let handle = BrokerFeedHandle::new("played", "Played broker");
    let named = |symbol: &str| eod_plugin_sdk::live_feed::LiveSymbolV1 {
        exchange: "X".to_string(),
        symbol: symbol.to_string(),
    };
    let parts = BrokerFeedParts {
        id: "played".to_string(),
        name: "Played broker".to_string(),
        symbols: vec![named("ABC"), named("INDEX")],
        codes: Vec::new(),
        saved: BTreeMap::from([("token".to_string(), BrokerSecretV1::new(TOKEN))]),
        start: Box::new(move |_| {
            let mut stage = starting.lock().unwrap();
            stage.running = true;
            stage.ends_when_said = false;
            stage.waiting.clear();
            Ok(Box::new(Played {
                stage: Arc::clone(&starting),
                ready: BrokerReadyV1 {
                    contract_version: 1,
                    login_fields: Vec::new(),
                    login_help: String::new(),
                    max_symbols: 10,
                    heartbeat_ms: 1_000,
                    utc_offset_minutes: 330,
                    time_precision_us: 1_000_000,
                    volume: BrokerVolumeV1::DayTotal,
                    gives_symbol_list: false,
                    trading_hours: Vec::new(),
                    history: Vec::new(),
                    history_pause_ms: 0,
                },
            }) as Box<dyn BrokerWire>)
        }),
        keep: Box::new(|_| Ok(())),
        times: FeedTimes {
            retry: [Duration::from_millis(10); 4],
            ..FeedTimes::STANDARD
        },
        own_hours: BTreeMap::new(),
        clock: || 0,
    };
    let mut feed = BrokerFeed::connect(parts, &handle).unwrap();
    let info = feed.info().clone();
    let session = LiveFeedSession::new();
    let result = std::thread::scope(|scope| {
        scope.spawn(|| {
            let until = Instant::now() + Duration::from_secs(60);
            while session.status().trades_logged < ticks && Instant::now() < until {
                std::thread::sleep(Duration::from_millis(2));
            }
            handle.stop();
        });
        run_live_feed(
            target.root(),
            open(target.root()),
            &mut feed,
            &session,
            &quick(),
            &|_| {},
        )
    });
    result.unwrap();
    assert!(!session.is_running());
    PlayedRun {
        info,
        status: session.status(),
        broker: handle.status(),
    }
}

/// The price of `ABC` in hundredths, and its day's total, in a second.
fn abc(second: i64) -> (i64, u64) {
    (10_000 + (second % 7) * 5, 1_000 + second as u64 * 10)
}

/// The value of `INDEX` in hundredths. It has no volume.
fn index(second: i64) -> i64 {
    2_500_000 + (second % 5) * 25
}

fn text(hundredths: i64) -> String {
    format!("{}.{:02}", hundredths / 100, hundredths % 100)
}

/// One message for each second, as a broker sends snapshots.
fn snapshots(seconds: std::ops::Range<i64>, with_index: bool) -> Vec<BrokerMessageV1> {
    seconds
        .map(|second| {
            let time_us = OCT_1 + second * SECOND;
            let (price, total) = abc(second);
            let mut prices = vec![BrokerPriceV1 {
                symbol: 0,
                time_us,
                price: text(price),
                volume: Some(total),
            }];
            if with_index {
                prices.push(BrokerPriceV1 {
                    symbol: 1,
                    time_us,
                    price: text(index(second)),
                    volume: None,
                });
            }
            BrokerMessageV1::Prices { prices }
        })
        .collect()
}

fn tick(symbol_index: u32, second: i64, hundredths: i64, size: u64) -> LiveTradeV1 {
    LiveTradeV1 {
        symbol_index,
        time_us: OCT_1 + second * SECOND,
        price: hundredths * 1_000_000,
        size,
        side: LiveSideV1::Unknown,
        sequence: None,
    }
}

/// The ticks the snapshots of these seconds must give: the first total of
/// `ABC` has no volume, and 10 trade in each second after it.
fn ticks(seconds: std::ops::Range<i64>, with_index: bool) -> Vec<LiveTradeV1> {
    let first = seconds.start;
    let mut ticks = Vec::new();
    for second in seconds {
        ticks.push(tick(
            0,
            second,
            abc(second).0,
            if second == first { 0 } else { 10 },
        ));
        if with_index {
            ticks.push(tick(1, second, index(second), 0));
        }
    }
    ticks
}

fn all_files(folder: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder).into_iter().flatten() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(all_files(&path));
        } else {
            files.push(path);
        }
    }
    files
}

/// Every daily price file below the folder, with its bytes.
fn daily_files(root: &Path) -> BTreeMap<PathBuf, Vec<u8>> {
    ["eod_data", "eod_adjusted"]
        .into_iter()
        .flat_map(|store| all_files(&root.join(store)))
        .map(|path| (path.clone(), fs::read(&path).unwrap()))
        .collect()
}

/// Gives `ABC` daily prices, raw and adjusted, under the same names as its
/// intraday prices.
fn add_daily_files(target: &TestDatabase) {
    for (store, bytes) in [
        ("eod_data", &b"raw daily prices"[..]),
        ("eod_adjusted", b"adjusted"),
    ] {
        let folder = target.root().join(store).join("X");
        fs::create_dir_all(&folder).unwrap();
        fs::write(folder.join("ABC.eod"), bytes).unwrap();
    }
}

#[test]
fn broker_prices_give_the_ticks_and_bars_of_an_import_and_touch_no_daily_file() {
    let _scope = test_price_store_scope();
    let live = database();
    add_daily_files(&live);
    let daily_before = daily_files(live.root());
    assert_eq!(daily_before.len(), 2);

    // Ten minutes of snapshots, a second apart.
    let expected = ticks(0..600, true);
    let run = play(&live, vec![snapshots(0..600, true)], expected.len() as u64);
    assert_eq!(run.info.feed_id, "broker-played");
    let count = expected.len() as u64;
    assert_eq!(
        (
            run.status.trades_received,
            run.status.trades_logged,
            run.status.trades_joined,
            run.status.trades_stored,
        ),
        (count, count, count, count)
    );
    assert_eq!((run.status.gaps, run.status.trades_refused), (0, 0));
    assert_eq!(
        run.status.end_note.as_deref(),
        Some("The feed was stopped.")
    );
    assert!(!run.status.failed);
    assert_eq!(run.broker.symbols_without_volume, 1);
    // The tick files and the 1-minute bars are those of an import into a
    // database with the same daily prices. A symbol that has daily prices
    // gets no daily bar built from its ticks, from a broker as from an import.
    let same = database();
    add_daily_files(&same);
    import(&same, &run.info, &expected);
    assert_same_store(&live, &same);
    assert!(live_log_files(live.root()).unwrap().is_empty());

    // Raw and adjusted daily files are byte for byte the same, and no other
    // file is beside them.
    assert_eq!(daily_files(live.root()), daily_before);
    // Nothing of the login is in a file or in the status.
    for file in all_files(live.root()) {
        let bytes = fs::read(&file).unwrap_or_default();
        let has_it = bytes
            .windows(TOKEN.len())
            .any(|part| part == TOKEN.as_bytes());
        assert!(!has_it, "{}", file.display());
    }
    let said = format!("{:?} {:?}", run.status, run.broker);
    assert!(!said.contains(TOKEN), "{said}");
}

#[test]
fn a_killed_program_gives_a_gap_and_what_is_sent_again_is_stored_once() {
    let _scope = test_price_store_scope();
    let live = database();
    // The second program starts a little before the first one ended.
    let (first, second) = (ticks(0..120, false), ticks(100..240, false));
    let run = play(
        &live,
        vec![snapshots(0..120, false), snapshots(100..240, false)],
        (first.len() + second.len()) as u64,
    );
    assert_eq!((run.status.gaps, run.status.open_gaps), (1, 0));
    assert_eq!((run.broker.failures, run.broker.reconnects), (1, 1));
    assert_eq!(run.status.trades_logged, 260);
    // As two imports of the two deliveries: a tick that came twice is one.
    let expected = imported(&run.info, &first);
    import(&expected, &run.info, &second);
    assert_same_store(&live, &expected);
}

#[test]
fn a_restart_of_the_app_loses_no_tick_and_stores_none_twice() {
    let _scope = test_price_store_scope();
    let live = database();
    let (first, second) = (ticks(0..120, false), ticks(100..240, false));
    // The app is closed before its ticks are saved: they are in the live log
    // only, as after a kill.
    let busy = try_acquire_price_store_operation(PriceStoreOperationKind::IntradayImport).unwrap();
    let run = play(&live, vec![snapshots(0..120, false)], first.len() as u64);
    assert_eq!(
        (run.status.trades_logged, run.status.trades_joined),
        (120, 0)
    );
    assert_eq!(live_log_files(live.root()).unwrap().len(), 1);
    drop(busy);

    // The next connection saves what waited, then its own ticks.
    let run = play(&live, vec![snapshots(100..240, false)], second.len() as u64);
    assert_eq!(run.status.trades_recovered, 120);
    assert_eq!(run.status.trades_joined, 140);
    assert!(live_log_files(live.root()).unwrap().is_empty());
    let expected = imported(&run.info, &first);
    import(&expected, &run.info, &second);
    assert_same_store(&live, &expected);
}

#[test]
fn the_symbols_of_a_watchlist_are_read_by_the_names_prices_are_stored_under() {
    let live = database();
    live.connection
        .execute_batch(
            "CREATE TABLE watchlists (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
             CREATE TABLE watchlist_items (
               watchlist_id INTEGER NOT NULL, symbol TEXT NOT NULL, exchange TEXT NOT NULL,
               sort_order INTEGER NOT NULL DEFAULT 0);
             INSERT INTO watchlists VALUES (3, 'My Scanner'), (4, 'Empty'), (5, 'Odd');
             INSERT INTO watchlist_items VALUES
               (3, 'XYZ', 'NSE', 2), (3, ' abc ', 'nse', 1), (3, 'ABC', 'NSE', 3),
               (3, 'ABC', 'BSE', 4), (5, 'A/B', 'NSE', 1);",
        )
        .unwrap();
    let list = |id: i64, name: &str| {
        let picked = BrokerWatchlist {
            id,
            name: name.to_string(),
        };
        watchlist_symbols(&live.connection, &picked).map(|symbols| {
            symbols
                .into_iter()
                .map(|named| format!("{}:{}", named.exchange, named.symbol))
                .collect::<Vec<_>>()
        })
    };
    // In the list's own order, each symbol once.
    assert_eq!(
        list(3, "My Scanner").unwrap(),
        ["NSE:ABC", "NSE:XYZ", "BSE:ABC"]
    );
    // Another database, where the number is another list or none.
    for (id, name) in [(3, "Other"), (9, "My Scanner")] {
        let problem = list(id, name).unwrap_err();
        assert!(problem.contains("Pick a watchlist again"), "{problem}");
    }
    assert!(list(4, "Empty").unwrap_err().contains("has no symbols"));
    let problem = list(5, "Odd").unwrap_err();
    assert!(problem.contains("cannot get intraday prices"), "{problem}");
}
