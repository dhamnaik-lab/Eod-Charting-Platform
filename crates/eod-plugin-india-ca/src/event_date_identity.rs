//! CA-02A · Event-date identity evidence and verification (pure rules).
//!
//! Decides which exchange security an official Corporate Action referred to on
//! its effective date, using only the evidence handed in. No database, network,
//! clock, UI, price or approval logic lives here. A determination never grants
//! approval, never proves price availability and never changes stored identity.
//!
//! Evidence precedence (rule `CA_EVENT_DATE_IDENTITY_V2`):
//! 1. Dated official observations with complete provenance, in force on the
//!    effective date (`valid_from <= date < valid_to`).
//! 2. Dated official transitions (symbol rename, ISIN change) with complete
//!    provenance.
//! 3. Everything else (undated or current records, local history, official rows
//!    with incomplete provenance) only nominates candidates.
//!
//! The same input always produces the same determination: inputs are
//! normalized and sorted before evaluation and no clock or ordering is read.

use crate::bse_code::is_security_code;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet};

pub const RULE_VERSION: &str = "CA_EVENT_DATE_IDENTITY_V2";
pub const SERIES_ROLLING: &str = "ROLLING";
pub const SERIES_T0: &str = "T0";
const NOT_ASSESSED: &str = "NOT_ASSESSED";
const MAX_CHAIN_MEMBERS: usize = 64;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Authority {
    OfficialExchange,
    LocalRecord,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum SecurityClass {
    OrdinaryEquity,
    PartlyPaid,
    Other,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Dimension {
    Symbol,
    Isin,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Status {
    Verified,
    MissingEvidence,
    Ambiguous,
    Conflicting,
    UnverifiedTransition,
    SecurityClassMismatch,
    SettlementSeriesMismatch,
}

/// Where one piece of evidence came from. Every field is required before an
/// official record may count as proof.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Provenance {
    /// Evidence source family, for example `NSE_SYMBOL_CHANGE` or `BSE_API`.
    pub source: String,
    /// Official source identifier, for example the source URL or master name.
    pub source_id: String,
    /// Immutable reference to the retained source bytes.
    pub reference: String,
    /// Lowercase SHA-256 of the retained source bytes.
    pub sha256: String,
    /// Date the evidence was captured or published.
    pub evidence_date: String,
    /// Row or line locator inside the source.
    pub row_locator: String,
}

impl Provenance {
    fn complete(&self) -> bool {
        ![
            &self.source,
            &self.source_id,
            &self.reference,
            &self.evidence_date,
            &self.row_locator,
        ]
        .iter()
        .any(|value| value.trim().is_empty())
            && self.sha256.len() == 64
            && self
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
    }
}

/// The identity an official Corporate Action notice claims.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub exchange: String,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    /// Official exchange security identifier (BSE scrip code).
    pub official_code: Option<String>,
    pub security_class: Option<SecurityClass>,
    pub settlement_series: Option<String>,
    /// Date the Corporate Action became effective (ex-date), `YYYY-MM-DD`.
    pub effective_date: Option<String>,
}

/// One identity statement. `valid_to` is exclusive: a change effective on a
/// date belongs to the new identity from that date.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Observation {
    pub evidence_id: String,
    pub authority: Authority,
    pub exchange: String,
    pub official_code: Option<String>,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    pub security_class: Option<SecurityClass>,
    pub settlement_series: Option<String>,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
    pub provenance: Option<Provenance>,
}

/// One dated link between an old and a new symbol or ISIN.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Transition {
    pub evidence_id: String,
    pub authority: Authority,
    pub exchange: String,
    pub dimension: Dimension,
    pub old_value: String,
    pub new_value: String,
    pub effective_date: String,
    pub provenance: Option<Provenance>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Input {
    pub claim: Claim,
    pub observations: Vec<Observation>,
    pub transitions: Vec<Transition>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EvidenceReference {
    pub evidence_id: String,
    /// `PROOF`, `TRANSITION`, `CONTRADICTION`, `CLASS_VARIANT`, `SIBLING_SERIES`,
    /// `OUTSIDE_INTERVAL` or `CANDIDATE`.
    pub role: String,
    pub authority: Authority,
    pub source: Option<String>,
    pub source_id: Option<String>,
    pub reference: Option<String>,
    pub sha256: Option<String>,
    pub evidence_date: Option<String>,
    pub row_locator: Option<String>,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Identity {
    pub exchange: String,
    pub official_code: Option<String>,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    pub security_class: Option<SecurityClass>,
    pub settlement_series: Option<String>,
    pub valid_from: Option<String>,
    pub valid_to: Option<String>,
}

/// Identity verification only. Price availability and financial eligibility
/// are separate questions and stay `NOT_ASSESSED` here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Determination {
    pub rule_version: String,
    pub status: Status,
    pub primary_reason: String,
    pub secondary_blockers: Vec<String>,
    pub determination_reason: String,
    pub responsible_party: String,
    pub next_action: String,
    pub retry_trigger: String,
    pub missing_evidence: Vec<String>,
    pub evidence_examined: Vec<EvidenceReference>,
    pub effective_date: Option<String>,
    pub claimed: Identity,
    pub resolved: Option<Identity>,
    pub candidates: Vec<Identity>,
    pub input_fingerprint: String,
    pub price_availability: String,
    pub financial_eligibility: String,
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

/// A complete Indian ISIN: 12 uppercase ASCII letters or digits starting `IN`.
pub fn is_complete_isin(isin: &str) -> bool {
    isin.len() == 12
        && isin.starts_with("IN")
        && isin
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

/// Security class carried by the structure of a complete ISIN. `IN9…` marks
/// partly paid shares; `INE…` with security type `01` marks ordinary equity.
pub fn security_class_from_isin(isin: &str) -> Option<SecurityClass> {
    if !is_complete_isin(isin) {
        return None;
    }
    Some(if &isin[2..3] == "9" {
        SecurityClass::PartlyPaid
    } else if &isin[2..3] == "E" && &isin[7..9] == "01" {
        SecurityClass::OrdinaryEquity
    } else {
        SecurityClass::Other
    })
}

/// Settlement series of a quotation identity. BSE marks T+0 with a trailing
/// `#`; NSE uses series `T0`. Everything else settles in the ordinary cycle.
pub fn settlement_series_for(exchange: &str, symbol: &str, series: Option<&str>) -> &'static str {
    let series = series.map(|value| value.trim().to_ascii_uppercase());
    if (exchange.eq_ignore_ascii_case("BSE") && symbol.trim().ends_with('#'))
        || series.as_deref() == Some("T0")
    {
        SERIES_T0
    } else {
        SERIES_ROLLING
    }
}

fn clean(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(|text| text.trim().to_ascii_uppercase())
        .filter(|text| !text.is_empty())
}

fn valid_date(value: &str) -> bool {
    value.len() == 10 && chrono::NaiveDate::parse_from_str(value, "%Y-%m-%d").is_ok()
}

fn date(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|text| valid_date(text))
        .map(str::to_string)
}

pub(crate) fn normalize_observation(mut o: Observation) -> Observation {
    o.evidence_id = o.evidence_id.trim().to_string();
    o.exchange = o.exchange.trim().to_ascii_uppercase();
    o.official_code = clean(&o.official_code);
    o.symbol = clean(&o.symbol);
    o.isin = clean(&o.isin);
    o.settlement_series = clean(&o.settlement_series);
    o.valid_from = date(&o.valid_from);
    o.valid_to = date(&o.valid_to);
    // A six-digit BSE "symbol" is the legacy security code, never a trading
    // symbol. The record names that code; it is not a rival to the named symbol.
    if o.exchange == "BSE" {
        if let Some(numeric) = o.symbol.clone().filter(|value| is_security_code(value)) {
            if o.official_code.as_ref().is_none_or(|code| *code == numeric) {
                o.official_code = Some(numeric);
                o.symbol = None;
            }
        }
    }
    if o.security_class.is_none() {
        o.security_class = o.isin.as_deref().and_then(security_class_from_isin);
    }
    o
}

fn normalize_transition(mut t: Transition) -> Transition {
    t.evidence_id = t.evidence_id.trim().to_string();
    t.exchange = t.exchange.trim().to_ascii_uppercase();
    t.old_value = t.old_value.trim().to_ascii_uppercase();
    t.new_value = t.new_value.trim().to_ascii_uppercase();
    t.effective_date = t.effective_date.trim().to_string();
    t
}

fn proof_grade(authority: Authority, provenance: &Option<Provenance>) -> bool {
    authority == Authority::OfficialExchange
        && provenance.as_ref().is_some_and(Provenance::complete)
}

pub(crate) fn dated_proof(o: &Observation) -> bool {
    proof_grade(o.authority, &o.provenance)
        && o.valid_from.is_some()
        && o.valid_to
            .as_ref()
            .is_none_or(|to| o.valid_from.as_ref().is_some_and(|from| from < to))
}

pub(crate) fn in_force(o: &Observation, on: &str) -> bool {
    o.valid_from.as_deref().is_some_and(|from| from <= on)
        && o.valid_to.as_deref().is_none_or(|to| on < to)
}

struct Chain {
    value: String,
    from: Option<String>,
    to: Option<String>,
    used: Vec<String>,
}

/// Follow one rename or ISIN-change chain. A branch, merge, cycle, reused
/// member or non-increasing date is ambiguity, never a path to choose.
fn value_on(
    start: &str,
    edges: &BTreeMap<(String, String, String), Vec<String>>,
    on: &str,
) -> Result<Option<Chain>, ()> {
    let mut names = BTreeSet::from([start.to_string()]);
    loop {
        let before = names.len();
        for (old, new, _) in edges.keys() {
            if names.contains(old) || names.contains(new) {
                names.insert(old.clone());
                names.insert(new.clone());
            }
        }
        if names.len() > MAX_CHAIN_MEMBERS {
            return Err(());
        }
        if names.len() == before {
            break;
        }
    }
    let component: Vec<_> = edges
        .iter()
        .filter(|((old, _, _), _)| names.contains(old))
        .collect();
    if component.is_empty() {
        return Ok(None);
    }
    if component.len() + 1 != names.len() {
        return Err(());
    }
    let heads: Vec<_> = names
        .iter()
        .filter(|name| !component.iter().any(|((_, new, _), _)| new == *name))
        .collect();
    if heads.len() != 1 {
        return Err(());
    }
    let mut chain = Chain {
        value: heads[0].clone(),
        from: None,
        to: None,
        used: Vec::new(),
    };
    let mut current = heads[0].clone();
    let mut previous_date: Option<&str> = None;
    for _ in 0..component.len() {
        let next: Vec<_> = component
            .iter()
            .filter(|((old, _, _), _)| *old == current)
            .collect();
        if next.len() != 1 {
            return Err(());
        }
        let ((_, new, when), ids) = next[0];
        if !valid_date(when) || previous_date.is_some_and(|earlier| earlier >= when.as_str()) {
            return Err(());
        }
        previous_date = Some(when);
        chain.used.extend(ids.iter().cloned());
        if on >= when.as_str() {
            chain.value = new.clone();
            chain.from = Some(when.clone());
            chain.to = None;
        } else if chain.to.is_none() {
            chain.to = Some(when.clone());
        }
        current = new.clone();
    }
    Ok(Some(chain))
}

fn edges_for(
    transitions: &[Transition],
    exchange: &str,
    dimension: Dimension,
    official_only: bool,
) -> BTreeMap<(String, String, String), Vec<String>> {
    let mut edges: BTreeMap<_, Vec<String>> = BTreeMap::new();
    for t in transitions {
        if t.exchange != exchange
            || t.dimension != dimension
            || t.old_value.is_empty()
            || t.new_value.is_empty()
            || t.old_value == t.new_value
            || (official_only && !proof_grade(t.authority, &t.provenance))
        {
            continue;
        }
        edges
            .entry((
                t.old_value.clone(),
                t.new_value.clone(),
                t.effective_date.clone(),
            ))
            .or_default()
            .push(t.evidence_id.clone());
    }
    edges
}

fn reference(
    id: &str,
    role: &str,
    authority: Authority,
    provenance: &Option<Provenance>,
    valid_from: &Option<String>,
    valid_to: &Option<String>,
) -> EvidenceReference {
    let field = |pick: fn(&Provenance) -> &String| provenance.as_ref().map(|p| pick(p).clone());
    EvidenceReference {
        evidence_id: id.to_string(),
        role: role.to_string(),
        authority,
        source: field(|p| &p.source),
        source_id: field(|p| &p.source_id),
        reference: field(|p| &p.reference),
        sha256: field(|p| &p.sha256),
        evidence_date: field(|p| &p.evidence_date),
        row_locator: field(|p| &p.row_locator),
        valid_from: valid_from.clone(),
        valid_to: valid_to.clone(),
    }
}

fn identity_of(o: &Observation) -> Identity {
    Identity {
        exchange: o.exchange.clone(),
        official_code: o.official_code.clone(),
        symbol: o.symbol.clone(),
        isin: o.isin.clone(),
        security_class: o.security_class,
        settlement_series: o.settlement_series.clone(),
        valid_from: o.valid_from.clone(),
        valid_to: o.valid_to.clone(),
    }
}

fn differs<T: PartialEq>(a: &Option<T>, b: &Option<T>) -> bool {
    matches!((a, b), (Some(x), Some(y)) if x != y)
}

fn shares(a: &Option<String>, b: &Option<String>) -> bool {
    matches!((a, b), (Some(x), Some(y)) if x == y)
}

fn guidance(status: Status) -> (&'static str, &'static str, &'static str) {
    match status {
        Status::Verified => (
            "None",
            "No identity action needed. Price availability and approval are checked separately.",
            "New conflicting identity evidence",
        ),
        Status::MissingEvidence => (
            "Data operator",
            "Collect the dated official identity record for the effective date. Current identity alone is not proof.",
            "Dated official identity evidence available",
        ),
        Status::Ambiguous => (
            "Identity reviewer",
            "Compare the candidate securities with dated official records in Identity & History. Do not pick by name or price.",
            "Dated official evidence identifies one security",
        ),
        Status::Conflicting => (
            "Identity reviewer",
            "Compare the conflicting official identity records for the effective date. Leave stored identity unchanged.",
            "Conflicting identity records resolved",
        ),
        Status::UnverifiedTransition => (
            "Identity reviewer",
            "Find the dated official notice for the symbol or ISIN change.",
            "Dated official transition evidence available",
        ),
        Status::SecurityClassMismatch => (
            "Identity reviewer",
            "Check whether the notice refers to ordinary or partly paid shares. Keep the two securities separate.",
            "Official record confirms the security class",
        ),
        Status::SettlementSeriesMismatch => (
            "Identity reviewer",
            "Check the settlement series named by the official notice. Keep ordinary and T+0 histories separate.",
            "Official record confirms the settlement series",
        ),
    }
}

fn push(list: &mut Vec<String>, value: &str) {
    if !list.iter().any(|existing| existing == value) {
        list.push(value.to_string());
    }
}

/// Evaluate one claim. Pure and deterministic for a given input.
pub fn determine(input: &Input) -> Determination {
    let mut observations: Vec<_> = input
        .observations
        .iter()
        .cloned()
        .map(normalize_observation)
        .collect();
    observations.sort();
    observations.dedup();
    let mut transitions: Vec<_> = input
        .transitions
        .iter()
        .cloned()
        .map(normalize_transition)
        .collect();
    transitions.sort();
    transitions.dedup();

    let exchange = input.claim.exchange.trim().to_ascii_uppercase();
    let mut code = clean(&input.claim.official_code);
    let mut symbol = clean(&input.claim.symbol);
    let isin = clean(&input.claim.isin);
    let effective_date = date(&input.claim.effective_date);
    let mut blockers: Vec<String> = Vec::new();
    let mut missing: Vec<String> = Vec::new();
    let mut conflict = false;

    // A six-digit BSE "symbol" is the legacy numeric security code, never a
    // trading symbol. It cannot name an owner without dated official proof.
    let mut legacy_numeric = false;
    if exchange == "BSE" {
        if let Some(numeric) = symbol.clone().filter(|value| is_security_code(value)) {
            legacy_numeric = true;
            symbol = None;
            match &code {
                None => code = Some(numeric),
                Some(existing) if *existing != numeric => {
                    conflict = true;
                    push(&mut blockers, "LEGACY_NUMERIC_CODE");
                }
                Some(_) => {}
            }
        }
    }
    let isin_complete = isin.as_deref().is_some_and(is_complete_isin);
    if isin.is_some() && !isin_complete {
        push(&mut blockers, "ISIN_INCOMPLETE");
        push(&mut missing, "Complete 12-character ISIN");
    }
    let isin = isin.filter(|_| isin_complete);
    let series = clean(&input.claim.settlement_series).or_else(|| {
        symbol
            .as_deref()
            .map(|value| settlement_series_for(&exchange, value, None).to_string())
    });

    let claim_for_fingerprint = Claim {
        exchange: exchange.clone(),
        symbol: clean(&input.claim.symbol),
        isin: clean(&input.claim.isin),
        official_code: clean(&input.claim.official_code),
        security_class: input.claim.security_class,
        settlement_series: clean(&input.claim.settlement_series),
        effective_date: clean(&input.claim.effective_date),
    };
    let input_fingerprint = sha256_hex(
        serde_json::json!([
            RULE_VERSION,
            claim_for_fingerprint,
            observations,
            transitions
        ])
        .to_string()
        .as_bytes(),
    );

    let mut examined: BTreeMap<String, EvidenceReference> = BTreeMap::new();
    let mut candidates: BTreeSet<Identity> = BTreeSet::new();
    let mut resolved: Option<Identity> = None;
    let mut status: Option<Status> = None;
    let mut reason = String::new();
    let mut isin_mismatch = false;
    let mut event_symbol = symbol.clone();
    let mut event_isin = isin.clone();

    let claimed = Identity {
        exchange: exchange.clone(),
        official_code: code.clone(),
        symbol: symbol.clone(),
        isin: isin.clone(),
        security_class: input
            .claim
            .security_class
            .or_else(|| isin.as_deref().and_then(security_class_from_isin)),
        settlement_series: series.clone(),
        valid_from: None,
        valid_to: None,
    };

    if exchange.is_empty() || (code.is_none() && symbol.is_none() && isin.is_none()) {
        status = Some(Status::MissingEvidence);
        reason = "The notice names no exchange security identifier.".into();
        push(
            &mut missing,
            "Official symbol, security code or ISIN for the event",
        );
    } else if effective_date.is_none() {
        status = Some(Status::MissingEvidence);
        reason = "The notice has no valid effective date.".into();
        push(&mut blockers, "EX_DATE");
        push(&mut missing, "Official effective date (ex-date)");
    }

    if let (None, Some(on)) = (status, effective_date.as_deref()) {
        // Step 1 · symbol and ISIN in force on the date, from proven links only.
        let mut chain_from: Option<String> = None;
        let mut chain_to: Option<String> = None;
        let mut symbol_chain_proven = false;
        let mut proven_names: BTreeSet<String> = BTreeSet::new();
        let mut unverified_transition = false;
        for (dimension, claimed_value, event_value, proof_code) in [
            (
                Dimension::Symbol,
                &symbol,
                &mut event_symbol,
                "SYMBOL_RENAME_PROOF",
            ),
            (Dimension::Isin, &isin, &mut event_isin, "ISIN_CHANGE_PROOF"),
        ] {
            let Some(start) = claimed_value else { continue };
            let official = value_on(
                start,
                &edges_for(&transitions, &exchange, dimension, true),
                on,
            );
            match official {
                Err(()) => {
                    conflict = true;
                    push(&mut blockers, "TRANSITION_CHAIN_AMBIGUOUS");
                }
                Ok(Some(chain)) => {
                    for t in transitions
                        .iter()
                        .filter(|t| chain.used.contains(&t.evidence_id))
                    {
                        if dimension == Dimension::Symbol {
                            proven_names.extend([t.old_value.clone(), t.new_value.clone()]);
                        }
                        examined.insert(
                            t.evidence_id.clone(),
                            reference(
                                &t.evidence_id,
                                "TRANSITION",
                                t.authority,
                                &t.provenance,
                                &Some(t.effective_date.clone()),
                                &None,
                            ),
                        );
                    }
                    *event_value = Some(chain.value);
                    if chain.from > chain_from {
                        chain_from = chain.from;
                    }
                    if chain.to.is_some() && (chain_to.is_none() || chain.to < chain_to) {
                        chain_to = chain.to;
                    }
                    if dimension == Dimension::Symbol {
                        symbol_chain_proven = true;
                    }
                }
                Ok(None) => {}
            }
            // An unproven local link that would change the identity on the date
            // is a transition that still needs dated official proof.
            let hypothetical = value_on(
                start,
                &edges_for(&transitions, &exchange, dimension, false),
                on,
            );
            let differs_locally = match &hypothetical {
                Ok(Some(chain)) => Some(&chain.value) != event_value.as_ref(),
                Ok(None) => false,
                Err(()) => !conflict,
            };
            if differs_locally {
                unverified_transition = true;
                push(&mut blockers, proof_code);
                push(
                    &mut missing,
                    if dimension == Dimension::Symbol {
                        "Dated official symbol-change record"
                    } else {
                        "Dated official ISIN-change record"
                    },
                );
                for t in transitions.iter().filter(|t| {
                    t.exchange == exchange
                        && t.dimension == dimension
                        && !proof_grade(t.authority, &t.provenance)
                }) {
                    examined.insert(
                        t.evidence_id.clone(),
                        reference(
                            &t.evidence_id,
                            "CANDIDATE",
                            t.authority,
                            &t.provenance,
                            &Some(t.effective_date.clone()),
                            &None,
                        ),
                    );
                }
            }
        }
        let event_class = input
            .claim
            .security_class
            .or_else(|| event_isin.as_deref().and_then(security_class_from_isin));

        // Step 2 · classify every observation that shares an identifier.
        let mut exact: Vec<&Observation> = Vec::new();
        let mut contradictions: Vec<&Observation> = Vec::new();
        let mut class_variants = 0usize;
        let mut siblings = 0usize;
        let mut outside: Vec<&Observation> = Vec::new();
        let mut undated_current = false;
        let mut provenance_incomplete = false;
        for o in observations.iter().filter(|o| o.exchange == exchange) {
            let share_code = shares(&code, &o.official_code);
            let share_symbol = shares(&event_symbol, &o.symbol) || shares(&symbol, &o.symbol);
            let share_isin = shares(&event_isin, &o.isin) || shares(&isin, &o.isin);
            if !(share_code || share_symbol || share_isin) {
                continue;
            }
            let role = if !dated_proof(o) {
                if o.authority == Authority::OfficialExchange
                    && !o.provenance.as_ref().is_some_and(Provenance::complete)
                {
                    provenance_incomplete = true;
                } else if o.valid_from.is_none() {
                    undated_current = true;
                }
                "CANDIDATE"
            } else if !in_force(o, on) {
                outside.push(o);
                "OUTSIDE_INTERVAL"
            } else if differs(&series, &o.settlement_series) {
                siblings += 1;
                "SIBLING_SERIES"
            } else if differs(&event_class, &o.security_class) {
                class_variants += 1;
                "CLASS_VARIANT"
            } else if differs(&code, &o.official_code)
                || differs(&event_symbol, &o.symbol)
                || differs(&event_isin, &o.isin)
            {
                contradictions.push(o);
                "CONTRADICTION"
            } else {
                exact.push(o);
                "PROOF"
            };
            if role != "PROOF" {
                candidates.insert(identity_of(o));
            }
            examined.insert(
                o.evidence_id.clone(),
                reference(
                    &o.evidence_id,
                    role,
                    o.authority,
                    &o.provenance,
                    &o.valid_from,
                    &o.valid_to,
                ),
            );
        }

        // Step 3 · a contradiction explained by a non-overlapping dated record
        // of the same security is an unproven transition; a different security
        // under the same symbol is reuse.
        let mut plain_contradiction = false;
        let mut reused = false;
        for o in &contradictions {
            if differs(&event_isin, &o.isin) {
                isin_mismatch = true;
            }
            let explained: Vec<_> = outside
                .iter()
                .filter(|p| {
                    (differs(&event_isin, &o.isin) && shares(&event_isin, &p.isin))
                        || (differs(&event_symbol, &o.symbol) && shares(&event_symbol, &p.symbol))
                })
                .collect();
            if explained.is_empty() {
                plain_contradiction = true;
            } else if explained
                .iter()
                .any(|p| differs(&p.official_code, &o.official_code))
            {
                reused = true;
            } else {
                unverified_transition = true;
                push(
                    &mut blockers,
                    if differs(&event_isin, &o.isin) {
                        "ISIN_CHANGE_PROOF"
                    } else {
                        "SYMBOL_RENAME_PROOF"
                    },
                );
                push(
                    &mut missing,
                    "Dated official record linking the earlier and later identity",
                );
            }
        }

        // Step 4 · fold the in-force proof into one owner.
        let mut owner = Identity {
            exchange: exchange.clone(),
            official_code: None,
            symbol: None,
            isin: None,
            security_class: None,
            settlement_series: None,
            valid_from: chain_from,
            valid_to: chain_to,
        };
        let mut owners_conflict = false;
        let mut series_ambiguous = false;
        for o in &exact {
            let series_split = differs(&owner.settlement_series, &o.settlement_series);
            if differs(&owner.official_code, &o.official_code)
                || differs(&owner.symbol, &o.symbol)
                || differs(&owner.isin, &o.isin)
                || differs(&owner.security_class, &o.security_class)
                || series_split
            {
                if series_split {
                    series_ambiguous = true;
                } else {
                    owners_conflict = true;
                }
                continue;
            }
            owner.official_code = owner.official_code.or_else(|| o.official_code.clone());
            owner.symbol = owner.symbol.or_else(|| o.symbol.clone());
            owner.isin = owner.isin.or_else(|| o.isin.clone());
            owner.security_class = owner.security_class.or(o.security_class);
            owner.settlement_series = owner
                .settlement_series
                .or_else(|| o.settlement_series.clone());
            if o.valid_from > owner.valid_from {
                owner.valid_from = o.valid_from.clone();
            }
            if o.valid_to.is_some() && (owner.valid_to.is_none() || o.valid_to < owner.valid_to) {
                owner.valid_to = o.valid_to.clone();
            }
        }
        if symbol_chain_proven && owner.symbol.is_none() {
            owner.symbol = event_symbol.clone();
        }
        if owner.settlement_series.is_none() {
            owner.settlement_series = series.clone();
        }

        let code_proven = code.is_none() || owner.official_code.is_some();
        let symbol_proven = symbol.is_none() || owner.symbol.is_some();
        let isin_proven = isin.is_none() || owner.isin.is_some();
        let anchored = owner.official_code.is_some() || owner.isin.is_some();
        // Different ISINs under one code and symbol are one lineage awaiting
        // proof, not rival owners. Rival symbols or codes are.
        let distinct_candidate_codes: BTreeSet<_> = candidates
            .iter()
            .filter(|c| !differs(&series, &c.settlement_series))
            .filter_map(|c| c.official_code.clone())
            .collect();
        let distinct_candidate_symbols: BTreeSet<_> = candidates
            .iter()
            .filter(|c| !differs(&series, &c.settlement_series))
            .filter_map(|c| {
                // Names joined by dated official renames count once, as `None`.
                // Another name in the chain that carries a different ISIN may
                // be another company, so it still counts as a rival.
                let name = c.symbol.clone()?;
                let other_company = Some(&name) != symbol.as_ref()
                    && differs(&event_isin, &c.isin)
                    && differs(&isin, &c.isin);
                Some((!proven_names.contains(&name) || other_company).then_some(name))
            })
            .collect();
        // One code can carry both ordinary and partly paid shares. Those are
        // two securities even when no second symbol names the other one.
        let candidate_classes: BTreeSet<_> = candidates
            .iter()
            .filter(|c| !differs(&series, &c.settlement_series))
            .filter_map(|c| c.security_class)
            .collect();
        let partly_paid_rival =
            candidate_classes.len() > 1 && candidate_classes.contains(&SecurityClass::PartlyPaid);

        if class_variants > 0 {
            push(&mut blockers, "PARTLY_PAID_VS_ORDINARY");
        }
        if plain_contradiction || owners_conflict {
            conflict = true;
            push(&mut blockers, "OVERLAPPING_OWNERSHIP");
        }
        if reused {
            conflict = true;
            push(&mut blockers, "REUSED_SYMBOL");
        }
        if legacy_numeric && !(code_proven && anchored && !exact.is_empty()) {
            push(&mut blockers, "LEGACY_NUMERIC_CODE");
            push(
                &mut missing,
                "Dated official record of the security code owner on the effective date",
            );
        }
        if series_ambiguous {
            push(&mut blockers, "MULTIPLE_SETTLEMENT_SERIES");
        }
        if exact.is_empty() {
            if !outside.is_empty() {
                push(&mut blockers, "NO_RECORD_COVERS_DATE");
            }
            if undated_current {
                push(&mut blockers, "CURRENT_IDENTITY_ONLY");
            }
            if provenance_incomplete {
                push(&mut blockers, "PROVENANCE_INCOMPLETE");
                push(
                    &mut missing,
                    "Source reference, SHA-256, evidence date and row locator for the official record",
                );
            }
        }

        let next = if class_variants > 0 {
            reason = "The notice identifiers belong to a different security class on the effective date.".into();
            Status::SecurityClassMismatch
        } else if conflict {
            reason =
                "Official identity records disagree about the owner on the effective date.".into();
            Status::Conflicting
        } else if exact.is_empty() && siblings > 0 {
            reason =
                "Dated official evidence exists only for a different settlement series.".into();
            Status::SettlementSeriesMismatch
        } else if unverified_transition {
            reason = "A symbol or ISIN change affects the effective date and has no dated official link.".into();
            Status::UnverifiedTransition
        } else if series_ambiguous
            || (exact.is_empty()
                && (distinct_candidate_codes.len() > 1
                    || distinct_candidate_symbols.len() > 1
                    || partly_paid_rival))
        {
            if partly_paid_rival {
                push(&mut blockers, "PARTLY_PAID_VS_ORDINARY");
            }
            push(&mut blockers, "MULTIPLE_CANDIDATE_OWNERS");
            push(
                &mut missing,
                "Dated official record that identifies one owner on the effective date",
            );
            reason =
                "More than one security could own the notice identifiers on the effective date."
                    .into();
            Status::Ambiguous
        } else if exact.is_empty() || !(code_proven && symbol_proven && isin_proven && anchored) {
            if !code_proven {
                push(
                    &mut missing,
                    "Dated official record of the security code on the effective date",
                );
            }
            if !symbol_proven {
                push(
                    &mut missing,
                    "Dated official record of the trading symbol on the effective date",
                );
            }
            if !isin_proven || !anchored {
                push(
                    &mut missing,
                    "Dated official record of the ISIN on the effective date",
                );
            }
            reason = if exact.is_empty() && !symbol_chain_proven {
                "No dated official identity record covers the effective date.".into()
            } else {
                "Dated official evidence covers only part of the notice identity.".into()
            };
            Status::MissingEvidence
        } else {
            reason = format!(
                "Dated official evidence in force on {on} identifies one security for every notice identifier."
            );
            Status::Verified
        };
        if next == Status::Verified {
            resolved = Some(owner);
            candidates.clear();
        }
        status = Some(next);
    }

    let status = status.unwrap_or(Status::MissingEvidence);
    let primary_reason = match status {
        Status::Verified => "IDENTITY_VERIFIED",
        Status::MissingEvidence if blockers.iter().any(|b| b == "EX_DATE") => "EX_DATE",
        Status::MissingEvidence => "IDENTITY",
        Status::Ambiguous => "IDENTITY_AMBIGUOUS",
        Status::Conflicting if isin_mismatch => "ISIN_MISMATCH",
        Status::Conflicting => "IDENTITY_CONFLICT",
        Status::UnverifiedTransition => "IDENTITY_TRANSITION_UNVERIFIED",
        Status::SecurityClassMismatch => "SECURITY_CLASS_MISMATCH",
        Status::SettlementSeriesMismatch => "SETTLEMENT_SERIES_MISMATCH",
    };
    blockers.retain(|blocker| blocker != primary_reason);
    if status == Status::Verified {
        blockers.clear();
        missing.clear();
    }
    let (responsible_party, next_action, retry_trigger) = guidance(status);
    Determination {
        rule_version: RULE_VERSION.to_string(),
        status,
        primary_reason: primary_reason.to_string(),
        secondary_blockers: blockers,
        determination_reason: reason,
        responsible_party: responsible_party.to_string(),
        next_action: next_action.to_string(),
        retry_trigger: retry_trigger.to_string(),
        missing_evidence: missing,
        evidence_examined: examined.into_values().collect(),
        effective_date,
        claimed,
        resolved,
        candidates: candidates.into_iter().collect(),
        input_fingerprint,
        price_availability: NOT_ASSESSED.to_string(),
        financial_eligibility: NOT_ASSESSED.to_string(),
    }
}

#[cfg(test)]
mod tests;
