//! Synthetic companies, prices and documents only.
use super::super::approval_revocation::{
    read_revocation_preview, revoke_approval_in_transaction, CorporateActionRevocationInput,
};
use super::*;
use crate::database::binary_eod::EodRecord;
use crate::database::eod_data::{load_canonical_adjusted_price_rows, resolve_instrument_context};

const NSE_NOTICE: &str = "https://www.nseindia.com/api/corporates-corporateActions";
const ISIN: &str = "INE000A01011";

struct Fixture {
    folder: tempfile::TempDir,
    c: Connection,
}

impl Fixture {
    /// Import 1: NSE FIXCO "Rights 3:10 @ Premium Rs 50/-", ex-date 10 January
    /// 2025, close before 100, ex-date open 92. Import 2: a BSE notice without
    /// any terms for the same prices.
    fn new() -> Self {
        let folder = tempfile::tempdir().unwrap();
        let c = Connection::open(folder.path().join(crate::database::DATABASE_FILE_NAME)).unwrap();
        crate::database::prepare_database_connection(&c).unwrap();
        c.execute_batch(
            "INSERT OR IGNORE INTO corporate_action_history_metadata(singleton_id, database_instance_id)
               VALUES (1, 'fixture-db');
             INSERT INTO instruments(symbol, exchange, isin, name, bse_security_code) VALUES
               ('FIXCO', 'NSE', 'INE000A01011', 'FIXCO LIMITED', NULL),
               ('FIXBSE', 'BSE', 'INE000B01019', 'FIXBSE LIMITED', '505192');
             INSERT INTO corporate_action_imports
               (id, dedupe_key, exchange, source, symbol, isin, bse_scrip_code, purpose_raw, ex_date,
                action_type, ratio_num, ratio_den, factor, price_factor, parse_status, review_status, message)
             VALUES
               (1, 'k1', 'NSE', 'NSE_API', 'FIXCO', 'INE000A01011', NULL, 'Rights 3:10 @ Premium Rs 50/-',
                '2025-01-10', 'RIGHTS', NULL, NULL, 1.0869565217391304, 0.92, 'PARSED', 'PENDING', 'EOD-implied'),
               (2, 'k2', 'BSE', 'BSE_API', 'FIXBSE', 'INE000B01019', '505192', 'Right Issue of Equity Shares',
                '2025-01-10', 'RIGHTS', NULL, NULL, NULL, NULL, 'NEEDS_REVIEW', 'NEEDS_REVIEW', NULL);",
        )
        .unwrap();
        let fixture = Self { folder, c };
        fixture.notice(1, "NSE_API", "FIXCO", Some(ISIN));
        fixture.notice(2, "BSE_API", "505192", None);
        for (exchange, symbol) in [("NSE", "FIXCO"), ("BSE", "FIXBSE")] {
            fixture.bars(exchange, symbol, &[(20250109, 98, 100), (20250110, 92, 91)]);
        }
        fixture
    }

    fn notice(&self, id: i64, source: &str, symbol: &str, isin: Option<&str>) {
        self.c
            .execute(
                "INSERT INTO corporate_action_import_evidence
                   (import_id, source_code, source_locator, captured_at, symbol_seen, isin_seen,
                    event_date_seen, raw_reference, note)
                 VALUES (?, ?, ?, '2025-06-01', ?, ?, '2025-01-10', '{}', 'fixture')",
                params![id, source, NSE_NOTICE, symbol, isin],
            )
            .unwrap();
    }

    fn bars(&self, exchange: &str, symbol: &str, bars: &[(u32, i64, i64)]) {
        let dir = self.folder.path().join("eod_data").join(exchange);
        fs::create_dir_all(&dir).unwrap();
        let mut records: Vec<EodRecord> = bars
            .iter()
            .map(|(date, open, close)| EodRecord {
                date: *date,
                flags: 0,
                open: open * 10_000,
                high: open.max(close) * 10_000,
                low: open.min(close) * 10_000,
                close: close * 10_000,
                prev_close: 0,
                volume: 100,
                oi: 0,
            })
            .collect();
        let path = dir.join(format!("{symbol}.eod"));
        BinaryEodFile::write_all(&path, symbol, exchange, 10000, &mut records).unwrap();
    }

    fn row(&self, id: i64) -> CorporateActionImportRow {
        get_import_row(&self.c, id).unwrap()
    }

    fn preview(&self, input: &RightsTermsInput) -> RightsTermsPreview {
        let row = self.row(input.import_id);
        let state = owner_state(&self.c, row.id).unwrap();
        prepare(&self.c, self.folder.path(), &row, &state, input)
            .unwrap()
            .0
    }

    fn save(&self, input: &RightsTermsInput) -> AppResult<()> {
        let mut input = input.clone();
        input.review_fingerprint =
            import_decision::review_fingerprint(&self.c, &self.row(input.import_id)).unwrap();
        run_connection_transaction(&self.c, |c| save_terms(c, self.folder.path(), &input))
    }

    fn undo(&self, id: i64) -> AppResult<()> {
        let evidence = owner_state(&self.c, id)?
            .current()
            .map(|s| s.evidence_id)
            .unwrap_or(0);
        run_connection_transaction(&self.c, |c| undo_terms(c, id, evidence))
    }

    fn approve(&self, id: i64) -> AppResult<CorporateActionImportApprovalResult> {
        approve_corporate_action_import_internal(
            &self.c,
            self.folder.path(),
            &CorporateActionImportApprovalInput {
                import_id: id,
                expected_database_path: self.folder.path().to_string_lossy().to_string(),
            },
        )
    }

    fn exact(&self, id: i64) -> Value {
        serde_json::to_value(
            import_decision::snapshot_with_identity(&self.c, Some(self.folder.path()), None, |c| {
                read_import_rows_by_ids(c, &[id])
            })
            .unwrap(),
        )
        .unwrap()[0]
            .clone()
    }

    fn count(&self, table: &str) -> i64 {
        self.c
            .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
            .unwrap()
    }
}

/// Face value 10 and premium 50, from a letter of offer.
fn nse_terms() -> RightsTermsInput {
    RightsTermsInput {
        import_id: 1,
        new_shares: Some(3.0),
        held_shares: Some(10.0),
        premium: Some(50.0),
        face_value: Some(10.0),
        document_name: Some("Letter of offer, page 1".into()),
        document_date: Some("2025-01-02".into()),
        ..Default::default()
    }
}

fn bse_terms() -> RightsTermsInput {
    RightsTermsInput {
        import_id: 2,
        issue_price: Some(60.0),
        premium: None,
        face_value: None,
        company_reason: Some("BSE code 505192 on the letter of offer".into()),
        ..nse_terms()
    }
}

#[test]
fn the_form_opens_with_what_is_known_and_asks_only_for_the_rest() {
    let f = Fixture::new();
    let empty = f.preview(&RightsTermsInput {
        import_id: 1,
        ..Default::default()
    });
    assert_eq!(empty.known.new_shares, Some(3.0));
    assert_eq!(empty.known.held_shares, Some(10.0));
    assert_eq!(empty.known.premium, Some(50.0));
    assert_eq!(empty.known.face_value, None);
    assert_eq!(empty.problems.len(), 2, "{:?}", empty.problems);

    let mut typed = nse_terms();
    typed.document_name = None;
    typed.document_date = None;
    let preview = f.preview(&typed);
    // Only the face value was typed, so its source is asked for.
    assert_eq!(preview.typed, vec!["FACE_VALUE"]);
    assert_eq!(preview.issue_price, Some(60.0));
    assert!(preview.needs_document && preview.problems.len() == 1);
    assert!(!preview.needs_company_confirmation && !preview.needs_ratio_confirmation);
    let approval = preview.approval.unwrap();
    assert!((approval.calculation.unwrap().terp - 1180.0 / 13.0).abs() < 1e-9);
    assert!((approval.price_difference_percent.unwrap() - 1.355_932).abs() < 1e-5);

    // The same BSE notice has nothing filled in.
    let bse = f.preview(&RightsTermsInput {
        import_id: 2,
        ..Default::default()
    });
    assert_eq!(bse.known.new_shares, None);
    assert_eq!(bse.known.issue_price, None);
}

#[test]
fn wrong_entries_are_named_and_never_saved() {
    let f = Fixture::new();
    let before = (
        f.count("corporate_action_import_evidence"),
        f.count("corporate_action_import_decisions"),
    );
    let cases: Vec<(&str, RightsTermsInput)> = vec![
        (
            "new shares",
            RightsTermsInput {
                new_shares: Some(0.0),
                ..nse_terms()
            },
        ),
        (
            "not the face value plus the premium",
            RightsTermsInput {
                issue_price: Some(61.0),
                ..nse_terms()
            },
        ),
        (
            "This is the premium",
            RightsTermsInput {
                face_value: None,
                issue_price: Some(50.0),
                ..nse_terms()
            },
        ),
        (
            "where you found it",
            RightsTermsInput {
                document_name: None,
                document_date: None,
                ..nse_terms()
            },
        ),
        (
            "both the document name",
            RightsTermsInput {
                document_date: None,
                ..nse_terms()
            },
        ),
        (
            "up to today",
            RightsTermsInput {
                document_date: Some("2999-01-01".into()),
                ..nse_terms()
            },
        ),
        (
            "up to today",
            RightsTermsInput {
                document_date: Some("02-01-2025".into()),
                ..nse_terms()
            },
        ),
        (
            "Confirm that the document gives 10",
            RightsTermsInput {
                new_shares: Some(10.0),
                held_shares: Some(3.0),
                ..nse_terms()
            },
        ),
        (
            "at least 10 characters",
            RightsTermsInput {
                new_shares: Some(10.0),
                held_shares: Some(3.0),
                ratio_reason: Some("sure".into()),
                ..nse_terms()
            },
        ),
    ];
    for (expected, input) in cases {
        let error = f.save(&input).unwrap_err();
        assert!(error.contains(expected), "{expected}: {error}");
    }
    // The screen must show the notice as it is now.
    let mut stale = nse_terms();
    stale.review_fingerprint = Some("old".into());
    let error = save_terms(&f.c, f.folder.path(), &stale).unwrap_err();
    assert!(error.contains("changed after you opened it"));
    assert_eq!(
        before,
        (
            f.count("corporate_action_import_evidence"),
            f.count("corporate_action_import_decisions")
        )
    );
    assert_eq!(f.row(1).cash_amount, None);
}

#[test]
fn an_nse_notice_goes_from_hold_to_saved_approved_revoked_and_undone() {
    let f = Fixture::new();
    let arrived = f.row(1);
    assert!(f.approve(1).is_err());
    f.save(&nse_terms()).unwrap();
    let saved = f.row(1);
    assert_eq!(
        (saved.ratio_num, saved.ratio_den, saved.cash_amount),
        (Some(3.0), Some(10.0), Some(60.0))
    );
    assert_eq!((saved.factor, saved.price_factor), (None, None));
    assert_eq!(saved.review_status, "PENDING");
    assert_eq!(
        saved.approved_corporate_action_id, None,
        "saving never approves"
    );
    assert_eq!(f.count("corporate_actions"), 0);
    let shown = f.exact(1);
    assert_eq!(shown["rightsApproval"]["status"], "READY");
    assert_eq!(shown["rightsApproval"]["identityBasis"], "CONSISTENT");
    assert_eq!(
        shown["rightsVerification"]["sourceTerms"]["issuePriceBasis"],
        "OWNER_CONFIRMED_TERMS"
    );
    assert_eq!(
        shown["rightsSavedTerms"]["terms"]["document"]["name"],
        "Letter of offer, page 1"
    );
    assert!(f.save(&nse_terms()).unwrap_err().contains("already saved"));

    let raw = f.folder.path().join("eod_data/NSE/FIXCO.eod");
    let before = fs::read(&raw).unwrap();
    let approved = f.approve(1).unwrap().approved_record.unwrap();
    let factor = 100.0 / (1180.0 / 13.0);
    assert!((approved.factor.unwrap() - factor).abs() < 1e-12);
    let context = resolve_instrument_context(&f.c, "FIXCO", "NSE")
        .unwrap()
        .unwrap();
    let chart =
        load_canonical_adjusted_price_rows(f.folder.path(), &f.c, &context, false, true).unwrap();
    assert!(
        (chart[0].close - 100.0 / factor).abs() < 0.01,
        "{}",
        chart[0].close
    );
    assert!((chart[1].close - 91.0).abs() < 1e-9);
    assert_eq!(fs::read(&raw).unwrap(), before);
    // Approved terms cannot be changed or undone.
    assert!(f
        .save(&nse_terms())
        .unwrap_err()
        .contains("already approved"));
    assert!(f.undo(1).unwrap_err().contains("already approved"));
    assert!(f.exact(1)["rightsApproval"].is_null());

    let action = f.row(1).approved_corporate_action_id.unwrap();
    let preview = read_revocation_preview(&f.c, action).unwrap();
    run_connection_transaction(&f.c, |c| {
        revoke_approval_in_transaction(
            c,
            &CorporateActionRevocationInput {
                corporate_action_id: action,
                expected_database_path: String::new(),
                expected_row_json: preview.row_json.clone(),
                expected_linked_import_ids: vec![1],
                reason: "Fixture".into(),
                confirmation: "REVOKE".into(),
            },
        )
    })
    .unwrap();
    // The revoke keeps the saved terms; only an explicit approval returns them.
    let revoked = f.row(1);
    assert_eq!(revoked.review_status, "NEEDS_REVIEW");
    assert_eq!(revoked.cash_amount, Some(60.0));
    assert_eq!(f.exact(1)["rightsApproval"]["status"], "READY");
    assert_eq!(f.count("corporate_actions"), 0);

    f.undo(1).unwrap();
    let undone = f.row(1);
    assert_eq!(
        (
            undone.ratio_num,
            undone.ratio_den,
            undone.cash_amount,
            undone.factor,
            undone.price_factor
        ),
        (
            arrived.ratio_num,
            arrived.ratio_den,
            arrived.cash_amount,
            arrived.factor,
            arrived.price_factor
        )
    );
    assert_eq!(undone.parse_status, arrived.parse_status);
    assert_eq!(undone.review_status, arrived.review_status);
    assert!(undone.message.unwrap().contains("Approval revoked"));
    assert!(f.approve(1).is_err());
    assert!(f.undo(1).unwrap_err().contains("no saved terms"));
    // Every answer is kept as its own row.
    let kept: i64 =
        f.c.query_row(
            "SELECT COUNT(*) FROM corporate_action_import_evidence WHERE source_code = ?",
            [OWNER_TERMS_SOURCE],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(kept, 2);
}

#[test]
fn undo_goes_back_one_save_at_a_time_and_a_repeated_save_counts() {
    let f = Fixture::new();
    f.save(&nse_terms()).unwrap();
    let mut second = nse_terms();
    second.face_value = Some(5.0);
    f.save(&second).unwrap();
    assert_eq!(f.row(1).cash_amount, Some(55.0));
    f.undo(1).unwrap();
    assert_eq!(f.row(1).cash_amount, Some(60.0));
    assert_eq!(f.exact(1)["rightsApproval"]["status"], "READY");
    f.undo(1).unwrap();
    assert_eq!(f.row(1).cash_amount, None);
    f.save(&nse_terms()).unwrap();
    assert_eq!(f.row(1).cash_amount, Some(60.0));
    f.undo(1).unwrap();
    assert_eq!(f.row(1).message.as_deref(), Some("EOD-implied"));
    // An evidence id from an older screen does nothing.
    f.save(&nse_terms()).unwrap();
    assert!(undo_terms(&f.c, 1, 1)
        .unwrap_err()
        .contains("Other terms were saved"));
}

#[test]
fn a_bse_notice_waits_for_the_company_and_then_follows_the_same_path() {
    let f = Fixture::new();
    let mut unconfirmed = bse_terms();
    unconfirmed.company_reason = None;
    let preview = f.preview(&unconfirmed);
    assert!(preview.needs_company_confirmation && preview.problems.is_empty());
    f.save(&unconfirmed).unwrap();
    assert_eq!(f.row(2).parse_status, "PARSED");
    assert_eq!(f.row(2).review_status, "PENDING");
    let error = f.approve(2).unwrap_err();
    assert!(error.contains("states no ISIN"), "{error}");

    f.save(&bse_terms()).unwrap();
    let shown = f.exact(2);
    assert_eq!(shown["rightsApproval"]["identityBasis"], "OWNER_CONFIRMED");
    assert_eq!(
        shown["rightsSavedTerms"]["terms"]["company"]["openChecks"],
        serde_json::json!(["SYMBOL_AND_ISIN"])
    );
    // A new doubt is not covered by the earlier answer.
    f.c.execute("INSERT INTO instrument_isin_history(exchange, symbol, isin) VALUES ('BSE', 'FIXBSE', 'INE000B01027')", []).unwrap();
    assert!(f.approve(2).unwrap_err().contains("More than one ISIN"));
    f.c.execute("DELETE FROM instrument_isin_history", [])
        .unwrap();
    assert!(f.approve(2).unwrap().approved_record.is_some());
}

#[test]
fn every_approval_route_asks_the_same_question() {
    let f = Fixture::new();
    f.save(&nse_terms()).unwrap();
    f.c.execute("INSERT INTO instrument_identity_history(exchange, old_symbol, new_symbol, current_symbol, effective_date, change_type) VALUES ('NSE', 'FIXCO', 'NEWFIX', 'NEWFIX', '2025-02-01', 'SYMBOL_CHANGE')", []).unwrap();
    let path = f.folder.path().to_string_lossy().to_string();
    let held = |error: String| {
        assert!(
            error.contains("stays on hold") && error.contains("FIXCO to NEWFIX on 2025-02-01"),
            "{error}"
        )
    };
    held(f.approve(1).unwrap_err());
    let bulk = approve_corporate_action_imports_internal(
        &f.c,
        f.folder.path(),
        &CorporateActionImportBulkApprovalInput {
            import_ids: vec![1],
            expected_database_path: path.clone(),
        },
    )
    .unwrap();
    assert_eq!((bulk.approved, bulk.failed), (0, 1));
    held(bulk.errors[0].message.clone());
    f.c.execute(
        "UPDATE corporate_action_imports SET review_status = 'PENDING_ISIN_MISMATCH' WHERE id = 1",
        [],
    )
    .unwrap();
    let exception = CorporateActionImportExceptionalApprovalInput {
        import_id: 1,
        reason: "Fixture reason text".into(),
        expected_database_path: path,
    };
    held(
        approve_corporate_action_import_with_isin_mismatch_internal(
            &f.c,
            f.folder.path(),
            &exception,
        )
        .unwrap_err(),
    );
    for (isin_exception, price_exception) in [(true, false), (false, true), (true, true)] {
        held(
            approve_corporate_action_import_without_transaction(
                &f.c,
                f.folder.path(),
                1,
                isin_exception,
                price_exception,
            )
            .unwrap_err(),
        );
    }
    assert_eq!(f.count("corporate_actions"), 0);

    // The owner's answer also settles the stored ISIN hold.
    let mut confirmed = nse_terms();
    confirmed.company_reason = Some("Renamed company, same shares".into());
    f.save(&confirmed).unwrap();
    f.approve(1).unwrap();
}

#[test]
fn a_notice_without_proof_leaves_the_work_list_and_can_come_back() {
    let f = Fixture::new();
    f.save(&nse_terms()).unwrap();
    let aside = |set: bool, reason: Option<&str>| set_notice_aside(&f.c, 1, set, reason);
    assert!(aside(true, Some("none"))
        .unwrap_err()
        .contains("at least 10 characters"));
    assert!(aside(false, None).unwrap_err().contains("not set aside"));
    let status = f.row(1).review_status;
    aside(true, Some("No letter of offer on NSE or BSE")).unwrap();
    assert!(aside(true, Some("No letter of offer on NSE or BSE")).is_err());
    assert_eq!(
        f.row(1).review_status,
        status,
        "the notice itself is unchanged"
    );
    assert_eq!(f.exact(1)["rightsApproval"]["status"], "SET_ASIDE");
    // List reads carry it too, so the work list can leave the notice out.
    let list = serde_json::to_value(
        import_decision::snapshot(&f.c, |c| list_import_rows(c, None)).unwrap(),
    )
    .unwrap();
    let listed = list
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["id"] == 1)
        .unwrap();
    assert_eq!(
        listed["rightsSetAside"]["reason"],
        "No letter of offer on NSE or BSE"
    );
    assert!(f.approve(1).unwrap_err().contains("Set aside"));
    assert!(
        f.save(&bse_terms()).is_ok(),
        "other notices are not affected"
    );
    let mut other = nse_terms();
    other.face_value = Some(5.0);
    assert!(f.save(&other).unwrap_err().contains("Reopen it first"));
    assert!(f.undo(1).unwrap_err().contains("Reopen it first"));
    aside(false, None).unwrap();
    assert!(f.exact(1)["rightsSetAside"].is_null());
    f.approve(1).unwrap();
}

#[test]
fn mixed_terms_other_actions_and_unmatched_notices_are_refused() {
    let f = Fixture::new();
    f.c.execute_batch(
        "UPDATE corporate_action_imports SET purpose_raw = 'Rights 3:10 @ Premium Rs 50 With 6 Warrants For 50 Equity Shares' WHERE id = 1;
         UPDATE corporate_action_imports SET review_status = 'UNRESOLVED' WHERE id = 2;",
    ).unwrap();
    assert!(f
        .save(&nse_terms())
        .unwrap_err()
        .contains("another component"));
    assert!(f
        .save(&bse_terms())
        .unwrap_err()
        .contains("not matched to a local company"));
    f.c.execute(
        "UPDATE corporate_action_imports SET action_type = 'DIVIDEND' WHERE id = 1",
        [],
    )
    .unwrap();
    assert!(f
        .save(&nse_terms())
        .unwrap_err()
        .contains("Only a rights notice"));
    assert!(set_notice_aside(&f.c, 1, true, Some("A long enough reason")).is_err());
}

#[test]
fn the_same_notice_fetched_again_is_not_stored_twice() {
    let f = Fixture::new();
    f.save(&nse_terms()).unwrap();
    let mut candidate = build_import_candidate_from_fields(
        &f.c,
        "NSE",
        "NSE_API",
        Some(NSE_NOTICE.into()),
        Some("FIXCO".into()),
        Some(ISIN.into()),
        None,
        Some("FIXCO LIMITED".into()),
        "Rights 3:10 @ Premium Rs 50/-".into(),
        Some("2025-01-10".into()),
        None,
    )
    .unwrap();
    // The notice arrived without a stored ratio in this fixture.
    candidate.ratio_num = None;
    candidate.ratio_den = None;
    assert_eq!(
        find_equivalent_import_row_id(&f.c, &candidate).unwrap(),
        Some(1)
    );
    f.undo(1).unwrap();
    assert_eq!(
        find_equivalent_import_row_id(&f.c, &candidate).unwrap(),
        Some(1)
    );
}

#[test]
fn load_and_validate_leaves_saved_terms_alone() {
    let f = Fixture::new();
    f.save(&bse_terms()).unwrap();
    let before = f.row(2);
    let refreshed =
        super::super::classification_refresh::refresh_classifications(&f.c, &[2]).unwrap();
    assert_eq!(
        serde_json::to_value(&refreshed[0]).unwrap(),
        serde_json::to_value(&before).unwrap()
    );
    // An unreadable saved row is a hold, never a guess.
    f.c.execute(
        "UPDATE corporate_action_import_evidence SET raw_reference = '{' WHERE source_code = ?",
        [OWNER_TERMS_SOURCE],
    )
    .unwrap();
    assert!(f.approve(2).unwrap_err().contains("cannot be read"));
    assert!(f.exact(2)["rightsApproval"].is_null());
}
