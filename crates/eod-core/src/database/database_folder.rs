//! A database is a folder with a manifest and a SQLite file. This opens them.
use super::bootstrap::{configure_database_connection, prepare_database_connection};
use super::storage_mode::{set_price_storage_mode, PriceStorageMode};
use super::{
    database_use, now_iso, path_to_string, AppResult, DATABASE_FILE_NAME, DATABASE_MANIFEST_FILE,
};
use rusqlite::{Connection, OpenFlags};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DatabaseManifest {
    pub format: String,
    pub version: i64,
    pub name: String,
    pub db_file: String,
    pub created_at: String,
}

pub fn prepare_database_folder(folder_path: &Path) -> AppResult<()> {
    if folder_path.exists() {
        if !folder_path.is_dir() {
            return Err(format!(
                "Selected database path is not a folder: {}",
                path_to_string(folder_path)
            ));
        }

        let mut entries = fs::read_dir(folder_path).map_err(|error| error.to_string())?;
        if entries.next().is_some() && !is_database_folder(folder_path)? {
            return Err(format!(
                "Selected folder is not empty: {}",
                path_to_string(folder_path)
            ));
        }
        return Ok(());
    }

    fs::create_dir_all(folder_path).map_err(|error| error.to_string())
}

pub fn is_database_folder(folder_path: &Path) -> AppResult<bool> {
    if !folder_path.exists() || !folder_path.is_dir() {
        return Ok(false);
    }

    if let Some(manifest) = read_database_manifest(folder_path)? {
        return Ok(folder_path.join(manifest.db_file).exists());
    }

    Ok(folder_path.join(DATABASE_FILE_NAME).exists())
}

pub fn resolve_database_file_path(
    folder_path: &Path,
    manifest: Option<&DatabaseManifest>,
) -> PathBuf {
    folder_path.join(
        manifest
            .map(|value| value.db_file.as_str())
            .unwrap_or(DATABASE_FILE_NAME),
    )
}

fn ensure_database_manifest(folder_path: &Path) -> AppResult<DatabaseManifest> {
    if let Some(existing) = read_database_manifest(folder_path)? {
        return Ok(existing);
    }

    let manifest = DatabaseManifest {
        format: "eod-chart-db".to_string(),
        version: 1,
        name: folder_path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("Database")
            .to_string(),
        db_file: DATABASE_FILE_NAME.to_string(),
        created_at: now_iso(),
    };
    let manifest_path = folder_path.join(DATABASE_MANIFEST_FILE);
    let serialized = serde_json::to_string_pretty(&manifest).map_err(|error| error.to_string())?;
    fs::write(manifest_path, serialized).map_err(|error| error.to_string())?;
    Ok(manifest)
}

pub fn read_database_manifest(folder_path: &Path) -> AppResult<Option<DatabaseManifest>> {
    let manifest_path = folder_path.join(DATABASE_MANIFEST_FILE);
    if !manifest_path.exists() {
        return Ok(None);
    }

    let raw = fs::read_to_string(manifest_path).map_err(|error| error.to_string())?;
    let parsed = serde_json::from_str::<DatabaseManifest>(&raw).ok();
    Ok(parsed.filter(|manifest| {
        manifest.format == "eod-chart-db"
            && manifest.version == 1
            && !manifest.db_file.trim().is_empty()
    }))
}

pub fn load_database_file_info(folder_path: &Path) -> AppResult<(Option<String>, PathBuf)> {
    let manifest = read_database_manifest(folder_path)?;
    let database_file_path = resolve_database_file_path(folder_path, manifest.as_ref());
    Ok((manifest.map(|value| value.name), database_file_path))
}

pub fn open_connection_for_folder(
    folder_path: &Path,
    create_if_missing: bool,
) -> AppResult<Connection> {
    if create_if_missing {
        let (_, path) = load_database_file_info(folder_path)?;
        if !path.try_exists().map_err(|error| error.to_string())? {
            return prepare_database_at(folder_path, true, None);
        }
    }
    let connection = open_database_file(folder_path, false)?;
    configure_database_connection(&connection)?;
    Ok(connection)
}

pub fn prepare_database_at(
    folder_path: &Path,
    allow_create: bool,
    requested_mode: Option<PriceStorageMode>,
) -> AppResult<Connection> {
    database_use::CanonicalAccess::for_database(folder_path)?.run_schema_preparation(
        || {
            let (_, database_file) = load_database_file_info(folder_path)?;
            let creating = allow_create
                && !database_file
                    .try_exists()
                    .map_err(|error| error.to_string())?;
            Ok((open_database_file(folder_path, creating)?, creating))
        },
        |(connection, creating)| {
            prepare_database_connection(&connection)?;
            if creating && requested_mode == Some(PriceStorageMode::Binary) {
                set_price_storage_mode(&connection, PriceStorageMode::Binary)?;
            }
            Ok(connection)
        },
    )
}

pub fn open_database_file(folder_path: &Path, allow_create: bool) -> AppResult<Connection> {
    let manifest = if allow_create {
        Some(ensure_database_manifest(folder_path)?)
    } else {
        read_database_manifest(folder_path)?
    };
    let path = resolve_database_file_path(folder_path, manifest.as_ref());
    if !allow_create && !path.exists() {
        return Err(format!(
            "Database file does not exist: {}",
            path_to_string(&path)
        ));
    }
    let mut flags = OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    if allow_create {
        flags |= OpenFlags::SQLITE_OPEN_CREATE;
    }
    Connection::open_with_flags(path, flags).map_err(|error| error.to_string())
}

pub fn open_read_only_connection_for_folder(folder_path: &Path) -> AppResult<Connection> {
    let (_, file) = load_database_file_info(folder_path)?;
    if !file.exists() {
        return Err(format!(
            "Database file does not exist: {}",
            path_to_string(&file)
        ));
    }
    open_read_only_sqlite(&file, "")
}

fn open_read_only_sqlite(database_file_path: &Path, uri_options: &str) -> AppResult<Connection> {
    let uri_path = encode_sqlite_uri_path(database_file_path);
    let connection = Connection::open_with_flags(
        format!("file:{uri_path}?mode=ro{uri_options}"),
        OpenFlags::SQLITE_OPEN_READ_ONLY
            | OpenFlags::SQLITE_OPEN_URI
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| error.to_string())?;
    connection
        .pragma_update(None, "query_only", true)
        .map_err(|error| error.to_string())?;
    let query_only = connection
        .query_row("PRAGMA query_only", [], |row| row.get::<_, i64>(0))
        .map_err(|error| error.to_string())?;
    if query_only != 1 {
        return Err("Unable to verify the read-only database connection.".to_string());
    }
    Ok(connection)
}

fn encode_sqlite_uri_path(path: &Path) -> String {
    let normalized = path_to_string(path).replace('\\', "/");
    let mut encoded = String::with_capacity(normalized.len());
    for byte in normalized.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~' | b'/' | b':') {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// For the WP-02 acceptance build: opens a database that nothing may write meanwhile.
#[cfg(all(windows, feature = "wp02-acceptance"))]
pub fn open_wp02_acceptance_connection(folder_path: &Path) -> AppResult<(fs::File, Connection)> {
    use std::os::windows::fs::OpenOptionsExt;
    use windows::Win32::Storage::FileSystem::FILE_SHARE_READ;

    let (_, file) = load_database_file_info(folder_path)?;
    // Holding this handle prevents SQLite writers and file replacement until the
    // immutable reader is closed. A canonical read lease must already be held.
    let guard = fs::OpenOptions::new()
        .read(true)
        .share_mode(FILE_SHARE_READ.0)
        .open(&file)
        .map_err(|error| format!("WP-02 needs a quiescent database: {error}"))?;
    if database_use::CanonicalAccess::has_file_reparse_point(&file)? {
        return Err("WP-02 requires the canonical SQLite filename.".into());
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let mut sidecar = file.as_os_str().to_owned();
        sidecar.push(suffix);
        match fs::symlink_metadata(PathBuf::from(sidecar)) {
            Ok(_) => {
                return Err(format!(
                    "WP-02 needs a clean database with no {suffix} sidecar."
                ));
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => return Err(format!("WP-02 could not inspect {suffix}: {error}")),
        }
    }
    let connection = open_read_only_sqlite(&file, "&immutable=1")?;
    Ok((guard, connection))
}
