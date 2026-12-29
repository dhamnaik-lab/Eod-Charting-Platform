// Tests of a running live feed (scanner roadmap, phase 9).

use super::*;
use crate::database::live_tick_join::has_open_gap;
use crate::database::live_tick_join::save_waiting_live_logs;
use crate::database::live_tick_join::tests::{
    assert_same_store, database, feed, import, imported, many_trades, open, trade, TestDatabase,
    OCT_1, SECOND,
};
use crate::database::price_store_operation_lock::{
    test_price_store_scope, try_acquire_price_store_operation, PriceStoreOperationKind,
};
use eod_plugin_sdk::live_feed::LiveSideV1;

type Script = Box<dyn FnMut(&dyn LiveFeedSinkV1) -> PluginResult<()> + Send>;

/// A feed that does what a test tells it to.
struct ScriptedFeed {
    info: LiveFeedInfoV1,
    script: Script,
}

impl LiveFeedV1 for ScriptedFeed {
    fn info(&self) -> &LiveFeedInfoV1 {
        &self.info
    }

    fn run(&mut self, sink: &dyn LiveFeedSinkV1) -> PluginResult<()> {
        (self.script)(sink)
    }
}

fn scripted(
    info: &LiveFeedInfoV1,
    script: impl FnMut(&dyn LiveFeedSinkV1) -> PluginResult<()> + Send + 'static,
) -> ScriptedFeed {
    ScriptedFeed {
        info: info.clone(),
        script: Box::new(script),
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

fn run(
    target: &TestDatabase,
    feed: &mut ScriptedFeed,
    limits: &LiveFeedLimits,
) -> (Result<(), String>, LiveFeedStatus) {
    let session = LiveFeedSession::new();
    let result = run_live_feed(
        target.root(),
        open(target.root()),
        feed,
        &session,
        limits,
        &|_| {},
    );
    assert!(!session.is_running());
    (result, session.status())
}

#[test]
fn every_trade_of_a_feed_is_stored_as_an_import_of_them_would() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "ABC"), ("Y", "XYZ")]);
    let trades = many_trades(12_000);
    let live = database();
    let sent = trades.clone();
    let mut feed = scripted(&info, move |sink| {
        for (index, some) in sent.chunks(23).enumerate() {
            sink.trades(some)?;
            if index % 100 == 0 {
                std::thread::sleep(Duration::from_millis(10));
            }
        }
        Ok(())
    });
    // Log files of 60 KB, so the delivery goes through several of them.
    let limits = LiveFeedLimits {
        log_file_bytes: 60_000,
        ..quick()
    };
    let (result, status) = run(&live, &mut feed, &limits);
    result.unwrap();
    assert_eq!(status.state, LiveFeedState::Stopped);
    assert_eq!(status.trades_received, 12_000);
    assert_eq!(status.trades_logged, 12_000);
    assert_eq!(status.trades_joined, 12_000);
    assert!(status.trades_late > 0);
    assert!(status.saves > 1, "it saved {} times", status.saves);
    assert_eq!(
        status.end_note.as_deref(),
        Some("The feed came to its end.")
    );
    assert!(live_log_files(live.root()).unwrap().is_empty());

    assert_eq!(status.trades_stored, 12_000);
    assert_same_store(&live, &imported(&info, &trades));
}

/// Prices of a market come without a pause. A save takes what was there when it
/// began, and the next one is as far away as the limits say. On 28 December 2026
/// it went on for minutes, and the pause after it was ten times as long.
#[test]
fn a_feed_that_never_pauses_is_saved_as_often_as_the_limits_say() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "ABC")]);
    let live = database();
    let pause = Duration::from_millis(200);
    let mut endless = scripted(&info, move |sink| {
        let started = Instant::now();
        let mut sent = 0;
        while started.elapsed() < pause * 8 {
            sink.trades(&[trade(0, OCT_1 + sent * SECOND / 100, 100, 1)])?;
            sent += 1;
            std::thread::sleep(Duration::from_millis(1));
        }
        Ok(())
    });
    let limits = LiveFeedLimits {
        join_every: pause,
        ..quick()
    };
    let started = Instant::now();
    let (result, status) = run(&live, &mut endless, &limits);
    let most = started.elapsed().as_millis() / pause.as_millis() + 1;
    result.unwrap();
    assert!(
        (2..=most).contains(&u128::from(status.saves)),
        "it saved {} times, and at most {most} are right",
        status.saves
    );
    // The last save has everything.
    assert_eq!(status.trades_joined, status.trades_received);
    assert_eq!(status.trades_stored, status.trades_received);
}

#[test]
fn trades_sent_again_after_a_reconnect_are_stored_once() {
    let _scope = test_price_store_scope();
    let trades = many_trades(3_000);
    // With and without sequence numbers.
    for scope in [
        LiveSequenceScopeV1::None,
        LiveSequenceScopeV1::PerSymbol,
        LiveSequenceScopeV1::PerFeed,
    ] {
        let mut info = feed(&[("X", "ABC"), ("X", "XYZ")]);
        info.sequence = scope;
        let sent: Vec<LiveTradeV1> = trades
            .iter()
            .enumerate()
            .map(|(number, trade)| LiveTradeV1 {
                sequence: (scope != LiveSequenceScopeV1::None).then_some(number as u64),
                ..*trade
            })
            .collect();
        // Without sequence numbers a delivery counts as one CSV file does:
        // equal trades of two deliveries are one trade, as in two files.
        let expected = if scope == LiveSequenceScopeV1::None {
            let expected = imported(&info, &trades[..1_500]);
            import(&expected, &info, &trades[1_200..2_500]);
            import(&expected, &info, &trades[2_000..]);
            expected
        } else {
            imported(&info, &trades)
        };
        let live = database();
        let lost = OCT_1 + 5 * SECOND;
        let mut feed = scripted(&info, move |sink| {
            sink.trades(&sent[..1_500])?;
            sink.gap_started(lost)?;
            sink.gap_ended(lost + SECOND)?;
            // The provider starts again a little before the break.
            sink.trades(&sent[1_200..2_500])?;
            sink.delivery_started()?;
            sink.trades(&sent[2_000..])
        });
        let (result, status) = run(&live, &mut feed, &quick());
        result.unwrap();
        assert_eq!((status.gaps, status.open_gaps), (1, 0));
        let repeated = if scope == LiveSequenceScopeV1::None {
            0
        } else {
            800
        };
        assert_eq!(status.trades_repeated, repeated, "{scope:?}");
        assert_same_store(&live, &expected);
        assert!(has_open_gap(&live.connection, "X", "ABC", lost, lost + 1).unwrap());
    }
}

#[test]
fn a_busy_price_store_stops_no_trade_and_the_next_feed_saves_what_waited() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let trades = many_trades(2_000);
    let live = database();
    let import =
        try_acquire_price_store_operation(PriceStoreOperationKind::IntradayImport).unwrap();
    let sent = trades[..1_500].to_vec();
    let mut first = scripted(&info, move |sink| {
        sent.chunks(50).try_for_each(|some| sink.trades(some))
    });
    let (result, status) = run(&live, &mut first, &quick());
    result.unwrap();
    assert_eq!((status.trades_logged, status.trades_joined), (1_500, 0));
    let note = status.save_note.unwrap();
    assert!(note.contains("safe in the live log"), "{note}");
    assert_eq!(live_log_files(live.root()).unwrap().len(), 1);
    drop(import);

    let sent = trades[1_500..].to_vec();
    let mut second = scripted(&info, move |sink| sink.trades(&sent));
    let (result, status) = run(&live, &mut second, &quick());
    result.unwrap();
    assert_eq!(status.trades_recovered, 1_500);
    assert_eq!((status.trades_joined, status.save_note), (500, None));
    assert!(live_log_files(live.root()).unwrap().is_empty());
    assert!(crate::database::intraday_store::read_tick_partition(
        &crate::database::intraday_store::tick_partition_path(
            live.root(),
            "X",
            "ABC",
            tick_day_number(OCT_1),
        )
        .unwrap()
    )
    .unwrap()
    .is_some());
}

#[test]
fn a_feed_that_fails_or_panics_keeps_every_trade_it_sent() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let trades = many_trades(300);
    let expected = imported(&info, &trades);
    for panics in [false, true] {
        let live = database();
        let sent = trades.clone();
        let mut feed = scripted(&info, move |sink| {
            sink.trades(&sent)?;
            assert!(!panics, "a panic made by a test");
            Err(PluginError::new("BROKEN", "The provider went away."))
        });
        let (result, status) = run(&live, &mut feed, &quick());
        let error = result.unwrap_err();
        assert!(
            error.contains(if panics {
                "stopped unexpectedly"
            } else {
                "The provider went away."
            }),
            "{error}"
        );
        assert!(status.failed);
        assert_eq!(status.end_note, Some(error));
        assert_same_store(&live, &expected);
    }
}

#[cfg(unix)]
#[test]
fn a_log_that_cannot_be_written_stops_the_feed_and_says_how_many_ticks_that_cost() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "ABC"), ("X", "XYZ")]);
    let trades = many_trades(3_000);
    let live = database();
    let directory = live_log_directory(live.root()).unwrap();
    let mut feed = scripted(&info, move |sink| {
        sink.trades(&trades[..100])?;
        std::thread::sleep(Duration::from_millis(100));
        // The folder goes away: the next log file cannot be created.
        std::fs::rename(&directory, directory.with_extension("gone")).unwrap();
        trades[100..]
            .chunks(10)
            .try_for_each(|some| sink.trades(some))
    });
    let limits = LiveFeedLimits {
        log_file_bytes: 10_000,
        ..quick()
    };
    let (result, status) = run(&live, &mut feed, &limits);
    let error = result.unwrap_err();
    assert!(error.contains("could not be written"), "{error}");
    let lost = status.trades_received - status.trades_logged;
    assert!(
        error.contains(&format!("{lost} ticks it had sent")),
        "{error}"
    );
    assert!(status.trades_received < 3_000, "the feed was not told");
}

#[test]
fn a_trade_that_cannot_be_stored_is_counted_and_the_others_are_kept() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "ABC")]);
    let good = [trade(0, OCT_1, 100, 1), trade(0, OCT_1 + 1, 101, 1)];
    let live = database();
    let mut feed = scripted(&info, move |sink| {
        sink.trades(&[
            good[0],
            trade(1, OCT_1, 100, 1),
            trade(0, OCT_1, 0, 1),
            trade(0, i64::MAX, 100, 1),
            trade(0, 0, 100, 1),
            LiveTradeV1 {
                side: LiveSideV1::Unknown,
                ..good[1]
            },
        ])
    });
    let (result, status) = run(&live, &mut feed, &quick());
    result.unwrap();
    assert_eq!((status.trades_refused, status.trades_stored), (4, 2));
    assert!(status.first_refusal.unwrap().contains("symbol 1"));
}

#[test]
fn a_feed_the_database_cannot_take_is_refused_before_it_starts() {
    let _scope = test_price_store_scope();
    let live = imported(&feed(&[("X", "ABC")]), &[trade(0, OCT_1, 100, 1)]);
    let refused = |change: &dyn Fn(&mut LiveFeedInfoV1)| {
        let mut info = feed(&[("X", "ABC")]);
        change(&mut info);
        let mut feed = scripted(&info, |_| panic!("the feed must not run"));
        let (result, status) = run(&live, &mut feed, &quick());
        assert!(status.failed && status.state == LiveFeedState::Stopped);
        result.unwrap_err()
    };
    assert!(refused(&|info| info.size_decimals = 2).contains("other size decimals"));
    assert!(refused(&|info| info.symbols.push(info.symbols[0].clone())).contains("twice"));
    assert!(refused(&|info| info.symbols.clear()).contains("at least one symbol"));
    assert!(!refused(&|info| info.symbols[0].symbol = "A/B".to_string()).is_empty());

    // A second feed of the same database, here or in another window.
    let held = LiveLogLock::acquire(live.root()).unwrap();
    assert!(refused(&|_| {}).contains("is running"));
    // Waiting ticks are not touched while a feed may still write to them.
    std::fs::write(
        live_log_directory(live.root()).unwrap().join("1.tlg"),
        b"growing",
    )
    .unwrap();
    assert!(save_waiting_live_logs(live.root(), &live.connection)
        .unwrap_err()
        .contains("is running"));
    drop(held);
}

#[test]
fn the_state_says_how_the_feed_stands() {
    let ago = |seconds| Instant::now().checked_sub(Duration::from_secs(seconds));
    let board = |change: &dyn Fn(&mut Board)| {
        let mut board = Board {
            signs: Signs {
                last_life: ago(1),
                kind: Some(LiveFeedKindV1::Live),
                heartbeat: Duration::from_secs(3),
                time_precision_us: SECOND,
                running: true,
                ..Signs::default()
            },
            ..Board::default()
        };
        change(&mut board);
        state_of(&board)
    };
    use LiveFeedState::*;
    assert_eq!(board(&|_| {}), Connected);
    assert_eq!(board(&|board| board.signs.running = false), Stopped);
    assert_eq!(
        board(&|board| board.signs.kind = Some(LiveFeedKindV1::Replay)),
        Replaying
    );
    assert_eq!(board(&|board| board.status.open_gaps = 1), Stale);
    if ago(10).is_some() {
        assert_eq!(board(&|board| board.signs.last_life = ago(8)), Connected);
        assert_eq!(board(&|board| board.signs.last_life = ago(10)), Stale);
    }
    assert_eq!(board(&|board| board.signs.last_slowed = ago(1)), Delayed);
    // Times in whole seconds may look a second older than they are.
    assert_eq!(
        board(&|board| board.signs.last_delay_us = 6 * SECOND),
        Connected
    );
    assert_eq!(
        board(&|board| board.signs.last_delay_us = 7 * SECOND),
        Delayed
    );
}

#[test]
fn a_sequence_number_is_new_only_once() {
    let mut seen = SeenNumbers::default();
    let mut simple = std::collections::HashSet::new();
    let mut number = 1u64;
    for _ in 0..20_000 {
        number = (number * 48_271) % 2_147_483_647;
        let small = number % 5_000;
        assert_eq!(seen.insert(small), simple.insert(small), "{small}");
    }
    assert!(seen.insert(u64::MAX));
    assert!(!seen.insert(u64::MAX));
    // Runs without a hole are kept as one.
    let mut seen = SeenNumbers::default();
    for number in (0..100).rev().chain(200..300) {
        assert!(seen.insert(number));
    }
    assert_eq!(seen.runs.len(), 2);
    // The memory it takes has a limit.
    for number in 0..SEQUENCE_RUNS as u64 + 10 {
        seen.insert(1_000 + number * 2);
    }
    assert_eq!(seen.runs.len(), SEQUENCE_RUNS);
}

/// Measures, and checks nothing but that no trade is lost. Run it with
/// `cargo test --release --lib how_many_ticks -- --ignored --nocapture`.
#[test]
#[ignore = "a measurement of speed"]
fn how_many_ticks_a_second_the_log_and_the_join_take() {
    let _scope = test_price_store_scope();
    for (symbols, trades) in [
        (50usize, 500_000usize),
        (500, 1_000_000),
        (2_000, 1_000_000),
    ] {
        let names: Vec<String> = (0..symbols).map(|index| format!("S{index:04}")).collect();
        let info = feed(
            &names
                .iter()
                .map(|name| ("X", name.as_str()))
                .collect::<Vec<_>>(),
        );
        let live = database();
        let logged = std::sync::Arc::new(Mutex::new((Duration::ZERO, Duration::ZERO)));
        let told = std::sync::Arc::clone(&logged);
        let mut feed = scripted(&info, move |sink| {
            let started = Instant::now();
            let mut slowest = Duration::ZERO;
            // Ten trades a call, as a busy socket brings them.
            for first in (0..trades).step_by(10) {
                let some: Vec<LiveTradeV1> = (first..first + 10)
                    .map(|index| {
                        trade(
                            (index * 7 % symbols) as u32,
                            OCT_1 + index as i64 * 100,
                            10_000 + (index % 50) as i64,
                            1 + (index % 9) as u64,
                        )
                    })
                    .collect();
                let call = Instant::now();
                sink.trades(&some)?;
                slowest = slowest.max(call.elapsed());
            }
            *told.lock().unwrap() = (started.elapsed(), slowest);
            Ok(())
        });
        let limits = LiveFeedLimits {
            join_every: Duration::from_secs(3_600),
            ..LiveFeedLimits::default()
        };
        let started = Instant::now();
        let (result, status) = run(&live, &mut feed, &limits);
        result.unwrap();
        assert_eq!(status.trades_stored, trades as u64);
        let (log, slowest) = *logged.lock().unwrap();
        eprintln!(
            "{symbols} symbols, {trades} ticks: logged at {:.0} a second (slowest call {slowest:?}), joined once in {:?}",
            trades as f64 / log.as_secs_f64(),
            started.elapsed() - log,
        );
    }
}
