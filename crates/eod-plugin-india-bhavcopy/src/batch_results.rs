//! The results of a batch: one final result for each planned file, and what they add up to.
use crate::calendar_pure::calendar_date_key;
use crate::calendar_store::get_exchange_holiday_name;
use crate::config::{failed_download_result, DownloadOutcome, DownloadResult};
use crate::transport::normalize_exchange_key;
use rusqlite::Connection;
use std::collections::HashSet;
use std::path::Path;

// Reporting only: require positive control-flow evidence that neither import
// writer ran. Be conservative for cancellations, failures and unknown paths.
pub fn can_report_no_new_quotation_writes(
    csv_no_write: bool,
    other_total: usize,
    cancelled: bool,
    results: &[DownloadResult],
) -> bool {
    csv_no_write
        && other_total == 0
        && !cancelled
        && results.iter().all(|result| {
            result.rows_inserted == 0
                && !matches!(
                    result.outcome,
                    DownloadOutcome::Imported
                        | DownloadOutcome::ImportError
                        | DownloadOutcome::WorkerError
                        | DownloadOutcome::Cancelled
                )
        })
}

pub fn finalize_planned_jobs(
    planned: &HashSet<(String, String)>,
    staged: &HashSet<(String, String)>,
    results: &mut Vec<DownloadResult>,
    cancelled: bool,
) {
    let aggregate_import_failed = results.iter().any(|result| {
        result.exchange == "BHAVCOPY" && result.outcome == DownloadOutcome::ImportError
    });
    let mut terminal = HashSet::new();
    let mut archive = std::collections::HashMap::new();
    // The last terminal result owns each job (e.g. a valid fallback import
    // after a parse diagnostic). Retain superseded results as diagnostics.
    for result in results.iter_mut().rev() {
        let key = (result.exchange.clone(), result.trade_date.clone());
        if result.diagnostic {
            if let Some(date) = result.trade_date.strip_suffix(" archive") {
                archive.insert((result.exchange.clone(), date.to_string()), result.clone());
            }
            continue;
        }
        if !planned.contains(&key) || !terminal.insert(key) {
            result.diagnostic = true;
        }
    }
    let mut superseded_rows = std::collections::HashMap::<(String, String), usize>::new();
    for result in results
        .iter_mut()
        .filter(|result| result.diagnostic && result.rows_inserted > 0)
    {
        let key = (result.exchange.clone(), result.trade_date.clone());
        if terminal.contains(&key) {
            *superseded_rows.entry(key).or_default() += result.rows_inserted;
            result.rows_inserted = 0;
        }
    }
    for result in results.iter_mut().filter(|result| !result.diagnostic) {
        if let Some(rows) =
            superseded_rows.remove(&(result.exchange.clone(), result.trade_date.clone()))
        {
            result.rows_inserted += rows;
        }
    }
    for (exchange, date) in planned {
        let key = (exchange.clone(), date.clone());
        if terminal.contains(&key) {
            continue;
        }
        if cancelled && !staged.contains(&key) && !archive.contains_key(&key) {
            continue;
        }
        let archive_failure = archive.get(&key).filter(|result| !result.success);
        let result = if cancelled && staged.contains(&key) && aggregate_import_failed {
            failed_download_result(
                exchange,
                date,
                "Import failed before final result; inspect recovery evidence before retrying",
            )
            .with_outcome(DownloadOutcome::ImportError)
        } else if cancelled && !staged.contains(&key) && archive_failure.is_some() {
            let source = archive_failure.expect("archive failure checked");
            failed_download_result(
                exchange,
                date,
                format!("{}; fallback cancelled", source.message),
            )
            .with_outcome(source.outcome)
        } else if cancelled {
            failed_download_result(exchange, date, "Cancelled before import completed")
                .with_outcome(DownloadOutcome::Cancelled)
        } else if staged.contains(&key) {
            failed_download_result(
                exchange,
                date,
                "Import result unavailable; inspect recovery evidence before retrying",
            )
            .with_outcome(DownloadOutcome::ImportError)
        } else if let Some(source) = archive.get(&key) {
            let outcome = if source.outcome == DownloadOutcome::ConfirmedAbsent {
                DownloadOutcome::PartialCoverage
            } else {
                source.outcome
            };
            failed_download_result(
                exchange,
                date,
                format!(
                    "{}; no final NSE index import reported; coverage unresolved",
                    source.message
                ),
            )
            .with_outcome(outcome)
        } else {
            failed_download_result(exchange, date, "No final result returned for planned job")
        };
        results.push(result);
    }
}

pub fn append_follow_up_warning(result: &mut DownloadResult, warning: String) {
    result.follow_up_warning = Some(match result.follow_up_warning.take() {
        Some(previous) => format!("{previous}; {warning}"),
        None => warning,
    });
}

/// Annotate only explicit source-absence outcomes with saved calendar context.
/// Calendar records are informational, not proof of exchange closure or coverage.
pub fn no_data_annotation_line(
    database_file_path: &Path,
    results: &[DownloadResult],
) -> Option<String> {
    let mut pairs: Vec<(String, String)> = results
        .iter()
        .filter(|result| result.outcome == DownloadOutcome::ConfirmedAbsent && !result.diagnostic)
        .map(|result| (result.exchange.clone(), result.trade_date.clone()))
        .collect();
    if pairs.is_empty() {
        return None;
    }
    pairs.sort();
    pairs.dedup();
    let connection = Connection::open(database_file_path).ok()?;
    let mut holiday = Vec::new();
    let mut gap = Vec::new();
    for (exchange, date) in &pairs {
        match get_exchange_holiday_name(&connection, exchange, calendar_date_key(date))
            .ok()
            .flatten()
        {
            Some(name) => holiday.push(format!("{date} {exchange} = saved calendar annotation ({name}; not independent proof of closure)")),
            None => gap.push(format!("{date} {exchange}")),
        }
    }
    let mut line = format!(
        "No-data review: {} date/exchange pairs - {} with a saved calendar annotation, {} without a calendar annotation",
        pairs.len(),
        holiday.len(),
        gap.len()
    );
    if !holiday.is_empty() {
        line.push_str(&format!(". Holidays: {}", holiday.join("; ")));
    }
    if !gap.is_empty() {
        line.push_str(&format!(". Gaps: {}", gap.join("; ")));
    }
    Some(line)
}

pub fn compare_download_results(
    left: &DownloadResult,
    right: &DownloadResult,
) -> std::cmp::Ordering {
    left.trade_date.cmp(&right.trade_date).then_with(|| {
        normalize_exchange_key(&left.exchange).cmp(&normalize_exchange_key(&right.exchange))
    })
}
