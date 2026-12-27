//! The checking tool with this plugin: first without a login, and then with a
//! simulated DhamTaHub-X. `scripts/Check-EOD-BrokerPlugin.ps1` does the same
//! with the real one.

// The other test uses more of it.
#[allow(dead_code)]
mod support;

use std::fs;
use std::io::Write;
use std::path::Path;
use std::thread;
use std::time::Duration;

use eod_broker_check::{check, Finding, Outcome, Person, Wanted};
use eod_broker_kit::broker::{BrokerLoginFieldV1, BrokerSecretV1, BrokerSymbolV1, BrokerValuesV1};
use support::{now, price_line, status_line, Hub, Play, KEY};

/// Types the key, and the port of the simulated DhamTaHub-X.
struct Typist(u16);

impl Person for Typist {
    fn fill_in(&mut self, _help: &str, fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        let names: Vec<_> = fields.iter().map(|field| field.name.as_str()).collect();
        assert_eq!(names, ["key", "port"]);
        assert!(fields[0].secret);
        Some(BrokerValuesV1::from([
            ("key".to_string(), BrokerSecretV1::new(KEY)),
            ("port".to_string(), BrokerSecretV1::new(self.0.to_string())),
        ]))
    }

    fn open_page(&mut self, _host: &str, _address: &str) -> Result<(), String> {
        Err("There is no page.".to_string())
    }

    fn hear(&mut self, _finding: &Finding) {}
}

fn findings(port: u16, symbols: &[(&str, &str)]) -> Vec<Finding> {
    let folder = tempfile::TempDir::new().unwrap();
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("broker.json");
    fs::copy(manifest, folder.path().join("broker.json")).unwrap();
    let program = Path::new(env!("CARGO_BIN_EXE_eod-broker-dhamtahub-x"));
    fs::copy(program, folder.path().join(program.file_name().unwrap())).unwrap();
    let wanted = Wanted {
        log_in: !symbols.is_empty(),
        symbols: symbols
            .iter()
            .map(|(exchange, symbol)| BrokerSymbolV1 {
                exchange: exchange.to_string(),
                symbol: symbol.to_string(),
            })
            .collect(),
        prices: Duration::from_secs(3),
    };
    check(folder.path(), &wanted, &mut Typist(port))
}

#[test]
fn it_keeps_the_rules_that_need_no_login() {
    let findings = findings(0, &[]);
    let failed = |one: &Finding| one.outcome == Outcome::Fail;
    assert!(!findings.iter().any(failed), "{findings:?}");
}

#[test]
fn it_keeps_every_rule_with_a_simulated_dhamtahub_x() {
    let minute = now() / 60 * 60;
    // Also the minute in which the period ends, which does not belong to it.
    let bars: Vec<_> = (0..=20)
        .rev()
        .map(|back| {
            let time = support::time::india_text(minute - back * 60);
            format!(r#"["{time}+05:30",1234.05,1236,1233.5,1235.15,900,0]"#)
        })
        .collect();
    let hub = Hub::start(Play {
        live: Box::new(|visitor| {
            let _ = visitor.write_all(status_line(true).as_bytes());
            for round in 1.. {
                let lines = price_line("RELIANCE", now(), "1234.05", round * 100)
                    + &price_line("M-M", now(), "3100.5", round * 10)
                    + &price_line("NIFTY", now(), "26001.15", 0);
                if visitor.write_all(lines.as_bytes()).is_err() {
                    return;
                }
                thread::sleep(Duration::from_millis(200));
            }
        }),
        history: format!(r#"{{"bars":[{}]}}"#, bars.join(",")),
        ..Play::default()
    });
    let symbols = [("NSE", "RELIANCE"), ("NSE", "M&M"), ("NSE_INDEX", "NIFTY")];
    let all = findings(hub.port, &symbols);
    assert_eq!(all.len(), 14, "{all:?}");
    let passed = |one: &Finding| one.outcome == Outcome::Pass;
    assert!(all.iter().all(passed), "{all:?}");
}
