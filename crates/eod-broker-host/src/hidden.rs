//! What must not be shown: the values of a login. A text of a broker that
//! repeats one is shown without it.

use eod_plugin_sdk::broker::{shown_text, BrokerSecretV1};

/// Shorter ones are in half of all words, and would only spoil a text.
const SHORTEST_HIDDEN: usize = 3;
/// A broker that sends a new key every minute must not fill the memory.
const MOST_HIDDEN: usize = 256;

#[derive(Default)]
pub(crate) struct Hidden {
    secrets: Vec<String>,
}

impl Hidden {
    pub(crate) fn hide(&mut self, value: &BrokerSecretV1) {
        let value = value.reveal().trim();
        if value.chars().count() < SHORTEST_HIDDEN || self.secrets.iter().any(|old| old == value) {
            return;
        }
        if self.secrets.len() >= MOST_HIDDEN {
            self.secrets.remove(0);
        }
        self.secrets.push(value.to_string());
    }

    /// A text of the broker, fit to be shown and without its secrets.
    pub(crate) fn shown(&self, text: &str) -> String {
        let mut secrets: Vec<&str> = self.secrets.iter().map(String::as_str).collect();
        // The longest first: one can be a part of another.
        secrets.sort_by_key(|secret| std::cmp::Reverse(secret.len()));
        let text = secrets
            .into_iter()
            .fold(text.to_string(), |text, secret| text.replace(secret, "***"));
        shown_text(&text)
    }
}
