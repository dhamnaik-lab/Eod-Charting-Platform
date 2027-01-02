//! Commands of the windows for the official holidays. The calendars, their sources and the
//! sync are in the plugin crate.
use tauri::AppHandle;

use crate::bhavcopy::types::AppResult;
use crate::database::database_use::DatabasePath;
use crate::database::{open_connection_for_folder, open_read_only_connection_for_folder};

pub use eod_plugin_india_bhavcopy::holiday_parsers::{
    HolidayCalendarView, HolidaySourceRow, OfficialHolidayAcceptedSnapshot,
    OfficialHolidayCsvGroup, OfficialHolidayCsvImportResult, OfficialHolidayCsvPreview,
    OfficialHolidayEntry, OfficialHolidayExchangePreview, OfficialHolidayRow,
    OfficialHolidaySyncPreview, OfficialHolidaySyncResult,
};
use eod_plugin_india_bhavcopy::holiday_store::{self, CheckedHolidayCsv};

fn active_folder(app: &AppHandle) -> AppResult<DatabasePath> {
    crate::database::resolve_active_database_folder(app)?
        .ok_or_else(|| "Open a database before syncing holidays.".to_string())
}

#[tauri::command]
pub async fn list_official_exchange_holiday_snapshots(
    app: AppHandle,
    year: i32,
) -> AppResult<Vec<OfficialHolidayAcceptedSnapshot>> {
    crate::ui_thread::run_off_main_thread(move || {
        list_official_exchange_holiday_snapshots_blocking(app, year)
    })
    .await
}

pub(crate) fn list_official_exchange_holiday_snapshots_blocking(
    app: AppHandle,
    year: i32,
) -> AppResult<Vec<OfficialHolidayAcceptedSnapshot>> {
    let folder = active_folder(&app)?;
    let db = open_read_only_connection_for_folder(&folder)?;
    holiday_store::list_official_snapshots(&db, year)
}

#[tauri::command]
pub async fn list_official_exchange_holidays(
    app: AppHandle,
    year: i32,
) -> AppResult<Vec<OfficialHolidayEntry>> {
    crate::ui_thread::run_off_main_thread(move || {
        list_official_exchange_holidays_blocking(app, year)
    })
    .await
}

pub(crate) fn list_official_exchange_holidays_blocking(
    app: AppHandle,
    year: i32,
) -> AppResult<Vec<OfficialHolidayEntry>> {
    let folder = active_folder(&app)?;
    let db = open_read_only_connection_for_folder(&folder)?;
    holiday_store::list_official_holidays(&db, year)
}

#[tauri::command]
pub async fn list_holiday_source_registry(
    app: AppHandle,
    year: Option<i32>,
) -> AppResult<Vec<HolidaySourceRow>> {
    crate::ui_thread::run_off_main_thread(move || list_holiday_source_registry_blocking(app, year))
        .await
}

pub(crate) fn list_holiday_source_registry_blocking(
    app: AppHandle,
    year: Option<i32>,
) -> AppResult<Vec<HolidaySourceRow>> {
    let folder = active_folder(&app)?;
    let db = open_read_only_connection_for_folder(&folder)?;
    holiday_store::list_holiday_sources(&db, year)
}

#[tauri::command]
pub async fn upsert_holiday_source_url(
    app: AppHandle,
    exchange: String,
    year: i32,
    url: String,
    required_fragments: Option<Vec<String>>,
    operator_note: Option<String>,
) -> AppResult<HolidaySourceRow> {
    crate::ui_thread::run_off_main_thread_write(move || {
        upsert_holiday_source_url_blocking(
            app,
            exchange,
            year,
            url,
            required_fragments,
            operator_note,
        )
    })
    .await
}

pub(crate) fn upsert_holiday_source_url_blocking(
    app: AppHandle,
    exchange: String,
    year: i32,
    url: String,
    required_fragments: Option<Vec<String>>,
    operator_note: Option<String>,
) -> AppResult<HolidaySourceRow> {
    let folder = active_folder(&app)?;
    let db = open_connection_for_folder(&folder, false)?;
    holiday_store::upsert_holiday_source_url_to_connection(
        &db,
        &exchange,
        year,
        &url,
        required_fragments.unwrap_or_default(),
        operator_note.as_deref(),
    )
}

#[tauri::command]
pub async fn preview_official_exchange_holidays(
    app: AppHandle,
    year: i32,
) -> AppResult<OfficialHolidaySyncPreview> {
    holiday_store::check_sync_year(year)?;
    tauri::async_runtime::spawn_blocking(move || {
        let folder = active_folder(&app)?;
        let db = open_read_only_connection_for_folder(&folder)?;
        holiday_store::preview_official_holidays(&db, &folder, year)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn apply_official_exchange_holidays(
    app: AppHandle,
    token: String,
    exchanges: Vec<String>,
) -> AppResult<OfficialHolidaySyncResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        apply_official_exchange_holidays_blocking(app, token, exchanges)
    })
    .await
}

pub(crate) fn apply_official_exchange_holidays_blocking(
    app: AppHandle,
    token: String,
    exchanges: Vec<String>,
) -> AppResult<OfficialHolidaySyncResult> {
    holiday_store::accept_official_holidays(
        token,
        exchanges,
        || active_folder(&app),
        |folder: &DatabasePath| open_connection_for_folder(folder, false),
    )
}

#[tauri::command]
pub async fn preview_official_holiday_csv(
    app: AppHandle,
    csv_text: String,
) -> AppResult<OfficialHolidayCsvPreview> {
    crate::ui_thread::run_off_main_thread(move || {
        preview_official_holiday_csv_blocking(app, csv_text)
    })
    .await
}

pub(crate) fn preview_official_holiday_csv_blocking(
    app: AppHandle,
    csv_text: String,
) -> AppResult<OfficialHolidayCsvPreview> {
    let csv = CheckedHolidayCsv::read(&csv_text)?;
    let folder = active_folder(&app)?;
    let db = open_read_only_connection_for_folder(&folder)?;
    csv.preview(&db)
}

#[tauri::command]
pub async fn apply_official_holiday_csv(
    app: AppHandle,
    csv_text: String,
    sha256: String,
) -> AppResult<OfficialHolidayCsvImportResult> {
    crate::ui_thread::run_off_main_thread_write(move || {
        apply_official_holiday_csv_blocking(app, csv_text, sha256)
    })
    .await
}

pub(crate) fn apply_official_holiday_csv_blocking(
    app: AppHandle,
    csv_text: String,
    sha256: String,
) -> AppResult<OfficialHolidayCsvImportResult> {
    let csv = CheckedHolidayCsv::read_previewed(&csv_text, &sha256)?;
    let folder = active_folder(&app)?;
    let mut db = open_connection_for_folder(&folder, false)?;
    csv.import(&mut db)
}

#[tauri::command]
pub async fn get_holiday_calendar_view(
    app: AppHandle,
    year: i32,
) -> AppResult<HolidayCalendarView> {
    crate::ui_thread::run_off_main_thread(move || get_holiday_calendar_view_blocking(app, year))
        .await
}

pub(crate) fn get_holiday_calendar_view_blocking(
    app: AppHandle,
    year: i32,
) -> AppResult<HolidayCalendarView> {
    let folder = active_folder(&app)?;
    let db = open_read_only_connection_for_folder(&folder)?;
    holiday_store::holiday_calendar_view(&db, year)
}

// The tables come from the plugin through the real start of a database.
#[cfg(test)]
mod tests {
    use rusqlite::Connection;

    #[test]
    fn hol03_additive_migration_is_idempotent() {
        let db = Connection::open_in_memory().unwrap();
        crate::database::prepare_database_connection(&db).unwrap();
        crate::database::prepare_database_connection(&db).unwrap();
        let count: i64 = db.query_row("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name IN ('market_holidays','official_exchange_holiday_snapshots','official_exchange_holidays')",[],|r|r.get(0)).unwrap();
        assert_eq!(count, 3);
    }

    #[test]
    fn hol06_registry_schema_and_defaults_are_additive() {
        let db = Connection::open_in_memory().unwrap();
        crate::database::prepare_database_connection(&db).unwrap();
        let rows: Vec<(String, i32, i32, String)> = db
            .prepare(
                "SELECT exchange,year,document_index,parser FROM holiday_source_registry\n                 ORDER BY exchange,year,document_index",
            )
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .collect::<Result<Vec<_>, _>>()
            .unwrap();
        assert_eq!(
            rows,
            vec![
                ("BSE".to_string(), 2026, 0, "BSE_NOTICE_HTML".to_string()),
                ("BSE".to_string(), 2026, 1, "BSE_AMENDMENT_2026".to_string()),
                ("NSE".to_string(), 2026, 0, "NSE_JSON".to_string()),
            ]
        );
        // Defaults must be idempotent: a second preparation must not duplicate.
        crate::database::prepare_database_connection(&db).unwrap();
        let count: i64 = db
            .query_row("SELECT COUNT(*) FROM holiday_source_registry", [], |r| {
                r.get(0)
            })
            .unwrap();
        assert_eq!(count, 3);
    }
}
