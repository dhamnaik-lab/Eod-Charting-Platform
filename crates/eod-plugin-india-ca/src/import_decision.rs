//! Stored import assessment only. Neither a scan nor this assessment grants approval.
use crate::{informational_closure, split_bonus_terms};
use serde::Serialize;

pub struct Facts<'a> {
    pub family: &'a str,
    pub purpose: &'a str,
    pub status: &'a str,
    pub parsed: bool,
    pub linked: bool,
    pub ledger_present: bool,
    pub identified: bool,
    pub inactive: bool,
    pub dated: bool,
    pub has_terms: bool,
    pub rights_terms: bool,
    /// A parsed, pending dividend from the NSE Fetch. Load & Validate checks it
    /// against the dividend approval rules; every other dividend stays on hold (B1).
    pub nse_dividend: bool,
    pub scan_status: Option<&'a str>,
    pub closes_observed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Assessment {
    pub policy_version: &'static str,
    pub outcome: &'static str,
    pub primary_reason: &'static str,
    pub secondary_blockers: Vec<&'static str>,
    pub owner: &'static str,
    pub next_action: &'static str,
    pub retry_trigger: &'static str,
    pub financial_eligibility: &'static str,
}

pub fn assess(f: Facts<'_>) -> Assessment {
    let mut holds = Vec::new();
    let mut add = |reason, owner, action, trigger| holds.push((reason, owner, action, trigger));
    let approved = f.status == "APPROVED";
    let closed = f.status == "CLOSED_INFORMATIONAL";
    let split_bonus = matches!(f.family, "SPLIT" | "BONUS");
    let outcome = if approved || f.linked {
        if f.linked && !f.ledger_present {
            add(
                "MISSING_LEDGER_ACTION",
                "Reviewer",
                "Check the missing adjustment in Approved history. Do not repeat approval.",
                "Reviewed ledger reconciliation",
            );
            "REVIEW"
        } else if approved && f.linked {
            add(
                "RECORDED_LINK",
                "Reviewer",
                "Inspect the original adjustment in Approved history.",
                "New conflicting evidence",
            );
            "LINKED"
        } else {
            add(
                "LINK_STATUS_CONFLICT",
                "Reviewer",
                "Compare the saved approval status and adjustment link. Do not repeat approval.",
                "Reviewed ledger reconciliation",
            );
            "REVIEW"
        }
    } else if closed
        || (f.family == "OTHER"
            && !f.has_terms
            && informational_closure::is_informational_purpose(f.purpose))
    {
        add(
            if closed {
                "CLOSED_NOTICE"
            } else {
                "NOTICE_ONLY"
            },
            "None",
            "No adjustment proposed.",
            "Revised official notice",
        );
        "INFORMATIONAL"
    } else {
        let held_dividend = f.family == "DIVIDEND" && !f.nse_dividend;
        let deferred = held_dividend
            || f.family == "DEMERGER"
            || f.inactive
            || (f.family == "RIGHTS" && (!f.parsed || !f.rights_terms));
        if held_dividend {
            add(
                "B1_DEFERRED",
                "Policy owner",
                "Leave the dividend pending. Price data alone cannot verify cash eligibility.",
                "Dividend verification enabled and evidence rechecked",
            );
        }
        if f.family == "DEMERGER" {
            add(
                "SCHEME_BASIS",
                "Reviewer",
                "Verify the scheme and allocation basis.",
                "Event-specific terms available",
            );
        }
        if f.family == "RIGHTS" && (!f.parsed || !f.rights_terms) {
            add(
                "RIGHTS_TERMS",
                "Reviewer",
                "Verify the entitlement ratio and full subscription price.",
                "Official terms available",
            );
        }
        if f.inactive {
            add(
                "INACTIVE_TARGET",
                "Identity reviewer",
                "Check the dated adjustment target in Identity & History.",
                "Verified active target",
            );
        }
        if f.status == "PENDING_ISIN_MISMATCH" {
            add(
                "ISIN_MISMATCH",
                "Identity reviewer",
                "Compare the event ISIN with dated identity history.",
                "ISIN conflict resolved",
            );
        }
        if !f.identified || f.status == "UNRESOLVED" {
            add(
                "IDENTITY",
                "Identity reviewer",
                "Check the official symbol and dated history.",
                "Verified event identity",
            );
        }
        if !f.dated {
            add(
                "EX_DATE",
                "Reviewer",
                "Check the official ex-date.",
                "Verified ex-date available",
            );
        }
        if split_bonus && split_bonus_terms::blocker(f.purpose).is_some() {
            add(
                "COMPONENT_TERMS",
                "Reviewer",
                "Check the security type and separate the official component terms.",
                "Verified component terms",
            );
        }
        if !f.parsed || f.family == "OTHER" || matches!(f.status, "UNSUPPORTED" | "NEEDS_REVIEW") {
            add(
                "CLASSIFICATION",
                "Reviewer",
                "Compare the official purpose with the recorded terms.",
                "Classification or terms verified",
            );
        }
        if (split_bonus || f.family == "RIGHTS") && !f.closes_observed {
            add(
                "PRICE_WINDOW",
                "Data operator",
                "Check the previous and ex-date prices in Bhavcopy.",
                "Both prices available",
            );
        }
        if split_bonus
            && f.scan_status
                .is_some_and(|s| !matches!(s, "MATCHED" | "NO_PRICE_DATA"))
        {
            add(
                "SCAN_REVIEW",
                "Reviewer",
                "Review the recorded price check against the official terms.",
                "New price or terms evidence",
            );
        }
        if deferred {
            "DEFERRED"
        } else if holds.is_empty() {
            holds.push((
                "VALIDATION_REQUIRED",
                "App",
                "Use Load & Validate before reviewing eligible actions.",
                "Current validation completed",
            ));
            "RECHECK"
        } else {
            "REVIEW"
        }
    };
    let (primary_reason, owner, next_action, retry_trigger) = holds[0];
    Assessment {
        policy_version: "CA_IMPORT_V1",
        outcome,
        primary_reason,
        secondary_blockers: holds[1..].iter().map(|h| h.0).collect(),
        owner,
        next_action,
        retry_trigger,
        financial_eligibility: "NOT_ASSESSED",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dividend<'a>() -> Facts<'a> {
        Facts {
            family: "DIVIDEND",
            purpose: "Dividend - Rs 2 Per Share",
            status: "PENDING",
            parsed: true,
            linked: false,
            ledger_present: false,
            identified: true,
            inactive: false,
            dated: true,
            has_terms: true,
            rights_terms: false,
            nse_dividend: true,
            scan_status: None,
            closes_observed: false,
        }
    }

    #[test]
    fn a_pending_nse_dividend_waits_for_load_and_validate_and_is_not_deferred() {
        let result = assess(dividend());
        assert_eq!(result.outcome, "RECHECK");
        assert_eq!(result.primary_reason, "VALIDATION_REQUIRED");
        assert_eq!(result.financial_eligibility, "NOT_ASSESSED");
    }

    #[test]
    fn every_other_dividend_stays_deferred_under_b1() {
        let result = assess(Facts {
            nse_dividend: false,
            ..dividend()
        });
        assert_eq!(result.outcome, "DEFERRED");
        assert_eq!(result.primary_reason, "B1_DEFERRED");
    }

    #[test]
    fn an_nse_dividend_of_an_inactive_company_stays_deferred() {
        let result = assess(Facts {
            inactive: true,
            ..dividend()
        });
        assert_eq!(result.outcome, "DEFERRED");
        assert_eq!(result.primary_reason, "INACTIVE_TARGET");
    }
}
