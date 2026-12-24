//! Rights and demerger term verification (CA-05).
//!
//! `CA_RIGHTS_TERMS_V2` decides whether a rights notice states enough to
//! reproduce a theoretical ex-rights price, and shows that calculation. When
//! only the face value is missing it proposes one from a named official
//! source. A proposal is shown, never used: the notice stays on hold.
//! `CA_DEMERGER_EVIDENCE_V1` decides whether event-specific evidence supports
//! a demerger factor.
//!
//! Both are explanations. They approve nothing, never rewrite a saved factor,
//! and never take a factor from a price gap or an entitlement ratio alone.
use serde::{Deserialize, Serialize};

use crate::corporate_action_parsing::{normalize_text, normalized_dividend_marker_count};
use crate::event_date_identity::sha256_hex;

pub const RIGHTS_RULES_VERSION: &str = "CA_RIGHTS_TERMS_V2";
pub const DEMERGER_RULES_VERSION: &str = "CA_DEMERGER_EVIDENCE_V1";
const AMOUNT_TOLERANCE: f64 = 0.00005;
const PERCENT_TOLERANCE: f64 = 0.01;
/// How far the ex-date open may lie from the calculated price for a proposed
/// face value to count as plausible. A cross-check only, never a source.
pub(crate) const PRICE_AGREEMENT: f64 = 0.10;

pub(crate) fn positive(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v > 0.0)
}

pub fn same(left: f64, right: f64) -> bool {
    (left - right).abs() <= AMOUNT_TOLERANCE
}

/// The number that directly follows `marker` in upper-cased notice text,
/// allowing only currency words and punctuation in between.
fn number_after(upper: &str, marker: &str) -> Option<f64> {
    let start = upper.find(marker)? + marker.len();
    positive(leading_number(&upper[start..]))
}

/// Words that may stand between a term and its number.
const CONNECTING_WORDS: [&str; 8] = ["OF", "RS", "RE", "INR", "IS", "PER", "EQUITY", "SHARE"];

/// The number at the start of `rest`, after currency words and punctuation.
/// Zero is returned: "premium Rs 0" is a stated premium.
fn leading_number(rest: &str) -> Option<f64> {
    let skip = |text: &str| -> usize {
        text.len()
            - text
                .trim_start_matches(|c: char| {
                    c.is_whitespace() || matches!(c, '.' | '-' | ':' | '/' | '(' | '@' | '₹')
                })
                .len()
    };
    let mut rest = rest;
    loop {
        rest = &rest[skip(rest)..];
        let word = CONNECTING_WORDS.iter().find(|word| {
            rest.starts_with(**word)
                && !rest[word.len()..]
                    .chars()
                    .next()
                    .is_some_and(|c| c.is_ascii_alphabetic())
        });
        match word {
            Some(word) => rest = &rest[word.len()..],
            None => break,
        }
    }
    let digits: String = rest
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.')
        .collect();
    digits
        .trim_end_matches('.')
        .parse::<f64>()
        .ok()
        .filter(|value| value.is_finite())
}

/// Byte ranges of the alphabetic words in upper-cased notice text.
fn words(upper: &str) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut start = None;
    for (index, c) in upper.char_indices() {
        match (c.is_ascii_alphabetic(), start) {
            (true, None) => start = Some(index),
            (false, Some(from)) => {
                found.push((from, index));
                start = None;
            }
            _ => {}
        }
    }
    if let Some(from) = start {
        found.push((from, upper.len()));
    }
    found
}

fn is_premium_word(word: &str) -> bool {
    matches!(word, "PREMIUM" | "PREM" | "PRM")
}

fn has_premium_wording(upper: &str) -> bool {
    words(upper)
        .iter()
        .any(|&(from, to)| is_premium_word(&upper[from..to]))
}

/// The premium in the notice: "premium Rs 30", "Prem@Rs.44" or "Rs 30 premium".
fn premium_in(upper: &str) -> Option<f64> {
    let words = words(upper);
    let currency = |(a, b): (usize, usize)| matches!(&upper[a..b], "RS" | "RE" | "INR");
    words.iter().enumerate().find_map(|(index, &(from, to))| {
        if !is_premium_word(&upper[from..to]) {
            return None;
        }
        let after = leading_number(&upper[to..]);
        // "premium Rs 30" is the clearest form. In "face value Rs 10 premium
        // Rs 70" the number before the word belongs to the face value.
        let after_has_currency = words[index + 1..]
            .iter()
            .take_while(|&&(a, b)| CONNECTING_WORDS.contains(&&upper[a..b]))
            .any(|&word| currency(word));
        if after_has_currency && after.is_some() {
            return after;
        }
        // "Rs 30 premium": only a number with its currency word directly
        // before it, so the ratio in "1:5 @ premium" is never the premium.
        index
            .checked_sub(1)
            .map(|previous| words[previous])
            .filter(|&word| currency(word))
            .and_then(|(_, end)| leading_number(&upper[end..from]))
            .or(after)
    })
}

/// The premium the notice states. Rights "at par" carry none, so it is zero.
pub fn notice_premium(purpose: &str) -> Option<f64> {
    let upper = purpose.to_ascii_uppercase();
    premium_in(&upper).or_else(|| at_par(&upper).map(|_| 0.0))
}

/// "At par": the issue price is the face value. "Par value" names the face
/// value itself and says nothing about the price.
fn at_par(upper: &str) -> Option<usize> {
    let words = words(upper);
    words.iter().enumerate().find_map(|(index, &(from, to))| {
        let next = words.get(index + 1).map(|&(a, b)| &upper[a..b]);
        (&upper[from..to] == "PAR" && next != Some("VALUE")).then_some(to)
    })
}

/// The full issue price the notice states, or `None`. A number worded as a
/// premium is never a price.
pub(crate) fn issue_price_in(purpose: &str) -> Option<f64> {
    let upper = purpose.to_ascii_uppercase();
    ["ISSUE PRICE OF", "ISSUE PRICE", "PRICE OF", "PRICE RS"]
        .iter()
        .find_map(|marker| number_after(&upper, marker))
        .or_else(|| {
            if has_premium_wording(&upper) {
                return None;
            }
            at_par(&upper)
                .and_then(|end| positive(leading_number(&upper[end..])))
                .or_else(|| {
                    ["AT RS", "@ RS", "AT RE", "@ RE", "AT INR"]
                        .iter()
                        .find_map(|marker| number_after(&upper, marker))
                })
        })
}

/// True when the stored issue price is really the premium in the notice.
pub fn premium_stored_as_price(purpose: &str, stored: f64) -> bool {
    issue_price_in(purpose).is_none()
        && premium_in(&purpose.to_ascii_uppercase()).is_some_and(|premium| same(premium, stored))
}

// ---------------------------------------------------------------- rights --

/// Official offer terms taken from the offer document or an official record.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OfferTerms {
    pub face_value: Option<f64>,
    pub premium: Option<f64>,
    pub issue_price: Option<f64>,
    /// Amounts payable on application and on each later call.
    pub instalments: Vec<Instalment>,
    pub official: bool,
    pub reference: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Instalment {
    pub label: String,
    pub amount: f64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum InstrumentKind {
    OrdinaryShare,
    RightsEntitlement,
    PartlyPaid,
    Unknown,
}

/// Where a face value comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum FaceValueSource {
    /// NSE's own notice record, collected on or before the ex-date.
    NseNotice,
    /// The old face value of the first saved split after the ex-date.
    LaterSplit,
    /// The new face value of the last saved split before the ex-date.
    EarlierSplit,
    /// An official securities list. It gives the value on the list's date.
    SecuritiesList,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceValueFact {
    pub value: f64,
    pub source: FaceValueSource,
    pub reference: String,
    pub evidence_date: Option<String>,
}

/// Terms the owner saved for this notice from an official document. They stand
/// in for what the notice leaves out; they never approve anything.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerTerms {
    pub new_shares: f64,
    pub held_shares: f64,
    pub premium: Option<f64>,
    pub face_value: Option<f64>,
    /// Where the application found the face value. `None`: the owner typed it.
    pub face_value_source: Option<String>,
    pub issue_price: f64,
    /// Values the application did not know by itself, for example `RATIO`.
    pub typed: Vec<String>,
    pub document: Option<OwnerDocument>,
    /// Why the owner is sure which number is the new shares.
    pub ratio_reason: Option<String>,
    pub company: Option<CompanyConfirmation>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnerDocument {
    pub name: String,
    pub date: String,
}

/// The owner's statement that the notice belongs to this local security. It
/// covers exactly the identity and the open checks it was given for.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompanyConfirmation {
    pub reason: String,
    pub exchange: String,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    pub open_checks: Vec<String>,
}

/// Local bars around the ex-date. Not proven to belong to this security.
#[derive(Clone, Debug, PartialEq)]
pub struct ObservedPrices {
    pub previous_close: f64,
    pub previous_date: String,
    pub ex_open: f64,
    pub ex_date: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RightsInput {
    pub purpose_raw: String,
    pub stored_ratio_num: Option<f64>,
    pub stored_ratio_den: Option<f64>,
    pub stored_issue_price: Option<f64>,
    pub instrument: InstrumentKind,
    pub identity_verified: bool,
    /// Close of the verified security on the last trading day before the ex-date.
    pub cum_price: Option<f64>,
    pub cum_price_date: Option<String>,
    pub offer_terms: Option<OfferTerms>,
    pub owner_terms: Option<OwnerTerms>,
    /// Face values found in official sources, for a notice that states none.
    pub face_values: Vec<FaceValueFact>,
    pub observed: Option<ObservedPrices>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum RightsStatus {
    TermsVerified,
    PremiumOnly,
    MissingIssuePrice,
    FaceValueConflict,
    MissingRatio,
    RatioDirectionUnconfirmed,
    MixedTerms,
    PaymentScheduleIncomplete,
    UnsupportedInstrument,
    StoredPriceMismatch,
    IdentityUnverified,
    MissingCumPrice,
    NoDilution,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RightsSourceTerms {
    pub new_shares: Option<f64>,
    pub held_shares: Option<f64>,
    /// The notice words the direction ("for every"), not only "a:b".
    pub ratio_direction_explicit: bool,
    pub stated_premium: Option<f64>,
    pub stated_face_value: Option<f64>,
    pub stated_issue_price: Option<f64>,
    pub established_issue_price: Option<f64>,
    /// `NOTICE_ISSUE_PRICE`, `NOTICE_FACE_VALUE_PLUS_PREMIUM`,
    /// `NSE_FACE_VALUE_PLUS_PREMIUM`, `OFFICIAL_OFFER_TERMS`,
    /// `OWNER_CONFIRMED_TERMS` or `NOT_ESTABLISHED`.
    pub issue_price_basis: String,
    pub partly_paid_wording: bool,
    pub other_components: Vec<String>,
}

/// The theoretical ex-rights price and the factor it implies, for display.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TerpCalculation {
    pub cum_price: f64,
    pub cum_price_date: Option<String>,
    pub issue_price: f64,
    pub new_shares: f64,
    pub held_shares: f64,
    pub terp: f64,
    pub price_factor: f64,
    pub formula: String,
}

/// Terms the application could complete by itself. Shown for review only: it
/// never establishes the price, removes a hold or reaches approval.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RightsProposal {
    /// Every face value found. More than one value means they disagree.
    pub face_values: Vec<FaceValueFact>,
    pub issue_price: Option<f64>,
    pub calculation: Option<TerpCalculation>,
    /// The prior close is a verified quotation, not only a local bar.
    pub prior_close_verified: bool,
    pub ex_date_open: Option<f64>,
    /// Ex-date open against the calculated price, in percent.
    pub price_difference_percent: Option<f64>,
    pub agrees_with_ex_date_price: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RightsVerification {
    pub rules_version: String,
    pub status: RightsStatus,
    pub primary_reason: String,
    pub explanation: String,
    pub next_action: String,
    pub blockers: Vec<RightsStatus>,
    pub source_terms: RightsSourceTerms,
    pub terp: Option<TerpCalculation>,
    pub proposal: Option<RightsProposal>,
    /// `false` whenever any blocker stands. Advisory: the backend approval
    /// checks remain the gate.
    pub terms_support_approval: bool,
    pub financial_eligibility: String,
    pub fingerprint: String,
}

fn ratio_from_text(purpose: &str) -> (Option<(f64, f64)>, bool) {
    let upper = purpose.to_ascii_uppercase();
    // "3 for every 5", "3 rights shares for every 5 held".
    if let Some(position) = upper.find("FOR EVERY") {
        let before: Vec<f64> = upper[..position]
            .split(|c: char| !(c.is_ascii_digit() || c == '.'))
            .filter_map(|t| t.parse::<f64>().ok())
            .collect();
        let after = number_after(&upper[position..], "FOR EVERY");
        if let (Some(new), Some(held)) = (before.last().copied(), after) {
            if new > 0.0 && held > 0.0 {
                return (Some((new, held)), true);
            }
        }
    }
    let chars: Vec<char> = purpose.chars().collect();
    for (index, c) in chars.iter().enumerate() {
        if *c != ':' {
            continue;
        }
        let left = crate::corporate_action_parsing::read_number_left(&chars, index);
        let right = crate::corporate_action_parsing::read_number_right(&chars, index + 1);
        if let (Some(left), Some(right)) = (left, right) {
            if left > 0.0 && right > 0.0 {
                return (Some((left, right)), false);
            }
        }
    }
    (None, false)
}

pub(crate) fn rights_guidance(status: RightsStatus) -> (&'static str, &'static str, &'static str) {
    match status {
        RightsStatus::TermsVerified => (
            "RIGHTS_TERMS_VERIFIED",
            "The ratio and the full issue price are established, and the theoretical ex-rights price can be reproduced.",
            "Review the calculation. Approval stays an explicit owner action.",
        ),
        RightsStatus::PremiumOnly => (
            "RIGHTS_PREMIUM_ONLY",
            "The notice gives a premium. The full issue price still needs verification.",
            "View official terms and confirm the full issue price (face value plus premium).",
        ),
        RightsStatus::MissingIssuePrice => (
            "RIGHTS_ISSUE_PRICE_MISSING",
            "The notice does not state the issue price.",
            "View official terms and confirm the issue price.",
        ),
        RightsStatus::FaceValueConflict => (
            "RIGHTS_FACE_VALUE_CONFLICT",
            "The official sources give different face values for this share.",
            "Compare the face values shown and confirm the one in force on the ex-date.",
        ),
        RightsStatus::MissingRatio => (
            "RIGHTS_RATIO_MISSING",
            "The notice does not state the rights ratio.",
            "View official terms and confirm the ratio.",
        ),
        RightsStatus::RatioDirectionUnconfirmed => (
            "RIGHTS_RATIO_DIRECTION",
            "The ratio offers more new shares than shares held and the notice does not word its direction.",
            "View official terms and confirm which number is the new shares.",
        ),
        RightsStatus::MixedTerms => (
            "RIGHTS_MIXED_TERMS",
            "The notice mixes the rights issue with another component.",
            "Review each component separately against official terms.",
        ),
        RightsStatus::PaymentScheduleIncomplete => (
            "RIGHTS_PAYMENT_SCHEDULE",
            "The shares are payable in instalments and the full payment schedule is not established.",
            "View official terms and confirm every instalment.",
        ),
        RightsStatus::UnsupportedInstrument => (
            "RIGHTS_UNSUPPORTED_INSTRUMENT",
            "This security is a rights entitlement or a partly paid share, not the ordinary share.",
            "Held for separate review. No factor is proposed for this instrument.",
        ),
        RightsStatus::StoredPriceMismatch => (
            "RIGHTS_STORED_PRICE_MISMATCH",
            "The stored issue price differs from the issue price the terms establish.",
            "View official terms. The stored value is not used.",
        ),
        RightsStatus::IdentityUnverified => (
            "RIGHTS_IDENTITY_UNVERIFIED",
            "The security on the ex-date is not verified.",
            "Resolve event-date identity first.",
        ),
        RightsStatus::MissingCumPrice => (
            "RIGHTS_CUM_PRICE_MISSING",
            "No verified close before the ex-date is available.",
            "Check price coverage for the day before the ex-date.",
        ),
        RightsStatus::NoDilution => (
            "RIGHTS_NO_DILUTION",
            "The issue price is not below the price before the ex-date, so no downward adjustment follows.",
            "Review the terms. No factor is proposed.",
        ),
    }
}

/// The theoretical ex-rights price for `(new, held)` shares.
pub fn terp_calculation(
    (new, held): (f64, f64),
    price: f64,
    cum: f64,
    cum_date: Option<String>,
) -> Option<TerpCalculation> {
    let terp = (held * cum + new * price) / (held + new);
    (terp.is_finite() && terp > 0.0).then(|| TerpCalculation {
        cum_price: cum,
        cum_price_date: cum_date,
        issue_price: price,
        new_shares: new,
        held_shares: held,
        terp,
        price_factor: terp / cum,
        formula: format!(
            "({held} × {cum} + {new} × {price}) ÷ ({held} + {new}) = {terp:.4}; price factor {:.6}",
            terp / cum
        ),
    })
}

/// The proposal for a notice that states a premium, or "at par", but no price.
fn propose(input: &RightsInput, ratio: Option<(f64, f64)>, premium: f64) -> Option<RightsProposal> {
    let first = input.face_values.first()?.value;
    let agreed = input.face_values.iter().all(|fact| same(fact.value, first));
    // Rounded, so 1 + 3.86 is shown as 4.86.
    let issue_price = agreed.then_some(((first + premium) * 10_000.0).round() / 10_000.0);
    let verified = positive(input.cum_price).map(|close| (close, input.cum_price_date.clone()));
    let prior_close_verified = verified.is_some();
    let prior = verified.or_else(|| {
        let observed = input.observed.as_ref()?;
        Some((
            positive(Some(observed.previous_close))?,
            Some(observed.previous_date.clone()),
        ))
    });
    let calculation = match (ratio, issue_price, prior) {
        (Some(ratio), Some(price), Some((close, date))) => {
            terp_calculation(ratio, price, close, date)
        }
        _ => None,
    };
    let ex_date_open = input
        .observed
        .as_ref()
        .and_then(|observed| positive(Some(observed.ex_open)));
    let difference = calculation
        .as_ref()
        .zip(ex_date_open)
        .map(|(calculation, open)| open / calculation.terp - 1.0);
    let agrees = calculation
        .as_ref()
        .zip(difference)
        .map(|(c, difference)| c.issue_price < c.cum_price && difference.abs() <= PRICE_AGREEMENT);
    Some(RightsProposal {
        face_values: input.face_values.clone(),
        issue_price,
        calculation,
        prior_close_verified,
        ex_date_open,
        price_difference_percent: difference.map(|difference| difference * 100.0),
        agrees_with_ex_date_price: agrees,
    })
}

pub fn verify_rights(input: &RightsInput) -> RightsVerification {
    let upper = input.purpose_raw.to_ascii_uppercase();
    let normalized = normalize_text(&input.purpose_raw);
    let (text_ratio, direction_explicit) = ratio_from_text(&input.purpose_raw);
    let notice_ratio = text_ratio.or_else(|| {
        Some((
            positive(input.stored_ratio_num)?,
            positive(input.stored_ratio_den)?,
        ))
    });
    let owner = input.owner_terms.as_ref();
    let ratio = owner
        .map(|terms| (terms.new_shares, terms.held_shares))
        .or(notice_ratio);
    let differs_from_text = matches!((ratio, text_ratio), (Some(used), Some(text))
        if !(same(used.0, text.0) && same(used.1, text.1)));
    // The wording settles the direction only of the ratio it states.
    let direction_explicit = direction_explicit && !differs_from_text;

    let stated_premium = premium_in(&upper);
    let stated_face_value = ["FACE VALUE OF", "FACE VALUE", "FV"]
        .iter()
        .find_map(|marker| number_after(&upper, marker));
    // "Issue price" is explicit. "At Rs 40" counts only when no premium wording
    // could make that number the premium.
    let stated_issue_price = issue_price_in(&input.purpose_raw);

    let offer = input.offer_terms.as_ref().filter(|terms| terms.official);
    let offer_price = offer.and_then(|terms| {
        positive(terms.issue_price)
            .or_else(|| Some(positive(terms.face_value)? + positive(terms.premium)?))
    });
    let (established, basis) = if let Some(price) = offer_price {
        (Some(price), "OFFICIAL_OFFER_TERMS")
    } else if let Some(terms) = owner {
        (positive(Some(terms.issue_price)), "OWNER_CONFIRMED_TERMS")
    } else if let Some(price) = stated_issue_price {
        (Some(price), "NOTICE_ISSUE_PRICE")
    } else if let (Some(face), Some(premium)) = (stated_face_value, stated_premium) {
        (Some(face + premium), "NOTICE_FACE_VALUE_PLUS_PREMIUM")
    } else {
        (None, "NOT_ESTABLISHED")
    };
    // Rights "at par" carry no premium.
    let premium = stated_premium.or_else(|| at_par(&upper).map(|_| 0.0));
    let proposal = established
        .is_none()
        .then(|| propose(input, ratio, premium?))
        .flatten();
    let face_value_conflict = proposal.as_ref().is_some_and(|p| p.issue_price.is_none());
    // NSE's own face value, collected by the ex-date, was in force on it.
    let dated = input
        .face_values
        .iter()
        .any(|fact| fact.source == FaceValueSource::NseNotice);
    let (established, basis, proposal) = match proposal {
        Some(p) if dated && p.issue_price.is_some() => {
            (p.issue_price, "NSE_FACE_VALUE_PLUS_PREMIUM", None)
        }
        proposal => (established, basis, proposal),
    };

    let partly_paid_wording = [
        "PARTLY PAID",
        "PARTLY-PAID",
        "ON APPLICATION",
        "FIRST CALL",
        "CALL MONEY",
        "INSTALMENT",
        "INSTALLMENT",
    ]
    .iter()
    .any(|needle| upper.contains(needle));
    let mut other_components = Vec::new();
    if normalized_dividend_marker_count(&normalized) > 0 {
        other_components.push("DIVIDEND".to_string());
    }
    for (needle, name) in [
        ("BONUS", "BONUS"),
        ("SPLIT", "SPLIT"),
        ("SUB DIVISION", "SPLIT"),
        ("DEMERGER", "DEMERGER"),
    ] {
        if normalized.contains(needle) && !other_components.iter().any(|c| c == name) {
            other_components.push(name.to_string());
        }
    }
    // "/Div185%" beside the rights terms, which the marker count above misses.
    if words(&upper)
        .iter()
        .any(|&(from, to)| matches!(&upper[from..to], "DIV" | "DIVIDEND"))
        && !other_components.iter().any(|c| c == "DIVIDEND")
    {
        other_components.push("DIVIDEND".to_string());
    }
    if words(&upper).iter().any(|&(from, to)| {
        matches!(
            &upper[from..to],
            "WARRANT"
                | "WARRANTS"
                | "DEBENTURE"
                | "DEBENTURES"
                | "DEB"
                | "DEBS"
                | "DVR"
                | "NCD"
                | "NCDS"
                | "FCD"
                | "FCDS"
                | "PCD"
                | "PCDS"
                | "CCD"
                | "CCDS"
                | "OCD"
                | "OCDS"
                | "ZCCB"
                | "BOND"
                | "BONDS"
                | "PREFERENCE"
                | "CCPS"
                | "PCCPS"
                | "OCPS"
                | "CRPS"
                | "NCRPS"
        )
    }) {
        other_components.push("OTHER_SECURITY".to_string());
    }

    let mut blockers = Vec::new();
    if matches!(
        input.instrument,
        InstrumentKind::RightsEntitlement | InstrumentKind::PartlyPaid
    ) {
        blockers.push(RightsStatus::UnsupportedInstrument);
    }
    if !other_components.is_empty() {
        blockers.push(RightsStatus::MixedTerms);
    }
    if ratio.is_none() {
        blockers.push(RightsStatus::MissingRatio);
    }
    if let Some((new, held)) = ratio {
        let confirmed = owner.is_some_and(|terms| terms.ratio_reason.is_some());
        let unclear = (new > held && !direction_explicit) || differs_from_text;
        if unclear && offer.is_none() && !confirmed {
            blockers.push(RightsStatus::RatioDirectionUnconfirmed);
        }
    }
    if established.is_none() {
        blockers.push(if face_value_conflict {
            RightsStatus::FaceValueConflict
        } else if stated_premium.is_some() || has_premium_wording(&upper) {
            RightsStatus::PremiumOnly
        } else {
            RightsStatus::MissingIssuePrice
        });
    }
    if partly_paid_wording || offer.is_some_and(|terms| !terms.instalments.is_empty()) {
        let schedule_total: Option<f64> = offer
            .filter(|terms| !terms.instalments.is_empty())
            .map(|terms| terms.instalments.iter().map(|i| i.amount).sum());
        let complete = matches!((schedule_total, established), (Some(total), Some(price)) if same(total, price));
        if !complete {
            blockers.push(RightsStatus::PaymentScheduleIncomplete);
        }
    }
    if let (Some(price), Some(stored)) = (established, positive(input.stored_issue_price)) {
        if !same(price, stored) {
            blockers.push(RightsStatus::StoredPriceMismatch);
        }
    }
    if !input.identity_verified {
        blockers.push(RightsStatus::IdentityUnverified);
    }
    let cum = positive(input.cum_price);
    if cum.is_none() {
        blockers.push(RightsStatus::MissingCumPrice);
    }

    // The calculation is shown whenever its three inputs exist, so a reader
    // can reproduce it even while another blocker stands.
    let terp = match (ratio, established, cum) {
        (Some(ratio), Some(price), Some(cum)) => {
            terp_calculation(ratio, price, cum, input.cum_price_date.clone())
        }
        _ => None,
    };
    if let (Some(price), Some(cum)) = (established, cum) {
        if price >= cum {
            blockers.push(RightsStatus::NoDilution);
        }
    }

    let status = blockers
        .first()
        .copied()
        .unwrap_or(RightsStatus::TermsVerified);
    let (primary_reason, mut explanation, mut next_action) = rights_guidance(status);
    if matches!(
        status,
        RightsStatus::PremiumOnly | RightsStatus::MissingIssuePrice
    ) {
        if let Some(proposal) = &proposal {
            explanation = "The notice does not state the full issue price. The application found the face value in an official source and proposes the price below.";
            next_action = if proposal.agrees_with_ex_date_price == Some(true) {
                "Review the proposed terms and their source. They are not saved, and the notice stays on hold."
            } else {
                "Confirm the full issue price in the official terms. The proposed price was not confirmed by the ex-date price."
            };
        }
    }
    let source_terms = RightsSourceTerms {
        new_shares: ratio.map(|r| r.0),
        held_shares: ratio.map(|r| r.1),
        ratio_direction_explicit: direction_explicit,
        stated_premium,
        stated_face_value,
        stated_issue_price,
        established_issue_price: established,
        issue_price_basis: basis.to_string(),
        partly_paid_wording,
        other_components,
    };
    let fingerprint = sha256_hex(
        format!(
            "{RIGHTS_RULES_VERSION}\u{0}{}\u{0}{:?}\u{0}{:?}\u{0}{:?}\u{0}{:?}\u{0}{}\u{0}{}",
            serde_json::to_string(&source_terms).unwrap_or_default(),
            blockers,
            cum,
            input.cum_price_date,
            input.offer_terms.as_ref().map(|t| &t.reference),
            serde_json::to_string(&proposal).unwrap_or_default(),
            serde_json::to_string(&input.owner_terms).unwrap_or_default(),
        )
        .as_bytes(),
    );
    RightsVerification {
        rules_version: RIGHTS_RULES_VERSION.to_string(),
        status,
        primary_reason: primary_reason.to_string(),
        explanation: explanation.to_string(),
        next_action: next_action.to_string(),
        terms_support_approval: blockers.is_empty(),
        blockers,
        source_terms,
        terp,
        proposal,
        financial_eligibility: "NOT_ASSESSED".to_string(),
        fingerprint,
    }
}

// -------------------------------------------------------------- demerger --

/// Event-specific official evidence for a demerger.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemergerEvidence {
    /// Share of the pre-demerger cost that stays with this company, in percent.
    pub retained_percent: Option<f64>,
    pub resulting_entities: Vec<ResultingEntity>,
    pub effective_date: Option<String>,
    pub official: bool,
    pub reference: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResultingEntity {
    pub name: String,
    pub allocation_percent: Option<f64>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct DemergerInput {
    pub purpose_raw: String,
    pub ex_date: Option<String>,
    pub entitlement_ratio: Option<(f64, f64)>,
    /// Factor on the import row, if any (often implied from prices).
    pub stored_factor: Option<f64>,
    /// Factor of the saved adjustment, when the event was approved earlier.
    pub saved_factor: Option<f64>,
    pub ordinary_equity: Option<bool>,
    pub identity_verified: bool,
    /// A price gap was observed around the ex-date.
    pub observed_price_divisor: Option<f64>,
    pub evidence: Option<DemergerEvidence>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum DemergerStatus {
    EvidenceComplete,
    NoEvidence,
    PriceGapOnly,
    EntitlementRatioOnly,
    AllocationIncomplete,
    AllocationConflict,
    EffectiveDateMismatch,
    UnsupportedSecurity,
    IdentityUnverified,
    SeparatePolicy,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DemergerVerification {
    pub rules_version: String,
    pub status: DemergerStatus,
    pub primary_reason: String,
    pub explanation: String,
    pub next_action: String,
    pub blockers: Vec<DemergerStatus>,
    /// The factor already saved for this event. It is never changed here.
    pub saved_price_factor: Option<f64>,
    /// Factor supported by the evidence, when the evidence is complete.
    pub proposed_price_factor: Option<f64>,
    pub calculation: Option<String>,
    /// Change of earlier prices under the proposed factor, in percent.
    pub expected_impact_percent: Option<f64>,
    /// Set when a saved factor exists and the evidence supports another value.
    pub differs_from_saved: bool,
    pub historical_factor_preserved: bool,
    pub evidence_source: Option<String>,
    pub resulting_entities: Vec<ResultingEntity>,
    /// Which separate policy applies, when this is not a demerger.
    pub separate_policy: Option<String>,
    pub evidence_supports_approval: bool,
    pub financial_eligibility: String,
    pub fingerprint: String,
}

fn separate_policy(normalized: &str) -> Option<&'static str> {
    [
        ("CAPITAL REDUCTION", "CAPITAL_REDUCTION"),
        ("REDUCTION OF CAPITAL", "CAPITAL_REDUCTION"),
        ("CONSOLIDATION", "CONSOLIDATION"),
        ("AMALGAMATION", "AMALGAMATION"),
        ("MERGER", "AMALGAMATION"),
        ("PER UNIT", "UNIT_DISTRIBUTION"),
        ("INCOME DISTRIBUTION", "UNIT_DISTRIBUTION"),
    ]
    .iter()
    .find(|(needle, _)| {
        // "DEMERGER" contains "MERGER": only a standalone merger counts.
        if *needle == "MERGER" {
            normalized.split_whitespace().any(|t| t == "MERGER")
        } else {
            normalized.contains(needle)
        }
    })
    .map(|(_, policy)| *policy)
}

fn demerger_guidance(status: DemergerStatus) -> (&'static str, &'static str, &'static str) {
    match status {
        DemergerStatus::EvidenceComplete => (
            "DEMERGER_EVIDENCE_COMPLETE",
            "Official evidence gives the cost split, so the factor can be reproduced.",
            "Review the old and proposed values. Approval or correction stays an explicit owner action.",
        ),
        DemergerStatus::NoEvidence => (
            "DEMERGER_NO_EVIDENCE",
            "No event-specific official evidence of the cost split is on file.",
            "View official evidence, or supply the official terms for preview.",
        ),
        DemergerStatus::PriceGapOnly => (
            "DEMERGER_PRICE_GAP_ONLY",
            "Only a price gap around the ex-date is known. A price gap cannot supply the cost split.",
            "Kept on hold. View official evidence.",
        ),
        DemergerStatus::EntitlementRatioOnly => (
            "DEMERGER_ENTITLEMENT_ONLY",
            "Only the share entitlement ratio is known. It does not give the cost split.",
            "Kept on hold. View official evidence.",
        ),
        DemergerStatus::AllocationIncomplete => (
            "DEMERGER_ALLOCATION_INCOMPLETE",
            "The evidence does not give the cost share of every resulting company.",
            "View official evidence and complete the cost split.",
        ),
        DemergerStatus::AllocationConflict => (
            "DEMERGER_ALLOCATION_CONFLICT",
            "The cost shares in the evidence do not add up to 100 percent.",
            "View official evidence. No factor is proposed.",
        ),
        DemergerStatus::EffectiveDateMismatch => (
            "DEMERGER_DATE_MISMATCH",
            "The evidence is for a different effective date.",
            "View official evidence and confirm the effective date.",
        ),
        DemergerStatus::UnsupportedSecurity => (
            "DEMERGER_UNSUPPORTED_SECURITY",
            "The security is not an ordinary equity share.",
            "Held for separate review.",
        ),
        DemergerStatus::IdentityUnverified => (
            "DEMERGER_IDENTITY_UNVERIFIED",
            "The security on the effective date is not verified.",
            "Resolve event-date identity first.",
        ),
        DemergerStatus::SeparatePolicy => (
            "DEMERGER_SEPARATE_POLICY",
            "This notice is a capital reduction, consolidation, amalgamation or unit distribution, which follows a separate policy.",
            "Held for review under its own policy.",
        ),
    }
}

pub fn verify_demerger(input: &DemergerInput) -> DemergerVerification {
    let normalized = normalize_text(&input.purpose_raw);
    let policy = separate_policy(&normalized);
    let evidence = input.evidence.as_ref().filter(|e| e.official);
    let mut blockers = Vec::new();
    if policy.is_some() {
        blockers.push(DemergerStatus::SeparatePolicy);
    }
    if input.ordinary_equity == Some(false) {
        blockers.push(DemergerStatus::UnsupportedSecurity);
    }

    let mut proposed = None;
    let mut calculation = None;
    match evidence {
        None => blockers.push(
            if input.observed_price_divisor.is_some() || positive(input.stored_factor).is_some() {
                DemergerStatus::PriceGapOnly
            } else if input.entitlement_ratio.is_some() {
                DemergerStatus::EntitlementRatioOnly
            } else {
                DemergerStatus::NoEvidence
            },
        ),
        Some(evidence) => {
            if let (Some(evidence_date), Some(ex_date)) = (&evidence.effective_date, &input.ex_date)
            {
                if evidence_date != ex_date {
                    blockers.push(DemergerStatus::EffectiveDateMismatch);
                }
            }
            let allocations: Vec<Option<f64>> = evidence
                .resulting_entities
                .iter()
                .map(|e| positive(e.allocation_percent))
                .collect();
            let retained = positive(evidence.retained_percent);
            if retained.is_none()
                || evidence.resulting_entities.is_empty()
                || allocations.iter().any(|a| a.is_none())
            {
                blockers.push(DemergerStatus::AllocationIncomplete);
            } else if let Some(retained) = retained {
                let total: f64 = retained + allocations.iter().flatten().sum::<f64>();
                if (total - 100.0).abs() > PERCENT_TOLERANCE || retained >= 100.0 {
                    blockers.push(DemergerStatus::AllocationConflict);
                } else {
                    proposed = Some(retained / 100.0);
                    calculation = Some(format!(
                        "Cost retained {retained}% of 100% → earlier prices × {:.6}",
                        retained / 100.0
                    ));
                }
            }
        }
    }
    if !input.identity_verified {
        blockers.push(DemergerStatus::IdentityUnverified);
    }
    if !blockers.is_empty() {
        // No factor is proposed while any blocker stands.
        proposed = None;
        calculation = None;
    }

    let status = blockers
        .first()
        .copied()
        .unwrap_or(DemergerStatus::EvidenceComplete);
    let (primary_reason, explanation, next_action) = demerger_guidance(status);
    let saved = positive(input.saved_factor).map(|factor| 1.0 / factor);
    let differs = matches!((saved, proposed), (Some(saved), Some(proposed)) if (saved - proposed).abs() > 0.000001);
    let fingerprint = sha256_hex(
        format!(
            "{DEMERGER_RULES_VERSION}\u{0}{normalized}\u{0}{:?}\u{0}{:?}\u{0}{:?}\u{0}{}",
            blockers,
            proposed,
            saved,
            serde_json::to_string(&input.evidence).unwrap_or_default(),
        )
        .as_bytes(),
    );
    DemergerVerification {
        rules_version: DEMERGER_RULES_VERSION.to_string(),
        status,
        primary_reason: primary_reason.to_string(),
        explanation: explanation.to_string(),
        next_action: next_action.to_string(),
        evidence_supports_approval: blockers.is_empty(),
        blockers,
        saved_price_factor: saved,
        proposed_price_factor: proposed,
        calculation,
        expected_impact_percent: proposed.map(|factor| (factor - 1.0) * 100.0),
        differs_from_saved: differs,
        historical_factor_preserved: true,
        evidence_source: evidence.map(|e| e.reference.clone()),
        resulting_entities: evidence
            .map(|e| e.resulting_entities.clone())
            .unwrap_or_default(),
        separate_policy: policy.map(str::to_string),
        financial_eligibility: "NOT_ASSESSED".to_string(),
        fingerprint,
    }
}

// ------------------------------------------------- supplied official terms --

/// Terms read from a user-supplied official terms file (CA-05C). The
/// application cannot confirm where a supplied file came from, so the result
/// is a preview and is never stored by these rules.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SuppliedTerms {
    pub kind: String,
    pub exchange: String,
    pub symbol: String,
    pub ex_date: String,
    pub source_reference: String,
    pub rights: Option<OfferTerms>,
    pub demerger: Option<DemergerEvidence>,
}

fn parse_pairs(value: &str) -> Result<Vec<(String, f64)>, String> {
    value
        .split(';')
        .map(str::trim)
        .filter(|part| !part.is_empty())
        .map(|part| {
            let (name, amount) = part
                .split_once('=')
                .ok_or_else(|| format!("'{part}' is not in name=amount form."))?;
            let amount = amount
                .trim()
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v > 0.0)
                .ok_or_else(|| format!("'{part}' does not give a positive amount."))?;
            Ok((name.trim().to_string(), amount))
        })
        .collect()
}

/// Parse a one-event official terms file. Columns: `kind` (RIGHTS or
/// DEMERGER), `exchange`, `symbol`, `ex_date`, `source_reference`, then for
/// rights `face_value`, `premium`, `issue_price`, `instalments`
/// (`label=amount;…`), and for a demerger `retained_percent`, `entities`
/// (`name=percent;…`). Anything unreadable is an error; nothing is guessed.
pub fn parse_supplied_terms(csv_text: &str) -> Result<SuppliedTerms, String> {
    let mut reader = csv::ReaderBuilder::new()
        .trim(csv::Trim::All)
        .from_reader(csv_text.as_bytes());
    let headers = reader.headers().map_err(|e| e.to_string())?.clone();
    let mut records = reader.records();
    let record = records
        .next()
        .ok_or("The terms file has no data row.")?
        .map_err(|e| e.to_string())?;
    if records.next().is_some() {
        return Err("The terms file must describe exactly one event.".into());
    }
    let field = |name: &str| -> Option<String> {
        headers
            .iter()
            .position(|h| h.eq_ignore_ascii_case(name))
            .and_then(|i| record.get(i))
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_string)
    };
    let required = |name: &str| field(name).ok_or_else(|| format!("Column '{name}' is required."));
    let number = |name: &str| -> Result<Option<f64>, String> {
        match field(name) {
            None => Ok(None),
            Some(text) => text
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(Some)
                .ok_or_else(|| format!("Column '{name}' is not a positive number.")),
        }
    };
    let kind = required("kind")?.to_ascii_uppercase();
    let ex_date = required("ex_date")?;
    if chrono::NaiveDate::parse_from_str(&ex_date, "%Y-%m-%d").is_err() {
        return Err("Column 'ex_date' must be a date in YYYY-MM-DD form.".into());
    }
    let source_reference = required("source_reference")?;
    let (rights, demerger) = match kind.as_str() {
        "RIGHTS" => (
            Some(OfferTerms {
                face_value: number("face_value")?,
                premium: number("premium")?,
                issue_price: number("issue_price")?,
                instalments: parse_pairs(&field("instalments").unwrap_or_default())?
                    .into_iter()
                    .map(|(label, amount)| Instalment { label, amount })
                    .collect(),
                official: true,
                reference: source_reference.clone(),
            }),
            None,
        ),
        "DEMERGER" => (
            None,
            Some(DemergerEvidence {
                retained_percent: number("retained_percent")?,
                resulting_entities: parse_pairs(&field("entities").unwrap_or_default())?
                    .into_iter()
                    .map(|(name, percent)| ResultingEntity {
                        name,
                        allocation_percent: Some(percent),
                    })
                    .collect(),
                effective_date: Some(ex_date.clone()),
                official: true,
                reference: source_reference.clone(),
            }),
        ),
        other => return Err(format!("Kind '{other}' is not RIGHTS or DEMERGER.")),
    };
    Ok(SuppliedTerms {
        kind,
        exchange: required("exchange")?.to_ascii_uppercase(),
        symbol: required("symbol")?.to_ascii_uppercase(),
        ex_date,
        source_reference,
        rights,
        demerger,
    })
}

#[cfg(test)]
mod tests;
