# Next Thread Prompt: Chart-Pattern Quality Scoring (written 16 December 2026 IST)

## Status (updated 16 December 2026 IST, later the same day)

The original prompt below has been worked through. **Slice 1 (QS-1 scoring rewrite) is done** (`41b74ba`), followed by OV-1/OV-2 overlay fixes (`730e768`) and SL-1/LA-1 Daily Scan coverage and Results layout (`a04a217`); all merged to `main` as `09199ca` (PR #240, CI green), then SA-1/SA-2 (window and Results layout fixes) and CP-1 (one-shot toolbar Chart Patterns click) on `main` (`5a1d1e1`), then SL-2 (PR #243) and P1 toolbar modes (PR #244) merged (`main @ 2be62bc`); see `docs/changes/2026-12-16_SESSION_HANDOFF_SCANNER_ACP07_ACP10_DAILY_SCAN.md`. For the next thread, use the **Continuation prompt** at the end of this file; the original prompt is kept as the record of the task.

Paste everything below the line into a new chat (original task, now completed for slice 1).

---

You are working on the EOD Charting Platform desktop application. Do not rely on any prior chat memory; everything you need is in this prompt and the files it names.

## Project path and state

- Repository root: `E:\TA Projects\EOD Charting Platform` (Windows 10, PowerShell 7).
- Work in the existing worktree `E:\TA Projects\EOD Charting Platform\.claude\worktrees\new-session-52fbd1`, branch `fix/scanner-target-symbols-and-ui-polish`. It has five local commits on top of `main @ 14831ad` that are not pushed. Run `git log --oneline -6` and `git status --short` first.
- The primary checkout contains the owner's uncommitted corporate-action edits and may be on a detached commit. Never revert, stage, stash or overwrite anything there. Do not edit `HANDOFF.md` or `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` on this branch: the primary checkout has uncommitted edits to both.

## How to work (owner's standing instructions)

- **Design first.** Present your findings and a proposed scoring design, and wait for approval before editing anything.
- **Implement only.** Do not run tests, typecheck, builds, Cargo or the app. After implementing, give the owner the PowerShell commands to run, as one chained PowerShell 7 line per stage using `&&` (one line for check + commit, one for rebuild). The owner pastes back only failures.
- Say plainly that nothing was run and the change is unverified until the owner reports back.
- No file may be created, edited, moved or deleted without explicit approval for that specific work. Back up files in scope first with `scripts/create-project-backup.ps1 -ShortName <name> -Paths @(...)`.

## Read first

1. `AGENTS.md`
2. `docs/changes/2026-12-16_SESSION_HANDOFF_SCANNER_ACP07_ACP10_DAILY_SCAN.md`
3. `src/features/chartPatterns/qualityScoring.ts`
4. `src/features/chartPatterns/overlapResolution.ts`
5. `src/features/chartPatterns/shared.ts` (`createChartPatternResult`) and `src/features/chartPatterns/handlers/complexBases.ts` (how handlers assign fixed confidence values)
6. `src/features/scanner/dailyScan.ts` (the quality floor) and `src/features/scanner/scannerChartPatternEnrichment.ts`
7. `src/features/scanner/patternScanCache.ts` (`PATTERN_SCAN_RULESET_VERSION`)
8. `src/features/chartPatterns/__tests__/qualityScoringAndOverlapACP04.test.ts`

## The problem

A Daily Scan of NIFTY 500 on the latest bar returned about 480 chart-pattern setups: 206 forming, 213 near breakout, 20 fresh breakouts. With the dashboard's quality floor at 75+, only 30 were hidden. On 893 symbols with no floor it returned 2,483 setups. The quality score therefore does not separate strong setups from ordinary ones, and the dashboard shows roughly one setup per symbol, which is too many to act on.

## Goal

Make the quality score discriminate, so that "Best setups (quality 75+)" leaves a short, useful list.

1. **Diagnose first.** From the code, explain why nearly every setup scores 75 or more: which components are near-constant, which are capped or clamped, and how the handler's fixed confidence feeds the score. Propose how to measure the real score distribution; the owner can run a script and paste the output.
2. **Propose a redesign** in which each component varies with the individual occurrence. The audit's suggested weights were: geometry 25%, pivot quality and touches 15%, trendline accuracy 15%, volume behaviour 15%, prior trend 10%, proportions 10%, breakout confirmation 10%. Treat these as a starting point, not a requirement.
3. **Consider de-duplication:** several patterns on the same symbol and bar should not all be listed as separate top setups.
4. **Implement after approval,** in small slices.

## Must preserve

- Detection itself: which patterns match on which bars must not change. This task changes scoring and ranking only.
- Strict causality: a score may use only bars up to and including the bar it is computed for.
- TypeScript <-> Rust parity. Check whether the Rust native scanner emits quality scores or whether scoring is TypeScript-only enrichment, and say which before proposing changes. If parity fixtures change, they must be regenerated and both sides must still pass.
- `MAX_RULES = 120` and the 105 pattern ids.
- Existing accepted tests, except where a score value is the thing being deliberately changed.

## Must not change

- `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `ChartCanvas.tsx`, `Cargo.toml`, `Cargo.lock`, `src-tauri-shell/gen/build-info.json`, raw `eod_data/`, the core database schema.

## Required with any scoring change

- **Bump `PATTERN_SCAN_RULESET_VERSION`** in `src/features/scanner/patternScanCache.ts`, and update the pinned values in `src/features/scanner/__tests__/patternScanCacheACP10.test.ts`. Cached scan results store the enriched score, so without the bump users would see old scores.
- Reconsider the Daily Scan floor values in `dailyScan.ts` (75 and 55) once the distribution is known.

## Deliverables

- The diagnosis and the design proposal, before any edit.
- After approval: the implementation, updated tests, a change note under `docs/changes/`, and the chained PowerShell commands for the owner to run (`npm.cmd run typecheck:renderer`, focused Vitest, and for any Rust change `rustfmt --edition 2021 --check <files>` plus `cargo test --offline --locked --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --lib native_scanner:: -- --test-threads=1`, because the shared Cargo wrapper refuses a worktree root).
- A report of exact files changed, what was intentionally not changed, risks, and what remains unverified.

## Also open, not part of this task

- DS-2: Retest, Target Reached and Failed on the Daily Scan.
- DS-3: keep the scan cache working when alert rules are enabled.
- The native backend does not run until the owner syncs Adjusted EOD in Database Tools.

---

## Continuation prompt (paste into a new chat)

You are working on the EOD Charting Platform desktop application. Do not rely on any prior chat memory.

- **Path:** repository `E:\TA Projects\EOD Charting Platform`. The earlier work is on `main` (PR #240 `09199ca`, then SA-1/SA-2/CP-1 up to `5a1d1e1` and a docs commit); start a new branch from up-to-date `main` in a clean worktree. Run `git log --oneline -10` and `git status --short` first. Never touch the primary checkout's uncommitted corporate-action edits, and do not edit `HANDOFF.md` or `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md` on this branch.
- **Owner's standing rules:** design first and wait for approval; no file change without approval for that work; back up files in scope with `scripts/create-project-backup.ps1`; implement only (no tests, builds or app runs) and hand over one chained PowerShell 7 `&&` line for check + commit and one for the rebuild; say plainly that nothing was run.
- **Read first:** `AGENTS.md`; `docs/changes/2026-12-16_SESSION_HANDOFF_SCANNER_ACP07_ACP10_DAILY_SCAN.md`; the QS-1, OV-1, OV-2, SL-1/LA-1, SA-1/SA-2 and CP-1 records in `docs/changes/2026-12-16_*`; `src/features/chartPatterns/qualityScoring.ts`; `src/features/scanner/dailyScan.ts`.
- **Next tasks, in order:**
  1. **QS-1 slice 2 calibration.** The owner runs a whole-exchange NSE Daily Scan with alert rules switched off, so the scan cache `<db>\cache\pattern_scan_cache.sqlite` is written at ruleset version 2. Read it read-only (open with `mode=ro&immutable=1`), report the distribution of `chartPattern.qualityScore` and each `qualityBreakdown` component, then propose breakpoint and 75/55 floor changes (Daily Scan and chart toolbar `SENSITIVITY_MIN_QUALITY`). Target: median near 50, about 10% at 75+. Bump `PATTERN_SCAN_RULESET_VERSION` and its pin if scores change.
  2. **Slice 3 de-duplication:** one primary setup per symbol and bar on the Daily Scan dashboard (quality, then stage), others as "also matches"; collapse diamond top/bottom/pattern triplets. Display only; alerts and cache unchanged.
  3. **DS-3** (cache with alert rules) and **DS-2** (post-breakout stages on the Daily Scan); optionally the Results review layout (list plus one large chart).
- **Must preserve:** detection, strict causality, TypeScript <-> Rust parity, `MAX_RULES = 120`, the 105 pattern ids, accepted tests. `ChartEngine.ts`, `Renderer.ts`, `ScaleManager.ts`, `Cargo.toml`, `Cargo.lock`, `gen/build-info.json`, raw `eod_data/` and the core schema stay unchanged; `ChartCanvas.tsx` only with explicit approval.
