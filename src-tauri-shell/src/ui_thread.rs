//! AUD-H-02: keep SQLite and file work off the window thread.
//!
//! Tauri runs a command that is not `async` on the main (window) thread. A
//! database write there can wait up to the 15 s `busy_timeout` while Bhavcopy
//! or an import holds the write lock, and the window freezes for that time.
//! The commands moved by C4 call [`run_off_main_thread`] or
//! [`run_off_main_thread_write`], which run the original body on Tauri's
//! blocking-worker pool. Write commands also hold one shared lock, so two of
//! them never overlap, as they could not on the single main thread.

use std::sync::Mutex;

type AppResult<T> = Result<T, String>;

static UI_WRITE_LOCK: Mutex<()> = Mutex::new(());

/// Run a read (or other non-writing) command body on the blocking-worker pool.
pub(crate) async fn run_off_main_thread<T, F>(job: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    tauri::async_runtime::spawn_blocking(job)
        .await
        .map_err(|error| error.to_string())?
}

/// Run a writing command body on the blocking-worker pool, one write at a time.
pub(crate) async fn run_off_main_thread_write<T, F>(job: F) -> AppResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> AppResult<T> + Send + 'static,
{
    run_off_main_thread(move || with_ui_write_lock(job)).await
}

fn with_ui_write_lock<T>(job: impl FnOnce() -> AppResult<T>) -> AppResult<T> {
    // A panic in an earlier write must not block every later save.
    let _guard = UI_WRITE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    job()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;
    use std::time::Duration;

    #[test]
    fn writes_never_overlap() {
        let active = Arc::new(AtomicUsize::new(0));
        let peak = Arc::new(AtomicUsize::new(0));
        let threads: Vec<_> = (0..8)
            .map(|_| {
                let active = Arc::clone(&active);
                let peak = Arc::clone(&peak);
                std::thread::spawn(move || {
                    with_ui_write_lock(|| {
                        let now = active.fetch_add(1, Ordering::SeqCst) + 1;
                        peak.fetch_max(now, Ordering::SeqCst);
                        std::thread::sleep(Duration::from_millis(5));
                        active.fetch_sub(1, Ordering::SeqCst);
                        Ok::<(), String>(())
                    })
                    .unwrap();
                })
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        assert_eq!(peak.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn a_panicked_write_does_not_block_later_writes() {
        let _ = std::thread::spawn(|| {
            with_ui_write_lock(|| -> AppResult<()> { panic!("injected write panic") })
        })
        .join();
        assert_eq!(with_ui_write_lock(|| Ok::<_, String>(7)).unwrap(), 7);
    }

    const WRITES: [&str; 20] = [
        "set_setting",
        "save_layout",
        "delete_layout",
        "create_watchlist",
        "rename_watchlist",
        "delete_watchlist",
        "add_to_watchlist",
        "remove_from_watchlist",
        "add_market_holiday",
        "delete_market_holiday",
        "add_special_trading_session",
        "delete_special_trading_session",
        "upsert_holiday_source_url",
        "apply_official_exchange_holidays",
        "apply_official_holiday_csv",
        "save_bhavcopy_settings",
        "record_official_source_candidate_decision",
        "save_official_source_urls_reviewed",
        "sync_adjusted_eod_store",
        "rebuild_adjusted_eod_store",
    ];
    const READS: [&str; 20] = [
        "get_setting",
        "get_saved_layouts",
        "load_layout",
        "get_watchlists",
        "list_quotes",
        "list_market_holidays",
        "list_special_trading_sessions",
        "list_official_exchange_holiday_snapshots",
        "list_official_exchange_holidays",
        "list_holiday_source_registry",
        "get_holiday_calendar_view",
        "preview_official_holiday_csv",
        "get_bhavcopy_settings",
        "list_official_source_history",
        "get_official_source_configuration_authority",
        "list_manual_import_recovery_history",
        "get_latest_manual_import_recovery",
        "get_binary_eod_status",
        "get_adjusted_eod_status",
        "preview_csv",
    ];

    fn moved_command_sources() -> String {
        [
            include_str!("database/settings.rs"),
            include_str!("database/watchlists.rs"),
            include_str!("bhavcopy/calendar.rs"),
            include_str!("bhavcopy/holiday_sync.rs"),
            include_str!("bhavcopy/settings.rs"),
            include_str!("database/official_source_candidate_review.rs"),
            include_str!("database/official_source_version_history.rs"),
            include_str!("imports.rs"),
            include_str!("database.rs"),
            include_str!("database/binary_eod.rs"),
            include_str!("database/adjusted_eod.rs"),
        ]
        .join("\n")
        .replace("\r\n", "\n")
    }

    /// The async wrapper of `name`, from its signature to the closing brace.
    fn wrapper(source: &str, name: &str) -> String {
        let start = source
            .find(&format!("#[tauri::command]\npub async fn {name}("))
            .unwrap_or_else(|| panic!("{name} is not an async command"));
        let end = source[start..].find("\n}\n").expect("wrapper end") + start;
        source[start..end]
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
    }

    #[test]
    fn moved_commands_use_the_right_wrapper() {
        let source = moved_command_sources();
        for name in WRITES {
            let body = wrapper(&source, name);
            assert!(
                body.contains("run_off_main_thread_write(move ||")
                    && body.contains(&format!("{name}_blocking(")),
                "{name}: {body}"
            );
        }
        for name in READS {
            let body = wrapper(&source, name);
            assert!(
                body.contains("run_off_main_thread(move ||")
                    && body.contains(&format!("{name}_blocking(")),
                "{name}: {body}"
            );
            assert!(
                !body.contains("run_off_main_thread_write"),
                "{name} must not take the write lock"
            );
        }
    }

    #[test]
    fn off_thread_runs_return_the_body_result_and_errors() {
        let value =
            tauri::async_runtime::block_on(run_off_main_thread_write(|| Ok::<_, String>(42)));
        assert_eq!(value.unwrap(), 42);
        let error = tauri::async_runtime::block_on(run_off_main_thread(|| {
            Err::<(), String>("refused".to_string())
        }));
        assert_eq!(error.unwrap_err(), "refused");
        let main_thread = std::thread::current().id();
        let worker = tauri::async_runtime::block_on(run_off_main_thread(|| {
            Ok::<_, String>(std::thread::current().id())
        }))
        .unwrap();
        assert_ne!(worker, main_thread);
    }
}
