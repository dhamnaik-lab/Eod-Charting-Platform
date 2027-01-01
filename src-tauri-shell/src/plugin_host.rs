//! Core backend plugin registry and runtime hook dispatcher (`host_api_v1`).
//!
//! Coordinates registered `EodBackendPlugin` implementations, standalone runtime
//! background-work probes, pending-recovery verifiers, panic-isolated command
//! dispatch, manifest-driven dynamic menu lookup, runtime capability discovery,
//! and Core-only minting of `ExplicitApprovalGrant` tokens.

pub(crate) mod database_hooks;
pub(crate) mod market_rules;

use chrono::Utc;
use database_hooks::DatabaseHooks;
use eod_plugin_sdk::v1::{
    EodBackendPlugin, ExplicitApprovalGrant, HostApprovalMint, HostContext, MarketRulesV1,
    MenuContributionV1, PluginDbTx, PluginError, PluginManifestV1, PluginResult, PreImportContext,
    PreImportDecision, ValidatedWatchlistUrlV1, HOST_API_VERSION_V1,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::{Arc, OnceLock, RwLock};
use tauri::{AppHandle, Emitter, Runtime};

/// Callback hook that reports whether a database folder has unresolved plugin recovery state.
pub type PendingRecoveryVerifier = Arc<dyn Fn(&Path) -> Result<bool, String> + Send + Sync>;

/// Callback hook that reports whether a background checkpoint or save operation is active.
pub type BackgroundWorkProbe = Arc<dyn Fn() -> bool + Send + Sync>;

/// Snapshot of Core host capabilities and registered backend plugins exposed over IPC.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RuntimeCapabilitiesV1 {
    pub host_api_version: &'static str,
    pub build_profile: &'static str,
    pub data_mode: &'static str,
    pub plugins: Vec<PluginManifestV1>,
    pub degraded_plugins: Vec<String>,
    /// Exchanges to offer for a database without prices, the first choice first.
    pub offered_exchanges: Vec<&'static str>,
}

/// Unified IPC request payload for invoking a registered backend plugin action.
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginCommandInput {
    pub plugin_id: String,
    pub action: String,
    #[serde(default)]
    pub payload: Value,
}

/// Envelope emitted on `plugin:event:<pluginId>` channels.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEventEnvelope {
    pub event_name: String,
    pub payload: Value,
}

struct RegistryState {
    plugins: Vec<Arc<dyn EodBackendPlugin>>,
    plugin_index: HashMap<String, usize>,
    degraded_plugins: HashSet<String>,
    fail_closed_import_exchanges: HashMap<String, Vec<String>>,
    pending_recovery_verifiers: Vec<(String, PendingRecoveryVerifier)>,
    background_work_probes: Vec<(String, BackgroundWorkProbe)>,
    database_hooks: Vec<(&'static str, DatabaseHooks)>,
    market_rules: Vec<MarketRulesV1>,
}

impl RegistryState {
    fn new() -> Self {
        Self {
            plugins: Vec::new(),
            plugin_index: HashMap::new(),
            degraded_plugins: HashSet::new(),
            fail_closed_import_exchanges: HashMap::new(),
            pending_recovery_verifiers: Vec::new(),
            background_work_probes: Vec::new(),
            database_hooks: Vec::new(),
            market_rules: Vec::new(),
        }
    }
}

/// Thread-safe registry for Tier 1 backend plugins and Core runtime hooks.
pub struct BackendPluginRegistry {
    state: RwLock<RegistryState>,
    approval_mint: HostApprovalMint,
    degradation_listener: OnceLock<Box<dyn Fn(&str) + Send + Sync>>,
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
            degradation_listener: OnceLock::new(),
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
        let fail_closed: Vec<String> = plugin
            .fail_closed_import_exchanges()
            .iter()
            .map(|exchange| exchange.trim().to_ascii_uppercase())
            .filter(|exchange| !exchange.is_empty())
            .collect();
        if !fail_closed.is_empty() {
            state
                .fail_closed_import_exchanges
                .insert(manifest.id.to_string(), fail_closed);
        }
        state.market_rules.extend_from_slice(plugin.market_rules());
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

    /// Return sorted IDs of plugins currently marked degraded in this session.
    pub fn degraded_plugin_ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.read_state().degraded_plugins.iter().cloned().collect();
        ids.sort();
        ids
    }

    /// Build a typed runtime capabilities snapshot for frontend discovery.
    pub fn runtime_capabilities(
        &self,
        build_profile: &'static str,
        data_mode: &'static str,
    ) -> RuntimeCapabilitiesV1 {
        let state = self.read_state();
        let plugins = state
            .plugins
            .iter()
            .map(|plugin| plugin.manifest().clone())
            .collect();
        let mut degraded_plugins: Vec<String> = state.degraded_plugins.iter().cloned().collect();
        degraded_plugins.sort();
        RuntimeCapabilitiesV1 {
            host_api_version: HOST_API_VERSION_V1,
            build_profile,
            data_mode,
            plugins,
            degraded_plugins,
            offered_exchanges: state
                .market_rules
                .iter()
                .filter(|rules| rules.offered)
                .map(|rules| rules.exchange)
                .collect(),
        }
    }

    /// Return deduplicated menu contributions across registered backend plugins in
    /// deterministic registration order, excluding any IDs reserved by Core static menus.
    pub fn menu_contributions(&self, reserved_ids: &HashSet<&str>) -> Vec<MenuContributionV1> {
        let state = self.read_state();
        let mut seen: HashSet<String> = reserved_ids.iter().map(|id| (*id).to_string()).collect();
        let mut items = Vec::new();
        for plugin in &state.plugins {
            if state.degraded_plugins.contains(plugin.manifest().id) {
                continue;
            }
            for menu in &plugin.manifest().menus {
                if seen.insert(menu.id.clone()) {
                    items.push(menu.clone());
                }
            }
        }
        items
    }

    /// Resolve the declared `command_event` for a dynamically registered plugin menu ID.
    ///
    /// Returns `None` for unknown IDs or IDs reserved by Core static menus.
    pub fn resolve_plugin_menu_command_event(
        &self,
        menu_id: &str,
        reserved_ids: &HashSet<&str>,
    ) -> Option<String> {
        if reserved_ids.contains(menu_id) {
            return None;
        }
        self.menu_contributions(reserved_ids)
            .into_iter()
            .find(|item| item.id == menu_id)
            .map(|item| item.command_event)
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

    /// Resolve the first loaded provider for an exchange in registration order.
    pub(crate) fn symbol_resolution_plugin(
        &self,
        exchange: &str,
    ) -> Option<Arc<dyn EodBackendPlugin>> {
        let state = self.read_state();
        state
            .plugins
            .iter()
            .find(|plugin| {
                !state.degraded_plugins.contains(plugin.manifest().id)
                    && plugin
                        .symbol_resolver()
                        .is_some_and(|resolver| resolver.supported_exchanges().contains(&exchange))
            })
            .cloned()
    }

    /// Resolve the first loaded calendar provider for an exchange in registration order.
    pub(crate) fn calendar_plugin(&self, exchange: &str) -> Option<Arc<dyn EodBackendPlugin>> {
        let state = self.read_state();
        state
            .plugins
            .iter()
            .find(|plugin| {
                !state.degraded_plugins.contains(plugin.manifest().id)
                    && plugin.calendar_provider().is_some_and(|calendar| {
                        calendar
                            .supported_exchanges()
                            .iter()
                            .any(|candidate| candidate.eq_ignore_ascii_case(exchange))
                    })
            })
            .cloned()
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

    /// Validate an official watchlist URL across non-degraded plugins in registration order.
    ///
    /// Returns the first `Some(Ok(..))`. When a plugin rejects or panics, validation continues
    /// so another registered plugin owning that host can accept it; if none accept, the first
    /// error is returned.
    pub fn validate_watchlist_source_url(
        &self,
        raw_url: &str,
    ) -> PluginResult<ValidatedWatchlistUrlV1> {
        let plugins = {
            let state = self.read_state();
            state
                .plugins
                .iter()
                .filter(|plugin| !state.degraded_plugins.contains(plugin.manifest().id))
                .cloned()
                .collect::<Vec<_>>()
        };

        let mut first_error: Option<PluginError> = None;
        for plugin in plugins {
            let id = plugin.manifest().id;
            match catch_unwind(AssertUnwindSafe(|| {
                plugin.validate_watchlist_source_url(raw_url)
            })) {
                Ok(Some(Ok(validated))) => return Ok(validated),
                Ok(Some(Err(err))) => {
                    if first_error.is_none() {
                        first_error = Some(err);
                    }
                }
                Ok(None) => {}
                Err(payload) => {
                    self.mark_degraded(id);
                    if first_error.is_none() {
                        first_error =
                            Some(PluginError::degraded(id, panic_payload_message(payload)));
                    }
                }
            }
        }

        Err(first_error.unwrap_or_else(|| {
            PluginError::invalid_input(
                "No registered backend plugin supports official watchlist sources.",
            )
        }))
    }

    /// Refuse an official watchlist of `exchange` while the plugin that supplies it is
    /// degraded. An exchange that no plugin supplies needs none.
    pub(crate) fn require_official_watchlist_provider(&self, exchange: &str) -> Result<(), String> {
        let state = self.read_state();
        let mut unavailable = None;
        for plugin in &state.plugins {
            if !plugin.official_watchlist_exchanges().contains(&exchange) {
                continue;
            }
            let manifest = plugin.manifest();
            if !state.degraded_plugins.contains(manifest.id) {
                return Ok(());
            }
            unavailable.get_or_insert(manifest.name);
        }
        match unavailable {
            None => Ok(()),
            Some(name) => Err(format!(
                "{name} provider unavailable. Watchlists were not synced."
            )),
        }
    }

    /// The error code of the first plugin that keeps this setting for its own reviewed
    /// save. A degraded plugin still protects its setting.
    pub(crate) fn setting_write_refusal(&self, key: &str) -> Option<&'static str> {
        self.read_state()
            .plugins
            .iter()
            .find_map(|plugin| plugin.setting_write_refusal(key))
    }

    /// Evaluate all registered `PreImportHook` implementations in registration order.
    ///
    /// `Reject` short-circuits immediately; `RequireReview` wins over `Allow`.
    pub fn evaluate_pre_import(&self, ctx: &PreImportContext) -> PluginResult<PreImportDecision> {
        let target_exchange = ctx.exchange.trim().to_ascii_uppercase();
        let (degraded_fail_closed_plugin, plugins) = {
            let state = self.read_state();
            let degraded_fail_closed = if target_exchange.is_empty() {
                None
            } else {
                state.plugins.iter().find_map(|plugin| {
                    let id = plugin.manifest().id;
                    (state.degraded_plugins.contains(id)
                        && state
                            .fail_closed_import_exchanges
                            .get(id)
                            .is_some_and(|exchanges| exchanges.contains(&target_exchange)))
                    .then_some(id)
                })
            };
            let plugins = state
                .plugins
                .iter()
                .filter(|plugin| !state.degraded_plugins.contains(plugin.manifest().id))
                .cloned()
                .collect::<Vec<_>>();
            (degraded_fail_closed, plugins)
        };

        if let Some(plugin_id) = degraded_fail_closed_plugin {
            return Ok(PreImportDecision::Reject {
                reason: format!(
                    "Admission provider '{plugin_id}' unavailable for exchange '{target_exchange}'. Retry after recovery."
                ),
            });
        }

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

    #[cfg(feature = "plugin-india-ca")]
    pub(crate) fn issued_approval_grant(&self, grant: &ExplicitApprovalGrant) -> bool {
        self.approval_mint.issued(grant)
    }

    pub fn on_degradation(&self, listener: impl Fn(&str) + Send + Sync + 'static) {
        let _ = self.degradation_listener.set(Box::new(listener));
    }

    fn mark_degraded(&self, plugin_id: &str) {
        let changed = self
            .write_state()
            .degraded_plugins
            .insert(plugin_id.to_string());
        // Notify after releasing the lock. Dispatch already rejects degraded IDs.
        if changed {
            if let Some(listener) = self.degradation_listener.get() {
                listener(plugin_id);
            }
        }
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

/// The process-wide registry with the built-in plugins in it, also before the app's start
/// has registered them, as in a test or a maintenance tool.
pub(crate) fn installed_plugins() -> &'static BackendPluginRegistry {
    crate::india_plugins::register_builtin_plugins();
    global_registry()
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

/// Format the generic Tauri event channel name for a backend plugin.
pub fn plugin_event_channel(plugin_id: &str) -> String {
    format!("plugin:event:{plugin_id}")
}

/// Emit a structured plugin event on `plugin:event:<pluginId>`.
pub fn emit_plugin_event<R: Runtime>(
    app: &AppHandle<R>,
    plugin_id: &str,
    event_name: &str,
    payload: Value,
) -> Result<(), String> {
    app.emit(
        &plugin_event_channel(plugin_id),
        PluginEventEnvelope {
            event_name: event_name.to_string(),
            payload,
        },
    )
    .map_err(|error| error.to_string())
}

/// Resolve the declared `command_event` for a dynamically registered plugin menu ID.
pub fn resolve_plugin_menu_command_event(
    menu_id: &str,
    reserved_ids: &HashSet<&str>,
) -> Option<String> {
    global_registry().resolve_plugin_menu_command_event(menu_id, reserved_ids)
}

/// Dispatch a `PluginCommandInput` against a registry with optional active database folder context.
pub fn dispatch_plugin_command_with_registry(
    registry: &BackendPluginRegistry,
    active_database_folder: Option<&Path>,
    input: PluginCommandInput,
) -> Result<Value, String> {
    let mut ctx = HostContext::new();
    if let Some(folder) = active_database_folder {
        ctx = ctx.with_database_folder(folder);
    }
    dispatch_plugin_command_with_context(registry, &ctx, input)
}

pub(crate) fn dispatch_plugin_command_with_context(
    registry: &BackendPluginRegistry,
    ctx: &HostContext<'_>,
    input: PluginCommandInput,
) -> Result<Value, String> {
    let plugin_id = input.plugin_id.trim();
    if plugin_id.is_empty() {
        return Err(PluginError::invalid_input("pluginId is required.").to_string());
    }
    let action = input.action.trim();
    if action.is_empty() {
        return Err(PluginError::invalid_input("action is required.").to_string());
    }
    registry
        .dispatch_command(plugin_id, ctx, action, input.payload)
        .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_runtime_capabilities(app: AppHandle) -> Result<RuntimeCapabilitiesV1, String> {
    let (build_profile, data_mode) = crate::runtime::resolve_runtime_context(&app)
        .map(|context| (context.build_profile, context.data_mode))
        .unwrap_or_else(|_| {
            (
                if cfg!(debug_assertions) {
                    "debug"
                } else {
                    "release"
                },
                "system",
            )
        });
    Ok(global_registry().runtime_capabilities(build_profile, data_mode))
}

#[tauri::command]
pub async fn plugin_command(app: AppHandle, input: PluginCommandInput) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::india_plugins::register_builtin_plugins();
        let active_database_folder = crate::database::resolve_active_database_folder(&app)?;
        if let Some(folder) = active_database_folder.as_deref() {
            let plugin_id = input.plugin_id.trim().to_owned();
            let host = crate::database::data_feed_host::CoreDataFeedHost::new(
                Some(&app),
                folder,
                &plugin_id,
            );
            let ctx = HostContext::new()
                .with_database_folder(folder)
                .with_data_feed(&host);
            dispatch_plugin_command_with_context(global_registry(), &ctx, input)
        } else {
            dispatch_plugin_command_with_registry(global_registry(), None, input)
        }
    })
    .await
    .map_err(|error| error.to_string())?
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
        AdjustmentLedgerHostV1, CanonicalAdjustment, IdentityEdge, MenuParentV1, PreImportHook,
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
                "echo_context" => Ok(json!({
                    "databaseFolder": ctx
                        .database_folder()
                        .map(|path| path.to_string_lossy().to_string()),
                    "payload": payload,
                })),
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

    #[cfg(feature = "plugin-india-bhavcopy")]
    #[test]
    fn p4b5_degraded_admission_cannot_be_skipped() {
        let registry = BackendPluginRegistry::new();
        crate::india_plugins::register_builtin_plugins_into(&registry).unwrap();
        let (sender, receiver) = std::sync::mpsc::channel();
        registry.on_degradation(move |id| sender.send(id.to_owned()).unwrap());
        registry.mark_degraded("india-bhavcopy");
        assert_eq!(receiver.try_recv().unwrap(), "india-bhavcopy");
        let mut ctx = PreImportContext {
            exchange: "NSE".into(),
            headers: vec!["SYMBOL".into(), "SctySrs".into()],
            sample_symbols: vec!["ABC".into()],
            source_file: None,
            ..Default::default()
        };
        assert!(matches!(
            registry.evaluate_pre_import(&ctx).unwrap(),
            PreImportDecision::Reject { .. }
        ));
        ctx.exchange = "NSE_INDEX".into();
        ctx.sample_symbols = vec!["NIFTY".into()];
        assert!(matches!(
            registry.evaluate_pre_import(&ctx).unwrap(),
            PreImportDecision::Reject { .. }
        ));
        ctx.exchange = "NASDAQ".into();
        assert_eq!(
            registry.evaluate_pre_import(&ctx).unwrap(),
            PreImportDecision::Allow
        );
        assert!(registry
            .menu_contributions(&HashSet::new())
            .iter()
            .all(|item| !item.id.contains("bhavcopy")));
    }

    #[test]
    fn wave4b2_generic_fail_closed_degraded_admission_blocks_declared_exchanges_only() {
        struct FailClosedTestPlugin {
            manifest: PluginManifestV1,
            hook: StaticPreImportHook,
        }

        impl EodBackendPlugin for FailClosedTestPlugin {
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

            fn fail_closed_import_exchanges(&self) -> &[&str] {
                &["NASDAQ", "NYSE"]
            }
        }

        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(FailClosedTestPlugin {
                manifest: make_manifest("us-equities-guard", HOST_API_VERSION_V1),
                hook: StaticPreImportHook {
                    decision: PreImportDecision::RequireReview {
                        reason: "US equities review".to_string(),
                    },
                },
            }))
            .unwrap();

        let nasdaq_ctx = PreImportContext {
            exchange: "NASDAQ".to_string(),
            ..Default::default()
        };
        assert_eq!(
            registry.evaluate_pre_import(&nasdaq_ctx).unwrap(),
            PreImportDecision::RequireReview {
                reason: "US equities review".to_string(),
            }
        );

        registry.mark_degraded("us-equities-guard");

        let rejected_nasdaq = registry.evaluate_pre_import(&nasdaq_ctx).unwrap();
        match rejected_nasdaq {
            PreImportDecision::Reject { reason } => {
                assert!(reason.contains("us-equities-guard"), "{reason}");
                assert!(reason.contains("NASDAQ"), "{reason}");
                assert!(reason.contains("Retry after recovery"), "{reason}");
            }
            other => panic!("expected Reject for NASDAQ, got {other:?}"),
        }

        let nyse_ctx = PreImportContext {
            exchange: " nyse ".to_string(),
            ..Default::default()
        };
        assert!(matches!(
            registry.evaluate_pre_import(&nyse_ctx).unwrap(),
            PreImportDecision::Reject { .. }
        ));

        for non_protected in ["CRYPTO", "LSE"] {
            let ctx = PreImportContext {
                exchange: non_protected.to_string(),
                ..Default::default()
            };
            assert_eq!(
                registry.evaluate_pre_import(&ctx).unwrap(),
                PreImportDecision::Allow
            );
        }
    }

    #[test]
    fn wave4b2_validate_watchlist_source_url_delegates_falls_through_and_isolates_panics() {
        enum WatchlistMode {
            AllowHost {
                host_prefix: &'static str,
                referer: &'static str,
            },
            Reject(&'static str),
            Panic,
            Ignore,
        }

        struct WatchlistPlugin {
            manifest: PluginManifestV1,
            mode: WatchlistMode,
        }

        impl EodBackendPlugin for WatchlistPlugin {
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

            fn validate_watchlist_source_url(
                &self,
                raw_url: &str,
            ) -> Option<PluginResult<ValidatedWatchlistUrlV1>> {
                match self.mode {
                    WatchlistMode::AllowHost {
                        host_prefix,
                        referer,
                    } => {
                        if raw_url.starts_with(host_prefix) {
                            Some(Ok(ValidatedWatchlistUrlV1 {
                                url: raw_url.to_string(),
                                referer: referer.to_string(),
                            }))
                        } else {
                            Some(Err(PluginError::invalid_input(format!(
                                "Unsupported official watchlist source host: {raw_url}"
                            ))))
                        }
                    }
                    WatchlistMode::Reject(msg) => Some(Err(PluginError::invalid_input(msg))),
                    WatchlistMode::Panic => panic!("synthetic watchlist validator panic"),
                    WatchlistMode::Ignore => None,
                }
            }
        }

        let empty = BackendPluginRegistry::new();
        let empty_err = empty
            .validate_watchlist_source_url("https://data.nasdaq.com/list.csv")
            .unwrap_err();
        assert!(empty_err
            .message
            .contains("No registered backend plugin supports official watchlist sources"));

        let registry = BackendPluginRegistry::new();
        registry
            .register_plugin(Arc::new(WatchlistPlugin {
                manifest: make_manifest("wl-ignore", HOST_API_VERSION_V1),
                mode: WatchlistMode::Ignore,
            }))
            .unwrap();
        registry
            .register_plugin(Arc::new(WatchlistPlugin {
                manifest: make_manifest("wl-panic", HOST_API_VERSION_V1),
                mode: WatchlistMode::Panic,
            }))
            .unwrap();
        registry
            .register_plugin(Arc::new(WatchlistPlugin {
                manifest: make_manifest("wl-reject", HOST_API_VERSION_V1),
                mode: WatchlistMode::Reject("Unsupported official watchlist source host: first"),
            }))
            .unwrap();
        registry
            .register_plugin(Arc::new(WatchlistPlugin {
                manifest: make_manifest("wl-nasdaq", HOST_API_VERSION_V1),
                mode: WatchlistMode::AllowHost {
                    host_prefix: "https://data.nasdaq.com/",
                    referer: "https://www.nasdaq.com/",
                },
            }))
            .unwrap();

        let ok = registry
            .validate_watchlist_source_url("https://data.nasdaq.com/nasdaq100.csv")
            .unwrap();
        assert_eq!(ok.url, "https://data.nasdaq.com/nasdaq100.csv");
        assert_eq!(ok.referer, "https://www.nasdaq.com/");
        assert!(registry.is_degraded("wl-panic"));

        let degraded_err = registry
            .validate_watchlist_source_url("https://evil.example.com/list.csv")
            .unwrap_err();
        assert_eq!(
            degraded_err.message,
            "Unsupported official watchlist source host: first"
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
            ..Default::default()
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

    #[test]
    fn p1c_runtime_capabilities_serializes_manifests_and_sorted_degraded_plugins() {
        let registry = BackendPluginRegistry::new();
        registry.register_plugin(make_plugin("zeta-feed")).unwrap();
        registry.register_plugin(make_plugin("alpha-feed")).unwrap();

        let ctx = HostContext::new();
        assert!(registry
            .dispatch_command("zeta-feed", &ctx, "panic_now", Value::Null)
            .is_err());
        assert!(registry
            .dispatch_command("alpha-feed", &ctx, "panic_now", Value::Null)
            .is_err());

        let caps = registry.runtime_capabilities("release", "portable");
        let encoded = serde_json::to_value(&caps).unwrap();
        assert_eq!(encoded["hostApiVersion"], HOST_API_VERSION_V1);
        assert_eq!(encoded["buildProfile"], "release");
        assert_eq!(encoded["dataMode"], "portable");
        assert_eq!(
            encoded["degradedPlugins"],
            json!(["alpha-feed", "zeta-feed"])
        );
        assert_eq!(
            registry.degraded_plugin_ids(),
            vec!["alpha-feed", "zeta-feed"]
        );

        assert_eq!(encoded["offeredExchanges"], json!([]));

        let plugins = encoded["plugins"].as_array().unwrap();
        assert_eq!(plugins.len(), 2);
        assert_eq!(plugins[0]["id"], "zeta-feed");
        assert_eq!(plugins[0]["name"], "Test Backend Plugin");
        assert_eq!(plugins[0]["version"], "1.0.0");
        assert_eq!(plugins[0]["hostApi"], HOST_API_VERSION_V1);
        assert_eq!(plugins[0]["managedDbDirs"], json!(["plugin_recovery_dir"]));
        assert_eq!(
            plugins[0]["protectedSettings"],
            json!(["plugin.test.endpoint"])
        );
        assert_eq!(plugins[0]["mutatingActions"], json!(["write_bars"]));
        assert_eq!(plugins[0]["menus"][0]["parent"], "tools");
        assert_eq!(plugins[0]["menus"][0]["id"], "menu_zeta-feed");
        assert_eq!(plugins[0]["menus"][0]["commandEvent"], "menu:zeta-feed");
    }

    #[test]
    fn p1c_dispatch_plugin_command_handles_success_unknown_degraded_and_db_folder() {
        let registry = BackendPluginRegistry::new();
        registry.register_plugin(make_plugin("healthy")).unwrap();
        registry.register_plugin(make_plugin("unstable")).unwrap();

        let db_folder = Path::new("sample-db-folder");
        let with_db = dispatch_plugin_command_with_registry(
            &registry,
            Some(db_folder),
            PluginCommandInput {
                plugin_id: "healthy".to_string(),
                action: "echo_context".to_string(),
                payload: json!({ "symbol": "INFY" }),
            },
        )
        .unwrap();
        assert_eq!(
            with_db,
            json!({
                "databaseFolder": "sample-db-folder",
                "payload": { "symbol": "INFY" },
            })
        );

        let without_db = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "healthy".to_string(),
                action: "echo_context".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap();
        assert_eq!(
            without_db,
            json!({
                "databaseFolder": null,
                "payload": null,
            })
        );

        let unknown = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "missing-plugin".to_string(),
                action: "echo".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(unknown.starts_with("PLUGIN_NOT_FOUND:"));

        let empty_id = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "   ".to_string(),
                action: "echo".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(empty_id.starts_with("PLUGIN_INVALID_INPUT:"));

        let panicked = dispatch_plugin_command_with_registry(
            &registry,
            Some(db_folder),
            PluginCommandInput {
                plugin_id: "unstable".to_string(),
                action: "panic_now".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(panicked.starts_with("PLUGIN_DEGRADED:"));
        assert!(registry.is_degraded("unstable"));

        let degraded_retry = dispatch_plugin_command_with_registry(
            &registry,
            Some(db_folder),
            PluginCommandInput {
                plugin_id: "unstable".to_string(),
                action: "echo".to_string(),
                payload: Value::Null,
            },
        )
        .unwrap_err();
        assert!(degraded_retry.starts_with("PLUGIN_DEGRADED:"));

        // Unrelated plugins stay operational after another plugin panics.
        let still_ok = dispatch_plugin_command_with_registry(
            &registry,
            None,
            PluginCommandInput {
                plugin_id: "healthy".to_string(),
                action: "echo".to_string(),
                payload: json!({ "ok": true }),
            },
        )
        .unwrap();
        assert_eq!(still_ok, json!({ "ok": true }));
    }

    #[test]
    fn p1c_menu_contributions_and_resolve_plugin_menu_command_event_handle_duplicates_and_reserved()
    {
        let registry = BackendPluginRegistry::new();
        let first = Arc::new(TestPlugin {
            manifest: PluginManifestV1 {
                id: "first-plugin",
                name: "First Plugin",
                version: "1.0.0",
                host_api: HOST_API_VERSION_V1,
                menus: vec![
                    MenuContributionV1::new(
                        MenuParentV1::File,
                        "plugin_first_file",
                        "First File Action",
                        "plugin:first:file",
                    ),
                    MenuContributionV1::new(
                        MenuParentV1::Tools,
                        "shared_tool_id",
                        "First Tool Action",
                        "plugin:first:tool",
                    ),
                    MenuContributionV1::new(
                        MenuParentV1::File,
                        "import_csv",
                        "Reserved Collision",
                        "plugin:first:hijack",
                    ),
                ],
                managed_db_dirs: Vec::new(),
                protected_settings: Vec::new(),
                mutating_actions: Vec::new(),
            },
            busy: Arc::new(AtomicBool::new(false)),
            pending_recovery: Arc::new(AtomicBool::new(false)),
            shutdown_called: Arc::new(AtomicBool::new(false)),
            pre_import_decision: None,
        });
        let second = Arc::new(TestPlugin {
            manifest: PluginManifestV1 {
                id: "second-plugin",
                name: "Second Plugin",
                version: "1.0.0",
                host_api: HOST_API_VERSION_V1,
                menus: vec![
                    MenuContributionV1::new(
                        MenuParentV1::Tools,
                        "shared_tool_id",
                        "Duplicate Tool Action",
                        "plugin:second:duplicate",
                    ),
                    MenuContributionV1::new(
                        MenuParentV1::Settings,
                        "plugin_second_settings",
                        "Second Settings",
                        "plugin:second:settings",
                    ),
                ],
                managed_db_dirs: Vec::new(),
                protected_settings: Vec::new(),
                mutating_actions: Vec::new(),
            },
            busy: Arc::new(AtomicBool::new(false)),
            pending_recovery: Arc::new(AtomicBool::new(false)),
            shutdown_called: Arc::new(AtomicBool::new(false)),
            pre_import_decision: None,
        });
        registry.register_plugin(first).unwrap();
        registry.register_plugin(second).unwrap();

        let reserved = HashSet::from(["import_csv"]);
        let contributions = registry.menu_contributions(&reserved);
        let ids: Vec<&str> = contributions.iter().map(|item| item.id.as_str()).collect();
        assert_eq!(
            ids,
            vec![
                "plugin_first_file",
                "shared_tool_id",
                "plugin_second_settings"
            ]
        );

        assert_eq!(
            registry.resolve_plugin_menu_command_event("plugin_first_file", &reserved),
            Some("plugin:first:file".to_string())
        );
        assert_eq!(
            registry.resolve_plugin_menu_command_event("shared_tool_id", &reserved),
            Some("plugin:first:tool".to_string())
        );
        assert_eq!(
            registry.resolve_plugin_menu_command_event("plugin_second_settings", &reserved),
            Some("plugin:second:settings".to_string())
        );
        assert_eq!(
            registry.resolve_plugin_menu_command_event("import_csv", &reserved),
            None
        );
        assert_eq!(
            registry.resolve_plugin_menu_command_event("unknown_menu", &reserved),
            None
        );
    }

    #[test]
    fn p1c_plugin_event_channel_and_envelope_serialization() {
        assert_eq!(
            plugin_event_channel("nse-bhavcopy"),
            "plugin:event:nse-bhavcopy"
        );
        let envelope = PluginEventEnvelope {
            event_name: "downloadProgress".to_string(),
            payload: json!({ "percent": 50 }),
        };
        let encoded = serde_json::to_value(&envelope).unwrap();
        assert_eq!(
            encoded,
            json!({
                "eventName": "downloadProgress",
                "payload": { "percent": 50 },
            })
        );
    }
}
