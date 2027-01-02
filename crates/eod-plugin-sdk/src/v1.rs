//! Version 1 (`host_api_v1`) backend host-plugin contract.
//!
//! This crate intentionally depends only on `serde` and `serde_json` so core
//! and plugin crates share a lightweight, stable contract without pulling
//! Tauri, SQLite, or HTTP runtime dependencies into the SDK boundary.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fmt;
use std::path::Path;
use std::sync::Arc;

/// Current host-plugin ABI/contract version string.
pub const HOST_API_VERSION_V1: &str = "1.0";

/// Structured error returned across the host-plugin boundary.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginError {
    pub code: String,
    pub message: String,
    #[serde(default)]
    pub retryable: bool,
}

impl PluginError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            retryable: false,
        }
    }

    pub fn retryable(mut self, retryable: bool) -> Self {
        self.retryable = retryable;
        self
    }

    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new("PLUGIN_INVALID_INPUT", message)
    }

    pub fn unsupported_action(plugin_id: &str, action: &str) -> Self {
        Self::new(
            "PLUGIN_UNSUPPORTED_ACTION",
            format!("Plugin '{plugin_id}' does not support action '{action}'."),
        )
    }

    pub fn not_found(plugin_id: &str) -> Self {
        Self::new(
            "PLUGIN_NOT_FOUND",
            format!("Backend plugin '{plugin_id}' is not registered."),
        )
    }

    pub fn degraded(plugin_id: &str, reason: impl Into<String>) -> Self {
        let reason = reason.into();
        Self::new(
            "PLUGIN_DEGRADED",
            format!("Backend plugin '{plugin_id}' is degraded: {reason}"),
        )
    }

    pub fn approval_required(message: impl Into<String>) -> Self {
        Self::new("EXPLICIT_APPROVAL_REQUIRED", message)
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new("PLUGIN_INTERNAL_ERROR", message)
    }
}

impl fmt::Display for PluginError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for PluginError {}

impl From<PluginError> for String {
    fn from(error: PluginError) -> Self {
        error.to_string()
    }
}

/// Standard result alias for `host_api_v1` operations.
pub type PluginResult<T> = Result<T, PluginError>;

/// Top-level native desktop menu slot that a backend plugin may extend.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MenuParentV1 {
    File,
    Database,
    Watchlist,
    Chart,
    View,
    Settings,
    Tools,
}

/// Declarative menu item contributed by a backend plugin manifest.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MenuContributionV1 {
    pub parent: MenuParentV1,
    pub id: String,
    pub label: String,
    pub command_event: String,
}

impl MenuContributionV1 {
    pub fn new(
        parent: MenuParentV1,
        id: impl Into<String>,
        label: impl Into<String>,
        command_event: impl Into<String>,
    ) -> Self {
        Self {
            parent,
            id: id.into(),
            label: label.into(),
            command_event: command_event.into(),
        }
    }
}

/// Static plugin metadata and host capability declarations.
#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifestV1 {
    pub id: &'static str,
    pub name: &'static str,
    pub version: &'static str,
    pub host_api: &'static str,
    pub menus: Vec<MenuContributionV1>,
    pub managed_db_dirs: Vec<&'static str>,
    pub protected_settings: Vec<&'static str>,
    pub mutating_actions: Vec<&'static str>,
}

impl PluginManifestV1 {
    /// Validate manifest invariants before enrolling a plugin in the host registry.
    pub fn validate(&self) -> PluginResult<()> {
        if self.id.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Plugin manifest id cannot be empty.",
            ));
        }
        if self.name.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Plugin manifest name cannot be empty.",
            ));
        }
        if self.version.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Plugin manifest version cannot be empty.",
            ));
        }
        if self.host_api != HOST_API_VERSION_V1 {
            return Err(PluginError::invalid_input(format!(
                "Plugin '{}' targets unsupported host_api '{}' (expected '{}').",
                self.id, self.host_api, HOST_API_VERSION_V1
            )));
        }
        for dir in &self.managed_db_dirs {
            if dir.trim().is_empty()
                || dir.contains('/')
                || dir.contains('\\')
                || *dir == "."
                || *dir == ".."
            {
                return Err(PluginError::invalid_input(format!(
                    "Plugin '{}' declared invalid managed_db_dirs entry '{}'.",
                    self.id, dir
                )));
            }
        }
        for key in &self.protected_settings {
            if key.trim().is_empty() {
                return Err(PluginError::invalid_input(format!(
                    "Plugin '{}' declared an empty protected_settings entry.",
                    self.id
                )));
            }
        }
        for action in &self.mutating_actions {
            if action.trim().is_empty() {
                return Err(PluginError::invalid_input(format!(
                    "Plugin '{}' declared an empty mutating_actions entry.",
                    self.id
                )));
            }
        }
        let mut seen_menu_ids = HashSet::new();
        for menu in &self.menus {
            if menu.id.trim().is_empty()
                || menu.label.trim().is_empty()
                || menu.command_event.trim().is_empty()
            {
                return Err(PluginError::invalid_input(format!(
                    "Plugin '{}' declared a menu contribution with empty fields.",
                    self.id
                )));
            }
            if !seen_menu_ids.insert(menu.id.as_str()) {
                return Err(PluginError::invalid_input(format!(
                    "Plugin '{}' declared duplicate menu id '{}'.",
                    self.id, menu.id
                )));
            }
        }
        Ok(())
    }
}

/// Normalized single EOD bar passed from a feed plugin to Core ingestion.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedBar {
    pub exchange: String,
    pub symbol: String,
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prev_close: Option<f64>,
    pub volume: i64,
    #[serde(default)]
    pub open_interest: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub series: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instrument_name: Option<String>,
}

/// Normalized batch of bars submitted through `DataFeedHostV1::ingest_bars`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NormalizedBarBatch {
    pub source_plugin_id: String,
    pub batch_label: String,
    pub bars: Vec<NormalizedBar>,
    #[serde(default)]
    pub replace_existing: bool,
}

/// Durability and canonical binary bar counts returned by Core after ingestion.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IngestReceipt {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub rows_received: usize,
    pub rows_inserted: usize,
    pub rows_replaced: usize,
    pub rows_skipped: usize,
    pub checkpoint_pending: bool,
}

/// Request sent to Core's shared WebView2 / browser collector service.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrowserFetchRequest {
    pub url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub referer: Option<String>,
    pub timeout_ms: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_content_hint: Option<String>,
}

/// Canonical corporate-action adjustment record committed through Core.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalAdjustment {
    pub symbol: String,
    pub exchange: String,
    pub effective_date: String,
    pub action_type: String,
    pub factor: f64,
    pub adjust_volume: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cash_amount: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ratio_num: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ratio_den: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_face_value: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_face_value: Option<f64>,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_ref: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Canonical symbol/name identity transition edge committed through Core.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IdentityEdge {
    pub exchange: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_symbol: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_symbol: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub old_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new_name: Option<String>,
    pub effective_date: String,
    pub change_type: String,
    pub source: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

/// Market-agnostic bar record passed to `SymbolResolutionProvider` hooks.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PriceRow {
    pub symbol: String,
    pub date: String,
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prev_close: Option<f64>,
    pub volume: i64,
    pub open_interest: i64,
}

/// Resolved instrument identity context expanded by exchange plugins.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedInstrumentContext {
    pub requested_symbol: String,
    pub exchange: String,
    pub current_symbol: String,
    #[serde(default)]
    pub related_symbols: Vec<String>,
    #[serde(default)]
    pub external_ids: BTreeMap<String, String>,
}

/// Explicit canonical symbol and accepted historical alias spellings for an index family.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexAliasFamilyV1 {
    pub canonical: String,
    pub symbols: Vec<String>,
}

/// A named choice of the instruments of one exchange, by their stored series.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SeriesChoiceV1 {
    /// The name in requests and saved settings, such as `nseEquity`.
    pub name: &'static str,
    /// Stored series, in capitals. Empty for every series.
    pub series: &'static [&'static str],
}

/// What a plugin knows of an exchange. The Core assumes none of it for an exchange that
/// no plugin gives rules for.
///
/// Write the rules that apply and take the others from [`MarketRulesV1::new`].
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct MarketRulesV1 {
    /// Normalized name, such as `NSE`.
    pub exchange: &'static str,
    /// Offered for the first prices of a database that has none. Among the exchanges of a
    /// database, the first one offered is chosen when the user has set none.
    pub offered: bool,
    /// The series of an instrument that a price import creates. `None` leaves it empty.
    pub import_series: Option<&'static str>,
    /// Choices that a symbol list can be asked for by name. Such a choice hides the other
    /// series of this exchange, and leaves other exchanges as they are.
    pub series_filters: &'static [SeriesChoiceV1],
    /// Which of these a market snapshot takes when it was asked for none.
    pub snapshot_series_filter: Option<&'static str>,
    /// Targets that a saved scan can name, such as `activeNseEq`: the active instruments
    /// of this exchange that have one of the series, and no others.
    pub scan_universes: &'static [SeriesChoiceV1],
    /// The mark at the end of a symbol that holds a second price series of an instrument,
    /// such as `#` for the settlement prices of BSE.
    pub settlement_suffix: Option<char>,
    /// What a backtest tells the user who sells a share of this exchange short for longer
    /// than a day, where that is not allowed. The user can then confirm that it is meant.
    pub daily_short_refusal: Option<&'static str>,
}

impl MarketRulesV1 {
    /// An exchange without any rule of its own.
    pub const fn new(exchange: &'static str) -> Self {
        Self {
            exchange,
            offered: false,
            import_series: None,
            series_filters: &[],
            snapshot_series_filter: None,
            scan_universes: &[],
            settlement_suffix: None,
            daily_short_refusal: None,
        }
    }
}

/// Context provided to `PreImportHook` before Core commits a manual CSV import.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreImportContext {
    pub exchange: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_file: Option<String>,
    #[serde(default)]
    pub headers: Vec<String>,
    #[serde(default)]
    pub sample_symbols: Vec<String>,
    #[serde(default)]
    pub allow_exchange_mismatch: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub batch_source_files: Vec<String>,
}

/// Disposition returned by a `PreImportHook`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PreImportDecision {
    Allow,
    RequireReview { reason: String },
    Reject { reason: String },
}

/// Exchange calendar classification for a trading date.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TradingDayStatus {
    TradingDay,
    Weekend,
    Holiday { name: String },
    SpecialSession { name: String },
}

/// Validated official watchlist source URL and required Referer header.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ValidatedWatchlistUrlV1 {
    pub url: String,
    pub referer: String,
}

/// Opaque capability token proving explicit user approval for financial ledger writes.
///
/// Intentionally non-`Clone`, non-`Copy`, non-`Default`, and non-`Deserialize` with
/// strictly private fields so plugins cannot fabricate, duplicate, or deserialize a grant.
#[derive(Debug, PartialEq, Eq)]
pub struct ExplicitApprovalGrant {
    scope_id: String,
    action_summary: String,
    issued_at_rfc3339: String,
    authority: Arc<()>,
}

impl ExplicitApprovalGrant {
    pub fn scope_id(&self) -> &str {
        &self.scope_id
    }

    pub fn action_summary(&self) -> &str {
        &self.action_summary
    }

    pub fn issued_at_rfc3339(&self) -> &str {
        &self.issued_at_rfc3339
    }
}

/// Host-owned authority capable of minting `ExplicitApprovalGrant` tokens.
///
/// Core keeps this authority private inside the host shell and never passes it
/// into `HostContext` or plugin trait methods.
#[derive(Debug)]
pub struct HostApprovalMint {
    authority: Arc<()>,
}

impl HostApprovalMint {
    /// Construct the host-owned minting authority (Core host use only).
    #[doc(hidden)]
    pub fn new_for_host_only() -> Self {
        Self {
            authority: Arc::new(()),
        }
    }

    pub fn issued(&self, grant: &ExplicitApprovalGrant) -> bool {
        Arc::ptr_eq(&self.authority, &grant.authority)
    }

    pub fn mint(
        &self,
        scope_id: impl Into<String>,
        action_summary: impl Into<String>,
        issued_at_rfc3339: impl Into<String>,
    ) -> PluginResult<ExplicitApprovalGrant> {
        let scope_id = scope_id.into();
        let action_summary = action_summary.into();
        let issued_at_rfc3339 = issued_at_rfc3339.into();
        if scope_id.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Explicit approval grant requires a non-empty scope_id.",
            ));
        }
        if action_summary.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Explicit approval grant requires a non-empty action_summary.",
            ));
        }
        if issued_at_rfc3339.trim().is_empty() {
            return Err(PluginError::invalid_input(
                "Explicit approval grant requires a non-empty issued_at_rfc3339.",
            ));
        }
        Ok(ExplicitApprovalGrant {
            scope_id,
            action_summary,
            issued_at_rfc3339,
            authority: Arc::clone(&self.authority),
        })
    }
}

/// Abstract Core database migration transaction exposed to plugins.
pub trait PluginDbTx {
    fn execute_batch(&self, sql: &str) -> PluginResult<()>;
    fn current_user_version(&self) -> PluginResult<u32>;

    fn execute(&self, _sql: &str, _values: &[Option<&str>]) -> PluginResult<()> {
        Err(PluginError::internal(
            "This migration host cannot bind statements.",
        ))
    }

    fn query_text(&self, _sql: &str, _values: &[Option<&str>]) -> PluginResult<Option<String>> {
        Err(PluginError::internal(
            "This migration host cannot query values.",
        ))
    }

    /// Add a plugin-owned column when opening an older database.
    fn ensure_column(&self, _table: &str, _column: &str, _definition: &str) -> PluginResult<()> {
        Err(PluginError::internal(
            "This migration host cannot add columns.",
        ))
    }
}

/// Abstract read-only Core metadata handle exposed to `SymbolResolutionProvider`.
pub trait ReadOnlyDb {
    fn lookup_external_id(
        &self,
        exchange: &str,
        symbol: &str,
        id_kind: &str,
    ) -> PluginResult<Option<String>>;

    fn list_related_symbols(&self, exchange: &str, symbol: &str) -> PluginResult<Vec<String>>;

    fn list_external_id_owners(
        &self,
        _exchange: &str,
        _id_kind: &str,
        _value: &str,
    ) -> PluginResult<Vec<String>> {
        Err(PluginError::internal(
            "This host cannot list external ID owners.",
        ))
    }

    /// Look up the `offset`-th (0-based) most recent trade date `<= latest` for `exchange`
    /// from a plugin-owned coverage table. Core validates the table identifier.
    fn lookup_exchange_session_date(
        &self,
        _table: &str,
        _exchange: &str,
        _latest: &str,
        _offset: u32,
    ) -> PluginResult<Option<String>> {
        Ok(None)
    }
}

/// Core ingestion host API: Core exclusively owns `.eod` writes and `PriceStoreOperationPermit`.
pub trait DataFeedHostV1 {
    fn ingest_bars(&self, batch: NormalizedBarBatch) -> PluginResult<IngestReceipt>;
    fn fetch_via_browser(&self, req: BrowserFetchRequest) -> PluginResult<Vec<u8>>;
    fn emit_plugin_event(&self, plugin_id: &str, event_name: &str, payload: Value);
}

/// Core corporate-action and identity ledger API requiring an explicit approval grant.
pub trait AdjustmentLedgerHostV1 {
    /// Run an already-reviewed legacy workflow under the host's write authority.
    /// The workflow retains its transaction and receipt boundaries.
    fn run_reviewed_write(
        &self,
        _grant: &ExplicitApprovalGrant,
        _write: &mut dyn FnMut() -> PluginResult<()>,
    ) -> PluginResult<()> {
        Err(PluginError::approval_required(
            "This host does not expose a reviewed write workflow.",
        ))
    }

    fn commit_approved_adjustments(
        &self,
        grant: &ExplicitApprovalGrant,
        records: Vec<CanonicalAdjustment>,
    ) -> PluginResult<Vec<i64>>;

    fn revoke_adjustment(
        &self,
        grant: &ExplicitApprovalGrant,
        id: i64,
        reason: &str,
    ) -> PluginResult<()>;

    fn upsert_identity_edges(
        &self,
        grant: &ExplicitApprovalGrant,
        edges: Vec<IdentityEdge>,
    ) -> PluginResult<()>;
}

/// What a saved date mapping says about the stored bars of one trading date.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum ReadTimeDecisionV1 {
    /// Nothing is mapped. Every stored bar of the date is read.
    Unmapped,
    /// Only the bar stored under this symbol is read.
    UseRoute(String),
    /// The date is left out.
    Quarantined,
}

/// A saved, removable choice of which stored bars of one instrument are read.
/// It never changes a stored bar.
pub trait ReadTimeDateMapV1: Send + Sync {
    /// `date` is an ISO date.
    fn decide(&self, date: &str) -> ReadTimeDecisionV1;
}

/// Exchange-specific symbol resolution, bar validation, and prev-close fallback hooks.
pub trait SymbolResolutionProvider: Send + Sync {
    fn supported_exchanges(&self) -> &[&str];

    fn expand_symbol_context(
        &self,
        db: &dyn ReadOnlyDb,
        ctx: &mut ResolvedInstrumentContext,
    ) -> PluginResult<()>;

    fn validate_merged_rows(
        &self,
        date: &str,
        rows: &[PriceRow],
        ctx: &ResolvedInstrumentContext,
    ) -> PluginResult<()>;

    fn allow_prev_close_fallback(&self, exchange: &str, symbol: &str) -> bool;

    fn is_valid_symbol(&self, exchange: &str, symbol: &str) -> bool;

    fn allow_prev_close_between(
        &self,
        exchange: &str,
        symbol: &str,
        _calendar_days: Option<i64>,
    ) -> bool {
        self.allow_prev_close_fallback(exchange, symbol)
    }

    fn same_history_partition(&self, _exchange: &str, _symbol: &str, _candidate: &str) -> bool {
        true
    }

    fn requires_verified_bar_file_identity(&self, _exchange: &str, _symbol: &str) -> bool {
        false
    }

    fn resolve_index_alias_family(
        &self,
        _exchange: &str,
        _symbol: &str,
    ) -> Option<IndexAliasFamilyV1> {
        None
    }

    /// Read the saved text of a date mapping. `None` means that the text is not a
    /// usable mapping of this instrument, and the Core then reads every stored bar.
    fn read_time_date_map(
        &self,
        _exchange: &str,
        _symbol: &str,
        _saved: &str,
    ) -> Option<Arc<dyn ReadTimeDateMapV1>> {
        None
    }
}

/// Hook allowing plugins to inspect or gate manual CSV imports before Core writes.
pub trait PreImportHook: Send + Sync {
    fn evaluate_import(&self, ctx: &PreImportContext) -> PluginResult<PreImportDecision>;
}

/// Exchange-specific trading calendar classification hook.
pub trait ExchangeCalendarProvider: Send + Sync {
    fn supported_exchanges(&self) -> &[&str];
    fn classify_date(&self, exchange: &str, trade_date: &str) -> PluginResult<TradingDayStatus>;

    fn recent_session_cutoff(
        &self,
        _db: &dyn ReadOnlyDb,
        _exchange: &str,
        _latest: &str,
        _sessions: u32,
    ) -> PluginResult<Option<String>> {
        Ok(None)
    }
}

/// Per-command host execution context passed into `EodBackendPlugin::handle_command`.
#[derive(Default)]
pub struct HostContext<'a> {
    database_folder: Option<&'a Path>,
    data_feed: Option<&'a dyn DataFeedHostV1>,
    adjustment_ledger: Option<&'a dyn AdjustmentLedgerHostV1>,
    approval_grant: Option<&'a ExplicitApprovalGrant>,
}

impl<'a> HostContext<'a> {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_database_folder(mut self, folder: &'a Path) -> Self {
        self.database_folder = Some(folder);
        self
    }

    pub fn with_data_feed(mut self, data_feed: &'a dyn DataFeedHostV1) -> Self {
        self.data_feed = Some(data_feed);
        self
    }

    pub fn with_adjustment_ledger(
        mut self,
        adjustment_ledger: &'a dyn AdjustmentLedgerHostV1,
    ) -> Self {
        self.adjustment_ledger = Some(adjustment_ledger);
        self
    }

    pub fn with_approval_grant(mut self, grant: &'a ExplicitApprovalGrant) -> Self {
        self.approval_grant = Some(grant);
        self
    }

    pub fn database_folder(&self) -> Option<&'a Path> {
        self.database_folder
    }

    pub fn data_feed(&self) -> Option<&'a dyn DataFeedHostV1> {
        self.data_feed
    }

    pub fn adjustment_ledger(&self) -> Option<&'a dyn AdjustmentLedgerHostV1> {
        self.adjustment_ledger
    }

    pub fn approval_grant(&self) -> Option<&'a ExplicitApprovalGrant> {
        self.approval_grant
    }
}

/// Primary backend plugin trait implemented by Tier 1 workspace plugin crates.
pub trait EodBackendPlugin: Send + Sync {
    fn manifest(&self) -> &PluginManifestV1;

    fn migrate_database(&self, _tx: &dyn PluginDbTx) -> PluginResult<()> {
        Ok(())
    }

    fn handle_command(
        &self,
        ctx: &HostContext<'_>,
        action: &str,
        payload: Value,
    ) -> PluginResult<Value>;

    fn has_active_background_work(&self) -> bool {
        false
    }

    fn has_pending_recovery(&self, _db_dir: &Path) -> PluginResult<bool> {
        Ok(false)
    }

    fn on_shutdown(&self) {}

    fn symbol_resolver(&self) -> Option<&dyn SymbolResolutionProvider> {
        None
    }

    fn pre_import_hook(&self) -> Option<&dyn PreImportHook> {
        None
    }

    fn calendar_provider(&self) -> Option<&dyn ExchangeCalendarProvider> {
        None
    }

    fn validate_watchlist_source_url(
        &self,
        _raw_url: &str,
    ) -> Option<PluginResult<ValidatedWatchlistUrlV1>> {
        None
    }

    fn fail_closed_import_exchanges(&self) -> &[&str] {
        &[]
    }

    /// Exchanges whose official watchlists this plugin supplies. The Core refuses to
    /// write such a watchlist while the plugin is not working.
    fn official_watchlist_exchanges(&self) -> &[&str] {
        &[]
    }

    /// What this plugin knows of its exchanges. Read once, at registration.
    fn market_rules(&self) -> &[MarketRulesV1] {
        &[]
    }

    /// Why the Core's general settings command must not write this key, as an error code.
    /// For a setting that may be saved only through the plugin's own review.
    fn setting_write_refusal(&self, _key: &str) -> Option<&'static str> {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sample_manifest() -> PluginManifestV1 {
        PluginManifestV1 {
            id: "sample-feed",
            name: "Sample Feed Plugin",
            version: "0.1.0",
            host_api: HOST_API_VERSION_V1,
            menus: vec![MenuContributionV1::new(
                MenuParentV1::File,
                "open_sample_feed",
                "Download Sample Feed",
                "menu:openSampleFeed",
            )],
            managed_db_dirs: vec!["sample_recovery"],
            protected_settings: vec!["plugin.sample-feed.source_url"],
            mutating_actions: vec!["ingest_daily"],
        }
    }

    struct MinimalPlugin {
        manifest: PluginManifestV1,
    }

    impl EodBackendPlugin for MinimalPlugin {
        fn manifest(&self) -> &PluginManifestV1 {
            &self.manifest
        }

        fn handle_command(
            &self,
            _ctx: &HostContext<'_>,
            action: &str,
            payload: Value,
        ) -> PluginResult<Value> {
            match action {
                "ping" => Ok(json!({ "ok": true, "echo": payload })),
                _ => Err(PluginError::unsupported_action(self.manifest.id, action)),
            }
        }
    }

    #[test]
    fn manifest_validation_accepts_valid_v1_manifest_and_rejects_bad_entries() {
        let valid = sample_manifest();
        assert!(valid.validate().is_ok());

        let mut bad_api = sample_manifest();
        bad_api.host_api = "2.0";
        let err = bad_api.validate().unwrap_err();
        assert_eq!(err.code, "PLUGIN_INVALID_INPUT");

        let mut traversal_dir = sample_manifest();
        traversal_dir.managed_db_dirs = vec!["../escape"];
        assert!(traversal_dir.validate().is_err());

        let mut dup_menus = sample_manifest();
        dup_menus.menus.push(MenuContributionV1::new(
            MenuParentV1::Tools,
            "open_sample_feed",
            "Duplicate Menu",
            "menu:dup",
        ));
        assert!(dup_menus.validate().is_err());
    }

    #[test]
    fn default_plugin_trait_hooks_are_safe_noops() {
        let plugin = MinimalPlugin {
            manifest: sample_manifest(),
        };
        let ctx = HostContext::new();
        assert!(!plugin.has_active_background_work());
        assert!(!plugin.has_pending_recovery(Path::new(".")).unwrap());
        assert!(plugin.symbol_resolver().is_none());
        assert!(plugin.pre_import_hook().is_none());
        assert!(plugin.calendar_provider().is_none());
        assert!(plugin
            .validate_watchlist_source_url("https://example.com/list.csv")
            .is_none());
        assert!(plugin.fail_closed_import_exchanges().is_empty());
        assert!(plugin.official_watchlist_exchanges().is_empty());
        assert!(plugin.market_rules().is_empty());
        assert!(plugin.setting_write_refusal("any.key").is_none());

        let reply = plugin
            .handle_command(&ctx, "ping", json!({ "n": 1 }))
            .unwrap();
        assert_eq!(reply, json!({ "ok": true, "echo": { "n": 1 } }));

        let err = plugin
            .handle_command(&ctx, "unknown", Value::Null)
            .unwrap_err();
        assert_eq!(err.code, "PLUGIN_UNSUPPORTED_ACTION");
    }

    #[test]
    fn approval_mint_validates_fields_and_produces_inspectable_grant() {
        let mint = HostApprovalMint::new_for_host_only();
        assert!(mint
            .mint("", "approve split", "2026-12-10T08:00:00Z")
            .is_err());
        assert!(mint.mint("scope-1", "   ", "2026-12-10T08:00:00Z").is_err());
        assert!(mint.mint("scope-1", "approve split", "").is_err());

        let grant = mint
            .mint("scope-1", "approve split", "2026-12-10T08:00:00Z")
            .unwrap();
        assert_eq!(grant.scope_id(), "scope-1");
        assert_eq!(grant.action_summary(), "approve split");
        assert_eq!(grant.issued_at_rfc3339(), "2026-12-10T08:00:00Z");
    }

    #[test]
    fn core_dtos_round_trip_through_camel_case_json() {
        let batch = NormalizedBarBatch {
            source_plugin_id: "sample-feed".to_string(),
            batch_label: "daily-2026-12-10".to_string(),
            bars: vec![NormalizedBar {
                exchange: "NASDAQ".to_string(),
                symbol: "AAPL".to_string(),
                date: "2026-12-10".to_string(),
                open: 240.5,
                high: 243.0,
                low: 239.25,
                close: 242.1,
                prev_close: Some(240.0),
                volume: 55_000_000,
                open_interest: 0,
                series: None,
                isin: Some("US0378331005".to_string()),
                instrument_name: Some("Apple Inc.".to_string()),
            }],
            replace_existing: false,
        };
        let encoded = serde_json::to_value(&batch).unwrap();
        assert_eq!(encoded["sourcePluginId"], "sample-feed");
        assert_eq!(encoded["bars"][0]["prevClose"], 240.0);
        let decoded: NormalizedBarBatch = serde_json::from_value(encoded).unwrap();
        assert_eq!(decoded, batch);

        let adjustment = CanonicalAdjustment {
            symbol: "AAPL".to_string(),
            exchange: "NASDAQ".to_string(),
            effective_date: "2026-12-10".to_string(),
            action_type: "SPLIT".to_string(),
            factor: 0.5,
            adjust_volume: true,
            cash_amount: None,
            ratio_num: Some(2.0),
            ratio_den: Some(1.0),
            old_face_value: None,
            new_face_value: None,
            source: "manual".to_string(),
            source_ref: Some("ref-1".to_string()),
            note: Some("2-for-1 split".to_string()),
        };
        let adj_json = serde_json::to_string(&adjustment).unwrap();
        let adj_back: CanonicalAdjustment = serde_json::from_str(&adj_json).unwrap();
        assert_eq!(adj_back, adjustment);

        let edge = IdentityEdge {
            exchange: "NASDAQ".to_string(),
            old_symbol: Some("FB".to_string()),
            new_symbol: Some("META".to_string()),
            old_name: Some("Facebook Inc.".to_string()),
            new_name: Some("Meta Platforms Inc.".to_string()),
            effective_date: "2022-06-09".to_string(),
            change_type: "SYMBOL_CHANGE".to_string(),
            source: "exchange-master".to_string(),
            note: None,
        };
        let edge_json = serde_json::to_string(&edge).unwrap();
        let edge_back: IdentityEdge = serde_json::from_str(&edge_json).unwrap();
        assert_eq!(edge_back, edge);

        let watchlist_url = ValidatedWatchlistUrlV1 {
            url: "https://example.com/index.csv".to_string(),
            referer: "https://example.com/".to_string(),
        };
        let watchlist_encoded = serde_json::to_value(&watchlist_url).unwrap();
        assert_eq!(watchlist_encoded["url"], "https://example.com/index.csv");
        assert_eq!(watchlist_encoded["referer"], "https://example.com/");
        let watchlist_decoded: ValidatedWatchlistUrlV1 =
            serde_json::from_value(watchlist_encoded).unwrap();
        assert_eq!(watchlist_decoded, watchlist_url);
    }
}
