// Saving the Intraday settings, which brings the daily files built from
// intraday data in line with them. The settings themselves are in the core,
// which this module passes on.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use rusqlite::Connection;
use serde::{Deserialize, Serialize};

use super::intraday_bar_refresh::refresh_intraday_bars_with_stored_settings;

pub use eod_core::database::intraday_settings_store::*;

/// Stores settings. With an exchange name and no settings, the exchange
/// name's own copy is removed and its symbols use the database's again.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveIntradaySettingsInput {
    pub version: u32,
    #[serde(default)]
    pub exchange: Option<String>,
    #[serde(default)]
    pub settings: Option<IntradaySettingsValues>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveIntradaySettingsResult {
    pub version: u32,
    /// The settings as they are stored now.
    pub saved: IntradaySettingsResult,
    pub daily_files_built: u64,
    pub daily_files_removed: u64,
    /// Why the daily files built from intraday data could not be brought in
    /// line now. The settings are stored all the same; saving again tries
    /// once more.
    pub daily_files_pending: Option<String>,
}

/// Stores the settings and brings the daily files built from intraday data in
/// line with them. No tick file and no 1-minute bar file changes.
///
/// The caller must not hold the price-store operation lock.
pub fn save_intraday_settings(
    database_folder: &Path,
    connection: &Connection,
    input: &SaveIntradaySettingsInput,
    pc_utc_offset_minutes: i16,
) -> Result<SaveIntradaySettingsResult, String> {
    check_version(input.version)?;
    let exchange = normalized_exchange(input.exchange.as_deref())?;
    match (&exchange, &input.settings) {
        (_, Some(values)) => {
            write_intraday_settings(connection, exchange.as_deref(), &values.to_settings()?)?
        }
        (Some(exchange), None) => {
            clear_exchange_intraday_settings(connection, exchange)?;
        }
        (None, None) => {
            return Err("The database's Intraday settings cannot be removed.".to_string());
        }
    }
    let refreshed = refresh_intraday_bars_with_stored_settings(
        database_folder,
        connection,
        pc_utc_offset_minutes,
        &AtomicBool::new(false),
    );
    let saved = get_intraday_settings(
        connection,
        &IntradaySettingsInput {
            version: INTRADAY_SETTINGS_VERSION,
            exchange,
        },
        pc_utc_offset_minutes,
    )?;
    Ok(match refreshed {
        Ok(report) => SaveIntradaySettingsResult {
            version: INTRADAY_SETTINGS_VERSION,
            saved,
            daily_files_built: report.daily_files_built,
            daily_files_removed: report.daily_files_removed,
            daily_files_pending: None,
        },
        Err(error) => SaveIntradaySettingsResult {
            version: INTRADAY_SETTINGS_VERSION,
            saved,
            daily_files_built: 0,
            daily_files_removed: 0,
            daily_files_pending: Some(error),
        },
    })
}

#[cfg(test)]
mod tests {
    use super::super::intraday_time::{
        BarTimeShows, DailyBarsUse, DailyChartsRead, IntradaySettings, SessionFilter, SessionHours,
        Weekday,
    };
    use super::*;

    fn database() -> Connection {
        let connection = Connection::open_in_memory().unwrap();
        connection
            .execute_batch(
                "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT);",
            )
            .unwrap();
        connection
    }

    fn sessions() -> IntradaySettings {
        IntradaySettings {
            filtering: SessionFilter::DayAndNightSessions,
            filter_weekends: true,
            day_session: SessionHours {
                start_minute: 9 * 60,
                end_minute: 17 * 60,
            },
            night_session: SessionHours {
                start_minute: 18 * 60,
                end_minute: 2 * 60,
            },
            daily_bars_use: DailyBarsUse::SessionTimes,
            first_day_of_week: Weekday::Sunday,
            market_utc_offset_minutes: -300,
            daily_charts_read: DailyChartsRead::AlwaysIntraday,
            bar_time_shows: BarTimeShows::End,
        }
    }

    #[test]
    fn the_dialog_reads_and_saves_through_the_contract() {
        use crate::database::price_store_operation_lock::test_price_store_scope;

        let _scope = test_price_store_scope();
        let folder = tempfile::tempdir().unwrap();
        let connection = database();
        let ask = |exchange: Option<&str>| IntradaySettingsInput {
            version: 1,
            exchange: exchange.map(str::to_string),
        };
        let first = get_intraday_settings(&connection, &ask(None), 330).unwrap();
        assert_eq!(first.source, IntradaySettingsSource::Default);
        assert_eq!(first.exchange, None);
        assert_eq!(first.settings.filtering, "show24Hours");
        assert_eq!(first.settings.market_time_zone, "+00:00");
        assert_eq!(first.pc_utc_offset_minutes, 330);
        assert!(get_intraday_settings(
            &connection,
            &IntradaySettingsInput {
                version: 2,
                exchange: None
            },
            0
        )
        .is_err());

        // One exchange name gets its own copy.
        let saved = save_intraday_settings(
            folder.path(),
            &connection,
            &SaveIntradaySettingsInput {
                version: 1,
                exchange: Some(" crypto ".to_string()),
                settings: Some(IntradaySettingsValues::from_settings(&sessions())),
            },
            0,
        )
        .unwrap();
        assert_eq!(saved.saved.exchange.as_deref(), Some("CRYPTO"));
        assert_eq!(saved.saved.source, IntradaySettingsSource::Exchange);
        assert_eq!(saved.saved.exchanges_with_own_settings, vec!["CRYPTO"]);
        assert_eq!(saved.daily_files_pending, None);
        assert_eq!((saved.daily_files_built, saved.daily_files_removed), (0, 0));
        // An empty database keeps no intraday folder behind.
        assert!(!folder.path().join("intraday").exists());

        // Settings that break a rule are refused and nothing changes.
        let mut wrong = IntradaySettingsValues::from_settings(&sessions());
        wrong.night_session_start = "10:00".to_string();
        assert!(save_intraday_settings(
            folder.path(),
            &connection,
            &SaveIntradaySettingsInput {
                version: 1,
                exchange: Some("CRYPTO".to_string()),
                settings: Some(wrong),
            },
            0,
        )
        .is_err());
        assert_eq!(
            read_intraday_settings(&connection, Some("CRYPTO"))
                .unwrap()
                .settings,
            sessions()
        );

        // Without settings the exchange name's copy is removed.
        let removed = save_intraday_settings(
            folder.path(),
            &connection,
            &SaveIntradaySettingsInput {
                version: 1,
                exchange: Some("crypto".to_string()),
                settings: None,
            },
            0,
        )
        .unwrap();
        assert_eq!(removed.saved.source, IntradaySettingsSource::Default);
        assert!(removed.saved.exchanges_with_own_settings.is_empty());
        // The database's own settings cannot be removed.
        assert!(save_intraday_settings(
            folder.path(),
            &connection,
            &SaveIntradaySettingsInput {
                version: 1,
                exchange: None,
                settings: None,
            },
            0,
        )
        .is_err());
    }

    #[test]
    fn settings_are_saved_even_when_the_daily_files_cannot_be_updated_now() {
        use crate::database::price_store_operation_lock::{
            test_price_store_scope, try_acquire_price_store_operation, PriceStoreOperationKind,
        };

        let _scope = test_price_store_scope();
        let folder = tempfile::tempdir().unwrap();
        let connection = database();
        let other_write =
            try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap();
        let saved = save_intraday_settings(
            folder.path(),
            &connection,
            &SaveIntradaySettingsInput {
                version: 1,
                exchange: None,
                settings: Some(IntradaySettingsValues::from_settings(&sessions())),
            },
            0,
        )
        .unwrap();
        drop(other_write);
        assert!(saved.daily_files_pending.is_some());
        assert_eq!(saved.saved.source, IntradaySettingsSource::Database);
        assert_eq!(
            read_intraday_settings(&connection, None).unwrap().settings,
            sessions()
        );
    }
}
