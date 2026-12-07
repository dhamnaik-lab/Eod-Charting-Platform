//! Native Rust implementations of all 44 TradingView candlestick patterns.
//!
//! Mirrors `src/engine/candlestick/candleProps.ts`, `src/engine/candlestick/definitions.ts`,
//! and `src/plugins/scanner/candlestickScanners.ts` bit-for-bit:
//! - `CandleProps::compute` computes all 19 precomputed arrays ONCE per symbol (including
//!   exact `technicalindicators@3.1.0` 14-EMA body size and 50-SMA + 5-bar fallback trend).
//! - Each of the 44 `candle_*` rules evaluates in `O(1)` at any endpoint index `i`, enabling
//!   both fast single-pass latest-bar scans and `O(N)` paged All-History scans.

use super::reader::NativeBar;
use super::scan::ScanMatchRecord;
use crate::database::binary_eod::u32_to_date;
use crate::scanner_breakaway_gap::{round_js, scalar_number_v1};
use crate::scanner_contract::{ScannerDirectionV1, ScannerScalarValueV1 as Scalar};
use std::collections::BTreeMap;

pub const CANDLESTICK_CATEGORY_ID: &str = "candlestick_patterns";
pub const CANDLESTICK_CATEGORY_NAME: &str = "Candlestick Patterns";

const C_LEN: usize = 14;
const C_SHADOW_PERCENT: f64 = 5.0;
const C_SHADOW_EQUALS_PERCENT: f64 = 100.0;
const C_DOJI_BODY_PERCENT: f64 = 5.0;
const C_FACTOR: f64 = 2.0;

/// All 44 built-in candlestick pattern scanner IDs supported natively in Rust.
pub const SUPPORTED_CANDLESTICK_PATTERN_IDS: [&str; 44] = [
    // 1. Single-candle patterns (15)
    "candle_doji",
    "candle_dragonfly_doji_bullish",
    "candle_gravestone_doji_bearish",
    "candle_doji_star_bullish",
    "candle_doji_star_bearish",
    "candle_hammer_bullish",
    "candle_inverted_hammer_bullish",
    "candle_hanging_man_bearish",
    "candle_shooting_star_bearish",
    "candle_marubozu_white_bullish",
    "candle_marubozu_black_bearish",
    "candle_spinning_top_white",
    "candle_spinning_top_black",
    "candle_long_lower_shadow_bullish",
    "candle_long_upper_shadow_bearish",
    // 2. Two-candle patterns (15)
    "candle_engulfing_bullish",
    "candle_engulfing_bearish",
    "candle_harami_bullish",
    "candle_harami_bearish",
    "candle_harami_cross_bullish",
    "candle_harami_cross_bearish",
    "candle_piercing_bullish",
    "candle_dark_cloud_cover_bearish",
    "candle_tweezer_bottom_bullish",
    "candle_tweezer_top_bearish",
    "candle_kicking_bullish",
    "candle_kicking_bearish",
    "candle_rising_window_bullish",
    "candle_falling_window_bearish",
    "candle_on_neck_bearish",
    // 3. Multi-candle patterns (14)
    "candle_morning_star_bullish",
    "candle_evening_star_bearish",
    "candle_morning_doji_star_bullish",
    "candle_evening_doji_star_bearish",
    "candle_abandoned_baby_bullish",
    "candle_abandoned_baby_bearish",
    "candle_three_white_soldiers_bullish",
    "candle_three_black_crows_bearish",
    "candle_tri_star_bullish",
    "candle_tri_star_bearish",
    "candle_rising_three_methods_bullish",
    "candle_falling_three_methods_bearish",
    "candle_upside_tasuki_gap_bullish",
    "candle_downside_tasuki_gap_bearish",
];

#[derive(Debug, Clone, Copy)]
pub struct CandlestickPatternMeta {
    pub id: &'static str,
    pub name: &'static str,
    pub short_label: &'static str,
    pub direction: ScannerDirectionV1,
    pub candles: usize,
    pub tooltip: &'static str,
}

const CANDLESTICK_META: [CandlestickPatternMeta; 44] = [
    // 1. Single-candle patterns (15)
    CandlestickPatternMeta {
        id: "candle_doji",
        name: "Doji",
        short_label: "DOJ",
        direction: ScannerDirectionV1::Neutral,
        candles: 1,
        tooltip: "Doji: Open and close are virtually equal with balanced shadows, signifying indecision.",
    },
    CandlestickPatternMeta {
        id: "candle_dragonfly_doji_bullish",
        name: "Dragonfly Doji - Bullish",
        short_label: "DF-DOJ",
        direction: ScannerDirectionV1::Bullish,
        candles: 1,
        tooltip: "Dragonfly Doji: Open and close at high with a long lower shadow, indicating strong buying rejection of lows.",
    },
    CandlestickPatternMeta {
        id: "candle_gravestone_doji_bearish",
        name: "Gravestone Doji - Bearish",
        short_label: "GS-DOJ",
        direction: ScannerDirectionV1::Bearish,
        candles: 1,
        tooltip: "Gravestone Doji: Open and close at low with a long upper shadow, indicating strong selling rejection of highs.",
    },
    CandlestickPatternMeta {
        id: "candle_doji_star_bullish",
        name: "Doji Star - Bullish",
        short_label: "D-STAR",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Doji Star Bullish: A Doji gapping down below a long black candle in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_doji_star_bearish",
        name: "Doji Star - Bearish",
        short_label: "D-STAR",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Doji Star Bearish: A Doji gapping up above a long white candle in an uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_hammer_bullish",
        name: "Hammer - Bullish",
        short_label: "HMR",
        direction: ScannerDirectionV1::Bullish,
        candles: 1,
        tooltip: "Hammer: Small upper body with long lower shadow (>= 2x body) at bottom of downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_inverted_hammer_bullish",
        name: "Inverted Hammer - Bullish",
        short_label: "I-HMR",
        direction: ScannerDirectionV1::Bullish,
        candles: 1,
        tooltip: "Inverted Hammer: Small lower body with long upper shadow (>= 2x body) at bottom of downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_hanging_man_bearish",
        name: "Hanging Man - Bearish",
        short_label: "H-MAN",
        direction: ScannerDirectionV1::Bearish,
        candles: 1,
        tooltip: "Hanging Man: Small upper body with long lower shadow (>= 2x body) at top of uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_shooting_star_bearish",
        name: "Shooting Star - Bearish",
        short_label: "STAR",
        direction: ScannerDirectionV1::Bearish,
        candles: 1,
        tooltip: "Shooting Star: Small lower body with long upper shadow (>= 2x body) at top of uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_marubozu_white_bullish",
        name: "Marubozu White - Bullish",
        short_label: "W-MARU",
        direction: ScannerDirectionV1::Bullish,
        candles: 1,
        tooltip: "Marubozu White: Strong green candle with long body and virtually no shadows.",
    },
    CandlestickPatternMeta {
        id: "candle_marubozu_black_bearish",
        name: "Marubozu Black - Bearish",
        short_label: "B-MARU",
        direction: ScannerDirectionV1::Bearish,
        candles: 1,
        tooltip: "Marubozu Black: Strong red candle with long body and virtually no shadows.",
    },
    CandlestickPatternMeta {
        id: "candle_spinning_top_white",
        name: "Spinning Top White",
        short_label: "W-STOP",
        direction: ScannerDirectionV1::Neutral,
        candles: 1,
        tooltip: "Spinning Top White: Small green body with long upper and lower shadows.",
    },
    CandlestickPatternMeta {
        id: "candle_spinning_top_black",
        name: "Spinning Top Black",
        short_label: "B-STOP",
        direction: ScannerDirectionV1::Neutral,
        candles: 1,
        tooltip: "Spinning Top Black: Small red body with long upper and lower shadows.",
    },
    CandlestickPatternMeta {
        id: "candle_long_lower_shadow_bullish",
        name: "Long Lower Shadow - Bullish",
        short_label: "LL-SHD",
        direction: ScannerDirectionV1::Bullish,
        candles: 1,
        tooltip: "Long Lower Shadow: Lower shadow is at least double the body size in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_long_upper_shadow_bearish",
        name: "Long Upper Shadow - Bearish",
        short_label: "LU-SHD",
        direction: ScannerDirectionV1::Bearish,
        candles: 1,
        tooltip: "Long Upper Shadow: Upper shadow is at least double the body size in an uptrend.",
    },
    // 2. Two-candle patterns (15)
    CandlestickPatternMeta {
        id: "candle_engulfing_bullish",
        name: "Engulfing - Bullish",
        short_label: "B-ENG",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Bullish Engulfing: A white candle completely engulfs the prior black candle body in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_engulfing_bearish",
        name: "Engulfing - Bearish",
        short_label: "S-ENG",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Bearish Engulfing: A black candle completely engulfs the prior white candle body in an uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_harami_bullish",
        name: "Harami - Bullish",
        short_label: "B-HAR",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Bullish Harami: A small white candle completely inside the prior long black candle in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_harami_bearish",
        name: "Harami - Bearish",
        short_label: "S-HAR",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Bearish Harami: A small black candle completely inside the prior long white candle in an uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_harami_cross_bullish",
        name: "Harami Cross - Bullish",
        short_label: "B-HARX",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Bullish Harami Cross: A Doji completely inside the prior long black candle in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_harami_cross_bearish",
        name: "Harami Cross - Bearish",
        short_label: "S-HARX",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Bearish Harami Cross: A Doji completely inside the prior long white candle in an uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_piercing_bullish",
        name: "Piercing Line - Bullish",
        short_label: "PRC",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Piercing Line: White candle opens below prior low and closes > 50% into prior black body.",
    },
    CandlestickPatternMeta {
        id: "candle_dark_cloud_cover_bearish",
        name: "Dark Cloud Cover - Bearish",
        short_label: "D-CLD",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Dark Cloud Cover: Black candle opens above prior high and closes > 50% into prior white body.",
    },
    CandlestickPatternMeta {
        id: "candle_tweezer_bottom_bullish",
        name: "Tweezer Bottom - Bullish",
        short_label: "TW-BOT",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Tweezer Bottom: Consecutive matching lows in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_tweezer_top_bearish",
        name: "Tweezer Top - Bearish",
        short_label: "TW-TOP",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Tweezer Top: Consecutive matching highs in an uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_kicking_bullish",
        name: "Kicking - Bullish",
        short_label: "B-KICK",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Bullish Kicking: Black Marubozu followed by gap-up White Marubozu.",
    },
    CandlestickPatternMeta {
        id: "candle_kicking_bearish",
        name: "Kicking - Bearish",
        short_label: "S-KICK",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Bearish Kicking: White Marubozu followed by gap-down Black Marubozu.",
    },
    CandlestickPatternMeta {
        id: "candle_rising_window_bullish",
        name: "Rising Window - Bullish",
        short_label: "R-WIN",
        direction: ScannerDirectionV1::Bullish,
        candles: 2,
        tooltip: "Rising Window: Price gap between current low and prior high in an uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_falling_window_bearish",
        name: "Falling Window - Bearish",
        short_label: "F-WIN",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "Falling Window: Price gap between current high and prior low in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_on_neck_bearish",
        name: "On Neck - Bearish",
        short_label: "ON-NCK",
        direction: ScannerDirectionV1::Bearish,
        candles: 2,
        tooltip: "On Neck: Black candle followed by small white candle whose close equals prior low.",
    },
    // 3. Multi-candle patterns (14)
    CandlestickPatternMeta {
        id: "candle_morning_star_bullish",
        name: "Morning Star - Bullish",
        short_label: "M-STAR",
        direction: ScannerDirectionV1::Bullish,
        candles: 3,
        tooltip: "Morning Star: 3-candle bottom reversal (Long Black -> Small Body -> Long White > 50% Black).",
    },
    CandlestickPatternMeta {
        id: "candle_evening_star_bearish",
        name: "Evening Star - Bearish",
        short_label: "E-STAR",
        direction: ScannerDirectionV1::Bearish,
        candles: 3,
        tooltip: "Evening Star: 3-candle top reversal (Long White -> Small Body -> Long Black > 50% White).",
    },
    CandlestickPatternMeta {
        id: "candle_morning_doji_star_bullish",
        name: "Morning Doji Star - Bullish",
        short_label: "MD-STAR",
        direction: ScannerDirectionV1::Bullish,
        candles: 3,
        tooltip: "Morning Doji Star: Morning Star with an isolated Doji middle candle.",
    },
    CandlestickPatternMeta {
        id: "candle_evening_doji_star_bearish",
        name: "Evening Doji Star - Bearish",
        short_label: "ED-STAR",
        direction: ScannerDirectionV1::Bearish,
        candles: 3,
        tooltip: "Evening Doji Star: Evening Star with an isolated Doji middle candle.",
    },
    CandlestickPatternMeta {
        id: "candle_abandoned_baby_bullish",
        name: "Abandoned Baby - Bullish",
        short_label: "B-AB",
        direction: ScannerDirectionV1::Bullish,
        candles: 3,
        tooltip: "Abandoned Baby Bullish: Rare bottom reversal with Doji gapping below both adjacent candle shadows.",
    },
    CandlestickPatternMeta {
        id: "candle_abandoned_baby_bearish",
        name: "Abandoned Baby - Bearish",
        short_label: "S-AB",
        direction: ScannerDirectionV1::Bearish,
        candles: 3,
        tooltip: "Abandoned Baby Bearish: Rare top reversal with Doji gapping above both adjacent candle shadows.",
    },
    CandlestickPatternMeta {
        id: "candle_three_white_soldiers_bullish",
        name: "Three White Soldiers - Bullish",
        short_label: "3-SOL",
        direction: ScannerDirectionV1::Bullish,
        candles: 3,
        tooltip: "Three White Soldiers: 3 consecutive long green candles closing near highs in a steady uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_three_black_crows_bearish",
        name: "Three Black Crows - Bearish",
        short_label: "3-CRW",
        direction: ScannerDirectionV1::Bearish,
        candles: 3,
        tooltip: "Three Black Crows: 3 consecutive long red candles closing near lows in a steady downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_tri_star_bullish",
        name: "Tri-Star - Bullish",
        short_label: "B-3STR",
        direction: ScannerDirectionV1::Bullish,
        candles: 3,
        tooltip: "Tri-Star Bullish: 3 consecutive Doji with middle Doji gapping lower in a downtrend.",
    },
    CandlestickPatternMeta {
        id: "candle_tri_star_bearish",
        name: "Tri-Star - Bearish",
        short_label: "S-3STR",
        direction: ScannerDirectionV1::Bearish,
        candles: 3,
        tooltip: "Tri-Star Bearish: 3 consecutive Doji with middle Doji gapping higher in an uptrend.",
    },
    CandlestickPatternMeta {
        id: "candle_rising_three_methods_bullish",
        name: "Rising Three Methods - Bullish",
        short_label: "RTM",
        direction: ScannerDirectionV1::Bullish,
        candles: 5,
        tooltip: "Rising Three Methods: Long white candle -> 3 small falling bodies inside its range -> Long white breakout.",
    },
    CandlestickPatternMeta {
        id: "candle_falling_three_methods_bearish",
        name: "Falling Three Methods - Bearish",
        short_label: "FTM",
        direction: ScannerDirectionV1::Bearish,
        candles: 5,
        tooltip: "Falling Three Methods: Long black candle -> 3 small rising bodies inside its range -> Long black breakdown.",
    },
    CandlestickPatternMeta {
        id: "candle_upside_tasuki_gap_bullish",
        name: "Upside Tasuki Gap - Bullish",
        short_label: "U-TAS",
        direction: ScannerDirectionV1::Bullish,
        candles: 3,
        tooltip: "Upside Tasuki Gap: Long white candle -> Gap up white candle -> Black candle opening inside body and closing in gap.",
    },
    CandlestickPatternMeta {
        id: "candle_downside_tasuki_gap_bearish",
        name: "Downside Tasuki Gap - Bearish",
        short_label: "D-TAS",
        direction: ScannerDirectionV1::Bearish,
        candles: 3,
        tooltip: "Downside Tasuki Gap: Long black candle -> Gap down black candle -> White candle opening inside body and closing in gap.",
    },
];

pub fn candlestick_meta(pattern_id: &str) -> Option<&'static CandlestickPatternMeta> {
    CANDLESTICK_META.iter().find(|meta| meta.id == pattern_id)
}

pub fn is_candlestick_pattern_id(pattern_id: &str) -> bool {
    candlestick_meta(pattern_id).is_some()
}

pub fn minimum_bars_for_candlestick_pattern(pattern_id: &str) -> Option<usize> {
    candlestick_meta(pattern_id).map(|meta| meta.candles.max(2))
}

fn score_for_candles(candles: usize) -> f64 {
    if candles >= 3 {
        85.0
    } else if candles == 2 {
        78.0
    } else {
        70.0
    }
}

/// Precomputed OHLC candlestick attributes mirroring `CandlePropsArrays` in TS.
pub struct CandleProps {
    pub body_hi: Vec<f64>,
    pub body_lo: Vec<f64>,
    pub body: Vec<f64>,
    pub small_body: Vec<bool>,
    pub long_body: Vec<bool>,
    pub up_shadow: Vec<f64>,
    pub dn_shadow: Vec<f64>,
    pub has_up_shadow: Vec<bool>,
    pub has_dn_shadow: Vec<bool>,
    pub white_body: Vec<bool>,
    pub black_body: Vec<bool>,
    pub range: Vec<f64>,
    pub is_inside_bar: Vec<bool>,
    pub is_doji_body: Vec<bool>,
    pub doji: Vec<bool>,
    pub down_trend: Vec<bool>,
    pub up_trend: Vec<bool>,
}

impl CandleProps {
    pub fn compute(bars: &[NativeBar]) -> Self {
        let n = bars.len();
        let mut body_hi = vec![0.0; n];
        let mut body_lo = vec![0.0; n];
        let mut body = vec![0.0; n];
        let mut up_shadow = vec![0.0; n];
        let mut dn_shadow = vec![0.0; n];
        let mut range = vec![0.0; n];
        let mut white_body = vec![false; n];
        let mut black_body = vec![false; n];
        let mut has_up_shadow = vec![false; n];
        let mut has_dn_shadow = vec![false; n];
        let mut is_inside_bar = vec![false; n];
        let mut is_doji_body = vec![false; n];
        let mut doji = vec![false; n];

        for i in 0..n {
            let b = &bars[i];
            let hi = b.close.max(b.open);
            let lo = b.close.min(b.open);
            let b_size = hi - lo;
            let r = b.high - b.low;
            let us = b.high - hi;
            let ds = lo - b.low;

            body_hi[i] = hi;
            body_lo[i] = lo;
            body[i] = b_size;
            range[i] = r;
            up_shadow[i] = us;
            dn_shadow[i] = ds;

            white_body[i] = b.close > b.open;
            black_body[i] = b.close < b.open;
            has_up_shadow[i] = us > b_size * (C_SHADOW_PERCENT / 100.0);
            has_dn_shadow[i] = ds > b_size * (C_SHADOW_PERCENT / 100.0);

            if i > 0 {
                is_inside_bar[i] = body_hi[i - 1] > hi && body_lo[i - 1] < lo;
            }

            let eq_shadow = us == ds
                || (ds > 0.0
                    && us > 0.0
                    && ((us - ds).abs() / ds) * 100.0 < C_SHADOW_EQUALS_PERCENT
                    && ((ds - us).abs() / us) * 100.0 < C_SHADOW_EQUALS_PERCENT);

            let is_doji_b = r > 0.0 && b_size <= r * (C_DOJI_BODY_PERCENT / 100.0);
            is_doji_body[i] = is_doji_b;
            doji[i] = is_doji_b && eq_shadow;
        }

        // 14-period EMA of body size (exact technicalindicators@3.1.0 SMA seed + ((v - prev) * k) + prev)
        let mut small_body = vec![false; n];
        let mut long_body = vec![false; n];
        if n > 0 {
            let period = n.min(C_LEN);
            let exponent = 2.0 / (period as f64 + 1.0);
            let seed_sum: f64 = body[..period].iter().sum();
            let mut ema = seed_sum / (period as f64);
            let offset = period - 1;
            for i in 0..n {
                let avg = if i < offset {
                    body[i]
                } else if i == offset {
                    ema
                } else {
                    ema = ((body[i] - ema) * exponent) + ema;
                    ema
                };
                small_body[i] = body[i] < avg;
                long_body[i] = body[i] > avg;
            }
        }

        // 50-period SMA trend detection (exact candleProps.ts semantics + 5-bar fallback)
        let mut up_trend = vec![false; n];
        let mut down_trend = vec![false; n];
        if n >= 5 {
            let trend_period = n.min(50);
            let offset = trend_period - 1;
            let mut sma_raw = Vec::with_capacity(n - offset);
            let mut rolling_sum: f64 = bars[..trend_period].iter().map(|b| b.close).sum();
            sma_raw.push(rolling_sum / (trend_period as f64));
            for i in trend_period..n {
                rolling_sum = rolling_sum - bars[i - trend_period].close + bars[i].close;
                sma_raw.push(rolling_sum / (trend_period as f64));
            }

            for i in 1..n {
                if i >= offset && i - offset > 0 {
                    let curr_sma = sma_raw[i - offset];
                    let prev_sma = sma_raw[i - offset - 1];
                    up_trend[i] = curr_sma > prev_sma;
                    down_trend[i] = curr_sma < prev_sma;
                } else {
                    let lookback = i.min(5);
                    up_trend[i] = bars[i].close > bars[i - lookback].close;
                    down_trend[i] = bars[i].close < bars[i - lookback].close;
                }
            }
        }

        Self {
            body_hi,
            body_lo,
            body,
            small_body,
            long_body,
            up_shadow,
            dn_shadow,
            has_up_shadow,
            has_dn_shadow,
            white_body,
            black_body,
            range,
            is_inside_bar,
            is_doji_body,
            doji,
            down_trend,
            up_trend,
        }
    }
}

/// Evaluates one `candle_*` rule at bar index `i` using precomputed `CandleProps`.
/// Returns `None` if `pattern_id` is not a supported candlestick pattern ID.
pub fn detect_at(pattern_id: &str, p: &CandleProps, bars: &[NativeBar], i: usize) -> Option<bool> {
    if i >= bars.len() {
        return Some(false);
    }
    let matched = match pattern_id {
        // 1. Single-candle patterns (15)
        "candle_doji" => p.doji[i],
        "candle_dragonfly_doji_bullish" => {
            p.is_doji_body[i] && !p.has_up_shadow[i] && p.has_dn_shadow[i]
        }
        "candle_gravestone_doji_bearish" => {
            p.is_doji_body[i] && p.has_up_shadow[i] && !p.has_dn_shadow[i]
        }
        "candle_doji_star_bullish" => {
            i >= 1
                && p.down_trend[i - 1]
                && p.long_body[i - 1]
                && p.black_body[i - 1]
                && p.doji[i]
                && bars[i].high < bars[i - 1].close
        }
        "candle_doji_star_bearish" => {
            i >= 1
                && p.up_trend[i - 1]
                && p.long_body[i - 1]
                && p.white_body[i - 1]
                && p.doji[i]
                && bars[i].low > bars[i - 1].close
        }
        "candle_hammer_bullish" => {
            let hl2 = (bars[i].high + bars[i].low) / 2.0;
            p.small_body[i]
                && p.body[i] > 0.0
                && p.body_lo[i] > hl2
                && p.dn_shadow[i] >= p.body[i] * C_FACTOR
                && !p.has_up_shadow[i]
                && p.down_trend[i]
        }
        "candle_inverted_hammer_bullish" => {
            let hl2 = (bars[i].high + bars[i].low) / 2.0;
            p.small_body[i]
                && p.body[i] > 0.0
                && p.body_hi[i] < hl2
                && p.up_shadow[i] >= p.body[i] * C_FACTOR
                && !p.has_dn_shadow[i]
                && p.down_trend[i]
        }
        "candle_hanging_man_bearish" => {
            let hl2 = (bars[i].high + bars[i].low) / 2.0;
            p.small_body[i]
                && p.body[i] > 0.0
                && p.body_lo[i] > hl2
                && p.dn_shadow[i] >= p.body[i] * C_FACTOR
                && !p.has_up_shadow[i]
                && p.up_trend[i]
        }
        "candle_shooting_star_bearish" => {
            let hl2 = (bars[i].high + bars[i].low) / 2.0;
            p.small_body[i]
                && p.body[i] > 0.0
                && p.body_hi[i] < hl2
                && p.up_shadow[i] >= p.body[i] * C_FACTOR
                && !p.has_dn_shadow[i]
                && p.up_trend[i]
        }
        "candle_marubozu_white_bullish" => {
            p.long_body[i] && p.white_body[i] && !p.has_up_shadow[i] && !p.has_dn_shadow[i]
        }
        "candle_marubozu_black_bearish" => {
            p.long_body[i] && p.black_body[i] && !p.has_up_shadow[i] && !p.has_dn_shadow[i]
        }
        "candle_spinning_top_white" => {
            p.small_body[i]
                && p.white_body[i]
                && p.has_up_shadow[i]
                && p.has_dn_shadow[i]
                && !p.is_doji_body[i]
        }
        "candle_spinning_top_black" => {
            p.small_body[i]
                && p.black_body[i]
                && p.has_up_shadow[i]
                && p.has_dn_shadow[i]
                && !p.is_doji_body[i]
        }
        "candle_long_lower_shadow_bullish" => {
            p.down_trend[i] && p.has_dn_shadow[i] && p.dn_shadow[i] > p.body[i] * C_FACTOR
        }
        "candle_long_upper_shadow_bearish" => {
            p.up_trend[i] && p.has_up_shadow[i] && p.up_shadow[i] > p.body[i] * C_FACTOR
        }
        // 2. Two-candle patterns (15)
        "candle_engulfing_bullish" => {
            i >= 1
                && p.down_trend[i - 1]
                && p.white_body[i]
                && p.long_body[i]
                && p.black_body[i - 1]
                && p.small_body[i - 1]
                && p.body_hi[i] >= p.body_hi[i - 1]
                && p.body_lo[i] <= p.body_lo[i - 1]
                && (p.body_hi[i] > p.body_hi[i - 1] || p.body_lo[i] < p.body_lo[i - 1])
        }
        "candle_engulfing_bearish" => {
            i >= 1
                && p.up_trend[i - 1]
                && p.black_body[i]
                && p.long_body[i]
                && p.white_body[i - 1]
                && p.small_body[i - 1]
                && p.body_hi[i] >= p.body_hi[i - 1]
                && p.body_lo[i] <= p.body_lo[i - 1]
                && (p.body_hi[i] > p.body_hi[i - 1] || p.body_lo[i] < p.body_lo[i - 1])
        }
        "candle_harami_bullish" => {
            i >= 1
                && p.down_trend[i - 1]
                && p.long_body[i - 1]
                && p.black_body[i - 1]
                && p.white_body[i]
                && p.small_body[i]
                && p.is_inside_bar[i]
        }
        "candle_harami_bearish" => {
            i >= 1
                && p.up_trend[i - 1]
                && p.long_body[i - 1]
                && p.white_body[i - 1]
                && p.black_body[i]
                && p.small_body[i]
                && p.is_inside_bar[i]
        }
        "candle_harami_cross_bullish" => {
            i >= 1
                && p.down_trend[i - 1]
                && p.long_body[i - 1]
                && p.black_body[i - 1]
                && p.doji[i]
                && p.is_inside_bar[i]
        }
        "candle_harami_cross_bearish" => {
            i >= 1
                && p.up_trend[i - 1]
                && p.long_body[i - 1]
                && p.white_body[i - 1]
                && p.doji[i]
                && p.is_inside_bar[i]
        }
        "candle_piercing_bullish" => {
            i >= 1
                && p.down_trend[i - 1]
                && p.black_body[i - 1]
                && p.long_body[i - 1]
                && p.white_body[i]
                && p.long_body[i]
                && bars[i].open < bars[i - 1].low
                && bars[i].close > (bars[i - 1].open + bars[i - 1].close) / 2.0
                && bars[i].close <= bars[i - 1].open
        }
        "candle_dark_cloud_cover_bearish" => {
            i >= 1
                && p.up_trend[i - 1]
                && p.white_body[i - 1]
                && p.long_body[i - 1]
                && p.black_body[i]
                && p.long_body[i]
                && bars[i].open > bars[i - 1].high
                && bars[i].close < (bars[i - 1].open + bars[i - 1].close) / 2.0
                && bars[i].close >= bars[i - 1].open
        }
        "candle_tweezer_bottom_bullish" => {
            i >= 1
                && p.down_trend[i - 1]
                && p.black_body[i - 1]
                && p.white_body[i]
                && (bars[i].low - bars[i - 1].low).abs() <= (p.range[i] + p.range[i - 1]) * 0.05
        }
        "candle_tweezer_top_bearish" => {
            i >= 1
                && p.up_trend[i - 1]
                && p.white_body[i - 1]
                && p.black_body[i]
                && (bars[i].high - bars[i - 1].high).abs() <= (p.range[i] + p.range[i - 1]) * 0.05
        }
        "candle_kicking_bullish" => {
            i >= 1
                && p.black_body[i - 1]
                && !p.has_up_shadow[i - 1]
                && !p.has_dn_shadow[i - 1]
                && p.white_body[i]
                && !p.has_up_shadow[i]
                && !p.has_dn_shadow[i]
                && bars[i].open > bars[i - 1].open
        }
        "candle_kicking_bearish" => {
            i >= 1
                && p.white_body[i - 1]
                && !p.has_up_shadow[i - 1]
                && !p.has_dn_shadow[i - 1]
                && p.black_body[i]
                && !p.has_up_shadow[i]
                && !p.has_dn_shadow[i]
                && bars[i].open < bars[i - 1].open
        }
        "candle_rising_window_bullish" => {
            i >= 1 && p.up_trend[i - 1] && bars[i].low > bars[i - 1].high
        }
        "candle_falling_window_bearish" => {
            i >= 1 && p.down_trend[i - 1] && bars[i].high < bars[i - 1].low
        }
        "candle_on_neck_bearish" => {
            i >= 1
                && p.down_trend[i - 1]
                && p.long_body[i - 1]
                && p.black_body[i - 1]
                && p.white_body[i]
                && bars[i].open < bars[i - 1].low
                && (bars[i].close - bars[i - 1].low).abs() <= p.range[i] * 0.1
        }
        // 3. Multi-candle patterns (14)
        "candle_morning_star_bullish" => {
            i >= 2
                && p.down_trend[i - 2]
                && p.long_body[i - 2]
                && p.black_body[i - 2]
                && p.small_body[i - 1]
                && p.long_body[i]
                && p.white_body[i]
                && bars[i].close > (bars[i - 2].open + bars[i - 2].close) / 2.0
        }
        "candle_evening_star_bearish" => {
            i >= 2
                && p.up_trend[i - 2]
                && p.long_body[i - 2]
                && p.white_body[i - 2]
                && p.small_body[i - 1]
                && p.long_body[i]
                && p.black_body[i]
                && bars[i].close < (bars[i - 2].open + bars[i - 2].close) / 2.0
        }
        "candle_morning_doji_star_bullish" => {
            i >= 2
                && p.down_trend[i - 2]
                && p.long_body[i - 2]
                && p.black_body[i - 2]
                && p.doji[i - 1]
                && bars[i - 1].high < bars[i - 2].close
                && p.long_body[i]
                && p.white_body[i]
                && bars[i].close > (bars[i - 2].open + bars[i - 2].close) / 2.0
        }
        "candle_evening_doji_star_bearish" => {
            i >= 2
                && p.up_trend[i - 2]
                && p.long_body[i - 2]
                && p.white_body[i - 2]
                && p.doji[i - 1]
                && bars[i - 1].low > bars[i - 2].close
                && p.long_body[i]
                && p.black_body[i]
                && bars[i].close < (bars[i - 2].open + bars[i - 2].close) / 2.0
        }
        "candle_abandoned_baby_bullish" => {
            i >= 2
                && p.down_trend[i - 2]
                && p.black_body[i - 2]
                && p.is_doji_body[i - 1]
                && bars[i - 2].low > bars[i - 1].high
                && p.white_body[i]
                && bars[i - 1].high < bars[i].low
        }
        "candle_abandoned_baby_bearish" => {
            i >= 2
                && p.up_trend[i - 2]
                && p.white_body[i - 2]
                && p.is_doji_body[i - 1]
                && bars[i - 2].high < bars[i - 1].low
                && p.black_body[i]
                && bars[i - 1].low > bars[i].high
        }
        "candle_three_white_soldiers_bullish" => {
            i >= 2
                && p.white_body[i]
                && p.white_body[i - 1]
                && p.white_body[i - 2]
                && bars[i].close > bars[i - 1].close
                && bars[i - 1].close > bars[i - 2].close
                && p.dn_shadow[i] < p.body[i] * 0.3
                && p.dn_shadow[i - 1] < p.body[i - 1] * 0.3
                && bars[i].open > bars[i - 1].open
                && bars[i - 1].open > bars[i - 2].open
        }
        "candle_three_black_crows_bearish" => {
            i >= 2
                && p.black_body[i]
                && p.black_body[i - 1]
                && p.black_body[i - 2]
                && bars[i].close < bars[i - 1].close
                && bars[i - 1].close < bars[i - 2].close
                && p.up_shadow[i] < p.body[i] * 0.3
                && p.up_shadow[i - 1] < p.body[i - 1] * 0.3
                && bars[i].open < bars[i - 1].open
                && bars[i - 1].open < bars[i - 2].open
        }
        "candle_tri_star_bullish" => {
            i >= 2
                && p.down_trend[i - 2]
                && p.doji[i - 2]
                && p.doji[i - 1]
                && p.doji[i]
                && p.body_lo[i - 1] < p.body_lo[i - 2]
                && p.body_lo[i] > p.body_lo[i - 1]
        }
        "candle_tri_star_bearish" => {
            i >= 2
                && p.up_trend[i - 2]
                && p.doji[i - 2]
                && p.doji[i - 1]
                && p.doji[i]
                && p.body_hi[i - 1] > p.body_hi[i - 2]
                && p.body_hi[i] < p.body_hi[i - 1]
        }
        "candle_rising_three_methods_bullish" => {
            i >= 4
                && p.up_trend[i - 4]
                && p.long_body[i - 4]
                && p.white_body[i - 4]
                && p.small_body[i - 3]
                && p.black_body[i - 3]
                && bars[i - 3].high < bars[i - 4].high
                && bars[i - 3].low > bars[i - 4].low
                && p.small_body[i - 2]
                && bars[i - 2].high < bars[i - 4].high
                && bars[i - 2].low > bars[i - 4].low
                && p.small_body[i - 1]
                && bars[i - 1].high < bars[i - 4].high
                && bars[i - 1].low > bars[i - 4].low
                && p.long_body[i]
                && p.white_body[i]
                && bars[i].close > bars[i - 4].close
        }
        "candle_falling_three_methods_bearish" => {
            i >= 4
                && p.down_trend[i - 4]
                && p.long_body[i - 4]
                && p.black_body[i - 4]
                && p.small_body[i - 3]
                && p.white_body[i - 3]
                && bars[i - 3].high < bars[i - 4].high
                && bars[i - 3].low > bars[i - 4].low
                && p.small_body[i - 2]
                && bars[i - 2].high < bars[i - 4].high
                && bars[i - 2].low > bars[i - 4].low
                && p.small_body[i - 1]
                && bars[i - 1].high < bars[i - 4].high
                && bars[i - 1].low > bars[i - 4].low
                && p.long_body[i]
                && p.black_body[i]
                && bars[i].close < bars[i - 4].close
        }
        "candle_upside_tasuki_gap_bullish" => {
            i >= 2
                && p.up_trend[i - 2]
                && p.long_body[i - 2]
                && p.white_body[i - 2]
                && p.white_body[i - 1]
                && bars[i - 1].open > bars[i - 2].close
                && p.black_body[i]
                && bars[i].open > bars[i - 1].open
                && bars[i].open < bars[i - 1].close
                && bars[i].close < bars[i - 1].open
                && bars[i].close > bars[i - 2].close
        }
        "candle_downside_tasuki_gap_bearish" => {
            i >= 2
                && p.down_trend[i - 2]
                && p.long_body[i - 2]
                && p.black_body[i - 2]
                && p.black_body[i - 1]
                && bars[i - 1].open < bars[i - 2].close
                && p.white_body[i]
                && bars[i].open < bars[i - 1].open
                && bars[i].open > bars[i - 1].close
                && bars[i].close > bars[i - 1].open
                && bars[i].close < bars[i - 2].close
        }
        _ => return None,
    };
    Some(matched)
}

/// Evaluates one candlestick pattern at index `i` and builds its `ScanMatchRecord` when matched.
pub fn evaluate_candlestick_at(
    pattern_id: &str,
    rule_id: &str,
    exchange: &str,
    symbol: &str,
    props: &CandleProps,
    bars: &[NativeBar],
    i: usize,
) -> Option<Option<ScanMatchRecord>> {
    let meta = candlestick_meta(pattern_id)?;
    let matched = detect_at(pattern_id, props, bars, i)?;
    if !matched {
        return Some(None);
    }

    let bar = &bars[i];
    let body_pct = if props.range[i] > 0.0 {
        round_js((props.body[i] / props.range[i]) * 100.0, 2)
    } else {
        0.0
    };
    let score = score_for_candles(meta.candles);
    let mut values = BTreeMap::new();
    values.insert(
        "close".to_string(),
        scalar_number_v1(round_js(bar.close, 2)),
    );
    values.insert("body_pct".to_string(), scalar_number_v1(body_pct));
    values.insert("candles".to_string(), Scalar::Integer(meta.candles as i64));
    values.insert(
        "pattern_label".to_string(),
        Scalar::Text(meta.short_label.to_string()),
    );

    Some(Some(ScanMatchRecord {
        exchange: exchange.to_string(),
        symbol: symbol.to_string(),
        rule_id: rule_id.to_string(),
        date: u32_to_date(bar.date),
        value: Some(score),
        scanner_name: Some(meta.name.to_string()),
        category_id: Some(CANDLESTICK_CATEGORY_ID.to_string()),
        category_name: Some(CANDLESTICK_CATEGORY_NAME.to_string()),
        direction: Some(ScanMatchRecord::direction_wire_text(meta.direction)),
        score: Some(score),
        reasons: Some(vec![meta.tooltip.to_string()]),
        values: Some(values),
        source: None,
        pattern: None,
        history: None,
    }))
}
