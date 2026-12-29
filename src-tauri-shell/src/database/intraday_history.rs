// Bounded reads of intraday bars for charts (IEOD-01, phase I5).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections
// 5.3, 6.2 and 9.
//
// - One request reads one symbol, one time frame and one range of time
//   `[from, to)`. A bar belongs to the range when its start does, and a bar is
//   always built from all of its records, never from a part of them.
// - Pages go backward, newest first, like the daily chart history (IPC-01):
//   a page holds the newest bars before its continuation, in time order.
// - One page holds at most 4,096 bars, and one request reads at most
//   2,000,000 stored records. When either limit stops a page, the page ends
//   on a whole bar and carries the continuation for the next request.
// - A trading day whose tick files hold more records than that gets a request
//   of its own and is read in parts (`intraday_history_parts.rs`): its files
//   pass through memory a part at a time and only the bars of the page are
//   kept. The bars are the ones a read of the whole day would give.
// - Tick, second and range time frames are built from the tick store. Minute
//   and hour time frames are built from the 1-minute bar store.
// - Second time frames also read the 1-second bars that a broker gave of the
//   past, where the live feed saw nothing or only a part
//   (`intraday_history_seconds.rs`).
// - Range bars (phase I8) are counted from the first trade of each trading
//   day, as tick bars are. Their rule is in `intraday_range.rs`.
// - Renko bricks from every price are counted in the same way, from the trades
//   of a tick, second or range time frame (`intraday_history_renko.rs`).
// - Everything here only reads. Nothing is created, written or rebuilt.
// - No market is named here: an exchange name is only a folder label.

use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::io::ErrorKind;
use std::path::Path;

use rusqlite::{Connection, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::broker_seconds::{read_second_partition, second_file_days, second_partition_path};
use super::intraday_bar_build::{build_minute_bars, spike_marks, SpikeFilter, SpikeGate};
use super::intraday_bar_refresh::read_spike_filter;
use super::intraday_bar_store::{
    bar_file_months, bar_partition_name, bar_partition_path, read_bar_partition,
    read_partition_header, read_sourced_partition_state, tick_fingerprint, tick_headers_of_month,
    PARTITION_STORE_BARS,
};
use super::intraday_daily_build::DailyBarClock;
use super::intraday_format::{
    bar_partition_bounds_us, crc32, days_from_civil, utc_day_number, BarRecord, IntradayHeader,
    IntradayStore, TickRecord, BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_SPIKE_FILTERED, MICROS_PER_DAY,
    MICROS_PER_MINUTE,
};
use super::intraday_partial_minutes::partial_minutes;
use super::intraday_range::{
    format_price_step, range_bar_starts, range_in_price_units, read_price_step,
};
use super::intraday_renko::{BrickSize, BrickUnits, RenkoInput};
use super::intraday_settings_store::stored_daily_bar_clock;
use super::intraday_store::{
    read_tick_partition, tick_partition_names, tick_partition_path, INTRADAY_ROOT_DIR,
    INTRADAY_TICKS_DIR, TICK_FILE_EXTENSION,
};
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::intraday_time::{
    intraday_bar_bounds_us, is_visible, trading_day, BarSource, IntradaySettings, SessionFilter,
    TimeFrame, TimeFrameUnit, TradingDay,
};
use super::live_ticks_recent::LiveTicks;
use super::storage_paths;

/// The version of the request and of the response.
pub const INTRADAY_HISTORY_VERSION: u16 = 1;
/// The most bars one page holds.
pub const MAX_INTRADAY_PAGE_BARS: usize = 4_096;
/// The most stored records, trades or 1-minute bars, one request reads.
pub const MAX_INTRADAY_REQUEST_RECORDS: u64 = 2_000_000;
/// The four bytes that open the response sent to the chart.
pub const INTRADAY_HISTORY_MAGIC: &[u8; 4] = b"IBPI";
/// The size of one bar in the response sent to the chart.
pub const INTRADAY_HISTORY_ROW_BYTES: u16 = 72;
const INTRADAY_HISTORY_HEADER_BYTES: u32 = 24;
/// On the last Renko brick of a page: the price has not reached its end yet.
pub const BRICK_FLAG_UNFINISHED: u32 = 1 << 16;

/// What a chart asks for.
#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradayHistoryInput {
    pub version: u16,
    pub symbol: String,
    pub exchange: String,
    /// A tick, second, minute, hour or range time frame as text: `100t`,
    /// `30s`, `5m`, `2h`, `10r`.
    pub time_frame: String,
    /// The start of the range. Inclusive, UTC microseconds.
    pub from_us: i64,
    /// The end of the range. Exclusive, UTC microseconds.
    pub to_us: i64,
    /// The most bars wanted on this page: 1 to 4,096.
    pub limit: usize,
    /// The continuation of the page before this one. Left out on the first request.
    pub before: Option<String>,
    /// Renko bricks from every price in place of the bars of the time frame.
    #[serde(default)]
    pub renko: Option<RenkoInput>,
}

/// One bar of a page. Prices and sizes are the stored whole numbers: divide a
/// price by the page's price scale and a size by its size scale.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct IntradayHistoryBar {
    /// Inclusive, UTC microseconds. For a tick bar and a range bar, the time
    /// of its first trade.
    pub start_us: i64,
    /// For a second, minute or hour bar: exclusive, UTC microseconds. For a
    /// tick bar and a range bar: the time of its last trade.
    pub end_us: i64,
    pub open: i64,
    pub high: i64,
    pub low: i64,
    pub close: i64,
    pub volume: u64,
    /// For a Renko brick: its number among the bricks of its trading day.
    pub open_interest: u64,
    pub trade_count: u32,
    /// The flags of the 1-minute bar file: built from ticks, imported, and
    /// whether the spike filter left a trade out of the prices. Also
    /// `BRICK_FLAG_UNFINISHED`.
    pub flags: u32,
}

/// Which store a page was built from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradayHistorySource {
    Ticks,
    MinuteBars,
}

/// Why a page ended where it did.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradayHistoryStop {
    /// The range holds no older bar.
    End,
    /// The page is full and an older bar exists.
    Bars,
    /// The request reached the most records it may read.
    Records,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayHistoryPageInfo {
    pub version: u16,
    /// What to send as `before` to get the next older page. `None` when the
    /// range holds no older bar.
    pub next_before: Option<String>,
    pub stopped_by: IntradayHistoryStop,
}

/// What the spike filter did to the bars of a page.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradaySpikeFilterSummary {
    /// The database's setting: `off`, or the threshold like `100bp`.
    pub setting: String,
    /// Bars on this page with at least one trade left out of their prices.
    pub bars_affected: u32,
    /// Trades left out of the prices of this page's bars and of the bars it
    /// dropped. `None` for minute and hour bars: the 1-minute bar file does
    /// not hold the count.
    pub trades_left_out: Option<u64>,
    /// Bars this page does not hold because the filter left out every trade
    /// in them. `None` for minute and hour bars.
    pub bars_dropped: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayRenkoInfo {
    /// The box size of the newest day, to divide by the price scale. `None` on
    /// a page that goes on behind another one.
    pub box_size: Option<i64>,
}

/// Everything a page says besides its bars.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradayHistoryMetadata {
    pub version: u16,
    pub requested_symbol: String,
    pub requested_exchange: String,
    /// The time frame the bars were built for, in its one form: `60m` is `1h`.
    pub time_frame: String,
    pub source: IntradayHistorySource,
    pub bar_count: usize,
    /// `None` when the symbol has no intraday file.
    pub price_scale: Option<u32>,
    pub size_scale: Option<u32>,
    /// The finest time frame the symbol's stored data can show: `1t` when it
    /// has ticks, else `1s` when it has 1-second bars, `1m` when it has only
    /// 1-minute bars, `None` when it has none of them.
    pub finest_time_frame: Option<String>,
    pub spike_filter: IntradaySpikeFilterSummary,
    /// Stored records this request read: trades, or 1-minute bars.
    pub records_read: u64,
    /// Months this page looked at whose 1-minute bar file is missing or was
    /// not built from today's ticks with today's spike filter. A read never
    /// rebuilds one. Always zero for tick and second time frames.
    pub bar_months_not_current: u32,
    /// Only for Renko bricks.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub renko: Option<IntradayRenkoInfo>,
    pub history_page: IntradayHistoryPageInfo,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IntradayHistoryPage {
    pub metadata: IntradayHistoryMetadata,
    /// In time order, oldest first.
    pub bars: Vec<IntradayHistoryBar>,
}

/// The limits one request works within.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct IntradayHistoryLimits {
    pub max_page_bars: usize,
    pub max_records: u64,
}

impl IntradayHistoryLimits {
    pub const CONTRACT: IntradayHistoryLimits = IntradayHistoryLimits {
        max_page_bars: MAX_INTRADAY_PAGE_BARS,
        max_records: MAX_INTRADAY_REQUEST_RECORDS,
    };
}

/// Where a page stops and the next one goes on: the bars before `bound_us`.
/// For a tick or range time frame with an `index` above zero: the bars of
/// the trading day that starts at `bound_us` with a number below `index`, and
/// every bar of the days before it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Position {
    bound_us: i64,
    index: u64,
}

/// A checked request.
struct Request {
    time_frame: TimeFrame,
    time_frame_text: String,
    from_us: i64,
    to_us: i64,
    /// A second, minute or hour bar is read when its start is below this.
    start_upper_us: i64,
    /// What a continuation of this request must carry: the settings that
    /// decide where bars are cut, and whose bars they are.
    context: u32,
    /// The symbol's price step in 0.00000001 units, for a range time frame.
    price_step: Option<u64>,
    /// How the size of Renko bricks is found, when bricks are asked for.
    renko: Option<BrickSize>,
}

/// Tick bars and range bars are numbered from the first trade of a trading
/// day. Every other intraday bar starts at a time on the clock.
fn counted_from_day_start(time_frame: TimeFrame) -> bool {
    matches!(
        time_frame.unit(),
        TimeFrameUnit::Tick | TimeFrameUnit::Range
    )
}

fn cursor_text(request: &Request, position: Position) -> String {
    format!(
        "{INTRADAY_HISTORY_VERSION}:{}:{:08x}:{}:{}",
        request.time_frame_text, request.context, position.bound_us, position.index
    )
}

fn parse_cursor(
    text: &str,
    time_frame: TimeFrame,
    is_counted: bool,
    context: u32,
    clock: &DailyBarClock,
) -> Result<Position, String> {
    let unusable = || {
        format!("The continuation {text:?} does not belong to this request. Read again from the newest page.")
    };
    let parts: Vec<&str> = text.split(':').collect();
    let [version, frame, stamp, bound, index] = parts.as_slice() else {
        return Err(unusable());
    };
    if *version != INTRADAY_HISTORY_VERSION.to_string()
        || *frame != time_frame.to_text()
        || *stamp != format!("{context:08x}")
    {
        return Err(unusable());
    }
    let bound_us = bound.parse::<i64>().map_err(|_| unusable())?;
    let index_number = index.parse::<u64>().map_err(|_| unusable())?;
    // One form only: `+5` and `05` are refused, like any other changed text.
    if bound_us.to_string() != *bound
        || index_number.to_string() != *index
        || utc_day_number(bound_us).is_err()
        || (index_number > 0 && !is_counted)
    {
        return Err(unusable());
    }
    // Tick bars, range bars and bricks are numbered inside a trading day, so their
    // continuation always stands on the start of one. Any other continuation
    // stands on the start of a bar.
    let (settings, pc_offset) = (&clock.settings, clock.pc_utc_offset_minutes);
    let on_a_start = if is_counted {
        trading_day(settings, pc_offset, bound_us).is_ok_and(|day| day.start_us == bound_us)
    } else {
        intraday_bar_bounds_us(settings, pc_offset, time_frame, bound_us)
            .is_ok_and(|(start_us, _)| start_us == bound_us)
    };
    if !on_a_start {
        return Err(unusable());
    }
    Ok(Position {
        bound_us,
        index: index_number,
    })
}

/// A record a bar is built from: one trade, or one 1-minute bar.
trait Piece {
    fn time_us(&self) -> i64;
    fn add_to(&self, bar: &mut OpenBar) -> Result<(), String>;
}

/// One trade of a trading day, with what the spike filter says about it.
#[derive(Debug, Clone, Copy)]
struct DayTick {
    time_us: i64,
    price: i64,
    size: u64,
    left_out: bool,
}

/// A bar while its records are added.
#[derive(Debug, Default)]
struct OpenBar {
    /// Open, high, low, close. `None` while every record so far was left out.
    prices: Option<(i64, i64, i64, i64)>,
    volume: u64,
    open_interest: u64,
    trade_count: u32,
    flags: u32,
    left_out: u64,
}

impl OpenBar {
    fn add_size(&mut self, size: u64, trades: u32) -> Result<(), String> {
        self.volume = self
            .volume
            .checked_add(size)
            .ok_or("The volume of a bar is too large to read.")?;
        self.trade_count = self
            .trade_count
            .checked_add(trades)
            .ok_or("A bar has more trades than can be counted.")?;
        Ok(())
    }

    fn add_prices(&mut self, open: i64, high: i64, low: i64, close: i64) {
        self.prices = Some(match self.prices {
            None => (open, high, low, close),
            Some((first, highest, lowest, _)) => (first, highest.max(high), lowest.min(low), close),
        });
    }
}

impl Piece for DayTick {
    fn time_us(&self) -> i64 {
        self.time_us
    }

    /// As in the 1-minute bars built from ticks: a left-out trade counts in
    /// the volume and in the trade count, and not in the prices.
    fn add_to(&self, bar: &mut OpenBar) -> Result<(), String> {
        bar.add_size(self.size, 1)?;
        bar.flags |= BAR_FLAG_BUILT_FROM_TICKS;
        if self.left_out {
            bar.flags |= BAR_FLAG_SPIKE_FILTERED;
            bar.left_out += 1;
        } else {
            bar.add_prices(self.price, self.price, self.price, self.price);
        }
        Ok(())
    }
}

impl Piece for BarRecord {
    fn time_us(&self) -> i64 {
        self.start_us
    }

    /// A longer bar takes the last open interest and every flag of its minutes.
    fn add_to(&self, bar: &mut OpenBar) -> Result<(), String> {
        bar.add_size(self.volume, self.trade_count)?;
        bar.flags |= self.flags;
        bar.open_interest = self.open_interest;
        bar.add_prices(self.open, self.high, self.low, self.close);
        Ok(())
    }
}

/// The bars of a page while it is read, newest first.
struct PageBuilder {
    limit: usize,
    bars: Vec<IntradayHistoryBar>,
    /// Where the oldest bar of the page stands.
    oldest: Option<Position>,
    bars_affected: u32,
    trades_left_out: u64,
    bars_dropped: u32,
    /// What dropped bars add once the page is full. The next page counts
    /// them when there is one; this page counts them when there is none.
    later_trades_left_out: u64,
    later_bars_dropped: u32,
}

impl PageBuilder {
    fn new(limit: usize) -> PageBuilder {
        PageBuilder {
            limit,
            bars: Vec::new(),
            oldest: None,
            bars_affected: 0,
            trades_left_out: 0,
            bars_dropped: 0,
            later_trades_left_out: 0,
            later_bars_dropped: 0,
        }
    }

    /// Takes the next older bar. `false` means that the page is full and that
    /// this bar belongs to the next page.
    fn offer(&mut self, bar: OpenBar, start_us: i64, end_us: i64, position: Position) -> bool {
        let full = self.bars.len() == self.limit;
        let Some((open, high, low, close)) = bar.prices else {
            // Every trade of the bar was left out: there is no bar to show.
            if full {
                self.later_bars_dropped += 1;
                self.later_trades_left_out += bar.left_out;
            } else {
                self.bars_dropped += 1;
                self.trades_left_out += bar.left_out;
            }
            return true;
        };
        if full {
            return false;
        }
        if bar.flags & BAR_FLAG_SPIKE_FILTERED != 0 {
            self.bars_affected += 1;
        }
        self.trades_left_out += bar.left_out;
        self.bars.push(IntradayHistoryBar {
            start_us,
            end_us,
            open,
            high,
            low,
            close,
            volume: bar.volume,
            open_interest: bar.open_interest,
            trade_count: bar.trade_count,
            flags: bar.flags,
        });
        self.oldest = Some(position);
        true
    }

    /// The page has no next page that reads the bars dropped after it filled.
    fn count_later_drops(&mut self) {
        self.bars_dropped += self.later_bars_dropped;
        self.trades_left_out += self.later_trades_left_out;
    }
}

/// What reading one trading day did to the page.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Flow {
    /// The day is read; older days may hold more.
    Continue,
    /// The page is full and an older bar exists.
    Full,
    /// No older bar starts inside the range.
    RangeDone,
}

fn build<P: Piece>(pieces: &[P]) -> Result<OpenBar, String> {
    let mut bar = OpenBar::default();
    for piece in pieces {
        piece.add_to(&mut bar)?;
    }
    Ok(bar)
}

/// The bars of one trading day for a tick or range time frame, newest first.
/// The bars are counted from the first trade of the day that a chart shows:
/// bar `n` holds the trades from `first_trade_of(n)` up to
/// `first_trade_of(n + 1)`, and `first_trade_of(bar_total)` is the number of
/// trades.
fn emit_counted_bars(
    ticks: &[DayTick],
    bar_total: usize,
    first_trade_of: &dyn Fn(usize) -> usize,
    day: &TradingDay,
    request: &Request,
    index_limit: Option<u64>,
    page: &mut PageBuilder,
) -> Result<Flow, String> {
    // Bars are in time order, so the first bar that starts at or after a
    // time is found by halving.
    let first_from = |time_us: i64| {
        let (mut low, mut high) = (0, bar_total);
        while low < high {
            let middle = low + (high - low) / 2;
            if ticks[first_trade_of(middle)].time_us < time_us {
                low = middle + 1;
            } else {
                high = middle;
            }
        }
        low
    };
    let mut high = first_from(request.to_us);
    if let Some(limit) = index_limit {
        high = high.min(usize::try_from(limit).unwrap_or(usize::MAX));
    }
    let low = first_from(request.from_us);
    for index in (low..high).rev() {
        let trades = &ticks[first_trade_of(index)..first_trade_of(index + 1)];
        let position = Position {
            bound_us: day.start_us,
            index: index as u64,
        };
        let (first, last) = (trades[0].time_us, trades[trades.len() - 1].time_us);
        if !page.offer(build(trades)?, first, last, position) {
            return Ok(Flow::Full);
        }
    }
    Ok(if low > 0 || day.start_us <= request.from_us {
        Flow::RangeDone
    } else {
        Flow::Continue
    })
}

/// Tick bars: every `count` trades.
fn emit_tick_bars(
    ticks: &[DayTick],
    day: &TradingDay,
    request: &Request,
    index_limit: Option<u64>,
    page: &mut PageBuilder,
) -> Result<Flow, String> {
    let count = request.time_frame.count() as usize;
    let bar_total = ticks.len().div_ceil(count);
    let first_trade_of = |bar: usize| bar.saturating_mul(count).min(ticks.len());
    emit_counted_bars(
        ticks,
        bar_total,
        &first_trade_of,
        day,
        request,
        index_limit,
        page,
    )
}

/// Range bars: a bar is complete when its high minus its low reaches
/// `range`, in the units of the stored prices (`intraday_range.rs`).
fn emit_range_bars(
    ticks: &[DayTick],
    range: i64,
    day: &TradingDay,
    request: &Request,
    index_limit: Option<u64>,
    page: &mut PageBuilder,
) -> Result<Flow, String> {
    let starts = range_bar_starts(
        ticks
            .iter()
            .map(|tick| (!tick.left_out).then_some(tick.price)),
        range,
    );
    let first_trade_of = |bar: usize| starts.get(bar).copied().unwrap_or(ticks.len());
    emit_counted_bars(
        ticks,
        starts.len(),
        &first_trade_of,
        day,
        request,
        index_limit,
        page,
    )
}

/// The bars of one trading day for a second, minute or hour time frame,
/// newest first.
fn emit_time_bars<P: Piece>(
    pieces: &[P],
    day: &TradingDay,
    request: &Request,
    clock: &DailyBarClock,
    page: &mut PageBuilder,
) -> Result<Flow, String> {
    let mut position = pieces.partition_point(|piece| piece.time_us() < request.start_upper_us);
    while position > 0 {
        let (start_us, end_us) = intraday_bar_bounds_us(
            &clock.settings,
            clock.pc_utc_offset_minutes,
            request.time_frame,
            pieces[position - 1].time_us(),
        )?;
        if start_us < request.from_us {
            return Ok(Flow::RangeDone);
        }
        // The whole bar: its records at or after the end of the range too.
        let low = pieces.partition_point(|piece| piece.time_us() < start_us);
        let high = pieces.partition_point(|piece| piece.time_us() < end_us);
        let here = Position {
            bound_us: start_us,
            index: 0,
        };
        if !page.offer(build(&pieces[low..high])?, start_us, end_us, here) {
            return Ok(Flow::Full);
        }
        position = low;
    }
    Ok(if day.start_us <= request.from_us {
        Flow::RangeDone
    } else {
        Flow::Continue
    })
}

/// Whether a chart shows a record, following Filtering and Filter weekends.
/// The answer is the same for every time inside one minute.
struct Visibility {
    settings: IntradaySettings,
    shows_all: bool,
    last_minute: Option<(i64, bool)>,
}

impl Visibility {
    fn new(settings: IntradaySettings) -> Visibility {
        Visibility {
            settings,
            shows_all: settings.filtering == SessionFilter::Show24Hours
                && !settings.filter_weekends,
            last_minute: None,
        }
    }

    fn shows(&mut self, time_us: i64) -> Result<bool, String> {
        if self.shows_all {
            return Ok(true);
        }
        let minute = time_us.div_euclid(MICROS_PER_MINUTE);
        if let Some((_, shown)) = self.last_minute.filter(|(last, _)| *last == minute) {
            return Ok(shown);
        }
        let shown = is_visible(&self.settings, time_us)?;
        self.last_minute = Some((minute, shown));
        Ok(shown)
    }
}

/// A tick day file that is still to be read: its UTC day, its path and the
/// header it had when the request looked at it.
type PendingTickFile = (i64, std::path::PathBuf, IntradayHeader);

/// What a request does with the trades of one trading day.
enum TickDay {
    /// The trades of the day that a chart shows, in memory.
    Loaded(Vec<DayTick>),
    /// Reading the day's files would pass the request's limit. The page so
    /// far is good, and the next request starts at this day.
    NextRequest,
    /// The day's files hold more records than a request may load, and the
    /// request has read nothing yet: the day is read in parts.
    InParts(Vec<PendingTickFile>),
}

/// One tick day file in memory, with the spike filter's mark for every trade.
struct TickFile {
    day_number: i64,
    records: Vec<TickRecord>,
    left_out: Vec<bool>,
}

/// One day file of 1-second bars in memory.
struct SecondFile {
    day_number: i64,
    records: Vec<BarRecord>,
}

/// One 1-minute bar month file in memory.
struct BarFile {
    month_start_us: i64,
    records: Vec<BarRecord>,
}

/// The names in a folder. A missing folder has no names.
fn names_in(directory: &Path) -> Result<Vec<String>, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("Cannot read {}: {error}", directory.display())),
    };
    let mut names = Vec::new();
    for entry in entries {
        let entry =
            entry.map_err(|error| format!("Cannot read {}: {error}", directory.display()))?;
        if let Some(name) = entry.file_name().to_str() {
            names.push(name.to_string());
        }
    }
    Ok(names)
}

fn number(text: &str) -> Option<i64> {
    text.bytes()
        .all(|byte| byte.is_ascii_digit())
        .then(|| text.parse::<i64>().ok())
        .flatten()
}

/// The UTC day number of every tick day file of a symbol.
pub(crate) fn tick_file_days(
    database_folder: &Path,
    exchange: &str,
    symbol: &str,
) -> Result<BTreeSet<i64>, String> {
    let ticks = storage_paths::directory(
        database_folder,
        &[INTRADAY_ROOT_DIR, INTRADAY_TICKS_DIR, exchange, symbol],
    )?;
    let mut days = BTreeSet::new();
    for year in names_in(&ticks)? {
        if year.len() != 4 || number(&year).is_none() {
            continue;
        }
        for name in names_in(&ticks.join(&year))? {
            let Some(partition) = name.strip_suffix(&format!(".{TICK_FILE_EXTENSION}")) else {
                continue;
            };
            if partition.len() != 8 || !partition.starts_with(&year) {
                continue;
            }
            let (Some(year), Some(month), Some(day)) = (
                number(&partition[..4]),
                number(&partition[4..6]),
                number(&partition[6..]),
            ) else {
                continue;
            };
            if !(1..=12).contains(&month) || !(1..=31).contains(&day) {
                continue;
            }
            // A name like 20260231 is no day: it does not come back as itself.
            let day_number = days_from_civil(year, month, day);
            if tick_partition_names(day_number).is_ok_and(|(_, name)| name == partition) {
                days.insert(day_number);
            }
        }
    }
    Ok(days)
}

/// The stores of one symbol, read within one request's limit.
struct Store<'a> {
    database_folder: &'a Path,
    connection: &'a Connection,
    exchange: &'a str,
    symbol: &'a str,
    filter: SpikeFilter,
    max_records: u64,
    records_read: u64,
    scales: Option<(u32, u32)>,
    tick_days: BTreeSet<i64>,
    tick_months: BTreeSet<i64>,
    bar_months: BTreeSet<i64>,
    /// The days with 1-second bars of a broker. Empty for a time frame that
    /// does not read them.
    second_days: BTreeSet<i64>,
    /// The files of the trading day being read. Two days next to each other
    /// can share a file; it is read and counted once.
    tick_files: Vec<TickFile>,
    bar_files: Vec<BarFile>,
    second_files: Vec<SecondFile>,
    /// The ticks of a running feed that may not be in the files yet.
    live: Option<&'a LiveTicks>,
    /// Only for Renko bricks: the spike filter after the newest tick. Ticks that
    /// wait in it are in no brick yet.
    gate: Option<SpikeGate>,
    has_state_table: bool,
    bar_months_not_current: BTreeSet<i64>,
    visibility: Visibility,
}

impl<'a> Store<'a> {
    fn new(
        database_folder: &'a Path,
        connection: &'a Connection,
        exchange: &'a str,
        symbol: &'a str,
        clock: &DailyBarClock,
        filter: SpikeFilter,
        max_records: u64,
        reads_seconds: bool,
    ) -> Result<Store<'a>, String> {
        let tick_days = tick_file_days(database_folder, exchange, symbol)?;
        let mut tick_months = BTreeSet::new();
        for day_number in &tick_days {
            tick_months.insert(bar_partition_bounds_us(day_number * MICROS_PER_DAY)?.0);
        }
        // Looked up without creating it: a read never changes the database.
        let has_state_table = connection
            .query_row(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'intraday_partition_state'",
                [],
                |_| Ok(()),
            )
            .optional()
            .map_err(|error| format!("Cannot read the database's table list: {error}"))?
            .is_some();
        Ok(Store {
            database_folder,
            connection,
            exchange,
            symbol,
            filter,
            max_records,
            records_read: 0,
            scales: None,
            tick_days,
            tick_months,
            bar_months: bar_file_months(database_folder, exchange, symbol)?,
            second_days: if reads_seconds {
                second_file_days(database_folder, exchange, symbol)?
            } else {
                BTreeSet::new()
            },
            tick_files: Vec::new(),
            bar_files: Vec::new(),
            second_files: Vec::new(),
            live: None,
            gate: None,
            has_state_table,
            bar_months_not_current: BTreeSet::new(),
            visibility: Visibility::new(clock.settings),
        })
    }

    /// Reads the files together with the newest ticks of a running feed.
    fn take_in(&mut self, live: &'a LiveTicks) -> Result<(), String> {
        for tick in &live.ticks {
            self.tick_days
                .insert(tick.time_us.div_euclid(MICROS_PER_DAY));
            self.bar_months
                .insert(bar_partition_bounds_us(tick.time_us)?.0);
        }
        self.live = Some(live);
        Ok(())
    }

    /// The ticks of a UTC day from its file, with the live ones.
    fn with_live(
        &mut self,
        day_number: i64,
        stored: Vec<TickRecord>,
    ) -> Result<Vec<TickRecord>, String> {
        let Some(live) = self.live else {
            return Ok(stored);
        };
        let (start_us, end_us) = (
            day_number * MICROS_PER_DAY,
            (day_number + 1) * MICROS_PER_DAY,
        );
        if !live.has_any(start_us, end_us) {
            return Ok(stored);
        }
        let scales = (live.price_scale, live.size_scale);
        if *self.scales.get_or_insert(scales) != scales {
            return Err("The live ticks have other decimals than the stored ones.".to_string());
        }
        Ok(live.joined_with(stored, start_us, end_us))
    }

    /// A brick that is there never goes away. So the newest price waits when it is
    /// far from the one before it, until the next ones show whether it is wrong.
    fn hold_back(&mut self, day_number: i64, mut ticks: Vec<TickRecord>) -> Vec<TickRecord> {
        let is_newest = self.tick_days.last() == Some(&day_number);
        if let Some(gate) = self.gate.as_mut().filter(|_| is_newest) {
            *gate = SpikeGate::new(self.filter);
            for tick in &ticks {
                gate.push(*tick, &mut |_, _| {});
            }
            ticks.truncate(ticks.len() - gate.waiting());
        }
        ticks
    }

    /// The 1-minute bars of a month, where the minutes that the feed still
    /// changes are built from their ticks, as the next save will build them.
    fn with_live_minutes(
        &mut self,
        month_start_us: i64,
        stored: Vec<BarRecord>,
    ) -> Result<Vec<BarRecord>, String> {
        let Some(live) = self.live else {
            return Ok(stored);
        };
        let (start_us, end_us) = bar_partition_bounds_us(month_start_us)?;
        let days: BTreeSet<i64> = live
            .ticks
            .iter()
            .filter(|tick| (start_us..end_us).contains(&tick.time_us))
            .map(|tick| tick.time_us.div_euclid(MICROS_PER_DAY))
            .collect();
        if days.is_empty() {
            return Ok(stored);
        }
        let partial = partial_minutes(
            self.connection,
            self.exchange,
            self.symbol,
            start_us,
            end_us,
        )?;
        let mut bars: BTreeMap<i64, BarRecord> =
            stored.into_iter().map(|bar| (bar.start_us, bar)).collect();
        for day_number in days {
            let path =
                tick_partition_path(self.database_folder, self.exchange, self.symbol, day_number)?;
            let of_file = match read_tick_partition(&path)? {
                Some((header, records)) => {
                    self.note_scales(&header)?;
                    records
                }
                None => Vec::new(),
            };
            let ticks = self.with_live(day_number, of_file)?;
            let built = build_minute_bars(&ticks, self.filter)?.bars;
            for bar in built.into_iter().filter(|bar| bar.start_us >= live.from_us) {
                let keeps = |there: &BarRecord| {
                    there.flags & BAR_FLAG_BUILT_FROM_TICKS == 0 && partial.contains(&bar.start_us)
                };
                if !bars.get(&bar.start_us).is_some_and(keeps) {
                    bars.insert(bar.start_us, bar);
                }
            }
        }
        Ok(bars.into_values().collect())
    }

    fn belongs(&self, header: &IntradayHeader, store: IntradayStore, start_us: i64) -> bool {
        header.store == store
            && header.spec.symbol == self.symbol
            && header.spec.exchange == self.exchange
            && header.spec.partition_start_us == start_us
    }

    fn misplaced(&self, path: &Path, header: &IntradayHeader) -> String {
        if header.spec.symbol == self.symbol && header.spec.exchange == self.exchange {
            return format!(
                "The file {} does not belong where it is stored: it holds another day or month of {} on {}.",
                path.display(),
                header.spec.symbol,
                header.spec.exchange
            );
        }
        format!(
            "The file {} does not belong where it is stored: it is for {} on {}.",
            path.display(),
            header.spec.symbol,
            header.spec.exchange
        )
    }

    /// One symbol keeps one price scale and one size scale.
    fn note_scales(&mut self, header: &IntradayHeader) -> Result<(), String> {
        let scales = (header.spec.price_scale, header.spec.size_scale);
        if *self.scales.get_or_insert(scales) != scales {
            return Err(format!(
                "{} on {} has files stored with different price or size decimals. They cannot be read together.",
                self.symbol, self.exchange
            ));
        }
        Ok(())
    }

    /// Whether 1-minute bar files with this many records may be read now.
    /// `total` counts every file the trading day needs, `fresh` those not yet
    /// in memory.
    fn admits(&self, total: u64, fresh: u64, what: &str) -> Result<bool, String> {
        if total > self.max_records {
            if self.records_read > 0 {
                // The page so far is good. The next request starts at this
                // day and says what is wrong with it.
                return Ok(false);
            }
            return Err(format!(
                "{} on {} has {total} {what} in the files of one day. One read loads at most {}, so this time frame cannot be read for that day yet. A longer time frame can.",
                self.symbol, self.exchange, self.max_records
            ));
        }
        Ok(self.records_read + fresh <= self.max_records)
    }

    /// The newest file that starts before `bound_us`, as its `[start, end)`.
    fn newest_file_before(
        &mut self,
        source: BarSource,
        bound_us: i64,
        from_us: i64,
    ) -> Result<Option<(i64, i64)>, String> {
        if source == BarSource::Ticks {
            let last = (bound_us - 1).div_euclid(MICROS_PER_DAY);
            let newest_of = |days: &BTreeSet<i64>| days.range(..=last).next_back().copied();
            let newest = newest_of(&self.tick_days).max(newest_of(&self.second_days));
            return Ok(newest.map(|day| (day * MICROS_PER_DAY, (day + 1) * MICROS_PER_DAY)));
        }
        let newest = self.bar_months.range(..bound_us).next_back().copied();
        // A month between here and that file that has ticks and no bar file
        // has bars waiting to be built.
        let after = newest.map_or(i64::MIN, |month| month + 1);
        for &month in self.tick_months.range(after..bound_us) {
            if bar_partition_bounds_us(month)?.1 > from_us && !self.bar_months.contains(&month) {
                self.bar_months_not_current.insert(month);
            }
        }
        newest.map(bar_partition_bounds_us).transpose()
    }

    /// The trades of one trading day that a chart shows, when its files fit
    /// in what is left of the request's limit.
    fn load_tick_day(&mut self, day: &TradingDay) -> Result<TickDay, String> {
        let first = day.start_us.div_euclid(MICROS_PER_DAY);
        let last = (day.end_us - 1).div_euclid(MICROS_PER_DAY);
        let needed: Vec<i64> = self.tick_days.range(first..=last).copied().collect();
        self.tick_files
            .retain(|file| needed.contains(&file.day_number));
        let (mut total, mut fresh) = (0_u64, 0_u64);
        let mut to_read = Vec::new();
        let mut only_live = Vec::new();
        for &day_number in &needed {
            if let Some(file) = self
                .tick_files
                .iter()
                .find(|file| file.day_number == day_number)
            {
                total += file.records.len() as u64;
                continue;
            }
            let path =
                tick_partition_path(self.database_folder, self.exchange, self.symbol, day_number)?;
            let header = match read_partition_header(&path)? {
                Some(header) => header,
                None if self.live.is_some() => {
                    only_live.push(day_number);
                    continue;
                }
                None => return Err(format!("The tick file {} is gone.", path.display())),
            };
            total += header.record_count;
            fresh += header.record_count;
            to_read.push((day_number, path, header));
        }
        if total > self.max_records {
            if self.records_read > 0 {
                // The page so far is good. The day gets a request of its own.
                return Ok(TickDay::NextRequest);
            }
            if self.live.is_some() {
                return Err("The day has too many ticks to follow each price.".to_string());
            }
            // Nothing is in memory yet, so every file of the day is in `to_read`.
            return Ok(TickDay::InParts(to_read));
        }
        if self.records_read + fresh > self.max_records {
            return Ok(TickDay::NextRequest);
        }
        for (day_number, path, expected) in to_read {
            let (header, records) = read_tick_partition(&path)?
                .ok_or_else(|| format!("The tick file {} is gone.", path.display()))?;
            if header != expected {
                return Err(format!(
                    "The tick file {} changed while it was read. Read again.",
                    path.display()
                ));
            }
            if !self.belongs(&header, IntradayStore::Ticks, day_number * MICROS_PER_DAY) {
                return Err(self.misplaced(&path, &header));
            }
            self.note_scales(&header)?;
            self.records_read += header.record_count;
            let records = self.with_live(day_number, records)?;
            let records = self.hold_back(day_number, records);
            // The filter runs over the whole UTC day, as it does when the
            // 1-minute bars are built, so both mark the same trades.
            let left_out = spike_marks(&records, self.filter);
            self.tick_files.push(TickFile {
                day_number,
                records,
                left_out,
            });
        }
        for day_number in only_live {
            let records = self.with_live(day_number, Vec::new())?;
            let records = self.hold_back(day_number, records);
            let left_out = spike_marks(&records, self.filter);
            self.tick_files.push(TickFile {
                day_number,
                records,
                left_out,
            });
        }
        self.tick_files.sort_by_key(|file| file.day_number);
        let mut ticks = Vec::new();
        for file in &self.tick_files {
            let low = file
                .records
                .partition_point(|record| record.time_us < day.start_us);
            let high = file
                .records
                .partition_point(|record| record.time_us < day.end_us);
            for index in low..high {
                let record = &file.records[index];
                if self.visibility.shows(record.time_us)? {
                    ticks.push(DayTick {
                        time_us: record.time_us,
                        price: record.price,
                        size: record.size,
                        left_out: file.left_out[index],
                    });
                }
            }
        }
        Ok(TickDay::Loaded(ticks))
    }

    /// The 1-second bars of one trading day that a chart shows, with how many
    /// were read for it, or `None` when they belong to the next request. The
    /// caller adds them to the records read: the ticks of the day are looked
    /// at first, and a day whose ticks are too many needs a request that has
    /// read nothing yet. They are few beside those, one for each second.
    fn load_past_seconds(
        &mut self,
        day: &TradingDay,
    ) -> Result<Option<(PastSeconds, u64)>, String> {
        let first = day.start_us.div_euclid(MICROS_PER_DAY);
        let last = (day.end_us - 1).div_euclid(MICROS_PER_DAY);
        let needed: Vec<i64> = self.second_days.range(first..=last).copied().collect();
        self.second_files
            .retain(|file| needed.contains(&file.day_number));
        let mut to_read = Vec::new();
        for &day_number in &needed {
            let is_it = |file: &SecondFile| file.day_number == day_number;
            if !self.second_files.iter().any(is_it) {
                let (folder, exchange) = (self.database_folder, self.exchange);
                let path = second_partition_path(folder, exchange, self.symbol, day_number)?;
                let header = read_partition_header(&path)?
                    .ok_or_else(|| format!("The bar file {} is gone.", path.display()))?;
                to_read.push((day_number, path, header));
            }
        }
        let fresh = to_read.iter().map(|(.., header)| header.record_count).sum();
        if self.records_read > 0 && self.records_read + fresh > self.max_records {
            return Ok(None);
        }
        for (day_number, path, expected) in to_read {
            let (header, records) = read_second_partition(&path)?
                .ok_or_else(|| format!("The bar file {} is gone.", path.display()))?;
            if header != expected {
                return Err(format!(
                    "The bar file {} changed while it was read. Read again.",
                    path.display()
                ));
            }
            if !self.belongs(&header, IntradayStore::Bars1s, day_number * MICROS_PER_DAY) {
                return Err(self.misplaced(&path, &header));
            }
            self.note_scales(&header)?;
            self.second_files.push(SecondFile {
                day_number,
                records,
            });
        }
        self.second_files.sort_by_key(|file| file.day_number);
        let mut bars = Vec::new();
        for record in self.second_files.iter().flat_map(|file| &file.records) {
            if (day.start_us..day.end_us).contains(&record.start_us)
                && self.visibility.shows(record.start_us)?
            {
                bars.push(*record);
            }
        }
        let partial = if bars.is_empty() {
            BTreeSet::new()
        } else {
            let (start_us, end_us) = (day.start_us, day.end_us);
            partial_minutes(
                self.connection,
                self.exchange,
                self.symbol,
                start_us,
                end_us,
            )?
        };
        Ok(Some((PastSeconds::new(bars, partial), fresh)))
    }

    /// Whether a month's bar file is the one its row describes, built from
    /// today's ticks with today's spike filter: the test a refresh uses to
    /// leave a file as it is.
    fn bar_month_is_current(
        &self,
        month_start_us: i64,
        header: &IntradayHeader,
    ) -> Result<bool, String> {
        let tick_headers = tick_headers_of_month(
            self.database_folder,
            self.exchange,
            self.symbol,
            month_start_us,
        )?;
        let fingerprint = tick_fingerprint(&tick_headers)?;
        let filter_text = (!tick_headers.is_empty()).then(|| self.filter.to_text());
        if !self.has_state_table {
            return Ok(false);
        }
        let stored = read_sourced_partition_state(
            self.connection,
            self.exchange,
            self.symbol,
            PARTITION_STORE_BARS,
            &bar_partition_name(month_start_us)?,
        )?;
        Ok(stored.is_some_and(|stored| {
            stored.state.record_count == header.record_count
                && stored.state.crc32 == header.records_crc32
                && stored.state.price_scale == header.spec.price_scale
                && stored.state.size_scale == header.spec.size_scale
                && stored.source_fingerprint.as_deref() == Some(fingerprint.as_str())
                && stored.spike_filter == filter_text
        }))
    }

    /// The 1-minute bars of one trading day that a chart shows, or `None`
    /// when reading their files would pass the request's limit.
    fn load_minute_day(&mut self, day: &TradingDay) -> Result<Option<Vec<BarRecord>>, String> {
        let first = bar_partition_bounds_us(day.start_us)?.0;
        let last = bar_partition_bounds_us(day.end_us - 1)?.0;
        let needed: Vec<i64> = self.bar_months.range(first..=last).copied().collect();
        self.bar_files
            .retain(|file| needed.contains(&file.month_start_us));
        let (mut total, mut fresh) = (0_u64, 0_u64);
        let mut to_read = Vec::new();
        for &month_start_us in &needed {
            if let Some(file) = self
                .bar_files
                .iter()
                .find(|file| file.month_start_us == month_start_us)
            {
                total += file.records.len() as u64;
                continue;
            }
            let path = bar_partition_path(
                self.database_folder,
                self.exchange,
                self.symbol,
                month_start_us,
            )?;
            let header = match read_partition_header(&path)? {
                Some(header) => header,
                None if self.live.is_some() => {
                    let records = self.with_live_minutes(month_start_us, Vec::new())?;
                    self.bar_files.push(BarFile {
                        month_start_us,
                        records,
                    });
                    continue;
                }
                None => return Err(format!("The bar file {} is gone.", path.display())),
            };
            total += header.record_count;
            fresh += header.record_count;
            to_read.push((month_start_us, path, header));
        }
        if !self.admits(total, fresh, "1-minute bars")? {
            return Ok(None);
        }
        for (month_start_us, path, expected) in to_read {
            let (header, records) = read_bar_partition(&path)?
                .ok_or_else(|| format!("The bar file {} is gone.", path.display()))?;
            if header != expected {
                return Err(format!(
                    "The bar file {} changed while it was read. Read again.",
                    path.display()
                ));
            }
            if !self.belongs(&header, IntradayStore::Bars1m, month_start_us) {
                return Err(self.misplaced(&path, &header));
            }
            self.note_scales(&header)?;
            self.records_read += header.record_count;
            if !self.bar_month_is_current(month_start_us, &header)? {
                self.bar_months_not_current.insert(month_start_us);
            }
            let records = self.with_live_minutes(month_start_us, records)?;
            self.bar_files.push(BarFile {
                month_start_us,
                records,
            });
        }
        self.bar_files.sort_by_key(|file| file.month_start_us);
        let mut bars = Vec::new();
        for file in &self.bar_files {
            let low = file
                .records
                .partition_point(|record| record.start_us < day.start_us);
            let high = file
                .records
                .partition_point(|record| record.start_us < day.end_us);
            for record in &file.records[low..high] {
                if self.visibility.shows(record.start_us)? {
                    bars.push(*record);
                }
            }
        }
        Ok(Some(bars))
    }

    /// The scales of the symbol when the request read no file: those of its
    /// newest file.
    fn newest_scales(&self) -> Result<Option<(u32, u32)>, String> {
        let mut paths = Vec::new();
        if let Some(&day_number) = self.tick_days.last() {
            paths.push(tick_partition_path(
                self.database_folder,
                self.exchange,
                self.symbol,
                day_number,
            )?);
        }
        if let Some(&day_number) = self.second_days.last() {
            paths.push(second_partition_path(
                self.database_folder,
                self.exchange,
                self.symbol,
                day_number,
            )?);
        }
        if let Some(&month_start_us) = self.bar_months.last() {
            paths.push(bar_partition_path(
                self.database_folder,
                self.exchange,
                self.symbol,
                month_start_us,
            )?);
        }
        for path in paths {
            if let Some(header) = read_partition_header(&path)? {
                return Ok(Some((header.spec.price_scale, header.spec.size_scale)));
            }
        }
        Ok(None)
    }
}

/// Reads one page with the stored settings: the Intraday settings of the
/// symbol's exchange name, or the database's when it has no copy of its own,
/// and the database's spike filter.
pub fn read_intraday_history(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayHistoryInput,
) -> Result<IntradayHistoryPage, String> {
    let exchange = normalize_name(&input.exchange);
    validate_exchange(&exchange)?;
    let clock = stored_daily_bar_clock(
        connection,
        &exchange,
        crate::runtime::pc_utc_offset_minutes(),
    )?;
    let filter = read_spike_filter(connection)?;
    read_intraday_history_with(
        database_folder,
        connection,
        input,
        &clock,
        filter,
        IntradayHistoryLimits::CONTRACT,
    )
}

/// Reads one page with a given clock, spike filter and limits.
pub(crate) fn read_intraday_history_with(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayHistoryInput,
    clock: &DailyBarClock,
    filter: SpikeFilter,
    limits: IntradayHistoryLimits,
) -> Result<IntradayHistoryPage, String> {
    read_page(
        database_folder,
        connection,
        input,
        clock,
        filter,
        limits,
        None,
    )
    .map(|(page, _)| page)
}

/// Reads one page as it will be after the ticks of a running feed are saved.
/// Renko bricks come with what the next ticks are added to.
pub(super) fn read_live_intraday_history(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayHistoryInput,
    clock: &DailyBarClock,
    filter: SpikeFilter,
    live: &LiveTicks,
) -> Result<(IntradayHistoryPage, Option<BricksGoOn>), String> {
    let limits = IntradayHistoryLimits::CONTRACT;
    read_page(
        database_folder,
        connection,
        input,
        clock,
        filter,
        limits,
        Some(live),
    )
}

fn read_page(
    database_folder: &Path,
    connection: &Connection,
    input: &IntradayHistoryInput,
    clock: &DailyBarClock,
    filter: SpikeFilter,
    limits: IntradayHistoryLimits,
    live: Option<&LiveTicks>,
) -> Result<(IntradayHistoryPage, Option<BricksGoOn>), String> {
    if input.version != INTRADAY_HISTORY_VERSION
        || !(1..=limits.max_page_bars).contains(&input.limit)
    {
        return Err("Unsupported intraday history page version or size.".to_string());
    }
    let symbol = normalize_name(&input.symbol);
    let exchange = normalize_name(&input.exchange);
    validate_symbol(&symbol)?;
    validate_exchange(&exchange)?;
    let time_frame = TimeFrame::parse(&input.time_frame)?.normalized();
    let source = match time_frame.source() {
        BarSource::Ticks => IntradayHistorySource::Ticks,
        BarSource::MinuteBars => IntradayHistorySource::MinuteBars,
        BarSource::DailyFile => {
            return Err(format!(
                "Time frame {} is not an intraday time frame. Day and longer time frames are read with the daily history.",
                time_frame.to_text()
            ));
        }
    };
    clock.settings.validate()?;
    utc_day_number(input.from_us)
        .and_then(|_| utc_day_number(input.to_us))
        .map_err(|error| format!("The range cannot be read. {error}"))?;
    let renko = input.renko.as_ref().map(BrickSize::parse).transpose()?;
    if renko.is_some() && source != IntradayHistorySource::Ticks {
        return Err(format!(
            "Renko from every price needs a time frame in ticks, seconds or ranges, not {}.",
            time_frame.to_text()
        ));
    }
    // Range bars need the symbol's price step. A read never guesses one.
    let price_step = if time_frame.unit() == TimeFrameUnit::Range && renko.is_none() {
        Some(
            read_price_step(connection, &exchange, &symbol)?.ok_or_else(|| {
                format!("{symbol} on {exchange} has no price step yet. Range bars need one.")
            })?,
        )
    } else {
        None
    };
    // A continuation of range bars also belongs to one price step.
    let step_text = price_step.map(format_price_step).unwrap_or_default();
    let size_text = renko.map(|size| format!("|renko {}", size.to_text()));
    let context = crc32(
        format!(
            "{:?}|{}|{exchange}|{symbol}{}{step_text}{}",
            clock.settings,
            clock.pc_utc_offset_minutes,
            if price_step.is_some() { "|" } else { "" },
            size_text.unwrap_or_default()
        )
        .as_bytes(),
    );
    let is_counted = renko.is_some() || counted_from_day_start(time_frame);
    let cursor = input
        .before
        .as_deref()
        .map(|text| parse_cursor(text, time_frame, is_counted, context, clock))
        .transpose()?;
    // A bar belongs to the range by its start. A second, minute or hour bar
    // that starts before the end of the range can hold all of its records at
    // or after that end, so records are read up to the end of the bar that
    // holds the last moment of the range.
    let range_upper_us = if is_counted || input.to_us <= input.from_us {
        input.to_us
    } else {
        let (_, end_us) = intraday_bar_bounds_us(
            &clock.settings,
            clock.pc_utc_offset_minutes,
            time_frame,
            input.to_us - 1,
        )?;
        end_us
    };
    // A continuation that stands at or after the end of the range adds
    // nothing: the end of the range is the nearer bound.
    let cursor = cursor.filter(|cursor| cursor.bound_us < input.to_us);
    let bound_us = cursor.map_or(range_upper_us, |cursor| cursor.bound_us);
    let request = Request {
        time_frame,
        time_frame_text: time_frame.to_text(),
        from_us: input.from_us,
        to_us: input.to_us,
        start_upper_us: bound_us,
        context,
        price_step,
        renko,
    };
    let mut store = Store::new(
        database_folder,
        connection,
        &exchange,
        &symbol,
        clock,
        filter,
        limits.max_records,
        time_frame.unit() == TimeFrameUnit::Second,
    )?;
    if let Some(live) = live {
        store.take_in(live)?;
    }
    store.gate = request.renko.map(|_| SpikeGate::new(filter));
    let mut page = PageBuilder::new(input.limit);
    let mut bricks = None;
    let (stopped_by, resume) = match request.renko {
        Some(size) => {
            let read = renko::read_bricks(
                &mut store, &request, size, clock, cursor, bound_us, &mut page,
            )?;
            bricks = read.go_on;
            (read.stopped_by, read.resume)
        }
        None => read_days(&mut store, &request, clock, cursor, bound_us, &mut page)?,
    };
    if stopped_by != IntradayHistoryStop::Bars {
        page.count_later_drops();
    }
    let next_before = match stopped_by {
        IntradayHistoryStop::End => None,
        IntradayHistoryStop::Bars => page.oldest.map(|oldest| cursor_text(&request, oldest)),
        IntradayHistoryStop::Records => Some(cursor_text(&request, resume)),
    };
    let scales = match store.scales {
        Some(scales) => Some(scales),
        None => store.newest_scales()?,
    };
    let finest_time_frame = if !store.tick_days.is_empty() {
        Some(TimeFrame::new(1, TimeFrameUnit::Tick)?.to_text())
    } else if !second_file_days(database_folder, &exchange, &symbol)?.is_empty() {
        Some(TimeFrame::new(1, TimeFrameUnit::Second)?.to_text())
    } else if !store.bar_months.is_empty() {
        Some(TimeFrame::new(1, TimeFrameUnit::Minute)?.to_text())
    } else {
        None
    };
    let from_ticks = source == IntradayHistorySource::Ticks;
    let mut bars = page.bars;
    bars.reverse();
    let page = IntradayHistoryPage {
        metadata: IntradayHistoryMetadata {
            version: INTRADAY_HISTORY_VERSION,
            requested_symbol: symbol.clone(),
            requested_exchange: exchange.clone(),
            time_frame: request.time_frame_text.clone(),
            source,
            bar_count: bars.len(),
            price_scale: match (scales, request.renko) {
                (Some((price_scale, _)), Some(_)) => {
                    Some(BrickUnits::new(price_scale)?.price_scale)
                }
                (scales, _) => scales.map(|(price_scale, _)| price_scale),
            },
            size_scale: scales.map(|(_, size_scale)| size_scale),
            finest_time_frame,
            spike_filter: IntradaySpikeFilterSummary {
                setting: filter.to_text(),
                bars_affected: page.bars_affected,
                trades_left_out: from_ticks.then_some(page.trades_left_out),
                bars_dropped: from_ticks.then_some(page.bars_dropped),
            },
            records_read: store.records_read,
            bar_months_not_current: store.bar_months_not_current.len() as u32,
            renko: request.renko.map(|_| IntradayRenkoInfo {
                box_size: bricks.as_ref().map(BricksGoOn::size),
            }),
            history_page: IntradayHistoryPageInfo {
                version: INTRADAY_HISTORY_VERSION,
                next_before,
                stopped_by,
            },
        },
        bars,
    };
    Ok((page, bricks))
}

/// Reads trading days, newest first, until the page is full, the range is
/// done or the request's limit is reached. Returns why it stopped and, for
/// the limit, where the next request goes on.
fn read_days(
    store: &mut Store<'_>,
    request: &Request,
    clock: &DailyBarClock,
    cursor: Option<Position>,
    mut bound_us: i64,
    page: &mut PageBuilder,
) -> Result<(IntradayHistoryStop, Position), String> {
    let source = request.time_frame.source();
    let day_of = |time_us: i64| trading_day(&clock.settings, clock.pc_utc_offset_minutes, time_us);
    // A continuation inside a day of tick or range bars: that day first,
    // below its bar number.
    let mut inside = cursor.filter(|cursor| cursor.index > 0);
    loop {
        let resume = inside.unwrap_or(Position { bound_us, index: 0 });
        let (day, index_limit) = match inside.take() {
            Some(cursor) => (day_of(cursor.bound_us)?, Some(cursor.index)),
            None => {
                if bound_us <= request.from_us {
                    return Ok((IntradayHistoryStop::End, resume));
                }
                let Some((_, file_end_us)) =
                    store.newest_file_before(source, bound_us, request.from_us)?
                else {
                    return Ok((IntradayHistoryStop::End, resume));
                };
                let day = day_of(bound_us.min(file_end_us) - 1)?;
                if day.end_us <= request.from_us {
                    return Ok((IntradayHistoryStop::End, resume));
                }
                (day, None)
            }
        };
        let flow = if source == BarSource::Ticks {
            let Some((past, past_read)) = store.load_past_seconds(&day)? else {
                return Ok((IntradayHistoryStop::Records, resume));
            };
            let ticks = store.load_tick_day(&day)?;
            store.records_read += past_read;
            match ticks {
                TickDay::NextRequest => return Ok((IntradayHistoryStop::Records, resume)),
                TickDay::InParts(files) => {
                    let day = (&day, past);
                    parts::read_day_in_parts(store, files, day, request, clock, index_limit, page)?
                }
                TickDay::Loaded(ticks) => match (request.time_frame.unit(), request.price_step) {
                    (TimeFrameUnit::Tick, _) => {
                        emit_tick_bars(&ticks, &day, request, index_limit, page)?
                    }
                    (TimeFrameUnit::Range, Some(step)) => {
                        // Every file of one symbol has the same price decimals,
                        // and a day with trades has read at least one file.
                        let price_scale = store.scales.map_or(1, |(price_scale, _)| price_scale);
                        let range =
                            range_in_price_units(request.time_frame.count(), step, price_scale)?;
                        emit_range_bars(&ticks, range, &day, request, index_limit, page)?
                    }
                    _ => emit_time_bars(&past.with(&ticks)?, &day, request, clock, page)?,
                },
            }
        } else {
            let Some(bars) = store.load_minute_day(&day)? else {
                return Ok((IntradayHistoryStop::Records, resume));
            };
            emit_time_bars(&bars, &day, request, clock, page)?
        };
        bound_us = day.start_us;
        match flow {
            Flow::Continue => {}
            Flow::Full => return Ok((IntradayHistoryStop::Bars, resume)),
            Flow::RangeDone => return Ok((IntradayHistoryStop::End, resume)),
        }
    }
}

/// The response sent to the chart: a 24-byte header, the page's metadata as
/// JSON, and one 72-byte row per bar. Every number is little-endian.
///
/// Header: `IBPI`, version (2 bytes), row size (2), bar count (4), header
/// size (4), metadata length (4), offset of the first row (4).
/// Row: start and end (8 bytes each, signed), open, high, low, close (8 each,
/// signed), volume and open interest (8 each, unsigned), trade count and
/// flags (4 each, unsigned).
pub fn encode_intraday_history_page(page: &IntradayHistoryPage) -> Result<Vec<u8>, String> {
    let metadata = serde_json::to_vec(&page.metadata).map_err(|error| error.to_string())?;
    let size_error = || "The intraday history response is too large to send.".to_string();
    let count = u32::try_from(page.bars.len()).map_err(|_| size_error())?;
    let metadata_len = u32::try_from(metadata.len()).map_err(|_| size_error())?;
    let bars_offset = INTRADAY_HISTORY_HEADER_BYTES
        .checked_add(metadata_len)
        .ok_or_else(size_error)?;
    let end = count
        .checked_mul(u32::from(INTRADAY_HISTORY_ROW_BYTES))
        .and_then(|length| bars_offset.checked_add(length))
        .ok_or_else(size_error)?;
    let mut bytes = Vec::with_capacity(end as usize);
    bytes.extend_from_slice(INTRADAY_HISTORY_MAGIC);
    bytes.extend_from_slice(&INTRADAY_HISTORY_VERSION.to_le_bytes());
    bytes.extend_from_slice(&INTRADAY_HISTORY_ROW_BYTES.to_le_bytes());
    bytes.extend_from_slice(&count.to_le_bytes());
    bytes.extend_from_slice(&INTRADAY_HISTORY_HEADER_BYTES.to_le_bytes());
    bytes.extend_from_slice(&metadata_len.to_le_bytes());
    bytes.extend_from_slice(&bars_offset.to_le_bytes());
    bytes.extend_from_slice(&metadata);
    for bar in &page.bars {
        bytes.extend_from_slice(&bar.start_us.to_le_bytes());
        bytes.extend_from_slice(&bar.end_us.to_le_bytes());
        bytes.extend_from_slice(&bar.open.to_le_bytes());
        bytes.extend_from_slice(&bar.high.to_le_bytes());
        bytes.extend_from_slice(&bar.low.to_le_bytes());
        bytes.extend_from_slice(&bar.close.to_le_bytes());
        bytes.extend_from_slice(&bar.volume.to_le_bytes());
        bytes.extend_from_slice(&bar.open_interest.to_le_bytes());
        bytes.extend_from_slice(&bar.trade_count.to_le_bytes());
        bytes.extend_from_slice(&bar.flags.to_le_bytes());
    }
    Ok(bytes)
}

#[path = "intraday_history_parts.rs"]
mod parts;

#[path = "intraday_history_renko.rs"]
mod renko;
pub(super) use renko::BricksGoOn;

#[path = "intraday_history_seconds.rs"]
mod seconds;
use seconds::{PastSeconds, SecondPiece};

#[cfg(test)]
#[path = "intraday_history_tests.rs"]
mod tests;
