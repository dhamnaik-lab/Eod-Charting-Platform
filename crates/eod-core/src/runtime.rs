//! The runtime log, for work that knows no window.
use chrono::Local;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

// AUD-L-02: the first resolved runtime context of the app records the log file, so
// the warnings of data paths reach the runtime log instead of only stderr, which the
// release (windows-subsystem) build discards.
static RUNTIME_LOG_FILE: OnceLock<PathBuf> = OnceLock::new();

/// Names the log file. The first call counts.
pub fn record_log_file(log_file: &Path) {
    let _ = RUNTIME_LOG_FILE.set(log_file.to_path_buf());
}

/// AUD-L-02: runtime-log entry for data paths that have no window. It still prints
/// to stderr for debug runs and tests, and appends to the runtime log once the app
/// has named its file.
pub fn log_data_path_event(level: &str, message: &str) {
    eprintln!("[{level}] {message}");
    if let Some(log_file) = RUNTIME_LOG_FILE.get() {
        append_runtime_log_line(log_file, level, message, None);
    }
}

pub fn append_runtime_log_line(log_file: &Path, level: &str, message: &str, details: Option<&str>) {
    let timestamp = Local::now().format("%Y-%m-%dT%H:%M:%S%.3f%:z");
    let mut line = format!("[{timestamp}] [{level}] {message}");
    if let Some(details) = details.filter(|value| !value.trim().is_empty()) {
        line.push_str(" | ");
        line.push_str(details.trim());
    }
    line.push('\n');

    if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(log_file) {
        let _ = file.write_all(line.as_bytes());
    }
}
