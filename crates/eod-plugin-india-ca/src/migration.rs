use crate::official_source_candidate_review::ER4_SOURCE_REGISTRY;
use crate::official_source_urls::{OfficialSourceUrls, OFFICIAL_SOURCE_URLS_SETTING_KEY};
use crate::official_source_version_history::{url_for_config_field, ER4_LEDGER_CORRUPT};
use eod_plugin_sdk::v1::{PluginDbTx, PluginError, PluginResult};

const SCHEMA: &str = include_str!("ca_schema.sql");
pub const OFFICIAL_SOURCE_SCHEMA: &str = include_str!("official_source_schema.sql");

/// One BSE security code belongs to one BSE instrument. This plugin is the only
/// writer of the code, so it owns the rule. The column itself is in the Core table.
/// Databases made by older builds already have the index under the same name.
const BSE_SECURITY_CODE_INDEX: &str = r#"
CREATE UNIQUE INDEX IF NOT EXISTS idx_instruments_bse_security_code
  ON instruments(bse_security_code)
  WHERE exchange = 'BSE'
    AND bse_security_code IS NOT NULL
    AND TRIM(bse_security_code) <> '';
"#;

pub const CA_CLOSURE_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS corporate_action_import_closures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES corporate_action_imports(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK (action IN ('CLOSE', 'REOPEN_AUTO', 'REOPEN_MANUAL')),
  previous_review_status TEXT NOT NULL,
  previous_message TEXT,
  new_review_status TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_corporate_action_import_closures_import
  ON corporate_action_import_closures(import_id, id);
"#;

pub const CA_CHAIN_PROOF_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS corporate_action_symbol_chain_sources(
        id INTEGER PRIMARY KEY,source_url TEXT NOT NULL,source_hash TEXT NOT NULL,raw_csv BLOB NOT NULL,
        captured_at TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS corporate_action_symbol_chain_proofs(
        import_id INTEGER PRIMARY KEY,proof_json TEXT NOT NULL,fingerprint TEXT NOT NULL);
"#;

pub const CA_EVENT_IDENTITY_SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS corporate_action_event_identity_resolutions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL UNIQUE
    REFERENCES corporate_action_imports(id) ON DELETE CASCADE,
  exchange TEXT NOT NULL,
  raw_symbol TEXT NOT NULL,
  raw_isin TEXT,
  event_symbol TEXT NOT NULL,
  event_isin TEXT,
  resolution_type TEXT NOT NULL,
  resolution_authority TEXT NOT NULL,
  chain_id TEXT NOT NULL,
  transition_old_symbol TEXT NOT NULL,
  transition_new_symbol TEXT NOT NULL,
  transition_effective_date TEXT NOT NULL,
  raw_identity_source_ref TEXT NOT NULL,
  raw_identity_source_sha256 TEXT NOT NULL,
  raw_identity_source_line_number INTEGER NOT NULL,
  v114d1_evidence_sha256 TEXT NOT NULL,
  resolution_fingerprint TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX IF NOT EXISTS idx_ca_event_identity_event_symbol
ON corporate_action_event_identity_resolutions(
  exchange,
  event_symbol,
  transition_effective_date
);
"#;

pub fn migrate_database(tx: &dyn PluginDbTx) -> PluginResult<()> {
    tx.execute_batch(BSE_SECURITY_CODE_INDEX)?;
    tx.execute_batch(SCHEMA)?;
    tx.ensure_column("corporate_action_imports", "cost_allocation_pct", "REAL")?;
    tx.ensure_column("corporate_action_imports", "spunoff_symbol", "TEXT")?;
    tx.ensure_column(
        "historical_capital_action_backfill_runs",
        "parse_status_counts",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    tx.ensure_column(
        "historical_capital_action_backfill_runs",
        "review_status_counts",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    tx.ensure_column(
        "historical_capital_action_backfill_run_symbols",
        "parse_status_counts",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    tx.ensure_column(
        "historical_capital_action_backfill_run_symbols",
        "review_status_counts",
        "TEXT NOT NULL DEFAULT '{}'",
    )?;
    tx.execute_batch(CA_CLOSURE_SCHEMA)?;
    tx.execute_batch(CA_CHAIN_PROOF_SCHEMA)?;
    tx.execute_batch(CA_EVENT_IDENTITY_SCHEMA)?;
    migrate_official_sources(tx)
}

pub fn migrate_official_sources(tx: &dyn PluginDbTx) -> PluginResult<()> {
    tx.execute_batch(OFFICIAL_SOURCE_SCHEMA)?;
    let count = count_rows(
        tx,
        "SELECT CAST(COUNT(*) AS TEXT) FROM official_source_url_current",
    )?;
    if count == ER4_SOURCE_REGISTRY.len() {
        return validate_official_sources(tx);
    }
    if count != 0 {
        return Err(corrupt(format!("partial current ledger has {count} rows.")));
    }
    let versions = count_rows(
        tx,
        "SELECT CAST(COUNT(*) AS TEXT) FROM official_source_url_versions",
    )?;
    if versions != 0 {
        return Err(corrupt(format!(
            "baseline requested with {versions} existing version rows."
        )));
    }

    let mut urls = OfficialSourceUrls::defaults();
    if let Some(raw) = tx.query_text(
        "SELECT value FROM settings WHERE key = ?1",
        &[Some(OFFICIAL_SOURCE_URLS_SETTING_KEY)],
    )? {
        let _ = urls.apply_overrides_json(&raw);
    }
    let batch = format!("ER4-BASELINE-{}", chrono::Utc::now().to_rfc3339());
    for entry in ER4_SOURCE_REGISTRY {
        let url = url_for_config_field(&urls, entry.config_field).map_err(PluginError::internal)?;
        tx.execute(
            "INSERT INTO official_source_url_versions
            (schema_version, source_key, exchange, source_id, source_role, source_revision, url,
            parent_version_id, batch_id, change_kind)
            VALUES (1, ?1, ?2, ?3, ?4, 1, ?5, NULL, ?6, 'BASELINE_IMPORT')",
            &[
                Some(entry.source_key),
                Some(entry.exchange),
                entry.source_id,
                entry.source_role,
                Some(url),
                Some(&batch),
            ],
        )?;
        tx.execute(
            "INSERT INTO official_source_url_current (source_key, current_version_id, revision, updated_at)
             VALUES (?1, last_insert_rowid(), 1, datetime('now'))",
            &[Some(entry.source_key)],
        )?;
    }
    let mirror =
        serde_json::to_string(&urls).map_err(|error| PluginError::internal(error.to_string()))?;
    tx.execute(
        "INSERT INTO settings (key, value, updated_at) VALUES (?1, ?2, datetime('now'))
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at",
        &[Some(OFFICIAL_SOURCE_URLS_SETTING_KEY), Some(&mirror)],
    )?;
    validate_official_sources(tx)
}

fn validate_official_sources(tx: &dyn PluginDbTx) -> PluginResult<()> {
    for entry in ER4_SOURCE_REGISTRY {
        let matches = tx.query_text(
            "SELECT 'valid'
             FROM official_source_url_current c JOIN official_source_url_versions v
             ON v.id = c.current_version_id
             WHERE c.source_key = ?1 AND v.source_key = ?1 AND v.exchange = ?2
               AND v.source_id IS ?3 AND v.source_role IS ?4 AND v.source_revision = c.revision
               AND v.source_revision >= 1",
            &[
                Some(entry.source_key),
                Some(entry.exchange),
                entry.source_id,
                entry.source_role,
            ],
        )?;
        if matches.is_none() {
            return Err(corrupt(format!(
                "invalid current pointer for '{}'.",
                entry.source_key
            )));
        }
    }
    Ok(())
}

fn count_rows(tx: &dyn PluginDbTx, sql: &str) -> PluginResult<usize> {
    tx.query_text(sql, &[])?
        .and_then(|value| value.parse().ok())
        .ok_or_else(|| PluginError::internal("Expected a migration row count."))
}

fn corrupt(detail: String) -> PluginError {
    PluginError::new(ER4_LEDGER_CORRUPT, detail)
}
