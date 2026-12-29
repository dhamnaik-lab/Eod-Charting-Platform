// Tests of the Symbol Manager with a database. The rules themselves are
// tested in crates/eod-symbols.

use super::*;
use tempfile::TempDir;

fn listed(code: &str, exchange: &str, symbol: &str) -> BrokerListedV1 {
    BrokerListedV1 {
        code: code.to_string(),
        name: symbol.to_string(),
        description: None,
        kind: BrokerSymbolKindV1::Share,
        exchange: exchange.to_string(),
        symbol: symbol.to_string(),
        expiry: None,
        strike: None,
        lot_size: None,
        price_step: None,
        isin: None,
    }
}

fn setup() -> (TempDir, SymbolList, Connection) {
    let folder = TempDir::new().unwrap();
    let file = folder.path().join("list.sqlite3");
    let long = "X".repeat(40);
    let symbols = [
        listed("1", "NSE", "ONE"),
        listed("2", "NSE", "TWO"),
        listed("3", "NSE", &long),
        BrokerListedV1 {
            kind: BrokerSymbolKindV1::Call,
            expiry: Some("2026-12-29".to_string()),
            strike: Some("25000.00".to_string()),
            ..listed("4", "NFO", "NIFTY")
        },
    ];
    SymbolList::write(&file, "broker", 1, &symbols).unwrap();
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch(
            "CREATE TABLE instruments (symbol TEXT, exchange TEXT, isin TEXT);
             INSERT INTO instruments VALUES ('ONE', 'NSE', NULL), ('OTHER', 'NSE', NULL);
             CREATE TABLE watchlists (id INTEGER PRIMARY KEY, name TEXT NOT NULL);
             INSERT INTO watchlists VALUES (7, 'Live');
             CREATE TABLE watchlist_items (
               watchlist_id INTEGER, symbol TEXT, exchange TEXT, sort_order INTEGER,
               PRIMARY KEY (watchlist_id, symbol, exchange)
             );
             INSERT INTO watchlist_items VALUES (7, 'OTHER', 'NSE', 4);",
        )
        .unwrap();
    let list = SymbolList::open(&file).unwrap().unwrap();
    (folder, list, connection)
}

fn codes(codes: &[&str]) -> Vec<String> {
    codes.iter().map(|code| (*code).to_string()).collect()
}

#[test]
fn symbols_go_into_the_database_and_to_the_end_of_the_watchlist() {
    let (_folder, list, connection) = setup();
    let add = |some: &[&str], watchlist| add_symbols(&connection, &list, &codes(some), watchlist);
    let answer = add(&["1", "2", "3", "9"], Some(7)).unwrap();
    assert_eq!(
        (answer.added, answer.already, answer.in_watchlist),
        (1, 1, 2)
    );
    // A name that is too long for the price files, and a code that is gone.
    assert_eq!(answer.refused.len(), 2, "{answer:?}");
    let (all, more) = managed_symbols(&connection, Some(7), 10).unwrap();
    let names: Vec<_> = all
        .iter()
        .map(|(symbol, live, added)| (symbol.symbol.as_str(), *live, *added))
        .collect();
    let wanted = [
        ("OTHER", true, false),
        ("ONE", true, false),
        ("TWO", true, true),
    ];
    assert_eq!((names.as_slice(), more), (wanted.as_slice(), false));

    // Again: nothing is there twice.
    let answer = add(&["1", "2"], Some(7)).unwrap();
    assert_eq!(
        (answer.added, answer.already, answer.in_watchlist),
        (0, 2, 0)
    );
    // The daily work's symbols are only looked at when they are live.
    let (all, more) = managed_symbols(&connection, None, 10).unwrap();
    assert_eq!((all.len(), more), (1, false));
    let (all, more) = managed_symbols(&connection, Some(7), 2).unwrap();
    assert_eq!((all.len(), more), (2, true));
}

#[test]
fn a_contract_goes_into_the_watchlist_under_its_own_name() {
    let (_folder, list, connection) = setup();
    let answer = add_symbols(&connection, &list, &codes(&["4"]), Some(7)).unwrap();
    assert_eq!((answer.added, answer.in_watchlist), (1, 1), "{answer:?}");
    let (all, _) = managed_symbols(&connection, Some(7), 10).unwrap();
    let option = AppSymbol::new("NFO", "NIFTY-29DEC2026-25000-CE");
    assert_eq!(all[1], (option, true, true));
}

#[test]
fn nothing_is_added_when_the_watchlist_is_gone() {
    let (_folder, list, connection) = setup();
    assert!(add_symbols(&connection, &list, &codes(&["2"]), Some(8)).is_err());
    assert!(add_symbols(&connection, &list, &[], None).is_err());
    assert!(links::added(&connection, None, None, 9).unwrap().is_empty());
}
