//! The texts about a write of daily bars, for the window and the log of a feed.
use super::bar_batch_ingestion::{
    BarBatchTiming, BarFileResult, BaselineFastPathStats, StateShadowStats,
};
use super::eod_write_journal::RecoverySessionManifest;
use eod_feed_kit::price_import::{ImportNote, JournalFacts, WriteReport};

fn format_us_as_ms(value_us: u128) -> String {
    format!("{}.{:03}", value_us / 1_000, value_us % 1_000)
}

pub(super) fn journal_facts(
    manifest: &RecoverySessionManifest,
    shadow: &StateShadowStats,
    baseline: &BaselineFastPathStats,
) -> JournalFacts {
    let index_error = |error: &Option<String>| error.as_deref().unwrap_or("none").to_string();
    let baseline_summary = baseline.summary();
    let shadow_summary = shadow.summary();
    JournalFacts {
        session: manifest.session_id.clone(),
        rows: manifest.journal_row_count,
        sha256: manifest.journal_sha256.clone(),
        baseline: ImportNote {
            detail: format!(
                "{baseline_summary}; fallbackSamples=[{}]; indexError={}",
                baseline.fallback_samples.join(" | "),
                index_error(&baseline.index_error)
            ),
            summary: baseline_summary,
            warning: baseline.state_mismatch > 0 || baseline.metadata_mismatch > 0,
        },
        shadow: (baseline.fallback > 0 || shadow.mismatched > 0).then(|| ImportNote {
            detail: format!(
                "{shadow_summary}; mismatchSamples=[{}]; indexError={}",
                shadow.mismatch_samples.join(" | "),
                index_error(&shadow.index_error)
            ),
            summary: shadow_summary,
            warning: shadow.mismatched > 0,
        }),
    }
}

pub(super) fn write_report(
    files: Vec<BarFileResult>,
    insert_timing: &BarBatchTiming,
) -> WriteReport {
    let diagnostics = &insert_timing.binary_diagnostics;
    let timings = format!(
        "metadata upsert {} ms; commit {} ms; binary filter {} ms; binary write {} ms; symbols {}",
        insert_timing.metadata_upsert_ms,
        insert_timing.transaction_commit_ms,
        insert_timing.binary_filter_ms,
        insert_timing.binary_write_ms,
        insert_timing.binary_symbols
    );
    let repeated_rows = (insert_timing.duplicate_symbol_date_rows > 0).then(|| {
        format!(
            "duplicate symbol/date rows {}; samples [{}]",
            insert_timing.duplicate_symbol_date_rows,
            insert_timing.duplicate_symbol_date_samples.join(", ")
        )
    });
    let changes = format!(
        "workers {}; inserted dates {}; changed dates {}; unchanged dates {}; inserted symbols {}; changed symbols {}; unchanged symbols {}; errors {}",
        insert_timing.binary_workers,
        insert_timing.binary_inserted_dates,
        insert_timing.binary_changed_dates,
        insert_timing.binary_unchanged_dates,
        insert_timing.binary_inserted_symbols,
        insert_timing.binary_changed_symbols,
        insert_timing.binary_unchanged_symbols,
        insert_timing.binary_errors
    );
    let paths = format!(
        "new file {}; append newest {}; rewrite tail {}; update existing {}; insert historical {}; no-op {}",
        diagnostics.new_files,
        diagnostics.append_newest,
        diagnostics.rewrite_tail,
        diagnostics.update_existing,
        diagnostics.insert_historical,
        diagnostics.no_op
    );
    let append_hint_stats = &insert_timing.append_newest_fast_hint_stats;
    let append_fast_fallback = append_hint_stats.fallback + diagnostics.append_newest_fast_fallback;
    let fast_summary = format!(
        "index available={}; bootstrap complete={}; healthy={}; generation={}; indexed rows={}; candidates={}; hinted={}; trusted={}; fast={}; fallback={}; missing rows={}; state mismatch={}; index untrusted={}; metadata changed={}; not newest={}; header classification reads={}; last-date classification reads={}",
        append_hint_stats.index_available,
        append_hint_stats.bootstrap_complete,
        append_hint_stats.index_healthy,
        append_hint_stats.index_generation,
        append_hint_stats.indexed_rows,
        append_hint_stats.candidates,
        append_hint_stats.hinted,
        diagnostics.append_newest_fast_trusted,
        diagnostics.append_newest_fast_fast,
        append_fast_fallback,
        append_hint_stats.missing_rows,
        append_hint_stats.state_mismatch + diagnostics.append_newest_fast_state_mismatch,
        append_hint_stats.index_untrusted,
        diagnostics.append_newest_fast_metadata_changed,
        diagnostics.append_newest_fast_not_newest,
        diagnostics.header_classification_reads,
        diagnostics.last_date_classification_reads
    );
    let write_detail = format!(
        "exists {} ms; open {} ms; header read {} ms; last-date read {} ms; sort {} ms; lookup {} ms; tail read {} ms; new-file write {} ms; seek {} ms; data write {} ms; byte shift {} ms; set-len {} ms; header write {} ms; flush {} ms / {} calls; sync_data {} ms / {} calls; deferred APPEND_NEWEST sync {} calls; parallel-summed symbol elapsed {} ms; p50 symbol {} ms; p95 symbol {} ms; max symbol {} ms",
        format_us_as_ms(diagnostics.exists_us),
        format_us_as_ms(diagnostics.open_us),
        format_us_as_ms(diagnostics.header_read_us),
        format_us_as_ms(diagnostics.last_date_read_us),
        format_us_as_ms(diagnostics.sort_us),
        format_us_as_ms(diagnostics.lookup_us),
        format_us_as_ms(diagnostics.tail_read_us),
        format_us_as_ms(diagnostics.new_file_write_us),
        format_us_as_ms(diagnostics.seek_us),
        format_us_as_ms(diagnostics.data_write_us),
        format_us_as_ms(diagnostics.byte_shift_us),
        format_us_as_ms(diagnostics.set_len_us),
        format_us_as_ms(diagnostics.header_write_us),
        format_us_as_ms(diagnostics.flush_us),
        diagnostics.flush_calls,
        format_us_as_ms(diagnostics.sync_data_us),
        diagnostics.sync_data_calls,
        diagnostics.deferred_sync_calls,
        format_us_as_ms(diagnostics.measured_total_us),
        format_us_as_ms(diagnostics.p50_symbol_us),
        format_us_as_ms(diagnostics.p95_symbol_us),
        format_us_as_ms(diagnostics.max_symbol_us)
    );
    WriteReport {
        files,
        errors: insert_timing.binary_errors,
        deferred_syncs: diagnostics.deferred_sync_calls,
        parsed_jobs: insert_timing.parsed_jobs,
        parsed_rows: insert_timing.parsed_rows,
        timings,
        repeated_rows,
        changes,
        paths,
        fast_appends: ImportNote {
            detail: format!(
                "{fast_summary}; fallbackSamples=[{}]; indexError={}",
                append_hint_stats.fallback_samples.join(" | "),
                append_hint_stats.index_error.as_deref().unwrap_or("none")
            ),
            summary: fast_summary,
            warning: append_fast_fallback > 0,
        },
        write_detail,
    }
}
