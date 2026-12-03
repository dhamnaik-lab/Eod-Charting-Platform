# Wave 3b: rusqlite 0.43 and bundled SQLite 3.54.1 (3 December 2026, IST)

Branch `fix/wave3b-rusqlite-sqlite-20261203` from `main` `346d44d` (PR #162, Wave 3a, merged). Closes RUSTSEC-2026-0459 (`libsqlite3-sys` 0.28.0, bundled C SQLite CVE-2026-119375).

## Changes

- `src-tauri-shell/Cargo.toml`: `rusqlite` 0.31.0 to 0.43.0, features `bundled` and `fallible_uint`. `fallible_uint` keeps the `ToSql`/`FromSql` impls for `usize` and `u64` that 0.31 had by default (out-of-range values return an error, as before); without it 5 call sites in `name_history.rs`, `quotes.rs` and `native_scanner/numeric_history/spool.rs` fail to compile.
- `src-tauri-shell/Cargo.lock`: `libsqlite3-sys` 0.28.0 to 0.40.0 (bundled SQLite 3.45.0 to 3.54.1), `hashlink` 0.9.1 to 0.12.2, `hashbrown` 0.14.5 to 0.17.2, `thiserror` 2.0.18 to 2.0.21; added `rsqlite-vfs`, `sqlite-wasm-rs` (wasm32 target only) and `syn` 3.0.10; removed `ahash` 0.8.12.
- `Statement::column_names()` now returns an iterator, so `.iter()` was removed in `dividend_validation_cache.rs`, `five_pair_consolidation.rs` and `reconciliation_preflight.rs` (no behavior change; rustfmt joined one chain onto a single line).

The bundled SQLite compile flags are the same as before, except the obsolete `SQLITE_ENABLE_MEMORY_MANAGEMENT`; the new build also sets `SQLITE_EXTRA_INIT` and `SQLITE_EXTRA_SHUTDOWN`. The database file format is unchanged.

## Behavior to know

rusqlite 0.43 `prepare` and `execute` now return `MultipleStatement` for SQL text holding more than one statement, and `Empty` for empty SQL. A read-only scan of string literals passed to `execute`, `prepare`, `query_row` and `query_map` found no multi-statement SQL (3 flagged literals are single INSERTs with `;` inside quoted values, in tests). SQL built at runtime is covered by the test suite only.

`dividend_validation_cache.rs` includes itself and `Cargo.lock` in its fingerprint, so the dividend validation cache is recomputed once after the rebuild.

## Validation

| Check | Result |
|---|---|
| `cargo update -p rusqlite` and `cargo fetch --locked` | PASS |
| First `cargo check` | FAIL as expected: 8 errors (5 unsigned-integer conversions, 3 `column_names().iter()`) |
| `rustfmt --edition 2021 --check` on the 3 changed Rust files | PASS |
| Shared Cargo `check` | PASS, 0 warnings |
| Shared Cargo full `test` | PASS, 1,529 passed, 0 failed, 34 ignored |
| `npx.cmd vitest run --dir src src/features/corporateActions` | PASS, 74 files, 592 tests |

## Acceptance PASS (3 December 2026, 23:51 to 4 December 2026, 00:11 IST)

- Owner rebuild of `e329677`: portable SHA-256 `EA7E9681D493DBEE7B8AD4400C03AE0A2F9552AD02A97F0CDAF5C55C8461D4AA` (rechecked independently).
- Charts opened. Bhavcopy Update on `EOD DATABASE` imported 15,891 rows (September and October retry dates, 27 to 30 October) and its background checkpoint completed (84 files); no pending session afterwards.
- Corporate Actions Load & Validate completed in 5 minutes 58 seconds: 14,754 loaded, 2 Ready, 48 Blocked, 14,704 Deferred, no approvals. The exported reconciliation preview has 14,754 rows.
- PR #163 CI 9/9 PASS; `cargo audit` 6 vulnerabilities (all `zip`). Merged at `2cf887b`.
- The Tauri build rewrote `src-tauri-shell/Cargo.toml` with LF line endings (content unchanged); CRLF was restored in the working copy.

Backups: `backups/pre_opencode_changes_20261203_233022_wave3b-rusqlite-sqlite` (Cargo files and docs) and `backups/pre_opencode_changes_20261203_233614_wave3b-rusqlite-source-from-git` (the three source files, copied from git `HEAD` because they were edited before their backup was taken).
