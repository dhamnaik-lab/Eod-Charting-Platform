//! The work of this plugin on an open database. The core gives the database, its prices and
//! its locks; the app has the windows and their commands.
pub mod bse_identity_imports;
pub mod corporate_action_history;
pub mod corporate_action_imports;
pub mod corporate_action_isin_evidence;
pub mod corporate_action_records;
pub mod duplicate_date_repair;
pub mod identity_records;
pub mod nse_identity_imports;
pub mod official_source_candidate_review;
pub mod official_source_candidate_validation;
pub mod official_source_health;
pub mod official_source_urls;
pub mod official_source_version_history;

pub use self::corporate_action_records::*;
pub use self::identity_records::*;
pub use crate::{identity_evidence_resolver, official_source_discovery};
pub use eod_core::database::database_folder::{
    open_connection_for_folder, open_read_only_connection_for_folder,
};
pub use eod_core::database::price_store_operation_lock::{
    try_acquire_corporate_action_manual_operation, try_acquire_price_store_operation,
    PriceStoreOperationKind,
};
pub use eod_core::database::*;
pub use eod_core::plugin_host::DatabaseHooks;

/// What the core runs for this plugin when it opens a database or saves an ISIN.
pub fn database_hooks() -> DatabaseHooks {
    DatabaseHooks {
        after_migrations: Some(corporate_action_imports::startup_backfills::run_all),
        after_isin_evidence: Some(
            corporate_action_isin_evidence::promote_matching_pending_isin_mismatch_imports,
        ),
        ..DatabaseHooks::default()
    }
}

/// Makes the tables of a database, with those of this plugin. The app does the same with all
/// its plugins.
#[cfg(test)]
pub(crate) fn prepare_database_connection(connection: &rusqlite::Connection) -> AppResult<()> {
    register_this_plugin();
    eod_core::database::bootstrap::prepare_database_connection(connection)
}

/// Gives the core this plugin, as the app does at its start.
#[cfg(test)]
fn register_this_plugin() {
    static REGISTERED: std::sync::Once = std::sync::Once::new();
    eod_core::plugin_host::set_built_in_plugins(register_this_plugin);
    REGISTERED.call_once(|| {
        eod_core::plugin_host::global_registry()
            .register_plugin(std::sync::Arc::new(crate::IndiaCaPlugin::new()))
            .expect("the plugin registers");
        eod_core::plugin_host::global_registry()
            .register_database_hooks(crate::manifest::PLUGIN_ID, database_hooks())
            .expect("its hooks register");
    });
}
