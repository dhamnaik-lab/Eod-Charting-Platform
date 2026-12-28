//! The sample broker connected for live prices, as the page Settings >
//! Brokers does it: chosen, connected with the saved login, fed into a live
//! feed, killed, and switched off.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_broker_host::{
    BrokerDesk, BrokerFeed, BrokerFeedPhase, BrokerLoginStep, BrokerWatchlist, DeskTimes, FeedTimes,
};
use eod_plugin_sdk::broker::{BrokerSecretV1, BrokerSymbolKindV1, BrokerValuesV1};
use eod_plugin_sdk::live_feed::{
    LiveFeedSinkV1, LiveFeedV1, LiveSymbolV1, LiveTradeV1, LIVE_FEED_STOPPED,
};
use eod_plugin_sdk::v1::PluginResult;
use tempfile::TempDir;

const PIN: &str = "pin-2468-hidden";
/// What the sample broker keeps for the next login.
const TOKEN: &str = "made-up-token";

struct Page {
    _folder: TempDir,
    root: PathBuf,
    desk: Arc<BrokerDesk>,
}

/// Added, approved, switched on and logged in.
fn page(feed: FeedTimes) -> Page {
    let folder = TempDir::new().unwrap();
    let picked = folder.path().join("picked");
    let root = folder.path().join("brokers");
    fs::create_dir(&picked).unwrap();
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("broker.json");
    fs::copy(manifest, picked.join("broker.json")).unwrap();
    let program = Path::new(env!("CARGO_BIN_EXE_eod-broker-sample"));
    fs::copy(program, picked.join(program.file_name().unwrap())).unwrap();

    let times = DeskTimes {
        feed,
        ..DeskTimes::default()
    };
    let desk = BrokerDesk::new(&root, times, |_| false);
    let review = desk.review(&picked).unwrap();
    desk.approve(&review.fingerprint).unwrap();
    desk.set_on(true).unwrap();
    desk.set_enabled("sample", true).unwrap();
    let page = Page {
        _folder: folder,
        root,
        desk: Arc::new(desk),
    };
    page.log_in();
    page
}

impl Page {
    fn log_in(&self) {
        let form = self.desk.start_login("sample").unwrap();
        let typed: BrokerValuesV1 = [("user", "someone"), ("pin", PIN)]
            .into_iter()
            .map(|(name, value)| (name.to_string(), BrokerSecretV1::new(value)))
            .collect();
        let done = self.desk.answer_login(form.login, typed).unwrap();
        assert!(
            matches!(done.step, BrokerLoginStep::Done { .. }),
            "{done:?}"
        );
    }

    fn connect(&self, symbols: Vec<LiveSymbolV1>) -> Result<BrokerFeed, String> {
        self.desk
            .connect("sample", symbols, Vec::new(), BTreeMap::new())
    }

    fn phase(&self) -> Option<BrokerFeedPhase> {
        self.desk.overview().unwrap().feed.map(|feed| feed.phase)
    }
}

fn named(symbol: &str) -> LiveSymbolV1 {
    LiveSymbolV1 {
        exchange: "SAMPLE".to_string(),
        symbol: symbol.to_string(),
    }
}

/// `S0001` and so on.
fn shares(count: u32) -> Vec<LiveSymbolV1> {
    (1..=count)
        .map(|number| named(&format!("S{number:04}")))
        .collect()
}

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_micros() as i64
}

/// The app's live feed, as far as a feed sees it.
#[derive(Default)]
struct Sink {
    trades: Mutex<Vec<LiveTradeV1>>,
    count: AtomicU64,
    /// How long after its own time the latest tick arrived, at the most.
    longest_delay_us: AtomicU64,
    gaps: Mutex<Vec<(i64, Option<i64>)>>,
    stop: AtomicBool,
    /// Counts only, for a measurement.
    forgets: bool,
}

impl LiveFeedSinkV1 for Sink {
    fn trades(&self, trades: &[LiveTradeV1]) -> PluginResult<()> {
        let newest = trades.iter().map(|trade| trade.time_us).max().unwrap_or(0);
        let delay = u64::try_from(now_us() - newest).unwrap_or(0);
        self.longest_delay_us.fetch_max(delay, Ordering::SeqCst);
        self.count.fetch_add(trades.len() as u64, Ordering::SeqCst);
        if !self.forgets {
            self.trades.lock().unwrap().extend_from_slice(trades);
        }
        Ok(())
    }

    fn heartbeat(&self) -> PluginResult<()> {
        Ok(())
    }

    fn delivery_started(&self) -> PluginResult<()> {
        Ok(())
    }

    fn gap_started(&self, start_us: i64) -> PluginResult<()> {
        self.gaps.lock().unwrap().push((start_us, None));
        Ok(())
    }

    fn gap_ended(&self, end_us: i64) -> PluginResult<()> {
        self.gaps.lock().unwrap().last_mut().unwrap().1 = Some(end_us);
        Ok(())
    }

    fn gap_filled(&self, _start_us: i64, _end_us: i64) -> PluginResult<()> {
        Ok(())
    }

    fn stop_requested(&self) -> bool {
        self.stop.load(Ordering::SeqCst)
    }
}

struct Run {
    sink: Arc<Sink>,
    thread: Option<JoinHandle<PluginResult<()>>>,
}

fn run(mut feed: BrokerFeed, forgets: bool) -> Run {
    let sink = Arc::new(Sink {
        forgets,
        ..Sink::default()
    });
    let running = Arc::clone(&sink);
    let thread = std::thread::spawn(move || feed.run(&*running));
    Run {
        sink,
        thread: Some(thread),
    }
}

impl Run {
    fn count(&self) -> u64 {
        self.sink.count.load(Ordering::SeqCst)
    }

    fn end(&mut self) -> PluginResult<()> {
        self.thread.take().unwrap().join().unwrap()
    }
}

fn wait_for(what: &str, done: impl Fn() -> bool) {
    let until = Instant::now() + Duration::from_secs(30);
    while !done() {
        assert!(Instant::now() < until, "waited too long for {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn all_files(folder: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for entry in fs::read_dir(folder).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            files.extend(all_files(&path));
        } else {
            files.push(path);
        }
    }
    files
}

/// Whether a text of the login is in any file below the folder, but in the
/// program itself, which has its made-up key in it.
fn written_anywhere(root: &Path, secret: &str) -> Option<PathBuf> {
    all_files(root).into_iter().find(|file| {
        let program = file.extension().is_some_and(|end| end == "exe")
            || file
                .file_name()
                .is_some_and(|name| name == "eod-broker-sample");
        let bytes = fs::read(file).unwrap_or_default();
        !program
            && bytes
                .windows(secret.len())
                .any(|part| part == secret.as_bytes())
    })
}

#[test]
fn a_watchlist_is_connected_and_its_prices_arrive_as_ticks() {
    let page = page(FeedTimes::STANDARD);
    let mut watchlist = vec![named("SAMPLEINDEX"), named("S0001"), named("S0002")];
    watchlist.push(named("RELIANCE"));
    watchlist.push(LiveSymbolV1 {
        exchange: "NSE".to_string(),
        symbol: "S0001".to_string(),
    });

    // Nothing connects before the user chose this broker for live prices.
    let early = page.connect(watchlist.clone()).err().unwrap();
    assert!(early.contains("Use for live prices"), "{early}");
    assert_eq!(page.phase(), None);
    page.desk.use_for_live_prices("sample", true).unwrap();
    let picked = BrokerWatchlist {
        id: 3,
        name: "My Scanner".to_string(),
    };
    page.desk
        .set_watchlist("sample", Some(picked.clone()))
        .unwrap();
    let overview = page.desk.overview().unwrap();
    assert_eq!(overview.live_broker.as_deref(), Some("sample"));
    assert_eq!(overview.brokers[0].watchlist, Some(picked));
    // Known since the login.
    assert_eq!(overview.brokers[0].max_symbols, Some(2_001));

    let feed = page.connect(watchlist).unwrap();
    assert_eq!(feed.info().feed_id, "broker-sample");
    assert_eq!(feed.info().symbols.len(), 3);
    let status = page.desk.overview().unwrap().feed.unwrap();
    assert_eq!((status.symbol_count, status.max_symbols), (3, 2_001));
    assert_eq!(status.unknown, ["SAMPLE:RELIANCE", "NSE:S0001"]);
    // A second connection, a login and a log-out wait for Disconnect.
    for refused in [
        page.connect(shares(1)).err().unwrap(),
        page.desk.start_login("sample").err().unwrap(),
        page.desk.log_out("sample").err().unwrap(),
        page.desk.set_watchlist("sample", None).err().unwrap(),
    ] {
        assert!(refused.contains("Disconnect"), "{refused}");
    }

    let started = now_us();
    let mut run = run(feed, false);
    // A price each second: the first for each symbol, then one for each
    // share, and one for the index when it moved.
    wait_for("prices of three seconds", || run.count() >= 7);
    assert_eq!(page.phase(), Some(BrokerFeedPhase::Connected));
    let status = page.desk.overview().unwrap().feed.unwrap();
    assert!(status.sends_volume);
    assert_eq!(status.symbols_without_volume, 1, "the index");
    assert_eq!(status.notes, ["These prices are made up."]);
    assert_eq!((status.prices_refused, status.failures), (0, 0));
    {
        let trades = run.sink.trades.lock().unwrap();
        for trade in trades.iter() {
            // The exchange's own time, in whole seconds here.
            assert_eq!(trade.time_us % 1_000_000, 0);
            assert!(trade.time_us >= started - 1_000_000 && trade.time_us <= now_us());
            assert!(trade.price > 0);
        }
        // The index never has a volume, and the first price of a share has none.
        assert!(trades
            .iter()
            .filter(|trade| trade.symbol_index == 0)
            .all(|trade| trade.size == 0));
        let of_first: Vec<u64> = trades
            .iter()
            .filter(|trade| trade.symbol_index == 1)
            .map(|trade| trade.size)
            .collect();
        assert_eq!(of_first[0], 0);
        // `S0001` trades 2 each second. At the broker's midnight the count
        // starts again, and that one tick has no volume.
        assert!(of_first[1..].iter().all(|size| size % 2 == 0));
        assert!(of_first[1..].iter().any(|size| *size > 0));
    }

    // Its list comes from the program that runs, and the prices go on.
    let kinds = vec![BrokerSymbolKindV1::Share];
    let list = page.desk.symbol_list("sample", kinds).unwrap();
    assert!(list.len() > 1_000, "{}", list.len());
    let before = run.count();
    wait_for("prices after the list", || run.count() > before);
    assert_eq!(page.phase(), Some(BrokerFeedPhase::Connected));

    // Disconnect ends the program, and the feed with it.
    page.desk.disconnect();
    assert_eq!(page.phase(), Some(BrokerFeedPhase::Ended));
    assert_eq!(run.end().unwrap_err().code, LIVE_FEED_STOPPED);
    // The program is gone: the broker can be removed.
    assert!(written_anywhere(&page.root, PIN).is_none());
    assert_eq!(
        written_anywhere(&page.root, TOKEN),
        None,
        "the kept key is in a file as text"
    );
    page.desk.remove("sample").unwrap();
    assert_eq!(page.desk.overview().unwrap().live_broker, None);
}

#[test]
fn a_killed_program_gives_a_gap_and_a_new_connection() {
    let quick = FeedTimes {
        retry: [Duration::from_millis(300); 4],
        ..FeedTimes::STANDARD
    };
    let page = page(quick);
    page.desk.use_for_live_prices("sample", true).unwrap();
    let mut run = run(page.connect(shares(2)).unwrap(), false);
    wait_for("the first prices", || run.count() >= 2);
    let before = run.count();

    // The program ends as if it was killed in the Task Manager.
    fs::write(page.root.join("data/sample/end-now.txt"), "").unwrap();
    wait_for("the failure", || {
        page.desk
            .overview()
            .unwrap()
            .feed
            .is_some_and(|feed| feed.failures == 1)
    });
    wait_for("the new connection", || {
        let feed = page.desk.overview().unwrap().feed.unwrap();
        feed.phase == BrokerFeedPhase::Connected && feed.reconnects == 1
    });
    wait_for("prices after the gap", || {
        run.count() >= before + 4 && run.sink.gaps.lock().unwrap()[0].1.is_some()
    });
    let gaps = run.sink.gaps.lock().unwrap().clone();
    assert_eq!(gaps.len(), 1);
    let (from, to) = (gaps[0].0, gaps[0].1.unwrap());
    assert!(from < to && to <= now_us(), "{from} {to}");
    {
        let trades = run.sink.trades.lock().unwrap();
        // No tick of before the gap is sent again, and the first of each
        // share after it has no volume.
        let after: Vec<&LiveTradeV1> = trades.iter().filter(|trade| trade.time_us >= to).collect();
        assert!(trades
            .iter()
            .all(|trade| trade.time_us <= from || trade.time_us >= to));
        for share in 0..2 {
            let first = after.iter().find(|trade| trade.symbol_index == share);
            assert_eq!(first.unwrap().size, 0);
        }
    }
    let status = page.desk.overview().unwrap().feed.unwrap();
    assert_eq!(status.problem, None);

    // The broker's switch ends it.
    page.desk.set_enabled("sample", false).unwrap();
    assert_eq!(page.phase(), Some(BrokerFeedPhase::Ended));
    assert_eq!(run.end().unwrap_err().code, LIVE_FEED_STOPPED);
    let everything = format!("{:?}", page.desk.overview().unwrap());
    assert!(!everything.contains(PIN) && !everything.contains(TOKEN));
    assert!(written_anywhere(&page.root, PIN).is_none());
}

#[test]
fn the_section_switch_and_another_choice_end_the_connection() {
    let page = page(FeedTimes::STANDARD);
    page.desk.use_for_live_prices("sample", true).unwrap();
    for end in [0, 1, 2] {
        let mut run = run(page.connect(shares(1)).unwrap(), false);
        wait_for("a price", || run.count() >= 1);
        match end {
            0 => page.desk.set_on(false).unwrap(),
            1 => page.desk.use_for_live_prices("sample", false).unwrap(),
            _ => page.desk.forget_login("sample").unwrap(),
        }
        assert_eq!(page.phase(), Some(BrokerFeedPhase::Ended));
        assert_eq!(run.end().unwrap_err().code, LIVE_FEED_STOPPED);
        // Nothing connects again by itself.
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(page.phase(), Some(BrokerFeedPhase::Ended));
        match end {
            0 => {
                let off = page.connect(shares(1)).err().unwrap();
                assert_eq!(off, "Brokers are switched off.");
                page.desk.set_on(true).unwrap();
            }
            1 => {
                let not_chosen = page.connect(shares(1)).err().unwrap();
                assert!(not_chosen.contains("Use for live prices"), "{not_chosen}");
                page.desk.use_for_live_prices("sample", true).unwrap();
            }
            _ => {
                let no_login = page.connect(shares(1)).err().unwrap();
                assert!(no_login.contains("no saved login"), "{no_login}");
            }
        }
    }
}

#[test]
fn more_symbols_than_the_broker_allows_are_not_connected() {
    let page = page(FeedTimes::STANDARD);
    page.desk.use_for_live_prices("sample", true).unwrap();
    let mut many = shares(2_000);
    many.push(named("SAMPLEINDEX"));
    many.push(named("ONE-MORE"));
    let problem = page.connect(many).err().unwrap();
    assert!(
        problem.contains("has 2002 symbols") && problem.contains("allows 2001"),
        "{problem}"
    );
    assert_eq!(page.phase(), Some(BrokerFeedPhase::Ended));
    // Its program has ended: a login can start, and takes the saved one.
    let again = page.desk.start_login("sample").unwrap();
    assert!(
        matches!(again.step, BrokerLoginStep::Done { .. }),
        "{again:?}"
    );
}

/// Measures, and checks only that nothing is left out. Run it alone with
/// `cargo test --release --test live how_many_prices -- --ignored --nocapture`.
#[test]
#[ignore = "a measurement of speed and memory"]
fn how_many_prices_a_second_the_sample_broker_feeds() {
    for symbols in [500u32, 2_000] {
        let page = page(FeedTimes::STANDARD);
        page.desk.use_for_live_prices("sample", true).unwrap();
        let connecting = Instant::now();
        let feed = page.connect(shares(symbols)).unwrap();
        let connected_in = connecting.elapsed();
        let mut run = run(feed, true);
        wait_for("the first prices", || run.count() >= u64::from(symbols));
        let (from, started) = (run.count(), Instant::now());
        std::thread::sleep(Duration::from_secs(20));
        let (prices, seconds) = (run.count() - from, started.elapsed().as_secs_f64());
        let status = page.desk.overview().unwrap().feed.unwrap();
        eprintln!(
            "{symbols} symbols: connected in {connected_in:?}, {:.0} prices a second, the latest tick at most {:.2} s after its own time (the sample's times are whole seconds), {} left out, {} refused, memory: {}",
            prices as f64 / seconds,
            run.sink.longest_delay_us.load(Ordering::SeqCst) as f64 / 1e6,
            status.prices_left_out,
            status.prices_refused,
            memory(),
        );
        assert_eq!((status.prices_left_out, status.prices_refused), (0, 0));
        page.desk.disconnect();
        assert_eq!(run.end().unwrap_err().code, LIVE_FEED_STOPPED);
    }
}

/// The memory of the sample broker's program and of this test, as Windows
/// counts it.
fn memory() -> String {
    let own = std::process::id().to_string();
    let list = |filter: String| {
        std::process::Command::new("tasklist")
            .args(["/FO", "CSV", "/NH", "/FI", &filter])
            .output()
            .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_string())
            .unwrap_or_default()
    };
    format!(
        "program [{}], app side with this test [{}]",
        list("IMAGENAME eq eod-broker-sample.exe".to_string()),
        list(format!("PID eq {own}"))
    )
}

#[test]
fn the_list_is_loaded_without_a_login_and_a_linked_symbol_gets_prices() {
    let page = page(FeedTimes::STANDARD);
    let kinds = || vec![BrokerSymbolKindV1::Share, BrokerSymbolKindV1::Index];
    let list = page.desk.symbol_list("sample", kinds()).unwrap();
    assert_eq!(list.len(), 2_001);
    // As if it was imported under another name.
    let mine = LiveSymbolV1 {
        exchange: "MINE".to_string(),
        symbol: "SEVEN".to_string(),
    };
    page.desk.use_for_live_prices("sample", true).unwrap();
    let connect = |codes| {
        page.desk
            .connect("sample", vec![mine.clone()], codes, BTreeMap::new())
    };
    assert!(connect(Vec::new()).err().unwrap().contains("knows none"));
    let feed = connect(vec![Some(list[7].code.clone())]).unwrap();
    // One program of a broker at a time, and this one gives no prices yet.
    let problem = page.desk.symbol_list("sample", kinds()).unwrap_err();
    assert!(problem.contains("Try again soon"), "{problem}");
    let run = run(feed, false);
    let until = Instant::now() + Duration::from_secs(10);
    while run.count() == 0 {
        assert!(Instant::now() < until, "no price came");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(page.desk.symbol_list("sample", kinds()).unwrap(), list);
    page.desk.disconnect();
}
