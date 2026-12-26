//! UX-08: the last closes of many symbols in one request, for the watchlist rows.
//!
//! Each symbol is read by the daily chart's own page read, so a row shows the
//! close and the change that the symbol's daily chart shows. Reads only.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::database::symbol_search::newest_dates_by_exchange;

use super::{
    normalize_exchange, normalize_symbol, read_chart_data, resolve_active_database_folder,
    with_connection_for_folder, AppResult, Connection, EodDataInputPayload, EodHistoryPageInput,
    Path, CHART_HISTORY_VERSION,
};

/// The window sends a longer list in parts, so other reads get their turn.
const MAX_SYMBOLS: usize = 200;
const MAX_SESSIONS: usize = 60;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LatestCloseSymbol {
    pub symbol: String,
    pub exchange: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LatestClosesInput {
    pub symbols: Vec<LatestCloseSymbol>,
    pub sessions: usize,
    pub adjusted: bool,
    pub include_dividend_adjustments: bool,
    pub include_rights_adjustments: bool,
    /// UX-22: the window's count of changes to the stored daily prices. While it stays the
    /// same, the newest day of each exchange is not worked out again.
    #[serde(default)]
    pub data_revision: Option<u64>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestClosesRow {
    pub symbol: String,
    pub exchange: String,
    /// The day of the last close. None when nothing is stored for the symbol.
    pub last_date: Option<String>,
    /// Oldest first.
    pub closes: Vec<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LatestClosesResult {
    pub rows: Vec<LatestClosesRow>,
    /// UX-22: the newest stored day of each exchange that was asked for. An exchange whose
    /// newest day is not known is left out.
    pub newest_dates: Vec<ExchangeNewestDate>,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExchangeNewestDate {
    pub exchange: String,
    pub date: String,
}

type NewestDates = Arc<HashMap<String, String>>;

/// The newest days that were worked out last: for one database and one state of its data.
static NEWEST_DATES: Mutex<Option<(PathBuf, u64, NewestDates)>> = Mutex::new(None);

#[tauri::command]
pub async fn get_latest_closes(
    app: AppHandle,
    input: LatestClosesInput,
) -> AppResult<LatestClosesResult> {
    check_input(&input)?;
    tauri::async_runtime::spawn_blocking(move || {
        let folder = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;
        let mut rows = Vec::with_capacity(input.symbols.len());
        for item in &input.symbols {
            // The connection is let go after each symbol, so a chart that opens meanwhile does not wait for the list.
            rows.push(with_connection_for_folder(
                &app,
                &folder,
                false,
                |connection| Ok(read_row(&folder, connection, &input, item)),
            )?);
        }
        let newest = known_newest_dates(&folder, input.data_revision, || {
            newest_dates_by_exchange(&folder)
        });
        let newest = raised_by_rows(&folder, input.data_revision, newest, &rows);
        Ok(LatestClosesResult {
            rows,
            newest_dates: newest_dates_of(&input.symbols, &newest),
        })
    })
    .await
    .map_err(|error| error.to_string())?
}

fn check_input(input: &LatestClosesInput) -> AppResult<()> {
    if input.symbols.len() > MAX_SYMBOLS {
        return Err(format!(
            "At most {MAX_SYMBOLS} symbols can be read at once."
        ));
    }
    if !(1..=MAX_SESSIONS).contains(&input.sessions) {
        return Err(format!(
            "The number of sessions must be from 1 to {MAX_SESSIONS}."
        ));
    }
    Ok(())
}

/// The newest days, or none when they cannot be worked out: the prices of the rows still go out,
/// and are shown as today's. A failure is not kept, so the next request tries again.
fn known_newest_dates(
    folder: &Path,
    revision: Option<u64>,
    read: impl FnOnce() -> AppResult<HashMap<String, String>>,
) -> NewestDates {
    cached_newest_dates(folder, revision, read).unwrap_or_default()
}

/// Works the newest days out once for each state of the data of a database. A request
/// without a revision is always worked out anew.
fn cached_newest_dates(
    folder: &Path,
    revision: Option<u64>,
    read: impl FnOnce() -> AppResult<HashMap<String, String>>,
) -> AppResult<NewestDates> {
    let Some(revision) = revision else {
        return read().map(Arc::new);
    };
    if let Ok(cache) = NEWEST_DATES.lock() {
        if let Some((cached_folder, cached_revision, dates)) = cache.as_ref() {
            if cached_folder == folder && *cached_revision == revision {
                return Ok(Arc::clone(dates));
            }
        }
    }
    // Read without the lock, so a slow read does not hold up another request.
    let dates = Arc::new(read()?);
    if let Ok(mut cache) = NEWEST_DATES.lock() {
        *cache = Some((folder.to_path_buf(), revision, Arc::clone(&dates)));
    }
    Ok(dates)
}

/// The newest days, raised to the last days of the rows that were just read from the price files.
/// After a Bhavcopy download the index gets the new day only when a background step ends, and the
/// rows have it at once. The raised days are kept for the next request of the same state, unless
/// the newest days could not be worked out: those are tried again.
fn raised_by_rows(
    folder: &Path,
    revision: Option<u64>,
    newest: NewestDates,
    rows: &[LatestClosesRow],
) -> NewestDates {
    let mut raised: Option<HashMap<String, String>> = None;
    for row in rows {
        let (Ok(exchange), Some(date)) =
            (normalize_exchange(&row.exchange), row.last_date.as_ref())
        else {
            continue;
        };
        let known = raised.as_ref().unwrap_or(&newest).get(&exchange);
        if known.is_some_and(|known| known >= date) {
            continue;
        }
        raised
            .get_or_insert_with(|| HashMap::clone(&newest))
            .insert(exchange, date.clone());
    }
    let Some(raised) = raised else {
        return newest;
    };
    let raised = Arc::new(raised);
    if let Ok(mut cache) = NEWEST_DATES.lock() {
        if let Some((cached_folder, cached_revision, dates)) = cache.as_mut() {
            if cached_folder.as_path() == folder && Some(*cached_revision) == revision {
                *dates = Arc::clone(&raised);
            }
        }
    }
    raised
}

/// One line for each exchange in the request whose newest day is known.
fn newest_dates_of(
    symbols: &[LatestCloseSymbol],
    newest: &HashMap<String, String>,
) -> Vec<ExchangeNewestDate> {
    let mut found: Vec<ExchangeNewestDate> = Vec::new();
    for item in symbols {
        let Ok(exchange) = normalize_exchange(&item.exchange) else {
            continue;
        };
        if found.iter().any(|known| known.exchange == exchange) {
            continue;
        }
        if let Some(date) = newest.get(&exchange) {
            found.push(ExchangeNewestDate {
                exchange,
                date: date.clone(),
            });
        }
    }
    found
}

/// A symbol that cannot be read gives an empty row, so one bad file does not empty the list.
fn read_row(
    folder: &Path,
    connection: &Connection,
    input: &LatestClosesInput,
    item: &LatestCloseSymbol,
) -> LatestClosesRow {
    let bars = read_bars(folder, connection, input, item).unwrap_or_default();
    LatestClosesRow {
        symbol: item.symbol.clone(),
        exchange: item.exchange.clone(),
        last_date: bars.last().map(|(date, _)| date.clone()),
        closes: bars.into_iter().map(|(_, close)| close).collect(),
    }
}

fn read_bars(
    folder: &Path,
    connection: &Connection,
    input: &LatestClosesInput,
    item: &LatestCloseSymbol,
) -> AppResult<Vec<(String, f64)>> {
    let symbol = normalize_symbol(&item.symbol)?;
    let exchange = normalize_exchange(&item.exchange)?;
    let request = EodDataInputPayload {
        symbol: symbol.clone(),
        exchange: exchange.clone(),
        from: None,
        to: None,
        adjusted: Some(input.adjusted),
        include_dividend_adjustments: Some(input.include_dividend_adjustments),
        include_rights_adjustments: Some(input.include_rights_adjustments),
        resolve_identity: Some(true),
        history_page: Some(EodHistoryPageInput {
            version: CHART_HISTORY_VERSION,
            limit: input.sessions,
            before: None,
        }),
    };
    let result = read_chart_data(folder, connection, &request, &symbol, &exchange)?;
    Ok(result
        .bars
        .into_iter()
        .map(|bar| (bar.date, bar.close))
        .collect())
}

#[cfg(test)]
pub(in crate::database::eod_data) mod tests {
    use super::*;

    pub(in crate::database::eod_data) fn input(
        symbols: &[(&str, &str)],
        sessions: usize,
        adjusted: bool,
    ) -> LatestClosesInput {
        LatestClosesInput {
            symbols: symbols
                .iter()
                .map(|(exchange, symbol)| LatestCloseSymbol {
                    symbol: symbol.to_string(),
                    exchange: exchange.to_string(),
                })
                .collect(),
            sessions,
            adjusted,
            include_dividend_adjustments: false,
            include_rights_adjustments: false,
            data_revision: None,
        }
    }

    pub(in crate::database::eod_data) fn read_rows(
        folder: &Path,
        connection: &Connection,
        input: &LatestClosesInput,
    ) -> Vec<LatestClosesRow> {
        input
            .symbols
            .iter()
            .map(|item| read_row(folder, connection, input, item))
            .collect()
    }

    #[test]
    fn a_request_keeps_to_its_limits() {
        assert!(check_input(&input(&[("XCH", "AAA")], 30, false)).is_ok());
        assert!(check_input(&input(&[("XCH", "AAA")], 0, false)).is_err());
        assert!(check_input(&input(&[("XCH", "AAA")], MAX_SESSIONS + 1, false)).is_err());
        assert!(check_input(&input(&[("XCH", "AAA"); MAX_SYMBOLS + 1], 30, false)).is_err());
    }

    #[test]
    fn ux22_the_newest_days_are_read_once_for_each_state_of_the_data() {
        let reads = std::cell::Cell::new(0);
        let read = |date: &str| {
            reads.set(reads.get() + 1);
            Ok(HashMap::from([("XCH".to_string(), date.to_string())]))
        };
        let folder = Path::new("ux22-first-database");

        let first = cached_newest_dates(folder, Some(7), || read("2026-12-10")).unwrap();
        let again = cached_newest_dates(folder, Some(7), || read("2026-12-11")).unwrap();
        assert_eq!(reads.get(), 1);
        assert_eq!(first, again);
        assert_eq!(again.get("XCH").map(String::as_str), Some("2026-12-10"));

        // New prices, another database, or a request without a revision: read again.
        let saved = cached_newest_dates(folder, Some(8), || read("2026-12-11")).unwrap();
        assert_eq!(saved.get("XCH").map(String::as_str), Some("2026-12-11"));
        let other = Path::new("ux22-second-database");
        cached_newest_dates(other, Some(8), || read("2026-12-01")).unwrap();
        cached_newest_dates(other, None, || read("2026-12-01")).unwrap();
        cached_newest_dates(other, None, || read("2026-12-01")).unwrap();
        assert_eq!(reads.get(), 5);
    }

    #[test]
    fn ux22_newest_days_that_cannot_be_read_are_not_known_and_are_tried_again() {
        let folder = Path::new("ux22-busy-database");
        let failed = known_newest_dates(folder, Some(3), || Err("busy".to_string()));
        assert!(failed.is_empty());

        let read = known_newest_dates(folder, Some(3), || {
            Ok(HashMap::from([(
                "XCH".to_string(),
                "2026-12-11".to_string(),
            )]))
        });
        assert_eq!(read.get("XCH").map(String::as_str), Some("2026-12-11"));
    }

    #[test]
    fn ux22_a_row_with_a_later_day_than_the_index_raises_the_newest_day() {
        let row = |exchange: &str, date: Option<&str>| LatestClosesRow {
            symbol: "AAA".to_string(),
            exchange: exchange.to_string(),
            last_date: date.map(str::to_string),
            closes: Vec::new(),
        };
        let known = Arc::new(HashMap::from([(
            "XCH".to_string(),
            "2026-12-10".to_string(),
        )]));
        let folder = Path::new("ux22-raised-database");

        let same = raised_by_rows(
            folder,
            None,
            Arc::clone(&known),
            &[row("XCH", Some("2026-03-12")), row("XCH", None)],
        );
        assert!(Arc::ptr_eq(&same, &known));

        let raised = raised_by_rows(
            folder,
            None,
            Arc::clone(&known),
            &[
                row("xch", Some("2026-12-11")),
                row("XCH", Some("2026-03-12")),
                row("OTHER", Some("2026-12-09")),
            ],
        );
        assert_eq!(raised.get("XCH").map(String::as_str), Some("2026-12-11"));
        assert_eq!(raised.get("OTHER").map(String::as_str), Some("2026-12-09"));
        assert_eq!(known.get("XCH").map(String::as_str), Some("2026-12-10"));
    }

    #[test]
    fn ux22_each_exchange_asked_for_gets_its_newest_day_once() {
        let asked = input(
            &[("xch", "AAA"), ("XCH", "BBB"), ("OTHER", "CCC"), ("", "")],
            30,
            false,
        );
        let newest = HashMap::from([
            ("XCH".to_string(), "2026-12-11".to_string()),
            ("UNASKED".to_string(), "2026-12-11".to_string()),
        ]);

        assert_eq!(
            newest_dates_of(&asked.symbols, &newest),
            vec![ExchangeNewestDate {
                exchange: "XCH".to_string(),
                date: "2026-12-11".to_string(),
            }]
        );
    }
}
