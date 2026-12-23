// Tests of the live feed's requests (scanner roadmap, phase 9).

use super::*;
use crate::database::live_tick_join::tests::database;
use crate::database::settings::write_setting_value;

fn input() -> StartLiveReplayInput {
    serde_json::from_value(serde_json::json!({
        "version": 1,
        "exchange": " nse ",
        "symbols": ["abc", "ABC", "xyz"],
        "day": "20261001",
        "speed": "10x",
        "saveAsExchange": "replay",
    }))
    .unwrap()
}

#[test]
fn a_replay_request_is_brought_into_the_form_names_are_stored_in() {
    let database = database();
    let request = replay_request(&database.connection, &input(), 60).unwrap();
    assert_eq!(
        request,
        ReplayRequest {
            exchange: "NSE".to_string(),
            symbols: vec!["ABC".to_string(), "XYZ".to_string()],
            day_number: 20_727,
            speed: ReplaySpeed::TenTimes,
            save_as_exchange: "REPLAY".to_string(),
            // The database has no market time zone yet.
            utc_offset_minutes: 60,
        }
    );
    write_setting_value(
        &database.connection,
        INTRADAY_MARKET_TIME_ZONE_KEY,
        "+05:30",
    )
    .unwrap();
    let request = replay_request(&database.connection, &input(), 60).unwrap();
    assert_eq!(request.utc_offset_minutes, 330);
}

#[test]
fn a_wrong_replay_request_is_refused() {
    let database = database();
    type Change = fn(&mut StartLiveReplayInput);
    let changes: [Change; 7] = [
        |input| input.version = 2,
        |input| input.exchange = String::new(),
        |input| input.save_as_exchange = "A/B".to_string(),
        |input| input.symbols = vec![String::new()],
        |input| input.day = "20261301".to_string(),
        |input| input.day = "2026-10-01".to_string(),
        |input| input.day = "+2026100".to_string(),
    ];
    for change in changes {
        let mut wrong = input();
        change(&mut wrong);
        assert!(replay_request(&database.connection, &wrong, 0).is_err());
    }
    let unknown = serde_json::json!({ "version": 1, "more": true });
    assert!(serde_json::from_value::<LiveFeedInput>(unknown).is_err());
}

#[test]
fn waiting_logs_are_counted_and_nothing_is_created() {
    let database = database();
    let overview = overview(Some(database.root())).unwrap();
    assert_eq!((overview.waiting_logs, overview.waiting_log_bytes), (0, 0));
    assert!(!database.root().join("intraday").exists());
    let folder = database.root().join("intraday").join("live_log");
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::write(folder.join("1.tlg"), [0u8; 40]).unwrap();
    std::fs::write(folder.join("0.tlg.damaged"), [0u8; 40]).unwrap();
    std::fs::write(folder.join("in-use.lock"), []).unwrap();
    assert_eq!(waiting_logs(database.root()).unwrap(), (1, 40));
}
