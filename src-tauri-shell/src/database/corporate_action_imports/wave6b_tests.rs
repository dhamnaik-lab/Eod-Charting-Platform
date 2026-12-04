//! Wave 6b (AUD-B-04): the validation scan never links or approves an import;
//! explicit Approve links a renamed-symbol duplicate only under strict rules.
use super::*;

fn link_fixture() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch(
            "
            CREATE TABLE instrument_identity_history (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              exchange TEXT NOT NULL,
              old_symbol TEXT,
              new_symbol TEXT,
              effective_date TEXT
            );
            CREATE TABLE corporate_actions (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              symbol TEXT NOT NULL,
              exchange TEXT NOT NULL,
              effective_date TEXT NOT NULL,
              action_type TEXT NOT NULL,
              factor REAL,
              isin TEXT
            );
            INSERT INTO instrument_identity_history(exchange, old_symbol, new_symbol, effective_date)
              VALUES ('NSE', 'OLDCO', 'NEWCO', '2019-01-10');
            INSERT INTO corporate_actions(symbol, exchange, effective_date, action_type, factor, isin)
              VALUES ('NEWCO', 'NSE', '2019-01-15', 'SPLIT', 5.0, 'INE000A01011');
            ",
        )
        .unwrap();
    connection
}

fn link(connection: &Connection, ex_date: &str, factor: f64, isin: &str) -> Option<i64> {
    find_renamed_successor_corporate_action_id(
        connection, "NSE", "OLDCO", ex_date, "SPLIT", factor, isin,
    )
    .unwrap()
}

#[test]
fn wave6b_renamed_successor_links_only_with_equal_isin_and_dated_rename() {
    let connection = link_fixture();
    assert_eq!(
        link(&connection, "2019-01-15", 5.0, "INE000A01011"),
        Some(1)
    );
    // A different or missing ISIN, a different factor or a non-Split/Bonus never links.
    assert_eq!(link(&connection, "2019-01-15", 5.0, "INE999Z01019"), None);
    assert_eq!(link(&connection, "2019-01-15", 5.0, " "), None);
    assert_eq!(link(&connection, "2019-01-15", 2.0, "INE000A01011"), None);
    assert_eq!(
        find_renamed_successor_corporate_action_id(
            &connection,
            "NSE",
            "OLDCO",
            "2019-01-15",
            "DIVIDEND",
            5.0,
            "INE000A01011",
        )
        .unwrap(),
        None
    );
    // A rename dated after the ex-date, or undated, is not proof of the same event.
    connection
        .execute(
            "UPDATE instrument_identity_history SET effective_date = '2019-02-01'",
            [],
        )
        .unwrap();
    assert_eq!(link(&connection, "2019-01-15", 5.0, "INE000A01011"), None);
    connection
        .execute(
            "UPDATE instrument_identity_history SET effective_date = NULL",
            [],
        )
        .unwrap();
    assert_eq!(link(&connection, "2019-01-15", 5.0, "INE000A01011"), None);
}

#[test]
fn wave6b_validation_scan_has_no_approval_write() {
    let source = include_str!("../corporate_action_imports.rs").replace("\r\n", "\n");
    let start = source.find("\nfn scan_candidate(").expect("scan_candidate");
    let end = source[start..]
        .find("\nfn scan_result_row(")
        .map(|offset| start + offset)
        .expect("scan_result_row");
    let scan = &source[start..end];
    assert!(!scan.contains("mark_import_approved("));
    assert!(!scan.contains("review_status = 'APPROVED'"));
    assert!(source
        .contains("None => find_renamed_successor_corporate_action(connection, &import_row)?,"));
}
