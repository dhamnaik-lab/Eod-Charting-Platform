// Tests of the data source of a database.

use super::*;
use crate::database::intraday_settings_store::write_intraday_settings;
use crate::database::intraday_time::IntradaySettings;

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
fn only_other_symbols_need_a_new_connection() {
    let list = |names: &[&str]| -> Vec<LiveSymbolV1> {
        let named = names.iter().map(|name| LiveSymbolV1 {
            exchange: "NSE".to_string(),
            symbol: (*name).to_string(),
        });
        named.collect()
    };
    assert!(!differ(&list(&["ONE", "TWO"]), &list(&["TWO", "ONE"])));
    assert!(differ(&list(&["ONE", "TWO"]), &list(&["ONE"])));
    assert!(differ(&list(&["ONE"]), &list(&["THREE"])));
}

#[test]
fn hours_that_the_user_typed_stay_until_they_are_taken_back() {
    let connection = settings();
    let folder = Path::new("Live");
    let session = |start_minute, end_minute| TradingSession {
        start_minute,
        end_minute,
    };
    let kept = || read_data_source(&connection).unwrap().unwrap().hours;
    let write = |exchange, hours| write_hours(&connection, folder, exchange, hours);
    // A local database has no entry, and gets none.
    assert_eq!(write("NSE", Some(session(555, 945))).unwrap_err(), LOCAL);
    assert_eq!(entries(&connection), 0);

    write_data_source(&connection, folder, Some("sample".into()), watchlist()).unwrap();
    let text = read_setting_value(&connection, DATA_SOURCE_KEY).unwrap();
    assert!(!text.unwrap().contains("hours"));
    write("NSE", Some(session(555, 945))).unwrap();
    // An evening may end on the next day.
    assert_eq!(write("MCX", Some(session(1_020, 60))).unwrap().len(), 2);
    for wrong in [session(555, 555), session(555, 1_440), session(1_440, 60)] {
        assert!(write("NSE", Some(wrong)).is_err());
    }
    assert_eq!(kept()["NSE"], session(555, 945));

    // Another watchlist or broker trades at the same exchanges.
    write_data_source(&connection, folder, Some("other".into()), None).unwrap();
    assert_eq!(kept().len(), 2);
    assert!(!write("NSE", None).unwrap().contains_key("NSE"));
    assert_eq!(kept().len(), 1);

    // Nothing is changed in a copy before it is confirmed.
    let copy = write_hours(&connection, Path::new("Copy"), "MCX", None);
    assert_eq!(copy.unwrap_err(), NOT_CONFIRMED);
    assert_eq!(kept().len(), 1);
}

#[test]
fn a_broker_gives_its_time_zone_only_to_a_database_without_one() {
    let connection = settings();
    let zone = || read_intraday_settings(&connection, None).unwrap().settings;
    // Its program has not run yet.
    fill_time_zone(&connection, None).unwrap();
    assert_eq!(
        (chosen_time_zone(&connection).unwrap(), entries(&connection)),
        (None, 0)
    );
    fill_time_zone(&connection, Some(330)).unwrap();
    assert_eq!(chosen_time_zone(&connection).unwrap(), Some(330));
    assert_eq!(zone(), IntradaySettings::neutral(330));

    // UTC that the user has chosen is a choice as well.
    write_intraday_settings(&connection, None, &IntradaySettings::neutral(0)).unwrap();
    fill_time_zone(&connection, Some(330)).unwrap();
    assert_eq!(chosen_time_zone(&connection).unwrap(), Some(0));
    assert_eq!(zone(), IntradaySettings::neutral(0));
}

#[test]
fn an_entry_that_cannot_be_read_counts_as_local() {
    let connection = settings();
    write_setting_value(&connection, DATA_SOURCE_KEY, "{\"broker\":4}").unwrap();
    assert_eq!(read_data_source(&connection).unwrap(), None);
}
