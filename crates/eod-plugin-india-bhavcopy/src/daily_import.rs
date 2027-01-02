//! The import of daily files: which rows are written, in which order, and what each file's
//! result says. The app writes them, through `price_import`.
use crate::batch_results::append_follow_up_warning;
use crate::batch_types::{StagedDownload, StagedDownloadContent};
use crate::config::{failed_download_result, BatchDownloadConfig, DownloadOutcome, DownloadResult};
use crate::daily_csv::{parse_bhavcopy_csv, parse_download_csv};
use crate::download_log::{should_write_download_log, upsert_batch_download_log_entry};
use crate::import_recovery::activate_coverage;
use crate::security_admission::AdmissionReport;
use crate::{coverage, index_fallback, security_admission};
use eod_feed_kit::bars::BarBatchFile;
use eod_feed_kit::batch::BatchStop;
use eod_feed_kit::host::{FeedHost, PriceStore};
use eod_feed_kit::price_import::{Durability, ImportRequest, JournalFacts, WriteReport};
use rusqlite::Connection;
use std::collections::{BTreeMap, HashMap};
use std::path::Path;
use std::sync::{Mutex, MutexGuard};
use std::time::Instant;

type AppResult<T> = Result<T, String>;

/// What the import of one file did.
pub struct ParseInsertResult {
    pub admission: AdmissionReport,
    pub rows_inserted: usize,
    /// Binary-store write failures reported by the writer. Non-zero means the
    /// import is not trustworthy and must not be reported as a success.
    pub binary_errors: usize,
    /// Records written over an existing date (binary store). A repair re-import
    /// produces replacements, not inserts, and must still report real work
    /// (see the download_log contract).
    pub rows_replaced: usize,
    pub max_volume: u64,
    pub debug: Option<String>,
}

/// What the journal records about a batch.
fn batch_request(config: &BatchDownloadConfig) -> ImportRequest {
    let selected_exchanges = [
        (config.exchanges.nse, "NSE"),
        (config.exchanges.bse, "BSE"),
        (config.exchanges.nse_index, "NSE_INDEX"),
        (config.exchanges.bse_index, "BSE_INDEX"),
    ]
    .into_iter()
    .filter(|(selected, _)| *selected)
    .map(|(_, exchange)| exchange.to_string())
    .collect();
    ImportRequest {
        mode: format!("{:?}", config.mode),
        requested_start_date: config.start_date.clone(),
        requested_end_date: config.end_date.clone(),
        selected_exchanges,
        excluded_series: config.excluded_series.clone(),
        download_workers: config.workers,
    }
}

fn tell_journal(host: &dyn FeedHost, facts: &JournalFacts) {
    let level = |warning| if warning { "WARN" } else { "INFO" };
    host.progress(
        71,
        format!(
            "Bhavcopy recovery journal prepared: session {} / {} rows",
            facts.session, facts.rows
        ),
    );
    host.log(
        "INFO",
        "bhavcopy-recovery-prepared",
        Some(&format!(
            "sessionId={} rows={} sha256={}",
            facts.session, facts.rows, facts.sha256
        )),
    );
    host.progress(
        71,
        format!(
            "Bhavcopy EOD baseline fast path: {}",
            facts.baseline.summary
        ),
    );
    host.log(
        level(facts.baseline.warning),
        "bhavcopy-eod-baseline-fast-path",
        Some(&facts.baseline.detail),
    );
    if let Some(shadow) = &facts.shadow {
        host.log(
            level(shadow.warning),
            "bhavcopy-eod-state-shadow-fallback",
            Some(&shadow.detail),
        );
    }
}

fn tell_write(host: &dyn FeedHost, written: &WriteReport, parse_ms: u128) {
    let timings = format!(
        "parse {} jobs / {} rows in {parse_ms} ms; {}",
        written.parsed_jobs, written.parsed_rows, written.timings
    );
    host.progress(75, format!("Bhavcopy staged CSV timings: {timings}"));
    if let Some(repeated) = &written.repeated_rows {
        host.progress(75, format!("Bhavcopy row parity audit: {repeated}"));
        host.log("INFO", "bhavcopy-row-parity-audit", Some(repeated));
    }
    host.log("INFO", "bhavcopy-stage-timing", Some(&timings));
    host.progress(
        76,
        format!("Bhavcopy binary write stats: {}", written.changes),
    );
    host.log(
        "INFO",
        "bhavcopy-binary-write-stats",
        Some(&written.changes),
    );
    host.progress(
        77,
        format!("Bhavcopy binary write paths: {}", written.paths),
    );
    host.log("INFO", "bhavcopy-binary-write-paths", Some(&written.paths));
    host.progress(
        77,
        format!(
            "Bhavcopy APPEND_NEWEST fast classification: {}",
            written.fast_appends.summary
        ),
    );
    host.log(
        if written.fast_appends.warning {
            "WARN"
        } else {
            "INFO"
        },
        "bhavcopy-append-newest-fast-classification",
        Some(&written.fast_appends.detail),
    );
    host.progress(
        78,
        format!("Bhavcopy binary write detail: {}", written.write_detail),
    );
    host.log(
        "INFO",
        "bhavcopy-binary-write-detail",
        Some(&written.write_detail),
    );
}

pub fn import_staged_csv_downloads(
    host: &dyn FeedHost,
    store: &dyn PriceStore,
    database_file_path: &Path,
    staged_downloads: Vec<StagedDownload>,
    config: &BatchDownloadConfig,
    write_lock: &Mutex<()>,
    stop: &BatchStop,
) -> AppResult<(Vec<DownloadResult>, bool)> {
    let parse_started = Instant::now();
    let mut parsed_files = Vec::<BarBatchFile>::new();
    let mut results = Vec::<DownloadResult>::new();
    let mut parsed_rows = 0_usize;
    let mut sources = BTreeMap::<(String, String), coverage::SourceEvidence>::new();

    for staged in staged_downloads {
        if stop.is_requested() {
            break;
        }
        let StagedDownloadContent::Csv(csv_content) = staged.content;
        match parse_download_csv(&csv_content, &staged.task.exchange, &staged.task.trade_date) {
            Ok((parsed, rejected)) => {
                let job = (staged.task.exchange.clone(), staged.task.trade_date.clone());
                sources.entry(job.clone()).or_default().note(
                    &csv_content,
                    !staged.task.candidates.is_empty(),
                    &rejected,
                );
                if !rejected.is_empty() {
                    let evidence=serde_json::to_vec_pretty(&serde_json::json!({"schema":"bhavcopy-index-quarantine-v1","exchange":job.0,"date":job.1,"decodedArchiveSha256":coverage::digest(csv_content.as_bytes()),"rows":rejected})).map_err(|e|e.to_string())?;
                    index_fallback::save_evidence(database_file_path, "quarantine", &evidence)?;
                }
                if let Some(debug) = parsed.debug.as_ref() {
                    sources.entry(job).or_default().held += 1;
                    results.push(DownloadResult {
                        outcome: DownloadOutcome::ImportError,
                        diagnostic: false,
                        follow_up_warning: None,
                        success: false,
                        trade_date: staged.task.trade_date,
                        exchange: staged.task.exchange,
                        rows_inserted: 0,
                        max_volume: 0,
                        message: debug.clone(),
                    });
                } else {
                    parsed_rows += parsed.rows.len();
                    parsed_files.push(parsed);
                }
            }
            Err(error) => {
                sources
                    .entry((staged.task.exchange.clone(), staged.task.trade_date.clone()))
                    .or_default()
                    .held += 1;
                results.push(
                    failed_download_result(&staged.task.exchange, &staged.task.trade_date, error)
                        .with_outcome(DownloadOutcome::ImportError),
                );
            }
        }
    }

    let parse_ms = parse_started.elapsed().as_millis();
    if stop.is_requested() {
        return Ok((results, false));
    }

    // Admission and baseline capture must see the same store the workers mutate.
    let lease = if parsed_files.is_empty() {
        None
    } else {
        Some(store.lease_for_import(database_file_path)?)
    };
    let security_admission = security_admission::admit(database_file_path, &parsed_files)?;
    let mut security_reports = HashMap::<_, security_admission::AdmissionReport>::new();
    for (file, report) in parsed_files.iter().zip(&security_admission.reports) {
        let combined = security_reports
            .entry((file.exchange.clone(), file.trade_date.clone()))
            .or_default();
        combined.separated += report.separated;
        combined.market_rows += report.market_rows;
        combined.conflicted += report.conflicted;
        combined.duplicates += report.duplicates;
        combined.invalid += report.invalid;
        if report.evidence.is_some() {
            combined.evidence = report.evidence.clone();
        }
    }
    parsed_files = security_admission::filter_files(&parsed_files, &security_admission);
    // Capture canonical source members before removing exact existing bars.
    let mut receipts =
        coverage::prepare_receipts(store, database_file_path, &parsed_files, &sources)?;
    for (job, report) in &security_reports {
        if let Some(receipt) = receipts.get_mut(job) {
            receipt.hold(report.conflicted, &[]);
        }
    }
    let gap_outcomes = if config.force_redownload {
        BTreeMap::new()
    } else {
        coverage::guard_missing_only(database_file_path, &mut parsed_files)?
    };
    for (job, outcome) in &gap_outcomes {
        if let Some(receipt) = receipts.get_mut(job) {
            receipt.hold(outcome.held, &outcome.details);
        }
    }
    let index_outcomes = index_fallback::guard_additive(database_file_path, &mut parsed_files)?;
    for (date, outcome) in &index_outcomes {
        if let Some(receipt) = receipts.get_mut(&("NSE_INDEX".to_string(), date.clone())) {
            receipt.hold(outcome.conflicts + outcome.invalid, &outcome.details);
        }
    }
    if !index_outcomes.is_empty() {
        let evidence = serde_json::to_vec_pretty(&serde_json::json!({
            "createdAt": chrono::Utc::now().to_rfc3339(),
            "status": "PRE_WRITE_ADDITIVE_CHECK", "outcomes": index_outcomes,
        }))
        .map_err(|e| e.to_string())?;
        index_fallback::save_evidence(database_file_path, "additive-check", &evidence)?;
        // Consolidate archive and fallback rows for the same date into one job.
        let mut combined = Vec::<BarBatchFile>::new();
        for parsed in parsed_files {
            if parsed.exchange == "NSE_INDEX" {
                if let Some(existing) = combined
                    .iter_mut()
                    .find(|f| f.exchange == parsed.exchange && f.trade_date == parsed.trade_date)
                {
                    existing.max_volume = existing.max_volume.max(parsed.max_volume);
                    existing.rows.extend(parsed.rows);
                    continue;
                }
            }
            combined.push(parsed);
        }
        parsed_files = combined;
    }
    if stop.is_requested() {
        return Ok((results, false));
    }
    let prior_result_count = results.len();
    parsed_files.retain(|file| {
        if !file.rows.is_empty() {
            return true;
        }
        let job = (file.exchange.clone(), file.trade_date.clone());
        let mut message = "No new admitted quotations; existing records preserved".to_string();
        if let Some(report) = security_reports.get(&job) {
            message = report.describe_result(message);
        }
        if let Some(outcome) = gap_outcomes.get(&job) {
            message.push_str(&format!(
                "; {} exact/duplicate existing, {} held",
                outcome.exact, outcome.held
            ));
        }
        if let Some(outcome) = index_outcomes
            .get(&file.trade_date)
            .filter(|_| file.exchange == "NSE_INDEX")
        {
            message.push_str(&format!(
                "; NSE index identical {}, conflicting {}, invalid {}",
                outcome.identical, outcome.conflicts, outcome.invalid
            ));
        }
        // Final status is computed from the checked source receipt after all writes.
        results.push(DownloadResult {
            outcome: DownloadOutcome::PartialCoverage,
            diagnostic: false,
            follow_up_warning: None,
            success: false,
            trade_date: file.trade_date.clone(),
            exchange: file.exchange.clone(),
            rows_inserted: 0,
            max_volume: 0,
            message,
        });
        false
    });

    // After journal preparation begins, finish the entire symbol-batched
    // import and its recovery transitions before observing another stop.
    // True only when admission and additive filtering leave no files to pass
    // into journal preparation / the quotation writer. Zero inserted rows alone
    // cannot prove this: an existing quotation might have been replaced.
    if stop.is_requested() {
        results.truncate(prior_result_count);
        return Ok((results, false));
    }
    let no_quotation_write_path = parsed_files.is_empty();
    // The lease was taken above, because there was a file to write. It is held to the end.
    let writer = lease
        .as_ref()
        .filter(|_| !parsed_files.is_empty() && !stop.is_requested());
    if let Some(writer) = writer {
        // The final admission pass was previously performed inside the writer.
        // Run it before preparing the journal, then reuse its exact masks for
        // the write so a later re-admission cannot change the journal row set.
        let write_admission = security_admission::admit(database_file_path, &parsed_files)?;
        let journal_files = security_admission::filter_files(&parsed_files, &write_admission);
        let mut import = writer.journal(&journal_files, batch_request(config))?;
        let session = import.facts().session.clone();
        let session_rows = import.facts().rows;
        tell_journal(host, import.facts());
        import.begin()?;

        let protected_import = (|| -> AppResult<usize> {
            let _write_guard = lock_bhavcopy_write(write_lock)?;
            let written = import.write(
                &parsed_files,
                &write_admission.masks,
                Durability::AtCheckpoint,
            )?;
            if written.errors > 0 {
                return Err(format!(
                    "Bhavcopy binary import reported {} symbol write errors; recovery journal retained.",
                    written.errors
                ));
            }
            tell_write(host, &written, parse_ms);

            let connection = store.open_database(database_file_path)?;
            let log_write_started = Instant::now();
            for (parsed, parsed_result) in journal_files.iter().zip(written.files) {
                let records_written = parsed_result.rows_inserted + parsed_result.rows_replaced;
                let mut message = if records_written == 0 && !parsed.rows.is_empty() {
                    format!(
                        "Already present; 0 new rows ({} parsed rows)",
                        parsed.rows.len()
                    )
                } else if parsed_result.rows_inserted == 0 {
                    format!(
                        "Replaced {} existing records (repair re-import)",
                        parsed_result.rows_replaced
                    )
                } else if parsed_result.rows_replaced == 0 {
                    format!(
                        "Imported symbol-batched staged {} records",
                        parsed_result.rows_inserted
                    )
                } else {
                    format!(
                        "Imported {} new / {} replaced records",
                        parsed_result.rows_inserted, parsed_result.rows_replaced
                    )
                };
                let security_report =
                    security_reports.get(&(parsed.exchange.clone(), parsed.trade_date.clone()));
                let mut success = security_report.is_none_or(|report| report.conflicted == 0);
                if let Some(report) = security_report {
                    message = report.describe_result(message);
                }
                if let Some(outcome) =
                    gap_outcomes.get(&(parsed.exchange.clone(), parsed.trade_date.clone()))
                {
                    message.push_str(&format!(
                        "; {} exact/duplicate existing, {} held",
                        outcome.exact, outcome.held
                    ));
                }
                if let Some(outcome) = index_outcomes
                    .get(&parsed.trade_date)
                    .filter(|_| parsed.exchange == "NSE_INDEX")
                {
                    success = outcome.conflicts == 0 && outcome.invalid == 0;
                    message = format!("NSE index subset: inserted {}, identical existing {}, conflicting existing {}, invalid {}; other indices/dates may remain unresolved. {}",
                        parsed_result.rows_inserted, outcome.identical, outcome.conflicts, outcome.invalid, outcome.details.join("; "));
                }
                let result = DownloadResult {
                    outcome: if !success || parsed.exchange == "NSE_INDEX" {
                        DownloadOutcome::PartialCoverage
                    } else {
                        DownloadOutcome::Imported
                    },
                    diagnostic: false,
                    follow_up_warning: None,
                    success,
                    trade_date: parsed.trade_date.clone(),
                    exchange: parsed.exchange.clone(),
                    rows_inserted: records_written,
                    max_volume: parsed_result.max_volume,
                    message,
                };
                results.push(result);
            }
            let log_entries_written = finalize_coverage_receipts(
                host,
                database_file_path,
                &connection,
                &mut receipts,
                Some(&session),
                &mut results,
            )?;
            let download_log_write_ms = log_write_started.elapsed().as_millis();
            host.progress(
                79,
                format!(
                    "Bhavcopy staged CSV log writes: {} entries in {} ms",
                    log_entries_written, download_log_write_ms
                ),
            );
            Ok(written.deferred_syncs)
        })();

        match protected_import {
            Ok(deferred_append_syncs) => {
                if import.finish()? {
                    activate_coverage(host, store, database_file_path, &session);
                    host.log(
                        "INFO",
                        "bhavcopy-recovery-checkpointed",
                        Some(&format!("sessionId={session} rows={session_rows}")),
                    );
                    import.remove()?;
                    host.progress(80, "Bhavcopy immediate checkpoint complete".to_string());
                } else {
                    host.log(
                        "INFO",
                        "bhavcopy-deferred-checkpoint-retained",
                        Some(&format!(
                            "sessionId={session} rows={session_rows} deferredAppendSyncs={deferred_append_syncs}"
                        )),
                    );
                    host.progress(
                        80,
                        format!(
                            "Bhavcopy import applied; durable recovery journal retained for {deferred_append_syncs} deferred APPEND_NEWEST file checkpoint(s)"
                        ),
                    );
                }
            }
            Err(error) => {
                import.fail(&error);
                return Err(error);
            }
        }
    } else if !results.is_empty() && !stop.is_requested() {
        let _write_guard = lock_bhavcopy_write(write_lock)?;
        let connection = store.open_database(database_file_path)?;
        let log_write_started = Instant::now();
        let log_entries_written = finalize_coverage_receipts(
            host,
            database_file_path,
            &connection,
            &mut receipts,
            None,
            &mut results,
        )?;
        let download_log_write_ms = log_write_started.elapsed().as_millis();
        host.progress(79,
            format!(
                "Bhavcopy staged CSV parse: 0 imported jobs, {} parsed rows in {} ms; log writes {} entries in {} ms",
                parsed_rows,
                parse_ms,
                log_entries_written,
                download_log_write_ms
            ),
        );
    }
    if !index_outcomes.is_empty() {
        let evidence = serde_json::to_vec_pretty(&serde_json::json!({
            "createdAt": chrono::Utc::now().to_rfc3339(), "status": "IMPORT_COMPLETED",
            "results": results.iter().filter(|r| r.exchange == "NSE_INDEX").collect::<Vec<_>>(),
        }))
        .map_err(|e| e.to_string())?;
        index_fallback::save_evidence(database_file_path, "import-result", &evidence)?;
    }

    Ok((results, no_quotation_write_path))
}

fn finalize_coverage_receipts(
    host: &dyn FeedHost,
    database: &Path,
    connection: &Connection,
    receipts: &mut BTreeMap<(String, String), coverage::Receipt>,
    session: Option<&str>,
    results: &mut [DownloadResult],
) -> AppResult<usize> {
    let verify_started = Instant::now();
    if let Some(root) = database.parent() {
        coverage::check_receipts(connection, root, receipts);
    }
    let verification_ms = verify_started.elapsed().as_millis();
    let save_started = Instant::now();
    let save_error = coverage::save_receipts(connection, receipts, session).err();
    let receipt_save_ms = save_started.elapsed().as_millis();
    if let Some(error) = save_error.as_ref() {
        host.log("WARN", "bhavcopy-coverage-receipt-warning", Some(error));
        host.progress(79,format!("Coverage receipt could not be saved; prices retained, future verification required: {error}"));
    }
    let log_started = Instant::now();
    let mut count = 0;
    for result in results {
        if result.diagnostic {
            continue;
        }
        let key = (result.exchange.clone(), result.trade_date.clone());
        if let Some(receipt) = receipts.get(&key).filter(|_| {
            !matches!(
                result.outcome,
                DownloadOutcome::ImportError
                    | DownloadOutcome::SourceError
                    | DownloadOutcome::SourceRejected
                    | DownloadOutcome::Cancelled
            )
        }) {
            result
                .message
                .push_str(&format!("; {}", receipt.describe()));
            if receipt.is_complete_scope() {
                result.outcome = if result.rows_inserted > 0 {
                    DownloadOutcome::Imported
                } else {
                    DownloadOutcome::AlreadyPresent
                };
                result.success = true;
            } else {
                result.outcome = DownloadOutcome::PartialCoverage;
                result.success = false;
            }
            if let Some(error) = save_error.as_ref() {
                append_follow_up_warning(result, format!("Coverage receipt not saved: {error}"));
            }
            let log_result = DownloadResult {
                rows_inserted: receipt.count(),
                max_volume: receipt.max_volume(),
                ..result.clone()
            };
            if should_write_download_log(&log_result) {
                upsert_batch_download_log_entry(connection, &log_result)?;
                count += 1;
            }
        } else if should_write_download_log(result) {
            upsert_batch_download_log_entry(connection, result)?;
            count += 1;
        }
    }
    host.progress(79, format!("Bhavcopy coverage timings: physical verification {verification_ms} ms; receipt save {receipt_save_ms} ms; outcome/log writes {} ms; receipts {}", log_started.elapsed().as_millis(), receipts.len()));
    Ok(count)
}

pub fn lock_bhavcopy_write(write_lock: &Mutex<()>) -> AppResult<MutexGuard<'_, ()>> {
    write_lock
        .lock()
        .map_err(|_| "Bhavcopy import writer lock was poisoned.".to_string())
}

/// Exchanges whose daily bars must pass the India checks, whoever sends them.
pub fn owns_feed_exchange(exchange: &str) -> bool {
    matches!(exchange, "NSE" | "BSE" | "NSE_INDEX" | "BSE_INDEX")
}

/// Drop the normalized feed rows that the India rules keep out of the price store.
/// A feed batch carries no archive coverage evidence and does not set download status.
pub fn admit_feed_files(
    database: &Path,
    files: &mut Vec<BarBatchFile>,
    replace_existing: bool,
) -> AppResult<()> {
    // NSE index aliases always retain their established additive policy.
    index_fallback::guard_additive(database, files)?;
    if !replace_existing {
        coverage::guard_missing_only(database, files)?;
    }
    let admission = security_admission::admit(database, files)?;
    *files = security_admission::filter_files(files, &admission);
    Ok(())
}

/// Normal single-date download is additive. The existing parse_and_insert
/// helper retains explicit repair semantics for its other accepted callers.
pub fn parse_and_insert_normal_download(
    store: &dyn PriceStore,
    database: &Path,
    csv: &str,
    exchange: &str,
    date: &str,
    excluded_series: &[String],
) -> AppResult<(ParseInsertResult, String, bool)> {
    if exchange != "NSE" {
        return Err("Normal single-date import is NSE-only".into());
    }
    let parsed = parse_bhavcopy_csv(csv, exchange, date, excluded_series)?;
    if let Some(debug) = parsed.debug.clone() {
        return Ok((
            ParseInsertResult {
                admission: Default::default(),
                rows_inserted: 0,
                binary_errors: 0,
                rows_replaced: 0,
                max_volume: 0,
                debug: Some(debug),
            },
            "Source rejected".into(),
            false,
        ));
    }
    let root = database.parent().ok_or("Missing database folder")?;
    let lease = store.lease_for_import(database)?;
    let files = [parsed];
    let admitted = security_admission::admit(database, &files)?;
    let report = admitted.reports[0].clone();
    let mut files = security_admission::filter_files(&files, &admitted);
    let key = (exchange.to_string(), date.to_string());
    let mut source = coverage::SourceEvidence::default();
    source.note(csv, true, &[]);
    let mut receipts = coverage::prepare_receipts(
        store,
        database,
        &files,
        &BTreeMap::from([(key.clone(), source)]),
    )?;
    receipts
        .get_mut(&key)
        .expect("single receipt")
        .hold(report.conflicted, &[]);
    let gaps = coverage::guard_missing_only(database, &mut files)?;
    if let Some(gap) = gaps.get(&key) {
        receipts
            .get_mut(&key)
            .expect("single receipt")
            .hold(gap.held, &gap.details);
    }
    let mut result = ParseInsertResult {
        admission: report.clone(),
        rows_inserted: 0,
        binary_errors: 0,
        rows_replaced: 0,
        max_volume: 0,
        debug: None,
    };
    let mut session = None;
    if !files[0].rows.is_empty() {
        let write_admission = security_admission::admit(database, &files)?;
        let journal = security_admission::filter_files(&files, &write_admission);
        let mut import = lease.journal(&journal, ImportRequest::from_files("Single", &journal)?)?;
        import.begin()?;
        let written = import.write(&files, &write_admission.masks, Durability::Immediate)?;
        if written.errors > 0 {
            return Err(format!(
                "Binary store write failed for {} symbols; recovery journal retained",
                written.errors
            ));
        }
        let [file] = written.files.as_slice() else {
            return Err("The import has no result for its file.".into());
        };
        result.rows_inserted = file.rows_inserted;
        result.rows_replaced = file.rows_replaced;
        import.finish()?;
        session = Some(import);
    }
    let connection = store.open_database(database)?;
    coverage::check_receipts(&connection, root, &mut receipts);
    let saved = coverage::save_receipts(&connection, &receipts, None);
    let receipt = &receipts[&key];
    let complete = receipt.is_complete_scope();
    let mut message = receipt.describe();
    if let Err(error) = saved {
        message.push_str(&format!("; coverage receipt not saved: {error}"));
    }
    result.max_volume = receipt.max_volume();
    let log = DownloadResult {
        outcome: if complete {
            DownloadOutcome::Imported
        } else {
            DownloadOutcome::PartialCoverage
        },
        diagnostic: false,
        follow_up_warning: None,
        success: complete,
        trade_date: date.into(),
        exchange: exchange.into(),
        rows_inserted: receipt.count(),
        max_volume: result.max_volume,
        message: message.clone(),
    };
    if should_write_download_log(&log) {
        if let Err(error) = upsert_batch_download_log_entry(&connection, &log) {
            message.push_str(&format!("; download log not updated: {error}"));
        }
    }
    if let Some(mut import) = session {
        import.remove()?;
    }
    Ok((result, message, complete))
}
