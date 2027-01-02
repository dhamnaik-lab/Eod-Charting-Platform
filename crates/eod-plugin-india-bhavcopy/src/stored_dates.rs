//! Which dates the price store holds, read from its price files. The plan of a batch asks
//! for it. An answer here never proves that a date is complete; see `coverage`.
use crate::batch_types::ImportedTradeDates;
use crate::coverage::verified_dates;
use crate::download_log::{
    connection_database_folder, has_imported_rows_for_date, metadata_load_imported_trade_dates,
};
use eod_feed_kit::host::PriceStore;
use eod_feed_kit::price_file::{date_to_u32, EodHeader, PriceFile, HEADER_SIZE, RECORD_SIZE};
use eod_feed_kit::storage_mode::{get_price_storage_mode, PriceStorageMode};
use rusqlite::{params, Connection, OpenFlags};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;
use std::time::Instant;

type AppResult<T> = Result<T, String>;

fn open_price_file(path: &Path) -> AppResult<(EodHeader, fs::File)> {
    let file = PriceFile::open(path)?;
    Ok((file.header.clone(), file.into_file()))
}

pub fn storage_mode_has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    match get_price_storage_mode(connection)? {
        PriceStorageMode::Binary => {
            binary_store_has_imported_rows_for_date(connection, trade_date, exchange)
        }
        PriceStorageMode::Hybrid => has_imported_rows_for_date(connection, trade_date, exchange),
    }
}

/// Binary-mode coverage question: does the binary store itself hold rows for
/// this exchange/date? Answered from the `eod_binary_state` sidecar index
/// (first/last bounds select candidates; actual records prove membership),
/// never from `download_log`, whose 2018-2024 gap must not
/// gate coverage. `download_log` stays authoritative only for notes/status.
/// Physical presence only, not complete coverage. Missing/unavailable storage
/// evidence is false, not a metadata-only success.
pub fn binary_store_has_imported_rows_for_date(
    connection: &Connection,
    trade_date: &str,
    exchange: &str,
) -> AppResult<bool> {
    let Some(database_folder) = connection_database_folder(connection)? else {
        return Ok(false);
    };
    match binary_index_covers_date(&database_folder, exchange, trade_date) {
        Ok(covered) => Ok(covered),
        Err(_) => Ok(false),
    }
}

const CALENDAR_PRESENCE_SQL: &str = "
              SELECT symbol
              FROM eod_binary_state
              WHERE exchange = ?
                AND record_count > 0
                AND first_date IS NOT NULL
                AND last_date IS NOT NULL
                AND first_date <= ?
                AND last_date >= ?
            ";

fn binary_index_covers_date(
    database_folder: &Path,
    exchange: &str,
    trade_date: &str,
) -> AppResult<bool> {
    let sidecar_path = database_folder.join("eod_binary_state.sqlite");
    if !sidecar_path.is_file() {
        return Err(format!(
            "EOD binary state sidecar not found: {}",
            sidecar_path.display()
        ));
    }
    let index = Connection::open_with_flags(&sidecar_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|error| error.to_string())?;
    let date = date_to_u32(trade_date);
    let mut statement = index
        .prepare_cached(CALENDAR_PRESENCE_SQL)
        .map_err(|error| error.to_string())?;
    let symbols = statement
        .query_map(params![exchange, date, date], |row| row.get::<_, String>(0))
        .map_err(|error| error.to_string())?;
    for symbol in symbols {
        let symbol = symbol.map_err(|error| error.to_string())?;
        if symbol.contains(['/', '\\']) || symbol == "." || symbol == ".." {
            return Ok(false);
        }
        let path = database_folder
            .join("eod_data")
            .join(exchange)
            .join(format!("{symbol}.eod"));
        // A stale index or a missing/corrupt file cannot justify skipping a download.
        let Ok((header, mut handle)) = open_price_file(&path) else {
            return Ok(false);
        };
        if header.symbol != symbol || header.exchange != exchange {
            return Ok(false);
        }
        match binary_file_contained_dates_from(&mut handle, header.record_count as usize, &[date]) {
            Ok(dates) if dates.contains(&date) => return Ok(true),
            Ok(_) => {}
            Err(_) => return Ok(false),
        }
    }
    Ok(false)
}

// Bounded planning-only memo of physical presence (NOT coverage receipts).
// Reuse the original per-date sidecar candidate order and exact binary search;
// a candidate error still terminates that date's probe as false. The cache
// never survives this calendar window and never authorizes skipping a receipt.
pub struct CalendarFilePresence {
    stamp: (u64, std::time::SystemTime),
    found: Vec<Option<bool>>,
}

fn calendar_file_stamp(path: &Path) -> std::io::Result<(u64, std::time::SystemTime)> {
    let metadata = fs::metadata(path)?;
    Ok((metadata.len(), metadata.modified()?))
}

// A single bounded, temporary read per candidate file. Preserve the old exact
// per-date search (including its handling of malformed ordering) by running it
// against a Cursor, not by substituting first/last bounds for physical proof.
pub const MAX_CALENDAR_BUFFER_BYTES: usize = 1024 * 1024;

pub fn read_calendar_buffer(handle: &mut fs::File, count: usize) -> Option<Vec<u8>> {
    let bytes = count.checked_mul(RECORD_SIZE)?.checked_add(HEADER_SIZE)?;
    if bytes > MAX_CALENDAR_BUFFER_BYTES {
        return None;
    }
    let mut buffer = vec![0_u8; bytes];
    handle.seek(SeekFrom::Start(0)).ok()?;
    handle.read_exact(&mut buffer).ok()?;
    Some(buffer)
}

fn calendar_presence_results<R: Read + Seek>(
    reader: &mut R,
    count: usize,
    dates: &[u32],
) -> Vec<Option<bool>> {
    dates
        .iter()
        .map(|&date| {
            binary_file_contained_dates_from(reader, count, &[date])
                .ok()
                .map(|v| v.contains(&date))
        })
        .collect()
}

pub fn calendar_file_presence_results(
    handle: &mut fs::File,
    count: usize,
    dates: &[u32],
    buffered: bool,
) -> Vec<Option<bool>> {
    if buffered {
        if let Some(buffer) = read_calendar_buffer(handle, count) {
            return calendar_presence_results(&mut std::io::Cursor::new(buffer), count, dates);
        }
    }
    // An oversized, short, or unreadable whole-file buffer is not an absence
    // claim. Fall back to the original independent per-date physical searches.
    calendar_presence_results(handle, count, dates)
}

pub fn calendar_file_presence(
    folder: &Path,
    exchange: &str,
    symbol: &str,
    dates: &[u32],
    position: usize,
    cache: &mut HashMap<String, CalendarFilePresence>,
    buffered: bool,
) -> Option<bool> {
    if symbol.contains(['/', '\\']) || symbol == "." || symbol == ".." {
        return None;
    }
    let path = folder
        .join("eod_data")
        .join(exchange)
        .join(format!("{symbol}.eod"));
    let stamp = calendar_file_stamp(&path).ok();
    if let Some(previous) = cache.get(symbol) {
        if stamp == Some(previous.stamp) {
            return previous.found[position];
        }
    }
    cache.remove(symbol);
    let (header, mut handle) = open_price_file(&path).ok()?;
    if header.symbol != symbol || header.exchange != exchange {
        return None;
    }
    let count = header.record_count as usize;
    let handle_stamp = handle
        .metadata()
        .ok()
        .and_then(|metadata| Some((metadata.len(), metadata.modified().ok()?)));
    if stamp.is_none() || stamp != handle_stamp {
        // Do not cache a file whose identity could not be bound to the handle.
        return binary_file_contained_dates_from(&mut handle, count, &[dates[position]])
            .ok()
            .map(|v| v.contains(&dates[position]));
    }
    let found = calendar_file_presence_results(&mut handle, count, dates, buffered);
    let result = found[position];
    if calendar_file_stamp(&path).ok() == stamp {
        cache.insert(
            symbol.to_string(),
            CalendarFilePresence {
                stamp: stamp?,
                found,
            },
        );
        return result;
    }
    // A changing file cannot authorize a cached answer. Retry the original
    // physical test for this one date on a fresh handle.
    let (header, mut handle) = open_price_file(&path).ok()?;
    if header.symbol != symbol || header.exchange != exchange {
        return None;
    }
    binary_file_contained_dates_from(
        &mut handle,
        header.record_count as usize,
        &[dates[position]],
    )
    .ok()
    .map(|v| v.contains(&dates[position]))
}

pub fn calendar_contradiction_dates(
    connection: &Connection,
    exchange: &str,
    dates: &[String],
) -> AppResult<HashSet<String>> {
    let mut covered = HashSet::new();
    if dates.is_empty() {
        return Ok(covered);
    }
    if dates.len() == 1
        || dates.len() > 31
        || get_price_storage_mode(connection)? != PriceStorageMode::Binary
    {
        for date in dates {
            if storage_mode_has_imported_rows_for_date(connection, date, exchange)? {
                covered.insert(date.clone());
            }
        }
        return Ok(covered);
    }
    let Some(folder) = connection_database_folder(connection)? else {
        return Ok(covered);
    };
    let sidecar = folder.join("eod_binary_state.sqlite");
    let Ok(index) = Connection::open_with_flags(&sidecar, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return Ok(covered);
    };
    covered = calendar_contradiction_dates_in_index(&folder, &index, exchange, dates, true);
    if get_price_storage_mode(connection)? != PriceStorageMode::Binary {
        return Err("Storage mode changed during calendar presence planning".into());
    }
    Ok(covered)
}

// The same candidate order, stamp guards, early termination and query are used
// for both strategies. The unbuffered strategy is retained for fallback and
// a controlled read-only A/B benchmark of the previous implementation.
pub fn calendar_contradiction_dates_in_index(
    folder: &Path,
    index: &Connection,
    exchange: &str,
    dates: &[String],
    buffered: bool,
) -> HashSet<String> {
    let mut covered = HashSet::new();
    let Ok(mut statement) = index.prepare_cached(CALENDAR_PRESENCE_SQL) else {
        return covered;
    };
    let numbers = dates
        .iter()
        .map(|date| date_to_u32(date))
        .collect::<Vec<_>>();
    let mut cache = HashMap::<String, CalendarFilePresence>::new();
    for (position, date) in dates.iter().enumerate() {
        let number = numbers[position];
        let Ok(symbols) = statement.query_map(params![exchange, number, number], |row| {
            row.get::<_, String>(0)
        }) else {
            continue;
        };
        for symbol in symbols {
            let Ok(symbol) = symbol else {
                break;
            };
            match calendar_file_presence(
                folder, exchange, &symbol, &numbers, position, &mut cache, buffered,
            ) {
                Some(true) => {
                    covered.insert(date.clone());
                    break;
                }
                Some(false) => {}
                None => break,
            }
        }
    }
    covered
}

pub fn storage_mode_load_imported_trade_dates(
    store: &dyn PriceStore,
    connection: &Connection,
    exchange: &str,
    start_date: &str,
    end_date: &str,
) -> AppResult<ImportedTradeDates> {
    let started = Instant::now();
    // Legacy success/row counts are diagnostics only. They cannot prove the
    // source's admitted member set, regardless of how many bars exist.
    let legacy = metadata_load_imported_trade_dates(connection, exchange, start_date, end_date)?;
    let metadata_ms = started.elapsed().as_millis();
    let mut verified = verified_dates(store, connection, exchange, start_date, end_date)?;
    verified.metadata_lookup_ms = metadata_ms;
    verified.stale_zero_volume_dates = legacy.stale_zero_volume_dates;
    verified.metadata_only_dates = verified
        .metadata_only_dates
        .max(legacy.dates.difference(&verified.dates).count());
    Ok(verified)
}

pub fn binary_file_contained_dates_from<R: Read + Seek>(
    file: &mut R,
    record_count: usize,
    target_dates: &[u32],
) -> AppResult<Vec<u32>> {
    if record_count == 0 {
        return Ok(Vec::new());
    }

    let first_date = read_binary_date_at(file, 0)?;
    let last_date = read_binary_date_at(file, record_count - 1)?;
    let target_first = target_dates[0];
    let target_last = target_dates[target_dates.len() - 1];
    if target_last < first_date || target_first > last_date {
        return Ok(Vec::new());
    }

    let overlap_first = target_first.max(first_date);
    let overlap_last = target_last.min(last_date);
    let start_index =
        binary_file_lower_bound_date_with_open_file(file, record_count, overlap_first)?;
    let end_index = binary_file_upper_bound_date_with_open_file(file, record_count, overlap_last)?;
    if start_index >= end_index {
        return Ok(Vec::new());
    }

    let record_window = end_index - start_index;
    let byte_count = record_window
        .checked_mul(RECORD_SIZE)
        .ok_or_else(|| "Bhavcopy binary prefilter byte-window overflow.".to_string())?;
    file.seek(SeekFrom::Start(
        (HEADER_SIZE + start_index * RECORD_SIZE) as u64,
    ))
    .map_err(|error| error.to_string())?;
    let mut buffer = vec![0_u8; byte_count];
    file.read_exact(&mut buffer)
        .map_err(|error| error.to_string())?;

    let mut found = Vec::<u32>::new();
    for record in buffer.as_chunks::<RECORD_SIZE>().0 {
        let date = u32::from_le_bytes(record[0..4].try_into().unwrap());
        if target_dates.binary_search(&date).is_ok() && found.last().copied() != Some(date) {
            found.push(date);
        }
    }

    Ok(found)
}

pub fn binary_file_lower_bound_date_with_open_file<R: Read + Seek>(
    file: &mut R,
    record_count: usize,
    target_date: u32,
) -> AppResult<usize> {
    let mut low = 0_usize;
    let mut high = record_count;
    while low < high {
        let mid = low + (high - low) / 2;
        let date = read_binary_date_at(file, mid)?;
        if date < target_date {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    Ok(low)
}

pub fn binary_file_upper_bound_date_with_open_file<R: Read + Seek>(
    file: &mut R,
    record_count: usize,
    target_date: u32,
) -> AppResult<usize> {
    let mut low = 0_usize;
    let mut high = record_count;
    while low < high {
        let mid = low + (high - low) / 2;
        let date = read_binary_date_at(file, mid)?;
        if date <= target_date {
            low = mid + 1;
        } else {
            high = mid;
        }
    }
    Ok(low)
}

pub fn read_binary_date_at<R: Read + Seek>(file: &mut R, index: usize) -> AppResult<u32> {
    file.seek(SeekFrom::Start((HEADER_SIZE + index * RECORD_SIZE) as u64))
        .map_err(|error| error.to_string())?;
    let mut buffer = [0_u8; 4];
    file.read_exact(&mut buffer)
        .map_err(|error| error.to_string())?;
    Ok(u32::from_le_bytes(buffer))
}
