//! `check_broker <plugin folder> [--log-in] [--seconds 30] [EXCHANGE:SYMBOL …]`
//!
//! Prints what is right and wrong with a broker plugin. The guide is
//! `docs/ADD_A_BROKER.md`.

mod terminal;

use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use eod_broker_check::{check, Finding, Outcome, Person, Wanted};
use eod_plugin_sdk::broker::{
    shown_text, BrokerLoginFieldV1, BrokerSecretV1, BrokerSymbolV1, BrokerValuesV1,
};

const USAGE: &str = "check_broker <plugin folder> [--log-in] [--seconds 30] [EXCHANGE:SYMBOL ...]";

struct AtTheTerminal;

impl Person for AtTheTerminal {
    fn fill_in(&mut self, help: &str, fields: &[BrokerLoginFieldV1]) -> Option<BrokerValuesV1> {
        if !help.is_empty() {
            println!("       {}", shown_text(help));
        }
        fields
            .iter()
            .map(|field| {
                let value = terminal::ask(&shown_text(&field.label), field.secret)?;
                Some((field.name.clone(), BrokerSecretV1::new(value)))
            })
            .collect()
    }

    fn open_page(&mut self, host: &str, address: &str) -> Result<(), String> {
        println!("       Log in on the page of {host} in your browser.");
        terminal::open_page(address)
    }

    fn hear(&mut self, finding: &Finding) {
        let mark = match finding.outcome {
            Outcome::Pass => "PASS",
            Outcome::Fail => "FAIL",
            Outcome::NotChecked => "----",
        };
        println!("[{mark}] {}", finding.what);
        if !finding.detail.is_empty() {
            println!("       {}", finding.detail);
        }
    }
}

fn read_arguments() -> Result<(PathBuf, Wanted), String> {
    let mut folder = None;
    let mut wanted = Wanted {
        log_in: false,
        symbols: Vec::new(),
        prices: Duration::from_secs(30),
    };
    let mut arguments = std::env::args().skip(1);
    while let Some(argument) = arguments.next() {
        match argument.as_str() {
            "--log-in" => wanted.log_in = true,
            "--seconds" => {
                let seconds = arguments.next().and_then(|text| text.parse().ok());
                wanted.prices = seconds
                    .filter(|seconds| (1..=3_600).contains(seconds))
                    .map(Duration::from_secs)
                    .ok_or("--seconds needs a number from 1 to 3600.")?;
            }
            option if option.starts_with("--") => return Err(format!("Not known: {option}")),
            _ if folder.is_none() => folder = Some(PathBuf::from(argument)),
            symbol => {
                let (exchange, symbol) = symbol
                    .split_once(':')
                    .filter(|(exchange, symbol)| !exchange.is_empty() && !symbol.is_empty())
                    .ok_or_else(|| format!("Write a symbol as NSE:RELIANCE, not {symbol}"))?;
                wanted.symbols.push(BrokerSymbolV1 {
                    exchange: exchange.to_string(),
                    symbol: symbol.to_string(),
                });
            }
        }
    }
    if !wanted.symbols.is_empty() && !wanted.log_in {
        return Err("Symbols are only checked with --log-in.".to_string());
    }
    Ok((folder.ok_or("Name the plugin's folder.")?, wanted))
}

fn main() -> ExitCode {
    let (folder, wanted) = match read_arguments() {
        Ok(read) => read,
        Err(problem) => {
            eprintln!("{problem}\n{USAGE}");
            return ExitCode::from(2);
        }
    };
    println!("This runs the plugin's program with your own rights. Check only one you trust.\n");
    let findings = check(&folder, &wanted, &mut AtTheTerminal);
    let count = |outcome| findings.iter().filter(|one| one.outcome == outcome).count();
    let failed = count(Outcome::Fail);
    println!(
        "\n{} passed, {failed} failed, {} not checked.",
        count(Outcome::Pass),
        count(Outcome::NotChecked)
    );
    ExitCode::from(u8::from(failed > 0))
}
