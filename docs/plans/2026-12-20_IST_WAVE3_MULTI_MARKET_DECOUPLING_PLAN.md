# Wave 3 Multi-Market Decoupling Implementation Plan

Date: 2026-12-20 IST  
Baseline commit: `4667d569` (post Wave 1 PR `#298` and Wave 2 PR `#299`)  
Scope: Core Rust backend (`src-tauri-shell/src/`, `crates/eod-plugin-sdk/src/`) and Wave 3 TypeScript IPC contracts (`src/types/desktop.ts`, `src/platform/types.ts`, `src/platform/tauriDesktop.ts`, `src/platform/nativeScanContract.ts`, `src/platform/nativeScannerBridge.ts`)

## 1. Audit Coverage Summary

- **In-scope scanned:**
  - Core Rust backend under `src-tauri-shell/src/` (`exchanges.rs`, `storage_paths.rs`, `database.rs`, `bootstrap.rs`, `symbol_search.rs`, `quotes.rs`, `quotes/bulk_recovery.rs`, `instrument_mutations.rs`, `binary_eod.rs`, `eod_data.rs`, `eod_data/symbol_resolution.rs`, `adjusted_eod.rs`, `eod_binary_state.rs`, `eod_write_journal.rs`, `duplicate_date_repair.rs`, `daily_market_snapshot.rs`, `dnn_research_export.rs`, `watchlists.rs`, `intraday_*.rs`, `imports.rs`, `manual_import_recovery.rs`, `native_scanner/*`, `app_profile.rs`, `plugin_host.rs`, `data_feed_host.rs`, `browser_collector.rs`, `main.rs`, `lib.rs`).
  - Core workspace SDK: `crates/eod-plugin-sdk/src/` (0 India-market hits).
  - Wave 3 IPC contracts: `src/types/desktop.ts`, `src/platform/types.ts`, `src/platform/tauriDesktop.ts`, `src/platform/nativeScanContract.ts`, `src/platform/nativeScannerBridge.ts`.
- **Excluded India-scoped modules:** `crates/eod-plugin-india-bhavcopy/`, `crates/eod-plugin-india-ca/`, `src-tauri-shell/src/bhavcopy/`, `src-tauri-shell/src/india_plugins/`, `src-tauri-shell/src/nifty_history*`, `src-tauri-shell/src/database/{bse_identity_imports,nse_identity_imports,bse_history_repair_acceptance,corporate_action_imports}*`.
- **Clean subsystems verified (no P0/P1 blockers):**
  - Exchange discovery and storage paths (`exchanges.rs`, `storage_paths.rs`): accept arbitrary ASCII uppercase/digit/`_` exchange IDs up to 16 bytes, matching the 16-byte `.eod` header slot.
  - Quotes CRUD / `"ALL"` bulk delete / merge / binary EOD parity (`quotes.rs`, `quotes/bulk_recovery.rs`, `instrument_mutations.rs`, `binary_eod.rs`, `adjusted_eod.rs`, `duplicate_date_repair.rs`): resolve `"ALL"` dynamically via `discover_database_exchanges`.
  - Intraday (`IEOD`) settings, timezone & sessions (`intraday_settings_store.rs`, `intraday_time.rs`): default to `IntradaySettings::neutral(0)` (UTC `+00:00`, `show24Hours`, `00:00`–`00:00` unset sessions, `exchangeTime`, `monday`).
  - Previous-close guard & symbol resolution (`eod_data/symbol_resolution.rs`): pass-through when no provider plugin owns the exchange.

## 2. Prioritized Audit Findings (F-01 through F-14)

> Default builds enable `plugin-india-bhavcopy` and `plugin-india-ca` (`src-tauri-shell/Cargo.toml:52`), so `crate::india_plugins::DEFAULT_EXCHANGE` evaluated to `Some("NSE")` in standard builds.

| ID | Severity | File:Line | Function / Struct | Hardcoded Behavior | Non-India DB Impact | Recommended Fix | Phase |
| --- | --- | --- | --- | --- | --- | --- | --- |
| **F-01** | **P0** | `src-tauri-shell/src/database/dnn_research_export.rs:734-748`, `:449` | `load_export_candidates`, `export_dataset_contents` | SQL hardcodes `WHERE exchange IN ('NSE', 'BSE')` and error `"No NSE/BSE instruments match..."` even though `normalize_export_options` accepts arbitrary exchanges/`all`. | Silently drops all `CRYPTO`/`NASDAQ`/`NYSE`/index symbols; export always fails on non-India DBs. | **Both** — Remove `WHERE exchange IN ('NSE', 'BSE')`, neutralize error text, widen TS `DnnResearchDatasetExchange`. | Wave 3A |
| **F-02** | **P0** | `src-tauri-shell/src/database/watchlists.rs:22-60`, `:677`, `:709` | `is_supported_watchlist_source_exchange`, `with_official_connection`, `map_watchlist_source_meta`, `normalize_watchlist_source_meta` | Under default feature `plugin-india-bhavcopy`, source-linked watchlists allowlist only `NSE`/`BSE` and require `india-bhavcopy` provider. | Rejects writing non-India official watchlists and silently strips `sourceMeta` to `None` when loading them from SQLite. | **Both** — Validate `source_exchange` via `validate_exchange_identifier` in core; gate `require_bhavcopy_provider()` only for India official exchanges; widen TS `WatchlistSourceExchange`. | Wave 3A |
| **F-03** | **P1** | `src-tauri-shell/src/database/daily_market_snapshot.rs:461-468` | `normalize_market_exchange` | `value.unwrap_or("NSE")` silently defaults omitted `exchange` to `"NSE"`. | Calling `get_daily_market_snapshot` without `exchange` on a `CRYPTO`/`NASDAQ` DB returns 0 symbols instead of scanning available exchanges. | **Rust** — Default omitted `exchange` to `"ALL"`. | Wave 3A |
| **F-04** | **P1** | `src-tauri-shell/src/imports.rs:1218-1233` | `manual_import_exchange`, `default_series_for_exchange` | Falls back to `india_plugins::DEFAULT_EXCHANGE` (`Some("NSE")`) when `options.exchange` is `None`/blank, which then triggers `series = Some("EQ")`. | Omitted exchange on manual CSV import silently writes non-India CSV data under `NSE` with `EQ` series. | **Rust** — Require explicit `options.exchange` (remove `DEFAULT_EXCHANGE` fallback); keep `EQ` default strictly for explicit `NSE`. | Wave 3A |
| **F-05** | **P1** | `src-tauri-shell/src/database/bootstrap.rs:217-344`, `:976-981` | `run_migrations`, `seed_default_settings` | Uses `DEFAULT_EXCHANGE` (`"NSE"`) to add `DEFAULT 'NSE'` to `exchange` DDL across 6 tables and seed `settings('default_exchange', 'NSE')` on every new DB. | Newly created non-India DBs persist `default_exchange = 'NSE'` and default `exchange` columns to `'NSE'`. | **Rust** — Stop seeding `default_exchange = 'NSE'` and omit `DEFAULT 'NSE'` on new DBs (existing tables keep original definitions). | Wave 3A |
| **F-06** | **P1** | `src-tauri-shell/src/app_profile.rs:428-429`, `:502` | `migrate_legacy_database_settings_if_needed`, `AppProfileSettingsFile::default` | Initializes `default_exchange` to `DEFAULT_EXCHANGE` (`"NSE"` in default builds). | Fresh profiles and non-India users get `"NSE"` persisted as their profile `defaultExchange`. | **Rust** — Default to `""` and let active DB exchange discovery populate selection. | Wave 3A |
| **F-07** | **P2** | `src-tauri-shell/src/database.rs:1832-1838`, `src-tauri-shell/src/database/symbol_search.rs:167-172`, `:258`, `:873-883` | `SymbolSeriesFilter`, `ListRecentlyTradedSymbolsInput`, `resolve_scoped_series_filter` | Closed India-named enum (`NseEquity`, `NseEq`, `NseEqTradeForTrade`, `NseSme`). `ListRecentlyTradedSymbolsInput` lacks `series_values` (`:258` passes `None`). | Non-India DBs cannot pass generic `seriesValues` to `list_recently_traded_symbols` (unlike `list_symbols`/`search_symbols`). | **Both** — Add optional `series_values: Option<Vec<String>>` to `ListRecentlyTradedSymbolsInput` in Rust + TS; keep `SymbolSeriesFilter` for legacy compat. | Wave 3A |
| **F-08** | **P2** | `src-tauri-shell/src/native_scanner/ast.rs:960`, `:987-997`, `ipc.rs:704-709`, `universe.rs:47-48`, `:74` | `UniverseSourceV1`, `normalize_exchange_identifier` | Keeps `ActiveNseEq`/`ActiveBse` variants alongside generic `ExchangeFilter`; `ast.rs:960` special-cases `"BSE"` for `#` suffix; `universe.rs:74` allows 32-byte exchanges vs 16-byte cap in `exchanges.rs:11`. | Minor length mismatch (>16 bytes accepted by AST/universe then rejected by storage). | **Rust** — Keep compat variants; align `universe.rs` max exchange length to 16 bytes. | Wave 3A |
| **F-09** | **P2** | `src-tauri-shell/src/database/daily_market_snapshot.rs:177-202` | `build_daily_market_snapshot` | Matches `"NSE"` and `"ALL"` to apply `SymbolSeriesFilter::NseEquity`. | Non-NSE rows survive because SQL scopes `NseEquity` to `exchange = 'NSE'`, but core snapshot logic hardcodes an India series preset. | **Rust** — Deferred: accept optional `series_filter`/`series_values` or delegate per-exchange defaults to plugins. | Deferred |
| **F-10** | **P2** | `src-tauri-shell/src/imports.rs:729`, `:841-851`, `:1546-1567` | `detect_source_exchange_hint`, `build_pre_import_context` | Path mismatch guard only inspects `/BSE/` and `/NSE/`; `:729` special-cases `"NSE_INDEX"` for full-file symbol sampling. | Low risk (only triggers if a non-India CSV sits inside a folder literally named `/NSE/` or `/BSE/`). | **Rust** — Deferred: move `/NSE/` & `/BSE/` path hint into India `PreImportHook`; generalize `:729` to `ends_with("_INDEX")`. | Deferred |
| **F-11** | **P2** | `eod_data.rs:753`, `symbol_search.rs:335-351`, `data_feed_host.rs:11-87`, `plugin_host.rs:454-460`, `main.rs:381-409`, `bootstrap.rs:444-448`, `index_aliases.rs:14-207` | Core-to-India plugin coupling | Legacy BSE `#` fallback, `bse_security_code` index, `bhavcopy_coverage_v1` query with calendar fallback, `bhavcopy::ingestion` in `data_feed_host.rs`, `bhavcopy-checkpoint` & `validate_watchlist_fetch_target` in `main.rs`, fallback `NSE_INDEX_FAMILIES`. | None break non-India DBs at runtime (all safely bypass/fallback when exchange != NSE/BSE or table absent). | **Rust** — Documented architectural debt; decouple incrementally outside Wave 3. | Deferred |
| **F-12** | **P2** | `src-tauri-shell/src/database/eod_binary_state.rs:15-16`, `:1058-1074` | `SUPPORTED_EXCHANGES`, `enumerate_eod_files` | `#[cfg(test)]` helper hardcodes `["NSE", "BSE", "NSE_INDEX", "BSE_INDEX"]`. | Zero production impact, but test census helper skips non-India exchanges. | **Rust** — Replace with `super::exchanges::discover_database_exchanges(None, Some(database_folder))?`. | Wave 3A |
| **F-13** | **P3** | `src-tauri-shell/src/browser_collector.rs:1-630` | WebView2 browser collector | Window title and ~25 error messages hardcode `"BSE"`. | Cosmetic only. | **Rust** — Parameterize collector label if reused by non-India plugins. | Deferred |
| **F-14** | **P3** | `intraday_time.rs:455-490`, `intraday_settings_store.rs:57`, `intraday_store.rs:31`, `eod_write_journal.rs:18-19`, `duplicate_date_repair.rs:2` | Comments / error examples / journal constants | Example strings (`+05:30`, `09:15`) and persisted journal path/schema constants (`bhavcopy_recovery`, `eod-bhavcopy-recovery-v1`). | Non-behavioral; do not rename on-disk journal constants without migration. | **None / Cosmetic** — Leave on-disk constants intact. | Deferred |

## 3. IPC Contract Alignment Matrix

| TS Contract Item & Location | Exact Rust Counterpart | Alignment Status | Wave 3 Action |
| --- | --- | --- | --- |
| `SymbolExchangeFilter` (`src/types/desktop.ts:34`, `src/platform/types.ts:201`) | `Option<String>` / `String` (`database.rs:1844,1858`, `daily_market_snapshot.rs:37`) | TS-safe now (already wide) | No TS change needed; Rust F-03 defaults omitted `exchange` to `"ALL"`. |
| `DnnResearchDatasetExchange` (`src/types/desktop.ts:2763`, `src/platform/types.ts:215`) | `DnnResearchDatasetExportInput.exchange: Option<String>` (`dnn_research_export.rs:743,875`) | Needs Rust + TS together | Wave 3A: remove SQL filter in Rust + widen TS to `'all' \| (string & {})`. |
| `WatchlistSourceExchange` (`src/types/desktop.ts:70`, `src/platform/types.ts:249`) | `WatchlistSourceMeta.source_exchange: String` (`database.rs:440`, `watchlists.rs:22-35`) | Needs Rust + TS together | Wave 3A: validate generically in Rust + widen TS to `'NSE' \| 'BSE' \| (string & {})`. |
| `SymbolSeriesFilter` (`src/types/desktop.ts:63`, `src/platform/types.ts:202`) | `enum SymbolSeriesFilter` (`database.rs:1832-1838`) | Keep India-scoped as-is (compat) | Do not widen closed serde enum; prefer `seriesValues?: string[]`. |
| `ListRecentlyTradedSymbolsInput` (`src/types/desktop.ts:37-43`) | `struct ListRecentlyTradedSymbolsInput` (`symbol_search.rs:167-172`) | Needs Rust + TS together | Wave 3A: add optional `series_values` / `seriesValues` on both sides. |
| `NativeActiveNseEqUniverseV1` / `NativeActiveBseUniverseV1` / `NativeExchangeFilterUniverseV1` (`src/platform/nativeScanContract.ts:409-428`, `src/platform/nativeScannerBridge.ts:145-146`) | `UniverseSourceV1` (`native_scanner/ast.rs:987-1060`, `ipc.rs:704-709`, `universe.rs:47-58`) | Keep India-scoped as-is (compat) | Leave compat aliases intact; align `universe.rs` exchange max length to 16 bytes in Wave 3A. |
| `QuoteDateListInput` / `QuoteDeleteDateInput` / `ImportOptions` (`src/types/desktop.ts:2343,2828,2834`) | `QuoteDateListInput`, `DeleteQuoteDateInput`, `ImportOptionsInput` (`database.rs`, `imports.rs`) | TS-safe now (already wide) | Renderer callers already pass explicit `effectiveExchange` in `ImportCsvDialog.tsx`. |
| `AppProfileSettingsPayload.defaultExchange` (`src/types/desktop.ts:2690,2707`) | `AppProfileSettingsPayload.default_exchange: String` (`app_profile.rs:58,77`) | TS-safe now (already wide) | `SettingsDialog.tsx` and `pluginHost.ts` already handle empty `""`; Rust F-06 changes default to `""`. |
| Corporate Actions, Official Source Health/URLs, NSE/BSE Identity Sync, Official Holiday Preview (`src/types/desktop.ts:780,786,1465,1502,1545,2569`) | India plugin commands (`plugin-india-ca`, `plugin-india-bhavcopy`) | Keep India-scoped as-is | Untouched. |

## 4. Execution Split

### Wave 3A — Rust Core Decoupling + Coordinated IPC Contracts
Files (10 Rust + 1 TS):
1. `src-tauri-shell/src/database/dnn_research_export.rs` (F-01)
2. `src-tauri-shell/src/database/watchlists.rs` (F-02)
3. `src-tauri-shell/src/database/daily_market_snapshot.rs` (F-03)
4. `src-tauri-shell/src/imports.rs` (F-04)
5. `src-tauri-shell/src/database/bootstrap.rs` (F-05)
6. `src-tauri-shell/src/app_profile.rs` (F-06)
7. `src-tauri-shell/src/india_plugins.rs` (remove unused `DEFAULT_EXCHANGE`)
8. `src-tauri-shell/src/database/symbol_search.rs` (F-07)
9. `src-tauri-shell/src/native_scanner/universe.rs` (F-08)
10. `src-tauri-shell/src/database/eod_binary_state.rs` (F-12)
11. `src/types/desktop.ts` (F-01, F-02, F-07 IPC contract widening)

### Wave 3B — Renderer Polish & Neutral Formatting (Follow-up)
- Replace hardcoded `₹` / `'en-IN'` formatting in shared non-India-plugin components using `resolveExchangeProfile`:
  - `src/features/marketMovers/MarketMoverRow.tsx`
  - `src/features/marketMovers/MarketMoversFullView.tsx`
  - `src/features/marketMovers/MarketMoversPanel.tsx`
  - `src/components/ChartPriceLegendOverlay.tsx` (change fallback `volumeUnitScheme` / `numberLocale` from `"indian"` / `"en-IN"` to `"metric"` / `"en-US"`)
- Review `src/engine/Renderer.ts`, `src/features/alerts/eodAlerts.ts`, `src/features/autoDraw/toDrawings.ts`, `src/features/scanner/dailyScan.ts`, and `src/plugins/scanner/dailyMarketScanners.ts` carefully (only touch where parity/snapshot tests remain safe and explicit).
- Replace remaining India-specific neutral placeholders/copy where non-plugin UI shows them, and handle empty `defaultExchange` cleanly via `listExchanges()`.
- Keep India-scoped plugin contracts (`src/plugins/india-ca/**`, `src/plugins/india-bhavcopy/**`, `OfficialSource*`, `OfficialHoliday*`, `Nse*`/`Bse*` identity sync) untouched.

## 5. Verification Plan

- **In linked worktree (no `target/` or `node_modules/`):**
  - `rustfmt --edition 2021 --check <10 changed Rust files>` (mandatory pre-publication gate).
  - `git diff --check` and full `git diff` review.
  - Under BUILD-01, do **not** run `cargo test`/`cargo check`/`cargo build` inside a linked worktree without a shared root `target/`.
- **In main checkout (`E:\TA Projects\EOD Charting Platform`) or GitHub CI:**
  - Focused Rust tests via `scripts/Invoke-EOD-SharedCargo.ps1`:
    - `dnn_research_export::tests`
    - `watchlists::p2a3_tests`
    - `daily_market_snapshot::tests`
    - `imports::tests::p4b_manual_import_requires_an_explicit_venue_without_a_market_default`
    - `bootstrap::tests::p4b_fresh_schema_and_reopen_preserve_exchange_policy`
    - `app_profile::tests::p4b_new_profile_uses_only_the_compiled_market_default`
    - `symbol_search::tests` (`sl2_recently_traded_*`)
    - `native_scanner::universe::tests`
    - `eod_binary_state::tests`
  - Renderer checks: `npm run typecheck:renderer` and focused Vitest suites (plus full checks on PR).
  - Manual Windows portable rebuild and smoke check on non-India (`CRYPTO` / `NASDAQ`) and mixed (`NSE` + `CRYPTO`) databases.
