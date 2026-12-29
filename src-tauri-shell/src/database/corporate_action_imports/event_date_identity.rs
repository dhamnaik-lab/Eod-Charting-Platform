//! CA-02A read-only evidence collection for event-date identity.
//!
//! Queries saved evidence only. No fetch, write, migration, approval, identity
//! change, price read or adjusted work happens here. The India plugin owns the
//! rules; this module only maps stored rows to its input.
//!
//! Proof-grade evidence in this slice:
//! - an official NSE/BSE notice row captured on or before its own ex-date, and
//! - the retained official NSE symbol-change source (hash-checked bytes).
//!
//! Everything else (current instruments, local identity or ISIN history, and
//! notices captured after the event) only nominates candidates.
use super::*;
use chrono::{DateTime, NaiveDateTime};
use eod_plugin_india_ca::event_date_identity::{
    determine, settlement_series_for, sha256_hex, Authority, Claim, Determination, Dimension,
    Input, Observation, Provenance, Transition,
};
use std::collections::BTreeSet;

const MAX_SOURCE_BYTES: usize = 2_000_000;
const MAX_CHAIN_MEMBERS: usize = 64;

/// The only import fields identity verification reads.
pub(super) struct Subject<'a> {
    pub id: i64,
    pub exchange: &'a str,
    pub symbol: Option<&'a str>,
    pub isin: Option<&'a str>,
    pub bse_scrip_code: Option<&'a str>,
    pub ex_date: Option<&'a str>,
}

impl<'a> Subject<'a> {
    pub(super) fn of(row: &'a CorporateActionImportRow) -> Self {
        Self {
            id: row.id,
            exchange: &row.exchange,
            symbol: row.symbol.as_deref(),
            isin: row.isin.as_deref(),
            bse_scrip_code: row.bse_scrip_code.as_deref(),
            ex_date: row.ex_date.as_deref(),
        }
    }
}

/// Retained official NSE symbol-change source, accepted only when its URL,
/// size, digest and parsing all hold.
pub(super) struct ChainSource {
    id: i64,
    url: String,
    digest: String,
    captured: String,
    rows: Vec<(String, String, String, u64)>,
}

fn columns(c: &Connection, table: &str) -> AppResult<HashSet<String>> {
    // Older databases may lack a table or column. Absence means no evidence.
    let mut statement = c
        .prepare("SELECT name FROM pragma_table_info(?)")
        .map_err(|e| e.to_string())?;
    let names = statement
        .query_map([table], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<Result<_, _>>()
        .map_err(|e| e.to_string())?;
    Ok(names)
}

fn has(columns: &HashSet<String>, names: &[&str]) -> bool {
    names.iter().all(|name| columns.contains(*name))
}

fn day(value: &str) -> Option<String> {
    let text = value.trim().get(..10)?;
    NaiveDate::parse_from_str(text, "%Y-%m-%d")
        .ok()
        .map(|_| text.to_string())
}

/// Day in India on which saved evidence was captured. Capture times are stored
/// in UTC, five and a half hours behind the market days they are compared with.
/// A plain day is kept; a time whose zone is unknown gives no day.
fn capture_day(value: &str) -> Option<String> {
    let text = value.trim();
    if text.len() == 10 {
        return day(text);
    }
    let utc = DateTime::parse_from_rfc3339(text)
        .map(|time| time.naive_utc())
        .or_else(|_| NaiveDateTime::parse_from_str(text, "%Y-%m-%d %H:%M:%S%.f"))
        .ok()?;
    let india = utc.checked_add_signed(ChronoDuration::minutes(330))?;
    Some(india.format("%Y-%m-%d").to_string())
}

fn upper(value: Option<&str>) -> Option<String> {
    value
        .map(|text| text.trim().to_ascii_uppercase())
        .filter(|text| !text.is_empty())
}

pub(super) fn load_chain_source(c: &Connection) -> AppResult<Option<ChainSource>> {
    if !has(
        &columns(c, "corporate_action_symbol_chain_sources")?,
        &["id", "source_url", "source_hash", "raw_csv", "captured_at"],
    ) {
        return Ok(None);
    }
    let stored = c
        .query_row(
            "SELECT id,source_url,source_hash,raw_csv,captured_at
             FROM corporate_action_symbol_chain_sources ORDER BY id DESC LIMIT 1",
            [],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, Vec<u8>>(3)?,
                    r.get::<_, String>(4)?,
                ))
            },
        )
        .optional()
        .map_err(|e| e.to_string())?;
    let Some((id, url, digest, bytes, captured)) = stored else {
        return Ok(None);
    };
    let official = super::super::official_source_urls::validate_nse_official_source_url(&url)
        .is_ok()
        && reqwest::Url::parse(&url)
            .is_ok_and(|u| u.scheme() == "https" && u.path().ends_with("/symbolchange.csv"));
    if !official || bytes.len() > MAX_SOURCE_BYTES || sha256_hex(&bytes) != digest {
        return Ok(None);
    }
    let Some(captured) = capture_day(&captured) else {
        return Ok(None);
    };
    let Ok(rows) = super::super::nse_identity_imports::parse_ca_symbol_change_source(&bytes) else {
        return Ok(None);
    };
    Ok(Some(ChainSource {
        id,
        url,
        digest,
        captured,
        rows,
    }))
}

fn official_notices(c: &Connection, s: &Subject<'_>) -> AppResult<Vec<Observation>> {
    let (Some(ex_date), true) = (
        s.ex_date.and_then(day),
        has(
            &columns(c, "corporate_action_import_evidence")?,
            &[
                "id",
                "import_id",
                "source_code",
                "source_locator",
                "captured_at",
                "symbol_seen",
                "isin_seen",
                "event_date_seen",
                "raw_reference",
                "note",
            ],
        ),
    ) else {
        return Ok(Vec::new());
    };
    let mut statement = c
        .prepare_cached(
            "SELECT id,source_code,source_locator,captured_at,symbol_seen,isin_seen,
                    event_date_seen,raw_reference,note
             FROM corporate_action_import_evidence WHERE import_id=? ORDER BY id",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map([s.id], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<String>>(5)?,
                r.get::<_, Option<String>>(6)?,
                r.get::<_, Option<String>>(7)?,
                r.get::<_, Option<String>>(8)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let mut notices = Vec::new();
    for (id, source, locator, captured, symbol, isin, seen_date, raw, note) in rows {
        let (Some(locator), Some(raw), Some(symbol), Some(captured)) = (
            locator,
            raw,
            upper(symbol.as_deref()),
            capture_day(&captured),
        ) else {
            continue;
        };
        let trusted = match (s.exchange, source.as_str()) {
            ("NSE", "NSE_API") => {
                super::super::official_source_urls::validate_nse_official_source_url(&locator)
            }
            ("BSE", "BSE_API") => {
                super::super::official_source_urls::validate_bse_official_source_url(&locator)
            }
            _ => continue,
        };
        // A later backfill or a row whose saved payload disagrees with its own
        // columns is not an official statement about this event.
        let Ok(payload) = serde_json::from_str::<Value>(&raw) else {
            continue;
        };
        let field = |key: &str| upper(payload.get(key).and_then(Value::as_str));
        if trusted.is_err()
            || note.is_some_and(|n| n.to_lowercase().contains("backfill"))
            || seen_date.as_deref() != Some(ex_date.as_str())
            || payload.get("exDate").and_then(Value::as_str) != Some(ex_date.as_str())
            || field("symbol").as_deref() != Some(symbol.as_str())
            || field("isin") != upper(isin.as_deref())
        {
            continue;
        }
        // Only a notice already published by its ex-date identifies the
        // security as of that date. A later capture shows current identity.
        let prospective = captured <= ex_date;
        let next_day = NaiveDate::parse_from_str(&ex_date, "%Y-%m-%d")
            .ok()
            .and_then(|d| d.succ_opt())
            .map(|d| d.format("%Y-%m-%d").to_string());
        notices.push(Observation {
            evidence_id: format!("corporate_action_import_evidence:{id}"),
            authority: Authority::OfficialExchange,
            exchange: s.exchange.to_string(),
            official_code: (s.exchange == "BSE")
                .then(|| field("bseScripCode"))
                .flatten(),
            settlement_series: Some(settlement_series_for(s.exchange, &symbol, None).to_string()),
            symbol: Some(symbol),
            isin: upper(isin.as_deref()),
            security_class: None,
            valid_from: prospective.then(|| ex_date.clone()),
            valid_to: prospective.then_some(next_day).flatten(),
            provenance: Some(Provenance {
                source,
                source_id: locator,
                reference: format!("corporate_action_import_evidence:{id}:raw_reference"),
                sha256: sha256_hex(raw.as_bytes()),
                evidence_date: captured,
                row_locator: format!("id:{id}"),
            }),
        });
    }
    Ok(notices)
}

fn local_instruments(c: &Connection, s: &Subject<'_>) -> AppResult<Vec<Observation>> {
    let available = columns(c, "instruments")?;
    if !has(&available, &["symbol", "exchange", "isin"]) {
        return Ok(Vec::new());
    }
    let code = if available.contains("bse_security_code") {
        "bse_security_code"
    } else {
        "NULL"
    };
    let series = if available.contains("series") {
        "series"
    } else {
        "NULL"
    };
    let sql = format!(
        "SELECT symbol,isin,{code},{series} FROM instruments
         WHERE exchange=?1 AND (symbol=?2 OR (?3 IS NOT NULL AND isin=?3)
               OR (?4 IS NOT NULL AND ({code}=?4 OR symbol=?4)))
         ORDER BY symbol"
    );
    let mut statement = c.prepare_cached(&sql).map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(
            params![
                s.exchange,
                upper(s.symbol),
                upper(s.isin),
                upper(s.bse_scrip_code)
            ],
            |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, Option<String>>(3)?,
                ))
            },
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|(symbol, isin, code, series)| Observation {
            evidence_id: format!("instruments:{}:{symbol}", s.exchange),
            authority: Authority::LocalRecord,
            exchange: s.exchange.to_string(),
            official_code: code,
            settlement_series: Some(
                settlement_series_for(s.exchange, &symbol, series.as_deref()).to_string(),
            ),
            symbol: Some(symbol),
            isin,
            security_class: None,
            valid_from: None,
            valid_to: None,
            provenance: None,
        })
        .collect())
}

fn local_isin_history(c: &Connection, s: &Subject<'_>) -> AppResult<Vec<Observation>> {
    let (Some(symbol), true) = (
        upper(s.symbol),
        has(
            &columns(c, "instrument_isin_history")?,
            &["id", "exchange", "symbol", "isin", "effective_date"],
        ),
    ) else {
        return Ok(Vec::new());
    };
    let mut statement = c
        .prepare_cached(
            "SELECT id,isin,effective_date FROM instrument_isin_history
             WHERE exchange=? AND symbol=? ORDER BY id",
        )
        .map_err(|e| e.to_string())?;
    let rows = statement
        .query_map(params![s.exchange, symbol], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Option<String>>(2)?,
            ))
        })
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(rows
        .into_iter()
        .map(|(id, isin, effective)| Observation {
            evidence_id: format!("instrument_isin_history:{id}"),
            authority: Authority::LocalRecord,
            exchange: s.exchange.to_string(),
            official_code: None,
            settlement_series: Some(settlement_series_for(s.exchange, &symbol, None).to_string()),
            symbol: Some(symbol.clone()),
            isin: Some(isin),
            security_class: None,
            valid_from: effective.as_deref().and_then(day),
            valid_to: None,
            provenance: None,
        })
        .collect())
}

/// Symbol links around the notice symbol: proven ones from the retained
/// official source, unproven ones from local identity history.
fn symbol_links(
    c: &Connection,
    s: &Subject<'_>,
    chain: Option<&ChainSource>,
) -> AppResult<Vec<Transition>> {
    let Some(start) = upper(s.symbol) else {
        return Ok(Vec::new());
    };
    let mut local: Vec<(i64, String, String, String)> = Vec::new();
    if has(
        &columns(c, "instrument_identity_history")?,
        &[
            "id",
            "exchange",
            "old_symbol",
            "new_symbol",
            "effective_date",
        ],
    ) {
        let mut statement = c
            .prepare_cached(
                "SELECT id,old_symbol,new_symbol,effective_date FROM instrument_identity_history
                 WHERE exchange=?1 AND old_symbol IS NOT NULL AND new_symbol IS NOT NULL
                   AND old_symbol<>new_symbol AND (old_symbol=?2 OR new_symbol=?2)
                 ORDER BY id",
            )
            .map_err(|e| e.to_string())?;
        // Walk outward one symbol at a time; the plugin rejects any branch.
        let mut names = BTreeSet::from([start.clone()]);
        let mut pending = vec![start.clone()];
        let mut seen = BTreeSet::new();
        while let Some(name) = pending.pop() {
            let rows = statement
                .query_map(params![s.exchange, name], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                    ))
                })
                .map_err(|e| e.to_string())?
                .collect::<Result<Vec<_>, _>>()
                .map_err(|e| e.to_string())?;
            for row in rows {
                for member in [&row.1, &row.2] {
                    let member = member.trim().to_ascii_uppercase();
                    if names.len() < MAX_CHAIN_MEMBERS && names.insert(member.clone()) {
                        pending.push(member);
                    }
                }
                if seen.insert(row.0) {
                    local.push(row);
                }
            }
        }
    }
    let mut links: Vec<_> = local
        .into_iter()
        .map(|(id, old, new, date)| Transition {
            evidence_id: format!("instrument_identity_history:{id}"),
            authority: Authority::LocalRecord,
            exchange: s.exchange.to_string(),
            dimension: Dimension::Symbol,
            old_value: old,
            new_value: new,
            effective_date: date,
            provenance: None,
        })
        .collect();
    if let (Some(source), "NSE") = (chain, s.exchange) {
        let mut names = BTreeSet::from([start]);
        loop {
            let before = names.len();
            for (old, new, _, _) in &source.rows {
                if names.len() < MAX_CHAIN_MEMBERS && (names.contains(old) || names.contains(new)) {
                    names.insert(old.clone());
                    names.insert(new.clone());
                }
            }
            if names.len() == before {
                break;
            }
        }
        for (old, new, date, line) in &source.rows {
            if names.contains(old) || names.contains(new) {
                links.push(Transition {
                    evidence_id: format!(
                        "corporate_action_symbol_chain_sources:{}:line:{line}",
                        source.id
                    ),
                    authority: Authority::OfficialExchange,
                    exchange: "NSE".to_string(),
                    dimension: Dimension::Symbol,
                    old_value: old.clone(),
                    new_value: new.clone(),
                    effective_date: date.clone(),
                    provenance: Some(Provenance {
                        source: "NSE_SYMBOL_CHANGE".to_string(),
                        source_id: source.url.clone(),
                        reference: format!(
                            "corporate_action_symbol_chain_sources:{}:raw_csv",
                            source.id
                        ),
                        sha256: source.digest.clone(),
                        evidence_date: source.captured.clone(),
                        row_locator: format!("line:{line}"),
                    }),
                });
            }
        }
    }
    Ok(links)
}

/// Every saved symbol change around this symbol on or after the ex-date, from
/// the retained official source and from local history alike.
pub(super) fn symbol_changes_from_ex_date(
    c: &Connection,
    s: &Subject<'_>,
    chain: Option<&ChainSource>,
) -> AppResult<Vec<String>> {
    let Some(ex_date) = s.ex_date.and_then(day) else {
        return Ok(Vec::new());
    };
    let changes: BTreeSet<(String, String)> = symbol_links(c, s, chain)?
        .into_iter()
        .filter(|link| link.effective_date.as_str() >= ex_date.as_str())
        .map(|link| {
            let names = format!("{} to {}", link.old_value.trim(), link.new_value.trim());
            (link.effective_date, names)
        })
        .collect();
    Ok(changes
        .into_iter()
        .map(|(date, names)| format!("{names} on {date}"))
        .collect())
}

/// Where the retained BSE master captures are kept. It lies beside the
/// application data, so approval cannot derive it from the database folder.
static CAPTURES_FOLDER: std::sync::OnceLock<std::path::PathBuf> = std::sync::OnceLock::new();

/// Remember the captures folder of this process, so that approval judges the
/// identity from the same evidence as the reviewed screen.
pub(super) fn captures_folder(app: &AppHandle) -> Option<&'static Path> {
    if CAPTURES_FOLDER.get().is_none() {
        let folder = tauri::Manager::path(app).app_data_dir().ok()?;
        let _ = CAPTURES_FOLDER.set(folder.join("official-source-captures/bse"));
    }
    remembered_captures_folder()
}

pub(super) fn remembered_captures_folder() -> Option<&'static Path> {
    CAPTURES_FOLDER.get().map(std::path::PathBuf::as_path)
}

/// One retained BSE identity-master capture, accepted only when its manifest
/// digest matches the retained bytes. It states identity on its capture date.
pub(super) struct MasterCapture {
    file: String,
    url: String,
    digest: String,
    captured: String,
    rows: Vec<(String, String, String, u64)>,
}

const MAX_MASTER_BYTES: u64 = 32 * 1024 * 1024;
const MAX_MASTER_CAPTURES: usize = 12;

/// Read retained BSE master captures. A missing folder or an unreadable or
/// altered capture is simply no evidence. Nothing is written or fetched.
pub(super) fn load_master_captures(folder: Option<&Path>) -> Vec<MasterCapture> {
    let Some(entries) = folder.and_then(|path| fs::read_dir(path).ok()) else {
        return Vec::new();
    };
    let mut manifests: Vec<_> = entries
        .filter_map(Result::ok)
        .map(|entry| entry.path())
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.ends_with(".manifest.json"))
        })
        .collect();
    manifests.sort();
    manifests.reverse();
    let mut captures = Vec::new();
    for manifest_path in manifests {
        if captures.len() >= MAX_MASTER_CAPTURES {
            break;
        }
        let Some(capture) = read_master_capture(&manifest_path) else {
            continue;
        };
        captures.push(capture);
    }
    captures
}

fn read_master_capture(manifest_path: &Path) -> Option<MasterCapture> {
    let manifest: Value = serde_json::from_slice(&fs::read(manifest_path).ok()?).ok()?;
    let text = |key: &str| {
        manifest
            .get(key)
            .and_then(Value::as_str)
            .map(str::to_string)
    };
    if text("source").as_deref() != Some("BSE_IDENTITY_MASTER") {
        return None;
    }
    let (url, digest) = (text("url")?, text("sha256")?);
    let captured = capture_day(&text("capturedAt")?)?;
    super::super::official_source_urls::validate_bse_official_source_url(&url).ok()?;
    let name = manifest_path.file_name()?.to_str()?;
    let body_name = format!("{}.csv", name.strip_suffix(".manifest.json")?);
    let body_path = manifest_path.with_file_name(&body_name);
    if fs::metadata(&body_path).ok()?.len() > MAX_MASTER_BYTES {
        return None;
    }
    let bytes = fs::read(&body_path).ok()?;
    if sha256_hex(&bytes) != digest {
        return None;
    }
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .from_reader(bytes.as_slice());
    let headers = reader.headers().ok()?.clone();
    let column = |aliases: &[&str]| {
        headers.iter().position(|h| {
            let key: String = h
                .trim_start_matches('\u{feff}')
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .flat_map(char::to_lowercase)
                .collect();
            aliases.contains(&key.as_str())
        })
    };
    let code_col = column(&["securitycode", "scripcode"])?;
    let symbol_col = column(&["securityid", "scripid"])?;
    let isin_col = column(&["isin", "isinno", "isinnumber"])?;
    let mut rows = Vec::new();
    for record in reader.records() {
        let record = record.ok()?;
        let line = record.position().map(|p| p.line()).unwrap_or(0);
        let field = |index: usize| record.get(index).unwrap_or("").trim().to_ascii_uppercase();
        rows.push((field(code_col), field(symbol_col), field(isin_col), line));
    }
    Some(MasterCapture {
        file: body_name,
        url,
        digest,
        captured,
        rows,
    })
}

/// Master rows that share an identifier with the notice. A code or symbol
/// listed more than once in one capture is left out of that capture. A repeated
/// ISIN is kept, because an ordinary line and its T+0 line share one; the plugin
/// rejects rows that disagree about the owner.
fn master_observations(s: &Subject<'_>, masters: &[MasterCapture]) -> Vec<Observation> {
    if s.exchange != "BSE" {
        return Vec::new();
    }
    let (code, symbol, isin) = (upper(s.bse_scrip_code), upper(s.symbol), upper(s.isin));
    let mut observations = Vec::new();
    for capture in masters {
        let next_day = NaiveDate::parse_from_str(&capture.captured, "%Y-%m-%d")
            .ok()
            .and_then(|d| d.succ_opt())
            .map(|d| d.format("%Y-%m-%d").to_string());
        for (row_code, row_symbol, row_isin, line) in &capture.rows {
            let matches = code.as_deref() == Some(row_code.as_str())
                || symbol.as_deref() == Some(row_symbol.as_str())
                || symbol.as_deref() == Some(row_code.as_str())
                || (isin.is_some() && isin.as_deref() == Some(row_isin.as_str()));
            let complete = row_code.len() == 6
                && row_code.bytes().all(|b| b.is_ascii_digit())
                && !row_symbol.is_empty();
            if !(matches && complete) {
                continue;
            }
            // This reads the whole capture, so it runs only for the few rows
            // that name this notice. Running it for every row made one BSE
            // notice cost the square of the master size.
            let unique = capture
                .rows
                .iter()
                .filter(|other| other.0 == *row_code || other.1 == *row_symbol)
                .count()
                == 1;
            if !unique {
                continue;
            }
            observations.push(Observation {
                evidence_id: format!("bse_identity_master:{}:line:{line}", capture.file),
                authority: Authority::OfficialExchange,
                exchange: "BSE".to_string(),
                official_code: Some(row_code.clone()),
                settlement_series: Some(settlement_series_for("BSE", row_symbol, None).to_string()),
                symbol: Some(row_symbol.clone()),
                isin: Some(row_isin.clone()).filter(|value| !value.is_empty()),
                security_class: None,
                valid_from: Some(capture.captured.clone()),
                valid_to: next_day.clone(),
                provenance: Some(Provenance {
                    source: "BSE_IDENTITY_MASTER".to_string(),
                    source_id: capture.url.clone(),
                    reference: format!("official-source-captures/bse/{}", capture.file),
                    sha256: capture.digest.clone(),
                    evidence_date: capture.captured.clone(),
                    row_locator: format!("line:{line}"),
                }),
            });
        }
    }
    observations
}

pub(super) fn evaluate(
    c: &Connection,
    s: &Subject<'_>,
    chain: Option<&ChainSource>,
) -> AppResult<Determination> {
    Ok(evaluate_with_evidence(c, s, chain, &[])?.0)
}

/// Determination plus the observations it was made from, for CA-02B.
pub(super) fn evaluate_with_evidence(
    c: &Connection,
    s: &Subject<'_>,
    chain: Option<&ChainSource>,
    masters: &[MasterCapture],
) -> AppResult<(Determination, Vec<Observation>)> {
    let mut observations = official_notices(c, s)?;
    observations.extend(master_observations(s, masters));
    observations.extend(local_instruments(c, s)?);
    observations.extend(local_isin_history(c, s)?);
    let evidence = observations.clone();
    let determination = determine(&Input {
        claim: Claim {
            exchange: s.exchange.to_string(),
            symbol: s.symbol.map(str::to_string),
            isin: s.isin.map(str::to_string),
            official_code: (s.exchange == "BSE")
                .then(|| s.bse_scrip_code.map(str::to_string))
                .flatten(),
            security_class: None,
            settlement_series: None,
            effective_date: s.ex_date.map(str::to_string),
        },
        observations,
        transitions: symbol_links(c, s, chain)?,
    });
    Ok((determination, evidence))
}

#[cfg(test)]
mod tests {
    use super::*;
    use eod_plugin_india_ca::event_date_identity::Status;

    // Synthetic fixtures only. They exercise the reader and prove nothing
    // about actual historical ownership.
    const NSE_NOTICE: &str = "https://www.nseindia.com/api/corporates-corporateActions";
    const NSE_RENAMES: &str = "https://nsearchives.nseindia.com/content/equities/symbolchange.csv";

    fn database() -> Connection {
        let c = Connection::open_in_memory().unwrap();
        c.execute_batch(
            "CREATE TABLE instruments (symbol TEXT NOT NULL, exchange TEXT NOT NULL,
               bse_security_code TEXT, isin TEXT, series TEXT, is_active INTEGER DEFAULT 1,
               PRIMARY KEY (symbol, exchange));
             CREATE TABLE instrument_identity_history (id INTEGER PRIMARY KEY, exchange TEXT,
               old_symbol TEXT, new_symbol TEXT, effective_date TEXT, change_type TEXT);
             CREATE TABLE instrument_isin_history (id INTEGER PRIMARY KEY, exchange TEXT,
               symbol TEXT, isin TEXT, effective_date TEXT);
             CREATE TABLE corporate_action_import_evidence (id INTEGER PRIMARY KEY,
               import_id INTEGER, source_code TEXT, source_locator TEXT, captured_at TEXT,
               symbol_seen TEXT, isin_seen TEXT, event_date_seen TEXT, raw_reference TEXT,
               note TEXT);",
        )
        .unwrap();
        c.execute_batch(eod_plugin_india_ca::migration::CA_CHAIN_PROOF_SCHEMA)
            .unwrap();
        c
    }

    fn notice(c: &Connection, import_id: i64, locator: &str, captured: &str, s: &Subject<'_>) {
        let raw = build_import_evidence_raw_reference(
            s.symbol,
            s.isin,
            s.bse_scrip_code,
            Some("FIXTURE LIMITED"),
            "Bonus 1:1",
            s.ex_date,
            None,
        );
        c.execute(
            "INSERT INTO corporate_action_import_evidence
             (import_id,source_code,source_locator,captured_at,symbol_seen,isin_seen,
              event_date_seen,raw_reference,note) VALUES (?,?,?,?,?,?,?,?,'fixture')",
            params![
                import_id,
                format!("{}_API", s.exchange),
                locator,
                captured,
                s.symbol,
                s.isin,
                s.ex_date,
                raw
            ],
        )
        .unwrap();
    }

    fn subject<'a>(exchange: &'a str, symbol: &'a str, isin: &'a str, on: &'a str) -> Subject<'a> {
        Subject {
            id: 1,
            exchange,
            symbol: Some(symbol),
            isin: Some(isin),
            bse_scrip_code: None,
            ex_date: Some(on),
        }
    }

    fn dump(c: &Connection) -> Vec<String> {
        let mut rows = Vec::new();
        for table in [
            "instruments",
            "instrument_identity_history",
            "instrument_isin_history",
            "corporate_action_import_evidence",
            "corporate_action_symbol_chain_sources",
        ] {
            let count: i64 = c
                .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
                .unwrap();
            rows.push(format!("{table}:{count}"));
        }
        rows.push(format!("changes:{}", c.total_changes()));
        rows
    }

    #[test]
    fn ca02a_prospective_official_notice_verifies_and_later_capture_does_not() {
        let c = database();
        let s = subject("NSE", "FIXCO", "INE000A01010", "2026-12-18");
        c.execute(
            "INSERT INTO instruments (symbol,exchange,isin) VALUES ('FIXCO','NSE','INE000A01010')",
            [],
        )
        .unwrap();
        // Current identity alone never establishes the event-date owner.
        let current_only = evaluate(&c, &s, None).unwrap();
        assert_eq!(current_only.status, Status::MissingEvidence);
        assert!(current_only
            .secondary_blockers
            .contains(&"CURRENT_IDENTITY_ONLY".to_string()));

        notice(&c, 2, NSE_NOTICE, "2026-12-30T04:00:00Z", &s);
        notice(&c, 1, NSE_NOTICE, "2026-12-30T04:00:00Z", &s);
        let late = evaluate(&c, &s, None).unwrap();
        assert_eq!(late.status, Status::MissingEvidence);

        notice(
            &c,
            1,
            "https://example.invalid/notice",
            "2026-12-10T04:00:00Z",
            &s,
        );
        assert_eq!(
            evaluate(&c, &s, None).unwrap().status,
            Status::MissingEvidence
        );

        notice(&c, 1, NSE_NOTICE, "2026-12-10T04:00:00Z", &s);
        let before = dump(&c);
        let verified = evaluate(&c, &s, None).unwrap();
        assert_eq!(verified.status, Status::Verified);
        let proof = verified
            .evidence_examined
            .iter()
            .find(|e| e.role == "PROOF")
            .unwrap();
        assert_eq!(proof.source.as_deref(), Some("NSE_API"));
        assert_eq!(proof.sha256.as_ref().unwrap().len(), 64);
        assert_eq!(proof.valid_from.as_deref(), Some("2026-12-18"));
        assert_eq!(proof.valid_to.as_deref(), Some("2026-12-19"));
        // Repeat reads are identical and write nothing.
        assert_eq!(verified, evaluate(&c, &s, None).unwrap());
        assert_eq!(before, dump(&c));
    }

    #[test]
    fn capture_times_are_read_as_days_in_india() {
        for (saved, expected) in [
            ("2026-12-18T18:29:59Z", Some("2026-12-18")),
            ("2026-12-18T18:30:00Z", Some("2026-12-19")),
            ("2026-12-18T18:30:00.123456789+00:00", Some("2026-12-19")),
            ("2026-12-19T00:10:00+05:30", Some("2026-12-19")),
            ("2026-12-18 18:29:59", Some("2026-12-18")),
            ("2026-12-18 18:30:00", Some("2026-12-19")),
            ("2026-12-31T20:00:00Z", Some("2027-01-01")),
            ("2026-12-18", Some("2026-12-18")),
            ("2026-12-18T18:30:00", None),
            ("2026-12-18INVALID", None),
            ("2026-02-30", None),
            ("", None),
        ] {
            assert_eq!(capture_day(saved).as_deref(), expected, "{saved}");
        }
    }

    #[test]
    fn a_notice_captured_after_midnight_in_india_is_after_its_ex_date() {
        let s = subject("NSE", "FIXCO", "INE000A01010", "2026-12-18");
        // 23:59:59 on the ex-date in India, then 00:00 on the next day. Both
        // are 18 December in UTC.
        for (captured, expected) in [
            ("2026-12-18T18:29:59+00:00", Status::Verified),
            ("2026-12-18T18:30:00+00:00", Status::MissingEvidence),
            ("2026-12-18 18:30:00", Status::MissingEvidence),
        ] {
            let c = database();
            notice(&c, 1, NSE_NOTICE, captured, &s);
            assert_eq!(
                evaluate(&c, &s, None).unwrap().status,
                expected,
                "{captured}"
            );
        }
    }

    #[test]
    fn a_master_capture_states_identity_on_its_day_in_india() {
        let folder = tempfile::tempdir().unwrap();
        let body = "Security Code,Security Id,ISIN No\n500001,ONE,INE000A01010\n";
        fs::write(folder.path().join("a.csv"), body).unwrap();
        fs::write(
            folder.path().join("a.manifest.json"),
            serde_json::json!({
                "source": "BSE_IDENTITY_MASTER",
                "url": "https://api.bseindia.com/BseIndiaAPI/api/ListofScripData/w",
                "sha256": sha256_hex(body.as_bytes()),
                "capturedAt": "2026-12-18T20:00:00+00:00",
            })
            .to_string(),
        )
        .unwrap();
        let masters = load_master_captures(Some(folder.path()));
        let mut s = subject("BSE", "ONE", "INE000A01010", "2026-12-19");
        s.bse_scrip_code = Some("500001");
        let seen = master_observations(&s, &masters);
        assert_eq!(seen.len(), 1);
        assert_eq!(seen[0].valid_from.as_deref(), Some("2026-12-19"));
        assert_eq!(seen[0].valid_to.as_deref(), Some("2026-12-20"));
    }

    #[test]
    fn a_rename_chain_cut_at_the_limit_never_looks_complete() {
        let c = database();
        let s = subject("NSE", "S0", "INE000A01010", "2026-12-18");
        notice(&c, 1, NSE_NOTICE, "2026-12-10T04:00:00Z", &s);
        // `count` names in one line of renames, one a month, all long ago.
        let chain = |count: u64| ChainSource {
            id: 1,
            url: NSE_RENAMES.into(),
            digest: "0".repeat(64),
            captured: "2026-12-10".into(),
            rows: (1..count)
                .map(|n| {
                    let date = format!("{}-{:02}-01", 2000 + n / 12, n % 12 + 1);
                    (
                        format!("S{}", count - n),
                        format!("S{}", count - n - 1),
                        date,
                        n,
                    )
                })
                .collect(),
        };
        let whole = evaluate(&c, &s, Some(&chain(MAX_CHAIN_MEMBERS as u64))).unwrap();
        assert_eq!(whole.status, Status::Verified);
        for count in [MAX_CHAIN_MEMBERS as u64 + 1, 200] {
            let cut = evaluate(&c, &s, Some(&chain(count))).unwrap();
            assert_eq!(cut.status, Status::Conflicting);
            assert!(cut
                .secondary_blockers
                .contains(&"TRANSITION_CHAIN_AMBIGUOUS".to_string()));
        }

        // The same long line known only from local history needs proof.
        for (old, new, date, _) in chain(200).rows {
            c.execute(
                "INSERT INTO instrument_identity_history
                 (exchange,old_symbol,new_symbol,effective_date) VALUES ('NSE',?,?,?)",
                params![old, new, date],
            )
            .unwrap();
        }
        assert_eq!(
            evaluate(&c, &s, None).unwrap().status,
            Status::UnverifiedTransition
        );
    }

    #[test]
    fn ca02a_rename_needs_the_retained_official_source() {
        let c = database();
        c.execute_batch(
            "INSERT INTO instruments (symbol,exchange,isin) VALUES ('NEWCO','NSE','INE111B01012');
             INSERT INTO instrument_identity_history (exchange,old_symbol,new_symbol,effective_date,change_type)
             VALUES ('NSE','OLDCO','NEWCO','2022-07-29','SYMBOL_CHANGE');",
        )
        .unwrap();
        let s = subject("NSE", "NEWCO", "INE111B01012", "2016-09-01");
        let local_only = evaluate(&c, &s, load_chain_source(&c).unwrap().as_ref()).unwrap();
        assert_eq!(local_only.status, Status::UnverifiedTransition);
        assert!(local_only
            .secondary_blockers
            .contains(&"SYMBOL_RENAME_PROOF".to_string()));

        let csv = b"Company,Old Symbol,New Symbol,Effective Date\nFIXTURE LIMITED,OLDCO,NEWCO,29-JUL-2022\n";
        c.execute(
            "INSERT INTO corporate_action_symbol_chain_sources (source_url,source_hash,raw_csv,captured_at)
             VALUES (?,?,?, '2026-12-20 10:00:00')",
            params![NSE_RENAMES, sha256_hex(csv), csv.as_slice()],
        )
        .unwrap();
        let chain = load_chain_source(&c).unwrap();
        assert!(chain.is_some());
        // The rename is proven, but no dated record proves the ISIN in 2016.
        let renamed = evaluate(&c, &s, chain.as_ref()).unwrap();
        assert_eq!(renamed.status, Status::MissingEvidence);
        assert!(renamed
            .evidence_examined
            .iter()
            .any(|e| e.role == "TRANSITION" && e.row_locator.as_deref() == Some("line:2")));
        assert!(renamed.missing_evidence.iter().any(|m| m.contains("ISIN")));

        assert!(renamed
            .evidence_examined
            .iter()
            .any(|e| e.role == "TRANSITION" && e.evidence_date.as_deref() == Some("2026-12-20")));

        // Tampered bytes are not evidence.
        c.execute(
            "UPDATE corporate_action_symbol_chain_sources SET source_hash='00'",
            [],
        )
        .unwrap();
        assert!(load_chain_source(&c).unwrap().is_none());
    }

    fn capture(rows: Vec<(String, String, String, u64)>) -> MasterCapture {
        MasterCapture {
            file: "fixture.csv".into(),
            url: "https://api.bseindia.com/fixture".into(),
            digest: "0".repeat(64),
            captured: "2026-12-18".into(),
            rows,
        }
    }

    #[test]
    fn master_rows_match_once_and_duplicates_are_left_out() {
        let row = |code: &str, symbol: &str, isin: &str, line: u64| {
            (code.to_string(), symbol.to_string(), isin.to_string(), line)
        };
        let masters = [capture(vec![
            row("500001", "ONE", "INE000A01010", 2),
            row("500002", "TWICE", "INE000B01018", 3),
            row("500003", "TWICE", "INE000C01016", 4),
            row("500004", "FOUR", "INE000D01014", 5),
            row("500004", "OTHER", "INE000E01012", 6),
            row("12", "SHORT", "INE000F01019", 7),
            row("500005", "", "INE000G01017", 8),
            row("500006", "SIX", "INE000H01015", 9),
            row("500007", "SIX#", "INE000H01015", 10),
        ])];
        let lines = |symbol: &str, isin: &str| {
            master_observations(&subject("BSE", symbol, isin, "2026-12-18"), &masters)
                .into_iter()
                .map(|o| o.provenance.unwrap().row_locator)
                .collect::<Vec<_>>()
        };
        assert_eq!(lines("ONE", "INE000A01010"), ["line:2"]);
        assert_eq!(lines("500001", "NONE"), ["line:2"]);
        // A repeated symbol or code proves nothing, however it was reached.
        assert!(lines("TWICE", "NONE").is_empty());
        assert!(lines("NONE", "INE000B01018").is_empty());
        assert!(lines("500004", "NONE").is_empty());
        // An ordinary line and its T+0 line share an ISIN; both are kept.
        assert_eq!(lines("SIX", "INE000H01015"), ["line:9", "line:10"]);
        // Incomplete rows are never observations.
        assert!(lines("SHORT", "NONE").is_empty());
        assert!(lines("NONE", "INE000G01017").is_empty());
    }

    #[test]
    fn master_matching_does_not_grow_with_the_square_of_the_capture() {
        // Slightly more than a real database retains: 11 captures of 5,150 rows.
        let masters: Vec<_> = (0..12)
            .map(|_| {
                capture(
                    (0..6_000u64)
                        .map(|n| {
                            (
                                format!("{}", 500_000 + n),
                                format!("S{n}"),
                                String::new(),
                                n,
                            )
                        })
                        .collect(),
                )
            })
            .collect();
        let started = std::time::Instant::now();
        for n in 0..100 {
            let symbol = format!("S{n}");
            let s = subject("BSE", &symbol, "NONE", "2026-12-18");
            assert_eq!(master_observations(&s, &masters).len(), 12);
        }
        // Rescanning every row needs 43 billion comparisons here, which takes
        // minutes. The generous limit only has to tell the two apart.
        assert!(started.elapsed().as_secs() < 30);
    }

    #[test]
    fn ca02a_bse_ordinary_and_partly_paid_and_older_databases() {
        let c = database();
        c.execute_batch(
            "INSERT INTO instruments (symbol,exchange,bse_security_code,isin) VALUES
               ('TIL','BSE','505196','INE806C01018'),
               ('TILPP','BSE','890237','IN9806C01016'),
               ('TIL#','BSE',NULL,'INE806C01018');",
        )
        .unwrap();
        let mut s = subject("BSE", "TIL", "INE806C01018", "2026-04-20");
        s.bse_scrip_code = Some("505196");
        let candidates = evaluate(&c, &s, None).unwrap();
        assert_eq!(candidates.status, Status::MissingEvidence);
        // The T+0 line and the partly paid security never become the owner.
        assert!(candidates
            .candidates
            .iter()
            .all(|i| i.symbol.as_deref() != Some("TILPP")));

        let mut mixed = subject("BSE", "TIL", "IN9806C01016", "2026-04-20");
        mixed.bse_scrip_code = Some("505196");
        assert_ne!(evaluate(&c, &mixed, None).unwrap().status, Status::Verified);

        // A database without the evidence tables still answers.
        let old = Connection::open_in_memory().unwrap();
        let result = evaluate(&old, &s, load_chain_source(&old).unwrap().as_ref()).unwrap();
        assert_eq!(result.status, Status::MissingEvidence);
        assert_eq!(result.financial_eligibility, "NOT_ASSESSED");

        // So does one whose evidence table does not name the import.
        old.execute_batch(
            "CREATE TABLE corporate_action_import_evidence (id INTEGER PRIMARY KEY,
               source_code TEXT, source_locator TEXT, captured_at TEXT, symbol_seen TEXT,
               isin_seen TEXT, event_date_seen TEXT, raw_reference TEXT, note TEXT);",
        )
        .unwrap();
        assert_eq!(
            evaluate(&old, &s, None).unwrap().status,
            Status::MissingEvidence
        );
    }
}
