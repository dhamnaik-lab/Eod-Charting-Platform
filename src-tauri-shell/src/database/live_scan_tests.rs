// Tests of the live scan (scanner roadmap, phase 10, first part).
//
// The ticks are made up. They go through the real live feed: into the log, into
// the day files and 1-minute bars, and from there into the scan.

use super::*;
use crate::database::intraday_scan::tests::{
    input, scan, some_own_rules, with_candles, with_hours, with_own, with_signals, MINUTE, OPEN,
};
use crate::database::intraday_scan::IntradaySkipReason;
use crate::database::intraday_scan_rules::IntradayRule;
use crate::database::intraday_store::tick_day_number;
use crate::database::live_feed_replay::{ReplayFeed, ReplayRequest, ReplaySpeed};
use crate::database::live_feed_session::{run_live_feed, LiveFeedLimits};
use crate::database::live_tick_join::tests::{feed, import, open, trade, TestDatabase, SECOND};
use crate::database::price_store_operation_lock::test_price_store_scope;
use eod_plugin_sdk::live_feed::{LiveFeedInfoV1, LiveFeedSinkV1, LiveFeedV1, LiveTradeV1};
use eod_plugin_sdk::v1::PluginResult;
use std::sync::atomic::AtomicU64;

const SESSION_MINUTES: i64 = 375;

fn quick() -> LiveFeedLimits {
    LiveFeedLimits {
        join_every: Duration::from_millis(20),
        join_rest: 1,
        report_every: Duration::from_millis(10),
        ..LiveFeedLimits::default()
    }
}

/// A feed that waits after each part until the app has saved it.
struct SteppedFeed<'a> {
    info: LiveFeedInfoV1,
    parts: Vec<Vec<LiveTradeV1>>,
    session: &'a LiveFeedSession,
    /// The newest save the scan has looked at.
    scanned: &'a AtomicU64,
}

impl LiveFeedV1 for SteppedFeed<'_> {
    fn info(&self) -> &LiveFeedInfoV1 {
        &self.info
    }

    fn run(&mut self, sink: &dyn LiveFeedSinkV1) -> PluginResult<()> {
        for part in &self.parts {
            let sent = self.session.status().trades_received + part.len() as u64;
            for trades in part.chunks(500) {
                sink.trades(trades)?;
            }
            // Until the scan has looked at a store that holds this part.
            loop {
                let status = self.session.status();
                if status.trades_joined >= sent
                    && self.scanned.load(Ordering::SeqCst) >= status.saves
                {
                    break;
                }
                sink.heartbeat()?;
                std::thread::sleep(Duration::from_millis(5));
            }
        }
        Ok(())
    }
}

/// Plays a feed into `target` with a live scan beside it.
fn play_and_scan(
    target: &TestDatabase,
    session: &LiveFeedSession,
    scanned: &AtomicU64,
    feed: &mut (dyn LiveFeedV1 + Send),
    request: &IntradayScanInput,
) -> Vec<LiveScanUpdate> {
    let root = target.root().to_path_buf();
    let mut updates = Vec::new();
    session.begin();
    std::thread::scope(|scope| {
        let connection = open(&root);
        let running = scope.spawn(|| {
            run_live_feed(&root, connection, feed, session, &quick(), &|_| {}).unwrap();
        });
        run_live_scan(
            &root,
            &|| Ok(open(&root)),
            session,
            request,
            2,
            Duration::from_millis(5),
            &AtomicBool::new(false),
            &mut |update| {
                scanned.store(update.saves, Ordering::SeqCst);
                updates.push(update);
            },
        )
        .unwrap();
        running.join().unwrap();
    });
    updates
}

/// What stands after all updates, in the order of a report.
fn standing(updates: &[LiveScanUpdate]) -> Vec<IntradayScanMatch> {
    let mut standing: Vec<IntradayScanMatch> = Vec::new();
    for update in updates {
        for gone in &update.withdrawn {
            let count = standing.len();
            standing.retain(|found| key(found) != key(gone));
            assert_eq!(standing.len(), count - 1, "withdrawn without being added");
        }
        for new in &update.added {
            assert!(standing.iter().all(|found| key(found) != key(new)));
            standing.push(new.clone());
        }
        assert_eq!(standing.len(), update.standing);
    }
    standing.sort_by_key(key);
    standing
}

fn sorted(mut matches: Vec<IntradayScanMatch>) -> Vec<IntradayScanMatch> {
    matches.sort_by_key(key);
    matches
}

/// A made-up session of three symbols: a trade of each every 15 seconds.
fn session_trades() -> Vec<LiveTradeV1> {
    let mut seed = 0x0BAD_5EED_1234_5678_u64;
    let mut random = move |below: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        seed % below
    };
    let mut prices = [10_000_i64, 20_000, 50_000];
    let mut trades = Vec::new();
    for step in 0..SESSION_MINUTES * 4 {
        for (index, price) in prices.iter_mut().enumerate() {
            *price += random(41) as i64 - 20;
            let heavy = if random(150) == 0 { 60 } else { 1 };
            trades.push(trade(
                index as u32,
                OPEN + step * 15 * SECOND + index as i64,
                *price,
                (1 + random(50)) * heavy,
            ));
        }
    }
    trades
}

fn wall() -> i64 {
    chrono::Utc::now().timestamp_micros()
}

#[test]
fn a_live_scan_ends_with_exactly_the_matches_of_a_scan_of_the_stored_day() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "AAA"), ("X", "BBB"), ("X", "CCC")]);
    let trades = session_trades();
    let target = with_hours();
    let session = LiveFeedSession::new();
    let scanned = AtomicU64::new(0);
    // Parts end in the middle of minutes and of 5-minute bars.
    let mut stepped = SteppedFeed {
        info: info.clone(),
        parts: trades.chunks(331).map(<[_]>::to_vec).collect(),
        session: &session,
        scanned: &scanned,
    };
    let request = with_own(
        with_signals(with_candles(input("3m", &IntradayRule::ALL, None))),
        &some_own_rules(),
    );
    let updates = play_and_scan(&target, &session, &scanned, &mut stepped, &request);

    assert!(updates.len() >= 10, "only {} passes", updates.len());
    assert!(updates[0].first && updates[1..].iter().all(|update| !update.first));
    assert!(updates[updates.len() - 1].last);
    assert!(updates.iter().all(|update| update.failed.is_empty()));
    // No tick came late, so a withdrawn match would mean that a bar was
    // judged before it was over.
    assert!(updates.iter().all(|update| update.withdrawn.is_empty()));
    let told = updates
        .iter()
        .filter(|update| !update.added.is_empty())
        .count();
    assert!(told >= 5, "matches came in only {told} passes");

    let live = standing(&updates);
    assert!(live.len() > 20);
    for kind in ["candle_", "signal_", "own:"] {
        assert!(live.iter().any(|found| found.rule_id.starts_with(kind)));
    }
    assert_eq!(
        live,
        sorted(scan(&target, &request, wall()).matches),
        "the live store"
    );
    // The same day imported from a file gives the same matches.
    let imported = with_hours();
    import(&imported, &info, &trades);
    assert_eq!(
        live,
        sorted(scan(&imported, &request, wall()).matches),
        "the imported day"
    );
}

#[test]
fn a_replayed_day_gives_the_matches_of_the_day_it_replays() {
    let _scope = test_price_store_scope();
    let info = feed(&[("X", "AAA"), ("X", "BBB"), ("X", "CCC")]);
    let source = with_hours();
    import(&source, &info, &session_trades());
    let target = with_hours();
    let mut replay = ReplayFeed::open(
        source.root(),
        &ReplayRequest {
            exchange: "X".to_string(),
            symbols: ["AAA", "BBB", "CCC"].map(str::to_string).to_vec(),
            day_number: tick_day_number(OPEN),
            speed: ReplaySpeed::Full,
            save_as_exchange: "REPLAY".to_string(),
            utc_offset_minutes: 330,
        },
    )
    .unwrap();
    let request = input("15m", &IntradayRule::ALL, None);
    let updates = play_and_scan(
        &target,
        &LiveFeedSession::new(),
        &AtomicU64::new(0),
        &mut replay,
        &request,
    );
    let mut expected = scan(&source, &request, wall()).matches;
    for found in &mut expected {
        found.exchange = "REPLAY".to_string();
    }
    assert!(!expected.is_empty());
    assert_eq!(standing(&updates), sorted(expected));
}

#[test]
fn a_late_tick_that_changes_an_earlier_bar_withdraws_the_match() {
    let _scope = test_price_store_scope();
    let target = with_hours();
    let session = LiveFeedSession::new();
    let scanned = AtomicU64::new(0);
    // Every minute trades 100.00, and minute 12 trades 101.00: a new day high.
    let mut trades: Vec<LiveTradeV1> = (0..16)
        .map(|minute| {
            let cents = if minute == 12 { 10_100 } else { 10_000 };
            trade(0, OPEN + minute * MINUTE, cents, 1)
        })
        .collect();
    let rest = trades.split_off(15);
    let mut stepped = SteppedFeed {
        info: feed(&[("X", "ABC")]),
        parts: vec![
            trades,
            rest,
            // It happened in minute 3, at 101.00 too, and arrives only now.
            vec![trade(0, OPEN + 3 * MINUTE + SECOND, 10_100, 1)],
        ],
        session: &session,
        scanned: &scanned,
    };
    let request = input("5m", &[IntradayRule::DayHigh], None);
    let updates = play_and_scan(&target, &session, &scanned, &mut stepped, &request);
    let added: Vec<_> = updates.iter().flat_map(|update| &update.added).collect();
    let withdrawn: Vec<_> = updates
        .iter()
        .flat_map(|update| &update.withdrawn)
        .collect();
    assert_eq!(added.len(), 1);
    assert_eq!(added[0].bar_start_us, OPEN + 10 * MINUTE);
    assert_eq!(withdrawn, added);
    assert_eq!(updates[updates.len() - 1].standing, 0);
}

fn report(day: &str, matches: Vec<IntradayScanMatch>) -> IntradayScanReport {
    IntradayScanReport {
        version: 1,
        time_frame: "5m".to_string(),
        targets: 2,
        scanned: 2,
        exchanges: vec![IntradayScanExchange {
            exchange: "X".to_string(),
            trading_day: day.to_string(),
            last_bar_end_us: 0,
        }],
        matches,
        matches_left_out: 0,
        skipped: Vec::new(),
        not_evaluated: Vec::new(),
        failed: Vec::new(),
        cancelled: false,
        elapsed_ms: 0,
    }
}

#[test]
fn a_report_with_matches_left_out_ends_the_live_scan_with_the_reason() {
    let mut full = report("2026-10-01", vec![found("A", 0, 1.0)]);
    assert_eq!(check_complete(&full), Ok(()));
    full.matches_left_out = 4;
    let reason = check_complete(&full).unwrap_err();
    assert!(reason.contains("found 5 matches"), "{reason}");
}

fn found(symbol: &str, bar_start_us: i64, close: f64) -> IntradayScanMatch {
    IntradayScanMatch {
        exchange: "X".to_string(),
        symbol: symbol.to_string(),
        rule_id: IntradayRule::DayHigh.id().into(),
        rule_label: None,
        direction: "bullish",
        time_frame: "5m".to_string(),
        bar_start_us,
        bar_end_us: bar_start_us + 5 * MINUTE,
        close,
        volume: 1.0,
        level: None,
        volume_ratio: None,
        from_ticks: true,
        spike_filtered: false,
    }
}

#[test]
fn a_match_is_told_once_and_a_silent_symbol_loses_nothing() {
    let mut memory = LiveScanMemory::default();
    let first = memory.take(
        report("2026-10-01", vec![found("A", 0, 1.0), found("B", 0, 1.0)]),
        1,
        false,
    );
    assert_eq!(
        (first.first, first.added.len(), first.standing),
        (true, 2, 2)
    );
    // The same matches again, one with a corrected close, are no news.
    let second = memory.take(
        report("2026-10-01", vec![found("A", 0, 2.0), found("B", 0, 1.0)]),
        1,
        false,
    );
    assert_eq!(
        (second.first, second.added.len(), second.withdrawn.len()),
        (false, 0, 0)
    );
    // B could not be read and A lost its match.
    let mut silent = report("2026-10-01", Vec::new());
    silent.skipped.push(IntradayScanSkip {
        exchange: "X".to_string(),
        symbol: "B".to_string(),
        reason: IntradaySkipReason::BarsNotCurrent,
    });
    let third = memory.take(silent, 1, false);
    assert_eq!(third.withdrawn, vec![found("A", 0, 2.0)]);
    assert_eq!(third.standing, 1);
}

#[test]
fn a_new_trading_day_starts_empty_and_withdraws_nothing() {
    let mut memory = LiveScanMemory::default();
    memory.take(report("2026-10-01", vec![found("A", 0, 1.0)]), 1, false);
    let next = memory.take(
        report("2026-10-02", vec![found("A", 1_440 * MINUTE, 1.0)]),
        2,
        true,
    );
    assert_eq!((next.added.len(), next.withdrawn.len()), (1, 0));
    assert_eq!((next.standing, next.last), (1, true));
}
