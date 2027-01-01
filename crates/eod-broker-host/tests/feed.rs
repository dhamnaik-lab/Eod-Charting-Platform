//! A broker as a live feed, with a program that is played by the test: what
//! becomes a tick, what the status says, and what happens when the program or
//! its connection goes away. The real program is tested with the sample
//! broker.

use std::collections::{BTreeMap, VecDeque};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use eod_broker_host::{
    BrokerEvent, BrokerFeed, BrokerFeedHandle, BrokerFeedParts, BrokerFeedPhase, BrokerWire,
    FeedTimes, PastBars, PastProblem, TradingSession,
};
use eod_plugin_sdk::broker::{
    BrokerBarSizeV1, BrokerBarV1, BrokerFoundV1, BrokerHoursV1, BrokerListedV1, BrokerLogLevelV1,
    BrokerLoginFieldV1, BrokerMessageV1, BrokerPriceV1, BrokerReadyV1, BrokerSecretV1,
    BrokerSymbolKindV1, BrokerSymbolV1, BrokerValuesV1, BrokerVolumeV1, HostMessageV1,
};
use eod_plugin_sdk::live_feed::{
    LiveFeedSinkV1, LiveFeedV1, LiveSymbolV1, LiveTradeV1, LIVE_FEED_STOPPED,
};
use eod_plugin_sdk::v1::{PluginError, PluginResult};

const SECOND: i64 = 1_000_000;
/// 12:00 UTC of a day.
const NOON: i64 = 1_799_971_200 * SECOND + 12 * 3_600 * SECOND;
const TOKEN: &str = "kept-token-4711";

fn quick() -> FeedTimes {
    FeedTimes {
        answer: Duration::from_millis(400),
        retry: [
            Duration::from_millis(20),
            Duration::from_millis(40),
            Duration::from_millis(60),
            Duration::from_millis(80),
        ],
        failures: 5,
        within: Duration::from_secs(600),
    }
}

/// What the played program does, and what it was told.
#[derive(Default)]
struct World {
    waiting: VecDeque<BrokerEvent>,
    heard: Vec<HostMessageV1>,
    starts: u32,
    stops: u32,
    /// Whether a program runs.
    running: bool,
    max_symbols: u32,
    no_login_fields: bool,
    /// The program does not start.
    start_problem: Option<String>,
    /// It gives no answer to this kind of message.
    silent_to: Option<&'static str>,
    /// It refuses the saved login.
    refuses_login: bool,
    /// It answers a symbol search for other symbols.
    answers_for_others: bool,
    /// It cannot give prices.
    no_prices: bool,
    trading_hours: Vec<BrokerHoursV1>,
    /// When each program was started.
    started_at: Vec<Instant>,
}

type Shared = Arc<Mutex<World>>;

struct Played {
    world: Shared,
    ready: BrokerReadyV1,
}

fn say(world: &mut World, message: BrokerMessageV1) {
    world.waiting.push_back(BrokerEvent::Message(message));
}

impl BrokerWire for Played {
    fn ready(&self) -> &BrokerReadyV1 {
        &self.ready
    }

    fn send(&self, message: &HostMessageV1) -> Result<(), String> {
        let mut world = self.world.lock().unwrap();
        if !world.running {
            return Err("The broker's program has ended.".to_string());
        }
        world.heard.push(message.clone());
        let kind = match message {
            HostMessageV1::Login { .. } => "login",
            HostMessageV1::FindSymbols { .. } => "findSymbols",
            HostMessageV1::StartPrices { .. } => "startPrices",
            _ => "",
        };
        if world.silent_to == Some(kind) {
            return Ok(());
        }
        match message {
            HostMessageV1::Login { saved, .. } => {
                let has_key = saved.get("token").map(BrokerSecretV1::reveal) == Some(TOKEN);
                let good = (has_key || world.no_login_fields) && !world.refuses_login;
                say(
                    &mut world,
                    BrokerMessageV1::LoginState {
                        logged_in: good,
                        ends_at_us: None,
                        problem: (!good).then(|| format!("The key {TOKEN} is too old.")),
                    },
                );
            }
            HostMessageV1::FindSymbols {
                request_id,
                symbols,
            } => {
                let found = symbols
                    .iter()
                    .map(|symbol| BrokerFoundV1 {
                        exchange: symbol.exchange.clone(),
                        symbol: if world.answers_for_others {
                            format!("{}-EQ", symbol.symbol)
                        } else {
                            symbol.symbol.clone()
                        },
                        known: !symbol.symbol.starts_with("NOT"),
                        name: None,
                    })
                    .collect();
                say(
                    &mut world,
                    BrokerMessageV1::Symbols {
                        request_id: *request_id,
                        symbols: found,
                    },
                );
            }
            HostMessageV1::StartPrices { .. } => {
                let answer = if world.no_prices {
                    BrokerMessageV1::Failed {
                        request_id: None,
                        message: format!("The broker is closed for {TOKEN}."),
                    }
                } else {
                    BrokerMessageV1::Connected
                };
                say(&mut world, answer);
            }
            _ => {}
        }
        Ok(())
    }

    fn next_event(&self, wait: Duration) -> Option<BrokerEvent> {
        let until = Instant::now() + wait;
        loop {
            {
                let mut world = self.world.lock().unwrap();
                if !world.running {
                    return Some(BrokerEvent::Ended(
                        "The broker's program has ended.".to_string(),
                    ));
                }
                if let Some(event) = world.waiting.pop_front() {
                    return Some(event);
                }
            }
            if Instant::now() >= until {
                return None;
            }
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    fn stop(self: Box<Self>) {
        let mut world = self.world.lock().unwrap();
        world.stops += 1;
        world.running = false;
        world.waiting.clear();
    }
}

/// What the app's live feed was told.
#[derive(Clone, Debug, PartialEq)]
enum Told {
    Trades(Vec<LiveTradeV1>),
    GapStarted(i64),
    GapEnded(i64),
}

#[derive(Default)]
struct Sink {
    told: Mutex<Vec<Told>>,
    heartbeats: Mutex<u32>,
    stop: AtomicBool,
}

impl LiveFeedSinkV1 for Sink {
    fn trades(&self, trades: &[LiveTradeV1]) -> PluginResult<()> {
        self.told
            .lock()
            .unwrap()
            .push(Told::Trades(trades.to_vec()));
        Ok(())
    }

    fn heartbeat(&self) -> PluginResult<()> {
        *self.heartbeats.lock().unwrap() += 1;
        Ok(())
    }

    fn delivery_started(&self) -> PluginResult<()> {
        Ok(())
    }

    fn gap_started(&self, start_us: i64) -> PluginResult<()> {
        self.told.lock().unwrap().push(Told::GapStarted(start_us));
        Ok(())
    }

    fn gap_ended(&self, end_us: i64) -> PluginResult<()> {
        self.told.lock().unwrap().push(Told::GapEnded(end_us));
        Ok(())
    }

    fn gap_filled(&self, _start_us: i64, _end_us: i64) -> PluginResult<()> {
        Ok(())
    }

    fn stop_requested(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
}

struct Setup {
    world: Shared,
    handle: BrokerFeedHandle,
    /// The login as the feed kept it last.
    kept: Arc<Mutex<Option<BrokerValuesV1>>>,
}

fn symbols(names: &[&str]) -> Vec<LiveSymbolV1> {
    names
        .iter()
        .map(|name| LiveSymbolV1 {
            exchange: "X".to_string(),
            symbol: (*name).to_string(),
        })
        .collect()
}

fn token() -> BrokerValuesV1 {
    BTreeMap::from([("token".to_string(), BrokerSecretV1::new(TOKEN))])
}

fn connect(
    names: &[&str],
    saved: BrokerValuesV1,
    volume: BrokerVolumeV1,
    prepare: impl FnOnce(&mut World),
) -> (Setup, Result<BrokerFeed, String>) {
    let world = Shared::default();
    {
        let mut world = world.lock().unwrap();
        world.max_symbols = 4;
        prepare(&mut world);
    }
    let handle = BrokerFeedHandle::new("played", "Played broker");
    let kept = Arc::new(Mutex::new(None));
    let (starting, keeping) = (Arc::clone(&world), Arc::clone(&kept));
    let parts = BrokerFeedParts {
        id: "played".to_string(),
        name: "Played broker".to_string(),
        symbols: symbols(names),
        codes: Vec::new(),
        saved,
        start: Box::new(move |_| {
            let mut world = starting.lock().unwrap();
            if let Some(problem) = world.start_problem.clone() {
                return Err(problem);
            }
            world.starts += 1;
            world.running = true;
            world.waiting.clear();
            world.started_at.push(Instant::now());
            let field = BrokerLoginFieldV1 {
                name: "pin".to_string(),
                label: "PIN".to_string(),
                secret: true,
            };
            Ok(Box::new(Played {
                world: Arc::clone(&starting),
                ready: BrokerReadyV1 {
                    contract_version: 1,
                    login_fields: if world.no_login_fields {
                        Vec::new()
                    } else {
                        vec![field]
                    },
                    login_help: String::new(),
                    max_symbols: world.max_symbols,
                    heartbeat_ms: 1_000,
                    utc_offset_minutes: 330,
                    time_precision_us: 1_000_000,
                    volume,
                    gives_symbol_list: true,
                    trading_hours: world.trading_hours.clone(),
                    history: Vec::new(),
                    history_pause_ms: 350,
                },
            }) as Box<dyn BrokerWire>)
        }),
        keep: Box::new(move |saved| {
            *keeping.lock().unwrap() = Some(saved.clone());
            Ok(())
        }),
        times: quick(),
        own_hours: BTreeMap::new(),
        clock: || NOON,
    };
    let feed = BrokerFeed::connect(parts, &handle);
    (
        Setup {
            world,
            handle,
            kept,
        },
        feed,
    )
}

fn connected(names: &[&str]) -> (Setup, BrokerFeed) {
    let (setup, feed) = connect(names, token(), BrokerVolumeV1::DayTotal, |_| {});
    (setup, feed.unwrap())
}

struct Run {
    sink: Arc<Sink>,
    thread: Option<JoinHandle<PluginResult<()>>>,
}

fn run(mut feed: BrokerFeed) -> Run {
    let sink = Arc::new(Sink::default());
    let running = Arc::clone(&sink);
    let thread = std::thread::spawn(move || feed.run(&*running));
    Run {
        sink,
        thread: Some(thread),
    }
}

/// Runs the feed, and waits until the broker gives prices.
fn running(setup: &Setup, feed: BrokerFeed) -> Run {
    let run = run(feed);
    wait_for("the connection", || {
        setup.handle.status().phase == BrokerFeedPhase::Connected
    });
    run
}

impl Run {
    fn told(&self) -> Vec<Told> {
        self.sink.told.lock().unwrap().clone()
    }

    fn trades(&self) -> Vec<LiveTradeV1> {
        self.told()
            .into_iter()
            .filter_map(|told| match told {
                Told::Trades(trades) => Some(trades),
                _ => None,
            })
            .flatten()
            .collect()
    }

    fn end(&mut self) -> PluginResult<()> {
        self.thread.take().unwrap().join().unwrap()
    }

    fn stop(&mut self) -> PluginError {
        self.sink.stop.store(true, Ordering::SeqCst);
        self.end().unwrap_err()
    }
}

fn wait_for(what: &str, done: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(10);
    while !done() {
        assert!(Instant::now() < until, "waited too long for {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
}

fn price(symbol: u32, time_us: i64, price: &str, volume: Option<u64>) -> BrokerPriceV1 {
    BrokerPriceV1 {
        symbol,
        time_us,
        price: price.to_string(),
        volume,
    }
}

fn send(setup: &Setup, message: BrokerMessageV1) {
    say(&mut setup.world.lock().unwrap(), message);
}

fn send_prices(setup: &Setup, prices: Vec<BrokerPriceV1>) {
    send(setup, BrokerMessageV1::Prices { prices });
}

fn tick(symbol_index: u32, time_us: i64, hundredths: i64, size: u64) -> LiveTradeV1 {
    LiveTradeV1 {
        symbol_index,
        time_us,
        price: hundredths * 1_000_000,
        size,
        side: eod_plugin_sdk::live_feed::LiveSideV1::Unknown,
        sequence: None,
    }
}

fn count_heard(setup: &Setup, is_it: impl Fn(&HostMessageV1) -> bool) -> usize {
    let world = setup.world.lock().unwrap();
    world.heard.iter().filter(|message| is_it(message)).count()
}

fn start_prices(message: &HostMessageV1) -> bool {
    matches!(message, HostMessageV1::StartPrices { .. })
}

#[test]
fn a_snapshot_becomes_a_tick_when_something_traded_or_the_price_moved() {
    let (setup, feed) = connected(&["ABC", "INDEX"]);
    let info = feed.info().clone();
    assert_eq!(info.feed_id, "broker-played");
    assert_eq!(info.symbols, symbols(&["ABC", "INDEX"]));
    assert_eq!(
        (
            info.utc_offset_minutes,
            info.time_precision_us,
            info.heartbeat_ms
        ),
        (330, 1_000_000, 1_000)
    );
    let mut run = running(&setup, feed);
    send_prices(
        &setup,
        vec![
            // The first total: what traded before is not known.
            price(0, NOON, "100.05", Some(5_000)),
            // An index has no volume.
            price(1, NOON, "25000.5", None),
        ],
    );
    send_prices(
        &setup,
        vec![
            price(0, NOON + SECOND, "100.10", Some(5_250)),
            // Nothing new: no tick.
            price(1, NOON + SECOND, "25000.5", None),
        ],
    );
    send_prices(
        &setup,
        vec![
            // Nothing traded and the same price: no tick.
            price(0, NOON + 2 * SECOND, "100.10", Some(5_250)),
            price(1, NOON + 2 * SECOND, "25001", None),
            // A symbol that was not asked for.
            price(7, NOON + 2 * SECOND, "1", Some(1)),
        ],
    );
    send_prices(
        &setup,
        vec![
            // The price moved without a trade, and then the total fell.
            price(0, NOON + 3 * SECOND, "100.15", Some(5_250)),
            price(0, NOON + 4 * SECOND, "100.20", Some(40)),
            price(0, NOON + 5 * SECOND, "100.20", Some(70)),
        ],
    );
    wait_for("the last tick", || run.trades().len() == 7);
    assert_eq!(
        run.trades(),
        vec![
            tick(0, NOON, 10_005, 0),
            tick(1, NOON, 2_500_050, 0),
            tick(0, NOON + SECOND, 10_010, 250),
            tick(1, NOON + 2 * SECOND, 2_500_100, 0),
            tick(0, NOON + 3 * SECOND, 10_015, 0),
            tick(0, NOON + 4 * SECOND, 10_020, 0),
            tick(0, NOON + 5 * SECOND, 10_020, 30),
        ]
    );
    send(&setup, BrokerMessageV1::Alive);
    send(&setup, BrokerMessageV1::Skipped { count: 12 });
    send(
        &setup,
        BrokerMessageV1::Removed {
            symbol: 1,
            reason: "It is not traded any more.".to_string(),
        },
    );
    wait_for("the status", || setup.handle.status().removed_count == 1);
    let status = setup.handle.status();
    assert_eq!(status.phase, BrokerFeedPhase::Connected);
    assert_eq!((status.symbol_count, status.max_symbols), (2, 4));
    assert_eq!((status.prices_left_out, status.prices_refused), (12, 1));
    assert_eq!((status.symbols_without_volume, status.volume_fell), (1, 1));
    assert!(status.sends_volume);
    assert_eq!(status.removed[0].symbol, "X:INDEX");
    assert!(*run.sink.heartbeats.lock().unwrap() >= 1);
    // No gap, and the feed stops when the app says so.
    assert!(run
        .told()
        .iter()
        .all(|told| matches!(told, Told::Trades(_))));
    assert_eq!(run.stop().code, LIVE_FEED_STOPPED);
    assert!(setup.handle.has_ended());
    assert_eq!(setup.handle.status().phase, BrokerFeedPhase::Ended);
    assert_eq!(setup.world.lock().unwrap().stops, 1);
}

#[test]
fn a_broker_without_volume_gives_a_tick_for_each_new_price() {
    let (setup, feed) = connect(&["ABC"], token(), BrokerVolumeV1::None, |_| {});
    let mut run = running(&setup, feed.unwrap());
    for (step, text) in ["7", "7", "7.5", "7.5", "7"].into_iter().enumerate() {
        // A volume that the broker did not announce is not used.
        send_prices(&setup, vec![price(0, NOON + step as i64, text, Some(99))]);
    }
    wait_for("three ticks", || run.trades().len() == 3);
    assert_eq!(
        run.trades(),
        vec![
            tick(0, NOON, 700, 0),
            tick(0, NOON + 2, 750, 0),
            tick(0, NOON + 4, 700, 0)
        ]
    );
    let status = setup.handle.status();
    assert!(!status.sends_volume);
    assert_eq!(status.symbols_without_volume, 1);
    run.stop();
}

#[test]
fn a_new_day_of_the_broker_starts_its_totals_again() {
    let (setup, feed) = connected(&["ABC"]);
    let mut run = running(&setup, feed);
    // The broker's clock is 5 hours 30 minutes ahead of UTC: its day ends at
    // 18:30 UTC.
    let evening = NOON + 6 * 3_600 * SECOND + 29 * 60 * SECOND;
    send_prices(
        &setup,
        vec![
            price(0, evening, "10", Some(900)),
            price(0, evening + SECOND, "10", Some(950)),
            // After its midnight the count starts again, and is no fall.
            price(0, evening + 120 * SECOND, "11", Some(20)),
            price(0, evening + 121 * SECOND, "11", Some(25)),
        ],
    );
    wait_for("four ticks", || run.trades().len() == 4);
    let sizes: Vec<u64> = run.trades().iter().map(|trade| trade.size).collect();
    assert_eq!(sizes, [0, 50, 0, 5]);
    assert_eq!(setup.handle.status().volume_fell, 0);
    run.stop();
}

/// Connected to a broker whose exchange `X` trades from 17:00 to 17:31. On its
/// clock, [`NOON`] is Friday, 17:30.
fn with_hours(names: &[&str]) -> (Setup, BrokerFeed) {
    let (setup, feed) = connect(names, token(), BrokerVolumeV1::DayTotal, |world| {
        world.trading_hours = vec![BrokerHoursV1 {
            exchange: "X".to_string(),
            start_minute: 17 * 60,
            end_minute: 17 * 60 + 31,
        }];
    });
    (setup, feed.unwrap())
}

const MINUTE: i64 = 60 * SECOND;

#[test]
fn prices_outside_the_trading_hours_are_left_out_and_counted() {
    let (setup, feed) = with_hours(&["ABC", "INDEX"]);
    let shown = setup.handle.status().trading_hours;
    assert_eq!(shown.len(), 1);
    assert!(shown[0].exchange == "X" && !shown[0].own);
    let mut run = running(&setup, feed);
    send_prices(
        &setup,
        vec![
            // Before the start: two of a share, and one of an index twice.
            price(0, NOON - 40 * MINUTE, "10", Some(100)),
            price(0, NOON - 31 * MINUTE, "10", Some(900)),
            price(1, NOON - 32 * MINUTE, "50", None),
            price(1, NOON - 31 * MINUTE, "50", None),
            // The first that count. The 800 of before are not given to them,
            // and the index has a price although it did not move.
            price(0, NOON - 30 * MINUTE, "10", Some(950)),
            price(1, NOON - 30 * MINUTE, "50", None),
            price(0, NOON, "11", Some(960)),
            // After the end, and the same time of the day before.
            price(0, NOON + MINUTE, "12", Some(990)),
            price(0, NOON - 24 * 60 * MINUTE, "9", Some(990)),
        ],
    );
    wait_for("three ticks", || run.trades().len() == 3);
    assert_eq!(
        run.trades(),
        [
            tick(0, NOON - 30 * MINUTE, 1_000, 50),
            tick(1, NOON - 30 * MINUTE, 5_000, 0),
            tick(0, NOON, 1_100, 10),
        ]
    );
    let status = setup.handle.status();
    assert_eq!(status.prices_outside_hours, 5);
    assert_eq!((status.prices_refused, status.volume_fell), (0, 0));
    run.stop();
}

#[test]
fn hours_of_the_user_come_first_and_a_special_session_can_be_saved() {
    let (setup, feed) = with_hours(&["ABC"]);
    let mut run = running(&setup, feed);
    send_prices(&setup, vec![price(0, NOON + MINUTE, "10", Some(100))]);
    wait_for("a price left out", || {
        setup.handle.status().prices_outside_hours == 1
    });
    // Other hours, while it runs.
    let own = TradingSession {
        start_minute: 17 * 60,
        end_minute: 17 * 60 + 35,
    };
    setup
        .handle
        .set_own_hours(BTreeMap::from([("X".to_string(), own)]));
    assert!(setup.handle.status().trading_hours[0].own);
    send_prices(
        &setup,
        vec![
            price(0, NOON + 4 * MINUTE, "11", Some(110)),
            price(0, NOON + 5 * MINUTE, "12", Some(120)),
        ],
    );
    // The host counts what it leaves out just before it hands on the trades.
    wait_for("the second price left out, and the first trade", || {
        setup.handle.status().prices_outside_hours == 2 && !run.trades().is_empty()
    });
    assert_eq!(run.trades(), [tick(0, NOON + 4 * MINUTE, 1_100, 10)]);
    // Without them, those of the broker count again.
    setup.handle.set_own_hours(BTreeMap::new());
    assert!(!setup.handle.status().trading_hours[0].own);

    assert!(!setup.handle.status().saves_all_today);
    setup.handle.save_all_today(NOON);
    assert!(setup.handle.status().saves_all_today);
    send_prices(
        &setup,
        vec![
            price(0, NOON + 60 * MINUTE, "13", Some(130)),
            // Still only those of today.
            price(0, NOON - 24 * 60 * MINUTE, "9", Some(140)),
        ],
    );
    wait_for("the third price left out", || {
        setup.handle.status().prices_outside_hours == 3 && run.trades().len() > 1
    });
    assert_eq!(
        run.trades().last(),
        Some(&tick(0, NOON + 60 * MINUTE, 1_300, 10))
    );
    run.stop();
}

#[test]
fn a_connection_is_back_also_when_its_first_prices_are_left_out() {
    let (setup, feed) = with_hours(&["ABC"]);
    let mut run = running(&setup, feed);
    send_prices(&setup, vec![price(0, NOON, "10", Some(100))]);
    wait_for("a tick", || run.trades().len() == 1);
    send(
        &setup,
        BrokerMessageV1::Disconnected {
            reason: "Away.".to_string(),
        },
    );
    wait_for("the connection again", || {
        setup.handle.status().reconnects == 1
    });
    send_prices(&setup, vec![price(0, NOON + 30 * MINUTE, "12", Some(400))]);
    wait_for("the end of the gap", || {
        run.told()
            .iter()
            .any(|told| matches!(told, Told::GapEnded(_)))
    });
    assert_eq!(run.trades().len(), 1);
    run.stop();
}

#[test]
fn symbols_the_broker_does_not_know_are_listed_and_left_out() {
    let (setup, feed) = connected(&["ABC", "NOT1", "XYZ", "NOT2"]);
    // The program is asked for what it knows only, by the app's own names.
    assert_eq!(feed.info().symbols, symbols(&["ABC", "XYZ"]));
    let status = setup.handle.status();
    assert_eq!((status.symbol_count, status.unknown_count), (2, 2));
    assert_eq!(status.unknown, ["X:NOT1", "X:NOT2"]);
    drop(feed);
    assert!(setup.handle.has_ended());
    assert_eq!(setup.world.lock().unwrap().stops, 1);
}

#[test]
fn a_connection_that_cannot_work_is_refused_with_what_to_do() {
    let refused = |names: &[&str], saved: BrokerValuesV1, prepare: fn(&mut World)| {
        let (setup, feed) = connect(names, saved, BrokerVolumeV1::DayTotal, prepare);
        let problem = feed.err().expect("it must be refused");
        // Nothing runs on, and nothing of the login is told.
        assert!(setup.handle.has_ended());
        assert_eq!(setup.handle.status().problem.as_deref(), Some(&*problem));
        assert!(!setup.world.lock().unwrap().running);
        assert!(!problem.contains(TOKEN), "{problem}");
        problem
    };
    let many = ["A", "B", "C", "D", "E"];
    let problem = refused(&many, token(), |_| {});
    assert!(
        problem.contains("has 5 symbols") && problem.contains("allows 4"),
        "{problem}"
    );
    let problem = refused(&["NOT1", "NOT2"], token(), |_| {});
    assert!(problem.contains("knows none of the 2 symbols"), "{problem}");
    let problem = refused(&["ABC"], BTreeMap::new(), |_| {});
    assert!(problem.contains("no saved login"), "{problem}");
    let problem = refused(&["ABC"], token(), |world| world.refuses_login = true);
    assert!(
        problem.contains("has ended") && problem.contains("The key *** is too old."),
        "{problem}"
    );
    let problem = refused(&["ABC"], token(), |world| {
        world.answers_for_others = true;
    });
    assert!(problem.contains("other symbols"), "{problem}");
    let problem = refused(&["ABC"], token(), |world| {
        world.silent_to = Some("findSymbols");
    });
    assert!(problem.contains("did not answer within"), "{problem}");
    let problem = refused(&["ABC"], token(), |world| {
        world.start_problem = Some("Brokers are switched off.".to_string());
    });
    assert_eq!(problem, "Brokers are switched off.");
}

#[test]
fn a_broker_that_asks_for_no_login_connects_without_a_saved_one() {
    let (setup, feed) = connect(&["ABC"], BTreeMap::new(), BrokerVolumeV1::None, |world| {
        world.no_login_fields = true;
    });
    assert_eq!(feed.unwrap().info().symbols, symbols(&["ABC"]));
    assert_eq!(
        count_heard(&setup, |m| matches!(m, HostMessageV1::Login { .. })),
        1
    );
}

#[test]
fn an_ended_program_gives_a_gap_and_a_new_program_goes_on() {
    let (setup, feed) = connected(&["ABC"]);
    let mut run = running(&setup, feed);
    send_prices(
        &setup,
        vec![
            price(0, NOON, "50", Some(100)),
            price(0, NOON + SECOND, "51", Some(160)),
        ],
    );
    wait_for("the first ticks", || run.trades().len() == 2);
    // The program is killed.
    setup.world.lock().unwrap().running = false;
    wait_for("the gap", || setup.handle.status().failures == 1);
    let status = setup.handle.status();
    assert!(matches!(
        status.phase,
        BrokerFeedPhase::Waiting | BrokerFeedPhase::Connecting | BrokerFeedPhase::Connected
    ));
    wait_for("the new program", || {
        setup.handle.status().phase == BrokerFeedPhase::Connected
            && setup.world.lock().unwrap().starts == 2
    });
    assert_eq!(setup.handle.status().reconnects, 1);
    assert_eq!(setup.handle.status().problem, None);
    // It was logged in with the saved login, and asked for the same symbols.
    assert_eq!(
        count_heard(&setup, |m| matches!(m, HostMessageV1::Login { .. })),
        2
    );
    assert_eq!(count_heard(&setup, start_prices), 2);
    assert_eq!(
        count_heard(&setup, |m| matches!(m, HostMessageV1::FindSymbols { .. })),
        1
    );
    // The same price as before the gap is a tick: it is the first one after it.
    send_prices(
        &setup,
        vec![
            price(0, NOON + 30 * SECOND, "51", Some(900)),
            price(0, NOON + 31 * SECOND, "51", Some(905)),
        ],
    );
    wait_for("the ticks after the gap", || run.trades().len() == 4);
    assert_eq!(
        run.told(),
        vec![
            Told::Trades(vec![
                tick(0, NOON, 5_000, 0),
                tick(0, NOON + SECOND, 5_100, 60)
            ]),
            Told::GapStarted(NOON + SECOND),
            Told::GapEnded(NOON + 30 * SECOND),
            // What traded during the gap is not put on the first tick after it.
            Told::Trades(vec![
                tick(0, NOON + 30 * SECOND, 5_100, 0),
                tick(0, NOON + 31 * SECOND, 5_100, 5)
            ]),
        ]
    );
    run.stop();
    assert!(!setup.world.lock().unwrap().running);
}

#[test]
fn a_lost_connection_is_tried_again_with_the_same_program() {
    let (setup, feed) = connected(&["ABC"]);
    let mut run = running(&setup, feed);
    send_prices(&setup, vec![price(0, NOON, "50", Some(100))]);
    wait_for("the first tick", || run.trades().len() == 1);
    send(
        &setup,
        BrokerMessageV1::Disconnected {
            reason: format!("The broker closed the line of {TOKEN}."),
        },
    );
    wait_for("the second try", || count_heard(&setup, start_prices) == 2);
    wait_for("the connection", || {
        setup.handle.status().phase == BrokerFeedPhase::Connected
    });
    assert_eq!(setup.world.lock().unwrap().starts, 1);
    // Without a price, a sign of life ends the gap.
    send(&setup, BrokerMessageV1::Alive);
    wait_for("the end of the gap", || run.told().len() == 3);
    let told = run.told();
    assert_eq!(told[1], Told::GapStarted(NOON));
    assert!(matches!(told[2], Told::GapEnded(end) if end > NOON && end < NOON + 60 * SECOND));
    run.stop();
}

#[test]
fn five_failures_stop_the_tries_and_each_waits_longer() {
    let (setup, feed) = connected(&["ABC"]);
    let mut run = running(&setup, feed);
    send_prices(&setup, vec![price(0, NOON, "50", Some(100))]);
    wait_for("the first tick", || run.trades().len() == 1);
    {
        let mut world = setup.world.lock().unwrap();
        world.no_prices = true;
        world.running = false;
    }
    let error = run.end().unwrap_err();
    assert_ne!(error.code, LIVE_FEED_STOPPED);
    assert!(
        error.message.contains("failed 5 times within 10 minutes")
            && error.message.contains("The broker is closed for ***.")
            && error.message.contains("Choose Connect"),
        "{}",
        error.message
    );
    let status = setup.handle.status();
    assert_eq!(status.phase, BrokerFeedPhase::Ended);
    assert_eq!((status.failures, status.reconnects), (5, 0));
    assert_eq!(status.problem.as_deref(), Some(&*error.message));
    // One gap for all of it, and it stays open.
    assert_eq!(&run.told()[1..], &[Told::GapStarted(NOON)]);
    let world = setup.world.lock().unwrap();
    assert!(!world.running);
    // The killed program was started once more; after that it ran and only
    // refused the prices, so it was asked again after 40, 60 and 80 ms.
    assert_eq!(world.starts, 2);
    let asked = world.heard.iter().filter(|m| start_prices(m)).count();
    assert_eq!(asked, 5);
    let waited = world.started_at[1].duration_since(world.started_at[0]);
    assert!(waited >= Duration::from_millis(20), "{waited:?}");
}

#[test]
fn a_program_that_does_not_answer_is_ended_and_started_again() {
    let (setup, feed) = connected(&["ABC"]);
    setup.world.lock().unwrap().silent_to = Some("startPrices");
    let mut run = run(feed);
    wait_for("the program's end", || setup.handle.status().failures == 1);
    let status = setup.handle.status();
    let problem = status.problem.unwrap_or_default();
    assert!(
        problem.contains("did not answer within 0.4 seconds and was stopped"),
        "{problem}"
    );
    setup.world.lock().unwrap().silent_to = None;
    wait_for("the new program", || {
        setup.handle.status().phase == BrokerFeedPhase::Connected
    });
    assert!(setup.world.lock().unwrap().starts >= 2);
    // No price came before, so there is no gap to record.
    assert!(run.told().is_empty());
    run.stop();
}

#[test]
fn an_ended_login_is_not_tried_again() {
    for after_a_break in [false, true] {
        let (setup, feed) = connected(&["ABC"]);
        let mut run = running(&setup, feed);
        wait_for("the connection", || {
            setup.handle.status().phase == BrokerFeedPhase::Connected
        });
        if after_a_break {
            let mut world = setup.world.lock().unwrap();
            world.refuses_login = true;
            world.running = false;
        } else {
            send(
                &setup,
                BrokerMessageV1::LoginState {
                    logged_in: false,
                    ends_at_us: None,
                    problem: Some(format!("The key {TOKEN} is too old.")),
                },
            );
        }
        let error = run.end().unwrap_err();
        assert!(
            error
                .message
                .contains("The login of Played broker has ended.")
                && error.message.contains("Choose Log in…")
                && !error.message.contains(TOKEN),
            "{}",
            error.message
        );
        let world = setup.world.lock().unwrap();
        assert!(!world.running);
        assert_eq!(world.starts, 1 + u32::from(after_a_break));
        assert_eq!(setup.handle.status().failures, u64::from(after_a_break));
    }
}

#[test]
fn a_key_the_broker_sends_while_connected_is_kept_and_never_shown() {
    let (setup, feed) = connected(&["ABC"]);
    let mut run = running(&setup, feed);
    let new_key = "new-key-0815";
    send(
        &setup,
        BrokerMessageV1::SaveSecret {
            name: "token".to_string(),
            value: BrokerSecretV1::new(new_key),
        },
    );
    send(
        &setup,
        BrokerMessageV1::SaveSecret {
            name: "second".to_string(),
            value: BrokerSecretV1::new("second-key"),
        },
    );
    send(
        &setup,
        BrokerMessageV1::DeleteSecret {
            name: "second".to_string(),
        },
    );
    send(
        &setup,
        BrokerMessageV1::Log {
            level: BrokerLogLevelV1::Info,
            message: format!("Changed {TOKEN} to {new_key}."),
        },
    );
    wait_for("the note", || !setup.handle.status().notes.is_empty());
    let kept = setup.kept.lock().unwrap().clone().unwrap();
    assert_eq!(kept.len(), 1);
    assert_eq!(kept["token"].reveal(), new_key);
    let status = setup.handle.status();
    assert_eq!(status.notes, ["Changed *** to ***."]);
    assert_eq!(status.login_not_saved, None);
    // A new program gets the new key.
    setup.world.lock().unwrap().running = false;
    wait_for("the new program", || {
        setup.world.lock().unwrap().starts == 2
    });
    wait_for("its login", || {
        count_heard(&setup, |m| matches!(m, HostMessageV1::Login { .. })) == 2
    });
    {
        let world = setup.world.lock().unwrap();
        let logins: Vec<_> = world
            .heard
            .iter()
            .filter_map(|message| match message {
                HostMessageV1::Login { saved, values } => {
                    assert!(values.is_empty());
                    Some(saved["token"].reveal().to_string())
                }
                _ => None,
            })
            .collect();
        assert_eq!(logins, [TOKEN, new_key]);
    }
    // The played program takes the old key only, so the login has ended.
    let error = run.end().unwrap_err();
    let all = format!("{error:?} {:?}", setup.handle.status());
    assert!(!all.contains(TOKEN) && !all.contains(new_key), "{all}");
}

#[test]
fn the_page_can_stop_a_feed_and_wait_for_its_end() {
    let (setup, feed) = connected(&["ABC"]);
    let mut run = running(&setup, feed);
    wait_for("the connection", || {
        setup.handle.status().phase == BrokerFeedPhase::Connected
    });
    assert!(!setup.handle.wait_until_ended(Duration::from_millis(20)));
    setup.handle.stop();
    assert!(setup.handle.wait_until_ended(Duration::from_secs(10)));
    assert_eq!(run.end().unwrap_err().code, LIVE_FEED_STOPPED);
    let status = setup.handle.status();
    assert_eq!(
        (status.phase, status.problem),
        (BrokerFeedPhase::Ended, None)
    );
    assert_eq!(setup.world.lock().unwrap().stops, 1);
}

fn listed(name: &str) -> BrokerListedV1 {
    BrokerListedV1 {
        code: name.to_string(),
        name: name.to_string(),
        description: None,
        kind: BrokerSymbolKindV1::Share,
        exchange: "X".to_string(),
        symbol: name.to_string(),
        expiry: None,
        strike: None,
        lot_size: None,
        price_step: None,
        isin: None,
    }
}

/// Asks for the list on a thread of its own, as the page does.
fn ask_for_list(
    setup: &Setup,
    before: usize,
    wait: Duration,
) -> (JoinHandle<Result<Vec<BrokerListedV1>, String>>, u64) {
    let handle = setup.handle.clone();
    let asking =
        std::thread::spawn(move || handle.symbol_list(vec![BrokerSymbolKindV1::Share], wait));
    let asked = |message: &HostMessageV1| matches!(message, HostMessageV1::ListSymbols { .. });
    wait_for("the question", || count_heard(setup, asked) > before);
    let world = setup.world.lock().unwrap();
    let number = world.heard.iter().rev().find_map(|message| match message {
        HostMessageV1::ListSymbols { request_id, .. } => Some(*request_id),
        _ => None,
    });
    (asking, number.unwrap())
}

#[test]
fn the_list_comes_while_the_prices_go_on() {
    let (setup, feed) = connected(&["ABC"]);
    let long = Duration::from_secs(10);
    // Not before it is connected.
    assert!(setup.handle.symbol_list(Vec::new(), long).is_err());
    let mut run = running(&setup, feed);
    let (asking, request_id) = ask_for_list(&setup, 0, long);
    let part = |name: &str, more| BrokerMessageV1::SymbolList {
        request_id,
        symbols: vec![listed(name)],
        more,
    };
    send(&setup, part("ONE", true));
    send_prices(&setup, vec![price(0, NOON, "10", Some(5))]);
    wait_for("a price between two parts", || run.trades().len() == 1);
    assert!(!asking.is_finished());
    send(&setup, part("TWO", false));
    let names: Vec<_> = asking.join().unwrap().unwrap();
    assert_eq!(names, [listed("ONE"), listed("TWO")]);
    let starts = setup.world.lock().unwrap().starts;
    assert_eq!((starts, count_heard(&setup, start_prices)), (1, 1));

    // It says why it cannot, and the prices do not end.
    let (asking, request_id) = ask_for_list(&setup, 1, long);
    let message = format!("Closed for {TOKEN}.");
    let request_id = Some(request_id);
    send(
        &setup,
        BrokerMessageV1::Failed {
            request_id,
            message,
        },
    );
    let problem = asking.join().unwrap().unwrap_err();
    assert!(
        problem.starts_with("Closed for") && !problem.contains(TOKEN),
        "{problem}"
    );

    // No answer in time. A late one is not taken for that of the next question.
    let (asking, request_id) = ask_for_list(&setup, 2, Duration::from_millis(500));
    assert!(asking.join().unwrap().unwrap_err().contains("did not give"));
    let late = BrokerMessageV1::SymbolList {
        request_id,
        symbols: vec![listed("OLD")],
        more: false,
    };
    let (asking, next) = ask_for_list(&setup, 3, long);
    send(&setup, late);
    send_prices(&setup, vec![price(0, NOON + SECOND, "11", Some(6))]);
    wait_for("the next price", || run.trades().len() == 2);
    assert!(next != request_id && !asking.is_finished());
    let symbols = vec![listed("NEW")];
    let (request_id, more) = (next, false);
    send(
        &setup,
        BrokerMessageV1::SymbolList {
            request_id,
            symbols,
            more,
        },
    );
    assert_eq!(asking.join().unwrap().unwrap(), [listed("NEW")]);

    // Nobody waits for a feed that has ended.
    let (asking, _) = ask_for_list(&setup, 4, long);
    run.stop();
    assert!(asking.join().unwrap().unwrap_err().contains("disconnected"));
    assert!(setup.handle.symbol_list(Vec::new(), long).is_err());
}

fn bar(time_us: i64) -> BrokerBarV1 {
    let price = || "10".to_string();
    BrokerBarV1 {
        time_us,
        open: price(),
        high: price(),
        low: price(),
        close: price(),
        volume: Some(1),
    }
}

/// Asks for the last ten minutes before noon on a thread of its own.
fn ask_for_bars(
    setup: &Setup,
    before: usize,
    wait: Duration,
) -> (JoinHandle<Result<Vec<BrokerBarV1>, PastProblem>>, u64) {
    let handle = setup.handle.clone();
    let asked = PastBars {
        symbol: BrokerSymbolV1::new("X", "ABC"),
        size: BrokerBarSizeV1::Minute,
        from_us: NOON - 600 * SECOND,
        to_us: NOON,
    };
    let asking = std::thread::spawn(move || handle.past_bars(asked, wait));
    let is_it = |message: &HostMessageV1| matches!(message, HostMessageV1::History { .. });
    wait_for("the question", || count_heard(setup, is_it) > before);
    let world = setup.world.lock().unwrap();
    let number = world.heard.iter().rev().find_map(|message| match message {
        HostMessageV1::History { request_id, .. } => Some(*request_id),
        _ => None,
    });
    (asking, number.unwrap())
}

#[test]
fn past_bars_come_while_the_prices_go_on() {
    let (setup, feed) = connected(&["ABC"]);
    let long = Duration::from_secs(10);
    let mut run = running(&setup, feed);
    assert_eq!(setup.handle.history().1, Duration::from_millis(350));
    let minute = |number: i64| NOON - (600 - 60 * number) * SECOND;
    let part = |request_id, bars, more| BrokerMessageV1::Bars {
        request_id,
        bars,
        more,
    };
    let (asking, id) = ask_for_bars(&setup, 0, long);
    send(&setup, part(id, vec![bar(minute(0))], true));
    send_prices(&setup, vec![price(0, NOON, "10", Some(5))]);
    wait_for("a price between two parts", || run.trades().len() == 1);
    assert!(!asking.is_finished());
    send(&setup, part(id, vec![bar(minute(1))], false));
    let bars = asking.join().unwrap().unwrap();
    assert_eq!(bars, [bar(minute(0)), bar(minute(1))]);

    // Bars of another time, and the same one twice, are not taken.
    for (place, wrong) in [
        vec![bar(minute(-1))],
        vec![bar(NOON)],
        vec![bar(minute(3)), bar(minute(3))],
    ]
    .into_iter()
    .enumerate()
    {
        let (asking, id) = ask_for_bars(&setup, 1 + place, long);
        for one in wrong {
            send(&setup, part(id, vec![one], true));
        }
        assert!(matches!(
            asking.join().unwrap(),
            Err(PastProblem::Refused(_))
        ));
    }

    // It says why it cannot, without a part of the login.
    let (asking, id) = ask_for_bars(&setup, 4, long);
    send(
        &setup,
        BrokerMessageV1::Failed {
            request_id: Some(id),
            message: format!("Closed for {TOKEN}."),
        },
    );
    let Err(PastProblem::Refused(problem)) = asking.join().unwrap() else {
        panic!("no refusal")
    };
    assert!(problem.starts_with("Closed for") && !problem.contains(TOKEN));

    // A program that hangs costs only the question. Its late answer does not
    // count for the next one.
    let (asking, late) = ask_for_bars(&setup, 5, Duration::from_millis(300));
    assert!(asking.join().unwrap().is_err());
    let (asking, id) = ask_for_bars(&setup, 6, long);
    send(&setup, part(late, vec![bar(minute(7))], false));
    send(&setup, part(id, Vec::new(), false));
    assert_eq!(asking.join().unwrap(), Ok(Vec::new()));
    send_prices(&setup, vec![price(0, NOON + SECOND, "11", Some(6))]);
    wait_for("the next price", || run.trades().len() == 2);

    // A lost connection is no refusal.
    let (asking, _) = ask_for_bars(&setup, 7, long);
    let reason = "The line broke.".to_string();
    send(&setup, BrokerMessageV1::Disconnected { reason });
    assert!(matches!(
        asking.join().unwrap(),
        Err(PastProblem::NotNow(_))
    ));
    run.stop();
}

#[test]
fn a_feed_that_goes_on_for_another_records_what_is_missing_between() {
    let (setup, mut feed) = connected(&["ABC"]);
    feed.go_on_from(NOON - 5 * SECOND);
    let mut run = running(&setup, feed);
    send_prices(&setup, vec![price(0, NOON, "10", Some(5))]);
    wait_for("a price", || run.trades().len() == 1);
    assert_eq!(
        run.told()[..2],
        [Told::GapStarted(NOON - 5 * SECOND), Told::GapEnded(NOON)]
    );
    run.stop();
}
