use super::*;
use crate::csv_helpers::map_index_symbol;
use crate::nifty_history_pure::historical_date;

fn official(date: &str, name: &str, close: f64) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({"data":[{"EOD_INDEX_NAME":name,
        "EOD_TIMESTAMP":date,"EOD_OPEN_INDEX_VAL":100.0,"EOD_HIGH_INDEX_VAL":110.0,
        "EOD_LOW_INDEX_VAL":90.0,"EOD_CLOSE_INDEX_VAL":close,"HIT_TRADED_QTY":1000}]}))
    .unwrap()
}

fn input(file: Option<&Path>) -> NiftyHistoryInput {
    NiftyHistoryInput {
        file_path: file.map(|p| p.to_string_lossy().into()),
        from_date: "2024-01-01".into(),
        to_date: "2024-12-31".into(),
        verify_official: true,
    }
}

#[test]
fn historical_dates_reject_impossible_and_parse_supported_formats() {
    for value in [
        "1990-07-03",
        "03 Jul 1990",
        "03-JUL-1990",
        "03-07-1990",
        "19900703",
    ] {
        assert_eq!(historical_date(value).unwrap(), "1990-07-03");
    }
    assert!(historical_date("31-02-2024").is_err());
    assert!(historical_date("07/03/90").is_err());
}

#[test]
fn official_partial_ohlc_after_launch_retains_observations_without_a_candle() {
    let bytes = br#"{"data":[{"EOD_INDEX_NAME":"S&P CNX NIFTY","EOD_TIMESTAMP":"30-OCT-1996","EOD_OPEN_INDEX_VAL":0,"EOD_HIGH_INDEX_VAL":929.03,"EOD_LOW_INDEX_VAL":929.03,"EOD_CLOSE_INDEX_VAL":929.03}]}"#;
    let mut rows = parse_official(bytes, "1996-10-30", "1996-10-30", "2026-11-02").unwrap();
    assert_eq!(rows[0].open, None);
    assert_eq!(rows[0].high, Some(929.03));
    assert!(rows[0].record().is_err());
    let reference = rows.clone();
    assert!(verify_rows(&mut rows, &reference).is_empty());
    assert_eq!(rows[0].status, "HOLD");
}

#[test]
fn local_close_only_and_aliases_never_manufacture_candles() {
    let rows = parse_local(b"Index Name,Date,Open,High,Low,Close\nS&P CNX Nifty,03 Jul 1990,-,-,-,279.02\nCNX Nifty,02 Jan 2024,100,110,90,105\n", "2026-11-02").unwrap();
    assert!(rows[0].record().is_err());
    assert_eq!(rows[0].close, Some(279.02));
    assert_eq!(map_index_symbol(&rows[1].original_name), "NIFTY");
    assert_eq!(rows[1].volume, None);
}

#[test]
fn invalid_ohlc_duplicates_unrelated_names_and_future_are_rejected() {
    let csv = b"Index Name,Date,Open,High,Low,Close\nNIFTY 50,2024-01-02,100,99,90,105\nNIFTY 50,2024-01-03,NaN,110,90,105\nNIFTY BANK,2024-01-04,100,110,90,105\nNIFTY 50,2024-01-05,100,110,90,105\nNIFTY 50,2024-01-05,101,110,90,105\nNIFTY 50,2099-01-01,100,110,90,105\n";
    let rows = parse_local(csv, "2026-11-02").unwrap();
    assert_eq!(rows.iter().filter(|r| r.status == "REJECTED").count(), 6);
    assert!(validate_ohlc([100., f64::INFINITY, 90., 100.]).is_err());
}

#[test]
fn official_identity_range_schema_and_duplicates_fail_closed() {
    for bytes in [
        official("02-JAN-2024", "NIFTY BANK", 105.),
        official("02-JAN-2025", "NIFTY 50", 105.),
        official("02-JAN-2024", "NIFTY 50", 111.),
        b"<html>Denied</html>".to_vec(),
    ] {
        assert!(parse_official(&bytes, "2024-01-01", "2024-12-31", "2026-11-02").is_err());
    }
    let mut j: serde_json::Value =
        serde_json::from_slice(&official("02-JAN-2024", "NIFTY 50", 105.)).unwrap();
    let row = j["data"][0].clone();
    j["data"].as_array_mut().unwrap().push(row);
    assert!(parse_official(
        &serde_json::to_vec(&j).unwrap(),
        "2024-01-01",
        "2024-12-31",
        "2026-11-02"
    )
    .unwrap_err()
    .contains("duplicate"));
}

#[test]
fn local_source_disagreement_and_absent_official_dates_are_held() {
    let mut rows=parse_local(b"Index Name,Date,Open,High,Low,Close\nNIFTY 50,2024-01-02,100,110,90,104\nNIFTY 50,2024-01-03,100,110,90,105\n","2026-11-02").unwrap();
    let reference = parse_official(
        &official("02-JAN-2024", "NIFTY 50", 105.),
        "2024-01-01",
        "2024-12-31",
        "2026-11-02",
    )
    .unwrap();
    assert!(verify_rows(&mut rows, &reference).is_empty());
    assert_eq!(rows[0].status, "CONFLICT");
    assert_eq!(rows[1].status, "HOLD");
}

#[test]
fn prelaunch_prices_and_close_only_conflicts_remain_outside_analytics() {
    let mut rows=parse_local(b"Index Name,Date,Open,High,Low,Close\nCNX Nifty,01 Nov 1995,-,-,-,1004.50\nCNX Nifty,10 Nov 1995,100,110,90,105\n","2026-11-02").unwrap();
    let mut reference = rows.clone();
    reference[0].close = Some(1004.59);
    assert!(verify_rows(&mut rows, &reference).is_empty());
    assert_eq!(rows[0].status, "CONFLICT");
    assert_eq!(rows[1].status, "HOLD");
}

#[test]
fn bounded_official_range_is_explicit_and_future_is_rejected() {
    let mut request = input(None);
    assert!(validate_window(&request, "2026-11-02").is_ok());
    request.from_date = "1990-07-03".into();
    assert!(validate_window(&request, "2026-11-02").is_err());
    request.verify_official = false;
    request.file_path = Some("local.csv".into());
    assert!(validate_window(&request, "2026-11-02").is_ok());
    request.to_date = "2099-01-01".into();
    assert!(validate_window(&request, "2026-11-02").is_err());
}
