//! The live feed contract: how a plugin hands trades to Core as they happen.
//!
//! A feed plugin implements [`LiveFeedV1`]. Core runs it on a thread of its
//! own and hands it a [`LiveFeedSinkV1`]. The feed sends trades, says when it
//! lost and found its connection, and stops when it is told to. Core writes
//! every trade to its live tick log before anything else is done with it, and
//! alone decides what is stored and when.
//!
//! What a feed must state is in [`LiveFeedInfoV1`]. A sign-in, a token or a
//! broker's own symbol number stays inside the plugin: none of them has a
//! field here, so none can reach Core's files or its log.
//!
//! No market is named here: no trading hours, no calendar and no symbol list.

use crate::v1::{PluginError, PluginResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// Prices cross this contract as whole numbers: the price times 100,000,000.
/// It is the scale the tick store keeps, so no price is ever rounded.
pub const LIVE_PRICE_SCALE: i64 = 100_000_000;

/// The most trades one call of [`LiveFeedSinkV1::trades`] may carry.
pub const LIVE_MAX_TRADES_PER_CALL: usize = 4_096;

/// The error code [`LiveFeedSinkV1`] answers with once Core has stopped the
/// feed. A feed that sees it returns from [`LiveFeedV1::run`].
pub const LIVE_FEED_STOPPED: &str = "LIVE_FEED_STOPPED";

/// Whether a feed brings today's trades or plays stored ones again.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LiveFeedKindV1 {
    Live,
    Replay,
}

/// One symbol of a feed and the names Core stores it under.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSymbolV1 {
    pub exchange: String,
    pub symbol: String,
}

/// How far a feed's sequence numbers can be trusted to be unique.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LiveSequenceScopeV1 {
    /// The feed gives no sequence number.
    None,
    /// Each symbol counts on its own.
    PerSymbol,
    /// One count runs over every symbol of the feed.
    PerFeed,
}

/// What a feed states about itself before it starts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveFeedInfoV1 {
    /// A short id such as `core-replay`. It is stored with every gap.
    pub feed_id: String,
    /// The name the screen shows.
    pub name: String,
    pub kind: LiveFeedKindV1,
    /// The symbols, in the order trades name them by.
    pub symbols: Vec<LiveSymbolV1>,
    /// The time zone the provider's clock runs in, as minutes east of UTC in
    /// steps of 15. Trades themselves carry UTC; the feed converts them.
    pub utc_offset_minutes: i16,
    /// The smallest step of the provider's times: 1,000,000 for whole seconds.
    pub time_precision_us: u32,
    /// How many decimals a size carries: 0 to 9.
    pub size_decimals: u32,
    pub sequence: LiveSequenceScopeV1,
    /// The feed calls [`LiveFeedSinkV1::heartbeat`] at least this often while
    /// it is connected and no trade comes.
    pub heartbeat_ms: u64,
}

/// The side of a trade: what the taker did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LiveSideV1 {
    #[default]
    Unknown,
    Buy,
    Sell,
}

/// One trade.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct LiveTradeV1 {
    /// The symbol's place in [`LiveFeedInfoV1::symbols`].
    pub symbol_index: u32,
    /// The exchange's own time of the trade, in UTC microseconds. Never the
    /// time it arrived.
    pub time_us: i64,
    /// The price times [`LIVE_PRICE_SCALE`].
    pub price: i64,
    /// The size of this one trade, times ten to the power of
    /// [`LiveFeedInfoV1::size_decimals`]. A provider that sends a running
    /// total goes through [`RunningTotalsV1`] first.
    pub size: u64,
    pub side: LiveSideV1,
    /// The provider's number of this trade, when it gives one.
    pub sequence: Option<u64>,
}

/// Core's side of a running feed. Every call may wait: when Core cannot keep
/// up, the feed is slowed down and no trade is dropped.
///
/// An error with the code [`LIVE_FEED_STOPPED`] means that the feed is to
/// return. Trades of a call that returned an error were not taken.
pub trait LiveFeedSinkV1: Sync {
    /// Hands over trades in the order they arrived, at most
    /// [`LIVE_MAX_TRADES_PER_CALL`] of them. A late trade is sent like any
    /// other: Core puts it in its place.
    fn trades(&self, trades: &[LiveTradeV1]) -> PluginResult<()>;

    /// Says that the feed is connected and that no trade came.
    fn heartbeat(&self) -> PluginResult<()>;

    /// Says that what follows may hold trades that were already sent: after a
    /// reconnect, and before and after a backfill. Between two such calls a
    /// feed without sequence numbers sends every trade once, because Core
    /// takes equal trades within one delivery for separate trades.
    fn delivery_started(&self) -> PluginResult<()>;

    /// The connection was lost. `start_us` is the exchange time from which
    /// trades may be missing.
    fn gap_started(&self, start_us: i64) -> PluginResult<()>;

    /// The connection is back, and trades from `end_us` on arrive again.
    /// A new delivery starts here.
    fn gap_ended(&self, end_us: i64) -> PluginResult<()>;

    /// Every trade from `start_us` to `end_us` was sent again by a backfill.
    fn gap_filled(&self, start_us: i64, end_us: i64) -> PluginResult<()>;

    /// How far a feed with an end has come, for the screen.
    fn progress(&self, _done: u64, _total: u64) {}

    /// True once the feed is to stop. A feed that waits looks here at least
    /// ten times a second.
    fn stop_requested(&self) -> bool;
}

/// A feed a plugin offers.
pub trait LiveFeedV1: Send {
    fn info(&self) -> &LiveFeedInfoV1;

    /// Runs until the feed ends or `sink` says stop. A lost connection is no
    /// reason to return: the feed reconnects, and reports the gap.
    fn run(&mut self, sink: &dyn LiveFeedSinkV1) -> PluginResult<()>;
}

impl LiveFeedInfoV1 {
    /// Checks what a feed states about itself.
    pub fn validate(&self) -> PluginResult<()> {
        let refuse = |message: String| Err(PluginError::invalid_input(message));
        if self.feed_id.trim().is_empty() || self.name.trim().is_empty() {
            return refuse("A live feed needs an id and a name.".to_string());
        }
        if self.symbols.is_empty() {
            return refuse("A live feed needs at least one symbol.".to_string());
        }
        if u32::try_from(self.symbols.len()).is_err() {
            return refuse("A live feed names too many symbols.".to_string());
        }
        if self.utc_offset_minutes % 15 != 0 {
            return refuse("A live feed's time zone is in steps of 15 minutes.".to_string());
        }
        if self.time_precision_us == 0 {
            return refuse("A live feed states the precision of its times.".to_string());
        }
        if self.size_decimals > 9 {
            return refuse("A live feed's sizes have at most 9 decimals.".to_string());
        }
        if self.heartbeat_ms == 0 {
            return refuse("A live feed states how often it gives a sign of life.".to_string());
        }
        Ok(())
    }
}

/// What a running total says about the trade behind it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum RunningTotalStepV1 {
    /// The first total of the symbol. What traded before is not known, so
    /// there is no trade to send.
    First,
    /// The total did not move: nothing traded.
    Unchanged,
    /// This much traded since the last total.
    Traded(u64),
    /// The total became smaller, which a day's total never does. The feed
    /// tells the user, and counts on from the new total.
    Fell { from: u64, to: u64 },
}

/// Turns the running totals some providers send into the size of each trade.
#[derive(Debug, Default)]
pub struct RunningTotalsV1 {
    last: HashMap<u32, u64>,
}

impl RunningTotalsV1 {
    pub fn new() -> Self {
        Self::default()
    }

    /// Takes the next total of a symbol.
    pub fn next(&mut self, symbol_index: u32, total: u64) -> RunningTotalStepV1 {
        match self.last.insert(symbol_index, total) {
            None => RunningTotalStepV1::First,
            Some(before) if before == total => RunningTotalStepV1::Unchanged,
            Some(before) if before < total => RunningTotalStepV1::Traded(total - before),
            Some(before) => RunningTotalStepV1::Fell {
                from: before,
                to: total,
            },
        }
    }

    /// Forgets every total. A feed calls this at the start of a new trading
    /// day, when the provider counts from zero again.
    pub fn new_day(&mut self) {
        self.last.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info() -> LiveFeedInfoV1 {
        LiveFeedInfoV1 {
            feed_id: "sample".to_string(),
            name: "Sample feed".to_string(),
            kind: LiveFeedKindV1::Live,
            symbols: vec![LiveSymbolV1 {
                exchange: "X".to_string(),
                symbol: "ABC".to_string(),
            }],
            utc_offset_minutes: 330,
            time_precision_us: 1_000_000,
            size_decimals: 0,
            sequence: LiveSequenceScopeV1::None,
            heartbeat_ms: 1_000,
        }
    }

    #[test]
    fn a_feed_states_everything_core_needs() {
        assert!(info().validate().is_ok());
        type Change = fn(&mut LiveFeedInfoV1);
        let changes: [Change; 7] = [
            |info| info.feed_id = " ".to_string(),
            |info| info.name = String::new(),
            |info| info.symbols.clear(),
            |info| info.utc_offset_minutes = 331,
            |info| info.time_precision_us = 0,
            |info| info.size_decimals = 10,
            |info| info.heartbeat_ms = 0,
        ];
        for change in changes {
            let mut wrong = info();
            change(&mut wrong);
            let error = wrong.validate().unwrap_err();
            assert_eq!(error.code, "PLUGIN_INVALID_INPUT");
        }
    }

    #[test]
    fn running_totals_become_trade_sizes_and_a_falling_total_is_told() {
        let mut totals = RunningTotalsV1::new();
        assert_eq!(totals.next(0, 1_000), RunningTotalStepV1::First);
        assert_eq!(totals.next(0, 1_000), RunningTotalStepV1::Unchanged);
        assert_eq!(totals.next(0, 1_250), RunningTotalStepV1::Traded(250));
        // Another symbol counts on its own.
        assert_eq!(totals.next(1, 90), RunningTotalStepV1::First);
        assert_eq!(
            totals.next(0, 1_200),
            RunningTotalStepV1::Fell {
                from: 1_250,
                to: 1_200
            }
        );
        // The count goes on from the new total.
        assert_eq!(totals.next(0, 1_210), RunningTotalStepV1::Traded(10));
        totals.new_day();
        assert_eq!(totals.next(0, 5), RunningTotalStepV1::First);
    }
}
