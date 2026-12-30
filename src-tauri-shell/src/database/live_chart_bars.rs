// The newest bars of a chart while a feed runs, with every price that came.
//
// Record: docs/changes/2026-12-29_IST_CHARTS_MOVE_WITH_EACH_PRICE.md.
//
// A chart asks up to four times a second. The first answer, and the first one
// after each save and after past prices were stored, is a read of the stored files together with the ticks that
// are only in memory (`live_ticks_recent.rs`), by the same code that reads any
// chart. So it is the chart that opens later. In between, the new ticks are
// added to the last bar, which costs nearly nothing.
//
// The bar of today of daily and longer charts is made in the same way, from the
// 1-minute bars of its trading day, as the built daily file is
// (`intraday_daily_build.rs`). No daily file is written for it.
//
// Bars of ticks and ranges are counted from the start of the day. They are read
// again once a second instead. Renko bricks are counted too, but the next tick
// is added to them as to the last bar (`intraday_history_renko.rs`).

use std::collections::HashMap;
use std::path::Path;
use std::time::{Duration, Instant};

use rusqlite::Connection;
use serde::Serialize;

use super::intraday_bar_build::SpikeFilter;
use super::intraday_daily_build::DailyBarClock;
use super::intraday_format::{TickRecord, BAR_FLAG_BUILT_FROM_TICKS};
use super::intraday_history::{
    read_live_intraday_history, BricksGoOn, IntradayHistoryBar, IntradayHistoryInput,
    IntradayHistoryPage, INTRADAY_HISTORY_VERSION, MAX_INTRADAY_PAGE_BARS,
};
use super::intraday_renko::{BrickSize, RenkoInput};
use super::intraday_time::{
    intraday_bar_bounds_us, is_visible, trading_day, BarSource, DailyChartsRead, SessionFilter,
    TimeFrame, TimeFrameUnit,
};
use super::live_feed_session::LiveFeedSession;
use super::live_ticks_recent::{LivePlace, LiveTicks};
use super::storage_paths;

const READ_AGAIN: Duration = Duration::from_secs(1);
/// Bricks that cannot be read now, such as those of a day with too many ticks, are
/// not tried again with each price.
const TRY_LATER: Duration = Duration::from_secs(5);
const TRIES: usize = 3;
const TRY_AGAIN: Duration = Duration::from_millis(20);
/// Of charts that were on screen since the start of the feed.
const MOST_CHARTS: usize = 64;
/// Later than any price.
const END_US: i64 = 4_000_000_000_000_000;

/// A chart, as `(exchange, symbol, time frame)`, each in its stored form. The
/// time frame of Renko bricks has their size behind it.
type ChartName = (String, String, String);

struct Series {
    page: IntradayHistoryPage,
    place: LivePlace,
    /// The time of its newest tick.
    newest_us: i64,
    read_at: Instant,
    clock: DailyBarClock,
    filter: SpikeFilter,
    /// For Renko bricks.
    bricks: Option<BricksGoOn>,
}

/// The charts of one feed.
#[derive(Default)]
pub struct LiveCharts {
    series: HashMap<ChartName, Series>,
    /// Today of a symbol, as one bar from its start to its end, with its date.
    days: HashMap<(String, String), (Series, u32)>,
    /// Why the bricks of a chart could not be read, and when.
    failed: HashMap<ChartName, (Instant, String)>,
}

/// The bar of today of a daily chart, with every price of the feed.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveDayBar {
    /// As `YYYY-MM-DD`.
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    /// Whole units.
    pub volume: u64,
    /// The daily chart shows a daily file of its own, such as an official one.
    /// When that has this day already, it counts, and not this bar.
    pub has_daily_file: bool,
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
        renko: Option<&RenkoInput>,
        clock: DailyBarClock,
        filter: SpikeFilter,
    ) -> Result<Option<IntradayHistoryPage>, String> {
        let Some(index) = session.symbol_index(exchange, symbol) else {
            return Ok(None);
        };
        let is_counted = match time_frame.source() {
            BarSource::DailyFile => return Ok(None),
            _ => {
                let unit = time_frame.unit();
                renko.is_none() && matches!(unit, TimeFrameUnit::Tick | TimeFrameUnit::Range)
            }
        };
        let size = renko.map(BrickSize::parse).transpose()?;
        let size_text = size.map(|size| format!(" {}", size.to_text()));
        let name = (
            exchange.to_string(),
            symbol.to_string(),
            time_frame.to_text() + &size_text.unwrap_or_default(),
        );
        if let Some(series) = self.series.get_mut(&name) {
            if series.clock == clock && series.filter == filter {
                // Bricks that have nothing to go on with yet wait for a first price.
                let only_read = is_counted || (renko.is_some() && series.bricks.is_none());
                if only_read && series.read_at.elapsed() < READ_AGAIN {
                    return Ok(Some(series.page.clone()));
                }
                if !only_read && series.goes_on(session, index, time_frame)? {
                    return Ok(Some(series.page.clone()));
                }
            }
        }
        if let Some((at, error)) = self.failed.get(&name) {
            if at.elapsed() < TRY_LATER {
                return Err(error.clone());
            }
        }
        let from_us = |first_us: i64| {
            let offset = clock.pc_utc_offset_minutes;
            // A counted bar can have begun long before.
            if is_counted {
                Ok(0)
            } else if renko.is_some() {
                // A brick belongs to the time of its end.
                Ok(first_us)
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
            time_frame: time_frame.to_text(),
            from_us: from_us(live.from_us)?,
            to_us: END_US,
            limit: if is_counted {
                (live.ticks.len() + 2).min(MAX_INTRADAY_PAGE_BARS)
            } else {
                MAX_INTRADAY_PAGE_BARS
            },
            before: None,
            renko: renko.cloned(),
        };
        let read = read_page(database_folder, connection, &input, &clock, filter, &live);
        let (page, bricks) = match read {
            Ok(read) => read,
            Err(error) => {
                if renko.is_some() {
                    self.failed.insert(name, (Instant::now(), error.clone()));
                }
                return Err(error);
            }
        };
        self.failed.remove(&name);
        if self.series.len() >= MOST_CHARTS {
            self.series.clear();
            self.failed.clear();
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
                bricks,
            },
        );
        Ok(Some(page))
    }

    /// The bar of the newest day of a symbol. `None` when the feed has no tick
    /// for it that is not long saved.
    pub fn read_day(
        &mut self,
        session: &LiveFeedSession,
        database_folder: &Path,
        connection: &Connection,
        (exchange, symbol): (&str, &str),
        clock: DailyBarClock,
        filter: SpikeFilter,
    ) -> Result<Option<LiveDayBar>, String> {
        let Some(index) = session.symbol_index(exchange, symbol) else {
            return Ok(None);
        };
        let has_daily_file = clock.settings.daily_charts_read
            == DailyChartsRead::DailyFileWhenPresent
            && storage_paths::eod_path(database_folder, exchange, symbol)?.is_file();
        let name = (exchange.to_string(), symbol.to_string());
        let day_frame = TimeFrame::new(1, TimeFrameUnit::Day)?;
        if let Some((series, date)) = self.days.get_mut(&name) {
            let same = series.clock == clock && series.filter == filter;
            if same && series.goes_on(session, index, day_frame)? {
                return Ok(series.day_bar(*date, has_daily_file));
            }
        }
        let (place, live) = session.live_ticks(index);
        let newest_us = live
            .as_ref()
            .and_then(|live| live.ticks.iter().map(|tick| tick.time_us).max());
        let (Some(live), Some(newest_us)) = (live, newest_us) else {
            self.days.remove(&name);
            return Ok(None);
        };
        let day = trading_day(&clock.settings, clock.pc_utc_offset_minutes, newest_us)?;
        // A daily bar takes every minute of its day, also one that an intraday
        // chart does not show.
        let mut all_hours = clock;
        all_hours.settings.filtering = SessionFilter::Show24Hours;
        all_hours.settings.filter_weekends = false;
        let input = IntradayHistoryInput {
            version: INTRADAY_HISTORY_VERSION,
            symbol: symbol.to_string(),
            exchange: exchange.to_string(),
            time_frame: "1m".to_string(),
            from_us: day.start_us,
            to_us: day.end_us,
            limit: MAX_INTRADAY_PAGE_BARS,
            before: None,
            renko: None,
        };
        let (mut page, _) = read_page(
            database_folder,
            connection,
            &input,
            &all_hours,
            filter,
            &live,
        )?;
        let whole = page.bars.iter().copied().reduce(|mut whole, bar| {
            whole.high = whole.high.max(bar.high);
            whole.low = whole.low.min(bar.low);
            whole.close = bar.close;
            whole.volume = whole.volume.saturating_add(bar.volume);
            whole
        });
        let Some(mut whole) = whole else {
            return Ok(None);
        };
        (whole.start_us, whole.end_us) = (day.start_us, day.end_us);
        page.bars = vec![whole];
        let date = u32::try_from(day.year * 10_000 + day.month * 100 + day.day)
            .map_err(|_| "The day of the feed has no date.".to_string())?;
        let series = Series {
            page,
            place,
            newest_us,
            read_at: Instant::now(),
            clock,
            filter,
            bricks: None,
        };
        let bar = series.day_bar(date, has_daily_file);
        self.days.insert(name, (series, date));
        Ok(bar)
    }
}

fn read_page(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayHistoryInput,
    clock: &DailyBarClock,
    filter: SpikeFilter,
    live: &LiveTicks,
) -> Result<(IntradayHistoryPage, Option<BricksGoOn>), String> {
    let mut tries = 0;
    loop {
        let folder = database_folder;
        match read_live_intraday_history(folder, connection, input, clock, filter, live) {
            Ok(read) => return Ok(read),
            // A save can replace a file in this very moment.
            Err(_) if tries < TRIES => {
                tries += 1;
                std::thread::sleep(TRY_AGAIN);
            }
            Err(error) => return Err(error),
        }
    }
}

impl Series {
    fn day_bar(&self, date: u32, has_daily_file: bool) -> Option<LiveDayBar> {
        let bar = self.page.bars.last()?;
        let price_scale = f64::from(self.page.metadata.price_scale?);
        let size_scale = u64::from(self.page.metadata.size_scale?).max(1);
        let price = |scaled: i64| scaled as f64 / price_scale;
        Some(LiveDayBar {
            date: format!(
                "{:04}-{:02}-{:02}",
                date / 10_000,
                date / 100 % 100,
                date % 100
            ),
            open: price(bar.open),
            high: price(bar.high),
            low: price(bar.low),
            close: price(bar.close),
            // Rounded as in the built daily file.
            volume: bar.volume.saturating_add(size_scale / 2) / size_scale,
            has_daily_file,
        })
    }

    /// Adds what came since. False when the chart has to be read again: after a
    /// save, after past prices were stored, or for a tick that came late.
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
        if let Some(bricks) = &mut self.bricks {
            if tick.time_us < self.newest_us {
                return Ok(false);
            }
            self.newest_us = tick.time_us;
            return bricks.add(tick, &mut self.page.bars);
        }
        let is_day = time_frame.source() == BarSource::DailyFile;
        if !is_day && !is_visible(&self.clock.settings, tick.time_us)? {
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
        if is_day {
            return Ok(false);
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
