use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, MutexGuard, OnceLock, TryLockError};

pub const PRICE_STORE_OPERATION_BUSY_REASON: &str = "PRICE_STORE_OPERATION_BUSY";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PriceStoreOperationKind {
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
    LegacyDuplicateRepair,
}

pub struct PriceStoreOperationPermit {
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

pub fn try_acquire_price_store_operation(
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
pub fn wait_for_price_store_operation(kind: PriceStoreOperationKind) -> PriceStoreOperationPermit {
    let guard = lock_recovering_poison(operation_lock(), "price-store-operation-lock");
    PriceStoreOperationPermit::new(kind, guard)
}

/// Add the reason to a busy refusal while the adjusted store is refreshed.
/// Any other text is returned unchanged.
pub fn explain_price_store_busy(reason: String) -> String {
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
pub fn lock_recovering_poison(lock: &'static Mutex<()>, name: &str) -> MutexGuard<'static, ()> {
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
pub fn try_acquire_corporate_action_manual_operation() -> Result<PriceStoreOperationPermit, String>
{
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

/// Tests that hold the permit take this first, so that they do not meet.
#[cfg(any(test, feature = "testing"))]
pub fn test_price_store_scope() -> MutexGuard<'static, ()> {
    static TEST_SCOPE: Mutex<()> = Mutex::new(());
    TEST_SCOPE
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;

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
}
