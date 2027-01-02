//! Database coverage for the India CA symbol provider.
use super::*;
use crate::database::binary_eod::{BinaryEodFile, EodRecord};
use crate::database::PriceRow;
use crate::database::{prepare_database_connection, PriceStorageMode};
use rusqlite::Connection;

fn fixture() -> Connection {
    let c = Connection::open_in_memory().unwrap();
    prepare_database_connection(&c).unwrap();
    c.execute_batch(
        "INSERT INTO instruments(symbol,exchange,name,isin,bse_security_code) VALUES
          ('JAYUSH','BSE','Jay Ushin','ISIN1','513252'), ('513252','BSE','513252',NULL,NULL),
          ('JAYUSH#','BSE','Jay Ushin','ISIN1',NULL), ('TCS','BSE','TCS','ISIN2',NULL);",
    )
    .unwrap();
    c
}

#[test]
fn saved_code_joins_legacy_history_without_mutating_source_files() {
    let c = fixture();
    let root = tempfile::tempdir().unwrap();
    let mut old = [EodRecord {
        date: 20110103,
        flags: 0,
        open: 1000000,
        high: 1100000,
        low: 900000,
        close: 1050000,
        prev_close: 0,
        volume: 10,
        oi: 0,
    }];
    let mut new = [EodRecord {
        date: 20231205,
        ..old[0]
    }];
    let p = root.path().join("eod_data/BSE/513252.eod");
    BinaryEodFile::write_all(&p, "513252", "BSE", 10000, &mut old).unwrap();
    BinaryEodFile::write_all(
        root.path().join("eod_data/BSE/JAYUSH.eod"),
        "JAYUSH",
        "BSE",
        10000,
        &mut new,
    )
    .unwrap();
    let before = std::fs::read(&p).unwrap();
    let context = resolve_instrument_context(&c, "JAYUSH", "BSE")
        .unwrap()
        .unwrap();
    assert!(context.related_symbols.contains(&"513252".into()));
    let rows = load_unified_price_rows_with_mode(
        root.path(),
        &c,
        &context,
        "2011-01-01",
        "2024-01-01",
        PriceStorageMode::Binary,
    )
    .unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0].date, "2011-01-03");
    assert_eq!(std::fs::read(&p).unwrap(), before);
    let t0 = resolve_instrument_context(&c, "JAYUSH#", "BSE")
        .unwrap()
        .unwrap();
    assert!(!t0.related_symbols.contains(&"513252".into()));
    let unmapped = resolve_instrument_context(&c, "TCS", "BSE")
        .unwrap()
        .unwrap();
    assert!(!unmapped.related_symbols.contains(&"532540".into()));
}

#[test]
fn ambiguous_code_and_conflicting_isin_fail_closed() {
    let c = fixture();
    // The production schema prevents ambiguous saved mappings at write time.
    assert!(c
        .execute(
            "UPDATE instruments SET bse_security_code='513252' WHERE symbol='TCS'",
            []
        )
        .is_err());
    c.execute(
        "UPDATE instruments SET isin='OTHER' WHERE symbol='513252'",
        [],
    )
    .unwrap();
    assert!(resolve_instrument_context(&c, "JAYUSH", "BSE")
        .err()
        .unwrap()
        .contains("ISIN"));
}

#[test]
fn overlap_conflict_is_not_silently_ranked_away() {
    let c = fixture();
    let context = resolve_instrument_context(&c, "JAYUSH", "BSE")
        .unwrap()
        .unwrap();
    let a = PriceRow {
        symbol: "513252".into(),
        date: "2023-12-05".into(),
        open: 100.0,
        high: 110.0,
        low: 90.0,
        close: 105.0,
        prev_close: None,
        volume: 10,
        open_interest: 0,
    };
    let mut b = a.clone();
    b.symbol = "JAYUSH".into();
    b.close = 106.0;
    let plugin = provider_plugin("BSE").unwrap();
    assert!(validate_merged_rows(
        plugin.symbol_resolver(),
        &a.date,
        &[a.clone(), b],
        &plugin_context(&context)
    )
    .is_err());
}
