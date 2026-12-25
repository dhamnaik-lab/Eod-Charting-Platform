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
/// The most characters of a text the user may see.
pub const BROKER_MAX_TEXT_CHARS: usize = 500;

const MAX_NAME_CHARS: usize = 60;
const MAX_LOGIN_FIELDS: usize = 12;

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
    FindSymbols {
        request_id: u64,
        symbols: Vec<BrokerSymbolV1>,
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
            symbols: vec![BrokerSymbolV1 {
                exchange: "X".to_string(),
                symbol: "ABC".to_string(),
            }],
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
