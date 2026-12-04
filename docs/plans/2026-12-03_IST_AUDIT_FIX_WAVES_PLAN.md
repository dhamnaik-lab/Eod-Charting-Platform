# Audit fix waves plan (3 December 2026, IST)

Source: the complete read-only repository audit of `main` `3ec0a559837c0e6f702c727fda55f84f0d4f26a8` (108 unique findings: 0 Critical, 3 High, 30 Medium, 44 Low, 31 Info). The full findings and logs are in the owner's evidence ZIP `EOD_Repository_Audit_3ec0a55_20261203_1430_IST.zip` (Downloads, SHA-256 `AAC63E03C605EF20E84F472A455AC829E52EB00ECC2F043381580E2477D28164`). Finding IDs below (AUD-x-nn) refer to that report.

This plan is the owner-approved order of work. Each wave is one pull request unless noted. Start a wave only after the owner says so.

## Working rules for every wave

1. `git fetch`, then check `main` and the wave branch for changes made from other tools (Codex, Claude, Antigravity, ChatGPT web chat or GitHub web edits).
2. New feature branch from current `main`. Never push to `main`.
3. Back up every file in scope with `scripts/create-project-backup.ps1 -ShortName <name> -Paths @('relative\path', ...)`. Paths must be workspace-relative (absolute paths are silently skipped). Verify every file is in the backup with a matching SHA-256.
4. Small edits. Keep CRLF line endings.
5. Tests: `rustfmt --edition 2021 --check` on changed Rust files; shared Cargo check and focused tests through `scripts/Invoke-EOD-SharedCargo.ps1` (Preview, then Run, one at a time); `npx.cmd vitest run --dir src <paths>`. After any Rust formatting change, run the full Vitest suite, because renderer tests pin hashes of Rust source.
6. Data checks run directly on the original `EOD DATABASE` (owner decision, 3 December 2026). No database copies. Close the app first. Name any test that writes data (download, approve, delete, recovery apply) before running it. The owner keeps a ZIP copy of that database. Known damage there (the pending Bhavcopy recovery session) can affect results; report it as known.
7. The owner rebuilds the portable exe in PowerShell. Give one copy-paste block when a rebuild is needed.
8. Update `HANDOFF.md`, the phase tracker and a change record after a confirmed PASS. Open the PR with `gh`; the owner merges.
9. Save tokens: short replies, small targeted reads, helpers only for parallel work.

## Owner decisions (3 December 2026)

| Finding | Decision |
|---|---|
| AUD-C-01 worker cap | Keep the Bhavcopy binary and checkpoint cap at 2; AGENTS.md corrected in Wave 1; re-benchmark on the SSD before raising it |
| AUD-C-03 activity report | A source failure on a saved-holiday date shows as Failed, with the holiday as context |
| AUD-D-04 scanner prices | Show a "Raw prices" label first; adjusted scanning is a later design |
| AUD-B-07 revoke | Plan an in-app revoke later; until then, restore from a database backup |
| AUD-C-10 unknown NSE series | Keep holding them, with a clear message |
| Testing database | Test on the original `EOD DATABASE`, no copies; a new clean database is created after all fixes |

## Waves

| Wave | Name | Size | App change | Owner rebuild |
|---|---|---|---|---|
| 1 | Safe base: format, Windows CI tests, report-only checks | small | no | no |
| 2 | Bhavcopy recovery (BHAV-RECOVERY-01B) | large | yes | yes |
| 3 | Library security updates | medium | yes | yes |
| 4 | Price-data checks | small | yes | yes |
| 5 | Crash-safe saving | large | yes | yes |
| 6 | Stricter approvals | medium | yes | yes |
| 7 | Workspace and chart fixes | small | yes | yes |
| 8 | Clean-up, limits and labels | small | yes | yes |

### Wave 1: safe base (done, PR #159 merged at `2ca31da`)

- Findings: AUD-I-01, I-02, I-03, I-04, F-05.
- Formatted 40 Rust files (format only). The Windows x64 CI job runs the full Rust suite. The rustfmt gate covers every Rust file. Clippy, `cargo audit` and `npm audit` run as reports.
- The new Windows job found four environment-dependent tests and one hash pin; all fixed.
- Record: [Wave 1 change record](../changes/2026-12-03_1500_IST_AUDIT_WAVE1_CI_AND_FORMAT.md).

### Wave 2: Bhavcopy recovery first

- New-chat prompt: [Wave 2 prompt](2026-12-03_IST_WAVE2_BHAVCOPY_RECOVERY_PROMPT.md).

- Problem: on `EOD DATABASE`, every Bhavcopy download stops at "Recovering 1 pending Bhavcopy import session(s)" with "Bhavcopy recovery session 20261124T170855.204722Z-p43160-0 requires operator review". `New Database` has no pending session, so it works. This is the RECOVERY_ERROR from 24 November (26,347 missing append records; HANDOFF BHAV-RECOVERY-01A entry). AUD-A-01 describes the same failure class.
- Existing work: branch `codex/bhavcopy-wip-20261129` at `d4e9766` holds the 01B forward recovery (`bhavcopy_recovery/forward_recovery.rs`), BSE transport (SOURCE-02), historical dates (BOUNDARY-01), the date-range pickers and the 28-29 November build tooling. Its 01B record stopped on a restart defect on 27 November; final formatter scope, scale measurements and packaging checks were pending.
- Steps:
  1. Read-only: compare the branch with current `main`; list what each of its five commits needs.
  2. Read-only diagnosis of the pending session on `EOD DATABASE` (journal, baselines, plan preview).
  3. Split the recovery part onto a new branch from `main`; fix the restart defect; add the AUD-A-01 torn-tail case; run the recovery, binary EOD and Bhavcopy tests.
  4. Owner rebuilds the portable. The recovery apply on `EOD DATABASE` is a write step: app closed, ZIP copy confirmed, owner's yes.
  5. Afterwards a normal Bhavcopy Update on `EOD DATABASE` must run.
- The other WIP parts (BSE transport, historical dates, date pickers, build tooling) follow as their own small PRs, or are kept on the branch, as the owner chooses.
- Outcome (3 December 2026): the diagnosis found no torn tail. The rollback check refused 276 previous-close values that the writer had filled. The owner chose Plan B: a small fix to the normal recovery path on `fix/bhav-recovery-01b-20261203`, with the AUD-A-01 torn-tail case and a guarded retry of a refused rollback. The 01B maintenance command stays on `codex/bhavcopy-wip-20261129`. Rust and CI checks passed; on the owner's rebuild the stuck session recovered (26,850 rows) on `EOD DATABASE`, a normal Date Range download ran and the chart check passed (3 December 2026, 20:13 IST). [Wave 2 change record](../changes/2026-12-03_1940_IST_WAVE2_BHAV_RECOVERY_ROLLBACK_MATCH.md).
- Why first: the database is needed for daily work and for data checks in later waves, and Waves 4 and 5 change the same Bhavcopy and recovery files.

### Wave 3: library security updates

- Source: the Wave 1 `cargo audit` report: 23 advisories. Active paths first: `rustls` 0.23.37 (RUSTSEC-2026-0285, -0346, -0348, -0349), `rustls-webpki` 0.103.13 (-0382), `webpki-roots` 1.0.6 (-0381), `libsqlite3-sys` 0.28.0 (-0459, bundled SQLite), `url` 2.5.8 (-0592). `npm audit`: 0.
- Change: lock-file updates within compatible versions; `rusqlite` upgrade for the new SQLite. Then decide on `zip` (unused extract paths) and the QUIC crates.
- You will notice: nothing. Check: open charts and run a download on `EOD DATABASE` after the rebuild.
- Split (owner decision, 3 December 2026): Wave 3a updates only `Cargo.lock` (16 advisories). Wave 3b upgrades `rusqlite` to 0.43 (`libsqlite3-sys` 0.40) after 3a merges. `zip` 0.6.6 stays: its six advisories cover extract, stream-reader and AES paths the app does not use. [Wave 3a change record](../changes/2026-12-03_2250_IST_WAVE3A_LOCKFILE_SECURITY_UPDATES.md) (merged, PR #162). [Wave 3b change record](../changes/2026-12-03_2345_IST_WAVE3B_RUSQLITE_SQLITE_UPDATE.md).

### Wave 4: price-data checks

- Findings: AUD-A-03, A-04, A-09, A-08, A-05, C-02, C-11, C-14.
- Change: reject impossible equity rows (zero or non-finite prices, high below low, negative volume) and keep them as held evidence; check file length and header before appending; delete quotes header-first with a disk sync; one record per date; safe file names from downloaded symbols; no company-name or group columns as symbols; real date check for manual holidays.
- You will notice: rejected rows in the download log instead of on charts.
- Split (owner decision, 4 December 2026): Wave 4a covers C-02, A-05, C-11 and C-14 ([Wave 4a change record](../changes/2026-12-04_0040_IST_WAVE4A_PRICE_ROW_CHECKS.md)); Wave 4b covers A-03, A-04, A-08 and A-09. A read-only scan showed official rows whose close lies outside high-low, so 4a does not require `low <= close <= high`. 4a merged (PR #164). 4b (PR #165) passed rebuild and delete-and-restore acceptance on 4 December 2026. [Wave 4b change record](../changes/2026-12-04_0130_IST_WAVE4B_PRICE_FILE_SAFETY.md); the 89 legacy NSE files with duplicate dates need a separate repair plan.

### Status (4 December 2026, 02:15 IST)

| Wave | State | PR |
|---|---|---|
| 1 Safe base | merged | #159 |
| 2 Bhavcopy recovery | merged; stuck session recovered | #161 |
| 3 Library security updates | merged (3a, 3b); `cargo audit` 23 to 6 (all `zip`, unused paths) | #162, #163 |
| 4 Price-data checks | merged (4a, 4b) | #164, #165 |
| 5 Crash-safe saving | merged (5a whole-file replacement, owner option A; 5b safe window close) | #166 |
| 6 Stricter approvals | merged (6a auto-approve removed, setting protected, approvals take the price-store permit; 6b scan never approves, Dividends only via their own path, 7-day previous-close limit); accepted on `New Database` | #168, #169 ([6a](../changes/2026-12-04_1300_IST_WAVE6A_APPROVAL_GATES.md), [6b](../changes/2026-12-04_1415_IST_WAVE6B_SCAN_LINK_DIVIDEND_BASIS.md)) |
| 7 Workspace and chart fixes | merged: 7a (E-01, E-06) #171; 7b (E-03, E-04) #172; 7c (E-02) #173; [Wave 7 prompt](2026-12-04_IST_WAVE7_WORKSPACE_CHART_PROMPT.md) | [7a](../changes/2026-12-04_1540_IST_WAVE7A_WORKSPACE_SETTINGS_SAFETY.md), [7b](../changes/2026-12-04_1620_IST_WAVE7B_CHART_SCALE.md), [7c](../changes/2026-12-04_1720_IST_WAVE7C_AUTOSAVE_DATABASE_BINDING.md) |
| 8 | 8a (#175) and 8b (#176) merged; 8c docs in PR ([record](../changes/2026-12-05_0035_IST_WAVE8C_DOCS.md)). Earlier: 8a built and tested on `fix/wave8a-backend-data-safety-20261204` ([record](../changes/2026-12-04_1900_IST_WAVE8A_BACKEND_DATA_SAFETY.md)); 8a and 8b accepted on `New Database` (PR #175, PR #176); 8b on `fix/wave8b-download-link-labels-20261204` ([record](../changes/2026-12-04_2100_IST_WAVE8B_DOWNLOAD_LINK_LABELS.md)), stacked on 8a; 8c next; [Wave 8 prompt](2026-12-04_IST_WAVE8_CLEANUP_LIMITS_LABELS_PROMPT.md); models per step in the [remaining-work plan](2026-12-04_IST_REMAINING_WORK_AND_MODEL_PLAN.md) | |

### Wave 5: crash-safe saving (alone)

- Findings: AUD-A-02, H-03, A-01 (remaining part), I-06.
- Change: historical insert, tail rewrite and update write a temporary copy and swap it in (or keep a before-image in the journal); window close asks while a price save is running; recovery cleans a torn tail when the earlier data is intact; new fault-injection tests in scratch folders.
- You will notice: a prompt when closing during a download. Old-date downloads may be slightly slower; this is measured.

### Wave 6: stricter approvals

- New-chat prompt: [Wave 6 prompt](2026-12-04_IST_WAVE6_STRICTER_APPROVALS_PROMPT.md).

- Findings: AUD-B-01, B-02, B-03, B-04, B-05.
- Change: the backend checks the auto-approval setting itself (or the command is removed); `explicitApprovalOnly` defaults to true and the setting key is protected; manual approve takes the price-store lock ("busy" during a download); Load & Validate reports a link candidate instead of marking APPROVED; Dividend and Rights approvals need a recent previous close.
- You will notice: a few items wait in Ready for your Approve.
- Split (owner, 4 December 2026): 6a locks and gates (B-01 command removed, because `EOD DATABASE` stores the old auto-approval setting as `true`; B-02; B-03), then 6b scan link candidate and Dividend/Rights previous-close limit (B-04, B-05).

### Wave 7: workspace and chart fixes

- New-chat prompt: [Wave 7 prompt](2026-12-04_IST_WAVE7_WORKSPACE_CHART_PROMPT.md).

- Findings: AUD-E-01, E-06, E-02, E-03, E-04.
- Change: a bad saved layout keeps the good tabs, keeps a backup and warns; a finished scan merges its settings instead of overwriting; workspace saves name their database; log scale pads in log space; tick spacing follows the data.
- You will notice: log scale works on long charts; low-priced stocks get more price labels.

### Wave 8: clean-up, limits and labels

- Findings: AUD-H-01, A-06, L-02, A-16, C-05, C-06, F-02, C-03, D-04 (label), C-10 (message), K-01, K-03, K-04.
- Change: poisoned locks recover; a failed price save is reported and logged; Bhavcopy downloads get size limits and a redirect policy; URL overrides accept only official https hosts; external links https only; activity report shows Failed on saved-holiday source errors; scanner results show "Raw prices"; a clear message for held NSE series; documentation updates.
- Split: 8a backend data safety (H-01, A-06, A-16, L-02); 8b download and link safety plus labels (C-05, C-06, F-02, C-03, D-04 label, C-10 message), stacked on 8a so one rebuild covers both; 8c docs (K-01, K-03, K-04).
- New-chat prompt: [Wave 8 prompt](2026-12-04_IST_WAVE8_CLEANUP_LIMITS_LABELS_PROMPT.md). Model per step: [remaining-work plan](2026-12-04_IST_REMAINING_WORK_AND_MODEL_PLAN.md).

## Follow-ups found during Waves 2 to 5 (not audit IDs)

- 89 legacy NSE `.eod` files with 6,107 duplicate dates in `EOD DATABASE` need a separate, owner-approved repair plan; readers refuse them until then.
- Bound A (5 December 2026, [record](../changes/2026-12-05_0150_IST_BOUND_A_SMALL_FIXES.md)): holidays 2026-09-14, 10-02, 10-20, 11-10 and 11-24 need no work (both databases already hold them from accepted official snapshots); the flaky `CANONICAL_PRICE_STORE_BUSY` quote tests are fixed in tests only (a Linux descriptor copy while a test child starts; confirm on the PR's Linux CI job); the `Cargo.toml` line-ending rewrite is handled by `scripts/run-tauri-build.cjs` (confirm at the A8 rebuild); closing the Download Bhavcopy window now stops a running download (confirm at A8).
- `zip` 0.6.6 keeps six advisories for unused extract, stream-reader and AES paths.
- Wave 6: the "busy during a download" message was not seen on the desktop (each download finished before Approve could be pressed); Rust tests cover it.
- Wave 6: NSE official corporate-action fetch returned `HTTP 403` on 4 December 2026; BSE worked.
- Wave 6: a repair re-download of 2026-11-07..2026-12-03 reported "68 existing, 0 imported", and BSE failed with "Invalid HTTP header" on 16 and 18 November; worth a look in Wave 8.
- Wave 6b: measured in Bound A: of the 409 pending Rights on `EOD DATABASE`, 1 is blocked by the 7-day previous-close limit, 27 have no earlier price and 381 are inside 7 days; 395 lack ratio and issue price (any fix goes to Bound C).
- Wave 7 gaps: the scanner settings re-read (E-06) has no automated or desktop test; the "Saved layout" warning toast was not seen on screen; a view whose high is more than 21x its low was not shown on Log in the app (unit test covers it).
- Final order, batching and cut list: [remaining implementation plan](2026-12-05_IST_REMAINING_IMPLEMENTATION_PLAN.md). Earlier order and model for all remaining work: [remaining-work plan](2026-12-04_IST_REMAINING_WORK_AND_MODEL_PLAN.md) (Runs 1 to 4 plus non-audit work, including DIST-01).

## Later (each needs a short plan before code)

AUD-H-02 (synchronous commands off the main thread), D-01 (renderer cache limit), E-08 (reload only visible tabs after a database change), C-07 (long date ranges in windows), E-05 (JavaScript and alert scans bound to one database), B-07 (revoke), D-04 (adjusted scanning), C-04 (special trading sessions source), L-01 (split very large modules), L-03 (remove retired code), clippy findings, unmaintained and unsound crates from the advisory report.
