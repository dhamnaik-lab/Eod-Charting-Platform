# Bound C design note: E-05, B-07, H-02 (step C1, 5 December 2026, 14:20 IST)

Model for this note: `claude-opus-5.5`, High. Base: `main` `2599f7a`. Read-only work: no code, no database writes. Facts below come from the current source and from read-only counts on the Bound B rehearsal copy of `EOD DATABASE` (`tmp/fixtures/boundB/rehearsal/EOD DATABASE COPY`). Findings: `tmp/audit-20261203/findings/AUDIT_FINDINGS_20261203.json`. Parent plan: [remaining implementation plan](2026-12-05_IST_REMAINING_IMPLEMENTATION_PLAN.md), Bound C.

## Owner decisions needed (one yes covers all four)

| # | Decision | Recommended |
|---|---|---|
| 1 | E-05: stop the TypeScript scan and the alert scan when the database changes, and throw away their output. Alert rules and history stay shared by all databases, as today | Yes |
| 2 | B-07: "Revoke approval" deletes the approved `corporate_actions` row and returns every linked import to review (`NEEDS_REVIEW`). It saves a full copy of the row first. You type `REVOKE` and a reason | Yes |
| 3 | H-02: move 34 database and file commands off the main thread, leave 24 alone, and run the 16 write commands one at a time. The 15 s wait stays | Yes |
| 4 | C5: no code. A6 found missing Rights terms (395 of 409), which is data, not a bug | Skip C5 |

## E-05: scans bound to one database (C2, `claude-sonnet-5.5` High)

**Today.** In `src/components/ScannerWindow.tsx`, the formula scan (`handleRunFormula`) and the native scan cancel when the active database changes. The default TypeScript scan (`handleRun`, non-native branch) and the alert scan (`handleRunAlertScan`) do not. After a switch they keep reading bars from the new database for targets from the old one, then write alert triggers and history to the app settings. `getEodData` in `src/plugins/scanner/scannerRunner.ts` gets no `databasePath`. That field is only a renderer cache key (`src/platform/tauriDesktop.ts` strips it before the backend call), so a cached read can also come from the wrong database.

**Change.**
- Use the formula-scan pattern for both paths: capture `scanDatabasePath`, subscribe to `useChartStore`, set `databaseChanged`, and add it to `shouldCancel`.
- After the run, if the database changed: no `setResults`, no `setAlertTriggers`, and no `writeAppSettings` for alert rules or history. Status: "Scan cancelled because the active database changed."
- Guard `onResultChunk` in the TypeScript branch the same way the native branch is guarded.
- Pass `databasePath` into both `api.getEodData` calls in `scannerRunner.ts` (cache key only; no backend change).
- Make the existing guard `useEffect` (around line 471) apply to every run, not only native ones.

**Not changed.** The alert dedupe key and the app-wide alert store stay as they are. Binding alert history to a database is a separate design.

**Risk.** Low. Renderer only. No database write.

**Tests.**
- Vitest for the TypeScript scan and the alert scan: switch the database mid-run. Expect the cancel message, no result rows, and no `writeAppSettings` call.
- A runner test that `getEodData` receives `databasePath`.
- Desktop check on `New Database` and `EOD DATABASE`: start a TypeScript scan on a large universe, switch the database, and see the cancel message. Alert history must be unchanged (read the app settings before and after; read-only).

## B-07: revoke an approved corporate action (C3, `claude-opus-5.5` High)

**What approval writes today** (`approve_corporate_action_import_without_transaction` in `src-tauri-shell/src/database/corporate_action_imports.rs`, and `record_price_adjustment_action_with_basis` in `instrument_mutations.rs`):
1. One row in `corporate_actions` holding the factor. Or no new row, when the import links to an existing equal action.
2. The import row: `review_status='APPROVED'`, `approved_corporate_action_id`, `approved_at`.
3. Sometimes a `corporate_action_import_decisions` row (exceptional approvals) and an `instrument_isin_history` evidence row.

Adjusted prices are computed from `corporate_actions` when data is read. Raw `.eod` files never change.

**Counts in `EOD DATABASE` (copy, read-only):** 16,426 actions (16,290 `NSE_API`, 132 `BSE_API`, 4 `OFFICIAL_CSV`, 0 manual); 16,471 approved imports; 45 actions linked by more than one import; 355,650 scan-result rows point at actions. Foreign keys are ON (`configure_database_connection`), so a delete must first clear both links (`corporate_action_imports.approved_corporate_action_id` and `corporate_action_scan_results.corporate_action_id`).

**Behaviour.**
- Corporate Actions, the "Recent approved actions" table (`src/components/DatabaseToolsDialogs.tsx`, around line 7969): a "Revoke…" button on each row.
- Read-only preview: symbol, exchange, type, ex-date, factor, the linked import IDs, and the number of bars before the ex-date whose adjusted price changes.
- You type `REVOKE` and a reason, then confirm.
- After commit, the existing database-changed event refreshes charts and caches, as approve does.

**Backend.**
- New commands `preview_corporate_action_revocation` (read-only) and `revoke_corporate_action_approval`. Both are async with `spawn_blocking`, check `expectedDatabasePath`, and take the same manual price-store permit as approve.
- One transaction:
  1. Re-read the row; refuse if it differs from the preview.
  2. Save the full row and the linked import IDs in a new table `corporate_action_revocations` (id, corporate_action_id, row_json, linked_import_ids, reason, revoked_at).
  3. For each linked import, add a decision `APPROVAL_REVOKED` with the reason, then set `approved_corporate_action_id=NULL`, `approved_at=NULL`, `review_status='NEEDS_REVIEW'`.
  4. Set `corporate_action_scan_results.corporate_action_id=NULL` for that ID.
  5. Delete the `corporate_actions` row.
  6. Check `PRAGMA foreign_key_check`, then commit.
- Add `APPROVAL_REVOKED` to the forbidden list in `has_forbidden_decision` (`corporate_action_imports/auto_approval.rs`, the `decision_type IN (...)` query) and to its test list `FORBIDDEN_DECISION_TYPES`, so only an explicit Approve can approve the import again. Normal Approve re-runs every check.
- Kept: evidence rows, ISIN history, chain proofs, and scan rows (only their link is cleared). Raw `.eod` files are untouched.
- Schema: one additive `CREATE TABLE IF NOT EXISTS`. No existing table changes.

**Risk.** Medium to high, because it changes adjusted prices. The safeguards: typed confirm, a preview fingerprint, one transaction, a full copy of the row, and no auto re-approval. To undo a revoke, approve again (all checks re-run). Back up the database before using Revoke on `EOD DATABASE`.

**Tests (Rust).**
- Revoke an import-created action. Revoke an action linked by two imports.
- Refuse when: the database does not match, the preview is stale, the price store is busy, or the action is unknown.
- After revoke: `foreign_key_check` is empty, and the revocation row holds the whole action.
- Approve again after revoke creates a new row. Auto-approval refuses a revoked import.

**Tests (Vitest).** Revoke stays disabled until `REVOKE` and a reason are typed.

**Desktop check on `New Database`** (a write; named again before it runs): approve one action and see the adjusted chart change, revoke it and see the chart return, then approve it again.

## H-02: commands off the main thread (C4, `claude-opus-5.5` High)

**Today.** 153 Tauri commands; 58 are not `async`, so they run on the main (window) thread. A write waits up to 15 s (`busy_timeout`, `bootstrap.rs`) while Bhavcopy or an import holds the write lock, and the window freezes for that time.

**Move (34): `pub async fn` with `tauri::async_runtime::spawn_blocking`, the pattern approve already uses.** The renderer does not change, because `invoke` is already async.
- Writes (16): `set_setting`, `save_layout`, `delete_layout`, `create_watchlist`, `rename_watchlist`, `delete_watchlist`, `add_to_watchlist`, `remove_from_watchlist`, `add_market_holiday`, `delete_market_holiday`, `upsert_holiday_source_url`, `apply_official_exchange_holidays`, `apply_official_holiday_csv`, `save_bhavcopy_settings`, `record_official_source_candidate_decision`, `save_official_source_urls_reviewed`.
- Reads (16): `get_setting`, `get_saved_layouts`, `load_layout`, `get_watchlists`, `list_quotes`, `list_market_holidays`, `list_official_exchange_holiday_snapshots`, `list_official_exchange_holidays`, `list_holiday_source_registry`, `get_holiday_calendar_view`, `preview_official_holiday_csv`, `get_bhavcopy_settings`, `list_official_source_history`, `get_official_source_configuration_authority`, `list_manual_import_recovery_history`, `get_latest_manual_import_recovery`.
- File reads (2): `get_binary_eod_status`, `preview_csv`.

**Leave (24).**
- Native file dialogs, which must stay on the main thread (7): `pick_app_profile_directory`, `pick_csv_files`, `save_text_export`, `save_chart_image`, `pick_plugin_data_file`, `pick_plugin_output_directory`, `install_external_plugin_package`.
- Cancel flags (5): `cancel_bse_price_history_download`, `cancel_bhavcopy_batch`, `cancel_official_corporate_action_fetch`, `cancel_daily_market_snapshot`, `cancel_native_eod_scan`.
- Small profile or plugin files and session state (12): `get_bhavcopy_default_templates`, `get_app_profile_settings`, `save_app_profile_settings`, `read_plugin_text_file`, `list_external_plugins`, `read_external_plugin_module`, `uninstall_external_plugin`, `close_database`, `remove_recent_database`, and the three `*_native_numeric_history_v2` commands.

**Write order.** On the main thread, writes ran one at a time. On worker threads, two could overlap. The workspace autosave already has a one-at-a-time queue (`src/features/workspace/workspaceAutosaveQueue.ts`); fast watchlist or holiday edits do not. Add one backend lock that the 16 write commands hold for their whole run.

**Not changed.** The 15 s `busy_timeout` stays: a shorter one would make saves fail during a download. The cached-connection mutex stays; only the waiting moves off the window thread.

**Risk.** Medium. The change is mechanical, but it touches many commands. The lock keeps writes in order. Commands that hold the `cached` connection mutex keep doing so.

**Tests.**
- Existing Rust tests for the touched modules.
- A Rust test that the write lock serialises two `set_setting` calls.
- `cargo check`, rustfmt, and full Vitest `--dir src`.
- Desktop check on `New Database`: during a long Bhavcopy Date Range download, change a setting, save a layout and add a watchlist symbol. The window keeps drawing (screenshots with a running clock), and each change is saved (read-only reads afterwards).

## PRs, build and order

| Order | Work | PR | Model |
|---|---|---|---|
| 1 | C2 (E-05) | PR 1, with C4 | `claude-sonnet-5.5` High |
| 2 | C3 (B-07) | PR 2, alone | `claude-opus-5.5` High |
| 3 | C4 (H-02) | PR 1 | `claude-opus-5.5` High |
| 4 | C6: tests, one rebuild, desktop checks on `New Database`, both PRs, merge | | `claude-sonnet-5.5` Medium |

Each code step backs up its files first (`scripts/create-project-backup.ps1`, run with `-ExecutionPolicy Bypass` because the script policy blocks a direct call) and runs one Rust build at a time through `scripts/Invoke-EOD-SharedCargo.ps1`. If credits run short, stop after C2 and C3: they close the two data-mixing and data-fix gaps. C4 only stops the window from freezing.
