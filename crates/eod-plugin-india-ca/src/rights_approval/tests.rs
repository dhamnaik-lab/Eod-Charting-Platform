use super::*;
use crate::rights_demerger::{
    verify_rights, CompanyConfirmation, InstrumentKind, OwnerDocument, RightsInput,
};

// Synthetic fixtures only.
fn prices(open: f64) -> ObservedPrices {
    ObservedPrices {
        previous_close: 100.0,
        previous_date: "2025-01-09".into(),
        ex_open: open,
        ex_date: "2025-01-10".into(),
    }
}

/// 3 new for every 10 held at 60: calculated price 90.769, factor 1.1017.
fn owner() -> OwnerTerms {
    OwnerTerms {
        new_shares: 3.0,
        held_shares: 10.0,
        premium: Some(50.0),
        face_value: Some(10.0),
        face_value_source: Some("list".into()),
        issue_price: 60.0,
        typed: Vec::new(),
        document: None,
        ratio_reason: None,
        company: None,
    }
}

fn consistent() -> LocalIdentity {
    LocalIdentity {
        exchange: "NSE".into(),
        symbol: Some("FIXCO".into()),
        isin: Some("INE000A01011".into()),
        notice_symbols: vec!["FIXCO".into()],
        notice_isins: vec!["INE000A01011".into()],
        instrument: Some(LocalInstrument {
            isin: Some("INE000A01011".into()),
            bse_code: None,
        }),
        later_symbol_changes: Vec::new(),
        isins_on_record: vec!["INE000A01011".into()],
    }
}

fn input(owner: Option<OwnerTerms>) -> ApprovalInput {
    ApprovalInput {
        set_aside: None,
        matched: true,
        stored: Some((3.0, 10.0, 60.0)),
        parsed: true,
        inactive: false,
        ex_date: Some("2025-01-10".into()),
        prices: Some(prices(92.0)),
        identity: IdentityStatus::MissingEvidence,
        local: consistent(),
        owner,
    }
}

fn verify(purpose: &str, input: &ApprovalInput) -> RightsVerification {
    verify_rights(&RightsInput {
        purpose_raw: purpose.into(),
        stored_ratio_num: input.stored.map(|s| s.0),
        stored_ratio_den: input.stored.map(|s| s.1),
        stored_issue_price: input.stored.map(|s| s.2),
        instrument: InstrumentKind::Unknown,
        identity_verified: input.identity == IdentityStatus::Verified,
        cum_price: None,
        cum_price_date: None,
        offer_terms: None,
        owner_terms: input.owner.clone(),
        face_values: Vec::new(),
        observed: input.prices.clone(),
    })
}

fn judge(purpose: &str, input: &ApprovalInput) -> RightsApproval {
    assess(&verify(purpose, input), input)
}

const PREMIUM: &str = "Rights 3:10 @ Premium Rs 50/-";

#[test]
fn a_consistent_notice_with_saved_terms_is_ready_and_shows_its_factor() {
    let result = judge(PREMIUM, &input(Some(owner())));
    assert_eq!(result.status, ApprovalStatus::Ready);
    assert!(result.ready);
    assert_eq!(result.identity_basis, IdentityBasis::Consistent);
    assert!(result.explanation.contains("not formally proven"));
    assert!(result.open_checks().is_empty());
    let calculation = result.calculation.unwrap();
    assert!((calculation.terp - (10.0 * 100.0 + 3.0 * 60.0) / 13.0).abs() < 1e-9);
    assert_eq!(result.agrees_with_ex_date_price, Some(true));
}

#[test]
fn terms_must_be_established_and_be_the_ones_stored() {
    // A price on the row without a source is not an established price.
    assert_eq!(
        judge(PREMIUM, &input(None)).status,
        ApprovalStatus::TermsNeeded
    );
    let mut other = input(Some(owner()));
    other.stored = Some((3.0, 10.0, 61.0));
    assert_eq!(judge(PREMIUM, &other).status, ApprovalStatus::TermsNeeded);
    other.stored = Some((3.0, 11.0, 60.0));
    assert_eq!(judge(PREMIUM, &other).status, ApprovalStatus::TermsNeeded);
    other.stored = None;
    assert_eq!(judge(PREMIUM, &other).status, ApprovalStatus::TermsNeeded);
    let mut unparsed = input(Some(owner()));
    unparsed.parsed = false;
    assert_eq!(
        judge(PREMIUM, &unparsed).status,
        ApprovalStatus::TermsNeeded
    );
    // The next step names the button as Details shows it.
    assert!(judge(PREMIUM, &input(None))
        .next_action
        .starts_with("Choose Complete this notice,"));
    assert!(judge(PREMIUM, &unparsed)
        .next_action
        .starts_with("Choose Change the saved terms,"));
    // A notice that states its full price needs no owner terms.
    assert!(judge("Rights 3:10 at issue price of Rs 60", &input(None)).ready);
}

#[test]
fn each_open_company_check_holds_the_notice_and_says_why() {
    let cases: [(&str, fn(&mut ApprovalInput)); 8] = [
        ("SYMBOL_AND_ISIN", |i| {
            i.local.notice_isins = vec!["INE000A01029".into()]
        }),
        ("SYMBOL_AND_ISIN", |i| {
            i.local.notice_symbols = vec!["OTHERCO".into()]
        }),
        ("SYMBOL_AND_ISIN", |i| i.local.notice_isins.clear()),
        ("SYMBOL_AND_ISIN", |i| i.local.instrument = None),
        ("NO_LATER_SYMBOL_CHANGE", |i| {
            i.local.later_symbol_changes = vec!["OLDCO to FIXCO on 2025-06-01".into()]
        }),
        ("ONE_ISIN", |i| {
            i.local.isins_on_record.push("INE000A01029".into())
        }),
        ("NO_RIVAL_SECURITY", |i| {
            i.identity = IdentityStatus::Ambiguous
        }),
        ("EX_DATE_PRICE", |i| i.prices = Some(prices(75.0))),
    ];
    for (code, change) in cases {
        let mut doubtful = input(Some(owner()));
        change(&mut doubtful);
        let result = judge(PREMIUM, &doubtful);
        assert_eq!(result.status, ApprovalStatus::CompanyUnconfirmed, "{code}");
        assert_eq!(result.open_checks(), vec![code.to_string()]);
        assert!(!result.ready && !result.explanation.is_empty());
    }
}

#[test]
fn a_verified_identity_needs_no_local_agreement() {
    let mut verified = input(Some(owner()));
    verified.identity = IdentityStatus::Verified;
    verified.local.notice_isins.clear();
    verified.prices = Some(prices(75.0));
    let result = judge(PREMIUM, &verified);
    assert!(result.ready);
    assert_eq!(result.identity_basis, IdentityBasis::Verified);
}

#[test]
fn a_bse_notice_names_the_share_by_its_code() {
    let mut bse = input(Some(owner()));
    bse.local.exchange = "BSE".into();
    bse.local.notice_symbols = vec!["505192".into()];
    bse.local.instrument.as_mut().unwrap().bse_code = Some("505192".into());
    assert!(judge(PREMIUM, &bse).ready);
    bse.local.notice_symbols = vec!["505193".into()];
    assert_eq!(judge(PREMIUM, &bse).open_checks(), vec!["SYMBOL_AND_ISIN"]);
}

#[test]
fn the_owner_confirms_one_company_for_the_doubts_shown() {
    let mut doubtful = input(Some(owner()));
    doubtful.local.isins_on_record.push("INE000A01029".into());
    let mut terms = owner();
    terms.company = Some(CompanyConfirmation {
        reason: "Same company, the ISIN changed in 2019".into(),
        exchange: "NSE".into(),
        symbol: Some("FIXCO".into()),
        isin: Some("INE000A01011".into()),
        open_checks: vec!["ONE_ISIN".into()],
    });
    doubtful.owner = Some(terms);
    let result = judge(PREMIUM, &doubtful);
    assert!(result.ready);
    assert_eq!(result.identity_basis, IdentityBasis::OwnerConfirmed);

    // A doubt that appeared afterwards was never confirmed.
    let mut newer = doubtful.clone();
    newer.identity = IdentityStatus::Conflicting;
    let held = judge(PREMIUM, &newer);
    assert_eq!(held.status, ApprovalStatus::CompanyUnconfirmed);
    assert_eq!(
        held.next_action,
        "Choose Change the saved terms and give the reason why this notice belongs to this company."
    );
    // The confirmation belongs to the security it was given for.
    let mut moved = doubtful;
    moved.local.symbol = Some("NEWCO".into());
    assert_eq!(
        judge(PREMIUM, &moved).status,
        ApprovalStatus::CompanyUnconfirmed
    );
}

#[test]
fn other_holds_are_named_before_the_company_question() {
    let mut aside = input(Some(owner()));
    aside.set_aside = Some(SetAside {
        reason: "No document found".into(),
        at: "2026-12-24".into(),
    });
    assert_eq!(judge(PREMIUM, &aside).status, ApprovalStatus::SetAside);

    let mixed = "Rights 3:10 @ Premium Rs 50 With 6 Warrants For 50 Equity Shares";
    assert_eq!(
        judge(mixed, &input(Some(owner()))).status,
        ApprovalStatus::NotSupported
    );

    let mut inactive = input(Some(owner()));
    inactive.inactive = true;
    assert_eq!(
        judge(PREMIUM, &inactive).status,
        ApprovalStatus::InactiveSecurity
    );

    let mut unmatched = input(Some(owner()));
    unmatched.matched = false;
    assert_eq!(judge(PREMIUM, &unmatched).status, ApprovalStatus::Unmatched);

    let mut dear = owner();
    dear.issue_price = 100.0;
    dear.premium = Some(90.0);
    let mut above = input(Some(dear));
    above.stored = Some((3.0, 10.0, 100.0));
    assert_eq!(judge(PREMIUM, &above).status, ApprovalStatus::NoAdjustment);
}

#[test]
fn prices_must_be_of_the_ex_date_and_just_before_it() {
    let held = |change: fn(&mut ObservedPrices)| {
        let mut terms = owner();
        // Not even a confirmed company makes up for a missing price.
        terms.company = Some(CompanyConfirmation {
            reason: "Checked".into(),
            exchange: "NSE".into(),
            symbol: Some("FIXCO".into()),
            isin: Some("INE000A01011".into()),
            open_checks: vec!["EX_DATE_PRICE".into()],
        });
        let mut gap = input(Some(terms));
        change(gap.prices.as_mut().unwrap());
        let result = judge(PREMIUM, &gap);
        assert_eq!(result.status, ApprovalStatus::PricesMissing);
        result.explanation
    };
    assert!(held(|p| p.ex_date = "2025-01-13".into()).contains("no saved price on the ex-date"));
    assert!(held(|p| p.previous_date = "2025-01-02".into()).contains("more than 7 days"));
    let mut none = input(Some(owner()));
    none.prices = None;
    assert_eq!(judge(PREMIUM, &none).status, ApprovalStatus::PricesMissing);
    let mut week = input(Some(owner()));
    week.prices.as_mut().unwrap().previous_date = "2025-01-03".into();
    assert!(judge(PREMIUM, &week).ready);
}

#[test]
fn the_owner_settles_the_ratio_only_with_a_reason() {
    let mut swapped = owner();
    swapped.new_shares = 10.0;
    swapped.held_shares = 3.0;
    swapped.document = Some(OwnerDocument {
        name: "Letter of offer".into(),
        date: "2025-01-02".into(),
    });
    let mut reversed = input(Some(swapped.clone()));
    reversed.stored = Some((10.0, 3.0, 60.0));
    // The notice reads 3:10, the owner's terms say 10 for every 3.
    assert_eq!(
        judge(PREMIUM, &reversed).status,
        ApprovalStatus::TermsNeeded
    );
    swapped.ratio_reason = Some("Page 2 of the letter of offer".into());
    reversed.owner = Some(swapped);
    assert_ne!(
        judge(PREMIUM, &reversed).status,
        ApprovalStatus::TermsNeeded
    );
}
