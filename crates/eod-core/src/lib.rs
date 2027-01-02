//! What TickAnvil does for every market: its database and its plugin host.
//!
//! The app, which has the windows, and the plugins use this crate. It knows no
//! window and no plugin.
pub mod database;
pub mod plugin_host;
pub mod runtime;
