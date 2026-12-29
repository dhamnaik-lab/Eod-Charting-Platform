//! The plugin's side of a broker program: everything that is the same for
//! every broker.
//!
//! A plugin implements [`Broker`] and calls [`run`]. The kit reads the app's
//! messages, answers them in the right order, and ends the program when the
//! app says so or is gone. The guide is `docs/ADD_A_BROKER.md`, and
//! `broker-plugins/starter` is the plugin to start from.
//!
//! The kit knows no broker and opens no connection. Every error text can be
//! shown to the user, so it must never repeat a password, a key or a code.

use std::collections::BTreeSet;
use std::io::{stdin, stdout, BufRead, Write};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

/// The messages and their parts.
pub use eod_plugin_sdk::broker;

use broker::{
    broker_line, BrokerBarSizeV1, BrokerBarV1, BrokerFoundV1, BrokerListedV1, BrokerLogLevelV1,
    BrokerLoginFieldV1, BrokerMessageV1, BrokerPriceV1, BrokerReadyV1, BrokerSecretV1,
    BrokerSymbolKindV1, BrokerSymbolV1, BrokerValuesV1, HostMessageV1, BROKER_MAX_BARS,
    BROKER_MAX_LISTED, BROKER_MAX_PRICES,
};

const NO_LOGIN: &str = "Log in first.";
/// The app waits 3 seconds for the end of a program.
const TIME_TO_END: Duration = Duration::from_secs(2);

/// What a plugin has to do for its broker. One call comes at a time.
pub trait Broker {
    /// The login fields, the limits and the clock of the broker. It must not
    /// take long: the app waits 10 seconds for it.
    fn ready(&self) -> BrokerReadyV1;

    /// Logs in with what the user typed, or with what was kept before. Gives
    /// the time when the login ends, in UTC microseconds, if it is known.
    ///
    /// When the user chooses Connect, nothing is typed and only the kept
    /// values are there: see [`Login::nothing_typed`].
    fn log_in(&mut self, login: &mut Login) -> Result<Option<i64>, String>;

    /// Ends the login at the broker, if it has a way to do that. The kept
    /// values are forgotten unless this is written otherwise.
    fn log_out(&mut self, login: &mut Login) {
        login.forget_all();
    }

    /// The broker's own name of a symbol, or `None` when it does not have
    /// this very symbol. **Never the name of a similar one.**
    ///
    /// A plugin that gives a list also looks at [`BrokerSymbolV1::code`], here
    /// and wherever it gets a symbol. With a code, the code alone counts.
    fn find(&mut self, symbol: &BrokerSymbolV1) -> Result<Option<String>, String>;

    /// Everything of these kinds that the broker has, so that the user can
    /// search in it. Say [`BrokerReadyV1::gives_symbol_list`] for it.
    ///
    /// A share or an index has the very exchange and symbol that
    /// [`Broker::find`] knows. One that cannot be told apart from another is
    /// left out.
    fn symbol_list(
        &mut self,
        _kinds: &[BrokerSymbolKindV1],
    ) -> Result<Vec<BrokerListedV1>, String> {
        Err("This broker gives no list of symbols.".to_string())
    }

    /// Starts the connection for prices, usually in a thread of its own that
    /// gets the `line`. An error means that it did not work. The app waits 10
    /// seconds for [`PriceLine::connected`].
    fn start_prices(&mut self, symbols: &[BrokerSymbolV1], line: PriceLine) -> Result<(), String>;

    /// Closes the connection for prices. The line is closed already.
    fn stop_prices(&mut self) {}

    /// The bars that start at `from_us` or later and before `to_us`, the
    /// oldest first. Minutes that have no trade have no bar.
    fn history(
        &mut self,
        _symbol: &BrokerSymbolV1,
        _size: BrokerBarSizeV1,
        _from_us: i64,
        _to_us: i64,
    ) -> Result<Vec<BrokerBarV1>, String> {
        Err("This broker gives no history.".to_string())
    }
}

/// Runs the plugin until the app ends it.
pub fn run(mut broker: impl Broker) -> ExitCode {
    let out = Out::default();
    let messages = listen(out.clone());
    let mut state = State::default();
    while let Ok(message) = messages.recv() {
        answer(&mut broker, &mut state, &out, &messages, message);
    }
    state.end_line(&mut broker, "The program was stopped.");
    ExitCode::SUCCESS
}

/// Writes a price that the broker sends as a whole number, such as `123405`
/// with 2 decimals for `1234.05`. No digit is lost, as it could be with `f64`.
pub fn price_text(units: u64, decimals: usize) -> String {
    let digits = format!("{units:0>width$}", width = decimals + 1);
    let (whole, part) = digits.split_at(digits.len() - decimals);
    if part.is_empty() {
        whole.to_string()
    } else {
        format!("{whole}.{part}")
    }
}

fn hold<T: ?Sized>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// The program's output. One message is written at a time.
#[derive(Clone, Default)]
struct Out(Arc<Mutex<()>>);

impl Out {
    fn say(&self, message: &BrokerMessageV1) {
        let line = broker_line(message).or_else(|problem| {
            broker_line(&BrokerMessageV1::Failed {
                request_id: None,
                message: problem,
            })
        });
        let _one = hold(&self.0);
        if let Ok(line) = line {
            let mut out = stdout().lock();
            // When this does not work, the app is gone. Then the input ends too.
            let _ = out.write_all(line.as_bytes()).and_then(|()| out.flush());
        }
    }

    fn failed(&self, request_id: Option<u64>, message: impl Into<String>) {
        self.say(&BrokerMessageV1::Failed {
            request_id,
            message: message.into(),
        });
    }
}

/// Reads the app's messages. When the app says stop or is gone, `messages`
/// ends. A plugin that still waits for its broker then is ended here.
fn listen(out: Out) -> Receiver<HostMessageV1> {
    let (sender, messages) = channel();
    std::thread::spawn(move || {
        for line in stdin().lock().lines() {
            let Ok(line) = line else { break };
            match HostMessageV1::from_line(&line) {
                Ok(HostMessageV1::Stop) => break,
                Ok(message) => {
                    if sender.send(message).is_err() {
                        return;
                    }
                }
                // Left out, as a message of a later version is.
                Err(_) => {}
            }
        }
        drop(sender);
        std::thread::sleep(TIME_TO_END);
        // Held, so that no line is cut in the middle.
        let _one = hold(&out.0);
        std::process::exit(0);
    });
    messages
}

#[derive(Default)]
struct State {
    logged_in: Arc<AtomicBool>,
    line: Option<PriceLine>,
    /// The names of what the app keeps for the next login.
    kept: BTreeSet<String>,
    questions: u64,
}

impl State {
    fn end_line(&mut self, broker: &mut impl Broker, reason: &str) {
        if let Some(line) = self.line.take() {
            line.disconnected(reason);
            broker.stop_prices();
        }
    }

    fn login_problem(&self) -> Option<&'static str> {
        (!self.logged_in.load(Ordering::SeqCst)).then_some(NO_LOGIN)
    }
}

fn answer(
    broker: &mut impl Broker,
    state: &mut State,
    out: &Out,
    messages: &Receiver<HostMessageV1>,
    message: HostMessageV1,
) {
    match message {
        HostMessageV1::Hello { .. } => out.say(&BrokerMessageV1::Ready(broker.ready())),
        HostMessageV1::Login { values, saved } => {
            state.end_line(broker, "A new login began.");
            state.logged_in.store(false, Ordering::SeqCst);
            state.kept.extend(saved.keys().cloned());
            let mut login = Login::new(values, saved, state, out, messages);
            let result = broker.log_in(&mut login);
            login.finish(result.is_ok());
            state.logged_in.store(result.is_ok(), Ordering::SeqCst);
            let (ends_at_us, problem) = match result {
                Ok(ends_at_us) => (ends_at_us, None),
                Err(problem) => (None, Some(problem)),
            };
            out.say(&BrokerMessageV1::LoginState {
                logged_in: problem.is_none(),
                ends_at_us,
                problem,
            });
        }
        HostMessageV1::Logout => {
            state.end_line(broker, "You logged out.");
            let none = BrokerValuesV1::new;
            let mut login = Login::new(none(), none(), state, out, messages);
            broker.log_out(&mut login);
            login.finish(true);
            state.logged_in.store(false, Ordering::SeqCst);
            out.say(&BrokerMessageV1::LoginState {
                logged_in: false,
                ends_at_us: None,
                problem: None,
            });
        }
        HostMessageV1::FindSymbols {
            request_id,
            symbols,
        } => {
            let found: Result<Vec<_>, String> = symbols
                .into_iter()
                .map(|symbol| {
                    let name = broker.find(&symbol)?;
                    Ok(BrokerFoundV1 {
                        known: name.is_some(),
                        name,
                        exchange: symbol.exchange,
                        symbol: symbol.symbol,
                    })
                })
                .collect();
            match found {
                Ok(symbols) => out.say(&BrokerMessageV1::Symbols {
                    request_id,
                    symbols,
                }),
                Err(problem) => out.failed(Some(request_id), problem),
            }
        }
        HostMessageV1::ListSymbols { request_id, kinds } => match broker.symbol_list(&kinds) {
            Ok(symbols) => say_list(out, request_id, symbols),
            Err(problem) => out.failed(Some(request_id), problem),
        },
        HostMessageV1::StartPrices { symbols } => {
            state.end_line(broker, "Other prices were asked for.");
            let allowed = broker.ready().max_symbols as usize;
            let problem = match symbols.len() {
                _ if state.login_problem().is_some() => Some(NO_LOGIN.to_string()),
                0 => Some("Choose at least one symbol.".to_string()),
                count if count > allowed => Some(format!(
                    "These are {count} symbols, and this broker allows {allowed}."
                )),
                _ => None,
            };
            if let Some(problem) = problem {
                return out.failed(None, problem);
            }
            let line = PriceLine::new(out, &state.logged_in);
            state.line = Some(line.clone());
            if let Err(problem) = broker.start_prices(&symbols, line.clone()) {
                line.close();
                state.line = None;
                out.failed(None, problem);
            }
        }
        HostMessageV1::StopPrices => state.end_line(broker, "The prices were stopped."),
        HostMessageV1::History {
            request_id,
            symbol,
            size,
            from_us,
            to_us,
        } => {
            if let Some(problem) = state.login_problem() {
                return out.failed(Some(request_id), problem);
            }
            match broker.history(&symbol, size, from_us, to_us) {
                Ok(bars) => say_bars(out, request_id, bars),
                Err(problem) => out.failed(Some(request_id), problem),
            }
        }
        // An answer that nobody waits for any more, or a later version.
        HostMessageV1::Answer { .. }
        | HostMessageV1::BrowserReturned { .. }
        | HostMessageV1::Stop
        | HostMessageV1::Unknown => {}
    }
}

fn say_bars(out: &Out, request_id: u64, mut bars: Vec<BrokerBarV1>) {
    loop {
        let rest = bars.split_off(bars.len().min(BROKER_MAX_BARS));
        let more = !rest.is_empty();
        out.say(&BrokerMessageV1::Bars {
            request_id,
            bars,
            more,
        });
        if !more {
            return;
        }
        bars = rest;
    }
}

/// One wrong line would lose its whole message in the app, so it is said here.
fn say_list(out: &Out, request_id: u64, symbols: Vec<BrokerListedV1>) {
    if let Some(problem) = symbols.iter().find_map(|one| one.check().err()) {
        return out.failed(Some(request_id), problem);
    }
    let mut rest = symbols.into_iter().peekable();
    loop {
        let symbols = rest.by_ref().take(BROKER_MAX_LISTED).collect();
        let more = rest.peek().is_some();
        out.say(&BrokerMessageV1::SymbolList {
            request_id,
            symbols,
            more,
        });
        if !more {
            return;
        }
    }
}

/// One login: what the user typed, what was kept, and a way to ask for more.
pub struct Login<'a> {
    typed: BrokerValuesV1,
    saved: BrokerValuesV1,
    keep: BrokerValuesV1,
    kept: &'a mut BTreeSet<String>,
    questions: &'a mut u64,
    out: &'a Out,
    messages: &'a Receiver<HostMessageV1>,
}

impl<'a> Login<'a> {
    fn new(
        typed: BrokerValuesV1,
        saved: BrokerValuesV1,
        state: &'a mut State,
        out: &'a Out,
        messages: &'a Receiver<HostMessageV1>,
    ) -> Self {
        Self {
            typed,
            saved,
            keep: BrokerValuesV1::new(),
            kept: &mut state.kept,
            questions: &mut state.questions,
            out,
            messages,
        }
    }

    /// Whether only the kept values are there. The user is not at a login
    /// form then, so a plugin that needs a new login gives an error and does
    /// not ask.
    pub fn nothing_typed(&self) -> bool {
        self.typed.is_empty()
    }

    /// What the user typed into a field of [`Broker::ready`], or an empty text.
    pub fn typed(&self, name: &str) -> &str {
        self.typed.get(name).map_or("", BrokerSecretV1::reveal)
    }

    /// What was kept by an earlier login.
    pub fn saved(&self, name: &str) -> Option<&str> {
        self.saved.get(name).map(BrokerSecretV1::reveal)
    }

    /// Lets the app keep a value for the next login, encrypted. It is handed
    /// over when the login has worked. **Keep a token, not a password.**
    pub fn keep(&mut self, name: &str, value: impl Into<String>) {
        self.keep
            .insert(name.to_string(), BrokerSecretV1::new(value));
    }

    pub fn forget(&mut self, name: &str) {
        self.keep.remove(name);
        if self.kept.remove(name) {
            self.out.say(&BrokerMessageV1::DeleteSecret {
                name: name.to_string(),
            });
        }
    }

    pub fn forget_all(&mut self) {
        for name in self.kept.clone() {
            self.forget(&name);
        }
        self.keep.clear();
    }

    /// Asks the user for something more, such as a one-time password, and
    /// waits for it.
    pub fn ask(&mut self, fields: Vec<BrokerLoginFieldV1>) -> Result<BrokerValuesV1, String> {
        let request_id = self.next_question();
        self.out.say(&BrokerMessageV1::Ask { request_id, fields });
        loop {
            match self.messages.recv() {
                Ok(HostMessageV1::Answer {
                    request_id: answered,
                    values,
                }) if answered == request_id => {
                    return values.ok_or_else(|| "The login was cancelled.".to_string())
                }
                Ok(_) => {}
                Err(_) => return Err("The login was stopped.".to_string()),
            }
        }
    }

    /// Opens the broker's login page in the browser, and waits until it comes
    /// back to `return_to`, such as `http://127.0.0.1:4711/back`. Gives the
    /// whole address it came back to. Check that it belongs to this login,
    /// with the `state` value that most brokers send back.
    pub fn open_page(&mut self, address: &str, return_to: &str) -> Result<BrokerSecretV1, String> {
        let request_id = self.next_question();
        self.out.say(&BrokerMessageV1::OpenBrowser {
            request_id,
            address: BrokerSecretV1::new(address),
            return_to: return_to.to_string(),
        });
        loop {
            match self.messages.recv() {
                Ok(HostMessageV1::BrowserReturned {
                    request_id: answered,
                    address,
                }) if answered == request_id => {
                    return address.ok_or_else(|| "The login was cancelled.".to_string())
                }
                Ok(_) => {}
                Err(_) => return Err("The login was stopped.".to_string()),
            }
        }
    }

    fn next_question(&mut self) -> u64 {
        *self.questions += 1;
        *self.questions
    }

    fn finish(self, worked: bool) {
        if !worked {
            return;
        }
        for (name, value) in self.keep {
            self.kept.insert(name.clone());
            self.out.say(&BrokerMessageV1::SaveSecret { name, value });
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LineState {
    Waiting,
    Connected,
    Closed,
}

/// The way for prices to the app. It can be cloned and used from any thread.
/// Once it is closed, everything said on it is left out.
#[derive(Clone)]
pub struct PriceLine {
    state: Arc<Mutex<LineState>>,
    logged_in: Arc<AtomicBool>,
    out: Out,
}

impl PriceLine {
    fn new(out: &Out, logged_in: &Arc<AtomicBool>) -> Self {
        Self {
            state: Arc::new(Mutex::new(LineState::Waiting)),
            logged_in: Arc::clone(logged_in),
            out: out.clone(),
        }
    }

    /// The broker's connection stands and the symbols are asked for.
    pub fn connected(&self) {
        self.say_open([]);
    }

    /// New prices. `symbol` is the place in the list of
    /// [`Broker::start_prices`], and the time is the exchange's own, never
    /// the time of the PC.
    pub fn prices(&self, prices: Vec<BrokerPriceV1>) {
        let parts = prices.chunks(BROKER_MAX_PRICES);
        self.say_open(parts.map(|part| BrokerMessageV1::Prices {
            prices: part.to_vec(),
        }));
    }

    /// The broker's connection gave a sign of life and no price. Say it only
    /// then, and not from a clock: the app shows the prices as stale without it.
    pub fn alive(&self) {
        self.say_open([BrokerMessageV1::Alive]);
    }

    /// The broker sends no more prices of this symbol.
    pub fn removed(&self, symbol: u32, reason: &str) {
        self.say_open([BrokerMessageV1::Removed {
            symbol,
            reason: reason.to_string(),
        }]);
    }

    /// The plugin could not keep up and left out this many prices.
    pub fn skipped(&self, count: u64) {
        self.say_open([BrokerMessageV1::Skipped { count }]);
    }

    /// A word for the user.
    pub fn note(&self, message: &str) {
        let state = hold(&self.state);
        if *state != LineState::Closed {
            self.out.say(&BrokerMessageV1::Log {
                level: BrokerLogLevelV1::Info,
                message: message.to_string(),
            });
        }
    }

    /// The connection broke. **Do not connect again:** the app decides when.
    pub fn disconnected(&self, reason: &str) {
        self.end(BrokerMessageV1::Disconnected {
            reason: reason.to_string(),
        });
    }

    /// The broker does not accept the login any more. The app asks the user
    /// to log in again.
    pub fn login_ended(&self, problem: &str) {
        self.logged_in.store(false, Ordering::SeqCst);
        self.end(BrokerMessageV1::LoginState {
            logged_in: false,
            ends_at_us: None,
            problem: Some(problem.to_string()),
        });
    }

    /// Whether the thread that uses this line should end.
    pub fn is_closed(&self) -> bool {
        *hold(&self.state) == LineState::Closed
    }

    fn close(&self) {
        *hold(&self.state) = LineState::Closed;
    }

    /// The state is held while a message is written, so nothing follows the
    /// message that closes the line.
    fn say_open(&self, messages: impl IntoIterator<Item = BrokerMessageV1>) {
        let mut state = hold(&self.state);
        if *state == LineState::Waiting {
            *state = LineState::Connected;
            self.out.say(&BrokerMessageV1::Connected);
        }
        if *state == LineState::Connected {
            messages
                .into_iter()
                .for_each(|message| self.out.say(&message));
        }
    }

    fn end(&self, message: BrokerMessageV1) {
        let mut state = hold(&self.state);
        if *state != LineState::Closed {
            *state = LineState::Closed;
            self.out.say(&message);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::price_text;

    #[test]
    fn a_whole_number_becomes_a_price_without_losing_a_digit() {
        for (units, decimals, text) in [
            (123_405, 2, "1234.05"),
            (5, 2, "0.05"),
            (100, 2, "1.00"),
            (7, 0, "7"),
            (1, 4, "0.0001"),
        ] {
            assert_eq!(price_text(units, decimals), text);
            assert!(super::broker::price_from_text(text).is_some());
        }
    }
}
