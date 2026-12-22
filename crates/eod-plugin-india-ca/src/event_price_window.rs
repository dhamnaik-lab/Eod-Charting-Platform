//! CA-02B · Historical price-window resolution (pure rules).
//!
//! Given the CA-02A identity determination for an event and the local
//! quotations found on each candidate price route, decide whether a verified
//! cum/ex price window exists and, if not, exactly why. No database, file,
//! network, clock or approval logic lives here.
//!
//! A quotation counts only when dated proof ties its route to the verified
//! security on that bar's own date. Price movement never proves ownership and
//! a bar is never borrowed from another instrument's route.

use crate::bse_code::is_security_code;
use crate::event_date_identity::{
    dated_proof, in_force, normalize_observation, sha256_hex, Determination, Observation,
    Provenance, Status as IdentityStatus,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const RULE_VERSION: &str = "CA_EVENT_PRICE_WINDOW_V1";
/// Longest calendar gap between the effective date and either window bar.
pub const MAX_GAP_DAYS: i64 = 7;
/// Relative band within which observed prices agree with the official terms.
pub const TERMS_TOLERANCE: f64 = 0.2;
const NOT_ASSESSED: &str = "NOT_ASSESSED";

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Status {
    VerifiedPriceRoute,
    IncorrectPriceRoute,
    MissingEarlierQuotation,
    MissingLaterQuotation,
    Suspension,
    MissingIdentificationEvidence,
    ConflictingQuotationEvidence,
    MultiplePossibleOwners,
    UnsupportedActionTerms,
    PriceDiscrepancy,
}

/// One local daily bar read from one price route (one symbol's history).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Quotation {
    /// Symbol or legacy numeric code naming the local price history.
    pub route: String,
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: i64,
    /// Storage kind, for example `EOD_BINARY`.
    pub source: String,
    /// Immutable locator of the bar's file or table.
    pub reference: String,
}

/// An official dated statement that trading was suspended.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Suspension {
    pub evidence_id: String,
    pub valid_from: String,
    pub valid_to: Option<String>,
    pub provenance: Option<Provenance>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActionTerms {
    /// False when the action family or its parsed terms are not supported.
    pub supported: bool,
    /// True when one notice mixes components that need separate terms.
    pub mixed: bool,
    /// Expected cum-close divided by ex-open from official terms, if known.
    pub expected_price_divisor: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub identity: Determination,
    /// Proof observations that tie route symbols to the security by date.
    pub route_evidence: Vec<Observation>,
    /// Route the existing price check reads by default, when known.
    pub used_route: Option<String>,
    pub terms: ActionTerms,
    pub quotations: Vec<Quotation>,
    pub suspensions: Vec<Suspension>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowBar {
    pub route: String,
    pub date: String,
    pub open: f64,
    pub close: f64,
    pub volume: i64,
    pub source: String,
    pub reference: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RouteSummary {
    pub route: String,
    /// `OWNED`, `NOT_OWNED` or `MIXED` across the bars examined.
    pub ownership: String,
    pub bars: usize,
    pub first_date: Option<String>,
    pub last_date: Option<String>,
}

/// Nearest local bars in every history examined, whoever owns them. It tells
/// the reader which quotation is missing. It is never proof of ownership and
/// never a verified price.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ObservedCoverage {
    pub latest_before: Option<String>,
    pub earliest_after: Option<String>,
    /// No bar within the gap limit before the effective date.
    pub needs_earlier: bool,
    /// No bar on, or within the gap limit after, the effective date.
    pub needs_later: bool,
}

/// Price-window resolution only. Never an approval or eligibility result.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Resolution {
    pub rule_version: String,
    pub identity_rule_version: String,
    pub status: Status,
    pub primary_reason: String,
    pub secondary_blockers: Vec<String>,
    pub determination_reason: String,
    pub responsible_party: String,
    pub next_action: String,
    pub retry_trigger: String,
    pub missing_evidence: Vec<String>,
    pub effective_date: Option<String>,
    pub verified_routes: Vec<String>,
    pub routes_examined: Vec<RouteSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub observed_coverage: Option<ObservedCoverage>,
    pub previous: Option<WindowBar>,
    pub ex: Option<WindowBar>,
    pub observed_price_divisor: Option<f64>,
    pub expected_price_divisor: Option<f64>,
    /// Digest of the identity input and every owned bar. CA-03 can use it as
    /// the routing version a derived history depends on.
    pub route_fingerprint: String,
    pub financial_eligibility: String,
}

fn guidance(status: Status) -> (&'static str, &'static str, &'static str, &'static str) {
    match status {
        Status::VerifiedPriceRoute => (
            "PRICE_ROUTE_VERIFIED",
            "None",
            "No price-route action needed. Approval eligibility is checked separately.",
            "New quotation or identity evidence",
        ),
        Status::IncorrectPriceRoute => (
            "PRICE_ROUTE_INCORRECT",
            "Identity reviewer",
            "Some bars in the default price history are not proven to belong to this security on their dates. Review the verified route before any approval.",
            "Verified route selected for this event",
        ),
        Status::MissingEarlierQuotation => (
            "PRICE_WINDOW_EARLIER",
            "Data operator",
            "Check price coverage for the trading day before the effective date.",
            "Earlier quotation available",
        ),
        Status::MissingLaterQuotation => (
            "PRICE_WINDOW_LATER",
            "Data operator",
            "Update EOD data. A quotation on or after the effective date is needed.",
            "Quotation on or after the effective date available",
        ),
        Status::Suspension => (
            "TRADING_SUSPENDED",
            "Reviewer",
            "The security was officially suspended around the effective date. Review the event after trading resumes.",
            "Official resumption and a new quotation",
        ),
        Status::MissingIdentificationEvidence => (
            "IDENTITY",
            "Identity reviewer",
            "Resolve the event-date identity first. Prices are not read for an unverified security.",
            "Verified event-date identity",
        ),
        Status::ConflictingQuotationEvidence => (
            "QUOTATION_CONFLICT",
            "Reviewer",
            "Two price histories of this security disagree on the same date. View the disputed dates.",
            "Conflicting quotations resolved",
        ),
        Status::MultiplePossibleOwners => (
            "IDENTITY_AMBIGUOUS",
            "Identity reviewer",
            "More than one security could own this event. Compare dated official records; do not pick by price.",
            "Dated official evidence identifies one security",
        ),
        Status::UnsupportedActionTerms => (
            "COMPONENT_TERMS",
            "Reviewer",
            "Separate and verify the official terms of each component before any price check.",
            "Verified component terms",
        ),
        Status::PriceDiscrepancy => (
            "SCAN_REVIEW",
            "Reviewer",
            "Observed prices do not match the official terms. Check the instrument, terms, series and dates.",
            "New price or terms evidence",
        ),
    }
}

fn valid_date(value: &str) -> Option<chrono::NaiveDate> {
    (value.len() == 10)
        .then(|| chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").ok())
        .flatten()
}

fn usable(q: &Quotation) -> bool {
    valid_date(&q.date).is_some()
        && [q.open, q.high, q.low, q.close]
            .iter()
            .all(|v| v.is_finite() && *v > 0.0)
}

fn bar(q: &Quotation) -> WindowBar {
    WindowBar {
        route: q.route.clone(),
        date: q.date.clone(),
        open: q.open,
        close: q.close,
        volume: q.volume,
        source: q.source.clone(),
        reference: q.reference.clone(),
    }
}

fn same_bar(a: &Quotation, b: &Quotation) -> bool {
    a.open == b.open
        && a.high == b.high
        && a.low == b.low
        && a.close == b.close
        && a.volume == b.volume
}

/// Resolve one event's price window. Pure and deterministic.
pub fn resolve(input: &Input) -> Resolution {
    let identity = &input.identity;
    let on = identity.effective_date.clone();
    let mut quotations: Vec<Quotation> = input
        .quotations
        .iter()
        .filter(|q| usable(q))
        .cloned()
        .map(|mut q| {
            q.route = q.route.trim().to_ascii_uppercase();
            q
        })
        .collect();
    quotations.sort_by(|a, b| {
        (&a.route, &a.date, a.close.to_bits(), a.volume).cmp(&(
            &b.route,
            &b.date,
            b.close.to_bits(),
            b.volume,
        ))
    });
    quotations.dedup();
    let mut evidence: Vec<Observation> = input
        .route_evidence
        .iter()
        .cloned()
        .map(normalize_observation)
        .filter(dated_proof)
        .collect();
    evidence.sort();
    evidence.dedup();

    let owner = identity
        .resolved
        .as_ref()
        .filter(|_| identity.status == IdentityStatus::Verified);
    // A bar is owned when its route is the verified security on that bar's own
    // date: the official code itself, the verified symbol inside its proven
    // interval, or a symbol tied to the same code or ISIN by dated proof.
    let owned = |q: &Quotation| -> bool {
        let Some(owner) = owner else { return false };
        if owner.official_code.as_deref() == Some(q.route.as_str()) && is_security_code(&q.route) {
            return true;
        }
        if owner.symbol.as_deref() == Some(q.route.as_str())
            && owner
                .valid_from
                .as_deref()
                .is_none_or(|from| from <= q.date.as_str())
            && owner
                .valid_to
                .as_deref()
                .is_none_or(|to| q.date.as_str() < to)
        {
            return true;
        }
        evidence.iter().any(|o| {
            o.exchange == owner.exchange
                && o.symbol.as_deref() == Some(q.route.as_str())
                && in_force(o, &q.date)
                && o.settlement_series == owner.settlement_series
                && ((owner.official_code.is_some() && o.official_code == owner.official_code)
                    || (owner.isin.is_some() && o.isin == owner.isin))
        })
    };

    let mut blockers: Vec<String> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    let mut previous: Option<WindowBar> = None;
    let mut ex: Option<WindowBar> = None;
    let mut observed = None;
    let reason: String;

    let mut routes: BTreeMap<String, (usize, usize, Option<String>, Option<String>)> =
        BTreeMap::new();
    for q in &quotations {
        let entry = routes.entry(q.route.clone()).or_default();
        if owned(q) {
            entry.0 += 1;
        } else {
            entry.1 += 1;
        }
        if entry.2.as_ref().is_none_or(|first| &q.date < first) {
            entry.2 = Some(q.date.clone());
        }
        if entry.3.as_ref().is_none_or(|last| &q.date > last) {
            entry.3 = Some(q.date.clone());
        }
    }
    let routes_examined: Vec<RouteSummary> = routes
        .into_iter()
        .map(|(route, (yes, no, first_date, last_date))| RouteSummary {
            route,
            ownership: match (yes, no) {
                (_, 0) => "OWNED",
                (0, _) => "NOT_OWNED",
                _ => "MIXED",
            }
            .to_string(),
            bars: yes + no,
            first_date,
            last_date,
        })
        .collect();
    let mut verified_routes: Vec<String> = routes_examined
        .iter()
        .filter(|r| r.ownership != "NOT_OWNED")
        .map(|r| r.route.clone())
        .collect();
    verified_routes.sort();

    let status = if !input.terms.supported || input.terms.mixed {
        if input.terms.mixed {
            blockers.push("MIXED_TERMS".into());
        }
        missing.push("Verified official terms for each component".into());
        reason = "The official notice terms are unsupported or mix several components.".into();
        Status::UnsupportedActionTerms
    } else if identity.status == IdentityStatus::Ambiguous {
        blockers.extend(identity.secondary_blockers.iter().cloned());
        missing.extend(identity.missing_evidence.iter().cloned());
        reason =
            "More than one security could own this event, so no price history is chosen.".into();
        Status::MultiplePossibleOwners
    } else if owner.is_none() || on.is_none() {
        if identity.primary_reason != "IDENTITY" {
            blockers.push(identity.primary_reason.clone());
        }
        blockers.extend(identity.secondary_blockers.iter().cloned());
        missing.extend(identity.missing_evidence.iter().cloned());
        reason = "The event-date identity is not verified, so no price history is read.".into();
        Status::MissingIdentificationEvidence
    } else {
        let on = on.as_deref().unwrap_or_default();
        let on_day = valid_date(on);
        let gap = |date: &str| {
            valid_date(date)
                .zip(on_day)
                .map(|(d, e)| (d - e).num_days().abs())
                .unwrap_or(i64::MAX)
        };
        let owned_bars: Vec<&Quotation> = quotations.iter().filter(|q| owned(q)).collect();
        let before = owned_bars
            .iter()
            .filter(|q| q.date.as_str() < on)
            .max_by(|a, b| a.date.cmp(&b.date))
            .copied();
        let after = owned_bars
            .iter()
            .filter(|q| q.date.as_str() >= on)
            .min_by(|a, b| a.date.cmp(&b.date))
            .copied();
        let conflict = [before, after].into_iter().flatten().any(|chosen| {
            owned_bars
                .iter()
                .any(|other| other.date == chosen.date && !same_bar(other, chosen))
        });
        // The default route is wrong when the bars it would supply belong to
        // another security on their dates.
        let wrong_route = input.used_route.as_deref().is_some_and(|used| {
            let used = used.trim().to_ascii_uppercase();
            let supplied: Vec<&Quotation> = quotations
                .iter()
                .filter(|q| q.route == used && gap(&q.date) <= MAX_GAP_DAYS)
                .collect();
            !supplied.is_empty() && supplied.iter().any(|q| !owned(q))
        });
        let suspended = |from: &str, to: &str| {
            input.suspensions.iter().any(|s| {
                s.provenance.as_ref().is_some_and(|p| {
                    !p.source.trim().is_empty() && p.sha256.len() == 64 && !p.row_locator.is_empty()
                }) && s.valid_from.as_str() <= to
                    && s.valid_to.as_deref().is_none_or(|end| from < end)
            })
        };
        let earlier_ok = before.is_some_and(|q| gap(&q.date) <= MAX_GAP_DAYS);
        let later_ok = after.is_some_and(|q| gap(&q.date) <= MAX_GAP_DAYS);
        previous = before.filter(|_| earlier_ok).map(bar);
        ex = after.filter(|_| later_ok).map(bar);
        if quotations.iter().any(|q| !owned(q)) {
            blockers.push("OTHER_INSTRUMENT_BARS_EXCLUDED".into());
        }
        if conflict {
            missing.push("Official quotation for each disputed date".into());
            reason =
                "Two price histories of the verified security disagree on a window date.".into();
            Status::ConflictingQuotationEvidence
        } else if wrong_route {
            reason =
                "The default price history has bars near the effective date that no dated evidence ties to this security.".into();
            Status::IncorrectPriceRoute
        } else if !earlier_ok || !later_ok {
            let from = before.map(|q| q.date.as_str()).unwrap_or("0000-00-00");
            let to = after.map(|q| q.date.as_str()).unwrap_or("9999-12-31");
            if before.is_some() && !earlier_ok || after.is_some() && !later_ok {
                blockers.push("QUOTATION_GAP_EXCEEDS_LIMIT".into());
            }
            if suspended(from, to) {
                reason = "An official suspension covers the missing trading days.".into();
                Status::Suspension
            } else if !earlier_ok {
                if !later_ok {
                    blockers.push("PRICE_WINDOW_LATER".into());
                }
                missing.push(format!(
                    "Quotation of the verified security within {MAX_GAP_DAYS} days before {on}"
                ));
                reason = "No quotation of the verified security exists shortly before the effective date.".into();
                Status::MissingEarlierQuotation
            } else {
                missing.push(format!(
                    "Quotation of the verified security on or within {MAX_GAP_DAYS} days after {on}"
                ));
                reason = "No quotation of the verified security exists on or shortly after the effective date.".into();
                Status::MissingLaterQuotation
            }
        } else {
            let (p, e) = (before.unwrap(), after.unwrap());
            let divisor = p.close / e.open;
            observed = Some(divisor);
            match input.terms.expected_price_divisor {
                Some(expected)
                    if expected.is_finite()
                        && expected > 0.0
                        && (divisor / expected - 1.0).abs() > TERMS_TOLERANCE =>
                {
                    reason = "Observed prices of the verified security do not match the official terms. The gap alone resolves nothing.".into();
                    Status::PriceDiscrepancy
                }
                _ => {
                    reason = format!(
                        "Both window bars come from the verified security's own price history around {on}."
                    );
                    Status::VerifiedPriceRoute
                }
            }
        }
    };

    let observed_coverage = identity.effective_date.as_deref().and_then(|on| {
        let day = valid_date(on)?;
        let near = |date: &Option<String>| {
            date.as_deref()
                .and_then(valid_date)
                .is_some_and(|d| (d - day).num_days().abs() <= MAX_GAP_DAYS)
        };
        let dates = || quotations.iter().map(|q| q.date.as_str());
        let latest_before = dates().filter(|d| *d < on).max().map(str::to_string);
        let earliest_after = dates().filter(|d| *d >= on).min().map(str::to_string);
        Some(ObservedCoverage {
            needs_earlier: !near(&latest_before),
            needs_later: !near(&earliest_after),
            latest_before,
            earliest_after,
        })
    });

    let (primary, party, action, retry) = guidance(status);
    blockers.retain(|b| b != primary);
    blockers.dedup();
    if status == Status::VerifiedPriceRoute {
        missing.clear();
    }
    let owned_digest: Vec<_> = quotations
        .iter()
        .filter(|q| owned(q))
        .map(|q| {
            (
                &q.route,
                &q.date,
                q.open.to_bits(),
                q.close.to_bits(),
                q.volume,
            )
        })
        .collect();
    let route_fingerprint = sha256_hex(
        serde_json::json!([
            RULE_VERSION,
            identity.input_fingerprint,
            status,
            owned_digest,
            input.terms.expected_price_divisor.map(f64::to_bits)
        ])
        .to_string()
        .as_bytes(),
    );
    Resolution {
        rule_version: RULE_VERSION.to_string(),
        identity_rule_version: identity.rule_version.clone(),
        status,
        primary_reason: primary.to_string(),
        secondary_blockers: blockers,
        determination_reason: reason,
        responsible_party: party.to_string(),
        next_action: action.to_string(),
        retry_trigger: retry.to_string(),
        missing_evidence: missing,
        effective_date: identity.effective_date.clone(),
        verified_routes: if owner.is_some() {
            verified_routes
        } else {
            Vec::new()
        },
        routes_examined,
        observed_coverage,
        previous,
        ex,
        observed_price_divisor: observed,
        expected_price_divisor: input.terms.expected_price_divisor,
        route_fingerprint,
        financial_eligibility: NOT_ASSESSED.to_string(),
    }
}

#[cfg(test)]
mod tests;
