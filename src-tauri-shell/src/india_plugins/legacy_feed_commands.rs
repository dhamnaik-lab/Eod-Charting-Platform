//! Desktop compatibility aliases for the enabled India feed plugin.

use crate::bhavcopy::bse_price_history;
use crate::{bhavcopy, nifty_history};
use tauri::{ipc::Invoke, Wry};

macro_rules! legacy_feed_commands {
    ($($owner:ident :: $command:ident),+ $(,)?) => {
        pub(super) fn owns(command: &str) -> bool {
            matches!(command, $(stringify!($command))|+)
        }

        pub(super) fn invoke(request: Invoke<Wry>) -> bool {
            let handler: fn(Invoke<Wry>) -> bool = tauri::generate_handler![$($owner::$command),+];
            handler(request)
        }
    };
}

legacy_feed_commands![
    nifty_history::preview_nifty_history,
    nifty_history::apply_nifty_history,
    bhavcopy::download_bhavcopy,
    bhavcopy::download_bhavcopy_batch,
    bhavcopy::run_tracked_bhavcopy_batch,
    bhavcopy::cancel_bhavcopy_batch,
    bse_price_history::download_bse_price_history,
    bse_price_history::cancel_bse_price_history_download,
    bhavcopy::get_bhavcopy_settings,
    bhavcopy::save_bhavcopy_settings,
    bhavcopy::get_bhavcopy_default_templates,
    bhavcopy::list_market_holidays,
    bhavcopy::add_market_holiday,
    bhavcopy::delete_market_holiday,
    bhavcopy::list_special_trading_sessions,
    bhavcopy::add_special_trading_session,
    bhavcopy::delete_special_trading_session,
    bhavcopy::list_official_exchange_holiday_snapshots,
    bhavcopy::preview_official_exchange_holidays,
    bhavcopy::apply_official_exchange_holidays,
    bhavcopy::list_official_exchange_holidays,
    bhavcopy::get_holiday_calendar_view,
    bhavcopy::preview_official_holiday_csv,
    bhavcopy::apply_official_holiday_csv,
    bhavcopy::list_holiday_source_registry,
    bhavcopy::upsert_holiday_source_url,
];
