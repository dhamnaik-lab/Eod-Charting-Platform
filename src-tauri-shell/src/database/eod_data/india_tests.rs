//! Reading prices with the symbol rules of the India plugins.
use super::forward_cursor::ForwardSource;
use super::*;
use crate::database::binary_eod::{date_to_u32, BinaryEodFile, EodRecord};
use crate::database::database_use::CanonicalAccess;
use crate::database::{EodHistoryPageInput, PriceStorageMode};
use chrono::NaiveDate;
use rusqlite::{params, Connection};
use std::path::Path;
use tempfile::tempdir;

const FIRST_DATE: &str = "1900-01-01";
const DEFAULT_CUTOFF: &str = "2100-12-31";

#[test]
fn p3a2b_exchange_policy_is_loaded_only_from_a_compiled_provider() {
    crate::india_plugins::register_builtin_plugins();
    assert!(provider_plugin("NASDAQ").is_none());
    for exchange in ["BSE", "NSE_INDEX"] {
        assert_eq!(
            provider_plugin(exchange).is_some(),
            cfg!(feature = "plugin-india-ca")
        );
    }
}

fn setup_phase2_db(folder: &Path) -> Connection {
    let db_file = folder.join(crate::database::DATABASE_FILE_NAME);
    let conn = Connection::open(&db_file).unwrap();
    crate::database::prepare_database_connection(&conn).unwrap();
    conn
}

fn write_phase2_raw_eod(folder: &Path, exchange: &str, symbol: &str, bars: &[(u32, f64, u64)]) {
    let path = crate::database::storage_paths::eod_write_path(folder, exchange, symbol).unwrap();
    let scale = crate::database::binary_eod::DEFAULT_SCALE;
    let mut records: Vec<EodRecord> = bars
        .iter()
        .enumerate()
        .map(|(idx, &(date, close, volume))| {
            let scaled = (close * scale as f64).round() as i64;
            let prev_close = if idx == 0 {
                0
            } else {
                (bars[idx - 1].1 * scale as f64).round() as i64
            };
            EodRecord {
                date,
                flags: 0,
                open: scaled,
                high: (close * 1.05 * scale as f64).round() as i64,
                low: (close * 0.95 * scale as f64).round() as i64,
                close: scaled,
                prev_close,
                volume,
                oi: 0,
            }
        })
        .collect();
    BinaryEodFile::write_all(path, symbol, exchange, scale, &mut records).unwrap();
}

fn phase2_chart_request(
    symbol: &str,
    exchange: &str,
    adjusted: bool,
    include_dividend_adjustments: bool,
    include_rights_adjustments: bool,
    resolve_identity: bool,
    history_page: Option<EodHistoryPageInput>,
) -> EodDataInputPayload {
    EodDataInputPayload {
        symbol: symbol.to_string(),
        exchange: exchange.to_string(),
        from: None,
        to: None,
        adjusted: Some(adjusted),
        include_dividend_adjustments: Some(include_dividend_adjustments),
        include_rights_adjustments: Some(include_rights_adjustments),
        resolve_identity: Some(resolve_identity),
        history_page,
    }
}

#[test]
fn phase2_nse_index_gap_applies_compiled_provider_policy_on_fast_path() {
    let dir = tempdir().unwrap();
    let folder = dir.path();
    let conn = setup_phase2_db(folder);
    conn.execute(
        "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES ('NIFTY 50','NSE_INDEX','Nifty 50',1)",
        [],
    )
    .unwrap();
    write_phase2_raw_eod(
        folder,
        "NSE_INDEX",
        "NIFTY 50",
        &[
            (20240101, 21000.0, 0),
            (20240102, 21100.0, 0),
            (20240112, 21500.0, 0),
        ],
    );

    let req = phase2_chart_request("NIFTY 50", "NSE_INDEX", true, false, true, true, None);
    let oracle = read_chart_data(folder, &conn, &req, "NIFTY 50", "NSE_INDEX").unwrap();

    crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
    let fast = read_chart_data(folder, &conn, &req, "NIFTY 50", "NSE_INDEX").unwrap();

    assert_eq!(fast.bars[0].prev_close, None);
    assert_eq!(fast.bars[1].prev_close, Some(21000.0));
    let expected = (!cfg!(feature = "plugin-india-ca")).then_some(21100.0);
    assert_eq!(fast.bars[2].prev_close, expected);
    assert_eq!(
        serde_json::to_value(&fast).unwrap(),
        serde_json::to_value(&oracle).unwrap()
    );
}

/// A reviewed mapping can leave dates out. The calculated window must still be full.
#[test]
fn calculated_scan_bars_equal_the_stored_ones_when_dates_are_left_out() {
    let dir = tempdir().unwrap();
    let folder = dir.path();
    let conn = setup_phase2_db(folder);
    conn.execute_batch(
        "INSERT INTO instruments(symbol,exchange,name,is_active) VALUES ('MAPPED','NSE','Mapped',1);",
    )
    .unwrap();
    let bars: Vec<(u32, f64, u64)> = (1..=28)
        .map(|day| (20240200 + day, 100.0 + f64::from(day), 10))
        .collect();
    write_phase2_raw_eod(folder, "NSE", "MAPPED", &bars);
    let entries: Vec<serde_json::Value> = (10..=24)
        .map(|day| {
            serde_json::json!({
                "date": format!("2024-02-{day}"), "decision": "QUARANTINE", "route": null
            })
        })
        .collect();
    let map = serde_json::json!({
        "version": "READ_TIME_DATE_MAP_V1", "exchange": "NSE", "symbol": "MAPPED",
        "ruleVersion": "t", "reviewFingerprint": "t", "reviewedAt": "t", "entries": entries
    });
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?, ?)",
        params![read_time_mapping::key("NSE", "MAPPED"), map.to_string()],
    )
    .unwrap();
    assert!(read_time_mapping::load(&conn, "NSE", "MAPPED").is_some());

    let read =
        || read_adjusted_scan_bars_for_folder(folder, &conn, "MAPPED", "NSE", None, 10).unwrap();
    let calculated = read();
    assert!(calculated.calculated);
    assert_eq!(calculated.bars.len(), 10);
    crate::database::adjusted_eod::sync_adjusted_eod_for_folder(folder, &conn, false).unwrap();
    let stored = read();
    assert!(!stored.calculated);
    assert_eq!(calculated.bars, stored.bars);
}

#[test]
fn nsr7_forward_cursor_matches_all_canonical_bars_across_alias_and_storage_seams() {
    use crate::database::binary_eod::DEFAULT_SCALE;
    use chrono::Days;

    let fixture = tempfile::tempdir().unwrap();
    let folder = fixture.path();
    let mut conn = Connection::open(folder.join(crate::database::DATABASE_FILE_NAME)).unwrap();
    crate::database::prepare_database_connection(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO instruments(symbol, exchange, name) VALUES
         ('NIFTY','NSE_INDEX','NIFTY 50'), ('CNXNIFTY','NSE_INDEX','CNX Nifty');",
    )
    .unwrap();

    let start = NaiveDate::from_ymd_opt(2000, 1, 1).unwrap();
    let mut records = Vec::new();
    let transaction = conn.transaction().unwrap();
    for offset in (0..5024).filter(|offset| !(64..76).contains(offset)) {
        let date = (start + Days::new(offset)).format("%Y-%m-%d").to_string();
        let close = 100 + offset as i64;
        if offset % 2 == 0 {
            let price = close * i64::from(DEFAULT_SCALE);
            records.push(EodRecord {
                date: date_to_u32(&date),
                flags: 0,
                open: price,
                high: price,
                low: price,
                close: price,
                prev_close: 0,
                volume: 2,
                oi: 0,
            });
        } else {
            transaction
                .execute(
                    "INSERT INTO eod_prices(symbol,exchange,date,open,high,low,close,volume)
                 VALUES('CNXNIFTY','NSE_INDEX',?1,?2,?2,?2,?2,2)",
                    params![date, close],
                )
                .unwrap();
        }
    }
    transaction.commit().unwrap();
    let binary_path = folder.join("eod_data/NSE_INDEX/NIFTY.eod");
    BinaryEodFile::write_all(
        binary_path,
        "NIFTY",
        "NSE_INDEX",
        DEFAULT_SCALE,
        &mut records,
    )
    .unwrap();

    for mode in [PriceStorageMode::Binary, PriceStorageMode::Hybrid] {
        crate::database::set_price_storage_mode(&conn, mode.clone()).unwrap();
        let context = resolve_instrument_context(&conn, "NIFTY", "NSE_INDEX")
            .unwrap()
            .unwrap();
        for (page_size, cutoff) in [
            (1, DEFAULT_CUTOFF),
            (64, "2012-08-01"),
            (1000, DEFAULT_CUTOFF),
        ] {
            let oracle = load_unified_price_rows_with_mode(
                folder,
                &conn,
                &context,
                FIRST_DATE,
                cutoff,
                mode.clone(),
            )
            .unwrap()
            .iter()
            .map(scan_price_bar_from_row)
            .collect::<AppResult<Vec<_>>>()
            .unwrap();
            let source = ForwardSource::in_namespace(folder, folder).unwrap();
            let mut cursor = source
                .cursor(source.resolve("NIFTY", "NSE_INDEX").unwrap(), Some(cutoff))
                .unwrap();
            let mut budget = 10_000;
            let writer = CanonicalAccess::lock_writer_for_database(folder)
                .err()
                .unwrap();
            assert_eq!(writer, "CANONICAL_PRICE_STORE_BUSY");
            let mut paged = Vec::new();
            loop {
                let page = cursor.next_page(page_size, &mut budget, || false).unwrap();
                if page.is_empty() {
                    break;
                }
                assert!(page.len() <= page_size);
                paged.extend(page);
            }
            assert_eq!(
                paged, oracle,
                "page {page_size}, cutoff {cutoff}, storage {mode:?}"
            );
            if mode == PriceStorageMode::Hybrid && cutoff == DEFAULT_CUTOFF {
                assert_eq!(paged.len(), 5_012);
                assert_eq!(paged[64].prev_close, None);
            }
        }
    }
}

#[test]
fn nsr7_forward_cursor_keeps_bse_settlement_bars_separate() {
    let fixture = tempfile::tempdir().unwrap();
    let folder = fixture.path();
    let conn = Connection::open(folder.join(crate::database::DATABASE_FILE_NAME)).unwrap();
    crate::database::prepare_database_connection(&conn).unwrap();
    conn.execute_batch(
        "INSERT INTO instruments(symbol,exchange,isin) VALUES
         ('TEST','BSE','INE123A01001'), ('TEST#','BSE','INE123A01001');
         INSERT INTO eod_prices(symbol,exchange,date,open,high,low,close,volume) VALUES
         ('TEST','BSE','2026-11-20',10,10,10,10,1),
         ('TEST#','BSE','2026-11-20',20,20,20,20,1);",
    )
    .unwrap();
    let source = ForwardSource::in_namespace(folder, folder).unwrap();
    for (symbol, close) in [("TEST", 10.0), ("TEST#", 20.0)] {
        let mut cursor = source
            .cursor(source.resolve(symbol, "BSE").unwrap(), None)
            .unwrap();
        let mut budget = 10;
        let page = cursor.next_page(1, &mut budget, || false).unwrap();
        assert_eq!(page[0].close, close);
        assert!(cursor
            .next_page(1, &mut budget, || false)
            .unwrap()
            .is_empty());
    }
}
