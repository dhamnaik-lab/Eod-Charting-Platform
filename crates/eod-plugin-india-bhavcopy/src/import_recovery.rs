//! Earlier imports that were interrupted, or whose last files still have to be synced. The
//! app finishes them from the journal. Here are the rules for the bars and the words.
use crate::config::{DownloadOutcome, DownloadResult};
use crate::download_log::upsert_download_log_entry;
use crate::{coverage, index_fallback, security_admission};
use eod_feed_kit::bars::BarBatchFile;
use eod_feed_kit::host::{FeedHost, PriceStore};
use eod_feed_kit::price_import::{CheckpointTelemetry, ImportRecovery, RecoveryStep, ReplayedFile};
use std::path::Path;

type AppResult<T> = Result<T, String>;

/// Finishes every pending import, before a download writes prices.
pub fn recover_pending(
    host: &dyn FeedHost,
    store: &dyn PriceStore,
    database: &Path,
) -> AppResult<()> {
    store.recover_imports(
        database,
        &Recovery {
            host,
            store,
            database,
            in_background: false,
        },
    )
}

/// Syncs the files of the imports that are written but not synced yet.
pub fn checkpoint_pending(
    host: &dyn FeedHost,
    store: &dyn PriceStore,
    database: &Path,
) -> AppResult<usize> {
    store.checkpoint_imports(
        database,
        &Recovery {
            host,
            store,
            database,
            in_background: true,
        },
    )
}

/// The same after a download has returned. Nobody waits for it, so an error is only told.
pub fn checkpoint_in_background(host: &dyn FeedHost, store: &dyn PriceStore, database: &Path) {
    if let Err(error) = checkpoint_pending(host, store, database) {
        host.log("WARN", "bhavcopy-background-checkpoint-error", Some(&error));
        host.progress(100, format!("Background checkpoint error: {error}"));
    }
}

/// The proof that a date is complete counts from now on. A failure keeps the prices.
pub(crate) fn activate_coverage(
    host: &dyn FeedHost,
    store: &dyn PriceStore,
    database: &Path,
    session: &str,
) {
    if let Err(error) = coverage::checkpoint_receipts(store, database, session) {
        host.log(
            "WARN",
            "bhavcopy-coverage-publication-warning",
            Some(&error),
        );
        host.progress(100, format!("Coverage proof publication failed; prices retained, dates remain unverified: {error}"));
    }
}

struct Recovery<'a> {
    host: &'a dyn FeedHost,
    store: &'a dyn PriceStore,
    database: &'a Path,
    in_background: bool,
}

impl Recovery<'_> {
    fn tell(&self, message: String) {
        self.host
            .progress(if self.in_background { 100 } else { 0 }, message);
    }

    fn log(&self, level: &str, event: &str, detail: String) {
        self.host.log(level, event, Some(&detail));
    }

    fn checkpoint_done(&self, session: &str, rows: usize, ms: u128, done: &CheckpointTelemetry) {
        let (event, said) = if self.in_background {
            (
                "bhavcopy-background-checkpoint-complete",
                "Background checkpoint complete for",
            )
        } else {
            (
                "bhavcopy-deferred-checkpoint-complete",
                "Checkpointed prior buffered",
            )
        };
        self.log("INFO", event, format!(
            "sessionId={session} files={} rows={rows} workers={} elapsedMs={ms} verificationUs={} syncUs={} publicationUs={} syncP50Us={} syncP95Us={} syncMaxUs={}",
            done.files,
            done.workers,
            done.verification_us,
            done.sync_us,
            done.publication_us,
            done.sync_p50_us,
            done.sync_p95_us,
            done.sync_max_us
        ));
        self.tell(format!(
            "{said} Bhavcopy session {session} ({} APPEND_NEWEST files; {ms} ms; verify/sync/publish {} / {} / {} us; sync p50/p95/max {} / {} / {} us; workers {})",
            done.files,
            done.verification_us,
            done.sync_us,
            done.publication_us,
            done.sync_p50_us,
            done.sync_p95_us,
            done.sync_max_us,
            done.workers
        ));
    }
}

impl ImportRecovery for Recovery<'_> {
    fn check(&self, files: &[BarBatchFile]) -> AppResult<()> {
        security_admission::require_replay_safe(self.database, files)
    }

    fn admit(&self, files: &mut Vec<BarBatchFile>) -> AppResult<Vec<Vec<bool>>> {
        let outcomes = index_fallback::guard_additive(self.database, files)?;
        if outcomes.values().any(|o| o.conflicts > 0 || o.invalid > 0) {
            return Err("NSE index recovery conflict: existing quotations preserved; operator review required.".into());
        }
        Ok(security_admission::admit(self.database, files)?.masks)
    }

    fn replayed(&self, session: &str, files: &[ReplayedFile]) -> AppResult<()> {
        let connection = self.store.open_database(self.database)?;
        for file in files {
            let log_result = DownloadResult {
                outcome: DownloadOutcome::Imported,
                diagnostic: false,
                follow_up_warning: None,
                success: true,
                trade_date: file.trade_date.clone(),
                exchange: file.exchange.clone(),
                rows_inserted: file.journal_rows,
                max_volume: file.max_volume,
                message: format!(
                    "Recovered Bhavcopy session {session}; canonical rows {}",
                    file.rows
                ),
            };
            upsert_download_log_entry(&connection, &log_result)?;
        }
        Ok(())
    }

    fn checkpointed(&self, session: &str) {
        activate_coverage(self.host, self.store, self.database, session);
    }

    fn refused(&self, session: &str, reason: &str) -> String {
        self.log(
            "WARN",
            "bhavcopy-recovery-review-required",
            format!("sessionId={session} reason={reason}"),
        );
        format!("Bhavcopy recovery session {session} requires operator review.")
    }

    fn step(&self, step: RecoveryStep) {
        match step {
            RecoveryStep::Found { sessions } => self.tell(format!(
                "Recovering {sessions} pending Bhavcopy import session(s) before download..."
            )),
            RecoveryStep::RetryAfterError { session, rows } => {
                self.log(
                    "INFO",
                    "bhavcopy-recovery-error-retry",
                    format!("sessionId={session} rows={rows}"),
                );
                self.tell(format!(
                    "Retrying Bhavcopy recovery session {session}: its rollback now passes the read-only check."
                ));
            }
            RecoveryStep::CheckpointStarted {
                session,
                resumed_from,
                files,
                rows,
                workers,
            } => {
                let detail = format!(
                    "sessionId={session} resumeState={resumed_from} files={files} rows={rows} workers={workers}"
                );
                if self.in_background {
                    self.log("INFO", "bhavcopy-background-checkpoint-start", detail);
                    self.tell(format!(
                        "Background checkpoint started for Bhavcopy session {session} ({files} APPEND_NEWEST files; up to {workers} workers)"
                    ));
                } else {
                    self.log("INFO", "bhavcopy-deferred-checkpoint-start", detail);
                    self.tell(format!(
                        "Checkpointing prior buffered Bhavcopy session {session} ({files} APPEND_NEWEST files; resume state {resumed_from})"
                    ));
                }
            }
            RecoveryStep::CheckpointDone {
                session,
                rows,
                elapsed_ms,
                telemetry,
            } => self.checkpoint_done(session, rows, elapsed_ms, telemetry),
            RecoveryStep::CheckpointFailed { session, error } => {
                let detail = format!("sessionId={session} reason={error}");
                if self.in_background {
                    self.log("WARN", "bhavcopy-background-checkpoint-deferred", detail);
                    self.tell(format!(
                        "Background checkpoint deferred for Bhavcopy session {session}; the durable journal remains available for foreground recovery"
                    ));
                } else {
                    self.log("WARN", "bhavcopy-deferred-checkpoint-replay", detail);
                    self.tell(format!(
                        "Buffered Bhavcopy checkpoint verification failed for {session}; replaying durable recovery journal"
                    ));
                }
            }
            RecoveryStep::StatePublished { session, rows } => self.log(
                "INFO",
                "bhavcopy-state-publication-resume-complete",
                format!("sessionId={session} publishedRows={rows}"),
            ),
            RecoveryStep::StateNotPublished { session, error } => self.log(
                "WARN",
                "bhavcopy-state-publication-resume-deferred",
                format!("sessionId={session} reason={error}"),
            ),
            RecoveryStep::Replayed { session, rows } => {
                self.log(
                    "INFO",
                    "bhavcopy-recovery-complete",
                    format!("sessionId={session} rows={rows}"),
                );
                self.tell(format!(
                    "Recovered Bhavcopy session {session} ({rows} rows)"
                ));
            }
        }
    }
}
