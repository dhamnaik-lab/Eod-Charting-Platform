// Tests of taking a symbol out of a database. All prices are made up.

use super::*;
use crate::database::broker_minutes::store_broker_minutes;
use crate::database::intraday_bar_store::intraday_symbols;
use crate::database::intraday_daily_build::DailyBarClock;
use crate::database::intraday_format::{BarRecord, BAR_FLAG_IMPORTED};
use crate::database::live_tick_join::tests::{database, TestDatabase, OCT_1};
use crate::database::price_store_operation_lock::{
    test_price_store_scope, try_acquire_price_store_operation, PriceStoreOperationKind,
};
use eod_broker_host::AskedPeriod;

/// `ONE` and `TWO` on `X`, each with a price, in two watchlists, and linked.
fn two_symbols() -> TestDatabase {
    let target = database();
    target
        .connection
        .execute_batch(
            "CREATE TABLE watchlists (id INTEGER PRIMARY KEY, name TEXT);
             CREATE TABLE watchlist_items (watchlist_id INTEGER, symbol TEXT, exchange TEXT);
             CREATE TABLE market_symbols (exchange TEXT, symbol TEXT);
             CREATE TABLE broker_links (broker TEXT, exchange TEXT, symbol TEXT);
             CREATE TABLE instruments (symbol TEXT, exchange TEXT);
             INSERT INTO watchlists VALUES (1, 'Live'), (2, 'Mine');
             INSERT INTO watchlist_items VALUES (1, 'ONE', 'X'), (2, 'ONE', 'X'), (1, 'TWO', 'X'), (1, 'ONE', 'Y');
             INSERT INTO market_symbols VALUES ('X', 'ONE'), ('X', 'TWO');
             INSERT INTO broker_links VALUES ('played', 'X', 'ONE'), ('played', 'X', 'TWO');",
        )
        .unwrap();
    let owner = crate::database::broker_daily::DaysOwner {
        broker: "played".to_string(),
        name: "Played broker".to_string(),
        adjusted: false,
    };
    let price = 100_000_000;
    let bar = BarRecord {
        start_us: OCT_1,
        open: price,
        high: price,
        low: price,
        close: price,
        volume: 1,
        open_interest: 0,
        trade_count: 0,
        flags: BAR_FLAG_IMPORTED,
    };
    let period = AskedPeriod {
        from_us: OCT_1,
        to_us: OCT_1 + 60_000_000,
    };
    for symbol in ["ONE", "TWO"] {
        let clock = DailyBarClock::neutral(0);
        let (root, connection) = (target.root(), &target.connection);
        let names = ("X", symbol);
        let periods = (period, period);
        store_broker_minutes(root, connection, &owner, names, &[bar], periods, &clock).unwrap();
    }
    target
}

fn delete(target: &TestDatabase, typed: &str, busy: Option<&str>) -> Result<(), String> {
    let input = DeleteSymbolInput {
        database_path: String::new(),
        exchange: "x".to_string(),
        symbol: "one".to_string(),
        confirm_symbol: typed.to_string(),
    };
    let busy = busy.map(str::to_string);
    delete_symbol(target.root(), &target.connection, &input, busy)
}

/// Where the symbols are: the stored prices, and the rows of each table.
fn places(target: &TestDatabase) -> (Vec<String>, Vec<String>) {
    let stored = intraday_symbols(target.root()).unwrap();
    let stored = stored.into_iter().map(|(_, symbol)| symbol).collect();
    let rows = target
        .connection
        .prepare(
            "SELECT 'w ' || exchange || symbol FROM watchlist_items
             UNION ALL SELECT 'm ' || exchange || symbol FROM market_symbols
             UNION ALL SELECT 'l ' || exchange || symbol FROM broker_links ORDER BY 1",
        )
        .and_then(|mut select| select.query_map([], |row| row.get(0))?.collect())
        .unwrap();
    (stored, rows)
}

#[test]
fn a_symbol_goes_with_its_prices_and_no_other_does() {
    let _scope = test_price_store_scope();
    let target = two_symbols();
    let preview = read_symbol_delete(target.root(), &target.connection, "x", "one", None).unwrap();
    assert_eq!(preview.watchlists, ["Live", "Mine"]);
    assert_eq!((preview.intraday.bar_months, preview.refused), (1, None));
    delete(&target, " one ", None).unwrap();
    let (stored, rows) = places(&target);
    assert_eq!(stored, ["TWO"]);
    assert_eq!(rows, ["l XTWO", "m XTWO", "w XTWO", "w YONE"]);
    // Once more: nothing is left, and that is no fault.
    delete(&target, "ONE", None).unwrap();
}

#[test]
fn nothing_goes_without_the_right_word_or_while_prices_come_in() {
    let _scope = test_price_store_scope();
    let target = two_symbols();
    let before = places(&target);
    let problem = delete(&target, "TWO", None).unwrap_err();
    assert!(problem.contains("Type ONE"), "{problem}");
    assert_eq!(
        delete(&target, "ONE", Some("Connected.")).unwrap_err(),
        "Connected."
    );
    assert_eq!(places(&target), before);
}

#[test]
fn a_busy_store_keeps_the_whole_symbol() {
    let _scope = test_price_store_scope();
    let target = two_symbols();
    let before = places(&target);
    let import =
        try_acquire_price_store_operation(PriceStoreOperationKind::IntradayImport).unwrap();
    assert!(delete(&target, "ONE", None).is_err());
    assert_eq!(places(&target), before);
    drop(import);
}

#[test]
fn a_symbol_of_the_daily_work_is_refused() {
    let _scope = test_price_store_scope();
    for by_file in [true, false] {
        let target = two_symbols();
        if by_file {
            let path = storage_paths::eod_path(target.root(), "X", "ONE").unwrap();
            std::fs::create_dir_all(path.parent().unwrap()).unwrap();
            std::fs::write(path, b"daily").unwrap();
        } else {
            let sql = "INSERT INTO instruments VALUES ('ONE', 'X')";
            target.connection.execute_batch(sql).unwrap();
        }
        let before = places(&target);
        let problem = delete(&target, "ONE", None).unwrap_err();
        assert!(problem.contains("daily data of its own"), "{problem}");
        assert_eq!(places(&target), before);
    }
}
