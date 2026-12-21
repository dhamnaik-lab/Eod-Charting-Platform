//! FIXTURE cases for CA-06. Values are invented digests.
use super::*;

fn deps() -> Dependencies {
    Dependencies {
        database: Some("db-A".into()),
        exchange: Some("NSE".into()),
        import_id: 42,
        components: Some("42:SPLIT".into()),
        source_revision: Some("evidence-7".into()),
        parsed_terms: Some("SPLIT 10 to 2".into()),
        dated_identity: Some("ABC INE000A01011".into()),
        policy: Some("CA_IMPORT_V1".into()),
        price_window: Some("bars-1".into()),
        related_ledger: Some("none".into()),
    }
}

fn checkpoint(d: &Dependencies) -> Checkpoint {
    Checkpoint {
        key: d.key().unwrap(),
        result_id: 900,
        recorded_day: 20_000,
    }
}

#[test]
fn unchanged_inputs_reuse_and_every_changed_input_is_named() {
    let base = deps();
    let saved = checkpoint(&base);
    assert_eq!(
        decide(Some(&saved), &base, Some(900), 20_000, false),
        Decision::Reuse
    );
    assert_eq!(
        decide(Some(&saved), &base, Some(900), 20_007, false),
        Decision::Reuse
    );

    let cases: Vec<(Box<dyn Fn(&mut Dependencies)>, Reason)> = vec![
        (
            Box::new(|d| d.database = Some("db-B".into())),
            Reason::DatabaseChanged,
        ),
        (
            Box::new(|d| d.exchange = Some("BSE".into())),
            Reason::ExchangeChanged,
        ),
        // A same-day companion appears: a paired event.
        (
            Box::new(|d| d.components = Some("42:SPLIT,43:BONUS".into())),
            Reason::ComponentSetChanged,
        ),
        // A late source revision.
        (
            Box::new(|d| d.source_revision = Some("evidence-8".into())),
            Reason::SourceRevised,
        ),
        (
            Box::new(|d| d.parsed_terms = Some("SPLIT 10 to 1".into())),
            Reason::TermsChanged,
        ),
        // A renamed symbol.
        (
            Box::new(|d| d.dated_identity = Some("ABCNEW INE000A01011".into())),
            Reason::IdentityChanged,
        ),
        (
            Box::new(|d| d.policy = Some("CA_IMPORT_V2".into())),
            Reason::PolicyChanged,
        ),
        // One new quotation.
        (
            Box::new(|d| d.price_window = Some("bars-2".into())),
            Reason::PriceWindowChanged,
        ),
        // A revoked or newly approved action.
        (
            Box::new(|d| d.related_ledger = Some("revoked 5".into())),
            Reason::LedgerChanged,
        ),
    ];
    for (change, reason) in cases {
        let mut current = deps();
        change(&mut current);
        assert_eq!(
            decide(Some(&saved), &current, Some(900), 20_000, false),
            Decision::Recompute(vec![reason]),
            "{reason:?}"
        );
    }
}

#[test]
fn every_doubt_forces_a_new_check() {
    let base = deps();
    let saved = checkpoint(&base);
    assert_eq!(
        decide(None, &base, Some(900), 20_000, false),
        Decision::Recompute(vec![Reason::NoCheckpoint])
    );
    assert_eq!(
        decide(Some(&saved), &base, Some(900), 20_000, true),
        Decision::Recompute(vec![Reason::FullRecheckRequested])
    );
    // The stored result was replaced or removed.
    assert_eq!(
        decide(Some(&saved), &base, Some(901), 20_000, false),
        Decision::Recompute(vec![Reason::StoredResultMissing])
    );
    assert_eq!(
        decide(Some(&saved), &base, None, 20_000, false),
        Decision::Recompute(vec![Reason::StoredResultMissing])
    );
    // Too old, or recorded in the future.
    for today in [20_008, 19_999] {
        assert_eq!(
            decide(Some(&saved), &base, Some(900), today, false),
            Decision::Recompute(vec![Reason::CheckpointTooOld])
        );
    }
    // A missing or empty input has no key at all.
    for change in [
        (|d: &mut Dependencies| d.database = None) as fn(&mut Dependencies),
        |d| d.price_window = Some(String::new()),
        |d| d.dated_identity = None,
    ] {
        let mut current = deps();
        change(&mut current);
        assert_eq!(current.key(), None);
        assert_eq!(
            decide(Some(&saved), &current, Some(900), 20_000, false),
            Decision::Recompute(vec![Reason::DependencyUnavailable])
        );
    }
    let mut missing = deps();
    missing.database = None;
    missing.related_ledger = None;
    assert_eq!(missing.unavailable(), vec!["database", "ledger"]);
    // A stored key in another shape is never trusted.
    let mut damaged = saved.clone();
    damaged.key = "abc".into();
    assert_eq!(
        decide(Some(&damaged), &base, Some(900), 20_000, false),
        Decision::Recompute(vec![Reason::CheckpointUnreadable])
    );
}

#[test]
fn keys_are_stable_and_belong_to_one_import() {
    let base = deps();
    assert_eq!(base.key(), deps().key());
    let key = base.key().unwrap();
    assert_eq!(key.split('.').count(), 9);
    let mut other = deps();
    other.import_id = 43;
    let saved = checkpoint(&base);
    // Another import with the same inputs never matches this checkpoint.
    assert!(matches!(
        decide(Some(&saved), &other, Some(900), 20_000, false),
        Decision::Recompute(reasons) if reasons.len() == 9
    ));
    // Several changes are all reported, in a stable order.
    let mut current = deps();
    current.price_window = Some("bars-2".into());
    current.source_revision = Some("evidence-8".into());
    assert_eq!(
        decide(Some(&saved), &current, Some(900), 20_000, false),
        Decision::Recompute(vec![Reason::SourceRevised, Reason::PriceWindowChanged])
    );
}
