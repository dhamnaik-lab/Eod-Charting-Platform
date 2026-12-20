use rusqlite::{params, Connection, OptionalExtension};
use std::collections::{HashMap, HashSet};
use tauri::AppHandle;

use super::{
    normalize_exchange, normalize_optional_text, normalize_symbol, run_connection_transaction,
    with_active_connection, AppResult, InstrumentKeyInput, OfficialWatchlistUpdateInput,
    OperationResult, ReplaceSourceLinkedWatchlistInput, Watchlist, WatchlistCreateInput,
    WatchlistDeleteInput, WatchlistItem, WatchlistRenameInput, WatchlistSourceMeta,
    WatchlistSymbolInput,
};

type WatchlistSourceRow = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
);

fn is_india_official_watchlist_exchange(exchange: &str) -> bool {
    #[cfg(feature = "plugin-india-bhavcopy")]
    {
        eod_plugin_india_bhavcopy::helpers::is_supported_official_watchlist_exchange(exchange)
    }
    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    {
        let _ = exchange;
        false
    }
}

fn is_supported_watchlist_source_exchange(exchange: &str) -> bool {
    super::exchanges::validate_exchange_identifier(exchange)
        .is_ok_and(|normalized| normalized == exchange)
}

fn check_database(expected: &str, current: &str) -> AppResult<()> {
    if expected.is_empty() || expected != current {
        return Err("Database changed during watchlist sync.".into());
    }
    Ok(())
}

fn with_official_connection<T>(
    app: &AppHandle,
    expected: &str,
    source_exchange: &str,
    write: impl FnOnce(&Connection) -> AppResult<T>,
) -> AppResult<T> {
    let requires_india_provider = is_india_official_watchlist_exchange(source_exchange);
    if requires_india_provider {
        crate::india_plugins::require_bhavcopy_provider()?;
    }
    super::connection_registry::with_native_scan_selection(app, |current| {
        let current = current.ok_or("Open a database before syncing watchlists.")?;
        check_database(expected, &current.database_identity)?;
        let connection =
            super::connection_registry::open_connection_for_folder(&current.folder, false)?;
        run_connection_transaction(&connection, |db| {
            if requires_india_provider {
                crate::india_plugins::require_bhavcopy_provider()?;
            }
            write(db)
        })
    })
}

fn verify_official_members(
    db: &Connection,
    id: i64,
    exchange: &str,
    expected: &[InstrumentKeyInput],
) -> AppResult<()> {
    let expected: HashSet<_> = dedupe_instrument_keys(expected)?
        .into_iter()
        .map(|item| (item.symbol, item.exchange))
        .collect();
    let mut query = db
        .prepare("SELECT symbol, exchange FROM watchlist_items WHERE watchlist_id=?")
        .map_err(|error| error.to_string())?;
    let actual = query
        .query_map([id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<HashSet<_>, _>>()
        .map_err(|error| error.to_string())?;
    if expected.is_empty()
        || expected != actual
        || actual.iter().any(|(_, venue)| venue != exchange)
    {
        return Err("Official membership changed or incomplete. Reload before syncing.".into());
    }
    Ok(())
}

fn require_link(db: &Connection, id: i64, meta: &WatchlistSourceMeta) -> AppResult<()> {
    let matches: bool = db
        .query_row(
            "SELECT EXISTS(SELECT 1 FROM watchlists WHERE id=? AND source_type='official'
         AND source_exchange=? AND source_group_type=? AND source_key=? COLLATE NOCASE)",
            params![
                id,
                meta.source_exchange,
                meta.source_group_type,
                meta.source_key
            ],
            |row| row.get(0),
        )
        .map_err(|err| err.to_string())?;
    if !matches || meta.source_type != "official" {
        return Err("Official watchlist link changed. Reload before syncing.".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn get_watchlists(app: AppHandle) -> AppResult<Vec<Watchlist>> {
    crate::ui_thread::run_off_main_thread(move || get_watchlists_blocking(app)).await
}

pub(crate) fn get_watchlists_blocking(app: AppHandle) -> AppResult<Vec<Watchlist>> {
    with_active_connection(&app, load_watchlists).map(|value| value.unwrap_or_default())
}

#[tauri::command]
pub async fn create_watchlist(app: AppHandle, input: WatchlistCreateInput) -> AppResult<Watchlist> {
    crate::ui_thread::run_off_main_thread_write(move || create_watchlist_blocking(app, input)).await
}

pub(crate) fn create_watchlist_blocking(
    app: AppHandle,
    input: WatchlistCreateInput,
) -> AppResult<Watchlist> {
    if let Some(meta) = &input.source_meta {
        return with_official_connection(
            &app,
            input.database_identity.as_deref().unwrap_or_default(),
            &meta.source_exchange,
            |db| {
                let members = dedupe_instrument_keys(input.members.as_deref().unwrap_or_default())?;
                if members.is_empty() {
                    return Err("Empty official list.".into());
                }
                let list = insert_watchlist(db, &input)?;
                for (position, item) in members.iter().enumerate() {
                    db.execute("INSERT INTO watchlist_items (watchlist_id,symbol,exchange,sort_order) VALUES (?,?,?,?)",
                  params![list.id,item.symbol,item.exchange,position as i64]).map_err(|error|error.to_string())?;
                }
                let source_exchange = list
                    .source_meta
                    .as_ref()
                    .map(|m| m.source_exchange.as_str())
                    .unwrap_or(&meta.source_exchange);
                verify_official_members(db, list.id, source_exchange, &members)?;
                Ok(list)
            },
        );
    }
    with_active_connection(&app, |db| insert_watchlist(db, &input))?
        .ok_or_else(|| "Open a database before creating a watchlist.".to_string())
}

fn insert_watchlist(connection: &Connection, input: &WatchlistCreateInput) -> AppResult<Watchlist> {
    let trimmed = input.name.trim();
    if trimmed.is_empty() {
        return Err("Watchlist name is required.".to_string());
    }

    let source_meta = normalize_watchlist_source_meta(input.source_meta.as_ref())?;

    let id = connection
        .prepare(
            "
                  INSERT INTO watchlists (
                    name,
                    source_type,
                    source_exchange,
                    source_group_type,
                    source_key,
                    source_display_name,
                    last_synced_at
                  )
                  VALUES (?, ?, ?, ?, ?, ?, ?)
                ",
        )
        .and_then(|mut statement| {
            statement.insert(params![
                trimmed,
                source_meta.as_ref().map(|value| value.source_type.as_str()),
                source_meta
                    .as_ref()
                    .map(|value| value.source_exchange.as_str()),
                source_meta
                    .as_ref()
                    .map(|value| value.source_group_type.as_str()),
                source_meta.as_ref().map(|value| value.source_key.as_str()),
                source_meta
                    .as_ref()
                    .map(|value| value.source_display_name.as_str()),
                source_meta
                    .as_ref()
                    .and_then(|value| value.last_synced_at.as_deref()),
            ])
        })
        .map_err(|error| error.to_string())?;

    Ok(Watchlist {
        id,
        name: trimmed.to_string(),
        source_meta,
        items: Vec::new(),
    })
}

#[tauri::command]
pub async fn rename_watchlist(app: AppHandle, input: WatchlistRenameInput) -> AppResult<Watchlist> {
    crate::ui_thread::run_off_main_thread_write(move || rename_watchlist_blocking(app, input)).await
}

pub(crate) fn rename_watchlist_blocking(
    app: AppHandle,
    input: WatchlistRenameInput,
) -> AppResult<Watchlist> {
    with_active_connection(&app, |connection| {
        let trimmed = input.name.trim();
        if trimmed.is_empty() {
            return Err("Watchlist name is required.".to_string());
        }

        let source_row = load_watchlist_source_row(connection, input.watchlist_id)?;
        let Some((
            source_type,
            source_exchange,
            source_group_type,
            source_key,
            source_display_name,
            last_synced_at,
        )) = source_row
        else {
            return Err("Selected watchlist was not found.".to_string());
        };

        connection
            .execute(
                "
                  UPDATE watchlists
                  SET name = ?
                  WHERE id = ?
                ",
                params![trimmed, input.watchlist_id],
            )
            .map_err(|error| error.to_string())?;

        let items = load_watchlists(connection)?
            .into_iter()
            .find(|watchlist| watchlist.id == input.watchlist_id)
            .map(|watchlist| watchlist.items)
            .unwrap_or_default();

        Ok(Watchlist {
            id: input.watchlist_id,
            name: trimmed.to_string(),
            source_meta: map_watchlist_source_meta(
                source_type,
                source_exchange,
                source_group_type,
                source_key,
                source_display_name,
                last_synced_at,
            ),
            items,
        })
    })?
    .ok_or_else(|| "Open a database before renaming a watchlist.".to_string())
}

#[tauri::command]
pub async fn delete_watchlist(
    app: AppHandle,
    input: WatchlistDeleteInput,
) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || delete_watchlist_blocking(app, input)).await
}

pub(crate) fn delete_watchlist_blocking(
    app: AppHandle,
    input: WatchlistDeleteInput,
) -> AppResult<OperationResult> {
    with_active_connection(&app, |connection| {
        let deleted = connection
            .execute(
                "
                  DELETE FROM watchlists
                  WHERE id = ?
                ",
                params![input.watchlist_id],
            )
            .map_err(|error| error.to_string())?;

        if deleted == 0 {
            return Err("Selected watchlist was not found.".to_string());
        }

        Ok(OperationResult { success: true })
    })?
    .ok_or_else(|| "Open a database before deleting a watchlist.".to_string())
}

#[tauri::command]
pub async fn add_to_watchlist(
    app: AppHandle,
    input: WatchlistSymbolInput,
) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || add_to_watchlist_blocking(app, input)).await
}

pub(crate) fn add_to_watchlist_blocking(
    app: AppHandle,
    input: WatchlistSymbolInput,
) -> AppResult<OperationResult> {
    with_active_connection(&app, |connection| {
        let symbol = normalize_symbol(&input.symbol)?;
        let exchange = normalize_exchange(&input.exchange)?;
        let next_sort_order: i64 = connection
            .query_row(
                "
                  SELECT COALESCE(MAX(sort_order), -1) + 1
                  FROM watchlist_items
                  WHERE watchlist_id = ?
                ",
                params![input.watchlist_id],
                |row| row.get(0),
            )
            .map_err(|error| error.to_string())?;

        connection
            .execute(
                "
                  INSERT OR IGNORE INTO watchlist_items (watchlist_id, symbol, exchange, sort_order)
                  VALUES (?, ?, ?, ?)
                ",
                params![input.watchlist_id, symbol, exchange, next_sort_order],
            )
            .map_err(|error| error.to_string())?;

        Ok(OperationResult { success: true })
    })?
    .ok_or_else(|| "Open a database before adding watchlist symbols.".to_string())
}

#[tauri::command]
pub async fn remove_from_watchlist(
    app: AppHandle,
    input: WatchlistSymbolInput,
) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || remove_from_watchlist_blocking(app, input))
        .await
}

pub(crate) fn remove_from_watchlist_blocking(
    app: AppHandle,
    input: WatchlistSymbolInput,
) -> AppResult<OperationResult> {
    with_active_connection(&app, |connection| {
        let symbol = normalize_symbol(&input.symbol)?;
        let exchange = normalize_exchange(&input.exchange)?;
        connection
            .execute(
                "
                  DELETE FROM watchlist_items
                  WHERE watchlist_id = ? AND symbol = ? AND exchange = ?
                ",
                params![input.watchlist_id, symbol, exchange],
            )
            .map_err(|error| error.to_string())?;

        Ok(OperationResult { success: true })
    })?
    .ok_or_else(|| "Open a database before removing watchlist symbols.".to_string())
}

#[tauri::command]
pub async fn apply_official_watchlist_update(
    app: AppHandle,
    input: OfficialWatchlistUpdateInput,
) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        with_official_connection(
            &app,
            &input.database_identity,
            &input.source_meta.source_exchange,
            |connection| {
            require_link(connection, input.watchlist_id, &input.source_meta)?;
            let last_synced_at = input.last_synced_at.trim();
            if last_synced_at.is_empty() {
                return Err("A sync timestamp is required.".to_string());
            }
            let symbols_to_add = dedupe_instrument_keys(&input.symbols_to_add)?;
            let symbols_to_remove = dedupe_instrument_keys(&input.symbols_to_remove)?;

            let mut delete_statement = connection
                .prepare(
                    "
                      DELETE FROM watchlist_items
                      WHERE watchlist_id = ? AND symbol = ? AND exchange = ?
                    ",
                )
                .map_err(|error| error.to_string())?;
            for instrument in &symbols_to_remove {
                delete_statement
                    .execute(params![
                        input.watchlist_id,
                        instrument.symbol,
                        instrument.exchange
                    ])
                    .map_err(|error| error.to_string())?;
            }

            let mut next_sort_order: i64 = connection
                .query_row(
                    "
                      SELECT COALESCE(MAX(sort_order), -1) + 1
                      FROM watchlist_items
                      WHERE watchlist_id = ?
                    ",
                    params![input.watchlist_id],
                    |row| row.get(0),
                )
                .map_err(|error| error.to_string())?;

            let mut insert_statement = connection
                .prepare(
                    "
                      INSERT OR IGNORE INTO watchlist_items (watchlist_id, symbol, exchange, sort_order)
                      VALUES (?, ?, ?, ?)
                    ",
                )
                .map_err(|error| error.to_string())?;
            for instrument in &symbols_to_add {
                insert_statement
                    .execute(params![
                        input.watchlist_id,
                        instrument.symbol,
                        instrument.exchange,
                        next_sort_order
                    ])
                    .map_err(|error| error.to_string())?;
                next_sort_order += 1;
            }

            verify_official_members(connection, input.watchlist_id, &input.source_meta.source_exchange, &input.expected_members)?;
            connection
                .execute(
                    "
                      UPDATE watchlists
                      SET last_synced_at = ?
                      WHERE id = ?
                    ",
                    params![last_synced_at, input.watchlist_id],
                )
                .map_err(|error| error.to_string())?;

            Ok(OperationResult { success: true })
        })
    }).await
}

#[tauri::command]
pub async fn replace_source_linked_watchlist(
    app: AppHandle,
    input: ReplaceSourceLinkedWatchlistInput,
) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        with_official_connection(
            &app,
            &input.database_identity,
            &input.source_meta.source_exchange,
            |connection| {
            require_link(connection, input.watchlist_id, &input.source_meta)?;
            let source_meta = normalize_watchlist_source_meta(Some(&input.source_meta))?
                .ok_or_else(|| "Watchlist source metadata is required.".to_string())?;
            let members = dedupe_instrument_keys(&input.members)?;
            if members.is_empty() {
                return Err("Empty official list.".into());
            }
            connection
                .execute(
                    "
                      DELETE FROM watchlist_items
                      WHERE watchlist_id = ?
                    ",
                    params![input.watchlist_id],
                )
                .map_err(|error| error.to_string())?;

            let mut insert_statement = connection
                .prepare(
                    "
                      INSERT OR IGNORE INTO watchlist_items (watchlist_id, symbol, exchange, sort_order)
                      VALUES (?, ?, ?, ?)
                    ",
                )
                .map_err(|error| error.to_string())?;
            for (sort_order, instrument) in members.iter().enumerate() {
                insert_statement
                    .execute(params![
                        input.watchlist_id,
                        instrument.symbol,
                        instrument.exchange,
                        sort_order as i64
                    ])
                    .map_err(|error| error.to_string())?;
            }

            verify_official_members(connection, input.watchlist_id, &source_meta.source_exchange, &members)?;
            connection
                .execute(
                    "
                      UPDATE watchlists
                      SET source_type = ?,
                          source_exchange = ?,
                          source_group_type = ?,
                          source_key = ?,
                          source_display_name = ?,
                          last_synced_at = ?
                      WHERE id = ?
                    ",
                    params![
                        source_meta.source_type,
                        source_meta.source_exchange,
                        source_meta.source_group_type,
                        source_meta.source_key,
                        source_meta.source_display_name,
                        source_meta.last_synced_at.as_deref(),
                        input.watchlist_id,
                    ],
                )
                .map_err(|error| error.to_string())?;

            Ok(OperationResult { success: true })
        })
    }).await
}

pub(super) fn load_watchlists(connection: &Connection) -> AppResult<Vec<Watchlist>> {
    let mut watchlist_statement = connection
        .prepare(
            "
              SELECT
                id,
                name,
                source_type,
                source_exchange,
                source_group_type,
                source_key,
                source_display_name,
                last_synced_at
              FROM watchlists
              ORDER BY id ASC
            ",
        )
        .map_err(|error| error.to_string())?;
    let watchlists = watchlist_statement
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, Option<String>>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
                row.get::<_, Option<String>>(7)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    let mut item_statement = connection
        .prepare(
            "
              SELECT
                wi.watchlist_id,
                wi.symbol,
                wi.exchange
              FROM watchlist_items wi
              ORDER BY wi.watchlist_id ASC, wi.sort_order ASC, wi.symbol ASC
            ",
        )
        .map_err(|error| error.to_string())?;
    let item_rows = item_statement
        .query_map([], |row| {
            Ok((
                row.get::<_, i64>(0)?,
                row.get::<_, String>(1)?,
                row.get::<_, String>(2)?,
            ))
        })
        .map_err(|error| error.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| error.to_string())?;

    let mut grouped_items = HashMap::<i64, Vec<WatchlistItem>>::new();
    for (watchlist_id, symbol, exchange) in item_rows {
        grouped_items
            .entry(watchlist_id)
            .or_default()
            .push(WatchlistItem {
                symbol,
                exchange,
                name: None,
            });
    }

    Ok(watchlists
        .into_iter()
        .map(
            |(
                id,
                name,
                source_type,
                source_exchange,
                source_group_type,
                source_key,
                source_display_name,
                last_synced_at,
            )| Watchlist {
                id,
                name,
                source_meta: map_watchlist_source_meta(
                    source_type,
                    source_exchange,
                    source_group_type,
                    source_key,
                    source_display_name,
                    last_synced_at,
                ),
                items: grouped_items.remove(&id).unwrap_or_default(),
            },
        )
        .collect())
}

fn load_watchlist_source_row(
    connection: &Connection,
    watchlist_id: i64,
) -> AppResult<Option<WatchlistSourceRow>> {
    connection
        .query_row(
            "
              SELECT
                source_type,
                source_exchange,
                source_group_type,
                source_key,
                source_display_name,
                last_synced_at
              FROM watchlists
              WHERE id = ?
            ",
            params![watchlist_id],
            |row| {
                Ok((
                    row.get::<_, Option<String>>(0)?,
                    row.get::<_, Option<String>>(1)?,
                    row.get::<_, Option<String>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<String>>(4)?,
                    row.get::<_, Option<String>>(5)?,
                ))
            },
        )
        .optional()
        .map_err(|error| error.to_string())
}

fn map_watchlist_source_meta(
    source_type: Option<String>,
    source_exchange: Option<String>,
    source_group_type: Option<String>,
    source_key: Option<String>,
    source_display_name: Option<String>,
    last_synced_at: Option<String>,
) -> Option<WatchlistSourceMeta> {
    let source_type = source_type?;
    let source_exchange = source_exchange?;
    let source_group_type = source_group_type?;
    let source_key = source_key?;
    let source_display_name = source_display_name?;

    if source_type != "official" {
        return None;
    }

    if !is_supported_watchlist_source_exchange(&source_exchange) {
        return None;
    }

    if source_group_type != "sector" && source_group_type != "index" {
        return None;
    }

    Some(WatchlistSourceMeta {
        source_type,
        source_exchange,
        source_group_type,
        source_key,
        source_display_name,
        last_synced_at,
    })
}

fn normalize_watchlist_source_meta(
    input: Option<&WatchlistSourceMeta>,
) -> AppResult<Option<WatchlistSourceMeta>> {
    let Some(meta) = input else {
        return Ok(None);
    };

    if meta.source_type != "official" {
        return Err(format!(
            "Unsupported watchlist source type: {}",
            meta.source_type
        ));
    }

    if !is_supported_watchlist_source_exchange(&meta.source_exchange) {
        return Err(format!(
            "Unsupported watchlist source exchange: {}",
            meta.source_exchange
        ));
    }

    if meta.source_group_type != "sector" && meta.source_group_type != "index" {
        return Err(format!(
            "Unsupported watchlist source group type: {}",
            meta.source_group_type
        ));
    }

    let source_key = normalize_optional_text(Some(meta.source_key.as_str()))
        .ok_or_else(|| "Official watchlist source key is required.".to_string())?;
    let source_display_name = normalize_optional_text(Some(meta.source_display_name.as_str()))
        .ok_or_else(|| "Official watchlist source display name is required.".to_string())?;

    Ok(Some(WatchlistSourceMeta {
        source_type: "official".to_string(),
        source_exchange: meta.source_exchange.clone(),
        source_group_type: meta.source_group_type.clone(),
        source_key,
        source_display_name,
        last_synced_at: normalize_optional_text(meta.last_synced_at.as_deref()),
    }))
}

fn dedupe_instrument_keys(input: &[InstrumentKeyInput]) -> AppResult<Vec<InstrumentKeyInput>> {
    let mut seen = HashSet::<String>::new();
    let mut deduped = Vec::new();
    for instrument in input {
        let symbol = normalize_symbol(&instrument.symbol)?;
        let exchange = normalize_exchange(&instrument.exchange)?;
        let key = format!("{exchange}:{symbol}");
        if seen.insert(key) {
            deduped.push(InstrumentKeyInput { symbol, exchange });
        }
    }

    Ok(deduped)
}

#[cfg(test)]
mod p2a3_tests {
    use super::*;

    #[test]
    fn p4b5_incomplete_refresh_rolls_back_membership() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE watchlist_items(watchlist_id INTEGER,symbol TEXT,exchange TEXT);
            INSERT INTO watchlist_items VALUES (1,'ABC','BSE'),(1,'ABC#','BSE');",
        )
        .unwrap();
        let members = ["ABC", "ABC#"].map(|symbol| InstrumentKeyInput {
            symbol: symbol.into(),
            exchange: "BSE".into(),
        });
        let result = run_connection_transaction(&db, |db| {
            db.execute("DELETE FROM watchlist_items WHERE symbol='ABC#'", [])
                .unwrap();
            verify_official_members(db, 1, "BSE", &members)
        });
        assert!(result.is_err());
        verify_official_members(&db, 1, "BSE", &members).unwrap();
    }

    #[test]
    fn p4b5_watchlist_switch_and_source_guards() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE watchlists(id INTEGER,source_type TEXT,source_exchange TEXT,source_group_type TEXT,source_key TEXT);
          INSERT INTO watchlists VALUES (1,'official','NSE','index','NIFTY_50'),(2,NULL,NULL,NULL,NULL);").unwrap();
        let meta = sample_meta("NSE");
        assert!(check_database("a#1", "b#2").is_err());
        assert!(check_database("a#1", "a#3").is_err());
        assert!(check_database("a#1", "a#1").is_ok());
        require_link(&db, 1, &meta).unwrap();
        assert!(require_link(&db, 2, &meta).is_err());
        assert!(require_link(&db, 1, &sample_meta("BSE")).is_err());
    }

    fn sample_meta(exchange: &str) -> WatchlistSourceMeta {
        WatchlistSourceMeta {
            source_type: "official".to_string(),
            source_exchange: exchange.to_string(),
            source_group_type: "index".to_string(),
            source_key: "NIFTY_50".to_string(),
            source_display_name: "NIFTY 50".to_string(),
            last_synced_at: None,
        }
    }

    #[test]
    fn p2a3_watchlists_allow_validated_multi_market_source_exchanges() {
        for exchange in ["NSE", "BSE", "NASDAQ", "CRYPTO"] {
            let meta = sample_meta(exchange);
            let normalized = normalize_watchlist_source_meta(Some(&meta))
                .unwrap()
                .unwrap();
            assert_eq!(normalized.source_exchange, exchange);
            let mapped = map_watchlist_source_meta(
                Some(normalized.source_type),
                Some(normalized.source_exchange),
                Some(normalized.source_group_type),
                Some(normalized.source_key),
                Some(normalized.source_display_name),
                normalized.last_synced_at,
            )
            .unwrap();
            assert_eq!(mapped.source_exchange, exchange);
        }
        for invalid in ["bad exchange", "", "ALL", "../BAD"] {
            assert!(
                normalize_watchlist_source_meta(Some(&sample_meta(invalid)))
                    .unwrap_err()
                    .contains("Unsupported watchlist source exchange"),
                "{invalid:?}"
            );
            assert!(map_watchlist_source_meta(
                Some("official".to_string()),
                Some(invalid.to_string()),
                Some("index".to_string()),
                Some("KEY".to_string()),
                Some("Name".to_string()),
                None,
            )
            .is_none());
        }
    }
}
