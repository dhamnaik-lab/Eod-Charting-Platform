//! The desktop commands of the page Settings > Brokers (Broker section,
//! steps 3 and 4).
//!
//! What they do is in `crates/eod-broker-host`, which is tested by itself.
//! Here is only the way to it: the folder, the folder picker, the browser and
//! the threads. Connect is in `database/live_feed_broker.rs`, beside the live
//! feed it starts. Nothing here is called when the app starts, and no text of
//! a login is written to the runtime log.

use std::path::PathBuf;
use std::sync::OnceLock;

use eod_broker_host::{
    BrokerDesk, BrokerLogOut, BrokerLoginAnswer, BrokerOverview, BrokerReview, BrokerWatchlist,
    DeskTimes,
};
use eod_plugin_sdk::broker::BrokerValuesV1;
use serde::Deserialize;
use tauri::{AppHandle, Manager};

use crate::app_profile::TEST_PROFILE_DIR_ENV_VAR;
use crate::ui_thread::run_off_main_thread;

type AppResult<T> = Result<T, String>;

/// Made by the first command of the page.
static DESK: OnceLock<BrokerDesk> = OnceLock::new();

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrokerIdInput {
    id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ApproveBrokerInput {
    fingerprint: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetBrokersOnInput {
    on: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetBrokerEnabledInput {
    id: String,
    enabled: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct UseBrokerForLivePricesInput {
    id: String,
    used: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct SetBrokerWatchlistInput {
    id: String,
    /// Missing for none.
    watchlist: Option<BrokerWatchlist>,
}

/// It holds a login, so it cannot be printed.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnswerBrokerLoginInput {
    login: u64,
    values: BrokerValuesV1,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct BrokerLoginInput {
    login: u64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EndBrokerLoginInput {
    /// Missing for the one that runs, whichever it is.
    login: Option<u64>,
}

/// The local data folder of this Windows user. A test profile has its own
/// brokers, so that a test never touches the real ones.
fn broker_folder(app: &AppHandle) -> AppResult<PathBuf> {
    let test_profile = std::env::var(TEST_PROFILE_DIR_ENV_VAR).unwrap_or_default();
    if !test_profile.trim().is_empty() {
        return Ok(PathBuf::from(test_profile.trim()).join("brokers"));
    }
    app.path()
        .app_local_data_dir()
        .map(|folder| folder.join("brokers"))
        .map_err(|error| format!("The folder for brokers was not found: {error}"))
}

pub(crate) fn desk(app: &AppHandle) -> AppResult<&'static BrokerDesk> {
    if let Some(desk) = DESK.get() {
        return Ok(desk);
    }
    let folder = broker_folder(app)?;
    Ok(DESK.get_or_init(|| BrokerDesk::new(folder, DeskTimes::default(), open_login_page)))
}

async fn at_the_desk<T: Send + 'static>(
    app: AppHandle,
    job: impl FnOnce(&BrokerDesk) -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
    run_off_main_thread(move || job(desk(&app)?)).await
}

/// Ends a login and a connection that still run when the app is closed. The
/// live feed then saves its last ticks; what it cannot save in time stays in
/// the live tick log.
pub fn shutdown() {
    if let Some(desk) = DESK.get() {
        desk.end_login(None);
        desk.disconnect();
    }
}

#[tauri::command]
pub async fn get_brokers(app: AppHandle) -> AppResult<BrokerOverview> {
    at_the_desk(app, BrokerDesk::overview).await
}

/// Lets the user pick a plugin folder and reads it. Nothing in it runs.
#[tauri::command]
pub async fn pick_broker_folder(app: AppHandle) -> AppResult<Option<BrokerReview>> {
    let window = app.clone();
    at_the_desk(app, move |desk| {
        let (sender, pickers) = std::sync::mpsc::channel();
        // A picker is made on the main thread, and waited for on this one.
        let main = window.clone();
        window
            .run_on_main_thread(move || {
                let mut picker =
                    rfd::AsyncFileDialog::new().set_title("Select the Folder of a Broker Plugin");
                if let Some(window) = main.get_webview_window("main") {
                    picker = picker.set_parent(&window);
                }
                let _ = sender.send(picker.pick_folder());
            })
            .map_err(|error| error.to_string())?;
        let picker = pickers
            .recv()
            .map_err(|_| "The folder picker could not be opened.".to_string())?;
        match tauri::async_runtime::block_on(picker) {
            Some(folder) => desk.review(folder.path()).map(Some),
            None => Ok(None),
        }
    })
    .await
}

#[tauri::command]
pub async fn approve_broker(app: AppHandle, input: ApproveBrokerInput) -> AppResult<()> {
    at_the_desk(app, move |desk| desk.approve(&input.fingerprint)).await
}

#[tauri::command]
pub async fn set_brokers_on(app: AppHandle, input: SetBrokersOnInput) -> AppResult<()> {
    at_the_desk(app, move |desk| desk.set_on(input.on)).await
}

#[tauri::command]
pub async fn set_broker_enabled(app: AppHandle, input: SetBrokerEnabledInput) -> AppResult<()> {
    at_the_desk(app, move |desk| desk.set_enabled(&input.id, input.enabled)).await
}

#[tauri::command]
pub async fn use_broker_for_live_prices(
    app: AppHandle,
    input: UseBrokerForLivePricesInput,
) -> AppResult<()> {
    at_the_desk(app, move |desk| {
        desk.use_for_live_prices(&input.id, input.used)
    })
    .await
}

#[tauri::command]
pub async fn set_broker_watchlist(app: AppHandle, input: SetBrokerWatchlistInput) -> AppResult<()> {
    at_the_desk(app, move |desk| {
        desk.set_watchlist(&input.id, input.watchlist)
    })
    .await
}

/// Ends the connection for live prices. It answers when the broker's program
/// has ended; the live feed's status says when its last ticks are saved.
#[tauri::command]
pub async fn disconnect_broker(app: AppHandle) -> AppResult<()> {
    at_the_desk(app, |desk| {
        desk.disconnect();
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn remove_broker(app: AppHandle, input: BrokerIdInput) -> AppResult<()> {
    at_the_desk(app, move |desk| desk.remove(&input.id)).await
}

#[tauri::command]
pub async fn start_broker_login(
    app: AppHandle,
    input: BrokerIdInput,
) -> AppResult<BrokerLoginAnswer> {
    at_the_desk(app, move |desk| desk.start_login(&input.id)).await
}

#[tauri::command]
pub async fn answer_broker_login(
    app: AppHandle,
    input: AnswerBrokerLoginInput,
) -> AppResult<BrokerLoginAnswer> {
    at_the_desk(app, move |desk| {
        desk.answer_login(input.login, input.values)
    })
    .await
}

/// Answers when the user is back from the browser, or the login is over.
#[tauri::command]
pub async fn wait_for_broker_browser(
    app: AppHandle,
    input: BrokerLoginInput,
) -> AppResult<BrokerLoginAnswer> {
    at_the_desk(app, move |desk| desk.wait_for_browser(input.login)).await
}

#[tauri::command]
pub async fn end_broker_login(app: AppHandle, input: EndBrokerLoginInput) -> AppResult<()> {
    at_the_desk(app, move |desk| {
        desk.end_login(input.login);
        Ok(())
    })
    .await
}

#[tauri::command]
pub async fn log_out_broker(app: AppHandle, input: BrokerIdInput) -> AppResult<BrokerLogOut> {
    at_the_desk(app, move |desk| desk.log_out(&input.id)).await
}

#[tauri::command]
pub async fn forget_broker_login(app: AppHandle, input: BrokerIdInput) -> AppResult<()> {
    at_the_desk(app, move |desk| desk.forget_login(&input.id)).await
}

/// Opens a login page that the desk has checked.
///
/// The `open` library would start `cmd` with the address on its command line,
/// and repeat it in an error. An address can hold a part of a login.
#[cfg(windows)]
fn open_login_page(address: &str) -> bool {
    use windows::core::{w, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{
        CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE,
    };
    use windows::Win32::UI::Shell::ShellExecuteW;
    use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

    let address = HSTRING::from(address);
    // A thread of its own, because this kind of COM belongs to a thread.
    let opened = std::thread::spawn(move || {
        // SAFETY: COM is closed again on the same thread if it was opened, and
        // every text outlives the call.
        unsafe {
            let com = CoInitializeEx(None, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
            let result = ShellExecuteW(
                None,
                w!("open"),
                &address,
                PCWSTR::null(),
                PCWSTR::null(),
                SW_SHOWNORMAL,
            );
            if com.is_ok() {
                CoUninitialize();
            }
            // As Windows says: more than 32 is a success.
            result.0 as usize > 32
        }
    });
    opened.join().unwrap_or(false)
}

#[cfg(not(windows))]
fn open_login_page(address: &str) -> bool {
    open::that(address).is_ok()
}
