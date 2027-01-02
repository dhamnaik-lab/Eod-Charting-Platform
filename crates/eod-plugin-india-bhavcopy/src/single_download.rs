//! The download of NSE shares for one date.
use crate::batch_results::append_follow_up_warning;
use crate::batch_types::DownloadTask;
use crate::calendar_pure::parse_trade_date;
use crate::calendar_store::create_calendar_skip_result;
use crate::config::{
    default_settings, failed_download_result, generate_nse_candidates, skipped_download_result,
    Candidate, DownloadOutcome, DownloadResult,
};
use crate::coverage;
use crate::daily_download::{candidate_scan_should_skip, decode_candidate_csv};
use crate::daily_import::{lock_bhavcopy_write, parse_and_insert_normal_download};
use crate::download_log::{
    record_latest_attempts, should_write_download_log, upsert_batch_download_log_entry,
};
use crate::import_recovery::recover_pending;
use crate::run_host::RunHost;
use crate::settings_store::load_settings;
use crate::transport::{
    bhavcopy_referer_for_exchange, create_http_client, fetch_candidate_content_bytes,
    is_bse_exchange, warm_session, NSE_BASE_URL,
};
use chrono::{Datelike, Local};
use eod_feed_kit::host::PriceStore;
use reqwest::blocking::Client;
use std::path::Path;
use std::sync::Mutex;
use std::time::Instant;

type AppResult<T> = Result<T, String>;

/// Without a date it is today's.
pub fn download_one_date(
    host: &dyn RunHost,
    database_file_path: &Path,
    date: Option<String>,
) -> AppResult<DownloadResult> {
    let started_at = Instant::now();
    let store = host.store();
    let _price_store_operation_permit = host.hold_prices()?;
    recover_pending(host, store, database_file_path)?;
    let trade_date =
        date.unwrap_or_else(|| Local::now().date_naive().format("%Y-%m-%d").to_string());
    let parsed_date = parse_trade_date(&trade_date)?;
    host.log(
        "INFO",
        "bhavcopy-write-start",
        Some(&format!("kind=single exchange=NSE date={trade_date}")),
    );
    let connection = store.open_database(database_file_path)?;
    if let Some(result) =
        create_calendar_skip_result(&connection, "NSE", &trade_date, parsed_date.weekday())
    {
        host.log("INFO",
                "bhavcopy-write-complete",
                Some(&format!(
                    "kind=single exchange=NSE date={} rowsInserted={} status=calendar-skip elapsedMs={}",
                    result.trade_date,
                    result.rows_inserted,
                    started_at.elapsed().as_millis()
                )),
            );
        host.show_result(&result);
        return Ok(result);
    }

    let client = create_http_client()?;
    warm_session(&client, NSE_BASE_URL);

    let settings = load_settings(&connection).unwrap_or_else(|_| default_settings());

    let task = DownloadTask {
        exchange: "NSE".to_string(),
        trade_date: trade_date.clone(),
        candidates: generate_nse_candidates(parsed_date, settings.nse_equity_url_override.as_ref()),
    };
    let write_lock = Mutex::new(());
    let mut result =
        process_download_task(store, &client, database_file_path, &task, &[], &write_lock)?;

    if result.rows_inserted > 0 {
        if let Err(error) = host.prices_changed() {
            append_follow_up_warning(
                &mut result,
                format!("Prices retained; chart refresh failed: {error}"),
            );
        }
    }
    if let Some(warning) = &result.follow_up_warning {
        host.log("WARN", "bhavcopy-follow-up-warning", Some(warning));
    }

    host.log(
        "INFO",
        "bhavcopy-write-complete",
        Some(&format!(
            "kind=single exchange={} date={} rowsInserted={} success={} elapsedMs={}",
            result.exchange,
            result.trade_date,
            result.rows_inserted,
            result.success,
            started_at.elapsed().as_millis()
        )),
    );
    host.show_result(&result);
    Ok(result)
}

fn process_download_task(
    store: &dyn PriceStore,
    client: &Client,
    database_file_path: &Path,
    task: &DownloadTask,
    excluded_series: &[String],
    write_lock: &Mutex<()>,
) -> AppResult<DownloadResult> {
    let connection = store.open_database(database_file_path)?;
    if coverage::verified_dates(
        store,
        &connection,
        &task.exchange,
        &task.trade_date,
        &task.trade_date,
    )?
    .dates
    .contains(&task.trade_date)
    {
        return Ok(DownloadResult {
            outcome: DownloadOutcome::AlreadyPresent,
            diagnostic: false,
            follow_up_warning: None,
            success: true,
            trade_date: task.trade_date.clone(),
            exchange: task.exchange.clone(),
            rows_inserted: 0,
            max_volume: 0,
            message:
                "Already imported (checkpointed source OHLC scope verified against current records)"
                    .to_string(),
        });
    }
    let mut result = download_single(
        store,
        client,
        database_file_path,
        &task.exchange,
        &task.trade_date,
        &task.candidates,
        excluded_series,
        write_lock,
    )
    .unwrap_or_else(|error| {
        failed_download_result(&task.exchange, &task.trade_date, error)
            .with_outcome(DownloadOutcome::ImportError)
    });

    let report = (|| -> AppResult<()> {
        let _write_guard = lock_bhavcopy_write(write_lock)?;
        // The normal single importer already records the verified source
        // member count. Do not replace it with this attempt's number of writes.
        if !matches!(
            result.outcome,
            DownloadOutcome::Imported
                | DownloadOutcome::AlreadyPresent
                | DownloadOutcome::PartialCoverage
        ) && should_write_download_log(&result)
        {
            upsert_batch_download_log_entry(&connection, &result)?;
        }
        record_latest_attempts(&connection, std::slice::from_ref(&result))
    })();
    if let Err(error) = report {
        append_follow_up_warning(
            &mut result,
            format!("Download metadata update failed: {error}"),
        );
    }
    Ok(result)
}

fn download_single(
    store: &dyn PriceStore,
    client: &Client,
    database_file_path: &Path,
    exchange: &str,
    trade_date: &str,
    candidates: &[Candidate],
    excluded_series: &[String],
    write_lock: &Mutex<()>,
) -> AppResult<DownloadResult> {
    let mut last_hard_error: Option<String> = None;
    let mut primary_hard_error: Option<String> = None;
    let mut last_rejection: Option<String> = None;
    let mut not_found_count = 0_usize;
    let referer = bhavcopy_referer_for_exchange(exchange);

    for (candidate_idx, candidate) in candidates.iter().enumerate() {
        match fetch_candidate_content_bytes(client, candidate, referer, 3, trade_date) {
            Ok(Some(bytes)) => {
                let csv_content = match decode_candidate_csv(candidate, bytes, exchange, trade_date)
                {
                    Ok(Some(csv)) => csv,
                    Ok(None) => {
                        not_found_count += 1;
                        continue;
                    }
                    Err(error) => {
                        last_rejection = Some(format!("Candidate rejected: {error}"));
                        continue;
                    }
                };
                let parsed = {
                    let _write_guard = lock_bhavcopy_write(write_lock)?;
                    parse_and_insert_normal_download(
                        store,
                        database_file_path,
                        &csv_content,
                        exchange,
                        trade_date,
                        excluded_series,
                    )?
                };
                let (parsed, coverage_message, coverage_complete) = parsed;
                if let Some(debug) = parsed.debug {
                    return Ok(failed_download_result(exchange, trade_date, debug)
                        .with_outcome(DownloadOutcome::ImportError));
                }
                let written = parsed.rows_inserted + parsed.rows_replaced;
                return Ok(DownloadResult {
                    outcome: if parsed.admission.conflicted == 0 && coverage_complete {
                        if written == 0 {
                            DownloadOutcome::AlreadyPresent
                        } else {
                            DownloadOutcome::Imported
                        }
                    } else {
                        DownloadOutcome::PartialCoverage
                    },
                    diagnostic: false,
                    follow_up_warning: None,
                    success: parsed.admission.conflicted == 0 && coverage_complete,
                    trade_date: trade_date.to_string(),
                    exchange: exchange.to_string(),
                    rows_inserted: written,
                    max_volume: parsed.max_volume,
                    message: parsed.admission.describe_result(format!(
                        "Downloaded {written} missing records; {coverage_message}"
                    )),
                });
            }
            Ok(None) => {
                not_found_count += 1;
            }
            Err(error) => {
                if candidate_idx == 0 {
                    primary_hard_error = Some(error.clone());
                }
                last_hard_error = Some(error);
            }
        }
    }

    if candidate_scan_should_skip(
        candidates.len(),
        not_found_count,
        last_hard_error.is_some() || last_rejection.is_some(),
    ) {
        let message = if is_bse_exchange(exchange) {
            format!(
                "No downloadable BSE source found after trying {} candidates (all reported absence)",
                candidates.len()
            )
        } else {
            "No data available for this date (all candidates reported absence)".to_string()
        };
        return Ok(skipped_download_result(exchange, trade_date, message)
            .with_outcome(DownloadOutcome::ConfirmedAbsent));
    }

    Ok(DownloadResult {
        outcome: if last_hard_error.is_some() || last_rejection.is_none() {
            DownloadOutcome::SourceError
        } else {
            DownloadOutcome::SourceRejected
        },
        diagnostic: false,
        follow_up_warning: None,
        success: false,
        trade_date: trade_date.to_string(),
        exchange: exchange.to_string(),
        rows_inserted: 0,
        max_volume: 0,
        message: primary_hard_error
            .or(last_hard_error)
            .or(last_rejection)
            .unwrap_or_else(|| "Download failed".to_string()),
    })
}
