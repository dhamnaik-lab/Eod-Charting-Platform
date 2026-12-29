// Tests of the rule of Renko bricks. All prices are made up.
//
// `plain_bricks` makes the bricks in another way than the app: it keeps the two
// edges of the last brick and adds one brick at a time. The tests of the stored
// history and of the live charts use it too.

use super::*;

/// The bricks of one trading day, oldest first, and the one that is not made.
pub(crate) type PlainDay = (Vec<Brick>, Option<Brick>);

/// `days` are the trades of each day as `(time, price, size)`, with the size of
/// its bricks.
pub(crate) fn plain_bricks(days: &[(Vec<(i64, i64, u64)>, i64)]) -> Vec<PlainDay> {
    let mut edges: Option<(i64, i64)> = None;
    // Up, down, or no brick yet.
    let mut is_up: Option<bool> = None;
    let mut last_size = 0;
    let nearest = |price: i64, size: i64| {
        let below = price.div_euclid(size) * size;
        if (price - below) * 2 >= size {
            below + size
        } else {
            below
        }
    };
    let mut all = Vec::new();
    for (trades, size) in days {
        let size = *size;
        if let (Some((low, high)), true) = (edges, last_size != size) {
            let close = if is_up == Some(false) { low } else { high };
            let close = nearest(close, size);
            edges = Some(match is_up {
                None => (close, close),
                Some(true) => (close - size, close),
                Some(false) => (close, close + size),
            });
        }
        last_size = size;
        let mut bricks: Vec<Brick> = Vec::new();
        let (mut start_us, mut volume, mut count) = (0, 0, 0);
        let mut prices: Vec<i64> = Vec::new();
        for &(time_us, price, traded) in trades {
            let (mut low, mut high) = edges.unwrap_or_else(|| {
                let first = nearest(price, size);
                (first, first)
            });
            if count == 0 && prices.is_empty() {
                start_us = time_us;
            }
            volume += traded;
            count += 1;
            prices.push(price);
            let mut made: Vec<(i64, i64)> = Vec::new();
            while price >= high + size {
                made.push((high, high + size));
                (low, high) = (high, high + size);
                is_up = Some(true);
            }
            while price <= low - size {
                made.push((low, low - size));
                (low, high) = (low - size, low);
                is_up = Some(false);
            }
            edges = Some((low, high));
            let several = made.len() as u64;
            for (index, (open, close)) in made.iter().copied().enumerate() {
                let is_first = index == 0;
                let behind = |least: bool| {
                    let edge = prices.iter().copied();
                    if least { edge.min() } else { edge.max() }.filter(|_| is_first)
                };
                let is_rise = close > open;
                bricks.push(Brick {
                    number: bricks.len() as u64,
                    start_us: if is_first { start_us } else { time_us },
                    end_us: time_us,
                    open,
                    high: if is_rise {
                        close
                    } else {
                        behind(false).unwrap_or(open).max(open)
                    },
                    low: if is_rise {
                        behind(true).unwrap_or(open).min(open)
                    } else {
                        close
                    },
                    close,
                    volume: volume / several + if is_first { volume % several } else { 0 },
                    trades: if is_first { count } else { 0 },
                    flags: 0,
                    left_out: 0,
                });
            }
            if !made.is_empty() {
                (start_us, volume, count, prices) = (time_us, 0, 0, vec![price]);
            }
        }
        let unfinished = trades.last().and_then(|&(end_us, close, _)| {
            let (low, high) = edges?;
            let open = if is_up == Some(false) { low } else { high };
            let all = || prices.iter().copied().chain([open, close]);
            Some(Brick {
                number: bricks.len() as u64,
                start_us,
                end_us,
                open,
                high: all().max()?,
                low: all().min()?,
                close,
                volume,
                trades: count,
                flags: 0,
                left_out: 0,
            })
        });
        all.push((bricks, unfinished));
    }
    all
}

/// A walk of prices that also jumps, as `(time, price, size)`.
pub(crate) fn walk(seed: u64, count: usize, start: i64, most: i64) -> Vec<(i64, i64, u64)> {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut random = move |below: i64| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state % below as u64) as i64
    };
    let mut price = start;
    (0..count as i64)
        .map(|index| {
            let far = if random(40) == 0 { 12 } else { 1 };
            price = (price + (random(2 * most + 1) - most) * far).max(1);
            (index * 1_000, price, random(9) as u64 + 1)
        })
        .collect()
}

fn made_by(maker: &mut BrickMaker, trades: &[(i64, i64, u64)]) -> Vec<Brick> {
    let mut bricks = Vec::new();
    for &(time_us, price, volume) in trades {
        let piece = Piece {
            time_us,
            prices: &[price],
            volume,
            trades: 1,
            flags: 0,
            left_out: false,
        };
        let expected = maker.made_after(price);
        maker.take(piece, &mut |brick| bricks.push(brick));
        assert_eq!(maker.made, expected);
    }
    bricks
}

#[test]
fn bricks_are_those_of_the_plain_rule() {
    let mut all_bricks = 0;
    for seed in 1..200 {
        let size = 7 + seed as i64 % 50;
        let trades = walk(seed, 2_000, 10_000, 4);
        let expected = plain_bricks(&[(trades.clone(), size)]).remove(0);
        let mut maker = BrickMaker::new(size, None);
        let bricks = made_by(&mut maker, &trades);
        assert_eq!(bricks, expected.0, "seed {seed}");
        assert_eq!(maker.unfinished(), expected.1, "seed {seed}");
        all_bricks += bricks.len();
        assert!(bricks.iter().all(|brick| brick.open % size == 0));
        // No volume is lost.
        let volume: u64 = bricks.iter().map(|brick| brick.volume).sum();
        let all: u64 = trades.iter().map(|(.., volume)| volume).sum();
        assert_eq!(volume + maker.unfinished().unwrap().volume, all);
    }
    assert!(all_bricks > 9_000, "{all_bricks}");
}

#[test]
fn a_brick_needs_one_size_and_a_turn_needs_two() {
    let mut maker = BrickMaker::new(10, None);
    // Stands at 100. 109 is not enough, 110 is.
    let trades: Vec<_> = [102, 109, 98, 110, 125, 101, 100, 90, 111, 109]
        .iter()
        .zip(1..)
        .map(|(&price, time_us)| (time_us, price, 1))
        .collect();
    let bricks = made_by(&mut maker, &trades);
    let shape = |brick: &Brick| (brick.end_us, brick.open, brick.high, brick.low, brick.close);
    let shapes: Vec<_> = bricks.iter().map(shape).collect();
    assert_eq!(
        shapes,
        [
            (4, 100, 110, 98, 110),
            (5, 110, 120, 110, 120),
            // 101 is not yet two sizes below 120. 100 is, and is one brick.
            (7, 110, 125, 100, 100),
            (8, 100, 100, 90, 90),
            (9, 100, 110, 90, 110),
        ]
    );
    let unfinished = maker.unfinished().unwrap();
    assert_eq!(shape(&unfinished), (10, 110, 111, 109, 109));
    assert_eq!(unfinished.number, 5);
}

#[test]
fn a_price_that_is_left_out_makes_no_brick_and_its_size_counts() {
    let mut maker = BrickMaker::new(10, None);
    let mut bricks = Vec::new();
    for (time_us, price, left_out) in [(1, 100, false), (2, 500, true), (3, 110, false)] {
        let prices = [price];
        let piece = Piece {
            time_us,
            prices: if left_out { &[] } else { &prices },
            volume: 5,
            trades: 1,
            flags: u32::from(left_out),
            left_out,
        };
        maker.take(piece, &mut |brick| bricks.push(brick));
    }
    assert_eq!(bricks.len(), 1);
    let brick = bricks[0];
    assert_eq!((brick.high, brick.volume, brick.trades), (110, 15, 3));
    assert_eq!((brick.flags, brick.left_out), (1, 1));
}

/// The bricks of a day do not need the days before it, but for the few places
/// where they can stand. Those must hold the true one.
#[test]
fn the_true_place_is_among_all_places_after_a_price() {
    for seed in 1..400 {
        let size = 5 + seed as i64 % 60;
        let mut state = None;
        for (_, price, _) in walk(seed, 300, 5_000, 6) {
            let before = state.unwrap_or_else(|| BrickState::first(price, size));
            let after = before.after([price], size);
            let all = BrickState::all_after(price, size);
            assert!(all.contains(&after), "{after:?} after {price} by {size}");
            assert!(all.len() <= 9);
            // Each one stays where it is when the price comes once more.
            assert!(all.iter().all(|one| one.after([price], size) == *one));
            state = Some(after);
        }
    }
}

#[test]
fn a_new_size_goes_on_at_the_nearest_multiple() {
    let state = BrickState {
        level: 7,
        direction: Direction::Down,
    };
    // 70 by 10 is 72 by 24, and 60 by 30 is 60 by 20.
    assert_eq!(state.with_size(10, 24).level, 3);
    assert_eq!(state.with_size(10, 24).direction, Direction::Down);
    assert_eq!(state.with_size(10, 10), state);
    let place = |price, size| BrickState::first(price, size).level * size;
    assert_eq!(
        (place(104, 10), place(105, 10), place(-105, 10)),
        (100, 110, -100)
    );
}

fn input(size: RenkoSizeMode, value: &str) -> RenkoInput {
    RenkoInput {
        size,
        value: Some(value.to_string()),
    }
}

#[test]
fn a_size_is_read_exactly() {
    let parse = |size, value| BrickSize::parse(&input(size, value));
    let points = |value| parse(RenkoSizeMode::Points, value);
    assert_eq!(points("25"), Ok(BrickSize::Points(250_000)));
    assert_eq!(points("0.05"), Ok(BrickSize::Points(500)));
    assert_eq!(points("0.01"), Ok(BrickSize::Points(500)));
    assert_eq!(
        parse(RenkoSizeMode::Percent, "0.1"),
        Ok(BrickSize::Percent(1_000))
    );
    assert_eq!(parse(RenkoSizeMode::Atr, ""), Ok(BrickSize::Atr));
    for wrong in ["", "0", "-5", "1.00001", "1e3", "NaN", "ten"] {
        assert!(points(wrong).is_err(), "{wrong}");
        assert!(parse(RenkoSizeMode::Percent, wrong).is_err(), "{wrong}");
    }
    let json = r#"{"size":"percent","value":"0.25"}"#;
    let from_json: RenkoInput = serde_json::from_str(json).unwrap();
    assert_eq!(from_json, input(RenkoSizeMode::Percent, "0.25"));
    assert!(serde_json::from_str::<RenkoInput>(r#"{"size":"atr","period":14}"#).is_err());
}

#[test]
fn a_size_that_is_worked_out_has_four_digits() {
    // Three bars of a day at two decimals. The first range has no gap in it.
    let bars = [
        (5_900_000, 5_898_000, 5_899_000),
        (5_903_000, 5_902_000, 5_902_500),
        (5_902_600, 5_900_000, 5_901_234),
    ];
    let day = DayBefore::of(bars, 100).unwrap();
    // 20 + 40 + 26 over three.
    assert_eq!((day.ranges, day.bars, day.close), (8_600, 3, 5_901_234));
    assert_eq!(BrickSize::Atr.of_day(Some(&day)), Some(286_700));
    // 0.1% of 59012.34.
    let percent = BrickSize::Percent(1_000);
    assert_eq!(percent.of_day(Some(&day)), Some(590_100));
    assert_eq!(BrickSize::Points(7).of_day(None), Some(7));
    assert_eq!(
        (percent.of_day(None), BrickSize::Atr.of_day(None)),
        (None, None)
    );
    // A day without a move still has a size.
    let still = DayBefore::of([(100, 100, 100)], 100).unwrap();
    assert_eq!(BrickSize::Atr.of_day(Some(&still)), Some(LEAST_SIZE));
    assert_eq!(DayBefore::of([], 100), None);
    let shortened = [9_999, 10_004, 10_005, 99_995, 123_456_789].map(short);
    assert_eq!(shortened, [9_999, 10_000, 10_010, 100_000, 123_500_000]);
}

#[test]
fn units_hold_each_price_and_each_size() {
    for (stored, price_scale, times) in [
        (1, 10_000, 10_000),
        (100, 10_000, 100),
        (10_000, 10_000, 1),
        (1_000, 10_000, 10),
        (100_000_000, 100_000_000, 1),
        (100_000, 100_000, 1),
        (4, 10_000, 2_500),
        (32, 20_000, 625),
    ] {
        let units = BrickUnits::new(stored).unwrap();
        assert_eq!(
            (units.price_scale, units.times),
            (price_scale, times),
            "{stored}"
        );
        assert_eq!(units.price(i64::from(stored)), i64::from(price_scale));
        // 0.05 in points.
        assert_eq!(units.size(500), Ok(i64::from(price_scale) / 20));
    }
    assert!(BrickUnits::new(100).unwrap().size(u64::MAX).is_err());
    assert!(BrickUnits::new(100_000_000)
        .unwrap()
        .size(i64::MAX as u64)
        .is_err());
}
