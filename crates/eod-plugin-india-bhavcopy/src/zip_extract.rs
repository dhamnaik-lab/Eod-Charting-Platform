//! Pure ZIP archive CSV/TXT extraction with bounded entry-size protection.

use std::io::{Cursor, Read};
use zip::ZipArchive;

pub const MAX_BHAVCOPY_ZIP_ENTRY_BYTES: u64 = 128 * 1024 * 1024;

pub fn extract_first_csv_from_zip(buffer: &[u8]) -> Result<Option<Vec<u8>>, String> {
    let mut archive = match ZipArchive::new(Cursor::new(buffer)) {
        Ok(archive) => archive,
        Err(_) => return Ok(None),
    };

    for index in 0..archive.len() {
        let file = archive.by_index(index).map_err(|error| error.to_string())?;
        let raw_name = file
            .name()
            .map_err(|error| format!("Invalid ZIP entry name: {error}"))?
            .into_owned();
        if file.enclosed_name().is_none() {
            return Err(format!(
                "ZIP archive contains an unsafe entry path: {raw_name}"
            ));
        }
        if file.is_symlink() {
            return Err(format!(
                "ZIP archive contains a symbolic link entry: {raw_name}"
            ));
        }
        if file.is_dir() {
            continue;
        }
        let lower_name = raw_name.to_ascii_lowercase();
        if !(lower_name.ends_with(".csv") || lower_name.ends_with(".txt")) {
            continue;
        }
        if file.size() > MAX_BHAVCOPY_ZIP_ENTRY_BYTES {
            return Err(format!(
                "ZIP entry {raw_name} exceeds the 128 MB safety limit ({} bytes).",
                file.size()
            ));
        }
        let mut extracted = Vec::with_capacity((file.size() as usize).min(16 * 1024 * 1024));
        file.take(MAX_BHAVCOPY_ZIP_ENTRY_BYTES + 1)
            .read_to_end(&mut extracted)
            .map_err(|error| error.to_string())?;
        if extracted.len() as u64 > MAX_BHAVCOPY_ZIP_ENTRY_BYTES {
            return Err("ZIP entry exceeded the 128 MB safety limit while extracting.".to_string());
        }
        return Ok(Some(extracted));
    }

    Ok(None)
}
