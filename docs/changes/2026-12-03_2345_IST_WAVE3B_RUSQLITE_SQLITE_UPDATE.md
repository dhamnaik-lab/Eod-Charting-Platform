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

Remaining acceptance: owner portable rebuild; open charts and run one Bhavcopy download on `EOD DATABASE`; open Corporate Actions and run Load & Validate once (no Approve).

Backups: `backups/pre_opencode_changes_20261203_233022_wave3b-rusqlite-sqlite` (Cargo files and docs) and `backups/pre_opencode_changes_20261203_233614_wave3b-rusqlite-source-from-git` (the three source files, copied from git `HEAD` because they were edited before their backup was taken).
