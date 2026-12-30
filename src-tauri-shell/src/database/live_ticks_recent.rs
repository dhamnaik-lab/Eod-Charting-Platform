// The newest ticks of a running feed, in memory, for charts that move with each
// price.
//
// Record: docs/changes/2026-12-29_IST_CHARTS_MOVE_WITH_EACH_PRICE.md.
//
// The day files get the ticks of a feed once a minute. Until then they are in
// the live log, and here. A chart needs the two together, each tick once:
//
// - These ticks are taken first, and the files are read after them. The files
//   only grow, so no tick is missing.
// - Ticks stay here until the second save after them. So a chart that has not
//   read the files again after the last one still has no hole.
// - A tick that is in both counts once, by the rule of an import: as many equal
//   ticks as the one of the two that has more (`joined_with`).
// - What stays begins with a whole minute.

use std::collections::HashMap;

use eod_plugin_sdk::live_feed::LiveTradeV1;

use super::intraday_format::{TickRecord, MICROS_PER_MINUTE};
use super::live_tick_log::side_flags;

/// More than any broker sends between some saves. A replay at full speed does.
/// Its charts then go on once a save.
const MOST_TICKS: usize = 200_000;

#[derive(Default)]
struct SymbolTicks {
    /// In the order of their arrival.
    ticks: Vec<TickRecord>,
    /// How many ever arrived.
    total: u64,
    /// `total` when the last finished save, and the one that runs, began.
    saved: u64,
    saving: u64,
    /// How often past prices were stored beside its ticks.
    past_stored: u64,
    too_many: bool,
}

/// Those of every symbol of a feed, by its place in the feed.
#[derive(Default)]
pub struct RecentTicks {
    symbols: HashMap<u32, SymbolTicks>,
    /// Rises with the start and with the end of each save.
    turns: u64,
    saving: bool,
}

/// The newest ticks of one symbol.
#[derive(Clone, Debug)]
pub struct LiveTicks {
    /// From this minute on, every tick of the feed is here.
    pub from_us: i64,
    pub ticks: Vec<TickRecord>,
    pub price_scale: u32,
    pub size_scale: u32,
}

/// Where a chart stands in the ticks of its symbol.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LivePlace {
    pub total: u64,
    /// Another number means that the files have to be read again.
    pub turns: u64,
    /// The files are changing at this moment.
    pub saving: bool,
}

fn minute_of(time_us: i64) -> i64 {
    time_us.div_euclid(MICROS_PER_MINUTE) * MICROS_PER_MINUTE
}

impl RecentTicks {
    pub fn add(&mut self, trades: &[LiveTradeV1]) {
        for trade in trades {
            let symbol = self.symbols.entry(trade.symbol_index).or_default();
            symbol.total += 1;
            if symbol.ticks.len() >= MOST_TICKS {
                symbol.too_many = true;
                symbol.ticks = Vec::new();
            }
            if !symbol.too_many {
                symbol.ticks.push(TickRecord {
                    time_us: trade.time_us,
                    price: trade.price,
                    size: trade.size,
                    flags: side_flags(trade.side),
                    sequence: 0,
                });
            }
        }
    }

    pub fn save_begins(&mut self) {
        self.saving = true;
        self.turns += 1;
        for symbol in self.symbols.values_mut() {
            symbol.saving = symbol.total;
        }
    }

    /// `all` is false when something could not be saved: then all of it stays.
    pub fn save_ended(&mut self, all: bool) {
        self.saving = false;
        self.turns += 1;
        if !all {
            return;
        }
        for symbol in self.symbols.values_mut() {
            // Those that the save before this one had already.
            let first = symbol.total - symbol.ticks.len() as u64;
            let gone = symbol.saved.saturating_sub(first) as usize;
            symbol.saved = symbol.saving;
            let from_us = symbol
                .ticks
                .get(gone..)
                .and_then(|rest| rest.iter().map(|tick| tick.time_us).min())
                .map_or(i64::MAX, minute_of);
            symbol.ticks.retain(|tick| tick.time_us >= from_us);
        }
    }

    /// The files of a symbol got prices that did not come through the feed.
    pub fn past_stored(&mut self, symbol: u32) {
        self.symbols.entry(symbol).or_default().past_stored += 1;
    }

    pub fn place(&self, symbol: u32) -> LivePlace {
        let one = self.symbols.get(&symbol);
        LivePlace {
            total: one.map_or(0, |one| one.total),
            // Both only rise.
            turns: self.turns + one.map_or(0, |one| one.past_stored),
            saving: self.saving,
        }
    }

    /// `None` without any, or with too many.
    pub fn of(&self, symbol: u32, price_scale: u32, size_scale: u32) -> Option<LiveTicks> {
        let one = self.symbols.get(&symbol).filter(|one| !one.too_many)?;
        let first_us = one.ticks.iter().map(|tick| tick.time_us).min()?;
        Some(LiveTicks {
            from_us: minute_of(first_us),
            ticks: one.ticks.clone(),
            price_scale,
            size_scale,
        })
    }

    /// Those that arrived after a place. `None` when they are not all here.
    pub fn after(&self, symbol: u32, place: &LivePlace) -> Option<&[TickRecord]> {
        let one = self.symbols.get(&symbol).filter(|one| !one.too_many)?;
        let new = usize::try_from(one.total.checked_sub(place.total)?).ok()?;
        one.ticks.get(one.ticks.len().checked_sub(new)?..)
    }
}

impl LiveTicks {
    fn is_of(tick: &TickRecord, day_start_us: i64, day_end_us: i64) -> bool {
        (day_start_us..day_end_us).contains(&tick.time_us)
    }

    pub fn has_any(&self, start_us: i64, end_us: i64) -> bool {
        self.ticks
            .iter()
            .any(|tick| Self::is_of(tick, start_us, end_us))
    }

    /// The ticks of a period from its file, with those that are only here, in
    /// the order of time.
    pub fn joined_with(
        &self,
        stored: Vec<TickRecord>,
        start_us: i64,
        end_us: i64,
    ) -> Vec<TickRecord> {
        let live = || {
            let of_period = |tick: &&TickRecord| Self::is_of(tick, start_us, end_us);
            self.ticks.iter().filter(of_period)
        };
        let key = |tick: &TickRecord| (tick.time_us, tick.price, tick.size, tick.flags);
        let mut here: HashMap<_, usize> = HashMap::new();
        for tick in live() {
            *here.entry(key(tick)).or_default() += 1;
        }
        let mut all: Vec<TickRecord> = stored
            .into_iter()
            .filter(|tick| match here.get_mut(&key(tick)) {
                Some(count) if *count > 0 => {
                    *count -= 1;
                    false
                }
                _ => true,
            })
            .collect();
        all.extend(live().copied());
        // Equal times keep their order: the older ones of the file come first.
        all.sort_by_key(|tick| tick.time_us);
        all
    }
}
