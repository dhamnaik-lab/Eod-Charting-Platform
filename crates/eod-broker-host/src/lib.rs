//! The app's side of broker plugins (Broker section, step 2).
//!
//! Design: docs/plans/2026-12-25_IST_BROKER_SECTION_DESIGN.md, sections 5 to 7.
//!
//! - [`BrokerPackage`] reads a plugin folder without running anything in it.
//! - [`BrokerStore`] keeps the brokers the user approved, and their switches.
//! - [`BrokerProcess`] runs one approved broker and talks to it.
//!
//! This crate knows no broker and no market, opens no network connection and
//! touches no price file. It is apart from the desktop shell so that it can be
//! built and tested by itself. Every error can be shown to the user.

mod files;
mod package;
mod process;
mod store;

pub use package::BrokerPackage;
pub use process::{BrokerEnd, BrokerEvent, BrokerProcess, BrokerTimes};
pub use store::{ApprovedBroker, BrokerList, BrokerStore, InstalledBroker};
