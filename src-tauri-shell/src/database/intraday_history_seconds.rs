// Past seconds beside live ticks in a chart in seconds.
//
// Record: docs/changes/2026-12-29_IST_PAST_SECONDS.md.
//
// Each minute comes from one source, and it is that of its 1-minute bar: the
// ticks, or the 1-second bars of the broker when the minute has no tick or when
// the live feed saw only a part of it (`intraday_partial_minutes.rs`).
//
// It is not decided second by second. The volume of a live tick is what was
// traded since the one before it, so a second without a tick in a minute that
// the feed saw is in the next tick already, and would be counted twice.

use std::collections::BTreeSet;

use super::super::intraday_format::{BarRecord, MICROS_PER_MINUTE};
use super::{DayTick, OpenBar, Piece};

/// What a bar in seconds is made of.
#[derive(Debug, Clone, Copy)]
pub(super) enum SecondPiece {
    Tick(DayTick),
    Past(BarRecord),
}

impl Piece for SecondPiece {
    fn time_us(&self) -> i64 {
        match self {
            Self::Tick(tick) => tick.time_us(),
            Self::Past(bar) => bar.time_us(),
        }
    }

    fn add_to(&self, bar: &mut OpenBar) -> Result<(), String> {
        match self {
            Self::Tick(tick) => tick.add_to(bar),
            Self::Past(past) => past.add_to(bar),
        }
    }
}

/// The 1-second bars of one trading day, and where they count.
#[derive(Debug, Default)]
pub(super) struct PastSeconds {
    /// In time order.
    bars: Vec<BarRecord>,
    next: usize,
    /// The minutes that the feed saw only a part of.
    partial: BTreeSet<i64>,
    /// The minute of the last tick, and whether its ticks count.
    minute: Option<(i64, bool)>,
}

impl PastSeconds {
    pub fn new(bars: Vec<BarRecord>, partial: BTreeSet<i64>) -> Self {
        Self {
            bars,
            partial,
            ..Self::default()
        }
    }

    /// Hands out the bars that start before a time.
    fn hand_out(
        &mut self,
        end_us: i64,
        counts: bool,
        take: &mut impl FnMut(SecondPiece) -> Result<(), String>,
    ) -> Result<(), String> {
        while let Some(bar) = self.bars.get(self.next).filter(|bar| bar.start_us < end_us) {
            self.next += 1;
            if counts {
                take(SecondPiece::Past(*bar))?;
            }
        }
        Ok(())
    }

    /// The next tick of the day, in time order. What counts before it, and the
    /// tick itself when it counts, go to `take`.
    pub fn tick(
        &mut self,
        tick: DayTick,
        take: &mut impl FnMut(SecondPiece) -> Result<(), String>,
    ) -> Result<(), String> {
        let minute = tick.time_us.div_euclid(MICROS_PER_MINUTE) * MICROS_PER_MINUTE;
        let ticks_count = match self.minute {
            Some((last, ticks_count)) if last == minute => ticks_count,
            _ => {
                let end_us = minute + MICROS_PER_MINUTE;
                self.hand_out(minute, true, take)?;
                let has_past = self
                    .bars
                    .get(self.next)
                    .is_some_and(|bar| bar.start_us < end_us);
                let past_counts = has_past && self.partial.contains(&minute);
                self.hand_out(end_us, past_counts, take)?;
                self.minute = Some((minute, !past_counts));
                !past_counts
            }
        };
        if ticks_count {
            take(SecondPiece::Tick(tick))?;
        }
        Ok(())
    }

    /// The day has no more ticks.
    pub fn finish(
        &mut self,
        take: &mut impl FnMut(SecondPiece) -> Result<(), String>,
    ) -> Result<(), String> {
        self.hand_out(i64::MAX, true, take)
    }

    /// The whole day, when its ticks are in memory.
    pub fn with(mut self, ticks: &[DayTick]) -> Result<Vec<SecondPiece>, String> {
        let mut pieces = Vec::with_capacity(ticks.len() + self.bars.len());
        let mut take = |piece| {
            pieces.push(piece);
            Ok(())
        };
        for tick in ticks {
            self.tick(*tick, &mut take)?;
        }
        self.finish(&mut take)?;
        Ok(pieces)
    }
}
