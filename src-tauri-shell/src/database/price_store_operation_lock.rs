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
    _kind: PriceStoreOperationKind,
    _guard: MutexGuard<'static, ()>,
}

static PRICE_STORE_OPERATION_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

fn operation_lock() -> &'static Mutex<()> {
    PRICE_STORE_OPERATION_LOCK.get_or_init(|| Mutex::new(()))
}

pub(crate) fn try_acquire_price_store_operation(
    kind: PriceStoreOperationKind,
) -> Result<PriceStoreOperationPermit, String> {
    match operation_lock().try_lock() {
        Ok(guard) => Ok(PriceStoreOperationPermit {
            _kind: kind,
            _guard: guard,
        }),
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
            Ok(PriceStoreOperationPermit {
                _kind: kind,
                _guard: guard,
            })
        }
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
        let bhavcopy = include_str!("../bhavcopy/mod.rs");
        assert_lock_before(
            bhavcopy,
            "pub async fn download_bhavcopy(",
            "PriceStoreOperationKind::BatchIngestionWrite",
            "recover_pending_bhavcopy_sessions",
        );
        assert_lock_before(
            bhavcopy,
            "pub async fn download_bhavcopy_batch(",
            "PriceStoreOperationKind::BatchIngestionWrite",
            "recover_pending_bhavcopy_sessions",
        );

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
