//! A small broker with one made-up symbol, `TEST:ONE`, for the tests of the
//! kit. The PIN is `4711`, and the one-time password is `123456`. With the PIN
//! `page`, it opens a page in the browser instead.

use std::net::{Ipv4Addr, TcpListener};
use std::process::ExitCode;
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use eod_broker_kit::broker::{
    BrokerBarSizeV1, BrokerBarV1, BrokerLoginFieldV1, BrokerPriceV1, BrokerReadyV1, BrokerSecretV1,
    BrokerSymbolV1, BrokerVolumeV1, BROKER_CONTRACT_VERSION,
};
use eod_broker_kit::{price_text, run, Broker, Login, PriceLine};

const SECOND_US: i64 = 1_000_000;

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_micros() as i64)
}

fn secret_field(name: &str, label: &str) -> BrokerLoginFieldV1 {
    BrokerLoginFieldV1 {
        name: name.to_string(),
        label: label.to_string(),
        secret: true,
    }
}

struct SmallBroker;

impl Broker for SmallBroker {
    fn ready(&self) -> BrokerReadyV1 {
        BrokerReadyV1 {
            contract_version: BROKER_CONTRACT_VERSION,
            login_fields: vec![secret_field("pin", "PIN")],
            login_help: String::new(),
            max_symbols: 2,
            heartbeat_ms: 1_000,
            utc_offset_minutes: 330,
            time_precision_us: SECOND_US as u32,
            volume: BrokerVolumeV1::DayTotal,
        }
    }

    fn log_in(&mut self, login: &mut Login) -> Result<Option<i64>, String> {
        if login.nothing_typed() {
            return match login.saved("token") {
                Some("small-token") => Ok(None),
                _ => Err("The login has ended.".to_string()),
            };
        }
        if login.typed("pin") == "page" {
            let free =
                TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).and_then(|door| door.local_addr());
            let place = free.map_err(|_| "No port is free on this PC.")?;
            let return_to = format!("http://{place}/back");
            let address = format!("{return_to}?code=good");
            let back = login.open_page(&address, &return_to)?;
            if back.reveal() != address {
                return Err("The page gave another answer.".to_string());
            }
            login.keep("token", "small-token");
            return Ok(None);
        }
        if login.typed("pin") != "4711" {
            return Err("The PIN is wrong.".to_string());
        }
        let answer = login.ask(vec![secret_field("code", "One-time password")])?;
        if answer.get("code").map(BrokerSecretV1::reveal) != Some("123456") {
            return Err("The one-time password is wrong.".to_string());
        }
        login.keep("token", "small-token");
        Ok(Some(now_us() + 3_600 * SECOND_US))
    }

    fn find(&mut self, symbol: &BrokerSymbolV1) -> Result<Option<String>, String> {
        if symbol.symbol == "HANG" {
            // A broker that never answers.
            thread::sleep(Duration::from_secs(3_600));
        }
        let known = symbol.exchange == "TEST" && symbol.symbol == "ONE";
        Ok(known.then(|| "Test share one".to_string()))
    }

    fn start_prices(&mut self, _symbols: &[BrokerSymbolV1], line: PriceLine) -> Result<(), String> {
        thread::spawn(move || {
            let start = now_us();
            while !line.is_closed() {
                let time_us = now_us() / SECOND_US * SECOND_US;
                line.prices(vec![BrokerPriceV1 {
                    symbol: 0,
                    time_us,
                    price: price_text(10_005, 2),
                    volume: Some(((time_us - start).max(0) / SECOND_US) as u64),
                }]);
                thread::sleep(Duration::from_millis(500));
            }
        });
        Ok(())
    }

    fn history(
        &mut self,
        _symbol: &BrokerSymbolV1,
        size: BrokerBarSizeV1,
        from_us: i64,
        to_us: i64,
    ) -> Result<Vec<BrokerBarV1>, String> {
        let length = match size {
            BrokerBarSizeV1::Minute => 60 * SECOND_US,
            BrokerBarSizeV1::Day => 24 * 3_600 * SECOND_US,
        };
        let first = (from_us + length - 1) / length;
        let price = || price_text(10_005, 2);
        Ok((first..)
            .map(|place| place * length)
            .take_while(|start| *start < to_us)
            .map(|time_us| BrokerBarV1 {
                time_us,
                open: price(),
                high: price(),
                low: price(),
                close: price(),
                volume: Some(1),
            })
            .collect())
    }
}

fn main() -> ExitCode {
    run(SmallBroker)
}
