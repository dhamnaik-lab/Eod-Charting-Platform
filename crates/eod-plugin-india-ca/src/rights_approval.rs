//! Whether a rights notice may be approved (rights self-service, rule 5).
//!
//! `CA_RIGHTS_APPROVAL_V1` holds a rights notice until its terms are
//! established and saved, prices exist around the ex-date, and its security is
//! either verified by `CA_EVENT_DATE_IDENTITY_V2`, consistent with the local
//! records, or confirmed by the owner with a reason.
//!
//! The backend asks this at every approval and the Ready list shows the same
//! answer. "Ready" is permission to ask the owner, never an approval.
use serde::{Deserialize, Serialize};

use crate::event_date_identity::Status as IdentityStatus;
use crate::event_price_window::MAX_GAP_DAYS;
use crate::rights_demerger::{
    positive, rights_guidance, same, terp_calculation, ObservedPrices, OwnerTerms, RightsStatus,
    RightsVerification, TerpCalculation, PRICE_AGREEMENT,
};

pub const RIGHTS_APPROVAL_RULES_VERSION: &str = "CA_RIGHTS_APPROVAL_V1";

/// What the local records say about the security named in the notice.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct LocalIdentity {
    /// The identity stored on the notice row, which approval would use.
    pub exchange: String,
    pub symbol: Option<String>,
    pub isin: Option<String>,
    /// Symbols and ISINs the official notice itself states.
    pub notice_symbols: Vec<String>,
    pub notice_isins: Vec<String>,
    /// The instrument stored under the row's symbol; `None` when there is none.
    pub instrument: Option<LocalInstrument>,
    /// Saved symbol changes on or after the ex-date, as "OLD to NEW on date".
    pub later_symbol_changes: Vec<String>,
    /// Every ISIN on record for the symbol.
    pub isins_on_record: Vec<String>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct LocalInstrument {
    pub isin: Option<String>,
    pub bse_code: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetAside {
    pub reason: String,
    pub at: String,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ApprovalInput {
    pub set_aside: Option<SetAside>,
    /// The notice is matched to a local security.
    pub matched: bool,
    /// Ratio and issue price stored on the notice: what approval would use.
    pub stored: Option<(f64, f64, f64)>,
    pub parsed: bool,
    pub inactive: bool,
    pub ex_date: Option<String>,
    pub prices: Option<ObservedPrices>,
    pub identity: IdentityStatus,
    pub local: LocalIdentity,
    pub owner: Option<OwnerTerms>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ApprovalStatus {
    Ready,
    SetAside,
    Unmatched,
    TermsNeeded,
    NotSupported,
    InactiveSecurity,
    PricesMissing,
    NoAdjustment,
    CompanyUnconfirmed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum IdentityBasis {
    Verified,
    Consistent,
    OwnerConfirmed,
    Unconfirmed,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub code: String,
    pub passed: bool,
    pub detail: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RightsApproval {
    pub rules_version: String,
    pub ready: bool,
    pub status: ApprovalStatus,
    pub explanation: String,
    pub next_action: String,
    pub identity_basis: IdentityBasis,
    /// The checks behind "consistent with local records".
    pub company_checks: Vec<Check>,
    pub calculation: Option<TerpCalculation>,
    pub ex_date_open: Option<f64>,
    /// Date of the first bar on or after the ex-date.
    pub ex_bar_date: Option<String>,
    /// Ex-date open against the calculated price, in percent.
    pub price_difference_percent: Option<f64>,
    pub agrees_with_ex_date_price: Option<bool>,
}

impl RightsApproval {
    pub fn open_checks(&self) -> Vec<String> {
        self.company_checks
            .iter()
            .filter(|check| !check.passed)
            .map(|check| check.code.clone())
            .collect()
    }
}

fn upper(value: &Option<String>) -> Option<String> {
    value
        .as_deref()
        .map(|text| text.trim().to_ascii_uppercase())
        .filter(|text| !text.is_empty())
}

fn check(code: &str, passed: bool, ok: &str, problem: String) -> Check {
    Check {
        code: code.to_string(),
        passed,
        detail: if passed { ok.to_string() } else { problem },
    }
}

/// The five facts that make a security "consistent with local records".
fn company_checks(
    local: &LocalIdentity,
    identity: IdentityStatus,
    agreement: Option<(bool, f64)>,
    ex_bar_on_ex_date: bool,
) -> Vec<Check> {
    let symbol = upper(&local.symbol);
    let isin = upper(&local.isin);
    let instrument = local.instrument.as_ref();
    let instrument_isin = instrument.and_then(|i| upper(&i.isin));
    let instrument_code = instrument.and_then(|i| upper(&i.bse_code));
    let names = |value: &String| {
        let value = value.trim().to_ascii_uppercase();
        // A BSE notice names the share by its code, not by its symbol.
        Some(&value) == symbol.as_ref()
            || (local.exchange == "BSE" && Some(&value) == instrument_code.as_ref())
    };
    let other_isins: Vec<&String> = local
        .notice_isins
        .iter()
        .filter(|value| Some(value.trim().to_ascii_uppercase()) != instrument_isin)
        .collect();
    let (same_security, problem) = if instrument.is_none() {
        (
            false,
            "There is no local instrument under this symbol.".to_string(),
        )
    } else if let Some(other) = local.notice_symbols.iter().find(|value| !names(value)) {
        (
            false,
            format!(
                "The notice names {other}, the local record {}.",
                symbol.as_deref().unwrap_or("nothing")
            ),
        )
    } else if instrument_isin.is_none() {
        (
            false,
            "The local instrument has no ISIN to compare.".to_string(),
        )
    } else if let Some(other) = other_isins.first() {
        (
            false,
            format!(
                "The notice gives ISIN {other}, the local instrument has {}.",
                instrument_isin.as_deref().unwrap_or_default()
            ),
        )
    } else if isin != instrument_isin {
        (
            false,
            format!(
                "The notice is stored with ISIN {}, the local instrument has {}.",
                isin.as_deref().unwrap_or("none"),
                instrument_isin.as_deref().unwrap_or_default()
            ),
        )
    } else if local.notice_isins.is_empty() {
        (
            false,
            "The official notice states no ISIN, so it cannot be compared.".to_string(),
        )
    } else {
        (true, String::new())
    };
    let rival = !matches!(
        identity,
        IdentityStatus::Verified
            | IdentityStatus::MissingEvidence
            | IdentityStatus::UnverifiedTransition
    );
    vec![
        check(
            "SYMBOL_AND_ISIN",
            same_security,
            "The symbol and ISIN in the notice match the local instrument.",
            problem,
        ),
        check(
            "NO_LATER_SYMBOL_CHANGE",
            local.later_symbol_changes.is_empty(),
            "No symbol change is saved on or after the ex-date.",
            format!(
                "The symbol changed on or after the ex-date: {}.",
                local.later_symbol_changes.join("; ")
            ),
        ),
        check(
            "ONE_ISIN",
            local.isins_on_record.len() == 1,
            "Only one ISIN is on record for this symbol.",
            if local.isins_on_record.is_empty() {
                "No ISIN is on record for this symbol.".to_string()
            } else {
                format!(
                    "More than one ISIN is on record for this symbol: {}.",
                    local.isins_on_record.join(", ")
                )
            },
        ),
        check(
            "NO_RIVAL_SECURITY",
            !rival,
            "No other security claims this notice.",
            "More than one security could own this notice.".to_string(),
        ),
        check(
            "EX_DATE_PRICE",
            ex_bar_on_ex_date && agreement.is_some_and(|(agrees, _)| agrees),
            "The ex-date opening price is within 10% of the calculated price.",
            match agreement {
                _ if !ex_bar_on_ex_date => {
                    "There is no price on the ex-date itself to compare with.".to_string()
                }
                Some((_, percent)) => format!(
                    "The ex-date opening price is {:.1}% from the calculated price.",
                    percent.abs()
                ),
                None => {
                    "The ex-date price cannot be compared with a calculated price yet.".to_string()
                }
            },
        ),
    ]
}

/// What is wrong with the prices around the ex-date, if anything. The factor
/// rests on the close before it, so an old close must not stand in for a
/// missing one.
fn price_hold(input: &ApprovalInput) -> Option<String> {
    let Some(prices) = &input.prices else {
        return Some("There are no saved prices on both sides of the ex-date.".to_string());
    };
    let ex_date = input.ex_date.as_deref().unwrap_or_default();
    if prices.ex_date != ex_date {
        return Some(format!(
            "There is no saved price on the ex-date {ex_date}. The next one is of {}.",
            prices.ex_date
        ));
    }
    let day = |text: &str| chrono::NaiveDate::parse_from_str(text, "%Y-%m-%d").ok();
    let gap = day(ex_date)
        .zip(day(&prices.previous_date))
        .map(|(ex, previous)| (ex - previous).num_days());
    match gap {
        Some(days) if (1..=MAX_GAP_DAYS).contains(&days) => None,
        _ => Some(format!(
            "The last saved price before the ex-date is of {}, more than {MAX_GAP_DAYS} days earlier.",
            prices.previous_date
        )),
    }
}

/// The owner's confirmation counts only for the identity and the open checks
/// it was given for. A new doubt needs a new confirmation.
fn confirmation_holds(owner: Option<&OwnerTerms>, local: &LocalIdentity, open: &[String]) -> bool {
    owner
        .and_then(|terms| terms.company.as_ref())
        .is_some_and(|company| {
            !company.reason.trim().is_empty()
                && company.exchange == local.exchange
                && upper(&company.symbol) == upper(&local.symbol)
                && upper(&company.isin) == upper(&local.isin)
                && open.iter().all(|code| company.open_checks.contains(code))
        })
}

/// Terms that this form cannot complete: another component, another kind of
/// security, or instalments without their schedule.
pub fn unsupported(verification: &RightsVerification) -> Option<RightsStatus> {
    verification.blockers.iter().copied().find(|status| {
        matches!(
            status,
            RightsStatus::MixedTerms
                | RightsStatus::UnsupportedInstrument
                | RightsStatus::PaymentScheduleIncomplete
        )
    })
}

pub fn assess(verification: &RightsVerification, input: &ApprovalInput) -> RightsApproval {
    let source = &verification.source_terms;
    let terms_hold = verification.blockers.iter().copied().find(|status| {
        !matches!(
            status,
            // Asked again below, from the prices approval itself uses.
            RightsStatus::IdentityUnverified
                | RightsStatus::MissingCumPrice
                | RightsStatus::NoDilution
        )
    });
    let established = source
        .new_shares
        .zip(source.held_shares)
        .zip(source.established_issue_price);
    let stored = input.stored.filter(|(new, held, price)| {
        [*new, *held, *price]
            .iter()
            .all(|v| positive(Some(*v)).is_some())
    });
    let stored_as_established = matches!((stored, established), (Some((new, held, price)), Some(((n, h), p)))
        if same(new, n) && same(held, h) && same(price, p));

    let calculation = stored
        .zip(input.prices.as_ref())
        .and_then(|(terms, prices)| {
            terp_calculation(
                (terms.0, terms.1),
                terms.2,
                positive(Some(prices.previous_close))?,
                Some(prices.previous_date.clone()),
            )
        });
    let ex_date_open = input
        .prices
        .as_ref()
        .and_then(|prices| positive(Some(prices.ex_open)));
    let difference = calculation
        .as_ref()
        .zip(ex_date_open)
        .map(|(calculation, open)| open / calculation.terp - 1.0);
    let agreement =
        difference.map(|difference| (difference.abs() <= PRICE_AGREEMENT, difference * 100.0));
    let ex_bar_on_ex_date = input
        .prices
        .as_ref()
        .is_some_and(|prices| Some(&prices.ex_date) == input.ex_date.as_ref());

    let checks = company_checks(&input.local, input.identity, agreement, ex_bar_on_ex_date);
    let open: Vec<String> = checks
        .iter()
        .filter(|check| !check.passed)
        .map(|check| check.code.clone())
        .collect();
    let basis = if input.identity == IdentityStatus::Verified {
        IdentityBasis::Verified
    } else if open.is_empty() {
        IdentityBasis::Consistent
    } else if confirmation_holds(input.owner.as_ref(), &input.local, &open) {
        IdentityBasis::OwnerConfirmed
    } else {
        IdentityBasis::Unconfirmed
    };

    // The name of the button in Details, which changes once terms are saved.
    let button = if input.owner.is_some() {
        "Change the saved terms"
    } else {
        "Complete this notice"
    };
    let (status, explanation, next_action) = if let Some(aside) = &input.set_aside {
        (
            ApprovalStatus::SetAside,
            format!("Set aside, no official proof available: {}", aside.reason),
            "Reopen the notice when you find an official document.".to_string(),
        )
    } else if !input.matched {
        (
            ApprovalStatus::Unmatched,
            "The notice is not matched to a local company.".to_string(),
            "Match it in Identity & History first.".to_string(),
        )
    } else if let Some(status) = unsupported(verification) {
        let (_, explanation, _) = rights_guidance(status);
        (
            ApprovalStatus::NotSupported,
            explanation.to_string(),
            "This kind of notice cannot be completed here. It stays on hold.".to_string(),
        )
    } else if input.inactive {
        (
            ApprovalStatus::InactiveSecurity,
            "The symbol is delisted or inactive in the local records.".to_string(),
            "Check the symbol in Identity & History.".to_string(),
        )
    } else if let Some(status) = terms_hold {
        let (_, explanation, _) = rights_guidance(status);
        (
            ApprovalStatus::TermsNeeded,
            explanation.to_string(),
            format!("Choose {button}, check the terms and save them."),
        )
    } else if !stored_as_established || !input.parsed {
        (
            ApprovalStatus::TermsNeeded,
            "The terms are known but not saved on the notice yet.".to_string(),
            format!("Choose {button}, check the terms and save them."),
        )
    } else if let Some(problem) = price_hold(input) {
        (
            ApprovalStatus::PricesMissing,
            problem,
            "Add the missing quotations, then run Load & Validate.".to_string(),
        )
    } else if calculation
        .as_ref()
        .is_some_and(|c| c.issue_price >= c.cum_price)
    {
        let (_, explanation, _) = rights_guidance(RightsStatus::NoDilution);
        (
            ApprovalStatus::NoAdjustment,
            explanation.to_string(),
            "Check the terms. If they are right, nothing needs approving.".to_string(),
        )
    } else if basis == IdentityBasis::Unconfirmed {
        (
            ApprovalStatus::CompanyUnconfirmed,
            checks
                .iter()
                .filter(|check| !check.passed)
                .map(|check| check.detail.as_str())
                .collect::<Vec<_>>()
                .join(" "),
            format!("Choose {button} and give the reason why this notice belongs to this company."),
        )
    } else {
        (
            ApprovalStatus::Ready,
            match basis {
                IdentityBasis::Verified => "The company on the ex-date is verified.",
                IdentityBasis::Consistent => "Consistent with local records, not formally proven.",
                _ => "The company was confirmed by the owner.",
            }
            .to_string(),
            "Review the factor, then approve it in Approve Ready.".to_string(),
        )
    };
    RightsApproval {
        rules_version: RIGHTS_APPROVAL_RULES_VERSION.to_string(),
        ready: status == ApprovalStatus::Ready,
        status,
        explanation,
        next_action,
        identity_basis: basis,
        company_checks: checks,
        calculation,
        ex_date_open,
        ex_bar_date: input.prices.as_ref().map(|prices| prices.ex_date.clone()),
        price_difference_percent: agreement.map(|(_, percent)| percent),
        agrees_with_ex_date_price: agreement.map(|(agrees, _)| agrees),
    }
}

#[cfg(test)]
mod tests;
