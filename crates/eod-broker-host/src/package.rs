//! A plugin folder that was read but not run.

use std::fs::{self, File};
use std::io::Read;
use std::path::{Path, PathBuf};

use eod_plugin_sdk::broker::{BrokerManifestV1, BROKER_MANIFEST_NAME};
use sha2::{Digest, Sha256};

use crate::files::is_link;

const MAX_FILES: usize = 2_000;
const MAX_BYTES: u64 = 500 * 1024 * 1024;
const MAX_MANIFEST_BYTES: u64 = 64 * 1024;
const MAX_FOLDERS_DEEP: usize = 16;

/// The manifest of a plugin folder and a fingerprint of every file in it.
#[derive(Clone, Debug)]
pub struct BrokerPackage {
    folder: PathBuf,
    manifest: BrokerManifestV1,
    files: Vec<String>,
    fingerprint: String,
}

impl BrokerPackage {
    pub fn read(folder: &Path) -> Result<Self, String> {
        let metadata = fs::symlink_metadata(folder)
            .map_err(|error| format!("The folder could not be read: {error}"))?;
        if is_link(&metadata) || !metadata.is_dir() {
            return Err("Choose the plugin's own folder, not a file or a link.".to_string());
        }
        let manifest_path = folder.join(BROKER_MANIFEST_NAME);
        match fs::symlink_metadata(&manifest_path) {
            Ok(metadata) if metadata.is_file() && !is_link(&metadata) => {
                if metadata.len() > MAX_MANIFEST_BYTES {
                    return Err(format!("{BROKER_MANIFEST_NAME} is too long."));
                }
            }
            _ => {
                return Err(format!(
                    "This is not a broker plugin folder: it has no {BROKER_MANIFEST_NAME}."
                ))
            }
        }
        let files = list_files(folder)?;
        let (fingerprint, manifest_bytes) = fingerprint(folder, &files)?;
        // The manifest is read from the same bytes that the fingerprint covers.
        let manifest = String::from_utf8(manifest_bytes)
            .map_err(|_| format!("{BROKER_MANIFEST_NAME} is not a text file."))
            .and_then(|text| BrokerManifestV1::parse(&text))?;
        let program = manifest
            .program_here()
            .ok_or_else(|| "This plugin has no program for this system.".to_string())?;
        if !files.iter().any(|file| file == program) {
            return Err(format!(
                "The program {program:?} that {BROKER_MANIFEST_NAME} names is not in the folder."
            ));
        }
        Ok(Self {
            folder: folder.to_path_buf(),
            manifest,
            files,
            fingerprint,
        })
    }

    pub fn folder(&self) -> &Path {
        &self.folder
    }

    pub fn manifest(&self) -> &BrokerManifestV1 {
        &self.manifest
    }

    /// Every file, relative to the folder and with forward slashes.
    pub fn files(&self) -> &[String] {
        &self.files
    }

    /// SHA-256 over the name and the content of every file. It changes when a
    /// file changes, is added or is gone.
    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }

    pub(crate) fn program(&self) -> PathBuf {
        // `read` refuses a folder without a program for this system.
        self.folder
            .join(self.manifest.program_here().unwrap_or_default())
    }
}

fn list_files(folder: &Path) -> Result<Vec<String>, String> {
    let unreadable = |error: std::io::Error| format!("The folder could not be read: {error}");
    let mut files = Vec::new();
    let mut bytes = 0_u64;
    let mut waiting = vec![(folder.to_path_buf(), String::new(), 0)];
    let mut entries_seen = 0;
    while let Some((path, prefix, depth)) = waiting.pop() {
        if depth > MAX_FOLDERS_DEEP {
            return Err("The plugin has too many folders inside each other.".to_string());
        }
        for entry in fs::read_dir(&path).map_err(unreadable)? {
            let entry = entry.map_err(unreadable)?;
            entries_seen += 1;
            if entries_seen > MAX_FILES {
                return Err(format!("The plugin has more than {MAX_FILES} files."));
            }
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| "The plugin has a file whose name cannot be read.".to_string())?;
            let metadata = fs::symlink_metadata(entry.path()).map_err(unreadable)?;
            let relative = format!("{prefix}{name}");
            if is_link(&metadata) {
                return Err(format!(
                    "The plugin contains a link, {relative:?}. Copy the real file instead."
                ));
            }
            if metadata.is_dir() {
                waiting.push((entry.path(), format!("{relative}/"), depth + 1));
            } else if metadata.is_file() {
                bytes += metadata.len();
                if bytes > MAX_BYTES {
                    return Err("The plugin is larger than 500 MB.".to_string());
                }
                files.push(relative);
            } else {
                return Err(format!(
                    "The plugin contains {relative:?}, which is no file."
                ));
            }
        }
    }
    files.sort_unstable();
    Ok(files)
}

fn fingerprint(folder: &Path, files: &[String]) -> Result<(String, Vec<u8>), String> {
    let mut all = Sha256::new();
    let mut manifest = Vec::new();
    let mut buffer = vec![0; 64 * 1024];
    for file in files {
        let failed = |error: std::io::Error| format!("{file:?} could not be read: {error}");
        let mut reader = File::open(folder.join(file)).map_err(failed)?;
        let mut content = Sha256::new();
        loop {
            let read = reader.read(&mut buffer).map_err(failed)?;
            if read == 0 {
                break;
            }
            content.update(&buffer[..read]);
            if file == BROKER_MANIFEST_NAME {
                manifest.extend_from_slice(&buffer[..read]);
                if manifest.len() as u64 > MAX_MANIFEST_BYTES {
                    return Err(format!("{BROKER_MANIFEST_NAME} is too long."));
                }
            }
        }
        // The length keeps a name and a content from running into each other.
        all.update((file.len() as u64).to_le_bytes());
        all.update(file.as_bytes());
        all.update(content.finalize());
    }
    let text = all.finalize().iter().map(|b| format!("{b:02x}")).collect();
    Ok((text, manifest))
}
