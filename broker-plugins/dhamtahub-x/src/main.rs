//! Symbols, live prices and history from DhamTaHub-X, another app on the same
//! PC. It uses the broker login that the user has there, and never sees it.
//!
//! - DhamTaHub-X gives data only, so there is no order here either.
//! - **No text here may repeat the key.** The app shows these texts.
//! - It does not connect again by itself. The app decides that.

mod hub;
mod names;
mod time;

use std::collections::{HashMap, HashSet};
use std::process::ExitCode;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use eod_broker_kit::broker::{
    price_from_text, BrokerBarSizeV1, BrokerBarV1, BrokerLoginFieldV1, BrokerPriceV1,
    BrokerReadyV1, BrokerSymbolV1, BrokerVolumeV1, BROKER_CONTRACT_VERSION,
};
use eod_broker_kit::{run, Broker, Login, PriceLine};
use serde::Deserialize;
use serde_json::value::RawValue;

use hub::{in_address, Hub, Problem, BROKE, USUAL_PORT};
use names::{Listed, Names};
use time::{india_text, read_time, SECOND_US};

/// The app waits 10 seconds for an answer.
const ANSWER: Duration = Duration::from_secs(8);
/// DhamTaHub-X answers when it has all bars from its broker.
const HISTORY: Duration = Duration::from_secs(55);
/// DhamTaHub-X sends a line at least every 10 seconds. Its guide says that the
/// connection is broken after this long without one.
const SILENCE: Duration = Duration::from_secs(30);
/// The most that any broker of DhamTaHub-X allows, and one request can have.
/// What its broker really allows is known only after the login. See `find`.
const MOST_SYMBOLS: u32 = 5_000;
const LONGEST_LINE: usize = 1024 * 1024;

#[derive(Default)]
struct DhamTaHubX {
    hub: Option<Hub>,
    list: Option<List>,
    /// What was found since the login, to count it.
    found: HashSet<String>,
    /// The connection for prices.
    prices: Option<JoinHandle<()>>,
}

/// What DhamTaHub-X has at the moment.
struct List {
    names: Names,
    broker: String,
    symbols_allowed: usize,
}

impl DhamTaHubX {
    fn hub(&self) -> Result<&Hub, Problem> {
        self.hub.as_ref().ok_or_else(|| "Log in first.".into())
    }

    fn load_list(&self, until: Instant) -> Result<List, Problem> {
        #[derive(Deserialize)]
        struct Page {
            symbols: Vec<Listed>,
        }

        let hub = self.hub()?;
        let status = hub.status(until)?;
        let broker = status.broker.ok_or(
            "DhamTaHub-X is open, but no broker gives it live prices. Choose one there under Settings, Brokers.",
        )?;
        if !status.connected {
            return Err(not_connected(&broker).into());
        }
        let all = |kind: &str| {
            let path = format!("/v1/symbols?kind={kind}&limit=1000000");
            hub.read::<Page>(&path, until).map(|page| page.symbols)
        };
        let (indices, shares) = (all("index")?, all("share")?);
        if indices.is_empty() && shares.is_empty() {
            return Err(
                "DhamTaHub-X has no list of symbols yet. Try again in half a minute.".into(),
            );
        }
        Ok(List {
            names: Names::new(indices, shares),
            broker,
            symbols_allowed: status.symbols_allowed,
        })
    }

    /// The list, loaded once for each login.
    fn list(&mut self) -> Result<&List, Problem> {
        let list = match self.list.take() {
            Some(list) => list,
            None => self.load_list(Instant::now() + ANSWER)?,
        };
        Ok(self.list.insert(list))
    }
}

impl Broker for DhamTaHubX {
    fn ready(&self) -> BrokerReadyV1 {
        BrokerReadyV1 {
            contract_version: BROKER_CONTRACT_VERSION,
            login_fields: vec![
                BrokerLoginFieldV1 {
                    name: "key".to_string(),
                    label: "Key".to_string(),
                    secret: true,
                },
                BrokerLoginFieldV1 {
                    name: "port".to_string(),
                    label: format!("Port (empty for {USUAL_PORT})"),
                    secret: false,
                },
            ],
            login_help: "In DhamTaHub-X, open Settings, Other Apps, and switch on \"Let other apps connect\". Type the name TickAnvil, choose Add app, then Copy key. The key is shown only then. It gives prices only, and no trades.".to_string(),
            max_symbols: MOST_SYMBOLS,
            heartbeat_ms: 10_000,
            utc_offset_minutes: 330,
            time_precision_us: SECOND_US as u32,
            volume: BrokerVolumeV1::DayTotal,
            gives_symbol_list: false,
            trading_hours: Vec::new(),
            history: Vec::new(),
            history_pause_ms: 0,
        }
    }

    fn log_in(&mut self, login: &mut Login) -> Result<Option<i64>, String> {
        *self = Self::default();
        let again = login.nothing_typed();
        let (key, port) = if again {
            let key = login.saved("key").ok_or("Log in again.")?;
            (key, login.saved("port").unwrap_or_default())
        } else {
            (login.typed("key"), login.typed("port"))
        };
        let hub = Hub::new(key, port)?;
        match hub.status(Instant::now() + ANSWER) {
            // A kept key stays good while DhamTaHub-X is closed. The next
            // question says that it does not answer, and the app may try
            // again. An error here would tell the user to log in anew.
            Err(problem) if problem.wrong_key || !again => return Err(problem.text),
            _ => {}
        }
        if !again {
            login.keep("key", &hub.key);
            login.keep("port", hub.port.to_string());
        }
        self.hub = Some(hub);
        // The key has no end. The login at the broker is DhamTaHub-X's own.
        Ok(None)
    }

    fn find(&mut self, symbol: &BrokerSymbolV1) -> Result<Option<String>, String> {
        let list = self.list().map_err(|problem| problem.text)?;
        let Some(name) = list.names.find(symbol).map(str::to_string) else {
            return Ok(None);
        };
        let (broker, allowed) = (list.broker.clone(), list.symbols_allowed);
        self.found.insert(name.clone());
        if allowed > 0 && self.found.len() > allowed {
            return Err(format!(
                "{broker} allows {allowed} live symbols at once, and this watchlist has more. Pick a smaller one."
            ));
        }
        Ok(Some(name))
    }

    fn start_prices(&mut self, symbols: &[BrokerSymbolV1], line: PriceLine) -> Result<(), String> {
        let until = Instant::now() + ANSWER;
        // Always a new list: the broker there may be another one since then,
        // and the app does not ask again which symbols are known.
        let list = match self.load_list(until) {
            Ok(list) => list,
            Err(problem) => return end(&line, problem),
        };
        let mut places = HashMap::new();
        for (place, symbol) in symbols.iter().enumerate() {
            let name = list.names.find(symbol).ok_or_else(|| {
                format!(
                    "DhamTaHub-X does not have {}:{} any more.",
                    symbol.exchange, symbol.symbol
                )
            })?;
            places.insert(name.to_string(), place as u32);
        }
        let hub = self.hub().map_err(|problem| problem.text)?.clone();
        self.list = Some(list);
        self.prices = Some(std::thread::spawn(move || {
            if let Err(problem) = follow(&hub, &places, &line, until) {
                let _ = end(&line, problem);
            }
        }));
        Ok(())
    }

    fn stop_prices(&mut self) {
        // The line is closed, so the thread ends soon. DhamTaHub-X has the
        // symbols free again before others are asked for.
        if let Some(prices) = self.prices.take() {
            let _ = prices.join();
        }
    }

    fn history(
        &mut self,
        symbol: &BrokerSymbolV1,
        size: BrokerBarSizeV1,
        from_us: i64,
        to_us: i64,
    ) -> Result<Vec<BrokerBarV1>, String> {
        #[derive(Deserialize)]
        struct History {
            /// Time, open, high, low, close, volume, and more later.
            bars: Vec<Vec<Box<RawValue>>>,
        }

        if from_us >= to_us {
            return Ok(Vec::new());
        }
        let list = self.list().map_err(|problem| problem.text)?;
        let name = list.names.find(symbol).ok_or_else(|| {
            format!(
                "DhamTaHub-X does not have {}:{}.",
                symbol.exchange, symbol.symbol
            )
        })?;
        let path = format!(
            "/v1/history?symbol={}&interval={}&from={}&to={}",
            in_address(name),
            match size {
                // `ready` names none, so the app does not ask.
                BrokerBarSizeV1::Second => {
                    return Err("DhamTaHub-X has no 1-second bars.".to_string());
                }
                BrokerBarSizeV1::Minute => "1m",
                BrokerBarSizeV1::Day => "1d",
            },
            india_text(from_us.div_euclid(SECOND_US)),
            // There, the end belongs to the period. In the app it does not.
            india_text((to_us - 1).div_euclid(SECOND_US)),
        );
        let history: History = self
            .hub()
            .and_then(|hub| hub.read(&path, Instant::now() + HISTORY))
            .map_err(|problem| problem.text)?;
        let mut bars: Vec<BrokerBarV1> = Vec::with_capacity(history.bars.len());
        for bar in history.bars.iter().filter_map(|bar| read_bar(bar)) {
            let follows = bars.last().is_none_or(|last| last.time_us < bar.time_us);
            if follows && (from_us..to_us).contains(&bar.time_us) {
                bars.push(bar);
            }
        }
        Ok(bars)
    }
}

fn not_connected(broker: &str) -> String {
    format!("DhamTaHub-X is open, but it is not connected to {broker}. Log in there first.")
}

/// Ends the connection for prices. With a wrong key, the user has to log in.
fn end(line: &PriceLine, problem: Problem) -> Result<(), String> {
    if problem.wrong_key {
        line.login_ended(&problem.text);
    } else {
        line.disconnected(&problem.text);
    }
    Ok(())
}

/// Hands over the live prices until the line is closed. An error is the end of
/// the connection.
fn follow(
    hub: &Hub,
    places: &HashMap<String, u32>,
    line: &PriceLine,
    until: Instant,
) -> Result<(), Problem> {
    let names: Vec<_> = places.keys().map(|name| in_address(name)).collect();
    let path = format!("/v1/live?symbols={}", names.join(","));
    let mut answer = hub.open(&path, until, &|| line.is_closed())?;
    let mut reader = Reader {
        places,
        line,
        prices: Vec::new(),
        connected: false,
        broker: "its broker".to_string(),
        noted: false,
    };
    let mut last_line = Instant::now();
    while !line.is_closed() {
        // The first line says whether the broker is connected there. When it
        // is not, it may be in a moment.
        if !reader.connected && Instant::now() >= until {
            return Err(not_connected(&reader.broker).into());
        }
        if let Some(end) = answer.waiting.iter().rposition(|byte| *byte == b'\n') {
            last_line = Instant::now();
            for text in answer.waiting[..end].split(|byte| *byte == b'\n') {
                reader.take(text)?;
            }
            answer.waiting.drain(..=end);
            reader.hand_over();
        } else if answer.waiting.len() > LONGEST_LINE {
            return Err(BROKE.into());
        }
        if last_line.elapsed() >= SILENCE {
            return Err("DhamTaHub-X gave no sign of life for 30 seconds.".into());
        }
        if answer.more()? == Some(false) {
            return Err(BROKE.into());
        }
    }
    Ok(())
}

/// Reads the lines of `/v1/live`.
struct Reader<'a> {
    places: &'a HashMap<String, u32>,
    line: &'a PriceLine,
    /// Read, and not handed over yet.
    prices: Vec<BrokerPriceV1>,
    connected: bool,
    broker: String,
    /// Whether the user was told of a price that cannot be used.
    noted: bool,
}

impl Reader<'_> {
    fn take(&mut self, text: &[u8]) -> Result<(), Problem> {
        #[derive(Deserialize)]
        struct Kind {
            #[serde(rename = "type")]
            kind: String,
        }
        #[derive(Deserialize)]
        struct Status {
            broker: Option<String>,
            connected: bool,
        }
        #[derive(Deserialize)]
        struct Removed {
            symbol: String,
            reason: String,
        }
        #[derive(Deserialize)]
        struct Skipped {
            count: u64,
        }

        let wrong = |_| Problem::from("DhamTaHub-X sent something that is not known here.");
        let kind: Kind = serde_json::from_slice(text).map_err(wrong)?;
        match kind.kind.as_str() {
            "price" => {
                let price: Price = serde_json::from_slice(text).map_err(wrong)?;
                match price.read(self.places) {
                    Some(Ok(price)) => self.prices.push(price),
                    // Nothing is rounded, and nothing is left out in silence.
                    Some(Err(Unusable)) if !self.noted => {
                        self.noted = true;
                        self.line.note("DhamTaHub-X sent a price that is zero or has more than 8 decimals. Such prices are left out.");
                    }
                    _ => {}
                }
            }
            "status" => {
                let status: Status = serde_json::from_slice(text).map_err(wrong)?;
                if let Some(broker) = status.broker {
                    self.broker = broker;
                }
                if self.connected && !status.connected {
                    self.hand_over();
                    return Err(
                        format!("DhamTaHub-X has lost its connection to {}.", self.broker).into(),
                    );
                }
                if status.connected && !self.connected {
                    self.connected = true;
                    self.line.connected();
                }
            }
            // Sent after 10 seconds without a price.
            "alive" if self.connected => self.line.alive(),
            "removed" => {
                let removed: Removed = serde_json::from_slice(text).map_err(wrong)?;
                if let (Some(place), true) = (self.places.get(&removed.symbol), self.connected) {
                    self.hand_over();
                    self.line.removed(*place, &removed.reason);
                }
            }
            "skipped" if self.connected => {
                let skipped: Skipped = serde_json::from_slice(text).map_err(wrong)?;
                self.line.skipped(skipped.count);
            }
            // Of a later version.
            _ => {}
        }
        Ok(())
    }

    /// The last known prices can come before the broker is connected. They
    /// wait for it.
    fn hand_over(&mut self) {
        if self.connected && !self.prices.is_empty() {
            self.line.prices(std::mem::take(&mut self.prices));
        }
    }
}

#[derive(Deserialize)]
struct Price {
    symbol: String,
    time: Option<String>,
    price: Option<Box<RawValue>>,
    volume: Option<i64>,
}

/// A price that the app would refuse.
struct Unusable;

impl Price {
    /// `None` without a price or the exchange's time, and for a symbol that
    /// nobody asked for.
    fn read(&self, places: &HashMap<String, u32>) -> Option<Result<BrokerPriceV1, Unusable>> {
        let symbol = *places.get(&self.symbol)?;
        let time_us = read_time(self.time.as_deref()?)?;
        let price = price_text(self.price.as_deref()?).ok_or(Unusable);
        Some(price.map(|price| BrokerPriceV1 {
            symbol,
            time_us,
            price,
            volume: volume(self.volume),
        }))
    }
}

/// `None` for a bar that is not possible, such as one with a price of zero.
/// The app would refuse all bars because of it.
fn read_bar(bar: &[Box<RawValue>]) -> Option<BrokerBarV1> {
    let [time, open, high, low, close, traded, ..] = bar else {
        return None;
    };
    let time: String = serde_json::from_str(time.get()).ok()?;
    let bar = BrokerBarV1 {
        time_us: read_time(&time)?,
        open: price_text(open)?,
        high: price_text(high)?,
        low: price_text(low)?,
        close: price_text(close)?,
        volume: volume(serde_json::from_str(traded.get()).ok()),
    };
    let value = |text: &String| price_from_text(text);
    let (open, close) = (value(&bar.open), value(&bar.close));
    let fits = value(&bar.low) <= open.min(close) && value(&bar.high) >= open.max(close);
    fits.then_some(bar)
}

/// The number as it was sent, with every digit. Only zeros at its end, which
/// say nothing, may be left out.
fn price_text(number: &RawValue) -> Option<String> {
    let text = number.get();
    let text = match text.split_once('.') {
        Some(_) => text.trim_end_matches('0').trim_end_matches('.'),
        None => text,
    };
    price_from_text(text).map(|_| text.to_string())
}

/// DhamTaHub-X writes 0 when there is no volume: for an index, and for a
/// broker that sends none.
fn volume(volume: Option<i64>) -> Option<u64> {
    volume
        .and_then(|volume| u64::try_from(volume).ok())
        .filter(|volume| *volume > 0)
}

fn main() -> ExitCode {
    run(DhamTaHubX::default())
}

#[cfg(test)]
mod tests {
    use super::{price_text, read_bar, volume};
    use serde_json::value::RawValue;

    fn raw(text: &str) -> Box<RawValue> {
        RawValue::from_string(text.to_string()).unwrap()
    }

    #[test]
    fn a_price_keeps_every_digit() {
        for (sent, text) in [
            ("1234.05", Some("1234.05")),
            ("123456789.12345678", Some("123456789.12345678")),
            ("1234.5000000000", Some("1234.5")),
            ("1200.00", Some("1200")),
            ("1200", Some("1200")),
            ("0", None),
            ("-5", None),
            ("null", None),
            ("\"5\"", None),
            // Nothing is rounded.
            ("1234.123456789", None),
            ("1E-05", None),
        ] {
            assert_eq!(price_text(&raw(sent)).as_deref(), text, "{sent}");
        }
    }

    #[test]
    fn a_volume_of_zero_is_none() {
        assert_eq!(volume(Some(51_200)), Some(51_200));
        assert_eq!([volume(Some(0)), volume(Some(-1)), volume(None)], [None; 3]);
    }

    #[test]
    fn an_impossible_bar_is_left_out() {
        let bar = |prices: [&str; 4]| {
            let time = raw("\"2026-12-24T09:15:00+05:30\"");
            let mut bar = vec![time];
            bar.extend(prices.map(raw));
            bar.extend(["1500", "0", "\"later\""].map(raw));
            read_bar(&bar)
        };
        let good = bar(["10.5", "11", "10.25", "10.75"]).unwrap();
        assert_eq!((good.open.as_str(), good.volume), ("10.5", Some(1_500)));
        assert_eq!(bar(["10.5", "10.6", "10.25", "10.75"]), None);
        assert_eq!(bar(["10.5", "11", "10.6", "10.75"]), None);
        assert_eq!(bar(["0", "11", "0", "10.75"]), None);
        assert_eq!(read_bar(&[raw("1")]), None);
    }
}
