# Bound B: legacy duplicate-date repair, code, rehearsal and real run (5 December 2026, 13:50 IST)

Branch `fix/boundb-duplicate-date-repair-20261205` from `main` `c2d784e`; code commit `63ed83e`. Plan: [Bound B plan](../plans/2026-12-05_IST_BOUND_B_DUPLICATE_DATE_REPAIR_PLAN.md). Owner decision: keep `EOD DATABASE`; owner approved W1 to W4. **Apply has run on a copy (13:30 IST) and on `EOD DATABASE` (13:37 IST); both verified.** The [B4 prompt](../plans/2026-12-05_IST_BOUND_B4_CONTINUE_PROMPT.md) is finished.

## B1: read-only scan of `EOD DATABASE`

89 NSE `.eod` files store a date more than once (4,418 dates, 6,107 extra rows, no identical copies, 1995 to 2012, none after 2025). BSE, NSE_INDEX and BSE_INDEX have none. The copies are early NSE series merged under one symbol; each copy has its own previous-close chain. Rule to keep one row per date: the copy whose `prev_close` equals the last kept close (3,988 dates); else the nearest close, then higher volume (428); else, for a file that starts with a duplicate, higher volume (2). Writes W1 to W4 and the rollback are in the plan file.

## B3: code

- `src-tauri-shell/src/database/duplicate_date_repair.rs` (new): `choose_rows` (the rule), `preview_in_folder` (read-only), `apply_in_folder` (canonical writer lock; refuses if the preview counts differ; rewrites each file whole with the existing synced-temp-file writer; reads each file back; publishes the sidecar rows with `publish_verified_keys`), and the commands `preview_legacy_duplicate_date_repair` and `apply_legacy_duplicate_date_repair` (price-store permit `PriceStoreOperationKind::LegacyDuplicateRepair`, then a database-changed event).
- Files that are not valid EOD1, or whose dates go backwards, are skipped and reported, never written.
- Wiring: `database.rs`, `main.rs`, `price_store_operation_lock.rs`, `src/types/desktop.ts`, `src/platform/types.ts`, `src/platform/tauriDesktop.ts`.
- UI: box "Legacy duplicate dates" in `src/components/BinaryEodParityDialog.tsx` (Preview repair, typed `REPAIR`, Apply repair, Copy repair JSON). Opened from Commands, "Binary EOD Parity Tool".
- Tests: 6 Rust tests (rule cases, preview writes nothing, apply plus sidecar, refusal while another writer holds the store, skipped files) and `src/components/__tests__/BinaryEodDuplicateDateRepair.test.ts`.
- Backups: `backups/pre_opencode_changes_20261205_122443_boundB_dedupe_code`, `backups/pre_opencode_changes_20261205_131542_boundB_docs_handoff`.

## Checks

| Check | Result |
|---|---|
| `rustfmt --edition 2021 --check` on the 4 Rust files | PASS |
| Focused Rust (15 tests) | PASS |
| Full Rust suite | 1,570 passed, 0 failed, 35 ignored |
| `npm.cmd run typecheck:renderer` | PASS |
| Full Vitest `--dir src` | 2,321 passed, 1 skipped, no `tmp/` paths |
| Rebuild of `63ed83e` | PASS, EXE SHA-256 `E5BB1BB1A97E91ABF7B18EDADAD25BB95114C7C908E230A98BD56EA2C87BBEB8`, `Cargo.toml` unchanged |

## B4 results (5 December 2026, 13:25 to 13:45 IST)

All checks below were read-only scripts in `tmp/fixtures/boundB/` (`scan_db.py`, `compare_scans.py`, `verify_apply.py`; scan outputs in `tmp/fixtures/boundB/scans/`). A scan holds size, mtime and SHA-256 of every file, plus record count and repeated dates of every `.eod` file.

| Step | Result |
|---|---|
| Copy equals original before Apply | 34,059 files, 0 hash differences; NSE 11,518,699 rows; 89 files with repeats; 6,107 extra rows |
| Apply on the copy (13:30:15) | "Repaired 89 files; removed 6107 rows; sidecar rows 89", 0 warnings |
| Recount of the copy | NSE 11,512,592; repeated dates 0 in all four folders; 90 files differ from the original (the 89 `.eod` and `eod_binary_state.sqlite`); `market-data.sqlite3` unchanged |
| Each new file vs old file minus saved removed rows | 89 of 89 identical; header equal except the count |
| Sidecar | 89 rows changed, all VERIFIED, `record_count`, `file_length`, `first_date`, `last_date` match the files; 33,871 other rows identical; 33,960 rows, all VERIFIED; `index_generation` stays 6 |
| Spot checks | RELPETRO 1995-09-07: one row (19.00 / 19.15 / 18.75 / 18.95). ESTL 2005-06-14: one row, close 54.25 |
| W1 backup (13:33) | `backups/pre_boundB_eod_dedupe_20261205_133331_IST`: the 89 `.eod` files and `eod_binary_state.sqlite` (90 files, 21,532,224 bytes), every SHA-256 equal to the earlier scan; `MANIFEST_SHA256.csv` SHA-256 `a6473e3385a861fe2dcbb25bdc93c6148786787dc7241084bd819ac986c0623e`; re-checked after Apply, 0 mismatches |
| W2 evidence | `removed-rows-evidence.json` (SHA-256 `09F4D5E5...6124`, 6,107 rows) and `removed-rows-evidence.csv` (SHA-256 `E86E03CC...B2E6`) in the backup folder and in `tmp/fixtures/boundB/` |
| W3 and W4 on `EOD DATABASE` (13:37:50) | Preview 89 / 4,418 / 6,107, then Apply: "Repaired 89 files; removed 6107 rows; sidecar rows 89", 0 warnings. Repair JSON copied from the window (`tmp/fixtures/boundB/repair-applied-eod-database.json`, SHA-256 `4AEBB8CA...E645`): `applied` true, 89 files written, 89 sidecar rows, removed rows identical to the evidence |
| Recount of `EOD DATABASE` | Same as the copy: NSE 11,512,592; repeated dates 0; exactly 90 files differ from the pre-run scan; the new `.eod` files have the same SHA-256 as the copy's; `eod_binary_state.sqlite` integrity_check ok, 33,960 rows |
| By reason (all 6,107 rows) | previous-close chain 3,988; nearest close 428; highest volume 2 |

- `market-data.sqlite3` and its `-wal` file are unchanged on `EOD DATABASE`; only the `-shm` file changed time when the app opened it (13:34).
- The profile `database-registry.json` was set to the copy, then to `EOD DATABASE`, and is restored to the original (SHA-256 `C01F29421CFF65C49F65BECB816BC010BC7F9764DD57B70213F03938CF488FB4`; `lastActivePath` `New Database`). The app is closed (the runtime log shows normal close requests, no crash).
- Backups of the docs changed in this step: `backups/pre_opencode_changes_20261205_134041_boundb-b4-docs2` (hashes checked). The folder `backups/pre_opencode_changes_20261205_134025_boundb-b4-docs` holds no files: the first run passed the path list wrongly to `-File`.
- Not run: opening the RELPETRO and ESTL charts and a scanner run in the app. On `EOD DATABASE` that would change the saved layout (and the workspace settings), which was not part of W1 to W4; the file-level check shows one row per date. Also not run: a Bhavcopy download that imports new rows.
- Rollback: close the app, copy the 90 files from the backup folder back into `EOD DATABASE` (same relative paths), compare every SHA-256 with `MANIFEST_SHA256.csv`. The owner's older ZIP copy is a second fallback.

## Rehearsal copy (B4 step 1, Preview)

- Copy of `EOD DATABASE` at `tmp/fixtures/boundB/rehearsal/EOD DATABASE COPY`: 34,060 files, 2,281,120,108 bytes, same as the original. Copy baseline: NSE 11,518,699 rows; 89 files with repeated dates; 6,107 extra rows.
- Preview in the rebuilt app on the copy: 89 files, 4,418 dates, 6,107 rows. Evidence `tmp/fixtures/boundB/removed-rows-preview-copy.json` (SHA-256 `09F4D5E532A04F6F7A8FC91E0738F5995654883C3385A440BF4663A63BEB6124`; 6,107 rows listed; 0 files skipped; 33,960 files scanned).
- To point the app at the copy, `database-registry.json` in `C:\Users\dharm\OneDrive\Documents\EOD Chart Profile` was edited; original saved at `tmp/fixtures/boundB/database-registry.before.json` (SHA-256 `C01F29421CFF65C49F65BECB816BC010BC7F9764DD57B70213F03938CF488FB4`). Restored after the run (see B4 results).

## Open

- Merge the PR once CI is green.
- A Bitdefender "Infected item detected" popup appeared at 13:02 IST. The owner's screenshot (13:18) shows it named `C:\Users\dharm\.kiro\crew\scratch\bdf48b84\424ezfso.dll`, the temporary helper from an agent `Add-Type` step that failed to build. Not the EOD app or a database file; not quarantined. Resolved: no action needed; do not use `Add-Type` or `mouse_event` again.
- Cosmetic: "Run Validation" shows "Running..." while the repair preview runs.
