// The desktop command of the detection of a file's kind (one import screen,
// phase N1).
//
// A thin wrapper: `import_kind.rs` holds everything it decides. It needs no
// database and writes nothing, so it takes no price store lock.

use super::import_kind::{
    inspect_import_files as inspect_picked_files, ImportInspectInput, ImportInspectResult,
};
use super::AppResult;

/// Says what each picked file looks like: daily bars, 1-minute bars or ticks,
/// with the reason and with what each reader said. Nothing is written.
#[tauri::command]
pub async fn inspect_import_files(input: ImportInspectInput) -> AppResult<ImportInspectResult> {
    tauri::async_runtime::spawn_blocking(move || inspect_picked_files(&input))
        .await
        .map_err(|error| error.to_string())?
}
