# Wave 4B-1 Multi-Market Decoupling (Calendar Session Cutoff & Index Alias Seams)

Date: 2026-12-20 IST
Branch: `feat/wave4b1-multi-market-decoupling` (off `main @ 4083ab83`, post Wave 4A PR `#301`, ready for PR)
Plan: [Wave 4 Multi-Market Decoupling Roadmap](../plans/2026-12-20_IST_WAVE4_MULTI_MARKET_DECOUPLING_PLAN.md)

## Scope Implemented

- **SDK (`crates/eod-plugin-sdk/src/v1.rs`):**
  - Added `IndexAliasFamilyV1 { canonical: String, symbols: Vec<String> }`.
  - Added default method `ReadOnlyDb::lookup_exchange_session_date(table, exchange, latest, offset)` (returns `Ok(None)`).
  - Added default method `SymbolResolutionProvider::resolve_index_alias_family(exchange, symbol)` (returns `None`).
  - Added default method `ExchangeCalendarProvider::recent_session_cutoff(db, exchange, latest, sessions)` (returns `Ok(None)`).
- **Plugin implementations:**
  - `crates/eod-plugin-india-bhavcopy/src/helpers.rs`: implemented `IndiaExchangeCalendarProvider::recent_session_cutoff`, delegating `"bhavcopy_coverage_v1"` lookup to `ReadOnlyDb::lookup_exchange_session_date`.
  - `crates/eod-plugin-india-ca/src/symbol_resolution.rs`: implemented `IndiaCaPlugin::resolve_index_alias_family` for `"NSE_INDEX"`.
- **Core host & callers:**
  - `src-tauri-shell/src/plugin_host.rs`: added `BackendPluginRegistry::calendar_plugin(exchange)`.
  - `src-tauri-shell/src/database/symbol_search.rs`: removed hardcoded `"bhavcopy_coverage_v1"` SQL query from core; added `is_valid_sql_identifier` + `SqliteSessionLookup` (`ReadOnlyDb` impl rejecting invalid table names) and `session_cutoff_with_registry`. Added unit test `wave4b1_session_cutoff_delegates_to_registered_calendar_provider_for_non_india_exchange`.
  - `src-tauri-shell/src/database/index_aliases.rs`: removed the duplicated `#[cfg(not(feature = "plugin-india-ca"))] const NSE_INDEX_FAMILIES` table (~190 lines) and routed `resolve_index_alias_family` / `nse_index_alias_family` through the registered exchange `SymbolResolutionProvider`. Updated `index_aliases::tests` for both plugin-enabled and lean builds.
  - `src-tauri-shell/src/bhavcopy/{coverage.rs,index_fallback.rs,parsers/csv.rs}`: updated callers to use owned `IndexAliasFamilyV1` (`Vec<String>` / `String`).
- **Decision preserved:** Retained the 1-line read-only BSE `#` fallback in `src-tauri-shell/src/database/eod_data.rs:743-755` for lean-build legacy BSE DBs (`eod_data.rs` untouched).

## Pre-Edit Backups

- Source files: `backups/pre_opencode_changes_20261220_162555_Wave4B1_CalendarIndexAliases`
- Docs: `backups/pre_opencode_changes_20261220_163153_Wave4B1_Docs`

## Checks Run

- `rustfmt --edition 2021 --check` on all 9 modified Rust files: **PASS** (after formatting 2 line wraps in `symbol_search.rs` and `index_aliases.rs`).
- `scripts/Invoke-EOD-SharedCargo.ps1` `cargo check --tests` (default features): **PASS** (42.74s, **0 warnings**).
- `scripts/Invoke-EOD-SharedCargo.ps1` `cargo check --no-default-features --features custom-protocol`: **PASS** (16.24s, **0 warnings**).
- `scripts/Invoke-EOD-SharedCargo.ps1` focused `cargo test --lib` (`symbol_search::tests`, `index_aliases::tests`, `bhavcopy::index_fallback::tests`, `bhavcopy::coverage`, `eod_data::symbol_resolution`, `plugin_host::tests`, `india_plugins::tests`): **PASS** (`65 passed; 0 failed; 1 ignored; 1861 filtered out`, 1.58s test runtime / 1m 24s compile+link, **0 warnings**). Confirmed `wave4b1_session_cutoff_delegates_to_registered_calendar_provider_for_non_india_exchange`, `sl2_recently_traded_uses_the_tenth_coverage_session_per_exchange`, and `index_alias_registry_has_unique_explicit_names` passed.

## Remaining Work

- Push `feat/wave4b1-multi-market-decoupling`, open PR / merge.
- Next roadmap phases: **Wave 4B-2** (`main.rs` background work probe & watchlist URL validation, `plugin_host.rs` generic fail-closed admission) and optional **Wave 4B-3** (`data_feed_host.rs` neutral batch writer, `bootstrap.rs` plugin-owned `bse_security_code` index).
- Note: standalone crate tests were intentionally skipped (all crates compiled and linked via `Invoke-EOD-SharedCargo.ps1`) to avoid generating untracked crate `Cargo.lock` files.
- Live Windows portable smoke check remains open; portable rebuild will be needed after merging Wave 4A/4B-1 to exercise them in the EXE.
