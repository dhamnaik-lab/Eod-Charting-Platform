//! FIXTURE cases for CA-04. Symbols, amounts and dates are invented. They do
//! not establish any real dividend, production total or Windows acceptance.
use super::*;

fn input(exchange: Exchange, purpose: &str, cash: Option<f64>) -> Input {
    Input {
        exchange,
        import_id: 100,
        purpose_raw: purpose.to_string(),
        parse_status: "PARSED".to_string(),
        parsed_cash_amount: cash,
        ex_date: Some("2026-08-10".to_string()),
        record_date: Some("2026-08-10".to_string()),
        ordinary_equity: Some(true),
        identity_verified: true,
        identity_fingerprint: "identity-1".to_string(),
        official_bse_code_verified: exchange == Exchange::Bse,
        official_source: true,
        source_revision: "source-1".to_string(),
        price_route_verified: true,
        price_route_fingerprint: "route-1".to_string(),
        previous_close: Some(250.0),
        face_value: None,
        approved_action_id: None,
        ledger_dividend_amount: None,
        peers: Vec::new(),
    }
}

fn peer(id: i64, purpose: &str, cash: Option<f64>) -> Peer {
    Peer {
        import_id: id,
        purpose_raw: purpose.to_string(),
        cash_amount: cash,
        approved: false,
    }
}

fn failed(evaluation: &Evaluation) -> Vec<&str> {
    evaluation
        .checks
        .iter()
        .filter(|c| !c.passed)
        .map(|c| c.code.as_str())
        .collect()
}

#[test]
fn routes_are_disabled_and_nothing_is_eligible_now() {
    assert!(!NEW_ROUTES_ENABLED);
    for exchange in [Exchange::Nse, Exchange::Bse] {
        let e = evaluate(&input(exchange, "Dividend - Rs 5 Per Share", Some(5.0)));
        assert_eq!(e.label, Label::OrdinaryCandidate);
        assert!(e.would_meet_route_conditions);
        assert!(!e.route_enabled);
        assert!(!e.eligible_now, "B1 deferral stays in force");
        assert_eq!(e.policy_key, "B1_DIVIDEND_DEFERRAL");
    }
}

#[test]
fn ordinary_interim_final_and_special_are_classified_with_their_amount() {
    for (purpose, class) in [
        ("Dividend - Rs 5 Per Share", DividendClass::Ordinary),
        ("Interim Dividend - Rs 5 Per Share", DividendClass::Interim),
        ("Final Dividend - Rs 5 Per Share", DividendClass::Final),
        ("Special Dividend - Rs 5 Per Share", DividendClass::Special),
    ] {
        let e = evaluate_nse(&input(Exchange::Nse, purpose, Some(5.0)));
        assert_eq!(e.class, class, "{purpose}");
        assert_eq!(e.per_share_cash, Some(5.0));
        assert_eq!(e.label, Label::OrdinaryCandidate);
        assert_eq!(e.route, NSE_ROUTE);
    }
}

#[test]
fn nse_and_bse_rules_are_separate() {
    let nse = evaluate_nse(&input(
        Exchange::Nse,
        "Dividend - Rs 2 Per Share",
        Some(2.0),
    ));
    assert!(nse.checks.iter().all(|c| c.code != "OFFICIAL_BSE_CODE"));

    let mut bse_input = input(Exchange::Bse, "Dividend - Rs 2 Per Share", Some(2.0));
    let bse = evaluate_bse(&bse_input);
    assert_eq!(bse.route, BSE_ROUTE);
    assert_eq!(bse.label, Label::OrdinaryCandidate);
    // Without its own verified BSE code a BSE notice is not a candidate.
    bse_input.official_bse_code_verified = false;
    let bse = evaluate_bse(&bse_input);
    assert_eq!(bse.label, Label::NeedsEvidence);
    assert_eq!(failed(&bse), vec!["OFFICIAL_BSE_CODE"]);
    assert_eq!(bse.primary_reason, "OFFICIAL_BSE_CODE");
}

#[test]
fn percentage_dividend_needs_the_official_face_value_on_the_date() {
    let mut i = input(Exchange::Nse, "Dividend - 50%", None);
    let e = evaluate_nse(&i);
    assert_eq!(e.class, DividendClass::Percentage);
    assert_eq!(e.label, Label::NeedsEvidence);
    assert_eq!(e.per_share_cash, None);
    assert!(e.explanation.contains("face value"));

    i.face_value = Some(FaceValueEvidence {
        value: 10.0,
        official: true,
        change_near_ex_date: false,
    });
    let e = evaluate_nse(&i);
    assert_eq!(e.per_share_cash, Some(5.0));
    assert_eq!(e.label, Label::OrdinaryCandidate);

    // A face-value change near the ex-date makes the value uncertain.
    i.face_value.as_mut().unwrap().change_near_ex_date = true;
    let e = evaluate_nse(&i);
    assert_eq!(e.label, Label::NeedsEvidence);
    assert!(e.explanation.contains("face-value change"));

    // A face value that is not from an official record is not used.
    i.face_value = Some(FaceValueEvidence {
        value: 10.0,
        official: false,
        change_near_ex_date: false,
    });
    assert_eq!(evaluate_nse(&i).per_share_cash, None);
}

#[test]
fn combined_components_sum_only_when_each_states_its_amount() {
    let e = evaluate_nse(&input(
        Exchange::Nse,
        "Interim Dividend - Rs 3 Per Share & Special Dividend - Rs 2 Per Share",
        Some(5.0),
    ));
    assert_eq!(e.class, DividendClass::Combined);
    assert_eq!(e.components.len(), 2);
    assert_eq!(e.per_share_cash, Some(5.0));
    assert_eq!(e.label, Label::OrdinaryCandidate);

    // One component without an amount leaves the total ambiguous.
    let e = evaluate_nse(&input(
        Exchange::Nse,
        "Interim Dividend - Rs 3 Per Share & Special Dividend",
        Some(3.0),
    ));
    assert_eq!(e.label, Label::NeedsEvidence);
    assert_eq!(e.per_share_cash, None);

    // A stored total that differs from the stated components is rejected.
    let e = evaluate_nse(&input(
        Exchange::Nse,
        "Interim Dividend - Rs 3 Per Share & Special Dividend - Rs 2 Per Share",
        Some(3.0),
    ));
    assert_eq!(e.per_share_cash, None);
    assert!(e.explanation.contains("differs"));
}

#[test]
fn inclusive_per_unit_and_non_equity_are_unsupported() {
    let e = evaluate_nse(&input(
        Exchange::Nse,
        "Dividend - Rs 10 Per Share including Special Dividend - Rs 4 Per Share",
        Some(10.0),
    ));
    assert_eq!(e.class, DividendClass::InclusiveTotal);
    assert_eq!(e.label, Label::Unsupported);
    assert_eq!(e.primary_reason, "INCLUSIVE_TOTAL");
    assert!(!e.would_meet_route_conditions);

    let e = evaluate_nse(&input(
        Exchange::Nse,
        "Income Distribution Rs 2 Per Unit",
        Some(2.0),
    ));
    assert_eq!(e.class, DividendClass::PerUnit);
    assert_eq!(e.label, Label::Unsupported);

    let mut i = input(Exchange::Bse, "Dividend - Rs 5 Per Share", Some(5.0));
    i.ordinary_equity = Some(false);
    let e = evaluate_bse(&i);
    assert_eq!(e.class, DividendClass::NonEquity);
    assert_eq!(e.label, Label::Unsupported);
    assert_eq!(e.primary_reason, "NON_EQUITY_SECURITY");
}

#[test]
fn multiple_same_day_payments_are_kept_apart_from_repeated_notices() {
    // Two different payments on one day: both stand, neither is a duplicate.
    let mut i = input(
        Exchange::Nse,
        "Interim Dividend - Rs 3 Per Share",
        Some(3.0),
    );
    i.peers = vec![peer(101, "Special Dividend - Rs 2 Per Share", Some(2.0))];
    let e = evaluate_nse(&i);
    assert_eq!(e.label, Label::OrdinaryCandidate);
    assert_eq!(e.same_day_payment_ids, vec![101]);
    assert_eq!(e.repeated_notice_of, None);
    assert_eq!(e.basis.component_ids, vec![100, 101]);

    // The same notice captured twice: the earliest import counts.
    let mut later = input(
        Exchange::Nse,
        "Interim Dividend - Rs 3 Per Share",
        Some(3.0),
    );
    later.peers = vec![peer(90, "INTERIM DIVIDEND - RS 3 PER SHARE", Some(3.0))];
    let e = evaluate_nse(&later);
    assert_eq!(e.label, Label::RepeatedNotice);
    assert_eq!(e.repeated_notice_of, Some(90));
    assert!(!e.would_meet_route_conditions);

    let mut earliest = input(
        Exchange::Nse,
        "Interim Dividend - Rs 3 Per Share",
        Some(3.0),
    );
    earliest.peers = vec![peer(150, "Interim Dividend - Rs 3 Per Share", Some(3.0))];
    let e = evaluate_nse(&earliest);
    assert_eq!(e.label, Label::OrdinaryCandidate);
    assert_eq!(e.repeated_notice_of, None);
}

#[test]
fn conflicting_amounts_for_one_payment_are_never_used() {
    let mut i = input(Exchange::Nse, "Final Dividend - Rs 3 Per Share", Some(3.0));
    i.peers = vec![peer(101, "Final Dividend - Rs 3.50 Per Share", Some(3.5))];
    let e = evaluate_nse(&i);
    assert_eq!(e.label, Label::ConflictingAmounts);
    assert_eq!(e.conflicting_with, vec![101]);
    assert!(!e.would_meet_route_conditions);
    assert!(failed(&e).contains(&"NO_DUPLICATE"));
}

#[test]
fn a_saved_adjustment_is_reported_before_any_hold() {
    // Even with missing evidence, an already represented dividend says so first.
    let mut i = input(Exchange::Nse, "Dividend - 50%", None);
    i.identity_verified = false;
    i.approved_action_id = Some(7);
    let e = evaluate_nse(&i);
    assert_eq!(e.label, Label::PreviouslyRepresented);
    assert_eq!(e.primary_reason, "ALREADY_REPRESENTED");
    assert!(!e.would_meet_route_conditions);

    let mut i = input(Exchange::Bse, "Dividend - Rs 5 Per Share", Some(5.0));
    i.ledger_dividend_amount = Some(Some(5.0));
    assert_eq!(evaluate_bse(&i).label, Label::PreviouslyRepresented);
}

#[test]
fn each_missing_condition_is_named() {
    let base = || input(Exchange::Nse, "Dividend - Rs 5 Per Share", Some(5.0));
    let mut i = base();
    i.identity_verified = false;
    assert_eq!(failed(&evaluate_nse(&i)), vec!["EXACT_IDENTITY"]);
    let mut i = base();
    i.official_source = false;
    assert_eq!(failed(&evaluate_nse(&i)), vec!["OFFICIAL_SOURCE"]);
    let mut i = base();
    i.ex_date = None;
    assert_eq!(failed(&evaluate_nse(&i)), vec!["VALID_DATES"]);
    let mut i = base();
    i.record_date = Some("2026-08-01".to_string());
    assert_eq!(failed(&evaluate_nse(&i)), vec!["VALID_DATES"]);
    let mut i = base();
    i.price_route_verified = false;
    assert_eq!(failed(&evaluate_nse(&i)), vec!["FRESH_PRICE_BASIS"]);
    let mut i = base();
    i.previous_close = Some(4.0);
    assert_eq!(failed(&evaluate_nse(&i)), vec!["FRESH_PRICE_BASIS"]);
    let mut i = base();
    i.ordinary_equity = None;
    assert_eq!(failed(&evaluate_nse(&i)), vec!["ORDINARY_EQUITY"]);
    // The stored amount must agree with the notice.
    let e = evaluate_nse(&input(
        Exchange::Nse,
        "Dividend - Rs 5 Per Share",
        Some(6.0),
    ));
    assert_eq!(
        failed(&e),
        vec!["POSITIVE_PER_SHARE_CASH", "FRESH_PRICE_BASIS"]
    );
    // No amount at all.
    let e = evaluate_nse(&input(Exchange::Nse, "Dividend", None));
    assert_eq!(e.class, DividendClass::Unparsed);
    assert_eq!(e.label, Label::NeedsEvidence);
}

#[test]
fn a_changed_input_invalidates_the_displayed_review_and_is_named() {
    let displayed = bind_database(
        evaluate_nse(&input(
            Exchange::Nse,
            "Dividend - Rs 5 Per Share",
            Some(5.0),
        )),
        "database-A",
    );
    let current = |change: &dyn Fn(&mut Input), database: &str| {
        let mut i = input(Exchange::Nse, "Dividend - Rs 5 Per Share", Some(5.0));
        change(&mut i);
        bind_database(evaluate_nse(&i), database)
    };
    // Unchanged inputs: same fingerprint after a restart or retry.
    let same = current(&|_| {}, "database-A");
    assert_eq!(same.basis_fingerprint, displayed.basis_fingerprint);
    assert!(same.basis.changes_from(&displayed.basis).is_empty());

    let cases: Vec<(Box<dyn Fn(&mut Input)>, &str, ChangedInput)> = vec![
        (
            Box::new(|i| i.previous_close = Some(251.0)),
            "database-A",
            ChangedInput::Price,
        ),
        (
            Box::new(|i| i.price_route_fingerprint = "route-2".into()),
            "database-A",
            ChangedInput::Price,
        ),
        (
            Box::new(|i| i.identity_fingerprint = "identity-2".into()),
            "database-A",
            ChangedInput::Identity,
        ),
        (
            Box::new(|i| i.source_revision = "source-2".into()),
            "database-A",
            ChangedInput::Source,
        ),
        (Box::new(|_| {}), "database-B", ChangedInput::Database),
        (
            Box::new(|i| i.peers = vec![peer(101, "Special Dividend - Rs 2 Per Share", Some(2.0))]),
            "database-A",
            ChangedInput::SelectedComponents,
        ),
        (
            Box::new(|i| i.ex_date = Some("2026-08-11".into())),
            "database-A",
            ChangedInput::Dates,
        ),
    ];
    for (change, database, expected) in cases {
        let now = current(change.as_ref(), database);
        assert_ne!(
            now.basis_fingerprint, displayed.basis_fingerprint,
            "{expected:?}"
        );
        assert!(
            now.basis.changes_from(&displayed.basis).contains(&expected),
            "{expected:?}"
        );
    }
    // A policy or rules change is named too.
    let mut other = displayed.basis.clone();
    other.policy_key = "ANOTHER_POLICY".into();
    other.rules_version = "CA_DIVIDEND_ELIGIBILITY_V2".into();
    assert_eq!(
        other.changes_from(&displayed.basis),
        vec![ChangedInput::Rules, ChangedInput::Policy]
    );
}

#[test]
fn evaluation_is_deterministic_and_peer_order_does_not_matter() {
    let mut a = input(
        Exchange::Nse,
        "Interim Dividend - Rs 3 Per Share",
        Some(3.0),
    );
    a.peers = vec![
        peer(101, "Special Dividend - Rs 2 Per Share", Some(2.0)),
        peer(102, "Final Dividend - Rs 1 Per Share", Some(1.0)),
    ];
    let mut b = a.clone();
    b.peers.reverse();
    assert_eq!(evaluate(&a), evaluate(&b));
    assert_eq!(evaluate(&a), evaluate(&a));
}

#[test]
fn amount_and_percentage_readers_handle_common_notice_wording() {
    assert_eq!(rupee_amount_in("DIVIDEND - RS 2.50 PER SHARE"), Some(2.5));
    assert_eq!(rupee_amount_in("Dividend Re.1/- per share"), Some(1.0));
    assert_eq!(rupee_amount_in("Dividend Rs.12.5"), Some(12.5));
    assert_eq!(rupee_amount_in("Dividend ₹ 3 per share"), Some(3.0));
    assert_eq!(rupee_amount_in("Dividend"), None);
    assert_eq!(percentage_in("DIVIDEND - 150%"), Some(150.0));
    assert_eq!(percentage_in("DIVIDEND 12.5 %"), Some(12.5));
    assert_eq!(percentage_in("DIVIDEND"), None);
}
