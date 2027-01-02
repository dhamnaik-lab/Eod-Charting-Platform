//! HOL-03: explicit, exchange/year-scoped official equity holiday snapshots.
//! No network request or preview writes to a database. A preview must be accepted
//! from the same active database before its verified exchange/year becomes active.
//!
//! The app opens the database and says which one is active; everything else is here.

use crate::holiday_parsers::{
    parse_bse_base, parse_nse_cash_market, parse_official_holiday_csv, parse_registered_document,
    parser_for_exchange, validate_bse_2026_amendment, validate_holiday_source_url, validate_rows,
    HolidayCalendarView, HolidaySourceRow, ImportedHoliday, OfficialHolidayAcceptedSnapshot,
    OfficialHolidayCsvGroup, OfficialHolidayCsvImportResult, OfficialHolidayCsvPreview,
    OfficialHolidayEntry, OfficialHolidayExchangePreview, OfficialHolidayRow,
    OfficialHolidaySyncPreview, OfficialHolidaySyncResult, BSE_2026_AMEND, BSE_2026_BASE, NSE_URL,
};
use reqwest::blocking::Client;
use reqwest::header::{ACCEPT, ACCEPT_LANGUAGE};
use rusqlite::{params, Connection};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration as StdDuration, Instant, SystemTime, UNIX_EPOCH};

type AppResult<T> = Result<T, String>;

const MAX_SOURCE_BYTES: usize = 512 * 1024;
const PREVIEW_TTL: StdDuration = StdDuration::from_secs(600);

pub fn list_official_snapshots(
    db: &Connection,
    year: i32,
) -> AppResult<Vec<OfficialHolidayAcceptedSnapshot>> {
    let mut stmt = db.prepare("SELECT exchange,year,accepted_at,record_count,source_urls,source_sha256 FROM official_exchange_holiday_snapshots WHERE year=?1 ORDER BY exchange")
        .map_err(|e|e.to_string())?;
    let rows = stmt
        .query_map(params![year], |row| {
            let urls: String = row.get(4)?;
            Ok((
                row.get(0)?,
                row.get(1)?,
                row.get(2)?,
                row.get(3)?,
                urls,
                row.get(5)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut snapshots = Vec::new();
    for row in rows {
        let (exchange, year, accepted_at, record_count, urls, source_sha256): (
            String,
            i32,
            String,
            i64,
            String,
            String,
        ) = row.map_err(|e| e.to_string())?;
        let source_urls: Vec<String> = serde_json::from_str(&urls).map_err(|e| e.to_string())?;
        snapshots.push(OfficialHolidayAcceptedSnapshot {
            exchange,
            year,
            accepted_at,
            record_count,
            source_urls,
            source_sha256,
        });
    }
    Ok(snapshots)
}

struct PendingPreview {
    created: Instant,
    db_folder: PathBuf,
    legacy_hash: String,
    original_snapshot_hash: String,
    data: OfficialHolidaySyncPreview,
}

static PENDING: OnceLock<Mutex<Option<PendingPreview>>> = OnceLock::new();
fn preview_slot() -> &'static Mutex<Option<PendingPreview>> {
    PENDING.get_or_init(|| Mutex::new(None))
}
fn hex_sha(bytes: &[u8]) -> String {
    format!("{:X}", Sha256::digest(bytes))
}
fn source_client() -> AppResult<Client> {
    Client::builder()
        .http1_only()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(StdDuration::from_secs(20))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/133.0 Safari/537.36")
        .build().map_err(|e| e.to_string())
}

fn read_source_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<HolidaySourceRow> {
    let fragments: String = row.get(5)?;
    Ok(HolidaySourceRow {
        exchange: row.get(0)?,
        year: row.get(1)?,
        document_index: row.get(2)?,
        url: row.get(3)?,
        parser: row.get(4)?,
        required_fragments: serde_json::from_str(&fragments).unwrap_or_default(),
        expected_rows: row.get(6)?,
        operator_note: row.get(7)?,
        updated_at: row.get(8)?,
    })
}

const SOURCE_COLUMNS: &str =
    "exchange,year,document_index,url,parser,required_fragments,expected_rows,operator_note,updated_at";

pub fn list_official_holidays(db: &Connection, year: i32) -> AppResult<Vec<OfficialHolidayEntry>> {
    let mut statement = db
        .prepare(
            "SELECT exchange,date,name FROM official_exchange_holidays\n             WHERE year=?1 ORDER BY exchange,date",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![year], |row| {
            Ok(OfficialHolidayEntry {
                exchange: row.get(0)?,
                date: row.get(1)?,
                name: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

pub fn list_holiday_sources(
    db: &Connection,
    year: Option<i32>,
) -> AppResult<Vec<HolidaySourceRow>> {
    let mut statement = db
        .prepare(&format!(
            "SELECT {SOURCE_COLUMNS} FROM holiday_source_registry\n             WHERE (?1 IS NULL OR year = ?1) ORDER BY year DESC, exchange, document_index"
        ))
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![year], read_source_row)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// Saves the link of the first document of an exchange and year. Later documents, such as
/// the amendment of BSE for 2026, stay as they are.
pub fn upsert_holiday_source_url_to_connection(
    connection: &Connection,
    exchange: &str,
    year: i32,
    url: &str,
    fragments: Vec<String>,
    operator_note: Option<&str>,
) -> AppResult<HolidaySourceRow> {
    if !(1990..=2100).contains(&year) {
        return Err("Holiday source year is out of range.".into());
    }
    let parser = parser_for_exchange(exchange)?;
    let url = url.trim();
    validate_holiday_source_url(url)?;
    if fragments.iter().any(|fragment| fragment.trim().is_empty()) {
        return Err("Holiday source fragments must not be empty.".into());
    }
    let fragments_json = serde_json::to_string(&fragments).map_err(|e| e.to_string())?;
    // The conflict target has to name the whole primary key of the table, or SQLite refuses
    // the statement.
    connection
        .execute(
            "INSERT INTO holiday_source_registry
               (exchange,year,document_index,url,parser,required_fragments,operator_note,updated_at)
             VALUES (?1,?2,0,?3,?4,?5,?6,datetime('now'))
             ON CONFLICT(exchange,year,document_index) DO UPDATE SET
               url = excluded.url,
               parser = excluded.parser,
               required_fragments = excluded.required_fragments,
               operator_note = excluded.operator_note,
               updated_at = datetime('now')",
            params![exchange, year, url, parser, fragments_json, operator_note],
        )
        .map_err(|e| e.to_string())?;
    connection
        .query_row(
            &format!(
                "SELECT {SOURCE_COLUMNS} FROM holiday_source_registry\n             WHERE exchange=?1 AND year=?2 ORDER BY document_index LIMIT 1"
            ),
            params![exchange, year],
            read_source_row,
        )
        .map_err(|e| e.to_string())
}

/// Every registered document for one exchange/year, in fetch order.
fn registry_documents(
    connection: &Connection,
    exchange: &str,
    year: i32,
) -> AppResult<Vec<HolidaySourceRow>> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT {SOURCE_COLUMNS} FROM holiday_source_registry\n             WHERE exchange=?1 AND year=?2 ORDER BY document_index"
        ))
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![exchange, year], read_source_row)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

/// Fetch, authenticate and parse every registered document for one exchange/year.
fn fetch_exchange_from_registry(
    client: &Client,
    connection: &Connection,
    exchange: &str,
    year: i32,
) -> AppResult<(Vec<OfficialHolidayRow>, Vec<String>, String)> {
    let documents = registry_documents(connection, exchange, year)?;
    if documents.is_empty() {
        return Err(format!(
            "No official holiday source is registered for {exchange} {year}."
        ));
    }
    let mut rows = Vec::new();
    let mut urls = Vec::new();
    let mut concat = Vec::new();
    for document in &documents {
        validate_holiday_source_url(&document.url)?;
        let bytes = fetch_official(client, &document.url)?;
        rows.extend(parse_registered_document(&bytes, document, year)?);
        urls.push(document.url.clone());
        concat.extend_from_slice(&bytes);
    }
    let rows = validate_rows(rows, year)?;
    Ok((rows, urls, hex_sha(&concat)))
}
fn fetch_official(client: &Client, url: &str) -> AppResult<Vec<u8>> {
    // Callers pass a registry URL. Validate scheme/host here as well so an edited
    // URL can never turn into an open fetch, and never follow a redirect.
    validate_holiday_source_url(url)?;
    let response = client
        .get(url)
        .header(ACCEPT, "application/json,text/html;q=0.9,*/*;q=0.8")
        .header(ACCEPT_LANGUAGE, "en-US,en;q=0.9")
        .send()
        .map_err(|e| format!("Official source unavailable: {e}"))?;
    if !response.status().is_success() {
        return Err(format!(
            "Official source returned HTTP {}",
            response.status()
        ));
    }
    if response.url().as_str() != url {
        return Err("Official source redirected; refusing unverified response.".into());
    }
    let mut bytes = Vec::new();
    response
        .take((MAX_SOURCE_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Official source read failed: {e}"))?;
    if bytes.is_empty() || bytes.len() > MAX_SOURCE_BYTES {
        return Err("Official source body empty or over size limit.".into());
    }
    Ok(bytes)
}

#[allow(dead_code)] // strict 2026 reference path, kept for regression comparison
fn fetch_nse(
    client: &Client,
    year: i32,
) -> AppResult<(Vec<OfficialHolidayRow>, Vec<String>, String)> {
    let body = fetch_official(client, NSE_URL)?;
    let rows = parse_nse_cash_market(&body, year)?;
    Ok((rows, vec![NSE_URL.into()], hex_sha(&body)))
}
#[allow(dead_code)] // strict 2026 reference path, kept for regression comparison
fn fetch_bse(
    client: &Client,
    year: i32,
) -> AppResult<(Vec<OfficialHolidayRow>, Vec<String>, String)> {
    if year != 2026 {
        return Err(
            "BSE official equity calendar for this year is not yet supported. No changes applied."
                .into(),
        );
    }
    let base = fetch_official(client, BSE_2026_BASE)?;
    let amendment = fetch_official(client, BSE_2026_AMEND)?;
    let mut rows = parse_bse_base(&base, year)?;
    rows.push(validate_bse_2026_amendment(&amendment)?);
    let rows = validate_rows(rows, year)?;
    let mut concat = base;
    concat.extend_from_slice(&amendment);
    Ok((
        rows,
        vec![BSE_2026_BASE.into(), BSE_2026_AMEND.into()],
        hex_sha(&concat),
    ))
}
fn legacy_hash(connection: &Connection) -> AppResult<String> {
    let mut stmt = connection
        .prepare("SELECT date, name, source FROM market_holidays ORDER BY date")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(format!(
                "{}|{}|{}\n",
                row.get::<_, String>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut text = String::new();
    for row in rows {
        text.push_str(&row.map_err(|e| e.to_string())?);
    }
    Ok(hex_sha(text.as_bytes()))
}
fn snapshot_hash(connection: &Connection) -> AppResult<String> {
    let mut stmt = connection.prepare("SELECT exchange,year,source_sha256,accepted_at FROM official_exchange_holiday_snapshots ORDER BY exchange,year")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| {
            Ok(format!(
                "{}|{}|{}|{}\n",
                row.get::<_, String>(0)?,
                row.get::<_, i32>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, String>(3)?
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut text = String::new();
    for row in rows {
        text.push_str(&row.map_err(|e| e.to_string())?);
    }
    Ok(hex_sha(text.as_bytes()))
}
fn local_comparison(
    connection: &Connection,
    year: i32,
    exchange: &str,
    official: &[OfficialHolidayRow],
) -> AppResult<(Vec<String>, Vec<String>, Vec<String>)> {
    let exists: bool = connection.query_row("SELECT EXISTS(SELECT 1 FROM official_exchange_holiday_snapshots WHERE exchange=?1 AND year=?2)",params![exchange,year], |r| r.get(0)).map_err(|e| e.to_string())?;
    let sql = if exists {
        "SELECT date, name FROM official_exchange_holidays WHERE exchange=?1 AND year=?2 ORDER BY date"
    } else {
        "SELECT date, name FROM market_holidays WHERE date >= (?2 || '-01-01') AND date <= (?2 || '-12-31') ORDER BY date"
    };
    let mut stmt = connection.prepare(sql).map_err(|e| e.to_string())?;
    let local: BTreeMap<String, String> = stmt
        .query_map(params![exchange, year], |r| Ok((r.get(0)?, r.get(1)?)))
        .map_err(|e| e.to_string())?
        .collect::<Result<BTreeMap<_, _>, _>>()
        .map_err(|e| e.to_string())?;
    let wanted: BTreeMap<_, _> = official
        .iter()
        .map(|r| (r.date.clone(), r.name.clone()))
        .collect();
    let new_dates = wanted
        .keys()
        .filter(|d| !local.contains_key(*d))
        .cloned()
        .collect();
    let legacy_only = local
        .keys()
        .filter(|d| !wanted.contains_key(*d))
        .cloned()
        .collect();
    let changed = wanted
        .iter()
        .filter(|(d, n)| local.get(*d).is_some_and(|current| current != *n))
        .map(|(d, _)| d.clone())
        .collect();
    Ok((new_dates, legacy_only, changed))
}

/// Whether the sync offers this year at all. The registry then says which sources it has.
pub fn check_sync_year(year: i32) -> AppResult<()> {
    if !(1990..=2100).contains(&year) {
        return Err("Choose a supported official holiday calendar year.".into());
    }
    Ok(())
}

/// Fetches the official calendars of a year and compares them with the saved ones. Nothing
/// is written; `accept_official_holidays` takes the token of this preview.
pub fn preview_official_holidays(
    db: &Connection,
    folder: &Path,
    year: i32,
) -> AppResult<OfficialHolidaySyncPreview> {
    let legacy = legacy_hash(db)?;
    let originals = snapshot_hash(db)?;
    let client = source_client()?;
    let mut exchanges = Vec::new();
    for exchange in ["NSE", "BSE"] {
        // HOL-06: the year is served only when the registry holds a document
        // for it, so a new year is added as data rather than by editing code.
        let source = fetch_exchange_from_registry(&client, db, exchange, year);
        let preview = match source {
            Ok((holidays, urls, sha)) => {
                let (new_dates, legacy_only_dates, changed_names) =
                    local_comparison(db, year, exchange, &holidays)?;
                OfficialHolidayExchangePreview { exchange: exchange.into(), verified:true,
                        message:"Official source validated; review additions, differences and referenced notices before acceptance.".into(),
                        source_urls:urls, source_sha256:Some(sha),holidays,new_dates,legacy_only_dates,changed_names }
            }
            Err(error) => OfficialHolidayExchangePreview {
                exchange: exchange.into(),
                verified: false,
                message: error,
                source_urls: if exchange == "NSE" {
                    vec![NSE_URL.into()]
                } else {
                    vec![BSE_2026_BASE.into(), BSE_2026_AMEND.into()]
                },
                source_sha256: None,
                holidays: Vec::new(),
                new_dates: Vec::new(),
                legacy_only_dates: Vec::new(),
                changed_names: Vec::new(),
            },
        };
        exchanges.push(preview);
    }
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_nanos();
    let digest = format!(
        "{}|{}|{}|{:?}|{}",
        now,
        std::process::id(),
        legacy,
        folder,
        originals
    );
    let token = hex_sha(digest.as_bytes());
    let data = OfficialHolidaySyncPreview {
        token,
        year,
        exchanges,
    };
    *preview_slot()
        .lock()
        .map_err(|_| "Holiday preview lock unavailable".to_string())? = Some(PendingPreview {
        created: Instant::now(),
        db_folder: folder.to_path_buf(),
        legacy_hash: legacy,
        original_snapshot_hash: originals,
        data: data.clone(),
    });
    Ok(data)
}
// HOL03-R1.2: Parent must exist before child writes while SQLite foreign keys
// are enabled. All three operations remain inside the caller's transaction.
fn write_verified_exchange_snapshot(
    tx: &rusqlite::Transaction<'_>,
    preview: &OfficialHolidayExchangePreview,
    year: i32,
) -> AppResult<usize> {
    if !preview.verified || preview.source_sha256.is_none() {
        return Err("Cannot store an unverified official calendar.".into());
    }
    let urls = serde_json::to_string(&preview.source_urls).map_err(|e| e.to_string())?;
    tx.execute(
        "INSERT INTO official_exchange_holiday_snapshots(exchange,year,source_urls,source_sha256,accepted_at,record_count) VALUES (?1,?2,?3,?4,datetime('now'),?5) ON CONFLICT(exchange,year) DO UPDATE SET source_urls=excluded.source_urls,source_sha256=excluded.source_sha256,accepted_at=excluded.accepted_at,record_count=excluded.record_count",
        params![preview.exchange, year, urls, preview.source_sha256, preview.holidays.len() as i64],
    ).map_err(|e| e.to_string())?;
    tx.execute(
        "DELETE FROM official_exchange_holidays WHERE exchange=?1 AND year=?2",
        params![preview.exchange, year],
    )
    .map_err(|e| e.to_string())?;
    for row in &preview.holidays {
        tx.execute(
            "INSERT INTO official_exchange_holidays(exchange,year,date,name) VALUES (?1,?2,?3,?4)",
            params![preview.exchange, year, row.date, row.name],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(preview.holidays.len())
}

/// Saves the calendars of a preview. The app says which database is active, before the first
/// write and again before the commit, and opens it for writing.
pub fn accept_official_holidays<P: AsRef<Path> + PartialEq>(
    token: String,
    exchanges: Vec<String>,
    active_folder: impl Fn() -> AppResult<P>,
    open: impl FnOnce(&P) -> AppResult<Connection>,
) -> AppResult<OfficialHolidaySyncResult> {
    if exchanges.is_empty() || exchanges.len() > 2 {
        return Err("Select one or both verified exchanges.".into());
    }
    let selected: HashSet<&str> = exchanges.iter().map(String::as_str).collect();
    if selected.len() != exchanges.len() || !selected.iter().all(|x| matches!(*x, "NSE" | "BSE")) {
        return Err("Invalid exchange selection.".into());
    }
    let mut slot = preview_slot()
        .lock()
        .map_err(|_| "Holiday preview lock unavailable".to_string())?;
    let pending = slot
        .as_ref()
        .ok_or_else(|| "Preview expired; fetch official calendars again.".to_string())?;
    if pending.data.token != token || pending.created.elapsed() > PREVIEW_TTL {
        return Err("Official preview token expired or mismatched.".into());
    }
    let active = active_folder()?;
    if active.as_ref() != pending.db_folder.as_path() {
        return Err("Active database changed; preview invalidated.".into());
    }
    let mut db = open(&active)?;
    if legacy_hash(&db)? != pending.legacy_hash
        || snapshot_hash(&db)? != pending.original_snapshot_hash
    {
        return Err("Holiday records changed since preview; refresh before accepting.".into());
    }
    for exchange in &selected {
        if !pending
            .data
            .exchanges
            .iter()
            .any(|p| p.exchange == *exchange && p.verified && p.source_sha256.is_some())
        {
            return Err(format!(
                "{exchange} did not return a verified official calendar."
            ));
        }
    }
    let tx = db.transaction().map_err(|e| e.to_string())?;
    let mut records = 0;
    for exchange in &exchanges {
        let preview = pending
            .data
            .exchanges
            .iter()
            .find(|p| &p.exchange == exchange)
            .ok_or_else(|| "Exchange missing from approved preview.".to_string())?;
        records += write_verified_exchange_snapshot(&tx, preview, pending.data.year)?;
    }
    // If the active database changes during the transaction, drop the
    // uncommitted transaction rather than publish to the previous profile.
    if active_folder()? != active {
        return Err(
            "Active database changed during holiday acceptance; transaction rolled back.".into(),
        );
    }
    tx.commit().map_err(|e| e.to_string())?;
    let year = pending.data.year;
    *slot = None; // one-shot approval; no replay
    Ok(OfficialHolidaySyncResult {
        year,
        accepted: exchanges,
        records,
    })
}

/// A CSV file of official holidays that was read and checked.
pub struct CheckedHolidayCsv {
    rows: Vec<ImportedHoliday>,
    sha256: String,
}

impl CheckedHolidayCsv {
    /// For the preview, which refuses a file that is too large for a calendar.
    pub fn read(csv_text: &str) -> AppResult<Self> {
        if csv_text.len() > 2 * 1024 * 1024 {
            return Err("Official holiday CSV is too large.".into());
        }
        Ok(Self {
            rows: parse_official_holiday_csv(csv_text)?,
            sha256: hex_sha(csv_text.as_bytes()),
        })
    }

    /// For the import: the text has to be the one of the preview.
    pub fn read_previewed(csv_text: &str, sha256: &str) -> AppResult<Self> {
        let csv_sha = hex_sha(csv_text.as_bytes());
        if csv_sha != sha256.to_uppercase() {
            return Err("Official holiday CSV changed since it was previewed.".into());
        }
        Ok(Self {
            rows: parse_official_holiday_csv(csv_text)?,
            sha256: csv_sha,
        })
    }

    pub fn preview(self, db: &Connection) -> AppResult<OfficialHolidayCsvPreview> {
        let mut groups: Vec<OfficialHolidayCsvGroup> = Vec::new();
        for ((exchange, year), count) in
            self.rows
                .iter()
                .fold(BTreeMap::<(String, i32), usize>::new(), |mut acc, row| {
                    *acc.entry((row.exchange.clone(), row.year)).or_insert(0) += 1;
                    acc
                })
        {
            let existing: i64 = db
                .query_row(
                    "SELECT COUNT(*) FROM official_exchange_holidays WHERE exchange=?1 AND year=?2",
                    params![exchange, year],
                    |row| row.get(0),
                )
                .map_err(|e| e.to_string())?;
            groups.push(OfficialHolidayCsvGroup {
                exchange,
                year,
                rows: count,
                replaces_existing: existing as usize,
            });
        }
        Ok(OfficialHolidayCsvPreview {
            sha256: self.sha256,
            total_rows: self.rows.len(),
            groups,
        })
    }

    pub fn import(self, db: &mut Connection) -> AppResult<OfficialHolidayCsvImportResult> {
        let accepted_at = chrono::Utc::now().format("%Y-%m-%d %H:%M:%S").to_string();
        let tx = db.transaction().map_err(|e| e.to_string())?;
        let mut touched = BTreeMap::<(String, i32), Vec<&ImportedHoliday>>::new();
        for row in &self.rows {
            touched
                .entry((row.exchange.clone(), row.year))
                .or_default()
                .push(row);
        }
        let mut years = Vec::new();
        for ((exchange, year), group) in &touched {
            tx.execute(
                "DELETE FROM official_exchange_holidays WHERE exchange=?1 AND year=?2",
                params![exchange, year],
            )
            .map_err(|e| e.to_string())?;
            let urls = group
                .iter()
                .find_map(|row| row.source_urls.clone())
                .unwrap_or_else(|| format!("csv:sha256:{}", self.sha256));
            let source_sha = group
                .iter()
                .find_map(|row| row.source_sha256.clone())
                .unwrap_or_else(|| self.sha256.clone());
            tx.execute(
                "INSERT OR REPLACE INTO official_exchange_holiday_snapshots
               (exchange,year,source_urls,source_sha256,accepted_at,record_count)
             VALUES (?1,?2,?3,?4,?5,?6)",
                params![
                    exchange,
                    year,
                    urls,
                    source_sha,
                    accepted_at,
                    group.len() as i64
                ],
            )
            .map_err(|e| e.to_string())?;
            for row in group {
                tx.execute(
                    "INSERT INTO official_exchange_holidays (exchange,year,date,name)
                 VALUES (?1,?2,?3,?4)",
                    params![row.exchange, row.year, row.date, row.name],
                )
                .map_err(|e| e.to_string())?;
            }
            years.push(*year);
        }
        tx.commit().map_err(|e| e.to_string())?;
        years.sort_unstable();
        years.dedup();
        Ok(OfficialHolidayCsvImportResult {
            rows: self.rows.len(),
            groups: touched.len(),
            years,
        })
    }
}

pub fn holiday_calendar_view(db: &Connection, year: i32) -> AppResult<HolidayCalendarView> {
    let mut entry_stmt = db
        .prepare(
            "SELECT exchange,date,name FROM official_exchange_holidays
             WHERE year=?1 ORDER BY exchange,date",
        )
        .map_err(|e| e.to_string())?;
    let official_entries = entry_stmt
        .query_map(params![year], |row| {
            Ok(OfficialHolidayEntry {
                exchange: row.get(0)?,
                date: row.get(1)?,
                name: row.get(2)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let sources = registry_documents_for_year(db, year)?;

    let mut snap_stmt = db
        .prepare(
            "SELECT exchange,year,accepted_at,record_count,source_urls,source_sha256
             FROM official_exchange_holiday_snapshots WHERE year=?1 ORDER BY exchange",
        )
        .map_err(|e| e.to_string())?;
    let snapshots = snap_stmt
        .query_map(params![year], |row| {
            let urls: String = row.get(4)?;
            Ok(OfficialHolidayAcceptedSnapshot {
                exchange: row.get(0)?,
                year: row.get(1)?,
                accepted_at: row.get(2)?,
                record_count: row.get(3)?,
                source_urls: serde_json::from_str(&urls).unwrap_or_default(),
                source_sha256: row.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    let mut years_stmt = db
        .prepare("SELECT DISTINCT year FROM official_exchange_holiday_snapshots ORDER BY year DESC")
        .map_err(|e| e.to_string())?;
    let available_years = years_stmt
        .query_map([], |row| row.get::<_, i32>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;

    Ok(HolidayCalendarView {
        year,
        available_years,
        official_entries,
        sources,
        snapshots,
    })
}

fn registry_documents_for_year(
    connection: &Connection,
    year: i32,
) -> AppResult<Vec<HolidaySourceRow>> {
    let mut statement = connection
        .prepare(&format!(
            "SELECT {SOURCE_COLUMNS} FROM holiday_source_registry
             WHERE year=?1 ORDER BY exchange, document_index"
        ))
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![year], read_source_row)
        .map_err(|e| e.to_string())?;
    rows.collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())
}

#[cfg(test)]
#[path = "holiday_store_tests.rs"]
mod tests;
