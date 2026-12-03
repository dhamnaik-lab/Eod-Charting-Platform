# Wave 2: Bhavcopy recovery rollback match and refused-rollback retry (3 December 2026, IST)

Branch `fix/bhav-recovery-01b-20261203` from `main` `d9af9de41bd2906e36cd57ef670497d13a2000e9`. Owner chose Plan B (a small fix to the normal recovery path) over porting the BHAV-RECOVERY-01B maintenance command. Audit findings: AUD-A-01 (High).

## Diagnosis (read-only, original `EOD DATABASE`)

Pending session `20261124T170855.204722Z-p43160-0`, state `RECOVERY_ERROR`, range 2026-11-10..2026-11-15, NSE, BSE, NSE_INDEX and BSE_INDEX. Manifest SHA-256 `EB6EF85A336D90E270E15CF7B1937909348E892D91FFC04C7246A4C553D33CCE`; journal `records.ndjson` SHA-256 `348D6783D7B16F4BEDB925CDCE8D9B0E26DD47BA5155FFE2A419C5FE94A670F3` (26,850 rows, matches the manifest). Recorded error: `Refusing APPEND_NEWEST recovery rollback for NSE_INDEX:BANKNIFTY@20261112 because the current tail record no longer matches the recovery journal.`

| Baselines | Files | State of the file |
|---|---|---|
| APPEND_NEWEST | 9,558 | Untouched at the baseline length (26,347 journal rows not written) |
| CONSERVATIVE (new files) | 55 | Fully written, every record equals the journal |
| APPEND_NEWEST, NSE_INDEX | 138 | Fully written (3 rows each); 276 records differ from the journal only in previous close |

All 276 differences have journal previous close 0 and a stored value equal to the preceding batch record's close: the binary writer's `fill_missing_prev_close` rule. No file has partial bytes, a header count that disagrees with its length, or a change after the session. The sidecar `eod_binary_state.sqlite` (opened `mode=ro&immutable=1`, unchanged SHA-256 `CC4757539EE97646A91CB2F486045BF6AF9D148348342BB8FD98F46B56466468`) lacks the 55 new files and lists the 138 index files at their baseline counts. These counts match the 27 November BHAV-RECOVERY-01B seed (26,347 missing rows in 9,558 files, 503 retained rows in 193 files, 276 normalization differences). The working evidence is in the ignored `tmp/wave2-bhav-recovery/` folder (`EVIDENCE.md` lists hashes).

Cause: the journal stores the source previous close, and the checkpoint check and the rollback check compared the stored record byte for byte with it. A multi-day range that includes NSE index rows therefore cannot pass checkpoint verification, and the conservative rollback then refuses and parks the session.

## Changes

- `src-tauri-shell/src/bhavcopy_recovery.rs`
  - `classify_tail_record` replaces `record_bytes_match_journal_row`. A record is **Exact** when it equals the journal row, or equals it with the previous close filled from the preceding journal row's close (only when the journal value is 0 and that close is nonzero, and never for the first batch row). It is **Torn** when every byte is zero or agrees with one of those encodings. Otherwise it is **Mismatch**.
  - Checkpoint verification still requires Exact for every record.
  - AUD-A-01: rollback (`restore_append_newest_baseline`) accepts Exact and Torn tail records and still refuses any Mismatch, a tail longer than the journal, a shorter file and bad magic. The journal remains the replay source.
  - New `refused_rollback_retry_check`: a `RECOVERY_ERROR` session may be replayed again only when its recorded error starts with `Refusing APPEND_NEWEST recovery rollback for ` and every APPEND_NEWEST baseline passes the read-only rollback check. Any other recovery error still requires operator review.
- `src-tauri-shell/src/bhavcopy/ingestion.rs`: `recover_pending_bhavcopy_sessions` calls that check for a `RECOVERY_ERROR` session. On pass it logs `bhavcopy-recovery-error-retry` and continues with the existing replay path (rollback, security and additive index admission, immediate-durability insert, download log, state publication, CHECKPOINTED cleanup). On refusal it logs `bhavcopy-recovery-review-required` with the reason and returns the same operator-review error as before.

Unchanged: worker cap 2, deferred `sync_data()` only on the journal-governed APPEND_NEWEST path, immediate durability for recovery replay, binary format and the renderer.

## Validation

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on both changed files | PASS |
| Shared Cargo `test bhavcopy_recovery::` (Preview, then Run) | PASS, 24 passed, 0 failed (5 new) |
| Shared Cargo `test bhavcopy::` | PASS, 207 passed, 0 failed, 5 ignored |
| Shared Cargo `test database::binary_eod` | PASS, 29 passed, 0 failed |
| Shared Cargo `test database::database_use` (canonical leases) | PASS, 2 passed, 0 failed |
| Shared Cargo full `test` | PASS, 1,529 passed, 0 failed, 34 ignored |
| `npx.cmd vitest run --dir src Bhavcopy` | PASS, 8 files, 54 tests |

New tests: `wave2_checkpoint_and_rollback_accept_writer_filled_previous_close`, `wave2_previous_close_match_is_exact_to_the_fill_rule`, `wave2_aud_a01_rollback_accepts_zero_and_partly_written_tail_records`, `wave2_aud_a01_rollback_still_refuses_foreign_tail_bytes`, `wave2_refused_rollback_retry_needs_that_error_and_a_clean_check`.

Backup: `backups/pre_opencode_changes_20261203_192252_wave2-bhav-recovery-rollback-match` (6 files, SHA-256 verified).

## Database acceptance PASS (3 December 2026, 20:03 to 20:13 IST)

1. **Owner rebuild PASS.** `npm.cmd run tauri:portable:win` from `61a8e30`; portable `release/tauri-portable-win/EOD Chart Portable/EOD Chart.exe` SHA-256 `D0A92F5965D44FCB98AAA952ADFBBB4CA4B7703D3B35F7505D5568BF0A4A9554`, rechecked independently. Before the write step the session manifest, journal and sidecar hashes were unchanged.
2. **Recovery write step PASS** (owner's yes, ZIP copy kept). A Bhavcopy Date Range download 2026-11-10..2026-11-15 on `EOD DATABASE` logged `Retrying Bhavcopy recovery session 20261124T170855.204722Z-p43160-0: its rollback now passes the read-only check.` at 20:07:44 and `Recovered Bhavcopy session 20261124T170855.204722Z-p43160-0 (26850 rows)` at 20:08:59. The download then found every re-fetched NSE, BSE and NSE index row for 11 to 13 November identical to the stored rows, imported 158 new BSE index rows for 11 and 13 November (session `20261203T143930.690462Z-p4076-0`) and completed its background checkpoint (12 APPEND_NEWEST files, 120 ms, 2 workers).
3. **Read-only verification PASS** (20:11 IST). The old session folder is gone and no session is pending. All 9,751 baseline files have valid magic, whole records, a header count equal to their length, baseline rows before 2026-11-11 and strictly increasing tail dates within 2026-11-11..2026-11-13; all 9,751 sidecar entries match record count, file length and last date. 79 BSE index files hold the newly imported dates beyond the journal rows.
4. **Chart check PASS.** The owner opened NSE_INDEX BANKNIFTY (12 November close 61,518.50; 13 November 61,034.10), BSE_INDEX SENSEX and NSE TCS; all show bars through 13 November 2026.

Separate and not caused by recovery: 2026-11-10 was not imported. The NSE archive returned a 2026-11-09 file, the BSE sources refused or blocked the request, and the NSE index historical source returned HTTP 403 and opened its circuit. Coverage for that date remains unresolved.

The working evidence (`verify-after.json`, the scripts and logs) is in the ignored `tmp/wave2-bhav-recovery/` folder. Documentation backup: `backups/pre_opencode_changes_20261203_201423_wave2-bhav-recovery-acceptance-docs`.

Not covered here: physical power loss, the BHAV-RECOVERY-01B maintenance command (kept on `codex/bhavcopy-wip-20261129`), and that branch's BSE transport, historical dates, date pickers and build tooling.
