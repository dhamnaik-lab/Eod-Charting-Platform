//! Bars to an entry value and an exit value for each bar: yes, no, or not known yet.
//!
//! An entry is an event, the bar on which a condition becomes true. An exit is a state, true
//! on every bar on which the condition holds. A signal rule is a crossing, so for both it is
//! the bar of its hit. A pattern entry fires on the first bar of a run of bullish matches,
//! never on the pattern's start or end dates. A value never depends on a later bar.

use crate::database::intraday_scan_own_signals::OwnRule;
use crate::native_scanner::ast::{
    evaluate_expression_with_secondary, wilder_atr, EvalBar, EvalValue, ExprV1, RuleV1,
};
use crate::native_scanner::candlestick_patterns::{
    candlestick_meta, detect_at, is_candlestick_pattern_id, CandleProps,
};
use crate::native_scanner::patterns::{
    evaluate_pattern_rule, minimum_bars_for_pattern_rule, PatternEvaluation,
    PATTERN_HISTORY_ENDPOINT_START, PATTERN_MAX_WINDOW_BARS,
};
use crate::native_scanner::reader::NativeBar;
use crate::scanner_contract::ScannerDirectionV1;
use std::sync::atomic::{AtomicBool, Ordering};

/// A source of signals that was admitted.
#[derive(Debug, Clone, PartialEq)]
pub enum SignalSource {
    Rule(OwnRule),
    Expression(ExprV1),
    Pattern { id: String },
}

/// Context needed to evaluate pattern sources and check cancellation on each bar.
#[derive(Debug, Clone, Copy)]
pub struct FlagContext<'a> {
    pub exchange: &'a str,
    pub symbol: &'a str,
    pub first_entry_index: usize,
    pub cancel: &'a AtomicBool,
}

pub type Values = Vec<Option<bool>>;

#[derive(Debug, Clone, PartialEq)]
pub struct Flags {
    pub entry: Values,
    pub exit: Values,
}

/// The flags of a strategy. Without an exit source no bar has a yes for the exit.
/// Returns `Ok(None)` when the run is cancelled while evaluating pattern flags.
pub fn flags_for(
    entry: &SignalSource,
    exit: Option<&SignalSource>,
    bars: &[NativeBar],
    context: &FlagContext<'_>,
) -> Result<Option<Flags>, String> {
    flags_for_with_secondary(entry, exit, bars, None, context)
}

/// Evaluates strategy entry/exit flags with an optional strictly-aligned secondary peer series
/// (`None` entries represent missing peer bars, zero forward-fill).
pub(crate) fn flags_for_with_secondary(
    entry: &SignalSource,
    exit: Option<&SignalSource>,
    bars: &[NativeBar],
    secondary: Option<&[Option<EvalBar>]>,
    context: &FlagContext<'_>,
) -> Result<Option<Flags>, String> {
    let entry = match entry {
        SignalSource::Rule(rule) => bars_of_hits(rule, bars),
        SignalSource::Expression(expression) => {
            becomes_true(&states_with_secondary(expression, bars, secondary)?)
        }
        SignalSource::Pattern { id } => {
            let Some(pattern_states) = pattern_states(id, bars, context)? else {
                return Ok(None);
            };
            becomes_true(&pattern_states)
        }
    };
    let exit = match exit {
        Some(SignalSource::Rule(rule)) => bars_of_hits(rule, bars),
        Some(SignalSource::Expression(expression)) => {
            states_with_secondary(expression, bars, secondary)?
        }
        Some(SignalSource::Pattern { .. }) => {
            return Err("A pattern can be used only as an entry, not as an exit.".to_string());
        }
        None => vec![Some(false); bars.len()],
    };
    Ok(Some(Flags { entry, exit }))
}

fn pattern_states(
    pattern_id: &str,
    bars: &[NativeBar],
    context: &FlagContext<'_>,
) -> Result<Option<Values>, String> {
    let rule = RuleV1 {
        id: pattern_id.to_string(),
        expression: ExprV1::Pattern {
            id: pattern_id.to_string(),
        },
    };
    let required = minimum_bars_for_pattern_rule(&rule)
        .ok_or_else(|| format!("Unknown native pattern \"{pattern_id}\"."))?;
    let first_valid = PATTERN_HISTORY_ENDPOINT_START.max(required);
    let mut values: Values = vec![None; bars.len()];
    if bars.len() < first_valid {
        return Ok(Some(values));
    }

    // Evaluate from one bar before `first_entry_index` so a run that started earlier is not
    // mistaken for a new entry on `first_entry_index`.
    let eval_start = context.first_entry_index.saturating_sub(1);
    let start_index = eval_start.max(first_valid - 1);

    if is_candlestick_pattern_id(pattern_id) {
        let meta = candlestick_meta(pattern_id)
            .ok_or_else(|| format!("Unknown candlestick pattern \"{pattern_id}\"."))?;
        if meta.direction != ScannerDirectionV1::Bullish {
            return Err(format!(
                "The candlestick pattern \"{}\" is not bullish and cannot be used as an entry.",
                meta.name
            ));
        }
        if context.cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let props = CandleProps::compute(bars);
        for index in start_index..bars.len() {
            if context.cancel.load(Ordering::SeqCst) {
                return Ok(None);
            }
            let matched = detect_at(pattern_id, &props, bars, index)
                .ok_or_else(|| format!("Unknown candlestick pattern \"{pattern_id}\"."))?;
            values[index] = Some(matched);
        }
        return Ok(Some(values));
    }

    for index in start_index..bars.len() {
        if context.cancel.load(Ordering::SeqCst) {
            return Ok(None);
        }
        let from = (index + 1).saturating_sub(PATTERN_MAX_WINDOW_BARS);
        match evaluate_pattern_rule(
            &rule,
            context.exchange,
            context.symbol,
            &bars[from..=index],
            "",
        ) {
            PatternEvaluation::Evaluated(Some(result)) => {
                values[index] = Some(result.direction == Some(ScannerDirectionV1::Bullish));
            }
            PatternEvaluation::Evaluated(None) => {
                values[index] = Some(false);
            }
            PatternEvaluation::Unsupported => {
                return Err(format!("Unsupported native pattern \"{pattern_id}\"."));
            }
        }
    }
    Ok(Some(values))
}

fn bars_of_hits(rule: &OwnRule, bars: &[NativeBar]) -> Values {
    let known_from = rule.bars_before();
    let mut values: Values = (0..bars.len())
        .map(|bar| (bar >= known_from).then_some(false))
        .collect();
    // The price scale only changes the level of a hit, which is not used here.
    for hit in rule.hits(bars, 0..bars.len(), 1.0) {
        values[hit.bar] = Some(true);
    }
    values
}

fn states_with_secondary(
    expression: &ExprV1,
    bars: &[NativeBar],
    secondary: Option<&[Option<EvalBar>]>,
) -> Result<Values, String> {
    let bars: Vec<EvalBar> = bars.iter().map(eval_bar).collect();
    match evaluate_expression_with_secondary(expression, &bars, secondary)? {
        EvalValue::Boolean(values) => Ok(values),
        EvalValue::Numeric(_) => Err("The formula gives a number, not a yes or a no.".to_string()),
    }
}

/// True on this bar and not true on the bar before. Not known counts as not true.
fn becomes_true(states: &[Option<bool>]) -> Values {
    let mut before = None;
    states
        .iter()
        .map(|&state| {
            let event = state.map(|state| state && before != Some(true));
            before = state;
            event
        })
        .collect()
}

/// Wilder ATR values aligned to `bars`, reusing the exact Backtester/chart formula.
pub fn wilder_atr_for_bars(bars: &[NativeBar], period: usize) -> Vec<Option<f64>> {
    let eval: Vec<EvalBar> = bars.iter().map(eval_bar).collect();
    wilder_atr(&eval, period)
}

pub(crate) fn eval_bar(bar: &NativeBar) -> EvalBar {
    EvalBar {
        date: bar.date,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
    }
}
