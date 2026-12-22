//! FIXTURE cases for CA-05. Prices, ratios and percentages are invented,
//! except that the CENTRLROAD wording follows the audit note for import
//! 32772 (a 1:1 ratio "at Rs 30 premium" with a dividend mention). Nothing
//! here establishes real terms, production correctness or Windows acceptance.
use super::*;

fn rights(purpose: &str) -> RightsInput {
    RightsInput {
        purpose_raw: purpose.to_string(),
        stored_ratio_num: None,
        stored_ratio_den: None,
        stored_issue_price: None,
        instrument: InstrumentKind::OrdinaryShare,
        identity_verified: true,
        cum_price: Some(100.0),
        cum_price_date: Some("2026-03-20".to_string()),
        offer_terms: None,
    }
}

fn offer(face: Option<f64>, premium: Option<f64>, price: Option<f64>) -> OfferTerms {
    OfferTerms {
        face_value: face,
        premium,
        issue_price: price,
        instalments: Vec::new(),
        official: true,
        reference: "FIXTURE letter of offer".to_string(),
    }
}

#[test]
fn centrlroad_premium_only_notice_cannot_reach_approval() {
    // Regression for import 32772: the stored 30 is the premium, not the price.
    let mut input = rights("Rights 1:1 @ premium Rs 30/- and Dividend 30%");
    input.stored_ratio_num = Some(1.0);
    input.stored_ratio_den = Some(1.0);
    input.stored_issue_price = Some(30.0);
    let v = verify_rights(&input);
    assert!(!v.terms_support_approval);
    assert!(v.blockers.contains(&RightsStatus::PremiumOnly));
    assert!(v.blockers.contains(&RightsStatus::MixedTerms));
    assert_eq!(v.source_terms.stated_premium, Some(30.0));
    assert_eq!(v.source_terms.established_issue_price, None);
    assert_eq!(v.source_terms.issue_price_basis, "NOT_ESTABLISHED");
    assert_eq!(
        v.source_terms.other_components,
        vec!["DIVIDEND".to_string()]
    );
    assert!(v.terp.is_none(), "no calculation from a premium alone");
    assert_eq!(v.financial_eligibility, "NOT_ASSESSED");

    // Without the dividend the premium is still not a price.
    let v = verify_rights(&rights("Rights 1:1 at a premium of Rs 30"));
    assert_eq!(v.status, RightsStatus::PremiumOnly);
    assert_eq!(v.primary_reason, "RIGHTS_PREMIUM_ONLY");
    assert!(v
        .explanation
        .contains("full issue price still needs verification"));
    assert!(v.terp.is_none());
}

#[test]
fn official_offer_terms_complete_a_premium_only_notice_and_expose_a_wrong_stored_price() {
    let mut input = rights("Rights 1:1 at a premium of Rs 30");
    input.stored_issue_price = Some(30.0);
    input.offer_terms = Some(offer(Some(10.0), Some(30.0), None));
    let v = verify_rights(&input);
    assert_eq!(v.source_terms.established_issue_price, Some(40.0));
    assert_eq!(v.source_terms.issue_price_basis, "OFFICIAL_OFFER_TERMS");
    // The stored 30 disagrees with the established 40 and is not used.
    assert_eq!(v.status, RightsStatus::StoredPriceMismatch);
    assert!(!v.terms_support_approval);
    let terp = v.terp.unwrap();
    assert_eq!(terp.issue_price, 40.0);

    input.stored_issue_price = Some(40.0);
    let v = verify_rights(&input);
    assert_eq!(v.status, RightsStatus::TermsVerified);
    assert!(v.terms_support_approval);

    // Terms that are not official are ignored.
    input.offer_terms.as_mut().unwrap().official = false;
    assert_eq!(verify_rights(&input).status, RightsStatus::PremiumOnly);
}

#[test]
fn the_terp_calculation_is_shown_and_reproducible() {
    let v = verify_rights(&rights("Rights 1:4 issue price Rs 80 per share"));
    assert_eq!(v.status, RightsStatus::TermsVerified);
    let terp = v.terp.unwrap();
    // (4 × 100 + 1 × 80) ÷ 5 = 96
    assert!((terp.terp - 96.0).abs() < 1e-9);
    assert!((terp.price_factor - 0.96).abs() < 1e-9);
    assert_eq!((terp.new_shares, terp.held_shares), (1.0, 4.0));
    assert!(terp.formula.contains("96.0000"));
    assert_eq!(terp.cum_price_date.as_deref(), Some("2026-03-20"));
    assert_eq!(v.source_terms.issue_price_basis, "NOTICE_ISSUE_PRICE");

    // Face value and premium both stated in the notice give the full price.
    let v = verify_rights(&rights("Rights 1:4 face value Rs 10 premium Rs 70"));
    assert_eq!(v.source_terms.established_issue_price, Some(80.0));
    assert_eq!(
        v.source_terms.issue_price_basis,
        "NOTICE_FACE_VALUE_PLUS_PREMIUM"
    );
    assert_eq!(v.status, RightsStatus::TermsVerified);

    // "At Rs 80" with no premium wording is an issue price.
    let v = verify_rights(&rights("Rights 1:4 @ Rs 80"));
    assert_eq!(v.source_terms.stated_issue_price, Some(80.0));
}

#[test]
fn ratio_direction_and_missing_terms_are_named() {
    let v = verify_rights(&rights("Rights issue price Rs 80"));
    assert_eq!(v.status, RightsStatus::MissingRatio);
    let v = verify_rights(&rights("Rights 1:4"));
    assert_eq!(v.status, RightsStatus::MissingIssuePrice);
    // More new shares than held, written only as a:b, is not assumed.
    let v = verify_rights(&rights("Rights 5:2 issue price Rs 80"));
    assert_eq!(v.status, RightsStatus::RatioDirectionUnconfirmed);
    // The same ratio worded with its direction is accepted.
    let v = verify_rights(&rights(
        "Rights 5 shares for every 2 held, issue price Rs 80",
    ));
    assert!(v.source_terms.ratio_direction_explicit);
    assert_eq!(
        (v.source_terms.new_shares, v.source_terms.held_shares),
        (Some(5.0), Some(2.0))
    );
    assert_eq!(v.status, RightsStatus::TermsVerified);
}

#[test]
fn entitlements_partly_paid_shares_and_instalments_are_held() {
    for kind in [
        InstrumentKind::RightsEntitlement,
        InstrumentKind::PartlyPaid,
    ] {
        let mut input = rights("Rights 1:4 issue price Rs 80");
        input.instrument = kind;
        let v = verify_rights(&input);
        assert_eq!(v.status, RightsStatus::UnsupportedInstrument);
        assert!(!v.terms_support_approval);
    }
    // Instalment wording without a full official schedule is incomplete.
    let mut input =
        rights("Rights 1:4 issue price Rs 80, Rs 20 on application, balance on first call");
    let v = verify_rights(&input);
    assert_eq!(v.status, RightsStatus::PaymentScheduleIncomplete);
    // A schedule that does not add up to the issue price is still incomplete.
    let mut terms = offer(None, None, Some(80.0));
    terms.instalments = vec![Instalment {
        label: "application".into(),
        amount: 20.0,
    }];
    input.offer_terms = Some(terms.clone());
    assert_eq!(
        verify_rights(&input).status,
        RightsStatus::PaymentScheduleIncomplete
    );
    terms.instalments.push(Instalment {
        label: "first call".into(),
        amount: 60.0,
    });
    input.offer_terms = Some(terms);
    assert_eq!(verify_rights(&input).status, RightsStatus::TermsVerified);
}

#[test]
fn identity_cum_price_and_dilution_are_required() {
    let mut input = rights("Rights 1:4 issue price Rs 80");
    input.identity_verified = false;
    assert_eq!(
        verify_rights(&input).status,
        RightsStatus::IdentityUnverified
    );
    let mut input = rights("Rights 1:4 issue price Rs 80");
    input.cum_price = None;
    let v = verify_rights(&input);
    assert_eq!(v.status, RightsStatus::MissingCumPrice);
    assert!(v.terp.is_none());
    let mut input = rights("Rights 1:4 issue price Rs 120");
    input.cum_price = Some(100.0);
    assert_eq!(verify_rights(&input).status, RightsStatus::NoDilution);
}

fn demerger(purpose: &str) -> DemergerInput {
    DemergerInput {
        purpose_raw: purpose.to_string(),
        ex_date: Some("2026-05-10".to_string()),
        entitlement_ratio: None,
        stored_factor: None,
        saved_factor: None,
        ordinary_equity: Some(true),
        identity_verified: true,
        observed_price_divisor: None,
        evidence: None,
    }
}

fn evidence(retained: Option<f64>, entities: &[(&str, Option<f64>)]) -> DemergerEvidence {
    DemergerEvidence {
        retained_percent: retained,
        resulting_entities: entities
            .iter()
            .map(|(name, percent)| ResultingEntity {
                name: name.to_string(),
                allocation_percent: *percent,
            })
            .collect(),
        effective_date: Some("2026-05-10".to_string()),
        official: true,
        reference: "FIXTURE company notice on cost apportionment".to_string(),
    }
}

#[test]
fn price_gap_or_entitlement_alone_stays_on_hold() {
    let v = verify_demerger(&demerger("Scheme of Arrangement - Demerger"));
    assert_eq!(v.status, DemergerStatus::NoEvidence);
    assert_eq!(v.proposed_price_factor, None);

    let mut input = demerger("Demerger");
    input.observed_price_divisor = Some(1.25);
    let v = verify_demerger(&input);
    assert_eq!(v.status, DemergerStatus::PriceGapOnly);
    assert_eq!(
        v.proposed_price_factor, None,
        "a price gap never supplies a factor"
    );
    assert!(!v.evidence_supports_approval);

    let mut input = demerger("Demerger 1:1");
    input.entitlement_ratio = Some((1.0, 1.0));
    let v = verify_demerger(&input);
    assert_eq!(v.status, DemergerStatus::EntitlementRatioOnly);
    assert_eq!(v.proposed_price_factor, None);

    // An implied factor already on the import row is a price gap, not evidence.
    let mut input = demerger("Demerger");
    input.stored_factor = Some(1.0);
    assert_eq!(verify_demerger(&input).status, DemergerStatus::PriceGapOnly);
}

#[test]
fn official_cost_split_reproduces_the_factor_for_several_entities() {
    let mut input = demerger("Demerger");
    input.evidence = Some(evidence(
        Some(62.5),
        &[("NEWCO A", Some(30.0)), ("NEWCO B", Some(7.5))],
    ));
    let v = verify_demerger(&input);
    assert_eq!(v.status, DemergerStatus::EvidenceComplete);
    assert_eq!(v.proposed_price_factor, Some(0.625));
    assert_eq!(v.expected_impact_percent, Some(-37.5));
    assert_eq!(v.resulting_entities.len(), 2);
    assert!(v.calculation.unwrap().contains("62.5%"));
    assert!(v.evidence_supports_approval);

    // Shares that do not add up to 100 propose nothing.
    input.evidence = Some(evidence(Some(62.5), &[("NEWCO A", Some(30.0))]));
    let v = verify_demerger(&input);
    assert_eq!(v.status, DemergerStatus::AllocationConflict);
    assert_eq!(v.proposed_price_factor, None);
    // A missing share for one entity is incomplete.
    input.evidence = Some(evidence(
        Some(62.5),
        &[("NEWCO A", Some(30.0)), ("NEWCO B", None)],
    ));
    assert_eq!(
        verify_demerger(&input).status,
        DemergerStatus::AllocationIncomplete
    );
    // Evidence for another date is not used.
    let mut other_date = evidence(Some(62.5), &[("NEWCO A", Some(37.5))]);
    other_date.effective_date = Some("2026-06-01".to_string());
    input.evidence = Some(other_date);
    let v = verify_demerger(&input);
    assert_eq!(v.status, DemergerStatus::EffectiveDateMismatch);
    assert_eq!(v.proposed_price_factor, None);
    // Evidence that is not official is ignored.
    let mut unofficial = evidence(Some(62.5), &[("NEWCO A", Some(37.5))]);
    unofficial.official = false;
    input.evidence = Some(unofficial);
    assert_eq!(verify_demerger(&input).status, DemergerStatus::NoEvidence);
}

#[test]
fn a_saved_factor_is_shown_and_never_rewritten() {
    let mut input = demerger("Demerger");
    input.saved_factor = Some(1.25);
    let v = verify_demerger(&input);
    assert_eq!(v.saved_price_factor, Some(0.8));
    assert!(v.historical_factor_preserved);
    assert_eq!(v.proposed_price_factor, None);
    assert!(!v.differs_from_saved);

    // With evidence the old and proposed values sit side by side.
    input.evidence = Some(evidence(Some(62.5), &[("NEWCO A", Some(37.5))]));
    let v = verify_demerger(&input);
    assert_eq!(v.saved_price_factor, Some(0.8));
    assert_eq!(v.proposed_price_factor, Some(0.625));
    assert!(v.differs_from_saved);
    assert!(v.historical_factor_preserved);
}

#[test]
fn other_schemes_and_unsupported_securities_follow_a_separate_policy() {
    for (purpose, policy) in [
        ("Reduction of Capital", "CAPITAL_REDUCTION"),
        ("Consolidation of Shares", "CONSOLIDATION"),
        ("Scheme of Amalgamation", "AMALGAMATION"),
        ("Income Distribution Rs 2 Per Unit", "UNIT_DISTRIBUTION"),
    ] {
        let v = verify_demerger(&demerger(purpose));
        assert_eq!(v.status, DemergerStatus::SeparatePolicy, "{purpose}");
        assert_eq!(v.separate_policy.as_deref(), Some(policy));
        assert_eq!(v.proposed_price_factor, None);
    }
    // The word "demerger" is not mistaken for a merger.
    assert_eq!(verify_demerger(&demerger("Demerger")).separate_policy, None);

    let mut input = demerger("Demerger");
    input.ordinary_equity = Some(false);
    input.evidence = Some(evidence(Some(62.5), &[("NEWCO A", Some(37.5))]));
    let v = verify_demerger(&input);
    assert_eq!(v.status, DemergerStatus::UnsupportedSecurity);
    assert_eq!(v.proposed_price_factor, None);
}

#[test]
fn verification_is_deterministic() {
    let r = rights("Rights 1:4 issue price Rs 80");
    assert_eq!(verify_rights(&r), verify_rights(&r));
    assert_eq!(
        verify_rights(&r).fingerprint,
        verify_rights(&r.clone()).fingerprint
    );
    let mut d = demerger("Demerger");
    d.evidence = Some(evidence(Some(62.5), &[("NEWCO A", Some(37.5))]));
    assert_eq!(verify_demerger(&d), verify_demerger(&d));
    let mut changed = d.clone();
    changed.evidence = Some(evidence(Some(60.0), &[("NEWCO A", Some(40.0))]));
    assert_ne!(
        verify_demerger(&d).fingerprint,
        verify_demerger(&changed).fingerprint
    );
}

#[test]
fn supplied_terms_file_is_parsed_strictly() {
    let rights_file = "kind,exchange,symbol,ex_date,source_reference,face_value,premium,issue_price,instalments\n\
        RIGHTS,nse,fixco,2026-03-23,FIXTURE letter of offer,10,30,,application=10;first call=30\n";
    let terms = parse_supplied_terms(rights_file).unwrap();
    assert_eq!(
        (
            terms.kind.as_str(),
            terms.exchange.as_str(),
            terms.symbol.as_str()
        ),
        ("RIGHTS", "NSE", "FIXCO")
    );
    let offer = terms.rights.unwrap();
    assert_eq!(
        (offer.face_value, offer.premium, offer.issue_price),
        (Some(10.0), Some(30.0), None)
    );
    assert_eq!(offer.instalments.len(), 2);
    assert!(terms.demerger.is_none());

    let demerger_file = "kind,exchange,symbol,ex_date,source_reference,retained_percent,entities\n\
        DEMERGER,BSE,FIXCO,2026-05-10,FIXTURE notice,62.5,NEWCO A=30;NEWCO B=7.5\n";
    let terms = parse_supplied_terms(demerger_file).unwrap();
    let evidence = terms.demerger.unwrap();
    assert_eq!(evidence.retained_percent, Some(62.5));
    assert_eq!(evidence.resulting_entities.len(), 2);
    assert_eq!(evidence.effective_date.as_deref(), Some("2026-05-10"));

    for (bad, why) in [
        ("kind,exchange,symbol,ex_date,source_reference\n", "no data row"),
        ("kind,exchange,symbol,ex_date,source_reference\nBONUS,NSE,A,2026-01-01,x\n", "not RIGHTS or DEMERGER"),
        ("kind,exchange,symbol,ex_date,source_reference\nRIGHTS,NSE,A,01-01-2026,x\n", "YYYY-MM-DD"),
        ("kind,exchange,symbol,ex_date\nRIGHTS,NSE,A,2026-01-01\n", "source_reference"),
        ("kind,exchange,symbol,ex_date,source_reference,issue_price\nRIGHTS,NSE,A,2026-01-01,x,abc\n", "positive number"),
        ("kind,exchange,symbol,ex_date,source_reference,entities\nDEMERGER,NSE,A,2026-01-01,x,NEWCO\n", "name=amount"),
        ("kind,exchange,symbol,ex_date,source_reference\nRIGHTS,NSE,A,2026-01-01,x\nRIGHTS,NSE,B,2026-01-01,x\n", "exactly one event"),
    ] {
        let error = parse_supplied_terms(bad).unwrap_err();
        assert!(error.contains(why), "{error} should mention {why}");
    }
}
