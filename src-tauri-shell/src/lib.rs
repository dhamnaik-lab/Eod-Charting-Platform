//! Shared backend modules for the EOD Charting Platform shell and its maintenance binary.
// The core has functions for a plugin with a daily feed, such as the batch writer and the
// browser download. A build without such a plugin never calls them.
#![cfg_attr(not(feature = "plugin-india-bhavcopy"), allow(dead_code))]

pub mod app_profile;
pub mod backtester;
pub mod batch_runtime;
#[cfg(feature = "plugin-india-bhavcopy")]
pub mod bhavcopy;
#[cfg(feature = "plugin-india-bhavcopy")]
pub mod bhavcopy_recovery;
pub mod brokers;
pub mod browser_collector;
#[cfg(test)]
mod core_boundary_tests;
mod daily_csv_text;
pub mod database;
pub mod http_transport;
pub mod imports;
pub mod india_plugins;
pub mod manual_import_recovery;
#[allow(dead_code)]
pub mod native_scanner;
#[cfg(feature = "plugin-india-bhavcopy")]
pub mod nifty_history;
pub mod plugin_data;
pub mod plugin_host;
pub mod runtime;
#[allow(dead_code)]
pub mod scanner_breakaway_gap;
#[allow(dead_code)]
pub mod scanner_common_gap;
#[allow(dead_code)]
pub mod scanner_contract;
#[allow(dead_code)]
pub mod scanner_exhaustion_gap;
#[allow(dead_code)]
pub mod scanner_runaway_gap;
pub mod ui_thread;
#[cfg(all(windows, feature = "wp02-acceptance"))]
pub mod wp02_acceptance;

#[cfg(all(not(windows), feature = "wp02-acceptance"))]
compile_error!("The WP-02 acceptance shell requires Windows.");
