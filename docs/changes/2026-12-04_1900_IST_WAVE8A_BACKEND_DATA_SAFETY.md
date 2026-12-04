# Wave 8a: backend data safety (4 December 2026, IST)

Branch `fix/wave8a-backend-data-safety-20261204` from `main` `32be814`. Findings: AUD-H-01 (Medium), AUD-A-06 (Medium), AUD-A-16 (Low), AUD-L-02 (Low).

## Problem

- H-01: a panic in one price save left the shared price-store lock "poisoned", and every later save was told "busy" until the app restarted. The Manual Import lock failed the same way.
- A-06: when the SQLite row committed but the `.eod` price file write or merge failed, the app only printed to a console that the release build does not have. The owner saw a success.
- A-16: an unreadable storage-mode setting silently became Hybrid.
- L-02: about 15 data-path `eprintln!` messages were lost in the release build.

## Changes

- `database/price_store_operation_lock.rs`: `try_acquire_price_store_operation` returns BUSY only for a held lock (`WouldBlock`). A poisoned lock (it guards `()`) is recovered with `into_inner()` and `clear_poison()` and logged. New `lock_recovering_poison` does the same for `MANUAL_IMPORT_MUTATION_LOCK` (`imports.rs`: import and undo; `nifty_history.rs`).
- `runtime.rs`: the first resolved runtime context records the log file. New `log_data_path_event(level, message)` writes to `app-runtime.log` (and stderr for debug runs and tests) from data paths that have no `AppHandle`. `log_runtime_event` shares one line writer with it.
- A-06: `upsert_quote_reporting` (`database/quotes.rs`) and `merge_symbols_reporting` (`database/instrument_mutations.rs`) return the binary failure. The commands `upsert_quote` and `merge_symbols` finish the normal refresh and then return an error that says the row was saved but the price file was not updated and that charts stay blocked until recovery. The retained intent is unchanged. `upsert_quote_internal` and `merge_symbols_internal` stay as test-only wrappers.
- A-16: `get_price_storage_mode` now returns `AppResult`. A read error is returned (about 40 call sites use `?`; receipt checks in `bhavcopy/coverage.rs` fail closed). Hybrid remains the default when the setting row is absent or the `settings` table does not exist. The display command `get_price_storage_mode` in `main.rs` keeps its string reply and logs a read failure.
- L-02: data-path messages in `database/quotes.rs`, `database/quotes/bulk_recovery.rs`, `database/instrument_mutations.rs`, `imports.rs` (row errors capped at 50 log lines), `manual_import_recovery.rs` and `bhavcopy/ingestion.rs` now use `log_data_path_event`. Command-line maintenance and acceptance `eprintln!` calls in `main.rs` and the Corporate Actions maintenance modules are unchanged on purpose.

Unchanged: lock ordering, recovery journals and intents, price-file formats, `src/platform/*`, the renderer.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on all 23 changed Rust files | PASS |
| Shared Cargo `test -- wave8a` | PASS, 4 passed (first build) |
| Shared Cargo full `test`, run 1 | FAIL, 1499 passed, 56 failed: test databases with no `settings` table now errored (30 `no such table: settings`). Fixed by treating a missing table as "never set". |
| Shared Cargo full `test`, run 2 | PASS, 1556 passed, 0 failed, 35 ignored; no compiler warnings |

New tests: `wave8a_poisoned_price_store_lock_is_recovered_not_busy`, `wave8a_poisoned_manual_import_lock_is_recovered`, `wave8a_unreadable_mode_is_an_error_not_hybrid`, `wave8a_missing_settings_table_means_absent_hybrid`, `wave8a_quote_upsert_reports_a_binary_write_failure`.

Gaps: renderer typecheck and Vitest not run (no renderer change; CI runs them); no desktop check yet (after the combined 8a+8b rebuild); the merge-symbols failure message has no dedicated test.

Logs: `tmp/fixtures/wave8a/rust_focused_wave8a.log`, `rust_full_wave8a.log`, `rust_full_wave8a_run2.log`.

Backup: `backups/pre_opencode_changes_20261204_181301_wave8a` (15 files, hashes verified) and `backups/pre_opencode_changes_20261204_181618_wave8a_added_scope` (8 files copied from Git `HEAD`, because they were edited before the first backup; blob hashes verified).
