//! Pure Bhavcopy activity-report classification and IST cutoff clock.

use crate::calendar_pure::UPDATE_SAME_DAY_PROBE_AFTER_LOCAL_HOUR;
use crate::config::{DownloadOutcome, DownloadResult};
use chrono::{FixedOffset, NaiveDate, Timelike, Utc};
use serde::Serialize;

pub struct ActivityClock {
    pub today: String,
    pub before_cutoff: bool,
}

impl ActivityClock {
    pub fn now() -> Self {
        let ist =
            Utc::now().with_timezone(&FixedOffset::east_opt(19_800).expect("valid IST offset"));
        Self {
            today: ist.format("%Y-%m-%d").to_string(),
            before_cutoff: ist.hour() < UPDATE_SAME_DAY_PROBE_AFTER_LOCAL_HOUR,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum ActivityStatus {
    Existing,
    Imported,
    Weekend,
    Holiday,
    NotDue,
    Absent,
    Incomplete,
    Failed,
    Cancelled,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityEntry {
    pub trade_date: String,
    pub exchange: String,
    pub rows_inserted: usize,
    pub status: ActivityStatus,
    pub message: String,
    pub context: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityReport {
    pub entries: Vec<ActivityEntry>,
    pub calendar_warning: Option<String>,
}

pub fn is_date_result(result: &DownloadResult) -> bool {
    !result.diagnostic
        && matches!(
            result.exchange.as_str(),
            "NSE" | "BSE" | "NSE_INDEX" | "BSE_INDEX"
        )
        && result.trade_date.len() == 10
        && NaiveDate::parse_from_str(&result.trade_date, "%Y-%m-%d").is_ok()
}

pub fn absence(result: &DownloadResult, archive_absent: bool) -> bool {
    result.outcome == DownloadOutcome::ConfirmedAbsent
        || (result.outcome == DownloadOutcome::PartialCoverage
            && result.exchange == "NSE_INDEX"
            && result.rows_inserted == 0
            && archive_absent
            && result
                .message
                .starts_with("No data available for this date"))
}

pub fn source_reason(result: &DownloadResult) -> &'static str {
    let message = &result.message;
    match result.outcome {
        DownloadOutcome::SourceRejected if message.contains("Archive date mismatch") => {
            "Archive date mismatch"
        }
        DownloadOutcome::SourceRejected if message.contains("Invalid index OHLC") => {
            "Invalid index OHLC"
        }
        DownloadOutcome::SourceRejected => "Source data rejected",
        DownloadOutcome::SourceError if message.contains("HTTP 403") => "HTTP 403",
        DownloadOutcome::SourceError if message.contains("invalid HTTP header") => {
            "Invalid HTTP header"
        }
        DownloadOutcome::SourceError => "Source request failed",
        DownloadOutcome::ImportError => "Import failed — inspect recovery evidence",
        DownloadOutcome::WorkerError => "Download worker failed",
        _ => "Download failed",
    }
}

pub fn classify(
    result: &DownloadResult,
    clock: &ActivityClock,
    holiday: Option<&str>,
    special: Option<&str>,
    archive_absent: bool,
) -> ActivityEntry {
    use ActivityStatus as Status;
    let absent = absence(result, archive_absent);
    let contextual_source_miss = absent
        || result.outcome == DownloadOutcome::SourceError
        || (result.outcome == DownloadOutcome::SourceRejected
            && result.message.contains("Archive date mismatch"));
    let not_due = result.trade_date > clock.today
        || (result.trade_date == clock.today && clock.before_cutoff);
    let mut context = special.map(str::to_owned);
    let (status, message) = match result.outcome {
        DownloadOutcome::Imported => (Status::Imported, format!("+{} rows", result.rows_inserted)),
        DownloadOutcome::AlreadyPresent => (Status::Existing, "Already imported".into()),
        DownloadOutcome::CalendarSkip => {
            let message = if result.message.starts_with("Weekend (")
                && !result.message.contains("Exchange holiday")
            {
                "Weekend — not requested".to_owned()
            } else {
                result.message.clone()
            };
            (Status::Weekend, message)
        }
        DownloadOutcome::Cancelled => (Status::Cancelled, "Cancelled — not completed".into()),
        _ if contextual_source_miss => {
            let reason = if absent {
                "No data available"
            } else {
                source_reason(result)
            };
            if let Some(name) = holiday.filter(|_| special.is_none()) {
                context = Some(format!("Saved holiday: {name}"));
                // AUD-C-03: a source error or rejection is never relabelled as a
                // holiday; only a confirmed absence on a saved holiday is Holiday.
                if absent {
                    (Status::Holiday, reason.into())
                } else {
                    (Status::Failed, reason.into())
                }
            } else if not_due {
                let due_context = if result.trade_date > clock.today {
                    "Future date".to_owned()
                } else {
                    format!(
                        "Before {}:00 IST Bhavcopy cutoff",
                        UPDATE_SAME_DAY_PROBE_AFTER_LOCAL_HOUR
                    )
                };
                context = Some(match context {
                    Some(event) => format!("{event}; {due_context}"),
                    None => due_context,
                });
                (Status::NotDue, reason.into())
            } else if absent {
                (Status::Absent, "No data available (unresolved)".into())
            } else {
                (Status::Failed, reason.into())
            }
        }
        DownloadOutcome::PartialCoverage => (
            Status::Incomplete,
            format!("Partial coverage (+{} rows)", result.rows_inserted),
        ),
        _ => (Status::Failed, source_reason(result).into()),
    };
    ActivityEntry {
        trade_date: result.trade_date.clone(),
        exchange: result.exchange.clone(),
        rows_inserted: result.rows_inserted,
        status,
        message,
        context,
    }
}
