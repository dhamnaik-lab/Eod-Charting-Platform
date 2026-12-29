// The newest bars of a chart while a feed runs, with every price that came.
//
// Record: docs/changes/2026-12-29_IST_CHARTS_MOVE_WITH_EACH_PRICE.md.
//
// A chart asks up to four times a second. The first answer, and the first one
// after each save, is a read of the stored files together with the ticks that
// are only in memory (`live_ticks_recent.rs`), by the same code that reads any
// chart. So it is the chart that opens later. In between, the new ticks are
// added to the last bar, which costs nearly nothing.
//
// Bars of ticks and ranges are counted from the start of the day. They are read
// again once a second instead.

use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::Connection;

use super::intraday_bar_build::SpikeFilter;
use super::intraday_daily_build::DailyBarClock;
use super::intraday_format::{TickRecord, BAR_FLAG_BUILT_FROM_TICKS};
use super::intraday_history::{
    read_live_intraday_history, IntradayHistoryBar, IntradayHistoryInput, IntradayHistoryPage,
    INTRADAY_HISTORY_VERSION, MAX_INTRADAY_PAGE_BARS,
};
use super::intraday_time::{
    intraday_bar_bounds_us, is_visible, BarSource, TimeFrame, TimeFrameUnit,
};
use super::live_feed_session::LiveFeedSession;
use super::live_ticks_recent::LivePlace;

const READ_AGAIN: Duration = Duration::from_secs(1);
const TRIES: usize = 3;
const TRY_AGAIN: Duration = Duration::from_millis(20);
/// Of charts that were on screen since the start of the feed.
const MOST_CHARTS: usize = 64;
/// Later than any price.
const END_US: i64 = 4_000_000_000_000_000;

/// A chart, as `(exchange, symbol, time frame)`, each in its stored form.
type ChartName = (String, String, String);

struct Series {
    page: IntradayHistoryPage,
    place: LivePlace,
    /// The time of its newest tick.
    newest_us: i64,
    read_at: Instant,
    clock: DailyBarClock,
    filter: SpikeFilter,
}

/// The charts of one feed.
#[derive(Default)]
pub struct LiveCharts {
    series: HashMap<ChartName, Series>,
}

impl LiveCharts {
    /// The bars of a chart from the oldest one that can still be another than
    /// in the files. `None` when the feed has no tick for it that is not long
    /// saved. Older bars than the first one here are those of the files.
    #[allow(clippy::too_many_arguments)]
    pub fn read(
        &mut self,
        session: &LiveFeedSession,
        database_folder: &Path,
        connection: &Connection,
        (exchange, symbol, time_frame): (&str, &str, TimeFrame),
        clock: DailyBarClock,
        filter: SpikeFilter,
    ) -> Result<Option<IntradayHistoryPage>, String> {
        let Some(index) = session.symbol_index(exchange, symbol) else {
            return Ok(None);
        };
        let is_counted = match time_frame.source() {
            BarSource::DailyFile => return Ok(None),
            _ => matches!(
                time_frame.unit(),
                TimeFrameUnit::Tick | TimeFrameUnit::Range
            ),
        };
        let name = (
            exchange.to_string(),
            symbol.to_string(),
            time_frame.to_text(),
        );
        if let Some(series) = self.series.get_mut(&name) {
            if series.clock == clock && series.filter == filter {
                if is_counted && series.read_at.elapsed() < READ_AGAIN {
                    return Ok(Some(series.page.clone()));
                }
                if !is_counted && series.goes_on(session, index, time_frame)? {
                    return Ok(Some(series.page.clone()));
                }
            }
        }
        let from_us = |first_us: i64| {
            let offset = clock.pc_utc_offset_minutes;
            // A counted bar can have begun long before.
            if is_counted {
                Ok(0)
            } else {
                intraday_bar_bounds_us(&clock.settings, offset, time_frame, first_us)
                    .map(|(start_us, _)| start_us)
            }
        };
        let (place, live) = session.live_ticks(index);
        let Some(live) = live else {
            self.series.remove(&name);
            return Ok(None);
        };
        let input = IntradayHistoryInput {
            version: INTRADAY_HISTORY_VERSION,
            symbol: name.1.clone(),
            exchange: name.0.clone(),
            time_frame: name.2.clone(),
            from_us: from_us(live.from_us)?,
            to_us: END_US,
            limit: if is_counted {
                (live.ticks.len() + 2).min(MAX_INTRADAY_PAGE_BARS)
            } else {
                MAX_INTRADAY_PAGE_BARS
            },
            before: None,
        };
        let mut tries = 0;
        let page = loop {
            let folder = database_folder;
            match read_live_intraday_history(folder, connection, &input, &clock, filter, &live) {
                Ok(page) => break page,
                // A save can replace a file in this very moment.
                Err(_) if tries < TRIES => {
                    tries += 1;
                    std::thread::sleep(TRY_AGAIN);
                }
                Err(error) => return Err(error),
            }
        };
        if self.series.len() >= MOST_CHARTS {
            self.series.clear();
        }
        self.series.insert(
            name,
            Series {
                page: page.clone(),
                place,
                newest_us: live
                    .ticks
                    .iter()
                    .map(|tick| tick.time_us)
                    .max()
                    .unwrap_or(0),
                read_at: Instant::now(),
                clock,
                filter,
            },
        );
        Ok(Some(page))
    }
}

impl Series {
    /// Adds what came since. False when the chart has to be read again: after a
    /// save, or for a tick that came late.
    fn goes_on(
        &mut self,
        session: &LiveFeedSession,
        index: u32,
        time_frame: TimeFrame,
    ) -> Result<bool, String> {
        // What was read while the files changed can have a tick of later in it.
        if self.place.saving {
            return Ok(false);
        }
        let (place, new) = session.recent(|recent| {
            let new = recent.after(index, &self.place).map(<[_]>::to_vec);
            (recent.place(index), new)
        });
        let Some(new) = new.filter(|_| place.turns == self.place.turns) else {
            return Ok(false);
        };
        for tick in &new {
            if !self.add(tick, time_frame)? {
                return Ok(false);
            }
        }
        self.place = place;
        self.page.metadata.bar_count = self.page.bars.len();
        Ok(true)
    }

    fn add(&mut self, tick: &TickRecord, time_frame: TimeFrame) -> Result<bool, String> {
        if !is_visible(&self.clock.settings, tick.time_us)? {
            return Ok(true);
        }
        if tick.time_us < self.newest_us {
            // It came late: it is not the close, or not of this bar.
            return Ok(false);
        }
        self.newest_us = tick.time_us;
        if let Some(bar) = self.page.bars.last_mut() {
            if tick.time_us < bar.end_us {
                bar.high = bar.high.max(tick.price);
                bar.low = bar.low.min(tick.price);
                bar.close = tick.price;
                bar.volume = bar.volume.saturating_add(tick.size);
                bar.trade_count = bar.trade_count.saturating_add(1);
                bar.flags |= BAR_FLAG_BUILT_FROM_TICKS;
                return Ok(true);
            }
        }
        let (start_us, end_us) = intraday_bar_bounds_us(
            &self.clock.settings,
            self.clock.pc_utc_offset_minutes,
            time_frame,
            tick.time_us,
        )?;
        self.page.bars.push(IntradayHistoryBar {
            start_us,
            end_us,
            open: tick.price,
            high: tick.price,
            low: tick.price,
            close: tick.price,
            volume: tick.size,
            open_interest: 0,
            trade_count: 1,
            flags: BAR_FLAG_BUILT_FROM_TICKS,
        });
        Ok(true)
    }
}

#[cfg(test)]
#[path = "live_chart_bars_tests.rs"]
mod tests;
