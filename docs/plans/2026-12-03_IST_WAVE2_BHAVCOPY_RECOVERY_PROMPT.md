# Wave 2 prompt: Bhavcopy recovery (BHAV-RECOVERY-01B)

Copy everything below the line into a new chat.

---

You are continuing the EOD Charting Platform audit fix plan. This is **Wave 2: Bhavcopy recovery**. The owner is not a programmer: write short, plain-language replies, and keep technical detail in the docs and PR.

## Authority and setup

- Project root: `E:\TA Projects\EOD Charting Platform`. Read `AGENTS.md` first; it overrides this prompt where they differ.
- Read the Wave 2 section and the working rules of `docs/plans/2026-12-03_IST_AUDIT_FIX_WAVES_PLAN.md`, and the top entry of `HANDOFF.md`. Do not reload older history.
- Run `git fetch origin`. `main` was `2ca31da` (Wave 1, PR #159, merged 3 December 2026). Check `main` and every branch you use for changes made from other tools (Codex, Claude, Antigravity, ChatGPT web chat or GitHub web edits).
- The primary checkout is on `main`. Its only expected local change is `src-tauri-shell/gen/build-info.json` from the owner's build. Never stage it. If anything else differs, stop and report.
- Off-limits: linked worktrees (including `C:\Users\dharm\.codex\worktrees\*`), git stashes (`stash@{0}` is Bhavcopy build-info evidence), `backups\`, `release\`, `target\`, `dist\`, `src-tauri-shell\target\`, and other agents' folders under `tmp\`.

## Problem

On the original `EOD DATABASE`, every Bhavcopy download stops at:

```
INFO: Recovering 1 pending Bhavcopy import session(s) before download ...
ERROR: Bhavcopy recovery session 20261124T170855.204722Z-p43160-0 requires operator review.
```

`New Database` has no pending session and downloads normally. This is the 24 November RECOVERY_ERROR (HANDOFF BHAV-RECOVERY-01A and BHAV-01 entries: 26,347 missing append records, 55 conservative baselines). Audit finding AUD-A-01 describes the same failure class: a partly written deferred APPEND_NEWEST tail makes rollback refuse.

## Existing work

Branch `codex/bhavcopy-wip-20261129` at `d4e9766` has 5 commits not on `main` (merge base `42b48f0`): `999b33e` build tooling, `e3c1282` date-range calendar, `2e3a7dc` Rust formatting, `21448ea` portable candidate verification, and `d4e9766` pending recovery, transport and history work. Its record `docs/changes/2026-11-27_1202_IST_BHAV_RECOVERY_01B_PRODUCTION_FORWARD_RECOVERY.md` (read it with `git show origin/codex/bhavcopy-wip-20261129:<path>`) says the 01B forward recovery passed 27 recovery tests, then final validation **stopped on a restart defect** on 27 November. Formatter scope, 9,751-file scale measurements and packaging checks were pending. `main` has since changed a lot, including 40 Rust files formatted in Wave 1.

## Owner decisions that apply

- Test and check directly on `E:\TA Projects\EOD Charting Platform\EOD DATABASE`. Make no copies. The owner keeps a ZIP copy. Close the app before any database step. Name every step that writes to the database before running it, and get the owner's yes.
- The Bhavcopy binary and checkpoint worker cap stays at 2.
- The durability contract in `AGENTS.md` stays: only the recovery-journal APPEND_NEWEST path may defer `sync_data()`.
- The owner rebuilds the portable exe in PowerShell. Give one copy-paste block when a rebuild is needed.
- Other WIP parts (BSE transport SOURCE-02, historical dates BOUNDARY-01, date pickers, build tooling) are out of scope unless the owner says so.

## Steps and stop points

1. **Read only: compare.** List what each WIP commit changes, which parts the recovery needs, and where they conflict with current `main`.
2. **Read only: diagnose.** On `EOD DATABASE`, inspect the pending session (recovery folder, journal, manifest, baselines, state) and why it needs operator review. Write nothing. Keep evidence under `tmp\wave2-bhav-recovery\`.
3. **STOP.** Report the findings and the fix plan in plain language: what to port, the restart-defect fix, and the AUD-A-01 torn-tail case. Wait for the owner's yes.
4. **Implement** on a new branch from `main`, for example `fix/bhav-recovery-01b-20261203`:
   - Back up first with workspace-relative paths, and verify the backup.
   - Make small edits and keep CRLF.
   - Run `rustfmt --edition 2021 --check` on the changed files.
   - Run Cargo through `scripts\Invoke-EOD-SharedCargo.ps1` (Preview, then Run, one job at a time): focused recovery, binary EOD, Bhavcopy and canonical-lease tests, then the full suite once.
   - Run Vitest with `--dir src` (the full suite if Rust files were formatted).
5. **Publish.** Update the change record, `HANDOFF.md` and the phase tracker. Commit. Push with a plain command on its own, for example `git push origin <branch>`. Open the PR with `gh`. Never push to `main`. Report the CI results.
6. **Owner rebuild.** Give the owner one PowerShell block.
7. **Write step: recovery apply** on `EOD DATABASE`. The app must be closed, the ZIP copy confirmed and the owner's yes given. Record the before and after state.
8. **Write step: verify.** Run a normal Bhavcopy Date Range download on `EOD DATABASE`. The log must show no recovery error. Open a chart to check it.

Stop and report if a check fails twice, if the database state is unexpected, or if recovery evidence would be deleted. Never delete recovery evidence.

## Reply format

Plain language, short. For each check, give PASS, FAIL or INCOMPLETE with the real counts. List every gap. End by naming the next step.
