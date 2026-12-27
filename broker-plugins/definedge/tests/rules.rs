//! The checking tool with this plugin: the real one without a login, and then
//! one with a simulated Definedge. `scripts/Check-EOD-BrokerPlugin.ps1` does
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
use support::{now, say, Definedge, Play, CODE, SECRET, TOKEN};

struct Typist;

impl Person for Typist {
    fn fill_in(&mut self, _help: &str, fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        let value = |field: &BrokerLoginFieldV1| match field.name.as_str() {
            "apiToken" => TOKEN,
            "apiSecret" => SECRET,
            "code" => CODE,
            other => panic!("{other}"),
        };
        let typed = fields
            .iter()
            .map(|field| (field.name.clone(), BrokerSecretV1::new(value(field))));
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
    let real = Path::new(env!("CARGO_BIN_EXE_eod-broker-definedge"));
    fs::copy(program, folder.path().join(real.file_name().unwrap())).unwrap();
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
    check(folder.path(), &wanted, &mut Typist)
}

#[test]
fn it_keeps_the_rules_that_need_no_login() {
    let findings = findings(env!("CARGO_BIN_EXE_eod-broker-definedge"), &[]);
    let failed = |one: &Finding| one.outcome == Outcome::Fail;
    assert!(!findings.iter().any(failed), "{findings:?}");
}

#[test]
fn it_keeps_every_rule_with_a_simulated_definedge() {
    let definedge = Definedge::start(Play {
        live: Arc::new(|socket| {
            for round in 1.. {
                let time = now();
                let prices = [
                    format!(
                        r#"{{"t":"tf","e":"NSE","tk":"2885","lp":"1234.05","v":"{}","ft":"{time}"}}"#,
                        round * 100
                    ),
                    format!(
                        r#"{{"t":"tf","e":"BSE","tk":"500325","lp":"1234.10","v":"{}","ft":"{time}"}}"#,
                        round * 10
                    ),
                    format!(
                        r#"{{"t":"tf","e":"NSE","tk":"26000","lp":"26001.{:02}","ft":"{time}"}}"#,
                        round % 100
                    ),
                ];
                if !prices.iter().all(|price| say(socket, price)) {
                    return;
                }
                thread::sleep(Duration::from_millis(200));
            }
        }),
        // The first minute of the period that was asked for.
        history: Box::new(|wanted| {
            let from = wanted.split('/').nth(3).unwrap();
            let text = format!("{from},1,1,1,1,1\n");
            // The period can begin in the middle of its first minute.
            (200, text)
        }),
        ..Play::default()
    });
    std::env::set_var("DEFINEDGE_SIMULATED", definedge.ports());
    let symbols = [
        ("NSE", "RELIANCE"),
        ("BSE", "RELIANCE"),
        ("NSE_INDEX", "NIFTY"),
    ];
    let all = findings(env!("CARGO_BIN_EXE_definedge_simulated"), &symbols);
    // The tool ends at the refused daily history. What it would check after
    // that (valid messages, no secret in a text, the end of the program) is
    // checked in `definedge.rs`.
    assert_eq!(all.len(), 11, "{all:?}");
    for one in &all {
        if one.what.starts_with("The daily history") {
            // Refused on purpose: these prices are adjusted.
            assert_eq!(one.outcome, Outcome::Fail, "{one:?}");
            assert!(one.detail.contains("adjusted for splits"), "{one:?}");
        } else {
            assert_ne!(one.outcome, Outcome::Fail, "{one:?}");
        }
    }
}
