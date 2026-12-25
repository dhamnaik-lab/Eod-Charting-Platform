// The candle patterns of the intraday scan (scanner roadmap, part 7c).
//
// - The patterns are the 44 of the daily Scanner and of the chart's candle
//   marks (`native_scanner/candlestick_patterns.rs`). There is no second set.
// - A pattern compares a bar with the bars before it, also with those of the
//   day before: the size of the bodies over 14 bars, the trend over 50.
// - Prices are judged as decimals, the way a chart gets them. On a border
//   case whole numbers can give another answer than the chart.
// - A bar is judged by itself and the bars before it. A later bar never
//   changes the answer.

use std::ops::Range;

use super::intraday_scan_rules::{Direction, Hit};
use crate::native_scanner::candlestick_patterns::{
    candlestick_meta, detect_at, CandleProps, SUPPORTED_CANDLESTICK_PATTERN_IDS,
};
use crate::native_scanner::reader::NativeBar;
use crate::scanner_contract::ScannerDirectionV1;

/// What a note about all candle patterns of a symbol is filed under.
pub const CANDLES_NOTE_ID: &str = "candle_patterns";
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

/// The candles of one symbol.
pub struct Candles<'a> {
    bars: &'a [NativeBar],
    props: CandleProps,
}

impl<'a> Candles<'a> {
    pub fn new(bars: &'a [NativeBar]) -> Candles<'a> {
        Candles {
            props: CandleProps::compute(bars),
            bars,
        }
    }

    /// The bars of `judged` that show a pattern, in time order.
    pub fn hits(&self, pattern_id: &str, judged: Range<usize>) -> Vec<Hit> {
        let Some(meta) = candlestick_meta(pattern_id) else {
            return Vec::new();
        };
        let direction = match meta.direction {
            ScannerDirectionV1::Bullish => Direction::Bullish,
            ScannerDirectionV1::Bearish => Direction::Bearish,
            ScannerDirectionV1::Neutral => Direction::Neutral,
        };
        judged
            .filter(|&bar| detect_at(pattern_id, &self.props, self.bars, bar) == Some(true))
            .map(|bar| Hit {
                bar,
                direction,
                level: None,
                volume_ratio: None,
            })
            .collect()
    }
}
