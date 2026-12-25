//! UX-08: the last closes of many symbols in one request, for the watchlist rows.
//!
//! Each symbol is read by the daily chart's own page read, so a row shows the
//! close and the change that the symbol's daily chart shows. Reads only.

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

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
}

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
        Ok(LatestClosesResult { rows })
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
}
