//! A broker plugin without a broker. Its prices are made up.
//!
//! It is for tests of the Broker section, and the example to start from for a
//! real one. A real plugin does the same, and asks its broker where this one
//! makes something up.
//!
//! Login: any user name, and any PIN but `0000`. The user name `otp` is also
//! asked for a one-time password, which is `123456`. For the user name
//! `browser`, a page in the browser takes the place of a broker's login page.
//!
//! To try what the app does when a broker's program dies: put a file named
//! `end-now.txt` into the folder the program runs in (`data/sample` of the
//! app's broker folder). The program deletes it and ends without a word, the
//! next time it would send prices.

mod prices;

use std::io::{stdin, stdout, BufRead, Write};
use std::net::{Ipv4Addr, TcpListener};
use std::process::ExitCode;
use std::sync::mpsc::{channel, RecvTimeoutError};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use eod_plugin_sdk::broker::{
    broker_line, BrokerFoundV1, BrokerHistoryV1, BrokerListedV1, BrokerLogLevelV1,
    BrokerLoginFieldV1, BrokerMessageV1, BrokerPriceV1, BrokerReadyV1, BrokerSecretV1,
    BrokerSymbolKindV1, BrokerSymbolV1, BrokerValuesV1, BrokerVolumeUnitV1, BrokerVolumeV1,
    HostMessageV1, BROKER_CONTRACT_VERSION, BROKER_MAX_BARS, BROKER_MAX_LISTED, BROKER_MAX_PRICES,
};

const NO_LOGIN: &str = "Log in first.";
const TOKEN: &str = "made-up-token";
const BROWSER_CODE: &str = "?code=made-up-code";
const MAX_HISTORY_BARS: usize = 100_000;
/// The file that makes the program end as if it had crashed.
const END_NOW: &str = "end-now.txt";

/// The app is gone, so there is nothing left to do.
struct AppGone;

fn say(message: &BrokerMessageV1) -> Result<(), AppGone> {
    let line = broker_line(message).map_err(|_| AppGone)?;
    let mut out = stdout().lock();
    out.write_all(line.as_bytes())
        .and_then(|()| out.flush())
        .map_err(|_| AppGone)
}

fn now_us() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_micros() as i64)
}

fn field(name: &str, label: &str, secret: bool) -> BrokerLoginFieldV1 {
    BrokerLoginFieldV1 {
        name: name.to_string(),
        label: label.to_string(),
        secret,
    }
}

#[derive(Default)]
struct Sample {
    logged_in: bool,
    /// The number of the question that is open.
    asked: Option<u64>,
    questions: u64,
    /// The numbers of the symbols whose prices are sent.
    live: Option<Vec<u32>>,
}

fn main() -> ExitCode {
    let (sender, messages) = channel();
    std::thread::spawn(move || {
        for line in stdin().lock().lines() {
            let Ok(line) = line else { return };
            // What cannot be read is left out, as a message of a later version is.
            if let Ok(message) = HostMessageV1::from_line(&line) {
                if sender.send(message).is_err() {
                    return;
                }
            }
        }
        // The app is gone: `messages` ends, and so does the program.
    });
    let mut sample = Sample::default();
    let mut next_prices = Instant::now();
    loop {
        let wait = next_prices.saturating_duration_since(Instant::now());
        let done = match messages.recv_timeout(wait) {
            Ok(HostMessageV1::Stop) | Err(RecvTimeoutError::Disconnected) => break,
            Ok(message) => sample.answer(message),
            Err(RecvTimeoutError::Timeout) => {
                next_prices = Instant::now() + Duration::from_secs(1);
                sample.send_prices()
            }
        };
        if done.is_err() {
            break;
        }
    }
    ExitCode::SUCCESS
}

impl Sample {
    fn answer(&mut self, message: HostMessageV1) -> Result<(), AppGone> {
        match message {
            HostMessageV1::Hello { .. } => say(&BrokerMessageV1::Ready(BrokerReadyV1 {
                contract_version: BROKER_CONTRACT_VERSION,
                login_fields: vec![field("user", "User name", false), field("pin", "PIN", true)],
                login_help: "Type any user name and any PIN but 0000. The user name otp is also asked for a one-time password, and browser opens a page in your browser. The prices are made up.".to_string(),
                max_symbols: prices::SHARES + 1,
                heartbeat_ms: 2_000,
                utc_offset_minutes: 0,
                time_precision_us: prices::SECOND_US as u32,
                volume: BrokerVolumeV1::DayTotal,
                gives_symbol_list: true,
                trading_hours: Vec::new(),
                history: vec![BrokerHistoryV1 {
                    exchange: prices::EXCHANGE.to_string(),
                    kinds: Vec::new(),
                    minute_days: 90,
                    second_days: 2,
                    daily_days: 730,
                    daily_adjusted: false,
                    expired_contracts: false,
                    volume: BrokerVolumeUnitV1::Units,
                    live_volume: BrokerVolumeUnitV1::Units,
                }],
                history_pause_ms: 1,
            })),
            HostMessageV1::Login { values, saved } => self.log_in(&values, &saved),
            HostMessageV1::Answer { request_id, values } if self.asked == Some(request_id) => {
                self.asked = None;
                let right = values.is_some_and(|values| {
                    values.get("code").map(BrokerSecretV1::reveal) == Some("123456")
                });
                self.logged(right, "The one-time password is wrong.")
            }
            HostMessageV1::BrowserReturned {
                request_id,
                address,
            } if self.asked == Some(request_id) => {
                self.asked = None;
                let right = address.is_some_and(|address| address.reveal().ends_with(BROWSER_CODE));
                self.logged(right, "The login in the browser did not work.")
            }
            HostMessageV1::Logout => {
                self.logged_in = false;
                self.disconnect("You logged out.")?;
                say(&BrokerMessageV1::DeleteSecret {
                    name: "token".to_string(),
                })?;
                self.say_login(None)
            }
            HostMessageV1::FindSymbols {
                request_id,
                symbols,
            } => say(&BrokerMessageV1::Symbols {
                request_id,
                symbols: symbols.into_iter().map(find).collect(),
            }),
            HostMessageV1::ListSymbols { request_id, kinds } => say_list(request_id, &kinds),
            HostMessageV1::StartPrices { symbols } => self.start_prices(&symbols),
            HostMessageV1::StopPrices => self.disconnect("The prices were stopped."),
            HostMessageV1::History {
                request_id,
                symbol,
                size,
                from_us,
                to_us,
            } => {
                let failed = |message: &str| {
                    say(&BrokerMessageV1::Failed {
                        request_id: Some(request_id),
                        message: message.to_string(),
                    })
                };
                if !self.logged_in {
                    return failed(NO_LOGIN);
                }
                let Some(number) = number_of(&symbol) else {
                    return failed("The sample broker does not have this symbol.");
                };
                let mut bars: Vec<_> = prices::bars(number, size, from_us, to_us, now_us())
                    .take(MAX_HISTORY_BARS + 1)
                    .collect();
                if bars.len() > MAX_HISTORY_BARS {
                    return failed("This period is too long. Ask for a shorter one.");
                }
                loop {
                    let rest = bars.split_off(bars.len().min(BROKER_MAX_BARS));
                    let more = !rest.is_empty();
                    say(&BrokerMessageV1::Bars {
                        request_id,
                        bars,
                        more,
                    })?;
                    if !more {
                        return Ok(());
                    }
                    bars = rest;
                }
            }
            _ => Ok(()),
        }
    }

    fn log_in(&mut self, values: &BrokerValuesV1, saved: &BrokerValuesV1) -> Result<(), AppGone> {
        let typed = |name: &str| values.get(name).map_or("", BrokerSecretV1::reveal).trim();
        if values.is_empty() && saved.get("token").map(BrokerSecretV1::reveal) == Some(TOKEN) {
            return self.logged(true, "");
        }
        if typed("user").is_empty() || typed("pin").is_empty() {
            return self.logged(false, "Type a user name and a PIN.");
        }
        if typed("pin") == "0000" {
            return self.logged(false, "The sample broker refuses the PIN 0000.");
        }
        if !matches!(typed("user"), "otp" | "browser") {
            return self.logged(true, "");
        }
        self.questions += 1;
        self.asked = Some(self.questions);
        if typed("user") == "browser" {
            return self.open_browser();
        }
        say(&BrokerMessageV1::Ask {
            request_id: self.questions,
            fields: vec![field("code", "One-time password (123456)", true)],
        })
    }

    /// A real broker has a page of its own on the internet, which sends the
    /// browser back to this PC. Here the browser goes there at once.
    fn open_browser(&mut self) -> Result<(), AppGone> {
        let free = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).and_then(|port| port.local_addr());
        let Ok(place) = free else {
            return self.logged(false, "No port is free on this PC.");
        };
        let return_to = format!("http://{place}/sample");
        say(&BrokerMessageV1::OpenBrowser {
            request_id: self.questions,
            address: BrokerSecretV1::new(format!("{return_to}{BROWSER_CODE}")),
            return_to,
        })
    }

    fn logged(&mut self, logged_in: bool, problem: &str) -> Result<(), AppGone> {
        self.logged_in = logged_in;
        if logged_in {
            say(&BrokerMessageV1::SaveSecret {
                name: "token".to_string(),
                value: BrokerSecretV1::new(TOKEN),
            })?;
            self.say_login(None)
        } else {
            self.disconnect("The login has ended.")?;
            self.say_login(Some(problem))
        }
    }

    fn say_login(&self, problem: Option<&str>) -> Result<(), AppGone> {
        say(&BrokerMessageV1::LoginState {
            logged_in: self.logged_in,
            ends_at_us: None,
            problem: problem.map(str::to_string),
        })
    }

    fn start_prices(&mut self, symbols: &[BrokerSymbolV1]) -> Result<(), AppGone> {
        let numbers: Option<Vec<u32>> = symbols.iter().map(number_of).collect();
        let problem = match &numbers {
            _ if !self.logged_in => NO_LOGIN,
            None => "The sample broker does not have one of these symbols.",
            Some(numbers) if numbers.is_empty() => "Choose at least one symbol.",
            Some(numbers) if numbers.len() > prices::SHARES as usize + 1 => {
                "These are more symbols than the sample broker allows."
            }
            Some(_) => "",
        };
        if !problem.is_empty() {
            return say(&BrokerMessageV1::Failed {
                request_id: None,
                message: problem.to_string(),
            });
        }
        self.live = numbers;
        say(&BrokerMessageV1::Log {
            level: BrokerLogLevelV1::Info,
            message: "These prices are made up.".to_string(),
        })?;
        say(&BrokerMessageV1::Connected)?;
        self.send_prices()
    }

    fn disconnect(&mut self, reason: &str) -> Result<(), AppGone> {
        match self.live.take() {
            Some(_) => say(&BrokerMessageV1::Disconnected {
                reason: reason.to_string(),
            }),
            None => Ok(()),
        }
    }

    fn send_prices(&self) -> Result<(), AppGone> {
        let Some(live) = &self.live else {
            return Ok(());
        };
        if std::fs::remove_file(END_NOW).is_ok() {
            std::process::exit(3);
        }
        // Whole seconds, as many brokers send them.
        let time_us = now_us() / prices::SECOND_US * prices::SECOND_US;
        let prices: Vec<_> = live
            .iter()
            .enumerate()
            .map(|(place, number)| BrokerPriceV1 {
                symbol: place as u32,
                time_us,
                price: prices::price_text(*number, time_us),
                volume: prices::day_volume(*number, time_us),
            })
            .collect();
        for part in prices.chunks(BROKER_MAX_PRICES) {
            say(&BrokerMessageV1::Prices {
                prices: part.to_vec(),
            })?;
        }
        Ok(())
    }
}

/// The number is also the broker's own code. A symbol that the app has linked
/// comes with it, and then its name does not count.
fn number_of(symbol: &BrokerSymbolV1) -> Option<u32> {
    match &symbol.code {
        Some(code) => (0..=prices::SHARES).find(|number| number.to_string() == *code),
        None => prices::number_of(&symbol.exchange, &symbol.symbol),
    }
}

fn name_of(number: u32) -> String {
    match number {
        0 => "Sample index".to_string(),
        _ => format!("Sample share {number}"),
    }
}

fn say_list(request_id: u64, kinds: &[BrokerSymbolKindV1]) -> Result<(), AppGone> {
    let mut symbols: Vec<_> = (0..=prices::SHARES)
        .map(|number| BrokerListedV1 {
            code: number.to_string(),
            name: name_of(number),
            description: Some("Its prices are made up".to_string()),
            kind: match number {
                0 => BrokerSymbolKindV1::Index,
                _ => BrokerSymbolKindV1::Share,
            },
            exchange: prices::EXCHANGE.to_string(),
            symbol: match number {
                0 => prices::INDEX.to_string(),
                _ => format!("S{number:04}"),
            },
            expiry: None,
            strike: None,
            lot_size: Some(1),
            price_step: Some("0.01".to_string()),
            isin: None,
        })
        .filter(|one| kinds.contains(&one.kind))
        .collect();
    loop {
        let rest = symbols.split_off(symbols.len().min(BROKER_MAX_LISTED));
        let more = !rest.is_empty();
        say(&BrokerMessageV1::SymbolList {
            request_id,
            symbols,
            more,
        })?;
        if !more {
            return Ok(());
        }
        symbols = rest;
    }
}

fn find(symbol: BrokerSymbolV1) -> BrokerFoundV1 {
    let number = number_of(&symbol);
    BrokerFoundV1 {
        known: number.is_some(),
        name: number.map(name_of),
        exchange: symbol.exchange,
        symbol: symbol.symbol,
    }
}
