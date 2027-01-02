use super::*;
use crate::database::instrument_mutations::apply_corporate_action_internal;
use crate::database::{
    prepare_database_connection, resolve_instrument_context, CorporateActionInputPayload,
};
use serde_json::{json, Value};

const ACRYSIL_ISIN: &str = "INE482D01024";
const VENTURES_ISIN: &str = "INE477B01010";
const TEA_ISIN: &str = "INE341R01014";

pub fn database() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    prepare_database_connection(&connection).unwrap();
    connection
}

fn try_save(connection: &Connection, input: Value) -> AppResult<String> {
    let mut payload = json!({"exchange": "NSE", "source": "TEST"});
    for (key, value) in input.as_object().unwrap() {
        payload[key] = value.clone();
    }
    let payload: CorporateActionInputPayload = serde_json::from_value(payload).unwrap();
    apply_corporate_action_internal(connection, &payload, None).map(|saved| saved.current_symbol)
}

fn save(connection: &Connection, input: Value) -> String {
    try_save(connection, input).unwrap()
}

fn rename(old: &str, new: &str, date: &str) -> Value {
    json!({"actionType": "SYMBOL_CHANGE", "oldSymbol": old, "newSymbol": new,
        "currentSymbol": new, "effectiveDate": date})
}

fn instrument(connection: &Connection, symbol: &str, isin: Option<&str>, name: &str, active: bool) {
    connection
        .execute(
            "INSERT INTO instruments (symbol, exchange, isin, name, is_active)
             VALUES (?, 'NSE', ?, ?, ?)",
            params![symbol, isin, name, active],
        )
        .unwrap();
}

fn instrument_state(connection: &Connection, symbol: &str) -> (Option<String>, String, bool) {
    connection
        .query_row(
            "SELECT isin, name, is_active FROM instruments WHERE exchange = 'NSE' AND symbol = ?",
            [symbol],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .unwrap()
}

/// (old symbol, new symbol, current symbol) by date.
fn history(connection: &Connection) -> Vec<(String, String, String)> {
    connection
        .prepare(
            "SELECT old_symbol, new_symbol, current_symbol FROM instrument_identity_history
             ORDER BY effective_date, change_type, old_symbol",
        )
        .unwrap()
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)))
        .unwrap()
        .collect::<Result<Vec<_>, _>>()
        .unwrap()
}

fn current_symbols(connection: &Connection) -> Vec<String> {
    history(connection).into_iter().map(|row| row.2).collect()
}

fn resolved(connection: &Connection, symbol: &str) -> String {
    resolve_instrument_context(connection, symbol, "NSE")
        .unwrap()
        .unwrap()
        .current_symbol
}

#[test]
fn an_older_rename_saved_after_a_newer_one_keeps_the_newest_symbol() {
    let connection = database();
    instrument(&connection, "MID", Some("ISINOLD"), "Middle Limited", true);
    let mut newest = rename("MID", "NEW", "2022-11-18");
    newest["actionType"] = json!("BOTH");
    newest["isin"] = json!("ISINNEW");
    newest["oldName"] = json!("Middle Limited");
    newest["newName"] = json!("New Limited");
    assert_eq!(save(&connection, newest), "NEW");

    let mut older = rename("OLD", "MID", "2021-01-12");
    older["isin"] = json!("ISINOLD");
    older["currentName"] = json!("Old Limited");
    assert_eq!(save(&connection, older), "NEW");

    assert_eq!(current_symbols(&connection), ["NEW", "NEW"]);
    for symbol in ["OLD", "MID", "NEW"] {
        assert_eq!(resolved(&connection, symbol), "NEW");
    }
    // The late row neither renames the company nor brings the middle symbol back.
    assert_eq!(
        instrument_state(&connection, "NEW"),
        (Some("ISINNEW".into()), "New Limited".into(), true)
    );
    assert!(!instrument_state(&connection, "MID").2);
    let names: i64 = connection
        .query_row(
            "SELECT COUNT(*) FROM instrument_identity_history WHERE current_name = 'New Limited'",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(names, 2);
}

#[test]
fn every_saving_order_gives_the_same_current_symbols() {
    let events = [
        rename("A", "B", "2010-01-01"),
        rename("B", "C", "2015-01-01"),
        rename("C", "D", "2020-01-01"),
        json!({"actionType": "NAME_CHANGE", "currentSymbol": "C", "effectiveDate": "2017-01-01",
            "oldName": "Before", "newName": "After"}),
    ];
    let mut orders = 0;
    for code in 0..256_usize {
        let order = [code / 64, code / 16 % 4, code / 4 % 4, code % 4];
        if !(0..4).all(|index| order.contains(&index)) {
            continue;
        }
        orders += 1;
        let connection = database();
        for index in order {
            save(&connection, events[index].clone());
        }
        assert_eq!(current_symbols(&connection), ["D"; 4], "{order:?}");
    }
    assert_eq!(orders, 24);
}

/// The saved 2021 and 2022 renames of CARYSIL, as the import of 9 June 2026 wrote them.
fn save_carysil(connection: &Connection) {
    instrument(connection, "ACRYSIL", Some(ACRYSIL_ISIN), "ACRYSIL", true);
    let mut first = rename("1201210518", "ACRYSIL", "2021-01-12");
    first["currentName"] = json!("CARYSIL LIMITED");
    first["oldName"] = json!("ACRYSIL");
    first["newName"] = json!("CARYSIL LIMITED");
    save(connection, first);
    let mut second = rename("ACRYSIL", "CARYSIL", "2022-11-18");
    second["actionType"] = json!("BOTH");
    second["isin"] = json!(ACRYSIL_ISIN);
    second["oldName"] = json!("Acrysil Limited");
    second["newName"] = json!("CARYSIL LIMITED");
    save(connection, second);
}

#[test]
fn the_second_carysil_import_of_june_2026_keeps_carysil() {
    let connection = database();
    save_carysil(&connection);
    assert_eq!(current_symbols(&connection), ["CARYSIL", "CARYSIL"]);

    // The old name had changed, so the exact duplicate check did not see the repeat.
    let mut again = rename("1201210518", "ACRYSIL", "2021-01-12");
    again["oldName"] = json!("CARYSIL LIMITED");
    again["newName"] = json!("CARYSIL LIMITED");
    let error = try_save(&connection, again).unwrap_err();
    assert!(error.contains("already exists"), "{error}");
    assert_eq!(current_symbols(&connection), ["CARYSIL", "CARYSIL"]);
    assert_eq!(resolved(&connection, "ACRYSIL"), "CARYSIL");
    assert_eq!(resolved(&connection, "CARYSIL"), "CARYSIL");
}

#[test]
fn a_new_change_corrects_the_wrong_rows_of_the_same_company() {
    let connection = database();
    save_carysil(&connection);
    // The state left by the old writer, with the 2021 rename saved twice.
    connection
        .execute_batch(
            "INSERT INTO instrument_identity_history
               (exchange, isin, current_symbol, old_symbol, new_symbol, effective_date, change_type)
             SELECT exchange, isin, current_symbol, old_symbol, new_symbol, effective_date, change_type
             FROM instrument_identity_history WHERE old_symbol = '1201210518';
             UPDATE instrument_identity_history SET current_symbol = 'ACRYSIL';",
        )
        .unwrap();
    assert_eq!(resolved(&connection, "CARYSIL"), "ACRYSIL");
    save(
        &connection,
        json!({"actionType": "NAME_CHANGE", "currentSymbol": "CARYSIL",
            "effectiveDate": "2026-12-25", "oldName": "CARYSIL LIMITED", "newName": "Carysil Ltd"}),
    );
    assert_eq!(current_symbols(&connection), ["CARYSIL"; 4]);
    assert_eq!(resolved(&connection, "ACRYSIL"), "CARYSIL");
}

#[test]
fn a_name_change_under_a_former_symbol_does_not_bring_it_back() {
    let connection = database();
    save_carysil(&connection);
    let saved = save(
        &connection,
        json!({"actionType": "NAME_CHANGE", "currentSymbol": "ACRYSIL",
            "effectiveDate": "2023-05-01", "oldName": "CARYSIL LIMITED", "newName": "Carysil Ltd"}),
    );
    assert_eq!(saved, "CARYSIL");
    assert_eq!(current_symbols(&connection), ["CARYSIL"; 3]);
    assert!(!instrument_state(&connection, "ACRYSIL").2);
    assert_eq!(
        instrument_state(&connection, "CARYSIL"),
        (Some(ACRYSIL_ISIN.into()), "Carysil Ltd".into(), true)
    );
}

/// DTIL became DVL in three steps. A tea company uses the symbol DTIL today.
fn save_dhunseri(connection: &Connection) {
    for (old, new, date) in [
        ("DTIL", "DPTL", "2010-07-26"),
        ("DPTL", "DPL", "2014-11-12"),
        ("DPL", "DVL", "2019-01-02"),
    ] {
        let mut step = rename(old, new, date);
        step["isin"] = json!(VENTURES_ISIN);
        step["currentName"] = json!("Dhunseri Ventures Limited");
        save(connection, step);
    }
    instrument(connection, "DTIL", Some(TEA_ISIN), "Dhunseri Tea", true);
}

#[test]
fn a_symbol_used_again_by_another_company_stays_apart() {
    let connection = database();
    save_dhunseri(&connection);
    let ventures = instrument_state(&connection, "DVL");

    // No ISIN given: the one of the tea company is used, not the one behind DVL.
    let saved = save(
        &connection,
        json!({"actionType": "NAME_CHANGE", "currentSymbol": "DTIL",
            "effectiveDate": "2026-12-25", "oldName": "Dhunseri Tea", "newName": "New Tea"}),
    );
    assert_eq!(saved, "DTIL");
    assert_eq!(current_symbols(&connection), ["DVL", "DVL", "DVL", "DTIL"]);
    assert_eq!(instrument_state(&connection, "DVL"), ventures);
    assert_eq!(
        instrument_state(&connection, "DTIL"),
        (Some(TEA_ISIN.into()), "New Tea".into(), true)
    );

    // Each company is renamed once more; the other one does not follow.
    save(&connection, rename("DTIL", "NEWTEA", "2027-01-01"));
    assert_eq!(
        current_symbols(&connection),
        ["DVL", "DVL", "DVL", "NEWTEA", "NEWTEA"]
    );
    save(&connection, rename("DVL", "DHUNVEN", "2028-01-01"));
    assert_eq!(
        current_symbols(&connection),
        ["DHUNVEN", "DHUNVEN", "DHUNVEN", "NEWTEA", "NEWTEA", "DHUNVEN"]
    );
}

#[test]
fn bse_settlement_partitions_stay_apart() {
    let connection = database();
    let bse = |old: &str, new: &str, date: &str| {
        let mut input = rename(old, new, date);
        input["exchange"] = json!("BSE");
        input["isin"] = json!("INE000A01011");
        input
    };
    save(&connection, bse("OLDCO#", "MIDCO#", "2015-01-01"));
    save(&connection, bse("OLDCO", "MIDCO", "2015-01-01"));
    save(&connection, bse("MIDCO", "NEWCO", "2020-01-01"));
    assert_eq!(
        history(&connection)
            .into_iter()
            .map(|row| (row.0, row.2))
            .collect::<Vec<_>>(),
        [
            ("OLDCO".to_string(), "NEWCO".to_string()),
            ("OLDCO#".to_string(), "MIDCO#".to_string()),
            ("MIDCO".to_string(), "NEWCO".to_string()),
        ]
    );
}

/// The current symbols after saving two changes with one ISIN, in both orders.
fn both_orders(in_use: Option<&str>, first: &Value, second: &Value) -> [Vec<String>; 2] {
    [[first, second], [second, first]].map(|order| {
        let connection = database();
        if let Some(symbol) = in_use {
            instrument(&connection, symbol, Some("INE342J01019"), "Listed", true);
        }
        for input in order {
            let mut input = input.clone();
            input["isin"] = json!("INE342J01019");
            save(&connection, input);
        }
        current_symbols(&connection)
    })
}

#[test]
fn a_missing_rename_is_bridged_by_the_isin_in_both_orders() {
    let name = |symbol: &str, date: &str| {
        json!({"actionType": "NAME_CHANGE", "currentSymbol": symbol, "effectiveDate": date,
            "oldName": "Before", "newName": "After"})
    };
    let expected = |symbol: &str| [vec![symbol.to_string(); 2], vec![symbol.to_string(); 2]];

    // NSE lists no rename from WABCOINDIA to ZFCVINDIA, only the later name change.
    let wabco = rename("WABCO-TVS", "WABCOINDIA", "2011-09-06");
    assert_eq!(
        both_orders(None, &wabco, &name("ZFCVINDIA", "2022-04-01")),
        expected("ZFCVINDIA")
    );
    // The name list gives the present symbol, here on the day of the rename.
    assert_eq!(
        both_orders(
            None,
            &rename("GOLDIWIN", "ICICIGOLD", "2018-04-10"),
            &name("GOLDIETF", "2018-04-10")
        ),
        expected("GOLDIETF")
    );
    // After an earlier name change, the symbol in use decides.
    let early = name("ZFCVINDIA", "2005-01-01");
    for symbol in ["ZFCVINDIA", "WABCOINDIA"] {
        assert_eq!(both_orders(Some(symbol), &wabco, &early), expected(symbol));
    }
}

#[test]
fn a_repeated_symbol_change_is_refused_and_the_chart_history_stays_readable() {
    let connection = database();
    save_carysil(&connection);
    let before = history(&connection);
    for (kind, date) in [
        ("SYMBOL_CHANGE", "2022-11-18"),
        ("SYMBOL_CHANGE", "2022-11-21"),
        ("BOTH", "2022-11-21"),
    ] {
        let mut again = rename("ACRYSIL", "CARYSIL", date);
        again["actionType"] = json!(kind);
        again["oldName"] = json!("Another old name");
        again["newName"] = json!("Another new name");
        let error = try_save(&connection, again).unwrap_err();
        assert!(
            error.contains("already exists, dated 2022-11-18"),
            "{error}"
        );
    }
    assert_eq!(history(&connection), before);
    assert_eq!(resolved(&connection, "CARYSIL"), "CARYSIL");

    // Why it is refused: the chart reader accepts one link into a symbol.
    connection
        .execute_batch(
            "INSERT INTO instrument_identity_history
               (exchange, isin, current_symbol, old_symbol, new_symbol, effective_date, change_type)
             SELECT exchange, isin, current_symbol, old_symbol, new_symbol, effective_date, 'SYMBOL_CHANGE'
             FROM instrument_identity_history WHERE new_symbol = 'CARYSIL'",
        )
        .unwrap();
    let error = resolve_instrument_context(&connection, "CARYSIL", "NSE")
        .err()
        .unwrap();
    assert!(error.contains("Ambiguous"), "{error}");
}
