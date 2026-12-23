// Tests of the replay feed (scanner roadmap, phase 9).

use super::*;
use crate::database::intraday_store::tick_day_number;
use crate::database::live_feed_session::{run_live_feed, LiveFeedLimits, LiveFeedSession};
use crate::database::live_tick_join::tests::{
    assert_same_store, database, feed, import, imported, many_trades, open, stored_files, trade,
    TestDatabase, OCT_1, SECOND,
};
use crate::database::live_tick_join::{save_waiting_live_logs, WaitingLogsReport};
use crate::database::live_tick_log::{live_log_directory, live_log_files, read_live_log, LogFrame};
use crate::database::price_store_operation_lock::test_price_store_scope;
use std::fs;

fn request(symbols: &[&str], speed: ReplaySpeed) -> ReplayRequest {
    ReplayRequest {
        exchange: "X".to_string(),
        symbols: symbols.iter().map(|symbol| symbol.to_string()).collect(),
        day_number: tick_day_number(OCT_1),
        speed,
        save_as_exchange: "X".to_string(),
        utc_offset_minutes: 330,
    }
}

fn quick() -> LiveFeedLimits {
    LiveFeedLimits {
        join_every: Duration::from_millis(30),
        join_rest: 1,
        report_every: Duration::from_millis(10),
        ..LiveFeedLimits::default()
    }
}

fn play(source: &TestDatabase, target: &TestDatabase, request: &ReplayRequest) -> LiveFeedSession {
    let mut replay = ReplayFeed::open(source.root(), request).unwrap();
    let session = LiveFeedSession::new();
    run_live_feed(
        target.root(),
        open(target.root()),
        &mut replay,
        &session,
        &quick(),
        &|_| {},
    )
    .unwrap();
    session
}

#[test]
fn a_replayed_day_is_the_imported_day_byte_for_byte() {
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let first_day: Vec<LiveTradeV1> = many_trades(8_000)
        .into_iter()
        .filter(|trade| tick_day_number(trade.time_us) == tick_day_number(OCT_1))
        .collect();
    assert!(first_day.len() > 1_000);
    let source = imported(&feed, &first_day);

    let replayed = database();
    let session = play(
        &source,
        &replayed,
        &request(&["ABC", "XYZ"], ReplaySpeed::Full),
    );
    let status = session.status();
    let count = first_day.len() as u64;
    assert_eq!(status.trades_received, count);
    assert_eq!(status.trades_logged, count);
    assert_eq!(status.trades_joined, count);
    assert_eq!(status.trades_stored, count);
    assert_eq!(
        (status.progress_done, status.progress_total),
        (count, count)
    );
    assert_eq!(status.trades_late, 0);
    assert_same_store(&replayed, &source);
    // Nothing is left behind in the log.
    assert!(live_log_files(replayed.root()).unwrap().is_empty());

    // Played into its own store, every trade is known already.
    let before = stored_files(source.root());
    let session = play(
        &source,
        &source,
        &request(&["ABC", "XYZ"], ReplaySpeed::Full),
    );
    assert_eq!(session.status().trades_stored, 0);
    assert_eq!(session.status().saves, 0);
    assert_eq!(stored_files(source.root()), before);
}

/// The child process of the kill test: it plays the day until it is killed.
#[test]
fn kill_test_child() {
    let Ok(folders) = std::env::var("EOD_LIVE_KILL_TEST") else {
        return;
    };
    let (source, target) = folders.split_once('|').unwrap();
    let mut replay =
        ReplayFeed::open(Path::new(source), &request(&["ABC"], ReplaySpeed::TenTimes)).unwrap();
    run_live_feed(
        Path::new(target),
        open(Path::new(target)),
        &mut replay,
        &LiveFeedSession::new(),
        &quick(),
        &|_| {},
    )
    .unwrap();
}

#[test]
fn an_app_killed_during_a_replay_loses_no_logged_tick_and_stores_none_twice() {
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC")]);
    // A trade every 10 ms, so at ten times the speed the day plays for 30 s.
    let trades: Vec<LiveTradeV1> = (0..30_000)
        .map(|index| {
            trade(
                0,
                OCT_1 + index * 10_000,
                100 + index % 7,
                1 + index as u64 % 3,
            )
        })
        .collect();
    let source = imported(&feed, &trades);
    let target = database();
    let mut command = std::process::Command::new(std::env::current_exe().unwrap());
    command
        .args([
            "--exact",
            "database::live_feed_replay::tests::kill_test_child",
            "--nocapture",
        ])
        .env(
            "EOD_LIVE_KILL_TEST",
            format!("{}|{}", source.root().display(), target.root().display()),
        )
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let mut child = crate::database::database_use::spawn_test_child(&mut command).unwrap();

    let logged = |root: &Path| -> u64 {
        let mut trades = 0;
        for path in live_log_files(root).unwrap() {
            read_live_log(&path, None, &mut |_, frame| {
                if let LogFrame::Trades(some) = frame {
                    trades += some.len() as u64;
                }
                Ok(())
            })
            .unwrap();
        }
        trades
    };
    let started = Instant::now();
    let mut seen = 0;
    while seen < 1_000 && started.elapsed() < Duration::from_secs(25) {
        std::thread::sleep(Duration::from_millis(20));
        seen = logged(target.root());
    }
    child.kill().unwrap();
    child.wait().unwrap();
    assert!((1_000..29_000).contains(&seen), "{seen} ticks were logged");

    // The next start of the app finds the log and saves what is in it.
    let in_log = logged(target.root());
    assert!(in_log >= seen);
    let report = save_waiting_live_logs(target.root(), &target.connection).unwrap();
    assert_eq!(
        WaitingLogsReport {
            trades_stored: 0,
            ..report
        },
        WaitingLogsReport {
            logs_saved: 1,
            trades_read: in_log,
            trades_stored: 0,
            damaged_logs: 0
        }
    );
    assert_same_store(&target, &imported(&feed, &trades[..in_log as usize]));

    // Played again from its start, the day is whole and no tick is there twice.
    play(&source, &target, &request(&["ABC"], ReplaySpeed::Full));
    assert_same_store(&target, &source);
}

#[test]
fn a_replay_keeps_the_pace_it_is_given_and_stops_when_told() {
    let _scope = test_price_store_scope();
    let feed = feed(&[("X", "ABC")]);
    // Four trades within 300 ms, then one an hour later.
    let trades: Vec<LiveTradeV1> = [0, 100_000, 200_000, 300_000, 3_600 * SECOND]
        .into_iter()
        .map(|after| trade(0, OCT_1 + after, 100, 1))
        .collect();
    let source = imported(&feed, &trades);
    let target = database();
    let mut replay =
        ReplayFeed::open(source.root(), &request(&["ABC"], ReplaySpeed::AsItHappened)).unwrap();
    let session = LiveFeedSession::new();
    let connection = open(target.root());
    let root = target.root();
    let started = Instant::now();
    std::thread::scope(|scope| {
        scope.spawn(|| {
            run_live_feed(root, connection, &mut replay, &session, &quick(), &|_| {}).unwrap();
        });
        while session.status().trades_received < 4 && started.elapsed() < Duration::from_secs(20) {
            std::thread::sleep(Duration::from_millis(5));
        }
        // Not before they are due.
        assert!(started.elapsed() >= Duration::from_millis(300));
        assert_eq!(session.status().trades_received, 4);
        session.stop();
    });
    // It did not wait for the trade an hour later.
    assert!(started.elapsed() < Duration::from_secs(30));
    assert_eq!(session.status().trades_stored, 4);
    assert_same_store(&target, &imported(&feed, &trades[..4]));

    assert_eq!(
        ReplaySpeed::TenTimes.due(5 * SECOND),
        Some(Duration::from_millis(500))
    );
    assert_eq!(ReplaySpeed::Full.due(5 * SECOND), None);
}

#[test]
fn a_day_that_cannot_be_replayed_is_refused_before_it_starts() {
    let _scope = test_price_store_scope();
    let mut feed = feed(&[("X", "ABC")]);
    let source = imported(
        &feed,
        &[trade(0, OCT_1, 100, 1), trade(0, OCT_1 + 1, 100, 1)],
    );
    feed.symbols[0].symbol = "FINE".to_string();
    feed.size_decimals = 2;
    import(&source, &feed, &[trade(0, OCT_1, 100, 100)]);
    let refused = |symbols: &[&str]| {
        ReplayFeed::open(source.root(), &request(symbols, ReplaySpeed::Full)).unwrap_err()
    };
    assert!(refused(&[]).contains("Name 1 to 50 symbols"));
    assert!(refused(&["NONE"]).contains("no stored ticks for the UTC day 20261001"));
    assert!(refused(&["ABC", "FINE"]).contains("different size decimals"));

    let path = tick_partition_path(source.root(), "X", "ABC", tick_day_number(OCT_1)).unwrap();
    let mut bytes = fs::read(&path).unwrap();
    let last = bytes.len() - 10;
    bytes[last] ^= 1;
    fs::write(&path, bytes).unwrap();
    assert!(refused(&["ABC"]).contains("damaged"));
    assert!(!live_log_directory(source.root()).unwrap().exists());
}
