# Session Handoff: Scanner Fix, ACP-07 Batch 1, ACP-10 and Daily Scan (16 December 2026 IST)

This is the handoff record for the session of 15-16 December 2026. It is a separate file because the primary checkout holds uncommitted owner edits to `HANDOFF.md` and `NEXT_THREAD_PROMPT_EOD_CHARTING_PLATFORM.md`; committing changes to those two files on this branch would block `git switch` in the primary checkout. Fold this into `HANDOFF.md` once those edits are committed.

## Immediate resume point

- **Branch:** `fix/scanner-target-symbols-and-ui-polish`, five local commits on top of `main @ 14831ad`, **not pushed, no pull request**. The branch name covers only the first piece of work; the pull request title must cover the rest.
- **Worktree:** `E:\TA Projects\EOD Charting Platform\.claude\worktrees\new-session-52fbd1`.
- **Primary checkout:** detached at a commit of this branch so the owner can run the portable build. `git switch main` returns it. It carries the owner's uncommitted corporate-action work, which is included in any build made there.
- **Latest portable build seen by the owner:** SHA-256 `812514AA76F18B9C25C5F43FCC8B3DD05BC07BED93ACC8F0DFE66A9B991CD086`, built before commit `1ca4cf9`'s Pattern Map change was seen on screen.
- **Recommended next work:** rework chart-pattern quality scoring (see `docs/plans/NEXT_THREAD_PROMPT_2026-12-16_PATTERN_QUALITY_SCORING.md`).

## Commits

| Commit | Content |
|---|---|
| `b5bed2b` | Scanner target-symbol fix and UI polish; ACP-07 Batch 1 (4 patterns); ACP-10 slices 1-3 |
| `b6785ca` | DS-1 one-button Daily Scan |
| `8f7912c` | Live-test fixes: Daily Scan, Scanner layout, Alert Manager |
| `1e605e1` | Scanner Workspace row on one line |
| `1ca4cf9` | Pattern Map follows the Results filters |

## What was delivered

- **Scanner fix:** native `explicitTargets` accept `&` and single internal spaces (`M&M`, `NIFTY 50`) in Rust and TypeScript, with a dedicated target-symbol validator. Strict identifiers are unchanged for run ids, exchanges, series and rule ids. [Record: commit `b5bed2b` message]
- **ACP-07 Batch 1:** `chart_flat_base`, `chart_tight_consolidation`, `chart_failed_breakout`, `chart_failed_breakdown`, with a shared TypeScript -> Rust parity fixture. Pattern ids 101 -> 105; built-in rules 116 -> 120, exactly `MAX_RULES`. [Record](2026-12-15_ACP07_BATCH1_FLAT_BASE_TIGHT_FAILED_BREAKS.md)
- **ACP-10 slice 1:** sidecar scan cache at `<db>\cache\pattern_scan_cache.sqlite`. [Record](2026-12-15_ACP10_SLICE1_PATTERN_SCAN_CACHE_STORE.md)
- **ACP-10 slice 2:** the default scan reuses cached results for unchanged symbols. [Record](2026-12-15_ACP10_SLICE2_PATTERN_SCAN_CACHE_WIRING.md)
- **ACP-10 slice 3:** `pattern_stage` alert rules. [Record](2026-12-15_ACP10_SLICE3_PATTERN_STAGE_ALERTS.md)
- **DS-1:** Daily section with one Run Daily Scan button. [Record](2026-12-15_DS1_DAILY_SCAN_BUTTON.md)
- **Live-test fixes.** [Record](2026-12-15_LIVE_TEST_FIXES_DAILY_SCAN_AND_SCANNER_LAYOUT.md)

## Verified, and how

- **Automated:** at commit `8f7912c`, `typecheck:renderer`, the full Vitest suite (2,564 passed, 1 skipped) and `build:renderer` passed; at `b5bed2b`, `cargo test --lib native_scanner::` (170 passed) and the ACP-10 Rust tests (11 passed) passed with `rustfmt --check` clean.
- **Commits `1e605e1` and `1ca4cf9` were verified by the owner's own typecheck and focused Vitest run**, not by the agent.
- **On screen (portable build, real database, 893 and 500 symbols):** Daily Scan end to end, scan cache hit on an unchanged universe (cache check about 2 s for 893 symbols), a stage alert firing 58 times, the collapsed Pattern Map row, Run tab and Alerts layout, chart cards.
- **Not verified on screen:** the four ACP-07 Batch 1 patterns' drawings on a chart, the on-chart Pattern Map, and the Pattern Map following the Results filters.

## Open problems

1. **Quality scoring does not separate setups.** At quality 75+ a NIFTY 500 Daily Scan hid 30 of about 480 setups. The dashboard still shows roughly one setup per symbol.
2. **The native backend does not run on this database.** Every adjusted scan reports "Adjusted EOD store is not initialized (split_bonus_demerger_rights_v1)" and falls back to TypeScript until Sync Adjusted EOD is run in Database Tools. The target-symbol fix is therefore proven only as far as request validation.
3. **The scan cache is bypassed whenever any alert rule is enabled** (planned as DS-3).
4. **Retest, Target Reached and Failed are empty on a latest-bar scan**, and the three post-breakout stage alerts fire only in a historical search (planned as DS-2).
5. **No rule headroom:** built-in rules are at 120 of 120.
6. **`PATTERN_SCAN_RULESET_VERSION` must be bumped by hand** when developing-stage detection, quality scoring or lifecycle code changes; the pin test only covers the parity fixtures.
7. **"Run alert scan" does not evaluate stage alerts.**
8. An older build reads a `pattern_stage` alert rule as a price rule.

## Left in the owner's app data by testing

- Alert rule "Pattern stage: Near Breakout -> Breakout" (enabled), with 58 history entries.
- The disposable cache file in the database folder.

## Working arrangement set by the owner (16 December 2026)

- The agent implements only. The owner runs all test, build and validation commands in PowerShell and pastes back failures.
- Commands are given as one chained PowerShell 7 line per stage using `&&`.
- No on-screen (computer use) testing by the agent unless asked in that message.

## Tooling notes

- `scripts/Invoke-EOD-SharedCargo.ps1` and `scripts/Invoke-EOD-PortableBuildAndClean.ps1` both refuse any root other than `E:\TA Projects\EOD Charting Platform`. From a worktree, Rust tests were run with `cargo test --offline --locked --manifest-path src-tauri-shell\Cargo.toml --target-dir "E:\TA Projects\EOD Charting Platform\target" --lib <filter> -- --test-threads=1`, with owner approval.
- A Cargo build in the worktree rewrites `src-tauri-shell/gen/schemas/*.json` line endings; those two files are left unstaged.
- Pre-edit backups for every slice are under `backups\` in the worktree.
