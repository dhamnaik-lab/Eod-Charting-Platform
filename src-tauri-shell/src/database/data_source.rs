// The data source of a database (Database > Database Settings).
//
// Plan: docs/plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md,
// section 2.
//
// As in AmiBroker, a database is local or has one broker for live prices. The
// choice is one entry of the database's own `settings` table. A local database
// has no entry, so a database that never had a broker is not written to.
//
// The folder is kept with the choice. A database that was copied or moved is
// in another folder, and its choice counts only after the user confirms it.
// Otherwise a test copy could get the live prices of the original.
//
// Nothing here is called when the app starts to connect anything: a broker is
// connected only after the user pressed Connect.

use std::collections::BTreeMap;
use std::path::Path;

use eod_broker_host::{BrokerWatchlist, TradingHours, TradingSession};
use eod_plugin_sdk::broker::BrokerOfferV1;
use eod_symbols::links::{self, AppSymbol};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::connection_registry::{
    open_connection_for_folder, open_read_only_connection_for_folder,
    resolve_active_database_folder,
};
use super::intraday_settings_store::read_intraday_settings;
use super::live_feed_broker::watchlist_symbols;
use super::live_feed_command::{
    current, is_running, overview, start_feed, LiveFeedOverview, NO_DATABASE,
};
use super::live_feed_session::LiveFeedSession;
use super::settings::{read_setting_value, write_setting_value};
use super::symbol_manager::list_of;
use super::AppResult;

const DATA_SOURCE_KEY: &str = "database.dataSource.v1";
pub(super) const ANOTHER_DATABASE: &str =
    "Another database was opened meanwhile. Look at Database Settings again.";
const NOT_CONFIRMED: &str =
    "This database was copied or moved. Confirm its data source in Database Settings first.";

/// What the database keeps.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredDataSource {
    pub(super) broker: String,
    pub(super) watchlist: Option<BrokerWatchlist>,
    /// Where the database was when the user chose this.
    folder: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedDatabase {
    pub path: String,
    /// The name of its folder. The name inside the database is the same in a
    /// copy, so it would not tell the two apart.
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DataSourceOverview {
    /// Missing when no database is open.
    pub database: Option<NamedDatabase>,
    /// Missing for a local database.
    pub broker: Option<String>,
    /// Missing when the broker is not installed on this PC.
    pub broker_name: Option<String>,
    pub watchlist: Option<BrokerWatchlist>,
    /// False when the database was copied or moved since the choice.
    pub confirmed: bool,
    /// The database that a running feed saves into. It can be another one.
    pub feed_database: Option<NamedDatabase>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetDataSourceInput {
    /// The database that the user saw.
    database_path: String,
    /// Missing for a local database.
    broker: Option<String>,
    watchlist: Option<BrokerWatchlist>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ConnectDataSourceInput {
    /// The database that the user saw.
    database_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveAllTodayInput {
    /// The database that the user saw.
    database_path: String,
}

pub(super) fn named(folder: &Path) -> NamedDatabase {
    let path = folder.to_string_lossy().into_owned();
    let name = folder
        .file_name()
        .map_or_else(|| path.clone(), |name| name.to_string_lossy().into_owned());
    NamedDatabase { path, name }
}

/// Windows does not tell large and small letters in a path apart.
pub(super) fn same_folder(one: &str, other: &str) -> bool {
    if cfg!(windows) {
        one.to_lowercase() == other.to_lowercase()
    } else {
        one == other
    }
}

/// `None` for a local database. An entry that cannot be read counts as none:
/// then nothing is connected, and the user chooses again.
pub(crate) fn read_data_source(
    connection: &Connection,
) -> Result<Option<StoredDataSource>, String> {
    let text = read_setting_value(connection, DATA_SOURCE_KEY)?;
    Ok(text.and_then(|text| serde_json::from_str(&text).ok()))
}

pub(crate) fn write_data_source(
    connection: &Connection,
    folder: &Path,
    broker: Option<String>,
    watchlist: Option<BrokerWatchlist>,
) -> Result<(), String> {
    let Some(broker) = broker else {
        return connection
            .execute(
                "DELETE FROM settings WHERE key = ?1",
                params![DATA_SOURCE_KEY],
            )
            .map(|_| ())
            .map_err(|error| error.to_string());
    };
    let source = StoredDataSource {
        broker,
        watchlist,
        folder: named(folder).path,
    };
    let text = serde_json::to_string(&source).map_err(|error| error.to_string())?;
    write_setting_value(connection, DATA_SOURCE_KEY, &text)
}

impl StoredDataSource {
    fn belongs_to(&self, folder: &Path) -> bool {
        same_folder(&self.folder, &named(folder).path)
    }

    /// The broker and the watchlist to connect with, or what is missing.
    pub(crate) fn to_connect(self, folder: &Path) -> Result<(String, BrokerWatchlist), String> {
        if !self.belongs_to(folder) {
            return Err(NOT_CONFIRMED.to_string());
        }
        let watchlist = self
            .watchlist
            .ok_or("Pick a watchlist for the live symbols first.")?;
        Ok((self.broker, watchlist))
    }
}

/// The trading hours that the user has set for these exchanges in Intraday
/// Settings: the day and the night session, on the clock of those settings. An
/// exchange without a session is left out, and has the hours of the broker.
pub(super) fn own_hours<'a>(
    connection: &Connection,
    exchanges: impl IntoIterator<Item = &'a str>,
) -> Result<BTreeMap<String, TradingHours>, String> {
    let mut hours = BTreeMap::new();
    for exchange in exchanges {
        if hours.contains_key(exchange) {
            continue;
        }
        let settings = read_intraday_settings(connection, Some(exchange))?.settings;
        let sessions: Vec<TradingSession> = [settings.day_session, settings.night_session]
            .into_iter()
            .filter(|session| session.is_set())
            .map(|session| TradingSession {
                start_minute: session.start_minute,
                end_minute: session.end_minute,
            })
            .collect();
        if !sessions.is_empty() {
            let utc_offset_minutes = settings.market_utc_offset_minutes;
            hours.insert(
                exchange.to_string(),
                TradingHours {
                    utc_offset_minutes,
                    sessions,
                },
            );
        }
    }
    Ok(hours)
}

/// The Intraday settings of a database were changed. A broker that is connected
/// into it goes by the new hours from the next price on.
pub(super) fn hours_changed(
    app: &AppHandle,
    folder: &Path,
    connection: &Connection,
) -> Result<(), String> {
    let feeds_it = |session: &std::sync::Arc<LiveFeedSession>| {
        session.is_running() && session.saves_into(folder)
    };
    if let Some(session) = current().filter(feeds_it) {
        let symbols = session.symbols();
        let exchanges = symbols.iter().map(|(exchange, _)| exchange.as_str());
        crate::brokers::desk(app)?.set_own_hours(own_hours(connection, exchanges)?);
    }
    Ok(())
}

/// The folder a running feed saves into.
fn feed_folder() -> Option<NamedDatabase> {
    let session = current().filter(|session| session.is_running())?;
    session.database_folder().as_deref().map(named)
}

fn data_source_overview(app: &AppHandle) -> AppResult<DataSourceOverview> {
    let folder = resolve_active_database_folder(app)?;
    let source = match folder.as_deref() {
        Some(folder) => read_data_source(&open_read_only_connection_for_folder(folder)?)?,
        None => None,
    };
    let confirmed = match (&source, folder.as_deref()) {
        (Some(source), Some(folder)) => source.belongs_to(folder),
        _ => true,
    };
    let broker_name = match &source {
        Some(source) => crate::brokers::desk(app)?.name_of(&source.broker)?,
        None => None,
    };
    let (broker, watchlist) = source
        .map(|source| (source.broker, source.watchlist))
        .unzip();
    Ok(DataSourceOverview {
        database: folder.as_deref().map(named),
        broker,
        broker_name,
        watchlist: watchlist.flatten(),
        confirmed,
        feed_database: feed_folder(),
    })
}

/// What the open database has as its data source. Nothing is written.
#[tauri::command]
pub async fn get_data_source(app: AppHandle) -> AppResult<DataSourceOverview> {
    crate::ui_thread::run_off_main_thread(move || data_source_overview(&app)).await
}

/// Chooses the data source of the open database. Nothing is connected.
#[tauri::command]
pub async fn set_data_source(
    app: AppHandle,
    input: SetDataSourceInput,
) -> AppResult<DataSourceOverview> {
    crate::ui_thread::run_off_main_thread_write(move || {
        let folder =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        if !same_folder(&input.database_path, &named(&folder).path) {
            return Err(ANOTHER_DATABASE.to_string());
        }
        if feed_folder().is_some_and(|feed| same_folder(&feed.path, &named(&folder).path)) {
            return Err("A feed is running in this database. Stop it first.".to_string());
        }
        if let Some(broker) = &input.broker {
            crate::brokers::desk(&app)?.check_offer(broker, BrokerOfferV1::LivePrices)?;
        }
        let connection = open_connection_for_folder(&folder, false)?;
        write_data_source(&connection, &folder, input.broker, input.watchlist)?;
        data_source_overview(&app)
    })
    .await
}

/// Connects the broker of the open database for live prices: its program is
/// started with the saved login and runs until the feed ends.
#[tauri::command]
pub async fn connect_data_source(
    app: AppHandle,
    input: ConnectDataSourceInput,
) -> AppResult<LiveFeedOverview> {
    crate::ui_thread::run_off_main_thread(move || {
        let desk = crate::brokers::desk(&app)?;
        let folder =
            resolve_active_database_folder(&app)?.ok_or_else(|| NO_DATABASE.to_string())?;
        if !same_folder(&input.database_path, &named(&folder).path) {
            return Err(ANOTHER_DATABASE.to_string());
        }
        let connection = open_connection_for_folder(&folder, false)?;
        let (broker, watchlist) = read_data_source(&connection)?
            .ok_or("This database is local. Choose a broker as its data source first.")?
            .to_connect(&folder)?;
        let symbols = watchlist_symbols(&connection, &watchlist)?;
        // Before the program is started. `start_feed` looks once more.
        if is_running() {
            return Err(match feed_folder() {
                Some(feed) => format!(
                    "A feed is running and saves into {}. Stop it before you connect.",
                    feed.name
                ),
                None => "A feed is running. Stop it before you connect.".to_string(),
            });
        }
        // The approval of the plugin allowed it, and this choice uses it.
        desk.allow(&broker)?;
        desk.use_for_live_prices(&broker, true)?;
        // Those that the user has linked go by the broker's own codes.
        let named: Vec<_> = symbols
            .iter()
            .map(|one| AppSymbol::new(&one.exchange, &one.symbol))
            .collect();
        let decided = links::read_links(&connection, &broker)?;
        let codes = links::codes(&decided, list_of(&app, &broker)?.as_ref(), &named)?;
        let hours = own_hours(&connection, symbols.iter().map(|one| one.exchange.as_str()))?;
        // The user's word for today still counts after Disconnect and Connect.
        let all_today =
            current().is_some_and(|last| last.saves_into(&folder)) && desk.saves_all_today();
        let feed = desk.connect(&broker, symbols, codes, hours)?;
        if all_today {
            desk.save_all_today()?;
        }
        start_feed(app, folder, connection, Box::new(feed))?;
        overview(None)
    })
    .await
}

/// Saves every price of today from now on, also outside the trading hours: for
/// a special session, such as one on a Sunday.
#[tauri::command]
pub async fn save_all_prices_today(app: AppHandle, input: SaveAllTodayInput) -> AppResult<()> {
    crate::ui_thread::run_off_main_thread(move || {
        if !feed_folder().is_some_and(|feed| same_folder(&feed.path, &input.database_path)) {
            return Err("No broker is connected into this database.".to_string());
        }
        crate::brokers::desk(&app)?.save_all_today()
    })
    .await
}

#[cfg(test)]
#[path = "data_source_tests.rs"]
mod tests;
