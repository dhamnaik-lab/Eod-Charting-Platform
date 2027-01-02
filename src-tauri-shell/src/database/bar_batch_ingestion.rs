//! Core writer for batches of daily bars.
//!
//! A batch is a list of files, one for each exchange and trade date. This module
//! prepares the recovery journal, writes the metadata and the prices, and merges
//! the bars into the `.eod` files with at most two writers. It knows no market:
//! the caller decides which rows may be written and passes that as `masks`.
//!
//! The code came from `bhavcopy/ingestion.rs` unchanged apart from the names, the
//! journal request and the masks. The journal keeps its name and its format on
//! disk, so the messages still call it the Bhavcopy recovery journal.

use super::binary_eod::{
    BinaryAppendMergeStats, BinaryAppendNewestHint, BinaryEodFile, BinaryWriteDiagnostics,
    BinaryWriteDurability, BinaryWritePath, EodRecord, DEFAULT_SCALE, HEADER_SIZE, RECORD_SIZE,
};
use super::database_use::CanonicalAccess;
use super::eod_binary_state::{
    modified_time_ns as eod_binary_state_modified_time_ns, BinaryStateIndex, BinaryStateKey,
    VerifiedBinaryState,
};
use super::eod_write_journal::{
    create_prepared_session, LoadedRecoverySession, RecoveryBinaryBaseline,
    RecoveryBinaryBaselineKind, RecoveryJobSummary, RecoveryJournalRow, RecoverySessionHandle,
    RecoverySessionSpec,
};
use super::{configure_database_connection, get_price_storage_mode, AppResult, PriceStorageMode};
use rusqlite::{params, Connection, OpenFlags};
use std::collections::{BTreeSet, HashMap, HashSet, VecDeque};
use std::fs;
use std::path::Path;
use std::sync::{mpsc, Arc, Mutex};
use std::thread;
use std::time::Instant;

#[derive(Clone)]
pub struct BarBatchRow {
    pub symbol: String,
    pub instrument_name: String,
    pub series: String,
    pub isin: String,
    pub trade_date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub prev_close: Option<f64>,
    pub volume: i64,
    pub oi: i64,
    pub trades: Option<i64>,
    pub binary_record: EodRecord,
}

pub struct BarBatchFile {
    pub exchange: String,
    pub trade_date: String,
    pub rows: Vec<BarBatchRow>,
    pub max_volume: u64,
    pub debug: Option<String>,
}

pub fn find_duplicate_symbol_date_rows(parsed_files: &[BarBatchFile]) -> (usize, Vec<String>) {
    let mut seen = HashSet::<(String, String, String)>::new();
    let mut duplicate_rows = 0_usize;
    let mut samples = Vec::<String>::new();

    for parsed in parsed_files {
        for row in &parsed.rows {
            let key = (
                parsed.exchange.clone(),
                row.symbol.clone(),
                row.trade_date.clone(),
            );
            if !seen.insert(key) {
                duplicate_rows += 1;
                if samples.len() < 8 {
                    samples.push(format!(
                        "{}:{}@{}",
                        parsed.exchange, row.symbol, row.trade_date
                    ));
                }
            }
        }
    }

    (duplicate_rows, samples)
}

pub(crate) const MAX_BINARY_WRITE_WORKERS: usize = 2;

pub(crate) const STATE_SHADOW_SAMPLE_LIMIT: usize = 8;

pub(crate) const BASELINE_FAST_PATH_SAMPLE_LIMIT: usize = 8;

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct PhysicalRecoveryPreState {
    pub(crate) existed_before: bool,
    pub(crate) record_count: u32,
    pub(crate) price_scale: u32,
    pub(crate) file_length: u64,
    pub(crate) last_date: Option<u32>,
    pub(crate) file_mtime_ns: Option<i64>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum StateShadowComparison {
    Matched,
    Mismatched(String),
    Unavailable,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct StateShadowStats {
    pub(crate) index_available: bool,
    pub(crate) bootstrap_complete: bool,
    pub(crate) index_healthy: bool,
    pub(crate) indexed_rows: usize,
    pub(crate) compared: usize,
    pub(crate) matched: usize,
    pub(crate) mismatched: usize,
    pub(crate) unavailable: usize,
    pub(crate) mismatch_samples: Vec<String>,
    pub(crate) index_error: Option<String>,
}

impl StateShadowStats {
    pub(crate) fn record(
        &mut self,
        exchange: &str,
        symbol: &str,
        comparison: StateShadowComparison,
    ) {
        match comparison {
            StateShadowComparison::Matched => {
                self.compared += 1;
                self.matched += 1;
            }
            StateShadowComparison::Mismatched(reason) => {
                self.compared += 1;
                self.mismatched += 1;
                if self.mismatch_samples.len() < STATE_SHADOW_SAMPLE_LIMIT {
                    self.mismatch_samples
                        .push(format!("{exchange}:{symbol} {reason}"));
                }
            }
            StateShadowComparison::Unavailable => {
                self.unavailable += 1;
            }
        }
    }

    pub(crate) fn summary(&self) -> String {
        format!(
            "index available={}; bootstrap complete={}; healthy={}; indexed rows={}; compared={}; matched={}; mismatched={}; unavailable={}",
            self.index_available,
            self.bootstrap_complete,
            self.index_healthy,
            self.indexed_rows,
            self.compared,
            self.matched,
            self.mismatched,
            self.unavailable
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct BaselineFileIdentity {
    pub(crate) relative_path: String,
    pub(crate) file_length: u64,
    pub(crate) file_mtime_ns: Option<i64>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum BaselineFastPathFallback {
    IndexUnavailable,
    IndexUnhealthy,
    MissingVerifiedRow,
    StateGenerationMismatch,
    RelativePathMismatch,
    StateShapeMismatch,
    FileLengthMismatch,
    ModifiedTimeUnavailable,
    ModifiedTimeMismatch,
}

impl BaselineFastPathFallback {
    pub(crate) fn label(&self) -> &'static str {
        match self {
            Self::IndexUnavailable => "index unavailable",
            Self::IndexUnhealthy => "index unhealthy",
            Self::MissingVerifiedRow => "missing VERIFIED row",
            Self::StateGenerationMismatch => "state generation mismatch",
            Self::RelativePathMismatch => "relative path mismatch",
            Self::StateShapeMismatch => "state shape mismatch",
            Self::FileLengthMismatch => "file length mismatch",
            Self::ModifiedTimeUnavailable => "modified time unavailable",
            Self::ModifiedTimeMismatch => "modified time mismatch",
        }
    }

    pub(crate) fn is_metadata_mismatch(&self) -> bool {
        matches!(
            self,
            Self::FileLengthMismatch | Self::ModifiedTimeUnavailable | Self::ModifiedTimeMismatch
        )
    }

    fn is_state_mismatch(&self) -> bool {
        matches!(
            self,
            Self::StateGenerationMismatch | Self::RelativePathMismatch | Self::StateShapeMismatch
        )
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum BaselineFastPathDecision {
    Trusted,
    Fallback(BaselineFastPathFallback),
}

#[derive(Clone, Debug, Default)]
pub(crate) struct BaselineFastPathStats {
    pub(crate) index_available: bool,
    pub(crate) bootstrap_complete: bool,
    pub(crate) index_healthy: bool,
    pub(crate) indexed_rows: usize,
    pub(crate) index_generation: i64,
    pub(crate) candidates: usize,
    pub(crate) eligible: usize,
    pub(crate) fast: usize,
    pub(crate) fallback: usize,
    pub(crate) missing_physical: usize,
    pub(crate) missing_rows: usize,
    pub(crate) metadata_mismatch: usize,
    pub(crate) state_mismatch: usize,
    pub(crate) index_untrusted: usize,
    pub(crate) physical_opens: usize,
    pub(crate) fallback_samples: Vec<String>,
    pub(crate) index_error: Option<String>,
}

impl BaselineFastPathStats {
    fn record_fallback(&mut self, exchange: &str, symbol: &str, reason: BaselineFastPathFallback) {
        self.fallback += 1;
        match reason {
            BaselineFastPathFallback::MissingVerifiedRow => self.missing_rows += 1,
            BaselineFastPathFallback::IndexUnavailable
            | BaselineFastPathFallback::IndexUnhealthy => self.index_untrusted += 1,
            _ if reason.is_metadata_mismatch() => self.metadata_mismatch += 1,
            _ if reason.is_state_mismatch() => self.state_mismatch += 1,
            _ => {}
        }

        if self.fallback_samples.len() < BASELINE_FAST_PATH_SAMPLE_LIMIT {
            self.fallback_samples
                .push(format!("{exchange}:{symbol} {}", reason.label()));
        }
    }

    pub(crate) fn summary(&self) -> String {
        format!(
            "index available={}; bootstrap complete={}; healthy={}; generation={}; indexed rows={}; candidates={}; eligible={}; fast={}; fallback={}; missing physical={}; missing rows={}; metadata mismatch={}; state mismatch={}; index untrusted={}; physical opens={}",
            self.index_available,
            self.bootstrap_complete,
            self.index_healthy,
            self.index_generation,
            self.indexed_rows,
            self.candidates,
            self.eligible,
            self.fast,
            self.fallback,
            self.missing_physical,
            self.missing_rows,
            self.metadata_mismatch,
            self.state_mismatch,
            self.index_untrusted,
            self.physical_opens
        )
    }
}

#[derive(Clone, Debug, Default)]
pub(crate) struct AppendNewestFastHintStats {
    pub(crate) index_available: bool,
    pub(crate) bootstrap_complete: bool,
    pub(crate) index_healthy: bool,
    pub(crate) index_generation: i64,
    pub(crate) indexed_rows: usize,
    pub(crate) candidates: usize,
    pub(crate) hinted: usize,
    pub(crate) fallback: usize,
    pub(crate) missing_rows: usize,
    pub(crate) state_mismatch: usize,
    pub(crate) index_untrusted: usize,
    pub(crate) fallback_samples: Vec<String>,
    pub(crate) index_error: Option<String>,
}

impl AppendNewestFastHintStats {
    fn record_fallback(&mut self, exchange: &str, symbol: &str, reason: &str) {
        self.fallback += 1;
        if self.fallback_samples.len() < BASELINE_FAST_PATH_SAMPLE_LIMIT {
            self.fallback_samples
                .push(format!("{exchange}:{symbol} {reason}"));
        }
    }
}

pub(crate) fn expected_eod_relative_path(exchange: &str, symbol: &str) -> String {
    format!("eod_data/{exchange}/{symbol}.eod")
}

pub(crate) fn classify_recovery_baseline_fast_path(
    index_available: bool,
    index_healthy: bool,
    index_generation: i64,
    physical: &BaselineFileIdentity,
    indexed: Option<&VerifiedBinaryState>,
) -> BaselineFastPathDecision {
    if !index_available {
        return BaselineFastPathDecision::Fallback(BaselineFastPathFallback::IndexUnavailable);
    }
    if !index_healthy {
        return BaselineFastPathDecision::Fallback(BaselineFastPathFallback::IndexUnhealthy);
    }

    let Some(indexed) = indexed else {
        return BaselineFastPathDecision::Fallback(BaselineFastPathFallback::MissingVerifiedRow);
    };

    if indexed.state_generation != index_generation {
        return BaselineFastPathDecision::Fallback(
            BaselineFastPathFallback::StateGenerationMismatch,
        );
    }
    if indexed.relative_path != physical.relative_path {
        return BaselineFastPathDecision::Fallback(BaselineFastPathFallback::RelativePathMismatch);
    }

    let expected_payload = (indexed.record_count as u64).checked_mul(RECORD_SIZE as u64);
    let expected_length =
        expected_payload.and_then(|payload| (HEADER_SIZE as u64).checked_add(payload));
    let valid_date_shape = if indexed.record_count == 0 {
        indexed.first_date.is_none() && indexed.last_date.is_none()
    } else {
        indexed.first_date.is_some() && indexed.last_date.is_some()
    };
    if expected_length != Some(indexed.file_length) || !valid_date_shape {
        return BaselineFastPathDecision::Fallback(BaselineFastPathFallback::StateShapeMismatch);
    }

    if physical.file_length != indexed.file_length {
        return BaselineFastPathDecision::Fallback(BaselineFastPathFallback::FileLengthMismatch);
    }

    let Some(file_mtime_ns) = physical.file_mtime_ns else {
        return BaselineFastPathDecision::Fallback(
            BaselineFastPathFallback::ModifiedTimeUnavailable,
        );
    };
    if file_mtime_ns != indexed.file_mtime_ns {
        return BaselineFastPathDecision::Fallback(BaselineFastPathFallback::ModifiedTimeMismatch);
    }

    BaselineFastPathDecision::Trusted
}

pub(crate) fn recovery_baseline_from_verified_state(
    exchange: String,
    symbol: String,
    target_dates: Vec<u32>,
    first_incoming_date: u32,
    indexed: &VerifiedBinaryState,
) -> RecoveryBinaryBaseline {
    let kind = if indexed
        .last_date
        .map(|date| first_incoming_date > date)
        .unwrap_or(true)
    {
        RecoveryBinaryBaselineKind::AppendNewest
    } else {
        RecoveryBinaryBaselineKind::Conservative
    };

    RecoveryBinaryBaseline {
        exchange,
        symbol,
        kind,
        existed_before: true,
        record_count: indexed.record_count,
        price_scale: indexed.price_scale,
        file_length: indexed.file_length,
        target_dates,
    }
}

pub(crate) fn classify_recovery_state_shadow(
    physical: &PhysicalRecoveryPreState,
    indexed: Option<&VerifiedBinaryState>,
) -> StateShadowComparison {
    let Some(indexed) = indexed else {
        return StateShadowComparison::Unavailable;
    };

    if !physical.existed_before {
        return StateShadowComparison::Mismatched(
            "physical file absent but VERIFIED state row exists".to_string(),
        );
    }

    let mut differences = Vec::new();
    if physical.record_count != indexed.record_count {
        differences.push(format!(
            "record_count physical={} indexed={}",
            physical.record_count, indexed.record_count
        ));
    }
    if physical.price_scale != indexed.price_scale {
        differences.push(format!(
            "price_scale physical={} indexed={}",
            physical.price_scale, indexed.price_scale
        ));
    }
    if physical.file_length != indexed.file_length {
        differences.push(format!(
            "file_length physical={} indexed={}",
            physical.file_length, indexed.file_length
        ));
    }
    if physical.last_date != indexed.last_date {
        differences.push(format!(
            "last_date physical={:?} indexed={:?}",
            physical.last_date, indexed.last_date
        ));
    }

    match physical.file_mtime_ns {
        Some(file_mtime_ns) if file_mtime_ns != indexed.file_mtime_ns => {
            differences.push(format!(
                "file_mtime_ns physical={} indexed={}",
                file_mtime_ns, indexed.file_mtime_ns
            ));
        }
        None if differences.is_empty() => {
            return StateShadowComparison::Unavailable;
        }
        _ => {}
    }

    if differences.is_empty() {
        StateShadowComparison::Matched
    } else {
        StateShadowComparison::Mismatched(differences.join(", "))
    }
}

pub(crate) struct BarBatchTiming {
    pub(crate) parsed_jobs: usize,
    pub(crate) parsed_rows: usize,
    pub(crate) duplicate_symbol_date_rows: usize,
    pub(crate) duplicate_symbol_date_samples: Vec<String>,
    pub(crate) binary_symbols: usize,
    pub(crate) binary_workers: usize,
    pub(crate) binary_inserted_dates: usize,
    pub(crate) binary_changed_dates: usize,
    pub(crate) binary_unchanged_dates: usize,
    pub(crate) binary_inserted_symbols: usize,
    pub(crate) binary_changed_symbols: usize,
    pub(crate) binary_unchanged_symbols: usize,
    pub(crate) binary_errors: usize,
    pub(crate) binary_diagnostics: BarBatchDiagnosticsSummary,
    pub(crate) append_newest_fast_hint_stats: AppendNewestFastHintStats,
    pub(crate) metadata_upsert_ms: u128,
    pub(crate) transaction_commit_ms: u128,
    pub(crate) binary_filter_ms: u128,
    pub(crate) binary_write_ms: u128,
}

#[derive(Clone)]
pub(crate) struct BarBatchRecord {
    pub(crate) file_index: usize,
    pub(crate) record: EodRecord,
}

pub(crate) struct BarBatchWriteResult {
    pub(crate) error: Option<String>,
    pub(crate) inserted_rows_by_file: Vec<(usize, usize)>,
    /// Rows written over an already-present date, per parsed file index.
    pub(crate) replaced_rows_by_file: Vec<(usize, usize)>,
    pub(crate) stats: BinaryAppendMergeStats,
    pub(crate) diagnostics: BinaryWriteDiagnostics,
}

#[derive(Default)]
pub(crate) struct BarBatchWriteStats {
    pub(crate) inserted_dates: usize,
    pub(crate) changed_dates: usize,
    pub(crate) unchanged_dates: usize,
    pub(crate) inserted_symbols: usize,
    pub(crate) changed_symbols: usize,
    pub(crate) unchanged_symbols: usize,
    pub(crate) errors: usize,
    pub(crate) new_files: usize,
    pub(crate) append_newest: usize,
    pub(crate) rewrite_tail: usize,
    pub(crate) update_existing: usize,
    pub(crate) insert_historical: usize,
    pub(crate) no_op: usize,
    pub(crate) exists_us: u128,
    pub(crate) open_us: u128,
    pub(crate) header_read_us: u128,
    pub(crate) last_date_read_us: u128,
    pub(crate) sort_us: u128,
    pub(crate) lookup_us: u128,
    pub(crate) tail_read_us: u128,
    pub(crate) new_file_write_us: u128,
    pub(crate) seek_us: u128,
    pub(crate) data_write_us: u128,
    pub(crate) byte_shift_us: u128,
    pub(crate) set_len_us: u128,
    pub(crate) header_write_us: u128,
    pub(crate) flush_us: u128,
    pub(crate) flush_calls: usize,
    pub(crate) sync_data_us: u128,
    pub(crate) sync_data_calls: usize,
    pub(crate) deferred_sync_calls: usize,
    pub(crate) append_newest_fast_trusted: usize,
    pub(crate) append_newest_fast_fast: usize,
    pub(crate) append_newest_fast_fallback: usize,
    pub(crate) append_newest_fast_metadata_changed: usize,
    pub(crate) append_newest_fast_not_newest: usize,
    pub(crate) append_newest_fast_state_mismatch: usize,
    pub(crate) header_classification_reads: usize,
    pub(crate) last_date_classification_reads: usize,
    pub(crate) measured_total_us: u128,
    pub(crate) symbol_total_us: Vec<u128>,
}

#[derive(Default)]
pub(crate) struct BarBatchDiagnosticsSummary {
    pub(crate) new_files: usize,
    pub(crate) append_newest: usize,
    pub(crate) rewrite_tail: usize,
    pub(crate) update_existing: usize,
    pub(crate) insert_historical: usize,
    pub(crate) no_op: usize,
    pub(crate) exists_us: u128,
    pub(crate) open_us: u128,
    pub(crate) header_read_us: u128,
    pub(crate) last_date_read_us: u128,
    pub(crate) sort_us: u128,
    pub(crate) lookup_us: u128,
    pub(crate) tail_read_us: u128,
    pub(crate) new_file_write_us: u128,
    pub(crate) seek_us: u128,
    pub(crate) data_write_us: u128,
    pub(crate) byte_shift_us: u128,
    pub(crate) set_len_us: u128,
    pub(crate) header_write_us: u128,
    pub(crate) flush_us: u128,
    pub(crate) flush_calls: usize,
    pub(crate) sync_data_us: u128,
    pub(crate) sync_data_calls: usize,
    pub(crate) deferred_sync_calls: usize,
    pub(crate) append_newest_fast_trusted: usize,
    pub(crate) append_newest_fast_fast: usize,
    pub(crate) append_newest_fast_fallback: usize,
    pub(crate) append_newest_fast_metadata_changed: usize,
    pub(crate) append_newest_fast_not_newest: usize,
    pub(crate) append_newest_fast_state_mismatch: usize,
    pub(crate) header_classification_reads: usize,
    pub(crate) last_date_classification_reads: usize,
    pub(crate) measured_total_us: u128,
    pub(crate) p50_symbol_us: u128,
    pub(crate) p95_symbol_us: u128,
    pub(crate) max_symbol_us: u128,
}

impl BarBatchWriteStats {
    fn record(&mut self, result: &BarBatchWriteResult) {
        let diagnostics = &result.diagnostics;
        self.measured_total_us += diagnostics.total_us;
        self.symbol_total_us.push(diagnostics.total_us);
        self.exists_us += diagnostics.exists_us;
        self.open_us += diagnostics.open_us;
        self.header_read_us += diagnostics.header_read_us;
        self.last_date_read_us += diagnostics.last_date_read_us;
        self.sort_us += diagnostics.sort_us;
        self.lookup_us += diagnostics.lookup_us;
        self.tail_read_us += diagnostics.tail_read_us;
        self.new_file_write_us += diagnostics.new_file_write_us;
        self.seek_us += diagnostics.seek_us;
        self.data_write_us += diagnostics.data_write_us;
        self.byte_shift_us += diagnostics.byte_shift_us;
        self.set_len_us += diagnostics.set_len_us;
        self.header_write_us += diagnostics.header_write_us;
        self.flush_us += diagnostics.flush_us;
        self.flush_calls += diagnostics.flush_calls;
        self.sync_data_us += diagnostics.sync_data_us;
        self.sync_data_calls += diagnostics.sync_data_calls;
        self.deferred_sync_calls += diagnostics.deferred_sync_calls;
        self.append_newest_fast_trusted += diagnostics.append_newest_fast_trusted;
        self.append_newest_fast_fast += diagnostics.append_newest_fast_fast;
        self.append_newest_fast_fallback += diagnostics.append_newest_fast_fallback;
        self.append_newest_fast_metadata_changed += diagnostics.append_newest_fast_metadata_changed;
        self.append_newest_fast_not_newest += diagnostics.append_newest_fast_not_newest;
        self.append_newest_fast_state_mismatch += diagnostics.append_newest_fast_state_mismatch;
        self.header_classification_reads += diagnostics.header_classification_reads;
        self.last_date_classification_reads += diagnostics.last_date_classification_reads;

        if result.error.is_some() {
            self.errors += 1;
            return;
        }

        match diagnostics.path {
            BinaryWritePath::NoOp => self.no_op += 1,
            BinaryWritePath::NewFile => self.new_files += 1,
            BinaryWritePath::AppendNewest => self.append_newest += 1,
            BinaryWritePath::RewriteTail => self.rewrite_tail += 1,
            BinaryWritePath::UpdateExisting => self.update_existing += 1,
            BinaryWritePath::InsertHistorical => self.insert_historical += 1,
        }

        let inserted_dates = result.stats.inserted_dates.len();
        let changed_dates = result.stats.changed_existing_dates.len();
        let unchanged_dates = result.stats.unchanged_existing_dates.len();

        self.inserted_dates += inserted_dates;
        self.changed_dates += changed_dates;
        self.unchanged_dates += unchanged_dates;

        if inserted_dates > 0 {
            self.inserted_symbols += 1;
        }
        if changed_dates > 0 {
            self.changed_symbols += 1;
        }
        if inserted_dates == 0 && changed_dates == 0 && unchanged_dates > 0 {
            self.unchanged_symbols += 1;
        }
    }

    fn diagnostics_summary(&self) -> BarBatchDiagnosticsSummary {
        let mut totals = self.symbol_total_us.clone();
        totals.sort_unstable();
        BarBatchDiagnosticsSummary {
            new_files: self.new_files,
            append_newest: self.append_newest,
            rewrite_tail: self.rewrite_tail,
            update_existing: self.update_existing,
            insert_historical: self.insert_historical,
            no_op: self.no_op,
            exists_us: self.exists_us,
            open_us: self.open_us,
            header_read_us: self.header_read_us,
            last_date_read_us: self.last_date_read_us,
            sort_us: self.sort_us,
            lookup_us: self.lookup_us,
            tail_read_us: self.tail_read_us,
            new_file_write_us: self.new_file_write_us,
            seek_us: self.seek_us,
            data_write_us: self.data_write_us,
            byte_shift_us: self.byte_shift_us,
            set_len_us: self.set_len_us,
            header_write_us: self.header_write_us,
            flush_us: self.flush_us,
            flush_calls: self.flush_calls,
            sync_data_us: self.sync_data_us,
            sync_data_calls: self.sync_data_calls,
            deferred_sync_calls: self.deferred_sync_calls,
            append_newest_fast_trusted: self.append_newest_fast_trusted,
            append_newest_fast_fast: self.append_newest_fast_fast,
            append_newest_fast_fallback: self.append_newest_fast_fallback,
            append_newest_fast_metadata_changed: self.append_newest_fast_metadata_changed,
            append_newest_fast_not_newest: self.append_newest_fast_not_newest,
            append_newest_fast_state_mismatch: self.append_newest_fast_state_mismatch,
            header_classification_reads: self.header_classification_reads,
            last_date_classification_reads: self.last_date_classification_reads,
            measured_total_us: self.measured_total_us,
            p50_symbol_us: percentile_us(&totals, 50),
            p95_symbol_us: percentile_us(&totals, 95),
            max_symbol_us: totals.last().copied().unwrap_or(0),
        }
    }
}

pub(crate) fn percentile_us(sorted_values: &[u128], percentile: usize) -> u128 {
    if sorted_values.is_empty() {
        return 0;
    }
    let index = ((sorted_values.len() - 1) * percentile) / 100;
    sorted_values[index]
}

/// What the journal records about the request behind a batch.
pub(crate) struct RecoveryRequest {
    pub(crate) mode: String,
    pub(crate) requested_start_date: String,
    pub(crate) requested_end_date: String,
    pub(crate) selected_exchanges: Vec<String>,
    pub(crate) excluded_series: Vec<String>,
    pub(crate) download_workers: u32,
}

impl RecoveryRequest {
    /// For a batch without download settings: the dates and exchanges that it holds.
    pub(crate) fn from_files(mode: &str, parsed_files: &[BarBatchFile]) -> AppResult<Self> {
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

pub(crate) fn prepare_recovery_session(
    database_file_path: &Path,
    parsed_files: &[BarBatchFile],
    request: RecoveryRequest,
) -> AppResult<(
    RecoverySessionHandle,
    StateShadowStats,
    BaselineFastPathStats,
)> {
    let database_folder = database_file_path
        .parent()
        .ok_or_else(|| "Active database file has no parent folder.".to_string())?;
    let connection = open_database_connection(database_file_path)?;
    let storage_mode = get_price_storage_mode(&connection)?;
    drop(connection);

    let mut symbols = HashSet::<(String, String)>::new();
    let mut rows = Vec::<RecoveryJournalRow>::new();
    let mut jobs = Vec::<RecoveryJobSummary>::new();
    let mut binary_records = HashMap::<String, HashMap<String, Vec<BarBatchRecord>>>::new();
    for parsed in parsed_files {
        jobs.push(RecoveryJobSummary {
            exchange: parsed.exchange.clone(),
            trade_date: parsed.trade_date.clone(),
            row_count: parsed.rows.len(),
            max_volume: parsed.max_volume,
        });
        for row in &parsed.rows {
            symbols.insert((parsed.exchange.clone(), row.symbol.clone()));
            // Keep the original journal order and SQL-facing source fields. The
            // index here identifies a journal row rather than a parsed file.
            binary_records
                .entry(parsed.exchange.clone())
                .or_default()
                .entry(row.symbol.clone())
                .or_default()
                .push(BarBatchRecord {
                    file_index: rows.len(),
                    record: row.binary_record,
                });
            rows.push(recovery_row_from_parsed(&parsed.exchange, row));
        }
    }

    // Use exactly the same stable per-symbol sorting and previous-close
    // normalization as the binary writer, before persisting the journal.
    // Only the encoded binary value changes; source/SQLite prev_close stays
    // untouched. Do not weaken the subsequent exact byte comparisons.
    for symbol_records in sort_binary_records(binary_records).into_values() {
        for records in symbol_records.into_values() {
            for record in records {
                rows[record.file_index].binary_prev_close = record.record.prev_close;
            }
        }
    }

    let binary_workers = if symbols.is_empty() {
        0
    } else {
        binary_worker_count(symbols.len())
    };
    let (binary_baselines, state_shadow_stats, baseline_fast_path_stats) =
        capture_recovery_binary_baselines(database_folder, parsed_files)?;
    let session = create_prepared_session(
        database_folder,
        RecoverySessionSpec {
            sqlite_key: Some(CanonicalAccess::sqlite_key_for_file(database_file_path)?),
            mode: request.mode,
            requested_start_date: request.requested_start_date,
            requested_end_date: request.requested_end_date,
            selected_exchanges: request.selected_exchanges,
            excluded_series: request.excluded_series,
            download_workers: request.download_workers,
            binary_workers,
            price_storage_mode: storage_mode.as_str().to_string(),
            jobs,
            binary_baselines,
            rows,
        },
    )?;

    Ok((session, state_shadow_stats, baseline_fast_path_stats))
}

pub(crate) fn capture_recovery_binary_baselines(
    database_folder: &Path,
    parsed_files: &[BarBatchFile],
) -> AppResult<(
    Vec<RecoveryBinaryBaseline>,
    StateShadowStats,
    BaselineFastPathStats,
)> {
    let mut target_dates = HashMap::<(String, String), Vec<u32>>::new();
    for parsed in parsed_files {
        for row in &parsed.rows {
            target_dates
                .entry((parsed.exchange.clone(), row.symbol.clone()))
                .or_default()
                .push(row.binary_record.date);
        }
    }

    let mut shadow_stats = StateShadowStats::default();
    let mut fast_stats = BaselineFastPathStats::default();
    let shadow_rows = match BinaryStateIndex::open_existing_read_only(database_folder) {
        Ok(index) => {
            let status_result = index.status();
            let rows_result = index.load_verified();

            if let Ok(status) = &status_result {
                shadow_stats.index_available = true;
                shadow_stats.bootstrap_complete = status.bootstrap_complete;
                shadow_stats.index_healthy = status.healthy;
                shadow_stats.indexed_rows = status.indexed;

                fast_stats.index_available = true;
                fast_stats.bootstrap_complete = status.bootstrap_complete;
                fast_stats.index_healthy = status.healthy;
                fast_stats.indexed_rows = status.indexed;
                fast_stats.index_generation = status.generation;
            }

            match (status_result, rows_result) {
                (Ok(_status), Ok(rows)) => Some(rows),
                (status, rows) => {
                    let status_error = status.err();
                    let rows_error = rows.err();
                    let error = format!(
                        "read-only state index unavailable: status={}; rows={}",
                        status_error.as_deref().unwrap_or("ok"),
                        rows_error.as_deref().unwrap_or("ok")
                    );
                    shadow_stats.index_error = Some(error.clone());
                    fast_stats.index_error = Some(error);
                    None
                }
            }
        }
        Err(error) => {
            shadow_stats.index_error = Some(error.clone());
            fast_stats.index_error = Some(error);
            None
        }
    };

    let mut entries = target_dates.into_iter().collect::<Vec<_>>();
    entries.sort_by(|left, right| left.0.cmp(&right.0));
    let mut baselines = Vec::with_capacity(entries.len());

    for ((exchange, symbol), mut dates) in entries {
        fast_stats.candidates += 1;
        dates.sort_unstable();
        dates.dedup();
        let first_incoming_date = *dates
            .first()
            .ok_or_else(|| format!("Missing recovery target date for {}:{}.", exchange, symbol))?;
        let key = BinaryStateKey::new(exchange.clone(), symbol.clone());
        let indexed = shadow_rows.as_ref().and_then(|rows| rows.get(&key));
        let path = database_folder
            .join("eod_data")
            .join(&exchange)
            .join(format!("{}.eod", symbol));

        let metadata = match fs::metadata(&path) {
            Ok(metadata) => metadata,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                fast_stats.missing_physical += 1;
                if fast_stats.index_healthy && indexed.is_some() {
                    fast_stats.state_mismatch += 1;
                    if fast_stats.fallback_samples.len() < BASELINE_FAST_PATH_SAMPLE_LIMIT {
                        fast_stats.fallback_samples.push(format!(
                            "{}:{} physical file absent but VERIFIED state row exists",
                            exchange, symbol
                        ));
                    }
                }

                let physical = PhysicalRecoveryPreState {
                    existed_before: false,
                    record_count: 0,
                    price_scale: DEFAULT_SCALE,
                    file_length: 0,
                    last_date: None,
                    file_mtime_ns: None,
                };
                shadow_stats.record(
                    &exchange,
                    &symbol,
                    classify_recovery_state_shadow(&physical, indexed),
                );
                baselines.push(RecoveryBinaryBaseline {
                    exchange,
                    symbol,
                    kind: RecoveryBinaryBaselineKind::Conservative,
                    existed_before: false,
                    record_count: 0,
                    price_scale: DEFAULT_SCALE,
                    file_length: 0,
                    target_dates: dates,
                });
                continue;
            }
            Err(error) => {
                return Err(format!(
                    "Cannot inspect Bhavcopy recovery baseline file {}:{}: {}",
                    exchange, symbol, error
                ));
            }
        };

        let physical_identity = BaselineFileIdentity {
            relative_path: expected_eod_relative_path(&exchange, &symbol),
            file_length: metadata.len(),
            file_mtime_ns: eod_binary_state_modified_time_ns(&metadata).ok(),
        };

        if fast_stats.index_healthy && indexed.is_some() {
            fast_stats.eligible += 1;
        }

        match classify_recovery_baseline_fast_path(
            fast_stats.index_available,
            fast_stats.index_healthy,
            fast_stats.index_generation,
            &physical_identity,
            indexed,
        ) {
            BaselineFastPathDecision::Trusted => {
                let indexed = indexed.expect("trusted fast path requires VERIFIED state row");
                fast_stats.fast += 1;
                baselines.push(recovery_baseline_from_verified_state(
                    exchange,
                    symbol,
                    dates,
                    first_incoming_date,
                    indexed,
                ));
                continue;
            }
            BaselineFastPathDecision::Fallback(reason) => {
                fast_stats.record_fallback(&exchange, &symbol, reason);
            }
        }

        fast_stats.physical_opens += 1;
        let binary = BinaryEodFile::open(&path).map_err(|error| {
            format!(
                "Cannot prepare Bhavcopy recovery baseline for {}:{}: {}",
                exchange, symbol, error
            )
        })?;
        let expected_length =
            (HEADER_SIZE + binary.header.record_count as usize * RECORD_SIZE) as u64;
        if metadata.len() != expected_length {
            return Err(format!(
                "Refusing protected Bhavcopy import because {}:{} is structurally inconsistent before mutation: header count {} expects {} bytes, found {} bytes.",
                exchange,
                symbol,
                binary.header.record_count,
                expected_length,
                metadata.len()
            ));
        }
        let last_date = if binary.header.record_count == 0 {
            None
        } else {
            binary.read_latest(1)?.first().map(|record| record.date)
        };
        let kind = if last_date
            .map(|date| first_incoming_date > date)
            .unwrap_or(true)
        {
            RecoveryBinaryBaselineKind::AppendNewest
        } else {
            RecoveryBinaryBaselineKind::Conservative
        };

        let physical = PhysicalRecoveryPreState {
            existed_before: true,
            record_count: binary.header.record_count,
            price_scale: binary.header.price_scale,
            file_length: metadata.len(),
            last_date,
            file_mtime_ns: physical_identity.file_mtime_ns,
        };
        shadow_stats.record(
            &exchange,
            &symbol,
            classify_recovery_state_shadow(&physical, indexed),
        );

        baselines.push(RecoveryBinaryBaseline {
            exchange,
            symbol,
            kind,
            existed_before: true,
            record_count: binary.header.record_count,
            price_scale: binary.header.price_scale,
            file_length: metadata.len(),
            target_dates: dates,
        });
    }

    Ok((baselines, shadow_stats, fast_stats))
}

pub(crate) fn build_append_newest_fast_hints(
    database_folder: &Path,
    baselines: &[RecoveryBinaryBaseline],
) -> (
    HashMap<(String, String), BinaryAppendNewestHint>,
    AppendNewestFastHintStats,
) {
    let append_baselines = baselines
        .iter()
        .filter(|baseline| {
            baseline.existed_before
                && matches!(&baseline.kind, RecoveryBinaryBaselineKind::AppendNewest)
        })
        .collect::<Vec<_>>();

    let mut stats = AppendNewestFastHintStats {
        candidates: append_baselines.len(),
        ..AppendNewestFastHintStats::default()
    };
    let mut hints = HashMap::<(String, String), BinaryAppendNewestHint>::new();

    if append_baselines.is_empty() {
        return (hints, stats);
    }

    let index = match BinaryStateIndex::open_existing_read_only(database_folder) {
        Ok(index) => index,
        Err(error) => {
            stats.index_error = Some(error);
            stats.index_untrusted = stats.candidates;
            stats.fallback = stats.candidates;
            return (hints, stats);
        }
    };

    let status = match index.status() {
        Ok(status) => status,
        Err(error) => {
            stats.index_available = true;
            stats.index_error = Some(error);
            stats.index_untrusted = stats.candidates;
            stats.fallback = stats.candidates;
            return (hints, stats);
        }
    };

    stats.index_available = true;
    stats.bootstrap_complete = status.bootstrap_complete;
    stats.index_healthy = status.healthy;
    stats.index_generation = status.generation;
    stats.indexed_rows = status.indexed;

    if !status.healthy {
        stats.index_untrusted = stats.candidates;
        stats.fallback = stats.candidates;
        return (hints, stats);
    }

    let rows = match index.load_verified() {
        Ok(rows) => rows,
        Err(error) => {
            stats.index_error = Some(error);
            stats.index_untrusted = stats.candidates;
            stats.fallback = stats.candidates;
            return (hints, stats);
        }
    };

    for baseline in append_baselines {
        let key = BinaryStateKey::new(baseline.exchange.clone(), baseline.symbol.clone());
        let Some(indexed) = rows.get(&key) else {
            stats.missing_rows += 1;
            stats.record_fallback(&baseline.exchange, &baseline.symbol, "missing VERIFIED row");
            continue;
        };

        let expected_payload = (indexed.record_count as u64).checked_mul(RECORD_SIZE as u64);
        let expected_length =
            expected_payload.and_then(|payload| (HEADER_SIZE as u64).checked_add(payload));
        let expected_relative_path =
            expected_eod_relative_path(&baseline.exchange, &baseline.symbol);
        let first_target_date = baseline.target_dates.iter().copied().min();
        let state_matches = indexed.state_generation == status.generation
            && indexed.relative_path == expected_relative_path
            && indexed.record_count == baseline.record_count
            && indexed.price_scale == baseline.price_scale
            && indexed.file_length == baseline.file_length
            && expected_length == Some(indexed.file_length)
            && indexed.record_count > 0
            && indexed.first_date.is_some()
            && indexed.last_date.is_some()
            && matches!(
                (first_target_date, indexed.last_date),
                (Some(first), Some(last)) if first > last
            );

        if !state_matches {
            stats.state_mismatch += 1;
            stats.record_fallback(
                &baseline.exchange,
                &baseline.symbol,
                "state/baseline mismatch",
            );
            continue;
        }

        hints.insert(
            (baseline.exchange.clone(), baseline.symbol.clone()),
            BinaryAppendNewestHint {
                record_count: indexed.record_count,
                price_scale: indexed.price_scale,
                file_length: indexed.file_length,
                file_mtime_ns: indexed.file_mtime_ns,
                last_date: indexed
                    .last_date
                    .expect("V1.4 state match requires an indexed last date"),
            },
        );
        stats.hinted += 1;
    }

    (hints, stats)
}

pub(crate) fn recovery_row_from_parsed(exchange: &str, row: &BarBatchRow) -> RecoveryJournalRow {
    RecoveryJournalRow {
        exchange: exchange.to_string(),
        trade_date: row.trade_date.clone(),
        symbol: row.symbol.clone(),
        instrument_name: row.instrument_name.clone(),
        series: row.series.clone(),
        isin: row.isin.clone(),
        open: row.open,
        high: row.high,
        low: row.low,
        close: row.close,
        prev_close: row.prev_close,
        volume: row.volume,
        oi: row.oi,
        trades: row.trades,
        binary_date: row.binary_record.date,
        binary_flags: row.binary_record.flags,
        binary_open: row.binary_record.open,
        binary_high: row.binary_record.high,
        binary_low: row.binary_record.low,
        binary_close: row.binary_record.close,
        binary_prev_close: row.binary_record.prev_close,
        binary_volume: row.binary_record.volume,
        binary_oi: row.binary_record.oi,
    }
}

pub(crate) fn parsed_files_from_recovery_session(
    session: &LoadedRecoverySession,
) -> AppResult<Vec<BarBatchFile>> {
    let mut parsed_files = Vec::<BarBatchFile>::new();
    for job in &session.manifest.jobs {
        let rows = session
            .rows
            .iter()
            .filter(|row| row.exchange == job.exchange && row.trade_date == job.trade_date)
            .map(|row| BarBatchRow {
                symbol: row.symbol.clone(),
                instrument_name: row.instrument_name.clone(),
                series: row.series.clone(),
                isin: row.isin.clone(),
                trade_date: row.trade_date.clone(),
                open: row.open,
                high: row.high,
                low: row.low,
                close: row.close,
                prev_close: row.prev_close,
                volume: row.volume,
                oi: row.oi,
                trades: row.trades,
                binary_record: EodRecord {
                    date: row.binary_date,
                    flags: row.binary_flags,
                    open: row.binary_open,
                    high: row.binary_high,
                    low: row.binary_low,
                    close: row.binary_close,
                    prev_close: row.binary_prev_close,
                    volume: row.binary_volume,
                    oi: row.binary_oi,
                },
            })
            .collect::<Vec<_>>();
        if rows.len() != job.row_count {
            return Err(format!(
                "Bhavcopy recovery session {} job {} {} expected {} rows but journal contains {}.",
                session.manifest.session_id,
                job.exchange,
                job.trade_date,
                job.row_count,
                rows.len()
            ));
        }
        parsed_files.push(BarBatchFile {
            exchange: job.exchange.clone(),
            trade_date: job.trade_date.clone(),
            rows,
            max_volume: job.max_volume,
            debug: None,
        });
    }
    Ok(parsed_files)
}

/// What one file of a batch added to the price store.
pub(crate) struct BarFileResult {
    pub(crate) rows_inserted: usize,
    /// Records written over an existing date (binary store).
    pub(crate) rows_replaced: usize,
    pub(crate) max_volume: u64,
}

/// Write the rows that `masks` keeps, one mask for each file and one flag for
/// each of its rows. The caller holds the canonical writer lease.
pub(crate) fn insert_bar_files(
    database_file_path: &Path,
    parsed_files: &[BarBatchFile],
    masks: &[Vec<bool>],
    append_durability: BinaryWriteDurability,
    recovery_baselines: Option<&[RecoveryBinaryBaseline]>,
) -> AppResult<(Vec<BarFileResult>, BarBatchTiming)> {
    let mut connection = open_database_connection(database_file_path)?;
    let storage_mode = get_price_storage_mode(&connection)?;
    let binary_only = storage_mode == PriceStorageMode::Binary;
    let parsed_jobs = parsed_files.len();
    let parsed_rows = parsed_files
        .iter()
        .map(|parsed| parsed.rows.len())
        .sum::<usize>();
    let (duplicate_symbol_date_rows, duplicate_symbol_date_samples) =
        find_duplicate_symbol_date_rows(parsed_files);
    let mut results = parsed_files
        .iter()
        .enumerate()
        .map(|(i, parsed)| BarFileResult {
            rows_inserted: 0,
            rows_replaced: 0,
            max_volume: parsed
                .rows
                .iter()
                .zip(&masks[i])
                .filter(|(_, keep)| **keep)
                .map(|(row, _)| row.volume.max(0) as u64)
                .max()
                .unwrap_or(0),
        })
        .collect::<Vec<_>>();
    let mut binary_records = HashMap::<String, HashMap<String, Vec<BarBatchRecord>>>::new();
    let metadata_upsert_started = Instant::now();

    let transaction = connection
        .transaction()
        .map_err(|error| error.to_string())?;
    let mut insert_instrument = transaction
        .prepare(
            "
              INSERT INTO instruments (symbol, exchange, name, series, isin, series_as_of_date, updated_at)
              VALUES (?, ?, ?, NULLIF(?, ''), NULLIF(?, ''), NULLIF(?, ''), datetime('now'))
              ON CONFLICT(symbol, exchange) DO UPDATE SET
                name = CASE
                  WHEN (instruments.name IS NULL OR instruments.name = '')
                    AND excluded.name IS NOT NULL
                    AND excluded.name <> ''
                    THEN excluded.name
                  ELSE instruments.name
                END,
                series = CASE
                  WHEN excluded.series IS NOT NULL
                    AND (
                      instruments.series_as_of_date IS NULL
                      OR excluded.series_as_of_date >= instruments.series_as_of_date
                    )
                    THEN excluded.series
                  ELSE instruments.series
                END,
                isin = CASE
                  WHEN excluded.isin IS NOT NULL AND excluded.isin <> ''
                    AND (
                      instruments.exchange NOT IN ('BSE', 'NSE')
                      OR instruments.series_as_of_date IS NULL
                      OR excluded.series_as_of_date >= instruments.series_as_of_date
                    )
                    THEN excluded.isin
                  ELSE instruments.isin
                END,
                series_as_of_date = CASE
                  WHEN excluded.series IS NOT NULL
                    AND (
                      instruments.series_as_of_date IS NULL
                      OR excluded.series_as_of_date >= instruments.series_as_of_date
                    )
                    THEN excluded.series_as_of_date
                  ELSE instruments.series_as_of_date
                END,
                updated_at = excluded.updated_at
            ",
        )
        .map_err(|error| error.to_string())?;
    let mut insert_eod = transaction
        .prepare(
            "
              INSERT INTO eod_prices
              (symbol, exchange, date, open, high, low, close, prev_close, volume, open_interest, trades)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(symbol, exchange, date) DO UPDATE SET
                open = excluded.open,
                high = excluded.high,
                low = excluded.low,
                close = excluded.close,
                prev_close = excluded.prev_close,
                volume = excluded.volume,
                open_interest = excluded.open_interest,
                trades = excluded.trades
            ",
        )
        .map_err(|error| error.to_string())?;

    for (file_index, parsed) in parsed_files.iter().enumerate() {
        for (row_index, row) in parsed.rows.iter().enumerate() {
            if !masks[file_index][row_index] {
                continue;
            }
            insert_instrument
                .execute(params![
                    &row.symbol,
                    &parsed.exchange,
                    &row.instrument_name,
                    &row.series,
                    &row.isin,
                    &row.trade_date,
                ])
                .map_err(|error| error.to_string())?;

            if !binary_only {
                insert_eod
                    .execute(params![
                        &row.symbol,
                        &parsed.exchange,
                        &row.trade_date,
                        row.open,
                        row.high,
                        row.low,
                        row.close,
                        row.prev_close,
                        row.volume,
                        row.oi,
                        row.trades,
                    ])
                    .map_err(|error| error.to_string())?;
            }

            binary_records
                .entry(parsed.exchange.clone())
                .or_default()
                .entry(row.symbol.clone())
                .or_default()
                .push(BarBatchRecord {
                    file_index,
                    record: row.binary_record,
                });
            if !binary_only {
                results[file_index].rows_inserted += 1;
            }
        }
    }

    let metadata_upsert_ms = metadata_upsert_started.elapsed().as_millis();
    let binary_symbols = binary_records
        .values()
        .map(|symbol_records| symbol_records.len())
        .sum::<usize>();

    drop(insert_instrument);
    drop(insert_eod);
    let transaction_commit_started = Instant::now();
    transaction.commit().map_err(|error| error.to_string())?;
    let transaction_commit_ms = transaction_commit_started.elapsed().as_millis();

    let binary_filter_ms = 0_u128;
    let mut binary_write_ms = 0_u128;
    let binary_workers = if binary_symbols == 0 {
        0
    } else {
        binary_worker_count(binary_symbols)
    };
    let mut binary_write_stats = BarBatchWriteStats::default();
    let mut append_newest_fast_hint_stats = AppendNewestFastHintStats::default();
    if let Some(folder_path) = database_file_path.parent() {
        let binary_records = sort_binary_records(binary_records);
        let append_newest_hints = if let Some(baselines) = recovery_baselines {
            let (hints, stats) = build_append_newest_fast_hints(folder_path, baselines);
            append_newest_fast_hint_stats = stats;
            hints
        } else {
            HashMap::new()
        };

        let binary_write_started = Instant::now();
        for result in write_binary_records_parallel(
            folder_path,
            binary_records,
            append_durability,
            &append_newest_hints,
        )? {
            binary_write_stats.record(&result);
            if let Some(error) = result.error.as_ref() {
                crate::runtime::log_data_path_event("WARN", error);
            }
            if binary_only {
                for (file_index, rows_inserted) in result.inserted_rows_by_file {
                    results[file_index].rows_inserted += rows_inserted;
                }
                for (file_index, rows_replaced) in result.replaced_rows_by_file {
                    results[file_index].rows_replaced += rows_replaced;
                }
            }
        }
        binary_write_ms = binary_write_started.elapsed().as_millis();
    }
    let binary_diagnostics = binary_write_stats.diagnostics_summary();

    Ok((
        results,
        BarBatchTiming {
            parsed_jobs,
            parsed_rows,
            duplicate_symbol_date_rows,
            duplicate_symbol_date_samples,
            binary_symbols,
            binary_workers,
            binary_inserted_dates: binary_write_stats.inserted_dates,
            binary_changed_dates: binary_write_stats.changed_dates,
            binary_unchanged_dates: binary_write_stats.unchanged_dates,
            binary_inserted_symbols: binary_write_stats.inserted_symbols,
            binary_changed_symbols: binary_write_stats.changed_symbols,
            binary_unchanged_symbols: binary_write_stats.unchanged_symbols,
            binary_errors: binary_write_stats.errors,
            binary_diagnostics,
            append_newest_fast_hint_stats,
            metadata_upsert_ms,
            transaction_commit_ms,
            binary_filter_ms,
            binary_write_ms,
        },
    ))
}

pub(crate) fn sort_binary_records(
    mut binary_records: HashMap<String, HashMap<String, Vec<BarBatchRecord>>>,
) -> HashMap<String, HashMap<String, Vec<BarBatchRecord>>> {
    for symbol_records in binary_records.values_mut() {
        for records in symbol_records.values_mut() {
            records.sort_by_key(|record| record.record.date);
            // AUD-A-08: one record per date before the previous-close fill, so
            // the journal, the fill and the binary writer see the same rows.
            // The last row of a date wins, as in the SQLite upsert and in
            // `binary_eod::keep_last_record_per_date`.
            let mut unique = Vec::<BarBatchRecord>::with_capacity(records.len());
            for record in records.drain(..) {
                match unique.last_mut() {
                    Some(last) if last.record.date == record.record.date => *last = record,
                    _ => unique.push(record),
                }
            }
            *records = unique;
            fill_missing_prev_close(records);
        }
    }
    binary_records
}

/// Debt, sovereign-gold-bond and fund series omit `PREV_CLOSE` in the source, so
/// their stored bars carried `prev_close = 0` and any previous-close read was
/// wrong (56,250 bars across 175 symbols in 2018-2024). Where a symbol has
/// consecutive records inside this batch, fill the gap from the preceding
/// record's close. Values the source did supply are never overwritten, and the
/// first record of a series keeps 0 because nothing precedes it.
///
/// Limitation: this only sees the current batch, so a single-date import of a
/// source that omits `PREV_CLOSE` still writes 0 for that date.
pub(crate) fn fill_missing_prev_close(records: &mut [BarBatchRecord]) -> usize {
    let mut filled = 0;
    for index in 1..records.len() {
        if records[index].record.prev_close == 0 {
            let previous_close = records[index - 1].record.close;
            if previous_close != 0 {
                records[index].record.prev_close = previous_close;
                filled += 1;
            }
        }
    }
    filled
}

pub(crate) fn binary_worker_count(total_symbols: usize) -> usize {
    let available = thread::available_parallelism()
        .map(|count| count.get())
        .unwrap_or(1);
    total_symbols
        .min(available.min(MAX_BINARY_WRITE_WORKERS))
        .max(1)
}

pub(crate) fn flatten_binary_records(
    binary_records: HashMap<String, HashMap<String, Vec<BarBatchRecord>>>,
) -> Vec<(String, String, Vec<BarBatchRecord>)> {
    let mut ordered_records = Vec::<(String, String, Vec<BarBatchRecord>)>::new();
    for (exchange, symbol_records) in binary_records {
        for (symbol, records) in symbol_records {
            ordered_records.push((exchange.clone(), symbol, records));
        }
    }
    ordered_records.sort_by(|left, right| left.0.cmp(&right.0).then_with(|| left.1.cmp(&right.1)));
    ordered_records
}

pub(crate) fn write_binary_records_parallel(
    folder_path: &Path,
    binary_records: HashMap<String, HashMap<String, Vec<BarBatchRecord>>>,
    append_durability: BinaryWriteDurability,
    append_newest_hints: &HashMap<(String, String), BinaryAppendNewestHint>,
) -> AppResult<Vec<BarBatchWriteResult>> {
    let mut ordered_records = flatten_binary_records(sort_binary_records(binary_records));
    let total_symbols = ordered_records.len();
    if total_symbols == 0 {
        return Ok(Vec::new());
    }

    if total_symbols == 1 {
        let (exchange, symbol, records) = ordered_records.pop().unwrap();
        let append_newest_hint = append_newest_hints
            .get(&(exchange.clone(), symbol.clone()))
            .copied();
        return Ok(vec![write_binary_records_for_symbol(
            folder_path,
            exchange,
            symbol,
            records,
            append_durability,
            append_newest_hint,
        )]);
    }

    let worker_count = binary_worker_count(total_symbols);
    let queue = Arc::new(Mutex::new(VecDeque::from(ordered_records)));
    let append_newest_hints = Arc::new(append_newest_hints.clone());
    let folder_path = folder_path.to_path_buf();
    let (result_tx, result_rx) = mpsc::channel::<BarBatchWriteResult>();
    let mut handles = Vec::with_capacity(worker_count);
    let mut spawn_error = None;

    for _ in 0..worker_count {
        let queue = Arc::clone(&queue);
        let result_tx = result_tx.clone();
        let folder_path = folder_path.clone();
        let append_newest_hints = Arc::clone(&append_newest_hints);
        let worker = thread::Builder::new().spawn(move || loop {
            let next_item = {
                let mut queue = queue.lock().expect("bhavcopy binary write queue poisoned");
                queue.pop_front()
            };

            let Some((exchange, symbol, records)) = next_item else {
                break;
            };

            let append_newest_hint = append_newest_hints
                .get(&(exchange.clone(), symbol.clone()))
                .copied();
            let result = write_binary_records_for_symbol(
                &folder_path,
                exchange,
                symbol,
                records,
                append_durability,
                append_newest_hint,
            );
            if result_tx.send(result).is_err() {
                break;
            }
        });
        match worker {
            Ok(handle) => handles.push(handle),
            Err(error) => {
                spawn_error = Some(format!(
                    "Could not start Bhavcopy binary write worker: {error}"
                ));
                break;
            }
        }
    }
    drop(result_tx);

    let results: Vec<_> = result_rx.into_iter().collect();
    let mut worker_panicked = false;
    for handle in handles {
        worker_panicked |= handle.join().is_err();
    }
    // The owner must retain the canonical lease until every started worker exits.
    if let Some(error) = spawn_error {
        return Err(error);
    }
    if worker_panicked || results.len() != total_symbols {
        return Err("Bhavcopy binary write workers did not complete all symbol files.".into());
    }

    Ok(results)
}

pub(crate) fn write_binary_records_for_symbol(
    folder_path: &Path,
    exchange: String,
    symbol: String,
    records: Vec<BarBatchRecord>,
    append_durability: BinaryWriteDurability,
    append_newest_hint: Option<BinaryAppendNewestHint>,
) -> BarBatchWriteResult {
    let eod_records = records
        .iter()
        .map(|record| record.record)
        .collect::<Vec<_>>();
    let bin_path = folder_path
        .join("eod_data")
        .join(&exchange)
        .join(format!("{}.eod", symbol));

    let write_started = Instant::now();
    // AUD-A-05: admission already holds unsafe symbols; refuse here too
    // so no caller can create or truncate a file outside eod_data.
    let write_result = super::data_feed_host::ingest_prepared_binary_bars(
        folder_path,
        "core-bar-batch",
        &exchange,
        &symbol,
        eod_records,
        append_durability,
        append_newest_hint,
    );

    match write_result {
        Ok(result) => BarBatchWriteResult {
            error: None,
            inserted_rows_by_file: count_inserted_rows_by_file(&records, &result.stats),
            replaced_rows_by_file: count_changed_rows_by_file(&records, &result.stats),
            stats: result.stats,
            diagnostics: result.diagnostics,
        },
        Err(error) => {
            let diagnostics = BinaryWriteDiagnostics {
                total_us: write_started.elapsed().as_micros(),
                ..Default::default()
            };
            BarBatchWriteResult {
                error: Some(format!(
                    "Binary write failure for {}:{}: {}: {}",
                    exchange,
                    symbol,
                    bin_path.display(),
                    error
                )),
                inserted_rows_by_file: Vec::new(),
                replaced_rows_by_file: Vec::new(),
                stats: BinaryAppendMergeStats::default(),
                diagnostics,
            }
        }
    }
}

pub(crate) fn count_inserted_rows_by_file(
    records: &[BarBatchRecord],
    stats: &BinaryAppendMergeStats,
) -> Vec<(usize, usize)> {
    if stats.inserted_dates.is_empty() {
        return Vec::new();
    }

    let inserted_dates = stats.inserted_dates.iter().copied().collect::<HashSet<_>>();
    let mut inserted_rows_by_file = HashMap::<usize, usize>::new();
    for record in records {
        if inserted_dates.contains(&record.record.date) {
            *inserted_rows_by_file.entry(record.file_index).or_insert(0) += 1;
        }
    }

    let mut ordered = inserted_rows_by_file.into_iter().collect::<Vec<_>>();
    ordered.sort_by_key(|(file_index, _)| *file_index);
    ordered
}

pub(crate) fn count_changed_rows_by_file(
    records: &[BarBatchRecord],
    stats: &BinaryAppendMergeStats,
) -> Vec<(usize, usize)> {
    if stats.changed_existing_dates.is_empty() {
        return Vec::new();
    }

    let changed_dates = stats
        .changed_existing_dates
        .iter()
        .copied()
        .collect::<HashSet<_>>();
    let mut changed_rows_by_file = HashMap::<usize, usize>::new();
    for record in records {
        if changed_dates.contains(&record.record.date) {
            *changed_rows_by_file.entry(record.file_index).or_insert(0) += 1;
        }
    }

    let mut ordered = changed_rows_by_file.into_iter().collect::<Vec<_>>();
    ordered.sort_by_key(|(file_index, _)| *file_index);
    ordered
}

pub(crate) fn open_database_connection(database_file_path: &Path) -> AppResult<Connection> {
    let connection = Connection::open_with_flags(
        database_file_path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(|error| error.to_string())?;
    configure_database_connection(&connection)?;
    Ok(connection)
}
