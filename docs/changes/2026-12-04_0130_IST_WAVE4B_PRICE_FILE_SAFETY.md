# Wave 4b: price file safety (4 December 2026, IST)

Branch `fix/wave4b-price-file-safety-20261204` from `main` `9fa47d8` (PR #164, Wave 4a, merged). Findings: AUD-A-03, AUD-A-04, AUD-A-08, AUD-A-09.

## Read-only scan before the change (`EOD DATABASE`, every `.eod` file)

| Folder | Files | Length differs from header count | Price scale 0 | Files with duplicate dates |
|---|---|---|---|---|
| NSE | 9,034 | 0 | 0 | 89 (6,107 duplicate dates, legacy) |
| BSE | 24,574 | 0 | 0 | 0 |
| NSE_INDEX | 178 | 0 | 0 | 0 |
| BSE_INDEX | 174 | 0 | 0 | 0 |

The 89 legacy NSE files with duplicate dates are not repaired here (that is a separate data write); readers keep refusing them as before.

## Changes

- `database/binary_eod.rs`
  - AUD-A-08: `keep_last_record_per_date` collapses records to one per date, the last input row winning as in the SQLite upsert. `write_all` and `append_or_merge_records_with_stats_durability_hint` (new-file, append-newest, rewrite and upsert paths) apply it before writing; `inserted_dates` reports the unique dates.
  - AUD-A-03: an append writes at the header-derived end (`HEADER_SIZE + count * RECORD_SIZE`) instead of physical EOF. Bytes beyond the header count are dropped first; a file shorter than its header count is refused before anything is written (checked on the slow path and again in the append itself).
  - AUD-A-04: a truncating quote delete writes the smaller header count first, then shortens the file, then calls `sync_data` (it had no sync before).
  - AUD-A-09: `read_header` refuses price scale 0. The optional file-length check in `open` was not added: the accepted BHAV-PERF-02 calendar path opens short files on purpose and falls back on the short read.
- `bhavcopy/ingestion.rs`: `sort_bhavcopy_binary_records` keeps the last row of each date before `fill_missing_prev_close`, so the recovery journal, the fill and the writer see the same rows.
- `bhavcopy_recovery.rs`: `journal_rows_by_symbol` collapses equal dates the same way (journal order breaks ties), so checkpoint verification and rollback compare the tail the writer actually wrote. A pending session written by an older build with duplicate-date tails would be refused and park in `RECOVERY_ERROR`; none is pending on `EOD DATABASE`.
- Test fixtures in `database/eod_data/forward_cursor.rs` and `native_scanner/reader.rs` now build their legacy duplicate-date files byte by byte, because the writer no longer produces them; the reader assertions are unchanged.

Unchanged: worker cap 2, deferred `sync_data()` only on the recovery-journal APPEND_NEWEST path, the immediate durability of every other path, the binary format.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on the 6 changed Rust files | PASS |
| Shared Cargo `test binary_eod` | PASS, 33 passed (4 new) |
| Shared Cargo `test bhavcopy_recovery::` | PASS, 24 passed |
| Shared Cargo `test bhavcopy::` | PASS, 213 passed, 5 ignored (1 new) |
| First full `test` | FAIL as expected: 2 reader tests built duplicate-date fixtures with the writer; fixtures rebuilt byte by byte |
| Shared Cargo full `test` | PASS, 1,539 passed, 0 failed, 34 ignored |

New tests: `wave4b_a08_duplicate_dates_keep_the_last_row_on_every_write_path`, `wave4b_a03_append_uses_the_header_end_and_refuses_a_short_file`, `wave4b_a04_truncating_delete_writes_the_header_first_and_syncs`, `wave4b_a09_price_scale_zero_is_refused`, `wave4b_a08_binary_batches_keep_the_last_row_per_date_before_the_fill`.

## Acceptance PASS (4 December 2026, 01:48 to 02:00 IST)

- Owner rebuild of `9cacfe7`: portable SHA-256 `A444C76EC80DFB3999A3B693713850F3AC03C39A111BECBE509F1094D5FC5FF0` (rechecked independently).
- Write step on `EOD DATABASE`, done by the owner in this order: delete the NSE SBIN 2026-12-03 quote (the truncating delete path), restart the app, then a repair Date Range re-download of 2026-12-01..2026-12-03. The re-download found exactly 1 missing row (`missing rows=1`), inserted 1 date through the tail-rewrite path with 1 `sync_data`, and left the other 26,393 rows and 9,553 symbols unchanged; no new rows were held.
- Read-only check afterwards: `eod_data/NSE/SBIN.eod` has 7,923 records, a length equal to its header count, strictly increasing dates ending on 2026-12-03 (close 1,116.00, volume 9,190,334), and a matching VERIFIED sidecar entry. The SBIN fingerprint before the delete was not captured; the restart between delete and repair shows the delete was persisted.
- PR #165 CI 9/9 PASS at `9cacfe7` (the macOS x64 runner queued for about 22 minutes).

## Follow-ups found during Wave 4 (not in this PR)

- The 89 legacy NSE files with duplicate dates need a separate, owner-approved repair plan.
- Every portable build rewrites `src-tauri-shell/Cargo.toml` with LF line endings (content unchanged); a small tooling fix or `.gitattributes` rule can stop it.
- 2026-11-10 and 2026-11-24 (and 2026-09-14, 2026-10-02, 2026-10-20) fail at the sources the way exchange holidays do; the saved holiday calendar should be checked.
- Two quote tests (`nsr7_quote_recovery_requires_exact_values_and_preserves_legacy_block`, `nsr7_single_delete_proves_last_quote_absent_and_keeps_the_instrument`) can fail at random in CI with `CANONICAL_PRICE_STORE_BUSY`.

Backups: `backups/pre_opencode_changes_20261204_010959_wave4b-price-file-safety` (7 files), `backups/pre_opencode_changes_20261204_011339_wave4b-bhavcopy-tests`, `backups/pre_opencode_changes_20261204_013152_wave4b-reader-tests` (all SHA-256 verified). Scan evidence: ignored `tmp/wave4-price-checks/`.
