# BHAV-RECOVERY-01B production forward recovery

**27 November 2026, 12:02 IST. Production recovery and normal Update remain HOLD.**

## Authority and scope

Project E:\TA Projects\EOD Charting Platform. Candidate branch fix/bhav-recovery-01b-production-20261127, based on local main 42b48f078d1c39d9e5e7ac291d6d9f3086bf5ac1. Local HOLD 8a7f21dac338c3760358f2190c788d9774c96afa remains at parent 7705a8dcfced706bb8049c28b9aafa66d1fa13d4. The accepted portable is build 20261127.014028 from f2398acac9b3d8394d8df0000f8518aac93320e3, SHA-256 67BDAAC606A0DA0FD3D44A28661586B8EE7F7A78D11D303449CE859EDA29DC17.

The previous recovery fixture exercised a synthetic TempDir and the test namespace. The candidate adds a Windows maintenance path before Tauri startup. The normal Bhavcopy RECOVERY_ERROR gate, accepted download/coverage decisions, background checkpoint behavior, binary format, worker limits and renderer are preserved.

Inspected AGENTS.md, the three current trackers, the RECOVERY-01A/01B records and all five HOLD changes, accepted Bhavcopy closeouts, the storage, lease, recovery, security, index alias and coverage implementation, the normal portable tooling, and retained PROD-DB-01 and 01B evidence. No actual database or live data was accessed. No source commit, publication or merge occurred.

## Implementation

- Explicit command shape is EOD Chart.exe --maintenance-bhavcopy-forward MODE PLAN_JSON PLAN_SHA256 CONTROL_DIR [ROLLBACK_SHA256]. Draft, preview and backup require the seed/plan digest. Apply, resume and verify also require the exact rollback receipt digest. The control directory is outside the database. Use a separately retained directory and preserve its evidence.
- Draft checks the evidence and session, then emits a proposed plan with full state and unrelated inventory digests. Preview admits the finalized plan under the production lock namespace without changing database files, session states, participant registration, alias markers or admission evidence. Backup copies and verifies the scoped originals and records explicit absences, identities, byte counts, SHA-256, Windows file attributes, permissions digest and creation/modification times.
- The Windows maintenance entry holds the exclusive database-use permit, operation/lifecycle guards, canonical folder and physical SQLite leases. It rejects SQLite filename aliases, unrelated canonical work, reparse points, and session/identity mismatches. Directory and binary handles make existing external writers fail admission and hold verified files through the final gate. A target handle is released immediately before its own Windows replacement and reacquired immediately after. The approved operational boundary must exclude unmanaged writers during the replacement and SQLite index publication windows.
- The exact approved journal is requalified with current security and additive index rules without creating admission artifacts or mutating journal input. Original and reconstructed complete images are checked with streaming digests. The alternate previous close derives from the preceding row of the stably ordered batch only when the current value is zero and the preceding close is nonzero. The first row and supplied values are preserved. The fixture checks the BANKNIFTY values 607924000 and 615185000.
- Apply requires all-files preflight, a verified rollback receipt and available disk space. It persists intent before mutation, stages and flushes each exact image, verifies it, and replaces the destination with the existing Windows write-through replacement. Resume accepts exact originals or exact completed images and rejects partial tails. Sidecar publication uses the existing generation and verifies the complete affected scope and unrelated state. Main SQLite including its WAL family stays pinned and byte-identical. A separate completion receipt records counts by exchange/date and final image/index/manifest digests. No download log, attempt, or coverage receipt is synthesized.
- The original manifest and journal remain in the verified rollback inventory outside normal checkpoint cleanup. Only after final verification and the durable completion receipt does the command directly replace the original manifest with CHECKPOINTED. No intermediate state releases the existing gate. Verify and repeated resume recheck the completed manifest, data and receipt before ordinary application cleanup.
- The candidate build uses the existing shared Cargo target. The optional build metadata override reads candidate metadata under project tmp. The portable runner's CandidateRoot mode requires a fresh output below tmp and the executable SHA-256 recorded when the candidate build finished. Existing normal build and packaging paths remain the default.

## Pinned evidence and rollback

PROD-DB-01 SHA-256 5BB9705797D4D17962823E6DFD949CC3AE18C9DEF7327854DD75B60C691D6043. Earlier 01B per-file evidence SHA-256 E195E89571B5B2C4F485E62867EE05F4A9A8A41065C15A39F25973D6D272DC13. Both archives were read without opening either live database.

The offline seed is unapproved. Its SHA-256 is 1AE2C718290DE5DDFE61C01DD3B0BC0AB691B3AF165662662E9673DA0F7E22B8. It binds 26,850 journal records, 26,347 missing rows in 9,558 files, 503 retained rows in 193 files, 276 retained normalization differences and 9,751 index keys including 55 missing entries. The replacement preimages total 662,002,752 bytes. The operational session is 20261124T170855.204722Z-p43160-0 and remains on HOLD.

The rollback inventory includes the main SQLite database and WAL/SHM/rollback-journal siblings, the database manifest, the sidecar family, the exact recovery directory and temporary names, staging entries and every potentially replaced binary. The special lease leaves participant and alias records unchanged. A rollback restores the blocking manifest first and retains the original SQLite physical identity. The fixture rehearsed restoration of the changed binaries and sidecar with their timestamps, verification of the existing WAL view, and reopening of the exact original blocked session. Production rollback must use a separately reviewed procedure. Recovery cannot substitute either historical archive for a current rollback receipt.

Windows file flush and MoveFileExW write-through were exercised on process interruption. Microsoft documents a separate administrator-only volume flush. The full multi-file sequence was not tested against arbitrary storage power loss. [MoveFileExW](https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-movefileexw) · [FlushFileBuffers](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-flushfilebuffers) Controlled production execution requires a maintenance window excluding external writers, a freshly re-pinned plan, independent review of the scoped rollback point and approval of the storage durability assumptions. Historical duplicate-date files, header exceptions, held rows and source gaps are outside this recovery.


## Validation and local candidate

After Windows directory/file pinning, all 27 recovery tests passed including eight forward-recovery tests. A child process terminated after a replacement and resumed under the production namespace. Tests exercised WAL-aware rollback, late and partial-tail conflicts, staged-write interruption, a busy sidecar, repeated invocation, no coverage synthesis and the final gate. The packaged executable separately exercised the actual headless entry point, including rejection of existing external write handles.

Serial offline shared Cargo regression filters passed before final file pinning. The final recovery suite and optimized Rust build cover those changes.

- recovery. 27 passed; 0 failed; 0 ignored.
- canonical-lease. 2 passed; 0 failed; 0 ignored.
- binary-eod. 29 passed; 0 failed; 0 ignored.
- binary-state. 11 passed; 0 failed; 1 ignored.
- security. 27 passed; 0 failed; 0 ignored.
- index-aliases. 1 passed; 0 failed; 0 ignored.
- index-fallback. 22 passed; 0 failed; 1 ignored.
- coverage. 9 passed; 0 failed; 0 ignored.
- all-bhavcopy. 207 passed; 0 failed; 5 ignored.

The validation runner recorded the exact offline shared Cargo preview/run commands. Shared Cargo check passed. Focused Vitest passed 54 tests in eight files, and npm run typecheck:renderer exited 0. Vite production build transformed 854 modules. Shared Cargo release build used --release --features custom-protocol. The first staging attempt failed on a parent-directory type check. The guard now validates DirectoryInfo and reparse attributes. The same optimized executable was then staged in the fresh candidate output. Portable preparation and the packaged headless fixture exited 0.

Unscoped Rustfmt returned 1 after main.rs recursively traversed untouched child modules with existing formatting differences. The real toolchain passed all touched Rust files with --config skip_children=true. Both transcripts and Git whitespace results are retained.

Candidate build 20261127.120450-bhav-recovery-01b. Executable path E:\TA Projects\EOD Charting Platform\tmp\BHAV-RECOVERY-01B-20261127\candidate\portable\EOD Chart Portable\EOD Chart.exe. SHA-256 243B7957D79CAF5808CC2A755AFFF3AE3E49D7DC3001C64CC27339EB6A6BA18A.

Scoped source backups are pre_opencode_changes_20261127_113530_bhav-recovery01b-production and pre_opencode_changes_20261127_114712_bhav-recovery01b-isolated-packaging. The evidence inventory lists all changed files and preserved user modifications.

Implementation GO for owner review of the local candidate and fixture evidence. Resolve full formatter scope before publication. Production recovery and normal Bhavcopy Update remain HOLD. The evidence-only seed has no live plan or rollback receipt. Physical power loss was outside fixture validation.

## Final validation stopped on a restart defect

**27 November 2026, 13:11 IST. Implementation closeout HOLD. Publication, production recovery, and normal Bhavcopy Update remain HOLD.**

Reverified pinned main, the local HOLD ref, all 16 candidate files against the original evidence inventory, the candidate executable hash, and the original evidence archive. Also verified all 35 accepted portable files and both protected local modifications. The current candidate was reused without a rebuild.

The independent review found that checkpoint staging calls the shared atomic writer, which creates a sibling named manifest.<pid>.<ordinal>.tmp before renaming it to manifest.checkpoint. If interrupted before that rename, the durable recovery intent and completion receipt can coexist with an original RECOVERY_ERROR manifest and this temporary file. Resume only admits candidate.eod and manifest.checkpoint in its staging directory. It rejects the writer's own temporary file with Unexpected staging inventory.

The released candidate reproduced the refusal on a synthetic Windows fixture. Baseline packaged draft, preview, scoped backup, apply, verify, and idempotent resume exited 0. The harness then reconstructed the pre-rename state using the exact checkpoint manifest bytes verified against the durable completion receipt, keeping the original RECOVERY_ERROR manifest active. Resume exited 1. All fixture file hashes remained unchanged, and the active gate remained blocked. The reproduction reconstructs the interruption state and does not claim a timed process or power interruption at that instruction.

Stopped under the owner's defect rule. The isolated recursive Rustfmt baseline comparison, final Rust regressions, 9,751-file scale measurements, and further default packaging validation remain pending. No implementation file changed. The scoped documentation backup is backups/pre_opencode_changes_20261127_131045_bhav-recovery01b-closeout-hold.

Next step is approval for a focused checkpoint-staging correction. Include the checkpoint staging file in the explicit recovery-owned inventory, handle an interrupted partial or flushed staging write under the existing durable intent, and exercise that exact window before resuming validation. Preserve refusal of unexpected staged files.

## Restart correction and final synthetic validation

**27 November 2026, 13:53 IST. Implementation validation GO for the local candidate. Publication, production recovery and normal Bhavcopy Update remain HOLD.**

Verified all 16 input hashes and archive CRC against the prior closeout. Main 42b48f078d1c39d9e5e7ac291d6d9f3086bf5ac1 and HOLD 8a7f21dac338c3760358f2190c788d9774c96afa are unchanged. The correction changed only forward_recovery.rs and its tests. This record and the three live trackers were updated after the checks. Scoped pre-edit backup: backups/pre_opencode_changes_20261127_133140_bhav-recovery01b-restart-correction.

Recovery writes the fixed manifest.checkpoint file by exclusive creation, syncs it, verifies its bytes and replaces the live manifest only at the final gate. Resume validates the entire staging directory before cleanup. A single deterministic or exact legacy manifest temporary name is eligible only with a verified matching durable intent and completion receipt, and only when its bytes match a prefix of the approved manifest. Unexpected files, duplicate checkpoint entries, aliases and reparse points are rejected. The existing RECOVERY_ERROR, rollback preimages, byte preservation and normal Bhavcopy gate are unchanged.

Focused Windows recovery tests passed 10/10. A child process exited after deterministic staging creation and again after the flushed write before checkpoint replacement. Fixtures exercised partial and flushed legacy artifacts, restart, repeated verification, unexpected inventory and hard-link refusal. Privilege 1314 prevented the file symlink fixture. The packaged executable separately refused a directory junction at the staging root, then recovered the reconstructed legacy pre-rename case and passed verification and idempotent resume.

Final-source offline Rust suite results are below. The Bhavcopy filter includes security admission, additive index and coverage tests.
- bhavcopy — 207 passed; 0 failed; 5 ignored.
- binary — 29 passed; 0 failed; 0 ignored.
- candidate-release — exit 0.
- index — 11 passed; 0 failed; 1 ignored.
- index_alias — 1 passed; 0 failed; 0 ignored.
- leases — 2 passed; 0 failed; 0 ignored.
- recovery — 29 passed; 0 failed; 0 ignored.
- tauri-check-default-metadata — exit 0.

Bare recursive Rustfmt exited 1 on isolated pinned main and candidate, with byte-identical normalized diagnostics across the same 39 untouched files. All touched Rust files passed with child traversal disabled. The canonical recursive gate still fails and was preserved. Formatting the baseline files requires a separately approved scope.

The synthetic scale fixture matched 9,751 files, 26,347 additions, 503 retained records and 662,002,752 bytes of replacement preimages. It used one synthetic exchange with the historical file size and tail-count distribution from the inspected evidence. The executable was terminated after 2 replacements. Restart and verify passed. All final file hashes, retained timestamps, relevant index rows, main SQLite identity, unrelated file and metadata were verified. The scoped rollback replay restored all baseline binary hashes and timestamps, the original index bytes and the blocking manifest. Physical power loss was outside this test.

Measured per-command elapsed time: draft 40.264s, preview 21.307s, backup 101.271s, apply 76.683s, resume 201.147s, verify 29.489s. Rollback 27.149s. Peak working set 63,721,472 bytes. Peak sampled handles 9,933 at 25 ms polling. Maximum measured logical fixture size 1,374,163,799 bytes, including rollback copies. See the phase JSON for observed disk free space and per-command measurements.

The regular Cargo check used default metadata. The no-argument packager used a fresh shadow root and protected default metadata with only its input EXE path redirected to the shared output. The isolated candidate reused byte-verified renderer assets and built the corrected executable once using shared offline Cargo. Candidate build 20261127.133820-bhav-recovery-01b-restart SHA-256 40DA16358EE4B0877899DB40159A124815DF5200DDCAAD821A953C1CF241FF70. The exact executable passed the small and scale Windows fixtures. The prior candidate, all 35 accepted portable files, and both protected local modifications are unchanged.

Next gate is owner review of this local candidate. A clean canonical recursive check requires separate baseline formatting authorization if the exact zero-exit policy is to be satisfied. Production execution still requires owner approval, a fresh exact plan, verified current rollback point and a controlled maintenance window.

The verified restart closeout evidence is `C:\Users\dharm\Downloads\BHAV-RECOVERY-01B_Restart_Final_Validation_2026-11-27_135303_796763_IST.zip` with SHA-256 `BA55BDC8C76640802441AD4F16194870BFC8F3A12DF5B0A820B58BD055745A73`. Its inventory records the documentation as it stood when the archive was sealed. This evidence pointer was added afterward.

## Canonical Rustfmt closeout HOLD

**27 November 2026, 17:39 IST.** Canonical Rustfmt generated identical output in isolated copies of pinned main and the candidate for all 39 owner-approved baseline files. The verified outputs were applied after backup at `backups/pre_opencode_changes_20261127_173033_bhav-recovery01b-canonical-rustfmt`. Recursive Rustfmt and Git whitespace checks passed. The existing recovery source hashes matched the sealed restart evidence.

Completed offline shared-target Rust checks:

- bhavcopy — 207 passed, 0 failed, 5 ignored.
- binary — 29 passed, 0 failed, 0 ignored.
- corporate_action_imports — 581 passed, 0 failed, 19 ignored.
- index — 11 passed, 0 failed, 1 ignored.
- index_alias — 1 passed, 0 failed, 0 ignored.
- leases — 2 passed, 0 failed, 0 ignored.
- recovery — 29 passed, 0 failed, 0 ignored.

The shared runner refused to start the database deletion filter when it detected a concurrent release build. During that build, protected local `src-tauri-shell/gen/build-info.json` changed from SHA-256 `7383ED9FC0481C58F8C44BB05B476F25EAE598CAC8A0DD2EFE521B27BD395AA3` to `1BF15E6545A15D56989540CD4C9F6D388F9397774E583C11C1B860F6C4C07B96`. The concurrent processes and protected files were left alone. Preservation differences are recorded in the evidence ZIP.

Database deletion, index alias history, app profile and plugin data regressions, Cargo check, the one portable rebuild, and its packaged fixtures remain pending. The latest accepted recovery evidence applies to `20261127.133820-bhav-recovery-01b-restart`, SHA-256 `40DA16358EE4B0877899DB40159A124815DF5200DDCAAD821A953C1CF241FF70`. The 9,751-file synthetic fixture was retained. Physical power loss and production data behavior remain unverified.

Publication recommendation is HOLD. Resume after the concurrent build has finished and the owner has resolved the protected metadata pin. Verify all preservation paths before resuming the remaining commands. Production recovery and normal Bhavcopy Update remain HOLD. The draft publication inventory, formatter patch and actual validation logs are in `Downloads/BHAV-RECOVERY-01B_Canonical_Rustfmt_HOLD_2026-11-27_173958_503024_IST.zip`.
