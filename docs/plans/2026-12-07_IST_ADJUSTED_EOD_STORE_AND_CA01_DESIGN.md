# Derived Adjusted `.eod` Store, Default-Adjusted Charts, and CA-01 Native Scanner Design Plan (7 December 2026, IST)

**Baseline:** `main@4cfcb48` (PR #190 merged; Windows portable `FF01F244...0DD9` built).
**Canonical Basis (Owner Locked):** **Option A — `Split + Bonus + Demerger + Rights`** (`split_bonus_demerger_rights_v1`).
**Status:** **Phase 1 merged at `main@3b7d4df`** ([PR #191](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/191), 9/9 CI PASS); **Phase 2 merged at `main@db43c26`** ([PR #192](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/192), 9/9 CI PASS); **Phase 3 (`CA-01 HOLD` lift) implemented, verified, built (`EOD Chart.exe` SHA-256 `556704FA008F6115A0C89FE3A916F04628D93343FBD0E142B26F6CA4087B2CAA`), and Phase 1+2+3 isolated desktop acceptance PASS** on `feat/adjusted-eod-store-phase3` (ready to commit/PR).

## 1. Goal & Non-Negotiables

Add a sibling derived **`eod_adjusted/`** binary price store alongside the existing raw **`eod_data/`** store so that:
1. **External research & backtesting** tools can read pre-adjusted binary `.eod` files directly without recomputing corporate-action math.
2. **Charts open Adjusted by default** at fast native read speed, while switching to **Raw** reads `eod_data/` directly.
3. **Native Rust Scanner (`CA-01`)** can run adjusted scans at full native speed without recalculating corporate adjustments on every symbol per scan.

**Hard preservation guarantees:**
- `<db>/eod_data/` stays **100% immutable** with respect to Corporate Actions: Bhavcopy incremental append durability, recovery journal replay, Manual Import, Quote Editor, and Corporate Action Approve/Revoke continue to target raw data and SQLite only.
- **No silent stale prices:** every read from `eod_adjusted/` checks per-symbol freshness and basis equality in SQLite and fails closed to on-the-fly computation (`eod_data.rs`) or TypeScript fallback if missing, stale, or mismatched.
- Existing `eod_data.rs` adjustment math (including `LEGACY_MUTATED` exclusion, `SPLIT`/`BONUS`/`DEMERGER`/`RIGHTS`/`DIVIDEND` factors, `adjust_volume`, `round_price`, `recompute_prev_close`, and `guard_index_previous_close`) remains the sole authoritative formula.

## 2. Storage Layout & Canonical Basis

### Directory layout
- Raw store (unchanged): `<db>/eod_data/<EXCHANGE>/<SYMBOL>.eod` (referenced in [binary_eod.rs](../../src-tauri-shell/src/database/binary_eod.rs))
- Derived adjusted store (new): `<db>/eod_adjusted/<EXCHANGE>/<CURRENT_SYMBOL>.eod`
- Uses the exact same binary `.eod` file format as `eod_data/` so external tools and internal binary `.eod` readers work without format translation.
- Every write to `eod_adjusted/` uses a complete, synced temporary file + atomic rename/replace (never in-place mutation).

### Recommended canonical basis
- **Recommended default:** **`Split + Bonus + Demerger + Rights`** (`adjusted = true`, `include_rights_adjustments = true`, `include_dividend_adjustments = false`).
  - Eliminates price cliffs from Splits, Bonuses, Demergers, and Rights issues for technical analysis and backtesting while keeping Cash Dividends selectable on the fly.
  - Alternative bases if preferred by owner before Phase 1: `Split + Bonus + Demerger` only, or `Split + Bonus + Demerger + Rights + Dividends` (total return).
- The chosen basis is persisted explicitly in database/sync metadata (`basis_key`) so readers never guess which toggles were baked into `eod_adjusted/`.
- **Authoritative generation pipeline:** Reuse the existing [eod_data.rs](../../src-tauri-shell/src/database/eod_data.rs) pipeline (`resolve_instrument_context` -> `load_unified_price_rows` -> `apply_corporate_adjustments` -> `guard_index_previous_close`), capturing full symbol-rename/predecessor history under `<CURRENT_SYMBOL>.eod` and matching chart numbers 1:1.

## 3. Incremental Sync & Fail-Closed Staleness Guard

### Additive SQLite tracking
Add an additive table `adjusted_eod_sync_state` (initialized idempotently in database bootstrap):
- Key: `(exchange, symbol)`
- Columns: `basis_key`, `raw_fingerprint`, `ca_fingerprint`, `synced_at_utc`, `bar_count`, `last_trade_date`
- All sync mutations acquire the database/price-store lease already used by Bhavcopy, Corporate Actions, Manual Import, and Quote Editor.

### Incremental update triggers
1. **Corporate Action Approve / Revoke / Manual Import / Quote Edit or Delete:** Regenerate only the affected symbol(s) in `eod_adjusted/`. If an instrument was renamed or deleted/deactivated, remove obsolete `eod_adjusted` symbol files and sync state cleanly.
2. **Bhavcopy batch import:** After raw `.eod` commits succeed, incrementally regenerate only the touched symbols from that batch (when no historical CA changed, appending/updating latest bars keeps factor `1.0`).
3. **Database Tools → Sync / Rebuild Adjusted EOD (manual UI + IPC):**
   - Shows status counts (`synced`, `stale`, `missing`, `basis_key`).
   - Supports **Incremental Sync** (only stale/missing symbols) and **Full Rebuild** (regenerates all active instruments cleanly).

### Fail-closed read contract
- **Fast path eligible:** `adjusted == true`, `include_dividend_adjustments` and `include_rights_adjustments` match the stored `basis_key`, `eod_adjusted/<EXCHANGE>/<SYMBOL>.eod` exists, and its `adjusted_eod_sync_state` row matches the current raw fingerprint + approved CA fingerprint.
- **Fallback (non-canonical or stale):**
  - **Charts:** Transparently compute on the fly from `eod_data/` + SQLite via `apply_corporate_adjustments` in [eod_data.rs](../../src-tauri-shell/src/database/eod_data.rs) (e.g., when user toggles Dividends ON if Dividends are not in the canonical basis, or if a symbol is temporarily unsynced).
  - **Native Rust Scanner:** Reject/fail closed cleanly (falling back to TypeScript or returning a clear unsynced diagnostic) rather than scanning stale data.

## 4. Three-Phase Rollout Plan

### Phase 1 — Derived `eod_adjusted/` Store & Incremental Sync (Backend + Tools UI)
- Add `storage_paths` helper for `eod_adjusted`, additive `adjusted_eod_sync_state` table, per-symbol incremental sync engine, atomic `.eod` writer, and obsolete-file cleanup on rename/delete.
- Hook incremental post-commit sync into Corporate Actions Approve/Revoke, Quote Edit/Delete, Manual Import, and Bhavcopy ingestion (preserving raw durability if an adjusted sync fails—log warning and leave symbol marked stale so fail-closed fallback remains safe).
- Add off-thread Tauri IPC commands + Database Tools UI controls for status, incremental sync, and full rebuild.
- **Verification:** Rust unit/integration tests proving 1:1 bar equality between `eod_adjusted/` files and on-the-fly `eod_data.rs` across Splits, Bonuses, Demergers, Rights, Renames, Revokes, Quote Edits, and Bhavcopy appends.

### Phase 2 — Chart Fast-Path Reader & Default-Adjusted Startup
- Wire [eod_data.rs](../../src-tauri-shell/src/database/eod_data.rs) (`load_eod_data_for_folder` / history pagination) to serve `eod_adjusted/` directly when canonical + fresh, with automatic fallback to on-the-fly `apply_corporate_adjustments` when non-canonical (e.g., Dividends toggled) or stale.
- Update default chart store state in [chartStore.ts](../../src/store/chartStore.ts) (`adjustedMode: true`, `includeRightsAdjustments: true`, `includeDividendAdjustments: false` matching the canonical basis) while keeping [chartRuntimeController.ts](../../src/features/workspace/chartRuntimeController.ts) and [chartSnapshotHydrationService.ts](../../src/features/workspace/chartSnapshotHydrationService.ts) Raw/Adjusted toggles intact.
- Preserve existing saved workspace layouts cleanly (`Adjusted` / `Raw` toggle behavior).
- **Verification:** Rust fast-path vs fallback parity tests, renderer typecheck, chart workspace Vitest suite, and desktop visual/smoke verification.

### Phase 3 — Lift `CA-01 HOLD` in Native Rust Scanner
- Update [database_source.rs](../../src-tauri-shell/src/native_scanner/database_source.rs) and `native_scanner/{ast,ipc,scan}.rs` + `src/plugins/scanner/nativeScannerRun.ts` + Scanner UI result badge (`"Adjusted prices"` vs `"Raw prices"`):
  - When scanning in canonical Adjusted mode and targets are fresh in `eod_adjusted/`, `ReadOnlyDatabaseSource::load_bars` reads `<db>/eod_adjusted/` directly at full multi-worker native speed (zero per-bar recomputation).
  - Non-canonical toggle combinations (e.g., Dividends toggled if outside canonical basis) or stale/unsynced databases fail closed cleanly to TypeScript fallback (never silently fall back to raw prices).
- **Verification:** Cross-language TS vs Rust adjusted parity fixtures, stale-adjusted fail-closed tests, DB-switch ABA guard tests, and full `rustfmt` / `native_scanner::` / Vitest checks.

## 5. Risks & Mitigations

| Risk | Mitigation |
|---|---|
| ~2× disk footprint for `.eod` files | Compact binary `.eod` format; opt-in/clear status size readout in Database Tools; raw `eod_data/` stays authoritative. |
| Stale adjusted file after crash or external DB copy | Per-symbol `(raw_fingerprint, ca_fingerprint, basis_key)` check fails closed to on-the-fly computation until synced. |
| Rename/merge leaving orphan `eod_adjusted` files | Sync step prunes stale symbol files when predecessor/merge lineage changes or symbols are removed. |
| Non-canonical toggle mismatch (e.g., Dividends ON) | Basis mismatch bypasses `eod_adjusted/` and computes directly from `eod_data/` + SQLite. |
| Regression in existing Bhavcopy/CA durability | `eod_adjusted/` writes run only after raw `.eod` + SQLite commit; adjusted write failure never rolls back or mutates raw `.eod`. |

## 6. Decision Status & Next Milestones

1. **Canonical basis (`eod_adjusted/`):** **Option A (`Split + Bonus + Demerger + Rights`)** locked by owner (7 December 2026 IST).
2. **Phase 1 ([PR #191](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/191)):** Merged to `main@3b7d4df` after 9/9 CI PASS (`adjusted_eod.rs`, `storage_paths.rs`, `bootstrap.rs`, `eod_data.rs`, post-commit hooks, and `BinaryEodParityDialog.tsx` UI).
3. **Phase 2 ([PR #192](https://github.com/dhamnaik-lab/Eod-Charting-Platform/pull/192)):** Merged to `main@db43c26` after 9/9 CI PASS (`try_read_fresh_adjusted_price_rows`, `read_chart_data` fast path with fail-closed fallback, `chartStore.ts` Option A startup defaults, and parity/fallback/default unit tests).
4. **Phase 3 (`feat/adjusted-eod-store-phase3` off `main@db43c26`):** Implemented, unit/parity verified (`rustfmt` 12/12, BUILD-01 `cargo check` 0 warnings, `native_scanner::` 160/160, `adjusted_eod::` 7/7, `eod_data::` 38/38 + 3 ignored, typecheck, focused Vitest 46/46 + 1 skipped), portable Windows bundle built (`556704FA008F6115A0C89FE3A916F04628D93343FBD0E142B26F6CA4087B2CAA`, 0 Rust warnings), and **isolated Phase 1+2+3 WebView2 CDP desktop acceptance PASS** (startup `2,147 ms`, `adjustedBasisKey: "split_bonus_demerger_rights_v1"`, Phase 2 default-Adjusted / Raw toggle / Dividends ON fallback, Phase 1 `eod_adjusted/` Sync `26ms` & Rebuild `24ms` with raw `eod_data/` SHA-256 unchanged, Phase 3 uninitialized + stale fail-closed TS fallback, synced native Adjusted & Raw scans, dynamic `"Adjusted prices"` / `"Raw prices"` badges + Custom Formula `"Raw prices"`, Show-on-Chart alignment, 0 console errors, 0 JS exceptions, clean exit); awaiting approval to commit, push, open PR, and verify 9/9 CI before merging.

See also: [Native Scanner Roadmap](2026-11-21_NATIVE_SCANNER_RETIREMENT_READINESS.md) · [HANDOFF.md](../../HANDOFF.md).
