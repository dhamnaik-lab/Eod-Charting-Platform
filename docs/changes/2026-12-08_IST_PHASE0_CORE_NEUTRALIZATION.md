# Phase 0 Core Neutralization (P0-A, P0-B1, P0-A2) — Local Validation PASS

- **IST timestamp:** 2026-12-08 14:29 (UTC+05:30)
- **Workstream:** EOD Charting Platform (`E:\TA Projects\EOD Charting Platform`)
- **Base commit:** `main@093e2134534e7b37febbaa4212fe3d948bf332a5` (pre-existing dirty `src-tauri-shell/gen/build-info.json` preserved)

## Summary of Bounded Changes
1. **P0-A (Windows NTFS deletion fix & dead plumbing):** added `eod_adjusted` to `managed_root_entry` in `src-tauri-shell/src/database/database_deletion/windows.rs` with directory + file/junction rejection tests in `tests.rs`; removed unreachable `MENU_SET_LAYOUT_TILE_H/V/GRID` menu handlers in `src-tauri-shell/src/main.rs`; removed dead `set_price_storage_mode` from `MUTATING_EOD_COMMANDS` in `src/platform/tauriDesktop.ts`.
2. **P0-B1 (Layering & renderer hoist):** hoisted `ScannerFormulaPanel` to module scope in `src/components/ScannerWindow.tsx`; moved `MAX_WINDOW_BARS`, `ValidatedEodFile`, `open_validated`, and `validate_identity` from `native_scanner/reader.rs` into `database/binary_eod.rs` (eliminating all `database -> native_scanner` imports); renamed `PriceStoreOperationKind::BhavcopyWrite` to `BatchIngestionWrite`.
3. **P0-A2 (Dynamic multi-market core queries):** added `src-tauri-shell/src/database/exchanges.rs` (`validate_exchange_identifier`, `discover_database_exchanges`, `list_exchanges` registered in `main.rs`); neutralized hardcoded NSE/BSE exchange lists in `quotes.rs`, `quotes/bulk_recovery.rs`, `duplicate_date_repair.rs`, `daily_market_snapshot.rs`, and `symbol_search.rs` (adding generic `series_values` support while preserving existing NSE/BSE behavior, raw `.eod` immutability, and quote-only deletion).

## Validation Evidence
- `rustfmt --edition 2021 --check` on all modified/created Rust files: **PASS**.
- Shared Cargo (`scripts/Invoke-EOD-SharedCargo.ps1`, `--offline --locked`): `check` **PASS**; `database_deletion` **PASS**; `price_store_operation_lock` **9/9 PASS**; `native_scanner::reader` **10/10 PASS**; `binary_eod` **35/35 PASS (1 ignored)**; `exchanges` **8/8 PASS**; `duplicate_date_repair` **6/6 PASS**; `daily_market_snapshot` **3/3 PASS**; `symbol_search` **7/7 PASS**; `bhavcopy::` **222/222 PASS (5 ignored)**; `quotes` rerun: **test result: ok. 37 passed; 0 failed; 0 ignored; 0 measured; 1618 filtered out; finished in 0.94s**.
- Renderer: `npm.cmd run typecheck:renderer` **PASS**; `npx.cmd vitest run --exclude "tmp/**"` **319 passed / 1 skipped files (2,392 passed / 1 skipped tests)**; `npm.cmd run build:renderer` **PASS**.
- Not run: portable Windows rebuild, live desktop smoke test, and GitHub CI.

## Backups & Rollback
- Pre-edit backups: `backups/pre_opencode_changes_20261208_123603_p0a-cleanup`, `backups/pre_opencode_changes_20261208_130207_p0b1-layering`, `backups/pre_opencode_changes_20261208_140618_p0a2-dynamic-exchanges`, `backups/pre_opencode_changes_20261208_142910_p0a2-fix-and-docs`.
- Rollback: restore modified files from backups and remove `src-tauri-shell/src/database/exchanges.rs`.
