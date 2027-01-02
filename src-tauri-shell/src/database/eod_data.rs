//! The commands of the charts for daily prices. The core reads the prices, and this module
//! passes that on.
use tauri::AppHandle;

use super::connection_registry::{resolve_active_database_folder, with_connection_for_folder};
use super::{normalize_exchange, normalize_symbol, AppResult, EodDataInputPayload, EodDataResult};

#[cfg(all(test, feature = "plugin-india-ca"))]
mod bse_code_history;
pub mod daily_source;
#[cfg(all(test, feature = "plugin-india-ca"))]
mod index_alias_history;
#[cfg(all(test, feature = "plugin-india-ca"))]
mod india_tests;
pub mod latest_closes;

pub use eod_core::database::eod_data::*;

#[tauri::command]
pub async fn get_eod_data_binary(
    app: AppHandle,
    input: EodDataInputPayload,
) -> AppResult<EodDataBinaryResult> {
    let res = get_eod_data(app, input).await?;
    let bars_b64 = encode_eod_rows_binary_b64(&res.bars);
    Ok(split_binary_result(res, Some(bars_b64)).0)
}

#[tauri::command]
pub async fn get_eod_data_raw(
    app: AppHandle,
    input: EodDataInputPayload,
) -> AppResult<tauri::ipc::Response> {
    let res = get_eod_data(app, input).await?;
    encode_raw_eod_result(res).map(tauri::ipc::Response::new)
}

#[tauri::command]
pub async fn get_eod_data(app: AppHandle, input: EodDataInputPayload) -> AppResult<EodDataResult> {
    tauri::async_runtime::spawn_blocking(move || {
        let requested_symbol = normalize_symbol(&input.symbol)?;
        let requested_exchange = normalize_exchange(&input.exchange)?;
        let folder_path = resolve_active_database_folder(&app)?
            .ok_or_else(|| "No active database".to_string())?;

        with_connection_for_folder(&app, &folder_path, false, |connection| {
            read_chart_data(
                &folder_path,
                connection,
                &input,
                &requested_symbol,
                &requested_exchange,
            )
        })
    })
    .await
    .map_err(|error| error.to_string())?
}
