# Wave 3 Multi-Market Decoupling (Core Rust, IPC Contracts & Renderer Formatting)

Date: 2026-12-20 IST  
Branch: merged on `main @ b99fc267` (PR `#300`, squash-merged from `audit_india_market_assumptions` off `4667d569`, post Wave 1 PR `#298` and Wave 2 PR `#299`)
Plan: [Wave 3 Multi-Market Decoupling Implementation Plan](../plans/2026-12-20_IST_WAVE3_MULTI_MARKET_DECOUPLING_PLAN.md)

## Commits

- `26ed2897` — `docs(plan): add Wave 3 multi-market decoupling implementation plan`
- `40a380b9` — `refactor(core): decouple Rust core defaults and IPC contracts for multi-market DBs (Wave 3A)`
- `e84d5324` — `refactor(ui): decouple hardcoded INR/en-IN/IST formatting and placeholders in core views (Wave 3B)`

## Wave 3A — Rust Core Decoupling & Coordinated IPC Contracts (10 Rust files + 1 TS file)

- **F-01 (P0):** `src-tauri-shell/src/database/dnn_research_export.rs` — removed `WHERE exchange IN ('NSE', 'BSE')` in `load_export_candidates`, neutralized empty-result error message, updated empty-DB test, and added `exports_non_india_multi_market_exchanges`. Widened `DnnResearchDatasetExchange` in `src/types/desktop.ts` to `'all' | (string & {})`.
- **F-02 (P0):** `src-tauri-shell/src/database/watchlists.rs` — validated `source_exchange` generically via `validate_exchange_identifier`, gated `require_bhavcopy_provider()` to India official exchanges (`is_india_official_watchlist_exchange`), updated all 3 `with_official_connection` call sites, and replaced feature-split tests with `p2a3_watchlists_allow_validated_multi_market_source_exchanges`. Widened `WatchlistSourceExchange` in `src/types/desktop.ts` to `'NSE' | 'BSE' | (string & {})`.
- **F-03 (P1):** `src-tauri-shell/src/database/daily_market_snapshot.rs` — defaulted omitted `exchange` in `normalize_market_exchange` from `"NSE"` to `"ALL"` and added test assertion.
- **F-04 (P1):** `src-tauri-shell/src/imports.rs` — removed `DEFAULT_EXCHANGE` fallback in `manual_import_exchange` so missing/blank exchange always errors (while keeping `EQ` default strictly for explicit `NSE` imports), and updated `p4b_manual_import_requires_an_explicit_venue_without_a_market_default`.
- **F-05 (P1):** `src-tauri-shell/src/database/bootstrap.rs` — omitted `DEFAULT 'NSE'` on new table DDL across 6 tables (`instruments`, `eod_prices`, `watchlist_items`, `corporate_actions`, `instrument_identity_history`, `instrument_isin_history`), stopped seeding `default_exchange = 'NSE'`, and updated `p4b_fresh_schema_and_reopen_preserve_exchange_policy`. Existing table constraints and stored preferences are not rewritten.
- **F-06 (P1):** `src-tauri-shell/src/app_profile.rs` — defaulted `default_exchange` to `""` in `migrate_legacy_database_settings_if_needed` and `AppProfileSettingsFile::default`, removed `DEFAULT_EXCHANGE` import, and updated `p4b_new_profile_uses_only_the_compiled_market_default`.
- **Cleanup:** `src-tauri-shell/src/india_plugins.rs` — removed unused `DEFAULT_EXCHANGE` constant.
- **F-07 (P2):** `src-tauri-shell/src/database/symbol_search.rs` — added `#[serde(default)] pub series_values: Option<Vec<String>>` to `ListRecentlyTradedSymbolsInput`, forwarded it to `list_instrument_summaries_with_series_values`, added `sl2_recently_traded_supports_generic_series_values_on_non_india_exchange`, and added `seriesValues?: string[]` in `src/types/desktop.ts`.
- **F-08 (P2):** `src-tauri-shell/src/native_scanner/universe.rs` — aligned `normalize_exchange_identifier` max length from `32` to `16` bytes (matching `exchanges.rs` and `.eod` header) with rejection assertion.
- **F-12 (P2):** `src-tauri-shell/src/database/eod_binary_state.rs` — replaced `#[cfg(test)] const SUPPORTED_EXCHANGES` in `enumerate_eod_files` with `super::exchanges::discover_database_exchanges(None, Some(database_folder))?`.

## Wave 3B — Renderer Formatting & Neutral Placeholders (10 modified + 1 new test file)

- `src/plugins/exchangeProfiles.ts` — added `formatPriceForExchange` and `formatMarketDateForExchange` (with `UTC` fallback).
- `src/features/marketMovers/MarketMoverRow.tsx`, `src/features/marketMovers/MarketMoversFullView.tsx`, `src/features/marketMovers/MarketMoversPanel.tsx` — replaced hardcoded `₹` and `'en-IN'` calls with `formatPriceForExchange` and `formatNumberForExchange`; replaced `All Equity` labels (`All Instruments` in panel, removed in full view).
- `src/components/ChartPriceLegendOverlay.tsx` — changed fallback `volumeUnitScheme` / `numberLocale` from `"indian"` / `"en-IN"` to `"metric"` / `"en-US"`.
- `src/features/scanner/scannerRunner.ts`, `src/components/ScannerWindow.tsx` — made `formulaScannerMarketDate` exchange-aware (UTC fallback) instead of hardcoded `Asia/Kolkata`.
- `src/components/BinaryEodParityDialog.tsx`, `src/components/CommandPalette.tsx` — neutralized symbol placeholders.
- Tests: updated `src/plugins/scanner/__tests__/formulaScanner.test.ts` and added `src/features/marketMovers/__tests__/marketMoversFormattingWave3B.test.tsx`.

Intentionally left unchanged (parity / plugin-scoped): `src/engine/Renderer.ts`, `src/features/alerts/eodAlerts.ts`, `src/features/scanner/dailyScan.ts`, `src/plugins/scanner/dailyMarketScanners.ts`, `src/plugins/india-*/**`, and deferred backend items F-09, F-10, F-11, F-13, F-14.

## Pre-Edit Backups

- Wave 3A: `backups/pre_opencode_changes_20261220_132753_Wave3A_RustCoreDecoupling`
- Wave 3B: `backups/pre_opencode_changes_20261220_133737_Wave3B_RendererPolish`
- Docs update: `backups/pre_opencode_changes_20261220_134221_Wave3_DocsUpdate`
- Main-checkout verification fixes & docs: `backups/pre_opencode_changes_20261220_135215_Wave3B_FixTestType`, `backups/pre_opencode_changes_20261220_135826_Wave3A_FixEodBinaryStateBorrow`, `backups/pre_opencode_changes_20261220_140149_Wave3_VerifyDocs`, and `backups/pre_opencode_changes_20261220_145908_Wave3_PostMergeDocs`

## Verification Fixes (Main Checkout, 20 December 2026 IST)

- `src/features/marketMovers/__tests__/marketMoversFormattingWave3B.test.tsx`: removed unused `ChartLayout` import and 5 excess properties (`layout`, `onSaveIndicator`, `onRemoveIndicator`, `onToggleIndicatorVisibility`, `secondaryLegendExpanded`) passed to `buildChartPriceLegendSnapshot` (fixed `TS2353`).
- `src-tauri-shell/src/database/eod_binary_state.rs`: borrowed `exchange.as_str()` in `#[cfg(test)]` `enumerate_eod_files` at `eod_root.join(...)` and `BinaryStateKey::new(...)` (fixed `E0382` after `discover_database_exchanges` returned `Vec<String>`).

## Checks Run

- `rustfmt --edition 2021 --check` on all 10 modified Rust files (Wave 3A): **PASS** (after formatting 1 trailing comma in `bootstrap.rs:372`).
- `rustfmt --edition 2021 --check src-tauri-shell/src/database/eod_binary_state.rs` (post verification fix): **PASS**.
- `git diff --check` (plan, Wave 3A, Wave 3B): **PASS**.
- Residual grep (`₹`, `en-IN`, `Asia/Kolkata`) across the 5 edited core UI/runner files (Wave 3B): **0 hits**.
- Main checkout (`E:\TA Projects\EOD Charting Platform`) renderer verification:
  - `npm run typecheck:renderer`: **PASS** (exit 0; after test-only `TS2353` fix).
  - Focused Vitest (`formulaScanner.test.ts`, `marketMoversFormattingWave3B.test.tsx`, `ChartPriceLegendOverlay.test.tsx`, `Wave2DialogsExchangeDecoupling.test.tsx`): **PASS** (`4 passed (4)` files, `48 passed (48)` tests).
  - Full `npm run test`: **PASS** (`407 passed | 1 skipped (408)` files, `3253 passed | 1 skipped (3254)` tests, 83.34s).
- Main checkout Rust verification (serially via `scripts/Invoke-EOD-SharedCargo.ps1`, `--offline --locked`, shared root `target/`):
  - `cargo check` (default features): **PASS** (13.53s pre-fix, 9.95s post-fix; **0 warnings**).
  - `cargo check --no-default-features --features custom-protocol`: **PASS** (26.11s, **0 warnings**; run prior to the `#[cfg(test)]`-only `eod_binary_state.rs` borrow fix).
  - Focused `cargo test --lib` across all 9 Wave 3A filters (`dnn_research_export::tests` 5, `watchlists::p2a3_tests` 3, `daily_market_snapshot::tests` 3, `imports::tests::p4b_manual_import_requires_an_explicit_venue_without_a_market_default` 1, `bootstrap::tests::p4b_fresh_schema_and_reopen_preserve_exchange_policy` 1, `app_profile::tests::p4b_new_profile_uses_only_the_compiled_market_default` 1, `symbol_search::tests` 13, `native_scanner::universe::tests` 7, `eod_binary_state::tests` 10 + 1 ignored): **PASS** (`44 passed; 0 failed; 1 ignored; 1880 filtered out`, 0.29s test runtime / 1m 40s compile+link, **0 warnings**).
- GitHub CI on PR `#300` (`414af8b9`): **9 / 9 PASS** (`Rustfmt (all Rust sources)`, `Renderer tests, typecheck, build`, `Cargo check and native scanner tests`, `Dependency advisory report (non-blocking)`, and all 5 `Native check and scanner smoke` targets on Windows/macOS/Linux).
- Manual Windows portable build (`npm run tauri:portable:win`, build `20261220.142854`): **PASS** (`release/tauri-portable-win/EOD Chart Portable/EOD Chart.exe`, SHA-256 `1D7A79FF2325AEA20C16C0C3A031243A61BA513E2E0EF47A180BBEC0DDB2ACED`, 0 Rust warnings; release cache cleaned).

## Remaining Acceptance

- Live on-screen Windows smoke check on portable build `20261220.142854` using non-India (`CRYPTO` / `NASDAQ`) and mixed (`NSE` + `CRYPTO`) databases (not driven automatically; native desktop UI automation is unavailable in this environment). Deferred optional items: F-09, F-10, F-11, F-13, F-14.
