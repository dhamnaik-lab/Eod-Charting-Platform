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

Remaining acceptance: owner rebuild; charts, one Bhavcopy download, and one quote delete on `EOD DATABASE` (a named write step that needs the owner's yes).

Backups: `backups/pre_opencode_changes_20261204_010959_wave4b-price-file-safety` (7 files), `backups/pre_opencode_changes_20261204_011339_wave4b-bhavcopy-tests`, `backups/pre_opencode_changes_20261204_013152_wave4b-reader-tests` (all SHA-256 verified). Scan evidence: ignored `tmp/wave4-price-checks/`.
