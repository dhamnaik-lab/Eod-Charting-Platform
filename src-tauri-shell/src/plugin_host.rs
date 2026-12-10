//! Core backend plugin registry and runtime hook dispatcher (`host_api_v1`).
//!
//! Coordinates registered `EodBackendPlugin` implementations, standalone runtime
//! background-work probes, pending-recovery verifiers, panic-isolated command
//! dispatch, and Core-only minting of `ExplicitApprovalGrant` tokens.

use chrono::Utc;
use eod_plugin_sdk::v1::{
    EodBackendPlugin, ExplicitApprovalGrant, HostApprovalMint, HostContext, PluginDbTx,
    PluginError, PluginManifestV1, PluginResult, PreImportContext, PreImportDecision,
};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::{Arc, OnceLock, RwLock};

/// Callback hook that reports whether a database folder has unresolved plugin recovery state.
pub type PendingRecoveryVerifier = Arc<dyn Fn(&Path) -> Result<bool, String> + Send + Sync>;

/// Callback hook that reports whether a background checkpoint or save operation is active.
pub type BackgroundWorkProbe = Arc<dyn Fn() -> bool + Send + Sync>;

struct RegistryState {
    plugins: Vec<Arc<dyn EodBackendPlugin>>,
    plugin_index: HashMap<String, usize>,
    degraded_plugins: HashSet<String>,
    pending_recovery_verifiers: Vec<(String, PendingRecoveryVerifier)>,
    background_work_probes: Vec<(String, BackgroundWorkProbe)>,
}

impl RegistryState {
    fn new() -> Self {
        Self {
            plugins: Vec::new(),
            plugin_index: HashMap::new(),
            degraded_plugins: HashSet::new(),
            pending_recovery_verifiers: Vec::new(),
            background_work_probes: Vec::new(),
        }
    }
}

/// Thread-safe registry for Tier 1 backend plugins and Core runtime hooks.
pub struct BackendPluginRegistry {
    state: RwLock<RegistryState>,
    approval_mint: HostApprovalMint,
}

impl Default for BackendPluginRegistry {
    fn default() -> Self {
        Self::new()
    }
}

impl BackendPluginRegistry {
    pub fn new() -> Self {
        Self {
            state: RwLock::new(RegistryState::new()),
            approval_mint: HostApprovalMint::new_for_host_only(),
        }
    }

    /// Validate and enroll a backend plugin into this registry.
    pub fn register_plugin(&self, plugin: Arc<dyn EodBackendPlugin>) -> PluginResult<()> {
        let manifest = plugin.manifest();
        manifest.validate()?;
        let mut state = self.write_state();
        if state.plugin_index.contains_key(manifest.id) {
            return Err(PluginError::invalid_input(format!(
                "Backend plugin '{}' is already registered.",
                manifest.id
            )));
        }
        let idx = state.plugins.len();
        state.plugin_index.insert(manifest.id.to_string(), idx);
        state.plugins.push(plugin);
        Ok(())
    }

    /// Register a standalone pending-recovery verifier hook checked by `CanonicalAccess`.
    pub fn register_pending_recovery_verifier(
        &self,
        name: impl Into<String>,
        verifier: PendingRecoveryVerifier,
    ) -> PluginResult<()> {
        let name = name.into();
        if name.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Pending recovery verifier name cannot be empty.",
            ));
        }
        let mut state = self.write_state();
        if state
            .pending_recovery_verifiers
            .iter()
            .any(|(existing, _)| existing == &name)
        {
            return Err(PluginError::invalid_input(format!(
                "Pending recovery verifier '{name}' is already registered."
            )));
        }
        state.pending_recovery_verifiers.push((name, verifier));
        Ok(())
    }

    /// Register a standalone non-blocking background-work probe checked on window close.
    pub fn register_background_work_probe(
        &self,
        name: impl Into<String>,
        probe: BackgroundWorkProbe,
    ) -> PluginResult<()> {
        let name = name.into();
        if name.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Background work probe name cannot be empty.",
            ));
        }
        let mut state = self.write_state();
        if state
            .background_work_probes
            .iter()
            .any(|(existing, _)| existing == &name)
        {
            return Err(PluginError::invalid_input(format!(
                "Background work probe '{name}' is already registered."
            )));
        }
        state.background_work_probes.push((name, probe));
        Ok(())
    }

    /// Return cloned manifests of all registered backend plugins in registration order.
    pub fn manifests(&self) -> Vec<PluginManifestV1> {
        let state = self.read_state();
        state
            .plugins
            .iter()
            .map(|plugin| plugin.manifest().clone())
            .collect()
    }

    /// Return deduplicated database subdirectories declared by registered plugins.
    pub fn managed_db_dirs(&self) -> Vec<&'static str> {
        let state = self.read_state();
        let mut seen = HashSet::new();
        let mut dirs = Vec::new();
        for plugin in &state.plugins {
            for dir in &plugin.manifest().managed_db_dirs {
                if seen.insert(*dir) {
                    dirs.push(*dir);
                }
            }
        }
        dirs
    }

    /// Return `(plugin_id, action)` pairs declared as mutating EOD price state.
    pub fn mutating_actions(&self) -> Vec<(&'static str, &'static str)> {
        let state = self.read_state();
        let mut actions = Vec::new();
        for plugin in &state.plugins {
            let manifest = plugin.manifest();
            for action in &manifest.mutating_actions {
                actions.push((manifest.id, *action));
            }
        }
        actions
    }

    /// True if a registered plugin previously panicked inside `dispatch_command`.
    pub fn is_degraded(&self, plugin_id: &str) -> bool {
        self.read_state().degraded_plugins.contains(plugin_id)
    }

    /// Dispatch a command to a registered plugin inside `catch_unwind`.
    ///
    /// A panic marks the target plugin degraded without poisoning host locks.
    pub fn dispatch_command(
        &self,
        plugin_id: &str,
        ctx: &HostContext<'_>,
        action: &str,
        payload: Value,
    ) -> PluginResult<Value> {
        let plugin = {
            let state = self.read_state();
            if state.degraded_plugins.contains(plugin_id) {
                return Err(PluginError::degraded(
                    plugin_id,
                    "plugin previously panicked and is disabled for this session",
                ));
            }
            let Some(&idx) = state.plugin_index.get(plugin_id) else {
                return Err(PluginError::not_found(plugin_id));
            };
            Arc::clone(&state.plugins[idx])
        };

        match catch_unwind(AssertUnwindSafe(|| {
            plugin.handle_command(ctx, action, payload)
        })) {
            Ok(result) => result,
            Err(panic_payload) => {
                let reason = panic_payload_message(panic_payload);
                self.mark_degraded(plugin_id);
                Err(PluginError::degraded(plugin_id, reason))
            }
        }
    }

    /// Run `migrate_database` for every non-degraded registered plugin.
    ///
    /// Any panic marks the plugin degraded and fails closed so partial schema
    /// state is never silently ignored.
    pub fn migrate_database_plugins(&self, tx: &dyn PluginDbTx) -> Result<(), String> {
        let plugins = {
            let state = self.read_state();
            state
                .plugins
                .iter()
                .filter(|plugin| !state.degraded_plugins.contains(plugin.manifest().id))
                .cloned()
                .collect::<Vec<_>>()
        };

        for plugin in plugins {
            let id = plugin.manifest().id;
            let outcome = catch_unwind(AssertUnwindSafe(|| plugin.migrate_database(tx))).map_err(
                |payload| {
                    self.mark_degraded(id);
                    format!(
                        "Database migration for plugin '{id}' panicked: {}",
                        panic_payload_message(payload)
                    )
                },
            )?;
            outcome.map_err(|err| err.to_string())?;
        }
        Ok(())
    }

    /// True if any non-degraded plugin or registered probe reports active background work.
    pub fn has_active_background_work(&self) -> bool {
        let (plugins, probes) = {
            let state = self.read_state();
            let plugins = state
                .plugins
                .iter()
                .filter(|plugin| !state.degraded_plugins.contains(plugin.manifest().id))
                .cloned()
                .collect::<Vec<_>>();
            let probes = state.background_work_probes.clone();
            (plugins, probes)
        };

        for plugin in plugins {
            let id = plugin.manifest().id;
            match catch_unwind(AssertUnwindSafe(|| plugin.has_active_background_work())) {
                Ok(true) => return true,
                Ok(false) => {}
                Err(_) => self.mark_degraded(id),
            }
        }

        for (_name, probe) in probes {
            if matches!(catch_unwind(AssertUnwindSafe(|| probe())), Ok(true)) {
                return true;
            }
        }

        false
    }

    /// Check all registered plugins and verifiers for pending recovery state.
    ///
    /// Errors fail closed so canonical reads/writes do not bypass broken recovery state.
    pub fn has_pending_recovery(&self, database_folder: &Path) -> Result<bool, String> {
        let (plugins, verifiers) = {
            let state = self.read_state();
            (
                state.plugins.clone(),
                state.pending_recovery_verifiers.clone(),
            )
        };

        for plugin in plugins {
            let id = plugin.manifest().id;
            let outcome = catch_unwind(AssertUnwindSafe(|| {
                plugin.has_pending_recovery(database_folder)
            }))
            .map_err(|payload| {
                self.mark_degraded(id);
                format!(
                    "Pending recovery check for plugin '{id}' panicked: {}",
                    panic_payload_message(payload)
                )
            })?;
            if outcome.map_err(|err| err.to_string())? {
                return Ok(true);
            }
        }

        for (name, verifier) in verifiers {
            let outcome = catch_unwind(AssertUnwindSafe(|| verifier(database_folder))).map_err(
                |payload| {
                    format!(
                        "Pending recovery verifier '{name}' panicked: {}",
                        panic_payload_message(payload)
                    )
                },
            )?;
            if outcome? {
                return Ok(true);
            }
        }

        Ok(false)
    }

    /// Evaluate all registered `PreImportHook` implementations in registration order.
    ///
    /// `Reject` short-circuits immediately; `RequireReview` wins over `Allow`.
    pub fn evaluate_pre_import(&self, ctx: &PreImportContext) -> PluginResult<PreImportDecision> {
        let plugins = {
            let state = self.read_state();
            state
                .plugins
                .iter()
                .filter(|plugin| !state.degraded_plugins.contains(plugin.manifest().id))
                .cloned()
                .collect::<Vec<_>>()
        };

        let mut pending_review: Option<String> = None;
        for plugin in plugins {
            let Some(hook) = plugin.pre_import_hook() else {
                continue;
            };
            let id = plugin.manifest().id;
            let decision = catch_unwind(AssertUnwindSafe(|| hook.evaluate_import(ctx))).map_err(
                |payload| {
                    self.mark_degraded(id);
                    PluginError::degraded(id, panic_payload_message(payload))
                },
            )??;
            match decision {
                PreImportDecision::Allow => {}
                PreImportDecision::RequireReview { reason } => {
                    if pending_review.is_none() {
                        pending_review = Some(reason);
                    }
                }
                PreImportDecision::Reject { reason } => {
                    return Ok(PreImportDecision::Reject { reason });
                }
            }
        }

        Ok(match pending_review {
            Some(reason) => PreImportDecision::RequireReview { reason },
            None => PreImportDecision::Allow,
        })
    }

    /// Invoke `on_shutdown` on every registered plugin, isolating any panic.
    pub fn shutdown_all(&self) {
        let plugins = self.read_state().plugins.clone();
        for plugin in plugins {
            let _ = catch_unwind(AssertUnwindSafe(|| plugin.on_shutdown()));
        }
    }

    /// Mint an opaque `ExplicitApprovalGrant` exclusively from Core host code.
    #[allow(dead_code)]
    pub(crate) fn issue_explicit_approval_grant(
        &self,
        scope_id: impl Into<String>,
        action_summary: impl Into<String>,
    ) -> PluginResult<ExplicitApprovalGrant> {
        self.approval_mint
            .mint(scope_id, action_summary, Utc::now().to_rfc3339())
    }

    fn mark_degraded(&self, plugin_id: &str) {
        self.write_state()
            .degraded_plugins
            .insert(plugin_id.to_string());
    }

    fn read_state(&self) -> std::sync::RwLockReadGuard<'_, RegistryState> {
        self.state
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn write_state(&self) -> std::sync::RwLockWriteGuard<'_, RegistryState> {
        self.state
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

static GLOBAL_BACKEND_PLUGIN_REGISTRY: OnceLock<BackendPluginRegistry> = OnceLock::new();

/// Access the process-wide Core backend plugin registry.
pub fn global_registry() -> &'static BackendPluginRegistry {
    GLOBAL_BACKEND_PLUGIN_REGISTRY.get_or_init(BackendPluginRegistry::new)
}

/// True when any globally registered plugin or background probe reports active work.
pub fn has_active_background_work() -> bool {
    global_registry().has_active_background_work()
}

/// Check globally registered plugins and verifiers for pending recovery in `database_folder`.
pub fn has_pending_recovery(database_folder: &Path) -> Result<bool, String> {
    global_registry().has_pending_recovery(database_folder)
}

/// Run `migrate_database` across all globally registered backend plugins.
pub fn migrate_registered_plugins(tx: &dyn PluginDbTx) -> Result<(), String> {
    global_registry().migrate_database_plugins(tx)
}

/// Notify all globally registered plugins that the host process is shutting down.
pub fn shutdown_registered_plugins() {
    global_registry().shutdown_all();
}

/// Mint an opaque `ExplicitApprovalGrant` via the global Core host authority.
#[allow(dead_code)]
pub(crate) fn issue_explicit_approval_grant(
    scope_id: impl Into<String>,
    action_summary: impl Into<String>,
) -> PluginResult<ExplicitApprovalGrant> {
    global_registry().issue_explicit_approval_grant(scope_id, action_summary)
}

fn panic_payload_message(payload: Box<dyn std::any::Any + Send>) -> String {
    if let Some(msg) = payload.downcast_ref::<&str>() {
        (*msg).to_string()
    } else if let Some(msg) = payload.downcast_ref::<String>() {
        msg.clone()
    } else {
        "unexpected non-string panic".to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use eod_plugin_sdk::v1::{
        AdjustmentLedgerHostV1, CanonicalAdjustment, IdentityEdge, MenuContributionV1,
        MenuParentV1, PreImportHook, HOST_API_VERSION_V1,
    };
    use serde_json::json;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;

    struct TestPlugin {
        manifest: PluginManifestV1,
        busy: Arc<AtomicBool>,
        pending_recovery: Arc<AtomicBool>,
        shutdown_called: Arc<AtomicBool>,
        pre_import_decision: Option<PreImportDecision>,
    }

    struct StaticPreImportHook {
        decision: PreImportDecision,
    }

    impl PreImportHook for StaticPreImportHook {
        fn evaluate_import(&self, _ctx: &PreImportContext) -> PluginResult<PreImportDecision> {
            Ok(self.decision.clone())
        }
    }

    impl EodBackendPlugin for TestPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.manifest
        }

        fn handle_command(
            &self,
            ctx: &HostContext<'_>,
            action: &str,
            payload: Value,
        ) -> PluginResult<Value> {
            match action {
                "echo" => Ok(payload),
                "panic_now" => panic!("synthetic plugin panic"),
                "commit_with_grant" => {
                    let grant = ctx.approval_grant().ok_or_else(|| {
                        PluginError::approval_required("Core explicit approval grant missing.")
                    })?;
                    let ledger = ctx
                        .adjustment_ledger()
                        .ok_or_else(|| PluginError::internal("Adjustment ledger unavailable."))?;
                    let ids = ledger.commit_approved_adjustments(
                        grant,
                        vec![CanonicalAdjustment {
                            symbol: "TEST".to_string(),
                            exchange: "NSE".to_string(),
                            effective_date: "2026-12-10".to_string(),
                            action_type: "SPLIT".to_string(),
                            factor: 0.5,
                            adjust_volume: true,
                            cash_amount: None,
                            ratio_num: Some(2.0),
                            ratio_den: Some(1.0),
                            old_face_value: None,
                            new_face_value: None,
                            source: "test".to_string(),
                            source_ref: None,
                            note: None,
                        }],
                    )?;
                    Ok(json!({ "committedIds": ids, "scopeId": grant.scope_id() }))
                }
                _ => Err(PluginError::unsupported_action(self.manifest.id, action)),
            }
        }

        fn has_active_background_work(&self) -> bool {
            self.busy.load(Ordering::SeqCst)
        }

        fn has_pending_recovery(&self, _db_dir: &Path) -> PluginResult<bool> {
            Ok(self.pending_recovery.load(Ordering::SeqCst))
        }

        fn on_shutdown(&self) {
            self.shutdown_called.store(true, Ordering::SeqCst);
        }

        fn pre_import_hook(&self) -> Option<&dyn PreImportHook> {
            // Tests using pre-import hooks construct a dedicated plugin wrapper below.
            let _ = &self.pre_import_decision;
            None
        }
    }

    struct PreImportPlugin {
        manifest: PluginManifestV1,
        hook: StaticPreImportHook,
    }

    impl EodBackendPlugin for PreImportPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.manifest
        }

        fn handle_command(
            &self,
            _ctx: &HostContext<'_>,
            action: &str,
            _payload: Value,
        ) -> PluginResult<Value> {
            Err(PluginError::unsupported_action(self.manifest.id, action))
        }

        fn pre_import_hook(&self) -> Option<&dyn PreImportHook> {
            Some(&self.hook)
        }
    }

    struct RecordingLedger;

    impl AdjustmentLedgerHostV1 for RecordingLedger {
        fn commit_approved_adjustments(
            &self,
            grant: &ExplicitApprovalGrant,
            records: Vec<CanonicalAdjustment>,
        ) -> PluginResult<Vec<i64>> {
            assert!(!grant.scope_id().is_empty());
            Ok((1..=records.len() as i64).collect())
        }

        fn revoke_adjustment(
            &self,
            _grant: &ExplicitApprovalGrant,
            _id: i64,
            _reason: &str,
        ) -> PluginResult<()> {
            Ok(())
        }

        fn upsert_identity_edges(
            &self,
            _grant: &ExplicitApprovalGrant,
            _edges: Vec<IdentityEdge>,
        ) -> PluginResult<()> {
            Ok(())
        }
    }

    struct RecordingDbTx {
        statements: Mutex<Vec<String>>,
        version: u32,
    }

    impl PluginDbTx for RecordingDbTx {
        fn execute_batch(&self, sql: &str) -> PluginResult<()> {
            self.statements.lock().unwrap().push(sql.to_string());
            Ok(())
        }

        fn current_user_version(&self) -> PluginResult<u32> {
            Ok(self.version)
        }
    }

    struct MigrationPlugin {
        manifest: PluginManifestV1,
        sql: &'static str,
        should_panic: bool,
    }

    impl EodBackendPlugin for MigrationPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.manifest
        }

        fn migrate_database(&self, tx: &dyn PluginDbTx) -> PluginResult<()> {
            if self.should_panic {
                panic!("synthetic migration panic");
            }
            assert_eq!(tx.current_user_version()?, 1);
            tx.execute_batch(self.sql)
        }

        fn handle_command(
            &self,
            _ctx: &HostContext<'_>,
            action: &str,
            _payload: Value,
        ) -> PluginResult<Value> {
            Err(PluginError::unsupported_action(self.manifest.id, action))
        }
    }

    fn make_manifest(id: &'static str, host_api: &'static str) -> PluginManifestV1 {
        PluginManifestV1 {
            id,
            name: "Test Backend Plugin",
            version: "1.0.0",
            host_api,
            menus: vec![MenuContributionV1::new(
                MenuParentV1::Tools,
                format!("menu_{id}"),
                "Run Test Tool",
                format!("menu:{id}"),
            )],
            managed_db_dirs: vec!["plugin_recovery_dir"],
            protected_settings: vec!["plugin.test.endpoint"],
            mutating_actions: vec!["write_bars"],
        }
    }

    fn make_plugin(id: &'static str) -> Arc<TestPlugin> {
        Arc::new(TestPlugin {
            manifest: make_manifest(id, HOST_API_VERSION_V1),
            busy: Arc::new(AtomicBool::new(false)),
            pending_recovery: Arc::new(AtomicBool::new(false)),
            shutdown_called: Arc::new(AtomicBool::new(false)),
            pre_import_decision: None,
        })
    }

    #[test]
    fn p1a1_registry_validates_manifest_and_rejects_duplicates_or_incompatible_api() {
        let registry = BackendPluginRegistry::new();
        let bad_api = Arc::new(TestPlugin {
            manifest: make_manifest("bad-api", "9.9"),
            busy: Arc::new(AtomicBool::new(false)),
            pending_recovery: Arc::new(AtomicBool::new(false)),
            shutdown_called: Arc::new(AtomicBool::new(false)),
            pre_import_decision: None,
        });
        assert!(registry.register_plugin(bad_api).is_err());

        let plugin = make_plugin("alpha");
        registry.register_plugin(plugin.clone()).unwrap();
        assert!(registry.register_plugin(plugin).is_err());

        assert_eq!(registry.manifests().len(), 1);
        assert_eq!(registry.managed_db_dirs(), vec!["plugin_recovery_dir"]);
        assert_eq!(registry.mutating_actions(), vec![("alpha", "write_bars")]);
    }

    #[test]
    fn p1a1_dispatch_command_catches_panic_and_marks_plugin_degraded() {
        let registry = BackendPluginRegistry::new();
        let plugin = make_plugin("faulty");
        registry.register_plugin(plugin).unwrap();

        let ctx = HostContext::new();
        let ok = registry
            .dispatch_command("faulty", &ctx, "echo", json!({"v": 42}))
            .unwrap();
        assert_eq!(ok, json!({"v": 42}));
        assert!(!registry.is_degraded("faulty"));

        let err = registry
            .dispatch_command("faulty", &ctx, "panic_now", Value::Null)
            .unwrap_err();
        assert_eq!(err.code, "PLUGIN_DEGRADED");
        assert!(err.message.contains("synthetic plugin panic"));
        assert!(registry.is_degraded("faulty"));

        let blocked = registry
            .dispatch_command("faulty", &ctx, "echo", Value::Null)
            .unwrap_err();
        assert_eq!(blocked.code, "PLUGIN_DEGRADED");
    }

    #[test]
    fn p1a1_background_work_detects_plugin_and_probe_activity() {
        let registry = BackendPluginRegistry::new();
        let plugin = make_plugin("bg-worker");
        let plugin_busy = Arc::clone(&plugin.busy);
        let shutdown_called = Arc::clone(&plugin.shutdown_called);
        registry.register_plugin(plugin).unwrap();

        let probe_busy = Arc::new(AtomicBool::new(false));
        let probe_flag = Arc::clone(&probe_busy);
        registry
            .register_background_work_probe(
                "checkpoint-probe",
                Arc::new(move || probe_flag.load(Ordering::SeqCst)),
            )
            .unwrap();

        assert!(!registry.has_active_background_work());
        plugin_busy.store(true, Ordering::SeqCst);
        assert!(registry.has_active_background_work());
        plugin_busy.store(false, Ordering::SeqCst);
        assert!(!registry.has_active_background_work());

        probe_busy.store(true, Ordering::SeqCst);
        assert!(registry.has_active_background_work());
        probe_busy.store(false, Ordering::SeqCst);
        assert!(!registry.has_active_background_work());

        registry.shutdown_all();
        assert!(shutdown_called.load(Ordering::SeqCst));
    }

    #[test]
    fn p1a1_pending_recovery_blocks_when_plugin_or_verifier_reports_pending() {
        let registry = BackendPluginRegistry::new();
        let plugin = make_plugin("journal-plugin");
        let plugin_pending = Arc::clone(&plugin.pending_recovery);
        registry.register_plugin(plugin).unwrap();

        let verifier_pending = Arc::new(AtomicBool::new(false));
        let verifier_flag = Arc::clone(&verifier_pending);
        registry
            .register_pending_recovery_verifier(
                "extra-verifier",
                Arc::new(move |_dir| Ok(verifier_flag.load(Ordering::SeqCst))),
            )
            .unwrap();

        let db_dir = Path::new(".");
        assert!(!registry.has_pending_recovery(db_dir).unwrap());

        plugin_pending.store(true, Ordering::SeqCst);
        assert!(registry.has_pending_recovery(db_dir).unwrap());
        plugin_pending.store(false, Ordering::SeqCst);

        verifier_pending.store(true, Ordering::SeqCst);
        assert!(registry.has_pending_recovery(db_dir).unwrap());
    }

    #[test]
    fn p1a1_host_issues_opaque_explicit_approval_grant_for_ledger_commit() {
        let registry = BackendPluginRegistry::new();
        let plugin = make_plugin("ca-plugin");
        registry.register_plugin(plugin).unwrap();

        let ledger = RecordingLedger;
        let ctx_without_grant = HostContext::new().with_adjustment_ledger(&ledger);
        let denied = registry
            .dispatch_command(
                "ca-plugin",
                &ctx_without_grant,
                "commit_with_grant",
                Value::Null,
            )
            .unwrap_err();
        assert_eq!(denied.code, "EXPLICIT_APPROVAL_REQUIRED");

        let grant = registry
            .issue_explicit_approval_grant("ca-batch-001", "approve 1 split")
            .unwrap();
        let ctx_with_grant = HostContext::new()
            .with_adjustment_ledger(&ledger)
            .with_approval_grant(&grant);
        let committed = registry
            .dispatch_command(
                "ca-plugin",
                &ctx_with_grant,
                "commit_with_grant",
                Value::Null,
            )
            .unwrap();
        assert_eq!(
            committed,
            json!({ "committedIds": [1], "scopeId": "ca-batch-001" })
        );
    }

    #[test]
    fn p1a1_pre_import_hooks_prioritize_reject_over_review_and_allow() {
        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(PreImportPlugin {
                manifest: make_manifest("p-allow", HOST_API_VERSION_V1),
                hook: StaticPreImportHook {
                    decision: PreImportDecision::Allow,
                },
            }))
            .unwrap();
        let ctx = PreImportContext {
            exchange: "NSE".to_string(),
            source_file: Some("sample.csv".to_string()),
            headers: vec!["SYMBOL".to_string(), "CLOSE".to_string()],
            sample_symbols: vec!["INFY".to_string()],
        };
        assert_eq!(
            registry.evaluate_pre_import(&ctx).unwrap(),
            PreImportDecision::Allow
        );

        registry
            .register_plugin(Arc::new(PreImportPlugin {
                manifest: make_manifest("p-review", HOST_API_VERSION_V1),
                hook: StaticPreImportHook {
                    decision: PreImportDecision::RequireReview {
                        reason: "Index history review required".to_string(),
                    },
                },
            }))
            .unwrap();
        assert_eq!(
            registry.evaluate_pre_import(&ctx).unwrap(),
            PreImportDecision::RequireReview {
                reason: "Index history review required".to_string(),
            }
        );

        registry
            .register_plugin(Arc::new(PreImportPlugin {
                manifest: make_manifest("p-reject", HOST_API_VERSION_V1),
                hook: StaticPreImportHook {
                    decision: PreImportDecision::Reject {
                        reason: "Series column belongs to Bhavcopy".to_string(),
                    },
                },
            }))
            .unwrap();
        assert_eq!(
            registry.evaluate_pre_import(&ctx).unwrap(),
            PreImportDecision::Reject {
                reason: "Series column belongs to Bhavcopy".to_string(),
            }
        );
    }

    #[test]
    fn p1b_migrate_database_plugins_runs_migrations_and_isolates_panics() {
        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(MigrationPlugin {
                manifest: make_manifest("p-migrate-ok", HOST_API_VERSION_V1),
                sql: "CREATE TABLE p_ok (id INTEGER PRIMARY KEY);",
                should_panic: false,
            }))
            .unwrap();

        let tx = RecordingDbTx {
            statements: Mutex::new(Vec::new()),
            version: 1,
        };
        registry.migrate_database_plugins(&tx).unwrap();
        assert_eq!(
            *tx.statements.lock().unwrap(),
            vec!["CREATE TABLE p_ok (id INTEGER PRIMARY KEY);".to_string()]
        );

        registry
            .register_plugin(Arc::new(MigrationPlugin {
                manifest: make_manifest("p-migrate-panic", HOST_API_VERSION_V1),
                sql: "",
                should_panic: true,
            }))
            .unwrap();
        let err = registry.migrate_database_plugins(&tx).unwrap_err();
        assert!(err.contains("synthetic migration panic"));
        assert!(registry.is_degraded("p-migrate-panic"));
    }
}
