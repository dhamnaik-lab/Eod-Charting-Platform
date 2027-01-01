//! WP-05 Phase 5B: bounded read-only bar-level alert evaluator for native scans.
//!
//! Evaluates `price`, `indicator` (Close-only EMA/RSI/MACD matching `technicalindicators`),
//! and `drawing` (`hline`, `trendline`, `ray`) rules in parallel over each target's
//! already-loaded `NativeBar` slice. TypeScript remains the sole owner of suppression,
//! `en-IN` formatting, rule mutation, and profile settings persistence.

use super::{ast::NativeScanRequestV1, reader::NativeBar, scan::ScanTarget};
use crate::database::binary_eod::u32_to_date;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

pub(super) const EVALUATOR_VERSION: u32 = 1;
pub(super) const MAX_ALERT_RULES: usize = 128;
pub(super) const MAX_ALERT_HITS: usize = 4096;
pub(super) const MAX_RULE_ID_BYTES: usize = 128;
pub(super) const MAX_SYMBOL_BYTES: usize = 64;
pub(super) const MAX_INDICATOR_PERIOD: usize = 500;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BarAlertBatch {
    pub evaluator_version: u32,
    pub rules: Vec<BarAlertRule>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct BarAlertRule {
    pub id: String,
    pub scope: AlertScope,
    #[serde(default)]
    pub exchange: Option<String>,
    #[serde(default)]
    pub symbol: Option<String>,
    pub condition: BarAlertCondition,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub(super) enum AlertScope {
    #[serde(rename = "current-chart")]
    CurrentChart,
    #[serde(rename = "any-scanned-symbol")]
    AnyScannedSymbol,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub(super) enum BarAlertCondition {
    Price {
        field: PriceField,
        operator: AlertOperator,
        value: f64,
    },
    Indicator {
        left: String,
        #[serde(default)]
        right: Option<String>,
        operator: AlertOperator,
        #[serde(default)]
        value: Option<f64>,
    },
    Drawing {
        #[serde(rename = "drawingKind")]
        drawing_kind: DrawingKind,
        operator: DrawingOperator,
        #[serde(default)]
        price: Option<f64>,
        #[serde(default, rename = "startIndex")]
        start_index: Option<i64>,
        #[serde(default, rename = "startDate")]
        start_date: Option<String>,
        #[serde(default, rename = "startPrice")]
        start_price: Option<f64>,
        #[serde(default, rename = "endIndex")]
        end_index: Option<i64>,
        #[serde(default, rename = "endDate")]
        end_date: Option<String>,
        #[serde(default, rename = "endPrice")]
        end_price: Option<f64>,
        /// The line is straight on a log scale: equal steps in percent, not in price.
        #[serde(default, rename = "logScale")]
        log_scale: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub(super) enum PriceField {
    #[serde(rename = "open")]
    Open,
    #[serde(rename = "high")]
    High,
    #[serde(rename = "low")]
    Low,
    #[serde(rename = "close")]
    Close,
    #[serde(rename = "volume")]
    Volume,
    #[serde(rename = "changePercent")]
    ChangePercent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum AlertOperator {
    Above,
    Below,
    CrossesAbove,
    CrossesBelow,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum DrawingKind {
    Hline,
    Trendline,
    Ray,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(super) enum DrawingOperator {
    Crosses,
    CrossesAbove,
    CrossesBelow,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BarAlertHitV1 {
    pub rule_id: String,
    pub exchange: String,
    pub symbol: String,
    pub date: String,
    pub trigger_value: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
enum IndicatorSeriesKey {
    PriceClose,
    Ema(usize),
    Rsi(usize),
    Macd(usize, usize, usize),
    MacdSignal(usize, usize, usize),
}

impl IndicatorSeriesKey {
    fn parse(raw: &str) -> Option<Self> {
        if raw == "price.close" {
            return Some(Self::PriceClose);
        }
        let parts: Vec<&str> = raw.split('.').collect();
        match parts.as_slice() {
            ["ema", p] => parse_period(p).map(Self::Ema),
            ["rsi", p] => parse_period(p).map(Self::Rsi),
            ["macd", f, s, sig] => Some(Self::Macd(
                parse_period(f)?,
                parse_period(s)?,
                parse_period(sig)?,
            )),
            ["macdSignal", f, s, sig] => Some(Self::MacdSignal(
                parse_period(f)?,
                parse_period(s)?,
                parse_period(sig)?,
            )),
            _ => None,
        }
    }
}

fn parse_period(raw: &str) -> Option<usize> {
    if raw.is_empty() || !raw.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let parsed: usize = raw.parse().ok()?;
    (1..=MAX_INDICATOR_PERIOD)
        .contains(&parsed)
        .then_some(parsed)
}

impl BarAlertBatch {
    pub(super) fn validate(&self, request: &NativeScanRequestV1) -> Result<(), &'static str> {
        if self.evaluator_version != EVALUATOR_VERSION {
            return Err("Unsupported bar alert evaluator version.");
        }
        if request.evaluation.evaluate_history
            || !request.evaluation.is_supported_native_price_basis()
            || request.evaluation.lookback_bars.is_none()
        {
            return Err(
                "Bar alerts require a bounded raw or canonical adjusted latest-only native scan.",
            );
        }
        if self.rules.is_empty() || self.rules.len() > MAX_ALERT_RULES {
            return Err("Bar alert rule count is empty or exceeds the native limit.");
        }
        let mut ids = HashSet::with_capacity(self.rules.len());
        for rule in &self.rules {
            if rule.id.trim().is_empty()
                || rule.id.len() > MAX_RULE_ID_BYTES
                || !ids.insert(rule.id.as_str())
            {
                return Err("A bar alert rule has an invalid or duplicate ID.");
            }
            if rule
                .exchange
                .as_ref()
                .is_some_and(|v| v.len() > MAX_SYMBOL_BYTES)
                || rule
                    .symbol
                    .as_ref()
                    .is_some_and(|v| v.len() > MAX_SYMBOL_BYTES)
            {
                return Err("A bar alert rule exchange or symbol exceeds length limits.");
            }
            match &rule.condition {
                BarAlertCondition::Price { value, .. } => {
                    if !value.is_finite() {
                        return Err("A price alert rule has a non-finite threshold.");
                    }
                }
                BarAlertCondition::Indicator {
                    left, right, value, ..
                } => {
                    if IndicatorSeriesKey::parse(left).is_none() {
                        return Err("An indicator alert rule has an unsupported left series key.");
                    }
                    if let Some(right_key) = right {
                        if IndicatorSeriesKey::parse(right_key).is_none() {
                            return Err(
                                "An indicator alert rule has an unsupported right series key.",
                            );
                        }
                    } else if !value.is_some_and(f64::is_finite) {
                        return Err("An indicator alert rule requires a finite threshold.");
                    }
                }
                BarAlertCondition::Drawing {
                    drawing_kind,
                    price,
                    start_price,
                    end_price,
                    start_date,
                    end_date,
                    ..
                } => {
                    if start_date.as_ref().is_some_and(|d| d.len() > 16)
                        || end_date.as_ref().is_some_and(|d| d.len() > 16)
                    {
                        return Err("A drawing alert anchor date is invalid.");
                    }
                    match drawing_kind {
                        DrawingKind::Hline => {
                            if !price.is_some_and(f64::is_finite) {
                                return Err("An hline drawing alert requires a finite price.");
                            }
                        }
                        DrawingKind::Trendline | DrawingKind::Ray => {
                            if !start_price.is_some_and(f64::is_finite)
                                || !end_price.is_some_and(f64::is_finite)
                            {
                                return Err(
                                    "A trendline/ray drawing alert requires finite anchor prices.",
                                );
                            }
                        }
                    }
                }
            }
        }
        Ok(())
    }
}

/// Evaluates all bar-level alert rules for one target in exact TypeScript order:
/// `price` -> `indicator` -> `drawing`.
pub(super) fn evaluate_target(
    target: &ScanTarget,
    bars: &[NativeBar],
    batch: &BarAlertBatch,
    lookback_bars: Option<usize>,
) -> Vec<BarAlertHitV1> {
    let alert_bars = match lookback_bars {
        Some(limit) if bars.len() > limit => &bars[bars.len() - limit..],
        _ => bars,
    };
    if alert_bars.len() < 2 {
        return Vec::new();
    }

    let latest_index = alert_bars.len() - 1;
    let previous_index = alert_bars.len() - 2;
    let latest = &alert_bars[latest_index];
    let previous = &alert_bars[previous_index];
    let latest_date = u32_to_date(latest.date);

    let mut hits = Vec::new();

    // Pass 1: price rules (mirrors scannerRunner.ts:75)
    for rule in &batch.rules {
        if !matches_target(rule, target) {
            continue;
        }
        let BarAlertCondition::Price {
            field,
            operator,
            value,
        } = &rule.condition
        else {
            continue;
        };
        let Some(latest_value) = get_price_field(*field, latest, Some(previous)) else {
            continue;
        };
        // Exact TS parity (eodAlerts.ts:799): previous bar passes `None` as its predecessor,
        // so `changePercent` previousValue is always None and crosses never fire.
        let previous_value = get_price_field(*field, previous, None);
        if evaluate_operator(*operator, latest_value, *value, previous_value, *value) {
            hits.push(BarAlertHitV1 {
                rule_id: rule.id.clone(),
                exchange: target.exchange.clone(),
                symbol: target.symbol.clone(),
                date: latest_date.clone(),
                trigger_value: latest_value,
            });
        }
    }

    // Pass 2: indicator rules (mirrors scannerRunner.ts:76)
    let indicator_rules: Vec<&BarAlertRule> = batch
        .rules
        .iter()
        .filter(|rule| {
            matches!(rule.condition, BarAlertCondition::Indicator { .. })
                && matches_target(rule, target)
        })
        .collect();
    if !indicator_rules.is_empty() {
        let closes: Vec<f64> = alert_bars.iter().map(|bar| bar.close).collect();
        let mut series_cache: HashMap<IndicatorSeriesKey, Vec<Option<f64>>> = HashMap::new();
        for rule in indicator_rules {
            let BarAlertCondition::Indicator {
                left,
                right,
                operator,
                value,
            } = &rule.condition
            else {
                continue;
            };
            let Some(left_key) = IndicatorSeriesKey::parse(left) else {
                continue;
            };
            let right_key_opt = right.as_deref().and_then(IndicatorSeriesKey::parse);
            if right.is_some() && right_key_opt.is_none() {
                continue;
            }
            let pair_right_key = right_key_opt.unwrap_or(IndicatorSeriesKey::PriceClose);

            let (left_prev, left_latest) = match latest_pair(&mut series_cache, &closes, left_key) {
                Some(pair) => pair,
                None => continue,
            };
            let (raw_right_prev, raw_right_latest) =
                match latest_pair(&mut series_cache, &closes, pair_right_key) {
                    Some(pair) => pair,
                    None => continue,
                };
            let (right_prev, right_latest) = if right_key_opt.is_some() {
                (raw_right_prev, raw_right_latest)
            } else {
                match *value {
                    Some(threshold) if threshold.is_finite() => (threshold, threshold),
                    _ => continue,
                }
            };
            if evaluate_operator(
                *operator,
                left_latest,
                right_latest,
                Some(left_prev),
                right_prev,
            ) {
                hits.push(BarAlertHitV1 {
                    rule_id: rule.id.clone(),
                    exchange: target.exchange.clone(),
                    symbol: target.symbol.clone(),
                    date: latest_date.clone(),
                    trigger_value: left_latest,
                });
            }
        }
    }

    // Pass 3: drawing rules (mirrors scannerRunner.ts:77)
    for rule in &batch.rules {
        if !matches_target(rule, target) {
            continue;
        }
        let BarAlertCondition::Drawing {
            drawing_kind,
            operator,
            price,
            start_index,
            start_date,
            start_price,
            end_index,
            end_date,
            end_price,
            log_scale,
        } = &rule.condition
        else {
            continue;
        };
        let Some(latest_line) = drawing_line_value(
            *drawing_kind,
            *price,
            *start_index,
            start_date.as_deref(),
            *start_price,
            *end_index,
            end_date.as_deref(),
            *end_price,
            *log_scale,
            alert_bars,
            latest_index,
        ) else {
            continue;
        };
        let Some(previous_line) = drawing_line_value(
            *drawing_kind,
            *price,
            *start_index,
            start_date.as_deref(),
            *start_price,
            *end_index,
            end_date.as_deref(),
            *end_price,
            *log_scale,
            alert_bars,
            previous_index,
        ) else {
            continue;
        };
        let crosses_above = previous.close <= previous_line && latest.close > latest_line;
        let crosses_below = previous.close >= previous_line && latest.close < latest_line;
        let matched = match operator {
            DrawingOperator::CrossesAbove => crosses_above,
            DrawingOperator::CrossesBelow => crosses_below,
            DrawingOperator::Crosses => crosses_above || crosses_below,
        };
        if matched {
            hits.push(BarAlertHitV1 {
                rule_id: rule.id.clone(),
                exchange: target.exchange.clone(),
                symbol: target.symbol.clone(),
                date: latest_date.clone(),
                trigger_value: latest.close,
            });
        }
    }

    hits
}

fn matches_target(rule: &BarAlertRule, target: &ScanTarget) -> bool {
    match rule.scope {
        AlertScope::AnyScannedSymbol => true,
        AlertScope::CurrentChart => {
            normalize_compare(rule.exchange.as_deref()) == normalize_compare(Some(&target.exchange))
                && normalize_compare(rule.symbol.as_deref())
                    == normalize_compare(Some(&target.symbol))
        }
    }
}

fn normalize_compare(value: Option<&str>) -> String {
    value
        .map(|text| text.trim().to_ascii_uppercase())
        .unwrap_or_default()
}

fn get_price_field(
    field: PriceField,
    bar: &NativeBar,
    previous: Option<&NativeBar>,
) -> Option<f64> {
    let value = match field {
        PriceField::Open => bar.open,
        PriceField::High => bar.high,
        PriceField::Low => bar.low,
        PriceField::Close => bar.close,
        PriceField::Volume => bar.volume,
        PriceField::ChangePercent => {
            let prev = previous?;
            if prev.close == 0.0 {
                return None;
            }
            ((bar.close - prev.close) / prev.close) * 100.0
        }
    };
    value.is_finite().then_some(value)
}

fn evaluate_operator(
    operator: AlertOperator,
    current: f64,
    target: f64,
    previous: Option<f64>,
    previous_target: f64,
) -> bool {
    match operator {
        AlertOperator::Above => current > target,
        AlertOperator::Below => current < target,
        AlertOperator::CrossesAbove => {
            previous.is_some_and(|prev| prev <= previous_target && current > target)
        }
        AlertOperator::CrossesBelow => {
            previous.is_some_and(|prev| prev >= previous_target && current < target)
        }
    }
}

#[allow(clippy::too_many_arguments)]
fn drawing_line_value(
    kind: DrawingKind,
    price: Option<f64>,
    start_index: Option<i64>,
    start_date: Option<&str>,
    start_price: Option<f64>,
    end_index: Option<i64>,
    end_date: Option<&str>,
    end_price: Option<f64>,
    log_scale: bool,
    bars: &[NativeBar],
    bar_index: usize,
) -> Option<f64> {
    match kind {
        DrawingKind::Hline => price.filter(|v| v.is_finite()),
        DrawingKind::Trendline | DrawingKind::Ray => {
            let sp = start_price.filter(|v| v.is_finite())?;
            let ep = end_price.filter(|v| v.is_finite())?;
            let (si, ei) =
                resolve_drawing_anchor_indexes(bars, start_date, start_index, end_date, end_index)?;
            if si == ei {
                return None;
            }
            let length = (ei - si) as f64;
            let part = (bar_index as i64 - si) as f64;
            // As `linePriceAt` in eodAlerts.ts: a price of zero or below has no logarithm.
            let value = if log_scale && sp > 0.0 && ep > 0.0 {
                // Exactly the price of the point, often a close: the logarithm can miss it by a hair.
                if part == 0.0 || sp == ep {
                    sp
                } else if part == length {
                    ep
                } else {
                    (sp.ln() + (ep.ln() - sp.ln()) / length * part).exp()
                }
            } else {
                sp + (ep - sp) / length * part
            };
            value.is_finite().then_some(value)
        }
    }
}

/// Places both ends of a sloped line in `bars`, exactly as `eodAlerts.ts` does. A stored
/// index belongs to the chart the line was drawn on, so it is used as a position only when
/// neither end has a date. A dated end must be one of `bars`; when only one end has a date,
/// the other keeps its distance in bars from it.
fn resolve_drawing_anchor_indexes(
    bars: &[NativeBar],
    start_date: Option<&str>,
    start_index: Option<i64>,
    end_date: Option<&str>,
    end_index: Option<i64>,
) -> Option<(i64, i64)> {
    let find = |date: &str| {
        let ymd = super::reader::parse_scan_date(date).ok()?;
        let position = bars.iter().position(|bar| bar.date == ymd)?;
        Some(position as i64)
    };
    let span = || end_index?.checked_sub(start_index?);
    match (
        start_date.filter(|date| !date.is_empty()),
        end_date.filter(|date| !date.is_empty()),
    ) {
        (Some(start), Some(end)) => Some((find(start)?, find(end)?)),
        (Some(start), None) => {
            let start = find(start)?;
            Some((start, start.checked_add(span()?)?))
        }
        (None, Some(end)) => {
            let end = find(end)?;
            Some((end.checked_sub(span()?)?, end))
        }
        (None, None) => Some((start_index?, end_index?)),
    }
}

fn latest_pair(
    cache: &mut HashMap<IndicatorSeriesKey, Vec<Option<f64>>>,
    closes: &[f64],
    key: IndicatorSeriesKey,
) -> Option<(f64, f64)> {
    if !cache.contains_key(&key) {
        populate_series(cache, closes, key);
    }
    let series = cache.get(&key)?;
    if series.len() < 2 {
        return None;
    }
    let prev = series[series.len() - 2]?
        .is_finite()
        .then_some(series[series.len() - 2]?)?;
    let latest = series[series.len() - 1]?
        .is_finite()
        .then_some(series[series.len() - 1]?)?;
    Some((prev, latest))
}

fn populate_series(
    cache: &mut HashMap<IndicatorSeriesKey, Vec<Option<f64>>>,
    closes: &[f64],
    key: IndicatorSeriesKey,
) {
    match key {
        IndicatorSeriesKey::PriceClose => {
            cache.insert(
                key,
                closes.iter().map(|&c| c.is_finite().then_some(c)).collect(),
            );
        }
        IndicatorSeriesKey::Ema(period) => {
            cache.insert(key, ti_ema(closes, period));
        }
        IndicatorSeriesKey::Rsi(period) => {
            cache.insert(key, ti_rsi(closes, period));
        }
        IndicatorSeriesKey::Macd(fast, slow, signal)
        | IndicatorSeriesKey::MacdSignal(fast, slow, signal) => {
            let (macd, sig) = ti_macd(closes, fast, slow, signal);
            cache.insert(IndicatorSeriesKey::Macd(fast, slow, signal), macd);
            cache.insert(IndicatorSeriesKey::MacdSignal(fast, slow, signal), sig);
        }
    }
}

/// Exact `technicalindicators@3.1.0` EMA producer (SMA seed + `((tick - prev) * k) + prev`).
struct TiEmaState {
    period: usize,
    exponent: f64,
    seed_sum: f64,
    seed_count: usize,
    prev: Option<f64>,
}

impl TiEmaState {
    fn new(period: usize) -> Self {
        Self {
            period,
            exponent: 2.0 / (period as f64 + 1.0),
            seed_sum: 0.0,
            seed_count: 0,
            prev: None,
        }
    }

    fn next(&mut self, value: f64) -> Option<f64> {
        if self.period == 0 || !value.is_finite() {
            return None;
        }
        if let Some(prev) = self.prev {
            let next = ((value - prev) * self.exponent) + prev;
            self.prev = Some(next);
            return Some(next);
        }
        self.seed_sum += value;
        self.seed_count += 1;
        if self.seed_count < self.period {
            return None;
        }
        if self.seed_count > self.period {
            // Sliding SMA fallback only reachable if initial SMA was 0.0 (JS falsy seed).
            return None;
        }
        let sma = self.seed_sum / (self.period as f64);
        if sma != 0.0 {
            self.prev = Some(sma);
            Some(sma)
        } else {
            None
        }
    }
}

fn ti_ema(closes: &[f64], period: usize) -> Vec<Option<f64>> {
    let mut state = TiEmaState::new(period);
    closes.iter().map(|&c| state.next(c)).collect()
}

/// Exact `technicalindicators@3.1.0` RSI producer (Wilder averages + `toFixed(2)` rounding).
fn ti_rsi(closes: &[f64], period: usize) -> Vec<Option<f64>> {
    if period == 0 || closes.is_empty() {
        return vec![None; closes.len()];
    }
    let mut out = vec![None; closes.len()];
    let mut gain_sum = 0.0;
    let mut loss_sum = 0.0;
    let mut avg_gain: Option<f64> = None;
    let mut avg_loss: Option<f64> = None;
    let period_f = period as f64;

    for i in 1..closes.len() {
        let change = closes[i] - closes[i - 1];
        let gain = if change > 0.0 { change } else { 0.0 };
        let loss = if change < 0.0 { -change } else { 0.0 };

        if i < period {
            gain_sum += gain;
            loss_sum += loss;
            continue;
        }
        let (ag, al) = match (avg_gain, avg_loss) {
            (None, None) => {
                gain_sum += gain;
                loss_sum += loss;
                (gain_sum / period_f, loss_sum / period_f)
            }
            (Some(prev_g), Some(prev_l)) => (
                (prev_g * (period_f - 1.0) + gain) / period_f,
                (prev_l * (period_f - 1.0) + loss) / period_f,
            ),
            _ => unreachable!(),
        };
        avg_gain = Some(ag);
        avg_loss = Some(al);
        let rsi = if al == 0.0 {
            100.0
        } else if ag == 0.0 {
            0.0
        } else {
            let rs = ag / al;
            let raw = 100.0 - (100.0 / (1.0 + rs));
            format!("{raw:.2}").parse::<f64>().unwrap_or(raw)
        };
        out[i] = Some(rsi);
    }
    out
}

/// Exact `technicalindicators@3.1.0` MACD (`SimpleMAOscillator: false, SimpleMASignal: false`).
fn ti_macd(
    closes: &[f64],
    fast_period: usize,
    slow_period: usize,
    signal_period: usize,
) -> (Vec<Option<f64>>, Vec<Option<f64>>) {
    let mut macd_out = vec![None; closes.len()];
    let mut signal_out = vec![None; closes.len()];
    if fast_period == 0 || slow_period == 0 || signal_period == 0 {
        return (macd_out, signal_out);
    }
    let mut fast_ema = TiEmaState::new(fast_period);
    let mut slow_ema = TiEmaState::new(slow_period);
    let mut signal_ema = TiEmaState::new(signal_period);

    let mut last_macd: Option<f64> = None;
    let mut last_signal: Option<f64> = None;

    for (index, &close) in closes.iter().enumerate() {
        let fast = fast_ema.next(close);
        let slow = slow_ema.next(close);
        if index + 1 < slow_period {
            continue;
        }
        if let (Some(f), Some(s)) = (fast, slow) {
            if f != 0.0 && s != 0.0 {
                let m = f - s;
                last_macd = Some(m);
                last_signal = signal_ema.next(m);
            }
        }
        macd_out[index] = last_macd;
        signal_out[index] = last_signal.filter(|v| *v != 0.0);
    }
    (macd_out, signal_out)
}
