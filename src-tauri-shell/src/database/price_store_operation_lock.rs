use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, TryLockError};

pub(crate) const PRICE_STORE_OPERATION_BUSY_REASON: &str = "PRICE_STORE_OPERATION_BUSY";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum PriceStoreOperationKind {
    #[cfg(feature = "plugin-india-ca")]
    CorporateActionAutomatic,
    CorporateActionManual,
    BatchIngestionWrite,
    ManualImport,
    QuoteMutation,
    DatabaseDeletion,
    /// The adjusted store is synchronized: after a daily update, or on the owner's word.
    AdjustedStoreSync,
    /// IEOD-01 phase I3: an intraday import writes tick files and their index rows.
    IntradayImport,
    /// IEOD-01 phase I4: 1-minute bar files and built daily files are brought
    /// in line with their ticks outside an import.
    IntradayBarRefresh,
    /// IEOD-01: the intraday files of one symbol are deleted on the owner's word.
    IntradayDataDeletion,
    /// SCN roadmap phase 9: live trades leave their log and join the tick store.
    IntradayLiveJoin,
    #[cfg(feature = "plugin-india-ca")]
    LegacyDuplicateRepair,
}

pub(crate) struct PriceStoreOperationPermit {
    kind: PriceStoreOperationKind,
    _guard: MutexGuard<'static, ()>,
}

/// True while the permit is held by an adjusted-store synchronization, so a
/// refused operation can name the reason.
static ADJUSTED_STORE_SYNC_HOLDS_PERMIT: AtomicBool = AtomicBool::new(false);

impl PriceStoreOperationPermit {
    fn new(kind: PriceStoreOperationKind, guard: MutexGuard<'static, ()>) -> Self {
        if kind == PriceStoreOperationKind::AdjustedStoreSync {
            ADJUSTED_STORE_SYNC_HOLDS_PERMIT.store(true, Ordering::SeqCst);
        }
        Self {
            kind,
            _guard: guard,
        }
    }
}

impl Drop for PriceStoreOperationPermit {
    fn drop(&mut self) {
        // Runs before the guard is released, so the flag never outlives the permit.
        if self.kind == PriceStoreOperationKind::AdjustedStoreSync {
            ADJUSTED_STORE_SYNC_HOLDS_PERMIT.store(false, Ordering::SeqCst);
        }
    }
}

static PRICE_STORE_OPERATION_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn operation_lock() -> &'static Mutex<()> {
    PRICE_STORE_OPERATION_LOCK.get_or_init(|| Mutex::new(()))
}

pub(crate) fn try_acquire_price_store_operation(
    kind: PriceStoreOperationKind,
) -> Result<PriceStoreOperationPermit, String> {
    match operation_lock().try_lock() {
        Ok(guard) => Ok(PriceStoreOperationPermit::new(kind, guard)),
        Err(TryLockError::WouldBlock) => Err(PRICE_STORE_OPERATION_BUSY_REASON.to_string()),
        // AUD-H-01: the lock guards `()`, so a panic in an earlier holder leaves
        // no torn data here. Each write path keeps its own recovery journal or
        // intent, so recover the permit instead of reporting BUSY until restart.
        Err(TryLockError::Poisoned(poisoned)) => {
            let guard = poisoned.into_inner();
            operation_lock().clear_poison();
            crate::runtime::log_data_path_event(
                "WARN",
                &format!(
                    "price-store-operation-lock-recovered: an earlier price-store operation panicked; {kind:?} continues"
                ),
            );
            Ok(PriceStoreOperationPermit::new(kind, guard))
        }
    }
}

/// Wait for the permit instead of refusing. Only for background work that no
/// one is waiting on; a command must use `try_acquire_price_store_operation`.
pub(crate) fn wait_for_price_store_operation(
    kind: PriceStoreOperationKind,
) -> PriceStoreOperationPermit {
    let guard = lock_recovering_poison(operation_lock(), "price-store-operation-lock");
    PriceStoreOperationPermit::new(kind, guard)
}

/// Add the reason to a busy refusal while the adjusted store is refreshed.
/// Any other text is returned unchanged.
pub(crate) fn explain_price_store_busy(reason: String) -> String {
    if reason == PRICE_STORE_OPERATION_BUSY_REASON
        && ADJUSTED_STORE_SYNC_HOLDS_PERMIT.load(Ordering::SeqCst)
    {
        format!("{reason}: adjusted prices are being refreshed. Try again when it finishes.")
    } else {
        reason
    }
}

/// AUD-H-01: the Manual Import mutation lock also guards `()`; recover it after
/// a panic instead of failing every later import until restart.
pub(crate) fn lock_recovering_poison(
    lock: &'static Mutex<()>,
    name: &str,
) -> MutexGuard<'static, ()> {
    lock.lock().unwrap_or_else(|poisoned| {
        lock.clear_poison();
        crate::runtime::log_data_path_event(
            "WARN",
            &format!("{name}-recovered: an earlier holder panicked; continuing"),
        );
        poisoned.into_inner()
    })
}

/// AUD-B-03 (Wave 6a): every explicit Corporate Actions approval and manual
/// corporate-action save holds the shared permit, so a factor is never derived
/// from local closes that a running download or import is rewriting.
pub(crate) fn try_acquire_corporate_action_manual_operation(
) -> Result<PriceStoreOperationPermit, String> {
    try_acquire_price_store_operation(PriceStoreOperationKind::CorporateActionManual).map_err(
        |reason| {
            let explained = explain_price_store_busy(reason.clone());
            if explained != reason {
                return explained;
            }
            format!(
                "{reason}: prices are being saved by a download or import. Try again when it finishes."
            )
        },
    )
}

/// AUD-H-03: true while a Bhavcopy, Manual Import, quote change, database
/// deletion or Corporate Actions write holds the price-store permit.
pub fn price_store_operation_in_progress() -> bool {
    matches!(operation_lock().try_lock(), Err(TryLockError::WouldBlock))
}

#[cfg(test)]
pub(crate) fn test_price_store_scope() -> MutexGuard<'static, ()> {
    static TEST_SCOPE: Mutex<()> = Mutex::new(());
    TEST_SCOPE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn command_slice<'a>(source: &'a str, signature: &str) -> &'a str {
        let start = source
            .find(signature)
            .unwrap_or_else(|| panic!("missing command signature: {signature}"));
        let tail = &source[start..];
        let end = tail[signature.len()..]
            .find("\n#[tauri::command]")
            .map(|offset| signature.len() + offset)
            .unwrap_or(tail.len());
        &tail[..end]
    }

    fn assert_lock_before(source: &str, signature: &str, lock_kind: &str, mutation_marker: &str) {
        let body = command_slice(source, signature);
        let acquire = body
            .find("try_acquire_price_store_operation")
            .unwrap_or_else(|| panic!("missing shared lock acquisition in {signature}"));
        assert!(
            body.contains(lock_kind),
            "wrong operation kind in {signature}"
        );
        let mutation = body
            .find(mutation_marker)
            .unwrap_or_else(|| panic!("missing mutation marker in {signature}: {mutation_marker}"));
        assert!(
            acquire < mutation,
            "shared lock must be acquired before mutation marker in {signature}"
        );
    }

    #[test]
    fn phase5a_price_store_operation_lock_is_nonblocking_nonreentrant_and_releases() {
        let _test_scope = test_price_store_scope();
        let first = try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
            .expect("first shared price-store acquisition");
        let nested = try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation)
            .err()
            .expect("nested acquisition must fail closed");
        assert_eq!(nested, PRICE_STORE_OPERATION_BUSY_REASON);
        drop(first);
        let second = try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport)
            .expect("permit drop must release the shared lock");
        drop(second);
    }

    #[test]
    fn adjusted_refresh_waits_for_the_permit_and_names_itself_when_others_are_refused() {
        let _test_scope = test_price_store_scope();
        let import = try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport)
            .expect("import permit");
        assert_eq!(
            explain_price_store_busy(PRICE_STORE_OPERATION_BUSY_REASON.to_string()),
            PRICE_STORE_OPERATION_BUSY_REASON
        );
        let (held, wait_held) = std::sync::mpsc::channel();
        let (release, wait_release) = std::sync::mpsc::channel::<()>();
        let refresh = std::thread::spawn(move || {
            let _permit =
                wait_for_price_store_operation(PriceStoreOperationKind::AdjustedStoreSync);
            held.send(()).unwrap();
            wait_release.recv().unwrap();
        });
        assert!(wait_held
            .recv_timeout(std::time::Duration::from_millis(100))
            .is_err());
        drop(import);
        wait_held.recv().unwrap();

        let busy = try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
            .err()
            .expect("a download must be refused during the refresh");
        assert_eq!(busy, PRICE_STORE_OPERATION_BUSY_REASON);
        assert!(explain_price_store_busy(busy).contains("adjusted prices are being refreshed"));
        let approval = try_acquire_corporate_action_manual_operation()
            .err()
            .expect("an approval must be refused during the refresh");
        assert!(approval.starts_with(PRICE_STORE_OPERATION_BUSY_REASON));
        assert!(approval.contains("adjusted prices are being refreshed"));
        assert!(price_store_operation_in_progress());

        release.send(()).unwrap();
        refresh.join().unwrap();
        assert!(!price_store_operation_in_progress());
        assert_eq!(
            explain_price_store_busy(PRICE_STORE_OPERATION_BUSY_REASON.to_string()),
            PRICE_STORE_OPERATION_BUSY_REASON
        );
    }

    #[test]
    fn wave8a_poisoned_price_store_lock_is_recovered_not_busy() {
        let _test_scope = test_price_store_scope();
        let poisoner = std::thread::spawn(|| {
            let _permit =
                try_acquire_price_store_operation(PriceStoreOperationKind::QuoteMutation).unwrap();
            panic!("simulated panic while holding the price-store permit");
        });
        assert!(poisoner.join().is_err());
        assert!(operation_lock().is_poisoned());

        let permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
                .expect("a poisoned permit must be recovered");
        assert!(!operation_lock().is_poisoned());
        assert!(price_store_operation_in_progress());
        assert_eq!(
            try_acquire_price_store_operation(PriceStoreOperationKind::ManualImport)
                .err()
                .as_deref(),
            Some(PRICE_STORE_OPERATION_BUSY_REASON)
        );
        drop(permit);
        assert!(!price_store_operation_in_progress());
    }

    #[test]
    fn wave8a_poisoned_manual_import_lock_is_recovered() {
        static LOCK: Mutex<()> = Mutex::new(());
        let poisoner = std::thread::spawn(|| {
            let _guard = LOCK.lock().unwrap();
            panic!("simulated panic while holding the manual import lock");
        });
        assert!(poisoner.join().is_err());
        assert!(LOCK.is_poisoned());
        drop(lock_recovering_poison(&LOCK, "test-lock"));
        assert!(!LOCK.is_poisoned());
    }

    #[test]
    fn wave5b_close_guard_sees_a_held_price_store_permit() {
        let _test_scope = test_price_store_scope();
        let permit =
            try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
                .expect("price-store permit");
        assert!(price_store_operation_in_progress());
        drop(permit);
        assert!(!price_store_operation_in_progress());
    }

    #[test]
    fn wave5b_main_window_close_waits_for_price_saves() {
        let main = include_str!("../main.rs");
        let close = &main[main
            .find("if let WindowEvent::CloseRequested { api, .. } = event {")
            .expect("close handler")..];
        let guard = close.find("price_save_in_progress()").expect("save guard");
        let prevent = close.find("api.prevent_close()").expect("prevent close");
        let exit = close.find("window.app_handle().exit(0)").expect("exit");
        assert!(guard < prevent && prevent < exit);
        assert!(main.contains("fn price_save_in_progress() -> bool"));
        assert!(main.contains("database::eod_write_journal::checkpoint_in_progress()"));
        assert!(main.contains("registry.has_active_background_work()"));
        assert!(main.contains("register_background_work_probe"));
        assert!(main.contains("confirm_app_close,"));

        let save_guard_start = main
            .find("fn price_save_in_progress_with_registry(")
            .expect("decoupled price_save_in_progress_with_registry");
        let save_guard_end = main[save_guard_start..]
            .find("fn close_main_window_confirmed")
            .map(|offset| save_guard_start + offset)
            .expect("close_main_window_confirmed");
        let save_guard_body = &main[save_guard_start..save_guard_end];
        assert!(
            !save_guard_body.contains("bhavcopy"),
            "price_save_in_progress must dispatch via Core write-journal and plugin_host hooks"
        );
    }

    #[test]
    fn phase5a_price_store_operation_lock_is_wired_to_frozen_outer_entrypoints() {
        // The daily download runs in its plugin crate and asks the app for the permit.
        let permit = command_slice(include_str!("../bhavcopy/host.rs"), "fn hold_prices(");
        assert!(permit.contains(
            "try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)"
        ));
        for (source, signature) in [
            (
                include_str!("../../../crates/eod-plugin-india-bhavcopy/src/single_download.rs"),
                "pub fn download_one_date(",
            ),
            (
                include_str!("../../../crates/eod-plugin-india-bhavcopy/src/batch_run.rs"),
                "pub fn run_batch(",
            ),
        ] {
            let body = command_slice(source, signature);
            let permit = body
                .find("host.hold_prices()?")
                .expect("price-store permit");
            let recovery = body.find("recover_pending(").expect("recovery");
            assert!(
                permit < recovery,
                "permit must precede the recovery in {signature}"
            );
        }

        let imports = include_str!("../imports.rs");
        assert_lock_before(
            imports,
            "pub async fn import_csv(",
            "PriceStoreOperationKind::ManualImport",
            "MANUAL_IMPORT_MUTATION_LOCK",
        );
        assert_lock_before(
            imports,
            "pub async fn undo_manual_import_recovery(",
            "PriceStoreOperationKind::ManualImport",
            "MANUAL_IMPORT_MUTATION_LOCK",
        );

        let database = include_str!("../database.rs");
        for signature in [
            "pub async fn upsert_quote(",
            "pub async fn delete_quote(",
            "pub async fn delete_quote_range(",
            "pub async fn delete_quote_date(",
        ] {
            assert_lock_before(
                database,
                signature,
                "PriceStoreOperationKind::QuoteMutation",
                "open_connection_for_folder",
            );
        }

        let corporate_actions = include_str!("corporate_action_imports.rs");
        assert!(
            !corporate_actions.contains("pub async fn auto_approve_corporate_action_imports("),
            "Wave 6a retired the automatic approval command"
        );
    }

    #[test]
    fn wave6a_explicit_approval_and_manual_save_take_the_permit_before_any_write() {
        let corporate_actions = include_str!("corporate_action_imports.rs");
        for signature in [
            "pub async fn approve_corporate_action_import(",
            "pub async fn approve_corporate_action_import_with_isin_mismatch(",
            "pub async fn approve_corporate_action_import_with_price_validation_exception(",
            "pub async fn approve_corporate_action_imports(",
            "pub async fn approve_recommended_corporate_action_isin_mismatches(",
        ] {
            let body = command_slice(corporate_actions, signature);
            let acquire = body
                .find("try_acquire_corporate_action_manual_operation()")
                .unwrap_or_else(|| panic!("missing manual permit in {signature}"));
            let open = body
                .find("open_connection_for_folder")
                .unwrap_or_else(|| panic!("missing writable open in {signature}"));
            assert!(
                acquire < open,
                "permit must precede the open in {signature}"
            );
        }
        let mutations = include_str!("instrument_mutations.rs");
        let apply = command_slice(mutations, "pub async fn apply_corporate_action(");
        let acquire = apply
            .find("try_acquire_corporate_action_manual_operation()")
            .expect("manual save permit");
        assert!(acquire < apply.find("open_connection_for_folder").expect("open"));
    }

    #[test]
    fn wave6a_manual_permit_reports_busy_while_a_download_holds_the_store() {
        let _test_scope = test_price_store_scope();
        let download =
            try_acquire_price_store_operation(PriceStoreOperationKind::BatchIngestionWrite)
                .expect("download permit");
        let busy = try_acquire_corporate_action_manual_operation()
            .err()
            .expect("approval must refuse while prices are being saved");
        assert!(busy.starts_with(PRICE_STORE_OPERATION_BUSY_REASON));
        drop(download);
        let permit = try_acquire_corporate_action_manual_operation().expect("free store");
        drop(permit);
    }

    #[test]
    fn phase5a_price_store_operation_lock_preserves_internal_recovery_ownership() {
        let recovery = include_str!("eod_write_journal.rs");
        assert!(
            !recovery.contains("try_acquire_price_store_operation"),
            "write-journal recovery helpers must remain covered by the outer ingestion permit"
        );

        let quotes = include_str!("quotes.rs");
        assert!(
            !quotes.contains("try_acquire_price_store_operation"),
            "quote internals must not reacquire the shared outer permit"
        );
    }
}
