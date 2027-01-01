//! CA-02C mixed price files: review, reviewed read-time mapping and removal.
//!
//! Review reads the instrument's two local histories and any official daily
//! quotation files the user supplies. Apply stores one settings row after the
//! same review is recomputed and its fingerprint matches. Remove deletes that
//! row. Raw `.eod` files and their metadata are never written. Nothing here
//! approves, adjusts or reassigns identity.
use super::super::eod_data::read_time_mapping;
use super::*;
use eod_plugin_india_ca::bse_code::is_security_code;
use eod_plugin_india_ca::event_date_identity::settlement_series_for;
use eod_plugin_india_ca::event_price_window::Quotation;
use eod_plugin_india_ca::mixed_history::{
    build_map, parse_official_daily_quotations, review, Instrument, OfficialQuotation, ReadTimeMap,
    Review,
};

const MAX_OFFICIAL_FILES: usize = 40;
const MAX_OFFICIAL_FILE_BYTES: u64 = 64 * 1024 * 1024;

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixedHistoryInput {
    expected_database_path: String,
    exchange: String,
    symbol: String,
    /// Official daily quotation files chosen by the user. Read only.
    #[serde(default)]
    official_quotation_files: Vec<String>,
}

#[derive(Clone, Debug, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MixedHistoryApplyInput {
    #[serde(flatten)]
    scope: MixedHistoryInput,
    review_fingerprint: String,
    #[serde(default)]
    use_proven_dates: Vec<String>,
    #[serde(default)]
    quarantine_dates: Vec<String>,
    confirmed_at: String,
}

#[derive(Clone, Debug, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MixedHistoryResult {
    review: Review,
    /// The mapping in force now, if any.
    current_map: Option<ReadTimeMap>,
    /// Dates the reader currently leaves out. Consumers must disclose them.
    quarantined_dates: Vec<String>,
    official_files_read: usize,
    message: String,
}

fn safe_name(value: &str) -> bool {
    !value.is_empty()
        && value != "."
        && value != ".."
        && value.len() <= 64
        && !value.contains(['/', '\\', ':', '\0'])
}

fn history(folder: &Path, exchange: &str, route: &str) -> AppResult<Vec<Quotation>> {
    let path = folder
        .join("eod_data")
        .join(exchange)
        .join(format!("{route}.eod"));
    if !path.is_file() {
        return Ok(Vec::new());
    }
    let file = BinaryEodFile::open(&path)?;
    let scale = file.header.price_scale as f64;
    if !(scale.is_finite() && scale > 0.0) {
        return Err(format!("Price history {route} has an invalid price scale."));
    }
    Ok(file
        .read_all()?
        .into_iter()
        .map(|record| Quotation {
            route: route.to_string(),
            date: u32_to_date(record.date),
            open: record.open as f64 / scale,
            high: record.high as f64 / scale,
            low: record.low as f64 / scale,
            close: record.close as f64 / scale,
            volume: i64::try_from(record.volume).unwrap_or(i64::MAX),
            source: "EOD_BINARY".to_string(),
            reference: format!("eod_data/{exchange}/{route}.eod"),
        })
        .collect())
}

fn official_rows(files: &[String]) -> AppResult<Vec<OfficialQuotation>> {
    if files.len() > MAX_OFFICIAL_FILES {
        return Err(format!(
            "Choose at most {MAX_OFFICIAL_FILES} official files at a time."
        ));
    }
    let mut rows = Vec::new();
    for file in files {
        let path = Path::new(file);
        let name = path
            .file_name()
            .and_then(|n| n.to_str())
            .ok_or("Official file name is not readable.")?
            .to_string();
        let meta = fs::metadata(path).map_err(|e| format!("Cannot read {name}: {e}"))?;
        if !meta.is_file() || meta.len() > MAX_OFFICIAL_FILE_BYTES {
            return Err(format!("{name} is not a readable official daily file."));
        }
        let bytes = fs::read(path).map_err(|e| format!("Cannot read {name}: {e}"))?;
        let modified = meta
            .modified()
            .ok()
            .map(|t| {
                chrono::DateTime::<chrono::Utc>::from(t)
                    .format("%Y-%m-%d")
                    .to_string()
            })
            .unwrap_or_else(|| "unknown".to_string());
        rows.extend(
            parse_official_daily_quotations(&bytes, &name, &name, &modified)
                .map_err(|e| format!("{name}: {e}"))?,
        );
    }
    Ok(rows)
}

/// Read-only review of one instrument. `connection` is only queried.
pub(super) fn review_instrument(
    connection: &Connection,
    folder: &Path,
    input: &MixedHistoryInput,
) -> AppResult<MixedHistoryResult> {
    let exchange = input.exchange.trim().to_ascii_uppercase();
    let symbol = input.symbol.trim().to_ascii_uppercase();
    if exchange != "BSE" {
        return Err("Mixed price-file review is available for BSE instruments.".into());
    }
    if !safe_name(&symbol) || is_security_code(&symbol) {
        return Err("Choose the instrument by its BSE trading symbol.".into());
    }
    let identity = connection
        .query_row(
            "SELECT bse_security_code, isin FROM instruments WHERE exchange = ?1 AND symbol = ?2",
            params![exchange, symbol],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| format!("{symbol} is not an instrument in this database."))?;
    let code = identity
        .0
        .map(|c| c.trim().to_string())
        .filter(|c| is_security_code(c));
    let instrument = Instrument {
        exchange: exchange.clone(),
        official_code: code.clone(),
        symbol: symbol.clone(),
        isin: identity
            .1
            .map(|i| i.trim().to_ascii_uppercase())
            .filter(|i| !i.is_empty()),
        security_class: None,
        settlement_series: settlement_series_for(&exchange, &symbol, None).to_string(),
    };
    let mut bars = history(folder, &exchange, &symbol)?;
    if let Some(code) = &code {
        bars.extend(history(folder, &exchange, code)?);
    }
    let official = official_rows(&input.official_quotation_files)?;
    let review = review(&instrument, &bars, &official);
    let current_map = read_time_mapping::saved_text(connection, &exchange, &symbol)
        .and_then(|saved| ReadTimeMap::from_saved(&saved, &exchange, &symbol));
    let quarantined_dates = current_map
        .as_ref()
        .map(ReadTimeMap::quarantined_dates)
        .unwrap_or_default();
    let message = if review.disputed_dates.is_empty() {
        "No trading date differs between this instrument's price histories.".to_string()
    } else {
        format!(
            "{} date(s) differ between the price histories: {} proven by official quotations, {} still disputed.",
            review.disputed_dates.len(),
            review.proven_count,
            review.unresolved_count
        )
    };
    Ok(MixedHistoryResult {
        review,
        current_map,
        quarantined_dates,
        official_files_read: input.official_quotation_files.len(),
        message,
    })
}

/// Store the reviewed mapping. The review is recomputed first; a changed
/// history or evidence file makes the confirmation stale.
pub(super) fn apply_reviewed_map(
    connection: &Connection,
    folder: &Path,
    input: &MixedHistoryApplyInput,
) -> AppResult<MixedHistoryResult> {
    let current = review_instrument(connection, folder, &input.scope)?;
    let map = build_map(
        &current.review,
        &input.review_fingerprint,
        &input.use_proven_dates,
        &input.quarantine_dates,
        &input.confirmed_at,
    )?;
    let value = serde_json::to_string(&map).map_err(|e| e.to_string())?;
    super::super::settings::write_setting_value(
        connection,
        &read_time_mapping::key(&map.exchange, &map.symbol),
        &value,
    )?;
    let mut result = review_instrument(connection, folder, &input.scope)?;
    result.message = format!(
        "Reviewed mapping saved for {}: {} date(s). Stored price files were not changed. Remove the mapping to undo.",
        map.symbol,
        map.entries.len()
    );
    Ok(result)
}

pub(super) fn remove_map(
    connection: &Connection,
    folder: &Path,
    input: &MixedHistoryInput,
) -> AppResult<MixedHistoryResult> {
    let exchange = input.exchange.trim().to_ascii_uppercase();
    let symbol = input.symbol.trim().to_ascii_uppercase();
    connection
        .execute(
            "DELETE FROM settings WHERE key = ?",
            [read_time_mapping::key(&exchange, &symbol)],
        )
        .map_err(|e| e.to_string())?;
    let mut result = review_instrument(connection, folder, input)?;
    result.message =
        format!("Mapping removed for {symbol}. The price histories are read as before.");
    Ok(result)
}

#[tauri::command]
pub async fn preview_corporate_action_mixed_history(
    app: AppHandle,
    input: MixedHistoryInput,
) -> AppResult<MixedHistoryResult> {
    let folder = resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before reviewing mixed price files.".to_string())?;
    verify_import_lookup_database(&folder, &input.expected_database_path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let connection = open_read_only_connection_for_folder(&folder)?;
        review_instrument(&connection, &folder, &input)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_corporate_action_mixed_history_map(
    app: AppHandle,
    input: MixedHistoryApplyInput,
) -> AppResult<MixedHistoryResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before saving a reviewed mapping.".to_string())?;
        verify_import_lookup_database(&folder, &input.scope.expected_database_path)?;
        let _writer =
            crate::database::database_use::CanonicalAccess::lock_writer_for_database(&folder)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| {
                run_connection_transaction(connection, |c| apply_reviewed_map(c, &folder, &input))
            },
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn remove_corporate_action_mixed_history_map(
    app: AppHandle,
    input: MixedHistoryInput,
) -> AppResult<MixedHistoryResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before removing a mapping.".to_string())?;
        verify_import_lookup_database(&folder, &input.expected_database_path)?;
        let _writer =
            crate::database::database_use::CanonicalAccess::lock_writer_for_database(&folder)?;
        super::super::connection_registry::with_connection_for_folder(
            &app,
            &folder,
            false,
            |connection| run_connection_transaction(connection, |c| remove_map(c, &folder, &input)),
        )
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::binary_eod::EodRecord;
    use crate::database::eod_data::{
        load_unified_price_rows_with_mode, resolve_instrument_context,
    };
    use crate::database::{prepare_database_connection, PriceStorageMode};

    // Synthetic fixture. Identifiers follow the documented TIL case; every
    // date and price is invented and assigns no real trading date.
    fn write(folder: &Path, route: &str, bars: &[(u32, i64, u64)]) {
        let mut records: Vec<EodRecord> = bars
            .iter()
            .map(|(date, close, volume)| EodRecord {
                date: *date,
                flags: 0,
                open: (close - 1) * 10_000,
                high: (close + 2) * 10_000,
                low: (close - 2) * 10_000,
                close: close * 10_000,
                prev_close: 0,
                volume: *volume,
                oi: 0,
            })
            .collect();
        let path = folder.join(format!("eod_data/BSE/{route}.eod"));
        BinaryEodFile::write_all(&path, route, "BSE", 10000, &mut records).unwrap();
    }

    fn hashes(folder: &Path) -> Vec<String> {
        ["TIL", "505196"]
            .iter()
            .map(|route| {
                let bytes = fs::read(folder.join(format!("eod_data/BSE/{route}.eod"))).unwrap();
                eod_plugin_india_ca::event_date_identity::sha256_hex(&bytes)
            })
            .collect()
    }

    fn rows(c: &Connection, folder: &Path) -> AppResult<Vec<(String, f64)>> {
        let context = resolve_instrument_context(c, "TIL", "BSE")?.unwrap();
        Ok(load_unified_price_rows_with_mode(
            folder,
            c,
            &context,
            "2026-04-01",
            "2026-05-31",
            PriceStorageMode::Binary,
        )?
        .into_iter()
        .map(|row| (row.date, row.close))
        .collect())
    }

    #[test]
    fn ca02c_review_map_quarantine_and_removal_leave_raw_files_untouched() {
        let root = tempfile::tempdir().unwrap();
        let folder = root.path();
        let c = Connection::open_in_memory().unwrap();
        prepare_database_connection(&c).unwrap();
        c.execute_batch(
            "INSERT INTO instruments(symbol,exchange,name,isin,bse_security_code) VALUES
               ('TIL','BSE','TIL','INE806C01018','505196'),
               ('505196','BSE','505196',NULL,NULL),
               ('TILPP','BSE','TIL PP','IN9806C01016','890237');",
        )
        .unwrap();
        write(
            folder,
            "TIL",
            &[
                (20260415, 300, 1000),
                (20260416, 310, 1200),
                (20260417, 46, 80),
                (20260420, 315, 900),
            ],
        );
        write(
            folder,
            "505196",
            &[
                (20260415, 300, 1000),
                (20260416, 45, 90),
                (20260417, 312, 1100),
            ],
        );
        let before = hashes(folder);
        let official = folder.join("official-20260416.csv");
        fs::write(
            &official,
            "TradDt,FinInstrmId,ISIN,TckrSymb,SctySrs,OpnPric,HghPric,LwPric,ClsPric,TtlTradgVol\n\
             2026-04-16,505196,INE806C01018,TIL,A,309,312,308,310,1200\n\
             2026-04-16,890237,IN9806C01016,TILPP,A,44,47,43,45,90\n",
        )
        .unwrap();
        let scope = MixedHistoryInput {
            expected_database_path: String::new(),
            exchange: "BSE".into(),
            symbol: "TIL".into(),
            official_quotation_files: vec![official.to_string_lossy().into_owned()],
        };

        // Before any mapping the reader fails closed on the first mixed date.
        assert!(rows(&c, folder)
            .unwrap_err()
            .contains("Conflicting BSE security-code bars"));

        let preview = review_instrument(&c, folder, &scope).unwrap();
        assert_eq!(
            (preview.review.proven_count, preview.review.unresolved_count),
            (1, 1)
        );
        assert!(preview.current_map.is_none());
        assert_eq!(preview, review_instrument(&c, folder, &scope).unwrap());

        let mut apply = MixedHistoryApplyInput {
            scope: scope.clone(),
            review_fingerprint: "stale".into(),
            use_proven_dates: vec!["2026-04-16".into()],
            quarantine_dates: vec!["2026-04-17".into()],
            confirmed_at: "2026-12-22T10:00:00Z".into(),
        };
        assert!(apply_reviewed_map(&c, folder, &apply).is_err());
        assert!(read_time_mapping::load(&c, "BSE", "TIL").is_none());
        apply.review_fingerprint = preview.review.review_fingerprint.clone();
        let saved = apply_reviewed_map(&c, folder, &apply).unwrap();
        assert_eq!(saved.quarantined_dates, ["2026-04-17"]);

        // Proven date reads the proven history; the disputed date is left out.
        assert_eq!(
            rows(&c, folder).unwrap(),
            [
                ("2026-04-15".to_string(), 300.0),
                ("2026-04-16".to_string(), 310.0),
                ("2026-04-20".to_string(), 315.0)
            ]
        );
        // The partly paid instrument and the T+0 line never read this mapping.
        assert!(read_time_mapping::load(&c, "BSE", "TILPP").is_none());
        assert!(read_time_mapping::load(&c, "BSE", "TIL#").is_none());
        // Reopening gives the same reading.
        assert_eq!(rows(&c, folder).unwrap(), rows(&c, folder).unwrap());

        // A hand-edited row is ignored, which restores the fail-closed check.
        c.execute("UPDATE settings SET value = replace(value, 'READ_TIME_DATE_MAP_V1', 'X') WHERE key LIKE 'read_time_date_map_v1:%'", []).unwrap();
        assert!(rows(&c, folder).is_err());

        let removed = remove_map(&c, folder, &scope).unwrap();
        assert!(removed.current_map.is_none() && removed.quarantined_dates.is_empty());
        assert!(rows(&c, folder).is_err());
        assert_eq!(before, hashes(folder));

        assert!(review_instrument(
            &c,
            folder,
            &MixedHistoryInput {
                symbol: "505196".into(),
                ..scope.clone()
            }
        )
        .is_err());
        assert!(review_instrument(
            &c,
            folder,
            &MixedHistoryInput {
                exchange: "NSE".into(),
                ..scope
            }
        )
        .is_err());
    }
}
