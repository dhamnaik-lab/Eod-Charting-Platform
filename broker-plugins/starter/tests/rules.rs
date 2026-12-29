//! The plugin starts, gives nothing without a login, and ends, as the app
//! needs it. No login is needed here. `scripts/Check-TickAnvil-BrokerPlugin.ps1`
//! checks the rest with your login.

use std::fs;
use std::path::Path;
use std::time::Duration;

use eod_broker_check::{check, Finding, Outcome, Person, Wanted};
use eod_broker_kit::broker::{BrokerLoginFieldV1, BrokerValuesV1};

struct Nobody;

impl Person for Nobody {
    fn fill_in(&mut self, _help: &str, _fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        None
    }

    fn open_page(&mut self, _host: &str, _address: &str) -> Result<(), String> {
        Err("Nobody is there.".to_string())
    }

    fn hear(&mut self, _finding: &Finding) {}
}

#[test]
fn it_keeps_the_rules_that_need_no_login() {
    let folder = tempfile::TempDir::new().unwrap();
    let manifest = Path::new(env!("CARGO_MANIFEST_DIR")).join("broker.json");
    fs::copy(manifest, folder.path().join("broker.json")).unwrap();
    let program = Path::new(env!("CARGO_BIN_EXE_eod-broker-starter"));
    fs::copy(program, folder.path().join(program.file_name().unwrap())).unwrap();
    let wanted = Wanted {
        log_in: false,
        symbols: Vec::new(),
        prices: Duration::from_secs(1),
    };
    let findings = check(folder.path(), &wanted, &mut Nobody);
    let failed = |one: &Finding| one.outcome == Outcome::Fail;
    assert!(!findings.iter().any(failed), "{findings:?}");
}
