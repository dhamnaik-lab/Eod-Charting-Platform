//! Full-database audit. Uses one SQLite snapshot and reads exact raw price windows.
use super::reconciliation_preflight::{
    expected_context_path, open_validated_read_only, validate_database_path,
};
use super::*;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

const VERSION: &str = "CA_HISTORY_V1";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HistoricalReport {
    database_path: String,
    database_id: String,
    build: Value,
    rule_version: &'static str,
    coverage: Vec<Coverage>,
    event_count: usize,
    component_count: usize,
    approved_link_count: usize,
    revoked_action_count: usize,
    source_outcomes: BTreeMap<String, usize>,
    ledger_outcomes: BTreeMap<&'static str, usize>,
    imports: Vec<SourceEntry>,
    ledger: Vec<LedgerEntry>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Coverage {
    exchange: String,
    source: String,
    earliest: String,
    latest: String,
    ranges: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct SourceEntry {
    import_id: i64,
    exchange: String,
    symbol: Option<String>,
    action_type: String,
    ex_date: Option<String>,
    review_status: String,
    decision: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct LedgerEntry {
    action_id: i64,
    exchange: String,
    symbol: String,
    action_type: String,
    ex_date: String,
    stored_factor: f64,
    import_ids: Vec<i64>,
    outcome: &'static str,
    reason: &'static str,
    owner: &'static str,
    next_action: &'static str,
    comparison_factor: Option<f64>,
    previous_date: Option<String>,
    previous_close: Option<f64>,
}

struct LedgerRow {
    id: i64,
    exchange: String,
    symbol: String,
    action_type: String,
    date: String,
    factor: f64,
    cash: Option<f64>,
    ratio_num: Option<f64>,
    ratio_den: Option<f64>,
}

fn positive(v: Option<f64>) -> Option<f64> {
    v.filter(|n| n.is_finite() && *n > 0.0)
}

fn same_factor(a: f64, b: f64) -> bool {
    (a - b).abs() <= 1e-10 * a.abs().max(b.abs()).max(1.0)
}

fn terms_family(row: &CorporateActionImportRow) -> Option<ParsedAction> {
    if let Some(components) = split_bonus_preparation::components(&row.purpose_raw) {
        return components
            .into_iter()
            .find(|p| p.action_type == row.action_type);
    }
    let parsed = parse_corporate_action_purpose(&row.purpose_raw);
    (parsed.action_type == row.action_type && parsed.parse_status == "PARSED").then_some(parsed)
}

// Use the exact ledger exchange and symbol. A missing window does not cause an
// alias, identity or cross-exchange inference in this retrospective screen.
fn exact_price_basis(folder: &Path, a: &LedgerRow) -> AppResult<Option<(String, f64)>> {
    if !matches!(a.exchange.as_str(), "NSE" | "BSE")
        || a.symbol.is_empty()
        || a.symbol.trim() != a.symbol
        || a.symbol == "."
        || a.symbol == ".."
        || a.symbol.ends_with('.')
        || a.symbol.chars().any(|ch| {
            ch.is_control() || matches!(ch, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
        })
    {
        return Ok(None);
    }
    let Ok(ex_date) = NaiveDate::parse_from_str(&a.date, "%Y-%m-%d") else {
        return Ok(None);
    };
    let Some(start) = ex_date.checked_sub_signed(ChronoDuration::days(7)) else {
        return Ok(None);
    };
    let Some(end) = ex_date.pred_opt() else {
        return Ok(None);
    };
    let path = folder
        .join("eod_data")
        .join(&a.exchange)
        .join(format!("{}.eod", a.symbol));
    if !path.try_exists().map_err(|e| e.to_string())? {
        return Ok(None);
    }
    let raw = BinaryEodFile::open(&path)?;
    let scale = raw.header.price_scale as f64;
    Ok(raw
        .read_range(
            date_to_u32(&start.to_string()),
            date_to_u32(&end.to_string()),
        )?
        .last()
        .and_then(|bar| {
            positive(Some(bar.close as f64 / scale)).map(|close| (u32_to_date(bar.date), close))
        }))
}

fn ledger_assessment(
    a: LedgerRow,
    peers: &[&CorporateActionImportRow],
    basis: AppResult<Option<(String, f64)>>,
) -> LedgerEntry {
    let agreement = peers.iter().all(|r| {
        r.exchange == a.exchange
            && r.action_type == a.action_type
            && r.ex_date.as_deref() == Some(a.date.as_str())
    });
    let terms = peers.iter().map(|r| terms_family(r)).collect::<Vec<_>>();
    let mut comparison_factor = None;
    let price_unreadable = basis.is_err();
    let basis = basis.ok().flatten();
    let (outcome, reason) = if positive(Some(a.factor)).is_none() || !agreement {
        ("CONFLICTING", "LEDGER_LINK_OR_FACTOR_CONFLICT")
    } else if a.action_type == "DEMERGER" {
        ("OUTSIDE_CURRENT_POLICY", "SCHEME_AUTHORITY_REVIEW")
    } else if !matches!(
        a.action_type.as_str(),
        "SPLIT" | "BONUS" | "DIVIDEND" | "RIGHTS"
    ) {
        ("OUTSIDE_CURRENT_POLICY", "FAMILY_OUTSIDE_REPLAY")
    } else if peers.is_empty() || peers.iter().all(|r| r.evidence_count == 0) {
        ("MISSING_EVIDENCE", "LINKED_SOURCE_EVIDENCE_MISSING")
    } else if matches!(a.action_type.as_str(), "SPLIT" | "BONUS") {
        let factors = terms
            .iter()
            .filter_map(|p| positive(p.as_ref()?.factor))
            .collect::<Vec<_>>();
        comparison_factor = factors.first().copied();
        if peers
            .iter()
            .any(|r| split_bonus_terms::blocker(&r.purpose_raw).is_some())
        {
            ("OUTSIDE_CURRENT_POLICY", "SECURITY_OR_TERMS_REVIEW")
        } else if factors.iter().any(|f| !same_factor(*f, a.factor)) {
            ("CONFLICTING", "SOURCE_FACTOR_DIFFERS")
        } else if factors.len() != peers.len() {
            ("MISSING_EVIDENCE", "SOURCE_FACTOR_UNAVAILABLE")
        } else {
            ("REPRODUCIBLE", "SOURCE_FACTOR_REPLAYS")
        }
    } else {
        let terms_match = terms.iter().flatten().all(|p| {
            p.cash_amount
                .zip(a.cash)
                .is_none_or(|(x, y)| same_factor(x, y))
                && (a.action_type != "RIGHTS"
                    || (p
                        .ratio_num
                        .zip(a.ratio_num)
                        .is_none_or(|(x, y)| same_factor(x, y))
                        && p.ratio_den
                            .zip(a.ratio_den)
                            .is_none_or(|(x, y)| same_factor(x, y))))
        });
        let terms_complete = a.cash.is_some()
            && terms.iter().all(|p| {
                p.as_ref().is_some_and(|p| {
                    p.cash_amount.is_some()
                        && (a.action_type != "RIGHTS"
                            || (positive(p.ratio_num).is_some() && positive(p.ratio_den).is_some()))
                })
            });
        if !terms_match {
            ("CONFLICTING", "SOURCE_CASH_OR_RATIO_DIFFERS")
        } else if !terms_complete {
            ("MISSING_EVIDENCE", "CASH_OR_SUBSCRIPTION_TERMS_UNAVAILABLE")
        } else if price_unreadable {
            ("MISSING_EVIDENCE", "RAW_PRICE_WINDOW_UNREADABLE")
        } else if let Some((date, close)) = &basis {
            comparison_factor = positive(a.cash).and_then(|cash| if a.action_type == "DIVIDEND" {
                super::super::instrument_mutations::compute_dividend_adjustment_basis_from_values(date.clone(), *close, cash)
                    .ok().map(|r| r.computed_factor)
            } else {
                let (num, den) = (positive(a.ratio_num)?,positive(a.ratio_den)?);
                positive(Some(close / ((den * close + num * cash) / (den + num))))
            });
            match comparison_factor {
                Some(f) if same_factor(f, a.factor) => {
                    ("REPRODUCIBLE", "FACTOR_REPLAYS_WITH_CURRENT_RAW_CLOSE")
                }
                Some(_) => ("CONFLICTING", "CURRENT_RAW_BASIS_DIFFERS"),
                None => ("MISSING_EVIDENCE", "NO_VALID_COMPARISON_FACTOR"),
            }
        } else {
            ("MISSING_EVIDENCE", "EXACT_PRE_EVENT_RAW_CLOSE_UNAVAILABLE")
        }
    };
    let (owner, next_action) = match outcome {
        "REPRODUCIBLE" => ("None", "Keep the recorded effect and its history."),
        "OUTSIDE_CURRENT_POLICY" => (
            "Policy owner",
            "Verify dated authority and the adjustment basis.",
        ),
        "CONFLICTING" => (
            "Reviewer",
            "Compare the original decision with dated terms and prices.",
        ),
        _ => (
            "Reviewer",
            "Locate the missing source terms or exact raw price basis.",
        ),
    };
    let (previous_date, previous_close) =
        basis.map_or((None, None), |(date, close)| (Some(date), Some(close)));
    LedgerEntry {
        action_id: a.id,
        exchange: a.exchange,
        symbol: a.symbol,
        action_type: a.action_type,
        ex_date: a.date,
        stored_factor: a.factor,
        import_ids: peers.iter().map(|r| r.id).collect(),
        outcome,
        reason,
        owner,
        next_action,
        comparison_factor,
        previous_date,
        previous_close,
    }
}

fn query<T>(
    c: &Connection,
    sql: &str,
    map: impl FnMut(&rusqlite::Row<'_>) -> rusqlite::Result<T>,
) -> AppResult<Vec<T>> {
    let mut stmt = c.prepare(sql).map_err(|e| e.to_string())?;
    let rows = stmt.query_map([], map).map_err(|e| e.to_string())?;
    rows.collect::<Result<_, _>>().map_err(|e| e.to_string())
}

fn report(c: &Connection, folder: &Path, database_path: String) -> AppResult<HistoricalReport> {
    let tx = c.unchecked_transaction().map_err(|e| e.to_string())?;
    let db_id: String = tx.query_row("SELECT database_instance_id FROM corporate_action_history_metadata WHERE singleton_id=1",
        [], |row| row.get(0)).map_err(|e|e.to_string())?;
    let mut rows = query(
        &tx,
        &format!("{} ORDER BY id", import_row_sql("")),
        map_import_row,
    )?;
    hydrate_import_instrument_activity(&tx, &mut rows)?;
    let mut report = HistoricalReport {
        database_path,database_id:db_id,rule_version:VERSION,
        build:serde_json::from_str(include_str!("../../../gen/build-info.json")).unwrap_or_default(),
        coverage:query(&tx,"SELECT exchange,source,MIN(from_date),MAX(to_date),COUNT(*) FROM corporate_action_fetch_coverage GROUP BY exchange,source ORDER BY exchange,source",
            |r|Ok(Coverage{exchange:r.get(0)?,source:r.get(1)?,earliest:r.get(2)?,latest:r.get(3)?,ranges:r.get(4)?}))?,
        event_count:0,component_count:rows.len(),approved_link_count:0,
        revoked_action_count:tx.query_row("SELECT COUNT(*) FROM corporate_action_revocations",[],|r|r.get(0)).map_err(|e|e.to_string())?,
        source_outcomes:BTreeMap::new(),ledger_outcomes:BTreeMap::new(),imports:Vec::with_capacity(rows.len()),ledger:Vec::new(),
    };
    let mut by_action: HashMap<i64, Vec<CorporateActionImportRow>> = HashMap::new();
    let mut events = BTreeSet::new();
    for entry in import_decision::project(&tx, rows)? {
        let (row, decision) = entry.into_report_row()?;
        let event_key = decision["eventKey"].as_str().ok_or("Missing event key.")?;
        let outcome = decision["outcome"]
            .as_str()
            .ok_or("Missing import outcome.")?;
        events.insert(event_key.to_owned());
        *report
            .source_outcomes
            .entry(outcome.to_owned())
            .or_default() += 1;
        report.imports.push(SourceEntry {
            import_id: row.id,
            exchange: row.exchange.clone(),
            symbol: row.symbol.clone(),
            action_type: row.action_type.clone(),
            ex_date: row.ex_date.clone(),
            review_status: row.review_status.clone(),
            decision,
        });
        if let Some(id) = row.approved_corporate_action_id {
            report.approved_link_count += 1;
            by_action.entry(id).or_default().push(row);
        }
    }
    report.event_count = events.len();
    let ledger = query(&tx,"SELECT id,exchange,symbol,action_type,effective_date,factor,cash_amount,ratio_num,ratio_den FROM corporate_actions ORDER BY id",
        |r|Ok(LedgerRow{id:r.get(0)?,exchange:r.get(1)?,symbol:r.get(2)?,action_type:r.get(3)?,
            date:r.get(4)?,factor:r.get(5)?,cash:r.get(6)?,ratio_num:r.get(7)?,ratio_den:r.get(8)?}))?;
    tx.commit().map_err(|e| e.to_string())?;
    for a in ledger {
        let peers = by_action
            .get(&a.id)
            .into_iter()
            .flatten()
            .collect::<Vec<_>>();
        let basis = if matches!(a.action_type.as_str(), "DIVIDEND" | "RIGHTS") && !peers.is_empty()
        {
            exact_price_basis(folder, &a)
        } else {
            Ok(None)
        };
        let entry = ledger_assessment(a, &peers, basis);
        *report.ledger_outcomes.entry(entry.outcome).or_default() += 1;
        report.ledger.push(entry);
    }
    let rank = |entry: &LedgerEntry| match entry.outcome {
        "CONFLICTING" => 0,
        "OUTSIDE_CURRENT_POLICY" => 1,
        "MISSING_EVIDENCE" => 2,
        _ => 3,
    };
    report.ledger.sort_by_key(|a| (rank(a), a.action_id));
    Ok(report)
}

pub(super) async fn preview(app: AppHandle, expected: String) -> AppResult<HistoricalReport> {
    tauri::async_runtime::spawn_blocking(move || {
        use crate::database::peek_active_database_folder_read_only as active;
        let folder =
            active(&app)?.ok_or("Open the database before running historical reconciliation.")?;
        let context = expected_context_path(&folder, &expected).map_err(|(_, message)| message)?;
        let db = validate_database_path(&folder)?;
        let result = report(&open_validated_read_only(&db)?, &folder, context)?;
        if active(&app)?.as_ref() != Some(&folder) || validate_database_path(&folder)? != db {
            return Err("Database changed. Run historical reconciliation again.".into());
        }
        Ok(result)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn replay_distinguishes_cash_terms_from_raw_close() {
        let c = Connection::open_in_memory().unwrap();
        super::super::tests::create_nse_resolution_tables(&c);
        c.execute("INSERT INTO corporate_action_imports
            (id,dedupe_key,source,action_type,purpose_raw,parse_status,review_status,ex_date,cash_amount)
            VALUES(1,'one','NSE_API','DIVIDEND','Dividend Rs 5 Per Share','PARSED','APPROVED','2026-01-05',5)",[]).unwrap();
        c.execute("INSERT INTO corporate_action_import_evidence (import_id,source_code) VALUES(1,'NSE_API')",[]).unwrap();
        let row = get_import_row(&c, 1).unwrap();
        let ledger = || LedgerRow {
            id: 2,
            exchange: "NSE".into(),
            symbol: "ABC".into(),
            action_type: "DIVIDEND".into(),
            date: "2026-01-05".into(),
            cash: Some(5.0),
            factor: 100.0 / 95.0,
            ratio_num: None,
            ratio_den: None,
        };
        assert_eq!(
            ledger_assessment(ledger(), &[&row], Ok(Some(("2026-01-02".into(), 100.0)))).outcome,
            "REPRODUCIBLE"
        );
        assert_eq!(
            ledger_assessment(ledger(), &[&row], Ok(Some(("2026-01-02".into(), 90.0)))).reason,
            "CURRENT_RAW_BASIS_DIFFERS"
        );
        assert_eq!(
            ledger_assessment(ledger(), &[&row], Ok(None)).outcome,
            "MISSING_EVIDENCE"
        );
        assert_eq!(
            ledger_assessment(ledger(), &[], Ok(None)).reason,
            "LINKED_SOURCE_EVIDENCE_MISSING"
        );
    }

    #[test]
    fn full_report_is_deterministic_and_query_only() {
        let c = Connection::open_in_memory().unwrap();
        super::super::tests::create_nse_resolution_tables(&c);
        c.execute_batch("
          CREATE TABLE corporate_action_history_metadata(singleton_id INTEGER,database_instance_id TEXT);
          INSERT INTO corporate_action_history_metadata VALUES(1,'example');
          CREATE TABLE corporate_action_fetch_coverage(exchange TEXT,source TEXT,from_date TEXT,to_date TEXT);
          CREATE TABLE corporate_action_revocations(id INTEGER);
          INSERT INTO corporate_action_revocations VALUES(5);
          CREATE TABLE corporate_action_scan_results(id INTEGER,corporate_action_import_id INTEGER,scan_status TEXT,prev_close REAL,ex_close REAL,scanned_at TEXT);
          CREATE TABLE corporate_actions(id INTEGER PRIMARY KEY,exchange TEXT,symbol TEXT,action_type TEXT,effective_date TEXT,factor REAL,cash_amount REAL,ratio_num REAL,ratio_den REAL);
          INSERT INTO corporate_actions VALUES(11,'NSE','ABC','DEMERGER','2026-01-05',1.4,NULL,NULL,NULL);
          INSERT INTO corporate_action_imports(id,dedupe_key,source,action_type,purpose_raw,review_status,approved_corporate_action_id)
          VALUES(1,'one','NSE_API','DIVIDEND','Dividend','PENDING',NULL),
                (2,'two','NSE_API','SPLIT','Split','APPROVED',20);
          PRAGMA query_only=ON;").unwrap();
        let before = c.total_changes();
        let run = || report(&c, Path::new("."), "fixture".into()).unwrap();
        let snapshot = run();
        assert_eq!(snapshot.imports.len(), 2);
        assert_eq!(snapshot.component_count, 2);
        assert_eq!(snapshot.event_count, 2);
        assert_eq!(snapshot.approved_link_count, 1);
        assert_eq!(snapshot.revoked_action_count, 1);
        assert_eq!(snapshot.source_outcomes.values().sum::<usize>(), 2);
        assert_eq!(
            snapshot.imports[1].decision["primaryReason"],
            "MISSING_LEDGER_ACTION"
        );
        assert_eq!(snapshot.ledger[0].reason, "SCHEME_AUTHORITY_REVIEW");
        assert_eq!(
            serde_json::to_value(snapshot).unwrap(),
            serde_json::to_value(run()).unwrap()
        );
        assert_eq!(c.total_changes(), before);
    }

    #[test]
    fn ca01_actual_database_report_when_requested() {
        let Some(path) = std::env::var_os("EOD_CA01_READ_ONLY_REPORT_DATABASE") else {
            return;
        };
        let folder = std::path::PathBuf::from(path);
        let db = validate_database_path(&folder).unwrap();
        let run = || {
            let c = open_validated_read_only(&db).unwrap();
            assert_eq!(
                c.query_row("PRAGMA query_only", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                1
            );
            let start = std::time::Instant::now();
            let result = report(&c, &folder, folder.to_string_lossy().into()).unwrap();
            assert_eq!(
                result.source_outcomes.values().sum::<usize>(),
                result.imports.len()
            );
            assert_eq!(
                result.ledger_outcomes.values().sum::<usize>(),
                result.ledger.len()
            );
            let items = serde_json::to_vec(&result).unwrap();
            eprintln!("CA-01 rows={}, events={}, links={}, ledger={}, revocations={}, observations={:?}, replay={:?}, elapsed={:?}, bytes={}",
                result.imports.len(),result.event_count,result.approved_link_count,result.ledger.len(),
                result.revoked_action_count,result.source_outcomes,result.ledger_outcomes,start.elapsed(),items.len());
            items
        };
        let first = run();
        let second = run();
        assert!(first == second, "Repeated read-only reports differ.");
    }
}
