//! The saved logins, one file for each broker.
//!
//! On Windows a file is encrypted for the signed-in Windows user, together
//! with the id of its broker, so that it is of no use under another name.
//! Elsewhere nothing is written: a login is kept in memory until the app is
//! closed.
//!
//! No error here repeats a name or a value of a login.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::PathBuf;
use std::sync::{Mutex, PoisonError};

use eod_plugin_sdk::broker::{BrokerSecretV1, BrokerValuesV1};
use serde::{Deserialize, Serialize};

use crate::files::patiently;

const FILE_VERSION: u32 = 1;
/// A login is a few keys. More than this is not one.
const MAX_VALUES: usize = 32;
const MAX_BYTES: usize = 128 * 1024;

/// Whether something of a login is kept for a broker.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokerLoginKept {
    Nothing,
    /// In a file, encrypted.
    Saved,
    /// In memory only.
    UntilClosed,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    version: u32,
    values: BrokerValuesV1,
}

pub(crate) struct LoginStore {
    folder: PathBuf,
    /// Whether logins are written to files.
    writes: bool,
    memory: Mutex<BTreeMap<String, BrokerValuesV1>>,
}

impl LoginStore {
    pub(crate) fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            writes: cfg!(windows),
            memory: Mutex::default(),
        }
    }

    pub(crate) fn writes(&self) -> bool {
        self.writes
    }

    pub(crate) fn kept(&self, id: &str) -> BrokerLoginKept {
        if self.writes {
            if self.path(id).is_file() {
                return BrokerLoginKept::Saved;
            }
        } else if self.memory().contains_key(id) {
            return BrokerLoginKept::UntilClosed;
        }
        BrokerLoginKept::Nothing
    }

    /// What is kept for a broker. Nothing kept is an empty login.
    pub(crate) fn read(&self, id: &str) -> Result<BrokerValuesV1, String> {
        if !self.writes {
            return Ok(self.memory().get(id).cloned().unwrap_or_default());
        }
        let unreadable = || "The saved login cannot be read.".to_string();
        let encrypted = match patiently(|| fs::read(self.path(id))) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(BTreeMap::new()),
            Err(_) => return Err(unreadable()),
        };
        let plain = protection::decrypt(&encrypted, &purpose(id)).map_err(|_| unreadable())?;
        // What serde says could hold a part of the login.
        let content: Content = serde_json::from_slice(&plain).map_err(|_| unreadable())?;
        if content.version != FILE_VERSION {
            return Err(unreadable());
        }
        Ok(content.values)
    }

    /// Keeps a login in the place of the one before. An empty one is none.
    pub(crate) fn write(&self, id: &str, values: &BrokerValuesV1) -> Result<(), String> {
        if values.is_empty() {
            return self.forget(id);
        }
        let bytes = |(name, value): (&String, &BrokerSecretV1)| name.len() + value.reveal().len();
        if values.len() > MAX_VALUES || values.iter().map(bytes).sum::<usize>() > MAX_BYTES {
            return Err("The broker wants to keep more than a login.".to_string());
        }
        if !self.writes {
            self.memory().insert(id.to_string(), values.clone());
            return Ok(());
        }
        let plain = serde_json::to_vec(&Content {
            version: FILE_VERSION,
            values: values.clone(),
        })
        .map_err(|_| "The login could not be saved.".to_string())?;
        let failed = |error: String| format!("The login could not be saved: {error}");
        let encrypted = protection::encrypt(&plain, &purpose(id)).map_err(failed)?;
        let new = self.folder.join(format!("{id}.login.new"));
        let write = || -> std::io::Result<()> {
            fs::create_dir_all(&self.folder)?;
            let mut file = File::create(&new)?;
            file.write_all(&encrypted)?;
            file.sync_all()?;
            drop(file);
            patiently(|| fs::rename(&new, self.path(id)))
        };
        write().map_err(|error| failed(error.to_string()))
    }

    pub(crate) fn forget(&self, id: &str) -> Result<(), String> {
        self.memory().remove(id);
        match patiently(|| fs::remove_file(self.path(id))) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                Err(format!("The saved login could not be deleted: {error}"))
            }
            _ => Ok(()),
        }
    }

    fn path(&self, id: &str) -> PathBuf {
        self.folder.join(format!("{id}.login"))
    }

    fn memory(&self) -> std::sync::MutexGuard<'_, BTreeMap<String, BrokerValuesV1>> {
        self.memory.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Goes into the encryption, so that a login opens only for its own broker.
fn purpose(id: &str) -> Vec<u8> {
    format!("EOD Chart broker login 1 {id}").into_bytes()
}

/// Windows data protection. The key belongs to the Windows user and is kept
/// by Windows.
#[cfg(windows)]
mod protection {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{LocalFree, HLOCAL};
    use windows::Win32::Security::Cryptography::{
        CryptProtectData, CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };

    fn blob(bytes: &[u8]) -> Result<CRYPT_INTEGER_BLOB, String> {
        Ok(CRYPT_INTEGER_BLOB {
            cbData: u32::try_from(bytes.len()).map_err(|_| "It is too long.".to_string())?,
            // Windows only reads it.
            pbData: bytes.as_ptr().cast_mut(),
        })
    }

    /// Copies what Windows made, clears it and gives its memory back.
    fn take(made: CRYPT_INTEGER_BLOB) -> Vec<u8> {
        if made.pbData.is_null() {
            return Vec::new();
        }
        // SAFETY: after a success, `made` is a block of `cbData` bytes that
        // Windows allocated with LocalAlloc and that nobody else has.
        unsafe {
            let bytes = std::slice::from_raw_parts_mut(made.pbData, made.cbData as usize);
            let copy = bytes.to_vec();
            bytes.fill(0);
            LocalFree(Some(HLOCAL(made.pbData.cast())));
            copy
        }
    }

    pub(super) fn encrypt(plain: &[u8], purpose: &[u8]) -> Result<Vec<u8>, String> {
        let (plain, purpose) = (blob(plain)?, blob(purpose)?);
        let mut made = CRYPT_INTEGER_BLOB::default();
        // SAFETY: both inputs outlive the call, and `made` is ours to fill.
        unsafe {
            CryptProtectData(
                &plain,
                PCWSTR::null(),
                Some(&purpose),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut made,
            )
        }
        .map_err(|error| error.message())?;
        Ok(take(made))
    }

    pub(super) fn decrypt(encrypted: &[u8], purpose: &[u8]) -> Result<Vec<u8>, String> {
        let (encrypted, purpose) = (blob(encrypted)?, blob(purpose)?);
        let mut made = CRYPT_INTEGER_BLOB::default();
        // SAFETY: both inputs outlive the call, and `made` is ours to fill.
        unsafe {
            CryptUnprotectData(
                &encrypted,
                None,
                Some(&purpose),
                None,
                None,
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut made,
            )
        }
        .map_err(|error| error.message())?;
        Ok(take(made))
    }
}

/// Never reached: [`LoginStore`] writes no file here.
#[cfg(not(windows))]
mod protection {
    const NONE: &str = "Logins are not saved on this system.";

    pub(super) fn encrypt(_plain: &[u8], _purpose: &[u8]) -> Result<Vec<u8>, String> {
        Err(NONE.to_string())
    }

    pub(super) fn decrypt(_encrypted: &[u8], _purpose: &[u8]) -> Result<Vec<u8>, String> {
        Err(NONE.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn login(key: &str) -> BrokerValuesV1 {
        BTreeMap::from([("key".to_string(), BrokerSecretV1::new(key))])
    }

    #[test]
    fn without_encryption_nothing_is_written() {
        let folder = TempDir::new().unwrap();
        let mut store = LoginStore::new(folder.path().join("logins"));
        store.writes = false;
        assert_eq!(store.kept("one"), BrokerLoginKept::Nothing);
        store.write("one", &login("hidden-4711")).unwrap();
        assert_eq!(store.kept("one"), BrokerLoginKept::UntilClosed);
        assert_eq!(store.read("one").unwrap(), login("hidden-4711"));
        assert!(store.read("two").unwrap().is_empty());
        assert!(!folder.path().join("logins").exists());
        store.forget("one").unwrap();
        assert_eq!(store.kept("one"), BrokerLoginKept::Nothing);
    }

    #[cfg(windows)]
    #[test]
    fn a_file_is_encrypted_and_opens_only_for_its_own_broker() {
        let folder = TempDir::new().unwrap();
        let store = LoginStore::new(folder.path().join("logins"));
        assert!(store.read("one").unwrap().is_empty());
        store.write("one", &login("hidden-4711")).unwrap();
        assert_eq!(store.kept("one"), BrokerLoginKept::Saved);
        assert_eq!(store.read("one").unwrap(), login("hidden-4711"));

        let bytes = fs::read(store.path("one")).unwrap();
        for text in ["hidden-4711", "key", "values"] {
            assert!(!bytes
                .windows(text.len())
                .any(|part| part == text.as_bytes()));
        }
        // The same file under the name of another broker.
        fs::copy(store.path("one"), store.path("two")).unwrap();
        assert!(store.read("two").unwrap_err().contains("cannot be read"));
        fs::write(store.path("one"), "hidden-4711").unwrap();
        assert!(!store.read("one").unwrap_err().contains("4711"));

        store.write("one", &BTreeMap::new()).unwrap();
        assert_eq!(store.kept("one"), BrokerLoginKept::Nothing);
        store.forget("one").unwrap();
    }

    #[test]
    fn more_than_a_login_is_not_kept() {
        let folder = TempDir::new().unwrap();
        let store = LoginStore::new(folder.path().join("logins"));
        assert!(store.write("one", &login(&"x".repeat(MAX_BYTES))).is_err());
        assert_eq!(store.kept("one"), BrokerLoginKept::Nothing);
    }
}
