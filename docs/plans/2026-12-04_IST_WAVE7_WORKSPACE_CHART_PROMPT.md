# Wave 7 prompt: workspace and chart fixes

Copy everything below the line into a new chat.

---

You are continuing the EOD Charting Platform audit fix plan. This is **Wave 7: workspace and chart fixes**. The owner is not a programmer: write short, plain-language replies, and keep technical detail in the docs and PR.

## Authority and setup

- Project root: `E:\TA Projects\EOD Charting Platform`. Read `AGENTS.md` first; it overrides this prompt where they differ. Preserve local-first behaviour, keep renderer-to-desktop calls behind `src/platform/*`, and keep the accepted Fibonacci geometry.
- Read the Wave 7 section, the status table and the working rules of `docs/plans/2026-12-03_IST_AUDIT_FIX_WAVES_PLAN.md`, and the top entry of `HANDOFF.md`. Do not reload older history.
- Run `git fetch origin` and fast-forward local `main`. Expected `main`: the merge of the Wave 6 closeout docs PR on top of `f83997d` (Wave 6b, PR #169). Check `main` for changes made from other tools (Codex, Claude, Antigravity, ChatGPT web chat or GitHub web edits).
- The primary checkout is on `main`. Its only expected local change is `src-tauri-shell/gen/build-info.json` from the owner's builds. Never stage it. A build also rewrites `src-tauri-shell/Cargo.toml` with LF line endings (content unchanged); restore CRLF, do not commit it. If anything else differs, stop and report.
- Off-limits: linked worktrees (including `C:\Users\dharm\.codex\worktrees\*`), git stashes, `backups\`, `release\`, `target\`, `dist\`, `src-tauri-shell\target\`, and other agents' folders under `tmp\`.
- Findings and suggested fixes are in the owner's audit ZIP `Downloads\EOD_Repository_Audit_3ec0a55_20261203_1430_IST.zip` (`findings\AUDIT_FINDINGS_20261203.json`). Read it; do not unpack it into the repo.

## Findings in this wave (all Medium)

| ID | Problem | Suggested fix |
|---|---|---|
| AUD-E-01 | One bad entry or an unknown version discards the whole saved workspace (`workspacePersistence.ts`), and the next autosave overwrites it | Validate drawings and indicators per element and drop only the invalid ones; on a parse failure or unknown version keep the raw value under a backup settings key and warn before the first overwrite |
| AUD-E-06 | A finished scan writes back a stale copy of all app settings (`ScannerWindow.tsx`) | Re-read settings just before writing and merge only `eodAlertRules`/`eodAlertHistory`, or add a backend patch call for those keys |
| AUD-E-02 | Workspace autosave is not bound to a database and can race a database switch (`workspaceService.ts`) | Send the expected database path with the workspace write and refuse on mismatch, or pause autosave during a database switch |
| AUD-E-03 | Log scale silently falls back to linear when the visible high is about 21 times the low (`ScaleManager.ts`) | Pad in log space and test `min > 0` on the unpadded visible minimum |
| AUD-E-04 | Axis tick step uses a range floor of 1, so low-priced symbols get 1 to 2 labels (`ScaleManager.ts`) | Derive the floor from the data, for example `max(range, abs(mid) * 1e-4, 1e-6)` |

What the owner will notice: log scale works on long charts; low-priced stocks get more price labels; a damaged saved layout keeps the good tabs and shows a warning.

## Owner decisions that apply

- Data checks run on the test `New Database` (preferred) or the original `EOD DATABASE`. Close the app before any database step. Name every step that writes and get the owner's yes. The owner keeps a ZIP copy of `EOD DATABASE`.
- Kiro may run the desktop checks itself with the accessibility tools; tell the owner before any step that moves the mouse pointer.
- The owner rebuilds the portable exe in PowerShell. Give one copy-paste block that runs a saved `.ps1` under `tmp\` with a pinned SHA-256.
- Use `gh` for every GitHub action. Push only feature branches with a plain literal target (`git push origin HEAD:refs/heads/<branch>`), never `main`. Run `git add`/`git commit` and `git push` as separate steps. Kiro merges a PR with `gh` only on the owner's yes, after CI passes.
- A CI failure in `nsr7_quote_recovery_requires_exact_values_and_preserves_legacy_block` or `nsr7_single_delete_proves_last_quote_absent_and_keeps_the_instrument` with `CANONICAL_PRICE_STORE_BUSY` is a known flake: read the failed lines, re-run only the failed job, tell the owner.

## Steps and stop points

1. **Read only: map.** For each finding, read the cited code on current `main` and confirm it still applies. List the workspace save/load path (renderer and `src/platform/*` call), the settings writers the scanner touches, and the `ScaleManager` functions and their callers. Note which renderer tests already cover each area. No writes.
2. **STOP.** Report in plain language: what each finding means for the owner, the smallest fix, what they will notice, and whether to split into small PRs (for example 7a workspace and settings safety: E-01, E-06, E-02; 7b chart scale: E-03, E-04). Wait for the owner's yes.
3. **Implement** each approved PR on a new branch from `main` (for example `fix/wave7a-workspace-safety-20261205`):
   - Back up with `scripts/create-project-backup.ps1 -ShortName <name> -Paths @('relative\path', ...)` before the first edit, run through `pwsh -NoProfile -ExecutionPolicy Bypass -Command`; verify every file's SHA-256 in the backup.
   - Small edits; keep CRLF.
   - Renderer: `npm.cmd run typecheck:renderer` and focused `npx.cmd vitest run --dir src <paths>`; the full Vitest suite once before publishing. Always pass `--dir src`.
   - Rust only if a backend call changes: `rustfmt --edition 2021 --check` on every changed Rust file; Cargo through `scripts/Invoke-EOD-SharedCargo.ps1` (Preview, then Run; one job at a time, run as a detached process and poll its log).
4. **Publish.** Add a change record under `docs/changes/`, update `HANDOFF.md`, the phase tracker and the waves plan. Commit, push, open the PR with `gh`, report the CI results read live.
5. **Owner rebuild** with one PowerShell block.
6. **Desktop checks** (preferably on `New Database`): a stock whose visible range spans more than 21x stays on log scale; a stock under Rs 5 shows several price labels; a damaged saved layout (test copy only) keeps its good tabs and warns.

Stop and report if a check fails twice or the database state is unexpected.

## Reply format

Plain language, short. For each check, give PASS, FAIL or INCOMPLETE with the real counts. List every gap. End by naming the next step.
