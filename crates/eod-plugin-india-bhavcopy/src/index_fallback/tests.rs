use super::*;
use crate::calendar_pure::generate_calendar_days;
use crate::csv_helpers::map_index_symbol;
use crate::transport::create_http_client;
use eod_feed_kit::testing::TestFolder;

fn request(symbol: &str, dates: &[&str]) -> Request {
    requests(symbol, &dates.iter().map(|s| s.to_string()).collect())
        .unwrap()
        .remove(0)
}

fn json_row(name: &str, date: &str, close: f64) -> serde_json::Value {
    serde_json::json!({"EOD_INDEX_NAME": name, "EOD_TIMESTAMP": date,
        "EOD_OPEN_INDEX_VAL": 100.0, "EOD_HIGH_INDEX_VAL": 110.0,
        "EOD_LOW_INDEX_VAL": 90.0, "EOD_CLOSE_INDEX_VAL": close, "HIT_TRADED_QTY": null})
}

fn payload(rows: Vec<serde_json::Value>) -> Vec<u8> {
    serde_json::to_vec(&serde_json::json!({"data": rows})).unwrap()
}

#[test]
fn multi_year_leap_chunks_have_no_overlap_and_no_2012_cutoff() {
    let dates: BTreeSet<_> = generate_calendar_days("2010-01-01", "2013-01-04")
        .unwrap()
        .into_iter()
        .collect();
    let chunks = requests("NIFTY", &dates).unwrap();
    let mut visited = BTreeSet::new();
    for chunk in chunks {
        assert!(
            (parse_trade_date(&chunk.task.to_date).unwrap()
                - parse_trade_date(&chunk.task.from_date).unwrap())
            .num_days()
                <= 365
        );
        for date in chunk.dates {
            assert!(visited.insert(date));
        }
    }
    assert_eq!(visited, dates);
    assert_eq!(
        request("NIFTY", &["2026-11-02"]).task.from_date,
        "2026-11-02"
    );
}

#[test]
fn observed_six_aliases_are_explicit_and_unknown_volume_is_preserved() {
    for (index, name) in SUPPORTED.iter().zip([
        "S&P CNX NIFTY",
        "CNX BANK",
        "CNX NIFTY JUNIOR",
        "CNX 100",
        "CNX 500",
        "CNX IT",
    ]) {
        let parsed = normalize(
            &payload(vec![json_row(name, "03-Jan-2011", 105.0)]),
            &request(index.symbol, &["2011-01-03"]),
            "2026-11-03",
        )
        .unwrap();
        assert_eq!(parsed.rows.len(), 1, "{name}");
        assert_eq!(parsed.rows[0].volume, None);
    }
}

#[test]
fn nifty_it_and_nifty_500_admit_2010_with_legacy_names() {
    let dates = ["2009-12-31", "2010-01-04"];
    for (symbol, name) in [("NIFTYIT", "CNX IT"), ("NIFTY500", "S&P CNX 500")] {
        let bytes = payload(vec![
            json_row(name, "31-Dec-2009", 104.0),
            json_row(name, "04-Jan-2010", 105.0),
        ]);
        let out = normalize(&bytes, &request(symbol, &dates), "2026-11-04").unwrap();
        assert!(out.held.contains_key(dates[0]));
        assert_eq!(out.rows.len(), 1);
        assert_eq!(out.rows[0].date, dates[1]);
    }
}

#[test]
fn wrong_identity_out_of_bounds_and_refusal_are_errors_not_empty_coverage() {
    let r = request("NIFTY", &["2011-01-03"]);
    for row in [
        json_row("NIFTY BANK", "03-Jan-2011", 105.0),
        json_row("Unknown NIFTY", "03-Jan-2011", 105.0),
        json_row("NIFTY 50", "04-Jan-2011", 105.0),
    ] {
        assert!(normalize(&payload(vec![row]), &r, "2026-11-03").is_err());
    }
    assert!(normalize(
        br#"{"error":true,"showMessage":"Denied"}"#,
        &r,
        "2026-11-03"
    )
    .is_err());
    assert!(normalize(br#"{}"#, &r, "2026-11-03").is_err());
    assert!(normalize(br#"{"data":[]}"#, &r, "2026-11-03")
        .unwrap()
        .rows
        .is_empty());
}

#[test]
fn captured_nifty500_legacy_name_accepts_five_rows_and_preserves_identity_guards() {
    let bytes = include_bytes!("fixtures/nifty500-20110103-20110107.json");
    let bytes = bytes.strip_suffix(b"\n").unwrap_or(bytes);
    assert_eq!(
        format!("{:x}", Sha256::digest(bytes)),
        "dda1e684315179ac55b4d447ce09fe73cc3f10c22712317dff431947a02d9d5e"
    );
    let dates = [
        "2011-01-03",
        "2011-01-04",
        "2011-01-05",
        "2011-01-06",
        "2011-01-07",
    ];
    let out = normalize(bytes, &request("NIFTY500", &dates), "2026-11-04").unwrap();
    assert_eq!(out.rows.len(), 5);
    assert!(out.held.is_empty());
    assert_eq!(
        out.rows.iter().map(|r| r.date.as_str()).collect::<Vec<_>>(),
        dates
    );
    assert!(out.rows.iter().all(|r| r.name == "S&P CNX 500"));
    assert_eq!(out.rows[0].prices, [4964.5, 4980.45, 4959.9, 4967.3]);
    assert_eq!(out.rows[0].volume, Some(419130570));
    assert_eq!(
        nse_index_alias_family("SPCNX500").unwrap().canonical,
        "NIFTY500"
    );
    assert!(nse_index_alias_family("SPCNX500SHARIAH").is_none());
    assert!(normalize(bytes, &request("NIFTY100", &dates), "2026-11-04")
        .err()
        .unwrap()
        .contains("Wrong response identity"));
    let bad = payload(vec![json_row("S&P CNX 500 UNKNOWN", "03-Jan-2011", 105.0)]);
    assert!(
        normalize(&bad, &request("NIFTY500", &["2011-01-03"]), "2026-11-04")
            .err()
            .unwrap()
            .contains("Unknown index alias: S&P CNX 500 UNKNOWN")
    );
}

#[test]
fn resolved_intervening_dates_are_filtered_and_duplicates_are_held() {
    let r = request("NIFTY", &["2011-01-03", "2011-01-05"]);
    let a = json_row("NIFTY 50", "03-Jan-2011", 105.0);
    let out = normalize(
        &payload(vec![
            a.clone(),
            a,
            json_row("NIFTY 50", "04-Jan-2011", 105.0),
            json_row("NIFTY 50", "05-Jan-2011", 105.0),
            json_row("NIFTY 50", "05-Jan-2011", 106.0),
        ]),
        &r,
        "2026-11-03",
    )
    .unwrap();
    assert_eq!(out.rows.len(), 1);
    assert_eq!(out.identical_duplicates, 1);
    assert_eq!(out.outside_unresolved_set, 1);
    assert_eq!(out.held.len(), 1);
}

#[test]
fn partial_ohlc_bad_volume_and_prelaunch_never_become_candles() {
    for field in [
        "EOD_OPEN_INDEX_VAL",
        "EOD_HIGH_INDEX_VAL",
        "EOD_LOW_INDEX_VAL",
    ] {
        let mut row = json_row("NIFTY 50", "03-Jan-2011", 105.0);
        row[field] = serde_json::Value::Null;
        let out = normalize(
            &payload(vec![row]),
            &request("NIFTY", &["2011-01-03"]),
            "2026-11-03",
        )
        .unwrap();
        assert!(out.rows.is_empty());
        assert_eq!(out.held.len(), 1);
    }
    let mut row = json_row("NIFTY 50", "03-Jan-2011", 105.0);
    row["HIT_TRADED_QTY"] = serde_json::json!(-1);
    assert!(normalize(
        &payload(vec![row]),
        &request("NIFTY", &["2011-01-03"]),
        "2026-11-03"
    )
    .unwrap()
    .rows
    .is_empty());
    let out = normalize(
        &payload(vec![json_row("NIFTY 50", "03-Jan-1995", 105.0)]),
        &request("NIFTY", &["1995-01-03"]),
        "2026-11-03",
    )
    .unwrap();
    assert!(out.rows.is_empty());
    assert_eq!(out.held.len(), 1);
}

#[test]
fn cancelled_fetch_makes_no_request() {
    let client = create_http_client().unwrap();
    assert!(fetch(&client, "http://127.0.0.1:1", &AtomicBool::new(true))
        .unwrap_err()
        .contains("cancelled"));
}

#[test]
fn evidence_is_content_addressed_and_durable() {
    let temp = TestFolder::new();
    let db = temp.path().join("fixture.db");
    let a = save_evidence(&db, "request", b"{}").unwrap();
    let b = save_evidence(&db, "request", b"{}").unwrap();
    assert_eq!(a, b);
    assert_eq!(fs::read(a).unwrap(), b"{}");
}

#[test]
fn retained_midcap_and_smallcap_responses_match_their_exact_storage_identities() {
    let dates = [
        "2016-07-08",
        "2016-07-11",
        "2016-07-12",
        "2016-07-13",
        "2016-07-14",
        "2016-07-15",
    ];
    let midcap = include_bytes!("fixtures/midcap100-20160708-20160715.json");
    let smallcap = include_bytes!("fixtures/smallcap100-20160708-20160715.json");
    for (symbol, request_name, response_name, bytes, hash) in [
        (
            "NIFTYMIDCAP100",
            "NIFTY MIDCAP 100",
            "NIFTY MIDCAP 100",
            midcap.as_slice(),
            "adfa74d2b5f841dfe638cc97847186af9381e3afbf5f83e45817c998f5d6b242",
        ),
        (
            "SMALLCAP100",
            "NIFTY SMALLCAP 100",
            "NIFTY SMLCAP 100",
            smallcap.as_slice(),
            "634cd1a2ebb94d432227823d0f4e538e0d0ab0dbacf62a346105c3dbd39f3be8",
        ),
    ] {
        assert_eq!(format!("{:x}", Sha256::digest(bytes)), hash);
        let task = request(symbol, &dates);
        assert_eq!(task.task.index_type, request_name);
        let result = normalize(bytes, &task, "2026-11-05").unwrap();
        assert!(result.held.is_empty());
        assert_eq!(
            result
                .rows
                .iter()
                .map(|r| r.date.as_str())
                .collect::<Vec<_>>(),
            dates
        );
        assert!(result.rows.iter().all(|r| r.name == response_name));
    }
    assert!(
        normalize(smallcap, &request("NIFTYMIDCAP100", &dates), "2026-11-05")
            .err()
            .unwrap()
            .contains("Wrong response identity")
    );
}

#[test]
fn retained_responses_for_four_more_indices_keep_identity_and_missing_dates() {
    let dates = [
        "2026-05-25",
        "2026-05-26",
        "2026-05-27",
        "2026-05-28",
        "2026-05-29",
    ];
    let cases: [(&str, &str, &str, &[u8], &str); 4] = [
        (
            "FINNIFTY",
            "NIFTY FINANCIAL SERVICES",
            "NIFTY FIN SERVICE",
            include_bytes!("fixtures/finnifty-20260525-20260529.json"),
            "76a01d54ee6f1f332fd8d1fbfc23c50bf0bc7a789ba35bbb30fd60b5756a4e54",
        ),
        (
            "MIDCPNIFTY",
            "NIFTY MIDCAP SELECT",
            "NIFTY MID SELECT",
            include_bytes!("fixtures/midcap-select-20260525-20260529.json"),
            "6f5bd4fedbad418601756769ebd4369219144cb9c8eb4915fddf93b78af00d29",
        ),
        (
            "NIFTYMIDCAP150",
            "NIFTY MIDCAP 150",
            "NIFTY MIDCAP 150",
            include_bytes!("fixtures/midcap150-20260525-20260529.json"),
            "a3d192f4407c69cee9d39126ade61b3fabd6b1b8adb7a62d11747f3be2bdfdfa",
        ),
        (
            "NIFTYSMALLCAP250",
            "NIFTY SMALLCAP 250",
            "NIFTY SMLCAP 250",
            include_bytes!("fixtures/smallcap250-20260525-20260529.json"),
            "ea1b55e6d83576e7e1ea222ffa139f4c5848357606384114d83e27260e6f676b",
        ),
    ];
    for (symbol, query_name, source_name, bytes, hash) in cases {
        assert_eq!(format!("{:x}", Sha256::digest(bytes)), hash);
        let task = request(symbol, &dates);
        assert_eq!(task.task.index_type, query_name);
        assert_eq!(map_index_symbol(source_name), symbol);
        let result = normalize(bytes, &task, "2026-11-05").unwrap();
        assert!(result.held.is_empty());
        assert!(result.rows.iter().all(|row| row.name == source_name));
        assert_eq!(
            result
                .rows
                .iter()
                .map(|row| row.date.as_str())
                .collect::<Vec<_>>(),
            [dates[0], dates[1], dates[2], dates[4]]
        );
        assert!(normalize(bytes, &request("NIFTY", &dates), "2026-11-05")
            .err()
            .unwrap()
            .contains("Wrong response identity"));
    }
}

#[test]
fn archive_success_avoids_fallback_and_partial_or_missing_archives_plan_only_gaps() {
    let date = "2011-01-03";
    let dates = BTreeSet::from([date.to_string()]);
    let csv = format!("INDEX_NAME,INDEX_DATE,OPEN_INDEX_VALUE,HIGH_INDEX_VALUE,LOW_INDEX_VALUE,CLOSING_INDEX_VALUE,VOLUME\n{}",
        SUPPORTED.iter().map(|i| format!("{},{date},100,110,90,105,0\n", i.name)).collect::<String>());
    let mut staged = vec![StagedDownload {
        task: DownloadTask {
            exchange: "NSE_INDEX".into(),
            trade_date: date.into(),
            candidates: vec![],
        },
        content: StagedDownloadContent::Csv(csv.clone()),
    }];
    assert!(unresolved_requests(&dates, &staged, &Existing::new())
        .unwrap()
        .is_empty());
    staged[0].content =
        StagedDownloadContent::Csv(csv.lines().take(2).collect::<Vec<_>>().join("\n"));
    assert_eq!(
        unresolved_requests(&dates, &staged, &Existing::new())
            .unwrap()
            .len(),
        SUPPORTED.len() - 1
    );
    assert_eq!(
        unresolved_requests(&dates, &[], &Existing::new())
            .unwrap()
            .len(),
        SUPPORTED.len()
    );
    let existing = HashMap::from([(
        ("NIFTY".into(), date.into()),
        vec![Some((scaled([100.0, 110.0, 90.0, 105.0]), 0))],
    )]);
    assert_eq!(
        unresolved_requests(&dates, &[], &existing).unwrap().len(),
        SUPPORTED.len() - 1
    );
}

#[test]
fn transport_refusal_empty_oversize_and_timeout_remain_distinct() {
    use std::net::TcpListener;
    use std::thread;
    use std::time::Duration;
    for (status, length, body, expected) in [
        ("403 Forbidden", 0, "", "403"),
        ("200 OK", 9_000_000, "", "8 MiB"),
        ("200 OK", 11, "{\"data\":[]}", "empty"),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = [0; 4096];
            let _ = stream.read(&mut buf);
            let _ = write!(
                stream,
                "HTTP/1.1 {status}\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}"
            );
        });
        let result = fetch(
            &create_http_client().unwrap(),
            &url,
            &AtomicBool::new(false),
        );
        server.join().unwrap();
        if expected == "empty" {
            assert!(normalize(
                &result.unwrap(),
                &request("NIFTY", &["2011-01-03"]),
                "2026-11-03"
            )
            .unwrap()
            .rows
            .is_empty());
        } else {
            assert!(result.unwrap_err().contains(expected));
        }
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (_stream, _) = listener.accept().unwrap();
        thread::sleep(Duration::from_millis(100));
    });
    let client = Client::builder()
        .timeout(Duration::from_millis(30))
        .build()
        .unwrap();
    assert!(fetch(&client, &url, &AtomicBool::new(false))
        .unwrap_err()
        .contains("source failure"));
    server.join().unwrap();
}
