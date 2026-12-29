// Renko bricks from every price: which days and which files.
//
// The rule of the bricks is in `intraday_renko.rs`. Here:
//
// - The bricks of a trading day are worked out from all its prices: the trades,
//   and on a time frame in seconds also the 1-second bars that a broker gave of
//   the past (`intraday_history_seconds.rs`). Inside such a bar the price is
//   taken to have gone from the open first to the extreme on the other side
//   from the close.
// - The time frame of the chart changes nothing else.
// - Where the bricks stand when the day begins comes from the days before it.
//   All places where they can stand are followed through the day before, and
//   nearly always end in one. If not, one more day before it is looked at. So
//   the bricks of a day are the same wherever a chart starts to load.
// - The size of a day comes from the 1-minute bars of the day before.
// - Pages go backward, newest first, as those of tick bars. The brick that is
//   not made yet is on the first page, behind all others.

use std::collections::BTreeMap;
use std::rc::Rc;

use super::super::intraday_renko::{
    Brick, BrickMaker, BrickState, DayBefore, Piece as BrickPiece, MAX_BRICKS_OF_A_DAY,
    TOO_MANY_BRICKS,
};
use super::super::intraday_time::{is_visible, IntradaySettings};
use super::{
    trading_day, BarSource, BrickSize, BrickUnits, DailyBarClock, IntradayHistoryBar,
    IntradayHistoryStop, OpenBar, PageBuilder, Position, Request, SecondPiece, SpikeGate, Store,
    TickDay, TickRecord, TradingDay, BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_SPIKE_FILTERED,
    BRICK_FLAG_UNFINISHED, MAX_INTRADAY_PAGE_BARS,
};

/// How many days with prices are looked at for the place where a day begins.
/// Only bricks as large as the moves of weeks need more, and then they begin at
/// the first price of the oldest one of these days.
const MOST_DAYS_BEFORE: usize = 10;
/// How many days without a 1-minute bar, or for an ATR without a move, can lie
/// between two trading days.
const MOST_DAYS_WITHOUT_BARS: usize = 31;
/// The first day of a symbol has no day before it. Its ATR size comes from so
/// many of its own first 1-minute bars.
const FIRST_BARS: usize = 14;
const NO_SIZE_YET: &str =
    "ATR Renko needs the day before, or the first 14 minutes of the first day.";

/// The bricks of the newest day, ready for the next price.
#[derive(Debug)]
pub struct BricksGoOn {
    maker: BrickMaker,
    units: BrickUnits,
    day_end_us: i64,
    /// A price that may be wrong waits here for the next ones.
    gate: SpikeGate,
    settings: IntradaySettings,
}

pub(super) struct BricksRead {
    pub stopped_by: IntradayHistoryStop,
    pub resume: Position,
    pub go_on: Option<BricksGoOn>,
}

fn flags_of(brick: &Brick, is_unfinished: bool) -> u32 {
    if is_unfinished {
        brick.flags | BRICK_FLAG_UNFINISHED
    } else {
        brick.flags
    }
}

impl BricksGoOn {
    pub fn size(&self) -> i64 {
        self.maker.size()
    }

    /// Adds the next trade to the newest bricks of a chart. False when the
    /// chart has to be read again: for a trade of another day, whose bricks can
    /// have another size, or for more bricks than a page has.
    pub fn add(
        &mut self,
        tick: &TickRecord,
        bricks: &mut Vec<IntradayHistoryBar>,
    ) -> Result<bool, String> {
        let mut certain = Vec::new();
        self.gate
            .push(*tick, &mut |tick, left_out| certain.push((tick, left_out)));
        for (tick, left_out) in &certain {
            if is_visible(&self.settings, tick.time_us)? && !self.take(tick, *left_out, bricks) {
                return Ok(false);
            }
        }
        Ok(bricks.len() <= MAX_INTRADAY_PAGE_BARS)
    }

    fn take(
        &mut self,
        tick: &TickRecord,
        left_out: bool,
        bricks: &mut Vec<IntradayHistoryBar>,
    ) -> bool {
        let price = self.units.price(tick.price);
        if tick.time_us >= self.day_end_us
            || self.maker.made_after(price) > MAX_BRICKS_OF_A_DAY as u64
        {
            return false;
        }
        let is_unfinished =
            |brick: &mut IntradayHistoryBar| brick.flags & BRICK_FLAG_UNFINISHED != 0;
        bricks.pop_if(is_unfinished);
        let bar_of = |brick: Brick, is_unfinished: bool| IntradayHistoryBar {
            start_us: brick.start_us,
            end_us: brick.end_us,
            open: brick.open,
            high: brick.high,
            low: brick.low,
            close: brick.close,
            volume: brick.volume,
            open_interest: brick.number,
            trade_count: brick.trades,
            flags: flags_of(&brick, is_unfinished),
        };
        let prices: &[i64] = if left_out { &[] } else { &[price] };
        let piece = BrickPiece {
            time_us: tick.time_us,
            prices,
            volume: tick.size,
            trades: 1,
            flags: flags_of_trade(left_out),
            left_out,
        };
        self.maker
            .take(piece, &mut |brick| bricks.push(bar_of(brick, false)));
        bricks.extend(self.maker.unfinished().map(|brick| bar_of(brick, true)));
        true
    }
}

fn flags_of_trade(left_out: bool) -> u32 {
    if left_out {
        BAR_FLAG_BUILT_FROM_TICKS | BAR_FLAG_SPIKE_FILTERED
    } else {
        BAR_FLAG_BUILT_FROM_TICKS
    }
}

/// Hands a piece on with its prices in brick units.
fn with_prices<T>(
    piece: &SecondPiece,
    units: BrickUnits,
    take: impl FnOnce(BrickPiece<'_>) -> T,
) -> T {
    match piece {
        SecondPiece::Tick(tick) => {
            let price = [units.price(tick.price)];
            take(BrickPiece {
                time_us: tick.time_us,
                prices: if tick.left_out { &[] } else { &price },
                volume: tick.size,
                trades: 1,
                flags: flags_of_trade(tick.left_out),
                left_out: tick.left_out,
            })
        }
        SecondPiece::Past(bar) => {
            let (first, second) = if bar.close >= bar.open {
                (bar.low, bar.high)
            } else {
                (bar.high, bar.low)
            };
            take(BrickPiece {
                time_us: bar.start_us,
                prices: &[bar.open, first, second, bar.close].map(|price| units.price(price)),
                volume: bar.volume,
                trades: bar.trade_count,
                flags: bar.flags,
                left_out: false,
            })
        }
    }
}

/// The prices of one trading day.
struct Day {
    day: TradingDay,
    units: BrickUnits,
    /// `None` on the first day of a symbol, while its ATR is not known yet.
    size: Option<i64>,
    pieces: Vec<SecondPiece>,
}

impl Day {
    fn prices(&self) -> Vec<i64> {
        let mut prices = Vec::with_capacity(self.pieces.len());
        for piece in &self.pieces {
            with_prices(piece, self.units, |piece| {
                prices.extend_from_slice(piece.prices);
            });
        }
        prices
    }
}

/// Where the bricks stand at the end of a day, for each place where they can
/// stand after its first price.
struct Followed {
    start_us: i64,
    size: i64,
    first_price: i64,
    ends: Vec<(BrickState, BrickState)>,
}

impl Followed {
    fn end_from(&self, state: BrickState) -> BrickState {
        let state = state.after([self.first_price], self.size);
        let known = self.ends.iter().find(|(start, _)| *start == state);
        known.map_or(state, |(_, end)| *end)
    }

    fn only_end(&self) -> Option<BrickState> {
        let (_, end) = self.ends.first()?;
        self.ends.iter().all(|(_, one)| one == end).then_some(*end)
    }
}

struct Days<'s, 'a> {
    store: &'s mut Store<'a>,
    clock: &'s DailyBarClock,
    size: BrickSize,
    /// The day before the one that is shown, which is the next one to be shown.
    next: Option<Rc<Day>>,
    /// By the time that they are before.
    followed: BTreeMap<i64, Option<Rc<Followed>>>,
}

impl<'a> Days<'_, 'a> {
    fn day_of(&self, time_us: i64) -> Result<TradingDay, String> {
        trading_day(
            &self.clock.settings,
            self.clock.pc_utc_offset_minutes,
            time_us,
        )
    }

    /// Reads whole days, whatever the request read before. Which days are read
    /// must not depend on where a page begins.
    fn read<T>(
        &mut self,
        read: impl FnOnce(&mut Store<'a>) -> Result<T, String>,
    ) -> Result<T, String> {
        let before = std::mem::take(&mut self.store.records_read);
        let result = read(self.store);
        self.store.records_read += before;
        result
    }

    /// The newest day with a price that starts before a time.
    fn newest_before(&mut self, mut bound_us: i64) -> Result<Option<Rc<Day>>, String> {
        loop {
            let Some((_, file_end_us)) =
                self.store
                    .newest_file_before(BarSource::Ticks, bound_us, i64::MIN)?
            else {
                return Ok(None);
            };
            let day = self.day_of(bound_us.min(file_end_us) - 1)?;
            if let Some(next) = &self.next {
                if next.day.start_us == day.start_us {
                    return Ok(Some(Rc::clone(next)));
                }
            }
            bound_us = day.start_us;
            let pieces = self.pieces_of(&day)?;
            let has_price = |piece: &SecondPiece| match piece {
                SecondPiece::Tick(tick) => !tick.left_out,
                SecondPiece::Past(_) => true,
            };
            let Some((price_scale, _)) = self.store.scales else {
                continue;
            };
            if !pieces.iter().any(has_price) {
                continue;
            }
            let units = BrickUnits::new(price_scale)?;
            let size = match self.size.of_day(self.day_before(&day, &pieces)?.as_ref()) {
                Some(size) => Some(units.size(size)?),
                None => None,
            };
            return Ok(Some(Rc::new(Day {
                day,
                units,
                size,
                pieces,
            })));
        }
    }

    fn pieces_of(&mut self, day: &TradingDay) -> Result<Vec<SecondPiece>, String> {
        let (exchange, symbol) = (self.store.exchange, self.store.symbol);
        self.read(|store| {
            let Some((past, past_read)) = store.load_past_seconds(day)? else {
                return Ok(Vec::new());
            };
            match store.load_tick_day(day)? {
                TickDay::Loaded(ticks) => {
                    store.records_read += past_read;
                    past.with(&ticks)
                }
                TickDay::NextRequest | TickDay::InParts(_) => Err(format!(
                    "{symbol} on {exchange} has too many trades in one day for Renko from every price. Choose Close as its source."
                )),
            }
        })
    }

    /// What the size of a day goes by: the day before it. The first day of a
    /// symbol goes by its own first prices.
    fn day_before(
        &mut self,
        day: &TradingDay,
        pieces: &[SecondPiece],
    ) -> Result<Option<DayBefore>, String> {
        if matches!(self.size, BrickSize::Points(_)) {
            return Ok(None);
        }
        let price_scale = |store: &Store<'_>| store.scales.map_or(1, |(scale, _)| scale);
        let mut bound_us = day.start_us;
        for _ in 0..MOST_DAYS_WITHOUT_BARS {
            if self.store.bar_months.range(..bound_us).next().is_none() {
                break;
            }
            let before = self.day_of(bound_us - 1)?;
            let bars = self
                .read(|store| store.load_minute_day(&before))?
                .unwrap_or_default();
            let bars = bars.iter().map(|bar| (bar.high, bar.low, bar.close));
            // A day without any move says nothing about the size of a move.
            let day = DayBefore::of(bars, price_scale(self.store))
                .filter(|day| self.size != BrickSize::Atr || day.ranges > 0);
            if day.is_some() {
                return Ok(day);
            }
            bound_us = before.start_us;
        }
        if self.size == BrickSize::Atr {
            let bars = self
                .read(|store| store.load_minute_day(day))?
                .unwrap_or_default();
            // Its first bars, or more when they do not move. The last bar of all may
            // still be growing.
            let scale = price_scale(self.store);
            let mut counts = (FIRST_BARS..bars.len()).step_by(FIRST_BARS);
            return Ok(counts.find_map(|count| {
                let bars = bars[..count].iter();
                DayBefore::of(bars.map(|bar| (bar.high, bar.low, bar.close)), scale)
                    .filter(|day| day.ranges > 0)
            }));
        }
        let first = pieces.iter().find_map(|piece| match piece {
            SecondPiece::Tick(tick) => (!tick.left_out).then_some(tick.price),
            SecondPiece::Past(bar) => Some(bar.open),
        });
        let first = first.map(|price| (price, price, price));
        Ok(DayBefore::of(first, price_scale(self.store)))
    }

    /// Follows the bricks through the newest day before a time.
    fn follow_before(
        &mut self,
        bound_us: i64,
        is_next: bool,
    ) -> Result<Option<Rc<Followed>>, String> {
        if let Some(followed) = self.followed.get(&bound_us) {
            return Ok(followed.clone());
        }
        let day = self.newest_before(bound_us)?;
        let followed = day.as_ref().and_then(|day| {
            let prices = day.prices();
            let (size, first_price) = (day.size?, *prices.first()?);
            Some(Rc::new(Followed {
                start_us: day.day.start_us,
                size,
                first_price,
                ends: BrickState::all_after(first_price, size)
                    .into_iter()
                    .map(|start| (start, start.after(prices.iter().copied(), size)))
                    .collect(),
            }))
        });
        if is_next {
            self.next = day;
        }
        self.followed.insert(bound_us, followed.clone());
        Ok(followed)
    }

    /// Where the bricks stand before the first price of a day. `None` when no
    /// day before it has a price.
    fn state_before(&mut self, day_start_us: i64, size: i64) -> Result<Option<BrickState>, String> {
        let mut days: Vec<Rc<Followed>> = Vec::new();
        let mut end = None;
        while days.len() < MOST_DAYS_BEFORE && end.is_none() {
            let bound_us = days.last().map_or(day_start_us, |day| day.start_us);
            let Some(day) = self.follow_before(bound_us, days.is_empty())? else {
                break;
            };
            end = day.only_end();
            days.push(day);
        }
        let Some(oldest) = days.pop() else {
            return Ok(None);
        };
        let mut state = end
            .unwrap_or_else(|| oldest.end_from(BrickState::first(oldest.first_price, oldest.size)));
        let mut last_size = oldest.size;
        for day in days.iter().rev() {
            state = day.end_from(state.with_size(last_size, day.size));
            last_size = day.size;
        }
        Ok(Some(state.with_size(last_size, size)))
    }
}

/// Reads bricks, newest first, until the page is full, the range is done or the
/// request's limit is reached.
pub(super) fn read_bricks(
    store: &mut Store<'_>,
    request: &Request,
    size: BrickSize,
    clock: &DailyBarClock,
    cursor: Option<Position>,
    mut bound_us: i64,
    page: &mut PageBuilder,
) -> Result<BricksRead, String> {
    let max_records = store.max_records;
    let mut days = Days {
        store,
        clock,
        size,
        next: None,
        followed: BTreeMap::new(),
    };
    let mut inside = cursor.filter(|cursor| cursor.index > 0);
    let mut is_first = cursor.is_none();
    let mut go_on = None;
    loop {
        let resume = inside.unwrap_or(Position { bound_us, index: 0 });
        let stop = |stopped_by, go_on| {
            Ok(BricksRead {
                stopped_by,
                resume,
                go_on,
            })
        };
        let index_limit = inside.take();
        if let Some(cursor) = index_limit {
            bound_us = days.day_of(cursor.bound_us)?.end_us;
        }
        let Some(day) = days.newest_before(bound_us)? else {
            return stop(IntradayHistoryStop::End, go_on);
        };
        let start_us = day.day.start_us;
        if day.day.end_us <= request.from_us {
            return stop(IntradayHistoryStop::End, go_on);
        }
        let Some(size) = day.size else {
            // The first day of a symbol, and too short for a size.
            return if is_first && days.store.live.is_none() {
                Err(NO_SIZE_YET.to_string())
            } else {
                stop(IntradayHistoryStop::End, go_on)
            };
        };
        let mut maker = BrickMaker::new(size, days.state_before(start_us, size)?);
        let mut bricks: Vec<Brick> = Vec::new();
        for piece in &day.pieces {
            with_prices(piece, day.units, |piece| {
                let most = piece.prices.iter().map(|&price| maker.made_after(price));
                if most.max().unwrap_or(0) > MAX_BRICKS_OF_A_DAY as u64 {
                    return Err(TOO_MANY_BRICKS.to_string());
                }
                maker.take(piece, &mut |brick| bricks.push(brick));
                Ok(())
            })?;
        }
        let unfinished = maker.unfinished().filter(|_| is_first);
        if is_first {
            is_first = false;
            let gate = days.store.gate.take();
            go_on = Some(BricksGoOn {
                maker,
                units: day.units,
                day_end_us: day.day.end_us,
                gate: gate.unwrap_or_else(|| SpikeGate::new(days.store.filter)),
                settings: clock.settings,
            });
        }
        let limit = index_limit
            .filter(|cursor| cursor.bound_us == start_us)
            .map_or(u64::MAX, |cursor| cursor.index);
        let shown = unfinished
            .iter()
            .map(|brick| (brick, true))
            .chain(bricks.iter().rev().map(|brick| (brick, false)))
            .filter(|(brick, _)| brick.number < limit && brick.end_us < request.to_us);
        for (brick, is_unfinished) in shown {
            if brick.end_us < request.from_us {
                return stop(IntradayHistoryStop::End, go_on);
            }
            let bar = OpenBar {
                prices: Some((brick.open, brick.high, brick.low, brick.close)),
                volume: brick.volume,
                open_interest: brick.number,
                trade_count: brick.trades,
                flags: flags_of(brick, is_unfinished),
                left_out: brick.left_out,
            };
            let position = Position {
                bound_us: start_us,
                index: brick.number,
            };
            if !page.offer(bar, brick.start_us, brick.end_us, position) {
                return stop(IntradayHistoryStop::Bars, go_on);
            }
        }
        bound_us = start_us;
        if days.store.records_read >= max_records {
            return Ok(BricksRead {
                stopped_by: IntradayHistoryStop::Records,
                resume: Position { bound_us, index: 0 },
                go_on,
            });
        }
    }
}
