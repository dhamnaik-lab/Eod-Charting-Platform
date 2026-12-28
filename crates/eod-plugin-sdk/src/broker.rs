//! The contract for broker plugins, version 1.
//!
//! A broker plugin is a folder with a [`BROKER_MANIFEST_NAME`] file and a
//! program. The app runs the program beside itself and talks to it over the
//! program's own input and output: one JSON message on each line. No network
//! port is opened between the two.
//!
//! - The app speaks first, with [`HostMessageV1::Hello`]. The program answers
//!   with [`BrokerMessageV1::Ready`].
//! - The program ends when it gets [`HostMessageV1::Stop`], and also when its
//!   input ends: then the app is gone.
//! - The program does not connect again by itself. It reports the break, and
//!   the app decides.
//! - A program that wants to say something to the user sends
//!   [`BrokerMessageV1::Log`]. What it writes to its error output is not read.
//!
//! **There is no message for an order.** A broker may say that it offers
//! trading, but version 1 has no way to ask for it.
//!
//! No market is named here: the app sends its own exchange and symbol names,
//! and only the plugin knows what they are at its broker.

use crate::live_feed::LIVE_PRICE_SCALE;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::fmt;

/// The version of these messages and of the manifest.
pub const BROKER_CONTRACT_VERSION: u32 = 1;
/// The file that makes a folder a broker plugin.
pub const BROKER_MANIFEST_NAME: &str = "broker.json";
/// The longest line either side may send, with its line end.
pub const BROKER_MAX_LINE_BYTES: usize = 1024 * 1024;
/// The most prices in one message.
pub const BROKER_MAX_PRICES: usize = 4_096;
/// The most bars in one message. A longer history comes in several.
pub const BROKER_MAX_BARS: usize = 5_000;
/// The most symbols in one message. A longer list comes in several.
pub const BROKER_MAX_LISTED: usize = 1_000;
/// The most characters of a text the user may see.
pub const BROKER_MAX_TEXT_CHARS: usize = 500;

const MAX_NAME_CHARS: usize = 60;
const MAX_LOGIN_FIELDS: usize = 12;
const MAX_HOURS: usize = 100;
const MAX_HISTORY: usize = 200;
const MAX_DAYS_BACK: u32 = 100_000;
const MINUTES_PER_DAY: u16 = 1_440;

// ---------------------------------------------------------------------------
// The manifest
// ---------------------------------------------------------------------------

/// What a broker says it can do.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerOfferV1 {
    Symbols,
    LivePrices,
    History,
    /// Shown to the user and not used: version 1 carries no order.
    Trading,
}

/// The program's file name for each system. One is enough.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrokerProgramV1 {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub windows: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linux: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub macos: Option<String>,
}

/// The content of `broker.json`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrokerManifestV1 {
    pub id: String,
    pub name: String,
    pub version: String,
    pub publisher: String,
    pub contract_version: u32,
    pub program: BrokerProgramV1,
    pub offers: Vec<BrokerOfferV1>,
}

impl BrokerManifestV1 {
    /// Reads and checks a manifest. The error can be shown to the user.
    pub fn parse(text: &str) -> Result<Self, String> {
        let text = text.strip_prefix('\u{feff}').unwrap_or(text);
        let value: serde_json::Value = serde_json::from_str(text)
            .map_err(|error| format!("{BROKER_MANIFEST_NAME} is not valid: {error}"))?;
        if value.get("assembly").is_some() {
            return Err(
                "This is a broker plugin for DhamTaHub-X. It cannot run in this app, which needs a plugin with a program of its own."
                    .to_string(),
            );
        }
        // Before the strict read: a newer version may have fields that are not known here.
        let version = value
            .get("contractVersion")
            .and_then(serde_json::Value::as_u64);
        if let Some(version) = version {
            if version != u64::from(BROKER_CONTRACT_VERSION) {
                return Err(format!(
                    "This plugin was made for contract version {version}. This app supports version {BROKER_CONTRACT_VERSION}."
                ));
            }
        }
        let manifest: Self = serde_json::from_value(value)
            .map_err(|error| format!("{BROKER_MANIFEST_NAME} is not valid: {error}"))?;
        manifest.check()?;
        Ok(manifest)
    }

    fn check(&self) -> Result<(), String> {
        let refuse = |problem: &str| Err(format!("{BROKER_MANIFEST_NAME} {problem}."));
        if !is_broker_id(&self.id) {
            return refuse(
                "needs an id of 2 to 32 lower-case letters, digits or hyphens that starts with a letter",
            );
        }
        for (what, text) in [
            ("name", &self.name),
            ("version", &self.version),
            ("publisher", &self.publisher),
        ] {
            if !is_plain_text(text, MAX_NAME_CHARS) {
                return refuse(&format!(
                    "needs a {what} of 1 to {MAX_NAME_CHARS} ordinary characters"
                ));
            }
        }
        let programs = [
            (&self.program.windows, true),
            (&self.program.linux, false),
            (&self.program.macos, false),
        ];
        if programs.iter().all(|(program, _)| program.is_none()) {
            return refuse("names no program");
        }
        for (program, windows) in programs {
            if let Some(program) = program {
                if !is_program_name(program, windows) {
                    return refuse(&format!(
                        "needs a plain file name for its program, not {program:?}"
                    ));
                }
            }
        }
        let offers: HashSet<_> = self.offers.iter().collect();
        if offers.is_empty() || offers.len() != self.offers.len() {
            return refuse("must say what the broker offers, each thing once");
        }
        Ok(())
    }

    /// The program's file name on this system.
    pub fn program_here(&self) -> Option<&str> {
        let program = if cfg!(windows) {
            &self.program.windows
        } else if cfg!(target_os = "macos") {
            &self.program.macos
        } else {
            &self.program.linux
        };
        program.as_deref()
    }

    pub fn offers(&self, offer: BrokerOfferV1) -> bool {
        self.offers.contains(&offer)
    }
}

/// Whether a text can be the id of a broker. It is also a folder name, so the
/// names that Windows keeps for devices are refused.
pub fn is_broker_id(id: &str) -> bool {
    let device = matches!(id, "con" | "prn" | "aux" | "nul")
        || (id.len() == 4
            && (id.starts_with("com") || id.starts_with("lpt"))
            && id.as_bytes()[3].is_ascii_digit());
    (2..=32).contains(&id.len())
        && id.starts_with(|c: char| c.is_ascii_lowercase())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        && !device
}

fn is_program_name(name: &str, windows: bool) -> bool {
    name.len() <= 100
        && name.starts_with(|c: char| c.is_ascii_alphanumeric())
        && !name.ends_with('.')
        && name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        && (!windows || name.to_ascii_lowercase().ends_with(".exe"))
}

/// A text for the user's eyes that cannot disguise the text around it: no
/// control characters, and none that are invisible or turn the direction.
fn is_plain_text(text: &str, longest: usize) -> bool {
    !text.trim().is_empty() && text.chars().count() <= longest && !text.chars().any(is_disguising)
}

fn is_disguising(c: char) -> bool {
    c.is_control()
        || matches!(c as u32,
            0xAD | 0x61C | 0x180E | 0x200B..=0x200F | 0x2028..=0x202E | 0x2060..=0x206F
            | 0xFEFF | 0xFFF9..=0xFFFB | 0xE0000..=0xE007F)
}

/// A text of a broker, made fit to be shown: disguising characters become
/// spaces, and a long text is cut.
pub fn shown_text(text: &str) -> String {
    let mut shown: String = text
        .chars()
        .take(BROKER_MAX_TEXT_CHARS)
        .map(|c| if is_disguising(c) { ' ' } else { c })
        .collect();
    if text.chars().nth(BROKER_MAX_TEXT_CHARS).is_some() {
        shown.push('…');
    }
    shown.trim().to_string()
}

// ---------------------------------------------------------------------------
// Parts of messages
// ---------------------------------------------------------------------------

/// A value of a login. It is not shown when a message is printed.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct BrokerSecretV1(String);

impl BrokerSecretV1 {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// The value itself. Never write it to a log, a setting or a database.
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for BrokerSecretV1 {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

/// Values of a login by their field names.
pub type BrokerValuesV1 = BTreeMap<String, BrokerSecretV1>;

/// One field of a login. The app draws it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerLoginFieldV1 {
    pub name: String,
    pub label: String,
    /// The app hides what is typed.
    #[serde(default)]
    pub secret: bool,
}

/// What a broker's volume counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerVolumeV1 {
    /// No volume is sent.
    None,
    /// The total since the start of the trading day.
    DayTotal,
}

/// When an exchange trades, on the broker's clock ([`BrokerReadyV1::utc_offset_minutes`])
/// and from Monday to Friday.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerHoursV1 {
    /// By the app's own name, as in [`BrokerSymbolV1::exchange`].
    pub exchange: String,
    /// Minutes after midnight: 555 for 09:15.
    pub start_minute: u16,
    /// The first minute that no longer counts. Before the start, it is of the
    /// next day.
    pub end_minute: u16,
}

/// What a volume counts.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerVolumeUnitV1 {
    /// Shares, or units of the goods of a contract.
    Units,
    Lots,
    /// The broker does not document it, and nobody has compared it yet.
    #[default]
    NotKnown,
}

/// What a broker has of the past for the symbols of one exchange. What is not
/// proven is not promised here.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerHistoryV1 {
    /// By the app's own name, as in [`BrokerSymbolV1::exchange`].
    pub exchange: String,
    /// Empty for every kind of this exchange.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub kinds: Vec<BrokerSymbolKindV1>,
    /// How many days back its 1-minute bars go. Zero for none. When that is
    /// not known for sure, a large number such as 36,500: the app asks further
    /// and further back until two answers in a row are empty.
    #[serde(default)]
    pub minute_days: u32,
    /// How many days back its 1-second bars go. Zero for none. The app asks for
    /// [`BrokerBarSizeV1::Second`] only when this is more, so an older program
    /// never gets a size that it does not know. A broker that has only ticks
    /// makes the bars from them, in its program.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub second_days: u32,
    /// How many days back its daily bars go. Zero for none.
    #[serde(default)]
    pub daily_days: u32,
    /// Whether its daily bars are adjusted for splits and bonuses. Then older
    /// ones change after a new one, and the app loads them again.
    #[serde(default)]
    pub daily_adjusted: bool,
    /// Whether it still has the bars of a contract that has ended.
    #[serde(default)]
    pub expired_contracts: bool,
    /// What the volume of a past bar counts. It is always that of this bar.
    #[serde(default)]
    pub volume: BrokerVolumeUnitV1,
    /// What the live volume counts.
    #[serde(default)]
    pub live_volume: BrokerVolumeUnitV1,
}

/// What the program states about itself before anything else.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerReadyV1 {
    pub contract_version: u32,
    /// Empty when no login is needed.
    #[serde(default)]
    pub login_fields: Vec<BrokerLoginFieldV1>,
    /// A few sentences on how to get what the fields ask for.
    #[serde(default)]
    pub login_help: String,
    pub max_symbols: u32,
    /// While it is connected, the program sends something at least this often.
    pub heartbeat_ms: u64,
    /// The time zone of the broker's clock, in minutes east of UTC and in
    /// steps of 15.
    pub utc_offset_minutes: i16,
    /// The smallest step of its times: 1,000,000 for whole seconds.
    pub time_precision_us: u32,
    pub volume: BrokerVolumeV1,
    /// Whether it answers [`HostMessageV1::ListSymbols`]. Such a program also
    /// reads [`BrokerSymbolV1::code`]. Without it, the app asks for single
    /// symbols by their names only.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub gives_symbol_list: bool,
    /// When live prices count, with every session that a price may come from,
    /// such as a closing auction. The app leaves out live prices of other
    /// times, unless the user has set other hours. An exchange with a break has
    /// two entries. One that is not named has no hours, and every price counts.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub trading_hours: Vec<BrokerHoursV1>,
    /// What it has of the past, for each exchange, and for a kind of its own
    /// where that differs: the first line that fits a symbol counts. A symbol
    /// without a line has no past bars. A program that offers history and names
    /// no line at all is asked for minutes only, until nothing older comes.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub history: Vec<BrokerHistoryV1>,
    /// How long the app waits after one answer with bars before it asks the
    /// next question. Zero when the program does not say.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub history_pause_ms: u32,
}

fn is_zero(number: &u32) -> bool {
    *number == 0
}

impl BrokerReadyV1 {
    pub fn check(&self) -> Result<(), String> {
        let refuse = |problem: String| Err(format!("The broker's first answer {problem}."));
        if self.contract_version != BROKER_CONTRACT_VERSION {
            return refuse(format!(
                "names contract version {}, and this app supports version {BROKER_CONTRACT_VERSION}",
                self.contract_version
            ));
        }
        check_fields(&self.login_fields)?;
        if self.max_symbols == 0 {
            return refuse("allows no symbol".to_string());
        }
        if self.heartbeat_ms == 0 || self.time_precision_us == 0 {
            return refuse("has no heartbeat or no precision of its times".to_string());
        }
        if self.utc_offset_minutes % 15 != 0 || self.utc_offset_minutes.abs() > 14 * 60 {
            return refuse("has a time zone that does not exist".to_string());
        }
        let good_hours = self.trading_hours.len() <= MAX_HOURS
            && self.trading_hours.iter().all(|hours| {
                is_plain_text(&hours.exchange, 16)
                    && hours.start_minute < MINUTES_PER_DAY
                    && hours.end_minute < MINUTES_PER_DAY
                    && hours.start_minute != hours.end_minute
            });
        if !good_hours {
            return refuse("has trading hours that do not exist".to_string());
        }
        let good_history = self.history.len() <= MAX_HISTORY
            && self.history.iter().all(|one| {
                is_plain_text(&one.exchange, 16)
                    && one.minute_days <= MAX_DAYS_BACK
                    && one.second_days <= MAX_DAYS_BACK
                    && one.daily_days <= MAX_DAYS_BACK
            });
        if !good_history || self.history_pause_ms > 60_000 {
            return refuse("says something about its history that cannot be".to_string());
        }
        Ok(())
    }
}

fn check_fields(fields: &[BrokerLoginFieldV1]) -> Result<(), String> {
    let mut names = HashSet::new();
    let good = fields.len() <= MAX_LOGIN_FIELDS
        && fields.iter().all(|field| {
            is_plain_text(&field.name, MAX_NAME_CHARS)
                && is_plain_text(&field.label, MAX_NAME_CHARS)
                && names.insert(field.name.as_str())
        });
    if good {
        Ok(())
    } else {
        Err("The broker's login fields need a label and a name of their own.".to_string())
    }
}

/// A symbol by the app's own names.
#[derive(Clone, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerSymbolV1 {
    pub exchange: String,
    pub symbol: String,
    /// The broker's own code from its list, when the app has linked the symbol
    /// to it. It counts then, and the name does not: the same symbol can have
    /// another name in the app. A code that is not in the list any more is not
    /// known. Only sent to a program that gives a list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
}

impl BrokerSymbolV1 {
    /// A symbol by its name alone.
    pub fn new(exchange: impl Into<String>, symbol: impl Into<String>) -> Self {
        Self {
            exchange: exchange.into(),
            symbol: symbol.into(),
            code: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerSymbolKindV1 {
    Share,
    Index,
    Future,
    Call,
    Put,
}

impl BrokerSymbolKindV1 {
    /// Whether it ends on a day.
    pub fn is_contract(self) -> bool {
        matches!(self, Self::Future | Self::Call | Self::Put)
    }

    pub fn is_option(self) -> bool {
        matches!(self, Self::Call | Self::Put)
    }
}

/// One line of the broker's list of symbols.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerListedV1 {
    /// What the broker calls it in a request. No other symbol has the same.
    pub code: String,
    /// The broker's own name of it, for the user, such as `Nifty Bank`.
    pub name: String,
    /// The company, or another word for the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub kind: BrokerSymbolKindV1,
    /// As in [`HostMessageV1::FindSymbols`]: a share or an index is known
    /// there by this very exchange and symbol.
    pub exchange: String,
    /// The exchange's own symbol, without a series. For a contract, that of
    /// its underlying: [`Self::app_symbol`] makes its name.
    pub symbol: String,
    /// The last day of a contract, such as `2026-12-29`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expiry: Option<String>,
    /// Of an option, such as `"25000"` or `"101.25"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub strike: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lot_size: Option<u64>,
    /// The smallest step of its price, such as `"0.05"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price_step: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isin: Option<String>,
}

impl BrokerListedV1 {
    /// The name in the app, and in [`HostMessageV1::FindSymbols`]: the symbol
    /// of a share or an index. A contract also has its last day, such as
    /// `NIFTY-29DEC2026-FUT`, and an option its strike and side, such as
    /// `NIFTY-29DEC2026-25000-CE`. No two contracts have the same.
    pub fn app_symbol(&self) -> String {
        const MONTHS: [&str; 12] = [
            "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC",
        ];
        let Some(expiry) = self.expiry.as_deref().filter(|expiry| is_date(expiry)) else {
            return self.symbol.clone();
        };
        let month = expiry[5..7].parse().map_or(0, |month: usize| month - 1);
        let name = format!(
            "{}-{}{}{}",
            self.symbol,
            &expiry[8..],
            MONTHS[month],
            &expiry[..4]
        );
        let side = match self.kind {
            BrokerSymbolKindV1::Call => "CE",
            BrokerSymbolKindV1::Put => "PE",
            _ => return format!("{name}-FUT"),
        };
        // `25000.00` and `25000` are one strike.
        let strike = self.strike.as_deref().and_then(price_from_text);
        let strike = strike.unwrap_or_default();
        let whole = strike / LIVE_PRICE_SCALE;
        let part = format!("{:08}", strike % LIVE_PRICE_SCALE);
        let part = part.trim_end_matches('0');
        let point = if part.is_empty() { "" } else { "." };
        format!("{name}-{whole}{point}{part}-{side}")
    }

    pub fn check(&self) -> Result<(), String> {
        let refuse = |problem: &str| Err(format!("The broker's list has a symbol {problem}."));
        let fits = |text: &str, most: usize| {
            !text.trim().is_empty()
                && text.chars().count() <= most
                && !text.chars().any(char::is_control)
        };
        let no_or = |text: &Option<String>, most| text.as_deref().is_none_or(|t| fits(t, most));
        if !fits(&self.code, 64) || !fits(&self.exchange, 16) || !fits(&self.symbol, 64) {
            return refuse("without a code or a name, or with a very long one");
        }
        if !fits(&self.name, 100) || !no_or(&self.description, 200) || !no_or(&self.isin, 20) {
            return refuse("with a text that is empty or too long");
        }
        let dated = self.expiry.as_deref().map(is_date);
        if dated != self.kind.is_contract().then_some(true) {
            return refuse("whose last day is missing or wrong");
        }
        let is_price =
            |text: &Option<String>| text.as_deref().map(|t| price_from_text(t).is_some());
        if is_price(&self.strike) != self.kind.is_option().then_some(true) {
            return refuse("whose strike is missing or wrong");
        }
        if is_price(&self.price_step) == Some(false) || self.lot_size == Some(0) {
            return refuse("with a wrong price step or lot size");
        }
        Ok(())
    }
}

/// A day that exists, as `YYYY-MM-DD`.
fn is_date(text: &str) -> bool {
    let bytes = text.as_bytes();
    let form = bytes.len() == 10
        && bytes.iter().enumerate().all(|(place, byte)| match place {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        });
    if !form {
        return false;
    }
    let number = |from: usize, to: usize| text[from..to].parse::<u32>().unwrap_or(0);
    let (year, month, day) = (number(0, 4), number(5, 7), number(8, 10));
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => 0,
    };
    year >= 1900 && (1..=days).contains(&day)
}

/// Whether the broker has a symbol. It says no rather than name a similar one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerFoundV1 {
    pub exchange: String,
    pub symbol: String,
    pub known: bool,
    /// The broker's name of it, for the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// One price. It is a snapshot and need not be every trade.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerPriceV1 {
    /// The symbol's place in the list of [`HostMessageV1::StartPrices`].
    pub symbol: u32,
    /// The exchange's own time in UTC microseconds. Never the time of the PC.
    pub time_us: i64,
    /// Such as `"1234.05"`: a text, so that no digit is lost. See
    /// [`price_from_text`].
    pub price: String,
    /// The volume as [`BrokerReadyV1::volume`] says. Missing for an index.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum BrokerBarSizeV1 {
    /// Only when the program says how many days it has, in
    /// [`BrokerHistoryV1::second_days`]. A second without a trade has no bar.
    #[serde(rename = "1s")]
    Second,
    #[serde(rename = "1m")]
    Minute,
    #[serde(rename = "1d")]
    Day,
}

/// One bar of the past.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerBarV1 {
    /// When it starts, in UTC microseconds.
    pub time_us: i64,
    pub open: String,
    pub high: String,
    pub low: String,
    pub close: String,
    /// Traded in this bar.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub volume: Option<u64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerLogLevelV1 {
    Info,
    Warning,
    Error,
}

/// Reads a price such as `"1234.05"` as a whole number, the price times
/// [`LIVE_PRICE_SCALE`]. Only digits and one point, more than zero, and at
/// most 8 decimals: anything else gives `None`, and nothing is rounded.
pub fn price_from_text(text: &str) -> Option<i64> {
    let (whole, part) = text.split_once('.').unwrap_or((text, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if whole.is_empty()
        || !digits(whole)
        || !digits(part)
        || part.len() > 8
        || (part.is_empty() && text.contains('.'))
    {
        return None;
    }
    let part: i64 = format!("{part:0<8}").parse().ok()?;
    whole
        .parse::<i64>()
        .ok()?
        .checked_mul(LIVE_PRICE_SCALE)?
        .checked_add(part)
        .filter(|price| *price > 0)
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/// What the app says to the program.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HostMessageV1 {
    Hello {
        contract_version: u32,
    },
    /// Log in with what the user typed and what the program saved before.
    Login {
        #[serde(default)]
        values: BrokerValuesV1,
        #[serde(default)]
        saved: BrokerValuesV1,
    },
    Logout,
    /// What the user answered to [`BrokerMessageV1::Ask`]. Without values,
    /// the user does not want to go on.
    Answer {
        request_id: u64,
        #[serde(default)]
        values: Option<BrokerValuesV1>,
    },
    /// The address the browser came back to. Without one, the user gave up.
    BrowserReturned {
        request_id: u64,
        #[serde(default)]
        address: Option<BrokerSecretV1>,
    },
    /// Whether the broker has these very symbols. A contract is asked for by
    /// its [`BrokerListedV1::app_symbol`].
    FindSymbols {
        request_id: u64,
        symbols: Vec<BrokerSymbolV1>,
    },
    /// Everything of these kinds that the broker has. Only sent to a program
    /// that says [`BrokerReadyV1::gives_symbol_list`]. It may take a minute,
    /// and needs no login unless the broker wants one for it.
    ListSymbols {
        request_id: u64,
        kinds: Vec<BrokerSymbolKindV1>,
    },
    /// Connect and send the prices of these symbols. It replaces an earlier
    /// list.
    StartPrices {
        symbols: Vec<BrokerSymbolV1>,
    },
    StopPrices,
    /// The bars that start at `from_us` or later, and before `to_us`.
    History {
        request_id: u64,
        symbol: BrokerSymbolV1,
        size: BrokerBarSizeV1,
        from_us: i64,
        to_us: i64,
    },
    Stop,
    /// A message of a later version. The program leaves it out.
    #[serde(other)]
    Unknown,
}

impl HostMessageV1 {
    /// Reads one line of the app, for a program written in Rust.
    pub fn from_line(line: &str) -> Result<Self, String> {
        serde_json::from_str(line)
            .map_err(|error| format!("Not a valid message (column {}).", error.column()))
    }
}

/// What the program says to the app.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum BrokerMessageV1 {
    Ready(BrokerReadyV1),
    /// The answer to a login and to [`HostMessageV1::Logout`], after every
    /// [`Self::SaveSecret`] and [`Self::DeleteSecret`] that belongs to it: the
    /// app may end the program right after it. `problem` never repeats what
    /// the user typed.
    LoginState {
        logged_in: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        ends_at_us: Option<i64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        problem: Option<String>,
    },
    /// Ask the user for something during a login, such as a one-time password.
    Ask {
        request_id: u64,
        fields: Vec<BrokerLoginFieldV1>,
    },
    /// Open the broker's login page. The app waits until the browser comes
    /// back to `return_to`, an address on this PC such as
    /// `http://127.0.0.1:4711/back`: `http`, one of `127.0.0.1`, `localhost`
    /// and `[::1]`, and no `?`. The page itself has to be `https`, or on this
    /// PC. Any page in the browser could call `return_to`, so the program has
    /// to check that the answer belongs to its own question.
    OpenBrowser {
        request_id: u64,
        address: BrokerSecretV1,
        return_to: String,
    },
    /// Keep a value for the next login. The app encrypts it.
    SaveSecret {
        name: String,
        value: BrokerSecretV1,
    },
    DeleteSecret {
        name: String,
    },
    /// One answer for each symbol that was asked for, in the same order.
    Symbols {
        request_id: u64,
        symbols: Vec<BrokerFoundV1>,
    },
    /// The broker's list. With `more`, another message follows. A kind that
    /// the broker does not have is left out.
    SymbolList {
        request_id: u64,
        symbols: Vec<BrokerListedV1>,
        #[serde(default)]
        more: bool,
    },
    /// Prices can arrive now.
    Connected,
    Disconnected {
        reason: String,
    },
    Prices {
        prices: Vec<BrokerPriceV1>,
    },
    /// Connected, and nothing new.
    Alive,
    /// No more prices of this symbol.
    Removed {
        symbol: u32,
        reason: String,
    },
    /// The program could not keep up and left out this many prices.
    Skipped {
        count: u64,
    },
    /// Bars, the oldest first. With `more`, another message follows.
    Bars {
        request_id: u64,
        bars: Vec<BrokerBarV1>,
        #[serde(default)]
        more: bool,
    },
    Log {
        level: BrokerLogLevelV1,
        message: String,
    },
    /// Something the app asked for did not work.
    Failed {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        request_id: Option<u64>,
        message: String,
    },
    /// A message this version does not know. The app leaves it out.
    #[serde(other)]
    Unknown,
}

impl BrokerMessageV1 {
    /// Reads one line of a program. The error never repeats the line, because
    /// it could hold a part of a login.
    pub fn from_line(line: &str) -> Result<Self, String> {
        let message: Self = serde_json::from_str(line).map_err(|error| {
            format!(
                "The broker sent a line that is no valid message (column {}).",
                error.column()
            )
        })?;
        message.check()?;
        Ok(message)
    }

    fn check(&self) -> Result<(), String> {
        match self {
            Self::Ask { fields, .. } if fields.is_empty() => {
                Err("The broker asked for nothing.".to_string())
            }
            Self::Ask { fields, .. } => check_fields(fields),
            Self::Prices { prices } => {
                if prices.len() > BROKER_MAX_PRICES {
                    return Err(format!(
                        "The broker sent more than {BROKER_MAX_PRICES} prices at a time."
                    ));
                }
                if prices
                    .iter()
                    .any(|price| price.time_us <= 0 || price_from_text(&price.price).is_none())
                {
                    return Err("The broker sent a price or a time that is not valid.".to_string());
                }
                Ok(())
            }
            Self::Bars { bars, .. } => check_bars(bars),
            Self::SymbolList { symbols, .. } => {
                if symbols.len() > BROKER_MAX_LISTED {
                    return Err(format!(
                        "The broker sent more than {BROKER_MAX_LISTED} symbols at a time."
                    ));
                }
                symbols.iter().try_for_each(BrokerListedV1::check)
            }
            _ => Ok(()),
        }
    }
}

fn check_bars(bars: &[BrokerBarV1]) -> Result<(), String> {
    if bars.len() > BROKER_MAX_BARS {
        return Err(format!(
            "The broker sent more than {BROKER_MAX_BARS} bars at a time."
        ));
    }
    let in_order = bars
        .windows(2)
        .all(|pair| pair[0].time_us < pair[1].time_us);
    let good = bars.iter().all(|bar| {
        let prices = [&bar.open, &bar.high, &bar.low, &bar.close].map(|text| price_from_text(text));
        let [Some(open), Some(high), Some(low), Some(close)] = prices else {
            return false;
        };
        bar.time_us > 0 && low <= open.min(close) && high >= open.max(close)
    });
    if in_order && good {
        Ok(())
    } else {
        Err("The broker sent a bar that is not valid or not in its place.".to_string())
    }
}

/// Writes a message as one line, with its line end.
pub fn broker_line<T: Serialize>(message: &T) -> Result<String, String> {
    let mut line = serde_json::to_string(message)
        .map_err(|_| "The message could not be written.".to_string())?;
    line.push('\n');
    if line.len() > BROKER_MAX_LINE_BYTES {
        return Err("The message is too long.".to_string());
    }
    Ok(line)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn manifest() -> serde_json::Value {
        json!({
            "id": "sample", "name": "Sample", "version": "1.0.0", "publisher": "Someone",
            "contractVersion": 1, "program": {"windows": "a.exe", "linux": "a", "macos": "a"},
            "offers": ["symbols", "livePrices"]
        })
    }

    #[test]
    fn a_manifest_is_read_and_a_wrong_one_is_refused_with_a_reason() {
        let good = BrokerManifestV1::parse(&manifest().to_string()).unwrap();
        assert!(good.offers(BrokerOfferV1::LivePrices) && !good.offers(BrokerOfferV1::Trading));
        assert!(good.program_here().is_some());
        let changes = [
            ("id", json!("Sample"), "needs an id"),
            ("id", json!("../x"), "needs an id"),
            ("id", json!("con"), "needs an id"),
            ("id", json!("com1"), "needs an id"),
            ("name", json!(" "), "needs a name"),
            ("name", json!("Good\u{202e}live"), "needs a name"),
            ("publisher", json!("x".repeat(61)), "needs a publisher"),
            ("contractVersion", json!(2), "contract version 2"),
            ("program", json!({}), "names no program"),
            (
                "program",
                json!({"windows": "..\\a.exe"}),
                "plain file name",
            ),
            ("program", json!({"windows": "a.cmd"}), "plain file name"),
            ("program", json!({"linux": "/bin/sh"}), "plain file name"),
            ("offers", json!([]), "must say what"),
            ("offers", json!(["symbols", "symbols"]), "must say what"),
            ("offers", json!(["magic"]), "is not valid"),
            ("extra", json!(1), "is not valid"),
            ("assembly", json!("X.dll"), "DhamTaHub-X"),
        ];
        for (field, value, reason) in changes {
            let mut wrong = manifest();
            wrong[field] = value;
            let error = BrokerManifestV1::parse(&wrong.to_string()).unwrap_err();
            assert!(error.contains(reason), "{field}: {error}");
        }
    }

    #[test]
    fn a_price_text_is_read_without_rounding() {
        assert_eq!(price_from_text("1234.05"), Some(123_405_000_000));
        assert_eq!(price_from_text("0.00000001"), Some(1));
        assert_eq!(price_from_text("7"), Some(700_000_000));
        for wrong in [
            "",
            "0",
            "0.0",
            "-1",
            "+1",
            "1.",
            ".5",
            "1e3",
            "1,5",
            " 1",
            "NaN",
            "1.123456789",
            "99999999999999",
        ] {
            assert_eq!(price_from_text(wrong), None, "{wrong}");
        }
    }

    #[test]
    fn a_login_is_not_shown_when_a_message_is_printed() {
        let message = HostMessageV1::Login {
            values: BTreeMap::from([("pin".to_string(), BrokerSecretV1::new("4711"))]),
            saved: BTreeMap::from([("token".to_string(), BrokerSecretV1::new("abcdef"))]),
        };
        let printed = format!("{message:?}");
        assert!(!printed.contains("4711") && !printed.contains("abcdef"));
        // The program does get them.
        assert!(broker_line(&message).unwrap().contains("4711"));
        let error = BrokerMessageV1::from_line(r#"{"type":"saveSecret","name":"t","value":4711}"#)
            .unwrap_err();
        assert!(!error.contains("4711"), "{error}");
    }

    #[test]
    fn messages_keep_their_written_form() {
        let line = broker_line(&HostMessageV1::StartPrices {
            symbols: vec![BrokerSymbolV1::new("X", "ABC")],
        })
        .unwrap();
        assert_eq!(
            line,
            "{\"type\":\"startPrices\",\"symbols\":[{\"exchange\":\"X\",\"symbol\":\"ABC\"}]}\n"
        );
        let read = BrokerMessageV1::from_line(
            r#"{"type":"prices","prices":[{"symbol":0,"timeUs":5,"price":"1.5","volume":9}]}"#,
        )
        .unwrap();
        assert!(matches!(read, BrokerMessageV1::Prices { prices } if prices[0].volume == Some(9)));
        // No order can be asked for: the word is not part of the contract.
        assert_eq!(
            serde_json::from_str::<HostMessageV1>(r#"{"type":"placeOrder","quantity":1}"#).unwrap(),
            HostMessageV1::Unknown
        );
        assert_eq!(
            BrokerMessageV1::from_line(r#"{"type":"news","text":"later"}"#).unwrap(),
            BrokerMessageV1::Unknown
        );
    }

    fn listed(change: serde_json::Value) -> Result<BrokerMessageV1, String> {
        let mut symbol = json!({
            "code": "NSE|2885", "name": "RELIANCE-EQ", "kind": "share",
            "exchange": "NSE", "symbol": "RELIANCE", "later": 1
        });
        for (name, value) in change.as_object().unwrap() {
            symbol[name] = value.clone();
        }
        let line = json!({"type": "symbolList", "requestId": 1, "symbols": [symbol]});
        BrokerMessageV1::from_line(&line.to_string())
    }

    #[test]
    fn a_list_of_symbols_is_checked() {
        for good in [
            json!({}),
            json!({"kind": "index", "exchange": "NSE_INDEX", "symbol": "BANKNIFTY"}),
            json!({"isin": "INE002A01018", "lotSize": 1, "priceStep": "0.05"}),
            json!({"kind": "future", "expiry": "2026-12-29", "lotSize": 65}),
            json!({"kind": "put", "expiry": "2028-02-29", "strike": "101.25"}),
        ] {
            assert!(listed(good.clone()).is_ok(), "{good}");
        }
        for wrong in [
            json!({"code": ""}),
            json!({"symbol": " "}),
            json!({"exchange": "x".repeat(17)}),
            json!({"name": "a\nb"}),
            json!({"kind": "bond"}),
            json!({"kind": "future"}),
            json!({"kind": "future", "expiry": "2026-02-29"}),
            json!({"kind": "future", "expiry": "29-12-2026"}),
            json!({"kind": "future", "expiry": "2026-12-29", "strike": "5"}),
            json!({"kind": "call", "expiry": "2026-12-29"}),
            json!({"kind": "call", "expiry": "2026-12-29", "strike": "0"}),
            json!({"expiry": "2026-12-29"}),
            json!({"priceStep": "0"}),
            json!({"lotSize": 0}),
        ] {
            assert!(listed(wrong.clone()).is_err(), "{wrong}");
        }
    }

    #[test]
    fn a_contract_has_a_name_of_its_own() {
        let name = |change| match listed(change).unwrap() {
            BrokerMessageV1::SymbolList { symbols, .. } => symbols[0].app_symbol(),
            other => panic!("{other:?}"),
        };
        let nifty = |kind: &str, strike: Option<&str>| {
            let mut one = json!({"symbol": "NIFTY", "kind": kind, "expiry": "2026-12-29"});
            if let Some(strike) = strike {
                one["strike"] = strike.into();
            }
            name(one)
        };
        assert_eq!(name(json!({"symbol": "BAJAJ-AUTO"})), "BAJAJ-AUTO");
        assert_eq!(nifty("future", None), "NIFTY-29DEC2026-FUT");
        for strike in ["25000", "25000.00", "025000"] {
            assert_eq!(nifty("call", Some(strike)), "NIFTY-29DEC2026-25000-CE");
        }
        assert_eq!(nifty("put", Some("102.50")), "NIFTY-29DEC2026-102.5-PE");
        assert_eq!(nifty("put", Some("0.05")), "NIFTY-29DEC2026-0.05-PE");
    }

    /// A program of today does not know the list, and an app of today does
    /// not know that a program could give one.
    #[test]
    fn the_list_is_an_addition_that_nobody_has_to_know() {
        let old = r#"{"type":"ready","contractVersion":1,"maxSymbols":5,"heartbeatMs":1,"utcOffsetMinutes":0,"timePrecisionUs":1,"volume":"none"}"#;
        let BrokerMessageV1::Ready(ready) = BrokerMessageV1::from_line(old).unwrap() else {
            panic!("no answer")
        };
        assert!(!ready.gives_symbol_list);
        // Nothing new is written for a program without a list.
        assert!(!broker_line(&ready).unwrap().contains("givesSymbolList"));
        let mut symbol = BrokerSymbolV1::new("NSE", "BANKNIFTY");
        assert!(!broker_line(&symbol).unwrap().contains("code"));
        symbol.code = Some("NSE|26009".to_string());
        assert_eq!(
            broker_line(&symbol).unwrap(),
            "{\"exchange\":\"NSE\",\"symbol\":\"BANKNIFTY\",\"code\":\"NSE|26009\"}\n"
        );
    }

    #[test]
    fn trading_hours_are_an_addition_and_are_checked() {
        let ready = |hours: serde_json::Value| {
            let line = json!({
                "type": "ready", "contractVersion": 1, "maxSymbols": 5, "heartbeatMs": 1,
                "utcOffsetMinutes": 330, "timePrecisionUs": 1, "volume": "none",
                "tradingHours": hours
            });
            match BrokerMessageV1::from_line(&line.to_string()).unwrap() {
                BrokerMessageV1::Ready(ready) => ready,
                _ => panic!("no answer"),
            }
        };
        let good = json!([{"exchange": "NSE", "startMinute": 555, "endMinute": 945}]);
        let good = ready(good);
        assert_eq!(good.trading_hours[0].end_minute, 945);
        assert!(good.check().is_ok());
        // A program that names none writes nothing new.
        let none = ready(json!([]));
        assert!(none.check().is_ok());
        assert!(!broker_line(&none).unwrap().contains("tradingHours"));
        for wrong in [
            json!([{"exchange": "", "startMinute": 555, "endMinute": 945}]),
            json!([{"exchange": "NSE", "startMinute": 555, "endMinute": 555}]),
            json!([{"exchange": "NSE", "startMinute": 555, "endMinute": 1440}]),
        ] {
            assert!(ready(wrong.clone()).check().is_err(), "{wrong}");
        }
    }

    #[test]
    fn what_a_broker_has_of_the_past_is_an_addition_and_is_checked() {
        let ready = |history: serde_json::Value, pause: u32| {
            let line = json!({
                "type": "ready", "contractVersion": 1, "maxSymbols": 5, "heartbeatMs": 1,
                "utcOffsetMinutes": 330, "timePrecisionUs": 1, "volume": "none",
                "history": history, "historyPauseMs": pause
            });
            match BrokerMessageV1::from_line(&line.to_string()).unwrap() {
                BrokerMessageV1::Ready(ready) => ready,
                _ => panic!("no answer"),
            }
        };
        let good = ready(
            json!([{"exchange": "MCX", "kinds": ["future"], "minuteDays": 149}]),
            350,
        );
        assert!(good.check().is_ok());
        // What is not said is not promised.
        let one = &good.history[0];
        assert!(one.daily_days == 0 && !one.expired_contracts && !one.daily_adjusted);
        assert_eq!(one.second_days, 0);
        // An app of before does not see that there is something new.
        assert!(!broker_line(&good).unwrap().contains("secondDays"));
        let seconds = ready(json!([{"exchange": "MCX", "secondDays": 7}]), 0);
        assert!(seconds.check().is_ok());
        assert_eq!(seconds.history[0].second_days, 7);
        let size = serde_json::to_value(BrokerBarSizeV1::Second).unwrap();
        assert_eq!(size, json!("1s"));
        assert!(
            ready(json!([{"exchange": "MCX", "secondDays": 1_000_000}]), 0)
                .check()
                .is_err()
        );
        assert_eq!(one.volume, BrokerVolumeUnitV1::NotKnown);
        let none = ready(json!([]), 0);
        assert!(!broker_line(&none).unwrap().contains("history"));
        assert!(ready(json!([{"exchange": ""}]), 0).check().is_err());
        assert!(ready(json!([]), 60_001).check().is_err());
    }

    #[test]
    fn wrong_prices_and_bars_are_refused() {
        for line in [
            r#"{"type":"prices","prices":[{"symbol":0,"timeUs":5,"price":"0"}]}"#,
            r#"{"type":"prices","prices":[{"symbol":0,"timeUs":0,"price":"1"}]}"#,
            r#"{"type":"prices","prices":[{"symbol":0,"timeUs":5,"price":1.5}]}"#,
            r#"{"type":"bars","requestId":1,"bars":[{"timeUs":5,"open":"2","high":"1","low":"1","close":"1"}]}"#,
            r#"{"type":"bars","requestId":1,"bars":[{"timeUs":5,"open":"1","high":"1","low":"1","close":"1"},{"timeUs":5,"open":"1","high":"1","low":"1","close":"1"}]}"#,
            r#"{"type":"ask","requestId":1,"fields":[]}"#,
            "not json",
        ] {
            assert!(BrokerMessageV1::from_line(line).is_err(), "{line}");
        }
    }

    #[test]
    fn a_text_of_a_broker_is_made_fit_to_be_shown() {
        assert_eq!(shown_text("a\nb\u{202e}c"), "a b c");
        assert!(shown_text(&"x".repeat(900)).chars().count() == BROKER_MAX_TEXT_CHARS + 1);
    }
}
