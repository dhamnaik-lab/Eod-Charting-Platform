//! The parts that are needed of Upstox's live messages. The numbers are those
//! of its `MarketDataFeedV3.proto`. What is not named here, such as the offers
//! and the Greeks, is left out when a message is read.

use std::collections::HashMap;

use prost::Message;

/// The last known values, right after the symbols were asked for.
pub const FIRST: i32 = 0;
pub const LIVE: i32 = 1;

#[derive(Clone, PartialEq, Message)]
pub struct FeedResponse {
    /// [`FIRST`], [`LIVE`], or 2 for the state of the markets.
    #[prost(int32, tag = "1")]
    pub kind: i32,
    /// By Upstox's name of the symbol.
    #[prost(map = "string, message", tag = "2")]
    pub feeds: HashMap<String, Feed>,
    /// The time at Upstox, in milliseconds since 1970.
    #[prost(int64, tag = "3")]
    pub sent: i64,
}

#[derive(Clone, PartialEq, Message)]
pub struct Feed {
    #[prost(message, optional, tag = "2")]
    pub full: Option<FullFeed>,
}

/// One of the two.
#[derive(Clone, PartialEq, Message)]
pub struct FullFeed {
    #[prost(message, optional, tag = "1")]
    pub market: Option<MarketFeed>,
    #[prost(message, optional, tag = "2")]
    pub index: Option<IndexFeed>,
}

#[derive(Clone, PartialEq, Message)]
pub struct MarketFeed {
    #[prost(message, optional, tag = "1")]
    pub last: Option<Last>,
    /// `vtt`, traded since the start of the day.
    #[prost(int64, tag = "6")]
    pub volume: i64,
}

#[derive(Clone, PartialEq, Message)]
pub struct IndexFeed {
    #[prost(message, optional, tag = "1")]
    pub last: Option<Last>,
}

/// `LTPC`: the last trade.
#[derive(Clone, Copy, PartialEq, Message)]
pub struct Last {
    #[prost(double, tag = "1")]
    pub price: f64,
    /// `ltt`, in milliseconds since 1970.
    #[prost(int64, tag = "2")]
    pub time: i64,
}
