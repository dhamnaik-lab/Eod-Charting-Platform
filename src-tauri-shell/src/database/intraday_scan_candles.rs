// The candle patterns of the intraday scan (scanner roadmap, part 7c).
//
// - The patterns are the 44 of the daily Scanner and of the chart's candle
//   marks (`native_scanner/candlestick_patterns.rs`). There is no second set.
// - A pattern compares a bar with the bars before it, also with those of the
//   day before: the size of the bodies over 14 bars, the trend over 50. So a
//   scan reads bars from before the day.
// - Prices are judged as decimals, the way a chart gets them. On a border
//   case whole numbers can give another answer than the chart.
// - A bar is judged by itself and the bars before it. A later bar never
//   changes the answer.

use super::intraday_history::IntradayHistoryBar;
use super::intraday_scan_rules::{Direction, Hit};
use crate::native_scanner::candlestick_patterns::{
    candlestick_meta, detect_at, CandleProps, SUPPORTED_CANDLESTICK_PATTERN_IDS,
};
use crate::native_scanner::reader::NativeBar;
use crate::scanner_contract::ScannerDirectionV1;

/// What a note about all candle patterns of a symbol is filed under.
pub const CANDLES_NOTE_ID: &str = "candle_patterns";
/// How many bars before the scanned day are read. In 60 days of three symbols,
/// 200 gave the matches a chart gives with all bars.
pub const CANDLE_HISTORY_BARS: usize = 300;
/// How many bars must lie before a bar, for the usual size of a body. With
/// fewer, `CandleProps` takes a shorter average, and an early bar would be
/// judged anew with every later one. The trend needs no such limit: up to the
/// 50th bar it is taken from the last five bars, as on a chart.
pub const CANDLE_BARS_BEFORE: usize = 14;

/// The id of a candle pattern as the scan keeps it, or `None` for another rule.
pub fn candle_id(id: &str) -> Option<&'static str> {
    SUPPORTED_CANDLESTICK_PATTERN_IDS
        .into_iter()
        .find(|known| *known == id)
}

/// The candles of one symbol up to the newest closed bar.
pub struct Candles {
    bars: Vec<NativeBar>,
    props: CandleProps,
    /// The place of the scanned day's first bar.
    day_start: usize,
}

impl Candles {
    /// `bars` are in time order, and those from `day_start` on are of the scanned day.
    pub fn new(bars: &[IntradayHistoryBar], day_start: usize, price_scale: f64) -> Candles {
        let price = |units: i64| units as f64 / price_scale;
        let bars: Vec<NativeBar> = bars
            .iter()
            .map(|bar| NativeBar {
                // The patterns look at the order of the bars, not at dates.
                date: 0,
                open: price(bar.open),
                high: price(bar.high),
                low: price(bar.low),
                close: price(bar.close),
                prev_close: None,
                volume: bar.volume as f64,
                open_interest: 0.0,
            })
            .collect();
        Candles {
            props: CandleProps::compute(&bars),
            bars,
            day_start,
        }
    }

    /// The first bar that has enough bars before it.
    fn first_judged(&self) -> usize {
        self.day_start.max(CANDLE_BARS_BEFORE).min(self.bars.len())
    }

    /// How many bars of the day cannot be judged.
    pub fn not_judged(&self) -> usize {
        self.first_judged() - self.day_start
    }

    /// True when no bar of the day can be judged.
    pub fn none_judged(&self) -> bool {
        self.first_judged() == self.bars.len()
    }

    /// The bars of the day that show a pattern, in time order. A hit names the
    /// bar by its place in the day.
    pub fn hits(&self, pattern_id: &str) -> Vec<Hit> {
        let Some(meta) = candlestick_meta(pattern_id) else {
            return Vec::new();
        };
        let direction = match meta.direction {
            ScannerDirectionV1::Bullish => Direction::Bullish,
            ScannerDirectionV1::Bearish => Direction::Bearish,
            ScannerDirectionV1::Neutral => Direction::Neutral,
        };
        (self.first_judged()..self.bars.len())
            .filter(|&index| detect_at(pattern_id, &self.props, &self.bars, index) == Some(true))
            .map(|index| Hit {
                bar: index - self.day_start,
                direction,
                level: None,
                volume_ratio: None,
            })
            .collect()
    }
}
