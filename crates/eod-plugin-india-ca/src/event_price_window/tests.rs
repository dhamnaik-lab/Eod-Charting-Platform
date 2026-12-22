//! CA-02B regression scenarios.
//!
//! Synthetic fixtures labelled `FIXTURE`. Symbols and codes come from the
//! documented cases; dates, prices, intervals and digests are representative
//! only. Nothing here is official evidence or proves actual ownership.

use super::*;
use crate::event_date_identity::{
    determine, settlement_series_for, Authority, Claim, Input as IdentityInput,
};

fn provenance(row: &str) -> Provenance {
    Provenance {
        source: "FIXTURE_OFFICIAL_MASTER".into(),
        source_id: "fixture://ca-02b/identity-master".into(),
        reference: "fixture://ca-02b/identity-master.csv".into(),
        sha256: sha256_hex(row.as_bytes()),
        evidence_date: "2026-12-22".into(),
        row_locator: format!("row:{row}"),
    }
}

fn master(
    id: &str,
    code: &str,
    symbol: &str,
    isin: Option<&str>,
    from: &str,
    to: Option<&str>,
) -> Observation {
    Observation {
        evidence_id: id.into(),
        authority: Authority::OfficialExchange,
        exchange: "BSE".into(),
        official_code: Some(code.into()),
        symbol: Some(symbol.into()),
        isin: isin.map(Into::into),
        security_class: None,
        settlement_series: Some(settlement_series_for("BSE", symbol, None).into()),
        valid_from: Some(from.into()),
        valid_to: to.map(Into::into),
        provenance: Some(provenance(id)),
    }
}

fn q(route: &str, date: &str, open: f64, close: f64) -> Quotation {
    Quotation {
        route: route.into(),
        date: date.into(),
        open,
        high: open.max(close) + 1.0,
        low: open.min(close) - 1.0,
        close,
        volume: 1000,
        source: "FIXTURE_EOD".into(),
        reference: format!("fixture://eod/BSE/{route}.eod"),
    }
}

fn terms(divisor: Option<f64>) -> ActionTerms {
    ActionTerms {
        supported: true,
        mixed: false,
        expected_price_divisor: divisor,
    }
}

fn case(
    code: Option<&str>,
    symbol: &str,
    on: &str,
    records: Vec<Observation>,
    used: Option<&str>,
    terms: ActionTerms,
    quotations: Vec<Quotation>,
) -> Resolution {
    let identity = determine(&IdentityInput {
        claim: Claim {
            exchange: "BSE".into(),
            symbol: Some(symbol.into()),
            official_code: code.map(Into::into),
            effective_date: Some(on.into()),
            ..Claim::default()
        },
        observations: records.clone(),
        transitions: vec![],
    });
    let result = resolve(&Input {
        identity,
        route_evidence: records,
        used_route: used.map(Into::into),
        terms,
        quotations,
        suspensions: vec![],
    });
    assert_eq!(result.rule_version, RULE_VERSION);
    assert_eq!(result.financial_eligibility, "NOT_ASSESSED");
    assert!(!result.next_action.is_empty() && !result.retry_trigger.is_empty());
    if result.status != Status::VerifiedPriceRoute && result.status != Status::PriceDiscrepancy {
        assert!(
            result.previous.is_none()
                || result.ex.is_none()
                || result.observed_price_divisor.is_none()
        );
    }
    result
}

fn code_507912() -> Vec<Observation> {
    vec![
        master(
            "lkpfin",
            "507912",
            "LKPFIN",
            None,
            "2001-01-01",
            Some("2026-03-06"),
        ),
        master("gyftr", "507912", "GYFTR", None, "2026-03-06", None),
    ]
}

#[test]
fn legacy_code_507912_joins_lkpfin_and_gyftr_only_through_dated_proof() {
    let bars = vec![
        q("LKPFIN", "2026-03-05", 400.0, 410.0),
        q("GYFTR", "2026-03-06", 205.0, 207.0),
    ];
    let verified = case(
        None,
        "507912",
        "2026-03-06",
        code_507912(),
        Some("507912"),
        terms(Some(2.0)),
        bars.clone(),
    );
    assert_eq!(verified.status, Status::VerifiedPriceRoute);
    assert_eq!(verified.previous.as_ref().unwrap().route, "LKPFIN");
    assert_eq!(verified.ex.as_ref().unwrap().route, "GYFTR");
    assert_eq!(verified.verified_routes, vec!["GYFTR", "LKPFIN"]);
    assert_eq!(verified.observed_price_divisor, Some(2.0));

    // Without dated proof the same bars and the same price move prove nothing.
    let unproven = case(
        None,
        "507912",
        "2026-03-06",
        vec![],
        Some("507912"),
        terms(Some(2.0)),
        bars.clone(),
    );
    assert_eq!(unproven.status, Status::MissingIdentificationEvidence);
    assert!(unproven.previous.is_none() && unproven.ex.is_none());
    assert!(unproven.verified_routes.is_empty());

    // Two undated local owners are rival candidates, not a route.
    let mut locals = code_507912();
    for o in &mut locals {
        o.authority = Authority::LocalRecord;
        o.valid_from = None;
        o.valid_to = None;
        o.provenance = None;
    }
    let rival = case(
        None,
        "507912",
        "2026-03-06",
        locals,
        None,
        terms(None),
        bars,
    );
    assert_eq!(rival.status, Status::MultiplePossibleOwners);
    assert_eq!(rival.primary_reason, "IDENTITY_AMBIGUOUS");
}

#[test]
fn incorrect_route_and_cross_instrument_bars_are_never_borrowed() {
    // The default named history predates the verified owner's interval.
    let records = vec![master("gyftr", "507912", "GYFTR", None, "2026-03-06", None)];
    let bars = vec![
        q("GYFTR", "2026-03-05", 50.0, 51.0),
        q("GYFTR", "2026-03-06", 205.0, 207.0),
        q("507912", "2026-03-05", 400.0, 410.0),
    ];
    let wrong = case(
        None,
        "507912",
        "2026-03-06",
        records.clone(),
        Some("GYFTR"),
        terms(None),
        bars.clone(),
    );
    assert_eq!(wrong.status, Status::IncorrectPriceRoute);
    assert!(wrong
        .secondary_blockers
        .contains(&"OTHER_INSTRUMENT_BARS_EXCLUDED".to_string()));
    assert_eq!(
        wrong
            .routes_examined
            .iter()
            .find(|r| r.route == "GYFTR")
            .unwrap()
            .ownership,
        "MIXED"
    );

    // Reading the official code history instead gives the verified window.
    let right = case(
        None,
        "507912",
        "2026-03-06",
        records,
        Some("507912"),
        terms(None),
        bars,
    );
    assert_eq!(right.status, Status::VerifiedPriceRoute);
    assert_eq!(right.previous.unwrap().close, 410.0);
}

fn single(symbol: &str, code: &str) -> Vec<Observation> {
    vec![master(
        symbol,
        code,
        symbol,
        Some("INE000A01010"),
        "2015-01-01",
        None,
    )]
}

#[test]
fn dharti_price_discrepancy_is_reported_not_forced() {
    let result = case(
        Some("500010"),
        "DHARTI",
        "2026-12-12",
        single("DHARTI", "500010"),
        Some("DHARTI"),
        terms(Some(2.0)),
        vec![
            q("DHARTI", "2026-12-11", 130.0, 132.35),
            q("DHARTI", "2026-12-12", 117.45, 118.0),
        ],
    );
    assert_eq!(result.status, Status::PriceDiscrepancy);
    assert_eq!(result.primary_reason, "SCAN_REVIEW");
    assert!(result.previous.is_some() && result.ex.is_some());
    assert!((result.observed_price_divisor.unwrap() - 132.35 / 117.45).abs() < 1e-12);
}

#[test]
fn avenique_and_antariksh_are_different_missing_window_cases() {
    let avenique = case(
        Some("500011"),
        "AVENIQUE",
        "2026-12-11",
        single("AVENIQUE", "500011"),
        Some("AVENIQUE"),
        terms(Some(2.0)),
        vec![q("AVENIQUE", "2026-12-10", 90.0, 92.0)],
    );
    assert_eq!(avenique.status, Status::MissingLaterQuotation);
    assert_eq!(avenique.primary_reason, "PRICE_WINDOW_LATER");
    assert_eq!(avenique.previous.unwrap().date, "2026-12-10");
    assert!(avenique.missing_evidence[0].contains("after 2026-12-11"));

    let antariksh = case(
        Some("500012"),
        "ANTARIKSH",
        "2026-12-11",
        single("ANTARIKSH", "500012"),
        Some("ANTARIKSH"),
        terms(Some(2.0)),
        vec![
            q("ANTARIKSH", "2026-11-20", 40.0, 41.0),
            q("ANTARIKSH", "2026-12-11", 20.0, 21.0),
        ],
    );
    assert_eq!(antariksh.status, Status::MissingEarlierQuotation);
    assert_eq!(antariksh.primary_reason, "PRICE_WINDOW_EARLIER");
    assert!(antariksh
        .secondary_blockers
        .contains(&"QUOTATION_GAP_EXCEEDS_LIMIT".to_string()));
    assert!(antariksh.previous.is_none() && antariksh.ex.is_some());
}

#[test]
fn nirma_mixed_terms_stop_before_any_price_reading() {
    let mixed = ActionTerms {
        supported: true,
        mixed: true,
        expected_price_divisor: None,
    };
    let result = case(
        Some("500013"),
        "NIRMA",
        "2026-06-01",
        single("NIRMA", "500013"),
        Some("NIRMA"),
        mixed,
        vec![
            q("NIRMA", "2026-05-29", 100.0, 100.0),
            q("NIRMA", "2026-06-01", 50.0, 50.0),
        ],
    );
    assert_eq!(result.status, Status::UnsupportedActionTerms);
    assert_eq!(result.primary_reason, "COMPONENT_TERMS");
    assert!(result
        .secondary_blockers
        .contains(&"MIXED_TERMS".to_string()));
    assert!(result.previous.is_none() && result.ex.is_none());
}

#[test]
fn suspension_and_conflicting_quotations_are_distinct() {
    let records = single("HALT", "500014");
    let identity = determine(&IdentityInput {
        claim: Claim {
            exchange: "BSE".into(),
            symbol: Some("HALT".into()),
            official_code: Some("500014".into()),
            effective_date: Some("2026-08-10".into()),
            ..Claim::default()
        },
        observations: records.clone(),
        transitions: vec![],
    });
    let mut input = Input {
        identity,
        route_evidence: records,
        used_route: Some("HALT".into()),
        terms: terms(None),
        quotations: vec![q("HALT", "2026-07-01", 10.0, 10.0)],
        suspensions: vec![Suspension {
            evidence_id: "halt".into(),
            valid_from: "2026-07-02".into(),
            valid_to: None,
            provenance: Some(provenance("halt")),
        }],
    };
    let suspended = resolve(&input);
    assert_eq!(suspended.status, Status::Suspension);
    assert_eq!(suspended.primary_reason, "TRADING_SUSPENDED");
    // A suspension claim without provenance is not evidence.
    input.suspensions[0].provenance = None;
    assert_eq!(resolve(&input).status, Status::MissingEarlierQuotation);

    input.quotations = vec![
        q("HALT", "2026-08-07", 10.0, 10.0),
        q("500014", "2026-08-07", 10.0, 12.0),
        q("HALT", "2026-08-10", 5.0, 5.0),
    ];
    let conflict = resolve(&input);
    assert_eq!(conflict.status, Status::ConflictingQuotationEvidence);
    assert_eq!(conflict.primary_reason, "QUOTATION_CONFLICT");
}

#[test]
fn results_and_fingerprint_are_stable_across_order_and_restart() {
    let build = |bars: Vec<Quotation>| {
        case(
            None,
            "507912",
            "2026-03-06",
            code_507912(),
            Some("507912"),
            terms(Some(2.0)),
            bars,
        )
    };
    let bars = vec![
        q("LKPFIN", "2026-03-05", 400.0, 410.0),
        q("GYFTR", "2026-03-06", 205.0, 207.0),
        q("OTHER", "2026-03-05", 1.0, 1.0),
    ];
    let first = build(bars.clone());
    let mut reordered = bars.clone();
    reordered.reverse();
    reordered.push(bars[0].clone());
    let second = build(reordered);
    assert_eq!(first, second);
    let restored: Resolution =
        serde_json::from_str(&serde_json::to_string(&first).unwrap()).unwrap();
    assert_eq!(first, restored);
    // An unowned bar never changes the routing version; an owned bar does.
    let without_other = build(bars[..2].to_vec());
    assert_eq!(first.route_fingerprint, without_other.route_fingerprint);
    let mut changed = bars;
    changed[1].close = 208.0;
    assert_ne!(first.route_fingerprint, build(changed).route_fingerprint);
}

#[test]
fn observed_coverage_names_the_missing_side_without_proving_anything() {
    let run = |bars: Vec<Quotation>| {
        let result = case(
            Some("530701"),
            "AVENIQUE",
            "2026-12-11",
            vec![],
            Some("AVENIQUE"),
            terms(Some(7.0)),
            bars,
        );
        // No dated evidence: the bars are shown but never owned or used.
        assert_eq!(result.status, Status::MissingIdentificationEvidence);
        assert!(result.previous.is_none() && result.ex.is_none());
        result.observed_coverage.unwrap()
    };
    let later = run(vec![
        q("530701", "2019-02-18", 5.0, 5.0),
        q("AVENIQUE", "2026-12-10", 90.0, 92.0),
    ]);
    assert_eq!(later.latest_before.as_deref(), Some("2026-12-10"));
    assert_eq!(later.earliest_after, None);
    assert!(!later.needs_earlier && later.needs_later);

    let both = run(vec![
        q("530701", "2026-12-03", 90.0, 92.0),
        q("AVENIQUE", "2026-12-19", 13.0, 13.0),
    ]);
    assert!(
        both.needs_earlier && both.needs_later,
        "outside the gap limit"
    );
    let near = run(vec![
        q("AVENIQUE", "2026-12-10", 90.0, 92.0),
        q("AVENIQUE", "2026-12-11", 13.0, 13.0),
    ]);
    assert!(!near.needs_earlier && !near.needs_later);
    let none = run(vec![]);
    assert!(none.needs_earlier && none.needs_later && none.latest_before.is_none());
}
