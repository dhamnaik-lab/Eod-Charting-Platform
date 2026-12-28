//! A plugin made with the kit, as the app and the checking tool run it.

use std::collections::BTreeMap;
use std::fs;
use std::io::{Read, Write};
use std::net::TcpStream;
use std::path::Path;
use std::process::{Command, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use eod_broker_check::{check, Finding, Outcome, Person, Wanted};
use eod_broker_kit::broker::{BrokerLoginFieldV1, BrokerSecretV1, BrokerSymbolV1, BrokerValuesV1};
use tempfile::TempDir;

/// Types the same value into every field but the one-time password.
struct Typist(&'static str);

impl Person for Typist {
    fn fill_in(&mut self, _help: &str, fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        let mut values = BTreeMap::new();
        for field in fields {
            let value = if field.name == "code" {
                "123456"
            } else {
                self.0
            };
            values.insert(field.name.clone(), BrokerSecretV1::new(value));
        }
        Some(values)
    }

    /// The browser: it asks for the page, and stays until it has the answer.
    fn open_page(&mut self, host: &str, address: &str) -> Result<(), String> {
        let path = address.split_once(host).unwrap().1.to_string();
        let mut page = TcpStream::connect(host).unwrap();
        write!(page, "GET {path} HTTP/1.1\r\nHost: {host}\r\n\r\n").unwrap();
        thread::spawn(move || page.read_to_end(&mut Vec::new()));
        Ok(())
    }

    fn hear(&mut self, _finding: &Finding) {}
}

fn findings(pin: &'static str, symbol: &str) -> Vec<Finding> {
    let folder = TempDir::new().unwrap();
    let program = Path::new(env!("CARGO_BIN_EXE_small_broker"));
    let name = program.file_name().unwrap().to_str().unwrap();
    fs::copy(program, folder.path().join(name)).unwrap();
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
            r#"{{"id":"small","name":"Small","version":"1","publisher":"Test","contractVersion":1,"program":{{"{system}":"{name}"}},"offers":["symbols","livePrices","history"]}}"#
        ),
    )
    .unwrap();
    let wanted = Wanted {
        log_in: true,
        symbols: vec![BrokerSymbolV1::new("TEST", symbol)],
        prices: Duration::from_secs(3),
    };
    check(folder.path(), &wanted, &mut Typist(pin))
}

#[test]
fn a_plugin_made_with_the_kit_keeps_every_rule() {
    let all = findings("4711", "ONE");
    assert_eq!(all.len(), 15, "{all:?}");
    // In several messages, because one may have 1,000.
    let list = all.iter().find(|one| one.what.contains("list")).unwrap();
    assert_eq!(list.detail, "1 shares, 0 indices, 2499 futures, 0 options");
    assert!(
        all.iter().all(|one| one.outcome == Outcome::Pass),
        "{all:?}"
    );
    // More than fit into one message, so they came in parts.
    let minutes = all.iter().find(|one| one.what.contains("1-minute"));
    assert_eq!(minutes.unwrap().detail, "10080 bars");
}

#[test]
fn a_login_page_in_the_browser_works() {
    let all = findings("page", "ONE");
    assert!(
        all.iter().all(|one| one.outcome == Outcome::Pass),
        "{all:?}"
    );
}

#[test]
fn a_refused_login_is_said_and_keeps_nothing() {
    let all = findings("0000", "ONE");
    let last = all.last().unwrap();
    assert_eq!(last.outcome, Outcome::Fail);
    assert_eq!(last.detail, "The PIN is wrong.");
}

/// Whether the program ends in the 3 seconds that the app gives it, while its
/// broker does not answer.
fn ends_while_the_broker_hangs(last_word: &str) -> bool {
    let mut program = Command::new(env!("CARGO_BIN_EXE_small_broker"))
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .spawn()
        .unwrap();
    let mut input = program.stdin.take().unwrap();
    let find =
        r#"{"type":"findSymbols","requestId":1,"symbols":[{"exchange":"TEST","symbol":"HANG"}]}"#;
    write!(input, "{find}\n{last_word}").unwrap();
    drop(input);
    let until = Instant::now() + Duration::from_secs(3);
    while Instant::now() < until {
        if program.try_wait().unwrap().is_some() {
            return true;
        }
        thread::sleep(Duration::from_millis(20));
    }
    program.kill().unwrap();
    program.wait().unwrap();
    false
}

#[test]
fn a_program_ends_although_its_broker_does_not_answer() {
    assert!(ends_while_the_broker_hangs("{\"type\":\"stop\"}\n"));
    // The app was killed: its end of the line is gone without a word.
    assert!(ends_while_the_broker_hangs(""));
}
