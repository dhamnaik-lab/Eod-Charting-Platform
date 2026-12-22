//! CA-06 incremental validation planning.
//!
//! `plan` is read-only: it says which stored validation results may be
//! reused and which must be checked again, with the reason. `record` stores
//! one bounded `settings` row of checkpoints. Neither touches a quotation, a
//! ledger row, an approval or a receipt, and approval is still rechecked in
//! the backend whatever a checkpoint says.
use super::*;
use eod_plugin_india_ca::event_date_identity::sha256_hex;
use eod_plugin_india_ca::validation_dependencies::{
    decide, Checkpoint, Decision, Dependencies, Reason, RULES_VERSION,
};
use std::collections::BTreeMap;

pub(super) const CHECKPOINTS_KEY: &str = "ca_validation_checkpoints_v1";
const MAX_IDS_PER_CALL: usize = 1000;
const MAX_CHECKPOINTS: usize = 50_000;
/// Calendar days on each side of the ex-date whose bars a result depends on.
const PRICE_WINDOW_DAYS: i64 = 15;
/// Every rule set a stored result was computed under. A new version of any
/// of them invalidates every checkpoint.
const POLICY: &str = "CA_IMPORT_V1|CA_EVENT_DATE_IDENTITY_V1|CA_EVENT_PRICE_WINDOW_V1|CA_MIXED_HISTORY_V1|CA_DIVIDEND_ELIGIBILITY_V1|B1_DIVIDEND_DEFERRAL|CA_RIGHTS_TERMS_V1|CA_DEMERGER_EVIDENCE_V1|A1";

#[derive(Clone, Debug, Default, serde::Serialize, serde::Deserialize)]
struct Store {
    version: u32,
    #[serde(rename = "databaseId")]
    database_id: String,
    entries: BTreeMap<i64, Checkpoint>,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationPlanInput {
    expected_database_path: String,
    import_ids: Vec<i64>,
    /// Manual full recheck: reuse nothing.
    #[serde(default)]
    full_recheck: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationPlanItem {
    import_id: i64,
    reasons: Vec<Reason>,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationPlan {
    rules_version: String,
    requested: usize,
    /// Stored results that are still current.
    reuse: Vec<i64>,
    /// Imports that must be checked again, with every reason.
    recompute: Vec<ValidationPlanItem>,
    reused: usize,
    recomputed: usize,
    /// Recomputed because an input could not be read or trusted.
    blocked: usize,
    /// Requested ids that are not imports in this database.
    failed: usize,
    full_recheck: bool,
}

#[derive(Clone, Debug, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidationCheckpointResult {
    recorded: usize,
    /// No completed stored result exists, so nothing was recorded.
    without_result: usize,
    total_checkpoints: usize,
}

fn checked_ids(ids: &[i64]) -> AppResult<Vec<i64>> {
    if ids.is_empty() || ids.len() > MAX_IDS_PER_CALL {
        return Err(format!(
            "Validation planning takes between 1 and {MAX_IDS_PER_CALL} import IDs."
        ));
    }
    let mut seen = HashSet::new();
    for id in ids {
        if *id <= 0 || !seen.insert(*id) {
            return Err("Validation planning requires unique positive import IDs.".to_string());
        }
    }
    Ok(ids.to_vec())
}

fn table_exists(c: &Connection, name: &str) -> bool {
    c.query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
        [name],
        |_| Ok(()),
    )
    .is_ok()
}

fn database_id(c: &Connection) -> Option<String> {
    if !table_exists(c, "corporate_action_history_metadata") {
        return None;
    }
    c.query_row(
        "SELECT database_instance_id FROM corporate_action_history_metadata
         WHERE singleton_id=1 AND trim(database_instance_id)<>''",
        [],
        |r| r.get::<_, String>(0),
    )
    .ok()
}

fn today(c: &Connection) -> i64 {
    c.query_row(
        "SELECT CAST(julianday('now') - 2440587.5 AS INTEGER)",
        [],
        |r| r.get(0),
    )
    .unwrap_or(0)
}

fn load_store(c: &Connection) -> Store {
    c.query_row(
        "SELECT value FROM settings WHERE key=?",
        [CHECKPOINTS_KEY],
        |r| r.get::<_, String>(0),
    )
    .ok()
    .and_then(|raw| serde_json::from_str::<Store>(&raw).ok())
    .filter(|store| store.version == 1)
    .unwrap_or_default()
}

/// One text query result joined into a digest input. An error is `None`.
fn joined(c: &Connection, sql: &str, args: &[&dyn rusqlite::ToSql]) -> Option<String> {
    let mut statement = c.prepare_cached(sql).ok()?;
    let rows = statement
        .query_map(args, |row| row.get::<_, Option<String>>(0))
        .ok()?
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    Some(
        rows.into_iter()
            .map(|value| value.unwrap_or_default())
            .collect::<Vec<_>>()
            .join("\u{1}"),
    )
}

/// Digest of the stored bars around the ex-date for one price history.
fn route_window(
    folder: &Path,
    exchange: &str,
    route: &str,
    ex_date: &str,
    cache: &mut HashMap<(String, String, String), Option<String>>,
) -> Option<String> {
    let cache_key = (exchange.to_string(), route.to_string(), ex_date.to_string());
    if let Some(found) = cache.get(&cache_key) {
        return found.clone();
    }
    let digest = (|| {
        let date = chrono::NaiveDate::parse_from_str(ex_date, "%Y-%m-%d").ok()?;
        let path = super::super::storage_paths::eod_path(folder, exchange, route).ok()?;
        if !path.is_file() {
            // A missing history is a known state; its appearance changes the key.
            return Some("NO_FILE".to_string());
        }
        let file = BinaryEodFile::open(&path).ok()?;
        let from = (date - chrono::Duration::days(PRICE_WINDOW_DAYS))
            .format("%Y-%m-%d")
            .to_string();
        let to = (date + chrono::Duration::days(PRICE_WINDOW_DAYS))
            .format("%Y-%m-%d")
            .to_string();
        let records = file.read_range(date_to_u32(&from), date_to_u32(&to)).ok()?;
        let mut text = format!("{}|{}", file.header.price_scale, records.len());
        for record in records {
            text.push_str(&format!(
                "|{}:{}:{}:{}:{}:{}",
                record.date, record.open, record.high, record.low, record.close, record.volume
            ));
        }
        Some(sha256_hex(text.as_bytes()))
    })();
    cache.insert(cache_key, digest.clone());
    digest
}

fn dependencies(
    c: &Connection,
    folder: &Path,
    database: &Option<String>,
    row: &CorporateActionImportRow,
    cache: &mut HashMap<(String, String, String), Option<String>>,
) -> Dependencies {
    let symbol = row.symbol.clone().unwrap_or_default();
    let ex_date = row.ex_date.clone().unwrap_or_default();
    let components = joined(
        c,
        "SELECT id || ':' || action_type || ':' || review_status FROM corporate_action_imports
         WHERE exchange=?1 AND ex_date=?2 AND (symbol=?3 OR id=?4) ORDER BY id",
        &[&row.exchange, &ex_date, &symbol, &row.id],
    );
    let source_revision = Some(format!(
        "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}",
        row.source,
        row.source_file.as_deref().unwrap_or(""),
        row.evidence_count,
        row.latest_evidence_captured_at.as_deref().unwrap_or(""),
        row.latest_evidence_source_locator.as_deref().unwrap_or(""),
    ));
    let parsed_terms = Some(format!(
        "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{}\u{1}{:?}\u{1}{:?}\u{1}{:?}\u{1}{:?}\u{1}{:?}\u{1}{:?}\u{1}{:?}",
        row.action_type,
        row.parse_status,
        row.purpose_raw,
        ex_date,
        row.record_date.as_deref().unwrap_or(""),
        row.ratio_num,
        row.ratio_den,
        row.old_face_value,
        row.new_face_value,
        row.cash_amount,
        row.factor,
        row.price_factor,
    ));
    let instrument = joined(
        c,
        "SELECT COALESCE(isin,'') || ':' || is_active || ':' || COALESCE(name,'') FROM instruments
         WHERE exchange=?1 AND symbol=?2",
        &[&row.exchange, &symbol],
    );
    let renames = if table_exists(c, "instrument_identity_history") {
        joined(
            c,
            "SELECT COUNT(*) || ':' || COALESCE(MAX(id),0) FROM instrument_identity_history
             WHERE exchange=?1 AND (old_symbol=?2 OR new_symbol=?2 OR current_symbol=?2
               OR (?3<>'' AND isin=?3))",
            &[
                &row.exchange,
                &symbol,
                &row.isin.clone().unwrap_or_default(),
            ],
        )
    } else {
        Some(String::new())
    };
    let dated_identity = instrument.zip(renames).map(|(instrument, renames)| {
        format!(
            "{}\u{1}{}\u{1}{}\u{1}{}\u{1}{:?}\u{1}{}\u{1}{}",
            symbol,
            row.isin.as_deref().unwrap_or(""),
            row.bse_scrip_code.as_deref().unwrap_or(""),
            row.review_status,
            row.verified_adjustment_target,
            instrument,
            renames
        )
    });
    // Every local history the check may read: the symbol and, on BSE, the code.
    let mut routes = vec![symbol.clone()];
    if let Some(code) = row
        .bse_scrip_code
        .as_deref()
        .filter(|code| !code.is_empty())
    {
        routes.push(code.to_string());
    }
    let mapping = joined(
        c,
        "SELECT value FROM settings WHERE key=?1",
        &[&super::super::eod_data::read_time_mapping::key(
            &row.exchange,
            &symbol,
        )],
    );
    let price_window = if ex_date.is_empty() || symbol.is_empty() {
        // Nothing to read: a fixed state that changes when a date or symbol arrives.
        Some("NO_WINDOW".to_string())
    } else {
        routes
            .iter()
            .map(|route| route_window(folder, &row.exchange, route, &ex_date, cache))
            .collect::<Option<Vec<_>>>()
            .zip(mapping)
            .map(|(windows, mapping)| format!("{}\u{1}{}", windows.join("\u{1}"), mapping))
    };
    let ledger = joined(
        c,
        "SELECT id || ':' || action_type || ':' || factor || ':' || effective_date FROM corporate_actions
         WHERE exchange=?1 AND symbol=?2 AND (effective_date=?3 OR id=?4) ORDER BY id",
        &[
            &row.exchange,
            &symbol,
            &ex_date,
            &row.approved_corporate_action_id.unwrap_or(-1),
        ],
    );
    let revocations = if table_exists(c, "corporate_action_revocations") {
        joined(
            c,
            "SELECT COUNT(*) || ':' || COALESCE(MAX(id),0) FROM corporate_action_revocations
             WHERE exchange=?1 AND symbol=?2",
            &[&row.exchange, &symbol],
        )
    } else {
        Some(String::new())
    };
    Dependencies {
        database: database.clone(),
        exchange: Some(row.exchange.clone()),
        import_id: row.id,
        components,
        source_revision,
        parsed_terms,
        dated_identity,
        policy: Some(POLICY.to_string()),
        price_window,
        related_ledger: ledger.zip(revocations).map(|(ledger, revocations)| {
            format!(
                "{ledger}\u{1}{revocations}\u{1}{:?}",
                row.approved_corporate_action_id
            )
        }),
    }
}

/// Latest completed stored validation result per import.
fn latest_results(c: &Connection, ids: &[i64]) -> AppResult<HashMap<i64, i64>> {
    let mut latest = HashMap::new();
    for page in ids.chunks(500) {
        let sql = format!(
            "SELECT r.corporate_action_import_id,
                    (SELECT candidate.id FROM corporate_action_scan_results candidate
                     INNER JOIN scan_runs run ON run.id=candidate.scan_run_id
                     WHERE candidate.corporate_action_import_id=r.corporate_action_import_id
                       AND run.scope='official_imports' AND run.status='COMPLETED'
                     ORDER BY candidate.scanned_at DESC, candidate.id DESC LIMIT 1)
             FROM (SELECT DISTINCT corporate_action_import_id FROM corporate_action_scan_results
                   WHERE corporate_action_import_id IN ({})) r",
            super::super::question_marks(page.len())
        );
        let mut statement = c.prepare(&sql).map_err(|e| e.to_string())?;
        let rows = statement
            .query_map(rusqlite::params_from_iter(page.iter()), |row| {
                Ok((row.get::<_, i64>(0)?, row.get::<_, Option<i64>>(1)?))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (import_id, result_id) = row.map_err(|e| e.to_string())?;
            if let Some(result_id) = result_id {
                latest.insert(import_id, result_id);
            }
        }
    }
    Ok(latest)
}

fn current(
    c: &Connection,
    folder: &Path,
    ids: &[i64],
) -> AppResult<(Option<String>, BTreeMap<i64, Dependencies>)> {
    let database = database_id(c);
    let mut cache = HashMap::new();
    let mut found = BTreeMap::new();
    for page in ids.chunks(100) {
        // The exact read refuses a page with an unknown id. Read such a page
        // one id at a time so the unknown ids are counted, not fatal.
        let rows = match read_import_rows_by_ids(c, page) {
            Ok(rows) => rows,
            Err(_) => page
                .iter()
                .filter_map(|id| read_import_rows_by_ids(c, &[*id]).ok())
                .flatten()
                .collect(),
        };
        for row in rows {
            found.insert(row.id, dependencies(c, folder, &database, &row, &mut cache));
        }
    }
    Ok((database, found))
}

pub(super) fn plan(
    c: &Connection,
    folder: &Path,
    ids: &[i64],
    full_recheck: bool,
) -> AppResult<ValidationPlan> {
    let ids = checked_ids(ids)?;
    let (database, found) = current(c, folder, &ids)?;
    let store = load_store(c);
    // Checkpoints recorded for another database are never used.
    let store_matches = database.as_deref() == Some(store.database_id.as_str());
    let latest = latest_results(c, &ids)?;
    let day = today(c);
    let mut reuse = Vec::new();
    let mut recompute = Vec::new();
    let mut blocked = 0;
    let mut failed = 0;
    for id in &ids {
        let Some(dependencies) = found.get(id) else {
            failed += 1;
            continue;
        };
        let checkpoint = store.entries.get(id).filter(|_| store_matches);
        match decide(
            checkpoint,
            dependencies,
            latest.get(id).copied(),
            day,
            full_recheck,
        ) {
            Decision::Reuse => reuse.push(*id),
            Decision::Recompute(reasons) => {
                if reasons.contains(&Reason::DependencyUnavailable) {
                    blocked += 1;
                }
                recompute.push(ValidationPlanItem {
                    import_id: *id,
                    reasons,
                });
            }
        }
    }
    Ok(ValidationPlan {
        rules_version: RULES_VERSION.to_string(),
        requested: ids.len(),
        reused: reuse.len(),
        recomputed: recompute.len(),
        blocked,
        failed,
        reuse,
        recompute,
        full_recheck,
    })
}

/// Record checkpoints for imports that now have a completed stored result.
pub(super) fn record(
    c: &Connection,
    folder: &Path,
    ids: &[i64],
) -> AppResult<ValidationCheckpointResult> {
    let ids = checked_ids(ids)?;
    let (database, found) = current(c, folder, &ids)?;
    let Some(database) = database else {
        // Without a database identity no checkpoint can be trusted later.
        return Ok(ValidationCheckpointResult {
            recorded: 0,
            without_result: ids.len(),
            total_checkpoints: 0,
        });
    };
    let mut store = load_store(c);
    if store.database_id != database {
        store = Store::default();
    }
    store.version = 1;
    store.database_id = database;
    let latest = latest_results(c, &ids)?;
    let day = today(c);
    let mut recorded = 0;
    let mut without_result = 0;
    for id in &ids {
        let key = found.get(id).and_then(Dependencies::key);
        match (key, latest.get(id)) {
            (Some(key), Some(result_id)) => {
                store.entries.insert(
                    *id,
                    Checkpoint {
                        key,
                        result_id: *result_id,
                        recorded_day: day,
                    },
                );
                recorded += 1;
            }
            _ => {
                // Never leave an older checkpoint in place for an import whose
                // new state could not be recorded.
                store.entries.remove(id);
                without_result += 1;
            }
        }
    }
    while store.entries.len() > MAX_CHECKPOINTS {
        // Lowest import ids are the oldest notices.
        let Some(first) = store.entries.keys().next().copied() else {
            break;
        };
        store.entries.remove(&first);
    }
    let raw = serde_json::to_string(&store).map_err(|e| e.to_string())?;
    super::super::settings::write_setting_value(c, CHECKPOINTS_KEY, &raw)?;
    Ok(ValidationCheckpointResult {
        recorded,
        without_result,
        total_checkpoints: store.entries.len(),
    })
}

#[tauri::command]
pub async fn plan_corporate_action_validation(
    app: AppHandle,
    input: ValidationPlanInput,
) -> AppResult<ValidationPlan> {
    let folder = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before planning validation.".to_string())?;
    verify_import_lookup_database(&folder, &input.expected_database_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder)?;
        plan(&connection, &folder, &input.import_ids, input.full_recheck)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn record_corporate_action_validation_checkpoints(
    app: AppHandle,
    input: ValidationPlanInput,
) -> AppResult<ValidationCheckpointResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before recording validation.".to_string())?;
        verify_import_lookup_database(&folder, &input.expected_database_path)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| {
                run_connection_transaction(connection, |c| record(c, &folder, &input.import_ids))
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests;
