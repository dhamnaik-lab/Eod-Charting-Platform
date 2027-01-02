//! What a batch has to download: the days of each exchange, without the ones that are
//! complete, that are no trading day, or that wait for a later try.
use crate::batch_types::{BatchPlan, DownloadTask, ImportedTradeDates};
use crate::calendar_pure::{
    format_exchange_log_label, full_history_start_for_exchange, generate_calendar_days,
    parse_trade_date, special_trading_day_name, today_trade_date, update_end_trade_date,
};
use crate::calendar_store::{create_calendar_skip_result, has_official_holiday_snapshot};
use crate::config::{
    generate_bse_candidates, generate_bse_index_candidates, generate_nse_candidates,
    generate_nse_index_candidates, is_calendar_skip_contradicted, selected_exchanges,
    skipped_download_result, BatchDownloadConfig, DownloadMode, DownloadOutcome, DownloadResult,
};
use crate::coverage;
use crate::download_log::storage_mode_get_latest_imported_trade_date;
use crate::index_fallback;
use crate::stored_dates::{calendar_contradiction_dates, storage_mode_load_imported_trade_dates};
use crate::transport::normalize_exchange_key;
use chrono::{Datelike, Duration, NaiveDate};
use eod_feed_kit::host::PriceStore;
use rusqlite::Connection;
use std::time::Instant;

type AppResult<T> = Result<T, String>;

pub fn resolve_exchange_date_window(
    connection: &Connection,
    mode: &DownloadMode,
    exchange: &str,
    requested_start_date: &str,
    requested_end_date: &str,
    info_messages: &mut Vec<String>,
) -> AppResult<Option<(String, String)>> {
    let exchange_label = format_exchange_log_label(exchange);
    match mode {
        DownloadMode::Range => Ok(Some((
            requested_start_date.to_string(),
            requested_end_date.to_string(),
        ))),
        DownloadMode::FullHistory => {
            let start_date = full_history_start_for_exchange(exchange).to_string();
            let end_date = today_trade_date();
            info_messages.push(format!(
                "[{exchange_label}] Full history range: {start_date} to {end_date}"
            ));
            if exchange == "BSE_INDEX" {
                info_messages.push(
                    "[BSE Index] Older index coverage varies by archive availability; missing dates will be skipped."
                        .to_string(),
                );
            }
            Ok(Some((start_date, end_date)))
        }
        DownloadMode::Update => {
            let end_date = update_end_trade_date();
            match storage_mode_get_latest_imported_trade_date(connection, exchange)? {
                Some(latest_imported_date) => {
                    let next_date = parse_trade_date(&latest_imported_date)? + Duration::days(1);
                    if next_date.format("%Y-%m-%d").to_string() > end_date {
                        info_messages.push(format!(
                            "[{exchange_label}] Already up to date through {latest_imported_date}"
                        ));
                        return Ok(None);
                    }
                    let start_date = next_date.format("%Y-%m-%d").to_string();
                    info_messages.push(format!(
                        "[{exchange_label}] Latest imported date: {latest_imported_date}"
                    ));
                    info_messages.push(format!(
                        "[{exchange_label}] Update range: {start_date} to {end_date}"
                    ));
                    Ok(Some((start_date, end_date)))
                }
                None => {
                    let start_date = full_history_start_for_exchange(exchange).to_string();
                    info_messages.push(format!(
                        "[{exchange_label}] No imported history found. Using full history start: {start_date}"
                    ));
                    info_messages.push(format!(
                        "[{exchange_label}] Update range: {start_date} to {end_date}"
                    ));
                    if exchange == "BSE_INDEX" {
                        info_messages.push(
                            "[BSE Index] Older index coverage varies by archive availability; missing dates will be skipped."
                                .to_string(),
                        );
                    }
                    Ok(Some((start_date, end_date)))
                }
            }
        }
    }
}

pub const BHAVCOPY_BATCH_WINDOW_DAYS: i64 = 90;

/// AUD-C-07: split long multi-month or full-history Bhavcopy task lists into
/// bounded chronological windows so each window stages, commits, and checkpoints
/// without holding years of raw downloads in memory at once.
pub fn partition_tasks_into_date_windows(
    mut tasks: Vec<DownloadTask>,
    window_days: i64,
) -> Vec<Vec<DownloadTask>> {
    if tasks.is_empty() {
        return Vec::new();
    }
    let span_days = window_days.max(1);
    tasks.sort_by(compare_download_task);
    let mut windows: Vec<Vec<DownloadTask>> = Vec::new();
    let mut current_window: Vec<DownloadTask> = Vec::new();
    let mut window_start: Option<NaiveDate> = None;

    for task in tasks {
        let task_date = parse_trade_date(&task.trade_date).ok();
        let starts_new_window = match (window_start, task_date) {
            (Some(start), Some(date)) => (date - start).num_days() >= span_days,
            _ => false,
        };
        if starts_new_window && !current_window.is_empty() {
            windows.push(current_window);
            current_window = Vec::new();
            window_start = task_date;
        } else if window_start.is_none() {
            window_start = task_date;
        }
        current_window.push(task);
    }
    if !current_window.is_empty() {
        windows.push(current_window);
    }
    windows
}

pub fn build_batch_plan(
    store: &dyn PriceStore,
    connection: &Connection,
    config: &BatchDownloadConfig,
) -> AppResult<BatchPlan> {
    let mut info_messages = Vec::<String>::new();
    let mut calendar_skip_results = Vec::<DownloadResult>::new();
    let mut prefiltered_results = Vec::<DownloadResult>::new();
    let mut tasks = Vec::<DownloadTask>::new();

    for exchange in selected_exchanges(&config.exchanges) {
        if exchange == "NSE_INDEX" {
            let supported = index_fallback::SUPPORTED
                .iter()
                .map(|index| index.name)
                .collect::<Vec<_>>()
                .join(", ");
            info_messages.push(format!("[NSE Index] Daily archives first; missing supported indices use historical fallback in chunks up to 366 days. Supported subset: {supported}. Other indices and unavailable dates remain unresolved; no full-history certification. Existing prices are preserved."));
        }
        let regular_window = resolve_exchange_date_window(
            connection,
            &config.mode,
            &exchange,
            &config.start_date,
            &config.end_date,
            &mut info_messages,
        )?;
        let end_date = regular_window
            .as_ref()
            .map(|(_, end)| end.clone())
            .unwrap_or_else(update_end_trade_date);
        let retry_start = if config.mode == DownloadMode::Update {
            Some(coverage::retry_window_start(&end_date)?)
        } else {
            None
        };
        let start_date = match (regular_window.as_ref(), retry_start.as_ref()) {
            (Some((start, _)), Some(retry)) => start.min(retry).clone(),
            (Some((start, _)), None) => start.clone(),
            (None, Some(retry)) => retry.clone(),
            (None, None) => continue,
        };
        let imported_dates = if config.force_redownload {
            ImportedTradeDates::default()
        } else {
            storage_mode_load_imported_trade_dates(
                store,
                connection,
                &exchange,
                &start_date,
                &end_date,
            )?
        };
        let retries = if config.mode == DownloadMode::Update {
            coverage::update_retries(
                connection,
                &exchange,
                &end_date,
                coverage::now_timestamp(),
                &imported_dates.dates,
            )?
        } else {
            coverage::RetryPlan::default()
        };
        if config.mode == DownloadMode::Update {
            info_messages.push(format!("[{}] Earlier unresolved/unverified dates: {} scheduled, {} deferred (90-day window, 10 per exchange/run, 24h cooldown); {} older legacy error/partial markers outside window; use Date Range for older history",format_exchange_log_label(&exchange),retries.dates.len(),retries.deferred,retries.outside_window));
        }

        // PHASE-1: make a missing official calendar explicit rather than letting
        // an unverified built-in seed silently stand in for it.
        let start_year: i32 = start_date
            .get(..4)
            .and_then(|v| v.parse().ok())
            .unwrap_or(0);
        let end_year: i32 = end_date.get(..4).and_then(|v| v.parse().ok()).unwrap_or(0);
        for year in start_year..=end_year {
            if year > 0 && !has_official_holiday_snapshot(connection, &exchange, year)? {
                info_messages.push(format!(
                    "[{}] Calendar: no official holiday snapshot for {year}; built-in dates are not used (manual holidays only)",
                    format_exchange_log_label(&exchange)
                ));
            }
        }
        if imported_dates.metadata_lookup_ms > 0
            || imported_dates.binary_reconcile_ms > 0
            || imported_dates.binary_reconcile_files_scanned > 0
        {
            info_messages.push(format!(
                "[{}] Prefilter timings: metadata {} ms; binary reconcile {} ms; binary files scanned {}; target dates {}",
                format_exchange_log_label(&exchange),
                imported_dates.metadata_lookup_ms,
                imported_dates.binary_reconcile_ms,
                imported_dates.binary_reconcile_files_scanned,
                imported_dates.binary_reconcile_target_dates
            ));
        }

        let mut calendar_days = std::collections::BTreeSet::new();
        if let Some((start, end)) = regular_window {
            calendar_days.extend(generate_calendar_days(&start, &end)?);
        }
        if !retries.dates.is_empty() {
            info_messages.push(format!(
                "[{}] Earlier retry dates: {}",
                format_exchange_log_label(&exchange),
                retries.dates.iter().cloned().collect::<Vec<_>>().join(", ")
            ));
        }
        calendar_days.extend(retries.dates);
        let mut skipped_existing_days = 0_usize;

        let calendar_days = calendar_days.into_iter().collect::<Vec<_>>();
        let mut presence_ms = 0_u128;
        let mut presence_dates = 0_usize;
        for window in calendar_days.chunks(31) {
            let mut planned = Vec::with_capacity(window.len());
            let mut probe_dates = Vec::new();
            for trade_date in window {
                let parsed_date = parse_trade_date(trade_date)?;
                let special = special_trading_day_name(&exchange, trade_date);
                let skip = create_calendar_skip_result(
                    connection,
                    &exchange,
                    trade_date,
                    parsed_date.weekday(),
                );
                if skip.is_some() && !imported_dates.dates.contains(trade_date) {
                    probe_dates.push(trade_date.clone());
                }
                planned.push((trade_date.clone(), parsed_date, special, skip));
            }
            let probe_started = Instant::now();
            let contradicted = calendar_contradiction_dates(connection, &exchange, &probe_dates)?;
            presence_ms += probe_started.elapsed().as_millis();
            presence_dates += probe_dates.len();
            for (trade_date, parsed_date, special, skip) in planned {
                if let Some(special_name) = special {
                    info_messages.push(format!(
                    "[{}] {}: Special trading day override ({special_name}); treated as trading day",
                    format_exchange_log_label(&exchange),
                    trade_date
                ));
                }
                if let Some(skip_result) = skip {
                    // PHASE-1: observed bars outrank the calendar. A wrong holiday row
                    // must not suppress a real session (2023-09-28 held 2,331 NSE bars
                    // while market_holidays called it Id-E-Milad).
                    if is_calendar_skip_contradicted(
                        &skip_result,
                        imported_dates.dates.contains(&trade_date)
                            || contradicted.contains(&trade_date),
                    ) {
                        info_messages.push(format!(
                        "[{}] {}: CALENDAR CONTRADICTION - stored bars exist but the calendar says '{}'; scheduling instead of skipping",
                        format_exchange_log_label(&exchange),
                        trade_date,
                        skip_result.message
                    ));
                    } else {
                        calendar_skip_results.push(skip_result);
                        continue;
                    }
                }

                // Normal Range behaviour is gap-filling: already-imported days are
                // skipped. `force_redownload` is the explicit repair switch that
                // plans every session so an existing (possibly wrong) bar can be
                // replaced by the source row.
                if !config.force_redownload && imported_dates.dates.contains(&trade_date) {
                    skipped_existing_days += 1;
                    prefiltered_results.push(
                    skipped_download_result(
                        &exchange,
                        &trade_date,
                        "Already imported (checkpointed source OHLC scope verified against current records; not full-market certification)",
                    )
                    .with_outcome(DownloadOutcome::AlreadyPresent),
                );
                    continue;
                }

                if exchange == "NSE" {
                    tasks.push(DownloadTask {
                        exchange: "NSE".to_string(),
                        trade_date: trade_date.clone(),
                        candidates: generate_nse_candidates(
                            parsed_date,
                            config.nse_equity_url_override.as_ref(),
                        ),
                    });
                    continue;
                }

                if exchange == "NSE_INDEX" {
                    tasks.push(DownloadTask {
                        exchange: "NSE_INDEX".to_string(),
                        trade_date: trade_date.clone(),
                        candidates: generate_nse_index_candidates(
                            parsed_date,
                            config.nse_index_url_override.as_ref(),
                        ),
                    });
                    continue;
                }

                let candidates = if exchange == "BSE" {
                    generate_bse_candidates(parsed_date, config.bse_equity_url_override.as_ref())
                } else {
                    generate_bse_index_candidates(
                        parsed_date,
                        config.bse_index_url_override.as_ref(),
                    )
                };
                tasks.push(DownloadTask {
                    exchange: exchange.clone(),
                    trade_date,
                    candidates,
                });
            }
        }
        if presence_dates > 0 {
            info_messages.push(format!(
                "[{}] Calendar contradiction probe: {presence_dates} dates in {presence_ms} ms",
                format_exchange_log_label(&exchange)
            ));
        }
        if skipped_existing_days > 0 {
            info_messages.push(format!(
                "[{}] Prefiltered {skipped_existing_days} already imported trading days",
                format_exchange_log_label(&exchange)
            ));
        }
        if imported_dates.stale_zero_volume_dates > 0 {
            info_messages.push(format!(
                "[{}] Scheduled {} previously imported zero-volume trading days for refresh",
                format_exchange_log_label(&exchange),
                imported_dates.stale_zero_volume_dates
            ));
        }
        if imported_dates.metadata_only_dates > 0 {
            info_messages.push(format!(
                "[{}] Scheduled {} metadata-only/unverified trading days for source verification (legacy counts alone do not prove coverage)",
                format_exchange_log_label(&exchange),
                imported_dates.metadata_only_dates
            ));
        }
        if config.force_redownload {
            info_messages.push(format!(
                "[{}] Repair re-download: existing coverage ignored for this range; every planned session is imported and existing bars are replaced by the source rows",
                format_exchange_log_label(&exchange)
            ));
        }
    }

    Ok(BatchPlan {
        info_messages,
        calendar_skip_results,
        prefiltered_results,
        tasks,
    })
}

pub fn compare_download_task(left: &DownloadTask, right: &DownloadTask) -> std::cmp::Ordering {
    left.trade_date.cmp(&right.trade_date).then_with(|| {
        normalize_exchange_key(&left.exchange).cmp(&normalize_exchange_key(&right.exchange))
    })
}

#[cfg(test)]
mod boundd_window_tests {
    use super::*;

    fn sample_task(exchange: &str, trade_date: &str) -> DownloadTask {
        DownloadTask {
            exchange: exchange.to_string(),
            trade_date: trade_date.to_string(),
            candidates: Vec::new(),
        }
    }

    #[test]
    fn boundd_c07_short_range_stays_single_window() {
        let tasks = vec![
            sample_task("BSE", "2026-01-10"),
            sample_task("NSE", "2026-01-01"),
            sample_task("NSE", "2026-03-31"),
        ];
        let windows = partition_tasks_into_date_windows(tasks, BHAVCOPY_BATCH_WINDOW_DAYS);
        assert_eq!(windows.len(), 1);
        assert_eq!(windows[0].len(), 3);
        assert_eq!(windows[0][0].trade_date, "2026-01-01");
        assert_eq!(windows[0][2].trade_date, "2026-03-31");
    }

    #[test]
    fn boundd_c07_long_range_splits_chronologically_and_keeps_same_date_exchanges_together() {
        let tasks = vec![
            sample_task("NSE", "2025-01-01"),
            sample_task("BSE", "2025-01-01"),
            sample_task("NSE", "2025-03-31"),
            sample_task("NSE", "2025-04-01"),
            sample_task("BSE", "2025-04-01"),
            sample_task("NSE", "2025-07-01"),
            sample_task("NSE", "2025-12-31"),
        ];
        let windows = partition_tasks_into_date_windows(tasks, 90);
        assert_eq!(windows.len(), 4);
        // Window 1: 2025-01-01..2025-03-31 (89 days span)
        assert_eq!(windows[0].len(), 3);
        assert_eq!(windows[0][0].trade_date, "2025-01-01");
        assert_eq!(windows[0][1].trade_date, "2025-01-01");
        assert_eq!(windows[0][2].trade_date, "2025-03-31");
        // Window 2: starts 2025-04-01 and keeps both exchanges together
        assert_eq!(windows[1].len(), 2);
        assert!(windows[1].iter().all(|t| t.trade_date == "2025-04-01"));
        assert_eq!(windows[2][0].trade_date, "2025-07-01");
        assert_eq!(windows[3][0].trade_date, "2025-12-31");
    }
}
