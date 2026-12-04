# Wave 6a: approval gates and locks (4 December 2026, IST)

Branch `fix/wave6a-approval-gates-20261204` from `main` `0ce7260`. Findings: AUD-B-01, AUD-B-02, AUD-B-03 (all Medium). Owner approved the 6a/6b split and the removal of the automatic approval command (4 December 2026, about 12:30 IST).

## Read-only check before the change (`EOD DATABASE`, 12:25 IST)

- 46,794 imports: 16,471 APPROVED, 15,569 CLOSED_INFORMATIONAL, 6,056 PENDING, 5,538 UNRESOLVED, 2,911 NEEDS_REVIEW, 187 UNSUPPORTED, 62 PENDING_ISIN_MISMATCH. Counted on a scratch copy that included the write-ahead log; the original three files kept the same SHA-256; the copy was deleted.
- The settings row `corporate_actions.auto_approval.split_bonus.enabled` is `true` (set 2026-10-01). A backend gate that only read this setting would therefore still have allowed automatic approval on this database, so the command was removed instead.

## Changes

- AUD-B-01: the Tauri command `auto_approve_corporate_action_imports` is removed from `corporate_action_imports.rs`, the `database.rs` re-export and the `main.rs` invoke handler. The Safe V2 writer `auto_approval::auto_approve_corporate_action_imports_in_connection` is kept only for its existing characterization tests (`#[cfg_attr(not(test), allow(dead_code))]`). The renderer bridge entry stays typed for the unmounted donor code; a call now fails closed because no handler exists.
- AUD-B-02: `settings.rs` `validate_setting_write_key` rejects the retired key with `CORPORATE_ACTION_AUTO_APPROVAL_RETIRED` before any write. In `corporateActionImportOperations.ts`, legacy Split/Bonus auto-approval runs only when a caller passes `explicitApprovalOnly: false`; omitting the flag now fails closed. Other legacy behaviour for an omitted flag is unchanged. The stored `true` value is left in the database and is not read by any approval path.
- AUD-B-03: new `PriceStoreOperationKind::CorporateActionManual` and `try_acquire_corporate_action_manual_operation()` in `price_store_operation_lock.rs`. It is the first step of `approve_corporate_action_import`, `approve_corporate_action_imports`, `approve_corporate_action_import_with_isin_mismatch`, `approve_corporate_action_import_with_price_validation_exception`, `approve_recommended_corporate_action_isin_mismatches` and `apply_corporate_action` (manual corporate action dialog). While a download, Manual Import, quote change or database deletion holds the shared permit, these commands return `PRICE_STORE_OPERATION_BUSY: prices are being saved by a download or import. Try again when it finishes.` without opening a writable connection.
- The verified rename-route permit (`split_bonus_symbol_chain::approval_permit`) is now taken only by the test entry points; the commands hold the shared permit for every row and pass `price_store_permit_held = true` to `ensure_permit`. New private functions `approve_corporate_action_import_holding_permit` and `approve_corporate_action_imports_holding_permit` carry the unchanged approval bodies.

Unchanged: Fetch and Load & Validate grant no approval; Approve still needs the second confirmation; backend rechecks, transactional adjustment records, raw `.eod` immutability, chart/cache refresh and the advanced maintenance UI.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on the 9 changed Rust files | PASS |
| Shared Cargo `test -- corporate_action_imports price_store_operation_lock settings_tests` | PASS, 590 passed, 0 failed, 19 ignored; no compiler warnings |
| Shared Cargo full `test` | PASS, 1,546 passed, 0 failed, 35 ignored |
| `npm.cmd run typecheck:renderer` | PASS |
| `npx.cmd vitest run --dir src src/features/corporateActions` | PASS, 74 files, 593 tests |
| `npx.cmd vitest run --dir src` (full) | PASS, 299 files passed, 1 skipped; 2,296 tests passed, 1 skipped |

New or changed tests: `wave6a_explicit_approval_and_manual_save_take_the_permit_before_any_write`, `wave6a_manual_permit_reports_busy_while_a_download_holds_the_store`, `wave6a_retired_auto_approval_setting_write_is_rejected_before_write`, `p4b_22_wave6a_retired_safe_v2_command_is_neither_defined_nor_registered`, and a renderer test that an omitted flag never auto-approves even with the setting on. The Phase 5A assertion that manual approval stays outside the permit was replaced, by design. Logs: `tmp/wave6a-20261204/`.

## Acceptance (4 December 2026, 13:15-13:40 IST, test `New Database`, rebuild of `6d0a456`, EXE SHA-256 `FDF22215…E42F`)

Kiro ran the checks through the desktop accessibility tools; counts are read-only reads of a scratch copy of the database (deleted afterwards).

| Check | Result |
|---|---|
| Fetch Data (BSE; NSE refused with `HTTP 403`) saved 846 actions | PASS: 0 approvals, 0 adjustment records |
| Load & Validate (twice) | PASS: 32 Ready, 0 approvals, 0 adjustment records |
| Explicit Approve of BSE:TECHM 1:1 Bonus (ex 2026-11-30) | PASS: 1 APPROVED import, 1 adjustment record; app message "Reviewed corporate action approval completed" |
| Chart refresh | PASS: BSE:TECHM with Adj shows no break at 30 Nov and a bonus marker |
| Approve during a running download says busy | INCOMPLETE: the two repair downloads (2026-11-07..2026-12-03) finished in about 75 s while the accessibility tree was still shifting, so the confirmation was not pressed while the download ran. Covered by `wave6a_manual_permit_reports_busy_while_a_download_holds_the_store` and the command-order test. |

Side observations, not Wave 6a regressions: the repair download reported "68 existing, 0 imported" and two BSE dates failed with "Invalid HTTP header"; NSE official fetch returned `HTTP 403`.

Backups: `backups/pre_opencode_changes_20261204_123117_wave6a-approval-gates` (17 files) and `backups/pre_opencode_changes_20261204_123252_wave6a-approval-gates-chain` (`split_bonus_symbol_chain.rs`).
