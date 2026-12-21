//! CA-02C regression scenarios.
//!
//! Synthetic fixtures. The TIL and TILPP identifiers come from the documented
//! case; every date, price, volume and file below is invented for the test.
//! Nothing here assigns any real trading date. Actual TIL verification is a
//! Windows acceptance task against the owner's data.

use super::*;

const TIL_ISIN: &str = "INE806C01018";
const TILPP_ISIN: &str = "IN9806C01016";

fn til() -> Instrument {
    Instrument {
        exchange: "BSE".into(),
        official_code: Some("505196".into()),
        symbol: "TIL".into(),
        isin: Some(TIL_ISIN.into()),
        security_class: None,
        settlement_series: "ROLLING".into(),
    }
}

fn bar(route: &str, date: &str, close: f64, volume: i64) -> Quotation {
    Quotation {
        route: route.into(),
        date: date.into(),
        open: close - 1.0,
        high: close + 2.0,
        low: close - 2.0,
        close,
        volume,
        source: "FIXTURE_EOD".into(),
        reference: format!("fixture://eod/BSE/{route}.eod"),
    }
}

fn csv(rows: &[(&str, &str, &str, &str, f64, i64)]) -> Vec<u8> {
    let mut text = String::from(
        "TradDt,BizDt,Sgmt,Src,FinInstrmTp,FinInstrmId,ISIN,TckrSymb,SctySrs,OpnPric,HghPric,LwPric,ClsPric,TtlTradgVol\n",
    );
    for (date, code, isin, symbol, close, volume) in rows {
        text.push_str(&format!(
            "{date},{date},CM,BSE,STK,{code},{isin},{symbol},A,{:.2},{:.2},{:.2},{close:.2},{volume}\n",
            close - 1.0,
            close + 2.0,
            close - 2.0
        ));
    }
    text.into_bytes()
}

fn official(rows: &[(&str, &str, &str, &str, f64, i64)]) -> Vec<OfficialQuotation> {
    parse_official_daily_quotations(
        &csv(rows),
        "fixture-bhavcopy.csv",
        "fixture://official/bhavcopy.csv",
        "2026-12-22",
    )
    .unwrap()
}

fn mixed_bars() -> Vec<Quotation> {
    vec![
        bar("TIL", "2026-04-15", 300.0, 1000),
        bar("505196", "2026-04-15", 300.0, 1000),
        bar("TIL", "2026-04-16", 310.0, 1200),
        bar("505196", "2026-04-16", 45.0, 90),
        bar("TIL", "2026-04-17", 46.0, 80),
        bar("505196", "2026-04-17", 312.0, 1100),
        bar("TIL", "2026-04-20", 315.0, 900),
        bar("505196", "2026-04-20", 47.0, 70),
        bar("TIL", "2026-04-21", 316.0, 950),
    ]
}

#[test]
fn each_disputed_date_is_judged_alone_against_official_quotations() {
    let evidence = official(&[
        ("2026-04-16", "505196", TIL_ISIN, "TIL", 310.0, 1200),
        ("2026-04-16", "890237", TILPP_ISIN, "TILPP", 45.0, 90),
        ("2026-04-17", "505196", TIL_ISIN, "TIL", 312.0, 1100),
        ("2026-04-17", "890237", TILPP_ISIN, "TILPP", 46.0, 80),
    ]);
    let result = review(&til(), &mixed_bars(), &evidence);
    assert_eq!(result.dates_compared, 4);
    // 15 April is identical in both histories and is not disputed.
    assert_eq!(
        result
            .disputed_dates
            .iter()
            .map(|d| d.date.as_str())
            .collect::<Vec<_>>(),
        ["2026-04-16", "2026-04-17", "2026-04-20"]
    );
    let on = |date: &str| {
        result
            .disputed_dates
            .iter()
            .find(|d| d.date == date)
            .unwrap()
    };
    assert_eq!(on("2026-04-16").use_route.as_deref(), Some("TIL"));
    // The owning history changes from one date to the next.
    assert_eq!(on("2026-04-17").use_route.as_deref(), Some("505196"));
    let other = on("2026-04-17")
        .bars
        .iter()
        .find(|b| b.route == "TIL")
        .unwrap();
    assert_eq!(other.verdict, "OTHER_INSTRUMENT");
    assert_eq!(other.matched_official_code.as_deref(), Some("890237"));
    assert_eq!(other.matched_isin.as_deref(), Some(TILPP_ISIN));
    // No official file for 20 April: the date stays disputed.
    let open = on("2026-04-20");
    assert_eq!(
        (open.status.as_str(), open.reason.as_str()),
        ("DISPUTED", "NO_OFFICIAL_QUOTATION")
    );
    assert!(open.use_route.is_none() && !open.missing_evidence.is_empty());
    assert_eq!(
        (
            result.proven_count,
            result.unresolved_count,
            result.history_complete
        ),
        (2, 1, false)
    );
}

#[test]
fn listing_window_volume_or_price_shape_never_assigns_a_bar() {
    // Without official evidence nothing is proven, whatever the prices look like.
    let none = review(&til(), &mixed_bars(), &[]);
    assert_eq!(none.proven_count, 0);
    assert!(none
        .disputed_dates
        .iter()
        .all(|d| d.status == "DISPUTED" && d.use_route.is_none()));

    // Official rows that name only the partly paid security prove nothing for TIL.
    let only_other = official(&[("2026-04-16", "890237", TILPP_ISIN, "TILPP", 45.0, 90)]);
    let result = review(&til(), &mixed_bars(), &only_other);
    let day = &result.disputed_dates[0];
    assert_eq!(day.reason, "INSTRUMENT_NOT_IN_OFFICIAL_FILE");
    assert!(day.use_route.is_none());

    // The ordinary code with the partly paid ISIN is not this instrument.
    let crossed = official(&[("2026-04-16", "505196", TILPP_ISIN, "TIL", 310.0, 1200)]);
    assert_eq!(review(&til(), &mixed_bars(), &crossed).proven_count, 0);

    // A T+0 row is not the ordinary line.
    let t0 = official(&[("2026-04-16", "505196", TIL_ISIN, "TIL#", 310.0, 1200)]);
    assert_eq!(review(&til(), &mixed_bars(), &t0).proven_count, 0);

    // Two official quotations for the security, or no stored bar equal to it.
    let twice = official(&[
        ("2026-04-16", "505196", TIL_ISIN, "TIL", 310.0, 1200),
        ("2026-04-16", "505196", TIL_ISIN, "TIL", 311.0, 1200),
    ]);
    assert_eq!(
        review(&til(), &mixed_bars(), &twice).disputed_dates[0].reason,
        "CONFLICTING_OFFICIAL_QUOTATIONS"
    );
    let unmatched = official(&[("2026-04-16", "505196", TIL_ISIN, "TIL", 999.0, 1)]);
    assert_eq!(
        review(&til(), &mixed_bars(), &unmatched).disputed_dates[0].reason,
        "NO_STORED_BAR_MATCHES"
    );
}

#[test]
fn reviewed_map_takes_only_proven_dates_and_is_reversible_by_removal() {
    let evidence = official(&[
        ("2026-04-16", "505196", TIL_ISIN, "TIL", 310.0, 1200),
        ("2026-04-16", "890237", TILPP_ISIN, "TILPP", 45.0, 90),
    ]);
    let result = review(&til(), &mixed_bars(), &evidence);
    let d = |s: &str| s.to_string();
    let at = "2026-12-22T10:00:00Z";
    let fp = result.review_fingerprint.clone();
    // An unproven date cannot be mapped; an undisputed date cannot be touched.
    assert!(build_map(&result, &fp, &[d("2026-04-17")], &[], at).is_err());
    assert!(build_map(&result, &fp, &[], &[d("2026-04-15")], at).is_err());
    assert!(build_map(&result, &fp, &[d("2026-04-16")], &[d("2026-04-16")], at).is_err());
    assert!(build_map(&result, &fp, &[], &[], at).is_err());
    assert!(build_map(&result, "stale", &[d("2026-04-16")], &[], at).is_err());

    let map = build_map(
        &result,
        &fp,
        &[d("2026-04-16")],
        &[d("2026-04-17"), d("2026-04-20")],
        at,
    )
    .unwrap();
    assert!(map.valid_for("BSE", "TIL") && !map.valid_for("BSE", "TILPP"));
    assert_eq!(
        map.decide("2026-04-16"),
        ReadDecision::UseRoute("TIL".into())
    );
    assert_eq!(map.decide("2026-04-17"), ReadDecision::Quarantined);
    assert_eq!(map.decide("2026-04-21"), ReadDecision::Unmapped);
    assert_eq!(map.quarantined_dates(), ["2026-04-17", "2026-04-20"]);
    assert_eq!(map.entries[0].evidence_sha256.as_ref().unwrap().len(), 64);
    // Stored form round-trips; a hand-edited form is refused.
    let stored = serde_json::to_string(&map).unwrap();
    let mut loaded: ReadTimeMap = serde_json::from_str(&stored).unwrap();
    assert_eq!(loaded, map);
    loaded.entries[1].route = Some("505196".into());
    assert!(!loaded.valid_for("BSE", "TIL"));
}

#[test]
fn review_is_deterministic_across_order_and_restart() {
    let evidence = official(&[("2026-04-16", "505196", TIL_ISIN, "TIL", 310.0, 1200)]);
    let first = review(&til(), &mixed_bars(), &evidence);
    let mut bars = mixed_bars();
    bars.reverse();
    let mut reversed = evidence.clone();
    reversed.reverse();
    let second = review(&til(), &bars, &reversed);
    assert_eq!(first, second);
    let restored: Review = serde_json::from_str(&serde_json::to_string(&first).unwrap()).unwrap();
    assert_eq!(first, restored);
    // New evidence changes the fingerprint, so an old confirmation goes stale.
    let more = official(&[
        ("2026-04-16", "505196", TIL_ISIN, "TIL", 310.0, 1200),
        ("2026-04-17", "505196", TIL_ISIN, "TIL", 312.0, 1100),
    ]);
    assert_ne!(
        first.review_fingerprint,
        review(&til(), &mixed_bars(), &more).review_fingerprint
    );
}

#[test]
fn official_file_parser_fails_closed() {
    assert!(parse_official_daily_quotations(b"a,b\n1,2\n", "x", "y", "2026-12-22").is_err());
    let mut bad = csv(&[("2026-04-16", "505196", TIL_ISIN, "TIL", 310.0, 1200)]);
    bad.extend_from_slice(b"2026-04-16,2026-04-16,CM,BSE,STK,1,X,Y,A,n/a,1,1,1,1\n");
    assert!(parse_official_daily_quotations(&bad, "x", "y", "2026-12-22").is_err());
    let rows = official(&[("2026-04-16", "505196", TIL_ISIN, "TIL", 310.0, 1200)]);
    assert_eq!(rows[0].provenance.row_locator, "line:2");
    assert_eq!(rows[0].settlement_series.as_deref(), Some("ROLLING"));
}
