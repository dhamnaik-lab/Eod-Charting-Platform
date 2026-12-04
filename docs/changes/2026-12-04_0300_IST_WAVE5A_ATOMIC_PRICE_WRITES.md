# Wave 5a: whole-file replacement for non-append price writes (4 December 2026, IST)

Branch `fix/wave5a-atomic-price-writes-20261204`, stacked on `fix/wave4b-price-file-safety-20261204` (`6272447`, PR #165). Findings: AUD-A-02 (High), AUD-I-06, and the remaining AUD-A-01 concern for non-append files. Owner decision (4 December 2026): option A, a complete copy followed by a swap.

## Changes

- `database/binary_eod.rs`
  - `REWRITE_TAIL` (`rewrite_from_first_incoming_record`), `UPDATE_EXISTING` and `INSERT_HISTORICAL` (`upsert_single_record_by_date`) no longer edit the live `.eod`. They read the current records, build the complete new list and call `replace_with_complete_file`, which uses the existing `write_all` routine: write `<symbol>.tmp`, `sync_data`, then rename over the original. An interruption leaves the old file or the new file, never a half-shifted or half-rewritten one. The write is still immediately durable (one `sync_data` per file, as before).
  - `write_all` now writes the header and all records with one buffered `write_all` call instead of one call per 64-byte record. This also speeds up new files and full rewrites.
  - The live file handle is dropped before the rename. Readers already open files with delete sharing, and `write_all` was already used for full rewrites and middle deletes.
  - The append path (deferred or immediate) and the truncating delete (header first, then shorten, then sync, from Wave 4b) are unchanged.
- `AGENTS.md`: the durability contract now says these three paths replace the whole file.

Why no Conservative-file rollback was added (the second half of AUD-A-02's suggested fix): after this change a non-append file is always either the old or the new complete file, and journal replay over either is an idempotent upsert.

## Timing (debug test build, 1,000 files of 1,500 records each, on the `E:` project drive)

| Path | Before (in place) | After, first version | After, buffered write |
|---|---|---|---|
| INSERT_HISTORICAL | 2.48 ms per file | 25.68 ms | 5.44 ms |
| REWRITE_TAIL | 2.51 ms | 25.13 ms | 6.52 ms |
| UPDATE_EXISTING | 3.20 ms | 25.91 ms | 6.26 ms |

Old-date writes take about 2 to 2.6 times as long. For a full historical day of about 10,000 changed files that is roughly 55 to 65 seconds instead of 25 to 32 seconds. Daily Updates use APPEND_NEWEST and are unaffected. The timing test is `wave5_bench_non_append_write_paths` (ignored; run with `--ignored --nocapture`, optional `EOD_WAVE5_BENCH_DIR`).

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check src-tauri-shell/src/database/binary_eod.rs` | PASS |
| Shared Cargo `test binary_eod` | PASS, 35 passed, 1 ignored (2 new) |

New tests: `wave5a_non_append_paths_swap_in_a_complete_synced_file` (all three paths: one sync, correct count and length, sorted dates, readable forward cursor, no leftover `.tmp`) and `wave5a_interrupted_swap_keeps_the_original_and_the_retry_completes` (a partial `.tmp` from a stopped process leaves the live file intact; the replayed write completes; a second replay is a no-op).

| Shared Cargo `test bhavcopy_recovery::` | PASS, 24 passed |
| Shared Cargo `test bhavcopy::` | PASS, 213 passed, 5 ignored |
| Shared Cargo full `test` | PASS, 1,541 passed, 0 failed, 35 ignored |

## Acceptance PASS (4 December 2026, 10:09 to 11:29 IST, on the test `New Database`)

The owner chose the test database `New Database` (prices 2025-11-03 to 2026-12-03 before the test) instead of a quote delete on `EOD DATABASE`.

- Owner rebuild of `e824469` (5a and 5b): portable SHA-256 `6C24F198579295D7A6960B935B1839040BA90789FDDF8654D8541D46152F2D46` (rechecked independently).
- A read-only scan before the test found all 14,157 `.eod` files whole (length equals header count, scale nonzero, no duplicate dates).
- Date Range 2025-10-27..2025-10-31: 39,097 rows inserted before the first stored date of every existing file (whole-file replacement path). Date Range 2025-10-24: 7,811 rows (single-record insert path).
- A repair re-download of 2025-10-27..2025-10-31 was closed during its apply step (see Wave 5b). Afterwards all 14,215 `.eod` files were whole, with no duplicate dates and no leftover `.tmp` file; SBIN starts at 2025-10-24 with ordered dates. The interrupted session `20261204T055128.378760Z-p17000-2` (state APPLYING, 8,863 CONSERVATIVE baselines, 39,447 rows) was replayed by the next download: "Recovered Bhavcopy session … (39447 rows)"; no session is pending.
- PR #166 CI 9/9 PASS at `e824469`.

Backup: `backups/pre_opencode_changes_20261204_022619_wave5a-atomic-price-writes` (6 files, SHA-256 verified). Timing logs: ignored `tmp/wave5-crash-safe/`.
