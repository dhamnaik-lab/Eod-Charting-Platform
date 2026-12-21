//! Dependency keys for incremental validation (CA-06),
//! version `CA_VALIDATION_DEPENDENCY_V1`.
//!
//! A stored validation result may be reused only when every input it
//! depended on is unchanged. Anything missing, untrusted or changed forces a
//! new check. Reuse concerns the displayed preparation result only: approval
//! is always rechecked in the backend, whatever a checkpoint says.
use serde::{Deserialize, Serialize};

use crate::event_date_identity::sha256_hex;

pub const RULES_VERSION: &str = "CA_VALIDATION_DEPENDENCY_V1";
/// A checkpoint older than this many days is checked again in any case.
pub const MAX_CHECKPOINT_AGE_DAYS: i64 = 7;
const PART_LENGTH: usize = 16;

/// Every input one validation result depends on. `None` means the input could
/// not be read or is not trusted, which forces a new check.
#[derive(Clone, Debug, PartialEq, Eq, Default)]
pub struct Dependencies {
    pub database: Option<String>,
    pub exchange: Option<String>,
    pub import_id: i64,
    /// This import and its same-day companions, with their action types.
    pub components: Option<String>,
    pub source_revision: Option<String>,
    pub parsed_terms: Option<String>,
    pub dated_identity: Option<String>,
    pub policy: Option<String>,
    pub price_window: Option<String>,
    pub related_ledger: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum Reason {
    FullRecheckRequested,
    NoCheckpoint,
    DependencyUnavailable,
    CheckpointUnreadable,
    CheckpointTooOld,
    StoredResultMissing,
    DatabaseChanged,
    ExchangeChanged,
    ComponentSetChanged,
    SourceRevised,
    TermsChanged,
    IdentityChanged,
    PolicyChanged,
    PriceWindowChanged,
    LedgerChanged,
}

const PARTS: [(&str, Reason); 9] = [
    ("database", Reason::DatabaseChanged),
    ("exchange", Reason::ExchangeChanged),
    ("components", Reason::ComponentSetChanged),
    ("source", Reason::SourceRevised),
    ("terms", Reason::TermsChanged),
    ("identity", Reason::IdentityChanged),
    ("policy", Reason::PolicyChanged),
    ("price", Reason::PriceWindowChanged),
    ("ledger", Reason::LedgerChanged),
];

impl Dependencies {
    fn values(&self) -> [&Option<String>; 9] {
        [
            &self.database,
            &self.exchange,
            &self.components,
            &self.source_revision,
            &self.parsed_terms,
            &self.dated_identity,
            &self.policy,
            &self.price_window,
            &self.related_ledger,
        ]
    }

    /// Names of the inputs that could not be read.
    pub fn unavailable(&self) -> Vec<&'static str> {
        self.values()
            .iter()
            .zip(PARTS.iter())
            .filter(|(value, _)| value.as_deref().map(str::is_empty).unwrap_or(true))
            .map(|(_, (name, _))| *name)
            .collect()
    }

    /// One short digest per input, joined with dots, or `None` when any
    /// input is unavailable.
    pub fn key(&self) -> Option<String> {
        if !self.unavailable().is_empty() {
            return None;
        }
        Some(
            self.values()
                .iter()
                .zip(PARTS.iter())
                .map(|(value, (name, _))| {
                    let text = format!(
                        "{RULES_VERSION}\u{0}{name}\u{0}{}\u{0}{}",
                        self.import_id,
                        value.as_deref().unwrap_or("")
                    );
                    sha256_hex(text.as_bytes())[..PART_LENGTH].to_string()
                })
                .collect::<Vec<_>>()
                .join("."),
        )
    }
}

/// What was true when a validation result was stored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checkpoint {
    /// Dependency key at the time of the check.
    #[serde(rename = "k")]
    pub key: String,
    /// Id of the stored validation result the key describes.
    #[serde(rename = "s")]
    pub result_id: i64,
    /// Day the checkpoint was recorded, as days since 1970-01-01 (UTC).
    #[serde(rename = "d")]
    pub recorded_day: i64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    rename_all = "SCREAMING_SNAKE_CASE",
    tag = "action",
    content = "reasons"
)]
pub enum Decision {
    Reuse,
    Recompute(Vec<Reason>),
}

/// Decide whether a stored result may be reused. Every doubt recomputes.
pub fn decide(
    checkpoint: Option<&Checkpoint>,
    current: &Dependencies,
    latest_result_id: Option<i64>,
    today: i64,
    full_recheck: bool,
) -> Decision {
    if full_recheck {
        return Decision::Recompute(vec![Reason::FullRecheckRequested]);
    }
    let Some(current_key) = current.key() else {
        return Decision::Recompute(vec![Reason::DependencyUnavailable]);
    };
    let Some(checkpoint) = checkpoint else {
        return Decision::Recompute(vec![Reason::NoCheckpoint]);
    };
    let stored: Vec<&str> = checkpoint.key.split('.').collect();
    let now: Vec<&str> = current_key.split('.').collect();
    if stored.len() != PARTS.len() || stored.iter().any(|part| part.len() != PART_LENGTH) {
        return Decision::Recompute(vec![Reason::CheckpointUnreadable]);
    }
    let mut reasons: Vec<Reason> = stored
        .iter()
        .zip(now.iter())
        .zip(PARTS.iter())
        .filter(|((before, after), _)| before != after)
        .map(|(_, (_, reason))| *reason)
        .collect();
    if latest_result_id != Some(checkpoint.result_id) {
        reasons.push(Reason::StoredResultMissing);
    }
    let age = today - checkpoint.recorded_day;
    if !(0..=MAX_CHECKPOINT_AGE_DAYS).contains(&age) {
        reasons.push(Reason::CheckpointTooOld);
    }
    if reasons.is_empty() {
        Decision::Reuse
    } else {
        reasons.sort_unstable();
        Decision::Recompute(reasons)
    }
}

#[cfg(test)]
mod tests;
