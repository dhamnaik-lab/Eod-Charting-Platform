//! Read-only dividend evaluation (CA-04), version `CA_DIVIDEND_ELIGIBILITY_V1`.
//!
//! These rules describe what a dividend notice is and which conditions it
//! meets. They approve nothing and enable nothing: both exchange routes defined
//! here are disabled (`NEW_ROUTES_ENABLED` is `false`). BSE dividends stay
//! deferred under B1; NSE dividends are decided by the backend approval rules
//! (Dividend R1), not here. `would_meet_route_conditions`
//! is a measurement for the owner's policy review, never an eligibility grant.
//!
//! NSE and BSE have separate rule functions so each can be reviewed, tested
//! and later enabled on its own.
use serde::{Deserialize, Serialize};

use crate::corporate_action_parsing::{
    contains_inclusive_dividend_total, looks_like_unit_distribution, normalize_text,
};
use crate::event_date_identity::sha256_hex;

pub const RULES_VERSION: &str = "CA_DIVIDEND_ELIGIBILITY_V1";
pub const NSE_ROUTE: &str = "NSE_SIMPLE_CASH_V1";
pub const BSE_ROUTE: &str = "BSE_SIMPLE_CASH_V1";
/// Both routes are measurement only until the owner changes the B1 policy.
pub const NEW_ROUTES_ENABLED: bool = false;
pub const POLICY_KEY: &str = "B1_DIVIDEND_DEFERRAL";
pub const POLICY_REASON: &str =
    "Dividend approval is deferred under the B1 policy. This evaluation is for review only.";
pub const NSE_POLICY_REASON: &str =
    "The dividend approval rules decide NSE dividends. This stricter check is for review only.";
/// Two notices state the same amount when they agree to a hundredth of a paisa.
const AMOUNT_TOLERANCE: f64 = 0.00005;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Exchange {
    Nse,
    Bse,
}

/// What kind of distribution the notice describes.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DividendClass {
    Ordinary,
    Interim,
    Final,
    Special,
    /// Several components that each state their own amount.
    Combined,
    /// A total said to include another component.
    InclusiveTotal,
    Percentage,
    PerUnit,
    NonEquity,
    Unparsed,
}

/// One label per notice, the same in every view.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Label {
    /// Meets every measured condition of its exchange route.
    OrdinaryCandidate,
    /// A saved adjustment already represents this dividend.
    PreviouslyRepresented,
    /// A later copy of a notice that is already counted.
    RepeatedNotice,
    /// Two notices of the same payment state different amounts.
    ConflictingAmounts,
    /// A class the simple cash routes do not handle.
    Unsupported,
    /// A required piece of evidence is missing or not current.
    NeedsEvidence,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Component {
    pub kind: DividendClass,
    pub amount: Option<f64>,
    pub percentage: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub code: String,
    pub passed: bool,
    pub detail: String,
}

/// Face value in force on the ex-date, from an official dated record.
#[derive(Clone, Debug, PartialEq)]
pub struct FaceValueEvidence {
    pub value: f64,
    pub official: bool,
    /// A face-value change (split or consolidation) takes effect within the
    /// review window around the ex-date, so the value on the date is uncertain.
    pub change_near_ex_date: bool,
}

/// Another dividend notice for the same security and ex-date.
#[derive(Clone, Debug, PartialEq)]
pub struct Peer {
    pub import_id: i64,
    pub purpose_raw: String,
    pub cash_amount: Option<f64>,
    pub approved: bool,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Input {
    pub exchange: Exchange,
    pub import_id: i64,
    pub purpose_raw: String,
    pub parse_status: String,
    pub parsed_cash_amount: Option<f64>,
    pub ex_date: Option<String>,
    pub record_date: Option<String>,
    /// `None` when the security class is not known from official identity.
    pub ordinary_equity: Option<bool>,
    pub identity_verified: bool,
    pub identity_fingerprint: String,
    /// BSE only: the official BSE security code is present and verified.
    pub official_bse_code_verified: bool,
    pub official_source: bool,
    pub source_revision: String,
    pub price_route_verified: bool,
    pub price_route_fingerprint: String,
    pub previous_close: Option<f64>,
    pub face_value: Option<FaceValueEvidence>,
    pub approved_action_id: Option<i64>,
    /// The ledger already holds a dividend adjustment on this ex-date.
    pub ledger_dividend_amount: Option<Option<f64>>,
    pub peers: Vec<Peer>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Evaluation {
    pub rules_version: String,
    pub exchange: Exchange,
    pub route: String,
    pub route_enabled: bool,
    pub policy_key: String,
    pub policy_reason: String,
    pub class: DividendClass,
    pub label: Label,
    pub primary_reason: String,
    pub explanation: String,
    pub next_action: String,
    pub components: Vec<Component>,
    pub per_share_cash: Option<f64>,
    pub checks: Vec<Check>,
    pub same_day_payment_ids: Vec<i64>,
    pub repeated_notice_of: Option<i64>,
    pub conflicting_with: Vec<i64>,
    /// Measurement only. Never an approval or an eligibility grant.
    pub would_meet_route_conditions: bool,
    /// Always `false` while the routes are disabled.
    pub eligible_now: bool,
    pub basis_fingerprint: String,
    pub basis: ApprovalBasis,
}

/// Everything a displayed dividend review depends on (CA-04C). When any part
/// differs at confirmation time the displayed review is no longer valid.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApprovalBasis {
    pub rules_version: String,
    pub policy_key: String,
    pub route: String,
    pub database_id: String,
    pub import_id: i64,
    pub component_ids: Vec<i64>,
    pub per_share_cash: Option<String>,
    pub ex_date: Option<String>,
    pub identity_fingerprint: String,
    pub price_route_fingerprint: String,
    pub previous_close: Option<String>,
    pub source_revision: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ChangedInput {
    Rules,
    Policy,
    Route,
    Database,
    SelectedComponents,
    Amount,
    Dates,
    Identity,
    Price,
    Source,
}

impl ApprovalBasis {
    pub fn fingerprint(&self) -> String {
        sha256_hex(serde_json::to_string(self).unwrap_or_default().as_bytes())
    }

    /// Every input that differs between a displayed basis and the current one.
    /// An empty list means the displayed review still describes current data.
    pub fn changes_from(&self, displayed: &ApprovalBasis) -> Vec<ChangedInput> {
        let mut changed = Vec::new();
        let mut note = |differs: bool, input: ChangedInput| {
            if differs {
                changed.push(input);
            }
        };
        note(
            self.rules_version != displayed.rules_version,
            ChangedInput::Rules,
        );
        note(
            self.policy_key != displayed.policy_key,
            ChangedInput::Policy,
        );
        note(self.route != displayed.route, ChangedInput::Route);
        note(
            self.database_id != displayed.database_id,
            ChangedInput::Database,
        );
        note(
            self.import_id != displayed.import_id || self.component_ids != displayed.component_ids,
            ChangedInput::SelectedComponents,
        );
        note(
            self.per_share_cash != displayed.per_share_cash,
            ChangedInput::Amount,
        );
        note(self.ex_date != displayed.ex_date, ChangedInput::Dates);
        note(
            self.identity_fingerprint != displayed.identity_fingerprint,
            ChangedInput::Identity,
        );
        note(
            self.price_route_fingerprint != displayed.price_route_fingerprint
                || self.previous_close != displayed.previous_close,
            ChangedInput::Price,
        );
        note(
            self.source_revision != displayed.source_revision,
            ChangedInput::Source,
        );
        changed
    }
}

fn amount_text(value: f64) -> String {
    format!("{value:.4}")
}

fn positive(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v > 0.0)
}

fn same_amount(left: f64, right: f64) -> bool {
    (left - right).abs() <= AMOUNT_TOLERANCE
}

fn valid_date(value: &str) -> bool {
    chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
}

fn kind_of(normalized: &str) -> DividendClass {
    let has = |token: &str| normalized.split_whitespace().any(|t| t == token);
    if has("SPECIAL") {
        DividendClass::Special
    } else if has("INTERIM") || has("INTDIVIDEND") {
        DividendClass::Interim
    } else if has("FINAL") {
        DividendClass::Final
    } else {
        DividendClass::Ordinary
    }
}

/// A number directly before a `%` sign.
fn percentage_in(segment: &str) -> Option<f64> {
    let position = segment.find('%')?;
    let digits: String = segment[..position]
        .chars()
        .rev()
        .skip_while(|c| c.is_whitespace())
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    positive(digits.parse::<f64>().ok())
}

/// A rupee amount stated as "Rs", "Re", "INR" or "₹" followed by a number.
fn rupee_amount_in(segment: &str) -> Option<f64> {
    let upper = segment.to_ascii_uppercase().replace('₹', " RS ");
    let cleaned: String = upper
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' {
                c
            } else {
                ' '
            }
        })
        .collect();
    let tokens: Vec<&str> = cleaned.split_whitespace().collect();
    for (index, token) in tokens.iter().enumerate() {
        let marker = matches!(
            *token,
            "RS" | "RS." | "RE" | "RE." | "INR" | "RUPEES" | "RUPEE"
        );
        if marker {
            if let Some(value) = tokens
                .get(index + 1)
                .and_then(|next| next.trim_end_matches('.').parse::<f64>().ok())
            {
                return positive(Some(value));
            }
        }
        for prefix in ["RS.", "RE.", "RS", "RE"] {
            if let Some(rest) = token.strip_prefix(prefix) {
                if let Ok(value) = rest.trim_end_matches('.').parse::<f64>() {
                    return positive(Some(value));
                }
            }
        }
    }
    None
}

fn dividend_segments(purpose: &str) -> Vec<String> {
    let upper = purpose.to_ascii_uppercase();
    let mut segments = Vec::new();
    for part in upper.split(['&', '+', ';', '/']) {
        for piece in part.split(" AND ") {
            let piece = piece.trim();
            if piece.contains("DIV") {
                segments.push(piece.to_string());
            }
        }
    }
    if segments.is_empty() {
        segments.push(upper);
    }
    segments
}

fn components_of(purpose: &str) -> Vec<Component> {
    dividend_segments(purpose)
        .iter()
        .map(|segment| Component {
            kind: kind_of(&normalize_text(segment)),
            amount: rupee_amount_in(segment),
            percentage: percentage_in(segment),
        })
        .collect()
}

fn classify(input: &Input, components: &[Component]) -> DividendClass {
    let normalized = normalize_text(&input.purpose_raw);
    if input.ordinary_equity == Some(false) {
        return DividendClass::NonEquity;
    }
    if looks_like_unit_distribution(&normalized) || normalized.contains("PER UNIT") {
        return DividendClass::PerUnit;
    }
    if contains_inclusive_dividend_total(&normalized) {
        return DividendClass::InclusiveTotal;
    }
    if input.purpose_raw.contains('%') {
        return DividendClass::Percentage;
    }
    if components.len() > 1 {
        return DividendClass::Combined;
    }
    match components.first() {
        Some(component)
            if component.amount.is_some() || positive(input.parsed_cash_amount).is_some() =>
        {
            component.kind
        }
        _ => DividendClass::Unparsed,
    }
}

/// Per-share cash from the notice, with the reason when it cannot be stated.
fn per_share_cash(
    input: &Input,
    class: DividendClass,
    components: &[Component],
) -> Result<f64, String> {
    match class {
        DividendClass::Percentage => {
            let Some(face) = &input.face_value else {
                return Err("A percentage dividend needs the official face value in force on the ex-date.".into());
            };
            if !face.official {
                return Err("The face value is not from an official dated record.".into());
            }
            if face.change_near_ex_date {
                return Err("A face-value change takes effect near the ex-date, so the face value on the ex-date must be confirmed.".into());
            }
            if positive(Some(face.value)).is_none() {
                return Err("The official face value is not a positive amount.".into());
            }
            let percentages: Vec<f64> = components.iter().filter_map(|c| c.percentage).collect();
            if percentages.len() != components.len() || percentages.is_empty() {
                return Err("Not every component states a percentage.".into());
            }
            Ok(percentages.iter().sum::<f64>() / 100.0 * face.value)
        }
        DividendClass::Combined => {
            let amounts: Vec<f64> = components.iter().filter_map(|c| c.amount).collect();
            if amounts.len() != components.len() {
                return Err("Not every component states its own cash amount, so the total is ambiguous.".into());
            }
            let total: f64 = amounts.iter().sum();
            match positive(input.parsed_cash_amount) {
                Some(parsed) if !same_amount(parsed, total) => Err(format!(
                    "The stored amount {} differs from the sum of the stated components {}.",
                    amount_text(parsed),
                    amount_text(total)
                )),
                _ => Ok(total),
            }
        }
        DividendClass::Ordinary
        | DividendClass::Interim
        | DividendClass::Final
        | DividendClass::Special => {
            let stated = components.first().and_then(|c| c.amount);
            match (stated, positive(input.parsed_cash_amount)) {
                (Some(stated), Some(parsed)) if !same_amount(stated, parsed) => Err(format!(
                    "The stored amount {} differs from the amount in the notice {}.",
                    amount_text(parsed),
                    amount_text(stated)
                )),
                (Some(stated), _) => Ok(stated),
                (None, Some(parsed)) => Ok(parsed),
                (None, None) => Err("No positive per-share cash amount is stated.".into()),
            }
        }
        DividendClass::InclusiveTotal => {
            Err("The notice gives a total that includes another component. An ambiguous total is not used.".into())
        }
        DividendClass::PerUnit => {
            Err("A per-unit distribution is not a per-share equity dividend.".into())
        }
        DividendClass::NonEquity => Err("The security is not an ordinary equity share.".into()),
        DividendClass::Unparsed => Err("No positive per-share cash amount is stated.".into()),
    }
}

/// How a peer notice relates to this one.
enum PeerRelation {
    /// A different payment on the same day.
    SeparatePayment,
    /// The same payment with the same amount.
    Repeat,
    /// The same payment with a different amount.
    Conflict,
}

fn relate(input: &Input, class: DividendClass, cash: Option<f64>, peer: &Peer) -> PeerRelation {
    let peer_components = components_of(&peer.purpose_raw);
    let peer_kinds: Vec<DividendClass> = peer_components.iter().map(|c| c.kind).collect();
    let own_kinds: Vec<DividendClass> = components_of(&input.purpose_raw)
        .iter()
        .map(|c| c.kind)
        .collect();
    if peer_kinds != own_kinds {
        return PeerRelation::SeparatePayment;
    }
    let _ = class;
    let peer_cash = positive(peer.cash_amount).or_else(|| {
        peer_components
            .iter()
            .filter_map(|c| c.amount)
            .reduce(|a, b| a + b)
    });
    match (cash.or(positive(input.parsed_cash_amount)), peer_cash) {
        (Some(own), Some(other)) if same_amount(own, other) => PeerRelation::Repeat,
        (Some(_), Some(_)) => PeerRelation::Conflict,
        _ if normalize_text(&peer.purpose_raw) == normalize_text(&input.purpose_raw) => {
            PeerRelation::Repeat
        }
        _ => PeerRelation::Conflict,
    }
}

fn check(code: &str, passed: bool, detail: impl Into<String>) -> Check {
    Check {
        code: code.to_string(),
        passed,
        detail: detail.into(),
    }
}

/// Conditions shared by both exchanges. Exchange-specific conditions are
/// added by `evaluate_nse` and `evaluate_bse`.
fn common_checks(input: &Input, cash: &Result<f64, String>) -> Vec<Check> {
    let mut checks = Vec::new();
    checks.push(check(
        "EXACT_IDENTITY",
        input.identity_verified,
        if input.identity_verified {
            "The security on the ex-date is verified from dated official evidence."
        } else {
            "The security on the ex-date is not verified from dated official evidence."
        },
    ));
    checks.push(check(
        "OFFICIAL_SOURCE",
        input.official_source,
        if input.official_source {
            "The notice has retained official source evidence."
        } else {
            "No retained official source evidence is attached to this notice."
        },
    ));
    checks.push(match cash {
        Ok(value) => check(
            "POSITIVE_PER_SHARE_CASH",
            true,
            format!("Per-share cash is {}.", amount_text(*value)),
        ),
        Err(reason) => check("POSITIVE_PER_SHARE_CASH", false, reason.clone()),
    });
    let ex = input.ex_date.as_deref().filter(|d| valid_date(d));
    let record = input.record_date.as_deref();
    let dates_ok = match (ex, record) {
        (None, _) => false,
        (Some(_), None) => true,
        (Some(ex), Some(record)) => valid_date(record) && ex <= record,
    };
    checks.push(check(
        "VALID_DATES",
        dates_ok,
        match (ex, record) {
            (None, _) => "The ex-date is missing or not a valid date.".to_string(),
            (Some(_), None) => "The ex-date is valid. No record date is stated.".to_string(),
            (Some(ex), Some(record)) if dates_ok => {
                format!("Ex-date {ex} is on or before record date {record}.")
            }
            (Some(ex), Some(record)) => {
                format!(
                    "Ex-date {ex} is after record date {record}, or the record date is invalid."
                )
            }
        },
    ));
    let close = positive(input.previous_close);
    let price_ok = input.price_route_verified
        && matches!((close, cash), (Some(close), Ok(cash)) if *cash < close);
    checks.push(check(
        "FRESH_PRICE_BASIS",
        price_ok,
        match (input.price_route_verified, close, cash) {
            (false, _, _) => "The price window around the ex-date is not verified.".to_string(),
            (true, None, _) => "No verified previous close is available.".to_string(),
            (true, Some(close), Ok(cash)) if *cash >= close => format!(
                "Cash {} is not below the previous close {}.",
                amount_text(*cash),
                amount_text(close)
            ),
            (true, Some(close), Ok(_)) => {
                format!("Verified previous close is {}.", amount_text(close))
            }
            (true, Some(_), Err(_)) => "The cash amount is not established.".to_string(),
        },
    ));
    checks.push(check(
        "ORDINARY_EQUITY",
        input.ordinary_equity == Some(true),
        match input.ordinary_equity {
            Some(true) => "The security is an ordinary equity share.",
            Some(false) => "The security is not an ordinary equity share.",
            None => "The security class is not known from official identity.",
        },
    ));
    checks
}

fn finish(input: &Input, route: &str, mut checks: Vec<Check>) -> Evaluation {
    let components = components_of(&input.purpose_raw);
    let class = classify(input, &components);
    let cash = per_share_cash(input, class, &components);
    let mut all = common_checks(input, &cash);
    all.append(&mut checks);

    let mut same_day = Vec::new();
    let mut repeats = Vec::new();
    let mut conflicts = Vec::new();
    for peer in &input.peers {
        match relate(input, class, cash.as_ref().ok().copied(), peer) {
            PeerRelation::SeparatePayment => same_day.push(peer.import_id),
            PeerRelation::Repeat => repeats.push(peer.import_id),
            PeerRelation::Conflict => conflicts.push(peer.import_id),
        }
    }
    same_day.sort_unstable();
    repeats.sort_unstable();
    conflicts.sort_unstable();
    // The earliest copy of a repeated notice is the one that counts.
    let repeated_notice_of = repeats
        .first()
        .copied()
        .filter(|first| *first < input.import_id);
    all.push(check(
        "NO_DUPLICATE",
        repeated_notice_of.is_none() && conflicts.is_empty(),
        if !conflicts.is_empty() {
            format!("Another notice of the same payment states a different amount (imports {conflicts:?}).")
        } else if let Some(first) = repeated_notice_of {
            format!("This repeats import {first}, which is the notice that counts.")
        } else if !same_day.is_empty() {
            format!("Separate same-day payments exist and are not duplicates (imports {same_day:?}).")
        } else {
            "No other notice of this payment exists.".to_string()
        },
    ));

    let represented = input.approved_action_id.is_some() || input.ledger_dividend_amount.is_some();
    let unsupported = matches!(
        class,
        DividendClass::InclusiveTotal | DividendClass::PerUnit | DividendClass::NonEquity
    );
    let all_pass = all.iter().all(|c| c.passed);
    // A saved adjustment is reported first, before any hold reason.
    let (label, primary_reason, explanation, next_action) = if represented {
        (
            Label::PreviouslyRepresented,
            "ALREADY_REPRESENTED",
            "A saved adjustment already represents this dividend. Nothing more is needed for it."
                .to_string(),
            "No action. Open history to see the saved adjustment.".to_string(),
        )
    } else if !conflicts.is_empty() {
        (
            Label::ConflictingAmounts,
            "CONFLICTING_AMOUNTS",
            "Two notices of the same payment state different amounts. Neither is used until the official amount is confirmed.".to_string(),
            "View official evidence and confirm the per-share amount.".to_string(),
        )
    } else if repeated_notice_of.is_some() {
        (
            Label::RepeatedNotice,
            "REPEATED_NOTICE",
            "This notice repeats one that is already counted. It is not a second payment."
                .to_string(),
            "No action. The earlier notice carries the payment.".to_string(),
        )
    } else if unsupported {
        (
            Label::Unsupported,
            match class {
                DividendClass::InclusiveTotal => "INCLUSIVE_TOTAL",
                DividendClass::PerUnit => "PER_UNIT_DISTRIBUTION",
                _ => "NON_EQUITY_SECURITY",
            },
            cash.clone().err().unwrap_or_default(),
            "Held for separate review. The simple cash route does not handle this class."
                .to_string(),
        )
    } else if all_pass {
        (
            Label::OrdinaryCandidate,
            "MEETS_ROUTE_CONDITIONS",
            "This dividend meets every measured condition of its route. This check approves nothing.".to_string(),
            "View policy and last check. Approval stays an explicit owner action.".to_string(),
        )
    } else {
        let first = all.iter().find(|c| !c.passed);
        (
            Label::NeedsEvidence,
            first.map(|c| c.code.as_str()).unwrap_or("NEEDS_EVIDENCE"),
            first.map(|c| c.detail.clone()).unwrap_or_default(),
            "Supply or refresh the missing evidence, then check again.".to_string(),
        )
    };
    let primary_reason = primary_reason.to_string();

    let per_share = cash.as_ref().ok().copied();
    let mut component_ids = vec![input.import_id];
    component_ids.extend(same_day.iter().copied());
    component_ids.sort_unstable();
    let basis = ApprovalBasis {
        rules_version: RULES_VERSION.to_string(),
        policy_key: POLICY_KEY.to_string(),
        route: route.to_string(),
        database_id: String::new(),
        import_id: input.import_id,
        component_ids,
        per_share_cash: per_share.map(amount_text),
        ex_date: input.ex_date.clone(),
        identity_fingerprint: input.identity_fingerprint.clone(),
        price_route_fingerprint: input.price_route_fingerprint.clone(),
        previous_close: positive(input.previous_close).map(amount_text),
        source_revision: input.source_revision.clone(),
    };
    let would_meet = label == Label::OrdinaryCandidate;
    Evaluation {
        rules_version: RULES_VERSION.to_string(),
        exchange: input.exchange,
        route: route.to_string(),
        route_enabled: NEW_ROUTES_ENABLED,
        policy_key: POLICY_KEY.to_string(),
        policy_reason: match input.exchange {
            Exchange::Nse => NSE_POLICY_REASON,
            Exchange::Bse => POLICY_REASON,
        }
        .to_string(),
        class,
        label,
        primary_reason,
        explanation,
        next_action,
        components,
        per_share_cash: per_share,
        checks: all,
        same_day_payment_ids: same_day,
        repeated_notice_of,
        conflicting_with: conflicts,
        would_meet_route_conditions: would_meet,
        eligible_now: NEW_ROUTES_ENABLED && would_meet,
        basis_fingerprint: basis.fingerprint(),
        basis,
    }
}

/// NSE simple cash dividend rules.
pub fn evaluate_nse(input: &Input) -> Evaluation {
    finish(input, NSE_ROUTE, Vec::new())
}

/// BSE simple cash dividend rules. BSE needs its own official security code
/// and its own official evidence; an NSE notice never stands in for it.
pub fn evaluate_bse(input: &Input) -> Evaluation {
    let code = check(
        "OFFICIAL_BSE_CODE",
        input.official_bse_code_verified,
        if input.official_bse_code_verified {
            "The official BSE security code is verified for the ex-date."
        } else {
            "The official BSE security code is not verified for the ex-date."
        },
    );
    finish(input, BSE_ROUTE, vec![code])
}

pub fn evaluate(input: &Input) -> Evaluation {
    match input.exchange {
        Exchange::Nse => evaluate_nse(input),
        Exchange::Bse => evaluate_bse(input),
    }
}

/// Stamp the database the review was computed for into the basis (CA-04C).
pub fn bind_database(mut evaluation: Evaluation, database_id: &str) -> Evaluation {
    evaluation.basis.database_id = database_id.to_string();
    evaluation.basis_fingerprint = evaluation.basis.fingerprint();
    evaluation
}

#[cfg(test)]
mod tests;
