//! The empty broker plugin to start from. The guide is `docs/ADD_A_BROKER.md`.
//!
//! Make your own copy with `scripts/New-TickAnvil-BrokerPlugin.ps1`, and fill in the
//! places marked `TODO`, from the top down. Everything else that a plugin has
//! to do is in `crates/eod-broker-kit`.
//!
//! **No text here may repeat a password, a key or a code.** The app shows
//! these texts to the user.

use std::process::ExitCode;

use eod_broker_kit::broker::{
    BrokerBarSizeV1, BrokerBarV1, BrokerLoginFieldV1, BrokerReadyV1, BrokerSymbolV1,
    BrokerVolumeV1, BROKER_CONTRACT_VERSION,
};
use eod_broker_kit::{run, Broker, Login, PriceLine};

const NOT_WRITTEN: &str = "This part of the plugin is not written yet.";

/// What the plugin has to remember while it runs.
#[derive(Default)]
struct MyBroker {
    /// The broker's key for this login.
    token: Option<String>,
    // TODO: the broker's list of symbols, once it is loaded.
}

impl Broker for MyBroker {
    // TODO 1: what the broker needs and allows. Read it in the broker's own
    // documentation.
    fn ready(&self) -> BrokerReadyV1 {
        BrokerReadyV1 {
            contract_version: BROKER_CONTRACT_VERSION,
            // The app draws one input for each. `secret` hides what is typed.
            login_fields: vec![
                BrokerLoginFieldV1 {
                    name: "user".to_string(),
                    label: "User ID".to_string(),
                    secret: false,
                },
                BrokerLoginFieldV1 {
                    name: "key".to_string(),
                    label: "API key".to_string(),
                    secret: true,
                },
            ],
            // Where the user finds what the fields ask for.
            login_help: "This plugin is not written yet.".to_string(),
            // How many symbols the broker sends live at the same time.
            max_symbols: 1,
            // The longest time without a price or a sign of life.
            heartbeat_ms: 10_000,
            // India is 5 hours 30 minutes ahead of UTC.
            utc_offset_minutes: 330,
            // 1,000,000 when the broker's times are whole seconds.
            time_precision_us: 1_000_000,
            // `None` when the broker sends no volume with its live prices.
            volume: BrokerVolumeV1::DayTotal,
            // `true` once `symbol_list` is written, so that the user can search
            // in the broker's list. See `Broker::symbol_list` in the kit.
            gives_symbol_list: false,
            // When live prices count, such as 09:15 to 15:45 as 555 and 945 for
            // the exchange NSE. The app leaves out prices of other times.
            // Empty: every price counts.
            trading_hours: Vec::new(),
            history: Vec::new(),
            history_pause_ms: 0,
        }
    }

    // TODO 2: log in.
    fn log_in(&mut self, login: &mut Login) -> Result<Option<i64>, String> {
        self.token = None;
        if login.nothing_typed() {
            // The user chose Connect. Only the kept token is there.
            let _token = login.saved("token").ok_or("Log in again.")?;
            // Ask the broker whether it is still good, then:
            // self.token = Some(token.to_string());
            // return Ok(None);
            return Err(NOT_WRITTEN.to_string());
        }
        let (_user, _key) = (login.typed("user"), login.typed("key"));
        // For a one-time password: login.ask(fields)?
        // For a login page in the browser: login.open_page(address, return_to)?
        // When the broker has accepted the login:
        // login.keep("token", &token);
        // self.token = Some(token);
        // return Ok(None);
        Err(NOT_WRITTEN.to_string())
    }

    // TODO 3: look the symbol up in the broker's list. The app sends its own
    // names, such as NSE and RELIANCE. Only this very symbol counts; a similar
    // one would give wrong prices.
    fn find(&mut self, _symbol: &BrokerSymbolV1) -> Result<Option<String>, String> {
        Err(NOT_WRITTEN.to_string())
    }

    // TODO 4: connect, and send the prices from a thread of their own:
    //
    // std::thread::spawn(move || {
    //     line.connected();
    //     while !line.is_closed() {
    //         // Wait for the broker's next message, at most a second. Then:
    //         // - line.prices(...), with the exchange's own time
    //         // - line.alive(), when it was only a sign of life
    //         // - line.disconnected("..."), and leave the loop, when it broke
    //         // - line.login_ended("..."), and leave the loop, when the
    //         //   broker does not accept the login any more
    //     }
    // });
    fn start_prices(
        &mut self,
        _symbols: &[BrokerSymbolV1],
        _line: PriceLine,
    ) -> Result<(), String> {
        Err(NOT_WRITTEN.to_string())
    }

    // TODO 5: the bars of the past. Without history, delete this function and
    // take "history" out of broker.json.
    fn history(
        &mut self,
        _symbol: &BrokerSymbolV1,
        size: BrokerBarSizeV1,
        _from_us: i64,
        _to_us: i64,
    ) -> Result<Vec<BrokerBarV1>, String> {
        match size {
            // The app asks for 1-second bars only when `ready` says how many
            // days there are: `second_days`.
            BrokerBarSizeV1::Second | BrokerBarSizeV1::Minute | BrokerBarSizeV1::Day => {
                Err(NOT_WRITTEN.to_string())
            }
        }
    }
}

fn main() -> ExitCode {
    run(MyBroker::default())
}
