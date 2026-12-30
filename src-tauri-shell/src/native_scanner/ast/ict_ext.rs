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
    if n == 0 {
        return MarketStructureResult {
            ms_bias,
            bos,
            choch,
            mss,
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
    }

    MarketStructureResult {
        ms_bias,
        bos,
        choch,
        mss,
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
        };
    }

    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let mut active_fvgs: Vec<IctZone> = Vec::new();
    let mut unbroken_fvgs: Vec<IctZone> = Vec::new();
    let mut active_ifvgs: Vec<IctZone> = Vec::new();
    let mut active_bprs: Vec<IctZone> = Vec::new();
    let age_limit = max_age_bars.max(1);

    for i in 0..n {
        let bar = bars[i];

        fvg_retest[i] = detect_zone_retest(&active_fvgs, bar);
        bpr_retest[i] = detect_zone_retest(&active_bprs, bar);

        let _ = update_zones(
            &mut active_fvgs,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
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
                    let _ = push_active_zone(&mut active_fvgs, nf, ICT_MAX_ACTIVE_ZONES_PER_SIDE);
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

    ImbalanceSuiteResult {
        fvg_dir,
        fvg_retest,
        fvg_ce,
        ifvg_dir,
        bpr_dir,
        bpr_retest,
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
        };
    }

    let ms = compute_market_structure(bars, left_len, right_len, atr_mult);
    let atr = compute_wilder_atr(bars, ICT_DEFAULT_ATR_PERIOD);
    let disp = displacement_directions(bars, &atr, atr_mult, ICT_DEFAULT_MIN_BODY_RATIO);
    let liq = compute_liquidity(bars, left_len, right_len, 0.25, atr_mult);

    let mut active_obs: Vec<IctZone> = Vec::new();
    let mut unbroken_obs: Vec<IctZone> = Vec::new();
    let mut active_breakers: Vec<IctZone> = Vec::new();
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
        let _ = update_zones(
            &mut active_breakers,
            bar,
            i,
            mitigation_mode,
            ICT_MAX_ACTIVE_ZONES_PER_SIDE,
        );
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
                        let _ = push_active_zone(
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
                        );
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

    BlockSuiteResult {
        ob_retest,
        breaker_retest,
        mitigation_retest,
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

#[cfg(test)]
mod tests {
    use super::super::{
        evaluate_expression, parse_backtester_expression_request, parse_native_scan_request_v1,
        EvalBar, ExprV1,
    };
    use serde::Deserialize;
    use serde_json::{json, Value};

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
