#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

// #[tauri::command] helper macros are exported at the library crate root.
#[cfg(all(windows, feature = "wp02-acceptance"))]
use eod_charting_platform_shell::wp02_acceptance;
#[allow(unused_imports)]
use eod_charting_platform_shell::*;
use eod_charting_platform_shell::{
    app_profile, backtester, brokers, database, http_transport, imports, india_plugins,
    native_scanner, plugin_data, plugin_host, runtime,
};

use app_profile::*;
use database::*;
use imports::*;
use plugin_data::*;
use reqwest::blocking::Client;
use reqwest::header::{HeaderMap, HeaderValue, ACCEPT, REFERER, USER_AGENT};
use runtime::*;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashSet;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewWindow, WindowEvent};

#[cfg(target_os = "macos")]
use eod_plugin_sdk::v1::{MenuContributionV1, MenuParentV1};
#[cfg(target_os = "macos")]
use tauri::menu::{CheckMenuItemBuilder, MenuBuilder, SubmenuBuilder};

const MAX_WATCHLIST_BODY_BYTES: u64 = 16 * 1024 * 1024;
const MAX_WATCHLIST_REDIRECTS: usize = 3;

const MENU_IMPORT_DATA: &str = "import_data";
const MENU_IMPORT_CSV: &str = "import_csv";
const MENU_IMPORT_INTRADAY_CSV: &str = "import_intraday_csv";
const MENU_INTRADAY_SETTINGS: &str = "intraday_settings";
const MENU_NEW_CHART: &str = "new_chart";
const MENU_OPEN_LAYOUTS: &str = "open_layouts";
const MENU_CREATE_DATABASE: &str = "create_database";
const MENU_DATABASE_SETTINGS: &str = "database_settings";
const MENU_SYMBOL_MANAGER: &str = "symbol_manager";
const MENU_OPEN_DATABASE: &str = "open_database";
const MENU_OPEN_RECENT_DATABASES: &str = "open_recent_databases";
const MENU_CLOSE_DATABASE: &str = "close_database";
const MENU_DELETE_DATABASE: &str = "delete_database";
const MENU_SAVE_ACTIVE_DATABASE: &str = "save_active_database";
const MENU_OPEN_QUOTE_EDITOR: &str = "open_quote_editor";
const MENU_OPEN_MERGE_SYMBOLS: &str = "open_merge_symbols";
const MENU_OPEN_BINARY_PARITY_AUDIT: &str = "open_binary_parity_audit";
const MENU_OPEN_SCANNER: &str = "open_scanner";
const MENU_OPEN_BACKTESTER: &str = "open_backtester";
const MENU_OPEN_ALERT_MANAGER: &str = "open_alert_manager";
const MENU_OPEN_WATCHLIST_MANAGER: &str = "open_watchlist_manager";
const MENU_OPEN_SETTINGS: &str = "open_settings";
const MENU_OPEN_SETTINGS_GENERAL: &str = "open_settings_general";
const MENU_OPEN_SETTINGS_PROFILE: &str = "open_settings_profile";
const MENU_OPEN_SETTINGS_DATABASE_DEFAULTS: &str = "open_settings_database_defaults";
const MENU_OPEN_SETTINGS_CHART_COLORS: &str = "open_settings_chart_colors";
const MENU_OPEN_SETTINGS_PLUGINS: &str = "open_settings_plugins";
const MENU_OPEN_SETTINGS_BROKERS: &str = "open_settings_brokers";
const MENU_SET_TIMEFRAME_D: &str = "set_timeframe_d";
const MENU_SET_TIMEFRAME_W: &str = "set_timeframe_w";
const MENU_SET_TIMEFRAME_M: &str = "set_timeframe_m";
const MENU_SET_TIMEFRAME_Q: &str = "set_timeframe_q";
const MENU_SET_TIMEFRAME_Y: &str = "set_timeframe_y";
const MENU_SET_CHART_TYPE_CANDLES: &str = "set_chart_type_candles";
const MENU_SET_CHART_TYPE_LINE: &str = "set_chart_type_line";
const MENU_SET_CHART_TYPE_AREA: &str = "set_chart_type_area";
const MENU_SET_CHART_TYPE_BAR: &str = "set_chart_type_bar";
const MENU_SET_CHART_TYPE_BASELINE: &str = "set_chart_type_baseline";
const MENU_SET_CHART_TYPE_HLC_AREA: &str = "set_chart_type_hlc_area";
const MENU_SET_CHART_TYPE_HEIKIN_ASHI: &str = "set_chart_type_heikin_ashi";
const MENU_SET_CHART_TYPE_RENKO: &str = "set_chart_type_renko";
const MENU_SET_RAW_MODE: &str = "set_raw_mode";
const MENU_SET_ADJUSTED_MODE: &str = "set_adjusted_mode";
const MENU_TOGGLE_DIVIDEND_ADJUSTMENTS: &str = "toggle_dividend_adjustments";
const MENU_TOGGLE_RIGHTS_ADJUSTMENTS: &str = "toggle_rights_adjustments";
const MENU_TOGGLE_EVENT_SPLIT: &str = "toggle_event_split";
const MENU_TOGGLE_EVENT_BONUS: &str = "toggle_event_bonus";
const MENU_TOGGLE_EVENT_DIVIDEND: &str = "toggle_event_dividend";
const MENU_TOGGLE_EVENT_RIGHTS: &str = "toggle_event_rights";
const MENU_TOGGLE_EVENT_SYMBOL_CHANGE: &str = "toggle_event_symbol_change";
const MENU_TOGGLE_EVENT_NAME_CHANGE: &str = "toggle_event_name_change";
const MENU_OPEN_COMPARE: &str = "open_compare";
const MENU_DRAWING_CURSOR: &str = "drawing_cursor";
const MENU_DRAWING_HLINE: &str = "drawing_hline";
const MENU_DRAWING_VLINE: &str = "drawing_vline";
const MENU_DRAWING_TRENDLINE: &str = "drawing_trendline";
const MENU_DRAWING_RAY: &str = "drawing_ray";
const MENU_DRAWING_ARROW: &str = "drawing_arrow";
const MENU_DRAWING_RECT: &str = "drawing_rect";
const MENU_DRAWING_TEXT: &str = "drawing_text";
const MENU_DRAWING_CHANNEL: &str = "drawing_channel";
const MENU_DRAWING_FIB: &str = "drawing_fib";
const MENU_DRAWING_GANN: &str = "drawing_gann";
const MENU_TOGGLE_MAGNET: &str = "toggle_magnet";
const MENU_DRAWING_PROPERTIES: &str = "drawing_properties";
const MENU_TOGGLE_DRAWING_LOCK: &str = "toggle_drawing_lock";
const MENU_DELETE_SELECTED_DRAWING: &str = "delete_selected_drawing";
const MENU_UNDO_DRAWING: &str = "undo_drawing";
const MENU_CLEAR_DRAWINGS: &str = "clear_drawings";
const MENU_ADD_INDICATOR_SMA: &str = "add_indicator_sma";
const MENU_ADD_INDICATOR_EMA: &str = "add_indicator_ema";
const MENU_ADD_INDICATOR_WMA: &str = "add_indicator_wma";
const MENU_ADD_INDICATOR_WEMA: &str = "add_indicator_wema";
const MENU_ADD_INDICATOR_BOLL: &str = "add_indicator_boll";
const MENU_ADD_INDICATOR_PSAR: &str = "add_indicator_psar";
const MENU_ADD_INDICATOR_RSI: &str = "add_indicator_rsi";
const MENU_ADD_INDICATOR_MACD: &str = "add_indicator_macd";
const MENU_ADD_INDICATOR_STOCH: &str = "add_indicator_stoch";
const MENU_ADD_INDICATOR_ROC: &str = "add_indicator_roc";
const MENU_ADD_INDICATOR_CCI: &str = "add_indicator_cci";
const MENU_ADD_INDICATOR_WILLR: &str = "add_indicator_willr";
const MENU_ADD_INDICATOR_ATR: &str = "add_indicator_atr";
const MENU_ADD_INDICATOR_ADX: &str = "add_indicator_adx";
const MENU_ADD_INDICATOR_MFI: &str = "add_indicator_mfi";
const MENU_ADD_INDICATOR_OBV: &str = "add_indicator_obv";
const MENU_OPEN_CUSTOM_FORMULA: &str = "open_custom_formula";
const MENU_CLEAR_INDICATORS: &str = "clear_indicators";
const MENU_TOGGLE_SIDEBAR: &str = "toggle_sidebar";
const MENU_TOGGLE_OHLCV: &str = "toggle_ohlcv";
const MENU_TOGGLE_STATUS_BAR: &str = "toggle_status_bar";
const MENU_SET_LAYOUT_SINGLE: &str = "set_layout_single";
const MENU_SET_LAYOUT_TILE: &str = "set_layout_tile";
const MENU_OPEN_FAQ: &str = "open_faq";
const MENU_OPEN_KEYBOARD_SHORTCUTS: &str = "open_keyboard_shortcuts";
const MENU_ABOUT: &str = "about";

const STATIC_MENU_IDS: &[&str] = &[
    MENU_IMPORT_DATA,
    MENU_IMPORT_CSV,
    MENU_IMPORT_INTRADAY_CSV,
    MENU_INTRADAY_SETTINGS,
    MENU_NEW_CHART,
    MENU_OPEN_LAYOUTS,
    MENU_CREATE_DATABASE,
    MENU_DATABASE_SETTINGS,
    MENU_SYMBOL_MANAGER,
    MENU_OPEN_DATABASE,
    MENU_OPEN_RECENT_DATABASES,
    MENU_CLOSE_DATABASE,
    MENU_DELETE_DATABASE,
    MENU_SAVE_ACTIVE_DATABASE,
    MENU_OPEN_QUOTE_EDITOR,
    MENU_OPEN_MERGE_SYMBOLS,
    MENU_OPEN_BINARY_PARITY_AUDIT,
    MENU_OPEN_SCANNER,
    MENU_OPEN_BACKTESTER,
    MENU_OPEN_ALERT_MANAGER,
    MENU_OPEN_WATCHLIST_MANAGER,
    MENU_OPEN_SETTINGS,
    MENU_OPEN_SETTINGS_GENERAL,
    MENU_OPEN_SETTINGS_PROFILE,
    MENU_OPEN_SETTINGS_DATABASE_DEFAULTS,
    MENU_OPEN_SETTINGS_CHART_COLORS,
    MENU_OPEN_SETTINGS_PLUGINS,
    MENU_OPEN_SETTINGS_BROKERS,
    MENU_SET_TIMEFRAME_D,
    MENU_SET_TIMEFRAME_W,
    MENU_SET_TIMEFRAME_M,
    MENU_SET_TIMEFRAME_Q,
    MENU_SET_TIMEFRAME_Y,
    MENU_SET_CHART_TYPE_CANDLES,
    MENU_SET_CHART_TYPE_LINE,
    MENU_SET_CHART_TYPE_AREA,
    MENU_SET_CHART_TYPE_BAR,
    MENU_SET_CHART_TYPE_BASELINE,
    MENU_SET_CHART_TYPE_HLC_AREA,
    MENU_SET_CHART_TYPE_HEIKIN_ASHI,
    MENU_SET_CHART_TYPE_RENKO,
    MENU_SET_RAW_MODE,
    MENU_SET_ADJUSTED_MODE,
    MENU_TOGGLE_DIVIDEND_ADJUSTMENTS,
    MENU_TOGGLE_RIGHTS_ADJUSTMENTS,
    MENU_TOGGLE_EVENT_SPLIT,
    MENU_TOGGLE_EVENT_BONUS,
    MENU_TOGGLE_EVENT_DIVIDEND,
    MENU_TOGGLE_EVENT_RIGHTS,
    MENU_TOGGLE_EVENT_SYMBOL_CHANGE,
    MENU_TOGGLE_EVENT_NAME_CHANGE,
    MENU_OPEN_COMPARE,
    MENU_DRAWING_CURSOR,
    MENU_DRAWING_HLINE,
    MENU_DRAWING_VLINE,
    MENU_DRAWING_TRENDLINE,
    MENU_DRAWING_RAY,
    MENU_DRAWING_ARROW,
    MENU_DRAWING_RECT,
    MENU_DRAWING_TEXT,
    MENU_DRAWING_CHANNEL,
    MENU_DRAWING_FIB,
    MENU_DRAWING_GANN,
    MENU_TOGGLE_MAGNET,
    MENU_DRAWING_PROPERTIES,
    MENU_TOGGLE_DRAWING_LOCK,
    MENU_DELETE_SELECTED_DRAWING,
    MENU_UNDO_DRAWING,
    MENU_CLEAR_DRAWINGS,
    MENU_ADD_INDICATOR_SMA,
    MENU_ADD_INDICATOR_EMA,
    MENU_ADD_INDICATOR_WMA,
    MENU_ADD_INDICATOR_WEMA,
    MENU_ADD_INDICATOR_BOLL,
    MENU_ADD_INDICATOR_PSAR,
    MENU_ADD_INDICATOR_RSI,
    MENU_ADD_INDICATOR_MACD,
    MENU_ADD_INDICATOR_STOCH,
    MENU_ADD_INDICATOR_ROC,
    MENU_ADD_INDICATOR_CCI,
    MENU_ADD_INDICATOR_WILLR,
    MENU_ADD_INDICATOR_ATR,
    MENU_ADD_INDICATOR_ADX,
    MENU_ADD_INDICATOR_MFI,
    MENU_ADD_INDICATOR_OBV,
    MENU_OPEN_CUSTOM_FORMULA,
    MENU_CLEAR_INDICATORS,
    MENU_TOGGLE_SIDEBAR,
    MENU_TOGGLE_OHLCV,
    MENU_TOGGLE_STATUS_BAR,
    MENU_SET_LAYOUT_SINGLE,
    MENU_SET_LAYOUT_TILE,
    MENU_OPEN_FAQ,
    MENU_OPEN_KEYBOARD_SHORTCUTS,
    MENU_ABOUT,
];

fn static_menu_id_set() -> HashSet<&'static str> {
    STATIC_MENU_IDS.iter().copied().collect()
}

fn resolve_plugin_menu_command_event(
    registry: &plugin_host::BackendPluginRegistry,
    menu_id: &str,
) -> Option<String> {
    let reserved = static_menu_id_set();
    registry.resolve_plugin_menu_command_event(menu_id, &reserved)
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeAppInfo {
    name: String,
    version: String,
    build_number: String,
    built_at: String,
    runtime: &'static str,
    data_mode: &'static str,
    build_profile: &'static str,
    data_dir: String,
    state_dir: String,
    profile_dir: String,
    default_profile_dir: String,
    log_file: String,
    executable_dir: String,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct MenuCommandEnvelope {
    command: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    payload: Option<Value>,
}

#[derive(Clone, Serialize)]
struct OperationResult {
    success: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct MenuStateSyncInput {
    timeframe: String,
    chart_type: String,
    adjusted_mode: bool,
    include_dividend_adjustments: bool,
    include_rights_adjustments: bool,
    layout_mode: String,
    sidebar_visible: bool,
    ohlcv_bar_visible: bool,
    status_bar_visible: bool,
    magnet_enabled: bool,
    show_split_events: bool,
    show_bonus_events: bool,
    show_dividend_events: bool,
    show_rights_events: bool,
    show_symbol_change_events: bool,
    show_name_change_events: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfficialWatchlistSourceFetchInput {
    url: String,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildMetadata {
    version: String,
    build_number: String,
    built_at: String,
}

fn read_build_metadata() -> Option<BuildMetadata> {
    serde_json::from_str(include_str!("../gen/build-info.json")).ok()
}

#[tauri::command]
fn get_price_storage_mode(app: AppHandle) -> String {
    // Display-only command: keeps its string contract, but a read failure is
    // logged (AUD-A-16). Data paths propagate the error instead.
    with_active_connection(&app, |connection| {
        database::get_price_storage_mode(connection).map(|mode| mode.as_str().to_string())
    })
    .map_err(|error| {
        runtime::log_runtime_event(&app, "WARN", "price-storage-mode-read-failed", Some(&error))
    })
    .ok()
    .flatten()
    .unwrap_or_else(|| "hybrid".to_string())
}

#[tauri::command]
fn get_app_info(app: AppHandle) -> RuntimeAppInfo {
    let build_metadata = read_build_metadata();
    let diagnostics = resolve_runtime_context(&app)
        .map(|context| context.diagnostics())
        .unwrap_or(RuntimeDiagnostics {
            data_mode: "system",
            build_profile: if cfg!(debug_assertions) {
                "debug"
            } else {
                "release"
            },
            data_dir: String::new(),
            state_dir: String::new(),
            log_dir: String::new(),
            log_file: String::new(),
            executable_dir: String::new(),
        });

    RuntimeAppInfo {
        name: app.package_info().name.clone(),
        version: build_metadata
            .as_ref()
            .map(|metadata| metadata.version.clone())
            .unwrap_or_else(|| app.package_info().version.to_string()),
        build_number: build_metadata
            .as_ref()
            .map(|metadata| metadata.build_number.clone())
            .unwrap_or_else(|| "unknown".to_string()),
        built_at: build_metadata
            .as_ref()
            .map(|metadata| metadata.built_at.clone())
            .unwrap_or_else(|| "unknown".to_string()),
        runtime: "tauri",
        data_mode: diagnostics.data_mode,
        build_profile: diagnostics.build_profile,
        data_dir: diagnostics.data_dir,
        state_dir: diagnostics.state_dir,
        profile_dir: get_app_profile_directory_string(&app).unwrap_or_default(),
        default_profile_dir: get_default_app_profile_directory_string(&app).unwrap_or_default(),
        log_file: diagnostics.log_file,
        executable_dir: diagnostics.executable_dir,
    }
}

fn validate_safe_external_url(raw_url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw_url.trim())
        .map_err(|error| format!("Invalid external URL: {error}"))?;
    // AUD-F-02: only https links open outside the app.
    if parsed.scheme() != "https" {
        return Err(format!(
            "Refusing to open a non-HTTPS external URL (scheme: {})",
            parsed.scheme()
        ));
    }
    if parsed
        .host_str()
        .map(str::trim)
        .filter(|h| !h.is_empty())
        .is_none()
    {
        return Err("External URL must include a valid host.".to_string());
    }
    Ok(parsed)
}

fn validate_watchlist_fetch_target_with_registry(
    registry: &plugin_host::BackendPluginRegistry,
    raw_url: &str,
) -> Result<(reqwest::Url, String), String> {
    let validated = registry
        .validate_watchlist_source_url(raw_url)
        .map_err(|error| error.message)?;
    let parsed_url = reqwest::Url::parse(&validated.url).map_err(|error| error.to_string())?;
    Ok((parsed_url, validated.referer))
}

fn validate_watchlist_fetch_target(raw_url: &str) -> Result<(reqwest::Url, String), String> {
    india_plugins::register_builtin_plugins();
    validate_watchlist_fetch_target_with_registry(plugin_host::global_registry(), raw_url)
}

// AUD-H-03: closing the main window while prices are being saved first asks the
// owner. `APP_CLOSE_CONFIRMED` lets the next close request exit as before.
static APP_CLOSE_CONFIRMED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);
static APP_CLOSE_WAIT_STARTED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

fn price_save_in_progress_with_registry(registry: &plugin_host::BackendPluginRegistry) -> bool {
    database::price_store_operation_in_progress()
        || database::eod_write_journal::checkpoint_in_progress()
        || registry.has_active_background_work()
}

fn price_save_in_progress() -> bool {
    price_save_in_progress_with_registry(plugin_host::global_registry())
}

fn close_main_window_confirmed<R: Runtime>(app: &AppHandle<R>) {
    APP_CLOSE_CONFIRMED.store(true, std::sync::atomic::Ordering::SeqCst);
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.close();
    } else {
        app.exit(0);
    }
}

/// `mode` is `now` (close even though a save is running) or `whenDone`
/// (close as soon as no price save or checkpoint is running).
#[tauri::command]
fn confirm_app_close(app: AppHandle, mode: String) -> Result<OperationResult, String> {
    match mode.as_str() {
        "now" => {
            log_runtime_event(
                &app,
                "WARN",
                "shutdown",
                Some("owner chose to close while a price save was running"),
            );
            close_main_window_confirmed(&app);
        }
        "whenDone" => {
            if !APP_CLOSE_WAIT_STARTED.swap(true, std::sync::atomic::Ordering::SeqCst) {
                log_runtime_event(
                    &app,
                    "INFO",
                    "shutdown",
                    Some("closing after the running price save finishes"),
                );
                std::thread::spawn(move || {
                    while price_save_in_progress() {
                        std::thread::sleep(std::time::Duration::from_millis(500));
                    }
                    close_main_window_confirmed(&app);
                });
            }
        }
        _ => return Err(format!("Unknown close mode: {mode}")),
    }
    Ok(OperationResult { success: true })
}

#[tauri::command]
fn window_minimize(window: WebviewWindow) -> Result<OperationResult, String> {
    window.minimize().map_err(|e| e.to_string())?;
    Ok(OperationResult { success: true })
}

#[tauri::command]
fn window_toggle_maximize(window: WebviewWindow) -> Result<bool, String> {
    let maximized = window.is_maximized().map_err(|e| e.to_string())?;
    if maximized {
        window.unmaximize().map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        window.maximize().map_err(|e| e.to_string())?;
        Ok(true)
    }
}

#[tauri::command]
fn window_is_maximized(window: WebviewWindow) -> Result<bool, String> {
    window.is_maximized().map_err(|e| e.to_string())
}

#[tauri::command]
fn window_close(window: WebviewWindow) -> Result<OperationResult, String> {
    window.close().map_err(|e| e.to_string())?;
    Ok(OperationResult { success: true })
}

#[tauri::command]
fn window_start_dragging(window: WebviewWindow) -> Result<OperationResult, String> {
    window.start_dragging().map_err(|e| e.to_string())?;
    Ok(OperationResult { success: true })
}

#[tauri::command]
fn window_toggle_fullscreen(window: WebviewWindow) -> Result<bool, String> {
    let fullscreen = window.is_fullscreen().map_err(|e| e.to_string())?;
    let next = !fullscreen;
    window.set_fullscreen(next).map_err(|e| e.to_string())?;
    Ok(next)
}

#[tauri::command]
fn open_external(url: String) -> Result<OperationResult, String> {
    let validated = validate_safe_external_url(&url)?;
    open::that(validated.as_str()).map_err(|error| error.to_string())?;
    Ok(OperationResult { success: true })
}

#[cfg(test)]
mod external_url_security_tests {
    use super::validate_safe_external_url;

    #[test]
    fn allows_valid_https_urls_and_refuses_http() {
        assert!(validate_safe_external_url("https://www.nseindia.com/market-data").is_ok());
        assert!(validate_safe_external_url("http://www.nseindia.com/market-data").is_err());
        assert!(validate_safe_external_url("http://localhost:5173").is_err());
    }

    #[test]
    fn rejects_non_http_schemes_and_local_paths() {
        assert!(validate_safe_external_url("file:///C:/Windows/System32/cmd.exe").is_err());
        assert!(validate_safe_external_url("javascript:alert(1)").is_err());
        assert!(validate_safe_external_url("C:\\Windows\\System32\\calc.exe").is_err());
    }
}

#[cfg(test)]
mod p2a2_watchlist_validation_tests {
    use super::validate_watchlist_fetch_target;

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p2a2_watchlist_validation_delegates_to_india_bhavcopy_plugin() {
        let (nifty_url, nifty_ref) = validate_watchlist_fetch_target(
            "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
        )
        .unwrap();
        assert_eq!(nifty_url.host_str(), Some("www.niftyindices.com"));
        assert_eq!(nifty_ref, "https://www.niftyindices.com/");

        let (bse_url, bse_ref) =
            validate_watchlist_fetch_target("https://bseindices.com/indices/sensex.csv").unwrap();
        assert_eq!(bse_url.host_str(), Some("bseindices.com"));
        assert_eq!(bse_ref, "https://www.bseindices.com/");

        let (port_url, _) =
            validate_watchlist_fetch_target("https://www.niftyindices.com:443/list.csv").unwrap();
        assert_eq!(port_url.host_str(), Some("www.niftyindices.com"));

        let bad_port_err =
            validate_watchlist_fetch_target("https://www.niftyindices.com:8443/list.csv")
                .unwrap_err();
        assert!(bad_port_err.starts_with("Unsupported official watchlist source host:"));

        let http_err =
            validate_watchlist_fetch_target("http://www.niftyindices.com/list.csv").unwrap_err();
        assert!(http_err.starts_with("Official watchlist source must use HTTPS:"));

        let host_err =
            validate_watchlist_fetch_target("https://evil.example.com/list.csv").unwrap_err();
        assert!(host_err.starts_with("Unsupported official watchlist source host:"));
    }

    #[cfg(not(feature = "plugin-india-bhavcopy"))]
    #[test]
    fn p2a2_watchlist_validation_errors_cleanly_when_india_plugin_disabled() {
        let err = validate_watchlist_fetch_target(
            "https://www.niftyindices.com/IndexConstituent/ind_nifty50list.csv",
        )
        .unwrap_err();
        assert!(err.contains("official watchlist"), "{err}");
    }

    #[test]
    fn wave4b2_watchlist_validation_supports_custom_non_india_plugin() {
        use super::validate_watchlist_fetch_target_with_registry;
        use eod_charting_platform_shell::plugin_host::BackendPluginRegistry;
        use eod_plugin_sdk::v1::{
            EodBackendPlugin, HostContext, PluginError, PluginManifestV1, PluginResult,
            ValidatedWatchlistUrlV1, HOST_API_VERSION_V1,
        };
        use serde_json::Value;
        use std::sync::Arc;

        struct CustomWatchlistPlugin {
            manifest: PluginManifestV1,
        }

        impl EodBackendPlugin for CustomWatchlistPlugin {
            fn manifest(&self) -> &PluginManifestV1 {
                &self.manifest
            }

            fn handle_command(
                &self,
                _ctx: &HostContext<'_>,
                action: &str,
                _payload: Value,
            ) -> PluginResult<Value> {
                Err(PluginError::unsupported_action(self.manifest.id, action))
            }

            fn validate_watchlist_source_url(
                &self,
                raw_url: &str,
            ) -> Option<PluginResult<ValidatedWatchlistUrlV1>> {
                if raw_url.starts_with("https://data.nasdaq.com/") {
                    Some(Ok(ValidatedWatchlistUrlV1 {
                        url: raw_url.to_string(),
                        referer: "https://www.nasdaq.com/".to_string(),
                    }))
                } else {
                    Some(Err(PluginError::invalid_input(format!(
                        "Unsupported official watchlist source host: {raw_url}"
                    ))))
                }
            }
        }

        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(CustomWatchlistPlugin {
                manifest: PluginManifestV1 {
                    id: "custom-nasdaq-watchlist",
                    name: "Custom NASDAQ Watchlist",
                    version: "0.1.0",
                    host_api: HOST_API_VERSION_V1,
                    menus: Vec::new(),
                    managed_db_dirs: Vec::new(),
                    protected_settings: Vec::new(),
                    mutating_actions: Vec::new(),
                },
            }))
            .unwrap();

        let (url, referer) = validate_watchlist_fetch_target_with_registry(
            &registry,
            "https://data.nasdaq.com/nasdaq100.csv",
        )
        .unwrap();
        assert_eq!(url.host_str(), Some("data.nasdaq.com"));
        assert_eq!(referer, "https://www.nasdaq.com/");

        let err = validate_watchlist_fetch_target_with_registry(
            &registry,
            "https://evil.example.com/list.csv",
        )
        .unwrap_err();
        assert!(err.starts_with("Unsupported official watchlist source host:"));
    }
}

#[cfg(test)]
mod watchlist_fetch_security_tests {
    use super::{read_watchlist_response_body, watchlist_redirect_policy};
    use eod_charting_platform_shell::http_transport::BODY_TOO_LARGE_PREFIX;
    use reqwest::blocking::Client;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    fn serve_once(response: Vec<u8>) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                let mut request = [0_u8; 1024];
                let _ = stream.read(&mut request);
                let _ = stream.write_all(&response);
            }
        });
        format!("http://{address}/")
    }

    fn plain_client() -> Client {
        Client::builder().build().unwrap()
    }

    #[test]
    fn watchlist_response_body_accepts_csv_and_rejects_oversized_or_html() {
        let csv_url = serve_once(
            b"HTTP/1.1 200 OK\r\nContent-Length: 10\r\nConnection: close\r\n\r\nSYM,SERIES"
                .to_vec(),
        );
        let response = plain_client().get(csv_url).send().unwrap();
        let body = read_watchlist_response_body(response, 100).unwrap();
        assert_eq!(body, "SYM,SERIES");

        let declared_large = serve_once(
            b"HTTP/1.1 200 OK\r\nContent-Length: 1000\r\nConnection: close\r\n\r\nshort".to_vec(),
        );
        let response = plain_client().get(declared_large).send().unwrap();
        let err = read_watchlist_response_body(response, 100).unwrap_err();
        assert!(err.starts_with(BODY_TOO_LARGE_PREFIX), "{err}");

        let mut streamed = b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n".to_vec();
        streamed.extend(vec![b'A'; 500]);
        let undeclared_large = serve_once(streamed);
        let response = plain_client().get(undeclared_large).send().unwrap();
        let err = read_watchlist_response_body(response, 100).unwrap_err();
        assert!(err.starts_with(BODY_TOO_LARGE_PREFIX), "{err}");

        let html_url = serve_once(
            b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n<!DOCTYPE html><html></html>".to_vec(),
        );
        let response = plain_client().get(html_url).send().unwrap();
        let err = read_watchlist_response_body(response, 100).unwrap_err();
        assert!(err.contains("HTML challenge/error page"), "{err}");
    }

    #[test]
    fn watchlist_redirect_policy_blocks_unapproved_targets() {
        let target = serve_once(
            b"HTTP/1.1 302 Found\r\nLocation: https://evil.example.com/list.csv\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
                .to_vec(),
        );
        let client = Client::builder()
            .redirect(watchlist_redirect_policy())
            .build()
            .unwrap();
        let error = client.get(target).send().unwrap_err();
        assert!(error.is_redirect(), "{error}");
    }
}

#[cfg(test)]
mod window_close_busy_tests {
    use super::price_save_in_progress_with_registry;
    use eod_charting_platform_shell::plugin_host::BackendPluginRegistry;
    use eod_plugin_sdk::v1::{
        EodBackendPlugin, HostContext, PluginError, PluginManifestV1, PluginResult,
        HOST_API_VERSION_V1,
    };
    use serde_json::Value;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Arc;

    struct BackgroundBusyPlugin {
        manifest: PluginManifestV1,
        busy: Arc<AtomicBool>,
    }

    impl EodBackendPlugin for BackgroundBusyPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.manifest
        }

        fn handle_command(
            &self,
            _ctx: &HostContext<'_>,
            action: &str,
            _payload: Value,
        ) -> PluginResult<Value> {
            Err(PluginError::unsupported_action(self.manifest.id, action))
        }

        fn has_active_background_work(&self) -> bool {
            self.busy.load(Ordering::SeqCst)
        }
    }

    #[test]
    fn p1a3_price_save_in_progress_detects_plugin_and_probe_background_work() {
        let registry = BackendPluginRegistry::new();
        let plugin_busy = Arc::new(AtomicBool::new(false));
        registry
            .register_plugin(Arc::new(BackgroundBusyPlugin {
                manifest: PluginManifestV1 {
                    id: "close-guard-test-plugin",
                    name: "Close Guard Test Plugin",
                    version: "0.1.0",
                    host_api: HOST_API_VERSION_V1,
                    menus: Vec::new(),
                    managed_db_dirs: Vec::new(),
                    protected_settings: Vec::new(),
                    mutating_actions: Vec::new(),
                },
                busy: Arc::clone(&plugin_busy),
            }))
            .unwrap();

        let probe_busy = Arc::new(AtomicBool::new(false));
        let probe_flag = Arc::clone(&probe_busy);
        registry
            .register_background_work_probe(
                "close-guard-test-probe",
                Arc::new(move || probe_flag.load(Ordering::SeqCst)),
            )
            .unwrap();

        assert!(!price_save_in_progress_with_registry(&registry));

        plugin_busy.store(true, Ordering::SeqCst);
        assert!(price_save_in_progress_with_registry(&registry));
        plugin_busy.store(false, Ordering::SeqCst);
        assert!(!price_save_in_progress_with_registry(&registry));

        probe_busy.store(true, Ordering::SeqCst);
        assert!(price_save_in_progress_with_registry(&registry));
        probe_busy.store(false, Ordering::SeqCst);
        assert!(!price_save_in_progress_with_registry(&registry));
    }

    #[test]
    fn p1a3_builtin_background_work_probe_registration_is_idempotent() {
        eod_charting_platform_shell::india_plugins::register_builtin_plugins();
        eod_charting_platform_shell::india_plugins::register_builtin_plugins();
        assert!(!eod_charting_platform_shell::plugin_host::has_active_background_work());
    }
}

#[cfg(test)]
mod dynamic_plugin_menu_tests {
    use super::{resolve_plugin_menu_command_event, MENU_IMPORT_CSV, MENU_OPEN_SETTINGS};
    use eod_charting_platform_shell::plugin_host::BackendPluginRegistry;
    use eod_plugin_sdk::v1::{
        EodBackendPlugin, HostContext, MenuContributionV1, MenuParentV1, PluginError,
        PluginManifestV1, PluginResult, HOST_API_VERSION_V1,
    };
    use serde_json::Value;
    use std::sync::Arc;

    struct MenuTestPlugin {
        manifest: PluginManifestV1,
    }

    impl EodBackendPlugin for MenuTestPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.manifest
        }

        fn handle_command(
            &self,
            _ctx: &HostContext<'_>,
            action: &str,
            _payload: Value,
        ) -> PluginResult<Value> {
            Err(PluginError::unsupported_action(self.manifest.id, action))
        }
    }

    #[test]
    fn p1c_static_menu_ids_guard_dynamic_plugin_menu_resolution() {
        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(MenuTestPlugin {
                manifest: PluginManifestV1 {
                    id: "menu-test-plugin",
                    name: "Menu Test Plugin",
                    version: "1.0.0",
                    host_api: HOST_API_VERSION_V1,
                    menus: vec![
                        MenuContributionV1::new(
                            MenuParentV1::Tools,
                            "plugin_run_audit",
                            "Run Plugin Audit",
                            "plugin:openAudit",
                        ),
                        MenuContributionV1::new(
                            MenuParentV1::File,
                            MENU_IMPORT_CSV,
                            "Attempted Static Override",
                            "plugin:hijackImport",
                        ),
                    ],
                    managed_db_dirs: Vec::new(),
                    protected_settings: Vec::new(),
                    mutating_actions: Vec::new(),
                },
            }))
            .unwrap();

        assert_eq!(
            resolve_plugin_menu_command_event(&registry, "plugin_run_audit"),
            Some("plugin:openAudit".to_string())
        );
        assert_eq!(
            resolve_plugin_menu_command_event(&registry, MENU_IMPORT_CSV),
            None
        );
        assert_eq!(
            resolve_plugin_menu_command_event(&registry, MENU_OPEN_SETTINGS),
            None
        );
        assert_eq!(
            resolve_plugin_menu_command_event(&registry, "unregistered_menu_id"),
            None
        );
    }
}

fn set_check_menu_item_state<R: Runtime>(
    app: &AppHandle<R>,
    menu_item_id: &str,
    checked: bool,
) -> Result<(), String> {
    let menu = app
        .menu()
        .ok_or_else(|| "Application menu is not initialized.".to_string())?;
    let menu_item = find_menu_item_by_id(
        menu.items().map_err(|error| error.to_string())?,
        menu_item_id,
    )
    .ok_or_else(|| format!("Menu item not found: {menu_item_id}"))?;
    let check_item = menu_item
        .as_check_menuitem()
        .ok_or_else(|| format!("Menu item is not checkable: {menu_item_id}"))?;

    check_item
        .set_checked(checked)
        .map_err(|error| error.to_string())
}

fn find_menu_item_by_id<R: Runtime>(
    items: Vec<tauri::menu::MenuItemKind<R>>,
    menu_item_id: &str,
) -> Option<tauri::menu::MenuItemKind<R>> {
    for item in items {
        if item.id().as_ref() == menu_item_id {
            return Some(item);
        }

        if let Some(submenu) = item.as_submenu() {
            if let Ok(children) = submenu.items() {
                if let Some(found) = find_menu_item_by_id(children, menu_item_id) {
                    return Some(found);
                }
            }
        }
    }

    None
}

fn sync_check_menu_items<R: Runtime>(
    app: &AppHandle<R>,
    items: &[(&str, bool)],
) -> Result<(), String> {
    for (menu_item_id, checked) in items {
        set_check_menu_item_state(app, menu_item_id, *checked)?;
    }

    Ok(())
}

#[tauri::command]
fn sync_plugin_menus(app: AppHandle, active: HashSet<String>) -> Result<(), String> {
    let registry = plugin_host::global_registry();
    let Some(menu) = app.menu() else {
        return Ok(());
    };
    let mut seen: HashSet<String> = static_menu_id_set()
        .into_iter()
        .map(str::to_owned)
        .collect();
    for manifest in registry.manifests() {
        let enabled = active.contains(manifest.id) && !registry.is_degraded(manifest.id);
        for contribution in manifest.menus {
            if !seen.insert(contribution.id.clone()) {
                continue;
            }
            let items = menu.items().map_err(|error| error.to_string())?;
            if let Some(item) = find_menu_item_by_id(items, &contribution.id) {
                if let Some(entry) = item.as_menuitem() {
                    entry
                        .set_enabled(enabled)
                        .map_err(|error| error.to_string())?;
                }
            }
        }
    }
    Ok(())
}

#[tauri::command]
fn sync_menu_state(app: AppHandle, state: MenuStateSyncInput) -> Result<OperationResult, String> {
    if app.menu().is_none() {
        return Ok(OperationResult { success: true });
    }
    sync_check_menu_items(
        &app,
        &[
            (MENU_SET_TIMEFRAME_D, state.timeframe == "D"),
            (MENU_SET_TIMEFRAME_W, state.timeframe == "W"),
            (MENU_SET_TIMEFRAME_M, state.timeframe == "M"),
            (MENU_SET_TIMEFRAME_Q, state.timeframe == "Q"),
            (MENU_SET_TIMEFRAME_Y, state.timeframe == "Y"),
            (MENU_SET_CHART_TYPE_CANDLES, state.chart_type == "candles"),
            (MENU_SET_CHART_TYPE_LINE, state.chart_type == "line"),
            (MENU_SET_CHART_TYPE_AREA, state.chart_type == "area"),
            (MENU_SET_CHART_TYPE_BAR, state.chart_type == "bar"),
            (MENU_SET_CHART_TYPE_BASELINE, state.chart_type == "baseline"),
            (MENU_SET_CHART_TYPE_HLC_AREA, state.chart_type == "hlcArea"),
            (
                MENU_SET_CHART_TYPE_HEIKIN_ASHI,
                state.chart_type == "heikinAshi",
            ),
            (MENU_SET_CHART_TYPE_RENKO, state.chart_type == "renko"),
            (MENU_SET_RAW_MODE, !state.adjusted_mode),
            (MENU_SET_ADJUSTED_MODE, state.adjusted_mode),
            (
                MENU_TOGGLE_DIVIDEND_ADJUSTMENTS,
                state.include_dividend_adjustments,
            ),
            (
                MENU_TOGGLE_RIGHTS_ADJUSTMENTS,
                state.include_rights_adjustments,
            ),
            (MENU_TOGGLE_EVENT_SPLIT, state.show_split_events),
            (MENU_TOGGLE_EVENT_BONUS, state.show_bonus_events),
            (MENU_TOGGLE_EVENT_DIVIDEND, state.show_dividend_events),
            (MENU_TOGGLE_EVENT_RIGHTS, state.show_rights_events),
            (
                MENU_TOGGLE_EVENT_SYMBOL_CHANGE,
                state.show_symbol_change_events,
            ),
            (MENU_TOGGLE_EVENT_NAME_CHANGE, state.show_name_change_events),
            (MENU_TOGGLE_MAGNET, state.magnet_enabled),
            (MENU_SET_LAYOUT_SINGLE, state.layout_mode == "single"),
            (MENU_SET_LAYOUT_TILE, state.layout_mode == "tile"),
            (MENU_TOGGLE_SIDEBAR, state.sidebar_visible),
            (MENU_TOGGLE_OHLCV, state.ohlcv_bar_visible),
            (MENU_TOGGLE_STATUS_BAR, state.status_bar_visible),
        ],
    )?;

    Ok(OperationResult { success: true })
}

#[tauri::command]
async fn fetch_official_watchlist_source(
    input: OfficialWatchlistSourceFetchInput,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || fetch_watchlist_blocking(input))
        .await
        .map_err(|error| error.to_string())?
}

fn watchlist_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_WATCHLIST_REDIRECTS {
            attempt.error("too many redirects from an official watchlist source")
        } else if validate_watchlist_fetch_target(attempt.url().as_str()).is_err() {
            attempt.error("redirect to a host that is not an approved official watchlist source")
        } else {
            attempt.follow()
        }
    })
}

fn read_watchlist_response_body(
    response: reqwest::blocking::Response,
    limit: u64,
) -> Result<String, String> {
    if !response.status().is_success() {
        return Err(format!(
            "Official watchlist source fetch failed: HTTP {}",
            response.status().as_u16()
        ));
    }

    let body = http_transport::read_limited_text(response, limit)?;
    if http_transport::is_html_response(&body) {
        return Err(
            "Official watchlist source returned an HTML challenge/error page instead of CSV."
                .to_string(),
        );
    }
    Ok(body)
}

fn fetch_watchlist_blocking(input: OfficialWatchlistSourceFetchInput) -> Result<String, String> {
    india_plugins::require_bhavcopy_provider()?;
    let (parsed_url, referer) = validate_watchlist_fetch_target(&input.url)?;

    let mut headers = HeaderMap::new();
    headers.insert(
        USER_AGENT,
        HeaderValue::from_static(
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/133.0.0.0 Safari/537.36",
        ),
    );
    headers.insert(
        ACCEPT,
        HeaderValue::from_static("text/csv,text/html,application/octet-stream,*/*"),
    );
    let referer_header = HeaderValue::from_str(&referer)
        .map_err(|error| format!("Invalid official watchlist referer header: {error}"))?;
    headers.insert(REFERER, referer_header);

    let client = Client::builder()
        .default_headers(headers)
        .cookie_store(true)
        .redirect(watchlist_redirect_policy())
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;

    let response = client
        .get(parsed_url)
        .send()
        .map_err(|error| error.to_string())?;

    read_watchlist_response_body(response, MAX_WATCHLIST_BODY_BYTES)
}

#[cfg(target_os = "macos")]
fn append_plugin_menu_items<'a, R: Runtime, M: Manager<R>>(
    mut builder: SubmenuBuilder<'a, R, M>,
    contributions: &[MenuContributionV1],
    parent: MenuParentV1,
    leading_separator: bool,
) -> SubmenuBuilder<'a, R, M> {
    let mut added = false;
    for item in contributions.iter().filter(|entry| entry.parent == parent) {
        if !added && leading_separator {
            builder = builder.separator();
        }
        builder = builder.text(item.id.as_str(), item.label.as_str());
        added = true;
    }
    builder
}

#[cfg(target_os = "macos")]
fn build_menu<R: Runtime>(app: &AppHandle<R>) -> tauri::Result<tauri::menu::Menu<R>> {
    let reserved_menu_ids = static_menu_id_set();
    let plugin_menus = plugin_host::global_registry().menu_contributions(&reserved_menu_ids);

    let file_menu = append_plugin_menu_items(
        SubmenuBuilder::new(app, "File")
            // One import screen, phase N4: Import Data is the only import
            // entry. The two older ids stay reserved and routed, but no menu
            // item of the app emits them any more.
            .text(MENU_IMPORT_DATA, "Import Data")
            .text(MENU_INTRADAY_SETTINGS, "Intraday Settings"),
        &plugin_menus,
        MenuParentV1::File,
        true,
    )
    .separator()
    .close_window()
    .build()?;
    let data_tools_menu = SubmenuBuilder::new(app, "Data Tools")
        .text(MENU_OPEN_QUOTE_EDITOR, "Quote Editor")
        .text(MENU_OPEN_MERGE_SYMBOLS, "Merge Symbols")
        .separator()
        .text(MENU_OPEN_BINARY_PARITY_AUDIT, "Binary EOD Parity Audit")
        .build()?;
    let database_menu = append_plugin_menu_items(
        SubmenuBuilder::new(app, "Database")
            .text(MENU_CREATE_DATABASE, "New Database")
            .text(MENU_OPEN_DATABASE, "Open Database")
            .text(MENU_OPEN_RECENT_DATABASES, "Recent Databases")
            .text(MENU_DATABASE_SETTINGS, "Database Settings")
            .text(MENU_SYMBOL_MANAGER, "Symbol Manager")
            .text(MENU_SAVE_ACTIVE_DATABASE, "Save Active Database")
            .text(MENU_CLOSE_DATABASE, "Close Database")
            .separator()
            .text(MENU_DELETE_DATABASE, "Delete Database")
            .separator()
            .item(&data_tools_menu),
        &plugin_menus,
        MenuParentV1::Database,
        true,
    )
    .build()?;
    let watchlist_menu = append_plugin_menu_items(
        SubmenuBuilder::new(app, "Watchlist")
            .text(MENU_OPEN_WATCHLIST_MANAGER, "Manage Watchlists"),
        &plugin_menus,
        MenuParentV1::Watchlist,
        true,
    )
    .build()?;

    let timeframe_daily_item = CheckMenuItemBuilder::with_id(MENU_SET_TIMEFRAME_D, "Daily")
        .checked(true)
        .build(app)?;
    let timeframe_weekly_item = CheckMenuItemBuilder::with_id(MENU_SET_TIMEFRAME_W, "Weekly")
        .checked(false)
        .build(app)?;
    let timeframe_monthly_item = CheckMenuItemBuilder::with_id(MENU_SET_TIMEFRAME_M, "Monthly")
        .checked(false)
        .build(app)?;
    let timeframe_quarterly_item = CheckMenuItemBuilder::with_id(MENU_SET_TIMEFRAME_Q, "Quarterly")
        .checked(false)
        .build(app)?;
    let timeframe_yearly_item = CheckMenuItemBuilder::with_id(MENU_SET_TIMEFRAME_Y, "Yearly")
        .checked(false)
        .build(app)?;

    let timeframe_menu = SubmenuBuilder::new(app, "Timeframe")
        .item(&timeframe_daily_item)
        .item(&timeframe_weekly_item)
        .item(&timeframe_monthly_item)
        .item(&timeframe_quarterly_item)
        .item(&timeframe_yearly_item)
        .build()?;

    let raw_mode_item = CheckMenuItemBuilder::with_id(MENU_SET_RAW_MODE, "Raw")
        .checked(true)
        .build(app)?;
    let adjusted_mode_item = CheckMenuItemBuilder::with_id(MENU_SET_ADJUSTED_MODE, "Adjusted")
        .checked(false)
        .build(app)?;

    let price_mode_menu = SubmenuBuilder::new(app, "Price Mode")
        .item(&raw_mode_item)
        .item(&adjusted_mode_item)
        .build()?;

    let chart_type_candles_item =
        CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_CANDLES, "Candles")
            .checked(true)
            .build(app)?;
    let chart_type_line_item = CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_LINE, "Line")
        .checked(false)
        .build(app)?;
    let chart_type_area_item = CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_AREA, "Area")
        .checked(false)
        .build(app)?;
    let chart_type_bar_item = CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_BAR, "Bar (OHLC)")
        .checked(false)
        .build(app)?;
    let chart_type_baseline_item =
        CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_BASELINE, "Baseline")
            .checked(false)
            .build(app)?;
    let chart_type_hlc_area_item =
        CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_HLC_AREA, "HLC Area")
            .checked(false)
            .build(app)?;
    let chart_type_heikin_ashi_item =
        CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_HEIKIN_ASHI, "Heikin Ashi")
            .checked(false)
            .build(app)?;
    let chart_type_renko_item = CheckMenuItemBuilder::with_id(MENU_SET_CHART_TYPE_RENKO, "Renko")
        .checked(false)
        .build(app)?;

    let chart_type_menu = SubmenuBuilder::new(app, "Chart Type")
        .item(&chart_type_candles_item)
        .item(&chart_type_line_item)
        .item(&chart_type_area_item)
        .item(&chart_type_bar_item)
        .item(&chart_type_baseline_item)
        .item(&chart_type_hlc_area_item)
        .item(&chart_type_heikin_ashi_item)
        .item(&chart_type_renko_item)
        .build()?;

    let dividend_adjustment_item =
        CheckMenuItemBuilder::with_id(MENU_TOGGLE_DIVIDEND_ADJUSTMENTS, "Dividend Adjustments")
            .checked(false)
            .build(app)?;
    let rights_adjustment_item =
        CheckMenuItemBuilder::with_id(MENU_TOGGLE_RIGHTS_ADJUSTMENTS, "Rights Adjustments")
            .checked(false)
            .build(app)?;

    let adjustments_menu = SubmenuBuilder::new(app, "Adjustments")
        .item(&dividend_adjustment_item)
        .item(&rights_adjustment_item)
        .build()?;

    let split_event_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_EVENT_SPLIT, "Splits")
        .checked(true)
        .build(app)?;
    let bonus_event_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_EVENT_BONUS, "Bonus")
        .checked(true)
        .build(app)?;
    let dividend_event_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_EVENT_DIVIDEND, "Dividend")
        .checked(true)
        .build(app)?;
    let rights_event_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_EVENT_RIGHTS, "Rights Issue")
        .checked(true)
        .build(app)?;
    let symbol_change_event_item =
        CheckMenuItemBuilder::with_id(MENU_TOGGLE_EVENT_SYMBOL_CHANGE, "Symbol Changes")
            .checked(true)
            .build(app)?;
    let name_change_event_item =
        CheckMenuItemBuilder::with_id(MENU_TOGGLE_EVENT_NAME_CHANGE, "Name Changes")
            .checked(true)
            .build(app)?;

    let event_menu = SubmenuBuilder::new(app, "Events")
        .item(&split_event_item)
        .item(&bonus_event_item)
        .item(&dividend_event_item)
        .item(&rights_event_item)
        .separator()
        .item(&symbol_change_event_item)
        .item(&name_change_event_item)
        .build()?;

    let magnet_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_MAGNET, "Magnet")
        .checked(false)
        .build(app)?;

    let draw_menu = SubmenuBuilder::new(app, "Draw")
        .text(MENU_DRAWING_CURSOR, "Cursor")
        .text(MENU_DRAWING_HLINE, "Horizontal Line")
        .text(MENU_DRAWING_VLINE, "Vertical Line")
        .text(MENU_DRAWING_TRENDLINE, "Trendline")
        .text(MENU_DRAWING_RAY, "Ray")
        .text(MENU_DRAWING_ARROW, "Arrow")
        .text(MENU_DRAWING_RECT, "Rectangle")
        .text(MENU_DRAWING_TEXT, "Text")
        .text(MENU_DRAWING_CHANNEL, "Parallel Channel")
        .text(MENU_DRAWING_FIB, "Fibonacci Retracement")
        .text(MENU_DRAWING_GANN, "Gann Fan")
        .separator()
        .item(&magnet_item)
        .separator()
        .text(MENU_DRAWING_PROPERTIES, "Properties")
        .text(MENU_TOGGLE_DRAWING_LOCK, "Lock / Unlock Drawing")
        .text(MENU_DELETE_SELECTED_DRAWING, "Delete Selected Drawing")
        .text(MENU_UNDO_DRAWING, "Undo Last Drawing")
        .text(MENU_CLEAR_DRAWINGS, "Clear Drawings")
        .build()?;

    let indicators_menu = SubmenuBuilder::new(app, "Indicators")
        .text(MENU_ADD_INDICATOR_SMA, "Simple Moving Average")
        .text(MENU_ADD_INDICATOR_EMA, "Exponential Moving Average")
        .text(MENU_ADD_INDICATOR_WMA, "Weighted Moving Average")
        .text(MENU_ADD_INDICATOR_WEMA, "Wilder Moving Average")
        .separator()
        .text(MENU_ADD_INDICATOR_BOLL, "Bollinger Bands")
        .text(MENU_ADD_INDICATOR_PSAR, "Parabolic SAR")
        .separator()
        .text(MENU_ADD_INDICATOR_RSI, "RSI")
        .text(MENU_ADD_INDICATOR_MACD, "MACD")
        .text(MENU_ADD_INDICATOR_STOCH, "Stochastic")
        .text(MENU_ADD_INDICATOR_ROC, "ROC")
        .text(MENU_ADD_INDICATOR_CCI, "CCI")
        .text(MENU_ADD_INDICATOR_WILLR, "Williams %R")
        .text(MENU_ADD_INDICATOR_ATR, "ATR")
        .text(MENU_ADD_INDICATOR_ADX, "ADX")
        .text(MENU_ADD_INDICATOR_MFI, "MFI")
        .text(MENU_ADD_INDICATOR_OBV, "OBV")
        .separator()
        .text(MENU_OPEN_CUSTOM_FORMULA, "Custom Formula...")
        .build()?;

    let chart_menu = append_plugin_menu_items(
        SubmenuBuilder::new(app, "Chart")
            .text(MENU_NEW_CHART, "New Chart")
            .text(MENU_OPEN_LAYOUTS, "Chart Layouts")
            .separator()
            .item(&timeframe_menu)
            .item(&chart_type_menu)
            .item(&price_mode_menu)
            .item(&adjustments_menu)
            .item(&event_menu)
            .text(MENU_OPEN_COMPARE, "Compare...")
            .text(MENU_OPEN_SCANNER, "Scanner")
            .text(MENU_OPEN_BACKTESTER, "Backtester")
            .text(MENU_OPEN_ALERT_MANAGER, "Alert Manager")
            .separator()
            .item(&indicators_menu)
            .text(MENU_CLEAR_INDICATORS, "Clear Indicators"),
        &plugin_menus,
        MenuParentV1::Chart,
        true,
    )
    .build()?;

    let layout_single_item = CheckMenuItemBuilder::with_id(MENU_SET_LAYOUT_SINGLE, "Single")
        .checked(true)
        .build(app)?;
    let layout_tile_item = CheckMenuItemBuilder::with_id(MENU_SET_LAYOUT_TILE, "Auto-Tile")
        .checked(false)
        .build(app)?;
    let layout_mode_menu = SubmenuBuilder::new(app, "Layout Mode")
        .item(&layout_single_item)
        .item(&layout_tile_item)
        .build()?;

    let sidebar_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_SIDEBAR, "Sidebar")
        .checked(true)
        .build(app)?;
    let ohlcv_bar_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_OHLCV, "OHLCV Bar")
        .checked(true)
        .build(app)?;
    let status_bar_item = CheckMenuItemBuilder::with_id(MENU_TOGGLE_STATUS_BAR, "Status Bar")
        .checked(true)
        .build(app)?;

    let view_menu = append_plugin_menu_items(
        SubmenuBuilder::new(app, "View")
            .item(&sidebar_item)
            .item(&ohlcv_bar_item)
            .item(&status_bar_item)
            .separator()
            .item(&layout_mode_menu),
        &plugin_menus,
        MenuParentV1::View,
        true,
    )
    .separator()
    .fullscreen()
    .build()?;

    let tools_contributions: Vec<&MenuContributionV1> = plugin_menus
        .iter()
        .filter(|entry| entry.parent == MenuParentV1::Tools)
        .collect();
    let tools_menu = if tools_contributions.is_empty() {
        None
    } else {
        let mut tools_builder = SubmenuBuilder::new(app, "Tools");
        for item in tools_contributions {
            tools_builder = tools_builder.text(item.id.as_str(), item.label.as_str());
        }
        Some(tools_builder.build()?)
    };

    let settings_menu = append_plugin_menu_items(
        SubmenuBuilder::new(app, "Settings")
            .text(MENU_OPEN_SETTINGS, "Application Settings...")
            .separator()
            .text(MENU_OPEN_SETTINGS_GENERAL, "General Preferences...")
            .text(MENU_OPEN_SETTINGS_PROFILE, "Application Profile Folder...")
            .text(
                MENU_OPEN_SETTINGS_DATABASE_DEFAULTS,
                "Active Database Defaults...",
            )
            .text(MENU_OPEN_SETTINGS_CHART_COLORS, "Chart Colors...")
            .text(MENU_OPEN_SETTINGS_PLUGINS, "Plugins...")
            .text(MENU_OPEN_SETTINGS_BROKERS, "Brokers..."),
        &plugin_menus,
        MenuParentV1::Settings,
        true,
    )
    .build()?;
    let help_menu = SubmenuBuilder::new(app, "Help")
        .text(MENU_OPEN_FAQ, "FAQ")
        .text(MENU_OPEN_KEYBOARD_SHORTCUTS, "Keyboard Shortcuts")
        .separator()
        .text(MENU_ABOUT, "About TickAnvil")
        .build()?;

    let mut menu_builder = MenuBuilder::new(app)
        .item(&file_menu)
        .item(&database_menu)
        .item(&watchlist_menu)
        .item(&chart_menu)
        .item(&draw_menu)
        .item(&view_menu);
    if let Some(tools_menu) = tools_menu.as_ref() {
        menu_builder = menu_builder.item(tools_menu);
    }
    menu_builder.item(&settings_menu).item(&help_menu).build()
}

fn emit_menu_command<R: Runtime>(app: &AppHandle<R>, command: &str, payload: Option<Value>) {
    let _ = app.emit(
        "menu:command",
        MenuCommandEnvelope {
            command: command.to_string(),
            payload,
        },
    );
}

fn indicator_payload(name: &'static str) -> Option<Value> {
    Some(Value::String(name.to_string()))
}

fn timeframe_payload(value: &'static str) -> Option<Value> {
    Some(Value::String(value.to_string()))
}

fn chart_type_payload(value: &'static str) -> Option<Value> {
    Some(Value::String(value.to_string()))
}

fn layout_mode_payload(value: &'static str) -> Option<Value> {
    Some(Value::String(value.to_string()))
}

fn drawing_tool_payload(tool: &'static str) -> Option<Value> {
    Some(Value::String(tool.to_string()))
}

fn chart_event_payload(event_type: &'static str) -> Option<Value> {
    Some(Value::String(event_type.to_string()))
}

fn settings_section_payload(section: &'static str) -> Option<Value> {
    Some(Value::String(section.to_string()))
}

macro_rules! app_invoke_handler {
    ($($command:path),+ $(,)?) => {
        india_plugins::with_legacy_plugin_commands(tauri::generate_handler![$($command),+])
    };
}

fn main() {
    // Maintenance paths are resolved before Tauri startup.
    let args: Vec<_> = std::env::args_os().collect();
    #[cfg(all(windows, feature = "wp02-acceptance"))]
    wp02_acceptance::launch(&args[1..]);
    #[cfg(not(all(windows, feature = "wp02-acceptance")))]
    if args.get(1).is_some_and(|flag| flag == "--wp02-acceptance") {
        eprintln!("WP-02 acceptance requires the acceptance-only build.");
        std::process::exit(1);
    }

    let result = tauri::Builder::default()
        .manage(ActiveDatabaseConnectionState::new())
        // NS-03: the native scan registry and its database-use permit. Native scanning
        // stays opt-in; registering the state does not activate any UI path.
        .manage(native_scanner::ipc::NativeScanState::default())
        .manage(backtester::job::BacktestState::default())
        .manage(native_scanner::numeric_history::NumericHistoryState::default())
        .manage(QuoteExportCancelState::default())
        .setup(|app| {
            let handle = app.handle().clone();
            plugin_host::global_registry().on_degradation(move |id| {
                let _ = plugin_host::emit_plugin_event(
                    &handle,
                    "core",
                    "provider-degraded",
                    Value::String(id.into()),
                );
            });
            india_plugins::register_builtin_plugins();
            let runtime_context = resolve_runtime_context(app.handle())?;
            ensure_registry_initialized(app.handle())?;
            #[cfg(target_os = "macos")]
            {
                let menu = build_menu(app.handle())?;
                app.set_menu(menu)?;
            }
            log_runtime_event(
                app.handle(),
                "INFO",
                "startup",
                Some(&format!(
                    "mode={} profile={} dataDir={} logFile={}",
                    runtime_context.data_mode,
                    runtime_context.build_profile,
                    runtime_context.data_dir.display(),
                    runtime_context.log_file.display(),
                )),
            );
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }

            if let WindowEvent::CloseRequested { api, .. } = event {
                if !APP_CLOSE_CONFIRMED.load(std::sync::atomic::Ordering::SeqCst)
                    && price_save_in_progress()
                {
                    api.prevent_close();
                    log_runtime_event(
                        window.app_handle(),
                        "INFO",
                        "shutdown",
                        Some("close deferred: a price save or checkpoint is running"),
                    );
                    emit_menu_command(window.app_handle(), "menu:closeBlockedBySave", None);
                    return;
                }
                // Finalize native scan jobs before the process exits so no run can emit a
                // late event and the database-use permit is released deterministically.
                let native_state = window
                    .app_handle()
                    .state::<native_scanner::ipc::NativeScanState>();
                let cancelled = native_scanner::ipc::finalize_all_runs(&native_state);
                native_scanner::numeric_history::shutdown(
                    &window
                        .app_handle()
                        .state::<native_scanner::numeric_history::NumericHistoryState>(),
                );
                if cancelled > 0 {
                    log_runtime_event(
                        window.app_handle(),
                        "INFO",
                        "shutdown",
                        Some(&format!("cancelled {cancelled} native scan run(s)")),
                    );
                }
                plugin_host::shutdown_registered_plugins();
                brokers::shutdown();
                log_runtime_event(
                    window.app_handle(),
                    "INFO",
                    "shutdown",
                    Some("main window close requested; exiting app process"),
                );
                window.app_handle().exit(0);
            }
        })
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_IMPORT_DATA => emit_menu_command(app, "menu:importData", None),
            MENU_IMPORT_CSV => emit_menu_command(app, "menu:importCsv", None),
            MENU_IMPORT_INTRADAY_CSV => emit_menu_command(app, "menu:importIntradayCsv", None),
            MENU_INTRADAY_SETTINGS => emit_menu_command(app, "menu:openIntradaySettings", None),
            MENU_CREATE_DATABASE => emit_menu_command(app, "menu:createDatabaseInteractive", None),
            MENU_DATABASE_SETTINGS => emit_menu_command(app, "menu:openDatabaseSettings", None),
            MENU_SYMBOL_MANAGER => emit_menu_command(app, "menu:openSymbolManager", None),
            MENU_OPEN_DATABASE => emit_menu_command(app, "menu:openDatabaseInteractive", None),
            MENU_OPEN_RECENT_DATABASES => emit_menu_command(app, "menu:openRecentDatabases", None),
            MENU_CLOSE_DATABASE => emit_menu_command(app, "menu:closeDatabase", None),
            MENU_DELETE_DATABASE => emit_menu_command(app, "menu:openDeleteDatabase", None),
            MENU_SAVE_ACTIVE_DATABASE => emit_menu_command(app, "menu:saveDatabase", None),
            MENU_OPEN_QUOTE_EDITOR => emit_menu_command(app, "menu:openQuoteEditor", None),
            MENU_OPEN_MERGE_SYMBOLS => emit_menu_command(app, "menu:openMergeSymbols", None),
            MENU_OPEN_BINARY_PARITY_AUDIT => {
                emit_menu_command(app, "menu:openBinaryParityAudit", None)
            }
            MENU_OPEN_WATCHLIST_MANAGER => {
                emit_menu_command(app, "menu:openWatchlistManager", None)
            }
            MENU_OPEN_SETTINGS => emit_menu_command(app, "menu:openSettings", None),
            MENU_OPEN_SETTINGS_GENERAL => emit_menu_command(
                app,
                "menu:openSettings",
                settings_section_payload("general"),
            ),
            MENU_OPEN_SETTINGS_PROFILE => emit_menu_command(
                app,
                "menu:openSettings",
                settings_section_payload("profile"),
            ),
            MENU_OPEN_SETTINGS_DATABASE_DEFAULTS => emit_menu_command(
                app,
                "menu:openSettings",
                settings_section_payload("database-defaults"),
            ),
            MENU_OPEN_SETTINGS_CHART_COLORS => emit_menu_command(
                app,
                "menu:openSettings",
                settings_section_payload("chart-colors"),
            ),
            MENU_OPEN_SETTINGS_PLUGINS => emit_menu_command(
                app,
                "menu:openSettings",
                settings_section_payload("plugins"),
            ),
            MENU_OPEN_SETTINGS_BROKERS => emit_menu_command(
                app,
                "menu:openSettings",
                settings_section_payload("brokers"),
            ),
            MENU_NEW_CHART => emit_menu_command(app, "menu:newChart", None),
            MENU_OPEN_LAYOUTS => emit_menu_command(app, "menu:openLayoutManager", None),
            MENU_SET_TIMEFRAME_D => {
                emit_menu_command(app, "menu:setTimeframe", timeframe_payload("D"))
            }
            MENU_SET_TIMEFRAME_W => {
                emit_menu_command(app, "menu:setTimeframe", timeframe_payload("W"))
            }
            MENU_SET_TIMEFRAME_M => {
                emit_menu_command(app, "menu:setTimeframe", timeframe_payload("M"))
            }
            MENU_SET_TIMEFRAME_Q => {
                emit_menu_command(app, "menu:setTimeframe", timeframe_payload("Q"))
            }
            MENU_SET_TIMEFRAME_Y => {
                emit_menu_command(app, "menu:setTimeframe", timeframe_payload("Y"))
            }
            MENU_SET_CHART_TYPE_CANDLES => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("candles"))
            }
            MENU_SET_CHART_TYPE_LINE => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("line"))
            }
            MENU_SET_CHART_TYPE_AREA => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("area"))
            }
            MENU_SET_CHART_TYPE_BAR => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("bar"))
            }
            MENU_SET_CHART_TYPE_BASELINE => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("baseline"))
            }
            MENU_SET_CHART_TYPE_HLC_AREA => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("hlcArea"))
            }
            MENU_SET_CHART_TYPE_HEIKIN_ASHI => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("heikinAshi"))
            }
            MENU_SET_CHART_TYPE_RENKO => {
                emit_menu_command(app, "menu:setChartType", chart_type_payload("renko"))
            }
            MENU_SET_RAW_MODE => emit_menu_command(
                app,
                "menu:setAdjustedMode",
                Some(Value::String("raw".to_string())),
            ),
            MENU_SET_ADJUSTED_MODE => emit_menu_command(
                app,
                "menu:setAdjustedMode",
                Some(Value::String("adjusted".to_string())),
            ),
            MENU_TOGGLE_DIVIDEND_ADJUSTMENTS => {
                emit_menu_command(app, "menu:toggleDividendAdjustments", None)
            }
            MENU_TOGGLE_RIGHTS_ADJUSTMENTS => {
                emit_menu_command(app, "menu:toggleRightsAdjustments", None)
            }
            MENU_TOGGLE_EVENT_SPLIT => emit_menu_command(
                app,
                "menu:toggleChartEventVisibility",
                chart_event_payload("SPLIT"),
            ),
            MENU_TOGGLE_EVENT_BONUS => emit_menu_command(
                app,
                "menu:toggleChartEventVisibility",
                chart_event_payload("BONUS"),
            ),
            MENU_TOGGLE_EVENT_DIVIDEND => emit_menu_command(
                app,
                "menu:toggleChartEventVisibility",
                chart_event_payload("DIVIDEND"),
            ),
            MENU_TOGGLE_EVENT_RIGHTS => emit_menu_command(
                app,
                "menu:toggleChartEventVisibility",
                chart_event_payload("RIGHTS"),
            ),
            MENU_TOGGLE_EVENT_SYMBOL_CHANGE => emit_menu_command(
                app,
                "menu:toggleChartEventVisibility",
                chart_event_payload("SYMBOL_CHANGE"),
            ),
            MENU_TOGGLE_EVENT_NAME_CHANGE => emit_menu_command(
                app,
                "menu:toggleChartEventVisibility",
                chart_event_payload("NAME_CHANGE"),
            ),
            MENU_OPEN_COMPARE => emit_menu_command(app, "menu:openCompareDialog", None),
            MENU_OPEN_SCANNER => emit_menu_command(app, "menu:openScannerWindow", None),
            MENU_OPEN_BACKTESTER => emit_menu_command(app, "menu:openBacktesterWindow", None),
            MENU_OPEN_ALERT_MANAGER => emit_menu_command(app, "menu:openAlertManager", None),
            MENU_DRAWING_CURSOR => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("cursor"))
            }
            MENU_DRAWING_HLINE => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("hline"))
            }
            MENU_DRAWING_VLINE => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("vline"))
            }
            MENU_DRAWING_TRENDLINE => emit_menu_command(
                app,
                "menu:setDrawingTool",
                drawing_tool_payload("trendline"),
            ),
            MENU_DRAWING_RAY => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("ray"))
            }
            MENU_DRAWING_ARROW => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("arrow"))
            }
            MENU_DRAWING_RECT => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("rect"))
            }
            MENU_DRAWING_TEXT => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("text"))
            }
            MENU_DRAWING_CHANNEL => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("channel"))
            }
            MENU_DRAWING_FIB => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("fib"))
            }
            MENU_DRAWING_GANN => {
                emit_menu_command(app, "menu:setDrawingTool", drawing_tool_payload("gann"))
            }
            MENU_TOGGLE_MAGNET => emit_menu_command(app, "menu:toggleMagnet", None),
            MENU_DRAWING_PROPERTIES => emit_menu_command(app, "menu:openDrawingProperties", None),
            MENU_TOGGLE_DRAWING_LOCK => emit_menu_command(app, "menu:toggleDrawingLock", None),
            MENU_DELETE_SELECTED_DRAWING => {
                emit_menu_command(app, "menu:deleteSelectedDrawing", None)
            }
            MENU_UNDO_DRAWING => emit_menu_command(app, "menu:undoDrawing", None),
            MENU_CLEAR_DRAWINGS => emit_menu_command(app, "menu:clearDrawings", None),
            MENU_ADD_INDICATOR_SMA => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("SMA"))
            }
            MENU_ADD_INDICATOR_EMA => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("EMA"))
            }
            MENU_ADD_INDICATOR_WMA => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("WMA"))
            }
            MENU_ADD_INDICATOR_WEMA => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("WEMA"))
            }
            MENU_ADD_INDICATOR_BOLL => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("BOLL"))
            }
            MENU_ADD_INDICATOR_PSAR => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("PSAR"))
            }
            MENU_ADD_INDICATOR_RSI => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("RSI"))
            }
            MENU_ADD_INDICATOR_MACD => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("MACD"))
            }
            MENU_ADD_INDICATOR_STOCH => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("STOCH"))
            }
            MENU_ADD_INDICATOR_ROC => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("ROC"))
            }
            MENU_ADD_INDICATOR_CCI => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("CCI"))
            }
            MENU_ADD_INDICATOR_WILLR => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("WILLR"))
            }
            MENU_ADD_INDICATOR_ATR => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("ATR"))
            }
            MENU_ADD_INDICATOR_ADX => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("ADX"))
            }
            MENU_ADD_INDICATOR_MFI => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("MFI"))
            }
            MENU_ADD_INDICATOR_OBV => {
                emit_menu_command(app, "menu:addIndicator", indicator_payload("OBV"))
            }
            MENU_OPEN_CUSTOM_FORMULA => {
                emit_menu_command(app, "menu:openCustomFormulaDialog", None)
            }
            MENU_CLEAR_INDICATORS => emit_menu_command(app, "menu:clearIndicators", None),
            MENU_TOGGLE_SIDEBAR => emit_menu_command(app, "menu:toggleSidebar", None),
            MENU_TOGGLE_OHLCV => emit_menu_command(app, "menu:toggleOhlcvBar", None),
            MENU_TOGGLE_STATUS_BAR => emit_menu_command(app, "menu:toggleStatusBar", None),
            MENU_SET_LAYOUT_SINGLE => {
                emit_menu_command(app, "menu:setLayoutMode", layout_mode_payload("single"))
            }
            MENU_SET_LAYOUT_TILE => {
                emit_menu_command(app, "menu:setLayoutMode", layout_mode_payload("tile"))
            }
            MENU_OPEN_FAQ => emit_menu_command(app, "menu:openFaq", None),
            MENU_OPEN_KEYBOARD_SHORTCUTS => {
                emit_menu_command(app, "menu:openKeyboardShortcuts", None)
            }
            MENU_ABOUT => emit_menu_command(app, "menu:about", None),
            other_id => {
                if let Some(command_event) =
                    resolve_plugin_menu_command_event(plugin_host::global_registry(), other_id)
                {
                    emit_menu_command(app, &command_event, None);
                }
            }
        })
        .invoke_handler(app_invoke_handler![
            get_price_storage_mode,
            get_app_info,
            plugin_host::get_runtime_capabilities,
            plugin_host::plugin_command,
            sync_menu_state,
            sync_plugin_menus,
            get_app_profile_settings,
            save_app_profile_settings,
            pick_app_profile_directory,
            pick_plugin_data_file,
            pick_plugin_output_directory,
            read_plugin_text_file,
            list_external_plugins,
            read_external_plugin_module,
            install_external_plugin_package,
            uninstall_external_plugin,
            open_external,
            confirm_app_close,
            window_minimize,
            window_toggle_maximize,
            window_is_maximized,
            window_close,
            window_start_dragging,
            window_toggle_fullscreen,
            get_binary_eod_status,
            get_adjusted_eod_status,
            sync_adjusted_eod_store,
            rebuild_adjusted_eod_store,
            retry_adjusted_eod_refresh,
            get_adjusted_eod_coverage,
            validate_binary_parity,
            migrate_to_binary_eod,
            get_app_snapshot,
            get_db_stats,
            create_database_interactive,
            open_database_interactive,
            activate_database_path,
            close_database,
            remove_recent_database,
            delete_database,
            search_symbols,
            list_symbols,
            list_recently_traded_symbols,
            list_built_daily_symbols,
            list_exchanges,
            get_eod_data,
            get_eod_data_binary,
            get_eod_data_raw,
            get_intraday_history_raw,
            get_live_chart_bars_raw,
            get_live_day_bar,
            get_intraday_coverage,
            preview_intraday_csv,
            import_intraday_csv,
            cancel_intraday_csv_import,
            run_intraday_scan,
            cancel_intraday_scan,
            start_live_scan,
            stop_live_scan,
            inspect_import_files,
            get_intraday_settings,
            save_intraday_settings,
            get_intraday_price_step,
            save_intraday_price_step,
            get_intraday_spike_filter,
            save_intraday_spike_filter,
            rebuild_intraday_bars,
            get_intraday_stored_data,
            delete_intraday_data,
            start_live_replay,
            stop_live_feed,
            get_live_feed,
            save_waiting_live_ticks,
            brokers::get_brokers,
            brokers::pick_broker_folder,
            brokers::approve_broker,
            brokers::remove_broker,
            brokers::start_broker_login,
            brokers::answer_broker_login,
            brokers::wait_for_broker_browser,
            brokers::end_broker_login,
            brokers::log_out_broker,
            brokers::forget_broker_login,
            brokers::disconnect_broker,
            get_data_source,
            set_data_source,
            connect_data_source,
            renew_live_symbols,
            load_past_prices,
            save_all_prices_today,
            set_saving_hours,
            set_database_time_zone,
            get_symbol_manager,
            load_broker_symbols,
            search_broker_symbols,
            add_broker_symbols,
            decide_broker_symbol,
            get_symbol_delete_preview,
            delete_database_symbol,
            get_live_symbol_prices,
            get_daily_market_snapshot,
            get_latest_closes,
            cancel_daily_market_snapshot,
            get_market_movers_summary,
            cancel_market_movers_summary,
            clear_market_movers_cache,
            export_dnn_research_dataset,
            list_quote_editor_symbols,
            list_quotes,
            list_quotes_range,
            list_intraday_quotes_range,
            list_quotes_by_date,
            upsert_quote,
            batch_mutate_quotes,
            batch_mutate_intraday_quotes,
            export_quotes,
            cancel_quote_export,
            pick_quote_export_target,
            scan_quote_anomalies,
            delete_quote,
            delete_quote_range,
            delete_quote_date,
            merge_symbols,
            apply_corporate_action,
            get_watchlists,
            create_watchlist,
            rename_watchlist,
            delete_watchlist,
            add_to_watchlist,
            remove_from_watchlist,
            apply_official_watchlist_update,
            replace_source_linked_watchlist,
            fetch_official_watchlist_source,
            pick_csv_files,
            save_text_export,
            save_chart_image,
            preview_csv,
            import_csv,
            get_latest_manual_import_recovery,
            list_manual_import_recovery_history,
            undo_manual_import_recovery,
            get_saved_layouts,
            save_layout,
            load_layout,
            delete_layout,
            get_setting,
            set_setting,
            native_scanner::ipc::start_native_eod_scan,
            native_scanner::ipc::cancel_native_eod_scan,
            native_scanner::ipc::native_scanner_capabilities,
            backtester::ipc::start_backtest,
            backtester::ipc::cancel_backtest,
            backtester::ipc::backtest_capabilities,
            backtester::ipc::page_backtest_symbols,
            backtester::ipc::page_backtest_trades,
            backtester::ipc::save_backtest_run,
            backtester::ipc::list_saved_backtest_runs,
            backtester::ipc::open_saved_backtest_run,
            backtester::ipc::rename_saved_backtest_run,
            backtester::ipc::delete_saved_backtest_run,
            backtester::ipc::page_saved_backtest_symbols,
            backtester::ipc::page_saved_backtest_trades,
            backtester::ipc::get_backtest_analytics,
            backtester::ipc::get_saved_backtest_analytics,
            backtester::ipc::export_backtest_trades_csv,
            backtester::ipc::export_backtest_tearsheet_html,
            backtester::ipc::compare_saved_backtest_runs,
            native_scanner::numeric_history::native_numeric_history_capability_v2,
            native_scanner::numeric_history::start_native_numeric_history_v2,
            native_scanner::numeric_history::page_native_numeric_history_v2,
            native_scanner::numeric_history::close_native_numeric_history_v2,
            database::pattern_scan_cache::pattern_scan_cache_lookup,
            database::pattern_scan_cache::pattern_scan_cache_store,
            database::pattern_scan_cache::pattern_scan_cache_clear,
        ])
        .run(tauri::generate_context!());

    if let Err(error) = result {
        let message = format_startup_error(&error.to_string());
        let _ = rfd::MessageDialog::new()
            .set_title("TickAnvil startup error")
            .set_description(&message)
            .set_level(rfd::MessageLevel::Error)
            .show();
        eprintln!("{message}");
        std::process::exit(1);
    }
}
