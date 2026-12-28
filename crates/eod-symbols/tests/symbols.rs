//! A list as Definedge gives it, and a database as the app has it.

use eod_plugin_sdk::broker::{BrokerListedV1, BrokerSymbolKindV1};
use eod_symbols::links::{
    add, added, codes, decide, expired_on, is_there, isin_of, kind_of, read_links, remove,
    state_of, undo, AppSymbol, Reason, SymbolState,
};
use eod_symbols::{Search, SymbolList};
use rusqlite::Connection;
use tempfile::TempDir;

fn listed(code: &str, exchange: &str, symbol: &str, name: &str, isin: &str) -> BrokerListedV1 {
    BrokerListedV1 {
        code: code.to_string(),
        name: name.to_string(),
        description: (!isin.is_empty()).then(|| format!("{symbol} LIMITED")),
        kind: if exchange.ends_with("_INDEX") {
            BrokerSymbolKindV1::Index
        } else {
            BrokerSymbolKindV1::Share
        },
        exchange: exchange.to_string(),
        symbol: symbol.to_string(),
        expiry: None,
        strike: None,
        lot_size: Some(1),
        price_step: Some("0.05".to_string()),
        isin: (!isin.is_empty()).then(|| isin.to_string()),
    }
}

fn symbols() -> Vec<BrokerListedV1> {
    let future = BrokerListedV1 {
        kind: BrokerSymbolKindV1::Future,
        expiry: Some("2026-12-29".to_string()),
        ..listed("NFO|1", "NFO", "NIFTY", "NIFTY29DEC26F", "")
    };
    let option = |code: &str, kind, expiry: &str, strike: &str| BrokerListedV1 {
        kind,
        expiry: Some(expiry.to_string()),
        strike: Some(strike.to_string()),
        ..listed(code, "NFO", "NIFTY", &format!("NIFTY OPTION {code}"), "")
    };
    let (call, put) = (BrokerSymbolKindV1::Call, BrokerSymbolKindV1::Put);
    vec![
        listed("NSE|2885", "NSE", "RELIANCE", "RELIANCE-EQ", "INE002A01018"),
        listed("BSE|500325", "BSE", "RELIANCE", "RELIANCE", "INE002A01018"),
        listed("NSE|2031", "NSE", "M&M", "M&M-EQ", "INE101A01026"),
        listed(
            "NSE|7",
            "NSE",
            "KRISHNAGVK",
            "KRISHNAGVK-EQ",
            "INE586B01026",
        ),
        listed("NSE|8", "NSE", "MITTAL", "MITTAL-EQ", "INE997Y01035"),
        listed("NSE|9", "NSE", "INFRA", "INFRA-EQ", "INF000000001"),
        listed("NSE|26000", "NSE_INDEX", "NIFTY", "Nifty 50", ""),
        listed("NSE|26009", "NSE_INDEX", "BANKNIFTY", "Nifty Bank", ""),
        listed("NSE|26010", "NSE_INDEX", "INFRA", "Nifty Infra", ""),
        listed("BSE|5", "BSE", "BNKADD", "NIFTY BANK ETF", ""),
        future,
        option("NFO|2", put, "2026-12-29", "10000.00"),
        option("NFO|3", call, "2026-12-29", "9500.00"),
        option("NFO|4", call, "2026-12-29", "10000.00"),
        option("NFO|5", call, "2026-12-22", "10000.00"),
    ]
}

struct Setup {
    folder: TempDir,
    list: SymbolList,
    database: Connection,
}

fn setup() -> Setup {
    let folder = TempDir::new().unwrap();
    let path = folder.path().join("lists").join("broker.sqlite3");
    SymbolList::write(&path, "one", 5, &symbols()).unwrap();
    let database = Connection::open_in_memory().unwrap();
    database
        .execute_batch(
            "CREATE TABLE instruments (symbol TEXT, exchange TEXT, isin TEXT);
             INSERT INTO instruments VALUES
               ('RELIANCE', 'NSE', 'INE002A01018'), ('TAJGVK', 'NSE', 'INE586B01026'),
               ('MITTAL', 'NSE', 'INE997Y01027');
             CREATE TABLE intraday_partition_state (exchange TEXT, symbol TEXT);
             INSERT INTO intraday_partition_state VALUES
               ('NSE', 'BANKNIFTY'), ('CRYPTO', 'BTCUSD');",
        )
        .unwrap();
    Setup {
        list: SymbolList::open(&path).unwrap().unwrap(),
        folder,
        database,
    }
}

impl Setup {
    fn state(&self, exchange: &str, symbol: &str) -> SymbolState {
        let symbol = AppSymbol::new(exchange, symbol);
        let links = read_links(&self.database, "broker").unwrap();
        let isin = isin_of(&self.database, &symbol).unwrap();
        state_of(&self.list, &symbol, isin.as_deref(), links.get(&symbol)).unwrap()
    }

    fn offered(&self, exchange: &str, symbol: &str) -> Option<(Reason, String)> {
        match self.state(exchange, symbol) {
            SymbolState::Question { reason, offered } => Some((reason, offered.code)),
            _ => None,
        }
    }

    fn codes(&self, list: Option<&SymbolList>, symbols: &[(&str, &str)]) -> Vec<Option<String>> {
        let links = read_links(&self.database, "broker").unwrap();
        let symbols: Vec<_> = symbols
            .iter()
            .map(|(exchange, symbol)| AppSymbol::new(*exchange, *symbol))
            .collect();
        codes(&links, list, &symbols).unwrap()
    }

    fn tables(&self) -> i64 {
        let sql = "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table'";
        self.database.query_row(sql, [], |row| row.get(0)).unwrap()
    }
}

#[test]
fn a_list_is_searched_by_words_the_very_symbol_first() {
    let setup = setup();
    let search = |text: &str, kind, exchange| {
        let found = setup
            .list
            .search(&Search {
                text,
                kind,
                exchange,
                limit: 3,
            })
            .unwrap();
        let codes: Vec<_> = found.symbols.into_iter().map(|one| one.code).collect();
        (codes, found.total)
    };
    // The very name before a shorter symbol.
    assert_eq!(search("nifty bank", None, None).0, ["NSE|26009", "BSE|5"]);
    assert_eq!(search("infra", None, None).0, ["NSE|26010", "NSE|9"]);
    let share = Some(BrokerSymbolKindV1::Share);
    assert_eq!(search("infra", share, None).0, ["NSE|9"]);
    assert_eq!(search("reliance", None, Some("BSE")).0, ["BSE|500325"]);
    // BSE has the very word as its name too, and NSE comes first all the same.
    assert_eq!(search("reliance", None, None).0, ["NSE|2885", "BSE|500325"]);
    assert_eq!(search("m&m", None, None).0, ["NSE|2031"]);
    // Signs that SQL knows are only signs here.
    assert_eq!(search("%", None, None).1, 0);
    assert_eq!(search("'", None, None).1, 0);
    let (some, all) = search("", None, None);
    assert_eq!((some.len(), all), (3, 15));
    assert_eq!(setup.list.exchanges().unwrap().len(), 4);
    let one = setup.list.by_code("NSE|2885").unwrap().unwrap();
    assert_eq!(one, symbols()[0]);
}

#[test]
fn a_symbol_comes_before_its_contracts_and_these_by_day_and_strike() {
    let setup = setup();
    let search = |text: &str, kind| {
        let (exchange, limit) = (None, 50);
        let search = Search {
            text,
            kind,
            exchange,
            limit,
        };
        let found = setup.list.search(&search).unwrap().symbols;
        let codes = found.into_iter().map(|one| one.code);
        codes.collect::<Vec<_>>()
    };
    let nifty = search("nifty", None);
    assert_eq!(nifty[0], "NSE|26000");
    assert_eq!(nifty[1..6], ["NFO|1", "NFO|5", "NFO|3", "NFO|4", "NFO|2"]);
    // Then those that only have the word in a name.
    assert_eq!(nifty.len(), 9);
    let call = Some(BrokerSymbolKindV1::Call);
    assert_eq!(search("nifty 29dec 10000", call), ["NFO|4"]);
    assert_eq!(search("nifty-29dec2026-10000-pe", None), ["NFO|2"]);
    assert_eq!(search("nifty fut", None), ["NFO|1"]);
}

#[test]
fn a_contract_is_known_by_its_name_until_it_ends() {
    let setup = setup();
    let all = symbols();
    let (future, option) = (&all[10], &all[13]);
    assert_eq!(add(&setup.database, future), Ok(true));
    assert_eq!(add(&setup.database, option), Ok(true));
    assert_eq!(add(&setup.database, option), Ok(false));
    let name = AppSymbol::from(option);
    assert_eq!(name, AppSymbol::new("NFO", "NIFTY-29DEC2026-10000-CE"));
    assert!(is_there(&setup.database, &name).unwrap());
    assert!(matches!(
        setup.state("NFO", "NIFTY-29DEC2026-FUT"),
        SymbolState::Known { .. }
    ));
    // The broker's program finds it by its name. A code could be another one's later.
    let asked = [("NFO", "NIFTY-29DEC2026-10000-CE")];
    assert_eq!(setup.codes(Some(&setup.list), &asked), [None]);

    let row: (String, String, String, String) = setup
        .database
        .query_row(
            "SELECT kind, underlying, expiry, strike FROM market_symbols WHERE symbol = ?1",
            [&name.symbol],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
        )
        .unwrap();
    let wanted = ["call", "NIFTY", "2026-12-29", "10000.00"].map(String::from);
    assert_eq!([row.0, row.1, row.2, row.3], wanted);

    let ended = |today: &str| expired_on(&setup.database, &name, today).unwrap();
    assert_eq!(ended("2026-12-29"), None);
    assert_eq!(ended("2026-12-30").as_deref(), Some("2026-12-29"));
    assert_eq!(add(&setup.database, &all[1]), Ok(true));
    let share = AppSymbol::from(&all[1]);
    assert_eq!(expired_on(&setup.database, &share, "2030-01-01"), Ok(None));

    let kind = |symbol: &AppSymbol| kind_of(&setup.database, symbol).unwrap();
    assert_eq!(kind(&name), Some(BrokerSymbolKindV1::Call));
    assert_eq!(kind(&share), Some(BrokerSymbolKindV1::Share));
    // One that came another way.
    assert_eq!(kind(&AppSymbol::new("NSE", "NOTADDED")), None);
}

#[test]
fn a_new_list_takes_the_place_of_the_old_one() {
    let setup = setup();
    let path = setup.folder.path().join("lists").join("broker.sqlite3");
    // Also while somebody still has the old one open.
    SymbolList::write(&path, "two", 9, &symbols()[..1]).unwrap();
    let info = SymbolList::open(&path).unwrap().unwrap().info().unwrap();
    assert_eq!((info.loaded_at_ms, info.count), (9, 1));
    assert_eq!(info.source, "two");
    let missing = setup.folder.path().join("missing.sqlite3");
    assert!(SymbolList::open(&missing).unwrap().is_none());
    assert!(!missing.exists());
    std::fs::write(&missing, "no database").unwrap();
    assert!(SymbolList::open(&missing).unwrap().is_none());
}

#[test]
fn only_the_very_name_fits_and_the_rest_is_a_question() {
    let setup = setup();
    let known = |isin_differs| SymbolState::Known {
        name: String::new(),
        isin_differs,
    };
    let without_name = |state| match state {
        SymbolState::Known { isin_differs, .. } => known(isin_differs),
        other => other,
    };
    assert_eq!(without_name(setup.state("NSE", "RELIANCE")), known(false));
    assert_eq!(
        without_name(setup.state("NSE_INDEX", "NIFTY")),
        known(false)
    );
    assert_eq!(without_name(setup.state("NSE", "MITTAL")), known(true));
    // The share comes before the index of the same name.
    assert_eq!(without_name(setup.state("NSE", "INFRA")), known(false));

    let question = |reason, code: &str| Some((reason, code.to_string()));
    let index = question(Reason::IsAnIndex, "NSE|26009");
    assert_eq!(setup.offered("NSE", "BANKNIFTY"), index);
    let renamed = question(Reason::SameIsin, "NSE|7");
    assert_eq!(setup.offered("NSE", "TAJGVK"), renamed);
    let signs = question(Reason::OtherSigns, "NSE|2031");
    assert_eq!(setup.offered("NSE", "M-M"), signs);

    for (exchange, symbol) in [
        ("CRYPTO", "BTCUSD"),
        ("BSE", "M-M"),
        ("NSE", "RELIANC"),
        ("BSE", "NIFTY"),
        // A future has the symbol of its underlying, and is not it.
        ("NFO", "NIFTY"),
    ] {
        assert_eq!(setup.state(exchange, symbol), SymbolState::Unknown);
    }
    // Looking makes nothing.
    assert_eq!(setup.tables(), 2);
}

#[test]
fn a_decision_is_kept_for_its_broker_and_can_be_taken_back() {
    let setup = setup();
    let symbol = AppSymbol::new("NSE", "BANKNIFTY");
    let bank = setup.list.by_code("NSE|26009").unwrap().unwrap();
    decide(&setup.database, "broker", &symbol, Some(&bank)).unwrap();
    let linked = SymbolState::Linked {
        name: "Nifty Bank".to_string(),
    };
    assert_eq!(setup.state("NSE", "BANKNIFTY"), linked);
    let asked = [
        ("NSE", "BANKNIFTY"),
        ("NSE", "RELIANCE"),
        ("CRYPTO", "BTCUSD"),
    ];
    let only_linked = [Some("NSE|26009".to_string()), None, None];
    assert_eq!(setup.codes(Some(&setup.list), &asked), only_linked);
    assert_eq!(setup.codes(None, &asked), only_linked);
    assert!(read_links(&setup.database, "another").unwrap().is_empty());

    decide(&setup.database, "broker", &symbol, None).unwrap();
    assert_eq!(setup.state("NSE", "BANKNIFTY"), SymbolState::NotTheSame);
    assert_eq!(setup.codes(Some(&setup.list), &asked), [None, None, None]);
    undo(&setup.database, "broker", &symbol).unwrap();
    assert!(setup.offered("NSE", "BANKNIFTY").is_some());
}

#[test]
fn a_code_that_changed_is_followed_and_one_that_is_gone_is_not_used() {
    let setup = setup();
    let symbol = AppSymbol::new("NSE", "BANKNIFTY");
    let bank = setup.list.by_code("NSE|26009").unwrap().unwrap();
    decide(&setup.database, "broker", &symbol, Some(&bank)).unwrap();
    let path = setup.folder.path().join("next.sqlite3");
    let list_of = |symbols: &[BrokerListedV1]| {
        SymbolList::write(&path, "one", 6, symbols).unwrap();
        SymbolList::open(&path).unwrap().unwrap()
    };
    // The bank has a new number, and its old one belongs to another index.
    let changed = list_of(&[
        listed("NSE|5", "NSE_INDEX", "BANKNIFTY", "Nifty Bank", ""),
        listed("NSE|26009", "NSE_INDEX", "OTHER", "Another one", ""),
    ]);
    let asked = [("NSE", "BANKNIFTY")];
    let codes = setup.codes(Some(&changed), &asked);
    assert_eq!(codes, [Some("NSE|5".to_string())]);
    drop(changed);
    let gone = list_of(&[listed("NSE|26009", "NSE_INDEX", "OTHER", "Another one", "")]);
    assert_eq!(setup.codes(Some(&gone), &asked), [None]);
    let links = read_links(&setup.database, "broker").unwrap();
    let state = state_of(&gone, &symbol, None, links.get(&symbol)).unwrap();
    let name = "Nifty Bank".to_string();
    assert_eq!(state, SymbolState::Gone { name });
}

#[test]
fn a_symbol_is_added_once_and_never_among_the_daily_ones() {
    let setup = setup();
    let all = symbols();
    let count = |table: &str| -> i64 {
        let sql = format!("SELECT COUNT(*) FROM {table}");
        setup
            .database
            .query_row(&sql, [], |row| row.get(0))
            .unwrap()
    };
    // The daily work has it already.
    assert_eq!(add(&setup.database, &all[0]), Ok(false));
    assert_eq!(setup.tables(), 2);
    assert_eq!(add(&setup.database, &all[1]), Ok(true));
    assert_eq!(add(&setup.database, &all[1]), Ok(false));
    assert_eq!(add(&setup.database, &all[6]), Ok(true));
    assert_eq!((count("instruments"), count("market_symbols")), (3, 2));

    let names = |text, exchange| -> Vec<String> {
        let found = added(&setup.database, text, exchange, 50).unwrap();
        found.into_iter().map(|one| one.symbol.symbol).collect()
    };
    assert_eq!(names(None, None), ["NIFTY", "RELIANCE"]);
    assert_eq!(names(Some("limited"), None), ["RELIANCE"]);
    assert_eq!(names(None, Some("NSE_INDEX")), ["NIFTY"]);
    let bse = AppSymbol::new("BSE", "RELIANCE");
    assert_eq!(isin_of(&setup.database, &bse).unwrap(), all[1].isin);

    assert_eq!(remove(&setup.database, &bse), Ok(true));
    // One of the daily work stays.
    let nse = AppSymbol::new("NSE", "RELIANCE");
    assert_eq!(remove(&setup.database, &nse), Ok(false));
    assert_eq!(count("instruments"), 3);
}
