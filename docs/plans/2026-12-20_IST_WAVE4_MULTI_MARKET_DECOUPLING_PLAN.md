# Wave 4 Multi-Market Decoupling Roadmap (F-09, F-10, F-11)

Date: 2026-12-20 IST
Baseline commit: `main @ 251c0caa` (post Wave 1 PR `#298`, Wave 2 PR `#299`, Wave 3 PR `#300`)
Scope: Remaining deferred backend decoupling findings from the [Wave 3 plan](2026-12-20_IST_WAVE3_MULTI_MARKET_DECOUPLING_PLAN.md) (`F-09`, `F-10`, `F-11`) grounded in `crates/eod-plugin-sdk/src/v1.rs` (`host_api_v1`).

## 1. Phase Overview

| Phase / PR | Findings | Scope & Primary Files | Risk | Dependency |
| --- | --- | --- | --- | --- |
| **Wave 4A** | F-09, F-10 | `DailyMarketSnapshotInput` generic series scope, generic `*_INDEX` symbol sampling, plugin-owned `/NSE/` & `/BSE/` path mismatch guard (`daily_market_snapshot.rs`, `imports.rs`, `plugin_host.rs`, `india_plugins.rs`, `eod-plugin-sdk/src/v1.rs`, `eod-plugin-india-bhavcopy/src/{pre_import,lib}.rs`, `src/types/desktop.ts`) | Low | None (active) |
| **Wave 4B-1** | F-11 (part 1) | Trading session cutoff (`symbol_search.rs`), index alias families (`index_aliases.rs`), decision gate on legacy BSE `#` fallback (`eod_data.rs`) | Low–Med | `eod-plugin-sdk::v1` |
| **Wave 4B-2** | F-11 (part 2) | Background work probe (`main.rs`), watchlist source URL validation (`main.rs`), generic fail-closed degraded import admission (`plugin_host.rs`) | Medium | `eod-plugin-sdk::v1` |
| **Wave 4B-3** | F-11 (part 3) | Neutral core batch ingestion writer (`data_feed_host.rs`), plugin-owned `idx_instruments_bse_security_code` index (`bootstrap.rs`) | High | Wave 4B-1/2 (optional until 2nd official feed plugin) |

## 2. Phase Details

### Wave 4A — Snapshot Series & Import Path Guard (PR 1, Active)
- **F-09 (`daily_market_snapshot.rs`, `src/types/desktop.ts`):**
  - Add optional `#[serde(default)] series_filter: Option<SymbolSeriesFilter>` and `series_values: Option<Vec<String>>` (TS `seriesFilter?`, `seriesValues?`) mirroring Wave 3A F-07.
  - Route explicit `series_values` (or `series_filter`) through `list_instrument_summaries_with_series_values` without forcing `SymbolSeriesFilter::NseEquity`.
  - Keep omitted-input `NseEquity` default strictly under `cfg!(feature = "plugin-india-bhavcopy")` for `"NSE"` / `"ALL"`; non-India exchanges and lean builds default to `SymbolSeriesFilter::All`.
- **F-10 (`imports.rs`, `eod-plugin-sdk/src/v1.rs`, `eod-plugin-india-bhavcopy/src/{pre_import,lib}.rs`, `plugin_host.rs`):**
  - Generalize `build_pre_import_context` full-file symbol sampling from `eq_ignore_ascii_case("NSE_INDEX")` to `to_ascii_uppercase().ends_with("_INDEX")`.
  - Extend `PreImportContext` with `#[serde(default)] allow_exchange_mismatch: bool` and `#[serde(default, skip_serializing_if = "Vec::is_empty")] batch_source_files: Vec<String>`.
  - Move `detect_source_exchange_hint` (`/NSE/`, `/BSE/`, `MIXED`) out of core `imports.rs` into `IndiaPreImportHook::evaluate_path_mismatch`, preserving the exact mismatch error string.
  - Include `evaluate_path_mismatch` in the fail-closed guard inside `plugin_host.rs::evaluate_pre_import`.
- **Verification Gate:** `rustfmt --edition 2021 --check` on all 7 modified Rust files, `npm run typecheck:renderer`, `Invoke-EOD-SharedCargo.ps1` `cargo check --tests` (default) and `cargo check --no-default-features --features custom-protocol` (0 warnings), focused `cargo test --lib` (`daily_market_snapshot::tests`, `imports::tests`, `india_plugins::tests`, `plugin_host::tests`), and crate tests for `eod-plugin-sdk` and `eod-plugin-india-bhavcopy` using shared root `target/`.

### Wave 4B-1 — Trading Calendar & Symbol/Index Alias Seams (PR 2)
- **Session cutoff (`symbol_search.rs:337-362`):** Extend `ExchangeCalendarProvider` with default method `recent_session_cutoff(&self, db: &dyn ReadOnlyDb, exchange: &str, latest: &str, sessions: u32) -> PluginResult<Option<String>>` (`Ok(None)` default) plus a minimal date-lookup helper on `ReadOnlyDb`. Move `SELECT trade_date FROM bhavcopy_coverage_v1 ...` into `india-bhavcopy`; keep `calendar_cutoff` fallback in core.
- **Index aliases (`index_aliases.rs:14-110`):** Add default method `resolve_index_alias_family(&self, exchange: &str, symbol: &str) -> Option<IndexAliasFamilyV1>` on `SymbolResolutionProvider` and drop the duplicated `#[cfg(not(feature = "plugin-india-ca"))]` `NSE_INDEX_FAMILIES` table from core.
- **Decision gate — BSE `#` fallback (`eod_data.rs:743-755`):** **Resolved (20 December 2026 IST):** retain the 1-line read-only fallback (`exchange != "BSE" || requested.ends_with('#') == candidate.ends_with('#')`) so lean builds remain safe on legacy BSE databases without modifying `eod_data.rs`.
- **Verification Gate:** `rustfmt --check`, default + `--no-default-features --features custom-protocol` `cargo check`, `symbol_search::tests`, `index_aliases::tests`, `eod_data::tests`.

### Wave 4B-2 — Host Lifecycle, Watchlist URLs & Fail-Closed Admission (PR 3)
- **Background work probe (`main.rs:404-411`):** Use `EodBackendPlugin::has_active_background_work(&self)` instead of registering `"bhavcopy-checkpoint"` directly against `bhavcopy::ingestion`.
- **Watchlist URL validation (`main.rs:381-394`):** Add default method `validate_watchlist_source_url(&self, raw_url: &str) -> Option<PluginResult<ValidatedWatchlistUrlV1>>` on `EodBackendPlugin` and query registered plugins generically.
- **Fail-closed degraded admission (`plugin_host.rs:454-468`):** Replace hardcoded `"india-bhavcopy"` / `IndiaPreImportHook` fallback with generic fail-closed metadata on `EodBackendPlugin` (e.g., `fail_closed_import_exchanges(&self) -> &[&str]`).
- **Verification Gate:** `rustfmt --check`, default + `--no-default-features --features custom-protocol` `cargo check`, `plugin_host::tests`, `india_plugins::tests`, `watchlists::p2a3_tests`, and window-close guard tests.

### Wave 4B-3 — Neutral Batch Ingestion & Plugin Schema Ownership (PR 4, Optional / High-Care)

> **Status, 1 January 2027 IST:** both parts are done as drafts, with the direct links that this roadmap did not name. The index belongs to the Corporate Actions plugin, the only writer of the code. See the [change record](../changes/2027-01-01_IST_CORE_DECOUPLING.md).
- **Core batch writer (`data_feed_host.rs:11-101`):** Extract generic `.eod` + SQLite batch ingestion from `bhavcopy::ingestion` into neutral `src-tauri-shell/src/database/bar_batch_ingestion.rs`. Preserve the 2-worker binary cap, Wave 5a atomic temp-file replacement for non-append paths, and recovery-journal-governed `APPEND_NEWEST` deferred `sync_data()` / checkpoint contract unchanged.
- **Plugin-owned BSE index (`bootstrap.rs:440-444`):** Move `idx_instruments_bse_security_code` creation into `IndiaBhavcopyPlugin::migrate_database(&self, tx: &dyn PluginDbTx)`, preserving existing India DB reopen compatibility.
- **Verification Gate:** `rustfmt --check`, default + `--no-default-features` checks, full `binary_eod`, `eod_write_journal`, `data_feed_host`, `bootstrap::tests`, and `bhavcopy::ingestion` suites plus fresh non-India and existing India DB reopen tests.

## 3. Explicit Non-Goals
- **F-13:** `browser_collector.rs` `"BSE"` window title/error labels (parameterize only if a second plugin reuses WebView2 collection).
- **F-14:** On-disk recovery journal paths and schema identifiers (`bhavcopy_recovery`, `eod-bhavcopy-recovery-v1`) — do not rename without migration.
- India-only plugin crates (`crates/eod-plugin-india-*`), the three-action Corporate Actions workflow, and `.eod` binary file layout.
