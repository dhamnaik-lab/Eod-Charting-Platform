# Bound B step B4: continue in a new chat (5 December 2026, 13:20 IST)

**Finished at 13:50 IST on 5 December 2026:** steps 1 to 7 are done and verified; see the [B4 results](../changes/2026-12-05_1320_IST_BOUND_B_DUPLICATE_DATE_REPAIR.md). Only the PR and merge (step 8) remain. Do not run Apply again.

Model: `claude-sonnet-5.5`, Medium effort (plan step B4). Project root: `E:\TA Projects\EOD Charting Platform`. Read `AGENTS.md` first. The owner prefers plain, short replies; each sentence at most 12 words.

## Authority and setup

- The owner approved W1 to W4 in the [Bound B plan](2026-12-05_IST_BOUND_B_DUPLICATE_DATE_REPAIR_PLAN.md) ("Yes, approve W1 to W4, start B3", 5 December 2026). That covers the writes named there and nothing else. Name each write step before you run it. Stop if any count differs from the expected number.
- The code is on branch `fix/boundb-duplicate-date-repair-20261205` (commit `63ed83e` plus a docs commit). It is **not** on `main` and the PR is not merged. Run `git fetch origin`, then `git switch fix/boundb-duplicate-date-repair-20261205`. `main` is `c2d784e` (PRs #179 and #180 merged). Never push to `main`; use `gh` for GitHub.
- The only expected local change is `src-tauri-shell/gen/build-info.json`. Never stage it. Keep `src-tauri-shell/Cargo.toml` CRLF.
- Quote every script path (the project path has a space). Run long checks as a detached script with a log. Use Vitest with `--dir src`.
- The owner is on a single PC. Before desktop work ask them to keep it unlocked and awake and to keep a full-screen video off the screen. Warn before the real mouse pointer moves.

## What is done

- B1 plan written. B3 code written, tested and committed: new `src-tauri-shell/src/database/duplicate_date_repair.rs` (Preview, Apply), a new box "Legacy duplicate dates" in the Binary EOD Parity window (Commands palette, "Binary EOD Parity Tool"), typed word `REPAIR`.
- Checks on `63ed83e`: rustfmt PASS; Rust 1,570 passed, 0 failed; typecheck PASS; full Vitest 2,321 passed, 1 skipped.
- Portable rebuilt from `63ed83e`: EXE SHA-256 `E5BB1BB1A97E91ABF7B18EDADAD25BB95114C7C908E230A98BD56EA2C87BBEB8`, `release\tauri-portable-win\EOD Chart Portable\EOD Chart.exe`. `Cargo.toml` unchanged by the build. Do not rebuild unless code changes.
- Rehearsal copy of `EOD DATABASE`: `tmp\fixtures\boundB\rehearsal\EOD DATABASE COPY` (34,060 files, 2,281,120,108 bytes, identical to the original). Baseline of the copy: NSE 11,518,699 rows; 89 files with repeated dates; 6,107 extra rows.
- Preview on the copy (in the app) gave exactly: 89 files, 4,418 dates, 6,107 rows. Removed-row evidence saved: `tmp\fixtures\boundB\removed-rows-preview-copy.json` (SHA-256 `09F4D5E532A04F6F7A8FC91E0738F5995654883C3385A440BF4663A63BEB6124`; by rule: 3,988 previous-close, 428 nearest-close, 2 highest-volume dates).
- **Apply has NOT been run on the copy. `EOD DATABASE` has NOT been touched** (its files last changed 4 December).

## Open items and cautions

1. **Bitdefender popup at 13:02 IST ("Infected item detected"): explained by the owner's screenshot.** It named `C:\Users\dharm\.kiro\crew\scratch\bdf48b84\424ezfso.dll`, the temporary helper that an agent PowerShell `Add-Type` step (mouse click via `mouse_event`) tried to compile. It was not the EOD app and not a price file; Bitdefender did not quarantine it. Do not ask the owner again. Do not use `Add-Type` or `mouse_event`; use the `computer_click` tool with `click_method: "global"` and `System.Windows.Forms.SendKeys` (worked without compiling). If Bitdefender ever names the EOD app or a database file, stop and ask the owner to allow it; do not work around it.
2. The app (process `EOD Chart`) may still be running on the copy. The profile file `C:\Users\dharm\OneDrive\Documents\EOD Chart Profile\database-registry.json` was edited so `lastActivePath` is the copy. Original is saved at `tmp\fixtures\boundB\database-registry.before.json` (SHA-256 `C01F29421CFF65C49F65BECB816BC010BC7F9764DD57B70213F03938CF488FB4`; its original `lastActivePath` was `New Database`). Restore it exactly when the rehearsal is done and again at the very end; the app must be closed when you change it.
3. Cosmetic: while the repair preview runs, the "Run Validation" button reads "Running..." (shared busy flag). Not a data issue; leave unless the owner asks.
4. Small tool tips: the first read of a new PNG screenshot sometimes says "ENOENT"; read it again. Element numbers in the app tree shift; `computer_click` by screen position (x = image_x * 1.5, y = image_y * 1.5 for the 1280x720 screenshots) works. Screenshot script: `tmp\fixtures\boundB\shot2.ps1` (change the file name inside before each run).
5. Still open from Bound A: a Bhavcopy download that imports new rows was not tested (nothing missing on `New Database`).

## Steps to do (B4)

1. The Bitdefender alert is explained (item 1); no question needed. Start with the rehearsal.
2. **Rehearsal on the copy** (app already open on it, or relaunch the rebuilt EXE after setting the registry as in item 2): open Commands, "Binary EOD Parity Tool"; Preview; type `REPAIR`; Apply. Expect: 89 files written, 6,107 rows removed, sidecar rows published 89, no warnings. Then close the app and recount the copy read-only with Python (the byte format is in `src-tauri-shell/src/database/binary_eod.rs`: 128-byte header, 64-byte records, date at offset 0): NSE rows 11,512,592 (11,518,699 minus 6,107); repeated dates 0; every other `.eod` file and `market-data.sqlite3` SHA-256 unchanged from the `EOD DATABASE` originals; sidecar `eod_binary_state.sqlite` has 89 changed rows, all `VERIFIED`, matching the new files (`record_count`, `file_length`). Spot check RELPETRO (1995-09-07 one row) and ESTL (2005-06-14 one row, close 54.25).
3. Close the app. Restore the registry file exactly (hash check).
4. **Writes on `EOD DATABASE`, each named first, app closed:**
   - W1: copy the 89 `.eod` files (list in `tmp\fixtures\boundB\b1-scan.json`) and `eod_binary_state.sqlite` (plus `-wal` and `-shm` if present) to `backups\pre_boundB_eod_dedupe_<IST timestamp>\` with a SHA-256 manifest. `scripts\create-project-backup.ps1` skips `EOD DATABASE`, so copy by hand and verify every hash.
   - W2: put the removed-row evidence JSON (and a CSV made from it) in that folder and in `tmp\fixtures\boundB\`.
   - W3 and W4: set the registry so the app opens `EOD DATABASE`, open the Binary EOD Parity window, Preview (must show 89 / 4,418 / 6,107), type `REPAIR`, Apply. Copy the repair JSON from the window and compare it with the evidence file.
5. Verify read-only: duplicate dates 0 in all four exchange folders; rows in the 89 files fell by exactly 6,107; all other price files and `market-data.sqlite3` unchanged (SHA-256 against the W1 manifest for the sidecar-free files; for the 33,871 other `.eod` files compare size and modified time against the earlier listing, or hash a sample plus all NSE files). Open RELPETRO and ESTL charts: one bar per date. Run a scanner on one repaired symbol: no "duplicate" refusal.
6. Restore the registry (`lastActivePath` back to `New Database`). Close the app.
7. Docs: add the results to `HANDOFF.md`, the Bound B change record (`docs/changes/2026-12-05_1320_IST_BOUND_B_DUPLICATE_DATE_REPAIR.md`), the remaining plan status and `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`. Run `scripts\validate-change.ps1 -Profile docs`.
8. Push the branch, open the PR with `gh` (title: "Bound B: repair legacy duplicate-date price files"), read CI live, merge with `gh pr merge --merge` when all checks pass, then update local `main`.
9. Report in plain words: counts before and after, the backup folder and manifest hash, the evidence file hash, and what was not tested.

## Rollback (if any count is wrong after Apply on `EOD DATABASE`)

Close the app. Copy the 89 files and `eod_binary_state.sqlite` back from the W1 folder and check every SHA-256 against the manifest. The owner's older ZIP copy of `EOD DATABASE` is a second fallback. Report before doing anything else.

## After Bound B

Next in the [remaining implementation plan](2026-12-05_IST_REMAINING_IMPLEMENTATION_PLAN.md): Bound C (data-safety "Later" items; 395 of the 409 pending Rights lack ratio and issue price, A6 finding) and Bound D. Ask the owner which model to switch to before each step.
