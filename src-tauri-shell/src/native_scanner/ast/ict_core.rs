//! Phase ICT-0B: canonical causal ICT primitives mirroring `src/indicators/ict/core.ts`.
//!
//! Every function here is strictly single-pass `O(N)` (bounded window checks for swings),
//! closed-bar only, and verified against `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json`
//! within `1e-9` tolerance on both daily and 5-minute intraday series.

#![allow(dead_code)]

use super::{wilder_atr, EvalBar, Series};

pub(crate) const ICT_MAX_ACTIVE_ZONES_PER_SIDE: usize = 32;
pub(crate) const ICT_DEFAULT_LEFT_LEN: usize = 5;
pub(crate) const ICT_DEFAULT_RIGHT_LEN: usize = 2;
pub(crate) const ICT_DEFAULT_ATR_PERIOD: usize = 14;
pub(crate) const ICT_DEFAULT_BODY_ATR_MULT: f64 = 1.2;
pub(crate) const ICT_DEFAULT_MIN_BODY_RATIO: f64 = 0.65;
pub(crate) const ICT_EPSILON: f64 = 1e-9;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IctPivotKind {
    High,
    Low,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ConfirmedPivot {
    pub kind: IctPivotKind,
    pub pivot_index: usize,
    pub confirm_index: usize,
    pub price: f64,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DisplacementBar {
    pub index: usize,
    pub direction: i8,
    pub body_size: f64,
    pub range_size: f64,
    pub body_ratio: f64,
    pub atr: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IctMitigationMode {
    Close,
    Wick,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IctZoneState {
    Active,
    Mitigated,
    Inverted,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct IctZone {
    pub id: String,
    pub zone_type: String,
    pub direction: i8,
    pub start_index: usize,
    pub end_index: usize,
    pub top: f64,
    pub bottom: f64,
    pub midline: f64,
    pub state: IctZoneState,
    pub mitigated_index: Option<usize>,
    pub inverted_index: Option<usize>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct SessionLevel {
    pub key: u32,
    pub start_index: usize,
    pub end_index: usize,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub complete: bool,
    pub prev_day_high: Option<f64>,
    pub prev_day_low: Option<f64>,
    pub prev_day_close: Option<f64>,
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct PriorDayLevels {
    pub high: Series,
    pub low: Series,
    pub close: Series,
}

/// Canonical causal swing pivot detector mirroring `detectSwings` in `src/indicators/ict/core.ts`.
///
/// Candidate pivot `p = confirm_index - right_len` becomes known strictly on `confirm_index`.
/// Left comparisons are strict (`>` / `<`); right comparisons allow equality (`>=` / `<=`)
/// so equal peaks/troughs resolve deterministically to the earliest occurrence and flat ranges
/// emit zero pivots.
pub(crate) fn detect_swings(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
) -> Vec<ConfirmedPivot> {
    if left_len < 1 || right_len < 1 || bars.len() <= left_len + right_len {
        return Vec::new();
    }

    let mut pivots = Vec::new();
    for confirm_index in (left_len + right_len)..bars.len() {
        let p = confirm_index - right_len;
        let pivot_high = bars[p].high;
        let pivot_low = bars[p].low;

        let mut is_high = pivot_high.is_finite();
        let mut is_low = pivot_low.is_finite();

        if is_high || is_low {
            for bar in &bars[(p - left_len)..p] {
                if is_high && !(bar.high.is_finite() && pivot_high > bar.high) {
                    is_high = false;
                }
                if is_low && !(bar.low.is_finite() && pivot_low < bar.low) {
                    is_low = false;
                }
                if !is_high && !is_low {
                    break;
                }
            }
        }

        if is_high || is_low {
            for bar in &bars[(p + 1)..=confirm_index] {
                if is_high && !(bar.high.is_finite() && pivot_high >= bar.high) {
                    is_high = false;
                }
                if is_low && !(bar.low.is_finite() && pivot_low <= bar.low) {
                    is_low = false;
                }
                if !is_high && !is_low {
                    break;
                }
            }
        }

        if is_high {
            pivots.push(ConfirmedPivot {
                kind: IctPivotKind::High,
                pivot_index: p,
                confirm_index,
                price: pivot_high,
            });
        }
        if is_low {
            pivots.push(ConfirmedPivot {
                kind: IctPivotKind::Low,
                pivot_index: p,
                confirm_index,
                price: pivot_low,
            });
        }
    }
    pivots
}

/// Wilder WEMA ATR reusing `backtester_ext::wilder_atr`.
pub(crate) fn compute_wilder_atr(bars: &[EvalBar], period: usize) -> Series {
    wilder_atr(bars, period)
}

/// Closed-bar displacement detection mirroring `detectDisplacement` in `src/indicators/ict/core.ts`.
pub(crate) fn detect_displacement(
    bars: &[EvalBar],
    atr: &[Option<f64>],
    body_atr_mult: f64,
    min_body_ratio: f64,
) -> Vec<DisplacementBar> {
    let mut out = Vec::new();
    let limit = bars.len().min(atr.len());
    for i in 0..limit {
        let Some(atr_val) = atr[i] else {
            continue;
        };
        if !atr_val.is_finite() || atr_val <= 0.0 {
            continue;
        }
        let bar = bars[i];
        let signed_body = bar.close - bar.open;
        if signed_body == 0.0 || !signed_body.is_finite() {
            continue;
        }
        let body_size = signed_body.abs();
        let range_size = (bar.high - bar.low).max(ICT_EPSILON);
        let body_ratio = body_size / range_size;
        if body_size >= body_atr_mult * atr_val && body_ratio >= min_body_ratio {
            out.push(DisplacementBar {
                index: i,
                direction: if signed_body > 0.0 { 1 } else { -1 },
                body_size,
                range_size,
                body_ratio,
                atr: atr_val,
            });
        }
    }
    out
}

/// Dense per-bar displacement direction series (`+1`, `-1`, or `0`).
pub(crate) fn displacement_directions(
    bars: &[EvalBar],
    atr: &[Option<f64>],
    body_atr_mult: f64,
    min_body_ratio: f64,
) -> Vec<i8> {
    let mut out = vec![0i8; bars.len()];
    for item in detect_displacement(bars, atr, body_atr_mult, min_body_ratio) {
        out[item.index] = item.direction;
    }
    out
}

/// Extracts causal session/day boundaries and prior completed session levels from `EvalBar.date`.
pub(crate) fn extract_session_levels(bars: &[EvalBar]) -> Vec<SessionLevel> {
    extract_session_levels_with_partial_start(bars, false)
}

/// Variant supporting an incomplete leading session (mirrors `olderBarsNotLoaded: true`).
pub(crate) fn extract_session_levels_with_partial_start(
    bars: &[EvalBar],
    older_bars_not_loaded: bool,
) -> Vec<SessionLevel> {
    if bars.is_empty() {
        return Vec::new();
    }

    let mut runs: Vec<(u32, usize, usize, f64, f64, f64, bool)> = Vec::new();
    for (i, bar) in bars.iter().enumerate() {
        if let Some(last) = runs.last_mut() {
            if last.0 == bar.date {
                last.2 = i + 1;
                if bar.high > last.3 {
                    last.3 = bar.high;
                }
                if bar.low < last.4 {
                    last.4 = bar.low;
                }
                last.5 = bar.close;
                continue;
            }
        }
        runs.push((bar.date, i, i + 1, bar.high, bar.low, bar.close, true));
    }
    if older_bars_not_loaded {
        runs[0].6 = false;
    }

    let mut levels = Vec::with_capacity(runs.len());
    let mut prev_complete: Option<(f64, f64, f64)> = None;
    for (key, start, end, high, low, close, complete) in runs {
        levels.push(SessionLevel {
            key,
            start_index: start,
            end_index: end - 1,
            high,
            low,
            close,
            complete,
            prev_day_high: prev_complete.map(|v| v.0),
            prev_day_low: prev_complete.map(|v| v.1),
            prev_day_close: prev_complete.map(|v| v.2),
        });
        if complete {
            prev_complete = Some((high, low, close));
        }
    }
    levels
}

/// Projects causal prior-completed-session high/low/close onto every bar index.
pub(crate) fn prior_day_levels_per_bar(bars: &[EvalBar]) -> PriorDayLevels {
    let mut high = vec![None; bars.len()];
    let mut low = vec![None; bars.len()];
    let mut close = vec![None; bars.len()];
    for session in extract_session_levels(bars) {
        for i in session.start_index..=session.end_index {
            high[i] = session.prev_day_high;
            low[i] = session.prev_day_low;
            close[i] = session.prev_day_close;
        }
    }
    PriorDayLevels { high, low, close }
}

fn clamp_zone_cap(max_active_per_side: usize) -> usize {
    max_active_per_side.clamp(1, ICT_MAX_ACTIVE_ZONES_PER_SIDE)
}

fn enforce_active_zone_cap(
    active_zones: &mut Vec<IctZone>,
    zone_type: &str,
    direction: i8,
    cap: usize,
) -> Vec<IctZone> {
    let count = active_zones
        .iter()
        .filter(|z| z.zone_type == zone_type && z.direction == direction)
        .count();
    if count <= cap {
        return Vec::new();
    }

    let mut to_remove = count - cap;
    let mut evicted = Vec::with_capacity(to_remove);
    let mut kept = Vec::with_capacity(active_zones.len() - to_remove);
    for z in active_zones.drain(..) {
        if to_remove > 0 && z.zone_type == zone_type && z.direction == direction {
            evicted.push(z);
            to_remove -= 1;
        } else {
            kept.push(z);
        }
    }
    *active_zones = kept;
    evicted
}

/// Appends an active zone into the bounded FIFO buffer for its `(zone_type, direction)` bucket.
pub(crate) fn push_active_zone(
    active_zones: &mut Vec<IctZone>,
    mut zone: IctZone,
    max_active_per_side: usize,
) -> Option<IctZone> {
    let cap = clamp_zone_cap(max_active_per_side);
    zone.state = IctZoneState::Active;
    let zone_type = zone.zone_type.clone();
    let direction = zone.direction;
    active_zones.push(zone);
    enforce_active_zone_cap(active_zones, &zone_type, direction, cap)
        .into_iter()
        .next()
}

/// Advances active zones causally against closed `bar` at `bar_index`.
pub(crate) fn update_zones(
    active_zones: &mut Vec<IctZone>,
    bar: EvalBar,
    bar_index: usize,
    mitigation_mode: IctMitigationMode,
    max_active_per_side: usize,
) -> Vec<IctZone> {
    let cap = clamp_zone_cap(max_active_per_side);
    let mut transitioned = Vec::new();
    let mut kept = Vec::with_capacity(active_zones.len());

    for mut zone in active_zones.drain(..) {
        if zone.start_index >= bar_index {
            kept.push(zone);
            continue;
        }

        if zone.direction == 1 {
            if bar.close < zone.bottom {
                zone.state = IctZoneState::Inverted;
                zone.end_index = bar_index;
                zone.inverted_index = Some(bar_index);
                transitioned.push(zone);
                continue;
            }
            let mitigated = match mitigation_mode {
                IctMitigationMode::Close => bar.close <= zone.midline,
                IctMitigationMode::Wick => bar.low <= zone.top,
            };
            if mitigated {
                zone.state = IctZoneState::Mitigated;
                zone.end_index = bar_index;
                zone.mitigated_index = Some(bar_index);
                transitioned.push(zone);
                continue;
            }
        } else {
            if bar.close > zone.top {
                zone.state = IctZoneState::Inverted;
                zone.end_index = bar_index;
                zone.inverted_index = Some(bar_index);
                transitioned.push(zone);
                continue;
            }
            let mitigated = match mitigation_mode {
                IctMitigationMode::Close => bar.close >= zone.midline,
                IctMitigationMode::Wick => bar.high >= zone.bottom,
            };
            if mitigated {
                zone.state = IctZoneState::Mitigated;
                zone.end_index = bar_index;
                zone.mitigated_index = Some(bar_index);
                transitioned.push(zone);
                continue;
            }
        }

        zone.end_index = bar_index;
        kept.push(zone);
    }
    *active_zones = kept;

    // Defensively enforce per-(zone_type, direction) cap if caller mutated active_zones directly.
    let mut seen: Vec<(String, i8)> = Vec::new();
    let mut i = 0;
    while i < active_zones.len() {
        let key = (active_zones[i].zone_type.clone(), active_zones[i].direction);
        if !seen.contains(&key) {
            seen.push(key);
        }
        i += 1;
    }
    for (zone_type, direction) in seen {
        let _ = enforce_active_zone_cap(active_zones, &zone_type, direction, cap);
    }

    transitioned
}

/// Deterministic single-pass FVG lifecycle helper matching `simulateFvgZoneLifecycle` in TS.
pub(crate) fn simulate_fvg_zone_lifecycle(
    bars: &[EvalBar],
    atr: &[Option<f64>],
    min_atr_mult: f64,
    mitigation_mode: IctMitigationMode,
    max_active_per_side: usize,
) -> Vec<IctZone> {
    let mut active = Vec::new();
    let mut archived = Vec::new();
    let limit = bars.len().min(atr.len());

    for i in 0..limit {
        archived.extend(update_zones(
            &mut active,
            bars[i],
            i,
            mitigation_mode,
            max_active_per_side,
        ));
        if i < 2 {
            continue;
        }
        let Some(atr_val) = atr[i] else {
            continue;
        };
        if !atr_val.is_finite() || atr_val <= 0.0 {
            continue;
        }

        let prev_high = bars[i - 2].high;
        let prev_low = bars[i - 2].low;
        let bar = bars[i];

        if bar.low > prev_high && bar.low - prev_high >= min_atr_mult * atr_val {
            if let Some(evicted) = push_active_zone(
                &mut active,
                IctZone {
                    id: format!("fvg-bull-{i}"),
                    zone_type: "FVG".to_string(),
                    direction: 1,
                    start_index: i,
                    end_index: i,
                    top: bar.low,
                    bottom: prev_high,
                    midline: (bar.low + prev_high) / 2.0,
                    state: IctZoneState::Active,
                    mitigated_index: None,
                    inverted_index: None,
                },
                max_active_per_side,
            ) {
                archived.push(evicted);
            }
        }

        if bar.high < prev_low && prev_low - bar.high >= min_atr_mult * atr_val {
            if let Some(evicted) = push_active_zone(
                &mut active,
                IctZone {
                    id: format!("fvg-bear-{i}"),
                    zone_type: "FVG".to_string(),
                    direction: -1,
                    start_index: i,
                    end_index: i,
                    top: prev_low,
                    bottom: bar.high,
                    midline: (prev_low + bar.high) / 2.0,
                    state: IctZoneState::Active,
                    mitigated_index: None,
                    inverted_index: None,
                },
                max_active_per_side,
            ) {
                archived.push(evicted);
            }
        }
    }

    archived.extend(active);
    archived.sort_by(|a, b| {
        a.start_index
            .cmp(&b.start_index)
            .then_with(|| a.id.cmp(&b.id))
    });
    archived
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    const FIXTURE: &str = include_str!(
        "../../../../src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json"
    );

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Fixture {
        version: u32,
        daily_bars: Vec<FixtureBar>,
        daily: FixtureSuite,
        intraday_5m_bars: Vec<FixtureBar>,
        intraday_5m: FixtureSuite,
    }

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct FixtureBar {
        date: u32,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        volume: f64,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FixturePivot {
        kind: String,
        pivot_index: usize,
        confirm_index: usize,
        price: f64,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FixtureZone {
        id: String,
        zone_type: String,
        direction: i8,
        start_index: usize,
        end_index: usize,
        top: f64,
        bottom: f64,
        midline: f64,
        state: String,
        mitigated_index: Option<usize>,
        inverted_index: Option<usize>,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct FixtureSuite {
        atr14: Vec<Option<f64>>,
        #[serde(rename = "swings5_2")]
        swings_5_2: Vec<FixturePivot>,
        #[serde(rename = "swings2_2")]
        swings_2_2: Vec<FixturePivot>,
        displacement: Vec<i8>,
        prior_day_high: Vec<Option<f64>>,
        prior_day_low: Vec<Option<f64>>,
        prior_day_close: Vec<Option<f64>>,
        fvg_zones_close: Vec<FixtureZone>,
        fvg_zones_wick: Vec<FixtureZone>,
    }

    fn close_within_1e9(a: Option<f64>, b: Option<f64>) -> bool {
        match (a, b) {
            (None, None) => true,
            (Some(x), Some(y)) => (x - y).abs() <= 1e-9 * 1.0_f64.max(x.abs()).max(y.abs()),
            _ => false,
        }
    }

    fn to_eval_bars(raw: &[FixtureBar]) -> Vec<EvalBar> {
        raw.iter()
            .map(|b| EvalBar {
                date: b.date,
                open: b.open,
                high: b.high,
                low: b.low,
                close: b.close,
                volume: b.volume,
            })
            .collect()
    }

    fn assert_pivots_eq(label: &str, got: &[ConfirmedPivot], expected: &[FixturePivot]) {
        assert_eq!(got.len(), expected.len(), "{label}: pivot count mismatch");
        for (i, (g, e)) in got.iter().zip(expected).enumerate() {
            let kind = match g.kind {
                IctPivotKind::High => "high",
                IctPivotKind::Low => "low",
            };
            assert_eq!(kind, e.kind, "{label}[{i}]: kind");
            assert_eq!(g.pivot_index, e.pivot_index, "{label}[{i}]: pivot_index");
            assert_eq!(
                g.confirm_index, e.confirm_index,
                "{label}[{i}]: confirm_index"
            );
            assert!(
                close_within_1e9(Some(g.price), Some(e.price)),
                "{label}[{i}]: price rust={} ts={}",
                g.price,
                e.price
            );
        }
    }

    fn assert_zones_eq(label: &str, got: &[IctZone], expected: &[FixtureZone]) {
        assert_eq!(got.len(), expected.len(), "{label}: zone count mismatch");
        for (i, (g, e)) in got.iter().zip(expected).enumerate() {
            let state = match g.state {
                IctZoneState::Active => "active",
                IctZoneState::Mitigated => "mitigated",
                IctZoneState::Inverted => "inverted",
            };
            assert_eq!(g.id, e.id, "{label}[{i}]: id");
            assert_eq!(g.zone_type, e.zone_type, "{label}[{i}]: zone_type");
            assert_eq!(g.direction, e.direction, "{label}[{i}]: direction");
            assert_eq!(g.start_index, e.start_index, "{label}[{i}]: start_index");
            assert_eq!(g.end_index, e.end_index, "{label}[{i}]: end_index");
            assert_eq!(state, e.state, "{label}[{i}]: state");
            assert_eq!(
                g.mitigated_index, e.mitigated_index,
                "{label}[{i}]: mitigated_index"
            );
            assert_eq!(
                g.inverted_index, e.inverted_index,
                "{label}[{i}]: inverted_index"
            );
            assert!(
                close_within_1e9(Some(g.top), Some(e.top)),
                "{label}[{i}]: top rust={} ts={}",
                g.top,
                e.top
            );
            assert!(
                close_within_1e9(Some(g.bottom), Some(e.bottom)),
                "{label}[{i}]: bottom rust={} ts={}",
                g.bottom,
                e.bottom
            );
            assert!(
                close_within_1e9(Some(g.midline), Some(e.midline)),
                "{label}[{i}]: midline rust={} ts={}",
                g.midline,
                e.midline
            );
        }
    }

    fn verify_suite(label: &str, bars: &[EvalBar], expected: &FixtureSuite) {
        let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
        assert_eq!(atr.len(), expected.atr14.len(), "{label}: atr length");
        for (i, (&g, &e)) in atr.iter().zip(&expected.atr14).enumerate() {
            assert!(
                close_within_1e9(g, e),
                "{label}: atr14[{i}] rust={g:?} ts={e:?}"
            );
        }

        let swings_5_2 = detect_swings(bars, 5, 2);
        let swings_2_2 = detect_swings(bars, 2, 2);
        assert_pivots_eq(
            &format!("{label}/swings_5_2"),
            &swings_5_2,
            &expected.swings_5_2,
        );
        assert_pivots_eq(
            &format!("{label}/swings_2_2"),
            &swings_2_2,
            &expected.swings_2_2,
        );

        let disp = displacement_directions(
            bars,
            &atr,
            ICT_DEFAULT_BODY_ATR_MULT,
            ICT_DEFAULT_MIN_BODY_RATIO,
        );
        assert_eq!(disp, expected.displacement, "{label}: displacement");

        let pdl = prior_day_levels_per_bar(bars);
        assert_eq!(pdl.high.len(), expected.prior_day_high.len());
        for i in 0..bars.len() {
            assert!(
                close_within_1e9(pdl.high[i], expected.prior_day_high[i]),
                "{label}: prior_day_high[{i}] rust={:?} ts={:?}",
                pdl.high[i],
                expected.prior_day_high[i]
            );
            assert!(
                close_within_1e9(pdl.low[i], expected.prior_day_low[i]),
                "{label}: prior_day_low[{i}] rust={:?} ts={:?}",
                pdl.low[i],
                expected.prior_day_low[i]
            );
            assert!(
                close_within_1e9(pdl.close[i], expected.prior_day_close[i]),
                "{label}: prior_day_close[{i}] rust={:?} ts={:?}",
                pdl.close[i],
                expected.prior_day_close[i]
            );
        }

        let zones_close = simulate_fvg_zone_lifecycle(
            bars,
            &atr,
            0.25,
            IctMitigationMode::Close,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
        let zones_wick = simulate_fvg_zone_lifecycle(
            bars,
            &atr,
            0.25,
            IctMitigationMode::Wick,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
        assert_zones_eq(
            &format!("{label}/fvg_close"),
            &zones_close,
            &expected.fvg_zones_close,
        );
        assert_zones_eq(
            &format!("{label}/fvg_wick"),
            &zones_wick,
            &expected.fvg_zones_wick,
        );

        // Prefix-cut invariance across 10+ cuts.
        let cuts: Vec<usize> = (30..bars.len()).step_by(19).collect();
        assert!(cuts.len() >= 10, "{label}: expected >= 10 cuts");
        for cut in cuts {
            let prefix = &bars[..cut];
            let p_atr = compute_wilder_atr(prefix, ICT_DEFAULT_ATR_PERIOD);
            assert_eq!(p_atr, atr[..cut], "{label}: atr changed at cut {cut}");

            let p_swings = detect_swings(prefix, 5, 2);
            let full_up_to: Vec<_> = swings_5_2
                .iter()
                .filter(|p| p.confirm_index < cut)
                .cloned()
                .collect();
            assert_eq!(p_swings, full_up_to, "{label}: swings changed at cut {cut}");

            let p_disp = displacement_directions(
                prefix,
                &p_atr,
                ICT_DEFAULT_BODY_ATR_MULT,
                ICT_DEFAULT_MIN_BODY_RATIO,
            );
            assert_eq!(p_disp, disp[..cut], "{label}: disp changed at cut {cut}");

            let p_pdl = prior_day_levels_per_bar(prefix);
            assert_eq!(p_pdl.high, pdl.high[..cut], "{label}: pdh cut {cut}");
            assert_eq!(p_pdl.low, pdl.low[..cut], "{label}: pdl cut {cut}");
            assert_eq!(p_pdl.close, pdl.close[..cut], "{label}: pdc cut {cut}");
        }
    }

    #[test]
    fn ict_core_matches_ts_parity_fixture_within_1e9() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.version, 1);
        let daily_bars = to_eval_bars(&fx.daily_bars);
        let intraday_bars = to_eval_bars(&fx.intraday_5m_bars);
        assert!(daily_bars.len() >= 200);
        assert!(intraday_bars.len() >= 200);
        verify_suite("daily", &daily_bars, &fx.daily);
        verify_suite("intraday_5m", &intraday_bars, &fx.intraday_5m);
    }

    #[test]
    fn ict_core_enforces_32_zone_per_side_fifo_cap() {
        let mut active = Vec::new();
        let mut evicted_ids = Vec::new();
        for i in 0..40 {
            if let Some(evicted) = push_active_zone(
                &mut active,
                IctZone {
                    id: format!("fvg-bull-{i}"),
                    zone_type: "FVG".to_string(),
                    direction: 1,
                    start_index: i,
                    end_index: i,
                    top: 100.0 + i as f64,
                    bottom: 99.0 + i as f64,
                    midline: 99.5 + i as f64,
                    state: IctZoneState::Active,
                    mitigated_index: None,
                    inverted_index: None,
                },
                ICT_MAX_ACTIVE_ZONES_PER_SIDE,
            ) {
                evicted_ids.push(evicted.id);
            }
            let _ = push_active_zone(
                &mut active,
                IctZone {
                    id: format!("fvg-bear-{i}"),
                    zone_type: "FVG".to_string(),
                    direction: -1,
                    start_index: i,
                    end_index: i,
                    top: 200.0 + i as f64,
                    bottom: 199.0 + i as f64,
                    midline: 199.5 + i as f64,
                    state: IctZoneState::Active,
                    mitigated_index: None,
                    inverted_index: None,
                },
                ICT_MAX_ACTIVE_ZONES_PER_SIDE,
            );
        }

        let bull_count = active.iter().filter(|z| z.direction == 1).count();
        let bear_count = active.iter().filter(|z| z.direction == -1).count();
        assert_eq!(bull_count, 32);
        assert_eq!(bear_count, 32);
        assert_eq!(
            evicted_ids,
            (0..8).map(|i| format!("fvg-bull-{i}")).collect::<Vec<_>>()
        );
    }
}
