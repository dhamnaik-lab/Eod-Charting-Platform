//! What the user chose for live prices: which broker gives them, and the
//! watchlist of each broker. Kept in `<root>/live.json`, beside the list of
//! approved brokers.
//!
//! Nothing of a login is here. A file that cannot be read counts as no choice,
//! and the user picks again.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use eod_plugin_sdk::broker::{shown_text, BrokerHoursV1, BrokerReadyV1};
use serde::{Deserialize, Serialize};

use crate::files::patiently;

const FILE_VERSION: u32 = 1;

/// A watchlist of the open database, by its number and its name. Both must
/// still fit when the user connects, so that another database, where the
/// number means another list, is not used by mistake.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrokerWatchlist {
    pub id: i64,
    pub name: String,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct LiveChoice {
    pub(crate) watchlist: Option<BrokerWatchlist>,
    /// What the broker's program said the last time it ran.
    pub(crate) max_symbols: Option<u32>,
    /// The clock of the broker. Missing before its program has run.
    pub(crate) utc_offset_minutes: Option<i16>,
    /// On that clock.
    pub(crate) trading_hours: Vec<BrokerHoursV1>,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub(crate) struct LiveContent {
    version: u32,
    /// The one broker that gives live prices.
    pub(crate) live_broker: Option<String>,
    pub(crate) brokers: BTreeMap<String, LiveChoice>,
}

pub(crate) struct LiveChoices {
    path: PathBuf,
    /// One change at a time.
    changing: Mutex<()>,
}

impl LiveChoices {
    pub(crate) fn new(root: &std::path::Path) -> Self {
        Self {
            path: root.join("live.json"),
            changing: Mutex::default(),
        }
    }

    pub(crate) fn read(&self) -> LiveContent {
        patiently(|| fs::read(&self.path))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<LiveContent>(&bytes).ok())
            .filter(|content| content.version == FILE_VERSION)
            .unwrap_or_default()
    }

    pub(crate) fn change(&self, change: impl FnOnce(&mut LiveContent)) -> Result<(), String> {
        let _one = self.changing.lock().unwrap_or_else(PoisonError::into_inner);
        let mut content = self.read();
        change(&mut content);
        content.version = FILE_VERSION;
        let failed = |error: std::io::Error| format!("The choice could not be saved: {error}");
        let text = serde_json::to_vec_pretty(&content)
            .map_err(|error| failed(std::io::Error::other(error)))?;
        let new = self.path.with_extension("json.new");
        let write = || -> std::io::Result<()> {
            if let Some(folder) = self.path.parent() {
                fs::create_dir_all(folder)?;
            }
            let mut file = File::create(&new)?;
            file.write_all(&text)?;
            file.sync_all()?;
            drop(file);
            patiently(|| fs::rename(&new, &self.path))
        };
        write().map_err(failed)
    }

    /// Remembers how many symbols a broker allows, its clock and its trading
    /// hours, so that they can be shown before the next connection. A failure
    /// costs only that.
    pub(crate) fn learn(&self, id: &str, ready: &BrokerReadyV1) {
        let known = self.read().brokers.remove(id).unwrap_or_default();
        if known.max_symbols == Some(ready.max_symbols)
            && known.utc_offset_minutes == Some(ready.utc_offset_minutes)
            && known.trading_hours == ready.trading_hours
        {
            return;
        }
        let _ = self.change(|content| {
            let choice = content.brokers.entry(id.to_string()).or_default();
            choice.max_symbols = Some(ready.max_symbols);
            choice.utc_offset_minutes = Some(ready.utc_offset_minutes);
            choice.trading_hours.clone_from(&ready.trading_hours);
        });
    }
}

impl BrokerWatchlist {
    /// The name as it may be kept and shown.
    pub(crate) fn checked(self) -> Result<Self, String> {
        let name = shown_text(&self.name);
        if name.is_empty() || self.id <= 0 {
            return Err("Pick a watchlist.".to_string());
        }
        Ok(Self { id: self.id, name })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_program_said_is_known_before_it_runs_again() {
        let folder = tempfile::tempdir().unwrap();
        let old = r#"{"version": 1, "liveBroker": "a", "brokers": {"a": {"maxSymbols": 500}}}"#;
        fs::write(folder.path().join("live.json"), old).unwrap();
        let choices = LiveChoices::new(folder.path());
        let known = || choices.read().brokers.remove("a").unwrap();
        assert_eq!(known().max_symbols, Some(500));
        assert_eq!(known().utc_offset_minutes, None);

        let ready = r#"{"contractVersion": 1, "maxSymbols": 500, "heartbeatMs": 1000,
            "utcOffsetMinutes": 330, "timePrecisionUs": 1, "volume": "none",
            "tradingHours": [{"exchange": "NSE", "startMinute": 555, "endMinute": 945}]}"#;
        let mut ready: BrokerReadyV1 = serde_json::from_str(ready).unwrap();
        choices.learn("a", &ready);
        assert_eq!(known().utc_offset_minutes, Some(330));
        assert_eq!(known().trading_hours, ready.trading_hours);
        // A new version of the program has other hours.
        ready.trading_hours[0].end_minute = 960;
        choices.learn("a", &ready);
        assert_eq!(known().trading_hours[0].end_minute, 960);
        assert_eq!(choices.read().live_broker.as_deref(), Some("a"));
    }
}
