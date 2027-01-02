//! Commands of the windows for holidays and special sessions, and the date window of a
//! batch. The calendar itself is in the plugin crate.
use std::collections::HashSet;

use chrono::Duration;
use rusqlite::Connection;
use tauri::AppHandle;

use super::storage_mode_get_latest_imported_trade_date;
use crate::bhavcopy::types::{
    AppResult, DownloadMode, DownloadTask, MarketHoliday, SpecialTradingSession,
};

pub use eod_plugin_india_bhavcopy::calendar_pure::{
    calendar_date_key, format_exchange_log_label, format_source_category_label,
    full_history_start_for_exchange, generate_calendar_days,
    is_shared_cash_market_holiday_exchange, parse_trade_date, special_trading_day_name,
    special_trading_day_name_for_normalized_exchange, today_trade_date, update_end_trade_date,
    update_end_trade_date_for, validate_holiday_date, weekday_name, BSE_FULL_HISTORY_START,
    BSE_INDEX_FULL_HISTORY_START, BSE_SPECIAL_TRADING_DAYS, NSE_FULL_HISTORY_START,
    NSE_INDEX_FULL_HISTORY_START, NSE_SPECIAL_TRADING_DAYS, UPDATE_SAME_DAY_PROBE_AFTER_LOCAL_HOUR,
};
pub use eod_plugin_india_bhavcopy::calendar_store::*;
pub use eod_plugin_india_bhavcopy::config::{
    create_weekend_skip_result, failed_download_result, is_calendar_skip_contradicted,
    is_calendar_skip_result, selected_exchanges, skipped_download_result,
};

#[tauri::command]
pub async fn list_market_holidays(app: AppHandle) -> AppResult<Vec<MarketHoliday>> {
    crate::ui_thread::run_off_main_thread(move || list_market_holidays_blocking(app)).await
}

pub(crate) fn list_market_holidays_blocking(app: AppHandle) -> AppResult<Vec<MarketHoliday>> {
    let folder_path = crate::database::resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before managing market holidays.".to_string())?;
    let connection = crate::database::open_connection_for_folder(&folder_path, false)?;
    list_market_holidays_from_connection(&connection)
}

#[tauri::command]
pub async fn add_market_holiday(
    app: AppHandle,
    date: String,
    name: String,
) -> AppResult<MarketHoliday> {
    crate::ui_thread::run_off_main_thread_write(move || {
        add_market_holiday_blocking(app, date, name)
    })
    .await
}

pub(crate) fn add_market_holiday_blocking(
    app: AppHandle,
    date: String,
    name: String,
) -> AppResult<MarketHoliday> {
    let name = check_market_holiday(&date, &name)?;
    let folder_path = crate::database::resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before managing market holidays.".to_string())?;
    let connection = crate::database::open_connection_for_folder(&folder_path, false)?;
    add_market_holiday_to_connection(&connection, date, name)
}

#[tauri::command]
pub async fn delete_market_holiday(app: AppHandle, id: i64) -> AppResult<()> {
    crate::ui_thread::run_off_main_thread_write(move || delete_market_holiday_blocking(app, id))
        .await
}

pub(crate) fn delete_market_holiday_blocking(app: AppHandle, id: i64) -> AppResult<()> {
    let folder_path = crate::database::resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before managing market holidays.".to_string())?;
    let connection = crate::database::open_connection_for_folder(&folder_path, false)?;
    delete_market_holiday_from_connection(&connection, id)
}

#[tauri::command]
pub async fn list_special_trading_sessions(
    app: AppHandle,
) -> AppResult<Vec<SpecialTradingSession>> {
    crate::ui_thread::run_off_main_thread(move || list_special_trading_sessions_blocking(app)).await
}

pub(crate) fn list_special_trading_sessions_blocking(
    app: AppHandle,
) -> AppResult<Vec<SpecialTradingSession>> {
    let folder_path = crate::database::resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before managing special trading sessions.".to_string())?;
    let connection = crate::database::open_connection_for_folder(&folder_path, false)?;
    list_special_trading_sessions_from_connection(&connection)
}

#[tauri::command]
pub async fn add_special_trading_session(
    app: AppHandle,
    exchange: String,
    date: String,
    name: String,
) -> AppResult<SpecialTradingSession> {
    crate::ui_thread::run_off_main_thread_write(move || {
        add_special_trading_session_blocking(app, exchange, date, name)
    })
    .await
}

pub(crate) fn add_special_trading_session_blocking(
    app: AppHandle,
    exchange: String,
    date: String,
    name: String,
) -> AppResult<SpecialTradingSession> {
    let folder_path = crate::database::resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before managing special trading sessions.".to_string())?;
    let connection = crate::database::open_connection_for_folder(&folder_path, false)?;
    add_special_trading_session_to_connection(&connection, &exchange, &date, &name)
}

#[tauri::command]
pub async fn delete_special_trading_session(app: AppHandle, id: i64) -> AppResult<()> {
    crate::ui_thread::run_off_main_thread_write(move || {
        delete_special_trading_session_blocking(app, id)
    })
    .await
}

pub(crate) fn delete_special_trading_session_blocking(app: AppHandle, id: i64) -> AppResult<()> {
    let folder_path = crate::database::resolve_active_database_folder(&app)?
        .ok_or_else(|| "Open a database before managing special trading sessions.".to_string())?;
    let connection = crate::database::open_connection_for_folder(&folder_path, false)?;
    delete_special_trading_session_from_connection(&connection, id)
}

pub fn summarize_source_categories(tasks: &[DownloadTask]) -> String {
    let mut seen = HashSet::<&'static str>::new();
    let mut categories = Vec::<&'static str>::new();
    for task in tasks {
        let label = format_source_category_label(&task.exchange);
        if seen.insert(label) {
            categories.push(label);
        }
    }
    categories.join(", ")
}

pub fn resolve_exchange_date_window(
    connection: &Connection,
    mode: &DownloadMode,
    exchange: &str,
    requested_start_date: &str,
    requested_end_date: &str,
    info_messages: &mut Vec<String>,
) -> AppResult<Option<(String, String)>> {
    let exchange_label = format_exchange_log_label(exchange);
    match mode {
        DownloadMode::Range => Ok(Some((
            requested_start_date.to_string(),
            requested_end_date.to_string(),
        ))),
        DownloadMode::FullHistory => {
            let start_date = full_history_start_for_exchange(exchange).to_string();
            let end_date = today_trade_date();
            info_messages.push(format!(
                "[{exchange_label}] Full history range: {start_date} to {end_date}"
            ));
            if exchange == "BSE_INDEX" {
                info_messages.push(
                    "[BSE Index] Older index coverage varies by archive availability; missing dates will be skipped."
                        .to_string(),
                );
            }
            Ok(Some((start_date, end_date)))
        }
        DownloadMode::Update => {
            let end_date = update_end_trade_date();
            match storage_mode_get_latest_imported_trade_date(connection, exchange)? {
                Some(latest_imported_date) => {
                    let next_date = parse_trade_date(&latest_imported_date)? + Duration::days(1);
                    if next_date.format("%Y-%m-%d").to_string() > end_date {
                        info_messages.push(format!(
                            "[{exchange_label}] Already up to date through {latest_imported_date}"
                        ));
                        return Ok(None);
                    }
                    let start_date = next_date.format("%Y-%m-%d").to_string();
                    info_messages.push(format!(
                        "[{exchange_label}] Latest imported date: {latest_imported_date}"
                    ));
                    info_messages.push(format!(
                        "[{exchange_label}] Update range: {start_date} to {end_date}"
                    ));
                    Ok(Some((start_date, end_date)))
                }
                None => {
                    let start_date = full_history_start_for_exchange(exchange).to_string();
                    info_messages.push(format!(
                        "[{exchange_label}] No imported history found. Using full history start: {start_date}"
                    ));
                    info_messages.push(format!(
                        "[{exchange_label}] Update range: {start_date} to {end_date}"
                    ));
                    if exchange == "BSE_INDEX" {
                        info_messages.push(
                            "[BSE Index] Older index coverage varies by archive availability; missing dates will be skipped."
                                .to_string(),
                        );
                    }
                    Ok(Some((start_date, end_date)))
                }
            }
        }
    }
}
