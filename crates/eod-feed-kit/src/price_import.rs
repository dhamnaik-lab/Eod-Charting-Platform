//! The import of daily bars, as a feed sees it.
//!
//! The app keeps the locks, the recovery journal and every write to a price file. The feed
//! decides which bars may be written, and says what happens. So an import that was
//! interrupted is finished the same way, whatever the feed does.

use crate::bars::BarBatchFile;
use std::collections::BTreeSet;

/// What the journal records about the request behind an import.
pub struct ImportRequest {
    pub mode: String,
    pub requested_start_date: String,
    pub requested_end_date: String,
    pub selected_exchanges: Vec<String>,
    pub excluded_series: Vec<String>,
    pub download_workers: u32,
}

impl ImportRequest {
    /// For a batch without download settings: the dates and exchanges that it holds.
    pub fn from_files(mode: &str, parsed_files: &[BarBatchFile]) -> Result<Self, String> {
        let dates = parsed_files.iter().map(|file| &file.trade_date);
        let start = dates
            .clone()
            .min()
            .ok_or("Cannot prepare an empty recovery journal.")?;
        let end = dates.max().unwrap_or(start);
        let exchanges = parsed_files
            .iter()
            .map(|file| file.exchange.clone())
            .collect::<BTreeSet<_>>();
        Ok(Self {
            mode: mode.to_owned(),
            requested_start_date: start.clone(),
            requested_end_date: end.clone(),
            selected_exchanges: exchanges.into_iter().collect(),
            excluded_series: Vec::new(),
            download_workers: 1,
        })
    }
}

/// What one file of a batch added to the price store.
pub struct BarFileResult {
    pub rows_inserted: usize,
    /// Records written over an existing date (binary store).
    pub rows_replaced: usize,
    pub max_volume: u64,
}

/// A line about an import: the summary for the window, and more for the log.
pub struct ImportNote {
    pub summary: String,
    pub detail: String,
    pub warning: bool,
}

/// What the journal holds before the first price is written.
pub struct JournalFacts {
    pub session: String,
    pub rows: usize,
    pub sha256: String,
    /// How many price files were known well enough not to be read again.
    pub baseline: ImportNote,
    /// How the known state of the files compares with the files. Only when it matters.
    pub shadow: Option<ImportNote>,
}

/// When a changed price file must be safe on the disk.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Durability {
    /// Before the write returns.
    Immediate,
    /// A bar added at the end of a file may wait for the checkpoint. Until then the
    /// journal holds it.
    AtCheckpoint,
}

/// What a write did. The texts are for the window and the log.
pub struct WriteReport {
    /// One result for each file of the batch, in its order.
    pub files: Vec<BarFileResult>,
    /// Price files that could not be written. An import with one never finishes.
    pub errors: usize,
    /// Changed files that wait for the checkpoint.
    pub deferred_syncs: usize,
    pub parsed_jobs: usize,
    pub parsed_rows: usize,
    pub timings: String,
    /// Rows with the same symbol and date, if there are any.
    pub repeated_rows: Option<String>,
    pub changes: String,
    pub paths: String,
    pub fast_appends: ImportNote,
    pub write_detail: String,
}

/// The right to write the prices of one database. Nobody else can while it lives.
pub trait ImportLease {
    /// Writes the bars into the journal. No price file changes yet.
    fn journal<'a>(
        &'a self,
        files: &[BarBatchFile],
        request: ImportRequest,
    ) -> Result<Box<dyn JournaledImport + 'a>, String>;
}

/// An import whose bars are in the journal: `begin`, `write`, `finish`, `remove`.
pub trait JournaledImport {
    fn facts(&self) -> &JournalFacts;

    /// From here on an interruption is repaired from the journal.
    fn begin(&mut self) -> Result<(), String>;

    /// Writes the rows that `masks` keeps, one mask for each file and one flag for each
    /// of its rows.
    fn write(
        &mut self,
        files: &[BarBatchFile],
        masks: &[Vec<bool>],
        durability: Durability,
    ) -> Result<WriteReport, String>;

    /// True when everything is safe on the disk. Otherwise the journal stays, and the
    /// next checkpoint finishes the import.
    fn finish(&mut self) -> Result<bool, String>;

    /// Deletes the journal of an import that is safe on the disk, and of no other.
    fn remove(&mut self) -> Result<(), String>;

    /// Notes in the journal why the import failed. It stays, for the recovery.
    fn fail(&mut self, error: &str);
}

/// How long a checkpoint took.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct CheckpointTelemetry {
    pub files: usize,
    pub workers: usize,
    pub verification_us: u128,
    pub sync_us: u128,
    pub publication_us: u128,
    pub sync_p50_us: u128,
    pub sync_p95_us: u128,
    pub sync_max_us: u128,
}

/// One file of an import that was written again from its journal.
pub struct ReplayedFile {
    pub exchange: String,
    pub trade_date: String,
    /// Rows of this file in the journal.
    pub journal_rows: usize,
    /// Rows of this file that the feed let through now.
    pub rows: usize,
    pub max_volume: u64,
}

/// What the app does with the imports that an interruption or a later checkpoint left.
pub enum RecoveryStep<'a> {
    Found {
        sessions: usize,
    },
    /// The rollback that was refused before is possible now.
    RetryAfterError {
        session: &'a str,
        rows: usize,
    },
    CheckpointStarted {
        session: &'a str,
        resumed_from: &'a str,
        files: usize,
        rows: usize,
        workers: usize,
    },
    CheckpointDone {
        session: &'a str,
        rows: usize,
        elapsed_ms: u128,
        telemetry: &'a CheckpointTelemetry,
    },
    CheckpointFailed {
        session: &'a str,
        error: &'a str,
    },
    /// Every price was safe already. Only the index of the files was behind.
    StatePublished {
        session: &'a str,
        rows: usize,
    },
    StateNotPublished {
        session: &'a str,
        error: &'a str,
    },
    Replayed {
        session: &'a str,
        rows: usize,
    },
}

/// What a feed decides, and what it says, while the app finishes an earlier import.
pub trait ImportRecovery {
    /// Refuses bars that must not be written again as they are.
    fn check(&self, files: &[BarBatchFile]) -> Result<(), String>;

    /// The rows to write again, as masks. It may also take rows out of `files`.
    fn admit(&self, files: &mut Vec<BarBatchFile>) -> Result<Vec<Vec<bool>>, String>;

    /// The prices of these files are written. Not called for an import that came through
    /// the plugin interface, because that one has no download behind it.
    fn replayed(&self, session: &str, files: &[ReplayedFile]) -> Result<(), String>;

    /// The import is safe on the disk.
    fn checkpointed(&self, session: &str);

    /// The error for an import that only the owner can judge.
    fn refused(&self, session: &str, reason: &str) -> String;

    fn step(&self, step: RecoveryStep);
}
