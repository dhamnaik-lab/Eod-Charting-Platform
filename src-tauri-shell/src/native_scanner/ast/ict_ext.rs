//! Phase ICT-1: Backtester-only ICT Structure, Liquidity & Macro evaluators.
//!
//! Mirrors:
//! - `src/indicators/ict/market-structure.ts`
//! - `src/indicators/ict/liquidity.ts`
//! - `src/indicators/ict/range-pricing.ts`
//!
//! Every evaluator is strictly causal (closed-bar only, pivots absorbed at `confirm_index`),
//! bounded (`<= 32` active liquidity pools per side), and gated behind `allow_backtester_ext = true`
//! in `ast.rs`. Parity is locked against
//! `src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json` within `1e-9`.

use std::collections::BTreeMap;

use super::ict_core::{
    compute_wilder_atr, detect_swings, displacement_directions, extract_session_levels,
    push_active_zone, update_zones, IctMitigationMode, IctPivotKind, IctZone, IctZoneState,
    ICT_DEFAULT_ATR_PERIOD, ICT_DEFAULT_BODY_ATR_MULT, ICT_DEFAULT_MIN_BODY_RATIO, ICT_EPSILON,
    ICT_MAX_ACTIVE_ZONES_PER_SIDE,
};
use super::{EvalBar, Series};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IctImbalanceOutputV1 {
    FvgDir,
    FvgRetest,
    FvgCe,
    Ifvg,
    Bpr,
    BprRetest,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IctBlockRetestKindV1 {
    Ob,
    Breaker,
    Mitigation,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IctMsOutputV1 {
    Bias,
    Bos,
    Choch,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IctLiqLevelV1 {
    Bsl,
    Ssl,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IctEqLevelV1 {
    Eqh,
    Eql,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum IctIpdaSideV1 {
    High,
    Low,
}

struct SwingRef {
    price: f64,
    broken: bool,
}

struct MarketStructureResult {
    ms_bias: Vec<i8>,
    bos: Vec<i8>,
    choch: Vec<i8>,
    mss: Vec<i8>,
    swing_high: Series,
    swing_low: Series,
}

fn compute_market_structure(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_mult: f64,
) -> MarketStructureResult {
    let n = bars.len();
    let mut ms_bias = vec![0i8; n];
    let mut bos = vec![0i8; n];
    let mut choch = vec![0i8; n];
    let mut mss = vec![0i8; n];
    let mut swing_high = vec![None; n];
    let mut swing_low = vec![None; n];
    if n == 0 {
        return MarketStructureResult {
            ms_bias,
            bos,
            choch,
            mss,
            swing_high,
            swing_low,
        };
    }

    let pivots = detect_swings(bars, left_len, right_len);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let disp = displacement_directions(bars, &atr, atr_mult, ICT_DEFAULT_MIN_BODY_RATIO);

    let mut pivot_cursor = 0usize;
    let mut last_high: Option<SwingRef> = None;
    let mut last_low: Option<SwingRef> = None;
    let mut bias = 0i8;

    for i in 0..n {
        while pivot_cursor < pivots.len() && pivots[pivot_cursor].confirm_index == i {
            let p = &pivots[pivot_cursor];
            pivot_cursor += 1;
            match p.kind {
                IctPivotKind::High => {
                    last_high = Some(SwingRef {
                        price: p.price,
                        broken: false,
                    });
                }
                IctPivotKind::Low => {
                    last_low = Some(SwingRef {
                        price: p.price,
                        broken: false,
                    });
                }
            }
        }

        let bar = bars[i];
        let mut bull_break = last_high
            .as_ref()
            .is_some_and(|h| !h.broken && bar.close > h.price);
        let mut bear_break = last_low
            .as_ref()
            .is_some_and(|l| !l.broken && bar.close < l.price);
        if bull_break && bear_break {
            if bar.close >= bar.open {
                bear_break = false;
            } else {
                bull_break = false;
            }
        }

        if bull_break {
            if let Some(h) = last_high.as_mut() {
                h.broken = true;
            }
            if bias == -1 {
                choch[i] = 1;
                if disp[i] == 1 {
                    mss[i] = 1;
                }
            } else {
                bos[i] = 1;
            }
            bias = 1;
        } else if bear_break {
            if let Some(l) = last_low.as_mut() {
                l.broken = true;
            }
            if bias == 1 {
                choch[i] = -1;
                if disp[i] == -1 {
                    mss[i] = -1;
                }
            } else {
                bos[i] = -1;
            }
            bias = -1;
        }

        ms_bias[i] = bias;
        swing_high[i] = last_high.as_ref().map(|h| h.price);
        swing_low[i] = last_low.as_ref().map(|l| l.price);
    }

    MarketStructureResult {
        ms_bias,
        bos,
        choch,
        mss,
        swing_high,
        swing_low,
    }
}

fn i8_to_series(values: &[i8]) -> Series {
    values.iter().map(|&v| Some(f64::from(v))).collect()
}

pub(super) fn ms_output_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    output: IctMsOutputV1,
) -> Series {
    let ms = compute_market_structure(bars, left_len, right_len, ICT_DEFAULT_BODY_ATR_MULT);
    match output {
        IctMsOutputV1::Bias => i8_to_series(&ms.ms_bias),
        IctMsOutputV1::Bos => i8_to_series(&ms.bos),
        IctMsOutputV1::Choch => i8_to_series(&ms.choch),
    }
}

pub(super) fn mss_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_mult: f64,
) -> Series {
    let ms = compute_market_structure(bars, left_len, right_len, atr_mult);
    i8_to_series(&ms.mss)
}

pub(super) fn cisd_series(bars: &[EvalBar], min_run: usize) -> Series {
    let required = min_run.max(1);
    let mut out = vec![Some(0.0); bars.len()];
    let mut bull_run_len = 0usize;
    let mut bull_run_open: Option<f64> = None;
    let mut bear_run_len = 0usize;
    let mut bear_run_open: Option<f64> = None;
    let mut active_bull_run_open: Option<f64> = None;
    let mut active_bear_run_open: Option<f64> = None;

    for (i, bar) in bars.iter().enumerate() {
        if bar.close > bar.open && active_bear_run_open.is_some_and(|lvl| bar.close > lvl) {
            out[i] = Some(1.0);
            active_bear_run_open = None;
        } else if bar.close < bar.open && active_bull_run_open.is_some_and(|lvl| bar.close < lvl) {
            out[i] = Some(-1.0);
            active_bull_run_open = None;
        }

        if bar.close > bar.open {
            if bull_run_len == 0 {
                bull_run_open = Some(bar.open);
            }
            bull_run_len += 1;
            bear_run_len = 0;
            bear_run_open = None;
            if bull_run_len >= required && bull_run_open.is_some() {
                active_bull_run_open = bull_run_open;
            }
        } else if bar.close < bar.open {
            if bear_run_len == 0 {
                bear_run_open = Some(bar.open);
            }
            bear_run_len += 1;
            bull_run_len = 0;
            bull_run_open = None;
            if bear_run_len >= required && bear_run_open.is_some() {
                active_bear_run_open = bear_run_open;
            }
        } else {
            bull_run_len = 0;
            bull_run_open = None;
            bear_run_len = 0;
            bear_run_open = None;
        }
    }

    out
}

pub(super) fn disp_series(
    bars: &[EvalBar],
    atr_period: usize,
    atr_mult: f64,
    min_body_ratio: f64,
) -> Series {
    let atr = compute_wilder_atr(bars, atr_period);
    i8_to_series(&displacement_directions(
        bars,
        &atr,
        atr_mult,
        min_body_ratio,
    ))
}

struct LiquidityResult {
    bsl: Series,
    ssl: Series,
    eqh: Series,
    eql: Series,
    sweep: Vec<i8>,
    liq_run: Vec<i8>,
}

fn compute_liquidity(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_tol: f64,
    atr_mult: f64,
) -> LiquidityResult {
    let n = bars.len();
    let mut bsl = vec![None; n];
    let mut ssl = vec![None; n];
    let mut eqh = vec![None; n];
    let mut eql = vec![None; n];
    let mut sweep = vec![0i8; n];
    let mut liq_run = vec![0i8; n];
    if n == 0 {
        return LiquidityResult {
            bsl,
            ssl,
            eqh,
            eql,
            sweep,
            liq_run,
        };
    }

    let pivots = detect_swings(bars, left_len, right_len);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let disp = displacement_directions(bars, &atr, atr_mult, ICT_DEFAULT_MIN_BODY_RATIO);

    let mut pivot_cursor = 0usize;
    let mut bsl_pools: Vec<f64> = Vec::new();
    let mut ssl_pools: Vec<f64> = Vec::new();
    let mut latest_eqh: Option<f64> = None;
    let mut latest_eql: Option<f64> = None;

    for i in 0..n {
        let bar = bars[i];
        if latest_eqh.is_some_and(|lvl| bar.high > lvl) {
            latest_eqh = None;
        }
        if latest_eql.is_some_and(|lvl| bar.low < lvl) {
            latest_eql = None;
        }

        let mut bear_sweep = false;
        let mut liq_run_bull = false;
        let mut kept_bsl = Vec::with_capacity(bsl_pools.len());
        for price in bsl_pools {
            if bar.high > price {
                if bar.close > price && disp[i] == 1 {
                    liq_run_bull = true;
                } else if bar.close <= price {
                    bear_sweep = true;
                }
            } else {
                kept_bsl.push(price);
            }
        }
        bsl_pools = kept_bsl;

        let mut bull_sweep = false;
        let mut liq_run_bear = false;
        let mut kept_ssl = Vec::with_capacity(ssl_pools.len());
        for price in ssl_pools {
            if bar.low < price {
                if bar.close < price && disp[i] == -1 {
                    liq_run_bear = true;
                } else if bar.close >= price {
                    bull_sweep = true;
                }
            } else {
                kept_ssl.push(price);
            }
        }
        ssl_pools = kept_ssl;

        if bull_sweep && !bear_sweep {
            sweep[i] = 1;
        } else if bear_sweep && !bull_sweep {
            sweep[i] = -1;
        } else if bull_sweep && bear_sweep {
            sweep[i] = if bar.close >= bar.open { 1 } else { -1 };
        }

        if liq_run_bull && !liq_run_bear {
            liq_run[i] = 1;
        } else if liq_run_bear && !liq_run_bull {
            liq_run[i] = -1;
        }

        let atr_val = atr[i];
        while pivot_cursor < pivots.len() && pivots[pivot_cursor].confirm_index == i {
            let p = &pivots[pivot_cursor];
            pivot_cursor += 1;
            match p.kind {
                IctPivotKind::High => {
                    if let Some(a) = atr_val {
                        if a.is_finite() && a > 0.0 {
                            for &pool_price in &bsl_pools {
                                if (pool_price - p.price).abs() <= atr_tol * a {
                                    latest_eqh = Some(pool_price.max(p.price));
                                }
                            }
                        }
                    }
                    bsl_pools.push(p.price);
                    if bsl_pools.len() > ICT_MAX_ACTIVE_ZONES_PER_SIDE {
                        bsl_pools.remove(0);
                    }
                }
                IctPivotKind::Low => {
                    if let Some(a) = atr_val {
                        if a.is_finite() && a > 0.0 {
                            for &pool_price in &ssl_pools {
                                if (pool_price - p.price).abs() <= atr_tol * a {
                                    latest_eql = Some(pool_price.min(p.price));
                                }
                            }
                        }
                    }
                    ssl_pools.push(p.price);
                    if ssl_pools.len() > ICT_MAX_ACTIVE_ZONES_PER_SIDE {
                        ssl_pools.remove(0);
                    }
                }
            }
        }

        bsl[i] = bsl_pools.last().copied();
        ssl[i] = ssl_pools.last().copied();
        eqh[i] = latest_eqh;
        eql[i] = latest_eql;
    }

    LiquidityResult {
        bsl,
        ssl,
        eqh,
        eql,
        sweep,
        liq_run,
    }
}

pub(super) fn liq_level_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    side: IctLiqLevelV1,
) -> Series {
    let liq = compute_liquidity(bars, left_len, right_len, 0.25, ICT_DEFAULT_BODY_ATR_MULT);
    match side {
        IctLiqLevelV1::Bsl => liq.bsl,
        IctLiqLevelV1::Ssl => liq.ssl,
    }
}

pub(super) fn eq_level_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_tol: f64,
    side: IctEqLevelV1,
) -> Series {
    let liq = compute_liquidity(
        bars,
        left_len,
        right_len,
        atr_tol,
        ICT_DEFAULT_BODY_ATR_MULT,
    );
    match side {
        IctEqLevelV1::Eqh => liq.eqh,
        IctEqLevelV1::Eql => liq.eql,
    }
}

pub(super) fn sweep_series(bars: &[EvalBar], left_len: usize, right_len: usize) -> Series {
    let liq = compute_liquidity(bars, left_len, right_len, 0.25, ICT_DEFAULT_BODY_ATR_MULT);
    i8_to_series(&liq.sweep)
}

pub(super) fn liq_run_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_mult: f64,
) -> Series {
    let liq = compute_liquidity(bars, left_len, right_len, 0.25, atr_mult);
    i8_to_series(&liq.liq_run)
}

fn compute_premium_discount(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
) -> (Series, Series) {
    let n = bars.len();
    let mut eq = vec![None; n];
    let mut pd_zone = vec![Some(0.0); n];
    if n == 0 {
        return (eq, pd_zone);
    }

    let pivots = detect_swings(bars, left_len, right_len);
    let mut pivot_cursor = 0usize;
    let mut last_high: Option<f64> = None;
    let mut last_low: Option<f64> = None;

    for i in 0..n {
        while pivot_cursor < pivots.len() && pivots[pivot_cursor].confirm_index == i {
            let p = &pivots[pivot_cursor];
            pivot_cursor += 1;
            match p.kind {
                IctPivotKind::High => last_high = Some(p.price),
                IctPivotKind::Low => last_low = Some(p.price),
            }
        }
        if let (Some(hi), Some(lo)) = (last_high, last_low) {
            if hi > lo {
                let mid = (hi + lo) * 0.5;
                eq[i] = Some(mid);
                pd_zone[i] = Some(if bars[i].close > mid {
                    1.0
                } else if bars[i].close < mid {
                    -1.0
                } else {
                    0.0
                });
            }
        }
    }

    (eq, pd_zone)
}

pub(super) fn eq_series(bars: &[EvalBar], left_len: usize, right_len: usize) -> Series {
    compute_premium_discount(bars, left_len, right_len).0
}

pub(super) fn pd_zone_series(bars: &[EvalBar], left_len: usize, right_len: usize) -> Series {
    compute_premium_discount(bars, left_len, right_len).1
}

pub(super) fn ipda_series(bars: &[EvalBar], lookback: usize, side: IctIpdaSideV1) -> Series {
    let n = bars.len();
    let mut out = vec![None; n];
    let period = lookback.max(1);
    if n < period {
        return out;
    }

    for i in (period - 1)..n {
        match side {
            IctIpdaSideV1::High => {
                let mut hi = f64::NEG_INFINITY;
                for bar in &bars[(i + 1 - period)..=i] {
                    if bar.high > hi {
                        hi = bar.high;
                    }
                }
                out[i] = Some(hi);
            }
            IctIpdaSideV1::Low => {
                let mut lo = f64::INFINITY;
                for bar in &bars[(i + 1 - period)..=i] {
                    if bar.low < lo {
                        lo = bar.low;
                    }
                }
                out[i] = Some(lo);
            }
        }
    }
    out
}

fn compute_daily_bias_i8(bars: &[EvalBar]) -> Vec<i8> {
    let n = bars.len();
    let mut out = vec![0i8; n];
    if n == 0 {
        return out;
    }

    let sessions = extract_session_levels(bars);
    let mut complete_sessions: Vec<(f64, f64, f64, f64)> = Vec::new();
    for session in sessions {
        let len = complete_sessions.len();
        let bias = if len >= 2 {
            let prev = complete_sessions[len - 1];
            let prev_prev = complete_sessions[len - 2];
            if prev.3 > prev_prev.1 || (prev.3 > prev_prev.3 && prev.2 >= prev_prev.2) {
                1
            } else if prev.3 < prev_prev.2 || (prev.3 < prev_prev.3 && prev.1 <= prev_prev.1) {
                -1
            } else if prev.3 > prev_prev.3 {
                1
            } else if prev.3 < prev_prev.3 {
                -1
            } else {
                0
            }
        } else if len == 1 {
            let prev = complete_sessions[0];
            if prev.3 > prev.0 {
                1
            } else if prev.3 < prev.0 {
                -1
            } else {
                0
            }
        } else {
            0
        };

        for i in session.start_index..=session.end_index {
            out[i] = bias;
        }
        if session.complete {
            complete_sessions.push((
                bars[session.start_index].open,
                session.high,
                session.low,
                session.close,
            ));
        }
    }

    out
}

pub(super) fn daily_bias_series(bars: &[EvalBar]) -> Series {
    i8_to_series(&compute_daily_bias_i8(bars))
}

pub(super) fn dol_series(bars: &[EvalBar], left_len: usize, right_len: usize) -> Series {
    let n = bars.len();
    let mut out = vec![None; n];
    if n == 0 {
        return out;
    }

    let daily_bias = compute_daily_bias_i8(bars);
    let ms = compute_market_structure(bars, left_len, right_len, ICT_DEFAULT_BODY_ATR_MULT);
    let liq = compute_liquidity(bars, left_len, right_len, 0.25, ICT_DEFAULT_BODY_ATR_MULT);

    for i in 0..n {
        let dir = if daily_bias[i] != 0 {
            daily_bias[i]
        } else {
            ms.ms_bias[i]
        };
        let bsl_val = liq.bsl[i];
        let ssl_val = liq.ssl[i];
        out[i] = if dir > 0 {
            bsl_val.or(ssl_val)
        } else if dir < 0 {
            ssl_val.or(bsl_val)
        } else if let (Some(b), Some(s)) = (bsl_val, ssl_val) {
            let close = bars[i].close;
            if (b - close).abs() <= (s - close).abs() {
                Some(b)
            } else {
                Some(s)
            }
        } else {
            bsl_val.or(ssl_val)
        };
    }

    out
}

fn detect_zone_retest(active_zones: &[IctZone], bar: EvalBar) -> i8 {
    for z in active_zones.iter().rev() {
        if z.direction == 1 {
            if bar.low <= z.top && bar.close >= z.bottom {
                return 1;
            }
        } else if bar.high >= z.bottom && bar.close <= z.top {
            return -1;
        }
    }
    0
}

struct ImbalanceSuiteResult {
    fvg_dir: Vec<i8>,
    fvg_retest: Vec<i8>,
    fvg_ce: Series,
    ifvg_dir: Vec<i8>,
    bpr_dir: Vec<i8>,
    bpr_retest: Vec<i8>,
    fvg_zones: Vec<IctZone>,
}

fn sort_zones(zones: &mut [IctZone]) {
    zones.sort_by(|a, b| {
        a.start_index
            .cmp(&b.start_index)
            .then_with(|| a.id.cmp(&b.id))
    });
}

fn compute_imbalance_suite(
    bars: &[EvalBar],
    atr_mult: f64,
    max_age_bars: usize,
    mitigation_mode: IctMitigationMode,
) -> ImbalanceSuiteResult {
    let n = bars.len();
    let mut fvg_dir = vec![0i8; n];
    let mut fvg_retest = vec![0i8; n];
    let mut fvg_ce = vec![None; n];
    let mut ifvg_dir = vec![0i8; n];
    let mut bpr_dir = vec![0i8; n];
    let mut bpr_retest = vec![0i8; n];
    if n == 0 {
        return ImbalanceSuiteResult {
            fvg_dir,
            fvg_retest,
            fvg_ce,
            ifvg_dir,
            bpr_dir,
            bpr_retest,
            fvg_zones: Vec::new(),
        };
    }

    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let mut active_fvgs: Vec<IctZone> = Vec::new();
    let mut archived_fvgs: Vec<IctZone> = Vec::new();
    let mut unbroken_fvgs: Vec<IctZone> = Vec::new();
    let mut active_ifvgs: Vec<IctZone> = Vec::new();
    let mut active_bprs: Vec<IctZone> = Vec::new();
    let age_limit = max_age_bars.max(1);

    for i in 0..n {
        let bar = bars[i];

        fvg_retest[i] = detect_zone_retest(&active_fvgs, bar);
        bpr_retest[i] = detect_zone_retest(&active_bprs, bar);

        archived_fvgs.extend(update_zones(
            &mut active_fvgs,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        ));
        let _ = update_zones(
            &mut active_ifvgs,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
        let _ = update_zones(
            &mut active_bprs,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );

        let mut bull_ifvg = false;
        let mut bear_ifvg = false;
        let mut kept_unbroken = Vec::with_capacity(unbroken_fvgs.len());
        for u in unbroken_fvgs.drain(..) {
            if u.start_index < i && u.direction == 1 && bar.close < u.bottom {
                bear_ifvg = true;
                let _ = push_active_zone(
                    &mut active_ifvgs,
                    IctZone {
                        id: format!("ifvg-bear-{i}-{}", u.start_index),
                        zone_type: "IFVG".to_string(),
                        direction: -1,
                        start_index: i,
                        end_index: i,
                        top: u.top,
                        bottom: u.bottom,
                        midline: u.midline,
                        state: IctZoneState::Active,
                        mitigated_index: None,
                        inverted_index: None,
                    },
                    ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                );
                continue;
            }
            if u.start_index < i && u.direction == -1 && bar.close > u.top {
                bull_ifvg = true;
                let _ = push_active_zone(
                    &mut active_ifvgs,
                    IctZone {
                        id: format!("ifvg-bull-{i}-{}", u.start_index),
                        zone_type: "IFVG".to_string(),
                        direction: 1,
                        start_index: i,
                        end_index: i,
                        top: u.top,
                        bottom: u.bottom,
                        midline: u.midline,
                        state: IctZoneState::Active,
                        mitigated_index: None,
                        inverted_index: None,
                    },
                    ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                );
                continue;
            }
            kept_unbroken.push(u);
        }
        unbroken_fvgs = kept_unbroken;

        if bull_ifvg && !bear_ifvg {
            ifvg_dir[i] = 1;
        } else if bear_ifvg && !bull_ifvg {
            ifvg_dir[i] = -1;
        } else if bull_ifvg && bear_ifvg {
            ifvg_dir[i] = if bar.close >= bar.open { 1 } else { -1 };
        }

        if let Some(atr_val) = atr[i] {
            if i >= 2 && atr_val.is_finite() && atr_val > 0.0 {
                let prev2 = bars[i - 2];
                let mut new_fvgs: Vec<IctZone> = Vec::new();

                let bull_gap = bar.low - prev2.high;
                if bull_gap > ICT_EPSILON && bull_gap >= atr_mult * atr_val {
                    new_fvgs.push(IctZone {
                        id: format!("fvg-bull-{i}"),
                        zone_type: "FVG".to_string(),
                        direction: 1,
                        start_index: i,
                        end_index: i,
                        top: bar.low,
                        bottom: prev2.high,
                        midline: (bar.low + prev2.high) * 0.5,
                        state: IctZoneState::Active,
                        mitigated_index: None,
                        inverted_index: None,
                    });
                }

                let bear_gap = prev2.low - bar.high;
                if bear_gap > ICT_EPSILON && bear_gap >= atr_mult * atr_val {
                    new_fvgs.push(IctZone {
                        id: format!("fvg-bear-{i}"),
                        zone_type: "FVG".to_string(),
                        direction: -1,
                        start_index: i,
                        end_index: i,
                        top: prev2.low,
                        bottom: bar.high,
                        midline: (prev2.low + bar.high) * 0.5,
                        state: IctZoneState::Active,
                        mitigated_index: None,
                        inverted_index: None,
                    });
                }

                for nf in new_fvgs {
                    fvg_dir[i] = nf.direction;

                    for opp in &active_fvgs {
                        if opp.direction != -nf.direction {
                            continue;
                        }
                        if i - opp.start_index > age_limit {
                            continue;
                        }
                        let ov_top = nf.top.min(opp.top);
                        let ov_bot = nf.bottom.max(opp.bottom);
                        if ov_top - ov_bot > ICT_EPSILON {
                            let label = if nf.direction > 0 { "bull" } else { "bear" };
                            let _ = push_active_zone(
                                &mut active_bprs,
                                IctZone {
                                    id: format!("bpr-{label}-{i}-{}", opp.start_index),
                                    zone_type: "BPR".to_string(),
                                    direction: nf.direction,
                                    start_index: i,
                                    end_index: i,
                                    top: ov_top,
                                    bottom: ov_bot,
                                    midline: (ov_top + ov_bot) * 0.5,
                                    state: IctZoneState::Active,
                                    mitigated_index: None,
                                    inverted_index: None,
                                },
                                ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                            );
                            bpr_dir[i] = nf.direction;
                        }
                    }

                    let unbroken_clone = nf.clone();
                    if let Some(evicted) =
                        push_active_zone(&mut active_fvgs, nf, ICT_MAX_ACTIVE_ZONES_PER_SIDE)
                    {
                        archived_fvgs.push(evicted);
                    }
                    let _ = push_active_zone(
                        &mut unbroken_fvgs,
                        unbroken_clone,
                        ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                    );
                }
            }
        }

        fvg_ce[i] = active_fvgs.last().map(|z| z.midline);
    }

    archived_fvgs.extend(active_fvgs);
    sort_zones(&mut archived_fvgs);

    ImbalanceSuiteResult {
        fvg_dir,
        fvg_retest,
        fvg_ce,
        ifvg_dir,
        bpr_dir,
        bpr_retest,
        fvg_zones: archived_fvgs,
    }
}

pub(super) fn imbalance_output_series(
    bars: &[EvalBar],
    atr_mult: f64,
    output: IctImbalanceOutputV1,
) -> Series {
    let suite = compute_imbalance_suite(bars, atr_mult, 50, IctMitigationMode::Close);
    match output {
        IctImbalanceOutputV1::FvgDir => i8_to_series(&suite.fvg_dir),
        IctImbalanceOutputV1::FvgRetest => i8_to_series(&suite.fvg_retest),
        IctImbalanceOutputV1::FvgCe => suite.fvg_ce,
        IctImbalanceOutputV1::Ifvg => i8_to_series(&suite.ifvg_dir),
        IctImbalanceOutputV1::Bpr => i8_to_series(&suite.bpr_dir),
        IctImbalanceOutputV1::BprRetest => i8_to_series(&suite.bpr_retest),
    }
}

pub(super) fn vol_imb_series(bars: &[EvalBar]) -> Series {
    let n = bars.len();
    let mut out = vec![0i8; n];
    for i in 1..n {
        let prev = bars[i - 1];
        let bar = bars[i];
        let prev_body_top = prev.open.max(prev.close);
        let prev_body_bot = prev.open.min(prev.close);
        let cur_body_top = bar.open.max(bar.close);
        let cur_body_bot = bar.open.min(bar.close);

        if cur_body_bot - prev_body_top > ICT_EPSILON && bar.low <= prev.high {
            out[i] = 1;
        } else if prev_body_bot - cur_body_top > ICT_EPSILON && bar.high >= prev.low {
            out[i] = -1;
        }
    }
    i8_to_series(&out)
}

pub(super) fn liq_void_series(bars: &[EvalBar], atr_mult: f64, min_bars: usize) -> Series {
    let n = bars.len();
    let mut out = vec![0i8; n];
    if n == 0 {
        return i8_to_series(&out);
    }

    let required = min_bars.max(1);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let mut streak_dir = 0i8;
    let mut streak_len = 0usize;

    for i in 0..n {
        let bar = bars[i];
        let body = bar.close - bar.open;
        let is_impulse = atr[i].is_some_and(|atr_val| {
            atr_val.is_finite()
                && atr_val > 0.0
                && body != 0.0
                && body.is_finite()
                && body.abs() >= atr_mult * atr_val
        });
        if !is_impulse {
            streak_dir = 0;
            streak_len = 0;
            continue;
        }
        let dir = if body > 0.0 { 1 } else { -1 };
        if dir == streak_dir {
            streak_len += 1;
        } else {
            streak_dir = dir;
            streak_len = 1;
        }
        if streak_len >= required {
            out[i] = streak_dir;
        }
    }

    i8_to_series(&out)
}

struct BlockSuiteResult {
    ob_retest: Vec<i8>,
    breaker_retest: Vec<i8>,
    mitigation_retest: Vec<i8>,
    breaker_zones: Vec<IctZone>,
}

fn compute_block_suite(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_mult: f64,
    mitigation_mode: IctMitigationMode,
) -> BlockSuiteResult {
    let n = bars.len();
    let mut ob_retest = vec![0i8; n];
    let mut breaker_retest = vec![0i8; n];
    let mut mitigation_retest = vec![0i8; n];
    if n == 0 {
        return BlockSuiteResult {
            ob_retest,
            breaker_retest,
            mitigation_retest,
            breaker_zones: Vec::new(),
        };
    }

    let ms = compute_market_structure(bars, left_len, right_len, atr_mult);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let disp = displacement_directions(bars, &atr, atr_mult, ICT_DEFAULT_MIN_BODY_RATIO);
    let liq = compute_liquidity(bars, left_len, right_len, 0.25, atr_mult);

    let mut active_obs: Vec<IctZone> = Vec::new();
    let mut unbroken_obs: Vec<IctZone> = Vec::new();
    let mut active_breakers: Vec<IctZone> = Vec::new();
    let mut archived_breakers: Vec<IctZone> = Vec::new();
    let mut active_mitigations: Vec<IctZone> = Vec::new();

    let mut last_bsl_sweep_bar: isize = -1;
    let mut last_ssl_sweep_bar: isize = -1;

    for i in 0..n {
        let bar = bars[i];

        if liq.sweep[i] == -1 {
            last_bsl_sweep_bar = i as isize;
        }
        if liq.sweep[i] == 1 {
            last_ssl_sweep_bar = i as isize;
        }

        ob_retest[i] = detect_zone_retest(&active_obs, bar);
        breaker_retest[i] = detect_zone_retest(&active_breakers, bar);
        mitigation_retest[i] = detect_zone_retest(&active_mitigations, bar);

        let _ = update_zones(
            &mut active_obs,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
        archived_breakers.extend(update_zones(
            &mut active_breakers,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        ));
        let _ = update_zones(
            &mut active_mitigations,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );

        let mut kept_unbroken = Vec::with_capacity(unbroken_obs.len());
        for u in unbroken_obs.drain(..) {
            let bull_ob_failed = u.start_index < i && u.direction == 1 && bar.close < u.bottom;
            let bear_ob_failed = u.start_index < i && u.direction == -1 && bar.close > u.top;
            if bull_ob_failed || bear_ob_failed {
                let flipped_dir: i8 = if bull_ob_failed { -1 } else { 1 };
                if disp[i] == flipped_dir {
                    let had_prior_sweep = (flipped_dir == -1
                        && last_bsl_sweep_bar >= u.start_index as isize)
                        || (flipped_dir == 1 && last_ssl_sweep_bar >= u.start_index as isize);
                    let label = if flipped_dir > 0 { "bull" } else { "bear" };
                    if had_prior_sweep {
                        if let Some(evicted) = push_active_zone(
                            &mut active_breakers,
                            IctZone {
                                id: format!("bb-{label}-{i}-{}", u.start_index),
                                zone_type: "BB".to_string(),
                                direction: flipped_dir,
                                start_index: i,
                                end_index: i,
                                top: u.top,
                                bottom: u.bottom,
                                midline: u.midline,
                                state: IctZoneState::Active,
                                mitigated_index: None,
                                inverted_index: None,
                            },
                            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                        ) {
                            archived_breakers.push(evicted);
                        }
                    } else {
                        let _ = push_active_zone(
                            &mut active_mitigations,
                            IctZone {
                                id: format!("mb-{label}-{i}-{}", u.start_index),
                                zone_type: "MB".to_string(),
                                direction: flipped_dir,
                                start_index: i,
                                end_index: i,
                                top: u.top,
                                bottom: u.bottom,
                                midline: u.midline,
                                state: IctZoneState::Active,
                                mitigated_index: None,
                                inverted_index: None,
                            },
                            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                        );
                    }
                }
                continue;
            }
            kept_unbroken.push(u);
        }
        unbroken_obs = kept_unbroken;

        let break_dir = if ms.bos[i] != 0 {
            ms.bos[i]
        } else {
            ms.choch[i]
        };
        let has_disp =
            break_dir != 0 && (disp[i] == break_dir || (i > 0 && disp[i - 1] == break_dir));
        if has_disp {
            let scan_start = i.saturating_sub(20);
            let mut found_idx: Option<usize> = None;
            for k in (scan_start..i).rev() {
                let is_opposing = if break_dir == 1 {
                    bars[k].close < bars[k].open
                } else {
                    bars[k].close > bars[k].open
                };
                if is_opposing {
                    found_idx = Some(k);
                    break;
                }
            }
            if let Some(idx) = found_idx {
                let ob_bar = bars[idx];
                let label = if break_dir > 0 { "bull" } else { "bear" };
                let new_ob = IctZone {
                    id: format!("ob-{label}-{i}"),
                    zone_type: "OB".to_string(),
                    direction: break_dir,
                    start_index: i,
                    end_index: i,
                    top: ob_bar.high,
                    bottom: ob_bar.low,
                    midline: (ob_bar.high + ob_bar.low) * 0.5,
                    state: IctZoneState::Active,
                    mitigated_index: None,
                    inverted_index: None,
                };
                let unbroken_clone = new_ob.clone();
                let _ = push_active_zone(&mut active_obs, new_ob, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
                let _ = push_active_zone(
                    &mut unbroken_obs,
                    unbroken_clone,
                    ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                );
            }
        }
    }

    archived_breakers.extend(active_breakers);
    sort_zones(&mut archived_breakers);

    BlockSuiteResult {
        ob_retest,
        breaker_retest,
        mitigation_retest,
        breaker_zones: archived_breakers,
    }
}

pub(super) fn block_retest_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_mult: f64,
    kind: IctBlockRetestKindV1,
) -> Series {
    let suite = compute_block_suite(
        bars,
        left_len,
        right_len,
        atr_mult,
        IctMitigationMode::Close,
    );
    match kind {
        IctBlockRetestKindV1::Ob => i8_to_series(&suite.ob_retest),
        IctBlockRetestKindV1::Breaker => i8_to_series(&suite.breaker_retest),
        IctBlockRetestKindV1::Mitigation => i8_to_series(&suite.mitigation_retest),
    }
}

pub(super) fn rejection_retest_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    wick_ratio: f64,
) -> Series {
    let n = bars.len();
    let mut out = vec![0i8; n];
    if n == 0 {
        return i8_to_series(&out);
    }

    let pivots = detect_swings(bars, left_len, right_len);
    let mut pivot_cursor = 0usize;
    let mut active_rbs: Vec<IctZone> = Vec::new();

    for i in 0..n {
        let bar = bars[i];
        out[i] = detect_zone_retest(&active_rbs, bar);
        let _ = update_zones(
            &mut active_rbs,
            bar,
            i,
            IctMitigationMode::Close,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );

        while pivot_cursor < pivots.len() && pivots[pivot_cursor].confirm_index == i {
            let p = &pivots[pivot_cursor];
            pivot_cursor += 1;
            let pb = bars[p.pivot_index];
            let body_top = pb.open.max(pb.close);
            let body_bot = pb.open.min(pb.close);
            let body = body_top - body_bot;

            match p.kind {
                IctPivotKind::High => {
                    let upper_wick = pb.high - body_top;
                    if upper_wick > ICT_EPSILON && upper_wick >= wick_ratio * body {
                        let _ = push_active_zone(
                            &mut active_rbs,
                            IctZone {
                                id: format!("rb-bear-{i}-{}", p.pivot_index),
                                zone_type: "RB".to_string(),
                                direction: -1,
                                start_index: i,
                                end_index: i,
                                top: pb.high,
                                bottom: body_top,
                                midline: (pb.high + body_top) * 0.5,
                                state: IctZoneState::Active,
                                mitigated_index: None,
                                inverted_index: None,
                            },
                            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                        );
                    }
                }
                IctPivotKind::Low => {
                    let lower_wick = body_bot - pb.low;
                    if lower_wick > ICT_EPSILON && lower_wick >= wick_ratio * body {
                        let _ = push_active_zone(
                            &mut active_rbs,
                            IctZone {
                                id: format!("rb-bull-{i}-{}", p.pivot_index),
                                zone_type: "RB".to_string(),
                                direction: 1,
                                start_index: i,
                                end_index: i,
                                top: body_bot,
                                bottom: pb.low,
                                midline: (body_bot + pb.low) * 0.5,
                                state: IctZoneState::Active,
                                mitigated_index: None,
                                inverted_index: None,
                            },
                            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                        );
                    }
                }
            }
        }
    }

    i8_to_series(&out)
}

pub(super) fn model_2022_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_mult: f64,
) -> Series {
    const MAX_MSS_BARS: usize = 12;
    const MAX_FVG_WAIT_BARS: usize = 20;
    const FVG_MIN_ATR_MULT: f64 = 0.25;

    let n = bars.len();
    let mut signal = vec![0i8; n];
    if n == 0 {
        return i8_to_series(&signal);
    }

    let liq = compute_liquidity(bars, left_len, right_len, 0.25, atr_mult);
    let ms = compute_market_structure(bars, left_len, right_len, atr_mult);
    let pd = pd_zone_series(bars, left_len, right_len);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let disp = displacement_directions(bars, &atr, atr_mult, ICT_DEFAULT_MIN_BODY_RATIO);

    let mut recent_bull_fvg: Option<(usize, f64, f64)> = None;
    let mut recent_bear_fvg: Option<(usize, f64, f64)> = None;

    let mut bull_stage: u8 = 0;
    let mut bull_sweep_bar: usize = 0;
    let mut bull_mss_bar: usize = 0;
    let mut bull_fvg: Option<(usize, f64, f64)> = None;

    let mut bear_stage: u8 = 0;
    let mut bear_sweep_bar: usize = 0;
    let mut bear_mss_bar: usize = 0;
    let mut bear_fvg: Option<(usize, f64, f64)> = None;

    for i in 0..n {
        let bar = bars[i];
        let mut bull_signal = false;
        let mut bear_signal = false;
        let pd_val = pd[i].unwrap_or(0.0);

        if bull_stage == 2 {
            if let Some((start_idx, bottom, top)) = bull_fvg {
                if start_idx < i {
                    if bar.close < bottom || i - bull_mss_bar > MAX_FVG_WAIT_BARS {
                        bull_fvg = None;
                        bull_stage = 0;
                    } else if bar.low <= top && bar.close >= bottom && pd_val <= 0.0 {
                        bull_signal = true;
                        bull_fvg = None;
                        bull_stage = 0;
                    }
                }
            }
        }

        if bear_stage == 2 {
            if let Some((start_idx, bottom, top)) = bear_fvg {
                if start_idx < i {
                    if bar.close > top || i - bear_mss_bar > MAX_FVG_WAIT_BARS {
                        bear_fvg = None;
                        bear_stage = 0;
                    } else if bar.high >= bottom && bar.close <= top && pd_val >= 0.0 {
                        bear_signal = true;
                        bear_fvg = None;
                        bear_stage = 0;
                    }
                }
            }
        }

        let mut new_bull_fvg: Option<(f64, f64)> = None;
        let mut new_bear_fvg: Option<(f64, f64)> = None;
        if let Some(atr_val) = atr[i] {
            if i >= 2 && atr_val.is_finite() && atr_val > 0.0 {
                let prev2 = bars[i - 2];
                let bull_gap = bar.low - prev2.high;
                if bull_gap > ICT_EPSILON && bull_gap >= FVG_MIN_ATR_MULT * atr_val {
                    new_bull_fvg = Some((prev2.high, bar.low));
                    recent_bull_fvg = Some((i, prev2.high, bar.low));
                }
                let bear_gap = prev2.low - bar.high;
                if bear_gap > ICT_EPSILON && bear_gap >= FVG_MIN_ATR_MULT * atr_val {
                    new_bear_fvg = Some((bar.high, prev2.low));
                    recent_bear_fvg = Some((i, bar.high, prev2.low));
                }
            }
        }

        let bull_shift = ms.mss[i] == 1 || ((ms.bos[i] == 1 || ms.choch[i] == 1) && disp[i] == 1);
        if bull_stage == 1 {
            if i - bull_sweep_bar > MAX_MSS_BARS {
                bull_stage = 0;
            } else if bull_shift {
                bull_stage = 2;
                bull_mss_bar = i;
                if let Some((b, t)) = new_bull_fvg {
                    bull_fvg = Some((i, b, t));
                } else if let Some((s, b, t)) = recent_bull_fvg {
                    if i - s <= 3 && bar.close >= b {
                        bull_fvg = Some((i, b, t));
                    }
                }
            }
        } else if bull_stage == 2 && bull_fvg.is_none() {
            if let Some((b, t)) = new_bull_fvg {
                if i - bull_mss_bar <= 3 {
                    bull_fvg = Some((i, b, t));
                }
            } else if i - bull_mss_bar > 3 {
                bull_stage = 0;
            }
        }

        let bear_shift =
            ms.mss[i] == -1 || ((ms.bos[i] == -1 || ms.choch[i] == -1) && disp[i] == -1);
        if bear_stage == 1 {
            if i - bear_sweep_bar > MAX_MSS_BARS {
                bear_stage = 0;
            } else if bear_shift {
                bear_stage = 2;
                bear_mss_bar = i;
                if let Some((b, t)) = new_bear_fvg {
                    bear_fvg = Some((i, b, t));
                } else if let Some((s, b, t)) = recent_bear_fvg {
                    if i - s <= 3 && bar.close <= t {
                        bear_fvg = Some((i, b, t));
                    }
                }
            }
        } else if bear_stage == 2 && bear_fvg.is_none() {
            if let Some((b, t)) = new_bear_fvg {
                if i - bear_mss_bar <= 3 {
                    bear_fvg = Some((i, b, t));
                }
            } else if i - bear_mss_bar > 3 {
                bear_stage = 0;
            }
        }

        if liq.sweep[i] == 1 && bull_stage == 0 {
            bull_stage = 1;
            bull_sweep_bar = i;
        }
        if liq.sweep[i] == -1 && bear_stage == 0 {
            bear_stage = 1;
            bear_sweep_bar = i;
        }

        signal[i] = if bull_signal && !bear_signal {
            1
        } else if bear_signal && !bull_signal {
            -1
        } else if bull_signal && bear_signal {
            if bar.close >= bar.open {
                1
            } else {
                -1
            }
        } else {
            0
        };
    }

    i8_to_series(&signal)
}

pub(super) fn turtle_soup_series(bars: &[EvalBar], lookback: usize, max_bars: usize) -> Series {
    let n = bars.len();
    let mut signal = vec![0i8; n];
    let lb = lookback.max(1);
    let window = max_bars.max(1);
    if n <= lb {
        return i8_to_series(&signal);
    }

    let mut bull_sweep_level: Option<f64> = None;
    let mut bull_age = 0usize;
    let mut bear_sweep_level: Option<f64> = None;
    let mut bear_age = 0usize;

    for i in lb..n {
        let mut prev_high = f64::NEG_INFINITY;
        let mut prev_low = f64::INFINITY;
        for b in &bars[(i - lb)..i] {
            if b.high > prev_high {
                prev_high = b.high;
            }
            if b.low < prev_low {
                prev_low = b.low;
            }
        }

        let bar = bars[i];
        let mut bull_sig = false;
        let mut bear_sig = false;

        if let Some(lvl) = bull_sweep_level {
            bull_age += 1;
            if bull_age <= window && bar.close > lvl {
                bull_sig = true;
                bull_sweep_level = None;
            } else if bull_age >= window {
                bull_sweep_level = None;
            }
        }

        if let Some(lvl) = bear_sweep_level {
            bear_age += 1;
            if bear_age <= window && bar.close < lvl {
                bear_sig = true;
                bear_sweep_level = None;
            } else if bear_age >= window {
                bear_sweep_level = None;
            }
        }

        if bar.low < prev_low {
            if bar.close > prev_low {
                bull_sig = true;
                bull_sweep_level = None;
            } else if window > 1 {
                bull_sweep_level = Some(prev_low);
                bull_age = 1;
            }
        }

        if bar.high > prev_high {
            if bar.close < prev_high {
                bear_sig = true;
                bear_sweep_level = None;
            } else if window > 1 {
                bear_sweep_level = Some(prev_high);
                bear_age = 1;
            }
        }

        signal[i] = if bull_sig && !bear_sig {
            1
        } else if bear_sig && !bull_sig {
            -1
        } else if bull_sig && bear_sig {
            if bar.close >= bar.open {
                1
            } else {
                -1
            }
        } else {
            0
        };
    }

    i8_to_series(&signal)
}

pub(super) fn po3_signal_series(bars: &[EvalBar], accum_bars: usize) -> Series {
    let n = bars.len();
    let mut signal = vec![0i8; n];
    if n == 0 {
        return i8_to_series(&signal);
    }

    let acc_n = accum_bars.max(2);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);

    let mut session_key = 0u32;
    let mut bars_in_session = 0usize;
    let mut seen_multi_bar_session = false;
    let mut acc_high = 0.0f64;
    let mut acc_low = 0.0f64;
    let mut swept_low = false;
    let mut swept_high = false;
    let mut fired_bull = false;
    let mut fired_bear = false;

    for i in 0..n {
        let bar = bars[i];
        let key = bar.date;

        if i == 0 || key != session_key {
            session_key = key;
            bars_in_session = 1;
            acc_high = bar.high;
            acc_low = bar.low;
            swept_low = false;
            swept_high = false;
            fired_bull = false;
            fired_bear = false;
        } else {
            bars_in_session += 1;
            seen_multi_bar_session = true;
            if bars_in_session <= acc_n {
                if bar.high > acc_high {
                    acc_high = bar.high;
                }
                if bar.low < acc_low {
                    acc_low = bar.low;
                }
            }
        }

        let mut bull_sig = false;
        let mut bear_sig = false;

        if bars_in_session > acc_n {
            if bar.low < acc_low {
                swept_low = true;
            }
            if bar.high > acc_high {
                swept_high = true;
            }
            if !fired_bull && swept_low && bar.close > acc_low && bar.close > bar.open {
                fired_bull = true;
                bull_sig = true;
            }
            if !fired_bear && swept_high && bar.close < acc_high && bar.close < bar.open {
                fired_bear = true;
                bear_sig = true;
            }
        } else if !seen_multi_bar_session && bars_in_session == 1 && i >= acc_n {
            let mut win_high = f64::NEG_INFINITY;
            let mut win_low = f64::INFINITY;
            for b in &bars[(i - acc_n)..i] {
                if b.high > win_high {
                    win_high = b.high;
                }
                if b.low < win_low {
                    win_low = b.low;
                }
            }
            if let Some(atr_val) = atr[i] {
                let range = win_high - win_low;
                if atr_val.is_finite()
                    && atr_val > 0.0
                    && range > ICT_EPSILON
                    && range <= 3.0 * atr_val
                {
                    bull_sig = bar.low < win_low && bar.close > win_low && bar.close > bar.open;
                    bear_sig = bar.high > win_high && bar.close < win_high && bar.close < bar.open;
                }
            }
        }

        signal[i] = if bull_sig && !bear_sig {
            1
        } else if bear_sig && !bull_sig {
            -1
        } else if bull_sig && bear_sig {
            if bar.close >= bar.open {
                1
            } else {
                -1
            }
        } else {
            0
        };
    }

    i8_to_series(&signal)
}

pub(super) fn ote_signal_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    fib_low: f64,
    fib_high: f64,
) -> Series {
    let n = bars.len();
    let mut signal = vec![0i8; n];
    if n == 0 {
        return i8_to_series(&signal);
    }

    let ms = compute_market_structure(bars, left_len, right_len, ICT_DEFAULT_BODY_ATR_MULT);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let disp = displacement_directions(
        bars,
        &atr,
        ICT_DEFAULT_BODY_ATR_MULT,
        ICT_DEFAULT_MIN_BODY_RATIO,
    );
    let imb = compute_imbalance_suite(bars, 0.25, 50, IctMitigationMode::Close);
    let blocks = compute_block_suite(
        bars,
        left_len,
        right_len,
        ICT_DEFAULT_BODY_ATR_MULT,
        IctMitigationMode::Close,
    );

    // (start_index, direction, bottom, top)
    let mut active_ote: Option<(usize, i8, f64, f64)> = None;
    let mut ote_fired = false;

    for i in 0..n {
        let bar = bars[i];

        if let Some((start_idx, dir, bottom, top)) = active_ote {
            if start_idx < i {
                if dir == 1 {
                    if bar.close < bottom {
                        active_ote = None;
                    } else if !ote_fired
                        && bar.low <= top
                        && bar.high >= bottom
                        && bar.close >= bottom
                        && (imb.fvg_retest[i] == 1
                            || blocks.ob_retest[i] == 1
                            || bar.close > bar.open)
                    {
                        signal[i] = 1;
                        ote_fired = true;
                        active_ote = None;
                    }
                } else if bar.close > top {
                    active_ote = None;
                } else if !ote_fired
                    && bar.high >= bottom
                    && bar.low <= top
                    && bar.close <= top
                    && (imb.fvg_retest[i] == -1
                        || blocks.ob_retest[i] == -1
                        || bar.close < bar.open)
                {
                    signal[i] = -1;
                    ote_fired = true;
                    active_ote = None;
                }
            }
        }

        let break_dir = if ms.bos[i] != 0 {
            ms.bos[i]
        } else {
            ms.choch[i]
        };
        if break_dir != 0 && disp[i] == break_dir {
            if break_dir == 1 {
                if let Some(leg_low) = ms.swing_low[i] {
                    let leg_high = bar.high;
                    if leg_high - leg_low > ICT_EPSILON {
                        let span = leg_high - leg_low;
                        active_ote =
                            Some((i, 1, leg_high - fib_high * span, leg_high - fib_low * span));
                        ote_fired = false;
                    }
                }
            } else if let Some(leg_high) = ms.swing_high[i] {
                let leg_low = bar.low;
                if leg_high - leg_low > ICT_EPSILON {
                    let span = leg_high - leg_low;
                    active_ote = Some((i, -1, leg_low + fib_low * span, leg_low + fib_high * span));
                    ote_fired = false;
                }
            }
        }
    }

    i8_to_series(&signal)
}

pub(super) fn unicorn_signal_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    atr_mult: f64,
) -> Series {
    let n = bars.len();
    let mut signal = vec![0i8; n];
    if n == 0 {
        return i8_to_series(&signal);
    }

    let blocks = compute_block_suite(
        bars,
        left_len,
        right_len,
        atr_mult,
        IctMitigationMode::Close,
    );
    let imb = compute_imbalance_suite(bars, 0.25, 50, IctMitigationMode::Close);
    let bb_zones = blocks.breaker_zones;
    let fvg_zones = imb.fvg_zones;
    let mut bb_cursor = 0usize;
    let mut fvg_cursor = 0usize;

    let mut active_bb: Vec<IctZone> = Vec::new();
    let mut active_fvg: Vec<IctZone> = Vec::new();
    let mut active_uni: Vec<IctZone> = Vec::new();

    for i in 0..n {
        let bar = bars[i];

        let mut hit_idx: Option<usize> = None;
        for (idx, u) in active_uni.iter().enumerate().rev() {
            let hit = if u.direction == 1 {
                bar.low <= u.top && bar.close >= u.bottom
            } else {
                bar.high >= u.bottom && bar.close <= u.top
            };
            if hit {
                signal[i] = u.direction;
                hit_idx = Some(idx);
                break;
            }
        }
        if let Some(idx) = hit_idx {
            active_uni.remove(idx);
        }

        let _ = update_zones(
            &mut active_bb,
            bar,
            i,
            IctMitigationMode::Close,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
        let _ = update_zones(
            &mut active_fvg,
            bar,
            i,
            IctMitigationMode::Close,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
        let _ = update_zones(
            &mut active_uni,
            bar,
            i,
            IctMitigationMode::Close,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );

        while bb_cursor < bb_zones.len() && bb_zones[bb_cursor].start_index == i {
            let mut bb = bb_zones[bb_cursor].clone();
            bb_cursor += 1;
            bb.state = IctZoneState::Active;
            bb.end_index = i;
            bb.mitigated_index = None;
            bb.inverted_index = None;
            for f in &active_fvg {
                if f.direction != bb.direction || i - f.start_index > 20 {
                    continue;
                }
                let ov_top = bb.top.min(f.top);
                let ov_bot = bb.bottom.max(f.bottom);
                if ov_top - ov_bot > ICT_EPSILON {
                    let label = if bb.direction > 0 { "bull" } else { "bear" };
                    let _ = push_active_zone(
                        &mut active_uni,
                        IctZone {
                            id: format!("uni-{label}-{i}-b{}-f{}", bb.start_index, f.start_index),
                            zone_type: "UNI".to_string(),
                            direction: bb.direction,
                            start_index: i,
                            end_index: i,
                            top: ov_top,
                            bottom: ov_bot,
                            midline: (ov_top + ov_bot) * 0.5,
                            state: IctZoneState::Active,
                            mitigated_index: None,
                            inverted_index: None,
                        },
                        ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                    );
                }
            }
            let _ = push_active_zone(&mut active_bb, bb, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
        }

        while fvg_cursor < fvg_zones.len() && fvg_zones[fvg_cursor].start_index == i {
            let mut f = fvg_zones[fvg_cursor].clone();
            fvg_cursor += 1;
            f.state = IctZoneState::Active;
            f.end_index = i;
            f.mitigated_index = None;
            f.inverted_index = None;
            for bb in &active_bb {
                if bb.direction != f.direction || i - bb.start_index > 20 {
                    continue;
                }
                let ov_top = bb.top.min(f.top);
                let ov_bot = bb.bottom.max(f.bottom);
                if ov_top - ov_bot > ICT_EPSILON {
                    let label = if f.direction > 0 { "bull" } else { "bear" };
                    let _ = push_active_zone(
                        &mut active_uni,
                        IctZone {
                            id: format!("uni-{label}-{i}-f{}-b{}", f.start_index, bb.start_index),
                            zone_type: "UNI".to_string(),
                            direction: f.direction,
                            start_index: i,
                            end_index: i,
                            top: ov_top,
                            bottom: ov_bot,
                            midline: (ov_top + ov_bot) * 0.5,
                            state: IctZoneState::Active,
                            mitigated_index: None,
                            inverted_index: None,
                        },
                        ICT_MAX_ACTIVE_ZONES_PER_SIDE,
                    );
                }
            }
            let _ = push_active_zone(&mut active_fvg, f, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
        }
    }

    i8_to_series(&signal)
}

fn compute_mmxm(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    htf_mult: usize,
) -> (Vec<i8>, Vec<i8>) {
    let n = bars.len();
    let mut mmbm = vec![0i8; n];
    let mut mmsm = vec![0i8; n];
    if n == 0 {
        return (mmbm, mmsm);
    }

    let mult = htf_mult.max(2);
    let liq = compute_liquidity(bars, left_len, right_len, 0.25, ICT_DEFAULT_BODY_ATR_MULT);
    let ms = compute_market_structure(bars, left_len, right_len, ICT_DEFAULT_BODY_ATR_MULT);
    let cisd = cisd_series(bars, 2);
    let imb = compute_imbalance_suite(bars, 0.25, 50, IctMitigationMode::Close);
    let blocks = compute_block_suite(
        bars,
        left_len,
        right_len,
        ICT_DEFAULT_BODY_ATR_MULT,
        IctMitigationMode::Close,
    );

    let mut closed_buckets: Vec<(f64, f64)> = Vec::new();
    let mut bucket_high = f64::NEG_INFINITY;
    let mut bucket_low = f64::INFINITY;
    let mut bucket_count = 0usize;

    let mut buy_stage: u8 = 0;
    let mut buy_stage_bar = 0usize;
    let mut buy_saw_sweep = false;
    let mut buy_smr_low = 0.0f64;

    let mut sell_stage: u8 = 0;
    let mut sell_stage_bar = 0usize;
    let mut sell_saw_sweep = false;
    let mut sell_smr_high = 0.0f64;

    for i in 0..n {
        let bar = bars[i];

        if bucket_count == 0 {
            bucket_high = bar.high;
            bucket_low = bar.low;
        } else {
            if bar.high > bucket_high {
                bucket_high = bar.high;
            }
            if bar.low < bucket_low {
                bucket_low = bar.low;
            }
        }
        bucket_count += 1;
        if bucket_count == mult {
            closed_buckets.push((bucket_high, bucket_low));
            if closed_buckets.len() > 4 {
                closed_buckets.remove(0);
            }
            bucket_count = 0;
        }

        let cur_htf_eq = if !closed_buckets.is_empty() {
            let mut rh = f64::NEG_INFINITY;
            let mut rl = f64::INFINITY;
            for &(bh, bl) in &closed_buckets {
                if bh > rh {
                    rh = bh;
                }
                if bl < rl {
                    rl = bl;
                }
            }
            Some((rh + rl) * 0.5)
        } else {
            None
        };
        let has_closed = !closed_buckets.is_empty();
        let cisd_val = cisd[i].unwrap_or(0.0);

        if buy_stage == 2 {
            if i - buy_stage_bar > 15 || bar.close < buy_smr_low {
                buy_stage = 0;
            } else if imb.fvg_retest[i] == 1 || blocks.ob_retest[i] == 1 {
                mmbm[i] = 1;
                buy_stage = 0;
            }
        } else if buy_stage == 1 {
            if i - buy_stage_bar > 20 {
                buy_stage = 0;
            } else {
                if liq.sweep[i] == 1 {
                    buy_saw_sweep = true;
                }
                let smr = ms.mss[i] == 1
                    || cisd_val == 1.0
                    || (buy_saw_sweep && (ms.bos[i] == 1 || ms.choch[i] == 1));
                if smr {
                    buy_stage = 2;
                    buy_stage_bar = i;
                    buy_smr_low = bar.low;
                }
            }
        } else if let Some(eq) = cur_htf_eq {
            if has_closed && bar.low < eq {
                buy_stage = 1;
                buy_stage_bar = i;
                buy_saw_sweep = liq.sweep[i] == 1;
            }
        }

        if sell_stage == 2 {
            if i - sell_stage_bar > 15 || bar.close > sell_smr_high {
                sell_stage = 0;
            } else if imb.fvg_retest[i] == -1 || blocks.ob_retest[i] == -1 {
                mmsm[i] = -1;
                sell_stage = 0;
            }
        } else if sell_stage == 1 {
            if i - sell_stage_bar > 20 {
                sell_stage = 0;
            } else {
                if liq.sweep[i] == -1 {
                    sell_saw_sweep = true;
                }
                let smr = ms.mss[i] == -1
                    || cisd_val == -1.0
                    || (sell_saw_sweep && (ms.bos[i] == -1 || ms.choch[i] == -1));
                if smr {
                    sell_stage = 2;
                    sell_stage_bar = i;
                    sell_smr_high = bar.high;
                }
            }
        } else if let Some(eq) = cur_htf_eq {
            if has_closed && bar.high > eq {
                sell_stage = 1;
                sell_stage_bar = i;
                sell_saw_sweep = liq.sweep[i] == -1;
            }
        }
    }

    (mmbm, mmsm)
}

pub(super) fn mmbm_signal_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    htf_mult: usize,
) -> Series {
    i8_to_series(&compute_mmxm(bars, left_len, right_len, htf_mult).0)
}

pub(super) fn mmsm_signal_series(
    bars: &[EvalBar],
    left_len: usize,
    right_len: usize,
    htf_mult: usize,
) -> Series {
    i8_to_series(&compute_mmxm(bars, left_len, right_len, htf_mult).1)
}

fn is_finite_high_low(bar: Option<EvalBar>) -> Option<EvalBar> {
    bar.filter(|b| b.high.is_finite() && b.low.is_finite())
}

/// Aligns peer daily bars strictly by packed `YYYYMMDD` date with zero forward-fill.
#[cfg(test)]
pub(super) fn align_peer_daily(primary: &[EvalBar], peer: &[EvalBar]) -> Vec<Option<EvalBar>> {
    let mut peer_by_date: BTreeMap<u32, EvalBar> = BTreeMap::new();
    for &bar in peer {
        peer_by_date.insert(bar.date, bar);
    }
    primary
        .iter()
        .map(|bar| peer_by_date.get(&bar.date).copied())
        .collect()
}

/// Phase ICT-4 causal SMT Divergence evaluator (Concept #35).
///
/// Mirrors `src/indicators/ict/smt-divergence.ts::computeSmtDivergenceSeries` 1:1.
/// Missing aligned peer bars (`None`) fail closed with zero forward-fill.
pub(super) fn smt_divergence_series(
    bars: &[EvalBar],
    aligned_peer: &[Option<EvalBar>],
    left_len: usize,
    right_len: usize,
) -> Series {
    let n = bars.len();
    let mut out = vec![Some(0.0); n];
    if n == 0 || aligned_peer.len() != n {
        return out;
    }

    let pivots = detect_swings(bars, left_len, right_len);
    let mut pivot_cursor = 0usize;
    let mut prev_high: Option<(usize, f64)> = None;
    let mut prev_low: Option<(usize, f64)> = None;

    for i in 0..n {
        let mut bull = false;
        let mut bear = false;

        while pivot_cursor < pivots.len() && pivots[pivot_cursor].confirm_index == i {
            let p = &pivots[pivot_cursor];
            pivot_cursor += 1;

            match p.kind {
                IctPivotKind::High => {
                    if let Some((prev_idx, prev_price)) = prev_high {
                        if let (Some(_confirm_peer), Some(prev_peer), Some(curr_peer)) = (
                            is_finite_high_low(aligned_peer[i]),
                            is_finite_high_low(aligned_peer[prev_idx]),
                            is_finite_high_low(aligned_peer[p.pivot_index]),
                        ) {
                            let prim_hh = p.price > prev_price;
                            let peer_hh = curr_peer.high > prev_peer.high;
                            if prim_hh != peer_hh {
                                bear = true;
                            }
                        }
                    }
                    prev_high = Some((p.pivot_index, p.price));
                }
                IctPivotKind::Low => {
                    if let Some((prev_idx, prev_price)) = prev_low {
                        if let (Some(_confirm_peer), Some(prev_peer), Some(curr_peer)) = (
                            is_finite_high_low(aligned_peer[i]),
                            is_finite_high_low(aligned_peer[prev_idx]),
                            is_finite_high_low(aligned_peer[p.pivot_index]),
                        ) {
                            let prim_ll = p.price < prev_price;
                            let peer_ll = curr_peer.low < prev_peer.low;
                            if prim_ll != peer_ll {
                                bull = true;
                            }
                        }
                    }
                    prev_low = Some((p.pivot_index, p.price));
                }
            }
        }

        if bull && bear {
            out[i] = Some(if bars[i].close >= bars[i].open {
                1.0
            } else {
                -1.0
            });
        } else if bull {
            out[i] = Some(1.0);
        } else if bear {
            out[i] = Some(-1.0);
        }
    }

    out
}

#[cfg(test)]
mod tests {
    use super::super::{
        evaluate_expression, evaluate_expression_with_secondary,
        parse_backtester_expression_request, parse_native_scan_request_v1, EvalBar, ExprV1,
    };
    use super::align_peer_daily;
    use serde::Deserialize;
    use serde_json::{json, Value};
    use std::collections::BTreeMap;

    const FIXTURE: &str = include_str!(
        "../../../../src/features/scanner/fixtures/backtesterIctParityFixtures.v1.json"
    );

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Fixture {
        version: u32,
        daily_bars: Vec<FixtureBar>,
        daily: FixtureSuite,
        intraday_5m_bars: Vec<FixtureBar>,
        intraday_5m: FixtureSuite,
    }

    #[derive(Deserialize)]
    struct FixtureBar {
        date: u32,
        open: f64,
        high: f64,
        low: f64,
        close: f64,
        volume: f64,
    }

    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct FixtureSuite {
        phase1_cases: Vec<ParityCase>,
        phase2_cases: Vec<ParityCase>,
        phase3_cases: Vec<ParityCase>,
        peer_bars: Vec<FixtureBar>,
        primary_timestamps: Vec<i64>,
        peer_timestamps: Vec<i64>,
        phase4_cases: Vec<ParityCase>,
    }

    #[derive(Deserialize)]
    struct ParityCase {
        name: String,
        formula: String,
        expression: Value,
        values: Vec<Option<f64>>,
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

    fn envelope(expr: Value) -> Value {
        json!({
            "schemaVersion": 1,
            "requestedRunId": "ict-test",
            "universe": { "source": "explicitTargets", "targets": [{ "exchange": "NSE", "symbol": "INFY" }] },
            "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
            "rules": [{
                "id": "r1",
                "expression": { "kind": "binary", "op": "gt", "left": expr, "right": { "kind": "number", "value": 0.0 } }
            }]
        })
    }

    fn extract_left(expr: Value) -> ExprV1 {
        let req = parse_backtester_expression_request(&envelope(expr)).unwrap();
        match &req.rules[0].expression {
            ExprV1::Binary { left, .. } => (**left).clone(),
            other => panic!("expected binary expression, got {other:?}"),
        }
    }

    fn verify_parity_suite(
        label: &str,
        bars: &[EvalBar],
        cases: &[ParityCase],
        expected_len: usize,
    ) {
        assert_eq!(
            cases.len(),
            expected_len,
            "{label}: expected {expected_len} ICT cases"
        );
        let cuts: Vec<usize> = (30..bars.len()).step_by(19).collect();
        assert!(cuts.len() >= 10);

        for case in cases {
            let expr = extract_left(case.expression.clone());
            let got = evaluate_expression(&expr, bars).unwrap().numeric();
            assert_eq!(got.len(), case.values.len(), "{label}/{}: len", case.name);
            for (i, (&g, &e)) in got.iter().zip(&case.values).enumerate() {
                assert!(
                    close_within_1e9(g, e),
                    "{label}/{} ({}) bar {i}: rust={g:?} ts={e:?}",
                    case.name,
                    case.formula
                );
            }

            // Prefix-cut invariance
            for &cut in &cuts {
                let prefix_got = evaluate_expression(&expr, &bars[..cut]).unwrap().numeric();
                assert_eq!(
                    prefix_got,
                    got[..cut],
                    "{label}/{} changed at cut {cut}",
                    case.name
                );
            }
        }
    }

    #[test]
    fn ict_ext_phase1_matches_ts_parity_fixture_within_1e9() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.version, 1);
        let daily_bars = to_eval_bars(&fx.daily_bars);
        let intraday_bars = to_eval_bars(&fx.intraday_5m_bars);
        verify_parity_suite("daily", &daily_bars, &fx.daily.phase1_cases, 18);
        verify_parity_suite(
            "intraday_5m",
            &intraday_bars,
            &fx.intraday_5m.phase1_cases,
            18,
        );
    }

    #[test]
    fn ict_ext_phase2_matches_ts_parity_fixture_within_1e9() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.version, 1);
        let daily_bars = to_eval_bars(&fx.daily_bars);
        let intraday_bars = to_eval_bars(&fx.intraday_5m_bars);
        verify_parity_suite("daily_p2", &daily_bars, &fx.daily.phase2_cases, 12);
        verify_parity_suite(
            "intraday_5m_p2",
            &intraday_bars,
            &fx.intraday_5m.phase2_cases,
            12,
        );
    }

    #[test]
    fn ict_ext_phase3_matches_ts_parity_fixture_within_1e9() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.version, 1);
        let daily_bars = to_eval_bars(&fx.daily_bars);
        let intraday_bars = to_eval_bars(&fx.intraday_5m_bars);
        verify_parity_suite("daily_p3", &daily_bars, &fx.daily.phase3_cases, 7);
        verify_parity_suite(
            "intraday_5m_p3",
            &intraday_bars,
            &fx.intraday_5m.phase3_cases,
            7,
        );
    }

    fn align_peer_by_timestamp(
        primary_ts: &[i64],
        peer_ts: &[i64],
        peer_bars: &[EvalBar],
    ) -> Vec<Option<EvalBar>> {
        let mut by_ts: BTreeMap<i64, EvalBar> = BTreeMap::new();
        for (&ts, &bar) in peer_ts.iter().zip(peer_bars.iter()) {
            by_ts.insert(ts, bar);
        }
        primary_ts.iter().map(|ts| by_ts.get(ts).copied()).collect()
    }

    fn verify_smt_parity_suite(
        label: &str,
        bars: &[EvalBar],
        aligned_peer: &[Option<EvalBar>],
        cases: &[ParityCase],
    ) {
        assert_eq!(cases.len(), 2, "{label}: expected 2 Phase 4 SMT cases");
        assert_eq!(aligned_peer.len(), bars.len(), "{label}: peer length");
        assert!(
            aligned_peer.iter().any(Option::is_none),
            "{label}: fixture must include missing peer bars to test zero forward-fill"
        );
        let cuts: Vec<usize> = (30..bars.len()).step_by(19).collect();
        assert!(cuts.len() >= 10);

        for case in cases {
            let expr = extract_left(case.expression.clone());
            let got = evaluate_expression_with_secondary(&expr, bars, Some(aligned_peer))
                .unwrap()
                .numeric();
            assert_eq!(got.len(), case.values.len(), "{label}/{}: len", case.name);
            let mut has_bull = false;
            let mut has_bear = false;
            for (i, (&g, &e)) in got.iter().zip(&case.values).enumerate() {
                if g == Some(1.0) {
                    has_bull = true;
                }
                if g == Some(-1.0) {
                    has_bear = true;
                }
                assert!(
                    close_within_1e9(g, e),
                    "{label}/{} ({}) bar {i}: rust={g:?} ts={e:?}",
                    case.name,
                    case.formula
                );
            }
            assert!(
                has_bull && has_bear,
                "{label}/{} ({}) must emit both +1 and -1 SMT signals (bull={has_bull}, bear={has_bear})",
                case.name,
                case.formula
            );
            for &cut in &cuts {
                let prefix_got = evaluate_expression_with_secondary(
                    &expr,
                    &bars[..cut],
                    Some(&aligned_peer[..cut]),
                )
                .unwrap()
                .numeric();
                assert_eq!(
                    prefix_got,
                    got[..cut],
                    "{label}/{} changed at cut {cut}",
                    case.name
                );
            }
        }
    }

    #[test]
    fn ict_ext_phase4_smt_matches_ts_parity_fixture_within_1e9() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.version, 1);
        let daily_bars = to_eval_bars(&fx.daily_bars);
        let daily_peer_bars = to_eval_bars(&fx.daily.peer_bars);
        let daily_aligned = align_peer_daily(&daily_bars, &daily_peer_bars);
        verify_smt_parity_suite(
            "daily_p4",
            &daily_bars,
            &daily_aligned,
            &fx.daily.phase4_cases,
        );

        let intraday_bars = to_eval_bars(&fx.intraday_5m_bars);
        let intraday_peer_bars = to_eval_bars(&fx.intraday_5m.peer_bars);
        let intraday_aligned = align_peer_by_timestamp(
            &fx.intraday_5m.primary_timestamps,
            &fx.intraday_5m.peer_timestamps,
            &intraday_peer_bars,
        );
        verify_smt_parity_suite(
            "intraday_5m_p4",
            &intraday_bars,
            &intraday_aligned,
            &fx.intraday_5m.phase4_cases,
        );

        // Evaluating ict_smt_div without secondary bars must fail closed.
        let expr = extract_left(fx.daily.phase4_cases[0].expression.clone());
        assert!(evaluate_expression(&expr, &daily_bars).is_err());
    }

    #[test]
    fn ict_ext_scanner_rejects_phase4_smt_node() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.daily.phase4_cases.len(), 2);
        for case in &fx.daily.phase4_cases {
            let err = parse_native_scan_request_v1(&envelope(case.expression.clone())).expect_err(
                &format!(
                    "Scanner MUST reject Phase 4 SMT node {}: {}",
                    case.name, case.expression
                ),
            );
            assert!(
                err.iter()
                    .any(|issue| issue.path.starts_with("request.rules[0].expression")),
                "Expected expression-level rejection for {}, got {err:?}",
                case.name
            );
        }
    }

    #[test]
    fn ict_ext_scanner_rejects_all_18_ict_nodes() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.daily.phase1_cases.len(), 18);
        for case in &fx.daily.phase1_cases {
            let err = parse_native_scan_request_v1(&envelope(case.expression.clone())).expect_err(
                &format!(
                    "Scanner MUST reject ICT node {}: {}",
                    case.name, case.expression
                ),
            );
            assert!(
                err.iter()
                    .any(|issue| issue.path.starts_with("request.rules[0].expression")),
                "Expected expression-level rejection for {}, got {err:?}",
                case.name
            );
        }
    }

    #[test]
    fn ict_ext_scanner_rejects_all_phase2_ict_nodes() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.daily.phase2_cases.len(), 12);
        for case in &fx.daily.phase2_cases {
            let err = parse_native_scan_request_v1(&envelope(case.expression.clone())).expect_err(
                &format!(
                    "Scanner MUST reject Phase 2 ICT node {}: {}",
                    case.name, case.expression
                ),
            );
            assert!(
                err.iter()
                    .any(|issue| issue.path.starts_with("request.rules[0].expression")),
                "Expected expression-level rejection for {}, got {err:?}",
                case.name
            );
        }
    }

    #[test]
    fn ict_ext_scanner_rejects_all_phase3_ict_nodes() {
        let fx: Fixture = serde_json::from_str(FIXTURE).unwrap();
        assert_eq!(fx.daily.phase3_cases.len(), 7);
        for case in &fx.daily.phase3_cases {
            let err = parse_native_scan_request_v1(&envelope(case.expression.clone())).expect_err(
                &format!(
                    "Scanner MUST reject Phase 3 ICT node {}: {}",
                    case.name, case.expression
                ),
            );
            assert!(
                err.iter()
                    .any(|issue| issue.path.starts_with("request.rules[0].expression")),
                "Expected expression-level rejection for {}, got {err:?}",
                case.name
            );
        }
    }

    #[test]
    fn ict_ext_rejects_out_of_bounds_parameters() {
        let bad_nodes = vec![
            json!({ "kind": "chartIndicator", "name": "ict_bos", "leftLen": 0, "rightLen": 2 }),
            json!({ "kind": "chartIndicator", "name": "ict_bos", "leftLen": 51, "rightLen": 2 }),
            json!({ "kind": "chartIndicator", "name": "ict_mss", "leftLen": 5, "rightLen": 2, "atrMult": 0.05 }),
            json!({ "kind": "chartIndicator", "name": "ict_mss", "leftLen": 5, "rightLen": 2, "atrMult": 11.0 }),
            json!({ "kind": "chartIndicator", "name": "ict_cisd", "minRun": 0 }),
            json!({ "kind": "chartIndicator", "name": "ict_cisd", "minRun": 21 }),
            json!({ "kind": "chartIndicator", "name": "ict_disp", "atrPeriod": 201, "atrMult": 1.2, "minBodyRatio": 0.65 }),
            json!({ "kind": "chartIndicator", "name": "ict_disp", "atrPeriod": 14, "atrMult": 1.2, "minBodyRatio": 1.1 }),
            json!({ "kind": "chartIndicator", "name": "ict_eqh_level", "leftLen": 5, "rightLen": 2, "atrTol": 0.0 }),
            json!({ "kind": "chartIndicator", "name": "ict_eql_level", "leftLen": 5, "rightLen": 2, "atrTol": 5.5 }),
            json!({ "kind": "chartIndicator", "name": "ict_ipda_high", "lookback": 4 }),
            json!({ "kind": "chartIndicator", "name": "ict_ipda_low", "lookback": 201 }),
            json!({ "kind": "chartIndicator", "name": "ict_daily_bias", "extra": 1 }),
            json!({ "kind": "chartIndicator", "name": "ict_fvg_dir", "atrMult": -0.1 }),
            json!({ "kind": "chartIndicator", "name": "ict_fvg_retest", "atrMult": 10.5 }),
            json!({ "kind": "chartIndicator", "name": "ict_fvg_ce", "atrMult": 0.25, "extra": 1 }),
            json!({ "kind": "chartIndicator", "name": "ict_ifvg", "atrMult": -1.0 }),
            json!({ "kind": "chartIndicator", "name": "ict_bpr", "atrMult": 11.0 }),
            json!({ "kind": "chartIndicator", "name": "ict_bpr_retest", "atrMult": 0.25, "extra": 2 }),
            json!({ "kind": "chartIndicator", "name": "ict_vol_imb", "extra": 1 }),
            json!({ "kind": "chartIndicator", "name": "ict_liq_void", "atrMult": 0.05, "minBars": 3 }),
            json!({ "kind": "chartIndicator", "name": "ict_liq_void", "atrMult": 1.2, "minBars": 0 }),
            json!({ "kind": "chartIndicator", "name": "ict_liq_void", "atrMult": 1.2, "minBars": 21 }),
            json!({ "kind": "chartIndicator", "name": "ict_ob_retest", "leftLen": 0, "rightLen": 2, "atrMult": 1.2 }),
            json!({ "kind": "chartIndicator", "name": "ict_breaker_retest", "leftLen": 5, "rightLen": 2, "atrMult": 0.05 }),
            json!({ "kind": "chartIndicator", "name": "ict_mitigation_retest", "leftLen": 5, "rightLen": 51, "atrMult": 1.2 }),
            json!({ "kind": "chartIndicator", "name": "ict_rejection_retest", "leftLen": 5, "rightLen": 2, "wickRatio": 0.05 }),
            json!({ "kind": "chartIndicator", "name": "ict_rejection_retest", "leftLen": 5, "rightLen": 2, "wickRatio": 10.5 }),
            json!({ "kind": "chartIndicator", "name": "ict_rejection_retest", "leftLen": 5, "rightLen": 2, "wickRatio": 1.5, "extra": 1 }),
            json!({ "kind": "chartIndicator", "name": "ict_2022_signal", "leftLen": 0, "rightLen": 2, "atrMult": 1.2 }),
            json!({ "kind": "chartIndicator", "name": "ict_2022_signal", "leftLen": 5, "rightLen": 2, "atrMult": 0.05 }),
            json!({ "kind": "chartIndicator", "name": "ict_turtle_soup", "lookback": 4, "maxBars": 3 }),
            json!({ "kind": "chartIndicator", "name": "ict_turtle_soup", "lookback": 20, "maxBars": 11 }),
            json!({ "kind": "chartIndicator", "name": "ict_po3_signal", "accumBars": 1 }),
            json!({ "kind": "chartIndicator", "name": "ict_po3_signal", "accumBars": 51 }),
            json!({ "kind": "chartIndicator", "name": "ict_ote_signal", "leftLen": 5, "rightLen": 2, "fibLow": 0.4, "fibHigh": 0.79 }),
            json!({ "kind": "chartIndicator", "name": "ict_ote_signal", "leftLen": 5, "rightLen": 2, "fibLow": 0.62, "fibHigh": 0.99 }),
            json!({ "kind": "chartIndicator", "name": "ict_ote_signal", "leftLen": 5, "rightLen": 2, "fibLow": 0.79, "fibHigh": 0.62 }),
            json!({ "kind": "chartIndicator", "name": "ict_ote_signal", "leftLen": 5, "rightLen": 2, "fibLow": 0.7, "fibHigh": 0.7 }),
            json!({ "kind": "chartIndicator", "name": "ict_unicorn_signal", "leftLen": 5, "rightLen": 51, "atrMult": 1.2 }),
            json!({ "kind": "chartIndicator", "name": "ict_mmbm_signal", "leftLen": 5, "rightLen": 2, "htfMult": 1 }),
            json!({ "kind": "chartIndicator", "name": "ict_mmsm_signal", "leftLen": 5, "rightLen": 2, "htfMult": 21 }),
            json!({ "kind": "chartIndicator", "name": "ict_po3_signal", "accumBars": 6, "extra": 1 }),
            json!({ "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 0, "rightLen": 2 }),
            json!({ "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 51, "rightLen": 2 }),
            json!({ "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 5, "rightLen": 0 }),
            json!({ "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 5, "rightLen": 51 }),
            json!({ "kind": "chartIndicator", "name": "ict_smt_div", "leftLen": 5, "rightLen": 2, "extra": 1 }),
        ];
        for node in bad_nodes {
            let err = parse_backtester_expression_request(&envelope(node.clone()))
                .expect_err(&format!("Expected out-of-bounds rejection for {node}"));
            assert!(
                err.iter()
                    .any(|issue| issue.path.starts_with("request.rules[0].expression")),
                "Expected expression-level rejection for {node}, got {err:?}"
            );
        }
    }
}
