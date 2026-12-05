# Bound B: legacy duplicate-date repair, B1 to B3 and rehearsal Preview (5 December 2026, 13:20 IST)

Branch `fix/boundb-duplicate-date-repair-20261205` from `main` `c2d784e`; code commit `63ed83e`. Plan: [Bound B plan](../plans/2026-12-05_IST_BOUND_B_DUPLICATE_DATE_REPAIR_PLAN.md). Owner decision: keep `EOD DATABASE`; owner approved W1 to W4. **Apply has not been run on any database yet.** Continue with the [B4 prompt](../plans/2026-12-05_IST_BOUND_B4_CONTINUE_PROMPT.md).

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

## Rehearsal copy (B4 step 1, partly done)

- Copy of `EOD DATABASE` at `tmp/fixtures/boundB/rehearsal/EOD DATABASE COPY`: 34,060 files, 2,281,120,108 bytes, same as the original. Copy baseline: NSE 11,518,699 rows; 89 files with repeated dates; 6,107 extra rows.
- Preview in the rebuilt app on the copy: 89 files, 4,418 dates, 6,107 rows. Evidence `tmp/fixtures/boundB/removed-rows-preview-copy.json` (SHA-256 `09F4D5E532A04F6F7A8FC91E0738F5995654883C3385A440BF4663A63BEB6124`; 6,107 rows listed; 0 files skipped; 33,960 files scanned).
- To point the app at the copy, `database-registry.json` in `C:\Users\dharm\OneDrive\Documents\EOD Chart Profile` was edited; original saved at `tmp/fixtures/boundB/database-registry.before.json` (SHA-256 `C01F29421CFF65C49F65BECB816BC010BC7F9764DD57B70213F03938CF488FB4`). **Restore it** (the app was still open on the copy when this chat ended).

## Open

- Apply on the copy, recount, then W1 to W4 on `EOD DATABASE`, PR and merge (B4).
- A Bitdefender "Infected item detected" popup appeared at 13:02 IST. The owner's screenshot (13:18) shows it named `C:\Users\dharm\.kiro\crew\scratch\bdf48b84\424ezfso.dll`, the temporary helper from an agent `Add-Type` step that failed to build. Not the EOD app or a database file; not quarantined. Resolved: no action needed; do not use `Add-Type` or `mouse_event` again.
- Cosmetic: "Run Validation" shows "Running..." while the repair preview runs.
