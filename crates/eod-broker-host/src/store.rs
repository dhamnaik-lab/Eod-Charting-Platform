//! The brokers the user approved, and their switches.
//!
//! ```text
//! <root>/brokers.json      what is approved and what is switched on
//! <root>/installed/<id>/   the plugin's files, as they were approved
//! <root>/data/<id>/        where the program may keep files of its own
//! <root>/locks/<id>        held while the broker runs or is changed
//! <root>/logins/<id>.login the saved login, encrypted (see `logins.rs`)
//! <root>/work/             half-finished copies; emptied by the next change
//! ```
//!
//! Everything starts switched off. This part knows nothing of logins.

use std::collections::BTreeMap;
use std::fs::{self, File};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use eod_plugin_sdk::broker::{is_broker_id, BrokerManifestV1};
use serde::{Deserialize, Serialize};

use crate::files::{delete_folder, lock_file, patiently};
use crate::package::BrokerPackage;

const STATE_VERSION: u32 = 1;
const NOT_INSTALLED: &str = "This broker is not installed.";
const CHANGED: &str =
    "Its files have changed since you approved it. Add it again if you expected this.";

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct State {
    version: u32,
    /// The switch of the whole section.
    on: bool,
    brokers: BTreeMap<String, Entry>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Entry {
    fingerprint: String,
    enabled: bool,
}

impl Default for State {
    fn default() -> Self {
        Self {
            version: STATE_VERSION,
            on: false,
            brokers: BTreeMap::new(),
        }
    }
}

/// One broker as the list shows it.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledBroker {
    pub id: String,
    /// Missing when `broker.json` cannot be read any more.
    pub manifest: Option<BrokerManifestV1>,
    /// The fingerprint the user approved.
    pub fingerprint: String,
    pub enabled: bool,
    /// Why it cannot be used. It counts as switched off then.
    pub problem: Option<String>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrokerList {
    pub on: bool,
    pub brokers: Vec<InstalledBroker>,
}

/// A broker that may be started now: approved, unchanged and switched on.
/// Only [`BrokerStore::open`] makes one.
#[derive(Debug)]
pub struct ApprovedBroker {
    pub(crate) package: BrokerPackage,
    pub(crate) data_folder: PathBuf,
    pub(crate) lock: PathBuf,
}

impl ApprovedBroker {
    pub fn manifest(&self) -> &BrokerManifestV1 {
        self.package.manifest()
    }
}

pub struct BrokerStore {
    root: PathBuf,
}

impl BrokerStore {
    /// `root` is a folder of this user only. It is made when it is needed.
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    /// Reads the list. A broker with a problem does not affect the others.
    pub fn list(&self) -> Result<BrokerList, String> {
        let state = self.read_state()?;
        let brokers = state
            .brokers
            .iter()
            .map(|(id, entry)| self.describe(id, entry))
            .collect();
        Ok(BrokerList {
            on: state.on,
            brokers,
        })
    }

    /// The approved broker with this id, whatever its switches say.
    pub fn get(&self, id: &str) -> Result<Option<InstalledBroker>, String> {
        let state = self.read_state()?;
        Ok(state.brokers.get(id).map(|entry| self.describe(id, entry)))
    }

    /// Installs what the user was shown and approved, switched off. It takes
    /// the place of an installed broker with the same id.
    ///
    /// `shown` was read from the folder the user picked. When the files are
    /// not the ones that were shown any more, nothing is installed.
    pub fn install(&self, shown: &BrokerPackage) -> Result<InstalledBroker, String> {
        let _lock = self.lock()?;
        let failed = |error: std::io::Error| format!("The broker could not be installed: {error}");
        let id = shown.manifest().id.as_str();
        let _stopped = self.while_stopped(id)?;
        let mut state = self.read_state()?;
        let copy = self.work_folder("new");
        copy_files(shown, &copy).map_err(failed)?;
        let copied = BrokerPackage::read(&copy)?;
        if copied.fingerprint() != shown.fingerprint() {
            let _ = delete_folder(&copy);
            return Err(
                "The plugin's files changed while it was being installed. Nothing was installed."
                    .to_string(),
            );
        }

        let place = self.installed(id);
        let previous = self.work_folder("old");
        fs::create_dir_all(self.root.join("installed")).map_err(failed)?;
        let replaced = match patiently(|| fs::rename(&place, &previous)) {
            Ok(()) => true,
            Err(error) if error.kind() == ErrorKind::NotFound => false,
            Err(error) => {
                let _ = delete_folder(&copy);
                return Err(failed(error));
            }
        };
        let entry = Entry {
            fingerprint: shown.fingerprint().to_string(),
            enabled: false,
        };
        state.brokers.insert(id.to_string(), entry.clone());
        let done = patiently(|| fs::rename(&copy, &place))
            .map_err(failed)
            .and_then(|()| self.write_state(&state));
        if let Err(problem) = done {
            // Back to what was there before. If this fails too, the
            // fingerprint does not match and the broker is not started.
            let _ = delete_folder(&place);
            if replaced {
                let _ = fs::rename(&previous, &place);
            }
            return Err(problem);
        }
        let _ = delete_folder(&previous);
        Ok(self.describe(id, &entry))
    }

    /// Switches the whole section on or off. The caller stops running brokers.
    pub fn set_on(&self, on: bool) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut state = self.read_state()?;
        state.on = on;
        self.write_state(&state)
    }

    /// Switches one broker on or off. One with a problem cannot be switched on.
    pub fn set_enabled(&self, id: &str, enabled: bool) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut state = self.read_state()?;
        let entry = state.brokers.get_mut(id).ok_or(NOT_INSTALLED)?;
        if enabled {
            self.approved_package(id, &entry.fingerprint)?;
        }
        entry.enabled = enabled;
        self.write_state(&state)
    }

    /// Removes a broker and the files its program kept.
    pub fn remove(&self, id: &str) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut state = self.read_state()?;
        if !is_broker_id(id) || !state.brokers.contains_key(id) {
            return Err(NOT_INSTALLED.to_string());
        }
        let _stopped = self.while_stopped(id)?;
        // Moved away first. If that fails, nothing has changed yet.
        let gone = self.work_folder("gone");
        match patiently(|| fs::rename(self.installed(id), &gone)) {
            Ok(()) => {}
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => {
                return Err(format!("The broker could not be removed: {error}"));
            }
        }
        state.brokers.remove(id);
        if let Err(problem) = self.write_state(&state) {
            let _ = fs::rename(&gone, self.installed(id));
            return Err(problem);
        }
        // What cannot be deleted now is in the work folder and never started.
        let _ = delete_folder(&gone);
        delete_folder(&self.data(id)).map_err(|error| {
            format!("The broker is removed, but some of its own files are left: {error}")
        })
    }

    /// Checks everything once more and gives the broker free to be started.
    pub fn open(&self, id: &str) -> Result<ApprovedBroker, String> {
        let state = self.read_state()?;
        let entry = state.brokers.get(id).ok_or(NOT_INSTALLED)?;
        if !state.on {
            return Err("Brokers are switched off.".to_string());
        }
        if !entry.enabled {
            return Err("This broker is switched off.".to_string());
        }
        let package = self.approved_package(id, &entry.fingerprint)?;
        let data_folder = self.data(id);
        fs::create_dir_all(&data_folder)
            .map_err(|error| format!("The broker's folder could not be made: {error}"))?;
        Ok(ApprovedBroker {
            package,
            data_folder,
            lock: self.lock_path(id),
        })
    }

    fn approved_package(&self, id: &str, fingerprint: &str) -> Result<BrokerPackage, String> {
        let place = self.installed(id);
        if !place.is_dir() {
            return Err("Its files are missing. Add it again.".to_string());
        }
        let package = BrokerPackage::read(&place)?;
        if package.fingerprint() != fingerprint || package.manifest().id != id {
            return Err(CHANGED.to_string());
        }
        Ok(package)
    }

    fn describe(&self, id: &str, entry: &Entry) -> InstalledBroker {
        let (manifest, problem) = match self.approved_package(id, &entry.fingerprint) {
            Ok(package) => (Some(package.manifest().clone()), None),
            Err(problem) => (
                BrokerPackage::read(&self.installed(id))
                    .ok()
                    .map(|package| package.manifest().clone()),
                Some(problem),
            ),
        };
        InstalledBroker {
            id: id.to_string(),
            manifest,
            fingerprint: entry.fingerprint.clone(),
            enabled: entry.enabled && problem.is_none(),
            problem,
        }
    }

    fn installed(&self, id: &str) -> PathBuf {
        self.root.join("installed").join(id)
    }

    fn data(&self, id: &str) -> PathBuf {
        self.root.join("data").join(id)
    }

    /// A name in the work folder that is not in use.
    fn work_folder(&self, what: &str) -> PathBuf {
        static COUNT: AtomicU64 = AtomicU64::new(0);
        let count = COUNT.fetch_add(1, Ordering::Relaxed);
        self.root
            .join("work")
            .join(format!("{what}-{}-{count}", std::process::id()))
    }

    /// Lets one change happen at a time, also between two windows of the app,
    /// and clears what an interrupted change left behind.
    fn lock(&self) -> Result<File, String> {
        let failed = |error: std::io::Error| format!("The broker folder cannot be used: {error}");
        let lock = lock_file(&self.root.join("brokers.lock"))
            .map_err(failed)?
            .ok_or("Brokers are being changed already. Try again in a moment.")?;
        let work = self.root.join("work");
        let _ = delete_folder(&work);
        fs::create_dir_all(&work).map_err(failed)?;
        Ok(lock)
    }

    fn lock_path(&self, id: &str) -> PathBuf {
        self.root.join("locks").join(id)
    }

    /// Makes sure that the broker does not run, and cannot start meanwhile.
    /// The system itself lets the folder of a running program be moved.
    fn while_stopped(&self, id: &str) -> Result<File, String> {
        lock_file(&self.lock_path(id))
            .map_err(|error| format!("The broker folder cannot be used: {error}"))?
            .ok_or_else(|| "This broker is running. Stop it first.".to_string())
    }

    fn state_path(&self) -> PathBuf {
        self.root.join("brokers.json")
    }

    fn read_state(&self) -> Result<State, String> {
        let path = self.state_path();
        let unreadable = |error: String| {
            format!(
                "The list of approved brokers cannot be read, so no broker is used. Check or delete {}, then add your brokers again. ({error})",
                path.display()
            )
        };
        let text = match patiently(|| fs::read_to_string(&path)) {
            Ok(text) => text,
            Err(error) if error.kind() == ErrorKind::NotFound => return Ok(State::default()),
            Err(error) => return Err(unreadable(error.to_string())),
        };
        let state: State =
            serde_json::from_str(&text).map_err(|error| unreadable(error.to_string()))?;
        if state.version != STATE_VERSION {
            return Err(unreadable(format!("its version is {}", state.version)));
        }
        if let Some(id) = state.brokers.keys().find(|id| !is_broker_id(id)) {
            return Err(unreadable(format!("{id:?} is no id of a broker")));
        }
        Ok(state)
    }

    fn write_state(&self, state: &State) -> Result<(), String> {
        let failed = |error: String| format!("The list of brokers could not be saved: {error}");
        let text =
            serde_json::to_string_pretty(state).map_err(|error| failed(error.to_string()))?;
        let new = self.root.join("brokers.json.new");
        let write = || -> std::io::Result<()> {
            let mut file = File::create(&new)?;
            file.write_all(text.as_bytes())?;
            file.sync_all()?;
            drop(file);
            patiently(|| fs::rename(&new, self.state_path()))
        };
        write().map_err(|error| failed(error.to_string()))
    }
}

fn copy_files(package: &BrokerPackage, target: &Path) -> std::io::Result<()> {
    fs::create_dir_all(target)?;
    for file in package.files() {
        let to = target.join(file);
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::copy(package.folder().join(file), to)?;
    }
    Ok(())
}
