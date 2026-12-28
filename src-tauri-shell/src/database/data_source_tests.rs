// Tests of the data source of a database.

use super::*;
use crate::database::intraday_settings_store::write_intraday_settings;
use crate::database::intraday_time::{IntradaySettings, SessionHours};

fn settings() -> Connection {
    let connection = Connection::open_in_memory().unwrap();
    connection
        .execute_batch(
            "CREATE TABLE settings (
               key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
             );",
        )
        .unwrap();
    connection
}

fn entries(connection: &Connection) -> i64 {
    connection
        .query_row("SELECT COUNT(*) FROM settings", [], |row| row.get(0))
        .unwrap()
}

fn watchlist() -> Option<BrokerWatchlist> {
    Some(BrokerWatchlist {
        id: 3,
        name: "Live".to_string(),
    })
}

#[test]
fn a_database_is_local_until_a_broker_is_chosen() {
    let connection = settings();
    let folder = Path::new("databases").join("Live One");
    assert_eq!(read_data_source(&connection).unwrap(), None);
    // Local again: nothing is written for it.
    write_data_source(&connection, &folder, None, None).unwrap();
    assert_eq!(entries(&connection), 0);

    write_data_source(&connection, &folder, Some("sample".into()), watchlist()).unwrap();
    let source = read_data_source(&connection).unwrap().unwrap();
    let (broker, list) = source.to_connect(&folder).unwrap();
    assert_eq!((broker.as_str(), Some(list)), ("sample", watchlist()));

    write_data_source(&connection, &folder, None, None).unwrap();
    assert_eq!(read_data_source(&connection).unwrap(), None);
    assert_eq!(entries(&connection), 0);
}

#[test]
fn a_copy_wants_the_choice_confirmed() {
    let connection = settings();
    let (first, copy) = (Path::new("a").join("Live"), Path::new("b").join("Live"));
    write_data_source(&connection, &first, Some("sample".into()), watchlist()).unwrap();
    let source = read_data_source(&connection).unwrap().unwrap();
    assert!(source.belongs_to(&first) && !source.belongs_to(&copy));
    let problem = source.to_connect(&copy).unwrap_err();
    assert!(problem.contains("copied or moved"), "{problem}");
    // The same choice again, in the copy, is the confirmation.
    write_data_source(&connection, &copy, Some("sample".into()), watchlist()).unwrap();
    let source = read_data_source(&connection).unwrap().unwrap();
    assert!(source.to_connect(&copy).is_ok());
}

#[test]
fn a_folder_has_its_own_name_and_windows_knows_no_large_letters() {
    let folder = Path::new("databases").join("Live One");
    assert_eq!(named(&folder).name, "Live One");
    assert_eq!(same_folder("E:\\Live", "e:\\live"), cfg!(windows));
    assert!(!same_folder("E:\\Live", "E:\\Live 2"));
}

#[test]
fn without_a_watchlist_nothing_is_connected() {
    let connection = settings();
    let folder = Path::new("Live");
    write_data_source(&connection, folder, Some("sample".into()), None).unwrap();
    let source = read_data_source(&connection).unwrap().unwrap();
    let problem = source.to_connect(folder).unwrap_err();
    assert!(problem.contains("Pick a watchlist"), "{problem}");
}

#[test]
fn hours_of_the_user_are_the_sessions_of_the_intraday_settings() {
    let connection = settings();
    let read = || own_hours(&connection, ["NSE", "MCX", "NSE"]).unwrap();
    // Nothing is set, so the hours of the broker count.
    assert!(read().is_empty());

    let session = |start_minute, end_minute| SessionHours {
        start_minute,
        end_minute,
    };
    let mut values = IntradaySettings::neutral(330);
    values.day_session = session(555, 945);
    write_intraday_settings(&connection, None, &values).unwrap();
    // One exchange has a copy of its own, with an evening.
    values.day_session = session(540, 1_020);
    values.night_session = session(1_020, 1_435);
    write_intraday_settings(&connection, Some("MCX"), &values).unwrap();
    let hours = read();
    assert_eq!(hours.len(), 2);
    assert_eq!(hours["NSE"].utc_offset_minutes, 330);
    assert_eq!(hours["NSE"].sessions.len(), 1);
    assert_eq!(hours["NSE"].sessions[0].end_minute, 945);
    assert_eq!(hours["MCX"].sessions[1].start_minute, 1_020);

    // A copy without a session has the hours of the broker, not of the database.
    write_intraday_settings(&connection, Some("NSE"), &IntradaySettings::neutral(330)).unwrap();
    assert!(!read().contains_key("NSE"));
}

#[test]
fn an_entry_that_cannot_be_read_counts_as_local() {
    let connection = settings();
    write_setting_value(&connection, DATA_SOURCE_KEY, "{\"broker\":4}").unwrap();
    assert_eq!(read_data_source(&connection).unwrap(), None);
}
