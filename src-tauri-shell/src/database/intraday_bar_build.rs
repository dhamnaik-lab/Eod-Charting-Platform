// 1-minute bars built from ticks, with the spike filter (IEOD-01, phase I4).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections 6.2 and 7.
//
// This module only computes. It reads no file and writes none.
//
// - A bar holds the trades of one whole UTC minute: open is the first trade,
//   close the last, volume the sum of the sizes, and the trade count the
//   number of trades.
// - The spike filter leaves a bad tick out of a bar's open, high, low and
//   close. Its size still counts in the volume and in the trade count, and the
//   bar is flagged. Ticks are never changed: the filter only decides how a bar
//   is built from them.
// - The filter works on the trades of one tick file, which is one UTC day. It
//   starts fresh on each day, so the bars of a day depend on that day's ticks
//   and on nothing else.
// - All arithmetic is in whole numbers. No floating point is used.
// - No market is named here: no trading hours and no calendar.

use std::collections::VecDeque;

use super::intraday_format::{
    BarRecord, TickRecord, BAR_FLAG_BUILT_FROM_TICKS, BAR_FLAG_SPIKE_FILTERED, MICROS_PER_DAY,
    MICROS_PER_MINUTE,
};

/// The threshold a new database starts with: 100 basis points, which is 1%.
pub const SPIKE_FILTER_DEFAULT_BASIS_POINTS: u32 = 100;
/// The largest threshold: 10,000 basis points, which is 100%.
pub const SPIKE_FILTER_MAX_BASIS_POINTS: u32 = 10_000;
/// How many following trades are looked at to see the price come back.
pub const SPIKE_FILTER_LOOK_AHEAD: usize = 5;

/// The spike filter setting of a database (design section 7).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SpikeFilter {
    /// Every trade counts in open, high, low and close.
    Off,
    /// The threshold in basis points: 100 is 1%, 50 is 0.5%.
    BasisPoints(u32),
}

impl Default for SpikeFilter {
    fn default() -> Self {
        SpikeFilter::BasisPoints(SPIKE_FILTER_DEFAULT_BASIS_POINTS)
    }
}

impl SpikeFilter {
    /// A filter with a threshold of 1 to 10,000 basis points.
    pub fn basis_points(basis_points: u32) -> Result<SpikeFilter, String> {
        if !(1..=SPIKE_FILTER_MAX_BASIS_POINTS).contains(&basis_points) {
            return Err(format!(
                "The spike filter threshold must be 0.01% to 100%; {basis_points} basis points were asked for."
            ));
        }
        Ok(SpikeFilter::BasisPoints(basis_points))
    }

    /// The setting as stored text: `off`, or the threshold like `100bp`.
    pub fn to_text(self) -> String {
        match self {
            SpikeFilter::Off => "off".to_string(),
            SpikeFilter::BasisPoints(basis_points) => format!("{basis_points}bp"),
        }
    }

    /// Reads the stored text back. Anything else is refused, never guessed.
    pub fn parse(text: &str) -> Result<SpikeFilter, String> {
        let unreadable = || format!("The spike filter setting {text:?} cannot be read.");
        if text == "off" {
            return Ok(SpikeFilter::Off);
        }
        let digits = text.strip_suffix("bp").ok_or_else(unreadable)?;
        if digits.is_empty()
            || digits.len() > 5
            || digits.starts_with('0')
            || !digits.bytes().all(|byte| byte.is_ascii_digit())
        {
            return Err(unreadable());
        }
        let basis_points = digits.parse::<u32>().map_err(|_| unreadable())?;
        SpikeFilter::basis_points(basis_points).map_err(|_| unreadable())
    }

    /// Whether `price` is more than the threshold away from `accepted`.
    /// A price exactly on the threshold is not away.
    fn is_away(self, price: i64, accepted: i64) -> bool {
        match self {
            SpikeFilter::Off => false,
            SpikeFilter::BasisPoints(basis_points) => {
                let difference = (i128::from(price) - i128::from(accepted)).abs();
                difference * 10_000 > i128::from(basis_points) * i128::from(accepted)
            }
        }
    }
}

/// Marks the trades the spike filter leaves out, one mark per trade.
///
/// `ticks` are the trades of one UTC day in stored order. A trade is left out
/// when its price is more than the threshold away from the last accepted trade
/// and one of the next five trades is back within the threshold of that last
/// accepted trade. The first trade of the day is always accepted, and a
/// left-out trade does not move the last accepted price.
pub fn spike_marks(ticks: &[TickRecord], filter: SpikeFilter) -> Vec<bool> {
    let mut left_out = vec![false; ticks.len()];
    if filter == SpikeFilter::Off {
        return left_out;
    }
    let mut accepted: Option<i64> = None;
    for (index, tick) in ticks.iter().enumerate() {
        let Some(last_accepted) = accepted else {
            accepted = Some(tick.price);
            continue;
        };
        let comes_back = filter.is_away(tick.price, last_accepted)
            && ticks[index + 1..]
                .iter()
                .take(SPIKE_FILTER_LOOK_AHEAD)
                .any(|next| !filter.is_away(next.price, last_accepted));
        if comes_back {
            left_out[index] = true;
        } else {
            accepted = Some(tick.price);
        }
    }
    left_out
}

/// The spike filter for trades that arrive one after another. Fed the trades
/// of one UTC day in stored order, it gives every trade the mark that
/// `spike_marks` gives it. It holds at most six trades at a time.
#[derive(Debug)]
pub struct SpikeMarker {
    filter: SpikeFilter,
    accepted: Option<i64>,
    /// Trades whose mark waits for the trades after them, oldest first.
    waiting: VecDeque<TickRecord>,
}

impl SpikeMarker {
    pub fn new(filter: SpikeFilter) -> Self {
        Self {
            filter,
            accepted: None,
            waiting: VecDeque::with_capacity(SPIKE_FILTER_LOOK_AHEAD + 1),
        }
    }

    /// Takes the next trade of the day. Returns the oldest waiting trade with
    /// its mark once the trades that decide it have arrived.
    pub fn push(&mut self, tick: TickRecord) -> Option<(TickRecord, bool)> {
        self.waiting.push_back(tick);
        if self.waiting.len() > SPIKE_FILTER_LOOK_AHEAD {
            self.decide()
        } else {
            None
        }
    }

    /// After the last trade of the day: the next waiting trade with its mark,
    /// until none is left.
    pub fn finish_next(&mut self) -> Option<(TickRecord, bool)> {
        self.decide()
    }

    fn decide(&mut self) -> Option<(TickRecord, bool)> {
        let tick = self.waiting.pop_front()?;
        let Some(last_accepted) = self.accepted else {
            self.accepted = Some(tick.price);
            return Some((tick, false));
        };
        let comes_back = self.filter.is_away(tick.price, last_accepted)
            && self
                .waiting
                .iter()
                .take(SPIKE_FILTER_LOOK_AHEAD)
                .any(|next| !self.filter.is_away(next.price, last_accepted));
        if !comes_back {
            self.accepted = Some(tick.price);
        }
        Some((tick, comes_back))
    }
}

/// The spike filter for a chart that moves with each price. It gives every trade
/// the mark that `spike_marks` gives it, as soon as the mark is certain: at once
/// for a price near the last accepted one, and for a price that is away when the
/// price has come back, or has stayed away for five trades. Until then the trade
/// waits here, and no chart shows it.
#[derive(Debug)]
pub struct SpikeGate {
    filter: SpikeFilter,
    accepted: Option<i64>,
    /// The UTC day of the accepted price. The filter starts fresh on each day.
    day: i64,
    /// The first one is away. Oldest first.
    waiting: VecDeque<TickRecord>,
}

impl SpikeGate {
    pub fn new(filter: SpikeFilter) -> Self {
        Self {
            filter,
            accepted: None,
            day: i64::MIN,
            waiting: VecDeque::new(),
        }
    }

    /// The trades that wait for the ones after them.
    pub fn waiting(&self) -> usize {
        self.waiting.len()
    }

    /// Takes the next trade in the order of time, and hands out each trade whose
    /// mark is certain now. `true` leaves the trade out.
    pub fn push(&mut self, tick: TickRecord, take: &mut impl FnMut(TickRecord, bool)) {
        let day = tick.time_us.div_euclid(MICROS_PER_DAY);
        if day != self.day {
            // The day before has no more trades.
            self.decide(true, take);
            self.accepted = None;
            self.day = day;
        }
        self.waiting.push_back(tick);
        self.decide(false, take);
    }

    fn decide(&mut self, is_over: bool, take: &mut impl FnMut(TickRecord, bool)) {
        while let Some(&tick) = self.waiting.front() {
            let near = |price: i64| {
                self.accepted
                    .is_none_or(|accepted| !self.filter.is_away(price, accepted))
            };
            let comes_back = !near(tick.price)
                && self
                    .waiting
                    .iter()
                    .skip(1)
                    .take(SPIKE_FILTER_LOOK_AHEAD)
                    .any(|next| near(next.price));
            let is_certain = near(tick.price)
                || comes_back
                || is_over
                || self.waiting.len() > SPIKE_FILTER_LOOK_AHEAD;
            if !is_certain {
                return;
            }
            self.waiting.pop_front();
            if !comes_back {
                self.accepted = Some(tick.price);
            }
            take(tick, comes_back);
        }
    }
}

/// The bars of one UTC day, with what the spike filter did.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct MinuteBarBuild {
    /// One bar per minute that has an accepted trade, in time order.
    pub bars: Vec<BarRecord>,
    /// Trades left out of open, high, low and close.
    pub trades_left_out: u64,
    /// Minutes whose every trade was left out. Such a minute gets no bar.
    pub minutes_without_bar: u64,
}

struct OpenMinute {
    start_us: i64,
    /// Open, high, low and close of the accepted trades so far.
    prices: Option<(i64, i64, i64, i64)>,
    volume: u64,
    trade_count: u32,
    left_out: bool,
}

impl OpenMinute {
    fn new(start_us: i64) -> Self {
        Self {
            start_us,
            prices: None,
            volume: 0,
            trade_count: 0,
            left_out: false,
        }
    }

    fn close_into(self, build: &mut MinuteBarBuild) {
        let Some((open, high, low, close)) = self.prices else {
            build.minutes_without_bar += 1;
            return;
        };
        let spike_flag = if self.left_out {
            BAR_FLAG_SPIKE_FILTERED
        } else {
            0
        };
        build.bars.push(BarRecord {
            start_us: self.start_us,
            open,
            high,
            low,
            close,
            volume: self.volume,
            open_interest: 0,
            trade_count: self.trade_count,
            flags: BAR_FLAG_BUILT_FROM_TICKS | spike_flag,
        });
    }
}

/// Builds the 1-minute bars of one UTC day from its trades.
///
/// `ticks` must be in stored order: by time, with equal times in sequence order.
pub fn build_minute_bars(
    ticks: &[TickRecord],
    filter: SpikeFilter,
) -> Result<MinuteBarBuild, String> {
    let left_out = spike_marks(ticks, filter);
    let mut build = MinuteBarBuild::default();
    let mut minute: Option<OpenMinute> = None;
    let mut previous_time_us: Option<i64> = None;
    for (tick, &is_left_out) in ticks.iter().zip(&left_out) {
        if previous_time_us.is_some_and(|previous| tick.time_us < previous) {
            return Err(format!(
                "The trade at {} comes after a later trade; bars need trades in time order.",
                tick.time_us
            ));
        }
        if tick.price <= 0 {
            return Err(format!(
                "The trade at {} has a price that is zero or negative.",
                tick.time_us
            ));
        }
        previous_time_us = Some(tick.time_us);
        let start_us = tick.time_us.div_euclid(MICROS_PER_MINUTE) * MICROS_PER_MINUTE;
        if minute
            .as_ref()
            .is_some_and(|open| open.start_us != start_us)
        {
            if let Some(finished) = minute.take() {
                finished.close_into(&mut build);
            }
        }
        let open = minute.get_or_insert_with(|| OpenMinute::new(start_us));
        open.volume = open.volume.checked_add(tick.size).ok_or_else(|| {
            format!("The volume of the minute at {start_us} is too large to store.")
        })?;
        open.trade_count = open.trade_count.checked_add(1).ok_or_else(|| {
            format!("The minute at {start_us} has more trades than a bar can count.")
        })?;
        if is_left_out {
            open.left_out = true;
            build.trades_left_out += 1;
            continue;
        }
        open.prices = Some(match open.prices {
            None => (tick.price, tick.price, tick.price, tick.price),
            Some((first, high, low, _)) => {
                (first, high.max(tick.price), low.min(tick.price), tick.price)
            }
        });
    }
    if let Some(finished) = minute.take() {
        finished.close_into(&mut build);
    }
    Ok(build)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: i64 = MICROS_PER_MINUTE;
    // 1 October 2026 00:00:00 UTC in microseconds, a whole minute.
    const DAY: i64 = 1_790_812_800_000_000;

    /// Trades from `(microseconds after DAY, price, size)`, with the sequence
    /// numbers the tick store gives equal times.
    fn ticks(rows: &[(i64, i64, u64)]) -> Vec<TickRecord> {
        let mut records: Vec<TickRecord> = Vec::new();
        for &(offset_us, price, size) in rows {
            let time_us = DAY + offset_us;
            let sequence = match records.last() {
                Some(last) if last.time_us == time_us => last.sequence + 1,
                _ => 0,
            };
            records.push(TickRecord {
                time_us,
                price,
                size,
                flags: 0,
                sequence,
            });
        }
        records
    }

    fn marks(prices: &[i64], filter: SpikeFilter) -> Vec<bool> {
        let rows: Vec<(i64, i64, u64)> = prices
            .iter()
            .enumerate()
            .map(|(index, &price)| (index as i64, price, 1))
            .collect();
        spike_marks(&ticks(&rows), filter)
    }

    fn built(start_us: i64, ohlc: (i64, i64, i64, i64), volume: u64, trades: u32) -> BarRecord {
        BarRecord {
            start_us,
            open: ohlc.0,
            high: ohlc.1,
            low: ohlc.2,
            close: ohlc.3,
            volume,
            open_interest: 0,
            trade_count: trades,
            flags: BAR_FLAG_BUILT_FROM_TICKS,
        }
    }

    #[test]
    fn the_setting_is_stored_as_text_and_read_back() {
        assert_eq!(SpikeFilter::default(), SpikeFilter::BasisPoints(100));
        assert_eq!(SpikeFilter::default().to_text(), "100bp");
        assert_eq!(SpikeFilter::Off.to_text(), "off");
        for filter in [
            SpikeFilter::Off,
            SpikeFilter::BasisPoints(1),
            SpikeFilter::BasisPoints(50),
            SpikeFilter::BasisPoints(100),
            SpikeFilter::BasisPoints(10_000),
        ] {
            assert_eq!(SpikeFilter::parse(&filter.to_text()), Ok(filter));
        }
        for text in [
            "", "OFF", "bp", "0bp", "050bp", "10001bp", "100", "1%", "100 bp", "-5bp", "1.5bp",
            "100bps", " 100bp", "999999bp",
        ] {
            let error = SpikeFilter::parse(text).unwrap_err();
            assert!(error.contains("cannot be read"), "{text:?}: {error}");
        }
        assert_eq!(
            SpikeFilter::basis_points(50),
            Ok(SpikeFilter::BasisPoints(50))
        );
        assert!(SpikeFilter::basis_points(0).is_err());
        assert!(SpikeFilter::basis_points(10_001).is_err());
    }

    #[test]
    fn a_price_exactly_on_the_threshold_is_not_away() {
        let one_percent = SpikeFilter::BasisPoints(100);
        // 1% of 10,000 is 100.
        assert!(!one_percent.is_away(10_100, 10_000));
        assert!(one_percent.is_away(10_101, 10_000));
        assert!(!one_percent.is_away(9_900, 10_000));
        assert!(one_percent.is_away(9_899, 10_000));
        assert!(!one_percent.is_away(10_000, 10_000));
        // 0.5% of 10,000 is 50.
        let half_percent = SpikeFilter::BasisPoints(50);
        assert!(!half_percent.is_away(10_050, 10_000));
        assert!(half_percent.is_away(10_051, 10_000));
        // The largest stored prices do not overflow.
        assert!(one_percent.is_away(i64::MAX, 1));
        assert!(one_percent.is_away(1, i64::MAX));
        assert!(!one_percent.is_away(i64::MAX, i64::MAX));
        assert!(!SpikeFilter::Off.is_away(i64::MAX, 1));
    }

    #[test]
    fn a_bad_tick_is_left_out_when_the_price_comes_back() {
        let filter = SpikeFilter::default();
        // One bad tick between good ones.
        assert_eq!(
            marks(&[10_000, 10_010, 15_000, 10_020, 10_030], filter),
            [false, false, true, false, false]
        );
        // The comparison is with the last accepted trade, 10,010, so the second
        // bad tick is left out too.
        assert_eq!(
            marks(&[10_000, 10_010, 15_000, 15_001, 10_020], filter),
            [false, false, true, true, false]
        );
        // A bad tick below the price is treated the same way.
        assert_eq!(
            marks(&[10_000, 5_000, 10_000], filter),
            [false, true, false]
        );
        assert_eq!(
            marks(&[10_000, 15_000, 10_000], SpikeFilter::Off),
            [false, false, false]
        );
        assert_eq!(marks(&[], filter), Vec::<bool>::new());
        assert_eq!(marks(&[10_000], filter), [false]);
    }

    #[test]
    fn the_price_must_come_back_within_the_next_five_trades() {
        let filter = SpikeFilter::default();
        // The fifth trade after the jump is back: the jump is left out, and so
        // are the four trades after it, each of which sees the price come back.
        assert_eq!(
            marks(
                &[10_000, 15_000, 15_000, 15_000, 15_000, 15_000, 10_000],
                filter
            ),
            [false, true, true, true, true, true, false]
        );
        // Only the sixth trade after the jump is back: the jump is a real move
        // and is accepted. The trades after it are then near the new price, and
        // the 10,000 at the end has no trade after it.
        assert_eq!(
            marks(
                &[10_000, 15_000, 15_000, 15_000, 15_000, 15_000, 15_000, 10_000],
                filter
            ),
            [false; 8]
        );
        // A move that stays is accepted at once.
        assert_eq!(marks(&[10_000, 15_000, 15_010, 15_020], filter), [false; 4]);
        // The last trade of the day has no trade after it, so it is accepted.
        assert_eq!(marks(&[10_000, 10_010, 15_000], filter), [false; 3]);
        // The first trade of the day is the first accepted price, whatever it is.
        assert_eq!(marks(&[15_000, 10_000, 10_010], filter), [false; 3]);
    }

    #[test]
    fn the_threshold_decides_what_is_a_bad_tick() {
        // 10,080 is 0.8% above 10,000.
        let prices = [10_000, 10_080, 10_000];
        assert_eq!(
            marks(&prices, SpikeFilter::BasisPoints(100)),
            [false, false, false]
        );
        assert_eq!(
            marks(&prices, SpikeFilter::BasisPoints(50)),
            [false, true, false]
        );
        // Exactly 1% away is kept at 1%.
        assert_eq!(
            marks(&[10_000, 10_100, 10_000], SpikeFilter::BasisPoints(100)),
            [false, false, false]
        );
        assert_eq!(
            marks(&[10_000, 10_101, 10_000], SpikeFilter::BasisPoints(100)),
            [false, true, false]
        );
    }

    #[test]
    fn bars_hold_the_trades_of_each_whole_minute() {
        let second = 1_000_000;
        let trades = ticks(&[
            // 00:00: four trades, two of them at the same microsecond.
            (0, 10_000, 5),
            (second, 10_040, 1),
            (second, 9_990, 2),
            (59 * second + 999_999, 10_020, 3),
            // 00:01: one trade on the first microsecond of the minute.
            (MINUTE, 10_030, 7),
            // 00:02 has no trade and gets no bar.
            // 00:03: two trades.
            (3 * MINUTE + 5, 10_010, 0),
            (3 * MINUTE + 6, 10_015, 4),
        ]);
        let build = build_minute_bars(&trades, SpikeFilter::default()).unwrap();
        assert_eq!(
            build,
            MinuteBarBuild {
                bars: vec![
                    built(DAY, (10_000, 10_040, 9_990, 10_020), 11, 4),
                    built(DAY + MINUTE, (10_030, 10_030, 10_030, 10_030), 7, 1),
                    built(DAY + 3 * MINUTE, (10_010, 10_015, 10_010, 10_015), 4, 2),
                ],
                trades_left_out: 0,
                minutes_without_bar: 0,
            }
        );
        assert_eq!(
            build_minute_bars(&[], SpikeFilter::default()),
            Ok(MinuteBarBuild::default())
        );
    }

    #[test]
    fn a_left_out_trade_keeps_its_size_and_flags_the_bar() {
        let trades = ticks(&[
            (0, 10_000, 1),
            (1, 15_000, 20),
            (2, 10_010, 2),
            // The next minute opens on a bad tick.
            (MINUTE, 5_000, 30),
            (MINUTE + 1, 10_005, 3),
            // A minute of its own for a bad tick: no accepted trade, no bar.
            (2 * MINUTE, 15_000, 40),
            (3 * MINUTE, 10_000, 4),
        ]);
        let build = build_minute_bars(&trades, SpikeFilter::default()).unwrap();
        let flagged = |mut bar: BarRecord| {
            bar.flags |= BAR_FLAG_SPIKE_FILTERED;
            bar
        };
        assert_eq!(
            build,
            MinuteBarBuild {
                bars: vec![
                    flagged(built(DAY, (10_000, 10_010, 10_000, 10_010), 23, 3)),
                    flagged(built(DAY + MINUTE, (10_005, 10_005, 10_005, 10_005), 33, 2)),
                    built(DAY + 3 * MINUTE, (10_000, 10_000, 10_000, 10_000), 4, 1),
                ],
                trades_left_out: 3,
                minutes_without_bar: 1,
            }
        );
        // With the filter off the same trades all count.
        let unfiltered = build_minute_bars(&trades, SpikeFilter::Off).unwrap();
        assert_eq!(
            unfiltered,
            MinuteBarBuild {
                bars: vec![
                    built(DAY, (10_000, 15_000, 10_000, 10_010), 23, 3),
                    built(DAY + MINUTE, (5_000, 10_005, 5_000, 10_005), 33, 2),
                    built(DAY + 2 * MINUTE, (15_000, 15_000, 15_000, 15_000), 40, 1),
                    built(DAY + 3 * MINUTE, (10_000, 10_000, 10_000, 10_000), 4, 1),
                ],
                trades_left_out: 0,
                minutes_without_bar: 0,
            }
        );
    }

    #[test]
    fn minutes_before_1970_are_cut_on_whole_minutes_too() {
        let trades = vec![
            TickRecord {
                time_us: -MINUTE - 1,
                price: 100,
                size: 1,
                flags: 0,
                sequence: 0,
            },
            TickRecord {
                time_us: -1,
                price: 101,
                size: 2,
                flags: 0,
                sequence: 0,
            },
        ];
        let build = build_minute_bars(&trades, SpikeFilter::Off).unwrap();
        assert_eq!(
            build.bars,
            vec![
                built(-2 * MINUTE, (100, 100, 100, 100), 1, 1),
                built(-MINUTE, (101, 101, 101, 101), 2, 1),
            ]
        );
    }

    #[test]
    fn trades_that_cannot_make_a_bar_are_refused() {
        let out_of_order = vec![
            TickRecord {
                time_us: DAY + 5,
                price: 100,
                size: 1,
                flags: 0,
                sequence: 0,
            },
            TickRecord {
                time_us: DAY + 4,
                price: 100,
                size: 1,
                flags: 0,
                sequence: 0,
            },
        ];
        assert!(build_minute_bars(&out_of_order, SpikeFilter::Off)
            .unwrap_err()
            .contains("time order"));
        let no_price = ticks(&[(0, 0, 1)]);
        assert!(build_minute_bars(&no_price, SpikeFilter::Off)
            .unwrap_err()
            .contains("zero or negative"));
        let too_much = ticks(&[(0, 100, u64::MAX), (1, 100, 1)]);
        assert!(build_minute_bars(&too_much, SpikeFilter::Off)
            .unwrap_err()
            .contains("too large"));
    }

    /// A walk around 100.00 with single spikes, runs of spikes and real moves.
    fn marker_fixture(seed: u64, count: usize) -> Vec<TickRecord> {
        let mut state = seed;
        let mut next = || {
            state = state
                .wrapping_mul(6_364_136_223_846_793_005)
                .wrapping_add(1_442_695_040_888_963_407);
            (state >> 33) as i64
        };
        let mut level = 10_000_i64;
        (0..count)
            .map(|index| {
                let roll = next() % 100;
                let price = if roll < 12 {
                    // A spike: far away, the level stays.
                    level + (next() % 2 * 2 - 1) * (300 + next() % 900)
                } else if roll < 16 {
                    // A real move: the level goes with it.
                    level += (next() % 2 * 2 - 1) * (200 + next() % 400);
                    level
                } else {
                    level += next() % 21 - 10;
                    level
                };
                TickRecord {
                    time_us: index as i64,
                    price: price.max(1),
                    size: 1,
                    flags: 0,
                    sequence: 0,
                }
            })
            .collect()
    }

    #[test]
    fn trades_marked_one_after_another_get_the_marks_of_the_whole_day() {
        let filters = [
            SpikeFilter::Off,
            SpikeFilter::basis_points(1).unwrap(),
            SpikeFilter::basis_points(50).unwrap(),
            SpikeFilter::default(),
            SpikeFilter::basis_points(900).unwrap(),
        ];
        let mut left_out_in_all = 0;
        for seed in 0..40_u64 {
            for count in [0, 1, 2, 5, 6, 7, 11, 60, 400] {
                let ticks = marker_fixture(seed, count);
                for filter in filters {
                    let expected = spike_marks(&ticks, filter);
                    let mut marker = SpikeMarker::new(filter);
                    let mut marked: Vec<(TickRecord, bool)> = Vec::new();
                    for tick in &ticks {
                        marked.extend(marker.push(*tick));
                    }
                    while let Some(next) = marker.finish_next() {
                        marked.push(next);
                    }
                    assert!(marker.finish_next().is_none());
                    let (in_order, marks): (Vec<TickRecord>, Vec<bool>) =
                        marked.into_iter().unzip();
                    assert_eq!(in_order, ticks, "seed {seed}, {count} trades");
                    assert_eq!(marks, expected, "seed {seed}, {count} trades, {filter:?}");
                    left_out_in_all += marks.iter().filter(|mark| **mark).count();
                }
            }
        }
        // The fixture does leave trades out, so the marks compared are not all `false`.
        assert!(left_out_in_all > 1_000, "{left_out_in_all}");
    }

    #[test]
    fn a_chart_that_moves_gets_the_same_marks_and_waits_only_for_a_price_that_is_away() {
        let mut waited = 0;
        for seed in 0..40_u64 {
            for filter in [
                SpikeFilter::Off,
                SpikeFilter::basis_points(50).unwrap(),
                SpikeFilter::default(),
            ] {
                // Two UTC days: the filter starts fresh on the second one.
                let first = marker_fixture(seed, 300);
                let mut second = marker_fixture(seed + 1_000, 300);
                for tick in &mut second {
                    tick.time_us += MICROS_PER_DAY;
                }
                let expected = [spike_marks(&first, filter), spike_marks(&second, filter)].concat();
                let mut gate = SpikeGate::new(filter);
                let mut marked: Vec<(TickRecord, bool)> = Vec::new();
                let mut accepted: Option<i64> = None;
                for tick in first.iter().chain(&second) {
                    let before = gate.waiting();
                    let had = marked.len();
                    gate.push(*tick, &mut |tick, left_out| marked.push((tick, left_out)));
                    assert!(gate.waiting() <= SPIKE_FILTER_LOOK_AHEAD);
                    // A price near the last accepted one is there at once.
                    let is_near = accepted.is_none_or(|price| !filter.is_away(tick.price, price));
                    if before == 0 && is_near {
                        assert_eq!(marked[had..], [(*tick, false)]);
                    }
                    waited += usize::from(gate.waiting() > 0);
                    accepted = marked
                        .iter()
                        .rev()
                        .find(|(_, out)| !out)
                        .map(|(one, _)| one.price);
                }
                gate.decide(true, &mut |tick, left_out| marked.push((tick, left_out)));
                let (in_order, marks): (Vec<TickRecord>, Vec<bool>) = marked.into_iter().unzip();
                assert_eq!(in_order, [first, second].concat());
                assert_eq!(marks, expected, "seed {seed}, {filter:?}");
            }
        }
        assert!(waited > 100, "{waited}");
    }
}
