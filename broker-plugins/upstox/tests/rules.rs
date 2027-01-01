//! The checking tool with this plugin: the real one without a login, and then
//! one with a simulated Upstox. `scripts/Check-TickAnvil-BrokerPlugin.ps1` does
//! the same with your login.

// The other test uses more of it.
#[allow(dead_code)]
mod support;

use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::thread;
use std::time::Duration;

use eod_broker_check::{check, Finding, Outcome, Person, Wanted};
use eod_broker_kit::broker::{BrokerLoginFieldV1, BrokerSecretV1, BrokerSymbolV1, BrokerValuesV1};
use support::{candles, now_ms, say, values, Play, Upstox, LIVE, NIFTY, RELIANCE};
use support::{RELIANCE_BSE, TOKEN};

struct Typist;

impl Person for Typist {
    fn fill_in(&mut self, _help: &str, fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        let typed = fields.iter().map(|field| {
            assert_eq!(field.name, "token");
            (field.name.clone(), BrokerSecretV1::new(TOKEN))
        });
        Some(typed.collect())
    }

    fn open_page(&mut self, _host: &str, _address: &str) -> Result<(), String> {
        Err("There is no page.".to_string())
    }

    fn hear(&mut self, _finding: &Finding) {}
}

fn findings(program: &str, symbols: &[(&str, &str)]) -> Vec<Finding> {
    let folder = tempfile::TempDir::new().unwrap();
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("broker.json");
    fs::copy(manifest, folder.path().join("broker.json")).unwrap();
    // Always under the real name, which `broker.json` has.
    let real = Path::new(env!("CARGO_BIN_EXE_eod-broker-upstox"));
    fs::copy(program, folder.path().join(real.file_name().unwrap())).unwrap();
    let wanted = Wanted {
        log_in: !symbols.is_empty(),
        symbols: symbols
            .iter()
            .map(|(exchange, symbol)| BrokerSymbolV1::new(*exchange, *symbol))
            .collect(),
        prices: Duration::from_secs(3),
    };
    check(folder.path(), &wanted, &mut Typist)
}

#[test]
fn it_keeps_the_rules_that_need_no_login() {
    let findings = findings(env!("CARGO_BIN_EXE_eod-broker-upstox"), &[]);
    let failed = |one: &Finding| one.outcome == Outcome::Fail;
    assert!(!findings.iter().any(failed), "{findings:?}");
}

#[test]
fn it_keeps_every_rule_with_a_simulated_upstox() {
    let upstox = Upstox::start(Play {
        live: Arc::new(|socket| {
            for round in 1.. {
                let time = now_ms();
                let prices = [
                    (RELIANCE, 1234.05, round * 100, time),
                    (RELIANCE_BSE, 1234.10, round * 10, time),
                    (NIFTY, 26001.0 + (round % 100) as f64 / 100.0, 0, time),
                ];
                if !say(socket, values(LIVE, &prices)) {
                    return;
                }
                thread::sleep(Duration::from_millis(200));
            }
        }),
        // The first moment of the last day of each part. Today has nothing yet.
        history: Box::new(|wanted| {
            let parts: Vec<_> = wanted.split('/').collect();
            match parts[..] {
                [_, _, _, last, _] => (200, candles(&[&format!("{last}T00:00:00+05:30")])),
                _ => (200, candles(&[])),
            }
        }),
        ..Play::default()
    });
    std::env::set_var("UPSTOX_SIMULATED", upstox.port());
    let symbols = [
        ("NSE", "RELIANCE"),
        ("BSE", "RELIANCE"),
        ("NSE_INDEX", "NIFTY"),
    ];
    let all = findings(env!("CARGO_BIN_EXE_upstox_simulated"), &symbols);
    for one in &all {
        assert_ne!(one.outcome, Outcome::Fail, "{one:?}");
        if one.what.contains("history") {
            assert_eq!(one.outcome, Outcome::Pass, "{one:?}");
        }
    }
    // Also what comes after the history: valid messages, no secret in a text,
    // and the end of the program.
    assert_eq!(all.len(), 15, "{all:?}");
}
