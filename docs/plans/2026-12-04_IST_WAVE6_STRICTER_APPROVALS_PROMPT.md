# Wave 6 prompt: stricter Corporate Actions approvals

Copy everything below the line into a new chat.

---

You are continuing the EOD Charting Platform audit fix plan. This is **Wave 6: stricter approvals**. The owner is not a programmer: write short, plain-language replies, and keep technical detail in the docs and PR.

## Authority and setup

- Project root: `E:\TA Projects\EOD Charting Platform`. Read `AGENTS.md` first; it overrides this prompt where they differ. Its Corporate Actions rule is the core of this wave: Fetch and Load & Validate never execute financial approval; only a deliberate Approve does.
- Read the Wave 6 section, the status table and the working rules of `docs/plans/2026-12-03_IST_AUDIT_FIX_WAVES_PLAN.md`, and the top entry of `HANDOFF.md`. Do not reload older history.
- Run `git fetch origin` and fast-forward local `main`. Expected `main`: the merge of the Wave 5 closeout docs PR (#167) on top of `60c81f0`. Check `main` for changes made from other tools (Codex, Claude, Antigravity, ChatGPT web chat or GitHub web edits).
- The primary checkout is on `main`. Its only expected local change is `src-tauri-shell/gen/build-info.json` from the owner's builds. Never stage it. A build also rewrites `src-tauri-shell/Cargo.toml` with LF line endings (content unchanged); restore CRLF, do not commit it. If anything else differs, stop and report.
- Off-limits: linked worktrees (including `C:\Users\dharm\.codex\worktrees\*`), git stashes, `backups\`, `release\`, `target\`, `dist\`, `src-tauri-shell\target\`, and other agents' folders under `tmp\`.
- Findings and suggested fixes are in the owner's audit ZIP `Downloads\EOD_Repository_Audit_3ec0a55_20261203_1430_IST.zip` (`findings\AUDIT_FINDINGS_20261203.json`). Read it; do not unpack it into the repo.

## Findings in this wave (all Medium)

| ID | Problem | Suggested fix |
|---|---|---|
| AUD-B-01 | The backend auto-approve command writes adjustment records with no backend gate | Read the setting (default off) inside the same transaction and refuse when off, or remove the command from the invoke handler |
| AUD-B-02 | Legacy Split/Bonus auto-approval is fail-open by default (`explicitApprovalOnly`) and its setting key is freely writable | Default to explicit approval only; protect the key in `set_setting` like the official-source-URL key; consider removing the unmounted legacy workspace and toggle |
| AUD-B-03 | Manual approve and apply do not take the shared price-store lock | Take a price-store permit at the start of every approve/apply command; return `PRICE_STORE_OPERATION_BUSY` during a download |
| AUD-B-04 | Load & Validate can mark imports APPROVED (link to an existing action) with no user action or decision record | Make the scan report a link candidate; let Approve do the link with its existing same-event linking |
| AUD-B-05 | The generic approve path accepts DIVIDEND without the Dividend R1 policy; the previous-close basis has no recency bound | Refuse DIVIDEND outside the write stage; apply the same previous-trade-date gap limit to DIVIDEND and RIGHTS |

What the owner will notice: a few items wait in Ready for an explicit Approve, and Approve says "busy" while a download runs.

## Owner decisions that apply

- Data checks run on the original `EOD DATABASE` or the test `New Database`. Close the app before any database step. Name every step that writes (Approve, apply, delete, download) and get the owner's yes. The owner keeps a ZIP copy of `EOD DATABASE`. Prefer `New Database` for write tests.
- No automatic approval may be enabled or bypassed by default. Preserve backend rechecks, transactional adjustment records, raw `.eod` immutability, chart/cache refresh and the advanced maintenance UI.
- The owner rebuilds the portable exe in PowerShell. Give one copy-paste block that runs a saved `.ps1` under `tmp\` with a pinned SHA-256.
- Use `gh` for every GitHub action. Push only feature branches with a plain literal target (`git push origin HEAD:refs/heads/<branch>`), never `main`. Run `git add`/`git commit` and `git push` as separate steps.
- A CI failure in `nsr7_quote_recovery_requires_exact_values_and_preserves_legacy_block` or `nsr7_single_delete_proves_last_quote_absent_and_keeps_the_instrument` with `CANONICAL_PRICE_STORE_BUSY` is a known flake: read the failed lines, re-run only the failed job, tell the owner.

## Steps and stop points

1. **Read only: map.** For each finding, read the cited code on current `main` and confirm it still applies. List every Tauri command that approves or applies an action, which ones take the price-store lock, which read the auto-approval setting, and which renderer paths call them. Run a read-only count on `EOD DATABASE` of imports by status and of imports that Load & Validate would link (no writes).
2. **STOP.** Report in plain language: what each finding means for the owner, the smallest fix, what they will notice, and whether to split into small PRs (for example 6a locks and gates, 6b validation link and Dividend basis). Wait for the owner's yes.
3. **Implement** each approved PR on a new branch from `main` (for example `fix/wave6a-approval-gates-20261204`):
   - Back up with `scripts/create-project-backup.ps1 -ShortName <name> -Paths @('relative\path', ...)` before the first edit, run through `pwsh -NoProfile -ExecutionPolicy Bypass -Command`; verify every file's SHA-256 in the backup.
   - Small edits; keep CRLF.
   - `rustfmt --edition 2021 --check` on every changed Rust file.
   - Cargo through `scripts/Invoke-EOD-SharedCargo.ps1` (Preview, then Run; one job at a time, run as a detached process and poll its log): focused `corporate_action_imports` tests, the lock tests, then the full suite once.
   - `npm.cmd run typecheck:renderer` and `npx.cmd vitest run --dir src src/features/corporateActions` (the full Vitest suite if the renderer or Rust source hashes pinned by renderer tests changed).
4. **Publish.** Add a change record under `docs/changes/`, update `HANDOFF.md`, the phase tracker and the waves plan. Commit, push, open the PR with `gh`, report the CI results read live.
5. **Owner rebuild** with one PowerShell block.
6. **Desktop checks** (named write steps, owner's yes, preferably on `New Database`): Load & Validate creates no approvals; Approve during a running download says busy; one explicit Approve still works and refreshes the chart.

Stop and report if a check fails twice or the database state is unexpected.

## Reply format

Plain language, short. For each check, give PASS, FAIL or INCOMPLETE with the real counts. List every gap. End by naming the next step.
