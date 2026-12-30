// A chart that follows a feed is, at every moment, the chart that is opened
// after all its ticks are stored. All prices are made up.

use super::*;
use crate::database::broker_daily::DaysOwner;
use crate::database::broker_minutes::bars_to_store;
use crate::database::broker_seconds::store_broker_seconds;
use crate::database::intraday_format::{MICROS_PER_DAY, MICROS_PER_MINUTE};
use crate::database::intraday_history::{
    read_intraday_history_with, IntradayHistoryLimits, BRICK_FLAG_UNFINISHED,
};
use crate::database::intraday_range::write_price_step;
use crate::database::intraday_renko::tests::{plain_bricks, walk};
use crate::database::intraday_renko::{Brick, RenkoSizeMode};
use crate::database::intraday_time::SessionHours;
use crate::database::live_feed_session::{run_live_feed, LiveFeedLimits};
use crate::database::live_tick_join::tests::{
    database, feed, many_trades, open, trade, TestDatabase, OCT_1, SECOND,
};
use crate::database::price_store_operation_lock::test_price_store_scope;
use eod_broker_host::AskedPeriod;
use eod_plugin_sdk::broker::BrokerBarV1;
use eod_plugin_sdk::live_feed::{LiveFeedInfoV1, LiveFeedSinkV1, LiveFeedV1, LiveTradeV1};
use eod_plugin_sdk::v1::PluginResult;
use std::sync::{mpsc, Mutex};

const ABC: (&str, &str) = ("X", "ABC");

/// Sends what the test gives it, until there is no more.
struct Hand(LiveFeedInfoV1, Mutex<mpsc::Receiver<Vec<LiveTradeV1>>>);

impl LiveFeedV1 for Hand {
    fn info(&self) -> &LiveFeedInfoV1 {
        &self.0
    }

    fn run(&mut self, sink: &dyn LiveFeedSinkV1) -> PluginResult<()> {
        let trades = self.1.lock().unwrap();
        while let Ok(trades) = trades.recv() {
            sink.trades(&trades)?;
        }
        Ok(())
    }
}

/// Runs a feed into `target`. `test` gets the session and a way to send ticks,
/// which comes back when they are in the live log.
fn with_feed(
    target: &TestDatabase,
    join_every: Duration,
    test: impl FnOnce(&LiveFeedSession, &dyn Fn(&[LiveTradeV1])),
) {
    let session = LiveFeedSession::new();
    let (send, trades) = mpsc::channel();
    let mut feed = Hand(feed(&[ABC, ("Y", "XYZ")]), Mutex::new(trades));
    let limits = LiveFeedLimits {
        join_every,
        join_rest: 1,
        ..LiveFeedLimits::default()
    };
    std::thread::scope(|scope| {
        let (session, root) = (&session, target.root());
        let running = scope.spawn(move || {
            let connection = open(root);
            run_live_feed(root, connection, &mut feed, session, &limits, &|_| {})
        });
        let sent = std::cell::Cell::new(0);
        test(session, &|trades| {
            sent.set(sent.get() + trades.len() as u64);
            send.send(trades.to_vec()).unwrap();
            while session.status().trades_logged < sent.get() {
                assert!(!running.is_finished(), "{:?}", session.status());
                std::thread::sleep(Duration::from_millis(1));
            }
        });
        drop(send);
        running.join().unwrap().unwrap();
    });
}

/// `1s`, or `1s points 0.5` for Renko bricks.
fn frame(text: &str) -> TimeFrame {
    TimeFrame::parse(text.split(' ').next().unwrap()).unwrap()
}

fn renko_of(text: &str) -> Option<RenkoInput> {
    let mut words = text.split(' ').skip(1);
    let size = match words.next()? {
        "points" => RenkoSizeMode::Points,
        "percent" => RenkoSizeMode::Percent,
        _ => RenkoSizeMode::Atr,
    };
    let value = words.next().map(str::to_string);
    Some(RenkoInput { size, value })
}

/// The newest page of the stored files.
fn stored(target: &TestDatabase, connection: &Connection, text: &str) -> Vec<IntradayHistoryBar> {
    let input = IntradayHistoryInput {
        version: INTRADAY_HISTORY_VERSION,
        symbol: ABC.1.to_string(),
        exchange: ABC.0.to_string(),
        time_frame: frame(text).to_text(),
        from_us: 0,
        to_us: END_US,
        limit: MAX_INTRADAY_PAGE_BARS,
        before: None,
        renko: renko_of(text),
    };
    let (clock, limits) = (DailyBarClock::neutral(330), IntradayHistoryLimits::CONTRACT);
    let filter = SpikeFilter::Off;
    let read =
        || read_intraday_history_with(target.root(), connection, &input, &clock, filter, limits);
    // A save can replace a file in this very moment.
    let page = (0..50).find_map(|_| {
        std::thread::sleep(Duration::from_millis(1));
        read().ok()
    });
    page.unwrap().bars
}

/// The bars that a chart has when it puts the live ones over the stored ones.
fn followed(
    charts: &mut LiveCharts,
    session: &LiveFeedSession,
    target: &TestDatabase,
    connection: &Connection,
    text: &str,
) -> Vec<IntradayHistoryBar> {
    let chart = (ABC.0, ABC.1, frame(text));
    let renko = renko_of(text);
    let clock = DailyBarClock::neutral(330);
    charts
        .read(
            session,
            target.root(),
            connection,
            chart,
            renko.as_ref(),
            clock,
            SpikeFilter::Off,
        )
        .unwrap()
        .map_or(Vec::new(), |page| page.bars)
}

/// The bars of these ticks, made one by one without the code of the app.
fn made_of(trades: &[LiveTradeV1], text: &str) -> Vec<IntradayHistoryBar> {
    let mut ticks: Vec<_> = trades.iter().filter(|one| one.symbol_index == 0).collect();
    ticks.sort_by_key(|tick| tick.time_us);
    let clock = DailyBarClock::neutral(330);
    let mut bars: Vec<IntradayHistoryBar> = Vec::new();
    for tick in ticks {
        let (start_us, end_us) =
            intraday_bar_bounds_us(&clock.settings, 330, frame(text), tick.time_us).unwrap();
        if bars.last().is_none_or(|bar| bar.start_us != start_us) {
            bars.push(IntradayHistoryBar {
                start_us,
                end_us,
                open: tick.price,
                high: tick.price,
                low: tick.price,
                close: tick.price,
                volume: 0,
                open_interest: 0,
                trade_count: 0,
                flags: BAR_FLAG_BUILT_FROM_TICKS,
            });
        }
        let bar = bars.last_mut().unwrap();
        bar.high = bar.high.max(tick.price);
        bar.low = bar.low.min(tick.price);
        bar.close = tick.price;
        bar.volume += tick.size;
        bar.trade_count += 1;
    }
    bars
}

#[test]
fn a_live_chart_is_the_chart_that_is_opened_later() {
    let _scope = test_price_store_scope();
    let trades = many_trades(4_000);
    let frames = ["1s", "5s", "1m", "7m", "1h"];
    // Saved all the time, once in a while, and not before the end.
    for join_every in [1, 40, 60_000] {
        let live = database();
        with_feed(&live, Duration::from_millis(join_every), |session, send| {
            let connection = open(live.root());
            let mut charts = LiveCharts::default();
            // Asked for after each part, so ticks are added to what is there.
            for (step, part) in trades.chunks(80).enumerate() {
                send(part);
                let all: Vec<_> = frames
                    .iter()
                    .map(|text| followed(&mut charts, session, &live, &connection, text))
                    .collect();
                for (text, bars) in frames.iter().zip(all) {
                    let expected = made_of(&trades[..(step + 1) * 80], text);
                    let first = bars.first().map_or(i64::MAX, |bar| bar.start_us);
                    let expected: Vec<_> = expected
                        .into_iter()
                        .filter(|bar| bar.start_us >= first)
                        .collect();
                    assert_eq!(
                        bars, expected,
                        "{text} at {step}, saved every {join_every} ms"
                    );
                    assert!(!bars.is_empty());
                }
            }
        });
        for text in frames {
            assert_eq!(
                stored(&live, &live.connection, text),
                made_of(&trades, text)
            );
        }
    }
}

#[test]
fn a_chart_has_no_hole_between_the_files_and_the_live_bars() {
    let _scope = test_price_store_scope();
    let live = database();
    with_feed(&live, Duration::from_millis(30), |session, send| {
        let connection = open(live.root());
        let mut charts = LiveCharts::default();
        for second in 0..400 {
            send(&[trade(0, OCT_1 + second * SECOND, 100 + second, 1)]);
            let files = stored(&live, &connection, "1s");
            let bars = followed(&mut charts, session, &live, &connection, "1s");
            let first = bars[0].start_us;
            let older = files.iter().filter(|bar| bar.start_us < first).count();
            assert_eq!(older + bars.len(), second as usize + 1);
        }
    });
}

/// Trades of the first symbol with prices that move enough for bricks.
fn moving_trades(count: usize, late_ones: bool) -> Vec<LiveTradeV1> {
    let start_us = OCT_1 + 86_400 * SECOND - count as i64 / 4 * SECOND;
    walk(5, count, 10_000, 8)
        .into_iter()
        .enumerate()
        .map(|(index, (_, cents, size))| {
            let is_late = late_ones && index % 37 == 0;
            let time_us = start_us + index as i64 * SECOND / 2;
            trade(
                0,
                time_us - if is_late { 20 * SECOND } else { 0 },
                cents,
                size,
            )
        })
        .collect()
}

/// The bricks of these ticks, made in another way than the app makes them.
fn bricks_of(trades: &[LiveTradeV1], cents: i64) -> Vec<IntradayHistoryBar> {
    let mut trades: Vec<_> = trades.iter().collect();
    trades.sort_by_key(|trade| trade.time_us);
    let day_of = |trade: &LiveTradeV1| {
        trading_day(&DailyBarClock::neutral(330).settings, 330, trade.time_us)
            .unwrap()
            .start_us
    };
    let days: Vec<_> = trades
        .chunk_by(|one, next| day_of(one) == day_of(next))
        .map(|day| {
            let of_day = day.iter().map(|one| (one.time_us, one.price, one.size));
            (of_day.collect(), cents * 1_000_000)
        })
        .collect();
    let days = plain_bricks(&days);
    let row = |brick: &Brick, flags: u32| IntradayHistoryBar {
        start_us: brick.start_us,
        end_us: brick.end_us,
        open: brick.open,
        high: brick.high,
        low: brick.low,
        close: brick.close,
        volume: brick.volume,
        open_interest: brick.number,
        trade_count: brick.trades,
        flags,
    };
    let made = days.iter().flat_map(|(bricks, _)| bricks);
    let last = days.last().and_then(|(_, unfinished)| unfinished.as_ref());
    made.map(|brick| row(brick, BAR_FLAG_BUILT_FROM_TICKS))
        .chain(last.map(|brick| {
            // Nothing was traded yet since the last price made a brick.
            let is_empty = brick.trades == 0;
            let of_ticks = if is_empty {
                0
            } else {
                BAR_FLAG_BUILT_FROM_TICKS
            };
            row(brick, BRICK_FLAG_UNFINISHED | of_ticks)
        }))
        .collect()
}

#[test]
fn live_bricks_are_the_bricks_that_a_chart_opened_later_has() {
    let _scope = test_price_store_scope();
    let charts_of = ["1t points 0.25", "5s points 0.25", "1t points 0.6"];
    for (join_every, late_ones) in [(1, true), (40, true), (60_000, false)] {
        let trades = moving_trades(4_000, late_ones);
        let live = database();
        with_feed(&live, Duration::from_millis(join_every), |session, send| {
            let connection = open(live.root());
            let mut charts = LiveCharts::default();
            // What a chart has on screen: a brick that is made never goes away.
            let mut seen: Vec<IntradayHistoryBar> = Vec::new();
            for (step, part) in trades.chunks(80).enumerate() {
                send(part);
                let sent = &trades[..(step + 1) * 80];
                for text in charts_of {
                    let bricks = followed(&mut charts, session, &live, &connection, text);
                    let all = bricks_of(sent, if text.ends_with("0.6") { 60 } else { 25 });
                    let tail = &all[all.len() - bricks.len()..];
                    assert_eq!(bricks, tail, "{text} at {step}, {join_every} ms");
                    assert!(!bricks.is_empty());
                    if text == charts_of[0] && !late_ones {
                        let made = &bricks[..bricks.len() - 1];
                        assert_eq!(made[..seen.len()], seen);
                        seen = made.to_vec();
                    }
                }
            }
            assert_eq!(seen.len() > 200, !late_ones, "{}", seen.len());
        });
        for (text, cents) in charts_of.iter().zip([25, 25, 60]) {
            let all = bricks_of(&trades, cents);
            assert!(all.len() < MAX_INTRADAY_PAGE_BARS);
            assert_eq!(stored(&live, &live.connection, text), all, "{text}");
        }
    }
}

#[test]
fn a_wrong_price_waits_and_a_jump_that_stays_makes_its_bricks() {
    let _scope = test_price_store_scope();
    let live = database();
    with_feed(&live, Duration::from_secs(60), |session, send| {
        let connection = open(live.root());
        let mut charts = LiveCharts::default();
        let mut time_us = OCT_1;
        let mut after = |cents: &[i64]| {
            let ticks: Vec<_> = cents
                .iter()
                .map(|cents| {
                    time_us += SECOND;
                    trade(0, time_us, *cents, 1)
                })
                .collect();
            send(&ticks);
            let (chart, clock) = ((ABC.0, ABC.1, frame("1t")), DailyBarClock::neutral(330));
            let (root, renko) = (live.root(), renko_of("1t points 0.5"));
            let filter = SpikeFilter::default();
            let page = charts
                .read(
                    session,
                    root,
                    &connection,
                    chart,
                    renko.as_ref(),
                    clock,
                    filter,
                )
                .unwrap()
                .unwrap();
            assert_eq!(page.metadata.bar_count, page.bars.len());
            let last = page.bars.last().unwrap();
            assert_eq!(last.flags & BRICK_FLAG_UNFINISHED, BRICK_FLAG_UNFINISHED);
            let volume: u64 = page.bars.iter().map(|bar| bar.volume).sum();
            (page.bars.len() - 1, last.close / 1_000_000, volume)
        };
        assert_eq!(after(&[10_000, 10_050]), (1, 10_050, 2));
        // 5% away: it waits, and the price comes back.
        assert_eq!(after(&[10_550]), (1, 10_050, 2));
        assert_eq!(after(&[10_060]), (1, 10_060, 4));
        // 5% away, and it stays there.
        assert_eq!(after(&[10_550, 10_551, 10_552]), (1, 10_060, 4));
        assert_eq!(after(&[10_553, 10_554]), (1, 10_060, 4));
        assert_eq!(after(&[10_555]).0, 11);
        assert_eq!(after(&[10_600]), (12, 10_600, 11));
    });
}

#[test]
fn bricks_wait_for_the_first_price_that_the_chart_shows() {
    let _scope = test_price_store_scope();
    let live = database();
    with_feed(&live, Duration::from_secs(60), |session, send| {
        let connection = open(live.root());
        let mut charts = LiveCharts::default();
        let mut clock = DailyBarClock::neutral(0);
        clock.settings.filtering = SessionFilter::DaySessionOnly;
        clock.settings.day_session = SessionHours {
            start_minute: 9 * 60 + 15,
            end_minute: 15 * 60 + 30,
        };
        let open_us = OCT_1 + (9 * 60 + 15) * 60 * SECOND;
        let mut read = |text: &str| {
            let (chart, renko) = ((ABC.0, ABC.1, frame(text)), renko_of(text));
            let (root, filter) = (live.root(), SpikeFilter::Off);
            let page = charts.read(
                session,
                root,
                &connection,
                chart,
                renko.as_ref(),
                clock,
                filter,
            );
            page.unwrap().unwrap().bars
        };
        // Before the session. No tick is shown, and no size is known for the ATR.
        send(&[trade(0, open_us - 5 * SECOND, 10_000, 1)]);
        let texts = ["5s points 0.5", "1t points 0.5", "1s atr"];
        for text in texts {
            assert!(read(text).is_empty(), "{text}");
        }
        send(&[
            trade(0, open_us, 10_010, 1),
            trade(0, open_us + SECOND, 10_060, 1),
        ]);
        std::thread::sleep(READ_AGAIN);
        for (text, bricks) in texts.into_iter().zip([1, 1, 0]) {
            let bars = read(text);
            let made = bars
                .iter()
                .filter(|bar| bar.flags & BRICK_FLAG_UNFINISHED == 0);
            assert_eq!(made.count(), bricks, "{text}");
        }
        send(&[trade(0, open_us + 2 * SECOND, 10_110, 1)]);
        assert_eq!(read(texts[0]).len(), 3);
    });
}

#[test]
fn between_two_saves_a_brick_reads_no_file() {
    let _scope = test_price_store_scope();
    let live = database();
    with_feed(&live, Duration::from_secs(60), |session, send| {
        let connection = open(live.root());
        let mut charts = LiveCharts::default();
        send(&[trade(0, OCT_1, 1_000, 1)]);
        let chart = "1s points 0.5";
        assert_eq!(
            followed(&mut charts, session, &live, &connection, chart).len(),
            1
        );
        // Nothing can be read any more.
        let ticks = live.root().join("intraday/ticks");
        std::fs::create_dir_all(ticks.parent().unwrap()).unwrap();
        std::fs::write(&ticks, b"no folder").unwrap();
        send(&[trade(0, OCT_1 + SECOND, 1_120, 2)]);
        let bricks = followed(&mut charts, session, &live, &connection, chart);
        assert_eq!(bricks.len(), 3);
        // Another size is another chart.
        let other = "1s points 1";
        let error = charts.read(
            session,
            live.root(),
            &connection,
            (ABC.0, ABC.1, frame(other)),
            renko_of(other).as_ref(),
            DailyBarClock::neutral(330),
            SpikeFilter::Off,
        );
        assert!(error.is_err());
        std::fs::remove_file(&ticks).unwrap();
    });
}

#[test]
fn past_seconds_that_are_stored_change_the_numbers_of_live_bricks_at_once() {
    let _scope = test_price_store_scope();
    let live = database();
    // No save comes in this test.
    with_feed(&live, Duration::from_secs(60), |session, send| {
        let connection = open(live.root());
        let start_us = OCT_1 + 10 * MICROS_PER_MINUTE;
        let ticks: Vec<_> = (0..20)
            .map(|number| trade(0, start_us + number * SECOND, 1_000 + 30 * number, 1))
            .collect();
        send(&ticks);
        let (charts, chart) = (&mut LiveCharts::default(), "5s points 0.25");
        let read = |charts: &mut LiveCharts| followed(charts, session, &live, &connection, chart);
        let before = read(charts);
        assert!(before.len() > 10);

        // The broker's prices of three minutes before the first tick.
        let past: Vec<_> = (0..180)
            .map(|second| {
                let price = format!("{}.{:02}", 9 + second / 100, second % 100);
                BrokerBarV1 {
                    time_us: OCT_1 + 5 * MICROS_PER_MINUTE + second * SECOND,
                    open: price.clone(),
                    high: price.clone(),
                    low: price.clone(),
                    close: price,
                    volume: Some(1),
                }
            })
            .collect();
        let past = bars_to_store(&past, SECOND, None, true);
        let owner = DaysOwner {
            broker: "played".to_string(),
            name: "Played broker".to_string(),
            adjusted: false,
        };
        let asked = AskedPeriod {
            from_us: OCT_1,
            to_us: OCT_1 + MICROS_PER_DAY,
        };
        assert!(store_broker_seconds(live.root(), &connection, &owner, ABC, &past, asked).unwrap());
        let opened_now = read(&mut LiveCharts::default());
        let numbers = |bricks: &[IntradayHistoryBar]| -> Vec<u64> {
            bricks.iter().map(|brick| brick.open_interest).collect()
        };
        // Without a word of it, the chart goes on with the numbers of before.
        assert_eq!(read(charts), before);
        assert!(numbers(&opened_now)[0] > numbers(&before)[0]);

        // Of another symbol and of another database, it is nothing to this chart.
        session.past_prices_stored(live.root(), "Y", "XYZ");
        session.past_prices_stored(&live.root().join("other"), ABC.0, ABC.1);
        assert_eq!(read(charts), before);

        session.past_prices_stored(live.root(), ABC.0, ABC.1);
        assert_eq!(read(charts), opened_now);
        // It goes on from there with the next price, without another read.
        send(&[trade(0, start_us + 30 * SECOND, 1_700, 1)]);
        let next = read(charts);
        assert!(next.len() > opened_now.len());
        assert_eq!(next, read(&mut LiveCharts::default()));
    });
}

#[test]
fn bars_of_ticks_and_ranges_follow_too() {
    let _scope = test_price_store_scope();
    let live = database();
    write_price_step(&live.connection, ABC.0, ABC.1, Some(1_000_000)).unwrap();
    with_feed(&live, Duration::from_secs(60), |session, send| {
        let connection = open(live.root());
        let ticks: Vec<_> = (0..25)
            .map(|number| trade(0, OCT_1 + number * SECOND, 100 + number, 1))
            .collect();
        send(&ticks);
        let mut charts = LiveCharts::default();
        let bars = followed(&mut charts, session, &live, &connection, "10t");
        let counts: Vec<_> = bars.iter().map(|bar| bar.trade_count).collect();
        assert_eq!(counts, [10, 10, 5]);
        assert!(followed(&mut charts, session, &live, &connection, "10r").len() > 1);
    });
}

#[test]
fn a_symbol_that_the_feed_does_not_have_has_no_live_bars() {
    let _scope = test_price_store_scope();
    let live = database();
    with_feed(&live, Duration::from_secs(60), |session, send| {
        send(&[trade(1, OCT_1, 100, 1)]);
        let connection = open(live.root());
        let mut charts = LiveCharts::default();
        assert!(followed(&mut charts, session, &live, &connection, "1m").is_empty());
        let mut read = |chart| {
            let clock = DailyBarClock::neutral(0);
            charts
                .read(
                    session,
                    live.root(),
                    &connection,
                    chart,
                    None,
                    clock,
                    SpikeFilter::Off,
                )
                .unwrap()
        };
        assert!(read(("X", "OTHER", frame("1m"))).is_none());
        assert!(read(("Y", "XYZ", frame("1D"))).is_none());
        assert_eq!(read(("Y", "XYZ", frame("1m"))).unwrap().bars.len(), 1);
    });
}

/// A full day of an index: 180,000 ticks in the file and as many bars to read.
#[test]
#[ignore = "a measurement of speed"]
fn how_long_an_answer_takes() {
    let _scope = test_price_store_scope();
    let live = database();
    let ticks: Vec<_> = (0..180_000)
        .map(|number| trade(0, OCT_1 + number * SECOND / 8, 100 + number % 50, 1))
        .collect();
    with_feed(&live, Duration::from_secs(2), |session, send| {
        for part in ticks.chunks(1_000) {
            send(part);
        }
        std::thread::sleep(Duration::from_secs(3));
        let connection = open(live.root());
        for text in ["5s", "1m"] {
            let mut charts = LiveCharts::default();
            let start = Instant::now();
            let first = followed(&mut charts, session, &live, &connection, text).len();
            let read = start.elapsed();
            let start = Instant::now();
            followed(&mut charts, session, &live, &connection, text);
            println!("{text}: {first} bars, {read:?}, then {:?}", start.elapsed());
        }
    });
}

#[test]
fn between_two_saves_a_price_reads_no_file() {
    let _scope = test_price_store_scope();
    let live = database();
    with_feed(&live, Duration::from_secs(60), |session, send| {
        let connection = open(live.root());
        let mut charts = LiveCharts::default();
        send(&[trade(0, OCT_1, 100, 1)]);
        followed(&mut charts, session, &live, &connection, "1m");
        // Nothing can be read any more.
        let ticks = live.root().join("intraday/ticks");
        std::fs::create_dir_all(ticks.parent().unwrap()).unwrap();
        std::fs::write(&ticks, b"no folder").unwrap();
        send(&[trade(0, OCT_1 + SECOND, 105, 2)]);
        let bars = followed(&mut charts, session, &live, &connection, "1m");
        assert_eq!((bars.len(), bars[0].volume, bars[0].trade_count), (1, 3, 2));
        assert_eq!(bars[0].close, 105 * 1_000_000);
        std::fs::remove_file(&ticks).unwrap();
    });
}

/// The last day of the built daily file, as date, prices and volume.
fn stored_day(target: &TestDatabase) -> (u32, [i64; 4], u64) {
    use crate::database::intraday_daily_build::{daily_built_path, decode_daily_file};
    let path = daily_built_path(target.root(), ABC.0, ABC.1).unwrap();
    let (.., days) = decode_daily_file(&std::fs::read(path).unwrap()).unwrap();
    let day = days.last().unwrap();
    let prices = [day.open, day.high, day.low, day.close];
    (day.date, prices, day.volume)
}

#[test]
fn the_bar_of_today_is_the_day_that_is_stored_later() {
    let _scope = test_price_store_scope();
    let trades = many_trades(4_000);
    for join_every in [1, 40, 60_000] {
        let live = database();
        let mut last = None;
        with_feed(&live, Duration::from_millis(join_every), |session, send| {
            let connection = open(live.root());
            let mut charts = LiveCharts::default();
            // The feed's time zone, which the save writes into the database,
            // and not the one of the computer that runs the test.
            let (clock, filter) = (DailyBarClock::neutral(330), SpikeFilter::Off);
            for (step, part) in trades.chunks(80).enumerate() {
                send(part);
                let root = live.root();
                let day = charts
                    .read_day(session, root, &connection, ABC, clock, filter)
                    .unwrap()
                    .unwrap();
                // The whole day until now, made by other code.
                let mut whole = made_of(&trades[..(step + 1) * 80], "1m");
                let of_day = |time_us: i64| {
                    trading_day(&clock.settings, clock.pc_utc_offset_minutes, time_us)
                        .unwrap()
                        .start_us
                };
                let newest = of_day(whole.last().unwrap().start_us);
                whole.retain(|bar| of_day(bar.start_us) == newest);
                let volume: u64 = whole.iter().map(|bar| bar.volume).sum();
                assert_eq!(day.volume, volume, "{step}, saved every {join_every} ms");
                let close = whole.last().unwrap().close as f64 / 1e8;
                let high = whole.iter().map(|bar| bar.high).max().unwrap() as f64 / 1e8;
                assert_eq!((day.close, day.high), (close, high));
                assert!(!day.has_daily_file);
                last = Some(day);
            }
        });
        let (date, prices, volume) = stored_day(&live);
        let day = last.unwrap();
        assert_eq!(day.date.replace('-', ""), date.to_string());
        let shown = [day.open, day.high, day.low, day.close];
        assert_eq!(shown, prices.map(|price| price as f64 / 1e8));
        assert_eq!(day.volume, volume);
    }
}

#[test]
fn a_symbol_with_a_daily_file_says_so() {
    let _scope = test_price_store_scope();
    let live = database();
    let path = storage_paths::eod_path(live.root(), ABC.0, ABC.1).unwrap();
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, b"official").unwrap();
    with_feed(&live, Duration::from_secs(60), |session, send| {
        send(&[trade(0, OCT_1, 100, 1)]);
        let connection = open(live.root());
        let (clock, filter) = (DailyBarClock::neutral(0), SpikeFilter::Off);
        let mut charts = LiveCharts::default();
        let day = charts.read_day(session, live.root(), &connection, ABC, clock, filter);
        let day = day.unwrap().unwrap();
        assert_eq!(
            (day.date.as_str(), day.has_daily_file),
            ("2026-10-01", true)
        );
    });
    assert_eq!(std::fs::read(&path).unwrap(), b"official");
}
