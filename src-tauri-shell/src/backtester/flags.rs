//! Bars to an entry value and an exit value for each bar: yes, no, or not known yet.
//!
//! An entry is an event, the bar on which a condition becomes true. An exit is a state, true
//! on every bar on which the condition holds. A signal rule is a crossing, so for both it is
//! the bar of its hit. A value never depends on a later bar.

use crate::database::intraday_scan_own_signals::OwnRule;
use crate::native_scanner::ast::{evaluate_expression, EvalBar, EvalValue, ExprV1};
use crate::native_scanner::reader::NativeBar;

/// A source of signals that was admitted.
#[derive(Debug, Clone, PartialEq)]
pub enum SignalSource {
    Rule(OwnRule),
    Expression(ExprV1),
}

pub type Values = Vec<Option<bool>>;

#[derive(Debug, Clone, PartialEq)]
pub struct Flags {
    pub entry: Values,
    pub exit: Values,
}

/// The flags of a strategy. Without an exit source no bar has a yes for the exit.
pub fn flags_for(
    entry: &SignalSource,
    exit: Option<&SignalSource>,
    bars: &[NativeBar],
) -> Result<Flags, String> {
    let entry = match entry {
        SignalSource::Rule(rule) => bars_of_hits(rule, bars),
        SignalSource::Expression(expression) => becomes_true(&states(expression, bars)?),
    };
    let exit = match exit {
        Some(SignalSource::Rule(rule)) => bars_of_hits(rule, bars),
        Some(SignalSource::Expression(expression)) => states(expression, bars)?,
        None => vec![Some(false); bars.len()],
    };
    Ok(Flags { entry, exit })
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

fn states(expression: &ExprV1, bars: &[NativeBar]) -> Result<Values, String> {
    let bars: Vec<EvalBar> = bars.iter().map(eval_bar).collect();
    match evaluate_expression(expression, &bars)? {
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

fn eval_bar(bar: &NativeBar) -> EvalBar {
    EvalBar {
        date: bar.date,
        open: bar.open,
        high: bar.high,
        low: bar.low,
        close: bar.close,
        volume: bar.volume,
    }
}
