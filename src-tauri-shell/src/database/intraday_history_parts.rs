// One very busy trading day, read in parts (IEOD-01, design section 9).
//
// A request loads the tick files of a trading day whole when they hold at
// most 2,000,000 records. A day with more gets a request of its own and is
// read here instead:
//
// - Every tick file of the day passes through memory a part at a time, from
//   its start to its end, with the checks a whole read makes: the header, the
//   file length, every record and the checksum.
// - The spike filter marks the trades as they pass (`SpikeMarker`), and the
//   bars are built in time order as their trades arrive.
// - Only the newest bars the page can still take are kept, and one more, so
//   the page knows whether an older bar exists. Memory stays at one part of a
//   file and at most 4,097 bars, however many trades the day has.
// - The bars, the counts of what the spike filter did and the continuation
//   are the ones `emit_tick_bars`, `emit_range_bars` and `emit_time_bars`
//   give for the same day in memory. The tests read every fixture both ways.
//
// The 1-second bars of a broker are few, so those of the day are in memory, and
// they join the trades as they pass (`intraday_history_seconds.rs`).
//
// A page inside such a day reads the day's files again from their start: a
// tick bar and a range bar are counted from the first trade of the day, and
// the spike filter from the first trade of the UTC day.

use std::collections::VecDeque;

use super::super::intraday_bar_build::SpikeMarker;
use super::super::intraday_format::{IntradayStore, TickRecord, MICROS_PER_DAY};
use super::super::intraday_range::{range_in_price_units, RangeBarCutter};
use super::super::intraday_tick_stream::TickFileStream;
use super::{
    intraday_bar_bounds_us, DailyBarClock, DayTick, Flow, OpenBar, PageBuilder, PastSeconds,
    PendingTickFile, Piece, Position, Request, SecondPiece, Store, TimeFrameUnit, TradingDay,
};

/// How many records of a tick file are in memory at a time: 512 KB of file.
/// The tests use a few, so that every fixture crosses many parts.
const PART_RECORDS: usize = if cfg!(test) { 5 } else { 16_384 };

/// A bar that is ready for the page: the bar, its start, its end and where it
/// stands.
type ReadyBar = (OpenBar, i64, i64, Position);

/// The newest bars of a day read in time order: as many bars with prices as
/// the page can still take, and one more. A bar whose every trade was left
/// out has no prices; it takes no room on a page and is kept with the bars
/// around it, because the page counts it.
struct NewestBars {
    wanted: usize,
    with_prices: usize,
    bars: VecDeque<ReadyBar>,
}

impl NewestBars {
    fn new(page: &PageBuilder) -> NewestBars {
        NewestBars {
            // One more than the page takes: the bar that shows the page is full.
            wanted: page.limit.saturating_sub(page.bars.len()) + 1,
            with_prices: 0,
            bars: VecDeque::new(),
        }
    }

    fn push(&mut self, bar: ReadyBar) {
        if bar.0.prices.is_some() {
            self.with_prices += 1;
        }
        self.bars.push_back(bar);
        while self.with_prices > self.wanted {
            if self
                .bars
                .pop_front()
                .is_some_and(|old| old.0.prices.is_some())
            {
                self.with_prices -= 1;
            }
        }
        // The page stops at the oldest bar with prices that is kept here, so
        // it never reaches a bar without prices that is older still.
        while self.with_prices == self.wanted
            && self.bars.front().is_some_and(|old| old.0.prices.is_none())
        {
            self.bars.pop_front();
        }
    }
}

/// How the trades of a day are cut into bars.
enum Cut {
    /// Tick bars: every `count` trades. `left` trades still join the bar
    /// being built.
    Trades { count: u64, left: u64 },
    /// Range bars.
    Range(RangeBarCutter),
    /// Second bars: a bar starts at a time on the clock.
    Clock,
}

/// The bar that the next trade may join.
struct Building {
    bar: OpenBar,
    /// For a tick or range bar the times of its first and last trade; for a
    /// bar on the clock its start and its end.
    start_us: i64,
    end_us: i64,
}

/// The bars of one trading day, built from its trades in time order.
struct DayBars<'a> {
    request: &'a Request,
    clock: &'a DailyBarClock,
    day: &'a TradingDay,
    index_limit: Option<u64>,
    cut: Cut,
    /// The number of the bar being built, for tick and range bars.
    index: u64,
    building: Option<Building>,
    newest: NewestBars,
    /// A bar of the day starts before the range.
    starts_before_range: bool,
    /// No later trade of the day can belong to the page.
    done: bool,
}

impl DayBars<'_> {
    fn counted(&self) -> bool {
        !matches!(self.cut, Cut::Clock)
    }

    /// Takes the next trade of the day that a chart shows, or for second bars
    /// the next 1-second bar of a broker.
    fn push(&mut self, piece: SecondPiece) -> Result<(), String> {
        if self.done {
            return Ok(());
        }
        let time_us = piece.time_us();
        let starts_a_bar = match &mut self.cut {
            Cut::Trades { count, left } => {
                let starts_a_bar = *left == 0;
                if starts_a_bar {
                    *left = *count;
                }
                *left -= 1;
                starts_a_bar
            }
            Cut::Range(cutter) => cutter.takes(match piece {
                SecondPiece::Tick(tick) => (!tick.left_out).then_some(tick.price),
                SecondPiece::Past(_) => None,
            }),
            Cut::Clock => !self
                .building
                .as_ref()
                .is_some_and(|building| time_us < building.end_us),
        };
        if starts_a_bar {
            self.close();
            let (start_us, end_us) = if self.counted() {
                // Bars are in time order: once one starts at or after the end
                // of the range, or has a number the page does not take, so
                // does every later one.
                if time_us >= self.request.to_us
                    || self.index_limit.is_some_and(|limit| self.index >= limit)
                {
                    self.done = true;
                    return Ok(());
                }
                (time_us, time_us)
            } else {
                // A bar on the clock is read when one of its trades is before
                // the upper bound, and its first trade is its earliest.
                if time_us >= self.request.start_upper_us {
                    self.done = true;
                    return Ok(());
                }
                intraday_bar_bounds_us(
                    &self.clock.settings,
                    self.clock.pc_utc_offset_minutes,
                    self.request.time_frame,
                    time_us,
                )?
            };
            self.building = Some(Building {
                bar: OpenBar::default(),
                start_us,
                end_us,
            });
        }
        if let Some(building) = &mut self.building {
            piece.add_to(&mut building.bar)?;
            if !matches!(self.cut, Cut::Clock) {
                building.end_us = time_us;
            }
        }
        Ok(())
    }

    /// The bar being built is whole: no later trade joins it.
    fn close(&mut self) {
        let Some(building) = self.building.take() else {
            return;
        };
        let position = if self.counted() {
            Position {
                bound_us: self.day.start_us,
                index: self.index,
            }
        } else {
            Position {
                bound_us: building.start_us,
                index: 0,
            }
        };
        if self.counted() {
            self.index += 1;
        }
        if building.start_us < self.request.from_us {
            self.starts_before_range = true;
            return;
        }
        self.newest
            .push((building.bar, building.start_us, building.end_us, position));
    }

    /// Offers the kept bars to the page, newest first, as a read of the whole
    /// day does.
    fn finish(mut self, page: &mut PageBuilder) -> Flow {
        self.close();
        while let Some((bar, start_us, end_us, position)) = self.newest.bars.pop_back() {
            if !page.offer(bar, start_us, end_us, position) {
                return Flow::Full;
            }
        }
        if self.starts_before_range || self.day.start_us <= self.request.from_us {
            Flow::RangeDone
        } else {
            Flow::Continue
        }
    }
}

/// Reads one trading day whose tick files hold more records than a request
/// may load. `files` are the day's files, oldest first. The 1-second bars come
/// with the day.
pub(super) fn read_day_in_parts(
    store: &mut Store<'_>,
    files: Vec<PendingTickFile>,
    (day, mut past): (&TradingDay, PastSeconds),
    request: &Request,
    clock: &DailyBarClock,
    index_limit: Option<u64>,
    page: &mut PageBuilder,
) -> Result<Flow, String> {
    let mut bars: Option<DayBars<'_>> = None;
    let mut part: Vec<TickRecord> = Vec::new();
    for (day_number, path, expected) in files {
        let gone = || format!("The tick file {} is gone.", path.display());
        let mut stream = TickFileStream::open(&path)?.ok_or_else(gone)?;
        if stream.header() != &expected {
            return Err(format!(
                "The tick file {} changed while it was read. Read again.",
                path.display()
            ));
        }
        if !store.belongs(&expected, IntradayStore::Ticks, day_number * MICROS_PER_DAY) {
            return Err(store.misplaced(&path, &expected));
        }
        store.note_scales(&expected)?;
        store.records_read += expected.record_count;
        if bars.is_none() {
            let cut = match (request.time_frame.unit(), request.price_step) {
                (TimeFrameUnit::Tick, _) => Cut::Trades {
                    count: u64::from(request.time_frame.count()),
                    left: 0,
                },
                (TimeFrameUnit::Range, Some(step)) => {
                    // Every file of one symbol has the same price decimals.
                    let price_scale = store.scales.map_or(1, |(price_scale, _)| price_scale);
                    Cut::Range(RangeBarCutter::new(range_in_price_units(
                        request.time_frame.count(),
                        step,
                        price_scale,
                    )?))
                }
                _ => Cut::Clock,
            };
            bars = Some(DayBars {
                request,
                clock,
                day,
                index_limit,
                cut,
                index: 0,
                building: None,
                newest: NewestBars::new(page),
                starts_before_range: false,
                done: false,
            });
        }
        let Some(bars) = bars.as_mut() else {
            continue;
        };
        // The filter runs over the whole UTC day, as it does for a day in
        // memory and when the 1-minute bars are built.
        let mut marker = SpikeMarker::new(store.filter);
        let mut take = |store: &mut Store<'_>, (tick, left_out): (TickRecord, bool)| {
            if tick.time_us < day.start_us
                || tick.time_us >= day.end_us
                || !store.visibility.shows(tick.time_us)?
            {
                return Ok::<(), String>(());
            }
            let tick = DayTick {
                time_us: tick.time_us,
                price: tick.price,
                size: tick.size,
                left_out,
            };
            past.tick(tick, &mut |piece| bars.push(piece))
        };
        // To the end of the file, also when the page needs no later trade:
        // the checksum is only known there.
        while stream.next_part(PART_RECORDS, &mut part)? {
            for record in &part {
                if let Some(marked) = marker.push(*record) {
                    take(store, marked)?;
                }
            }
        }
        while let Some(marked) = marker.finish_next() {
            take(store, marked)?;
        }
    }
    Ok(match bars {
        Some(mut bars) => {
            past.finish(&mut |piece| bars.push(piece))?;
            bars.finish(page)
        }
        // A day is only read in parts when it has files.
        None => Flow::Continue,
    })
}
