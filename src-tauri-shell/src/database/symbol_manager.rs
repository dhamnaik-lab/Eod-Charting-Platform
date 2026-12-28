// The commands of the Symbol Manager (Database > Symbol Manager).
//
// Plan: docs/plans/2026-12-28_IST_DATABASE_SETTINGS_AND_SYMBOL_MANAGER_PLAN.md,
// sections 3 to 5.
//
// The rules are in `crates/eod-symbols`, which is tested by itself: the
// broker's list in a file of its own, and how a database fits it. Here they
// meet the open database, its data source and the broker's program.
//
// A symbol is added or linked only after the user said so. Nothing here
// touches a price, and nothing is connected.

use std::collections::HashSet;
use std::path::PathBuf;
use std::time::{SystemTime, UNIX_EPOCH};

use eod_plugin_sdk::broker::{BrokerListedV1, BrokerSymbolKindV1};
use eod_symbols::links::{self, AppSymbol, SymbolState};
use eod_symbols::{ListInfo, Search, SymbolList};
use rusqlite::Connection;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::connection_registry::{
    open_connection_for_folder, open_read_only_connection_for_folder,
    resolve_active_database_folder,
};
use super::data_source::{named, read_data_source, same_folder, NamedDatabase, ANOTHER_DATABASE};
use super::database_use::DatabasePath;
use super::intraday_symbols::list_intraday_only_symbols;
use super::intraday_tick_csv::{normalize_name, validate_exchange, validate_symbol};
use super::live_feed_command::{current, NO_DATABASE};
use super::{run_connection_transaction, AppResult};

const NO_BROKER: &str =
    "This database is local. Choose a broker as its data source in Database Settings first.";
const NO_LIST: &str = "The broker's list of symbols is not loaded yet. Load it first.";
/// More than the window can show in a useful way.
const MOST_SHOWN: usize = 500;
/// More symbols of a database than the window looks at.
const MOST_MANAGED: usize = 2_000;
const MOST_ADDED: usize = 500;

/// A symbol of the database, and how it fits the broker's list.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ManagedSymbol {
    exchange: String,
    symbol: String,
    /// In the watchlist of the live symbols.
    live: bool,
    /// Added from a broker's list, so it can be taken out here.
    added: bool,
    /// Missing while no list is loaded.
    state: Option<SymbolState>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolManagerOverview {
    /// Missing when no database is open.
    database: Option<NamedDatabase>,
    /// Missing for a local database.
    broker: Option<String>,
    broker_name: Option<String>,
    /// Missing when it was never loaded.
    list: Option<ListInfo>,
    exchanges: Vec<String>,
    symbols: Vec<ManagedSymbol>,
    /// Symbols of the database that were not looked at, because it has more.
    symbols_left_out: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SymbolManagerInput {
    /// The database that the user saw.
    database_path: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SearchBrokerSymbolsInput {
    database_path: String,
    text: String,
    kind: Option<BrokerSymbolKindV1>,
    exchange: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundSymbol {
    #[serde(flatten)]
    listed: BrokerListedV1,
    /// Its name in the app. That of a contract has its last day.
    app_symbol: String,
    /// The database has a symbol of this very name.
    in_database: bool,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoundSymbols {
    symbols: Vec<FoundSymbol>,
    /// How many fit, also those that are not shown.
    total: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddBrokerSymbolsInput {
    database_path: String,
    /// The broker's codes of the chosen symbols.
    codes: Vec<String>,
    /// Missing for no watchlist.
    watchlist_id: Option<i64>,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedBrokerSymbols {
    /// New in the database.
    added: usize,
    /// The database had them before.
    already: usize,
    /// New in the watchlist.
    in_watchlist: usize,
    /// Why some were left out, as `EXCHANGE:SYMBOL: reason`.
    refused: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct DecideSymbolInput {
    database_path: String,
    exchange: String,
    symbol: String,
    decision: SymbolDecision,
    /// Of the symbol that was offered. Only for `yes`.
    code: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SymbolDecision {
    /// It is the one that was offered.
    Yes,
    /// It is another one.
    No,
    /// Ask again.
    Undo,
    /// Take a symbol out that was added here. Its prices stay.
    Remove,
}

/// The last price of a symbol of the running feed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LiveSymbolPrice {
    exchange: String,
    symbol: String,
    price: String,
    time_us: i64,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |time| time.as_millis() as i64)
}

fn is_symbol(symbol: &AppSymbol) -> Result<(), String> {
    validate_exchange(&symbol.exchange).and_then(|()| validate_symbol(&symbol.symbol))
}

/// The open database, which has to be the one that the user saw.
fn seen_folder(app: &AppHandle, seen: &str) -> AppResult<DatabasePath> {
    let folder = resolve_active_database_folder(app)?.ok_or_else(|| NO_DATABASE.to_string())?;
    if same_folder(seen, &named(&folder).path) {
        Ok(folder)
    } else {
        Err(ANOTHER_DATABASE.to_string())
    }
}

fn broker_of(connection: &Connection) -> AppResult<String> {
    let source = read_data_source(connection)?.ok_or(NO_BROKER)?;
    Ok(source.broker)
}

pub(super) fn list_of(app: &AppHandle, broker: &str) -> AppResult<Option<SymbolList>> {
    SymbolList::open(&crate::brokers::symbol_list_file(app, broker)?)
}

/// The symbols that the window looks after: the live ones, those that were
/// added here, and those that have only intraday prices. The thousands of the
/// daily work are left out unless they are live.
pub(crate) fn managed_symbols(
    connection: &Connection,
    live: Option<i64>,
    most: usize,
) -> Result<(Vec<(AppSymbol, bool, bool)>, bool), String> {
    let failed = |error: rusqlite::Error| format!("The symbols could not be read: {error}");
    let mut all = Vec::new();
    if let Some(watchlist) = live {
        let sql = "SELECT exchange, symbol FROM watchlist_items
                   WHERE watchlist_id = ?1 ORDER BY sort_order, symbol";
        let mut statement = connection.prepare(sql).map_err(failed)?;
        let rows = statement
            .query_map([watchlist], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
            })
            .map_err(failed)?;
        for row in rows {
            let (exchange, symbol) = row.map_err(failed)?;
            let symbol = AppSymbol::new(normalize_name(&exchange), normalize_name(&symbol));
            all.push((symbol, true));
        }
    }
    let added = links::added(connection, None, None, most + 1)?;
    let added: Vec<_> = added.into_iter().map(|one| one.symbol).collect();
    all.extend(added.iter().map(|symbol| (symbol.clone(), false)));
    let intraday = list_intraday_only_symbols(connection, None, &[], most + 1)?;
    all.extend(
        intraday
            .into_iter()
            .map(|one| (AppSymbol::new(one.exchange, one.symbol), false)),
    );
    let added: HashSet<_> = added.into_iter().collect();
    let mut seen = HashSet::new();
    all.retain(|(symbol, _)| seen.insert(symbol.clone()));
    let more = all.len() > most;
    all.truncate(most);
    let all = all.into_iter().map(|(symbol, is_live)| {
        let is_added = added.contains(&symbol);
        (symbol, is_live, is_added)
    });
    Ok((all.collect(), more))
}

fn overview(app: &AppHandle) -> AppResult<SymbolManagerOverview> {
    let mut answer = SymbolManagerOverview {
        database: None,
        broker: None,
        broker_name: None,
        list: None,
        exchanges: Vec::new(),
        symbols: Vec::new(),
        symbols_left_out: false,
    };
    let Some(folder) = resolve_active_database_folder(app)? else {
        return Ok(answer);
    };
    answer.database = Some(named(&folder));
    let connection = open_read_only_connection_for_folder(&folder)?;
    let source = read_data_source(&connection)?;
    let live = source
        .as_ref()
        .and_then(|source| Some(source.watchlist.as_ref()?.id));
    let (symbols, more) = managed_symbols(&connection, live, MOST_MANAGED)?;
    answer.symbols_left_out = more;
    let (mut list, mut decided) = (None, links::Links::new());
    if let Some(source) = source {
        answer.broker_name = crate::brokers::desk(app)?.name_of(&source.broker)?;
        list = list_of(app, &source.broker)?;
        decided = links::read_links(&connection, &source.broker)?;
        answer.broker = Some(source.broker);
    }
    if let Some(list) = &list {
        answer.list = Some(list.info()?);
        answer.exchanges = list.exchanges()?;
    }
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    for (symbol, live, added) in symbols {
        let state = match &list {
            Some(list) => {
                let isin = links::isin_of(&connection, &symbol)?;
                let link = decided.get(&symbol);
                let state = links::state_of(list, &symbol, isin.as_deref(), link)?;
                let expired = match state {
                    SymbolState::Unknown => links::expired_on(&connection, &symbol, &today)?,
                    _ => None,
                };
                Some(expired.map_or(state, |on| SymbolState::Expired { on }))
            }
            None => None,
        };
        answer.symbols.push(ManagedSymbol {
            exchange: symbol.exchange,
            symbol: symbol.symbol,
            live,
            added,
            state,
        });
    }
    Ok(answer)
}

/// What the window shows. Nothing is written and no program is started.
#[tauri::command]
pub async fn get_symbol_manager(app: AppHandle) -> AppResult<SymbolManagerOverview> {
    crate::ui_thread::run_off_main_thread(move || overview(&app)).await
}

/// Starts the broker's program, asks it for its whole list and keeps that
/// outside the database. The old list stays when something goes wrong.
#[tauri::command]
pub async fn load_broker_symbols(
    app: AppHandle,
    input: SymbolManagerInput,
) -> AppResult<SymbolManagerOverview> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let broker = broker_of(&open_read_only_connection_for_folder(&folder)?)?;
        let desk = crate::brokers::desk(&app)?;
        desk.allow(&broker)?;
        let kinds = vec![
            BrokerSymbolKindV1::Share,
            BrokerSymbolKindV1::Index,
            BrokerSymbolKindV1::Future,
            BrokerSymbolKindV1::Call,
            BrokerSymbolKindV1::Put,
        ];
        let symbols = desk.symbol_list(&broker, kinds)?;
        if symbols.is_empty() {
            return Err("The broker gave an empty list of symbols.".to_string());
        }
        let file: PathBuf = crate::brokers::symbol_list_file(&app, &broker)?;
        SymbolList::write(&file, &broker, now_ms(), &symbols)?;
        overview(&app)
    })
    .await
}

/// Searches in the list that was loaded last.
#[tauri::command]
pub async fn search_broker_symbols(
    app: AppHandle,
    input: SearchBrokerSymbolsInput,
) -> AppResult<FoundSymbols> {
    crate::ui_thread::run_off_main_thread(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let connection = open_read_only_connection_for_folder(&folder)?;
        let list = list_of(&app, &broker_of(&connection)?)?.ok_or(NO_LIST)?;
        let found = list.search(&Search {
            text: &input.text,
            kind: input.kind,
            exchange: input.exchange.as_deref(),
            limit: MOST_SHOWN,
        })?;
        let symbols = found.symbols.into_iter().map(|listed| {
            let symbol = AppSymbol::from(&listed);
            Ok(FoundSymbol {
                in_database: links::is_there(&connection, &symbol)?,
                app_symbol: symbol.symbol,
                listed,
            })
        });
        Ok(FoundSymbols {
            symbols: symbols.collect::<Result<_, String>>()?,
            total: found.total,
        })
    })
    .await
}

/// Adds symbols of the list under their own names, all or none of them, and
/// puts them into a watchlist.
pub(crate) fn add_symbols(
    connection: &Connection,
    list: &SymbolList,
    codes: &[String],
    watchlist: Option<i64>,
) -> Result<AddedBrokerSymbols, String> {
    if codes.is_empty() || codes.len() > MOST_ADDED {
        return Err(format!("Choose 1 to {MOST_ADDED} symbols at a time."));
    }
    let failed = |error: rusqlite::Error| format!("The symbols could not be added: {error}");
    run_connection_transaction(connection, |connection| {
        if let Some(id) = watchlist {
            let sql = "SELECT COUNT(*) FROM watchlists WHERE id = ?1";
            let count: i64 = connection
                .query_row(sql, [id], |row| row.get(0))
                .map_err(failed)?;
            if count == 0 {
                return Err("This watchlist is not there any more. Pick another one.".to_string());
            }
        }
        let mut answer = AddedBrokerSymbols::default();
        for code in codes {
            let Some(listed) = list.by_code(code)? else {
                answer
                    .refused
                    .push(format!("{code}: not in the list any more"));
                continue;
            };
            let symbol = AppSymbol::from(&listed);
            // Prices are kept in folders of these names.
            if let Err(problem) = is_symbol(&symbol) {
                let name = format!("{}:{}", symbol.exchange, symbol.symbol);
                answer.refused.push(format!("{name}: {problem}"));
                continue;
            }
            if links::add(connection, &listed)? {
                answer.added += 1;
            } else {
                answer.already += 1;
            }
            if let Some(id) = watchlist {
                answer.in_watchlist += connection
                    .execute(
                        "INSERT OR IGNORE INTO watchlist_items
                           (watchlist_id, symbol, exchange, sort_order)
                         VALUES (?1, ?2, ?3, (SELECT COALESCE(MAX(sort_order), -1) + 1
                                              FROM watchlist_items WHERE watchlist_id = ?1))",
                        rusqlite::params![id, symbol.symbol, symbol.exchange],
                    )
                    .map_err(failed)?;
            }
        }
        Ok(answer)
    })
}

#[tauri::command]
pub async fn add_broker_symbols(
    app: AppHandle,
    input: AddBrokerSymbolsInput,
) -> AppResult<AddedBrokerSymbols> {
    crate::ui_thread::run_off_main_thread_write(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let connection = open_connection_for_folder(&folder, false)?;
        let list = list_of(&app, &broker_of(&connection)?)?.ok_or(NO_LIST)?;
        add_symbols(&connection, &list, &input.codes, input.watchlist_id)
    })
    .await
}

/// Keeps what the user said about one symbol.
#[tauri::command]
pub async fn decide_broker_symbol(
    app: AppHandle,
    input: DecideSymbolInput,
) -> AppResult<SymbolManagerOverview> {
    crate::ui_thread::run_off_main_thread_write(move || {
        let folder = seen_folder(&app, &input.database_path)?;
        let connection = open_connection_for_folder(&folder, false)?;
        let symbol = AppSymbol::new(&input.exchange, &input.symbol);
        match input.decision {
            SymbolDecision::Remove => {
                links::remove(&connection, &symbol)?;
            }
            SymbolDecision::Undo => links::undo(&connection, &broker_of(&connection)?, &symbol)?,
            SymbolDecision::No => {
                links::decide(&connection, &broker_of(&connection)?, &symbol, None)?;
            }
            SymbolDecision::Yes => {
                let broker = broker_of(&connection)?;
                let list = list_of(&app, &broker)?.ok_or(NO_LIST)?;
                let code = input.code.ok_or("Choose the symbol of the broker first.")?;
                let listed = list
                    .by_code(&code)?
                    .ok_or("This symbol is not in the broker's list any more.")?;
                links::decide(&connection, &broker, &symbol, Some(&listed))?;
            }
        }
        overview(&app)
    })
    .await
}

/// The last prices of the feed that saves into the open database. Empty
/// without one.
#[tauri::command]
pub async fn get_live_symbol_prices(app: AppHandle) -> AppResult<Vec<LiveSymbolPrice>> {
    crate::ui_thread::run_off_main_thread(move || {
        let Some(folder) = resolve_active_database_folder(&app)? else {
            return Ok(Vec::new());
        };
        let Some(session) =
            current().filter(|session| session.is_running() && session.saves_into(&folder))
        else {
            return Ok(Vec::new());
        };
        let prices = session.last_prices().into_iter();
        Ok(prices
            .map(|((exchange, symbol), time_us, price)| LiveSymbolPrice {
                exchange,
                symbol,
                price: super::intraday_import_api::price_text(price),
                time_us,
            })
            .collect())
    })
    .await
}

#[cfg(test)]
#[path = "symbol_manager_tests.rs"]
mod tests;
