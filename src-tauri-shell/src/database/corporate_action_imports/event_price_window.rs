//! CA-02B read-only price-window evidence collection.
//!
//! Reads a few bars around the effective date from each candidate local price
//! history and hands them, with the CA-02A determination and its evidence, to
//! the India plugin rules. No write, fetch, repair, approval or identity
//! change happens here, and raw `.eod` files are opened for reading only.
use super::*;
use eod_plugin_india_ca::bse_code::is_security_code;
use eod_plugin_india_ca::event_date_identity::{Determination, Observation};
use eod_plugin_india_ca::event_price_window::{resolve, ActionTerms, Input, Quotation, Resolution};
use std::collections::BTreeSet;

/// Bars kept on each side of the effective date for every route.
const BARS_PER_SIDE: usize = 3;
const MAX_ROUTES: usize = 12;

fn safe_route(route: &str) -> bool {
    !route.is_empty()
        && route != "."
        && route != ".."
        && !route.contains(['/', '\\', ':', '\0'])
        && route.len() <= 64
}

/// Read the nearest bars of one exact local history. A missing or unreadable
/// file is an absent route, never an error for the whole read.
fn route_bars(folder: &Path, exchange: &str, route: &str, on: &str) -> Vec<Quotation> {
    let relative = format!("eod_data/{exchange}/{route}.eod");
    let path = folder
        .join("eod_data")
        .join(exchange)
        .join(format!("{route}.eod"));
    if !safe_route(route) || !safe_route(exchange) || !path.is_file() {
        return Vec::new();
    }
    let Ok(file) = BinaryEodFile::open(&path) else {
        return Vec::new();
    };
    let Ok(mut records) = file.read_all() else {
        return Vec::new();
    };
    let scale = file.header.price_scale as f64;
    if !(scale.is_finite() && scale > 0.0) {
        return Vec::new();
    }
    records.sort_by_key(|record| record.date);
    let split = records.partition_point(|record| record.date < date_to_u32(on));
    let start = split.saturating_sub(BARS_PER_SIDE);
    let end = (split + BARS_PER_SIDE).min(records.len());
    records[start..end]
        .iter()
        .map(|record| Quotation {
            route: route.to_string(),
            date: u32_to_date(record.date),
            open: record.open as f64 / scale,
            high: record.high as f64 / scale,
            low: record.low as f64 / scale,
            close: record.close as f64 / scale,
            volume: i64::try_from(record.volume).unwrap_or(i64::MAX),
            source: "EOD_BINARY".to_string(),
            reference: relative.clone(),
        })
        .collect()
}

fn positive(value: Option<f64>) -> Option<f64> {
    value.filter(|v| v.is_finite() && *v > 0.0)
}

fn terms(row: &CorporateActionImportRow) -> ActionTerms {
    let shares = matches!(row.action_type.as_str(), "SPLIT" | "BONUS");
    ActionTerms {
        supported: row.parse_status == "PARSED"
            && matches!(
                row.action_type.as_str(),
                "SPLIT" | "BONUS" | "DIVIDEND" | "RIGHTS" | "DEMERGER"
            ),
        mixed: shares && split_bonus_terms::blocker(&row.purpose_raw).is_some(),
        expected_price_divisor: if shares { positive(row.factor) } else { None },
    }
}

/// The history the existing price check reads first for this import.
fn default_route(c: &Connection, folder: &Path, row: &CorporateActionImportRow) -> Option<String> {
    let exists = |route: &str| {
        safe_route(route)
            && folder
                .join("eod_data")
                .join(&row.exchange)
                .join(format!("{route}.eod"))
                .is_file()
    };
    let symbol = row.symbol.as_deref()?.trim().to_ascii_uppercase();
    if exists(&symbol) {
        return Some(symbol);
    }
    if row.exchange != "BSE" {
        return None;
    }
    c.query_row(
        "SELECT CASE WHEN symbol = ?1 THEN bse_security_code ELSE symbol END
         FROM instruments
         WHERE exchange = 'BSE' AND (symbol = ?1 OR bse_security_code = ?1)
           AND bse_security_code IS NOT NULL AND TRIM(bse_security_code) <> ''
         ORDER BY COALESCE(is_active, 1) DESC, symbol LIMIT 1",
        params![symbol],
        |r| r.get::<_, Option<String>>(0),
    )
    .ok()
    .flatten()
    .filter(|alt| exists(alt))
}

pub(super) fn evaluate(
    c: &Connection,
    folder: &Path,
    row: &CorporateActionImportRow,
    identity: &Determination,
    evidence: &[Observation],
) -> Resolution {
    let mut routes: BTreeSet<String> = BTreeSet::new();
    let mut add = |value: Option<&str>| {
        if let Some(route) = value.map(|v| v.trim().to_ascii_uppercase()) {
            if safe_route(&route) {
                routes.insert(route);
            }
        }
    };
    add(row.symbol.as_deref());
    if row.exchange == "BSE" {
        add(row
            .bse_scrip_code
            .as_deref()
            .filter(|code| is_security_code(code.trim())));
    }
    for identity in identity.resolved.iter().chain(&identity.candidates) {
        add(identity.symbol.as_deref());
        add(identity.official_code.as_deref());
    }
    for observation in evidence {
        add(observation.symbol.as_deref());
    }
    let mut quotations = Vec::new();
    if let Some(on) = identity.effective_date.as_deref() {
        for route in routes.iter().take(MAX_ROUTES) {
            quotations.extend(route_bars(folder, &row.exchange, route, on));
        }
    }
    resolve(&Input {
        identity: identity.clone(),
        route_evidence: evidence.to_vec(),
        used_route: default_route(c, folder, row),
        terms: terms(row),
        quotations,
        // No official suspension source is retained yet. A gap therefore
        // reads as a missing quotation, never as a suspension.
        suspensions: Vec::new(),
    })
}

#[cfg(test)]
mod tests {
    use super::super::event_date_identity::{
        evaluate_with_evidence, load_master_captures, Subject,
    };
    use super::*;
    use crate::database::binary_eod::EodRecord;
    use eod_plugin_india_ca::event_date_identity::sha256_hex;
    use eod_plugin_india_ca::event_price_window::Status;

    // Synthetic fixtures only; they prove nothing about actual securities.
    fn write_bars(folder: &Path, route: &str, bars: &[(u32, i64, i64)]) -> String {
        let dir = folder.join("eod_data").join("BSE");
        fs::create_dir_all(&dir).unwrap();
        let path = dir.join(format!("{route}.eod"));
        let mut records: Vec<EodRecord> = bars
            .iter()
            .map(|(date, open, close)| EodRecord {
                date: *date,
                flags: 0,
                open: open * 10_000,
                high: open.max(close) * 10_000 + 10_000,
                low: open.min(close) * 10_000 - 10_000,
                close: close * 10_000,
                prev_close: 0,
                volume: 100,
                oi: 0,
            })
            .collect();
        BinaryEodFile::write_all(&path, route, "BSE", 10000, &mut records).unwrap();
        sha256_hex(&fs::read(&path).unwrap())
    }

    fn row(symbol: &str, code: Option<&str>, on: &str, factor: f64) -> CorporateActionImportRow {
        CorporateActionImportRow {
            verified_adjustment_target: None,
            instrument_is_active: None,
            id: 1,
            exchange: "BSE".into(),
            source: "BSE_API".into(),
            source_file: None,
            symbol: Some(symbol.into()),
            isin: None,
            bse_scrip_code: code.map(Into::into),
            company_name: None,
            purpose_raw: "Bonus 1:1".into(),
            ex_date: Some(on.into()),
            record_date: None,
            action_type: "BONUS".into(),
            ratio_num: None,
            ratio_den: None,
            old_face_value: None,
            new_face_value: None,
            cash_amount: None,
            factor: Some(factor),
            price_factor: None,
            parse_status: "PARSED".into(),
            review_status: "PENDING".into(),
            message: None,
            approved_corporate_action_id: None,
            imported_at: "2026-12-01".into(),
            approved_at: None,
            evidence_count: 0,
            evidence_sources: Vec::new(),
            latest_evidence_captured_at: None,
            latest_evidence_source_locator: None,
            latest_evidence_note: None,
        }
    }

    fn master(dir: &Path, stamp: &str, captured: &str, body: &str) {
        fs::create_dir_all(dir).unwrap();
        fs::write(dir.join(format!("{stamp}.csv")), body).unwrap();
        fs::write(
            dir.join(format!("{stamp}.manifest.json")),
            serde_json::json!({
                "source": "BSE_IDENTITY_MASTER",
                "url": "https://api.bseindia.com/BseIndiaAPI/api/LitsOfScripCSVDownload/w?Group=&Scripcode=&segment=Equity&status=",
                "sha256": sha256_hex(body.as_bytes()), "capturedAt": captured
            })
            .to_string(),
        )
        .unwrap();
    }

    fn run(
        folder: &Path,
        captures: &Path,
        r: &CorporateActionImportRow,
    ) -> (Determination, Resolution) {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE instruments (symbol TEXT, exchange TEXT, bse_security_code TEXT,
               isin TEXT, series TEXT, is_active INTEGER DEFAULT 1);
             INSERT INTO instruments (symbol,exchange,bse_security_code,isin) VALUES
               ('GYFTR','BSE','507912',NULL);",
        )
        .unwrap();
        let masters = load_master_captures(Some(captures));
        let (identity, evidence) =
            evaluate_with_evidence(&c, &Subject::of(r), None, &masters).unwrap();
        let window = evaluate(&c, folder, r, &identity, &evidence);
        (identity, window)
    }

    #[test]
    fn ca02b_master_capture_proves_its_own_date_and_bars_stay_with_their_owner() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path().join("db");
        let captures = root.path().join("captures");
        let header = "Security Code,Issuer Name,Security Id,Security Name,Status,Group,Face Value,ISIN No,Instrument\n";
        master(
            &captures,
            "a",
            "2026-03-06T03:00:00Z",
            &format!("{header}507912,FIXTURE,GYFTR,FIXTURE,Active,B,10,INE000A01010,Equity\n"),
        );
        let before = [
            write_bars(&folder, "507912", &[(20260305, 400, 410)]),
            write_bars(
                &folder,
                "GYFTR",
                &[(20260305, 50, 51), (20260306, 205, 207)],
            ),
        ];

        // The event falls on the capture date: the code owner is proven that day.
        let r = row("507912", None, "2026-03-06", 2.0);
        let (identity, window) = run(&folder, &captures, &r);
        assert_eq!(
            identity.resolved.as_ref().unwrap().symbol.as_deref(),
            Some("GYFTR")
        );
        // The code history supplies the earlier bar. The named history's
        // earlier bar is outside the proven day and is never borrowed.
        assert_eq!(window.status, Status::VerifiedPriceRoute);
        assert_eq!(window.previous.as_ref().unwrap().route, "507912");
        assert_eq!(window.previous.as_ref().unwrap().close, 410.0);
        assert_eq!(window.ex.as_ref().unwrap().route, "GYFTR");
        assert_eq!(
            window
                .routes_examined
                .iter()
                .map(|x| (x.route.as_str(), x.ownership.as_str()))
                .collect::<Vec<_>>(),
            vec![("507912", "OWNED"), ("GYFTR", "MIXED")]
        );
        assert_eq!(window, run(&folder, &captures, &r).1);

        // One day later nothing proves the owner, so no price is read as owned.
        let late = row("507912", None, "2026-03-09", 2.0);
        let (identity, window) = run(&folder, &captures, &late);
        assert!(identity.resolved.is_none());
        assert_eq!(window.status, Status::MissingIdentificationEvidence);
        assert!(window.previous.is_none() && window.ex.is_none());

        // Without the code history the existing check falls back to the named
        // history, whose earlier bar belongs to an unproven interval.
        let moved = root.path().join("507912.eod.aside");
        fs::rename(folder.join("eod_data/BSE/507912.eod"), &moved).unwrap();
        let (_, fallback) = run(&folder, &captures, &r);
        assert_eq!(fallback.status, Status::IncorrectPriceRoute);
        fs::rename(&moved, folder.join("eod_data/BSE/507912.eod")).unwrap();

        // A tampered capture is not evidence.
        fs::write(captures.join("a.csv"), "changed").unwrap();
        assert!(load_master_captures(Some(&captures)).is_empty());
        assert!(load_master_captures(None).is_empty());

        // Raw price files are untouched.
        let after = [
            sha256_hex(&fs::read(folder.join("eod_data/BSE/507912.eod")).unwrap()),
            sha256_hex(&fs::read(folder.join("eod_data/BSE/GYFTR.eod")).unwrap()),
        ];
        assert_eq!(before, after);
        assert!(route_bars(&folder, "BSE", "../GYFTR", "2026-03-06").is_empty());
    }
}
