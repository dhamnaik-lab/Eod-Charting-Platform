//! Every command that writes prices takes the permit first. These tests read the source.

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
fn phase5a_price_store_operation_lock_preserves_internal_recovery_ownership() {
    let recovery = include_str!("../../../crates/eod-core/src/database/eod_write_journal.rs");
    assert!(
        !recovery.contains("try_acquire_price_store_operation"),
        "write-journal recovery helpers must remain covered by the outer ingestion permit"
    );

    let quotes = include_str!("../../../crates/eod-core/src/database/quotes.rs");
    assert!(
        !quotes.contains("try_acquire_price_store_operation"),
        "quote internals must not reacquire the shared outer permit"
    );
}
