# Wave 4a: Bhavcopy price-row and symbol checks (4 December 2026, IST)

Branch `fix/wave4a-price-row-checks-20261204` from `main` `2cf887b` (PR #163, Wave 3b, merged). Findings: AUD-C-02 (High), AUD-A-05, AUD-C-11, AUD-C-14.

## Impact scan before the change (read-only, `EOD DATABASE`)

Stored bars, 29 million in total, were checked against the proposed rules:

| Exchange | Bars | Open outside high-low | Non-positive price | High below low | Close outside high-low only |
|---|---|---|---|---|---|
| NSE | 11,518,699 | 30,621 (all before 2025, mostly 1995-1996) | 703 (none since 2025) | 0 | 10 (7 since 2025) |
| BSE | 17,390,865 | 60 (none since 2025) | 38 (none since 2025) | 0 | 1,904 (110 since 2025) |

No stored file name fails the storage-path rule. Official rows with the close outside the day's high-low range are real (for example NSE IDEA 2026-02-23 open = high = low 11.27, close 10.98; the NSE close is a late-session average). The audit's suggested rule `low <= close <= high` would therefore drop real official rows, so the close is only required to be finite and positive.

## Changes

- `bhavcopy/security_admission.rs`: every NSE and BSE equity row (not index files) is checked before any metadata or price write. A row is held, with its reason in the admission evidence file, when its symbol is not a safe file name (`UNSAFE_SYMBOL_FILE_NAME`, the `storage_paths::validate_component` rule), any of open, high, low or close is non-finite, not positive or above 1,000,000,000 (`INVALID_PRICE_VALUE`), the high is below the low or the open is outside the high-low range (`INVALID_OHLC_RANGE`), or the volume is negative or non-finite (`INVALID_VOLUME`). Held rows count in `conflicted` (so the date shows as a security subset, as other held rows do) and in the new `invalid` count; the log adds "(N with invalid prices, volume or symbol)" after "blocked N rows".
- `bhavcopy/parsers/csv.rs`: a non-finite volume becomes -1 so admission holds the row (a NaN cast stored 0 and an infinite one i64::MAX). `SC_NAME`, `SCGROUP` and `CODE` are removed from the symbol columns; a file without `SYMBOL`, `TCKRSYMB`, `SC_CODE` or an index-name column reports "Columns not found".
- `bhavcopy/ingestion.rs`: the Bhavcopy binary writer refuses an exchange or symbol that fails `validate_component` before opening any file; the combined per-date report carries `invalid`.
- `bhavcopy/calendar.rs`: `add_market_holiday` requires a real calendar date (`validate_holiday_date`).

Not changed: index-row checks (already present), the existing silent skip of equity rows with close 0, Manual Import, and the path checks inside recovery rollback and state publication (their symbols come from journals written after admission). The writer uses the string check only; the extra reparse-point inspection of `storage_paths::eod_write_path` was not added to the Bhavcopy hot path.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on the 5 changed Rust files | PASS |
| Shared Cargo `test bhavcopy::` | PASS, 212 passed, 0 failed, 5 ignored (5 new) |
| Shared Cargo full `test` | PASS, 1,534 passed, 0 failed, 34 ignored, 0 warnings |
| `npx.cmd vitest run --dir src Bhavcopy bhavcopy` | PASS, 8 files, 54 tests |

New tests: `wave4a_invalid_equity_rows_are_held_with_evidence_in_both_stores`, `wave4a_bse_equity_rows_get_the_same_price_checks`, `wave4a_unsafe_symbols_are_held_before_any_file_is_written`, `wave4a_company_name_and_group_columns_are_never_symbols`, `wave4a_user_holiday_must_be_a_real_date`.

## Acceptance PASS (4 December 2026, 00:48 to 00:59 IST)

- Owner rebuild of `8d5bc79`: portable SHA-256 `8501E50C737FA4F9877BF475BEC6148D9E4D3DCA5D2EBB2CC87D9380D5FCA4CB` (rechecked independently).
- Bhavcopy Date Range 2026-12-01..2026-12-03 on `EOD DATABASE`, then a repair re-download of the same range: 26,394 parsed rows through admission, 9,554 symbols unchanged, 0 rows held by the new checks. The one held NSE row per day is the existing `SYMBOL_SECURITY_CLASS_CONFLICT` hold for IRBIT (series IV).
- PR #164 CI 9/9 PASS. Merged at `9fa47d8`. The build again rewrote `src-tauri-shell/Cargo.toml` with LF line endings; CRLF was restored.

Backup: `backups/pre_opencode_changes_20261204_002930_wave4a-price-row-checks` (10 files, SHA-256 verified). Scan evidence: ignored `tmp/wave4-price-checks/`.
