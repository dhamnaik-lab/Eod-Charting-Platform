//! Desktop compatibility commands supplied by the India CA plugin.

use crate::database::bse_identity_imports;
use crate::database::bse_identity_imports::apply_reporting as bse_identity_imports_apply_reporting;
use crate::database::bse_identity_imports::name_history as bse_identity_imports_name_history;
use crate::database::corporate_action_history;
use crate::database::corporate_action_imports;
use crate::database::corporate_action_imports::approval_revocation as corporate_action_imports_approval_revocation;
use crate::database::corporate_action_imports::classification_refresh as corporate_action_imports_classification_refresh;
use crate::database::corporate_action_imports::informational_closure as corporate_action_imports_informational_closure;
use crate::database::corporate_action_imports::mixed_history as corporate_action_imports_mixed_history;
use crate::database::corporate_action_imports::rights_completion as corporate_action_imports_rights_completion;
use crate::database::corporate_action_imports::rights_demerger as corporate_action_imports_rights_demerger;
use crate::database::corporate_action_imports::validation_plan as corporate_action_imports_validation_plan;
use crate::database::duplicate_date_repair;
use crate::database::nse_identity_imports;
use crate::database::nse_identity_imports::apply_reporting as nse_identity_imports_apply_reporting;
use crate::database::nse_identity_imports::historical_reporting as nse_identity_imports_historical_reporting;
use crate::database::official_source_candidate_review;
use crate::database::official_source_health;
use crate::database::official_source_version_history;
use tauri::{ipc::Invoke, Wry};

macro_rules! legacy_ca_commands {
    ($($owner:ident :: $command:ident),+ $(,)?) => {
        pub(super) fn owns(command: &str) -> bool {
            matches!(command, $(stringify!($command))|+)
        }

        pub(super) fn invoke(request: Invoke<Wry>) -> bool {
            let handler: fn(Invoke<Wry>) -> bool = tauri::generate_handler![$($owner::$command),+];
            handler(request)
        }
    };
}

legacy_ca_commands![
    nse_identity_imports::preview_nse_historical_identity_archive,
    nse_identity_imports::apply_nse_historical_identity_archive,
    nse_identity_imports::download_nse_delisted_workbook,
    nse_identity_imports::download_nse_current_universe_master,
    nse_identity_imports::preview_nse_current_universe_sync,
    nse_identity_imports::apply_nse_current_universe_sync,
    nse_identity_imports_apply_reporting::list_nse_identity_apply_history,
    nse_identity_imports_historical_reporting::list_nse_historical_identity_apply_history,
    nse_identity_imports_historical_reporting::get_nse_historical_identity_apply_report,
    bse_identity_imports::download_bse_current_universe_master,
    bse_identity_imports::preview_bse_current_universe_sync,
    bse_identity_imports::apply_bse_current_universe_sync,
    bse_identity_imports_apply_reporting::list_bse_identity_apply_history,
    bse_identity_imports_name_history::refresh_bse_name_history,
    bse_identity_imports_name_history::preview_bse_name_history,
    bse_identity_imports_name_history::apply_bse_name_history,
    bse_identity_imports_name_history::list_bse_name_history_runs,
    bse_identity_imports_name_history::get_bse_name_history_report,
    official_source_health::assess_identity_official_source_health,
    official_source_version_history::get_official_source_configuration_authority,
    official_source_version_history::save_official_source_urls_reviewed,
    official_source_candidate_review::find_official_source_replacement_candidates,
    official_source_candidate_review::record_official_source_candidate_decision,
    official_source_candidate_review::promote_official_source_candidate_reviewed,
    official_source_candidate_review::create_official_source_rollback_review,
    official_source_candidate_review::apply_official_source_rollback_reviewed,
    official_source_candidate_review::retry_official_source_post_health,
    official_source_candidate_review::list_official_source_history,
    corporate_action_imports::import_corporate_actions_csv,
    corporate_action_imports::fetch_official_corporate_actions,
    corporate_action_imports::read_corporate_action_fetch_coverage,
    corporate_action_imports::cancel_official_corporate_action_fetch,
    corporate_action_imports::backfill_historical_capital_actions_for_symbol,
    corporate_action_imports::backfill_historical_capital_actions_batch,
    corporate_action_imports::list_historical_capital_action_backfill_runs,
    corporate_action_imports::list_historical_capital_action_alias_candidates,
    corporate_action_imports::list_historical_capital_action_major_liquid_candidates,
    corporate_action_imports::list_historical_capital_action_sparse_candidates,
    corporate_action_imports::list_corporate_action_imports,
    corporate_action_imports::get_corporate_action_imports_by_ids,
    corporate_action_imports_classification_refresh::refresh_corporate_action_import_classifications,
    corporate_action_imports_informational_closure::sync_corporate_action_informational_closures,
    corporate_action_imports_informational_closure::reopen_corporate_action_informational_closure,
    corporate_action_imports::list_corporate_action_event_identities,
    corporate_action_imports_mixed_history::preview_corporate_action_mixed_history,
    corporate_action_imports_mixed_history::apply_corporate_action_mixed_history_map,
    corporate_action_imports_mixed_history::remove_corporate_action_mixed_history_map,
    corporate_action_imports_rights_demerger::preview_corporate_action_official_terms,
    corporate_action_imports_rights_completion::preview_corporate_action_rights_terms,
    corporate_action_imports_rights_completion::save_corporate_action_rights_terms,
    corporate_action_imports_rights_completion::undo_corporate_action_rights_terms,
    corporate_action_imports_rights_completion::set_corporate_action_rights_aside,
    corporate_action_imports_validation_plan::plan_corporate_action_validation,
    corporate_action_imports_validation_plan::record_corporate_action_validation_checkpoints,
    corporate_action_imports::preview_corporate_action_repairs,
    corporate_action_imports::preview_split_bonus_reconciliation,
    corporate_action_imports::preview_corporate_action_history,
    corporate_action_imports::approve_corporate_action_import,
    corporate_action_imports::approve_corporate_action_import_with_isin_mismatch,
    corporate_action_imports::approve_corporate_action_import_with_price_validation_exception,
    corporate_action_imports::approve_corporate_action_imports,
    corporate_action_imports_approval_revocation::preview_corporate_action_revocation,
    corporate_action_imports_approval_revocation::revoke_corporate_action_approval,
    corporate_action_imports::evaluate_simple_cash_dividend_prepared_scope,
    corporate_action_imports::execute_simple_cash_dividend_write_stage,
    corporate_action_history::save_corporate_action_validation_report,
    corporate_action_history::list_corporate_action_activity_runs,
    corporate_action_history::list_corporate_action_validation_report_items,
    corporate_action_imports::approve_recommended_corporate_action_isin_mismatches,
    corporate_action_imports::recheck_corporate_action_imports,
    corporate_action_imports::list_corporate_action_import_resolution_hints,
    corporate_action_imports::list_corporate_action_import_resolution_suggestions,
    corporate_action_imports::quick_resolve_corporate_action_import,
    corporate_action_imports::resolve_corporate_action_import,
    corporate_action_imports::run_corporate_action_scan,
    corporate_action_imports::list_corporate_action_scan_results,
    duplicate_date_repair::preview_legacy_duplicate_date_repair,
    duplicate_date_repair::apply_legacy_duplicate_date_repair,
];
