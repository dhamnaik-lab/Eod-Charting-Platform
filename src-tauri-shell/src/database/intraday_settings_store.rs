// Stored Intraday settings (IEOD-01, phase I6).
//
// Design: docs/plans/2026-12-18_IST_INTRADAY_TICK_TO_EOD_DESIGN.md, sections
// 5.1 and 5.2.
//
// The settings belong to the database. An exchange name can carry its own
// copy, which then replaces the database's settings for its symbols (D8). An
// exchange name is only the label typed at import; nothing here attaches a
// meaning to it, and no market's hours are built in.
//
// A database without stored settings shows 24 hours with no session, on the
// market time zone chosen at the first intraday import, or on UTC when none
// was chosen yet.

use std::path::Path;
use std::sync::atomic::AtomicBool;

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};

use super::intraday_bar_refresh::refresh_intraday_bars_with_stored_settings;
use super::intraday_daily_build::DailyBarClock;
use super::intraday_store::INTRADAY_MARKET_TIME_ZONE_KEY;
use super::intraday_tick_csv::{normalize_name, validate_exchange};
use super::intraday_time::{
    format_session_minute, format_utc_offset, parse_session_minute, parse_utc_offset, BarTimeShows,
    DailyBarsUse, DailyChartsRead, IntradaySettings, SessionFilter, SessionHours, Weekday,
};
use super::settings::{read_setting_value, write_setting_value};

/// The version of the settings contract and of the stored text.
pub const INTRADAY_SETTINGS_VERSION: u32 = 1;
/// The settings key of the database's own Intraday settings.
pub const INTRADAY_SETTINGS_KEY: &str = "intraday.settings.v1";
/// The start of the settings key of one exchange name's settings. The
/// exchange name follows it.
pub const INTRADAY_EXCHANGE_SETTINGS_KEY_PREFIX: &str = "intraday.settings.v1.exchange.";

/// The settings as they travel to the desktop bridge and as they are stored:
/// plain text and whole numbers only.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradaySettingsValues {
    /// `show24Hours`, `daySessionOnly`, `nightSessionOnly` or
    /// `dayAndNightSessions`.
    pub filtering: String,
    pub filter_weekends: bool,
    /// `HH:MM` on the market's clock. `00:00` to `00:00` is "not set".
    pub day_session_start: String,
    pub day_session_end: String,
    pub night_session_start: String,
    pub night_session_end: String,
    /// `exchangeTime`, `localTime` or `sessionTimes`.
    pub daily_bars_use: String,
    /// `monday` to `sunday`.
    pub first_day_of_week: String,
    /// An offset from UTC such as `+05:30`. Text, so a zone name can replace
    /// the offset later without a change of format (D9).
    pub market_time_zone: String,
    /// `dailyFileWhenPresent` or `alwaysIntraday`.
    pub daily_charts_read: String,
    /// `start` or `end`.
    pub bar_time_shows: String,
}

fn pick<T: Copy>(label: &str, text: &str, choices: &[(&str, T)]) -> Result<T, String> {
    choices
        .iter()
        .find(|(name, _)| *name == text)
        .map(|(_, value)| *value)
        .ok_or_else(|| format!("Unknown {label} choice {text:?}."))
}

fn name_of<T: Copy + PartialEq>(value: T, choices: &[(&'static str, T)]) -> &'static str {
    choices
        .iter()
        .find(|(_, choice)| *choice == value)
        .map(|(name, _)| *name)
        .unwrap_or("")
}

const FILTERS: [(&str, SessionFilter); 4] = [
    ("show24Hours", SessionFilter::Show24Hours),
    ("daySessionOnly", SessionFilter::DaySessionOnly),
    ("nightSessionOnly", SessionFilter::NightSessionOnly),
    ("dayAndNightSessions", SessionFilter::DayAndNightSessions),
];
const DAILY_BARS_USES: [(&str, DailyBarsUse); 3] = [
    ("exchangeTime", DailyBarsUse::ExchangeTime),
    ("localTime", DailyBarsUse::LocalTime),
    ("sessionTimes", DailyBarsUse::SessionTimes),
];
const WEEKDAYS: [(&str, Weekday); 7] = [
    ("monday", Weekday::Monday),
    ("tuesday", Weekday::Tuesday),
    ("wednesday", Weekday::Wednesday),
    ("thursday", Weekday::Thursday),
    ("friday", Weekday::Friday),
    ("saturday", Weekday::Saturday),
    ("sunday", Weekday::Sunday),
];
const DAILY_CHARTS_READS: [(&str, DailyChartsRead); 2] = [
    (
        "dailyFileWhenPresent",
        DailyChartsRead::DailyFileWhenPresent,
    ),
    ("alwaysIntraday", DailyChartsRead::AlwaysIntraday),
];
const BAR_TIME_SHOWS: [(&str, BarTimeShows); 2] =
    [("start", BarTimeShows::Start), ("end", BarTimeShows::End)];

impl IntradaySettingsValues {
    pub fn from_settings(settings: &IntradaySettings) -> IntradaySettingsValues {
        IntradaySettingsValues {
            filtering: name_of(settings.filtering, &FILTERS).to_string(),
            filter_weekends: settings.filter_weekends,
            day_session_start: format_session_minute(settings.day_session.start_minute),
            day_session_end: format_session_minute(settings.day_session.end_minute),
            night_session_start: format_session_minute(settings.night_session.start_minute),
            night_session_end: format_session_minute(settings.night_session.end_minute),
            daily_bars_use: name_of(settings.daily_bars_use, &DAILY_BARS_USES).to_string(),
            first_day_of_week: name_of(settings.first_day_of_week, &WEEKDAYS).to_string(),
            market_time_zone: format_utc_offset(settings.market_utc_offset_minutes),
            daily_charts_read: name_of(settings.daily_charts_read, &DAILY_CHARTS_READS).to_string(),
            bar_time_shows: name_of(settings.bar_time_shows, &BAR_TIME_SHOWS).to_string(),
        }
    }

    /// The checked settings. Every rule of `IntradaySettings::validate` holds
    /// for what this returns.
    pub fn to_settings(&self) -> Result<IntradaySettings, String> {
        let settings = IntradaySettings {
            filtering: pick("Filtering", &self.filtering, &FILTERS)?,
            filter_weekends: self.filter_weekends,
            day_session: SessionHours {
                start_minute: parse_session_minute(&self.day_session_start)?,
                end_minute: parse_session_minute(&self.day_session_end)?,
            },
            night_session: SessionHours {
                start_minute: parse_session_minute(&self.night_session_start)?,
                end_minute: parse_session_minute(&self.night_session_end)?,
            },
            daily_bars_use: pick("\"Daily bars use\"", &self.daily_bars_use, &DAILY_BARS_USES)?,
            first_day_of_week: pick("first day of week", &self.first_day_of_week, &WEEKDAYS)?,
            market_utc_offset_minutes: parse_utc_offset(&self.market_time_zone)?,
            daily_charts_read: pick(
                "\"Daily charts read\"",
                &self.daily_charts_read,
                &DAILY_CHARTS_READS,
            )?,
            bar_time_shows: pick("\"Bar time shows\"", &self.bar_time_shows, &BAR_TIME_SHOWS)?,
        };
        settings.validate()?;
        Ok(settings)
    }
}

/// Where the settings a symbol uses come from.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum IntradaySettingsSource {
    /// Nothing is stored: 24 hours, no session.
    Default,
    /// The database's own settings.
    Database,
    /// The exchange name's own copy.
    Exchange,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredIntradaySettings {
    pub settings: IntradaySettings,
    pub source: IntradaySettingsSource,
}

fn exchange_key(exchange: &str) -> Result<String, String> {
    let exchange = normalize_name(exchange);
    validate_exchange(&exchange)?;
    Ok(format!("{INTRADAY_EXCHANGE_SETTINGS_KEY_PREFIX}{exchange}"))
}

fn parse_stored(text: &str, whose: &str) -> Result<IntradaySettings, String> {
    serde_json::from_str::<IntradaySettingsValues>(text)
        .map_err(|error| error.to_string())
        .and_then(|values| values.to_settings())
        .map_err(|error| format!("The stored Intraday settings of {whose} cannot be read. {error}"))
}

fn read_database_settings(connection: &Connection) -> Result<StoredIntradaySettings, String> {
    if let Some(text) = read_setting_value(connection, INTRADAY_SETTINGS_KEY)? {
        return Ok(StoredIntradaySettings {
            settings: parse_stored(&text, "the database")?,
            source: IntradaySettingsSource::Database,
        });
    }
    let offset_minutes = match read_setting_value(connection, INTRADAY_MARKET_TIME_ZONE_KEY)? {
        Some(text) => parse_utc_offset(&text)
            .map_err(|error| format!("The stored market time zone cannot be read. {error}"))?,
        None => 0,
    };
    Ok(StoredIntradaySettings {
        settings: IntradaySettings::neutral(offset_minutes),
        source: IntradaySettingsSource::Default,
    })
}

/// The settings the symbols of `exchange` use: the exchange name's own copy
/// when it has one, else the database's. `None` reads the database's.
pub fn read_intraday_settings(
    connection: &Connection,
    exchange: Option<&str>,
) -> Result<StoredIntradaySettings, String> {
    if let Some(exchange) = exchange {
        let key = exchange_key(exchange)?;
        if let Some(text) = read_setting_value(connection, &key)? {
            return Ok(StoredIntradaySettings {
                settings: parse_stored(&text, &format!("exchange {}", normalize_name(exchange)))?,
                source: IntradaySettingsSource::Exchange,
            });
        }
    }
    read_database_settings(connection)
}

/// Stores the database's settings (`exchange` is `None`) or one exchange
/// name's own copy. Nothing in a tick file or a 1-minute bar file changes.
pub fn write_intraday_settings(
    connection: &Connection,
    exchange: Option<&str>,
    settings: &IntradaySettings,
) -> Result<(), String> {
    settings.validate()?;
    let text = serde_json::to_string(&IntradaySettingsValues::from_settings(settings))
        .map_err(|error| error.to_string())?;
    match exchange {
        Some(exchange) => write_setting_value(connection, &exchange_key(exchange)?, &text),
        None => {
            write_setting_value(connection, INTRADAY_SETTINGS_KEY, &text)?;
            // The import asks for this key to know whether a market time zone
            // was chosen, so it follows the database's settings.
            write_setting_value(
                connection,
                INTRADAY_MARKET_TIME_ZONE_KEY,
                &format_utc_offset(settings.market_utc_offset_minutes),
            )
        }
    }
}

/// Removes one exchange name's own copy, so its symbols use the database's
/// settings again. Returns whether there was a copy.
pub fn clear_exchange_intraday_settings(
    connection: &Connection,
    exchange: &str,
) -> Result<bool, String> {
    let key = exchange_key(exchange)?;
    connection
        .execute("DELETE FROM settings WHERE key = ?", params![key])
        .map(|removed| removed > 0)
        .map_err(|error| error.to_string())
}

/// The exchange names that carry their own copy of the settings, sorted.
pub fn exchanges_with_intraday_settings(connection: &Connection) -> Result<Vec<String>, String> {
    let mut statement = connection
        .prepare("SELECT key FROM settings WHERE substr(key, 1, ?) = ? ORDER BY key")
        .map_err(|error| error.to_string())?;
    let prefix_length = INTRADAY_EXCHANGE_SETTINGS_KEY_PREFIX.len() as i64;
    let rows = statement
        .query_map(
            params![prefix_length, INTRADAY_EXCHANGE_SETTINGS_KEY_PREFIX],
            |row| row.get::<_, String>(0),
        )
        .map_err(|error| error.to_string())?;
    let mut names = Vec::new();
    for key in rows {
        let key = key.map_err(|error| error.to_string())?;
        names.push(key[INTRADAY_EXCHANGE_SETTINGS_KEY_PREFIX.len()..].to_string());
    }
    Ok(names)
}

/// The clock that cuts the bars of `exchange` into days and decides which of
/// them a chart shows. `pc_utc_offset_minutes` is used only by "local time".
pub fn stored_daily_bar_clock(
    connection: &Connection,
    exchange: &str,
    pc_utc_offset_minutes: i16,
) -> Result<DailyBarClock, String> {
    Ok(DailyBarClock {
        settings: read_intraday_settings(connection, Some(exchange))?.settings,
        pc_utc_offset_minutes,
    })
}

// ---------------------------------------------------------------------------
// The desktop contract of the Intraday settings dialog
// ---------------------------------------------------------------------------

/// Asks for the settings of the database (`exchange` is `None`) or of the
/// symbols of one exchange name.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct IntradaySettingsInput {
    pub version: u32,
    #[serde(default)]
    pub exchange: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntradaySettingsResult {
    pub version: u32,
    /// The exchange name asked for, as stored. `None` for the database.
    pub exchange: Option<String>,
    pub source: IntradaySettingsSource,
    pub settings: IntradaySettingsValues,
    /// The exchange names that carry their own copy of the settings.
    pub exchanges_with_own_settings: Vec<String>,
    /// The PC's offset from UTC in minutes, which "local time" uses.
    pub pc_utc_offset_minutes: i16,
}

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

fn check_version(version: u32) -> Result<(), String> {
    if version == INTRADAY_SETTINGS_VERSION {
        Ok(())
    } else {
        Err("Unsupported Intraday settings version.".to_string())
    }
}

fn normalized_exchange(exchange: Option<&str>) -> Result<Option<String>, String> {
    match exchange {
        None => Ok(None),
        Some(exchange) => {
            let exchange = normalize_name(exchange);
            validate_exchange(&exchange)?;
            Ok(Some(exchange))
        }
    }
}

/// Reads the settings for the dialog. Nothing is written.
pub fn get_intraday_settings(
    connection: &Connection,
    input: &IntradaySettingsInput,
    pc_utc_offset_minutes: i16,
) -> Result<IntradaySettingsResult, String> {
    check_version(input.version)?;
    let exchange = normalized_exchange(input.exchange.as_deref())?;
    let stored = read_intraday_settings(connection, exchange.as_deref())?;
    Ok(IntradaySettingsResult {
        version: INTRADAY_SETTINGS_VERSION,
        exchange,
        source: stored.source,
        settings: IntradaySettingsValues::from_settings(&stored.settings),
        exchanges_with_own_settings: exchanges_with_intraday_settings(connection)?,
        pc_utc_offset_minutes,
    })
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
    fn a_database_with_nothing_stored_shows_24_hours_on_utc() {
        let connection = database();
        let stored = read_intraday_settings(&connection, None).unwrap();
        assert_eq!(stored.source, IntradaySettingsSource::Default);
        assert_eq!(stored.settings, IntradaySettings::neutral(0));
        let of_exchange = read_intraday_settings(&connection, Some("any")).unwrap();
        assert_eq!(of_exchange, stored);
    }

    #[test]
    fn the_time_zone_of_the_first_import_is_the_default_market_time_zone() {
        let connection = database();
        write_setting_value(&connection, INTRADAY_MARKET_TIME_ZONE_KEY, "+05:30").unwrap();
        let stored = read_intraday_settings(&connection, Some("X")).unwrap();
        assert_eq!(stored.source, IntradaySettingsSource::Default);
        assert_eq!(stored.settings, IntradaySettings::neutral(330));
    }

    #[test]
    fn every_setting_comes_back_as_it_was_stored() {
        let connection = database();
        write_intraday_settings(&connection, None, &sessions()).unwrap();
        let stored = read_intraday_settings(&connection, None).unwrap();
        assert_eq!(stored.source, IntradaySettingsSource::Database);
        assert_eq!(stored.settings, sessions());
        // The import's own key follows the database's market time zone.
        assert_eq!(
            read_setting_value(&connection, INTRADAY_MARKET_TIME_ZONE_KEY).unwrap(),
            Some("-05:00".to_string())
        );
    }

    #[test]
    fn an_exchange_name_can_carry_its_own_copy() {
        let connection = database();
        write_intraday_settings(&connection, None, &IntradaySettings::neutral(330)).unwrap();
        write_intraday_settings(&connection, Some(" crypto "), &sessions()).unwrap();

        let own = read_intraday_settings(&connection, Some("CRYPTO")).unwrap();
        assert_eq!(own.source, IntradaySettingsSource::Exchange);
        assert_eq!(own.settings, sessions());
        let other = read_intraday_settings(&connection, Some("OTHER")).unwrap();
        assert_eq!(other.source, IntradaySettingsSource::Database);
        assert_eq!(other.settings, IntradaySettings::neutral(330));
        // An exchange's copy never changes the database's market time zone.
        assert_eq!(
            read_setting_value(&connection, INTRADAY_MARKET_TIME_ZONE_KEY).unwrap(),
            Some("+05:30".to_string())
        );
        assert_eq!(
            exchanges_with_intraday_settings(&connection).unwrap(),
            vec!["CRYPTO".to_string()]
        );

        assert!(clear_exchange_intraday_settings(&connection, "crypto").unwrap());
        assert!(!clear_exchange_intraday_settings(&connection, "crypto").unwrap());
        let back = read_intraday_settings(&connection, Some("CRYPTO")).unwrap();
        assert_eq!(back.source, IntradaySettingsSource::Database);
        assert!(exchanges_with_intraday_settings(&connection)
            .unwrap()
            .is_empty());
    }

    #[test]
    fn settings_that_break_a_rule_are_not_stored() {
        let connection = database();
        let mut wrong = IntradaySettings::neutral(0);
        wrong.filtering = SessionFilter::DaySessionOnly;
        assert!(write_intraday_settings(&connection, None, &wrong).is_err());
        assert!(write_intraday_settings(&connection, Some("X"), &wrong).is_err());
        assert_eq!(
            read_setting_value(&connection, INTRADAY_SETTINGS_KEY).unwrap(),
            None
        );
        assert!(write_intraday_settings(&connection, Some(""), &sessions()).is_err());
    }

    #[test]
    fn the_bridge_form_is_checked_field_by_field() {
        let values = IntradaySettingsValues::from_settings(&sessions());
        assert_eq!(values.filtering, "dayAndNightSessions");
        assert_eq!(values.day_session_start, "09:00");
        assert_eq!(values.night_session_end, "02:00");
        assert_eq!(values.daily_bars_use, "sessionTimes");
        assert_eq!(values.first_day_of_week, "sunday");
        assert_eq!(values.market_time_zone, "-05:00");
        assert_eq!(values.daily_charts_read, "alwaysIntraday");
        assert_eq!(values.bar_time_shows, "end");
        assert_eq!(values.to_settings(), Ok(sessions()));

        let change = |edit: fn(&mut IntradaySettingsValues)| {
            let mut changed = IntradaySettingsValues::from_settings(&sessions());
            edit(&mut changed);
            changed.to_settings()
        };
        assert!(change(|values| values.filtering = "rth".to_string()).is_err());
        assert!(change(|values| values.day_session_start = "9:00".to_string()).is_err());
        assert!(change(|values| values.market_time_zone = "+05:20".to_string()).is_err());
        assert!(change(|values| values.first_day_of_week = "Monday".to_string()).is_err());
        assert!(change(|values| values.bar_time_shows = "middle".to_string()).is_err());
        // The day session must not overlap the night session.
        assert!(change(|values| values.day_session_end = "19:00".to_string()).is_err());
    }

    #[test]
    fn stored_text_that_was_changed_by_hand_is_refused_with_its_owner() {
        let connection = database();
        write_setting_value(&connection, INTRADAY_SETTINGS_KEY, "{\"filtering\":1}").unwrap();
        let error = read_intraday_settings(&connection, None).unwrap_err();
        assert!(error.contains("of the database"), "{error}");
        write_setting_value(
            &connection,
            &format!("{INTRADAY_EXCHANGE_SETTINGS_KEY_PREFIX}X"),
            "not json",
        )
        .unwrap();
        let error = read_intraday_settings(&connection, Some("x")).unwrap_err();
        assert!(error.contains("of exchange X"), "{error}");
    }

    #[test]
    fn the_clock_of_an_exchange_uses_its_settings_and_the_pc_offset() {
        let connection = database();
        write_intraday_settings(&connection, Some("X"), &sessions()).unwrap();
        let clock = stored_daily_bar_clock(&connection, "x", 330).unwrap();
        assert_eq!(clock.settings, sessions());
        assert_eq!(clock.pc_utc_offset_minutes, 330);
        let other = stored_daily_bar_clock(&connection, "Y", -60).unwrap();
        assert_eq!(other.settings, IntradaySettings::neutral(0));
        assert_eq!(other.pc_utc_offset_minutes, -60);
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
