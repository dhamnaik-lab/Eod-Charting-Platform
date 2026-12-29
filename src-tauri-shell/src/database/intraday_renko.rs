// Renko bricks from every price.
//
// Plan: docs/plans/2026-12-28_IST_LIVE_PRICES_HOURS_STORAGE_CHARTS_PLAN.md, section 6.
//
// The rule:
//
// - Bricks sit at multiples of their size. One more brick in the same direction
//   needs a move of one size, and a turn needs a move of two. A turn is one
//   brick, beside the last one.
// - Each price counts, in the order of time. A brick is there as soon as the
//   price has reached it, and no later price takes it away.
// - The size stays the same for a whole trading day. Points: as typed. Percent:
//   of the last price of the day before. ATR: the average range of the 1-minute
//   bars of the whole day before. The last bars of a day would not do: nothing
//   moves in a closing auction, and then the price jumps.
// - The bricks go on from one day to the next. A day with another size begins at
//   the multiple of its own size that is nearest to the last brick.
// - A price that the spike filter leaves out makes no brick. Its size counts.
// - A brick has the highest and the lowest price since the brick before it, so
//   its wicks are real prices.
//
// Prices are whole numbers in `BrickUnits`, fine enough for each size. Nothing
// here reads a file, and no market is named here.

use serde::Deserialize;

use super::intraday_tick_csv::parse_decimal;

/// A box size and a percentage have as many decimals as in Chart Settings.
const VALUE_DECIMALS: u32 = 4;
const VALUE_SCALE: u64 = 10_000;
/// The smallest box size of the app: 0.05.
const LEAST_SIZE: u64 = 500;
/// A size that is worked out gets so many digits: 24.8732 is 24.87.
const SIZE_DIGITS: u64 = 10_000;
/// More bricks in one day than a chart can show.
pub const MAX_BRICKS_OF_A_DAY: usize = 250_000;
pub const TOO_MANY_BRICKS: &str =
    "Renko would create too many bricks for the loaded history. Increase the brick size or reduce the date range.";

/// What a chart asks for, beside its time frame.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RenkoInput {
    pub size: RenkoSizeMode,
    /// The points or the percentage as text, with at most four decimals. Not
    /// used for the ATR.
    #[serde(default)]
    pub value: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RenkoSizeMode {
    Points,
    Percent,
    Atr,
}

/// How the size of each day is found. Numbers are in units of 0.0001.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BrickSize {
    Points(u64),
    Percent(u64),
    Atr,
}

impl BrickSize {
    pub fn parse(input: &RenkoInput) -> Result<BrickSize, String> {
        let value = |label: &str| {
            let text = input.value.as_deref().unwrap_or_default().trim();
            let (negative, units) = parse_decimal(label, text, VALUE_DECIMALS)?;
            if negative || units == 0 {
                return Err(format!("The {label} {text:?} must be above zero."));
            }
            Ok(units)
        };
        Ok(match input.size {
            RenkoSizeMode::Points => BrickSize::Points(value("box size")?.max(LEAST_SIZE)),
            RenkoSizeMode::Percent => BrickSize::Percent(value("percentage of the box size")?),
            RenkoSizeMode::Atr => BrickSize::Atr,
        })
    }

    /// One text for one way of finding the size.
    pub fn to_text(self) -> String {
        match self {
            BrickSize::Points(units) => format!("points{units}"),
            BrickSize::Percent(units) => format!("percent{units}"),
            BrickSize::Atr => "atr".to_string(),
        }
    }

    /// The size of a day in units of 0.0001. `before` is what the day before
    /// says, and only points do without it.
    pub fn of_day(self, before: Option<&DayBefore>) -> Option<u64> {
        let (percent, before) = match (self, before) {
            (BrickSize::Points(units), _) => return Some(units),
            (_, None) => return None,
            (BrickSize::Percent(percent), Some(before)) => (Some(percent), before),
            (BrickSize::Atr, Some(before)) => (None, before),
        };
        let scale = u128::from(before.price_scale);
        let (top, bottom) = match percent {
            Some(percent) => (
                u128::try_from(before.close).ok()? * u128::from(percent),
                scale * 100,
            ),
            None => (
                u128::try_from(before.ranges).ok()? * u128::from(VALUE_SCALE),
                scale * u128::from(before.bars),
            ),
        };
        if bottom == 0 {
            return None;
        }
        let units = u64::try_from((top + bottom / 2) / bottom).ok()?;
        Some(short(units).max(LEAST_SIZE))
    }
}

/// Four digits, and zeros after them.
fn short(units: u64) -> u64 {
    let mut step = 1;
    while units / step >= SIZE_DIGITS {
        step *= 10;
    }
    (units + step / 2) / step * step
}

/// What a trading day says about the bricks of the next one.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct DayBefore {
    pub close: i64,
    /// The ranges of its 1-minute bars together, and how many bars there are.
    pub ranges: i64,
    pub bars: u32,
    pub price_scale: u32,
}

impl DayBefore {
    /// From the bars of a day in time order, as high, low and close. The range
    /// of a bar goes from the close before it, but for the first one: the gap
    /// between two days is no range of the day.
    pub fn of(bars: impl IntoIterator<Item = (i64, i64, i64)>, price_scale: u32) -> Option<Self> {
        let mut day: Option<Self> = None;
        for (high, low, close) in bars {
            let (ranges, count) = day.map_or((0, 0), |day| (day.ranges, day.bars));
            let (top, bottom) =
                day.map_or((high, low), |day| (high.max(day.close), low.min(day.close)));
            day = Some(Self {
                close,
                ranges: ranges.saturating_add(top.saturating_sub(bottom)),
                bars: count + 1,
                price_scale,
            });
        }
        day
    }
}

/// The whole numbers that bricks are worked out in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BrickUnits {
    /// A price in these units divided by this is the price.
    pub price_scale: u32,
    /// A stored price times this is the price in these units.
    times: i64,
}

impl BrickUnits {
    /// Fine enough for a stored price and for a box size.
    pub fn new(stored_scale: u32) -> Result<BrickUnits, String> {
        let scale = u64::from(stored_scale.max(1));
        let (mut one, mut other) = (VALUE_SCALE, scale);
        while other > 0 {
            (one, other) = (other, one % other);
        }
        let times = VALUE_SCALE / one;
        let price_scale = u32::try_from(scale * times)
            .map_err(|_| "The prices have too many decimals for Renko.".to_string())?;
        Ok(BrickUnits {
            price_scale,
            times: times as i64,
        })
    }

    pub fn price(self, stored: i64) -> i64 {
        stored.saturating_mul(self.times)
    }

    pub fn size(self, units: u64) -> Result<i64, String> {
        i64::try_from(units)
            .ok()
            .and_then(|units| units.checked_mul(i64::from(self.price_scale) / VALUE_SCALE as i64))
            .filter(|size| *size > 0)
            .ok_or_else(|| "The box size is too large.".to_string())
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Direction {
    /// No brick was made yet.
    None,
    Up,
    Down,
}

/// Where the bricks stand: the last brick closed at `level` sizes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BrickState {
    pub level: i64,
    pub direction: Direction,
}

/// Bricks that one price made: how many, up or down, to the level where the
/// last one closes.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Made {
    count: i64,
    step: i64,
    level: i64,
}

fn nearest_multiple(price: i64, size: i64) -> i64 {
    let twice = i128::from(price) * 2 + i128::from(size);
    twice.div_euclid(i128::from(size) * 2) as i64
}

impl BrickState {
    /// The first price of all.
    pub fn first(price: i64, size: i64) -> BrickState {
        BrickState {
            level: nearest_multiple(price, size),
            direction: Direction::None,
        }
    }

    /// The same place with another size.
    pub fn with_size(self, old: i64, new: i64) -> BrickState {
        if old == new {
            return self;
        }
        BrickState {
            level: nearest_multiple(self.level.saturating_mul(old), new),
            direction: self.direction,
        }
    }

    fn take(&mut self, price: i64, size: i64) -> Made {
        let away = price.saturating_sub(self.level.saturating_mul(size));
        // Nearly every price, without a division.
        if away < size && -away < size {
            return Made {
                count: 0,
                step: 0,
                level: self.level,
            };
        }
        // A turn needs two sizes, and is one brick.
        let turns = match self.direction {
            Direction::Up => away < 0,
            Direction::Down => away > 0,
            Direction::None => false,
        };
        let sizes = away / size;
        if turns && sizes.abs() < 2 {
            return Made {
                count: 0,
                step: 0,
                level: self.level,
            };
        }
        self.level += sizes;
        self.direction = if sizes > 0 {
            Direction::Up
        } else {
            Direction::Down
        };
        Made {
            count: sizes.abs() - i64::from(turns),
            step: sizes.signum(),
            level: self.level,
        }
    }

    /// Where the bricks stand after these prices.
    pub fn after(mut self, prices: impl IntoIterator<Item = i64>, size: i64) -> BrickState {
        for price in prices {
            self.take(price, size);
        }
        self
    }

    /// Every place where bricks can stand right after a price. So the bricks of
    /// a day do not need all days before it: the prices of a day before it lead
    /// all these places to one, as soon as they have moved enough.
    pub fn all_after(price: i64, size: i64) -> Vec<BrickState> {
        let below = price.div_euclid(size);
        let mut states = Vec::new();
        for level in below - 1..=below + 2 {
            let away = price - level * size;
            for (direction, least, most) in [
                (Direction::None, -size, size),
                (Direction::Up, -2 * size, size),
                (Direction::Down, -size, 2 * size),
            ] {
                if away > least && away < most {
                    states.push(BrickState { level, direction });
                }
            }
        }
        states
    }
}

/// What a brick is made of since the one before it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct Growing {
    start_us: Option<i64>,
    last_us: i64,
    high_low: Option<(i64, i64)>,
    volume: u64,
    trades: u32,
    flags: u32,
    left_out: u64,
}

/// One brick. Prices are in `BrickUnits`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Brick {
    /// Its place among the bricks of its trading day, from 0.
    pub number: u64,
    /// When the brick before it was made, or the first price of the day.
    pub start_us: i64,
    /// When the price reached it. For the brick that is not made yet: the last
    /// price.
    pub end_us: i64,
    pub open: i64,
    pub high: i64,
    pub low: i64,
    pub close: i64,
    pub volume: u64,
    pub trades: u32,
    pub flags: u32,
    /// Trades that the spike filter left out of it.
    pub left_out: u64,
}

/// What comes in: one trade, or a bar of a second as its prices in the most
/// likely order.
#[derive(Clone, Copy, Debug)]
pub struct Piece<'a> {
    pub time_us: i64,
    /// Empty for a trade that the spike filter leaves out.
    pub prices: &'a [i64],
    pub volume: u64,
    pub trades: u32,
    pub flags: u32,
    pub left_out: bool,
}

/// Makes the bricks of one trading day, one price after another.
#[derive(Clone, Debug)]
pub struct BrickMaker {
    size: i64,
    /// `None` until the first price, when nothing is known of the days before.
    state: Option<BrickState>,
    growing: Growing,
    price: Option<i64>,
    made: u64,
}

impl BrickMaker {
    pub fn new(size: i64, state: Option<BrickState>) -> BrickMaker {
        BrickMaker {
            size,
            state,
            growing: Growing::default(),
            price: None,
            made: 0,
        }
    }

    pub fn take(&mut self, piece: Piece<'_>, made: &mut impl FnMut(Brick)) {
        let growing = &mut self.growing;
        growing.start_us.get_or_insert(piece.time_us);
        growing.last_us = piece.time_us;
        growing.volume = growing.volume.saturating_add(piece.volume);
        growing.trades = growing.trades.saturating_add(piece.trades);
        growing.flags |= piece.flags;
        growing.left_out += u64::from(piece.left_out);
        for &price in piece.prices {
            self.take_price(piece.time_us, price, made);
        }
    }

    fn take_price(&mut self, time_us: i64, price: i64, made: &mut impl FnMut(Brick)) {
        self.price = Some(price);
        let size = self.size;
        let growing = &mut self.growing;
        let (high, low) = growing.high_low.map_or((price, price), |(high, low)| {
            (high.max(price), low.min(price))
        });
        growing.high_low = Some((high, low));
        let bricks = self
            .state
            .get_or_insert_with(|| BrickState::first(price, size))
            .take(price, size);
        if bricks.count == 0 {
            return;
        }
        let whole = std::mem::replace(
            &mut self.growing,
            Growing {
                start_us: Some(time_us),
                last_us: time_us,
                high_low: Some((price, price)),
                ..Growing::default()
            },
        );
        // A price that makes several bricks shares its volume among them.
        let share = whole.volume / bricks.count as u64;
        for index in 0..bricks.count {
            let is_first = index == 0;
            let close = (bricks.level - (bricks.count - 1 - index) * bricks.step) * size;
            let open = close - bricks.step * size;
            let (mut high, mut low) = (open.max(close), open.min(close));
            // What came before it is behind its open. What came after is not its own.
            if is_first && bricks.step > 0 {
                low = low.min(whole.high_low.map_or(low, |(_, low)| low));
            } else if is_first {
                high = high.max(whole.high_low.map_or(high, |(high, _)| high));
            }
            made(Brick {
                number: self.made,
                start_us: if is_first {
                    whole.start_us.unwrap_or(time_us)
                } else {
                    time_us
                },
                end_us: time_us,
                open,
                high,
                low,
                close,
                volume: if is_first {
                    whole.volume - share * (bricks.count as u64 - 1)
                } else {
                    share
                },
                trades: if is_first { whole.trades } else { 0 },
                flags: whole.flags,
                left_out: if is_first { whole.left_out } else { 0 },
            });
            self.made += 1;
        }
    }

    /// How many bricks the day would have after this price.
    pub fn made_after(&self, price: i64) -> u64 {
        let more = self
            .state
            .map_or(0, |mut state| state.take(price, self.size).count as u64);
        self.made.saturating_add(more)
    }

    pub fn size(&self) -> i64 {
        self.size
    }

    /// The brick that is not made yet, from the last one to the last price.
    pub fn unfinished(&self) -> Option<Brick> {
        let (state, close) = (self.state?, self.price?);
        let open = state.level * self.size;
        let (high, low) = self.growing.high_low.unwrap_or((close, close));
        Some(Brick {
            number: self.made,
            start_us: self.growing.start_us?,
            end_us: self.growing.last_us,
            open,
            high: high.max(open).max(close),
            low: low.min(open).min(close),
            close,
            volume: self.growing.volume,
            trades: self.growing.trades,
            flags: self.growing.flags,
            left_out: self.growing.left_out,
        })
    }
}

#[cfg(test)]
#[path = "intraday_renko_tests.rs"]
pub(crate) mod tests;
