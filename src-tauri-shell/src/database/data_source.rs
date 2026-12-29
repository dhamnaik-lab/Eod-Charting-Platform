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

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;
use std::sync::{Mutex, PoisonError};
use std::time::{Duration, Instant};

use eod_broker_host::{BrokerWatchlist, TradingSession};
use eod_plugin_sdk::broker::{BrokerOfferV1, BrokerSymbolV1};
use eod_plugin_sdk::live_feed::{LiveFeedV1, LiveSymbolV1};
use eod_symbols::links::{self, AppSymbol};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::broker_backfill_command::load_past_of;
use super::connection_registry::{
    open_connection_for_folder, open_read_only_connection_for_folder,
    resolve_active_database_folder,
};
use super::database_use::DatabasePath;
use super::intraday_settings_store::{
    read_intraday_settings, save_intraday_settings, IntradaySettingsValues,
    SaveIntradaySettingsInput, INTRADAY_SETTINGS_VERSION,
};
use super::intraday_store::INTRADAY_MARKET_TIME_ZONE_KEY;
use super::intraday_time::{format_utc_offset, parse_utc_offset};
use super::live_feed_broker::watchlist_symbols;
use super::live_feed_command::{
    current, is_running, overview, start_feed, LiveFeedOverview, NO_DATABASE,
};
use super::settings::{read_setting_value, write_setting_value};
use super::symbol_manager::list_of;
use super::AppResult;

const DATA_SOURCE_KEY: &str = "database.dataSource.v1";
pub(super) const ANOTHER_DATABASE: &str =
    "Another database was opened meanwhile. Look at Database Settings again.";
const NOT_CONFIRMED: &str =
    "This database was copied or moved. Confirm its data source in Database Settings first.";
const LOCAL: &str = "This database is local. Choose a broker as its data source first.";

/// The symbols that the last connection was made for, also those that the
/// broker does not know.
static CONNECTED_FOR: Mutex<Vec<LiveSymbolV1>> = Mutex::new(Vec::new());
/// One renewal at a time.
static RENEWING: Mutex<()> = Mutex::new(());
/// The last prices are saved after a feed was stopped.
const LAST_SAVE: Duration = Duration::from_secs(120);
/// The live prices should not stay away because of one failure.
const RENEWAL_TRIES: usize = 3;

/// What the database keeps.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredDataSource {
    pub(super) broker: String,
    pub(super) watchlist: Option<BrokerWatchlist>,
    /// Where the database was when the user chose this.
    folder: String,
    /// The hours for saving that the user has typed, by exchange and on the
    /// clock of the broker. An exchange without them has those of the broker.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    hours: BTreeMap<String, TradingSession>,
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
    /// The hours for saving that the user has typed, by exchange.
    pub saving_hours: BTreeMap<String, TradingSession>,
    /// The time zone of the database, as minutes from UTC. Missing when none
    /// was ever chosen.
    pub time_zone_minutes: Option<i16>,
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
pub struct RenewLiveSymbolsInput {
    /// The database that the user saw.
    database_path: String,
    /// Also when the watchlist is the same: a link to the broker has changed.
    links_changed: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SaveAllTodayInput {
    /// The database that the user saw.
    database_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetSavingHoursInput {
    /// The database that the user saw.
    database_path: String,
    exchange: String,
    /// Missing for the hours of the broker.
    hours: Option<TradingSession>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetDatabaseTimeZoneInput {
    /// The database that the user saw.
    database_path: String,
    utc_offset_minutes: i16,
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
    // The hours are those of the exchanges, so they stay with another
    // watchlist or broker.
    let hours = read_data_source(connection)?.map(|source| source.hours);
    write_source(
        connection,
        &StoredDataSource {
            broker,
            watchlist,
            folder: named(folder).path,
            hours: hours.unwrap_or_default(),
        },
    )
}

fn write_source(connection: &Connection, source: &StoredDataSource) -> Result<(), String> {
    let text = serde_json::to_string(source).map_err(|error| error.to_string())?;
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

/// Keeps the hours that the user has typed for an exchange, or forgets them.
/// The answer has those of every exchange.
fn write_hours(
    connection: &Connection,
    folder: &Path,
    exchange: &str,
    hours: Option<TradingSession>,
) -> Result<BTreeMap<String, TradingSession>, String> {
    let mut source = read_data_source(connection)?.ok_or(LOCAL)?;
    if !source.belongs_to(folder) {
        return Err(NOT_CONFIRMED.to_string());
    }
    match hours {
        Some(hours) if hours.is_valid() && !exchange.is_empty() => {
            source.hours.insert(exchange.to_string(), hours);
        }
        Some(_) => return Err("Type two different times, such as 09:15 and 15:45.".to_string()),
        None => {
            source.hours.remove(exchange);
        }
    }
    write_source(connection, &source)?;
    Ok(source.hours)
}

/// The time zone that was chosen for the database, by the user, by an import or
/// by a broker.
fn chosen_time_zone(connection: &Connection) -> Result<Option<i16>, String> {
    read_setting_value(connection, INTRADAY_MARKET_TIME_ZONE_KEY)?
        .map(|text| parse_utc_offset(&text))
        .transpose()
}

/// Gives the database the time zone of its broker, unless it has one already.
fn fill_time_zone(connection: &Connection, utc_offset_minutes: Option<i16>) -> Result<(), String> {
    match utc_offset_minutes {
        Some(offset) if chosen_time_zone(connection)?.is_none() => write_setting_value(
            connection,
            INTRADAY_MARKET_TIME_ZONE_KEY,
            &format_utc_offset(offset),
        ),
        _ => Ok(()),
    }
}

/// The folder a running feed saves into.
fn feed_folder() -> Option<NamedDatabase> {
    let session = current().filter(|session| session.is_running())?;
    session.database_folder().as_deref().map(named)
}

fn data_source_overview(app: &AppHandle) -> AppResult<DataSourceOverview> {
    let folder = resolve_active_database_folder(app)?;
    let (source, time_zone_minutes) = match folder.as_deref() {
        Some(folder) => {
            let connection = open_read_only_connection_for_folder(folder)?;
            let source = read_data_source(&connection)?;
            // One that cannot be read counts as none here.
            (source, chosen_time_zone(&connection).unwrap_or_default())
        }
        None => (None, None),
    };
    let confirmed = match (&source, folder.as_deref()) {
        (Some(source), Some(folder)) => source.belongs_to(folder),
        _ => true,
    };
    let broker_name = match &source {
        Some(source) => crate::brokers::desk(app)?.name_of(&source.broker)?,
        None => None,
    };
    let (broker, watchlist, saving_hours) = match source {
        Some(source) => (Some(source.broker), source.watchlist, source.hours),
        None => (None, None, BTreeMap::new()),
    };
    Ok(DataSourceOverview {
        database: folder.as_deref().map(named),
        broker,
        broker_name,
        watchlist,
        confirmed,
        feed_database: feed_folder(),
        saving_hours,
        time_zone_minutes,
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
        let folder = seen_folder(&app, &input.database_path)?;
        if feed_folder().is_some_and(|feed| same_folder(&feed.path, &named(&folder).path)) {
            return Err("A feed is running in this database. Stop it first.".to_string());
        }
        let connection = open_connection_for_folder(&folder, false)?;
        if let Some(broker) = &input.broker {
            let desk = crate::brokers::desk(&app)?;
            desk.check_offer(broker, BrokerOfferV1::LivePrices)?;
            fill_time_zone(&connection, desk.utc_offset_of(broker))?;
        }
        write_data_source(&connection, &folder, input.broker, input.watchlist)?;
        data_source_overview(&app)
    })
    .await
}

/// The open database, which has to be the one that the user saw.
pub(super) fn seen_folder(app: &AppHandle, seen: &str) -> AppResult<DatabasePath> {
    let folder = resolve_active_database_folder(app)?.ok_or_else(|| NO_DATABASE.to_string())?;
    if same_folder(seen, &named(&folder).path) {
        Ok(folder)
    } else {
        Err(ANOTHER_DATABASE.to_string())
    }
}

/// `goes_on_from` is the time of the last price, when this connection goes on
/// for one that was ended a moment ago.
fn connect(app: &AppHandle, database_path: &str, goes_on_from: Option<i64>) -> AppResult<()> {
    let desk = crate::brokers::desk(app)?;
    let folder = seen_folder(app, database_path)?;
    let connection = open_connection_for_folder(&folder, false)?;
    let source = read_data_source(&connection)?.ok_or(LOCAL)?;
    let hours = source.hours.clone();
    let (broker, watchlist) = source.to_connect(&folder)?;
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
    let codes = links::codes(&decided, list_of(app, &broker)?.as_ref(), &named)?;
    // The user's word for today still counts after Disconnect and Connect.
    let all_today =
        current().is_some_and(|last| last.saves_into(&folder)) && desk.saves_all_today();
    let code_of: HashMap<AppSymbol, String> = named
        .into_iter()
        .zip(&codes)
        .filter_map(|(symbol, code)| Some((symbol, code.clone()?)))
        .collect();
    let mut feed = desk.connect(&broker, symbols.clone(), codes, hours)?;
    // Those that the broker knows.
    let live: Vec<_> = feed
        .info()
        .symbols
        .iter()
        .map(|one| BrokerSymbolV1 {
            exchange: one.exchange.clone(),
            symbol: one.symbol.clone(),
            code: code_of
                .get(&AppSymbol::new(&one.exchange, &one.symbol))
                .cloned(),
        })
        .collect();
    if let Some(newest_us) = goes_on_from {
        feed.go_on_from(newest_us);
    }
    if all_today {
        desk.save_all_today()?;
    }
    // Its program has run now, and nothing is saved yet.
    fill_time_zone(&connection, desk.utc_offset_of(&broker))?;
    start_feed(app.clone(), folder.clone(), connection, Box::new(feed))?;
    *CONNECTED_FOR.lock().unwrap_or_else(PoisonError::into_inner) = symbols;
    // The live prices do not depend on it.
    if let Err(problem) = load_past_of(app, folder, &broker, live) {
        crate::runtime::log_data_path_event("WARN", &format!("past-prices: {problem}"));
    }
    Ok(())
}

/// Connects the broker of the open database for live prices: its program is
/// started with the saved login and runs until the feed ends.
#[tauri::command]
pub async fn connect_data_source(
    app: AppHandle,
    input: ConnectDataSourceInput,
) -> AppResult<LiveFeedOverview> {
    crate::ui_thread::run_off_main_thread(move || {
        connect(&app, &input.database_path, None)?;
        overview(None)
    })
    .await
}

/// Whether two lists have other symbols. Their order does not matter.
fn differ(one: &[LiveSymbolV1], other: &[LiveSymbolV1]) -> bool {
    let set = |symbols: &[LiveSymbolV1]| -> HashSet<(String, String)> {
        let names = symbols.iter();
        names
            .map(|one| (one.exchange.clone(), one.symbol.clone()))
            .collect()
    };
    set(one) != set(other)
}

/// Lets a broker that is connected into the open database go on with the
/// symbols that its watchlist has now. False when nothing had to be done.
///
/// The connection is ended and made again, which takes some seconds. They are
/// recorded as a gap. A broker that is not connected stays so.
#[tauri::command]
pub async fn renew_live_symbols(app: AppHandle, input: RenewLiveSymbolsInput) -> AppResult<bool> {
    crate::ui_thread::run_off_main_thread(move || {
        let _one = RENEWING.lock().unwrap_or_else(PoisonError::into_inner);
        let folder = seen_folder(&app, &input.database_path)?;
        let desk = crate::brokers::desk(&app)?;
        let Some(session) = current().filter(|one| one.is_running() && one.saves_into(&folder))
        else {
            return Ok(false);
        };
        let connection = open_connection_for_folder(&folder, false)?;
        let Some(source) = read_data_source(&connection)? else {
            return Ok(false);
        };
        // A replay can run in the same database.
        if !desk.is_connected(&source.broker) {
            return Ok(false);
        }
        // Everything that can be wrong is found before the prices stop.
        let (broker, watchlist) = source.to_connect(&folder)?;
        let symbols = watchlist_symbols(&connection, &watchlist)?;
        drop(connection);
        let same = !differ(
            &symbols,
            &CONNECTED_FOR.lock().unwrap_or_else(PoisonError::into_inner),
        );
        if same && !input.links_changed {
            return Ok(false);
        }
        if let Some(allowed) = desk.max_symbols_of(&broker) {
            if symbols.len() > allowed as usize {
                return Err(format!(
                    "The watchlist has {} symbols now, and this broker allows {allowed}. The live prices go on without the new ones.",
                    symbols.len()
                ));
            }
        }
        desk.disconnect();
        let until = Instant::now() + LAST_SAVE;
        while session.is_running() {
            if Instant::now() > until {
                return Err("The last prices are still being saved. Choose Connect when it is done.".to_string());
            }
            std::thread::sleep(Duration::from_millis(50));
        }
        let newest = session.last_prices().iter().map(|(_, time_us, _)| *time_us).max();
        let newest = newest.filter(|time_us| *time_us > 0);
        let mut problem = String::new();
        for once_more in 0..RENEWAL_TRIES {
            if once_more > 0 {
                std::thread::sleep(Duration::from_secs(2));
            }
            match connect(&app, &input.database_path, newest) {
                Ok(()) => return Ok(true),
                Err(reason) => problem = reason,
            }
        }
        Err(format!("The live prices could not go on with the new symbols. {problem} Choose Connect."))
    })
    .await
}

/// Keeps the hours for saving that the user has typed for an exchange. A broker
/// that is connected into this database goes by them from the next price on.
#[tauri::command]
pub async fn set_saving_hours(
    app: AppHandle,
    input: SetSavingHoursInput,
) -> AppResult<DataSourceOverview> {
    crate::ui_thread::run_off_main_thread_write(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let connection = open_connection_for_folder(&folder, false)?;
        let hours = write_hours(&connection, &folder, &input.exchange, input.hours)?;
        if feed_folder().is_some_and(|feed| same_folder(&feed.path, &named(&folder).path)) {
            crate::brokers::desk(&app)?.set_own_hours(hours);
        }
        data_source_overview(&app)
    })
    .await
}

/// Gives the open database another time zone. The other Intraday settings stay
/// as they are. The answer says why the daily files built from intraday data
/// could not be brought in line now, if so.
#[tauri::command]
pub async fn set_database_time_zone(
    app: AppHandle,
    input: SetDatabaseTimeZoneInput,
) -> AppResult<Option<String>> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let connection = open_connection_for_folder(&folder, false)?;
        let mut settings = read_intraday_settings(&connection, None)?.settings;
        settings.market_utc_offset_minutes = input.utc_offset_minutes;
        let input = SaveIntradaySettingsInput {
            version: INTRADAY_SETTINGS_VERSION,
            exchange: None,
            settings: Some(IntradaySettingsValues::from_settings(&settings)),
        };
        let pc_utc_offset_minutes = crate::runtime::pc_utc_offset_minutes();
        save_intraday_settings(&folder, &connection, &input, pc_utc_offset_minutes)
            .map(|saved| saved.daily_files_pending)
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
