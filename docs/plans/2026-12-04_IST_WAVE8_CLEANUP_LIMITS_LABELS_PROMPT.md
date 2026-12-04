# Wave 8 prompt: clean-up, limits and labels

Copy everything below the line into a new chat.

---

You are continuing the EOD Charting Platform audit fix plan. This is **Wave 8: clean-up, limits and labels**. The owner is not a programmer: write short, plain-language replies, and keep technical detail in the docs and PR.

## Model check (do this first)

Follow the "Model switch rule" in `docs/plans/2026-12-04_IST_REMAINING_WORK_AND_MODEL_PLAN.md`, Run 1. Before each step, compare its Model and Effort with the current model; if they differ, stop and ask the owner to switch, then wait.

## Authority and setup

- Project root: `E:\TA Projects\EOD Charting Platform`. Read `AGENTS.md` first; it overrides this prompt where they differ. Preserve local-first behaviour, keep renderer-to-desktop calls behind `src/platform/*`, the Bhavcopy durability and calendar rules, and broad NSE equity ingestion.
- Read the Wave 8 section, the status table and the working rules of `docs/plans/2026-12-03_IST_AUDIT_FIX_WAVES_PLAN.md`, and the top entry of `HANDOFF.md`. Do not reload older history.
- Run `git fetch origin` and fast-forward local `main`. Expected `main`: the merge of the remaining-work docs PR on top of `6dbc78f` (Wave 7c, PR #173). Check `main` for changes made from other tools.
- The primary checkout's only expected local change is `src-tauri-shell/gen/build-info.json`. Never stage it. A build also rewrites `src-tauri-shell/Cargo.toml` with LF line endings (content unchanged); restore CRLF, do not commit it. If anything else differs, stop and report.
- Off-limits: linked worktrees, git stashes, `backups\`, `release\`, `target\`, `dist\`, `src-tauri-shell\target\`, and other agents' folders under `tmp\`.
- Findings and suggested fixes are in `Downloads\EOD_Repository_Audit_3ec0a55_20261203_1430_IST.zip` (`findings\AUDIT_FINDINGS_20261203.json`). Read it; do not unpack it into the repo.

## Findings in this wave

| PR | ID | Sev | Where | Suggested fix |
|---|---|---|---|---|
| 8a | AUD-H-01 | Medium | `database/price_store_operation_lock.rs:33` | Treat a poisoned lock as recoverable (`into_inner()`, data is `()`), log it; keep BUSY only for WouldBlock |
| 8a | AUD-A-06 | Medium | `database/quotes.rs:645` | Binary write or merge failure after the SQLite commit: return a warning or error to the renderer and write it to `log_runtime_event`; keep the retained intent for recovery |
| 8a | AUD-A-16 | Low | `database/storage_mode.rs:42` | Return the error when `price_storage_mode` cannot be read; default only when the key is absent |
| 8a | AUD-L-02 | Low | `main.rs` and data paths | Send data-path `eprintln!` messages to `log_runtime_event` |
| 8b | AUD-C-05 | Medium | `bhavcopy/transport.rs:106` | Read bodies through `take(limit+1)` (for example 64 MB Bhavcopy, 16 MB corporate-action JSON), check Content-Length first, redirect `Policy::limited(3)` to approved hosts |
| 8b | AUD-C-06 | Low | `bhavcopy/settings.rs:129` | Validate URL overrides at save and use: https only, nseindia.com/bseindia.com hosts |
| 8b | AUD-F-02 | Low | `main.rs:270` | `open_external`: https only |
| 8b | AUD-C-03 | Medium | `bhavcopy/activity_report.rs:135` | SourceError/SourceRejected show Failed even on a saved holiday; Holiday only for ConfirmedAbsent |
| 8b | AUD-D-04 | Medium | `src/plugins/scanner/scannerRunner.ts:56` | Owner decision: label only. Show a visible "Raw prices" label on scanner results (adjusted scanning stays in Later) |
| 8b | AUD-C-10 | Low | `bhavcopy/security_admission.rs:89` | Owner decision: unknown NSE series stay held. Give a clear message for held rows; do not admit them |
| 8c | AUD-K-01 | Low | `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` | One current resume block; move closed items to Completed |
| 8c | AUD-K-03 | Low | `ARCHITECTURE_CURRENT_EOD_CHARTING_PLATFORM.md` | Replace the status note with design text; IPC-01 wording; restored-tile hydration |
| 8c | AUD-K-04 | Low | `FILE_INVENTORY.md` | Add the five missing backend modules |

Paths without a prefix are under `src-tauri-shell/src/`.

## Owner decisions that apply

- Data checks run on the test `New Database` (preferred) or `EOD DATABASE`. Close the app before any database step. Name every step that writes and get the owner's yes.
- Kiro runs desktop checks itself with the accessibility tools; tell the owner before any step that moves the mouse pointer.
- The owner rebuilds the portable exe. Give one copy-paste block that runs a saved `.ps1` under `tmp\` with a pinned SHA-256.
- Use `gh` for every GitHub action. Push only feature branches with a plain literal target (`git push origin HEAD:refs/heads/<branch>`), never `main`. Run `git add`/`git commit` and `git push` as separate steps. Merge with `gh` only on the owner's yes, after CI passes.
- A CI failure with `CANONICAL_PRICE_STORE_BUSY` in the two `nsr7_` quote tests is a known flake: re-run only the failed job and tell the owner.

## Steps and stop points

1. **Read only: map** (`claude-sonnet-5.5` High). Confirm each finding on current `main`, list callers and existing tests. No writes.
2. **STOP.** Report each item in plain language with the smallest fix and what the owner will notice. Wait for one yes covering 8a, 8b and 8c.
3. **8a** (`claude-opus-5.5` High) on `fix/wave8a-backend-data-safety-<date>` from `main`; **8b** (`claude-sonnet-5.5` High) stacked on 8a as `fix/wave8b-download-link-labels-<date>`; **8c** (`claude-sonnet-5.5` Low) on `docs/wave8c-docs-<date>` from `main`. For each: back up with `scripts/create-project-backup.ps1` and verify SHA-256; small edits; keep CRLF; `rustfmt --edition 2021 --check` on every changed Rust file; Cargo only through `scripts/Invoke-EOD-SharedCargo.ps1` (Preview, then Run; one job at a time, detached, poll the log); renderer `npm.cmd run typecheck:renderer` and `npx.cmd vitest run --dir src <paths>`, full Vitest once before publishing.
4. **Publish** (`claude-sonnet-5.5` Medium): change records under `docs/changes/`, update `HANDOFF.md`, the phase tracker and the waves plan; commit, push, open PRs with `gh`, report CI read live.
5. **One owner rebuild** of the 8b branch (contains 8a).
6. **Desktop checks**: a normal Bhavcopy Update still works; an http external link is refused; the activity report shows Failed for a source error on a saved holiday if one exists; scanner results show "Raw prices"; a held NSE row shows the clear message.

Stop and report if a check fails twice or the database state is unexpected.

## Reply format

Plain language, short. For each check, give PASS, FAIL or INCOMPLETE with the real counts. List every gap. End by naming the next step and its model.
