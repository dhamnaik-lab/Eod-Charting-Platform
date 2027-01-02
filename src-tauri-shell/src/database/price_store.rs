//! The price store, as the plugins with a daily feed see it.
use super::bar_batch_ingestion::{
    insert_bar_files, open_database_connection, prepare_recovery_session,
};
use super::bar_batch_report::{journal_facts, write_report};
use super::binary_eod::BinaryWriteDurability;
use super::database_use::{CanonicalAccess, CanonicalWriterLease};
use super::eod_write_journal::{
    publish_recovery_binary_state, remove_checkpointed_session, update_session_state,
    RecoverySessionHandle, RecoverySessionState,
};
use super::{import_recovery, AppResult};
use eod_feed_kit::bars::BarBatchFile;
use eod_feed_kit::host::PriceStore;
use eod_feed_kit::price_import::{
    Durability, ImportLease, ImportRecovery, ImportRequest, JournalFacts, JournaledImport,
    WriteReport,
};
use rusqlite::Connection;
use std::path::{Path, PathBuf};

pub(crate) struct CorePriceStore;

impl PriceStore for CorePriceStore {
    fn open_database(&self, database: &Path) -> AppResult<Connection> {
        open_database_connection(database)
    }

    fn database_key(&self, database: &Path) -> AppResult<String> {
        CanonicalAccess::sqlite_key_for_file(database)
    }

    fn lease_for_import(&self, database: &Path) -> AppResult<Box<dyn ImportLease>> {
        Ok(Box::new(WriterLease {
            _lease: CanonicalAccess::lock_journal_apply(database)?,
            database: database.to_path_buf(),
        }))
    }

    fn recover_imports(&self, database: &Path, feed: &dyn ImportRecovery) -> AppResult<()> {
        import_recovery::recover_imports(database, feed)
    }

    fn checkpoint_imports(&self, database: &Path, feed: &dyn ImportRecovery) -> AppResult<usize> {
        import_recovery::checkpoint_imports(database, feed)
    }
}

struct WriterLease {
    _lease: CanonicalWriterLease,
    database: PathBuf,
}

impl ImportLease for WriterLease {
    fn journal<'a>(
        &'a self,
        files: &[BarBatchFile],
        request: ImportRequest,
    ) -> AppResult<Box<dyn JournaledImport + 'a>> {
        let (session, shadow, baseline) = prepare_recovery_session(&self.database, files, request)?;
        Ok(Box::new(Import {
            facts: journal_facts(&session.manifest, &shadow, &baseline),
            database: &self.database,
            session,
            errors: 0,
            deferred_syncs: 0,
        }))
    }
}

struct Import<'a> {
    database: &'a Path,
    session: RecoverySessionHandle,
    facts: JournalFacts,
    errors: usize,
    deferred_syncs: usize,
}

impl Import<'_> {
    fn set_state(&mut self, state: RecoverySessionState) -> AppResult<()> {
        update_session_state(&mut self.session, state, None)
    }

    /// Only an import in this state may go on, so no step can be left out.
    fn expect_state(&self, state: RecoverySessionState) -> AppResult<()> {
        if self.session.manifest.state == state {
            return Ok(());
        }
        Err(format!(
            "Import {} is {:?}, not {state:?}.",
            self.facts.session, self.session.manifest.state
        ))
    }
}

impl JournaledImport for Import<'_> {
    fn facts(&self) -> &JournalFacts {
        &self.facts
    }

    fn begin(&mut self) -> AppResult<()> {
        self.expect_state(RecoverySessionState::Prepared)?;
        self.set_state(RecoverySessionState::Applying)
    }

    fn write(
        &mut self,
        files: &[BarBatchFile],
        masks: &[Vec<bool>],
        durability: Durability,
    ) -> AppResult<WriteReport> {
        self.expect_state(RecoverySessionState::Applying)?;
        let (durability, baselines) = match durability {
            Durability::Immediate => (BinaryWriteDurability::Immediate, None),
            Durability::AtCheckpoint => (
                BinaryWriteDurability::RecoveryJournalBuffered,
                Some(self.session.manifest.binary_baselines.as_slice()),
            ),
        };
        let (written, timing) =
            insert_bar_files(self.database, files, masks, durability, baselines)?;
        self.errors += timing.binary_errors;
        self.deferred_syncs += timing.binary_diagnostics.deferred_sync_calls;
        Ok(write_report(written, &timing))
    }

    fn finish(&mut self) -> AppResult<bool> {
        self.expect_state(RecoverySessionState::Applying)?;
        if self.errors > 0 {
            return Err(format!(
                "Import {} has {} price files that were not written.",
                self.facts.session, self.errors
            ));
        }
        self.set_state(RecoverySessionState::Applied)?;
        if self.deferred_syncs > 0 {
            return Ok(false);
        }
        self.set_state(RecoverySessionState::Checkpointing)?;
        // Every file was synced during the write. The state index is published before
        // CHECKPOINTED, so a failure here keeps the journal for another try.
        let folder = self
            .database
            .parent()
            .ok_or_else(|| "Active database file has no parent folder.".to_string())?;
        publish_recovery_binary_state(folder, &self.session.manifest.binary_baselines)?;
        self.set_state(RecoverySessionState::Checkpointed)?;
        Ok(true)
    }

    fn remove(&mut self) -> AppResult<()> {
        remove_checkpointed_session(&self.session)
    }

    fn fail(&mut self, error: &str) {
        let _ = update_session_state(
            &mut self.session,
            RecoverySessionState::Failed,
            Some(error.to_string()),
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::database::eod_write_journal::load_pending_sessions;
    use eod_feed_kit::bars::BarBatchRow;
    use eod_feed_kit::price_file::{date_to_u32, EodRecord};
    use eod_feed_kit::testing::TestFolder;

    fn one_bar() -> Vec<BarBatchFile> {
        let price = 1_000_000;
        vec![BarBatchFile {
            exchange: "NASDAQ".into(),
            trade_date: "2026-07-01".into(),
            rows: vec![BarBatchRow {
                symbol: "AAPL".into(),
                instrument_name: "Apple".into(),
                series: String::new(),
                isin: String::new(),
                trade_date: "2026-07-01".into(),
                open: 100.0,
                high: 100.0,
                low: 100.0,
                close: 100.0,
                prev_close: None,
                volume: 5,
                oi: 0,
                trades: None,
                binary_record: EodRecord {
                    date: date_to_u32("2026-07-01"),
                    flags: 0,
                    open: price,
                    high: price,
                    low: price,
                    close: price,
                    prev_close: 0,
                    volume: 5,
                    oi: 0,
                },
            }],
            max_volume: 5,
            debug: None,
        }]
    }

    #[test]
    fn a_plugin_cannot_leave_out_a_step_of_an_import() {
        let folder = TestFolder::new();
        let database = folder.path().join("prices.db");
        let connection = Connection::open(&database).unwrap();
        crate::database::prepare_database_connection(&connection).unwrap();
        drop(connection);
        let files = one_bar();
        let masks = [vec![true]];
        let lease = CorePriceStore.lease_for_import(&database).unwrap();
        assert!(CorePriceStore.lease_for_import(&database).is_err());
        let request = || ImportRequest::from_files("Test", &files).unwrap();

        let mut import = lease.journal(&files, request()).unwrap();
        assert!(import.write(&files, &masks, Durability::Immediate).is_err());
        assert!(import.finish().is_err());
        assert!(import.remove().is_err());
        import.begin().unwrap();
        assert!(import.begin().is_err());
        let report = import.write(&files, &masks, Durability::Immediate).unwrap();
        assert_eq!((report.errors, report.files[0].rows_inserted), (0, 1));
        assert!(import.remove().is_err(), "the import is not finished");
        assert!(import.finish().unwrap());
        import.remove().unwrap();
        assert!(load_pending_sessions(folder.path()).unwrap().is_empty());

        // A price file that was not written keeps the journal, whatever the plugin does.
        let blocked = folder.path().join("eod_data/NASDAQ/AAPL.tmp");
        std::fs::create_dir_all(&blocked).unwrap();
        let mut files = one_bar();
        files[0].rows[0].binary_record.close += 1;
        let mut import = lease.journal(&files, request()).unwrap();
        import.begin().unwrap();
        let report = import.write(&files, &masks, Durability::Immediate).unwrap();
        assert_eq!(report.errors, 1);
        assert!(import.finish().is_err());
        assert!(import.remove().is_err());
        assert_eq!(load_pending_sessions(folder.path()).unwrap().len(), 1);
    }
}
