//! Bound B: one-off repair of legacy `.eod` files that store a date more than
//! once (early NSE archives merged several series under one symbol).
//!
//! Preview is read-only. Apply rewrites each affected file whole (synced
//! temporary file, then replace) under the price-store permit and the canonical
//! writer lock, and refreshes the binary state sidecar for the repaired keys.
//! Removed rows are returned in the report so they can be kept as evidence.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::binary_eod::{BinaryEodFile, EodRecord, HEADER_SIZE, MAGIC, RECORD_SIZE};
use super::database_use::CanonicalAccess;
use super::eod_binary_state::{BinaryStateIndex, BinaryStateKey};
use super::{
    emit_database_changed, get_app_snapshot_internal, invalidate_cached_db_stats,
    resolve_active_database_folder, storage_paths, try_acquire_price_store_operation, AppResult,
    PriceStoreOperationKind, SnapshotOptions,
};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum KeepReason {
    /// The copy whose previous close equals the close of the last kept row.
    PrevCloseChain,
    /// Several or no copies continue the chain: the close nearest the last
    /// kept close wins, then the higher volume.
    NearestClose,
    /// The file starts with a duplicate date: the higher volume wins.
    HighestVolume,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovedRow {
    pub date: u32,
    pub open: i64,
    pub high: i64,
    pub low: i64,
    pub close: i64,
    pub prev_close: i64,
    pub volume: u64,
    pub open_interest: u64,
    pub kept_close: i64,
    pub reason: KeepReason,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReasonCounts {
    pub prev_close_chain: u32,
    pub nearest_close: u32,
    pub highest_volume: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateDateFile {
    pub exchange: String,
    pub symbol: String,
    pub price_scale: u32,
    pub records_before: u32,
    pub records_after: u32,
    pub duplicate_dates: u32,
    pub removed_rows: u32,
    pub reasons: ReasonCounts,
    pub removed: Vec<RemovedRow>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedFile {
    pub exchange: String,
    pub symbol: String,
    pub reason: String,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateDateRepairReport {
    pub applied: bool,
    pub files_scanned: u32,
    pub files: Vec<DuplicateDateFile>,
    pub skipped: Vec<SkippedFile>,
    pub total_duplicate_dates: u32,
    pub total_removed_rows: u32,
    pub files_written: u32,
    pub sidecar_rows_published: u32,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyDuplicateDateRepairInput {
    pub expected_files: u32,
    pub expected_removed_rows: u32,
}

struct ParsedFile {
    symbol: String,
    exchange: String,
    price_scale: u32,
    records: Vec<EodRecord>,
}

struct Choice {
    kept: Vec<EodRecord>,
    removed: Vec<RemovedRow>,
    duplicate_dates: u32,
    reasons: ReasonCounts,
}

/// Picks one row per date. `records` must be in file order with no date going
/// backwards; copies of one date sit next to each other.
fn choose_rows(records: &[EodRecord]) -> Choice {
    let mut kept: Vec<EodRecord> = Vec::with_capacity(records.len());
    let mut removed = Vec::new();
    let mut duplicate_dates = 0_u32;
    let mut reasons = ReasonCounts::default();
    let mut index = 0;
    while index < records.len() {
        let date = records[index].date;
        let mut end = index + 1;
        while end < records.len() && records[end].date == date {
            end += 1;
        }
        let group = &records[index..end];
        if group.len() == 1 {
            kept.push(group[0]);
            index = end;
            continue;
        }
        duplicate_dates += 1;
        let previous = kept.last().copied();
        let (pick, reason) = match previous {
            Some(previous) => {
                let chain: Vec<usize> = (0..group.len())
                    .filter(|&i| group[i].prev_close == previous.close)
                    .collect();
                if chain.len() == 1 {
                    (chain[0], KeepReason::PrevCloseChain)
                } else {
                    let pool: Vec<usize> = if chain.is_empty() {
                        (0..group.len()).collect()
                    } else {
                        chain
                    };
                    let pick = pool
                        .into_iter()
                        .min_by_key(|&i| {
                            (
                                group[i].close.abs_diff(previous.close),
                                std::cmp::Reverse(group[i].volume),
                                i,
                            )
                        })
                        .expect("non-empty duplicate group");
                    (pick, KeepReason::NearestClose)
                }
            }
            None => {
                let pick = (0..group.len())
                    .min_by_key(|&i| (std::cmp::Reverse(group[i].volume), i))
                    .expect("non-empty duplicate group");
                (pick, KeepReason::HighestVolume)
            }
        };
        match reason {
            KeepReason::PrevCloseChain => reasons.prev_close_chain += 1,
            KeepReason::NearestClose => reasons.nearest_close += 1,
            KeepReason::HighestVolume => reasons.highest_volume += 1,
        }
        let chosen = group[pick];
        for (i, row) in group.iter().enumerate() {
            if i != pick {
                removed.push(RemovedRow {
                    date: row.date,
                    open: row.open,
                    high: row.high,
                    low: row.low,
                    close: row.close,
                    prev_close: row.prev_close,
                    volume: row.volume,
                    open_interest: row.oi,
                    kept_close: chosen.close,
                    reason,
                });
            }
        }
        kept.push(chosen);
        index = end;
    }
    Choice {
        kept,
        removed,
        duplicate_dates,
        reasons,
    }
}

fn read_le_u32(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

fn decode(bytes: &[u8]) -> EodRecord {
    let i64_at = |at: usize| i64::from_le_bytes(bytes[at..at + 8].try_into().unwrap());
    let u64_at = |at: usize| u64::from_le_bytes(bytes[at..at + 8].try_into().unwrap());
    EodRecord {
        date: read_le_u32(bytes, 0),
        flags: read_le_u32(bytes, 4),
        open: i64_at(8),
        high: i64_at(16),
        low: i64_at(24),
        close: i64_at(32),
        prev_close: i64_at(40),
        volume: u64_at(48),
        oi: u64_at(56),
    }
}

fn text_field(bytes: &[u8]) -> String {
    let end = bytes.iter().position(|&b| b == 0).unwrap_or(bytes.len());
    String::from_utf8_lossy(&bytes[..end]).trim().to_string()
}

/// Reads a file byte for byte, without the ordered readers that refuse
/// duplicate dates.
fn parse_file(path: &Path, exchange: &str, symbol: &str) -> Result<ParsedFile, String> {
    let bytes = fs::read(path).map_err(|error| format!("cannot read: {error}"))?;
    if bytes.len() < HEADER_SIZE || &bytes[0..4] != MAGIC {
        return Err("not an EOD1 file".into());
    }
    let record_size = u16::from_le_bytes(bytes[6..8].try_into().unwrap()) as usize;
    if record_size != RECORD_SIZE {
        return Err(format!("unexpected record size {record_size}"));
    }
    let count = read_le_u32(&bytes, 8) as usize;
    let price_scale = read_le_u32(&bytes, 12);
    if price_scale == 0 {
        return Err("price scale is 0".into());
    }
    if bytes.len() != HEADER_SIZE + count * RECORD_SIZE {
        return Err("file length disagrees with its header".into());
    }
    let records = (0..count)
        .map(|i| decode(&bytes[HEADER_SIZE + i * RECORD_SIZE..HEADER_SIZE + (i + 1) * RECORD_SIZE]))
        .collect();
    let header_symbol = text_field(&bytes[16..48]);
    let header_exchange = text_field(&bytes[48..64]);
    Ok(ParsedFile {
        symbol: if header_symbol.is_empty() {
            symbol.to_string()
        } else {
            header_symbol
        },
        exchange: if header_exchange.is_empty() {
            exchange.to_string()
        } else {
            header_exchange
        },
        price_scale,
        records,
    })
}

struct Planned {
    path: PathBuf,
    parsed: ParsedFile,
    folder_exchange: String,
    file_symbol: String,
    choice: Choice,
}

fn plan_folder(folder: &Path) -> AppResult<(DuplicateDateRepairReport, Vec<Planned>)> {
    let mut report = DuplicateDateRepairReport::default();
    let mut planned = Vec::new();
    for exchange in super::exchanges::discover_database_exchanges(None, Some(folder))? {
        let exchange = exchange.as_str();
        let directory = storage_paths::eod_directory(folder, exchange)?;
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => continue,
            Err(error) => return Err(format!("Cannot list {}: {error}", directory.display())),
        };
        let mut names = BTreeMap::new();
        for entry in entries {
            let entry = entry.map_err(|error| error.to_string())?;
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) != Some("eod") {
                continue;
            }
            if let Some(stem) = path.file_stem().and_then(|s| s.to_str()) {
                names.insert(stem.to_string(), path);
            }
        }
        for (symbol, _) in names {
            report.files_scanned += 1;
            let path = storage_paths::eod_path(folder, exchange, &symbol)?;
            let parsed = match parse_file(&path, exchange, &symbol) {
                Ok(parsed) => parsed,
                Err(reason) => {
                    report.skipped.push(SkippedFile {
                        exchange: exchange.to_string(),
                        symbol,
                        reason,
                    });
                    continue;
                }
            };
            let dates = parsed.records.iter().map(|r| r.date);
            let mut has_duplicate = false;
            let mut backwards = false;
            let mut last: Option<u32> = None;
            for date in dates {
                match last {
                    Some(previous) if date == previous => has_duplicate = true,
                    Some(previous) if date < previous => backwards = true,
                    _ => {}
                }
                last = Some(date);
            }
            if backwards {
                report.skipped.push(SkippedFile {
                    exchange: exchange.to_string(),
                    symbol,
                    reason: "dates go backwards; needs a separate review".into(),
                });
                continue;
            }
            if !has_duplicate {
                continue;
            }
            let choice = choose_rows(&parsed.records);
            report.total_duplicate_dates += choice.duplicate_dates;
            report.total_removed_rows += choice.removed.len() as u32;
            report.files.push(DuplicateDateFile {
                exchange: exchange.to_string(),
                symbol: symbol.clone(),
                price_scale: parsed.price_scale,
                records_before: parsed.records.len() as u32,
                records_after: choice.kept.len() as u32,
                duplicate_dates: choice.duplicate_dates,
                removed_rows: choice.removed.len() as u32,
                reasons: choice.reasons.clone(),
                removed: choice.removed.clone(),
            });
            planned.push(Planned {
                path,
                parsed,
                folder_exchange: exchange.to_string(),
                file_symbol: symbol,
                choice,
            });
        }
    }
    Ok((report, planned))
}

/// Read-only: what Apply would change.
pub(crate) fn preview_in_folder(folder: &Path) -> AppResult<DuplicateDateRepairReport> {
    plan_folder(folder).map(|(report, _)| report)
}

fn verify_written(path: &Path, expected: &[EodRecord]) -> AppResult<()> {
    let file = BinaryEodFile::open(path)?;
    let records = file.read_all()?;
    if records.len() != expected.len()
        || records.windows(2).any(|pair| pair[1].date <= pair[0].date)
        || records != expected
    {
        return Err(format!(
            "Repaired file did not read back as written: {}",
            path.display()
        ));
    }
    Ok(())
}

/// Rewrites every affected file. The caller must hold the price-store permit.
pub(crate) fn apply_in_folder(
    folder: &Path,
    input: &ApplyDuplicateDateRepairInput,
) -> AppResult<DuplicateDateRepairReport> {
    let _writer = CanonicalAccess::lock_writer_for_database(folder)?;
    let (mut report, planned) = plan_folder(folder)?;
    if report.files.len() as u32 != input.expected_files
        || report.total_removed_rows != input.expected_removed_rows
    {
        return Err(format!(
            "The files changed since the preview (preview: {} files, {} rows; now: {} files, {} rows). Run Preview again.",
            input.expected_files,
            input.expected_removed_rows,
            report.files.len(),
            report.total_removed_rows
        ));
    }
    let mut keys = Vec::with_capacity(planned.len());
    for mut item in planned {
        BinaryEodFile::write_all(
            &item.path,
            &item.parsed.symbol,
            &item.parsed.exchange,
            item.parsed.price_scale,
            &mut item.choice.kept,
        )
        .map_err(|error| {
            format!(
                "Stopped at {}:{} after {} repaired file(s): {error}",
                item.folder_exchange, item.file_symbol, report.files_written
            )
        })?;
        verify_written(&item.path, &item.choice.kept)?;
        report.files_written += 1;
        keys.push(BinaryStateKey::new(
            item.folder_exchange.clone(),
            item.file_symbol.clone(),
        ));
    }
    if !keys.is_empty() && BinaryStateIndex::sidecar_path_for(folder).is_file() {
        match BinaryStateIndex::open_existing_read_write(folder)
            .and_then(|mut index| index.publish_verified_keys(&keys))
        {
            Ok(result) => report.sidecar_rows_published = result.published as u32,
            Err(error) => report.warnings.push(format!(
                "Binary state sidecar was not refreshed: {error}. Charts still read the repaired files."
            )),
        }
    }
    report.applied = true;
    crate::runtime::log_data_path_event(
        "INFO",
        &format!(
            "legacy-duplicate-date-repair: files={} removedRows={} sidecarRows={}",
            report.files_written, report.total_removed_rows, report.sidecar_rows_published
        ),
    );
    Ok(report)
}

#[tauri::command]
pub async fn preview_legacy_duplicate_date_repair(
    app: AppHandle,
) -> AppResult<DuplicateDateRepairReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before checking duplicate dates.".to_string())?;
        preview_in_folder(&folder)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[tauri::command]
pub async fn apply_legacy_duplicate_date_repair(
    app: AppHandle,
    input: ApplyDuplicateDateRepairInput,
) -> AppResult<DuplicateDateRepairReport> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before repairing duplicate dates.".to_string())?;
        let _permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::LegacyDuplicateRepair)?;
        let report = apply_in_folder(&folder, &input)?;
        invalidate_cached_db_stats(&app, &folder)?;
        let snapshot = get_app_snapshot_internal(
            &app,
            Some(&SnapshotOptions {
                include_stats: Some(false),
                include_watchlists: Some(false),
            }),
        )?;
        emit_database_changed(&app, &snapshot)?;
        Ok(report)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(date: u32, close: i64, prev_close: i64, volume: u64) -> EodRecord {
        EodRecord {
            date,
            flags: 0,
            open: close,
            high: close,
            low: close,
            close,
            prev_close,
            volume,
            oi: 0,
        }
    }

    /// Writes raw bytes, because the normal writer collapses duplicate dates.
    fn write_raw(folder: &Path, exchange: &str, symbol: &str, records: &[EodRecord]) -> PathBuf {
        let dir = folder.join("eod_data").join(exchange);
        fs::create_dir_all(&dir).unwrap();
        let mut bytes = vec![0_u8; HEADER_SIZE];
        bytes[0..4].copy_from_slice(MAGIC);
        bytes[4..6].copy_from_slice(&1_u16.to_le_bytes());
        bytes[6..8].copy_from_slice(&(RECORD_SIZE as u16).to_le_bytes());
        bytes[8..12].copy_from_slice(&(records.len() as u32).to_le_bytes());
        bytes[12..16].copy_from_slice(&10_000_u32.to_le_bytes());
        bytes[16..16 + symbol.len()].copy_from_slice(symbol.as_bytes());
        bytes[48..48 + exchange.len()].copy_from_slice(exchange.as_bytes());
        for r in records {
            bytes.extend_from_slice(&r.date.to_le_bytes());
            bytes.extend_from_slice(&r.flags.to_le_bytes());
            for v in [r.open, r.high, r.low, r.close, r.prev_close] {
                bytes.extend_from_slice(&v.to_le_bytes());
            }
            bytes.extend_from_slice(&r.volume.to_le_bytes());
            bytes.extend_from_slice(&r.oi.to_le_bytes());
        }
        let path = dir.join(format!("{symbol}.eod"));
        fs::write(&path, bytes).unwrap();
        path
    }

    fn database(folder: &Path) {
        let connection =
            rusqlite::Connection::open(folder.join(super::super::DATABASE_FILE_NAME)).unwrap();
        super::super::prepare_database_connection(&connection).unwrap();
    }

    #[test]
    fn boundb_chain_match_keeps_the_continuing_series() {
        // Two series on the 2nd and 3rd: 190/175 continue from 189 and 175.
        let rows = [
            rec(1, 1890, 1880, 10),
            rec(2, 1895, 1890, 50),
            rec(2, 1750, 1750, 90),
            rec(3, 1895, 1895, 30),
            rec(3, 1725, 1750, 99),
            rec(4, 1885, 1895, 40),
        ];
        let choice = choose_rows(&rows);
        assert_eq!(
            choice.kept.iter().map(|r| r.close).collect::<Vec<_>>(),
            vec![1890, 1895, 1895, 1885]
        );
        assert_eq!(choice.duplicate_dates, 2);
        assert_eq!(choice.reasons.prev_close_chain, 2);
        assert_eq!(choice.removed.len(), 2);
        assert!(choice.removed.iter().all(|r| r.close < 1800));
        // Neither "last row wins" nor "highest volume wins" gives this answer.
        assert_ne!(choice.kept[1], rows[2]);
    }

    #[test]
    fn boundb_ties_and_misses_use_nearest_close_then_volume() {
        let rows = [
            rec(1, 1000, 990, 10),
            // No copy continues the chain: nearest close (1010) wins.
            rec(2, 500, 480, 900),
            rec(2, 1010, 995, 20),
            // Both continue the chain at 1010: nearest close wins.
            rec(3, 1020, 1010, 5),
            rec(3, 2000, 1010, 500),
            // Equal distance: higher volume wins.
            rec(4, 1030, 1020, 7),
            rec(4, 1010, 1020, 8),
        ];
        let choice = choose_rows(&rows);
        assert_eq!(
            choice.kept.iter().map(|r| r.close).collect::<Vec<_>>(),
            vec![1000, 1010, 1020, 1010]
        );
        assert_eq!(choice.reasons.nearest_close, 3);
    }

    #[test]
    fn boundb_first_date_duplicate_and_many_copies() {
        let mut rows = vec![rec(1, 100, 0, 5), rec(1, 200, 0, 50)];
        rows.extend((0..9).map(|i| rec(2, 190 + i, if i == 4 { 200 } else { 7 }, 1)));
        let choice = choose_rows(&rows);
        assert_eq!(choice.reasons.highest_volume, 1);
        assert_eq!(choice.reasons.prev_close_chain, 1);
        assert_eq!(
            choice.kept.iter().map(|r| r.close).collect::<Vec<_>>(),
            vec![200, 194]
        );
        assert_eq!(choice.removed.len(), 9);
    }

    #[test]
    fn boundb_preview_writes_nothing_and_apply_repairs_and_publishes_sidecar() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        database(folder);
        let rows = [
            rec(20240102, 100, 90, 1),
            rec(20240103, 110, 100, 2),
            rec(20240103, 50, 49, 9),
            rec(20240104, 111, 110, 3),
        ];
        let path = write_raw(folder, "NSE", "DUP", &rows);
        write_raw(
            folder,
            "NSE",
            "CLEAN",
            &[rec(20240102, 10, 9, 1), rec(20240103, 11, 10, 1)],
        );
        let clean = fs::read(folder.join("eod_data/NSE/CLEAN.eod")).unwrap();
        let mut index = BinaryStateIndex::open(folder).unwrap();
        // The legacy file fails the canonical inspection, so build the index
        // from the clean file only, as the real sidecar holds the old entry.
        let dup_bytes = fs::read(&path).unwrap();
        fs::remove_file(&path).unwrap();
        index.rebuild().unwrap();
        drop(index);
        fs::write(&path, &dup_bytes).unwrap();

        let preview = preview_in_folder(folder).unwrap();
        assert!(!preview.applied);
        assert_eq!(preview.files_scanned, 2);
        assert_eq!(preview.files.len(), 1);
        assert_eq!(preview.total_removed_rows, 1);
        assert_eq!(preview.files[0].removed[0].close, 50);
        assert_eq!(fs::read(&path).unwrap(), dup_bytes);

        let stale = ApplyDuplicateDateRepairInput {
            expected_files: 1,
            expected_removed_rows: 2,
        };
        assert!(apply_in_folder(folder, &stale)
            .unwrap_err()
            .contains("changed since the preview"));
        assert_eq!(fs::read(&path).unwrap(), dup_bytes);

        let input = ApplyDuplicateDateRepairInput {
            expected_files: 1,
            expected_removed_rows: 1,
        };
        let report = apply_in_folder(folder, &input).unwrap();
        assert!(report.applied);
        assert_eq!(report.files_written, 1);
        assert_eq!(report.sidecar_rows_published, 1);
        let repaired = BinaryEodFile::open(&path).unwrap().read_all().unwrap();
        assert_eq!(
            repaired
                .iter()
                .map(|r| (r.date, r.close))
                .collect::<Vec<_>>(),
            vec![(20240102, 100), (20240103, 110), (20240104, 111)]
        );
        assert_eq!(
            fs::read(folder.join("eod_data/NSE/CLEAN.eod")).unwrap(),
            clean
        );
        let verified = BinaryStateIndex::open_existing_read_only(folder)
            .unwrap()
            .load_verified()
            .unwrap();
        let state = &verified[&BinaryStateKey::new("NSE", "DUP")];
        assert_eq!(state.record_count, 3);

        let again = preview_in_folder(folder).unwrap();
        assert_eq!(again.files.len(), 0);
        assert_eq!(again.total_removed_rows, 0);
    }

    #[test]
    fn boundb_apply_refuses_while_another_writer_holds_the_store() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        database(folder);
        let path = write_raw(
            folder,
            "NSE",
            "DUP",
            &[rec(20240102, 100, 0, 1), rec(20240102, 90, 0, 2)],
        );
        let before = fs::read(&path).unwrap();
        let held = CanonicalAccess::lock_writer_for_database(folder).unwrap();
        let input = ApplyDuplicateDateRepairInput {
            expected_files: 1,
            expected_removed_rows: 1,
        };
        assert_eq!(
            apply_in_folder(folder, &input).unwrap_err(),
            "CANONICAL_PRICE_STORE_BUSY"
        );
        drop(held);
        assert_eq!(fs::read(&path).unwrap(), before);
    }

    #[test]
    fn boundb_backwards_and_broken_files_are_skipped_not_written() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path();
        database(folder);
        let back = write_raw(
            folder,
            "BSE",
            "BACK",
            &[rec(20240103, 1, 0, 1), rec(20240102, 1, 0, 1)],
        );
        let broken = folder.join("eod_data/BSE/BROKEN.eod");
        fs::write(&broken, b"not eod").unwrap();
        let back_bytes = fs::read(&back).unwrap();
        let preview = preview_in_folder(folder).unwrap();
        assert_eq!(preview.files.len(), 0);
        assert_eq!(preview.skipped.len(), 2);
        let input = ApplyDuplicateDateRepairInput {
            expected_files: 0,
            expected_removed_rows: 0,
        };
        let report = apply_in_folder(folder, &input).unwrap();
        assert_eq!(report.files_written, 0);
        assert_eq!(fs::read(&back).unwrap(), back_bytes);
        assert_eq!(fs::read(&broken).unwrap(), b"not eod");
    }
}
