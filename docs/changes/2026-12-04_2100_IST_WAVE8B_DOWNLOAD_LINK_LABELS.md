# Wave 8b: download and link safety, plus labels (4 December 2026, IST)

Branch `fix/wave8b-download-link-labels-20261204`, stacked on `fix/wave8a-backend-data-safety-20261204` (`7324baf`, PR #175) so one rebuild covers 8a and 8b. Findings: AUD-C-05 (Medium), AUD-C-03 (Medium), AUD-D-04 (Medium, label only), AUD-C-06 (Low), AUD-F-02 (Low), AUD-C-10 (Low, message only).

## Problem

- C-05: Bhavcopy and Corporate Actions downloads had no size cap and no redirect rule.
- C-06: URL overrides were only trimmed; any URL was used.
- F-02: `open_external` accepted `http` links.
- C-03: a source error or rejection on a day saved as a holiday showed "Holiday".
- D-04: scanner results use raw prices but nothing said so.
- C-10: held rows with an unrecognized NSE series gave no clear message.

## Changes

- `bhavcopy/transport.rs`: `read_limited_body` / `read_limited_text` check `Content-Length`, then cap the stream at `limit + 1`. Limits: 64 MB Bhavcopy, 16 MB corporate-action text. An oversized body is refused at once (`SOURCE_RESPONSE_TOO_LARGE`), a broken transfer keeps its retry (`SOURCE_BODY_READ_FAILED`). `official_redirect_policy`: at most 3 redirects, each to https on `nseindia.com` or `bseindia.com` (and subdomains). `create_http_client` uses it.
- `database/corporate_action_imports.rs`: `official_fetch_client` and `bse_action_fetch_client` use the redirect policy; the NSE actions and symbol-history reads and the BSE reads use the size limit. The single BSE retry on an interrupted body is kept.
- C-06: `bhavcopy/sources/mod.rs` `override_candidate` builds an override candidate only for an approved official https URL; NSE and BSE (equity and index) use it, so a stored bad override is skipped. `save_bhavcopy_settings` calls `validate_url_overrides` and returns a clear error.
- F-02: `validate_safe_external_url` (`main.rs`) accepts `https` only.
- C-03: `bhavcopy/activity_report.rs`: on a saved holiday, only a confirmed absence is "Holiday". A source error or rejection is "Failed" and keeps the "Saved holiday: name" note.
- D-04: `src/components/ScannerWindow.tsx` shows a "Raw prices" label (with a tooltip) next to the match count. Adjusted scanning stays in Later.
- C-10: `bhavcopy/security_admission.rs`: the report counts held rows with an unrecognized series and says they are not saved until the series is reviewed. They are still not admitted.

Unchanged: broad NSE ingestion, series classification, evidence files, `src/platform/*`, Bhavcopy durability and calendar rules.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on 9 changed Rust files | PASS |
| Shared Cargo full `test`, run 1 | FAIL, 1560 passed, 2 failed: a test series that is really a known family (`ZZ`), and `bse_action_transport_retries_interrupted_response_once` (the body limit had removed the retry). Both fixed. |
| Shared Cargo full `test`, run 2 | PASS, 1562 passed, 0 failed, 35 ignored; no compiler warnings |
| `npm.cmd run typecheck:renderer` | PASS |
| `npx.cmd vitest run --dir src` (full) | PASS, 301 files passed, 1 skipped; 2,304 tests passed, 1 skipped; no `tmp/` paths |

New tests: `wave8b_only_https_official_hosts_are_approved`, `wave8b_body_limit_accepts_small_and_refuses_large_bodies`, `wave8b_redirects_stop_at_unapproved_hosts`, `wave8b_url_overrides_must_be_official_https` (`transport.rs`); `wave8b_confirmed_absence_on_a_saved_holiday_is_holiday_but_source_errors_are_failed` (`activity_report.rs`); `wave8b_unrecognized_series_message_is_clear_and_absent_otherwise` (`security_admission.rs`); `ScannerRawPricesLabel.test.ts`. Updated: `allows_valid_https_urls_and_refuses_http`, `bhav02_holiday_context_does_not_mutate_source_failure`, `bhav02_saved_calendar_and_prefilter_results_are_date_ordered`.

Gaps: no desktop check yet (needs the owner rebuild of this branch); the corporate-action size limit has no dedicated test (it shares the tested helper); the scanner label test reads the source text, it does not render the window.

Logs: `tmp/fixtures/wave8b/rust_full_wave8b.log`, `rust_full_wave8b_run2.log`, `renderer_checks.log`, `vitest_full.log`.

Backup: `backups/pre_opencode_changes_20261204_202049_wave8b` (11 files verified by hash, plus Git copies of `transport.rs` and `corporate_action_imports.rs`, which were edited before the backup).

## Re-check fixes (4 December 2026, 21:45 IST)

Owner re-check of 8b found these items; the owner asked for all of them to be fixed.

| # | Item | Change |
|---|---|---|
| 1 | A refused settings save (bad URL override) was silent, so other setting changes were lost without a message | `BhavcopyDownloadWindow.tsx` shows the refusal as an error toast ("Bhavcopy settings were not saved: ...") |
| 2 | `official_fetch_client` had no connect timeout (C-05 evidence) | 15 s connect timeout, as in the BSE client |
| 3 | A BSE corporate-action body that broke twice lost the "transport failure ... Completed windows are retained." wording | Wording restored |
| 4 | "Raw prices" label is only true while every scan path asks for raw prices | `ScannerRawPricesLabel.test.ts` now fails if `nativeScannerRun.ts` or `scannerRunner.ts` asks for adjusted prices |
| 5 | Saved-holiday "Archive date mismatch" now shows Failed | No change: matches the owner decision (source failures on saved holidays show Failed) |

Stored URL overrides were read from copies of `EOD DATABASE` and `New Database`: none set in either, so no existing settings are refused.

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on all Rust files changed since `32be814` | PASS (30 files) |
| Shared Cargo full `test`, run 3 | PASS, 1563 passed, 0 failed, 35 ignored |
| `npm.cmd run typecheck:renderer` | PASS |
| `npx.cmd vitest run --dir src` (full) | PASS, 302 files passed, 1 skipped; 2,306 tests passed, 1 skipped; no `tmp/` paths |

New tests: `wave8b_bse_action_twice_interrupted_body_keeps_transport_failure_wording` (Rust), `BhavcopySettingsSaveError.test.ts`. Backup: `backups/pre_opencode_changes_20261204_213421_wave8b_recheck` (7 files verified).

## Acceptance (4 December 2026, 22:05 IST, Kiro rebuild of `62e767d`, EXE SHA-256 `D345B55D0FD47B417C4B9B7087635C2ADCC1C8D208B26AAF1B56DDD32AEC9610`)

Kiro rebuilt the portable app (owner instruction) and ran the desktop checks on `New Database`.

| Check | Result |
|---|---|
| Bhavcopy download 2026-12-04 (NSE, BSE, NSE Index, BSE Index; repair off) | PASS: 8,906 rows imported (3,600 / 5,025 / 137 / 144), 0 failed; background checkpoint completed; 8,906 `.eod` files written (105 new, 8,801 append) |
| Scanner results show "Raw prices" | PASS: shown next to "Showing 0 of 0 matches" (`tmp/fixtures/wave8b/scanner_raw_prices_label.png`) |
| Bad URL override (`http://example.com/...`) is refused and shown | PASS: toast "Settings not saved — Bhavcopy settings were not saved: The NSE equity URL override must be an https address on nseindia.com or bseindia.com."; stored settings unchanged (read from a copy, `updated_at` 2026-11-28) |
| `http` external link refused | Not run in the app: no screen sends an `http` link (the only caller opens an https BSE page); covered by `allows_valid_https_urls_and_refuses_http` |
| Saved-holiday source error shows Failed | Not run in the app: no source error on a saved holiday occurred; covered by Rust tests |
| Held unknown-series message | Not run in the app: the 2026-12-04 download had no held rows; covered by `wave8b_unrecognized_series_message_is_clear_and_absent_otherwise` |

The standard scanner did not produce matches because the Core EOD Scanner plugin is disabled in this profile's settings; the label check needs no matches. `EOD DATABASE` was opened at start-up only and not written.
