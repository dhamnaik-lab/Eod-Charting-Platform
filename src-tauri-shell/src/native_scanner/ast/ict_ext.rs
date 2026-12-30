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
    IctPivotKind, ICT_DEFAULT_ATR_PERIOD, ICT_DEFAULT_BODY_ATR_MULT, ICT_DEFAULT_MIN_BODY_RATIO,
    ICT_MAX_ACTIVE_ZONES_PER_SIDE,
};
use super::{EvalBar, Series};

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
        phase1_cases: Vec<Phase1Case>,
    }

    #[derive(Deserialize)]
    struct Phase1Case {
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

    fn verify_phase1_suite(label: &str, bars: &[EvalBar], cases: &[Phase1Case]) {
        assert_eq!(cases.len(), 18, "{label}: expected 18 Phase ICT-1 cases");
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
        verify_phase1_suite("daily", &daily_bars, &fx.daily.phase1_cases);
        verify_phase1_suite("intraday_5m", &intraday_bars, &fx.intraday_5m.phase1_cases);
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
