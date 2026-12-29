// Tests of Renko bricks from every price in the stored history. The expected
// bricks are made by `plain_bricks` from all the trades at once, in another way
// than the app makes them. All prices are made up.

use super::*;
use crate::database::intraday_renko::tests::{plain_bricks, walk, PlainDay};
use crate::database::intraday_renko::{Brick, RenkoInput, RenkoSizeMode};
use crate::database::intraday_time::is_visible;

const NAMES: (&str, &str) = ("XR", "RNK");
/// Prices of the made-up trades are in cents.
const CENT: i64 = PRICE / 100;

/// Trades as time, price in cents, and size.
type Trades = Vec<(i64, i64, u64)>;

/// Trades all around the clock on nine of twelve days. Each day begins at
/// another price than the one before it ended with.
fn trades_of_days(count: usize) -> Trades {
    let mut trades = Trades::new();
    let mut start = 5_900_000;
    for day in (0..12).filter(|day| !(3..6).contains(day)) {
        let of_day = walk(day as u64 + 1, count, start, 150);
        let step = DAY / count as i64;
        let times = |index: usize| OCT_1 + day * DAY + index as i64 * step + 250_000;
        start = of_day.last().unwrap().1 + if day % 2 == 0 { 9_000 } else { -14_000 };
        trades.extend(
            of_day
                .into_iter()
                .enumerate()
                .map(|(index, (_, price, size))| (times(index), price, size)),
        );
    }
    trades
}

fn stored(trades: &Trades) -> TestDatabase {
    let mut text = "symbol,price,size,timestamp\n".to_string();
    for (time_us, cents, size) in trades {
        let time = chrono::DateTime::from_timestamp_micros(*time_us).unwrap();
        text.push_str(&format!(
            "{},{}.{:02},{size},{}\n",
            NAMES.1,
            cents / 100,
            cents % 100,
            time.format("%Y-%m-%d %H:%M:%S%.6f")
        ));
    }
    let database = test_database();
    write_spike_filter(&database.connection, SpikeFilter::Off).unwrap();
    database.import_ticks("rnk.csv", &text, NAMES.0, 0);
    database
}

fn reader_of<'a>(database: &'a TestDatabase, clock: &str) -> Reader<'a> {
    Reader {
        clock: clock_of(clock),
        filter: SpikeFilter::Off,
        ..database.reader(NAMES.0, NAMES.1)
    }
}

/// `points 25`, `percent 0.1` or `atr`.
fn size_of(text: &str) -> RenkoInput {
    let (name, value) = text.split_once(' ').unwrap_or((text, ""));
    RenkoInput {
        size: match name {
            "points" => RenkoSizeMode::Points,
            "percent" => RenkoSizeMode::Percent,
            _ => RenkoSizeMode::Atr,
        },
        value: Some(value.to_string()),
    }
}

impl Reader<'_> {
    fn bricks(
        &self,
        (frame, size): (&str, &str),
        (from_us, to_us): (i64, i64),
        limit: usize,
        before: Option<&str>,
    ) -> Result<IntradayHistoryPage, String> {
        let mut input = self.input(frame, from_us, to_us, limit, before);
        input.renko = Some(size_of(size));
        read_intraday_history_with(
            self.root,
            self.connection,
            &input,
            &self.clock,
            self.filter,
            self.limits,
        )
    }

    /// Every page joined, in time order, and how many pages there were.
    fn all_bricks(
        &self,
        chart: (&str, &str),
        range: (i64, i64),
        limit: usize,
    ) -> (Vec<IntradayHistoryBar>, usize) {
        let mut pages = Vec::new();
        let mut before = None;
        loop {
            let page = self.bricks(chart, range, limit, before.as_deref()).unwrap();
            assert_eq!(page.metadata.price_scale, Some(PRICE as u32));
            let size = page.metadata.renko.as_ref().unwrap().box_size;
            assert_eq!(size.is_some(), before.is_none());
            before = page.metadata.history_page.next_before.clone();
            pages.push(page);
            if before.is_none() {
                return (joined(&pages), pages.len());
            }
        }
    }
}

fn four_digits(value: f64) -> f64 {
    // A half goes up, as in the app.
    format!("{:.3e}", value * (1.0 + 1e-12)).parse().unwrap()
}

/// The bricks of each trading day that these trades make.
fn expected(trades: &Trades, clock: &str, size: &str) -> Vec<PlainDay> {
    let clock = clock_of(clock);
    let mut days: BTreeMap<i64, Trades> = BTreeMap::new();
    for &(time_us, cents, traded) in trades {
        if is_visible(&clock.settings, time_us).unwrap() {
            let day = trading_day(&clock.settings, clock.pc_utc_offset_minutes, time_us).unwrap();
            days.entry(day.start_us)
                .or_default()
                .push((time_us, cents, traded));
        }
    }
    let input = size_of(size);
    // The mean range of 1-minute bars in cents, without the gap before a day.
    let mean_range = |trades: &[(i64, i64, u64)], most: usize| {
        let minutes: Vec<_> = trades
            .chunk_by(|one, next| one.0.div_euclid(MINUTE) == next.0.div_euclid(MINUTE))
            .collect();
        let mut close = None;
        let mut ranges = Vec::new();
        for minute in minutes.into_iter().take(most) {
            let prices = || minute.iter().map(|trade| trade.1).chain(close);
            ranges.push(prices().max().unwrap() - prices().min().unwrap());
            close = minute.last().map(|trade| trade.1);
        }
        ranges.iter().sum::<i64>() as f64 / ranges.len() as f64
    };
    let days: Vec<Trades> = days.into_values().collect();
    let with_sizes: Vec<(Trades, i64)> = days
        .iter()
        .enumerate()
        .map(|(index, trades)| {
            let before = index.checked_sub(1).map(|before| &days[before]);
            let points = match input.size {
                RenkoSizeMode::Points => input.value.as_deref().unwrap().parse::<f64>().unwrap(),
                RenkoSizeMode::Percent => {
                    let close = before.map_or(trades[0].1, |before| before.last().unwrap().1);
                    let percent: f64 = input.value.as_deref().unwrap().parse().unwrap();
                    four_digits(close as f64 / 100.0 * percent / 100.0)
                }
                RenkoSizeMode::Atr => {
                    // A day without a move says nothing.
                    let earlier = days[..index].iter().rev();
                    let mean = earlier
                        .map(|day| mean_range(day, usize::MAX))
                        .find(|mean| *mean > 0.0);
                    four_digits(mean.unwrap_or_else(|| mean_range(trades, 14)) / 100.0)
                }
            };
            let in_units = trades
                .iter()
                .map(|(time_us, cents, size)| (*time_us, cents * CENT, *size))
                .collect();
            (in_units, (points * PRICE as f64).round() as i64)
        })
        .collect();
    plain_bricks(&with_sizes)
}

/// The rows of a chart that has all these days.
fn rows(days: &[PlainDay]) -> Vec<IntradayHistoryBar> {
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
        flags: BAR_FLAG_BUILT_FROM_TICKS | flags,
    };
    let mut all: Vec<_> = days
        .iter()
        .flat_map(|(bricks, _)| bricks)
        .map(|brick| row(brick, 0))
        .collect();
    let unfinished = days.last().and_then(|(_, unfinished)| unfinished.as_ref());
    all.extend(unfinished.map(|brick| row(brick, BRICK_FLAG_UNFINISHED)));
    all
}

#[test]
fn the_bricks_of_all_days_are_those_of_all_trades_at_once() {
    let _scope = test_price_store_scope();
    let trades = trades_of_days(1_500);
    let database = stored(&trades);
    for clock in ["+0530", "session"] {
        let mut reader = reader_of(&database, clock);
        for size in ["points 5", "points 2.55", "percent 0.007", "atr"] {
            let all = rows(&expected(&trades, clock, size));
            assert!(all.len() > 200, "{clock} {size}: {}", all.len());
            for (frame, limit) in [("1t", 4_096), ("5s", 97), ("10r", 700)] {
                let (bricks, pages) = reader.all_bricks((frame, size), (FROM, TO), limit);
                assert!(pages > 1 || all.len() <= limit);
                assert_eq!(bricks.len(), all.len(), "{clock} {size} {frame}");
                assert_eq!(bricks, all, "{clock} {size} {frame}");
            }
            // Requests that end after some days. A size that comes from the day
            // before also reads the 1-minute bars of a month.
            let is_points = size.starts_with("points");
            reader.limits.max_records = if is_points { 4_000 } else { 14_000 };
            let (bricks, pages) = reader.all_bricks(("1s", size), (FROM, TO), 4_096);
            assert!(pages > 2, "{size}: {pages}");
            assert_eq!(bricks, all, "{clock} {size} in parts");
            reader.limits = IntradayHistoryLimits::CONTRACT;
        }
    }
}

#[test]
fn a_page_of_one_brick_and_a_brick_as_large_as_all_moves() {
    let _scope = test_price_store_scope();
    let trades = trades_of_days(400);
    let database = stored(&trades);
    let reader = reader_of(&database, "utc");
    let all = rows(&expected(&trades, "utc", "points 10"));
    let (bricks, pages) = reader.all_bricks(("1t", "points 10"), (FROM, TO), 1);
    assert_eq!(bricks, all);
    assert!(pages >= all.len(), "{pages}");
    // No brick at all, but for the one that is not made.
    let (bricks, _) = reader.all_bricks(("1t", "points 20000"), (FROM, TO), 1);
    assert_eq!(bricks, rows(&expected(&trades, "utc", "points 20000")));
    assert_eq!(bricks.len(), 1);
}

#[test]
fn what_came_long_before_changes_no_brick() {
    let _scope = test_price_store_scope();
    let trades = trades_of_days(800);
    let later: Trades = trades
        .iter()
        .copied()
        .filter(|trade| trade.0 >= OCT_1 + 7 * DAY)
        .collect();
    let (long, short) = (stored(&trades), stored(&later));
    for size in ["points 4", "percent 0.005", "atr"] {
        let from_us = OCT_1 + 9 * DAY;
        let read = |database| {
            let reader = reader_of(database, "utc");
            reader.all_bricks(("1s", size), (from_us, TO), 4_096).0
        };
        let bricks = read(&long);
        assert!(bricks.len() > 100, "{size}: {}", bricks.len());
        assert_eq!(bricks, read(&short), "{size}");
    }
}

#[test]
fn a_brick_belongs_to_a_range_by_its_end() {
    let _scope = test_price_store_scope();
    let trades = trades_of_days(600);
    let database = stored(&trades);
    let reader = reader_of(&database, "utc");
    let chart = ("1t", "points 2");
    let all = reader.all_bricks(chart, (FROM, TO), 4_096).0;
    let range = (OCT_1 + 2 * DAY + 9 * MINUTE, OCT_1 + 7 * DAY + 300 * MINUTE);
    let inside: Vec<_> = all
        .iter()
        .copied()
        .filter(|brick| (range.0..range.1).contains(&brick.end_us))
        .collect();
    assert!(inside.len() > 100 && inside.len() < all.len());
    for limit in [40, 4_096] {
        assert_eq!(reader.all_bricks(chart, range, limit).0, inside);
    }
}

#[test]
fn a_wrong_price_makes_no_brick() {
    let _scope = test_price_store_scope();
    let database = database_of("abc", SpikeFilter::default());
    let reader = database.reader("xch", "abc");
    let page = reader.bricks(("1t", "points 0.5"), (FROM, TO), 4_096, None);
    let page = page.unwrap();
    // As the chart reads it.
    let json = serde_json::to_value(&page.metadata).unwrap();
    assert_eq!(json["renko"]["boxSize"], PRICE / 2);
    assert_eq!(json["priceScale"], PRICE);
    let candles = serde_json::to_value(reader.whole("1t").metadata).unwrap();
    assert!(candles.get("renko").is_none());
    let high = page.bars.iter().map(|bar| bar.high).max().unwrap();
    // 150 and 200 are left out. 110 stays.
    assert_eq!(high, 1_105 * PRICE / 10);
    assert_eq!(page.metadata.spike_filter.trades_left_out, Some(2));
    // What was traded at them counts, as in each other chart.
    let volume: u64 = page.bars.iter().map(|bar| bar.volume).sum();
    assert_eq!(volume, 12_500);
}

#[test]
fn a_day_without_a_move_does_not_set_the_atr_size() {
    let _scope = test_price_store_scope();
    let mut trades = trades_of_days(400);
    let (first, second) = (OCT_1 + DAY, OCT_1 + 2 * DAY);
    for trade in &mut trades {
        if (first..second).contains(&trade.0) {
            trade.1 = 5_900_000;
        }
    }
    let database = stored(&trades);
    let reader = reader_of(&database, "utc");
    let days = expected(&trades, "utc", "atr");
    assert!(days[1].0.len() < 50 && days[2].0.len() < 5_000);
    let (bricks, _) = reader.all_bricks(("1t", "atr"), (FROM, TO), 4_096);
    assert_eq!(bricks, rows(&days));
    // A symbol that begins with minutes without a move goes by those after them.
    let still = trades[400..].to_vec();
    let database = stored(&still);
    let page = reader_of(&database, "utc").bricks(("1t", "atr"), (FROM, TO), 4_096, None);
    assert!(page.unwrap().metadata.renko.unwrap().box_size > Some(5 * CENT));
}

#[test]
fn the_newest_price_waits_when_it_is_far_away() {
    let _scope = test_price_store_scope();
    let trade = |second: i64, cents: i64| (OCT_1 + second * SECOND, cents, 1);
    let calm = [trade(1, 10_000), trade(2, 10_100), trade(3, 10_120)];
    let read = |more: &[(i64, i64, u64)]| {
        let database = stored(&[&calm[..], more].concat());
        let mut reader = reader_of(&database, "utc");
        reader.filter = SpikeFilter::default();
        let page = reader.bricks(("1t", "points 1"), (FROM, TO), 100, None);
        let bars = page.unwrap().bars;
        (bars.len() - 1, bars.last().unwrap().close / CENT)
    };
    assert_eq!(read(&[]), (1, 10_120));
    // 3% away, and nothing came after it.
    assert_eq!(read(&[trade(4, 10_430)]), (1, 10_120));
    // It was wrong.
    assert_eq!(read(&[trade(4, 10_430), trade(5, 10_130)]), (1, 10_130));
    // It was right.
    let stays: Vec<_> = (4..10).map(|second| trade(second, 10_430)).collect();
    assert_eq!(read(&stays), (4, 10_430));
}

#[test]
fn what_cannot_be_read_says_why() {
    let _scope = test_price_store_scope();
    let trades = trades_of_days(300);
    let database = stored(&trades);
    let mut reader = reader_of(&database, "utc");
    let whole = (FROM, TO);
    for frame in ["1m", "2h"] {
        assert_refused(
            reader.bricks((frame, "points 25"), whole, 10, None),
            "Renko from every price needs a time frame in ticks, seconds or ranges",
        );
    }
    for size in ["points 0", "points", "percent -1", "percent 0.00001"] {
        assert!(
            reader.bricks(("1t", size), whole, 10, None).is_err(),
            "{size}"
        );
    }
    // A continuation belongs to one size.
    let page = reader.bricks(("1t", "points 25"), whole, 10, None).unwrap();
    let next = page.metadata.history_page.next_before.unwrap();
    for size in ["points 26", "percent 25", "atr"] {
        assert_refused(
            reader.bricks(("1t", size), whole, 10, Some(&next)),
            WRONG_CONTINUATION,
        );
    }
    assert_refused(
        reader.page("1t", FROM, TO, 10, Some(&next)),
        WRONG_CONTINUATION,
    );
    assert!(reader
        .bricks(("1t", "points 25.0"), whole, 10, Some(&next))
        .is_ok());
    // A day with too many trades.
    reader.limits.max_records = 200;
    assert_refused(
        reader.bricks(("1t", "points 25"), whole, 10, None),
        "RNK on XR has too many trades in one day for Renko from every price",
    );
    // Smaller than any move: more bricks than a chart can show.
    let far = stored(&vec![(OCT_1, 100, 1), (OCT_1 + 1, 9_000_000, 1)]);
    assert_refused(
        reader_of(&far, "utc").bricks(("1t", "points 0.05"), whole, 10, None),
        "Renko would create too many bricks",
    );
    // An ATR needs some minutes on the first day.
    let short = stored(&vec![(OCT_1, 100, 1), (OCT_1 + MINUTE, 110, 1)]);
    assert_refused(
        reader_of(&short, "utc").bricks(("1t", "atr"), whole, 10, None),
        "ATR Renko needs the day before",
    );
}

#[test]
fn a_symbol_without_trades_has_no_bricks_and_a_read_changes_nothing() {
    let _scope = test_price_store_scope();
    let empty = test_database();
    let page = reader_of(&empty, "utc").bricks(("1t", "atr"), (FROM, TO), 10, None);
    let page = page.unwrap();
    assert!(page.bars.is_empty());
    assert_eq!(page.metadata.renko.unwrap().box_size, None);

    let database = stored(&trades_of_days(300));
    let before = (tree(database.root()), tables(&database.connection));
    let reader = reader_of(&database, "+0530");
    reader.all_bricks(("1s", "atr"), (FROM, TO), 100);
    assert_eq!(
        before,
        (tree(database.root()), tables(&database.connection))
    );
}
