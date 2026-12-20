# Wave 4B-2 Multi-Market Decoupling (Host Lifecycle, Watchlist URLs & Fail-Closed Admission)

Date: 2026-12-20 IST
Branch: `feat/wave4b2-multi-market-decoupling` (off `main @ 190ea563`, post Wave 4B-1 PR `#302`, committed, ready for PR)
Plan: [Wave 4 Multi-Market Decoupling Roadmap](../plans/2026-12-20_IST_WAVE4_MULTI_MARKET_DECOUPLING_PLAN.md)

## Scope Implemented

- **SDK (`crates/eod-plugin-sdk/src/v1.rs`):**
  - Added `ValidatedWatchlistUrlV1 { url: String, referer: String }` (`camelCase` serde DTO).
  - Added default methods on `EodBackendPlugin`: `validate_watchlist_source_url(&self, _raw_url: &str) -> Option<PluginResult<ValidatedWatchlistUrlV1>>` (`None`) and `fail_closed_import_exchanges(&self) -> &[&str]` (`&[]`).
  - Extended `default_plugin_trait_hooks_are_safe_noops` and `core_dtos_round_trip_through_camel_case_json`.
- **Plugin implementation (`crates/eod-plugin-india-bhavcopy/src/lib.rs`, `src-tauri-shell/src/india_plugins.rs`):**
  - Added optional runtime background-work probe (`with_background_work_probe`) to `IndiaBhavcopyPlugin` (preserving `IndiaBhavcopyPlugin::new()`).
  - Implemented `has_active_background_work`, `validate_watchlist_source_url` (wrapping `validate_official_watchlist_url` and preserving exact HTTPS/host error prefixes in `PluginError::invalid_input`), and `fail_closed_import_exchanges() -> SUPPORTED_EXCHANGES`.
  - Wired `bhavcopy::ingestion::bhavcopy_checkpoint_in_progress` inside `india_plugins::register_builtin_plugins_into`.
  - Added tests `wave4b2_host_lifecycle_watchlist_url_and_fail_closed_exchanges`, `wave4b2_builtin_india_plugin_wires_checkpoint_probe_and_watchlist_url_validator`, and lean-build watchlist error coverage in `p2a3_without_india_feature_pure_bhavcopy_commands_return_plugin_not_found`.
- **Core host & shell (`src-tauri-shell/src/plugin_host.rs`, `src-tauri-shell/src/main.rs`):**
  - Cached normalized `fail_closed_import_exchanges` per registered plugin ID in `RegistryState` during `register_plugin`.
  - Replaced the hardcoded `#[cfg(feature = "plugin-india-bhavcopy")]` `"india-bhavcopy"` / `IndiaPreImportHook` check in `BackendPluginRegistry::evaluate_pre_import` with a generic degraded fail-closed check against cached exchanges, returning `"Admission provider '{plugin_id}' unavailable for exchange '{target_exchange}'. Retry after recovery."`.
  - Added `BackendPluginRegistry::validate_watchlist_source_url` with registration-order evaluation, fallthrough on `Some(Err)` / panic, degradation isolation, and generic missing-plugin error.
  - Removed `bhavcopy` import, `BUILTIN_BACKGROUND_PROBES_REGISTERED`, `register_builtin_background_work_probes()`, and the `#[cfg(feature = "plugin-india-bhavcopy")]` import from `main.rs::validate_watchlist_fetch_target`; added `validate_watchlist_fetch_target_with_registry` returning `(reqwest::Url, String)` and using `.map_err(|error| error.message)` plus `HeaderValue::from_str(&referer)` in `fetch_watchlist_blocking`.
  - Added tests `wave4b2_generic_fail_closed_degraded_admission_blocks_declared_exchanges_only`, `wave4b2_validate_watchlist_source_url_delegates_falls_through_and_isolates_panics`, and `wave4b2_watchlist_validation_supports_custom_non_india_plugin`. Updated `p2a2_watchlist_validation_errors_cleanly_when_india_plugin_disabled` and `p1a3_builtin_background_work_probe_registration_is_idempotent`.
- **Preserved unchanged:** 1-line read-only BSE `#` fallback (`eod_data.rs:743-755`), `require_bhavcopy_provider()` (`main.rs:1027` / `watchlists.rs`), `data_feed_host.rs`, `bootstrap.rs`, `browser_collector.rs`, on-disk journal constants, India Corporate Actions 3-step workflow, and `src-tauri-shell/gen/build-info.json`.

## Pre-Edit Backups

- Source files: `backups/pre_opencode_changes_20261220_171707_Wave4B2_HostLifecycle`
- Docs: `backups/pre_opencode_changes_20261220_172726_Wave4B2_Docs`

## Checks Run

- `rustfmt --edition 2021 --check crates/eod-plugin-sdk/src/v1.rs crates/eod-plugin-india-bhavcopy/src/lib.rs src-tauri-shell/src/india_plugins.rs src-tauri-shell/src/plugin_host.rs src-tauri-shell/src/main.rs`: **PASS** (exit 0).
- `pwsh.exe` `scripts/Invoke-EOD-SharedCargo.ps1` `cargo check --tests` (default features): **PASS** (45.74s, **0 warnings**).
- `pwsh.exe` `scripts/Invoke-EOD-SharedCargo.ps1` `cargo check --no-default-features --features custom-protocol`: **PASS** (16.56s, **0 warnings**).
- `pwsh.exe` `scripts/Invoke-EOD-SharedCargo.ps1` `cargo check --tests --no-default-features --features custom-protocol`: **PASS** (33.27s, **0 warnings**).
- `pwsh.exe` `scripts/Invoke-EOD-SharedCargo.ps1` focused `cargo test --lib -- plugin_host::tests india_plugins::tests watchlists::p2a3_tests imports::tests price_store_operation_lock::tests`: **PASS** (`278 passed; 0 failed; 2 ignored; 1650 filtered out`, 4.14s test runtime / 1m 23s compile+link, **0 warnings**).
- `pwsh.exe` `scripts/Invoke-EOD-SharedCargo.ps1` focused `cargo test --bin eod-charting-platform-shell -- p2a2_watchlist_validation_tests watchlist_fetch_security_tests window_close_busy_tests` (default features): **PASS** (`6 passed; 0 failed; 0 ignored; 3 filtered out`, 0.05s test runtime / 58.66s compile+link, **0 warnings**).
- `pwsh.exe` `scripts/Invoke-EOD-SharedCargo.ps1` lean `cargo test --bin eod-charting-platform-shell --no-default-features --features custom-protocol -- p2a2_watchlist_validation_tests`: **PASS** (`2 passed; 0 failed; 0 ignored; 7 filtered out`, 0.00s test runtime / 40.35s compile+link, **0 warnings**).
- Static grep check on `src-tauri-shell/src/main.rs` and `src-tauri-shell/src/plugin_host.rs`: zero non-test `bhavcopy` / `eod_plugin_india` references in `plugin_host.rs`; only the existing `india_plugins::require_bhavcopy_provider()?;` remains in `main.rs:1027`.
- Note: standalone `cargo test --manifest-path crates/...` was intentionally skipped (both crates are compiled and linked via `Invoke-EOD-SharedCargo.ps1` and `src-tauri-shell/Cargo.toml` is not a workspace root) to avoid generating untracked crate `Cargo.lock` files.

## Remaining Work

- Review diff, commit on `feat/wave4b2-multi-market-decoupling`, push, and open PR/merge.
- Optional next roadmap phase: **Wave 4B-3** (`data_feed_host.rs` neutral batch writer, `bootstrap.rs` plugin-owned `bse_security_code` index).
- Non-goals preserved: F-13 (`browser_collector.rs`), F-14 (on-disk journal constants).
- Live Windows portable smoke check remains open; portable rebuild needed after merging Wave 4A/4B-1/4B-2 to exercise them in the EXE.
