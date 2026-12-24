// The rules of the intraday scan (scanner roadmap, phase 7).
//
// - A rule looks at one trading day of one symbol: its closed bars of the
//   scan's time frame, its 1-minute bars, and the last finished day before it.
// - Every closed bar of the day is judged, so the same code answers "what
//   happened on the last bar" and "what happened today".
// - A bar only sees what was known when it closed.
// - Prices and volumes are compared as the stored whole numbers. Nothing is
//   rounded before a comparison.
// - A rule that lacks data says so. It never answers "no match" instead.

use super::intraday_history::IntradayHistoryBar;

/// One rule of the first set.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IntradayRule {
    OpeningRangeHigh,
    OpeningRangeLow,
    VwapCrossUp,
    VwapCrossDown,
    PreviousDayHigh,
    PreviousDayLow,
    DayHigh,
    DayLow,
    VolumeSpike,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Direction {
    Bullish,
    Bearish,
    Neutral,
}

impl Direction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Bullish => "bullish",
            Self::Bearish => "bearish",
            Self::Neutral => "neutral",
        }
    }
}

impl IntradayRule {
    pub const ALL: [IntradayRule; 9] = [
        Self::OpeningRangeHigh,
        Self::OpeningRangeLow,
        Self::VwapCrossUp,
        Self::VwapCrossDown,
        Self::PreviousDayHigh,
        Self::PreviousDayLow,
        Self::DayHigh,
        Self::DayLow,
        Self::VolumeSpike,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::OpeningRangeHigh => "intraday_opening_range_high",
            Self::OpeningRangeLow => "intraday_opening_range_low",
            Self::VwapCrossUp => "intraday_vwap_cross_up",
            Self::VwapCrossDown => "intraday_vwap_cross_down",
            Self::PreviousDayHigh => "intraday_previous_day_high",
            Self::PreviousDayLow => "intraday_previous_day_low",
            Self::DayHigh => "intraday_day_high",
            Self::DayLow => "intraday_day_low",
            Self::VolumeSpike => "intraday_volume_spike",
        }
    }

    pub fn from_id(id: &str) -> Option<IntradayRule> {
        Self::ALL.into_iter().find(|rule| rule.id() == id)
    }

    pub fn needs_previous_day(self) -> bool {
        matches!(self, Self::PreviousDayHigh | Self::PreviousDayLow)
    }

    fn is_upward(self) -> bool {
        matches!(
            self,
            Self::OpeningRangeHigh | Self::VwapCrossUp | Self::PreviousDayHigh | Self::DayHigh
        )
    }
}

/// The settings of the rules. `validate` holds their limits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct RuleSettings {
    pub opening_range_minutes: u32,
    /// 200 means twice the average.
    pub volume_factor_percent: u32,
    /// How many bars before it, of the same day, a bar is compared with.
    pub volume_average_bars: u32,
}

impl Default for RuleSettings {
    fn default() -> Self {
        Self {
            opening_range_minutes: 15,
            volume_factor_percent: 200,
            volume_average_bars: 10,
        }
    }
}

impl RuleSettings {
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=240).contains(&self.opening_range_minutes) {
            return Err("The opening range must be 1 to 240 minutes.".to_string());
        }
        if !(110..=10_000).contains(&self.volume_factor_percent) {
            return Err("The volume factor must be 1.1 to 100 times the average.".to_string());
        }
        if !(2..=100).contains(&self.volume_average_bars) {
            return Err("The volume average must use 2 to 100 bars.".to_string());
        }
        Ok(())
    }
}

/// The last finished trading day before the scanned one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PreviousDay {
    pub high: i64,
    pub low: i64,
    pub close: i64,
}

/// One trading day of one symbol. Both lists are in time order.
#[derive(Debug, Clone, Copy)]
pub struct DayBars<'a> {
    /// The closed bars of the scan's time frame.
    pub bars: &'a [IntradayHistoryBar],
    /// The 1-minute bars of the day.
    pub minutes: &'a [IntradayHistoryBar],
    pub previous: Option<PreviousDay>,
    /// Where the opening range starts: the start of the day session, or of the
    /// day when no session is set. UTC microseconds.
    pub opening_start_us: i64,
}

/// A bar that fulfils a rule.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Hit {
    /// The bar's place in [`DayBars::bars`].
    pub bar: usize,
    pub direction: Direction,
    /// The price the rule compares with, in stored price units. VWAP is not a
    /// whole number.
    pub level: Option<f64>,
    /// How many times the average volume the bar traded.
    pub volume_ratio: Option<f64>,
}

/// Why a rule gives no answer for a symbol.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotEvaluated {
    OpeningRangeIncomplete { found: u32, needed: u32 },
    NoPreviousDay,
    NoVolume,
    TooFewBars { needed: u32 },
}

impl NotEvaluated {
    pub fn text(self) -> String {
        match self {
            Self::OpeningRangeIncomplete { found: 0, .. } => {
                "No trade in the opening range. Check the day session in Intraday Settings."
                    .to_string()
            }
            Self::OpeningRangeIncomplete { found, needed } => {
                format!("The opening range holds {found} of {needed} minutes.")
            }
            Self::NoPreviousDay => "No earlier trading day in the 31 days before.".to_string(),
            Self::NoVolume => "The bars hold no volume.".to_string(),
            Self::TooFewBars { needed } => {
                format!("The day has fewer than {needed} closed bars.")
            }
        }
    }
}

const MICROS_PER_MINUTE: i64 = 60_000_000;

/// The bars of the day that fulfil a rule, in time order.
pub fn evaluate(
    rule: IntradayRule,
    settings: &RuleSettings,
    day: &DayBars<'_>,
) -> Result<Vec<Hit>, NotEvaluated> {
    match rule {
        IntradayRule::OpeningRangeHigh | IntradayRule::OpeningRangeLow => {
            opening_range(rule, settings.opening_range_minutes, day)
        }
        IntradayRule::VwapCrossUp | IntradayRule::VwapCrossDown => vwap_cross(rule, day),
        IntradayRule::PreviousDayHigh | IntradayRule::PreviousDayLow => previous_day(rule, day),
        IntradayRule::DayHigh | IntradayRule::DayLow => Ok(day_extreme(rule, day)),
        IntradayRule::VolumeSpike => volume_spike(settings, day),
    }
}

fn direction_of(rule: IntradayRule) -> Direction {
    if rule.is_upward() {
        Direction::Bullish
    } else {
        Direction::Bearish
    }
}

fn price_hit(rule: IntradayRule, bar: usize, level: f64) -> Hit {
    Hit {
        bar,
        direction: direction_of(rule),
        level: Some(level),
        volume_ratio: None,
    }
}

/// True when `price` lies beyond `level` in the rule's direction.
fn beyond(rule: IntradayRule, price: i64, level: i64) -> bool {
    if rule.is_upward() {
        price > level
    } else {
        price < level
    }
}

/// A close beyond the opening range, when the close before it was not. The
/// first bar after the range counts by itself: a longer bar can hold both the
/// range and the break.
fn opening_range(
    rule: IntradayRule,
    minutes: u32,
    day: &DayBars<'_>,
) -> Result<Vec<Hit>, NotEvaluated> {
    let start_us = day.opening_start_us;
    let end_us = start_us + i64::from(minutes) * MICROS_PER_MINUTE;
    let range: Vec<&IntradayHistoryBar> = day
        .minutes
        .iter()
        .filter(|bar| bar.start_us >= start_us && bar.start_us < end_us)
        .collect();
    let level = if rule.is_upward() {
        range.iter().map(|bar| bar.high).max()
    } else {
        range.iter().map(|bar| bar.low).min()
    };
    let level = match level {
        Some(level) if range.len() as u32 == minutes => level,
        _ => {
            return Err(NotEvaluated::OpeningRangeIncomplete {
                found: range.len() as u32,
                needed: minutes,
            });
        }
    };
    let Some(first) = day.bars.iter().position(|bar| bar.start_us >= end_us) else {
        return Ok(Vec::new());
    };
    Ok((first..day.bars.len())
        .filter(|&index| {
            beyond(rule, day.bars[index].close, level)
                && (index == first || !beyond(rule, day.bars[index - 1].close, level))
        })
        .map(|index| price_hit(rule, index, level as f64))
        .collect())
}

/// A close on the other side of the day's VWAP than the close before it. The
/// VWAP is built from 1-minute bars, (high + low + close) / 3 times volume,
/// from the start of the trading day to the close of each bar.
fn vwap_cross(rule: IntradayRule, day: &DayBars<'_>) -> Result<Vec<Hit>, NotEvaluated> {
    if day.minutes.iter().all(|bar| bar.volume == 0) {
        return Err(NotEvaluated::NoVolume);
    }
    // The sum of three prices times volume, and of volume.
    let (mut value, mut volume) = (0_i128, 0_i128);
    let mut next_minute = 0;
    let mut before: Option<bool> = None;
    let mut hits = Vec::new();
    for (index, bar) in day.bars.iter().enumerate() {
        while let Some(minute) = day
            .minutes
            .get(next_minute)
            .filter(|minute| minute.start_us < bar.end_us)
        {
            let size = i128::from(minute.volume);
            value += (i128::from(minute.high) + i128::from(minute.low) + i128::from(minute.close))
                * size;
            volume += size;
            next_minute += 1;
        }
        if volume == 0 {
            continue;
        }
        let close = i128::from(bar.close) * 3 * volume;
        let is_beyond = if rule.is_upward() {
            close > value
        } else {
            close < value
        };
        if is_beyond && before == Some(false) {
            hits.push(price_hit(rule, index, value as f64 / (3 * volume) as f64));
        }
        before = Some(is_beyond);
    }
    Ok(hits)
}

/// A close beyond the high or low of the last finished day, when the close
/// before it was not. The first bar of the day is compared with that day's close.
fn previous_day(rule: IntradayRule, day: &DayBars<'_>) -> Result<Vec<Hit>, NotEvaluated> {
    let previous = day.previous.ok_or(NotEvaluated::NoPreviousDay)?;
    let level = if rule.is_upward() {
        previous.high
    } else {
        previous.low
    };
    let mut before = previous.close;
    let mut hits = Vec::new();
    for (index, bar) in day.bars.iter().enumerate() {
        if beyond(rule, bar.close, level) && !beyond(rule, before, level) {
            hits.push(price_hit(rule, index, level as f64));
        }
        before = bar.close;
    }
    Ok(hits)
}

/// A bar whose high or low goes beyond every earlier bar of the day.
fn day_extreme(rule: IntradayRule, day: &DayBars<'_>) -> Vec<Hit> {
    let price = |bar: &IntradayHistoryBar| {
        if rule.is_upward() {
            bar.high
        } else {
            bar.low
        }
    };
    let mut hits = Vec::new();
    let mut extreme: Option<i64> = None;
    for (index, bar) in day.bars.iter().enumerate() {
        match extreme {
            Some(level) if beyond(rule, price(bar), level) => {
                hits.push(price_hit(rule, index, level as f64));
                extreme = Some(price(bar));
            }
            Some(_) => {}
            None => extreme = Some(price(bar)),
        }
    }
    hits
}

/// A bar that trades at least the factor times the average volume of the bars
/// before it on the same day.
fn volume_spike(settings: &RuleSettings, day: &DayBars<'_>) -> Result<Vec<Hit>, NotEvaluated> {
    let count = settings.volume_average_bars as usize;
    if day.bars.iter().all(|bar| bar.volume == 0) {
        return Err(NotEvaluated::NoVolume);
    }
    if day.bars.len() <= count {
        return Err(NotEvaluated::TooFewBars {
            needed: settings.volume_average_bars + 1,
        });
    }
    let mut hits = Vec::new();
    for index in count..day.bars.len() {
        let sum: u128 = day.bars[index - count..index]
            .iter()
            .map(|bar| u128::from(bar.volume))
            .sum();
        let bar = &day.bars[index];
        let volume = u128::from(bar.volume) * count as u128;
        if sum == 0 || volume * 100 < sum * u128::from(settings.volume_factor_percent) {
            continue;
        }
        hits.push(Hit {
            bar: index,
            direction: match bar.close.cmp(&bar.open) {
                std::cmp::Ordering::Greater => Direction::Bullish,
                std::cmp::Ordering::Less => Direction::Bearish,
                std::cmp::Ordering::Equal => Direction::Neutral,
            },
            level: None,
            volume_ratio: Some(volume as f64 / sum as f64),
        });
    }
    Ok(hits)
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: i64 = MICROS_PER_MINUTE;

    fn bar(
        minute: i64,
        length: i64,
        ohlc: (i64, i64, i64, i64),
        volume: u64,
    ) -> IntradayHistoryBar {
        IntradayHistoryBar {
            start_us: minute * MINUTE,
            end_us: (minute + length) * MINUTE,
            open: ohlc.0,
            high: ohlc.1,
            low: ohlc.2,
            close: ohlc.3,
            volume,
            open_interest: 0,
            trade_count: 1,
            flags: 0,
        }
    }

    /// A flat minute that trades one price.
    fn minute(at: i64, price: i64, volume: u64) -> IntradayHistoryBar {
        bar(at, 1, (price, price, price, price), volume)
    }

    fn closes(length: i64, closes: &[i64]) -> Vec<IntradayHistoryBar> {
        closes
            .iter()
            .enumerate()
            .map(|(index, &close)| {
                bar(
                    index as i64 * length,
                    length,
                    (close, close, close, close),
                    10,
                )
            })
            .collect()
    }

    fn day<'a>(bars: &'a [IntradayHistoryBar], minutes: &'a [IntradayHistoryBar]) -> DayBars<'a> {
        DayBars {
            bars,
            minutes,
            previous: None,
            opening_start_us: 0,
        }
    }

    fn hit_bars(
        rule: IntradayRule,
        settings: RuleSettings,
        day: &DayBars<'_>,
    ) -> Result<Vec<usize>, NotEvaluated> {
        evaluate(rule, &settings, day).map(|hits| hits.iter().map(|hit| hit.bar).collect())
    }

    #[test]
    fn every_rule_has_its_own_id_and_is_found_by_it() {
        for rule in IntradayRule::ALL {
            assert_eq!(IntradayRule::from_id(rule.id()), Some(rule));
        }
        assert_eq!(IntradayRule::from_id("intraday_unknown"), None);
    }

    #[test]
    fn an_opening_range_break_counts_once_until_price_comes_back() {
        // Five minutes of range between 95 and 105, then 5-minute closes.
        let minutes: Vec<_> = (0..5)
            .map(|at| bar(at, 1, (100, 105, 95, 100), 1))
            .collect();
        let bars = closes(5, &[100, 105, 106, 107, 104, 108, 94, 93]);
        let settings = RuleSettings {
            opening_range_minutes: 5,
            ..RuleSettings::default()
        };
        // A close at the high is not beyond it.
        assert_eq!(
            hit_bars(
                IntradayRule::OpeningRangeHigh,
                settings,
                &day(&bars, &minutes)
            ),
            Ok(vec![2, 5])
        );
        assert_eq!(
            hit_bars(
                IntradayRule::OpeningRangeLow,
                settings,
                &day(&bars, &minutes)
            ),
            Ok(vec![6])
        );
    }

    #[test]
    fn a_bar_longer_than_the_opening_range_still_shows_the_break() {
        let minutes: Vec<_> = (0..5)
            .map(|at| bar(at, 1, (100, 105, 95, 100), 1))
            .collect();
        // The first 15-minute bar holds the range and already closes above it.
        let bars = closes(15, &[110, 111, 112]);
        let settings = RuleSettings {
            opening_range_minutes: 5,
            ..RuleSettings::default()
        };
        assert_eq!(
            hit_bars(
                IntradayRule::OpeningRangeHigh,
                settings,
                &day(&bars, &minutes)
            ),
            Ok(vec![1])
        );
    }

    #[test]
    fn an_opening_range_with_a_missing_minute_is_not_evaluated() {
        let minutes: Vec<_> = [0, 1, 3, 4].map(|at| minute(at, 100, 1)).to_vec();
        let bars = closes(5, &[100, 120]);
        let settings = RuleSettings {
            opening_range_minutes: 5,
            ..RuleSettings::default()
        };
        assert_eq!(
            hit_bars(
                IntradayRule::OpeningRangeHigh,
                settings,
                &day(&bars, &minutes)
            ),
            Err(NotEvaluated::OpeningRangeIncomplete {
                found: 4,
                needed: 5
            })
        );
    }

    #[test]
    fn vwap_uses_only_the_minutes_before_the_close_of_each_bar() {
        // Minute by minute: 100 x 10, 90 x 10, 110 x 30, 80 x 100.
        let minutes = [
            minute(0, 100, 10),
            minute(1, 90, 10),
            minute(2, 110, 30),
            minute(3, 80, 100),
        ];
        let hits = evaluate(
            IntradayRule::VwapCrossUp,
            &RuleSettings::default(),
            &day(&minutes, &minutes),
        )
        .unwrap();
        // VWAP after the third minute: (1000 + 900 + 3300) / 50 = 104.
        assert_eq!(hits.len(), 1);
        assert_eq!((hits[0].bar, hits[0].level), (2, Some(104.0)));
        assert_eq!(hits[0].direction, Direction::Bullish);
        // The first close equals the VWAP, so the second is the first below it.
        assert_eq!(
            hit_bars(
                IntradayRule::VwapCrossDown,
                RuleSettings::default(),
                &day(&minutes, &minutes)
            ),
            Ok(vec![1, 3])
        );
    }

    #[test]
    fn vwap_and_volume_rules_refuse_bars_without_volume() {
        let minutes = [minute(0, 100, 0), minute(1, 101, 0)];
        for rule in [IntradayRule::VwapCrossUp, IntradayRule::VolumeSpike] {
            assert_eq!(
                hit_bars(rule, RuleSettings::default(), &day(&minutes, &minutes)),
                Err(NotEvaluated::NoVolume)
            );
        }
    }

    #[test]
    fn a_gap_over_yesterdays_high_counts_on_the_first_bar() {
        let bars = closes(5, &[111, 112, 109, 113, 89]);
        let mut today = day(&bars, &[]);
        assert_eq!(
            hit_bars(
                IntradayRule::PreviousDayHigh,
                RuleSettings::default(),
                &today
            ),
            Err(NotEvaluated::NoPreviousDay)
        );
        today.previous = Some(PreviousDay {
            high: 110,
            low: 90,
            close: 100,
        });
        assert_eq!(
            hit_bars(
                IntradayRule::PreviousDayHigh,
                RuleSettings::default(),
                &today
            ),
            Ok(vec![0, 3])
        );
        assert_eq!(
            hit_bars(
                IntradayRule::PreviousDayLow,
                RuleSettings::default(),
                &today
            ),
            Ok(vec![4])
        );
    }

    #[test]
    fn a_new_day_high_is_compared_with_every_earlier_bar() {
        let bars = closes(5, &[100, 100, 103, 101, 103, 104]);
        let hits = evaluate(
            IntradayRule::DayHigh,
            &RuleSettings::default(),
            &day(&bars, &[]),
        )
        .unwrap();
        assert_eq!(
            hits.iter()
                .map(|hit| (hit.bar, hit.level))
                .collect::<Vec<_>>(),
            vec![(2, Some(100.0)), (5, Some(103.0))]
        );
    }

    #[test]
    fn a_volume_spike_needs_a_full_average_and_reaches_the_factor_exactly() {
        let settings = RuleSettings {
            volume_average_bars: 3,
            volume_factor_percent: 200,
            ..RuleSettings::default()
        };
        let volumes = [10, 20, 30, 40, 59, 100];
        let bars: Vec<_> = volumes
            .iter()
            .enumerate()
            .map(|(index, &volume)| bar(index as i64 * 5, 5, (100, 101, 99, 99), volume))
            .collect();
        let hits = evaluate(IntradayRule::VolumeSpike, &settings, &day(&bars, &[])).unwrap();
        // 40 against 20 is exactly twice. 59 against 30 is not. 100 against 43 is.
        assert_eq!(
            hits.iter().map(|hit| hit.bar).collect::<Vec<_>>(),
            vec![3, 5]
        );
        assert_eq!(hits[0].volume_ratio, Some(2.0));
        assert_eq!(hits[0].direction, Direction::Bearish);
        assert_eq!(
            hit_bars(IntradayRule::VolumeSpike, settings, &day(&bars[..3], &[])),
            Err(NotEvaluated::TooFewBars { needed: 4 })
        );
    }

    #[test]
    fn no_rule_changes_its_answer_when_later_bars_arrive() {
        // A made-up walk: every prefix of the day must give the hits the whole
        // day gives for those bars.
        let mut seed = 0x9E37_79B9_7F4A_7C15_u64;
        let mut random = |below: u64| {
            seed ^= seed << 13;
            seed ^= seed >> 7;
            seed ^= seed << 17;
            seed % below
        };
        let mut price = 10_000_i64;
        let minutes: Vec<_> = (0..375)
            .map(|at| {
                let open = price;
                price += random(41) as i64 - 20;
                let high = open.max(price) + random(8) as i64;
                let low = open.min(price) - random(8) as i64;
                // Now and then a minute trades far more than the others.
                let heavy = if random(40) == 0 { 20 } else { 1 };
                bar(at, 1, (open, high, low, price), (1 + random(500)) * heavy)
            })
            .collect();
        let bars: Vec<_> = minutes
            .chunks(5)
            .map(|chunk| IntradayHistoryBar {
                end_us: chunk[chunk.len() - 1].end_us,
                high: chunk.iter().map(|bar| bar.high).max().unwrap(),
                low: chunk.iter().map(|bar| bar.low).min().unwrap(),
                close: chunk[chunk.len() - 1].close,
                volume: chunk.iter().map(|bar| bar.volume).sum(),
                ..chunk[0]
            })
            .collect();
        let previous = Some(PreviousDay {
            high: 10_010,
            low: 9_990,
            close: 10_000,
        });
        let settings = RuleSettings::default();
        for rule in IntradayRule::ALL {
            let whole = evaluate(
                rule,
                &settings,
                &DayBars {
                    previous,
                    ..day(&bars, &minutes)
                },
            )
            .unwrap();
            assert!(!whole.is_empty(), "{rule:?} never fired");
            for count in 12..=bars.len() {
                let part = evaluate(
                    rule,
                    &settings,
                    &DayBars {
                        previous,
                        ..day(&bars[..count], &minutes[..count * 5])
                    },
                )
                .unwrap();
                let expected: Vec<Hit> = whole
                    .iter()
                    .copied()
                    .take_while(|hit| hit.bar < count)
                    .collect();
                assert_eq!(part, expected, "{rule:?} after {count} bars");
            }
        }
    }
}
