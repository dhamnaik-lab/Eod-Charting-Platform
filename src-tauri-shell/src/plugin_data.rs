use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

type AppResult<T> = Result<T, String>;

const HARD_MAX_PLUGIN_TEXT_FILE_BYTES: u64 = 32 * 1024 * 1024;
const DNN_TREND_PLUGIN_ID: &str = "dnn-trend-prediction";
static PICKED_PLUGIN_DATA_FILES: OnceLock<Mutex<HashSet<PathBuf>>> = OnceLock::new();

fn picked_plugin_data_files() -> &'static Mutex<HashSet<PathBuf>> {
    PICKED_PLUGIN_DATA_FILES.get_or_init(|| Mutex::new(HashSet::new()))
}

fn record_picked_plugin_data_file(path: &Path) {
    let canonical = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let mut guard = picked_plugin_data_files()
        .lock()
        .unwrap_or_else(|poisoned| {
            picked_plugin_data_files().clear_poison();
            poisoned.into_inner()
        });
    guard.insert(canonical);
}

fn configured_dnn_prediction_source_path(app: &tauri::AppHandle) -> Option<PathBuf> {
    let profile_dir = crate::app_profile::get_app_profile_directory(app).ok()?;
    let raw = fs::read(profile_dir.join("app-settings.json")).ok()?;
    let parsed: serde_json::Value = serde_json::from_slice(&raw).ok()?;
    let configured = parsed
        .get("pluginConfigurations")?
        .get(DNN_TREND_PLUGIN_ID)?
        .get("predictionSourcePath")?
        .as_str()?
        .trim();
    if configured.is_empty() {
        return None;
    }
    fs::canonicalize(PathBuf::from(configured)).ok()
}

fn is_authorized_plugin_text_file(
    canonical_path: &Path,
    configured_source_path: Option<&Path>,
) -> bool {
    if configured_source_path.is_some_and(|allowed| allowed == canonical_path) {
        return true;
    }
    let guard = picked_plugin_data_files()
        .lock()
        .unwrap_or_else(|poisoned| {
            picked_plugin_data_files().clear_poison();
            poisoned.into_inner()
        });
    guard.contains(canonical_path)
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginDataFilePickerInput {
    pub title: Option<String>,
    pub filter_name: Option<String>,
    #[serde(default)]
    pub extensions: Vec<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginOutputDirectoryPickerInput {
    pub title: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginTextFileReadInput {
    pub file_path: String,
    #[serde(default)]
    pub allowed_extensions: Vec<String>,
    pub max_bytes: Option<u64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginTextFileReadResult {
    pub file_path: String,
    pub byte_length: u64,
    pub text: String,
}

fn normalize_extensions(values: &[String]) -> AppResult<Vec<String>> {
    let mut normalized = Vec::new();

    for value in values {
        let extension = value.trim().trim_start_matches('.').to_ascii_lowercase();
        if extension.is_empty() {
            continue;
        }
        if extension.len() > 16
            || !extension
                .chars()
                .all(|character| character.is_ascii_alphanumeric())
        {
            return Err(format!("Unsupported plugin data file extension: {value}"));
        }
        if !normalized.contains(&extension) {
            normalized.push(extension);
        }
    }

    if normalized.is_empty() {
        return Err("At least one plugin data file extension is required.".to_string());
    }

    Ok(normalized)
}

#[tauri::command]
pub fn pick_plugin_data_file(input: PluginDataFilePickerInput) -> AppResult<Option<String>> {
    let extensions = normalize_extensions(&input.extensions)?;
    let extension_refs: Vec<&str> = extensions.iter().map(String::as_str).collect();
    let title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Select Plugin Data File");
    let filter_name = input
        .filter_name
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Plugin Data");

    let picked = rfd::FileDialog::new()
        .set_title(title)
        .add_filter(filter_name, &extension_refs)
        .pick_file();
    if let Some(path) = &picked {
        record_picked_plugin_data_file(path);
    }
    Ok(picked.map(|path| path.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn pick_plugin_output_directory(
    input: PluginOutputDirectoryPickerInput,
) -> AppResult<Option<String>> {
    let title = input
        .title
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .unwrap_or("Select Plugin Output Directory");

    Ok(rfd::FileDialog::new()
        .set_title(title)
        .pick_folder()
        .map(|path| path.to_string_lossy().to_string()))
}

fn read_plugin_text_file_with_allowlist(
    input: PluginTextFileReadInput,
    configured_source_path: Option<&Path>,
) -> AppResult<PluginTextFileReadResult> {
    let allowed_extensions = normalize_extensions(&input.allowed_extensions)?;
    let requested_path = input.file_path.trim();
    if requested_path.is_empty() {
        return Err("Plugin data file path is required.".to_string());
    }

    let canonical_path = fs::canonicalize(PathBuf::from(requested_path)).map_err(|error| {
        format!("Unable to resolve plugin data file at {requested_path}: {error}")
    })?;
    if !is_authorized_plugin_text_file(&canonical_path, configured_source_path) {
        return Err(
            "Plugin data file path is not authorized. Select the file through the file picker first."
                .to_string(),
        );
    }
    let metadata = fs::metadata(&canonical_path).map_err(|error| {
        format!(
            "Unable to inspect plugin data file at {}: {error}",
            canonical_path.display()
        )
    })?;
    if !metadata.is_file() {
        return Err(format!(
            "Plugin data path is not a file: {}",
            canonical_path.display()
        ));
    }

    let extension = canonical_path
        .extension()
        .and_then(|value| value.to_str())
        .map(str::to_ascii_lowercase)
        .ok_or_else(|| "Plugin data file must have a supported extension.".to_string())?;
    if !allowed_extensions.contains(&extension) {
        return Err(format!(
            "Plugin data file extension .{extension} is not allowed."
        ));
    }

    let max_bytes = input
        .max_bytes
        .unwrap_or(HARD_MAX_PLUGIN_TEXT_FILE_BYTES)
        .clamp(1, HARD_MAX_PLUGIN_TEXT_FILE_BYTES);
    if metadata.len() > max_bytes {
        return Err(format!(
            "Plugin data file is {} bytes; the configured limit is {max_bytes} bytes.",
            metadata.len()
        ));
    }

    let mut file = fs::File::open(&canonical_path).map_err(|error| {
        format!(
            "Unable to open plugin data file at {}: {error}",
            canonical_path.display()
        )
    })?;
    let mut bytes = Vec::with_capacity(metadata.len().min(max_bytes) as usize + 1);
    file.by_ref()
        .take(max_bytes + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| {
            format!(
                "Unable to read plugin data file at {}: {error}",
                canonical_path.display()
            )
        })?;
    let byte_length = bytes.len() as u64;
    if byte_length > max_bytes {
        return Err(format!(
            "Plugin data file exceeded the configured {max_bytes}-byte limit while it was being read."
        ));
    }
    let text = String::from_utf8(bytes).map_err(|_| {
        format!(
            "Plugin data file is not valid UTF-8 text: {}",
            canonical_path.display()
        )
    })?;

    Ok(PluginTextFileReadResult {
        file_path: canonical_path.to_string_lossy().to_string(),
        byte_length,
        text,
    })
}

#[tauri::command]
pub fn read_plugin_text_file(
    app: tauri::AppHandle,
    input: PluginTextFileReadInput,
) -> AppResult<PluginTextFileReadResult> {
    let configured_source = configured_dnn_prediction_source_path(&app);
    read_plugin_text_file_with_allowlist(input, configured_source.as_deref())
}

// --- Phase P2: External Plugin Package Discovery, Loader & Installer ---

const MAX_EXTERNAL_PLUGIN_JS_BYTES: u64 = 4 * 1024 * 1024;
const MAX_EXTERNAL_PLUGIN_MANIFEST_BYTES: u64 = 64 * 1024;
const MAX_EXTERNAL_PLUGIN_NAME_CHARS: usize = 128;
const MAX_EXTERNAL_PLUGIN_VERSION_CHARS: usize = 64;
const EXTERNAL_PLUGINS_DIR_NAME: &str = "plugins";
const RESERVED_INTERNAL_PLUGIN_IDS: &[&str] = &[
    "core-eod-scanner",
    "dnn-trend-prediction",
    "gann-price-time",
];
const ALLOWED_EXTERNAL_PLUGIN_TYPES: &[&str] = &[
    "indicator",
    "scanner",
    "forecast",
    "data-import",
    "ui-window",
];
const ALLOWED_EXTERNAL_PLUGIN_PERMISSIONS: &[&str] = &[
    "data:read",
    "chart:draw",
    "ui:panel",
    "scanner:register",
    "indicator:register",
];
const EXTERNAL_PLUGIN_EXECUTION_DISABLED_ERROR: &str =
    "External plugin module reading and execution are disabled pending an approved isolated runtime.";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPluginManifestFile {
    pub id: String,
    pub name: String,
    pub version: String,
    pub min_host_version: Option<String>,
    #[serde(rename = "type", default = "default_external_plugin_type")]
    pub plugin_type: String,
    #[serde(default)]
    pub description: String,
    #[serde(default = "default_external_plugin_entry")]
    pub entry: String,
    #[serde(default)]
    pub capabilities: Vec<String>,
    #[serde(default)]
    pub permissions: Vec<String>,
}

fn default_external_plugin_type() -> String {
    "indicator".to_string()
}

fn default_external_plugin_entry() -> String {
    "main.js".to_string()
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPluginPackageDescriptor {
    pub id: String,
    pub name: String,
    pub version: String,
    pub min_host_version: Option<String>,
    pub plugin_type: String,
    pub description: String,
    pub entry: String,
    pub capabilities: Vec<String>,
    pub permissions: Vec<String>,
    pub folder_path: String,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPluginIdInput {
    pub plugin_id: String,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalPluginModuleReadResult {
    pub plugin_id: String,
    pub entry: String,
    pub code: String,
}

fn is_reparse_point_or_symlink(metadata: &fs::Metadata) -> bool {
    if metadata.file_type().is_symlink() {
        return true;
    }
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x400;
        if metadata.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return true;
        }
    }
    false
}

fn validate_external_plugin_id(raw_id: &str) -> AppResult<String> {
    let trimmed = raw_id.trim();
    if trimmed.is_empty() || trimmed.len() > 64 {
        return Err("External plugin id must be between 1 and 64 characters.".to_string());
    }
    if !trimmed
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        || trimmed.starts_with('.')
        || trimmed.contains("..")
    {
        return Err(format!("Invalid external plugin id: {trimmed}"));
    }
    if RESERVED_INTERNAL_PLUGIN_IDS
        .iter()
        .any(|reserved| reserved.eq_ignore_ascii_case(trimmed))
    {
        return Err(format!(
            "External plugin id '{trimmed}' conflicts with a reserved internal plugin."
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_external_entry_file(raw_entry: &str) -> AppResult<String> {
    let trimmed = raw_entry.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || !trimmed.to_ascii_lowercase().ends_with(".js")
    {
        return Err(format!(
            "External plugin entry must be a local .js filename: {trimmed}"
        ));
    }
    Ok(trimmed.to_string())
}

fn validate_external_semver(raw: &str, label: &str) -> AppResult<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_EXTERNAL_PLUGIN_VERSION_CHARS {
        return Err(format!(
            "External plugin {label} must be between 1 and {MAX_EXTERNAL_PLUGIN_VERSION_CHARS} characters."
        ));
    }
    let parts: Vec<&str> = trimmed.split('.').collect();
    if parts.len() != 3
        || parts
            .iter()
            .any(|part| part.is_empty() || part.parse::<u32>().is_err())
    {
        return Err(format!(
            "External plugin {label} must use MAJOR.MINOR.PATCH format: {trimmed}"
        ));
    }
    Ok(trimmed.to_string())
}

struct ValidatedExternalManifest {
    id: String,
    name: String,
    version: String,
    min_host_version: Option<String>,
    plugin_type: String,
    description: String,
    entry: String,
    capabilities: Vec<String>,
    permissions: Vec<String>,
}

fn validate_external_manifest(
    parsed: &ExternalPluginManifestFile,
) -> AppResult<ValidatedExternalManifest> {
    let id = validate_external_plugin_id(&parsed.id)?;
    let entry = validate_external_entry_file(&parsed.entry)?;
    let name = parsed.name.trim().to_string();
    if name.is_empty() || name.chars().count() > MAX_EXTERNAL_PLUGIN_NAME_CHARS {
        return Err(format!(
            "External plugin name must be between 1 and {MAX_EXTERNAL_PLUGIN_NAME_CHARS} characters."
        ));
    }
    let version = parsed.version.trim().to_string();
    if version.is_empty() || version.chars().count() > MAX_EXTERNAL_PLUGIN_VERSION_CHARS {
        return Err(format!(
            "External plugin version must be between 1 and {MAX_EXTERNAL_PLUGIN_VERSION_CHARS} characters."
        ));
    }
    let min_host_version = match parsed.min_host_version.as_deref() {
        Some(raw) => Some(validate_external_semver(raw, "minHostVersion")?),
        None => None,
    };
    let plugin_type = parsed.plugin_type.trim().to_string();
    if !ALLOWED_EXTERNAL_PLUGIN_TYPES.contains(&plugin_type.as_str()) {
        return Err(format!("Unsupported external plugin type '{plugin_type}'."));
    }
    let mut permissions = Vec::with_capacity(parsed.permissions.len());
    for raw_permission in &parsed.permissions {
        let permission = raw_permission.trim();
        if permission.is_empty() || !ALLOWED_EXTERNAL_PLUGIN_PERMISSIONS.contains(&permission) {
            return Err(format!(
                "Unsupported external plugin permission '{raw_permission}'."
            ));
        }
        if !permissions.iter().any(|existing| existing == permission) {
            permissions.push(permission.to_string());
        }
    }
    Ok(ValidatedExternalManifest {
        id,
        name,
        version,
        min_host_version,
        plugin_type,
        description: parsed.description.clone(),
        entry,
        capabilities: parsed.capabilities.clone(),
        permissions,
    })
}

fn read_bounded_real_file(path: &std::path::Path, limit: u64, label: &str) -> AppResult<Vec<u8>> {
    let metadata = fs::symlink_metadata(path)
        .map_err(|e| format!("Unable to inspect {label} at {}: {e}", path.display()))?;
    if !metadata.is_file() || is_reparse_point_or_symlink(&metadata) {
        return Err(format!(
            "External plugin {label} must be a real file: {}",
            path.display()
        ));
    }
    if metadata.len() > limit {
        return Err(format!("Plugin {label} exceeds the {limit}-byte limit."));
    }
    let mut file = fs::File::open(path)
        .map_err(|e| format!("Unable to open {label} at {}: {e}", path.display()))?;
    let mut bytes = Vec::with_capacity(metadata.len().min(limit) as usize + 1);
    file.by_ref()
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Unable to read {label} at {}: {e}", path.display()))?;
    if bytes.len() as u64 > limit {
        return Err(format!("Plugin {label} exceeds the {limit}-byte limit."));
    }
    Ok(bytes)
}

fn get_external_plugins_root(app: &tauri::AppHandle) -> AppResult<PathBuf> {
    let profile_dir = crate::app_profile::get_app_profile_directory(app)?;
    let plugins_dir = profile_dir.join(EXTERNAL_PLUGINS_DIR_NAME);
    fs::create_dir_all(&plugins_dir)
        .map_err(|e| format!("Unable to create plugins directory: {e}"))?;
    Ok(plugins_dir)
}

fn read_external_manifest_in_folder(
    folder: &std::path::Path,
) -> AppResult<ExternalPluginPackageDescriptor> {
    let folder_meta = fs::symlink_metadata(folder)
        .map_err(|e| format!("Unable to inspect plugin folder {}: {e}", folder.display()))?;
    if !folder_meta.is_dir() || is_reparse_point_or_symlink(&folder_meta) {
        return Err(format!(
            "External plugin folder must be a real directory: {}",
            folder.display()
        ));
    }
    let manifest_path = folder.join("manifest.json");
    let raw = read_bounded_real_file(
        &manifest_path,
        MAX_EXTERNAL_PLUGIN_MANIFEST_BYTES,
        "manifest",
    )?;
    let parsed: ExternalPluginManifestFile = serde_json::from_slice(&raw)
        .map_err(|e| format!("Invalid manifest.json in {}: {e}", folder.display()))?;
    let validated = validate_external_manifest(&parsed)?;
    let entry_path = folder.join(&validated.entry);
    let entry_meta = fs::symlink_metadata(&entry_path).map_err(|_| {
        format!(
            "Plugin entry file '{}' is missing in {}.",
            validated.entry,
            folder.display()
        )
    })?;
    if !entry_meta.is_file() || is_reparse_point_or_symlink(&entry_meta) {
        return Err(format!(
            "Plugin entry file '{}' must be a real file in {}.",
            validated.entry,
            folder.display()
        ));
    }
    if entry_meta.len() > MAX_EXTERNAL_PLUGIN_JS_BYTES {
        return Err(format!(
            "Plugin JS bundle exceeds the {MAX_EXTERNAL_PLUGIN_JS_BYTES}-byte limit."
        ));
    }
    Ok(ExternalPluginPackageDescriptor {
        id: validated.id,
        name: validated.name,
        version: validated.version,
        min_host_version: validated.min_host_version,
        plugin_type: validated.plugin_type,
        description: validated.description,
        entry: validated.entry,
        capabilities: validated.capabilities,
        permissions: validated.permissions,
        folder_path: folder.to_string_lossy().to_string(),
    })
}

#[tauri::command]
pub fn list_external_plugins(
    app: tauri::AppHandle,
) -> AppResult<Vec<ExternalPluginPackageDescriptor>> {
    let root = get_external_plugins_root(&app)?;
    recover_external_plugins_on_discovery(&root)?;
    let mut plugins = Vec::new();
    for entry in fs::read_dir(&root).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_dir() || is_reparse_point_or_symlink(&meta) {
            continue;
        }
        if path.join("manifest.json").is_file() {
            if let Ok(desc) = read_external_manifest_in_folder(&path) {
                plugins.push(desc);
            }
        }
    }
    plugins.sort_by(|a, b| a.id.cmp(&b.id));
    Ok(plugins)
}

fn read_external_plugin_module_blocked(
    plugin_id: &str,
) -> AppResult<ExternalPluginModuleReadResult> {
    let _ = validate_external_plugin_id(plugin_id)?;
    Err(EXTERNAL_PLUGIN_EXECUTION_DISABLED_ERROR.to_string())
}

#[tauri::command]
pub fn read_external_plugin_module(
    _app: tauri::AppHandle,
    input: ExternalPluginIdInput,
) -> AppResult<ExternalPluginModuleReadResult> {
    read_external_plugin_module_blocked(&input.plugin_id)
}

// P5-E: The Windows file handle is the per-id inter-process serialization fence.
// Windows share_mode(0) denies a concurrent open and the OS releases it on crash.
// On non-Windows, create_new is fail-closed after an abnormal exit; no automatic
// removal of possibly active lockfiles is attempted.
struct ExternalPluginInstallLock {
    _handle: fs::File,
    #[cfg(not(windows))]
    file_path: PathBuf,
}

#[cfg(not(windows))]
impl Drop for ExternalPluginInstallLock {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.file_path);
    }
}

fn external_plugin_transactions_root(plugins_root: &std::path::Path) -> AppResult<PathBuf> {
    let transactions = plugins_root.join(".install-transactions");
    match fs::symlink_metadata(&transactions) {
        Ok(metadata) if !metadata.is_dir() || is_reparse_point_or_symlink(&metadata) => {
            return Err("Plugin transaction directory must be a real directory.".to_string());
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Unable to inspect plugin transactions: {error}")),
    }
    fs::create_dir_all(&transactions).map_err(|error| error.to_string())?;
    Ok(transactions)
}

fn lock_external_plugin_id(
    plugins_root: &std::path::Path,
    id: &str,
) -> AppResult<ExternalPluginInstallLock> {
    let id = validate_external_plugin_id(id)?;
    let transactions = external_plugin_transactions_root(plugins_root)?;
    let file_path = transactions.join(format!("{id}.lock"));
    // Never follow a pre-existing symlink or accept an unexpected non-file.
    match fs::symlink_metadata(&file_path) {
        Ok(metadata) if !metadata.is_file() || is_reparse_point_or_symlink(&metadata) => {
            return Err("Plugin installation lock path must be a real file.".to_string());
        }
        Ok(_) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("Unable to inspect plugin lock: {error}")),
    }
    #[cfg(windows)]
    let handle = {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .share_mode(0)
            .open(&file_path)
            .map_err(|error| {
                format!("Plugin {id} is already being modified or cannot be locked: {error}")
            })?
    };
    #[cfg(not(windows))]
    let handle = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&file_path)
        .map_err(|error| {
            format!("Plugin {id} is already being modified or has an unresolved lock: {error}")
        })?;
    Ok(ExternalPluginInstallLock {
        _handle: handle,
        #[cfg(not(windows))]
        file_path,
    })
}

// Pre-P5-E transactions were named <id>.<pid>.<nanos>.<attempt>.previous.
// Parse from the right because valid IDs may themselves contain periods.
fn previous_transaction_plugin_id(name: &str) -> Option<String> {
    let stem = name.strip_suffix(".previous")?;
    let (before_attempt, attempt) = stem.rsplit_once('.')?;
    let (before_nanos, nanos) = before_attempt.rsplit_once('.')?;
    let (id, pid) = before_nanos.rsplit_once('.')?;
    if attempt.parse::<u8>().is_err()
        || nanos.parse::<u128>().is_err()
        || pid.parse::<u32>().is_err()
    {
        return None;
    }
    validate_external_plugin_id(id).ok()
}

// Caller MUST hold the matching per-id lock. Never overwrite a current
// installation, delete unrecognized artifacts, or choose among two backups.
fn recover_external_plugin_locked(plugins_root: &std::path::Path, id: &str) -> AppResult<bool> {
    let transactions = external_plugin_transactions_root(plugins_root)?;
    let mut previous = Vec::new();
    for dir_entry in fs::read_dir(&transactions).map_err(|error| error.to_string())? {
        let entry = dir_entry.map_err(|error| error.to_string())?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if previous_transaction_plugin_id(name).as_deref() != Some(id) {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).map_err(|error| error.to_string())?;
        if !metadata.is_dir() || is_reparse_point_or_symlink(&metadata) {
            return Err(format!(
                "Unsafe previous-version recovery artifact for plugin {id}."
            ));
        }
        let descriptor = read_external_manifest_in_folder(&entry.path())?;
        if descriptor.id != id {
            return Err(format!(
                "Previous-version recovery artifact has wrong plugin ID {id}."
            ));
        }
        previous.push(entry.path());
    }
    if previous.is_empty() {
        return Ok(false);
    }
    let destination = plugins_root.join(id);
    match fs::symlink_metadata(&destination) {
        Ok(metadata) if metadata.is_dir() && !is_reparse_point_or_symlink(&metadata) => {
            // A newer complete destination exists: never overwrite it. An old
            // recovery copy remains deliberately available for manual review.
            return Ok(false);
        }
        Ok(_) => return Err(format!("Plugin {id} destination is not a real directory.")),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "Unable to inspect plugin {id} during recovery: {error}"
            ))
        }
    }
    if previous.len() != 1 {
        return Err(format!(
            "Ambiguous previous versions for plugin {id}; manual recovery required."
        ));
    }
    fs::rename(&previous[0], &destination)
        .map_err(|error| format!("Unable to restore interrupted plugin {id}: {error}"))?;
    Ok(true)
}

fn recover_external_plugins_on_discovery(plugins_root: &std::path::Path) -> AppResult<()> {
    let transactions = external_plugin_transactions_root(plugins_root)?;
    let mut ids = std::collections::BTreeSet::new();
    for item in fs::read_dir(&transactions).map_err(|error| error.to_string())? {
        let entry = item.map_err(|error| error.to_string())?;
        let name = entry.file_name();
        if let Some(name) = name.to_str() {
            if let Some(id) = previous_transaction_plugin_id(name) {
                ids.insert(id);
            }
        }
    }
    for id in ids {
        let _lock = lock_external_plugin_id(plugins_root, &id)?;
        let _ = recover_external_plugin_locked(plugins_root, &id)?;
    }
    Ok(())
}

// A candidate is always completed and validated before the installed plugin is moved.
// Transaction artifacts are nested so discovery does not treat them as plugins.
fn install_external_plugin_staged<F, G>(
    plugins_root: &std::path::Path,
    id: &str,
    write_candidate: F,
    before_promote: G,
) -> AppResult<ExternalPluginPackageDescriptor>
where
    F: FnOnce(&std::path::Path) -> AppResult<()>,
    G: FnOnce() -> AppResult<()>,
{
    let _id_lock = lock_external_plugin_id(plugins_root, id)?;
    let _ = recover_external_plugin_locked(plugins_root, id)?;
    let transactions = external_plugin_transactions_root(plugins_root)?;

    let mut created = None;
    for attempt in 0..16_u8 {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_err(|error| error.to_string())?
            .as_nanos();
        let prefix = format!("{id}.{}.{}.{}", std::process::id(), nanos, attempt);
        let staging = transactions.join(format!("{prefix}.staging"));
        let previous = transactions.join(format!("{prefix}.previous"));
        if fs::symlink_metadata(&previous).is_ok() {
            continue;
        }
        match fs::create_dir(&staging) {
            Ok(()) => {
                created = Some((staging, previous));
                break;
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(error) => return Err(format!("Unable to stage plugin: {error}")),
        }
    }
    let (staging, previous) =
        created.ok_or("Unable to reserve a unique plugin staging directory.")?;
    let candidate = (|| {
        write_candidate(&staging)?;
        let description = read_external_manifest_in_folder(&staging)?;
        if description.id != id {
            return Err("Staged plugin id does not match requested plugin id.".to_string());
        }
        Ok(description)
    })();
    let mut description = match candidate {
        Ok(description) => description,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(error);
        }
    };

    let destination = plugins_root.join(id);
    let destination_metadata = fs::symlink_metadata(&destination);
    let was_installed = match destination_metadata {
        Ok(metadata) => {
            if !metadata.is_dir() || is_reparse_point_or_symlink(&metadata) {
                let _ = fs::remove_dir_all(&staging);
                return Err("Installed plugin target must be a real directory.".to_string());
            }
            true
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!("Unable to inspect installed plugin: {error}"));
        }
    };

    if was_installed {
        if let Err(error) = fs::rename(&destination, &previous) {
            let _ = fs::remove_dir_all(&staging);
            return Err(format!(
                "Unable to protect existing plugin before replacement: {error}"
            ));
        }
    }
    let promotion = before_promote().and_then(|_| {
        fs::rename(&staging, &destination)
            .map_err(|error| format!("Unable to promote staged plugin: {error}"))
    });
    if let Err(error) = promotion {
        let _ = fs::remove_dir_all(&staging);
        if was_installed {
            if let Err(restore_error) = fs::rename(&previous, &destination) {
                return Err(format!(
                    "{error}; previous plugin retained at {} but automatic restore failed: {restore_error}",
                    previous.display()
                ));
            }
        }
        return Err(error);
    }

    // The staged contents were validated before commit. The descriptor must
    // refer to the final installed path, not the private staging directory.
    description.folder_path = destination.to_string_lossy().to_string();
    if was_installed {
        // Cleanup failure leaves an offline recovery copy, not a broken install.
        // Do not report an installation failure once promotion has succeeded.
        let _ = fs::remove_dir_all(&previous);
    }
    Ok(description)
}

fn read_plugin_zip_entry<R: Read>(
    entry: zip::read::ZipFile<'_, R>,
    limit: u64,
    description: &str,
) -> AppResult<Vec<u8>> {
    let size_error = || format!("Plugin {description} exceeds the {limit}-byte limit.");
    if entry.size() > limit {
        return Err(size_error());
    }
    let mut bytes = Vec::new();
    entry
        .take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() as u64 > limit {
        return Err(size_error());
    }
    Ok(bytes)
}

fn validated_plugin_zip_file_name<R: Read>(
    entry: &zip::read::ZipFile<'_, R>,
) -> AppResult<Option<String>> {
    let raw_name = entry
        .name()
        .map_err(|error| format!("Invalid plugin archive entry name: {error}"))?;
    if raw_name.contains('\\') {
        return Err(format!(
            "Plugin archive contains an unsafe entry path: {raw_name}"
        ));
    }
    let Some(safe_path) = entry.enclosed_name() else {
        return Err(format!(
            "Plugin archive contains an unsafe entry path: {raw_name}"
        ));
    };
    if entry.is_symlink() {
        return Err(format!(
            "Plugin archive contains a symbolic link entry: {raw_name}"
        ));
    }
    if entry.is_dir() {
        return Ok(None);
    }
    Ok(safe_path
        .file_name()
        .and_then(|name| name.to_str())
        .map(str::to_owned))
}

fn install_external_plugin_from_path(
    plugins_root: &std::path::Path,
    picked_path: &std::path::Path,
) -> AppResult<ExternalPluginPackageDescriptor> {
    if picked_path.file_name().and_then(|name| name.to_str()) == Some("manifest.json") {
        let src_dir = picked_path.parent().ok_or("Invalid plugin folder")?;
        let description = read_external_manifest_in_folder(src_dir)?;
        return install_external_plugin_staged(
            plugins_root,
            &description.id,
            |staging| {
                fs::copy(src_dir.join("manifest.json"), staging.join("manifest.json"))
                    .map_err(|error| error.to_string())?;
                fs::copy(
                    src_dir.join(&description.entry),
                    staging.join(&description.entry),
                )
                .map_err(|error| error.to_string())?;
                Ok(())
            },
            || Ok(()),
        );
    }

    let file = fs::File::open(picked_path).map_err(|error| error.to_string())?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|error| format!("Invalid plugin archive: {error}"))?;
    let mut manifest_raw = None;
    for i in 0..archive.len() {
        let entry = archive.by_index(i).map_err(|error| error.to_string())?;
        let Some(file_name) = validated_plugin_zip_file_name(&entry)? else {
            continue;
        };
        if file_name.eq_ignore_ascii_case("manifest.json") {
            if manifest_raw.is_some() {
                return Err("Plugin archive contains duplicate manifest.json entries.".to_string());
            }
            manifest_raw = Some(read_plugin_zip_entry(
                entry,
                MAX_EXTERNAL_PLUGIN_MANIFEST_BYTES,
                "manifest",
            )?);
        }
    }
    let raw = manifest_raw.ok_or("Plugin archive does not contain manifest.json.")?;
    let parsed: ExternalPluginManifestFile =
        serde_json::from_slice(&raw).map_err(|error| error.to_string())?;
    let validated = validate_external_manifest(&parsed)?;
    let id = validated.id;
    let entry_name = validated.entry;
    install_external_plugin_staged(
        plugins_root,
        &id,
        |staging| {
            fs::write(staging.join("manifest.json"), &raw).map_err(|error| error.to_string())?;
            let mut entry_bytes = None;
            for i in 0..archive.len() {
                let entry = archive.by_index(i).map_err(|error| error.to_string())?;
                let Some(file_name) = validated_plugin_zip_file_name(&entry)? else {
                    continue;
                };
                if file_name.eq_ignore_ascii_case(&entry_name) {
                    if entry_bytes.is_some() {
                        return Err(format!(
                            "Plugin archive contains duplicate entry file {entry_name}."
                        ));
                    }
                    entry_bytes = Some(read_plugin_zip_entry(
                        entry,
                        MAX_EXTERNAL_PLUGIN_JS_BYTES,
                        "JS bundle",
                    )?);
                }
            }
            let Some(buffer) = entry_bytes else {
                return Err(format!(
                    "Plugin archive is missing entry file {entry_name}."
                ));
            };
            fs::write(staging.join(&entry_name), &buffer).map_err(|error| error.to_string())?;
            Ok(())
        },
        || Ok(()),
    )
}

#[tauri::command]
pub fn install_external_plugin_package(
    app: tauri::AppHandle,
) -> AppResult<Option<ExternalPluginPackageDescriptor>> {
    let picked = rfd::FileDialog::new()
        .set_title("Install EOD Plugin Package (.eodplugin / .zip / manifest.json)")
        .add_filter("EOD Plugin Package", &["eodplugin", "zip", "json"])
        .pick_file();
    let Some(picked_path) = picked else {
        return Ok(None);
    };
    let plugins_root = get_external_plugins_root(&app)?;
    install_external_plugin_from_path(&plugins_root, &picked_path).map(Some)
}

fn uninstall_external_plugin_in_root(root: &std::path::Path, plugin_id: &str) -> AppResult<()> {
    let id = validate_external_plugin_id(plugin_id)?;
    let _id_lock = lock_external_plugin_id(root, &id)?;
    let _ = recover_external_plugin_locked(root, &id)?;
    let dst_dir = root.join(&id);
    match fs::symlink_metadata(&dst_dir) {
        Ok(metadata) => {
            if !metadata.is_dir() || is_reparse_point_or_symlink(&metadata) {
                return Err(format!(
                    "Installed plugin target must be a real directory: {}",
                    dst_dir.display()
                ));
            }
            fs::remove_dir_all(&dst_dir).map_err(|e| e.to_string())?;
        }
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => {
            return Err(format!(
                "Unable to inspect installed plugin before uninstall: {error}"
            ));
        }
    }
    Ok(())
}

#[tauri::command]
pub fn uninstall_external_plugin(
    app: tauri::AppHandle,
    input: ExternalPluginIdInput,
) -> AppResult<crate::database::OperationResult> {
    let root = get_external_plugins_root(&app)?;
    uninstall_external_plugin_in_root(&root, &input.plugin_id)?;
    Ok(crate::database::OperationResult { success: true })
}

#[cfg(test)]
mod external_plugin_install_safety_tests {
    use super::*;
    use std::io::Write;

    const ID: &str = "external.test-replacement";

    fn manifest(version: &str) -> String {
        format!(
            "{{\"id\":\"{ID}\",\"name\":\"Test\",\"version\":\"{version}\",\"entry\":\"main.js\"}}"
        )
    }

    fn write_plugin(folder: &std::path::Path, version: &str, code: &str) {
        fs::create_dir_all(folder).unwrap();
        fs::write(folder.join("manifest.json"), manifest(version)).unwrap();
        fs::write(folder.join("main.js"), code).unwrap();
    }

    fn make_archive(path: &std::path::Path, version: &str, entry: Option<&str>) {
        let file = fs::File::create(path).unwrap();
        let mut archive = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default();
        archive.start_file("manifest.json", options).unwrap();
        archive.write_all(manifest(version).as_bytes()).unwrap();
        if let Some(code) = entry {
            archive.start_file("main.js", options).unwrap();
            archive.write_all(code.as_bytes()).unwrap();
        }
        archive.finish().unwrap();
    }

    #[test]
    fn read_plugin_text_file_requires_picked_or_configured_path() {
        let temp = tempfile::tempdir().unwrap();
        let unpicked = temp.path().join("unpicked.json");
        fs::write(&unpicked, "{\"ok\":true}").unwrap();
        let err = read_plugin_text_file_with_allowlist(
            PluginTextFileReadInput {
                file_path: unpicked.to_string_lossy().to_string(),
                allowed_extensions: vec!["json".to_string()],
                max_bytes: None,
            },
            None,
        )
        .unwrap_err();
        assert!(err.contains("not authorized"), "{err}");

        // Saved profile predictionSourcePath is authorized across sessions without re-picking.
        let canonical = fs::canonicalize(&unpicked).unwrap();
        let saved = read_plugin_text_file_with_allowlist(
            PluginTextFileReadInput {
                file_path: unpicked.to_string_lossy().to_string(),
                allowed_extensions: vec!["json".to_string()],
                max_bytes: None,
            },
            Some(&canonical),
        )
        .unwrap();
        assert_eq!(saved.text, "{\"ok\":true}");

        // Explicitly picked file is authorized in the current session.
        let picked = temp.path().join("picked.json");
        fs::write(&picked, "{\"picked\":1}").unwrap();
        record_picked_plugin_data_file(&picked);
        let loaded = read_plugin_text_file_with_allowlist(
            PluginTextFileReadInput {
                file_path: picked.to_string_lossy().to_string(),
                allowed_extensions: vec!["json".to_string()],
                max_bytes: None,
            },
            None,
        )
        .unwrap();
        assert_eq!(loaded.text, "{\"picked\":1}");
    }

    #[test]
    fn rejects_oversized_plugin_archive_entries() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let path = temp.path().join("oversized.zip");
        let mut archive = zip::ZipWriter::new(fs::File::create(&path).unwrap());
        archive
            .start_file("manifest.json", zip::write::SimpleFileOptions::default())
            .unwrap();
        archive
            .write_all(&vec![b' '; MAX_EXTERNAL_PLUGIN_MANIFEST_BYTES as usize + 1])
            .unwrap();
        archive.finish().unwrap();
        let result = install_external_plugin_from_path(&root, &path);
        assert!(matches!(result, Err(error) if error.contains("manifest exceeds")));

        let code = " ".repeat(MAX_EXTERNAL_PLUGIN_JS_BYTES as usize + 1);
        make_archive(&path, "1.0.0", Some(&code));
        let result = install_external_plugin_from_path(&root, &path);
        assert!(matches!(result, Err(error) if error.contains("JS bundle exceeds")));
        assert!(!root.join(ID).exists());
    }

    #[test]
    fn f02_rejects_traversal_and_backslash_plugin_archive_entries() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let options = zip::write::SimpleFileOptions::default();

        let traversal = temp.path().join("traversal.zip");
        let mut archive = zip::ZipWriter::new(fs::File::create(&traversal).unwrap());
        archive.start_file("../manifest.json", options).unwrap();
        archive.write_all(manifest("1.0.0").as_bytes()).unwrap();
        archive.start_file("main.js", options).unwrap();
        archive.write_all(b"export default {};").unwrap();
        archive.finish().unwrap();
        let err = install_external_plugin_from_path(&root, &traversal).unwrap_err();
        assert!(err.contains("unsafe entry path"), "{err}");

        let backslash = temp.path().join("backslash.zip");
        let mut archive = zip::ZipWriter::new(fs::File::create(&backslash).unwrap());
        archive.start_file("sub\\manifest.json", options).unwrap();
        archive.write_all(manifest("1.0.0").as_bytes()).unwrap();
        archive.start_file("main.js", options).unwrap();
        archive.write_all(b"export default {};").unwrap();
        archive.finish().unwrap();
        let err = install_external_plugin_from_path(&root, &backslash).unwrap_err();
        assert!(err.contains("unsafe entry path"), "{err}");
    }

    #[test]
    fn f02_rejects_duplicate_manifest_or_entry_files_in_plugin_archive() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let options = zip::write::SimpleFileOptions::default();

        let dup_manifest = temp.path().join("dup-manifest.zip");
        let mut archive = zip::ZipWriter::new(fs::File::create(&dup_manifest).unwrap());
        archive.start_file("manifest.json", options).unwrap();
        archive.write_all(manifest("1.0.0").as_bytes()).unwrap();
        archive.start_file("nested/manifest.json", options).unwrap();
        archive.write_all(manifest("2.0.0").as_bytes()).unwrap();
        archive.start_file("main.js", options).unwrap();
        archive.write_all(b"export default {};").unwrap();
        archive.finish().unwrap();
        let err = install_external_plugin_from_path(&root, &dup_manifest).unwrap_err();
        assert!(err.contains("duplicate manifest.json"), "{err}");

        let dup_entry = temp.path().join("dup-entry.zip");
        let mut archive = zip::ZipWriter::new(fs::File::create(&dup_entry).unwrap());
        archive.start_file("manifest.json", options).unwrap();
        archive.write_all(manifest("1.0.0").as_bytes()).unwrap();
        archive.start_file("main.js", options).unwrap();
        archive.write_all(b"export default 'a';").unwrap();
        archive.start_file("nested/main.js", options).unwrap();
        archive.write_all(b"export default 'b';").unwrap();
        archive.finish().unwrap();
        let err = install_external_plugin_from_path(&root, &dup_entry).unwrap_err();
        assert!(err.contains("duplicate entry file main.js"), "{err}");
        assert!(!root.join(ID).exists());
    }

    #[test]
    fn replaces_existing_plugin_from_valid_zip_and_reports_final_folder() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let old = root.join(ID);
        write_plugin(&old, "1.0.0", "export default 'old';");
        let archive = temp.path().join("replacement.eodplugin");
        make_archive(&archive, "2.0.0", Some("export default 'new';"));
        let installed = install_external_plugin_from_path(&root, &archive).unwrap();
        assert_eq!(installed.version, "2.0.0");
        assert_eq!(installed.folder_path, old.to_string_lossy());
        assert_eq!(
            fs::read_to_string(old.join("main.js")).unwrap(),
            "export default 'new';"
        );
    }

    #[test]
    fn missing_zip_entry_preserves_previously_installed_bytes() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let old = root.join(ID);
        write_plugin(&old, "1.0.0", "old-executable");
        let before = fs::read(old.join("manifest.json")).unwrap();
        let archive = temp.path().join("missing.eodplugin");
        make_archive(&archive, "2.0.0", None);
        assert!(install_external_plugin_from_path(&root, &archive).is_err());
        assert_eq!(fs::read(old.join("manifest.json")).unwrap(), before);
        assert_eq!(
            fs::read_to_string(old.join("main.js")).unwrap(),
            "old-executable"
        );
    }

    #[test]
    fn invalid_folder_copy_preserves_previous_version() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let old = root.join(ID);
        write_plugin(&old, "1.0.0", "old-executable");
        let from = temp.path().join("incoming");
        fs::create_dir_all(&from).unwrap();
        fs::write(from.join("manifest.json"), manifest("2.0.0")).unwrap();
        assert!(install_external_plugin_from_path(&root, &from.join("manifest.json")).is_err());
        assert_eq!(
            fs::read_to_string(old.join("main.js")).unwrap(),
            "old-executable"
        );
    }

    #[test]
    fn staged_write_failure_cannot_touch_existing_plugin() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        write_plugin(&root.join(ID), "1.0.0", "old-executable");
        let failed = install_external_plugin_staged(
            &root,
            ID,
            |staging| {
                fs::write(staging.join("manifest.json"), manifest("2.0.0")).unwrap();
                Err("synthetic stage failure".to_string())
            },
            || Ok(()),
        );
        assert!(failed.is_err());
        assert_eq!(
            fs::read_to_string(root.join(ID).join("main.js")).unwrap(),
            "old-executable"
        );
    }

    #[test]
    fn promotion_failure_restores_previous_plugin() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        write_plugin(&root.join(ID), "1.0.0", "old-executable");
        let failed = install_external_plugin_staged(
            &root,
            ID,
            |staging| {
                write_plugin(staging, "2.0.0", "new-executable");
                Ok(())
            },
            || Err("synthetic promote failure".to_string()),
        );
        assert!(failed.is_err());
        assert_eq!(
            fs::read_to_string(root.join(ID).join("main.js")).unwrap(),
            "old-executable"
        );
        assert_eq!(
            read_external_manifest_in_folder(&root.join(ID))
                .unwrap()
                .version,
            "1.0.0"
        );
    }

    #[test]
    fn interrupted_replacement_recovers_previous_version_before_new_install() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let transactions = external_plugin_transactions_root(&root).unwrap();
        let id = ID;
        let backup = transactions.join(format!("{id}.123.456.0.previous"));
        write_plugin(&backup, "1.0.0", "old-executable");
        let invalid = temp.path().join("missing.eodplugin");
        make_archive(&invalid, "2.0.0", None);
        assert!(install_external_plugin_from_path(&root, &invalid).is_err());
        assert_eq!(
            fs::read_to_string(root.join(id).join("main.js")).unwrap(),
            "old-executable"
        );
        assert!(!backup.exists());
    }

    #[test]
    fn discovery_recovers_interrupted_previous_and_preserves_orphan_staging() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let tx = external_plugin_transactions_root(&root).unwrap();
        let backup = tx.join(format!("{ID}.123.456.1.previous"));
        let orphan = tx.join(format!("{ID}.123.456.1.staging"));
        write_plugin(&backup, "1.0.0", "old-executable");
        write_plugin(&orphan, "2.0.0", "uncommitted-executable");
        recover_external_plugins_on_discovery(&root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(ID).join("main.js")).unwrap(),
            "old-executable"
        );
        assert!(orphan.exists());
        assert!(!backup.exists());
    }

    #[test]
    fn recovery_does_not_override_existing_destination_or_delete_previous_copy() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let tx = external_plugin_transactions_root(&root).unwrap();
        let backup = tx.join(format!("{ID}.123.456.0.previous"));
        write_plugin(&backup, "1.0.0", "old-executable");
        write_plugin(&root.join(ID), "2.0.0", "new-executable");
        recover_external_plugins_on_discovery(&root).unwrap();
        assert_eq!(
            fs::read_to_string(root.join(ID).join("main.js")).unwrap(),
            "new-executable"
        );
        assert_eq!(
            fs::read_to_string(backup.join("main.js")).unwrap(),
            "old-executable"
        );
    }

    #[test]
    fn two_previous_versions_are_fail_closed_when_destination_absent() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let tx = external_plugin_transactions_root(&root).unwrap();
        let a = tx.join(format!("{ID}.123.456.0.previous"));
        let b = tx.join(format!("{ID}.123.456.1.previous"));
        write_plugin(&a, "1.0.0", "first");
        write_plugin(&b, "1.1.0", "second");
        assert!(recover_external_plugins_on_discovery(&root).is_err());
        assert!(a.exists() && b.exists());
        assert!(!root.join(ID).exists());
    }

    #[test]
    fn same_id_install_is_serialized_while_lock_owner_is_active() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        write_plugin(&root.join(ID), "1.0.0", "old-executable");
        let duplicate_attempt = install_external_plugin_staged(
            &root,
            ID,
            |staging| {
                write_plugin(staging, "2.0.0", "new-executable");
                Ok(())
            },
            || {
                let conflicting = install_external_plugin_staged(
                    &root,
                    ID,
                    |_staging| panic!("concurrent attempt must fail before staging"),
                    || Ok(()),
                );
                assert!(conflicting.is_err());
                Ok(())
            },
        );
        assert!(duplicate_attempt.is_ok());
        assert_eq!(
            fs::read_to_string(root.join(ID).join("main.js")).unwrap(),
            "new-executable"
        );
    }

    #[test]
    fn distinct_ids_have_independent_install_locks() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let first = lock_external_plugin_id(&root, ID).unwrap();
        let second = lock_external_plugin_id(&root, "external.other").unwrap();
        drop(second);
        drop(first);
        assert!(lock_external_plugin_id(&root, ID).is_ok());
    }

    #[test]
    fn malformed_recovery_directory_blocks_install_without_source_loss() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let tx = external_plugin_transactions_root(&root).unwrap();
        fs::create_dir_all(tx.join(format!("{ID}.123.456.0.previous"))).unwrap();
        let source = temp.path().join("incoming");
        write_plugin(&source, "2.0.0", "candidate");
        assert!(install_external_plugin_from_path(&root, &source.join("manifest.json")).is_err());
        assert!(!root.join(ID).exists());
        assert!(tx.join(format!("{ID}.123.456.0.previous")).exists());
    }

    #[test]
    fn first_install_does_not_require_existing_directory() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let source = temp.path().join("incoming");
        write_plugin(&source, "1.0.0", "new-executable");
        let installed =
            install_external_plugin_from_path(&root, &source.join("manifest.json")).unwrap();
        assert_eq!(installed.version, "1.0.0");
        assert_eq!(
            fs::read_to_string(root.join(ID).join("main.js")).unwrap(),
            "new-executable"
        );
    }

    #[test]
    fn wp06_read_external_plugin_module_fails_closed() {
        let err = read_external_plugin_module_blocked(ID)
            .expect_err("external module reads must fail closed pending isolation");
        assert!(err.contains("disabled pending an approved isolated runtime"));
        let reserved = read_external_plugin_module_blocked("core-eod-scanner")
            .expect_err("reserved internal plugin IDs must be rejected");
        assert!(reserved.contains("conflicts with a reserved internal plugin"));
    }

    #[test]
    fn wp06_rejects_reserved_internal_ids_invalid_fields_and_oversized_disk_manifest() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");

        for reserved in [
            "core-eod-scanner",
            "CORE-EOD-SCANNER",
            "dnn-trend-prediction",
            "gann-price-time",
        ] {
            let source = temp.path().join(format!("reserved-{reserved}"));
            fs::create_dir_all(&source).unwrap();
            fs::write(
                source.join("manifest.json"),
                format!(
                    "{{\"id\":\"{reserved}\",\"name\":\"Spoof\",\"version\":\"1.0.0\",\"entry\":\"main.js\"}}"
                ),
            )
            .unwrap();
            fs::write(source.join("main.js"), "export default {};").unwrap();
            let err = install_external_plugin_from_path(&root, &source.join("manifest.json"))
                .expect_err("reserved internal plugin ID must be rejected");
            assert!(
                err.contains("reserved internal plugin"),
                "{reserved}: {err}"
            );
        }

        let bad_type = temp.path().join("bad-type");
        fs::create_dir_all(&bad_type).unwrap();
        fs::write(
            bad_type.join("manifest.json"),
            "{\"id\":\"external.bad-type\",\"name\":\"Bad\",\"version\":\"1.0.0\",\"type\":\"shell\",\"entry\":\"main.js\"}",
        )
        .unwrap();
        fs::write(bad_type.join("main.js"), "export default {};").unwrap();
        let err = install_external_plugin_from_path(&root, &bad_type.join("manifest.json"))
            .expect_err("unsupported plugin type must be rejected");
        assert!(err.contains("Unsupported external plugin type"));

        let bad_perm = temp.path().join("bad-perm");
        fs::create_dir_all(&bad_perm).unwrap();
        fs::write(
            bad_perm.join("manifest.json"),
            "{\"id\":\"external.bad-perm\",\"name\":\"Bad\",\"version\":\"1.0.0\",\"type\":\"scanner\",\"permissions\":[\"fs:write\"],\"entry\":\"main.js\"}",
        )
        .unwrap();
        fs::write(bad_perm.join("main.js"), "export default {};").unwrap();
        let err = install_external_plugin_from_path(&root, &bad_perm.join("manifest.json"))
            .expect_err("unsupported permission must be rejected");
        assert!(err.contains("Unsupported external plugin permission"));

        let bad_semver = temp.path().join("bad-semver");
        fs::create_dir_all(&bad_semver).unwrap();
        fs::write(
            bad_semver.join("manifest.json"),
            "{\"id\":\"external.bad-semver\",\"name\":\"Bad\",\"version\":\"1.0.0\",\"minHostVersion\":\"vNext\",\"entry\":\"main.js\"}",
        )
        .unwrap();
        fs::write(bad_semver.join("main.js"), "export default {};").unwrap();
        let err = install_external_plugin_from_path(&root, &bad_semver.join("manifest.json"))
            .expect_err("malformed minHostVersion must be rejected");
        assert!(err.contains("MAJOR.MINOR.PATCH"));

        let oversized = temp.path().join("oversized-disk");
        fs::create_dir_all(&oversized).unwrap();
        fs::write(
            oversized.join("manifest.json"),
            vec![b' '; MAX_EXTERNAL_PLUGIN_MANIFEST_BYTES as usize + 1],
        )
        .unwrap();
        fs::write(oversized.join("main.js"), "export default {};").unwrap();
        let err = read_external_manifest_in_folder(&oversized)
            .expect_err("oversized disk manifest must be rejected");
        assert!(err.contains("manifest exceeds"));
    }

    #[test]
    fn wp06_accepts_valid_manifest_with_semver_and_permissions() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        let source = temp.path().join("valid-scanner");
        fs::create_dir_all(&source).unwrap();
        fs::write(
            source.join("manifest.json"),
            "{\"id\":\"external.valid-scan\",\"name\":\"Valid Scan\",\"version\":\"1.2.0\",\"minHostVersion\":\"0.1.0\",\"type\":\"scanner\",\"permissions\":[\"scanner:register\",\"data:read\"],\"entry\":\"main.js\"}",
        )
        .unwrap();
        fs::write(source.join("main.js"), "export default {};").unwrap();
        let installed =
            install_external_plugin_from_path(&root, &source.join("manifest.json")).unwrap();
        assert_eq!(installed.id, "external.valid-scan");
        assert_eq!(installed.plugin_type, "scanner");
        assert_eq!(installed.min_host_version.as_deref(), Some("0.1.0"));
        assert_eq!(installed.permissions, vec!["scanner:register", "data:read"]);
    }

    #[test]
    fn uninstall_removes_real_plugin_directory_and_ignores_missing() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        write_plugin(&root.join(ID), "1.0.0", "export default {};");
        uninstall_external_plugin_in_root(&root, ID).unwrap();
        assert!(!root.join(ID).exists());
        uninstall_external_plugin_in_root(&root, ID).unwrap();
    }

    #[test]
    fn uninstall_rejects_non_directory_target() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        fs::create_dir_all(&root).unwrap();
        let target = root.join(ID);
        fs::write(&target, "not-a-directory").unwrap();
        let err = uninstall_external_plugin_in_root(&root, ID).unwrap_err();
        assert!(err.contains("real directory"), "{err}");
        assert!(target.is_file());
    }

    #[cfg(unix)]
    #[test]
    fn uninstall_rejects_symlink_target_without_touching_external_dir() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        fs::create_dir_all(&root).unwrap();
        let external = tempfile::tempdir().unwrap();
        let sentinel = external.path().join("keep.txt");
        fs::write(&sentinel, "keep").unwrap();
        let link = root.join(ID);
        std::os::unix::fs::symlink(external.path(), &link).unwrap();
        let err = uninstall_external_plugin_in_root(&root, ID).unwrap_err();
        assert!(err.contains("real directory"), "{err}");
        assert_eq!(fs::read_to_string(&sentinel).unwrap(), "keep");
    }

    #[cfg(windows)]
    #[test]
    fn uninstall_rejects_windows_junction_without_touching_external_dir() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path().join("plugins");
        fs::create_dir_all(&root).unwrap();
        let external = tempfile::tempdir().unwrap();
        let sentinel = external.path().join("keep.txt");
        fs::write(&sentinel, "keep").unwrap();
        let junction = root.join(ID);
        let output = std::process::Command::new("cmd")
            .args(["/D", "/C", "mklink", "/J"])
            .arg(&junction)
            .arg(external.path())
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        let err = uninstall_external_plugin_in_root(&root, ID).unwrap_err();
        let _ = fs::remove_dir(&junction);
        assert!(err.contains("real directory"), "{err}");
        assert_eq!(fs::read_to_string(&sentinel).unwrap(), "keep");
    }
}
