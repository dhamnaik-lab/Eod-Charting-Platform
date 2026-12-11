use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::AppHandle;

use super::{
    now_iso, with_active_connection, AppResult, LayoutNameInput, OperationResult, SaveLayoutInput,
    SavedLayoutRecord, SavedLayoutSummary, SettingKeyInput, SettingValueInput, LAYOUTS_SETTING_KEY,
};

#[tauri::command]
pub async fn get_saved_layouts(app: AppHandle) -> AppResult<Vec<SavedLayoutSummary>> {
    crate::ui_thread::run_off_main_thread(move || get_saved_layouts_blocking(app)).await
}

pub(crate) fn get_saved_layouts_blocking(app: AppHandle) -> AppResult<Vec<SavedLayoutSummary>> {
    with_active_connection(&app, |connection| {
        Ok(read_saved_layouts(connection)?
            .into_iter()
            .map(|layout| SavedLayoutSummary {
                name: layout.name,
                timestamp: layout.timestamp,
            })
            .collect())
    })
    .map(|value| value.unwrap_or_default())
}

#[tauri::command]
pub async fn save_layout(app: AppHandle, input: SaveLayoutInput) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || save_layout_blocking(app, input)).await
}

pub(crate) fn save_layout_blocking(
    app: AppHandle,
    input: SaveLayoutInput,
) -> AppResult<OperationResult> {
    with_active_connection(&app, |connection| {
        let trimmed_name = input.name.trim();
        if trimmed_name.is_empty() {
            return Err("Layout name is required.".to_string());
        }

        let mut layouts = read_saved_layouts(connection)?;
        let next_layout = SavedLayoutRecord {
            name: trimmed_name.to_string(),
            timestamp: now_iso(),
            data: input.layout_data.clone(),
        };

        if let Some(index) = layouts
            .iter()
            .position(|layout| layout.name == trimmed_name)
        {
            layouts[index] = next_layout;
        } else {
            layouts.push(next_layout);
        }

        write_saved_layouts(connection, &layouts)?;
        Ok(OperationResult { success: true })
    })?
    .ok_or_else(|| "Open a database before saving layouts.".to_string())
}

#[tauri::command]
pub async fn load_layout(app: AppHandle, input: LayoutNameInput) -> AppResult<Option<String>> {
    crate::ui_thread::run_off_main_thread(move || load_layout_blocking(app, input)).await
}

pub(crate) fn load_layout_blocking(
    app: AppHandle,
    input: LayoutNameInput,
) -> AppResult<Option<String>> {
    with_active_connection(&app, |connection| {
        Ok(read_saved_layouts(connection)?
            .into_iter()
            .find(|layout| layout.name == input.name)
            .map(|layout| layout.data))
    })
    .map(|value| value.unwrap_or(None))
}

#[tauri::command]
pub async fn delete_layout(app: AppHandle, input: LayoutNameInput) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || delete_layout_blocking(app, input)).await
}

pub(crate) fn delete_layout_blocking(
    app: AppHandle,
    input: LayoutNameInput,
) -> AppResult<OperationResult> {
    with_active_connection(&app, |connection| {
        let layouts = read_saved_layouts(connection)?
            .into_iter()
            .filter(|layout| layout.name != input.name)
            .collect::<Vec<_>>();
        write_saved_layouts(connection, &layouts)?;
        Ok(OperationResult { success: true })
    })?
    .ok_or_else(|| "Open a database before deleting layouts.".to_string())
}

#[tauri::command]
pub async fn get_setting(app: AppHandle, input: SettingKeyInput) -> AppResult<Option<String>> {
    crate::ui_thread::run_off_main_thread(move || get_setting_blocking(app, input)).await
}

pub(crate) fn get_setting_blocking(
    app: AppHandle,
    input: SettingKeyInput,
) -> AppResult<Option<String>> {
    with_active_connection(&app, |connection| {
        read_setting_value(connection, &input.key)
    })
    .map(|value| value.unwrap_or(None))
}

/// AUD-B-02 (Wave 6a): the retired legacy Split/Bonus auto-approval switch.
/// A stored value is ignored; the generic writer can no longer change it.
const RETIRED_SPLIT_BONUS_AUTO_APPROVAL_SETTING_KEY: &str =
    "corporate_actions.auto_approval.split_bonus.enabled";

fn validate_setting_write_key(key: &str) -> AppResult<()> {
    #[cfg(feature = "plugin-india-ca")]
    if key == super::official_source_urls::OFFICIAL_SOURCE_URLS_SETTING_KEY {
        return Err("OFFICIAL_SOURCE_URLS_REQUIRES_REVIEWED_SAVE".to_string());
    }
    if key == RETIRED_SPLIT_BONUS_AUTO_APPROVAL_SETTING_KEY {
        return Err("CORPORATE_ACTION_AUTO_APPROVAL_RETIRED".to_string());
    }
    Ok(())
}

/// AUD-E-02 (Wave 7c): the saved chart workspace belongs to one database.
const WORKSPACE_LAYOUT_SETTING_KEY: &str = "workspace.chartLayout.v1";

/// Refuses a write meant for another database. The workspace key must name
/// its database, so a late autosave cannot land in a newly opened one.
fn check_setting_write_database(
    key: &str,
    expected: Option<&str>,
    active_folder: &Path,
) -> AppResult<()> {
    let expected = match expected.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => value,
        None if key == WORKSPACE_LAYOUT_SETTING_KEY => {
            return Err("WORKSPACE_DATABASE_REQUIRED".to_string());
        }
        None => return Ok(()),
    };
    let active = active_folder
        .canonicalize()
        .map_err(|error| error.to_string())?;
    let expected = Path::new(expected)
        .canonicalize()
        .map_err(|_| "WORKSPACE_DATABASE_CHANGED".to_string())?;
    if active != expected {
        return Err("WORKSPACE_DATABASE_CHANGED".to_string());
    }
    Ok(())
}

#[tauri::command]
pub async fn set_setting(app: AppHandle, input: SettingValueInput) -> AppResult<OperationResult> {
    crate::ui_thread::run_off_main_thread_write(move || set_setting_blocking(app, input)).await
}

pub(crate) fn set_setting_blocking(
    app: AppHandle,
    input: SettingValueInput,
) -> AppResult<OperationResult> {
    validate_setting_write_key(&input.key)?;
    if input.key == WORKSPACE_LAYOUT_SETTING_KEY || input.expected_database_path.is_some() {
        // Hold the resolved folder (and its use permit) across check and write.
        let folder = super::resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before changing settings.".to_string())?;
        check_setting_write_database(&input.key, input.expected_database_path.as_deref(), &folder)?;
        if input.key != super::storage_mode::PRICE_STORAGE_MODE_KEY {
            return super::connection_registry::with_connection_for_folder(
                &app,
                &folder,
                false,
                |connection| {
                    write_setting_value(connection, &input.key, &input.value)?;
                    Ok(OperationResult { success: true })
                },
            );
        }
    }
    if input.key == super::storage_mode::PRICE_STORAGE_MODE_KEY {
        let folder = super::resolve_active_database_folder(&app)?
            .ok_or_else(|| "Open a database before changing settings.".to_string())?;
        let _canonical = super::database_use::CanonicalAccess::lock_writer_for_database(&folder)?;
        let connection = super::connection_registry::open_connection_for_folder(&folder, false)?;
        write_setting_value(&connection, &input.key, &input.value)?;
        return Ok(OperationResult { success: true });
    }
    with_active_connection(&app, |connection| {
        write_setting_value(connection, &input.key, &input.value)?;
        Ok(OperationResult { success: true })
    })?
    .ok_or_else(|| "Open a database before changing settings.".to_string())
}

pub(crate) fn read_setting_value(connection: &Connection, key: &str) -> AppResult<Option<String>> {
    connection
        .query_row(
            "
              SELECT value
              FROM settings
              WHERE key = ?
            ",
            params![key],
            |row| row.get::<_, String>(0),
        )
        .optional()
        .map_err(|error| error.to_string())
}

pub(super) fn write_setting_value(
    connection: &Connection,
    key: &str,
    value: &str,
) -> AppResult<()> {
    connection
        .execute(
            "
              INSERT INTO settings (key, value, updated_at)
              VALUES (?, ?, datetime('now'))
              ON CONFLICT(key) DO UPDATE SET
                value = excluded.value,
                updated_at = excluded.updated_at
            ",
            params![key, value],
        )
        .map_err(|error| error.to_string())?;
    Ok(())
}

fn read_saved_layouts(connection: &Connection) -> AppResult<Vec<SavedLayoutRecord>> {
    let raw = read_setting_value(connection, LAYOUTS_SETTING_KEY)?;
    Ok(raw
        .and_then(|value| serde_json::from_str::<Vec<SavedLayoutRecord>>(&value).ok())
        .unwrap_or_default())
}

fn write_saved_layouts(connection: &Connection, layouts: &[SavedLayoutRecord]) -> AppResult<()> {
    let serialized = serde_json::to_string(layouts).map_err(|error| error.to_string())?;
    write_setting_value(connection, LAYOUTS_SETTING_KEY, &serialized)
}

#[cfg(test)]
mod er4b_settings_tests {
    use super::*;

    #[cfg(feature = "plugin-india-ca")]
    #[test]
    fn er4b_generic_official_source_setting_write_is_rejected_before_write() {
        assert_eq!(
            validate_setting_write_key(
                super::super::official_source_urls::OFFICIAL_SOURCE_URLS_SETTING_KEY
            )
            .unwrap_err(),
            "OFFICIAL_SOURCE_URLS_REQUIRES_REVIEWED_SAVE"
        );
        assert!(validate_setting_write_key("unrelated.setting").is_ok());
    }

    #[test]
    fn wave6a_retired_auto_approval_setting_write_is_rejected_before_write() {
        assert_eq!(
            validate_setting_write_key("corporate_actions.auto_approval.split_bonus.enabled")
                .unwrap_err(),
            "CORPORATE_ACTION_AUTO_APPROVAL_RETIRED"
        );
    }

    #[test]
    fn wave7c_workspace_write_must_name_the_active_database() {
        let root = std::env::temp_dir().join(format!("eod-wave7c-{}", std::process::id()));
        let active = root.join("active");
        let other = root.join("other");
        std::fs::create_dir_all(&active).unwrap();
        std::fs::create_dir_all(&other).unwrap();
        let active_text = active.to_string_lossy().to_string();
        let other_text = other.to_string_lossy().to_string();
        let key = WORKSPACE_LAYOUT_SETTING_KEY;

        assert!(check_setting_write_database(key, Some(&active_text), &active).is_ok());
        assert_eq!(
            check_setting_write_database(key, Some(&other_text), &active).unwrap_err(),
            "WORKSPACE_DATABASE_CHANGED"
        );
        assert_eq!(
            check_setting_write_database(key, None, &active).unwrap_err(),
            "WORKSPACE_DATABASE_REQUIRED"
        );
        assert_eq!(
            check_setting_write_database(key, Some("  "), &active).unwrap_err(),
            "WORKSPACE_DATABASE_REQUIRED"
        );
        let missing = root.join("missing").to_string_lossy().to_string();
        assert_eq!(
            check_setting_write_database(key, Some(&missing), &active).unwrap_err(),
            "WORKSPACE_DATABASE_CHANGED"
        );
        // Other keys keep working without a database name.
        assert!(check_setting_write_database("default_price_mode", None, &active).is_ok());
        assert_eq!(
            check_setting_write_database("default_price_mode", Some(&other_text), &active)
                .unwrap_err(),
            "WORKSPACE_DATABASE_CHANGED"
        );
        let _ = std::fs::remove_dir_all(&root);
    }
}
