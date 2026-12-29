//! CA-02A regression scenarios A–L.
//!
//! Every record below is a synthetic fixture labelled `FIXTURE`. The security
//! identifiers come from the documented cases, but the intervals, digests and
//! row locators are representative only. Nothing here is official evidence and
//! no result establishes actual historical ownership. The 18 disputed TIL
//! dates stay open for actual-data verification under CA-02C.

use super::*;

const TIL_ISIN: &str = "INE806C01018";
const TILPP_ISIN: &str = "IN9806C01016";

fn provenance(row: &str) -> Provenance {
    Provenance {
        source: "FIXTURE_OFFICIAL_MASTER".into(),
        source_id: "fixture://ca-02a/identity-master".into(),
        reference: "fixture://ca-02a/identity-master.csv".into(),
        sha256: sha256_hex(row.as_bytes()),
        evidence_date: "2026-12-21".into(),
        row_locator: format!("row:{row}"),
    }
}

fn official(
    id: &str,
    exchange: &str,
    code: Option<&str>,
    symbol: &str,
    isin: Option<&str>,
    from: Option<&str>,
    to: Option<&str>,
) -> Observation {
    Observation {
        evidence_id: id.into(),
        authority: Authority::OfficialExchange,
        exchange: exchange.into(),
        official_code: code.map(Into::into),
        symbol: Some(symbol.into()),
        isin: isin.map(Into::into),
        security_class: None,
        settlement_series: Some(settlement_series_for(exchange, symbol, None).into()),
        valid_from: from.map(Into::into),
        valid_to: to.map(Into::into),
        provenance: Some(provenance(id)),
    }
}

fn local(
    id: &str,
    exchange: &str,
    code: Option<&str>,
    symbol: &str,
    isin: Option<&str>,
) -> Observation {
    Observation {
        authority: Authority::LocalRecord,
        provenance: None,
        ..official(id, exchange, code, symbol, isin, None, None)
    }
}

fn link(
    id: &str,
    authority: Authority,
    dimension: Dimension,
    old: &str,
    new: &str,
    on: &str,
) -> Transition {
    Transition {
        evidence_id: id.into(),
        authority,
        exchange: "NSE".into(),
        dimension,
        old_value: old.into(),
        new_value: new.into(),
        effective_date: on.into(),
        provenance: (authority == Authority::OfficialExchange).then(|| provenance(id)),
    }
}

fn claim(
    exchange: &str,
    code: Option<&str>,
    symbol: Option<&str>,
    isin: Option<&str>,
    on: &str,
) -> Claim {
    Claim {
        exchange: exchange.into(),
        symbol: symbol.map(Into::into),
        isin: isin.map(Into::into),
        official_code: code.map(Into::into),
        security_class: None,
        settlement_series: None,
        effective_date: Some(on.into()),
    }
}

fn run(
    claim: Claim,
    observations: Vec<Observation>,
    transitions: Vec<Transition>,
) -> Determination {
    let result = determine(&Input {
        claim,
        observations,
        transitions,
    });
    assert_eq!(result.rule_version, RULE_VERSION);
    assert_eq!(result.price_availability, "NOT_ASSESSED");
    assert_eq!(result.financial_eligibility, "NOT_ASSESSED");
    if result.status == Status::Verified {
        assert!(result.resolved.is_some() && result.missing_evidence.is_empty());
        assert!(result
            .evidence_examined
            .iter()
            .filter(|e| e.role == "PROOF" || e.role == "TRANSITION")
            .all(|e| e.sha256.as_deref().is_some_and(|d| d.len() == 64)
                && e.row_locator.is_some()
                && e.reference.is_some()
                && e.evidence_date.is_some()));
    } else {
        assert!(result.resolved.is_none());
        assert!(!result.next_action.is_empty() && !result.retry_trigger.is_empty());
    }
    result
}

fn til_master() -> Vec<Observation> {
    vec![
        official(
            "til-ordinary",
            "BSE",
            Some("505196"),
            "TIL",
            Some(TIL_ISIN),
            Some("2000-01-03"),
            None,
        ),
        official(
            "til-partly-paid",
            "BSE",
            Some("890237"),
            "TILPP",
            Some(TILPP_ISIN),
            Some("2026-04-16"),
            Some("2026-05-16"),
        ),
    ]
}

#[test]
fn a_ordinary_til_resolves_to_its_own_code_and_isin() {
    let result = run(
        claim(
            "BSE",
            Some("505196"),
            Some("TIL"),
            Some(TIL_ISIN),
            "2026-04-20",
        ),
        til_master(),
        vec![],
    );
    assert_eq!(result.status, Status::Verified);
    assert_eq!(result.primary_reason, "IDENTITY_VERIFIED");
    let owner = result.resolved.unwrap();
    assert_eq!(owner.official_code.as_deref(), Some("505196"));
    assert_eq!(owner.isin.as_deref(), Some(TIL_ISIN));
    assert_eq!(owner.security_class, Some(SecurityClass::OrdinaryEquity));
    assert_eq!(owner.settlement_series.as_deref(), Some(SERIES_ROLLING));
    // The partly paid security shares no identifier and is never examined.
    assert_eq!(result.evidence_examined.len(), 1);
}

#[test]
fn b_partly_paid_tilpp_stays_a_separate_security() {
    let result = run(
        claim(
            "BSE",
            Some("890237"),
            Some("TILPP"),
            Some(TILPP_ISIN),
            "2026-04-20",
        ),
        til_master(),
        vec![],
    );
    assert_eq!(result.status, Status::Verified);
    let owner = result.resolved.unwrap();
    assert_eq!(owner.official_code.as_deref(), Some("890237"));
    assert_eq!(owner.security_class, Some(SecurityClass::PartlyPaid));
    assert_eq!(owner.valid_to.as_deref(), Some("2026-05-16"));

    // The ordinary code with the partly paid ISIN is never merged.
    let mixed = run(
        claim(
            "BSE",
            Some("505196"),
            Some("TIL"),
            Some(TILPP_ISIN),
            "2026-04-20",
        ),
        til_master(),
        vec![],
    );
    assert_eq!(mixed.status, Status::SecurityClassMismatch);
    assert_eq!(mixed.primary_reason, "SECURITY_CLASS_MISMATCH");
    assert!(mixed
        .secondary_blockers
        .contains(&"PARTLY_PAID_VS_ORDINARY".to_string()));
    assert_eq!(mixed.candidates.len(), 2);

    // Outside the dated listing interval the partly paid claim has no proof.
    let late = run(
        claim(
            "BSE",
            Some("890237"),
            Some("TILPP"),
            Some(TILPP_ISIN),
            "2026-06-01",
        ),
        til_master(),
        vec![],
    );
    assert_eq!(late.status, Status::MissingEvidence);
    assert!(late
        .secondary_blockers
        .contains(&"NO_RECORD_COVERS_DATE".to_string()));
}

#[test]
fn c_legacy_code_507912_needs_dated_proof_between_lkpfin_and_gyftr() {
    let legacy = claim("BSE", None, Some("507912"), None, "2026-03-06");
    let current_only = run(
        legacy.clone(),
        vec![
            local("local-lkpfin", "BSE", Some("507912"), "LKPFIN", None),
            local("local-gyftr", "BSE", Some("507912"), "GYFTR", None),
        ],
        vec![],
    );
    assert_eq!(current_only.status, Status::Ambiguous);
    assert_eq!(current_only.primary_reason, "IDENTITY_AMBIGUOUS");
    for blocker in [
        "LEGACY_NUMERIC_CODE",
        "CURRENT_IDENTITY_ONLY",
        "MULTIPLE_CANDIDATE_OWNERS",
    ] {
        assert!(
            current_only
                .secondary_blockers
                .contains(&blocker.to_string()),
            "{blocker}"
        );
    }
    assert_eq!(
        current_only.claimed.official_code.as_deref(),
        Some("507912")
    );
    assert_eq!(current_only.claimed.symbol, None);

    // With dated fixture intervals the code resolves by date, never by name.
    let dated = vec![
        official(
            "code-lkpfin",
            "BSE",
            Some("507912"),
            "LKPFIN",
            None,
            Some("2001-01-01"),
            Some("2026-03-06"),
        ),
        official(
            "code-gyftr",
            "BSE",
            Some("507912"),
            "GYFTR",
            None,
            Some("2026-03-06"),
            None,
        ),
    ];
    let before = run(
        claim("BSE", None, Some("507912"), None, "2026-03-05"),
        dated.clone(),
        vec![],
    );
    let on = run(legacy, dated, vec![]);
    assert_eq!(before.status, Status::Verified);
    assert_eq!(before.resolved.unwrap().symbol.as_deref(), Some("LKPFIN"));
    assert_eq!(on.resolved.unwrap().symbol.as_deref(), Some("GYFTR"));
}

fn series_master() -> Vec<Observation> {
    vec![
        official(
            "abc-rolling",
            "BSE",
            Some("500001"),
            "ABC",
            Some("INE000A01010"),
            Some("2020-01-01"),
            None,
        ),
        official(
            "abc-t0",
            "BSE",
            Some("500001"),
            "ABC#",
            Some("INE000A01010"),
            Some("2024-03-28"),
            None,
        ),
    ]
}

#[test]
fn d_same_isin_across_settlement_series_keeps_one_series() {
    let result = run(
        claim(
            "BSE",
            Some("500001"),
            Some("ABC"),
            Some("INE000A01010"),
            "2026-01-15",
        ),
        series_master(),
        vec![],
    );
    assert_eq!(result.status, Status::Verified);
    assert_eq!(result.resolved.unwrap().symbol.as_deref(), Some("ABC"));
    assert!(result
        .evidence_examined
        .iter()
        .any(|e| e.role == "SIBLING_SERIES"));

    // An ISIN alone cannot choose between the series.
    let isin_only = run(
        claim("BSE", None, None, Some("INE000A01010"), "2026-01-15"),
        series_master(),
        vec![],
    );
    assert_eq!(isin_only.status, Status::Ambiguous);
    assert!(isin_only
        .secondary_blockers
        .contains(&"MULTIPLE_SETTLEMENT_SERIES".to_string()));
}

#[test]
fn e_valid_symbol_rename_resolves_the_event_date_symbol() {
    let records = vec![
        official(
            "old-name",
            "NSE",
            None,
            "OLDCO",
            Some("INE111B01012"),
            Some("2010-01-04"),
            Some("2022-07-29"),
        ),
        official(
            "new-name",
            "NSE",
            None,
            "NEWCO",
            Some("INE111B01012"),
            Some("2022-07-29"),
            None,
        ),
    ];
    let rename = link(
        "rename",
        Authority::OfficialExchange,
        Dimension::Symbol,
        "OLDCO",
        "NEWCO",
        "2022-07-29",
    );
    let result = run(
        claim(
            "NSE",
            None,
            Some("NEWCO"),
            Some("INE111B01012"),
            "2016-09-01",
        ),
        records.clone(),
        vec![rename],
    );
    assert_eq!(result.status, Status::Verified);
    let owner = result.resolved.clone().unwrap();
    assert_eq!(owner.symbol.as_deref(), Some("OLDCO"));
    assert_eq!(owner.valid_to.as_deref(), Some("2022-07-29"));
    assert_eq!(result.claimed.symbol.as_deref(), Some("NEWCO"));
    assert!(result
        .evidence_examined
        .iter()
        .any(|e| e.role == "TRANSITION"));

    // The same rename known only from local history is not proof.
    let unproven = run(
        claim(
            "NSE",
            None,
            Some("NEWCO"),
            Some("INE111B01012"),
            "2016-09-01",
        ),
        records,
        vec![link(
            "local-rename",
            Authority::LocalRecord,
            Dimension::Symbol,
            "OLDCO",
            "NEWCO",
            "2022-07-29",
        )],
    );
    assert_eq!(unproven.status, Status::UnverifiedTransition);
    assert_eq!(unproven.primary_reason, "IDENTITY_TRANSITION_UNVERIFIED");
    assert!(unproven
        .secondary_blockers
        .contains(&"SYMBOL_RENAME_PROOF".to_string()));
}

#[test]
fn f_valid_isin_transition_resolves_the_event_date_isin() {
    let records = vec![
        official(
            "old-isin",
            "NSE",
            None,
            "SPLITCO",
            Some("INE222C01014"),
            Some("2012-01-02"),
            Some("2021-03-10"),
        ),
        official(
            "new-isin",
            "NSE",
            None,
            "SPLITCO",
            Some("INE222C01022"),
            Some("2021-03-10"),
            None,
        ),
    ];
    let change = link(
        "isin-change",
        Authority::OfficialExchange,
        Dimension::Isin,
        "INE222C01014",
        "INE222C01022",
        "2021-03-10",
    );
    let event = claim(
        "NSE",
        None,
        Some("SPLITCO"),
        Some("INE222C01022"),
        "2020-06-15",
    );
    let result = run(event.clone(), records.clone(), vec![change]);
    assert_eq!(result.status, Status::Verified);
    assert_eq!(
        result.resolved.unwrap().isin.as_deref(),
        Some("INE222C01014")
    );

    // Dated intervals alone show a changed ISIN but not an official link.
    let unlinked = run(event, records, vec![]);
    assert_eq!(unlinked.status, Status::UnverifiedTransition);
    assert!(unlinked
        .secondary_blockers
        .contains(&"ISIN_CHANGE_PROOF".to_string()));
}

#[test]
fn g_overlapping_ownership_intervals_conflict() {
    let result = run(
        claim(
            "BSE",
            Some("500002"),
            Some("OVER"),
            Some("INE333D01016"),
            "2024-03-01",
        ),
        vec![
            official(
                "first-owner",
                "BSE",
                Some("500002"),
                "OVER",
                Some("INE333D01016"),
                Some("2020-01-01"),
                Some("2024-06-01"),
            ),
            official(
                "second-owner",
                "BSE",
                Some("500002"),
                "OVERNEW",
                Some("INE444E01018"),
                Some("2024-01-01"),
                None,
            ),
        ],
        vec![],
    );
    assert_eq!(result.status, Status::Conflicting);
    assert_eq!(result.primary_reason, "ISIN_MISMATCH");
    assert!(result
        .secondary_blockers
        .contains(&"OVERLAPPING_OWNERSHIP".to_string()));
    assert_eq!(result.responsible_party, "Identity reviewer");
}

#[test]
fn h_missing_dated_official_evidence_is_never_filled_from_current_identity() {
    let current = local("current", "NSE", None, "NOWCO", Some("INE555F01011"));
    let result = run(
        claim(
            "NSE",
            None,
            Some("NOWCO"),
            Some("INE555F01011"),
            "2015-05-05",
        ),
        vec![current.clone()],
        vec![],
    );
    assert_eq!(result.status, Status::MissingEvidence);
    assert_eq!(result.primary_reason, "IDENTITY");
    assert!(result
        .secondary_blockers
        .contains(&"CURRENT_IDENTITY_ONLY".to_string()));
    assert_eq!(result.missing_evidence.len(), 2);
    assert_eq!(result.responsible_party, "Data operator");

    // An official row without digest and row locator is only a candidate.
    let mut weak = official(
        "weak",
        "NSE",
        None,
        "NOWCO",
        Some("INE555F01011"),
        Some("2010-01-01"),
        None,
    );
    weak.provenance.as_mut().unwrap().sha256 = String::new();
    let incomplete = run(
        claim(
            "NSE",
            None,
            Some("NOWCO"),
            Some("INE555F01011"),
            "2015-05-05",
        ),
        vec![weak],
        vec![],
    );
    assert_eq!(incomplete.status, Status::MissingEvidence);
    assert!(incomplete
        .secondary_blockers
        .contains(&"PROVENANCE_INCOMPLETE".to_string()));

    // A missing ex-date and an incomplete ISIN are reported, not guessed.
    let mut undated = claim("NSE", None, Some("NOWCO"), Some("INE555F0101"), "");
    undated.effective_date = None;
    let no_date = run(undated, vec![current], vec![]);
    assert_eq!(no_date.primary_reason, "EX_DATE");
    assert!(no_date
        .secondary_blockers
        .contains(&"ISIN_INCOMPLETE".to_string()));
}

#[test]
fn i_reused_symbol_resolves_by_date_and_never_by_current_owner() {
    let records = vec![
        official(
            "first-company",
            "BSE",
            Some("511111"),
            "REUSE",
            Some("INE666G01013"),
            Some("2008-01-01"),
            Some("2015-06-01"),
        ),
        official(
            "second-company",
            "BSE",
            Some("522222"),
            "REUSE",
            Some("INE777H01015"),
            Some("2018-01-01"),
            None,
        ),
    ];
    let by_date = run(
        claim("BSE", None, Some("REUSE"), None, "2012-02-02"),
        records.clone(),
        vec![],
    );
    assert_eq!(by_date.status, Status::Verified);
    assert_eq!(
        by_date.resolved.unwrap().isin.as_deref(),
        Some("INE666G01013")
    );

    let current_owner = run(
        claim(
            "BSE",
            None,
            Some("REUSE"),
            Some("INE777H01015"),
            "2012-02-02",
        ),
        records.clone(),
        vec![],
    );
    assert_eq!(current_owner.status, Status::Conflicting);
    assert!(current_owner
        .secondary_blockers
        .contains(&"REUSED_SYMBOL".to_string()));

    let gap = run(
        claim("BSE", None, Some("REUSE"), None, "2016-06-06"),
        records,
        vec![],
    );
    assert_ne!(gap.status, Status::Verified);
    assert!(gap
        .secondary_blockers
        .contains(&"NO_RECORD_COVERS_DATE".to_string()));
}

#[test]
fn j_ordinary_and_t0_sharing_an_isin_stay_separate() {
    let t0 = run(
        claim(
            "BSE",
            Some("500001"),
            Some("ABC#"),
            Some("INE000A01010"),
            "2026-01-15",
        ),
        series_master(),
        vec![],
    );
    assert_eq!(t0.status, Status::Verified);
    let owner = t0.resolved.unwrap();
    assert_eq!(owner.symbol.as_deref(), Some("ABC#"));
    assert_eq!(owner.settlement_series.as_deref(), Some(SERIES_T0));

    // Before T+0 was listed, a T+0 claim cannot borrow the ordinary history.
    let early = run(
        claim(
            "BSE",
            Some("500001"),
            Some("ABC#"),
            Some("INE000A01010"),
            "2023-01-15",
        ),
        series_master(),
        vec![],
    );
    assert_eq!(early.status, Status::SettlementSeriesMismatch);
    assert_eq!(early.primary_reason, "SETTLEMENT_SERIES_MISMATCH");
    assert_eq!(settlement_series_for("NSE", "ABC", Some("t0")), SERIES_T0);
    assert_eq!(
        settlement_series_for("NSE", "ABC", Some("EQ")),
        SERIES_ROLLING
    );
}

#[test]
fn k_effective_date_boundaries_are_exact() {
    let records = vec![
        official(
            "until",
            "BSE",
            Some("500003"),
            "EDGE",
            Some("INE888I01017"),
            Some("2021-04-01"),
            Some("2022-04-01"),
        ),
        official(
            "after",
            "BSE",
            Some("500003"),
            "EDGE",
            Some("INE888I01025"),
            Some("2022-04-01"),
            None,
        ),
    ];
    let at = |on: &str, isin: &str| {
        run(
            claim("BSE", Some("500003"), Some("EDGE"), Some(isin), on),
            records.clone(),
            vec![],
        )
    };
    assert_eq!(at("2021-04-01", "INE888I01017").status, Status::Verified);
    assert_eq!(at("2022-03-31", "INE888I01017").status, Status::Verified);
    assert_eq!(at("2022-04-01", "INE888I01025").status, Status::Verified);
    assert_eq!(
        at("2021-03-31", "INE888I01017").status,
        Status::MissingEvidence
    );
    // The day a change takes effect belongs to the new identity.
    assert_eq!(
        at("2022-04-01", "INE888I01017").status,
        Status::UnverifiedTransition
    );

    let rename = vec![link(
        "edge-rename",
        Authority::OfficialExchange,
        Dimension::Symbol,
        "BEFORE",
        "AFTER",
        "2020-02-03",
    )];
    let names = vec![
        official(
            "before",
            "NSE",
            None,
            "BEFORE",
            Some("INE999J01019"),
            Some("2015-01-01"),
            Some("2020-02-03"),
        ),
        official(
            "after-name",
            "NSE",
            None,
            "AFTER",
            Some("INE999J01019"),
            Some("2020-02-03"),
            None,
        ),
    ];
    let symbol_on = |on: &str| {
        run(
            claim("NSE", None, Some("AFTER"), Some("INE999J01019"), on),
            names.clone(),
            rename.clone(),
        )
        .resolved
        .unwrap()
        .symbol
        .unwrap()
    };
    assert_eq!(symbol_on("2020-02-02"), "BEFORE");
    assert_eq!(symbol_on("2020-02-03"), "AFTER");
}

#[test]
fn l_repeated_evaluation_and_restart_give_identical_results() {
    let mut observations = til_master();
    observations.extend(series_master());
    observations.push(local("noise", "BSE", Some("505196"), "TIL", Some(TIL_ISIN)));
    let input = Input {
        claim: claim(
            "BSE",
            Some("505196"),
            Some(" til "),
            Some(TIL_ISIN),
            "2026-04-20",
        ),
        observations,
        transitions: vec![link(
            "unrelated",
            Authority::OfficialExchange,
            Dimension::Symbol,
            "X",
            "Y",
            "2020-01-01",
        )],
    };
    let first = determine(&input);
    assert_eq!(first, determine(&input));

    // A restart reloads the same stored evidence in any order.
    let stored = serde_json::to_string(&input).unwrap();
    let mut reloaded: Input = serde_json::from_str(&stored).unwrap();
    reloaded.observations.reverse();
    reloaded.observations.push(reloaded.observations[0].clone());
    let second = determine(&reloaded);
    assert_eq!(first, second);
    assert_eq!(
        serde_json::to_string(&first).unwrap(),
        serde_json::to_string(&second).unwrap()
    );
    let round_trip: Determination =
        serde_json::from_str(&serde_json::to_string(&first).unwrap()).unwrap();
    assert_eq!(first, round_trip);
    assert_eq!(first.input_fingerprint.len(), 64);

    // Different evidence changes the fingerprint.
    reloaded.observations.pop();
    reloaded.observations.pop();
    assert_ne!(
        first.input_fingerprint,
        determine(&reloaded).input_fingerprint
    );
}

#[test]
fn ambiguous_rename_chain_fails_closed() {
    let result = run(
        claim(
            "NSE",
            None,
            Some("FORK"),
            Some("INE123K01012"),
            "2019-01-01",
        ),
        vec![],
        vec![
            link(
                "fork-a",
                Authority::OfficialExchange,
                Dimension::Symbol,
                "ROOT",
                "FORK",
                "2020-01-01",
            ),
            link(
                "fork-b",
                Authority::OfficialExchange,
                Dimension::Symbol,
                "ROOT",
                "OTHER",
                "2021-01-01",
            ),
        ],
    );
    assert_eq!(result.status, Status::Conflicting);
    assert!(result
        .secondary_blockers
        .contains(&"TRANSITION_CHAIN_AMBIGUOUS".to_string()));
}

#[test]
fn circular_rename_chain_fails_closed() {
    let on = "2026-12-18";
    for names in [&["LOOP", "OTHER"][..], &["LOOP", "OTHER", "THIRD"][..]] {
        let links = (0..names.len())
            .map(|n| {
                link(
                    &format!("loop-{n}"),
                    Authority::OfficialExchange,
                    Dimension::Symbol,
                    names[n],
                    names[(n + 1) % names.len()],
                    &format!("202{n}-01-01"),
                )
            })
            .collect();
        // Even a dated official record cannot settle a name that came back.
        let result = run(
            claim("NSE", None, Some("LOOP"), Some("INE123K01012"), on),
            vec![official(
                "notice",
                "NSE",
                None,
                "LOOP",
                Some("INE123K01012"),
                Some(on),
                Some("2026-12-19"),
            )],
            links,
        );
        assert_eq!(result.status, Status::Conflicting);
        assert!(result
            .secondary_blockers
            .contains(&"TRANSITION_CHAIN_AMBIGUOUS".to_string()));
    }
}

#[test]
fn numeric_code_records_are_not_rivals_to_the_named_symbol() {
    // The shape of most BSE securities: a named row with the code, and a
    // legacy row whose "symbol" is the code itself.
    let event = claim(
        "BSE",
        Some("530701"),
        Some("AVENIQUE"),
        Some("INE089E01033"),
        "2026-12-11",
    );
    let local_rows = vec![
        local(
            "named",
            "BSE",
            Some("530701"),
            "AVENIQUE",
            Some("INE089E01033"),
        ),
        local("numeric", "BSE", None, "530701", None),
    ];
    let current_only = run(event.clone(), local_rows.clone(), vec![]);
    assert_eq!(current_only.status, Status::MissingEvidence);
    assert!(!current_only
        .secondary_blockers
        .contains(&"MULTIPLE_CANDIDATE_OWNERS".to_string()));

    // A dated notice that names only the code neither contradicts the dated
    // master nor proves the symbol by itself.
    let notice = official(
        "notice",
        "BSE",
        Some("530701"),
        "530701",
        None,
        Some("2026-12-11"),
        Some("2026-12-12"),
    );
    let mut with_notice = local_rows;
    with_notice.push(notice);
    assert_eq!(
        run(event.clone(), with_notice.clone(), vec![]).status,
        Status::MissingEvidence
    );
    with_notice.push(official(
        "master",
        "BSE",
        Some("530701"),
        "AVENIQUE",
        Some("INE089E01033"),
        Some("2026-12-11"),
        Some("2026-12-12"),
    ));
    let proven = run(event, with_notice, vec![]);
    assert_eq!(proven.status, Status::Verified);
    assert_eq!(proven.resolved.unwrap().symbol.as_deref(), Some("AVENIQUE"));
}

#[test]
fn numeric_code_with_a_partly_paid_isin_stays_a_rival() {
    let result = run(
        claim(
            "BSE",
            Some("505196"),
            Some("TIL"),
            Some(TIL_ISIN),
            "2026-03-23",
        ),
        vec![
            local("named", "BSE", Some("505196"), "TIL", Some(TIL_ISIN)),
            local("numeric", "BSE", None, "505196", Some(TILPP_ISIN)),
        ],
        vec![],
    );
    assert_eq!(result.status, Status::Ambiguous);
    assert!(result
        .secondary_blockers
        .contains(&"PARTLY_PAID_VS_ORDINARY".to_string()));
}

#[test]
fn names_joined_by_official_renames_are_one_security_only_with_the_same_isin() {
    let event = claim(
        "NSE",
        None,
        Some("NEWCO"),
        Some("INE111B01012"),
        "2016-09-01",
    );
    let rename = |authority| {
        vec![link(
            "rename",
            authority,
            Dimension::Symbol,
            "OLDCO",
            "NEWCO",
            "2022-07-29",
        )]
    };
    let rows = |old_isin: &str| {
        vec![
            local("new", "NSE", None, "NEWCO", Some("INE111B01012")),
            local("old", "NSE", None, "OLDCO", Some(old_isin)),
        ]
    };
    let one = run(
        event.clone(),
        rows("INE111B01012"),
        rename(Authority::OfficialExchange),
    );
    assert_eq!(one.status, Status::MissingEvidence);
    // Another company under the old name is still a rival.
    let other = run(
        event.clone(),
        rows("INE999Z01019"),
        rename(Authority::OfficialExchange),
    );
    assert_eq!(other.status, Status::Ambiguous);
    // A later ISIN under the claimed name is the same company's change.
    let mut new_isin = rows("INE111B01012");
    new_isin.push(local("split", "NSE", None, "NEWCO", Some("INE111B01020")));
    let changed = run(event.clone(), new_isin, rename(Authority::OfficialExchange));
    assert_eq!(changed.status, Status::MissingEvidence);
    // A rename known only locally is still an unproven change.
    let unproven = run(event, rows("INE111B01012"), rename(Authority::LocalRecord));
    assert_eq!(unproven.status, Status::UnverifiedTransition);
}
