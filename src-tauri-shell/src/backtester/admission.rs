//! Whether a request may run. A request that may not is refused with every reason, not only
//! with the first, and nothing the window checked is trusted.

use super::contract::{
    BacktestRequestV1, BacktestUniverseV1, CostModelV1, EntryFiltersV1, RefusalV1, SignalSourceV1,
    TradeRulesV1, TradeSideV1, CONTRACT_VERSION,
};
use super::flags::SignalSource;
use super::simulator::{CostModel, SimRules, TradeSide};
use crate::database::intraday_scan::MAX_INTRADAY_SCAN_MINUTES;
use crate::database::intraday_scan_own_signals::OwnRule;
use crate::database::intraday_time::{BarSource, TimeFrame, MINUTES_PER_DAY};
use crate::native_scanner::ast::{
    contains_pattern, contains_smt_divergence, evaluate_expression_with_secondary,
    parse_backtester_expression_request, parse_native_numeric_history_request, ChartIndicatorV1,
    EvalValue, ExprV1, IndicatorNameV1, ValidationIssue, MAX_EXPLICIT_TARGETS,
};
use crate::native_scanner::candlestick_patterns::{candlestick_meta, is_candlestick_pattern_id};
use crate::native_scanner::patterns::NATIVE_PATTERN_IDS;
use crate::native_scanner::scan::ScanTarget;
use crate::scanner_contract::ScannerDirectionV1;
use chrono::NaiveDate;
use serde_json::{json, Value};

/// The most symbols of one run. It is the Scanner's limit.
pub const MAX_TARGETS: usize = MAX_EXPLICIT_TARGETS;

/// Maximum symbols for a chart pattern backtest (derived from the B4 1-symbol and 100-symbol
/// timings to stay under 30 minutes). Candlestick patterns have no such limit.
pub const MAX_CHART_PATTERN_TARGETS: usize = 1_500;

/// True when the signal source is a chart or gap pattern (not a candlestick pattern).
pub fn is_chart_pattern_source(source: &SignalSource) -> bool {
    matches!(source, SignalSource::Pattern { id } if !is_candlestick_pattern_id(id))
}

/// Stands on a run whose formula uses an RSI.
pub const RSI_NOTE: &str = "The formula uses RSI with all its decimals. The chart shows and \
     compares RSI rounded to 2 decimals. Close to a level, a signal can come a bar earlier or \
     later than on the chart, or in only one of the two.";

/// A checked exchange universe. The symbols are enumerated when the run is prepared.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdmittedUniverse {
    pub exchange: String,
    /// Empty means every series.
    pub series_in: Vec<String>,
    pub include_inactive: bool,
}

/// A checked intraday setting (Phase B5).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdmittedIntraday {
    /// Normalized time frame text, e.g. `5m`, `1h`.
    pub time_frame: String,
    /// Minutes after midnight on the market's clock (`0..1440`).
    pub square_off_minute: u32,
}

/// A checked market regime filter (Phase V5).
#[derive(Debug, Clone, PartialEq)]
pub struct AdmittedRegime {
    pub benchmark: ScanTarget,
    pub expression: ExprV1,
}

/// A request that was accepted.
#[derive(Debug, Clone, PartialEq)]
pub struct AdmittedRequest {
    pub run_id: String,
    pub original_request: BacktestRequestV1,
    pub targets: Vec<ScanTarget>,
    pub universe: Option<AdmittedUniverse>,
    pub inactive_without_series_skipped: usize,
    pub from_date: Option<u32>,
    pub to_date: Option<u32>,
    pub entry: SignalSource,
    pub exit: Option<SignalSource>,
    pub short_entry: Option<SignalSource>,
    pub short_exit: Option<SignalSource>,
    pub rules: SimRules,
    pub include_dividends: bool,
    pub min_average_turnover: Option<f64>,
    pub regime: Option<AdmittedRegime>,
    pub secondary_symbol: Option<ScanTarget>,
    pub min_close_price: Option<f64>,
    pub max_close_price: Option<f64>,
    pub intraday: Option<AdmittedIntraday>,
    /// What to know about the numbers of the run.
    pub notes: Vec<String>,
}

/// Collects the reasons.
#[derive(Default)]
struct Refusals(Vec<RefusalV1>);

impl Refusals {
    fn add(&mut self, field: impl Into<String>, code: &str, message: impl Into<String>) {
        self.0.push(RefusalV1 {
            field: field.into(),
            code: code.to_string(),
            message: message.into(),
        });
    }

    /// Takes over what the Scanner's validator says, with the field named as it is here. It
    /// names no field when a part is missing.
    fn add_issues(&mut self, issues: Vec<ValidationIssue>, theirs: &str, ours: &str) {
        for issue in issues {
            if issue.path.starts_with(theirs) {
                let message = issue.message.replace(theirs, ours);
                self.add(issue.path.replacen(theirs, ours, 1), &issue.code, message);
            } else {
                self.add(ours, &issue.code, format!("{ours} is not complete."));
            }
        }
    }
}

/// Reads a request as it was sent and decides on it.
pub fn admit_value(value: Value) -> Result<AdmittedRequest, Vec<RefusalV1>> {
    let version = value.get("version").and_then(Value::as_u64);
    match serde_json::from_value::<BacktestRequestV1>(value) {
        Ok(request) => admit(&request),
        Err(error) => {
            let mut refusals = Refusals::default();
            if version != Some(CONTRACT_VERSION.into()) {
                refuse_version(&mut refusals);
            }
            refusals.add(
                "request",
                "unreadable-request",
                format!("The request cannot be read: {error}."),
            );
            Err(refusals.0)
        }
    }
}

/// Decides on a request: its checked form, or every reason against it.
pub fn admit(request: &BacktestRequestV1) -> Result<AdmittedRequest, Vec<RefusalV1>> {
    let mut refusals = Refusals::default();
    if request.version != CONTRACT_VERSION {
        refuse_version(&mut refusals);
    }
    let (targets, universe) = admit_scope(request, &mut refusals);
    let side = request.rules.side;
    let entry = admit_source_for_side(
        &request.entry,
        "entry",
        side == TradeSideV1::Short && request.short_entry.is_none(),
        &mut refusals,
    );
    let exit = request
        .exit
        .as_ref()
        .map(|source| admit_source(source, "exit", &mut refusals));
    let short_entry = match side {
        TradeSideV1::Long => None,
        TradeSideV1::Short => request
            .short_entry
            .as_ref()
            .and_then(|source| admit_source_for_side(source, "shortEntry", true, &mut refusals)),
        TradeSideV1::Both => match &request.short_entry {
            Some(source) => admit_source_for_side(source, "shortEntry", true, &mut refusals),
            None => {
                refusals.add(
                    "shortEntry",
                    "missing-short-entry",
                    "Enter a short entry rule when running Long & Short.",
                );
                None
            }
        },
    };
    let short_exit = match side {
        TradeSideV1::Long => None,
        TradeSideV1::Short | TradeSideV1::Both => request
            .short_exit
            .as_ref()
            .and_then(|source| admit_source(source, "shortExit", &mut refusals)),
    };
    // Decision F6: daily NSE/BSE cash-equity shorting requires explicit user acknowledgement.
    if side != TradeSideV1::Long && request.time_frame.is_none() {
        let is_india_cash = universe
            .as_ref()
            .is_some_and(|u| u.exchange == "NSE" || u.exchange == "BSE")
            || targets.iter().any(|t| {
                t.exchange.eq_ignore_ascii_case("NSE") || t.exchange.eq_ignore_ascii_case("BSE")
            });
        if is_india_cash && request.rules.allow_daily_cash_short != Some(true) {
            refusals.add(
                "rules.allowDailyCashShort",
                "daily-cash-short-not-allowed",
                "Daily shorting of NSE/BSE cash equities is blocked by default. \
                 Use an intraday timeframe or explicitly acknowledge theoretical/F&O proxy shorting.",
            );
        }
    }
    if let Some(entry_source) = &entry {
        if is_chart_pattern_source(entry_source) && targets.len() > MAX_CHART_PATTERN_TARGETS {
            refusals.add(
                "targets",
                "too-many-chart-pattern-symbols",
                format!(
                    "A chart pattern backtest runs on at most {MAX_CHART_PATTERN_TARGETS} symbols \
                     so that it finishes within 30 minutes (this request has {}). Candlestick \
                     patterns have no such limit.",
                    targets.len()
                ),
            );
        }
    }
    let rules = admit_rules(&request.rules, &mut refusals);
    let (min_average_turnover, regime, min_close_price, max_close_price) =
        admit_filters(&request.run_id, request.filters.as_ref(), &mut refusals);
    let secondary_symbol = request.secondary_symbol.as_ref().and_then(|target| {
        admit_target_field(
            &request.run_id,
            target,
            "secondarySymbol",
            "Choose a valid secondary peer symbol.",
            &mut refusals,
        )
    });
    if let Some(reg) = &regime {
        if contains_smt_divergence(&reg.expression) {
            refusals.add(
                "filters.regime.expression",
                "smt-not-allowed-in-regime",
                "ict_smt_div cannot be used inside a market regime formula.",
            );
        }
    }
    let uses_smt = [
        entry.as_ref(),
        exit.as_ref().and_then(Option::as_ref),
        short_entry.as_ref(),
        short_exit.as_ref(),
    ]
    .into_iter()
    .flatten()
    .any(
        |source| matches!(source, SignalSource::Expression(expr) if contains_smt_divergence(expr)),
    );
    if uses_smt && secondary_symbol.is_none() && request.secondary_symbol.is_none() {
        refusals.add(
            "secondarySymbol",
            "missing-secondary-symbol",
            "Choose a secondary symbol when a strategy formula uses ict_smt_div.",
        );
    }
    let intraday = admit_intraday(
        request,
        entry.as_ref(),
        exit.as_ref().and_then(Option::as_ref),
        &mut refusals,
    );
    admit_dates(request, &mut refusals);
    // A source that is missing here has a reason above, so the request ends as refused.
    match (entry, exit) {
        (Some(entry), exit) if refusals.0.is_empty() => {
            let exit = exit.flatten();
            let mut notes: Vec<String> = [
                Some(&entry),
                exit.as_ref(),
                short_entry.as_ref(),
                short_exit.as_ref(),
            ]
            .into_iter()
            .flatten()
            .any(|source| uses_indicator(source, IndicatorNameV1::Rsi))
            .then(|| RSI_NOTE.to_string())
            .into_iter()
            .collect();
            if side != TradeSideV1::Long {
                notes.push(
                    "Buy-and-hold and same-days baselines measure long-only ownership for comparison."
                        .to_string(),
                );
            }
            Ok(AdmittedRequest {
                run_id: request.run_id.clone(),
                original_request: request.clone(),
                targets,
                universe,
                inactive_without_series_skipped: 0,
                from_date: request.from_date,
                to_date: request.to_date,
                entry,
                exit,
                short_entry,
                short_exit,
                rules,
                include_dividends: request.rules.include_dividends.unwrap_or(false),
                min_average_turnover,
                regime,
                secondary_symbol,
                min_close_price,
                max_close_price,
                intraday,
                notes,
            })
        }
        _ => Err(refusals.0),
    }
}

fn admit_intraday(
    request: &BacktestRequestV1,
    entry: Option<&SignalSource>,
    exit: Option<&SignalSource>,
    refusals: &mut Refusals,
) -> Option<AdmittedIntraday> {
    let Some(raw_tf) = request.time_frame.as_deref() else {
        if request.square_off_minute.is_some() {
            refusals.add(
                "squareOffMinute",
                "square-off-on-daily",
                "Square off time is only for intraday backtests.",
            );
        }
        return None;
    };
    let before = refusals.0.len();
    let parsed_tf = match TimeFrame::parse(raw_tf.trim()) {
        Ok(tf) => {
            let norm = tf.normalized();
            let text = norm.to_text();
            let ok = norm.fixed_seconds().is_some_and(|seconds| {
                norm.source() == BarSource::MinuteBars && seconds <= MAX_INTRADAY_SCAN_MINUTES * 60
            });
            if ok {
                Some(text)
            } else {
                refusals.add(
                    "timeFrame",
                    "invalid-time-frame",
                    format!("An intraday backtest reads bars of 1 minute to 4 hours, not {text}."),
                );
                None
            }
        }
        Err(reason) => {
            refusals.add("timeFrame", "invalid-time-frame", reason);
            None
        }
    };
    let square_off_minute = match request.square_off_minute {
        Some(minute) if minute < u32::from(MINUTES_PER_DAY) => Some(minute),
        Some(_) => {
            refusals.add(
                "squareOffMinute",
                "invalid-square-off",
                "Square off time must lie between 00:00 and 23:59 on the market's clock.",
            );
            None
        }
        None => {
            refusals.add(
                "squareOffMinute",
                "missing-square-off",
                "Enter a square off time on the market's clock for an intraday backtest.",
            );
            None
        }
    };
    if request.universe.is_some() {
        refusals.add(
            "universe",
            "intraday-no-universe",
            "An intraday backtest runs only on chosen symbols, not on a whole exchange.",
        );
    }
    if matches!(entry, Some(SignalSource::Pattern { .. }))
        || matches!(exit, Some(SignalSource::Pattern { .. }))
    {
        refusals.add(
            "entry",
            "intraday-no-patterns",
            "Patterns cannot be used in an intraday backtest.",
        );
    }
    if request.rules.include_dividends == Some(true) {
        refusals.add(
            "rules.includeDividends",
            "intraday-no-dividends",
            "Dividends cannot be included in an intraday backtest.",
        );
    }
    if request
        .filters
        .as_ref()
        .and_then(|f| f.min_average_turnover)
        .is_some()
    {
        refusals.add(
            "filters.minAverageTurnover",
            "intraday-no-turnover-filter",
            "The 20-bar turnover filter is only for daily backtests.",
        );
    }
    if refusals.0.len() == before {
        Some(AdmittedIntraday {
            time_frame: parsed_tf?,
            square_off_minute: square_off_minute?,
        })
    } else {
        None
    }
}

fn refuse_version(refusals: &mut Refusals) {
    refusals.add(
        "version",
        "unsupported-version",
        format!("Only version {CONTRACT_VERSION} of a backtest request can be run."),
    );
}

/// Exactly one of explicit `targets` and `universe` must be given.
fn admit_scope(
    request: &BacktestRequestV1,
    refusals: &mut Refusals,
) -> (Vec<ScanTarget>, Option<AdmittedUniverse>) {
    match (!request.targets.is_empty(), &request.universe) {
        (true, Some(_)) => {
            admit_run_id(&request.run_id, refusals);
            refusals.add(
                "targets",
                "conflicting-targets",
                "Choose either a list of symbols or an exchange, not both.",
            );
            (Vec::new(), None)
        }
        (false, None) => {
            admit_run_id(&request.run_id, refusals);
            refusals.add(
                "targets",
                "missing-targets",
                "Choose at least one symbol or an exchange.",
            );
            (Vec::new(), None)
        }
        (true, None) => (admit_targets(request, refusals), None),
        (false, Some(universe)) => {
            admit_run_id(&request.run_id, refusals);
            (Vec::new(), admit_universe(universe, refusals))
        }
    }
}

fn admit_run_id(run_id: &str, refusals: &mut Refusals) {
    let any_rule = json!({ "kind": "number", "value": 1 });
    let any_symbol = json!([{ "exchange": "NSE", "symbol": "ANY" }]);
    let scan = scan_request(run_id, any_symbol, &any_rule);
    if let Err(issues) = parse_native_numeric_history_request(&scan) {
        let run_id_issues: Vec<_> = issues
            .into_iter()
            .filter(|issue| issue.path == "request.requestedRunId")
            .collect();
        refusals.add_issues(run_id_issues, "request.requestedRunId", "runId");
    }
}

fn admit_universe(
    universe: &BacktestUniverseV1,
    refusals: &mut Refusals,
) -> Option<AdmittedUniverse> {
    let exchange = universe
        .exchange
        .trim()
        .to_ascii_uppercase()
        .replace('-', "_");
    let valid_exchange = !exchange.is_empty()
        && exchange.len() <= 16
        && !exchange.eq_ignore_ascii_case("ALL")
        && exchange
            .bytes()
            .next()
            .is_some_and(|byte| byte.is_ascii_alphanumeric())
        && exchange
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_');
    let before = refusals.0.len();
    if !valid_exchange {
        refusals.add(
            "universe.exchange",
            "invalid-exchange",
            format!(
                "Unsupported exchange identifier: \"{}\".",
                universe.exchange
            ),
        );
    }
    let mut series_in = Vec::new();
    let mut seen = std::collections::BTreeSet::new();
    if let Some(series_list) = &universe.series_in {
        for (index, item) in series_list.iter().enumerate() {
            let normalized = item.trim().to_ascii_uppercase();
            let valid_series = !normalized.is_empty()
                && normalized.len() <= 16
                && normalized
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || byte == b'_' || byte == b'-');
            if !valid_series {
                refusals.add(
                    format!("universe.seriesIn[{index}]"),
                    "invalid-series",
                    format!("Unsupported series identifier: \"{item}\"."),
                );
            } else if seen.insert(normalized.clone()) {
                series_in.push(normalized);
            }
        }
    }
    (refusals.0.len() == before).then_some(AdmittedUniverse {
        exchange,
        series_in,
        include_inactive: universe.include_inactive.unwrap_or(false),
    })
}

fn admit_target_field(
    run_id: &str,
    target: &super::contract::TargetV1,
    field: &str,
    fallback_message: &str,
    refusals: &mut Refusals,
) -> Option<ScanTarget> {
    let any_rule = json!({ "kind": "number", "value": 1 });
    let scan = scan_request(run_id, json!([target]), &any_rule);
    match parse_native_numeric_history_request(&scan) {
        Ok(mut parsed) => {
            let (exchange, symbol) = parsed.universe.targets.remove(0);
            Some(ScanTarget { exchange, symbol })
        }
        Err(issues) => {
            let target_issues: Vec<_> = issues
                .into_iter()
                .filter(|issue| issue.path.starts_with("request.universe.targets"))
                .collect();
            if target_issues.is_empty() {
                refusals.add(field, "invalid-target", fallback_message);
            } else {
                for issue in target_issues {
                    let mapped_field = if issue.path.starts_with("request.universe.targets[0]") {
                        issue.path.replacen("request.universe.targets[0]", field, 1)
                    } else {
                        issue.path.replacen("request.universe.targets", field, 1)
                    };
                    refusals.add(
                        mapped_field,
                        &issue.code,
                        issue.message.replace("request.universe.targets[0]", field),
                    );
                }
            }
            None
        }
    }
}

fn admit_filters(
    run_id: &str,
    filters: Option<&EntryFiltersV1>,
    refusals: &mut Refusals,
) -> (
    Option<f64>,
    Option<AdmittedRegime>,
    Option<f64>,
    Option<f64>,
) {
    let Some(filters) = filters else {
        return (None, None, None, None);
    };
    let min_turnover = filters.min_average_turnover.and_then(|value| {
        if value.is_finite() && value > 0.0 {
            Some(value)
        } else {
            refusals.add(
                "filters.minAverageTurnover",
                "out-of-range",
                "The minimum average turnover must be above 0.",
            );
            None
        }
    });
    let min_close = filters.min_close_price.and_then(|value| {
        if value.is_finite() && value > 0.0 {
            Some(value)
        } else {
            refusals.add(
                "filters.minClosePrice",
                "out-of-range",
                "The minimum close price must be above 0.",
            );
            None
        }
    });
    let max_close = filters.max_close_price.and_then(|value| {
        if value.is_finite() && value > 0.0 {
            Some(value)
        } else {
            refusals.add(
                "filters.maxClosePrice",
                "out-of-range",
                "The maximum close price must be above 0.",
            );
            None
        }
    });
    if let (Some(min_p), Some(max_p)) = (min_close, max_close) {
        if max_p < min_p {
            refusals.add(
                "filters.maxClosePrice",
                "out-of-range",
                "The maximum close price must be at least the minimum close price.",
            );
        }
    }
    let regime = filters.regime.as_ref().and_then(|regime| {
        let benchmark = admit_target_field(
            run_id,
            &regime.benchmark,
            "filters.regime.benchmark",
            "Choose a valid benchmark symbol for the market regime filter.",
            refusals,
        );
        let expression =
            admit_expression(&regime.expression, "filters.regime.expression", refusals);
        match (benchmark, expression) {
            (Some(benchmark), Some(expression)) => Some(AdmittedRegime {
                benchmark,
                expression,
            }),
            _ => None,
        }
    });
    (min_turnover, regime, min_close, max_close)
}

/// The Scanner's validator checks the run's id and the symbols, so a name that is admitted
/// here is one its reader takes. This is the one of its validators that also takes a BSE
/// symbol ending in `#`.
fn admit_targets(request: &BacktestRequestV1, refusals: &mut Refusals) -> Vec<ScanTarget> {
    let any_rule = json!({ "kind": "number", "value": 1 });
    let scan = scan_request(&request.run_id, json!(request.targets), &any_rule);
    match parse_native_numeric_history_request(&scan) {
        Ok(scan) => scan
            .universe
            .targets
            .into_iter()
            .map(|(exchange, symbol)| ScanTarget { exchange, symbol })
            .collect(),
        Err(issues) => {
            let (run_id, targets) = issues
                .into_iter()
                .partition(|issue| issue.path == "request.requestedRunId");
            refusals.add_issues(run_id, "request.requestedRunId", "runId");
            refusals.add_issues(targets, "request.universe.targets", "targets");
            Vec::new()
        }
    }
}

/// A request to scan these symbols with one rule, as the Scanner's validators read it.
fn scan_request(run_id: &str, targets: Value, expression: &Value) -> Value {
    json!({
        "schemaVersion": 1,
        "requestedRunId": run_id,
        "universe": { "source": "explicitTargets", "targets": targets },
        "evaluation": { "evaluateHistory": false, "priceBasis": "raw" },
        "rules": [{ "id": "backtest", "expression": expression }],
    })
}

fn admit_source(
    source: &SignalSourceV1,
    field: &str,
    refusals: &mut Refusals,
) -> Option<SignalSource> {
    admit_source_for_side(source, field, false, refusals)
}

fn admit_source_for_side(
    source: &SignalSourceV1,
    field: &str,
    allow_bearish_pattern: bool,
    refusals: &mut Refusals,
) -> Option<SignalSource> {
    match source {
        SignalSourceV1::SignalRule { rule } => {
            let checked = serde_json::from_value::<OwnRule>(rule.clone())
                .map_err(|error| {
                    format!(
                        "The signal rule compares something a backtest cannot calculate: {error}."
                    )
                })
                .and_then(|rule| rule.check().map(|()| rule));
            match checked {
                Ok(rule) => Some(SignalSource::Rule(rule)),
                Err(reason) => {
                    refusals.add(format!("{field}.rule"), "unsupported-signal-rule", reason);
                    None
                }
            }
        }
        SignalSourceV1::Expression { expression } => {
            admit_expression(expression, &format!("{field}.expression"), refusals)
                .map(SignalSource::Expression)
        }
        SignalSourceV1::Pattern { id } => {
            if field == "exit" || field == "shortExit" {
                refusals.add(
                    format!("{field}.id"),
                    "pattern-not-supported",
                    "A pattern can be used only as an entry, not as an exit.",
                );
                return None;
            }
            if !NATIVE_PATTERN_IDS.contains(&id.as_str()) {
                refusals.add(
                    format!("{field}.id"),
                    "unknown-pattern",
                    format!("Unknown pattern \"{id}\"."),
                );
                return None;
            }
            if let Some(meta) = candlestick_meta(id) {
                let allowed = if allow_bearish_pattern {
                    meta.direction == ScannerDirectionV1::Bearish
                } else {
                    meta.direction == ScannerDirectionV1::Bullish
                };
                if !allowed {
                    let kind = match meta.direction {
                        ScannerDirectionV1::Bearish => "bearish",
                        ScannerDirectionV1::Neutral => "neutral",
                        ScannerDirectionV1::Bullish => "bullish",
                    };
                    let want = if allow_bearish_pattern {
                        "bearish"
                    } else {
                        "bullish"
                    };
                    refusals.add(
                        format!("{field}.id"),
                        if allow_bearish_pattern {
                            "non-bearish-pattern"
                        } else {
                            "non-bullish-pattern"
                        },
                        format!(
                            "The candlestick pattern \"{}\" is {kind}. Only {want} patterns can \
                             be used for this entry.",
                            meta.name
                        ),
                    );
                    return None;
                }
            }
            Some(SignalSource::Pattern { id: id.clone() })
        }
    }
}

fn admit_expression(value: &Value, field: &str, refusals: &mut Refusals) -> Option<ExprV1> {
    let any_symbol = json!([{ "exchange": "NSE", "symbol": "ANY" }]);
    let scan = scan_request("backtest", any_symbol, value);
    let expression = match parse_backtester_expression_request(&scan) {
        Ok(mut scan) => scan.rules.remove(0).expression,
        Err(issues) => {
            refusals.add_issues(issues, "request.rules[0].expression", field);
            return None;
        }
    };
    let before = refusals.0.len();
    if names_indicator(&expression, IndicatorNameV1::Atr) {
        refusals.add(
            field,
            "atr-not-supported",
            "A strategy cannot use ATR yet: the engine's ATR is a plain average, and it is not \
             proven to be the number the chart shows.",
        );
    }
    if contains_pattern(&expression) {
        refusals.add(
            field,
            "pattern-not-supported",
            "A strategy cannot use a pattern yet.",
        );
        return None;
    }
    // Without bars the evaluator still says which kind of value the formula gives.
    let probe_secondary = contains_smt_divergence(&expression).then_some(&[][..]);
    match evaluate_expression_with_secondary(&expression, &[], probe_secondary) {
        Ok(EvalValue::Boolean(_)) => {}
        Ok(EvalValue::Numeric(_)) => refusals.add(
            field,
            "not-a-condition",
            "The formula gives a number. A strategy needs one that gives a yes or a no.",
        ),
        Err(reason) => refusals.add(field, "cannot-be-calculated", reason),
    }
    (refusals.0.len() == before).then_some(expression)
}

fn admit_rules(rules: &TradeRulesV1, refusals: &mut Refusals) -> SimRules {
    // 100% below the entry is a price of nothing, so such a stop would never be reached.
    if rules
        .stop_loss_pct
        .is_some_and(|stop| !(stop > 0.0 && stop < 100.0))
    {
        refusals.add(
            "rules.stopLossPct",
            "out-of-range",
            "The stop must be above 0% and below 100%.",
        );
    }
    let above_zero = |value: f64| value.is_finite() && value > 0.0;
    if rules.target_pct.is_some_and(|target| !above_zero(target)) {
        refusals.add(
            "rules.targetPct",
            "out-of-range",
            "The target must be above 0%.",
        );
    }
    if rules.max_holding_bars == Some(0) {
        refusals.add(
            "rules.maxHoldingBars",
            "out-of-range",
            "The maximum number of bars must be 1 or more.",
        );
    }
    if !(0.0..100.0).contains(&rules.cost_pct_per_side) {
        refusals.add(
            "rules.costPctPerSide",
            "out-of-range",
            "The cost must be 0% or more, and below 100%.",
        );
    }
    if !above_zero(rules.trade_amount) {
        refusals.add(
            "rules.tradeAmount",
            "out-of-range",
            "The amount for each trade must be above 0.",
        );
    }
    if rules
        .trailing_stop_pct
        .is_some_and(|stop| !(stop.is_finite() && stop > 0.0 && stop < 100.0))
    {
        refusals.add(
            "rules.trailingStopPct",
            "out-of-range",
            "The trailing stop must be above 0% and below 100%.",
        );
    }
    if rules
        .atr_period
        .is_some_and(|period| period == 0 || period > 200)
    {
        refusals.add(
            "rules.atrPeriod",
            "out-of-range",
            "The ATR period must be between 1 and 200.",
        );
    }
    for (field, label, value) in [
        (
            "rules.atrStopMult",
            "ATR stop multiplier",
            rules.atr_stop_mult,
        ),
        (
            "rules.atrTargetMult",
            "ATR target multiplier",
            rules.atr_target_mult,
        ),
        (
            "rules.atrTrailingMult",
            "ATR trailing multiplier",
            rules.atr_trailing_mult,
        ),
    ] {
        if value.is_some_and(|mult| !above_zero(mult)) {
            refusals.add(
                field,
                "out-of-range",
                format!("The {label} must be above 0."),
            );
        }
    }
    if rules
        .breakeven_trigger_pct
        .is_some_and(|trigger| !above_zero(trigger))
    {
        refusals.add(
            "rules.breakevenTriggerPct",
            "out-of-range",
            "The breakeven trigger must be above 0%.",
        );
    }
    if let Some(offset) = rules.breakeven_offset_pct {
        if !(offset.is_finite() && offset > -100.0 && offset < 100.0) {
            refusals.add(
                "rules.breakevenOffsetPct",
                "out-of-range",
                "The breakeven offset must be between -100% and 100%.",
            );
        } else if let Some(trigger) = rules.breakeven_trigger_pct.filter(|t| above_zero(*t)) {
            if offset >= trigger {
                refusals.add(
                    "rules.breakevenOffsetPct",
                    "out-of-range",
                    "The breakeven offset must be below the breakeven trigger.",
                );
            }
        }
    }
    let has_atr_mult = rules.atr_stop_mult.is_some()
        || rules.atr_target_mult.is_some()
        || rules.atr_trailing_mult.is_some();
    let atr_period = if has_atr_mult {
        Some(rules.atr_period.unwrap_or(14))
    } else {
        rules.atr_period
    };
    let non_negative = |value: f64| value.is_finite() && value >= 0.0;
    let valid_pct = |value: f64| value.is_finite() && value >= 0.0 && value < 100.0;
    let valid_slip = |value: f64| value.is_finite() && value >= 0.0 && value < 50.0;
    if rules
        .slippage_pct_per_side
        .is_some_and(|slip| !valid_slip(slip))
    {
        refusals.add(
            "rules.slippagePctPerSide",
            "out-of-range",
            "Slippage must be 0% or more, and below 50%.",
        );
    }
    let cost_model = rules.cost_model.map(|model| match model {
        CostModelV1::Flat { cost_pct_per_side } => {
            if !valid_pct(cost_pct_per_side) {
                refusals.add(
                    "rules.costModel.costPctPerSide",
                    "out-of-range",
                    "The cost must be 0% or more, and below 100%.",
                );
            }
            CostModel::Flat { cost_pct_per_side }
        }
        CostModelV1::Itemized {
            brokerage_pct,
            brokerage_flat_per_order,
            brokerage_cap_per_order,
            stt_buy_pct,
            stt_sell_pct,
            exchange_txn_pct,
            sebi_pct,
            stamp_buy_pct,
            gst_pct,
            dp_charge_per_sell,
            slippage_pct_per_side,
        } => {
            for (field, label, val) in [
                ("rules.costModel.brokeragePct", "Brokerage %", brokerage_pct),
                ("rules.costModel.sttBuyPct", "Buy STT %", stt_buy_pct),
                ("rules.costModel.sttSellPct", "Sell STT %", stt_sell_pct),
                (
                    "rules.costModel.exchangeTxnPct",
                    "Exchange txn %",
                    exchange_txn_pct,
                ),
                ("rules.costModel.sebiPct", "SEBI %", sebi_pct),
                ("rules.costModel.stampBuyPct", "Stamp duty %", stamp_buy_pct),
                ("rules.costModel.gstPct", "GST %", gst_pct),
            ] {
                if !valid_pct(val) {
                    refusals.add(
                        field,
                        "out-of-range",
                        format!("{label} must be 0% or more, and below 100%."),
                    );
                }
            }
            for (field, label, val) in [
                (
                    "rules.costModel.brokerageFlatPerOrder",
                    "Flat brokerage per order",
                    brokerage_flat_per_order,
                ),
                (
                    "rules.costModel.dpChargePerSell",
                    "DP charge per sell",
                    dp_charge_per_sell,
                ),
            ] {
                if !non_negative(val) {
                    refusals.add(field, "out-of-range", format!("{label} must be 0 or more."));
                }
            }
            if brokerage_cap_per_order.is_some_and(|cap| !non_negative(cap)) {
                refusals.add(
                    "rules.costModel.brokerageCapPerOrder",
                    "out-of-range",
                    "Brokerage cap per order must be 0 or more.",
                );
            }
            if !valid_slip(slippage_pct_per_side) {
                refusals.add(
                    "rules.costModel.slippagePctPerSide",
                    "out-of-range",
                    "Slippage must be 0% or more, and below 50%.",
                );
            }
            CostModel::Itemized {
                brokerage_pct,
                brokerage_flat_per_order,
                brokerage_cap_per_order,
                stt_buy_pct,
                stt_sell_pct,
                exchange_txn_pct,
                sebi_pct,
                stamp_buy_pct,
                gst_pct,
                dp_charge_per_sell,
                slippage_pct_per_side,
            }
        }
    });
    SimRules {
        stop_loss_pct: rules.stop_loss_pct,
        target_pct: rules.target_pct,
        max_holding_bars: rules.max_holding_bars,
        cost_pct_per_side: rules.cost_pct_per_side,
        trade_amount: rules.trade_amount,
        trailing_stop_pct: rules.trailing_stop_pct,
        atr_period,
        atr_stop_mult: rules.atr_stop_mult,
        atr_target_mult: rules.atr_target_mult,
        atr_trailing_mult: rules.atr_trailing_mult,
        breakeven_trigger_pct: rules.breakeven_trigger_pct,
        breakeven_offset_pct: rules.breakeven_offset_pct,
        cost_model,
        slippage_pct_per_side: rules.slippage_pct_per_side,
        side: match rules.side {
            TradeSideV1::Long => TradeSide::Long,
            TradeSideV1::Short => TradeSide::Short,
            TradeSideV1::Both => TradeSide::Both,
        },
    }
}

fn admit_dates(request: &BacktestRequestV1, refusals: &mut Refusals) {
    for (field, date) in [("fromDate", request.from_date), ("toDate", request.to_date)] {
        if date.is_some_and(|date| calendar_date(date).is_none()) {
            refusals.add(field, "not-a-date", "This is not a date of the calendar.");
        }
    }
    if let (Some(from), Some(to)) = (request.from_date, request.to_date) {
        if from > to {
            refusals.add(
                "fromDate",
                "start-after-end",
                "The start date is after the end date.",
            );
        }
    }
}

/// The date of a `YYYYMMDD` number between 1900 and 2100.
pub(super) fn calendar_date(date: u32) -> Option<NaiveDate> {
    let year = i32::try_from(date / 10_000).ok()?;
    (1900..=2100)
        .contains(&year)
        .then(|| NaiveDate::from_ymd_opt(year, date / 100 % 100, date % 100))
        .flatten()
}

fn uses_indicator(source: &SignalSource, name: IndicatorNameV1) -> bool {
    matches!(source, SignalSource::Expression(expression) if names_indicator(expression, name))
}

fn names_indicator(expression: &ExprV1, wanted: IndicatorNameV1) -> bool {
    match expression {
        ExprV1::Indicator { name, input, .. } => {
            *name == wanted
                || input
                    .as_deref()
                    .is_some_and(|input| names_indicator(input, wanted))
        }
        ExprV1::Binary { left, right, .. } | ExprV1::Cross { left, right, .. } => {
            names_indicator(left, wanted) || names_indicator(right, wanted)
        }
        ExprV1::Unary { input, .. }
        | ExprV1::Rolling { input, .. }
        | ExprV1::Shift { input, .. } => names_indicator(input, wanted),
        ExprV1::Extrema { args, .. } => args.iter().any(|arg| names_indicator(arg, wanted)),
        ExprV1::ChartIndicator { indicator } => match indicator {
            ChartIndicatorV1::Macd { input, .. }
            | ChartIndicatorV1::Bollinger { input, .. }
            | ChartIndicatorV1::Roc { input, .. } => names_indicator(input, wanted),
            _ => false,
        },
        ExprV1::Number { .. } | ExprV1::Field { .. } | ExprV1::Pattern { .. } => false,
    }
}
