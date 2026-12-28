//! The app's side of broker plugins (Broker section, steps 2 to 4).
//!
//! Design: docs/plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md, sections 5 to 8.
//!
//! - [`BrokerPackage`] reads a plugin folder without running anything in it.
//! - [`BrokerStore`] keeps the brokers the user approved, and their switches.
//! - [`BrokerProcess`] runs one approved broker and talks to it.
//! - [`BrokerDesk`] is what the page Settings > Brokers uses. It puts the
//!   three together, does the logins and connects a broker for live prices.
//! - [`BrokerFeed`] is a connected broker as a feed of the app's live feed.
//!
//! This crate knows no broker and no market and touches no price file: a
//! feed hands its prices to the app, which alone stores them. It
//! opens no network connection; only while the user logs in on a page in the
//! browser does it listen on this PC for the way back. It is apart from the
//! desktop shell so that it can be built and tested by itself. Every error
//! can be shown to the user.

mod browser;
mod desk;
mod feed;
mod files;
mod hidden;
mod hours;
mod live;
mod logins;
mod package;
mod past;
mod process;
mod store;

pub use browser::{login_page_host, BrowserReturn};
pub use desk::{
    BrokerDesk, BrokerLogOut, BrokerLoginAnswer, BrokerLoginStep, BrokerOverview, BrokerReplaced,
    BrokerReview, BrokerRow, DeskTimes,
};
pub use feed::{
    BrokerFeed, BrokerFeedHandle, BrokerFeedHours, BrokerFeedParts, BrokerFeedPhase,
    BrokerFeedStatus, BrokerRemoved, BrokerWire, FeedTimes, KeepLogin, PastBars, PastProblem,
    StartBroker,
};
pub use hours::{TradingHours, TradingSession};
pub use live::BrokerWatchlist;
pub use logins::BrokerLoginKept;
pub use package::BrokerPackage;
pub use past::{AskedPeriod, PastLimits};
pub use process::{BrokerEnd, BrokerEvent, BrokerProcess, BrokerTimes};
pub use store::{ApprovedBroker, BrokerList, BrokerStore, InstalledBroker};
