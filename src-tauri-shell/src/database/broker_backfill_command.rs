// The way from the page and from Connect to the loading of past prices
// (`broker_backfill.rs`).
//
// Plan: docs/plans/2026-12-28_IST_BROKER_BACKFILL_PLAN.md.

use std::sync::{Arc, Mutex, PoisonError};

use eod_plugin_sdk::broker::{BrokerOfferV1, BrokerSymbolV1};
use eod_symbols::links::{self, AppSymbol};
use serde::Deserialize;
use tauri::{AppHandle, Emitter};

use super::broker_backfill::{Backfill, PastPricesStatus};
use super::connection_registry::open_connection_for_folder;
use super::data_source::{named, same_folder, seen_folder};
use super::database_use::DatabasePath;
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::live_feed_command;
use super::symbol_manager::list_of;
use super::AppResult;

/// Sent while past prices are loaded, about once a second, and at the end.
const PAST_PRICES_EVENT: &str = "past-prices:status";

/// That of the last connection.
static CURRENT: Mutex<Option<Arc<Backfill>>> = Mutex::new(None);

fn current() -> Option<Arc<Backfill>> {
    CURRENT
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .clone()
}

/// Whether past prices can still be stored into this database.
pub(super) fn is_loading_into(database_path: &str) -> bool {
    current().is_some_and(|one| {
        !one.is_finished() && same_folder(&named(one.folder()).path, database_path)
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LoadPastPricesInput {
    /// The database that the user saw.
    database_path: String,
    exchange: String,
    symbol: String,
}

/// Loads the past prices of the live symbols of a connection that was just
/// made, on a thread of its own that ends with the connection. A broker
/// without history has none.
pub(super) fn load_past_of(
    app: &AppHandle,
    folder: DatabasePath,
    broker: &str,
    live: Vec<BrokerSymbolV1>,
) -> Result<(), String> {
    let desk = crate::brokers::desk(app)?;
    let Some(feed) = desk.connected_feed(broker) else {
        return Ok(());
    };
    if desk.check_offer(broker, BrokerOfferV1::History).is_err() {
        return Ok(());
    }
    let connection = open_connection_for_folder(&folder, false)?;
    let backfill = Arc::new(Backfill::new(&folder, broker, feed, live));
    *CURRENT.lock().unwrap_or_else(PoisonError::into_inner) = Some(Arc::clone(&backfill));
    let app = app.clone();
    std::thread::Builder::new()
        .name("past-prices".to_string())
        .spawn(move || {
            // It keeps the database in use until the last bar is stored.
            let _folder = folder;
            backfill.run(&connection, &|status: &PastPricesStatus| {
                // Before the page hears of it and reads its charts again.
                if let Some(session) = live_feed_command::current() {
                    for one in &status.changed {
                        session.past_prices_stored(backfill.folder(), &one.exchange, &one.symbol);
                    }
                }
                // After a new connection, only that one is shown.
                if current().is_some_and(|latest| Arc::ptr_eq(&latest, &backfill)) {
                    let _ = app.emit(PAST_PRICES_EVENT, status);
                }
            });
        })
        .map(|_| ())
        .map_err(|error| format!("Past prices cannot be loaded: {error}"))
}

/// Loads the past prices of a symbol whose chart was opened, when the broker of
/// the open database is connected. False when nothing new is asked for.
#[tauri::command]
pub async fn load_past_prices(app: AppHandle, input: LoadPastPricesInput) -> AppResult<bool> {
    crate::ui_thread::run_off_main_thread(move || {
        let is_here = |one: &Arc<Backfill>| {
            !one.is_over() && same_folder(&named(one.folder()).path, &input.database_path)
        };
        let Some(backfill) = current().filter(is_here) else {
            return Ok(false);
        };
        let folder = seen_folder(&app, &input.database_path)?;
        let names = AppSymbol::new(
            normalize_name(&input.exchange),
            normalize_name(&input.symbol),
        );
        validate_exchange(&names.exchange)?;
        validate_symbol(&names.symbol)?;
        let connection = open_connection_for_folder(&folder, false)?;
        if !links::is_there(&connection, &names)? || !backfill.has_past_of(&connection, &names)? {
            return Ok(false);
        }
        // As at Connect: one that the user has linked goes by its code.
        let decided = links::read_links(&connection, backfill.broker())?;
        let list = list_of(&app, backfill.broker())?;
        let names = [names];
        let mut codes = links::codes(&decided, list.as_ref(), &names)?;
        let [AppSymbol { exchange, symbol }] = names;
        Ok(backfill.want(BrokerSymbolV1 {
            exchange,
            symbol,
            code: codes.pop().flatten(),
        }))
    })
    .await
}
