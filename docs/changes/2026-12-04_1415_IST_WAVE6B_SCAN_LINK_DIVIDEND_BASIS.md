# Wave 6b: scan link candidate and Dividend/Rights basis (4 December 2026, IST)

Branch `fix/wave6b-scan-link-dividend-basis-20261204` from `main` `81a820b` (Wave 6a merged as PR #168). Findings: AUD-B-04, AUD-B-05 (Medium).

## Changes

- AUD-B-04: `scan_candidate` (Load & Validate) no longer links a predecessor-symbol Split/Bonus to an action approved under the renamed symbol and no longer marks it APPROVED. The row is validated like any other row. Explicit Approve links it through `find_renamed_successor_corporate_action`, with stricter rules than the old scan: same exchange, date, action type and factor, a rename dated on or before the ex-date, and both ISINs present and equal. The link writes no new adjustment and returns "Import linked to an existing approved corporate action." Read-only check on `EOD DATABASE` (12:25 IST): 0 rows would be linked today; 2 were linked by the old scan on 14 November (GUJGASLTD 2019-01-15, MMFSL 2016-11-23).
- AUD-B-05 part 1: ordinary Approve (`approve_corporate_action_import`, `approve_corporate_action_imports`) refuses an unapproved DIVIDEND with `DIVIDEND_REQUIRES_WRITE_STAGE` before any write. Approve Ready already sends Dividends to the confirmed Dividend write stage, so the normal workflow is unchanged. The deliberate ISIN-exception and price-exception approvals keep their path, because an ISIN-mismatch Dividend can never satisfy the write stage's machine identity proof (62 such rows on `EOD DATABASE`).
- AUD-B-05 part 2: `load_previous_trade_close_basis` (Dividend and Rights factors, including the manual corporate action dialog) refuses a previous close more than 7 calendar days before the ex-date with `PREVIOUS_CLOSE_TOO_OLD: ...`, the same limit Dividend R1 already used. The Dividend R1 policy reports it as not eligible (not failed).

Unchanged: Fetch and Load & Validate grant no approval; backend rechecks, transactional adjustment records, raw `.eod` immutability, chart/cache refresh and the advanced maintenance UI.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on the 5 changed Rust files | PASS |
| Shared Cargo `test -- corporate_action_imports instrument_mutations price_store_operation_lock` | PASS, 616 passed, 0 failed, 19 ignored; no compiler warnings |
| Shared Cargo full `test` | PASS, 1,550 passed, 0 failed, 35 ignored |
| `npm.cmd run typecheck:renderer` | PASS |
| `npx.cmd vitest run --dir src` (full) | PASS, 299 files passed, 1 skipped; 2,296 tests passed, 1 skipped |

New tests: `wave6b_renamed_successor_links_only_with_equal_isin_and_dated_rename`, `wave6b_validation_scan_has_no_approval_write`, `wave6b_ordinary_approve_refuses_an_eligible_dividend_without_writing`, `wave6b_previous_close_basis_must_be_at_most_seven_days_old`. The first run failed 2 existing R1 tests on message wording; the new message keeps the R1 wording ("within 7 calendar days … found N day(s)"). Logs: `tmp/wave6b-20261204/`.

Gap: the count of pending Rights blocked by the 7-day limit was not measured (it needs the price files).

## Acceptance PASS (4 December 2026, 14:24-14:30 IST, test `New Database`, rebuild of `3d8e346`, EXE SHA-256 `8D50220C…2D72`)

Kiro ran the checks through the desktop accessibility tools; counts are read-only reads of a scratch copy of the database (deleted afterwards).

| Check | Result |
|---|---|
| Load & Validate | PASS: approvals stayed at 1 (TECHM from Wave 6a), adjustment records stayed at 1 |
| Explicit Approve of BSE:INTERARCH Split (ex 2026-11-30) | PASS: 2 APPROVED imports, 2 adjustment records; app message "Reviewed corporate action approval completed" |
| Chart refresh | PASS: BSE:INTERARCH with Adj shows no break at 30 Nov and a split marker |

Not exercised on the desktop: the renamed-symbol link (no such row on `New Database`), the Dividend refusal (the normal UI never sends a Dividend to ordinary Approve) and the 7-day limit; all three are covered by the new Rust tests.

Backups: `backups/pre_opencode_changes_20261204_135727_wave6b-scan-link-dividend` (7 files), `backups/pre_opencode_changes_20261204_135856_wave6b-auto-approval`, `backups/pre_opencode_changes_20261204_135949_wave6b-write-stage-tests`.
