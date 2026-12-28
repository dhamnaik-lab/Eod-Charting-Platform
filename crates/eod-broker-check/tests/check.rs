//! A broker that keeps the rules passes, and each broken rule is found.

use std::collections::BTreeMap;
use std::fs;
use std::path::Path;
use std::time::Duration;

use eod_broker_check::{check, Finding, Outcome, Person, Wanted};
use eod_plugin_sdk::broker::{BrokerLoginFieldV1, BrokerSecretV1, BrokerSymbolV1, BrokerValuesV1};
use tempfile::TempDir;

struct Typist;

impl Person for Typist {
    fn fill_in(&mut self, _help: &str, _fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        Some(BTreeMap::from([(
            "pin".to_string(),
            BrokerSecretV1::new("4711"),
        )]))
    }

    fn open_page(&mut self, _host: &str, _address: &str) -> Result<(), String> {
        unreachable!("this broker has no page")
    }

    fn hear(&mut self, _finding: &Finding) {}
}

fn findings(mode: &str, log_in: bool) -> Vec<Finding> {
    let folder = TempDir::new().unwrap();
    let program = Path::new(env!("CARGO_BIN_EXE_wrong_broker"));
    let name = program.file_name().unwrap().to_str().unwrap();
    fs::copy(program, folder.path().join(name)).unwrap();
    fs::write(folder.path().join("mode.txt"), mode).unwrap();
    let system = if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    fs::write(
        folder.path().join("broker.json"),
        format!(
            r#"{{"id":"wrong","name":"Wrong","version":"1","publisher":"Test","contractVersion":1,"program":{{"{system}":"{name}"}},"offers":["symbols","livePrices","history"]}}"#
        ),
    )
    .unwrap();
    let wanted = Wanted {
        log_in,
        symbols: vec![BrokerSymbolV1::new("TEST", "ONE")],
        prices: Duration::from_secs(1),
    };
    check(folder.path(), &wanted, &mut Typist)
}

/// Everything passes but the one step, which says why.
fn only_fails(mode: &str, step: &str, reason: &str) {
    let findings = findings(mode, true);
    let failed: Vec<_> = findings
        .iter()
        .filter(|one| one.outcome == Outcome::Fail)
        .collect();
    assert!(
        failed.len() == 1 && failed[0].what.contains(step) && failed[0].detail.contains(reason),
        "{mode}: {findings:?}"
    );
}

#[test]
fn a_broker_that_keeps_the_rules_passes() {
    let all = findings("", true);
    assert_eq!(all.len(), 14, "{all:?}");
    assert!(
        all.iter().all(|one| one.outcome == Outcome::Pass),
        "{all:?}"
    );

    let some = findings("", false);
    assert!(
        some.iter().all(|one| one.outcome != Outcome::Fail),
        "{some:?}"
    );
    assert!(some.iter().any(|one| one.outcome == Outcome::NotChecked));
}

// One test for each rule, so that they run side by side.

#[test]
fn prices_without_a_login_is_found() {
    only_fails("needs no login", "before the login", "without a login");
}

#[test]
fn a_login_that_is_not_kept_is_found() {
    only_fails("keeps nothing", "kept login", "keeps nothing");
}

#[test]
fn a_text_with_the_pin_is_found() {
    only_fails("repeats the pin", "repeats a part", "part of the login");
}

#[test]
fn a_similar_symbol_is_found() {
    only_fails("guesses", "exact names", "ONENO-SUCH-SYMBOL");
}

#[test]
fn a_list_of_symbols_is_checked_when_there_is_one() {
    let all = findings("list", true);
    assert_eq!(all.len(), 15, "{all:?}");
    let passed = |one: &Finding| one.outcome == Outcome::Pass;
    assert!(all.iter().all(passed), "{all:?}");
    let list = all.iter().find(|one| one.what.contains("list")).unwrap();
    assert_eq!(list.detail, "2 shares, 0 indices, 0 futures, 0 options");
}

#[test]
fn a_known_symbol_that_is_not_in_the_list_is_found() {
    only_fails(
        "list without the symbol",
        "list of symbols",
        "TEST:ONE is known, but not in it",
    );
}

#[test]
fn a_code_that_is_there_twice_is_found() {
    only_fails(
        "list with a code twice",
        "list of symbols",
        "The code 1 is there twice",
    );
}

#[test]
fn a_name_that_is_there_twice_is_found() {
    only_fails(
        "list with a name twice",
        "list of symbols",
        "TEST:ONE is there twice",
    );
}

#[test]
fn a_code_that_does_not_count_is_found() {
    only_fails(
        "list whose codes do not count",
        "list of symbols",
        "does not go by the code",
    );
}

#[test]
fn a_wrong_time_zone_is_found() {
    only_fails("wrong time zone", "live prices follow", "from the future");
}

#[test]
fn a_volume_that_is_no_total_is_found() {
    only_fails(
        "volume of each trade",
        "live prices follow",
        "became smaller",
    );
}

#[test]
fn a_bar_outside_the_period_is_found() {
    only_fails(
        "ignores the period",
        "1-minute history",
        "outside the period",
    );
}

#[test]
fn a_line_that_is_no_message_is_found() {
    only_fails("prints a word", "message is valid", "1 lines");
}

#[test]
fn a_program_that_does_not_stop_is_found() {
    only_fails("does not stop", "ends by itself", "3 seconds");
}

#[test]
fn a_folder_that_is_no_plugin_is_refused() {
    let folder = TempDir::new().unwrap();
    let wanted = Wanted {
        log_in: false,
        symbols: Vec::new(),
        prices: Duration::from_secs(1),
    };
    let findings = check(folder.path(), &wanted, &mut Typist);
    assert_eq!(findings.len(), 1);
    assert_eq!(findings[0].outcome, Outcome::Fail);
}
